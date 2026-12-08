import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { Readable, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { createAuth, disableTwoFactor, passwordResetToken } from "./auth";
import { BackupError, NotUpgradedError, restoreBackup, writeBackup, type BackupSummary } from "./backup";
import type { Config } from "./config";
import { holdsData, openDatabase, type Db } from "./db";
import { DataDirInUseError, lockHolderAnswers, readLock, takeLock } from "./local";
import { diskStore, s3Store, type FileStore } from "./storage";

/** A command that cannot do what it was asked: its message is all there is to say. */
export class CommandError extends Error {}

/** Messages go to the error output: the standard output may be the backup itself. */
const say = (text: string) => process.stderr.write(`${text}\n`);

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");

function fileStore(config: Config): FileStore {
  return config.s3 ? s3Store(config.s3) : diskStore(path.join(config.dataDir, "files"));
}

/** What a backup could not save as its records say. */
function warn(summary: BackupSummary): void {
  for (const id of summary.missingFiles) say(`Attention : le fichier ${id} est référencé mais absent du stockage.`);
  for (const id of summary.damagedFiles) say(`Attention : le fichier ${id} n'a pas, dans le stockage, la taille enregistrée : il est sauvegardé tel quel.`);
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
  return { tables: end.tables, files: end.files ?? 0, missingFiles: end.missingFiles ?? [], damagedFiles: end.damagedFiles ?? [] };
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
  warn(summary);
  say(`Sauvegarde écrite dans ${file} (${describe(summary)}).`);
}

async function writeTo(config: Config, out: Writable, toStdout: boolean): Promise<void> {
  if (config.databaseUrl) {
    await writeDirectly(config, out, toStdout);
    return;
  }
  // The embedded database: asked of the server that holds it, or opened here, the folder taken meanwhile.
  const lock = readLock(config.dataDir);
  if (lock && (await lockHolderAnswers(lock))) {
    const response = await fetch(`http://127.0.0.1:${lock.port}/api/local/backup`, { headers: { authorization: `Bearer ${lock.token}` } });
    if (!response.ok || !response.body) throw new BackupError("Le serveur en marche n'a pas pu écrire la sauvegarde.");
    await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>), out, { end: !toStdout });
    return;
  }
  let held: Awaited<ReturnType<typeof takeLock>>;
  try {
    held = await takeLock(config.dataDir);
  } catch (error) {
    if (!(error instanceof DataDirInUseError)) throw error;
    throw new BackupError(
      "Un serveur utilise ce dossier de données mais ne répond pas d'ici : il démarre (réessayez dans un instant), ou il tourne dans un autre conteneur (lancez la commande dans le sien, par docker exec).",
    );
  }
  try {
    await writeDirectly(config, out, toStdout);
  } finally {
    held.release();
  }
}

async function writeDirectly(config: Config, out: Writable, toStdout: boolean): Promise<void> {
  // Opened as it is: a backup never changes the schema it saves.
  const database = await openDatabase({ ...config, migrate: false });
  try {
    const summary = await writeBackup(database.db, fileStore(config), out, { spoolDir: config.dataDir });
    if (toStdout) warn(summary);
  } finally {
    await database.close();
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
      warn(summary);
      say(`Sauvegarde restaurée : ${describe(summary)}.`);
    } finally {
      await database.close();
    }
    return;
  }

  // The folder is taken for the whole restore: a server started meanwhile refuses it.
  const lock = await takeLock(config.dataDir);
  try {
    const current = path.join(config.dataDir, "pg");
    // With --replace the current database is not even opened: it may be the damaged one being replaced.
    if (existsSync(current) && !replace) {
      let holds: boolean;
      try {
        const existing = await openDatabase({ ...config, migrate: false });
        try {
          holds = await holdsData(existing.db);
        } finally {
          await existing.close();
        }
      } catch (error) {
        throw new BackupError(`La base embarquée actuelle ne s'ouvre pas (${(error as Error).message}). Relancez avec --replace pour la mettre de côté.`);
      }
      if (holds) throw new BackupError("La base embarquée contient déjà des données. Relancez avec --replace pour la mettre de côté (elle est déplacée, pas effacée).");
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
      // The new folder is gone: nothing changed, whatever step failed.
      if (error instanceof NotUpgradedError) throw new BackupError("La mise à niveau de la sauvegarde restaurée a échoué : rien n'a changé.");
      throw error;
    }

    if (existsSync(current)) {
      const aside = path.join(config.dataDir, `pg-avant-restauration-${stamp()}`);
      renameSync(current, aside);
      say(`Base précédente mise de côté dans ${aside}.`);
    }
    renameSync(fresh, current);
    warn(summary);
    say(`Sauvegarde restaurée : ${describe(summary)}.`);
  } finally {
    lock.release();
  }
}

