import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { Readable, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { BackupError, restoreBackup, writeBackup, type BackupSummary } from "./backup";
import type { Config } from "./config";
import { holdsData, openDatabase } from "./db";
import { lockHolderRunning, readLock } from "./local";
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
  type End = { tables: Record<string, number>; files: number };
  const ends: End[] = [];
  for await (const line of lines) {
    if (line.startsWith('{"end":')) ends.push((JSON.parse(line) as { end: End }).end);
  }
  const end = ends.at(-1);
  if (!end) throw new BackupError("La sauvegarde écrite est incomplète.");
  return { tables: end.tables, files: end.files, missingFiles: [] };
}

/**
 * `udon backup [fichier | -]`: everything the instance holds, in one file (by default in
 * `DATA_DIR/backups`), or on the standard output with `-`. Works while the server runs: with the
 * embedded database, the running server writes it.
 */
export async function backupCommand(config: Config, target: string | undefined): Promise<void> {
  const toStdout = target === "-";
  const file = toStdout ? null : path.resolve(target ?? path.join(config.dataDir, "backups", `udon-${stamp()}.udon`));
  if (file) mkdirSync(path.dirname(file), { recursive: true });
  const out: Writable = file ? createWriteStream(file, { mode: 0o600 }) : process.stdout;

  try {
    await writeTo(config, out, toStdout);
  } catch (error) {
    // Half a backup is worse than none: it would be taken for one.
    if (file) {
      out.destroy();
      rmSync(file, { force: true });
    }
    throw error;
  }
  if (file) say(`Sauvegarde écrite dans ${file} (${describe(await checkBackup(file))}).`);
}

async function writeTo(config: Config, out: Writable, toStdout: boolean): Promise<void> {
  const lock = config.databaseUrl ? null : readLock(config.dataDir);
  if (lock && (await lockHolderRunning(lock))) {
    const response = await fetch(`http://127.0.0.1:${lock.port}/api/local/backup`, { headers: { authorization: `Bearer ${lock.token}` } });
    if (!response.ok || !response.body) throw new BackupError("Le serveur en marche n'a pas pu écrire la sauvegarde.");
    await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>), out, { end: !toStdout });
  } else {
    // Opened as it is: a backup never changes the schema it saves.
    const database = await openDatabase({ ...config, migrate: false });
    try {
      const summary = await writeBackup(database.db, fileStore(config), out);
      for (const id of summary.missingFiles) say(`Attention : le fichier ${id} est référencé mais absent du stockage.`);
    } finally {
      await database.close();
    }
  }
}

/**
 * `udon restore <fichier | -> [--replace]`: puts a backup back into an empty database, the server
 * stopped. With the embedded database, `--replace` first moves the current one aside, never deletes it.
 */
export async function restoreCommand(config: Config, source: string | undefined, replace: boolean): Promise<void> {
  if (!source) throw new BackupError("Indiquez le fichier à restaurer, ou - pour lire l'entrée standard.");
  if (source !== "-" && !existsSync(source)) throw new BackupError(`Fichier introuvable : ${source}`);
  const lock = config.databaseUrl ? null : readLock(config.dataDir);
  if (lock && (await lockHolderRunning(lock))) throw new BackupError("Le serveur est en marche : arrêtez-le avant de restaurer.");

  let database = await openDatabase({ ...config, migrate: false });
  try {
    if (await holdsData(database.db)) {
      if (config.databaseUrl || !replace) {
        throw new BackupError(
          config.databaseUrl
            ? "La base de données contient déjà des données : restaurez dans une base vide (voir docs/DEPLOIEMENT.md)."
            : "La base embarquée contient déjà des données. Relancez avec --replace pour la mettre de côté (elle est déplacée, pas effacée).",
        );
      }
      await database.close();
      const aside = path.join(config.dataDir, `pg-avant-restauration-${stamp()}`);
      renameSync(path.join(config.dataDir, "pg"), aside);
      say(`Base actuelle mise de côté dans ${aside}.`);
      database = await openDatabase({ ...config, migrate: false });
    }
    const input = source === "-" ? process.stdin : createReadStream(source);
    const summary = await restoreBackup({ db: database.db, files: fileStore(config), migrationsDir: config.migrationsDir, input });
    say(`Sauvegarde restaurée : ${describe(summary)}.`);
  } finally {
    await database.close();
  }
}
