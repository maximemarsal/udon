import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { Readable, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { sql } from "drizzle-orm";
import { appliedMigration, holdsData, knownMigrations, migrateTo, type Db, type DbTx } from "./db";
import { isMissingFile, type FileStore } from "./storage";

/**
 * A backup is one gzipped file of JSON lines, readable and writable as a stream whatever its size:
 *
 *   {"udon":"backup", "version":2, "createdAt", "migration"}   what wrote it, and the schema it holds
 *   {"table":"<name>"} then {"rows":[…]}…                    each table, parents before children
 *   {"file":{"id","size","mime"}} then {"chunk":"<base64>"}… each uploaded file, then {"fileEnd":id,"size":n}
 *   {"end":{"tables":{…}, "files":n, "missingFiles":[…], "damagedFiles":[…]}}   written last: a backup without it is cut short
 *
 * Rows are read and written by Postgres itself (`row_to_json`, `json_populate_recordset`), so every
 * type, bytes included, goes through unchanged, with the embedded database as with a real one. The
 * tables are those of the database as it is, not those this code knows: a database a newer or older
 * version prepared is saved whole. Version 1 had the files before the tables; it is still read.
 */
export const BACKUP_FORMAT = 2;
const READABLE_FORMATS = new Set([1, 2]);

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
  /** Files whose stored content is not the size their record says (cut short in the store): saved as they are. */
  damagedFiles: string[];
}

export class BackupError extends Error {}

/** The rows are in, but the migrations after the backup's level failed: the next start tries them again. */
export class NotUpgradedError extends BackupError {}

interface TableShape {
  name: string;
  /** The columns of its primary key, in order. */
  primary: string[];
  /** Its columns that point to another row of the same table. */
  selfReferences: string[];
  columns: Set<string>;
}

/**
 * Tables a backup leaves out. The outbox holds mails waiting to leave, links to reset a password among
 * them: restored elsewhere or later, they would be sent stale, from an instance that never wrote them.
 */
const NOT_SAVED = new Set(["outbox"]);

/** The tables of the database as it is, each after those it points to, as its own catalog describes them. */
async function tablesInOrder(trx: DbTx): Promise<TableShape[]> {
  const { rows: columnRows } = await trx.execute<{ table: string; name: string }>(sql`
    select c.table_name as table, c.column_name as name from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public' and t.table_type = 'BASE TABLE'`);
  const { rows: constraints } = await trx.execute<{ table: string; kind: string; target: string | null; columns: string[] }>(sql`
    select source.relname as table, c.contype as kind, target.relname as target,
      array(select a.attname::text from unnest(c.conkey) with ordinality k(number, place)
            join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.number order by k.place) as columns
    from pg_constraint c
    join pg_class source on source.oid = c.conrelid
    join pg_namespace n on n.oid = source.relnamespace
    left join pg_class target on target.oid = c.confrelid
    where n.nspname = 'public' and c.contype in ('p', 'f')`);
  const shapes = new Map<string, TableShape & { targets: Set<string> }>();
  for (const { table, name } of columnRows) {
    if (NOT_SAVED.has(table)) continue;
    const shape = shapes.get(table) ?? { name: table, primary: [], selfReferences: [], columns: new Set(), targets: new Set() };
    shape.columns.add(name);
    shapes.set(table, shape);
  }
  for (const constraint of constraints) {
    const shape = shapes.get(constraint.table);
    if (!shape) continue;
    if (constraint.kind === "p") shape.primary = constraint.columns;
    else if (constraint.target === constraint.table) shape.selfReferences.push(...constraint.columns);
    else if (constraint.target) shape.targets.add(constraint.target);
  }
  const ordered: TableShape[] = [];
  const placed = new Set<string>();
  const visit = (name: string, path: string[]) => {
    const shape = shapes.get(name);
    if (!shape || placed.has(name)) return;
    if (path.includes(name)) throw new Error(`foreign keys form a cycle through ${name}`);
    for (const target of [...shape.targets].sort()) visit(target, [...path, name]);
    placed.add(name);
    ordered.push(shape);
  };
  for (const name of [...shapes.keys()].sort()) visit(name, []);
  return ordered;
}