/**
 * `udon reset-password <e-mail>`: prints a link to choose a new password for that account, working
 * one hour and once, for an instance that sends no mails, or a person who no longer receives them.
 * Whoever runs it can read the data folder: they could do anything already.
 */
/**
 * Runs an operation on the accounts: through the running server when one holds the data folder, which
 * alone may open an embedded database; on the database directly otherwise. Gives the address of the
 * instance too, for links.
 */
async function onAccounts<T>(config: Config, route: string, body: unknown, direct: (db: Db) => Promise<T>): Promise<{ result: T; base: string }> {
  const lock = config.databaseUrl ? null : readLock(config.dataDir);
  if (lock && (await lockHolderAnswers(lock))) {
    const response = await fetch(`http://127.0.0.1:${lock.port}/api/local/${route}`, {
      method: "POST",
      headers: { authorization: `Bearer ${lock.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new CommandError("Le serveur en marche n'a pas pu faire l'opération.");
    return { result: (await response.json()) as T, base: config.appUrl ?? `http://localhost:${lock.port}` };
  }
  let held: Awaited<ReturnType<typeof takeLock>> | null = null;
  if (!config.databaseUrl) {
    try {
      held = await takeLock(config.dataDir);
    } catch (error) {
      if (!(error instanceof DataDirInUseError)) throw error;
      throw new CommandError("Un serveur utilise ce dossier de données mais ne répond pas d'ici : lancez la commande dans son conteneur (docker exec).");
    }
  }
  try {
    const database = await openDatabase({ ...config, migrate: false });
    try {
      return { result: await direct(database.db), base: config.appUrl ?? `http://localhost:${config.port}` };
    } finally {
      await database.close();
    }
  } finally {
    held?.release();
  }
}

export async function resetPasswordCommand(config: Config, email: string | undefined): Promise<void> {
  if (!email) throw new CommandError("Indiquez l'adresse e-mail du compte : udon reset-password personne@exemple.fr");
  const { result, base } = await onAccounts(config, "reset-password", { email }, async (db) => ({
    token: await passwordResetToken(createAuth(db, config), email),
  }));
  if (!result.token) throw new CommandError(`Aucun compte n'a l'adresse ${email}.`);
  say(`Lien pour choisir un nouveau mot de passe, valable une heure et une seule fois (les sessions ouvertes du compte seront fermées) :`);
  process.stdout.write(`${base}/reset/${encodeURIComponent(result.token)}\n`);
}

/** For somebody who lost the phone with their authenticator app, and its backup codes. */
export async function disableTwoFactorCommand(config: Config, email: string | undefined): Promise<void> {
  if (!email) throw new CommandError("Indiquez l'adresse e-mail du compte : udon disable-2fa personne@exemple.fr");
  const { result } = await onAccounts(config, "disable-2fa", { email }, async (db) => ({ outcome: await disableTwoFactor(db, email) }));
  if (result.outcome === "unknown") throw new CommandError(`Aucun compte n'a l'adresse ${email}.`);
  say(
    result.outcome === "done"
      ? `La double authentification du compte ${email} est désactivée : son mot de passe suffit pour se connecter. Il peut la réactiver dans « Mon compte ».`
      : `Le compte ${email} n'avait pas de double authentification.`,
  );
}
