import { createInterface } from "node:readline";
import { Readable, type Writable } from "node:stream";
import { createGunzip, createGzip } from "node:zlib";
import { getTableColumns, is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { appliedMigration, holdsData, knownMigrations, migrateTo, schema, type Db, type DbTx } from "./db";
import type { FileStore } from "./storage";

/**
 * A backup is one gzipped file of JSON lines, readable and writable as a stream whatever its size:
 *
 *   {"udon":"backup", "version":1, "createdAt", "migration"}   what wrote it, and the schema it holds
 *   {"file":{"id","size"}} then {"chunk":"<base64>"}…        each uploaded file, before the tables
 *   {"table":"<name>"} then {"rows":[…]}…                    each table, parents before children
 *   {"end":{"tables":{…}, "files":n}}                         written last: a backup without it is cut short
 *
 * Rows are read and written by Postgres itself (`row_to_json`, `json_populate_recordset`), so every
 * type, bytes included, goes through unchanged, with the embedded database as with a real one.
 */
export const BACKUP_FORMAT = 1;

const ROWS_PER_FETCH = 100;
/** Rows go together on a line up to about this size: a page body alone may weigh megabytes. */
const LINE_BYTES = 4 * 1024 * 1024;
const CHUNK_BYTES = 1024 * 1024;

interface Header {
  udon: "backup";
  version: number;
  createdAt: string;
  /** The date of the last migration of the schema the rows belong to. */
  migration: number | null;
}

export interface BackupSummary {
  tables: Record<string, number>;
  files: number;
  /** Files listed in the database but missing from the store: the backup goes on without them. */
  missingFiles: string[];
}

export class BackupError extends Error {}

/** The tables of the schema, each after those it points to, with the columns that point to itself. */
function tablesInOrder(): { name: string; table: PgTable; selfReferences: string[] }[] {
  const tables = (Object.values(schema) as unknown[]).filter((value): value is PgTable => is(value, PgTable));
  const byName = new Map(tables.map((table) => [getTableConfig(table).name, table]));
  const ordered: string[] = [];
  const visit = (name: string, path: string[]) => {
    if (ordered.includes(name)) return;
    if (path.includes(name)) throw new Error(`foreign keys form a cycle through ${name}`);
    for (const key of getTableConfig(byName.get(name)!).foreignKeys) {
      const target = getTableConfig(key.reference().foreignTable).name;
      if (target !== name) visit(target, [...path, name]);
    }
    ordered.push(name);
  };
  for (const name of [...byName.keys()].sort()) visit(name, []);
  return ordered.map((name) => {
    const table = byName.get(name)!;
    const selfReferences = getTableConfig(table)
      .foreignKeys.map((key) => key.reference())
      .filter((reference) => getTableConfig(reference.foreignTable).name === name)
      .flatMap((reference) => reference.columns.map((column) => column.name));
    return { name, table, selfReferences };
  });
}

const quoted = (name: string) => sql.raw(`"${name.replace(/"/g, '""')}"`);

/** Writes lines to a gzipped stream, waiting whenever it asks to. */
function lineWriter(out: Writable) {
  const gzip = createGzip();
  gzip.pipe(out);
  return {
    async write(value: unknown) {
      await this.writeRaw(`${JSON.stringify(value)}\n`);
    },
    /** A line already written as JSON: rows come from Postgres that way. */
    async writeRaw(line: string) {
      if (!gzip.write(line)) await new Promise((resolve) => gzip.once("drain", resolve));
    },
    async close() {
      const finished = new Promise<void>((resolve, reject) => {
        out.once("finish", resolve);
        out.once("error", reject);
        gzip.once("error", reject);
      });
      gzip.end();
      // Standard output is never finished: past the end of the compressed data, nothing is left to wait for.
      if (out === process.stdout) return new Promise<void>((resolve) => gzip.once("end", resolve));
      return finished;
    },
  };
}

/**
 * Writes everything the instance holds: accounts, workspaces, pages and their content, history,
 * comments, and the uploaded files unless `files` is `null`. The rows are read in one snapshot,
 * consistent even while people keep working.
 */
export async function writeBackup(db: Db, files: FileStore | null, out: Writable): Promise<BackupSummary> {
  const writer = lineWriter(out);
  const summary: BackupSummary = { tables: {}, files: 0, missingFiles: [] };
  await db.transaction(
    async (trx) => {
      const migration = await appliedMigration(trx as unknown as Db);
      if (migration === null) throw new BackupError("Cette base n'a jamais été préparée par Udon : il n'y a rien à sauvegarder.");
      await writer.write({ udon: "backup", version: BACKUP_FORMAT, createdAt: new Date().toISOString(), migration } satisfies Header);

      // Files never change once stored: those the snapshot names are all there is to copy.
      if (files) {
        const { rows } = await trx.execute<{ id: string; size: number; mime: string }>(sql`select id, size, mime from files order by created_at, id`);
        for (const file of rows) {
          let stream: ReadableStream;
          try {
            stream = await files.read(file.id);
          } catch {
            summary.missingFiles.push(file.id);
            continue;
          }
          await writer.write({ file: { id: file.id, size: file.size, mime: file.mime } });
          let pending = Buffer.alloc(0);
          for await (const part of Readable.fromWeb(stream as import("node:stream/web").ReadableStream<Uint8Array>)) {
            pending = Buffer.concat([pending, part as Buffer]);
            while (pending.length >= CHUNK_BYTES) {
              await writer.write({ chunk: pending.subarray(0, CHUNK_BYTES).toString("base64") });
              pending = pending.subarray(CHUNK_BYTES);
            }
          }
          if (pending.length > 0) await writer.write({ chunk: pending.toString("base64") });
          await writer.write({ fileEnd: file.id });
          summary.files++;
        }
      }

      // The database may be behind this code: backed up before an upgrade, it has not met the newest
      // migrations yet. Only what it holds is written, and read back at its own migration.
      const present = await existingColumns(trx as unknown as DbTx);
      for (const { name, table, selfReferences } of tablesInOrder()) {
        const columns = present.get(name);
        if (!columns) continue;
        await writer.write({ table: name });
        // A row pointing at another of its table comes after those that point nowhere else: replies
        // after the comment that opens their thread, which points at itself. Threads are one level deep.
        const keys = getTableConfig(table).primaryKeys.flatMap((key) => key.columns.map((column) => column.name));
        const primary = (keys.length > 0 ? keys : Object.values(getTableColumns(table)).filter((column) => column.primary).map((column) => column.name)).filter((column) => columns.has(column));
        const parentsFirst = selfReferences.filter((column) => columns.has(column)).map((column) =>
          primary.length === 1 ? sql`coalesce(${quoted(column)} <> ${quoted(primary[0]!)}, false)` : sql`${quoted(column)} is not null`,
        );
        const order = [...parentsFirst, ...primary.map((column) => sql`${quoted(column)}`)];
        // A cursor reads the table in parts, inside the snapshot.
        await trx.execute(sql`declare backup_rows no scroll cursor for select row_to_json(t)::text as row from ${quoted(name)} t order by ${sql.join(order, sql`, `)}`);
        let count = 0;
        let line: string[] = [];
        let size = 0;
        const flush = async () => {
          if (line.length === 0) return;
          await writer.writeRaw(`{"rows":[${line.join(",")}]}\n`);
          line = [];
          size = 0;
        };
        for (;;) {
          const { rows } = await trx.execute<{ row: string }>(sql.raw(`fetch ${ROWS_PER_FETCH} from backup_rows`));
          if (rows.length === 0) break;
          for (const { row } of rows) {
            if (size + row.length > LINE_BYTES) await flush();
            line.push(row);
            size += row.length;
          }
          count += rows.length;
        }
        await flush();
        await trx.execute(sql`close backup_rows`);
        summary.tables[name] = count;
      }
      await writer.write({ end: { tables: summary.tables, files: summary.files } });
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  await writer.close();
  return summary;
}

/** Reads the lines of a backup one at a time. */
async function* backupLines(input: Readable): AsyncGenerator<Record<string, unknown>> {
  const gunzip = createGunzip();
  // `pipe` passes no error along: one reading the file ends the lines too.
  input.once("error", (error) => gunzip.destroy(error));
  const lines = createInterface({ input: input.pipe(gunzip), crlfDelay: Number.POSITIVE_INFINITY });
  const iterator = lines[Symbol.asyncIterator]();
  for (;;) {
    let next: IteratorResult<string>;
    try {
      next = await iterator.next();
    } catch (error) {
      // What zlib says of a file that is not compressed, or is cut short.
      if ((error as { code?: string }).code?.startsWith("Z_")) throw new BackupError("Ce fichier n'est pas une sauvegarde d'Udon, ou il est coupé.");
      throw error;
    }
    if (next.done) return;
    const line = next.value;
    if (line.trim() === "") continue;
    let value: Record<string, unknown>;
    try {
      value = JSON.parse(line) as Record<string, unknown>;
    } catch {
      throw new BackupError("La sauvegarde est abîmée : une ligne n'est pas lisible.");
    }
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new BackupError("La sauvegarde est abîmée : une ligne n'a pas la forme attendue.");
    yield value;
  }
}

export interface RestoreOptions {
  db: Db;
  files: FileStore;
  migrationsDir: string;
  input: Readable;
}

/**
 * Restores a backup into a database that holds nothing yet. The schema is first brought to the level
 * the backup was written at, the rows go in, then the schema is brought up to date: a backup of an
 * older version comes back through the same migrations as the instance it came from would have.
 * The rows go in as one transaction: a backup cut short restores nothing.
 */
export async function restoreBackup({ db, files, migrationsDir, input }: RestoreOptions): Promise<BackupSummary> {
  const lines = backupLines(input);
  const first = await lines.next();
  const header = first.value as Partial<Header> | undefined;
  if (first.done || header?.udon !== "backup") throw new BackupError("Ce fichier n'est pas une sauvegarde d'Udon.");
  if (header.version !== BACKUP_FORMAT) throw new BackupError("Cette sauvegarde a été écrite par une version plus récente d'Udon : mettez Udon à jour pour la restaurer.");

  const known = await knownMigrations(migrationsDir);
  const level = header.migration ?? null;
  if (level !== null && !known.some((migration) => migration.folderMillis === level)) {
    throw new BackupError("Cette sauvegarde vient d'une version plus récente d'Udon : mettez Udon à jour pour la restaurer.");
  }
  if (await holdsData(db)) {
    throw new BackupError("La base de données contient déjà des comptes ou des espaces : restaurez dans une base vide.");
  }
  const applied = await appliedMigration(db);
  if (applied !== null && level !== null && applied > level) {
    throw new BackupError("La base de données a déjà été préparée par une version plus récente que la sauvegarde : restaurez dans une base neuve.");
  }
  if (level !== null) await migrateTo(db, migrationsDir, level);

  const summary: BackupSummary = { tables: {}, files: 0, missingFiles: [] };
  const tables = new Set(tablesInOrder().map((table) => table.name));
  let next = await lines.next();

  // Files first: stored under their own id, a file put twice is the same file.
  while (!next.done && "file" in next.value) {
    const { id, size, mime } = next.value.file as { id: string; size: number; mime: string };
    const parts: Buffer[] = [];
    for (next = await lines.next(); !next.done && "chunk" in next.value; next = await lines.next()) {
      parts.push(Buffer.from(String(next.value.chunk), "base64"));
    }
    const bytes = Buffer.concat(parts);
    if (next.done || next.value.fileEnd !== id || bytes.length !== size) throw new BackupError("La sauvegarde est incomplète : un fichier est coupé.");
    await files.put(id, bytes, mime);
    summary.files++;
    next = await lines.next();
  }

  await db.transaction(async (trx: DbTx) => {
    let table: string | null = null;
    const columns = new Map<string, string[]>();
    for (; !next.done; next = await lines.next()) {
      const line = next.value;
      if (typeof line.table === "string") {
        if (!tables.has(line.table)) throw new BackupError(`La sauvegarde contient une table inconnue : ${line.table}.`);
        table = line.table;
        summary.tables[table] = 0;
      } else if (Array.isArray(line.rows)) {
        if (table === null) throw new BackupError("La sauvegarde est abîmée : des lignes n'appartiennent à aucune table.");
        const names = columns.get(table) ?? (await insertableColumns(trx, table));
        columns.set(table, names);
        const list = sql.join(names.map((name) => quoted(name)), sql`, `);
        try {
          await trx.execute(sql`insert into ${quoted(table)} (${list}) select ${list} from json_populate_recordset(null::${quoted(table)}, ${JSON.stringify(line.rows)}::json)`);
        } catch (error) {
          // A row the others contradict (a missing parent, the same key twice): the backup was changed or mixed up.
          if (/^23/.test(sqlState(error) ?? "")) throw new BackupError(`La sauvegarde est abîmée : des lignes de la table ${table} ne correspondent pas aux autres.`);
          throw error;
        }
        summary.tables[table]! += line.rows.length;
      } else if (line.end) {
        const expected = (line.end as { tables: Record<string, number> }).tables;
        for (const [name, count] of Object.entries(expected)) {
          if ((summary.tables[name] ?? 0) !== count) throw new BackupError(`La sauvegarde est incomplète : la table ${name} n'a pas toutes ses lignes.`);
        }
        await resetSequences(trx);
        return;
      } else {
        throw new BackupError("La sauvegarde est abîmée : une ligne n'a pas la forme attendue.");
      }
    }
    throw new BackupError("La sauvegarde est incomplète : elle s'arrête avant sa fin.");
  });

  await migrateTo(db, migrationsDir);
  return summary;
}

/** The code Postgres gave an error, through the wrapping of either driver. */
function sqlState(error: unknown): string | undefined {
  for (let current = error; current && typeof current === "object"; current = (current as { cause?: unknown }).cause) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
  }
  return undefined;
}

/** The tables of the database as it is, with their columns. */
async function existingColumns(trx: DbTx): Promise<Map<string, Set<string>>> {
  const { rows } = await trx.execute<{ table: string; name: string }>(sql`
    select table_name as table, column_name as name from information_schema.columns where table_schema = 'public'`);
  const tables = new Map<string, Set<string>>();
  for (const { table, name } of rows) tables.set(table, (tables.get(table) ?? new Set()).add(name));
  return tables;
}

/** The columns of a table a row can be given: a computed column is computed again. */
async function insertableColumns(trx: DbTx, table: string): Promise<string[]> {
  const { rows } = await trx.execute<{ name: string }>(sql`
    select column_name as name from information_schema.columns
    where table_schema = 'public' and table_name = ${table} and is_generated = 'NEVER'
    order by ordinal_position`);
  return rows.map((row) => row.name);
}

/**
 * Counters continue after the restored values. The journal's goes past every number a tab may hold,
 * and each workspace is marked as changed at that point: every tab open before the restore loads
 * its data again instead of catching up on a history that is no longer the one it saw.
 */
async function resetSequences(trx: DbTx): Promise<void> {
  const { rows } = await trx.execute<{ table: string; column: string; sequence: string }>(sql`
    select c.table_name as table, c.column_name as column, pg_get_serial_sequence(quote_ident(c.table_name), c.column_name) as sequence
    from information_schema.columns c
    where c.table_schema = 'public' and c.column_default like 'nextval(%'`);
  for (const { table, column, sequence } of rows) {
    await trx.execute(sql`select setval(${sequence}::regclass, greatest(coalesce((select max(${quoted(column)}) from ${quoted(table)}), 0), 1))`);
  }
  await trx.execute(sql`
    select setval(pg_get_serial_sequence('changes', 'seq')::regclass,
      greatest((select coalesce(max(seq), 0) from changes), (select coalesce(max(greatest(journal_floor, access_seq)), 0) from workspaces), 1))`);
  await trx.execute(sql`update workspaces set access_seq = nextval(pg_get_serial_sequence('changes', 'seq')::regclass)`);
}
