import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { Readable, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { BackupError, restoreBackup, writeBackup, type BackupSummary } from "./backup";
import type { Config } from "./config";
import { holdsData, openDatabase } from "./db";
import { assertDataDirFree, lockHolderAnswers, lockHolderRunning, readLock, writeLock } from "./local";
import { diskStore, s3Store, type FileStore } from "./storage";

/** Messages go to the error output: the standard output may be the backup itself. */
const say = (text: string) => process.stderr.write(`${text}\n`);

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");

function fileStore(config: Config): FileStore {
  return config.s3 ? s3Store(config.s3) : diskStore(path.join(config.dataDir, "files"));
}

function describe(summary: BackupSummary): string {
  const rows = Object.values(summary.tables).reduce((total, count) => total + count, 0);
  const count = (n: number, word: string) => `${n} ${word}${n > 1 ? "s" : ""}`;
  return `${count(summary.tables.pages ?? 0, "page")}, ${count(rows, "ligne")} en tout, ${count(summary.files, "fichier")}`;
}

/** Reads a written backup to its last line: one cut short is reported now, not on the day it is needed. */
async function checkBackup(file: string): Promise<BackupSummary> {
  const lines = createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Number.POSITIVE_INFINITY });
  let end: Partial<BackupSummary> | null = null;
  for await (const line of lines) {
    if (line.startsWith('{"end":')) end = (JSON.parse(line) as { end: Partial<BackupSummary> }).end;
  }
  if (!end?.tables) throw new BackupError("La sauvegarde écrite est incomplète.");
  return { tables: end.tables, files: end.files ?? 0, missingFiles: end.missingFiles ?? [] };
}

/**
 * `udon backup [fichier | -]`: everything the instance holds, in one file (by default in
 * `DATA_DIR/backups`), or on the standard output with `-`. Works while the server runs: with the
 * embedded database, the running server writes it. The file is written aside and named once it is
 * checked whole: half a backup is never found under a backup's name.
 */
export async function backupCommand(config: Config, target: string | undefined): Promise<void> {
  const toStdout = target === "-";
  const file = toStdout ? null : path.resolve(target ?? path.join(config.dataDir, "backups", `udon-${stamp()}.udon`));
  if (file) mkdirSync(path.dirname(file), { recursive: true });
  const partial = file ? `${file}.partial` : null;
  const out: Writable = partial ? createWriteStream(partial, { mode: 0o600 }) : process.stdout;

  let summary: BackupSummary;
  try {
    await writeTo(config, out, toStdout);
    if (!partial) return;
    summary = await checkBackup(partial);
  } catch (error) {
    if (partial) {
      out.destroy();
      rmSync(partial, { force: true });
    }
    throw error;
  }
  renameSync(partial, file!);
  for (const id of summary.missingFiles) say(`Attention : le fichier ${id} est référencé mais absent du stockage.`);
  say(`Sauvegarde écrite dans ${file} (${describe(summary)}).`);
}

async function writeTo(config: Config, out: Writable, toStdout: boolean): Promise<void> {
  const lock = config.databaseUrl ? null : readLock(config.dataDir);
  if (lock && (await lockHolderRunning(lock))) {
    // A server that is still opening or migrating the database cannot be asked yet, nor bypassed.
    if (!(await lockHolderAnswers(lock))) throw new BackupError("Le serveur démarre ou ne répond pas : réessayez dans un instant.");
    const response = await fetch(`http://127.0.0.1:${lock.port}/api/local/backup`, { headers: { authorization: `Bearer ${lock.token}` } });
    if (!response.ok || !response.body) throw new BackupError("Le serveur en marche n'a pas pu écrire la sauvegarde.");
    await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>), out, { end: !toStdout });
  } else {
    // Opened as it is: a backup never changes the schema it saves.
    const database = await openDatabase({ ...config, migrate: false });
    try {
      const summary = await writeBackup(database.db, fileStore(config), out);
      if (toStdout) for (const id of summary.missingFiles) say(`Attention : le fichier ${id} est référencé mais absent du stockage.`);
    } finally {
      await database.close();
    }
  }
}

/**
 * `udon restore <fichier | -> [--replace]`: puts a backup back into an empty database, the server
 * stopped. With the embedded database the backup goes into a new folder, which takes the place of the
 * current one only once the restore has succeeded: a restore that fails leaves everything as it was.
 * `--replace` is needed when the current one holds data; it is then moved aside, never deleted.
 */
export async function restoreCommand(config: Config, source: string | undefined, replace: boolean): Promise<void> {
  if (!source) throw new BackupError("Indiquez le fichier à restaurer, ou - pour lire l'entrée standard.");
  if (source !== "-" && !existsSync(source)) throw new BackupError(`Fichier introuvable : ${source}`);
  const input = () => (source === "-" ? process.stdin : createReadStream(source));

  if (config.databaseUrl) {
    const database = await openDatabase({ ...config, migrate: false });
    try {
      if (await holdsData(database.db)) {
        throw new BackupError("La base de données contient déjà des données : restaurez dans une base vide (voir docs/DEPLOIEMENT.md).");
      }
      const summary = await restoreBackup({ db: database.db, files: fileStore(config), migrationsDir: config.migrationsDir, input: input() });
      say(`Sauvegarde restaurée : ${describe(summary)}.`);
    } finally {
      await database.close();
    }
    return;
  }

  // The folder is taken for the whole restore: a server started meanwhile refuses it.
  await assertDataDirFree(config.dataDir);
  mkdirSync(config.dataDir, { recursive: true });
  const lock = writeLock(config.dataDir);
  try {
    const current = path.join(config.dataDir, "pg");
    if (existsSync(current)) {
      const existing = await openDatabase({ ...config, migrate: false });
      try {
        if ((await holdsData(existing.db)) && !replace) {
          throw new BackupError("La base embarquée contient déjà des données. Relancez avec --replace pour la mettre de côté (elle est déplacée, pas effacée).");
        }
      } finally {
        await existing.close();
      }
    }

    const folder = `pg-restauration-${stamp()}`;
    const fresh = path.join(config.dataDir, folder);
    let summary: BackupSummary;
    try {
      const database = await openDatabase({ ...config, embeddedFolder: folder, migrate: false });
      try {
        summary = await restoreBackup({ db: database.db, files: fileStore(config), migrationsDir: config.migrationsDir, input: input() });
      } finally {
        await database.close();
      }
    } catch (error) {
      rmSync(fresh, { recursive: true, force: true });
      throw error;
    }

    if (existsSync(current)) {
      const aside = path.join(config.dataDir, `pg-avant-restauration-${stamp()}`);
      renameSync(current, aside);
      say(`Base précédente mise de côté dans ${aside}.`);
    }
    renameSync(fresh, current);
    say(`Sauvegarde restaurée : ${describe(summary)}.`);
  } finally {
    lock.release();
  }
}