const quoted = (name: string) => sql.raw(`"${name.replace(/"/g, '""')}"`);

/**
 * Writes lines to a gzipped stream, waiting whenever it asks to. A failure of the output (a full disk,
 * a reader gone) fails the next write: the backup stops there, never waits forever nor crashes.
 */
function lineWriter(out: Writable) {
  const gzip = createGzip();
  let failure: Error | null = null;
  let ending = false;
  const fail = (error: Error) => {
    failure ??= error;
    gzip.destroy();
  };
  out.on("error", fail);
  gzip.on("error", fail);
  // A reader that leaves before the end closes the output without an error.
  out.once("close", () => {
    if (!ending) fail(new BackupError("La sauvegarde a été interrompue : sa destination s'est fermée avant la fin."));
  });
  gzip.pipe(out);
  return {
    async write(value: unknown) {
      await this.writeRaw(`${JSON.stringify(value)}\n`);
    },
    /** A line already written as JSON: rows come from Postgres that way. */
    async writeRaw(line: string) {
      if (failure) throw failure;
      if (gzip.write(line)) return;
      await new Promise<void>((resolve, reject) => {
        const settle = () => {
          gzip.off("drain", settle);
          gzip.off("close", settle);
          if (failure) reject(failure);
          else resolve();
        };
        gzip.once("drain", settle);
        gzip.once("close", settle);
      });
    },
    /** Gives up: the output is closed as it stands. */
    abort() {
      ending = true;
      gzip.destroy();
      out.destroy();
    },
    async close() {
      if (failure) throw failure;
      ending = true;
      const finished = new Promise<void>((resolve, reject) => {
        // Standard output is never finished: past the end of the compressed data, nothing is left to wait for.
        if (out === process.stdout) gzip.once("end", resolve);
        else out.once("finish", resolve);
        gzip.once("close", () => (failure ? reject(failure) : undefined));
        out.once("error", reject);
      });
      gzip.end();
      return finished;
    },
  };
}

/**
 * Writes everything the instance holds: accounts, workspaces, pages and their content, history,
 * comments, and the uploaded files unless `files` is `null`. The rows are read in one snapshot,
 * consistent even while people keep working; the files it names are copied after it, outside the
 * transaction, which the embedded database would otherwise hold for as long as the copy takes.
 */
export async function writeBackup(db: Db, files: FileStore | null, out: Writable, options: { spoolDir?: string } = {}): Promise<BackupSummary> {
  // The rows are first written to a file of their own, then sent: the embedded database answers
  // nothing else while the snapshot is open, and a reader that takes its time (a slow link, a paused
  // command) would otherwise hold every request of a running server.
  const spool = path.join(options.spoolDir ?? os.tmpdir(), `udon-backup-${randomBytes(8).toString("hex")}.part`);
  try {
    return await writeThrough(db, files, out, spool);
  } finally {
    rmSync(spool, { force: true });
  }
}

type Listed = { id: string; size: number; mime: string; unused: boolean };

/** Writes the header and every table, in one read-only snapshot. Returns the files that snapshot names. */
async function writeSnapshot(db: Db, writer: ReturnType<typeof lineWriter>, summary: BackupSummary, withFiles: boolean): Promise<Listed[]> {
  let listed: Listed[] = [];
  await db.transaction(
    async (trx) => {
      const migration = await appliedMigration(trx as unknown as Db);
      if (migration === null) throw new BackupError("Cette base n'a jamais été préparée par Udon : il n'y a rien à sauvegarder.");
      await writer.write({ udon: "backup", version: BACKUP_FORMAT, createdAt: new Date().toISOString(), migration } satisfies Header);

      const tables = await tablesInOrder(trx as unknown as DbTx);
      for (const { name, primary, selfReferences, columns } of tables) {
        await writer.write({ table: name });
        // A row pointing at another of its table comes after those that point nowhere else: replies
        // after the comment that opens their thread, which points at itself. Threads are one level deep.
        const parentsFirst = selfReferences.map((column) =>
          primary.length === 1 ? sql`coalesce(${quoted(column)} <> ${quoted(primary[0]!)}, false)` : sql`${quoted(column)} is not null`,
        );
        const order = [...parentsFirst, ...primary.map((column) => sql`${quoted(column)}`)];
        const orderBy = order.length > 0 ? sql` order by ${sql.join(order, sql`, `)}` : sql``;
        // A cursor reads the table in parts, inside the snapshot.
        await trx.execute(sql`declare backup_rows no scroll cursor for select row_to_json(t)::text as row from ${quoted(name)} t${orderBy}`);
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
        if (name === "files" && withFiles) {
          // Older schemas have no mark of unused files.
          const unused = columns.has("unused_since") ? sql`unused_since is not null` : sql`false`;
          ({ rows: listed } = await trx.execute<Listed>(
            sql`select id, size, mime, ${unused} as unused from files order by created_at, id`,
          ));
        }
      }
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );

  return listed;
}

async function writeThrough(db: Db, files: FileStore | null, out: Writable, spool: string): Promise<BackupSummary> {
  const writer = lineWriter(createWriteStream(spool, { mode: 0o600 }));
  const summary: BackupSummary = { tables: {}, files: 0, missingFiles: [], damagedFiles: [] };
  let listed: Listed[];
  try {
    listed = await writeSnapshot(db, writer, summary, files !== null);
    await writer.close();
  } catch (error) {
    writer.abort();
    throw error;
  }

  // A backup is gzip members one after the other, which reads as one: the rows, then the files.
  await pipeline(createReadStream(spool), out, { end: false });
  const rest = lineWriter(out);

  // Files never change once stored: those the snapshot names are all there is to copy.
  for (const file of listed) {
    let stream: ReadableStream;
    try {
      stream = await files!.read(file.id);
    } catch (error) {
      // Only a file that is not there is left out. A store that cannot be read (wrong keys, a network
      // down) fails the backup: one quietly without its files would be found out on the day it is needed.
      if (!isMissingFile(error)) {
        // S3 answers 403 for a missing object to a key that may not list the bucket.
        const hint = (error as { status?: number }).status === 403 ? " La clé S3 doit pouvoir lire et lister le bucket (s3:GetObject, s3:ListBucket)." : "";
        throw new BackupError(`Les fichiers n'ont pas pu être lus : ${(error as Error).message}.${hint}`);
      }
      // One found unused may have been removed by the purge since: it is not missed.
      if (!file.unused) summary.missingFiles.push(file.id);
      continue;
    }
    await rest.write({ file: { id: file.id, size: file.size, mime: file.mime } });
    let pending = Buffer.alloc(0);
    let size = 0;
    for await (const part of Readable.fromWeb(stream as import("node:stream/web").ReadableStream<Uint8Array>)) {
      pending = Buffer.concat([pending, part as Buffer]);
      size += (part as Buffer).length;
      while (pending.length >= CHUNK_BYTES) {
        await rest.write({ chunk: pending.subarray(0, CHUNK_BYTES).toString("base64") });
        pending = pending.subarray(CHUNK_BYTES);
      }
    }
    if (pending.length > 0) await rest.write({ chunk: pending.toString("base64") });
    // The size read, which the restore checks: a file cut short in the store comes back as it was.
    await rest.write({ fileEnd: file.id, size });
    if (size !== file.size) summary.damagedFiles.push(file.id);
    summary.files++;
  }
  await rest.write({ end: { tables: summary.tables, files: summary.files, missingFiles: summary.missingFiles, damagedFiles: summary.damagedFiles } });
  await rest.close();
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
  if (!READABLE_FORMATS.has(header.version as number)) throw new BackupError("Cette sauvegarde a été écrite par une version plus récente d'Udon : mettez Udon à jour pour la restaurer.");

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

  const summary: BackupSummary = { tables: {}, files: 0, missingFiles: [], damagedFiles: [] };
  // Files are stored as they come, outside the database: those of a restore that fails go again.
  const stored: string[] = [];

  try {
    await db.transaction(async (trx: DbTx) => {
      let table: string | null = null;
      const columns = new Map<string, string[]>();
      for (let next = await lines.next(); !next.done; next = await lines.next()) {
        const line = next.value;
        if (line.file && typeof line.file === "object") {
          // A file, then its parts, then its end: stored under its own id, a file put twice is the same file.
          const { id, size, mime } = line.file as { id: string; size: number; mime: string };
          const parts: Buffer[] = [];
          for (next = await lines.next(); !next.done && "chunk" in next.value; next = await lines.next()) {
            parts.push(Buffer.from(String(next.value.chunk), "base64"));
          }
          const bytes = Buffer.concat(parts);
          // Since version 2 the end of a file says the size read, which may differ from that of its record.
          const read = next.done ? undefined : typeof next.value.size === "number" ? next.value.size : size;
          if (next.done || next.value.fileEnd !== id || bytes.length !== read) throw new BackupError("La sauvegarde est incomplète : un fichier est coupé.");
          // One already there (the instance being restored over) is not this restore's to take back.
          if (!(await fileExists(files, id))) stored.push(id);
          await files.put(id, bytes, mime);
          summary.files++;
        } else if (typeof line.table === "string") {
          // The schema is at the backup's level: its tables are those that level has.
          const names = await insertableColumns(trx, line.table);
          if (names.length === 0) throw new BackupError(`La sauvegarde contient une table inconnue : ${line.table}.`);
          table = line.table;
          columns.set(table, names);
          summary.tables[table] = 0;
        } else if (Array.isArray(line.rows)) {
          if (table === null) throw new BackupError("La sauvegarde est abîmée : des lignes n'appartiennent à aucune table.");
          const names = columns.get(table)!;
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
          const expected = line.end as { tables: Record<string, number>; files?: number; missingFiles?: string[]; damagedFiles?: string[] };
          for (const [name, count] of Object.entries(expected.tables)) {
            if ((summary.tables[name] ?? 0) !== count) throw new BackupError(`La sauvegarde est incomplète : la table ${name} n'a pas toutes ses lignes.`);
          }
          if (expected.files !== undefined && expected.files !== summary.files) throw new BackupError("La sauvegarde est incomplète : des fichiers manquent.");
          summary.missingFiles = expected.missingFiles ?? [];
          summary.damagedFiles = expected.damagedFiles ?? [];
          await resetSequences(trx);
          return;
        } else {
          throw new BackupError("La sauvegarde est abîmée : une ligne n'a pas la forme attendue.");
        }
      }
      throw new BackupError("La sauvegarde est incomplète : elle s'arrête avant sa fin.");
    });
  } catch (error) {
    await Promise.all(stored.map((id) => files.remove(id).catch(() => undefined)));
    throw error;
  }

  try {
    await migrateTo(db, migrationsDir);
  } catch (error) {
    throw new NotUpgradedError(
      `Les données sont restaurées, mais leur mise à niveau a échoué (${(error as Error).message}) : le serveur la retentera à son démarrage.`,
    );
  }
  return summary;
}

/**
 * Whether the store may already hold a file, without reading it. A store that cannot say (an S3 key
 * allowed to read objects but not to list them answers 403 for a missing one) is taken to hold it:
 * a restore that fails then leaves it, rather than remove a file another instance may need.
 */
async function fileExists(files: FileStore, id: string): Promise<boolean> {
  try {
    await (await files.read(id)).cancel();
    return true;
  } catch (error) {
    return !isMissingFile(error);
  }
}

/** The code Postgres gave an error, through the wrapping of either driver. */
function sqlState(error: unknown): string | undefined {
  for (let current = error; current && typeof current === "object"; current = (current as { cause?: unknown }).cause) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
  }
  return undefined;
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
