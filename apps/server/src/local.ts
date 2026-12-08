import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import type { Hono } from "hono";
import { writeBackup } from "./backup";
import type { Db } from "./db";
import { ApiError } from "./errors";
import type { FileStore } from "./storage";

/**
 * The embedded database belongs to one process. A running server says so in `DATA_DIR/udon.lock`,
 * with its port and a token only processes that can read the data folder know. The `udon` command
 * uses them to ask the running server for a backup rather than opening the database behind its back,
 * and a second server refuses to start on the same folder.
 */
interface Lock {
  pid: number;
  port: number;
  token: string;
}

const lockPath = (dataDir: string) => path.join(dataDir, "udon.lock");

export function readLock(dataDir: string): Lock | null {
  try {
    const lock = JSON.parse(readFileSync(lockPath(dataDir), "utf8")) as Partial<Lock>;
    return typeof lock.port === "number" && typeof lock.token === "string" && typeof lock.pid === "number" ? (lock as Lock) : null;
  } catch {
    return null;
  }
}

/** Whether the server that wrote the lock answers on its port. */
export async function lockHolderAnswers(lock: Lock): Promise<boolean> {
  if (lock.port <= 0) return false;
  try {
    const response = await fetch(`http://127.0.0.1:${lock.port}/api/local/ping`, {
      headers: { authorization: `Bearer ${lock.token}` },
      signal: AbortSignal.timeout(3_000),
    });
    return response.status === 204;
  } catch {
    return false;
  }
}

/**
 * Whether the process that wrote the lock may still hold the database. One that answers does; one
 * that does not answer yet (it is opening the database, or migrating it) does too while its process
 * lives. Our own process id in a lock is one a previous container left: every container starts its
 * server under the same id.
 */
export async function lockHolderRunning(lock: Lock): Promise<boolean> {
  if (await lockHolderAnswers(lock)) return true;
  if (lock.pid === process.pid) return false;
  try {
    process.kill(lock.pid, 0);
    return true;
  } catch (error) {
    // Another user's process is alive too: only "no such process" frees the folder.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export class DataDirInUseError extends Error {}

function inUse(dataDir: string, lock: Lock): string {
  return `Un serveur Udon utilise déjà ce dossier de données (${dataDir}, processus ${lock.pid}). Arrêtez-le d'abord ; s'il est déjà arrêté, supprimez ${lockPath(dataDir)}.`;
}

/** Refuses to open a data folder a running server already uses. A lock left by a server that stopped is taken over. */
export async function assertDataDirFree(dataDir: string): Promise<void> {
  const lock = readLock(dataDir);
  if (lock && (await lockHolderRunning(lock))) throw new DataDirInUseError(inUse(dataDir, lock));
}

/**
 * Takes the folder, before the database is opened: from then on the `udon` command keeps away from it.
 * The port is told once the server listens; until then the lock names none.
 */
export function writeLock(dataDir: string, port = 0): { token: string; listening(port: number): void; release(): void } {
  const token = randomBytes(32).toString("base64url");
  const write = (at: number) => writeFileSync(lockPath(dataDir), JSON.stringify({ pid: process.pid, port: at, token } satisfies Lock), { mode: 0o600 });
  write(port);
  return {
    token,
    listening: write,
    release() {
      // Only its own lock: another server may have taken over a folder this one no longer held.
      if (readLock(dataDir)?.token === token && existsSync(lockPath(dataDir))) rmSync(lockPath(dataDir));
    },
  };
}

function sameToken(given: string | undefined, expected: string): boolean {
  const a = Buffer.from(given ?? "");
  const b = Buffer.from(`Bearer ${expected}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** What the `udon` command asks of a running server. A wrong or missing token is told nothing exists here. */
export function registerLocalRoutes(app: Hono, deps: { db: Db; files: FileStore; token: () => string | null }): void {
  app.use("/api/local/*", async (c, next) => {
    const token = deps.token();
    if (!token || !sameToken(c.req.header("authorization"), token)) throw new ApiError(404, "Introuvable.");
    await next();
  });

  app.get("/api/local/ping", (c) => c.body(null, 204));

  app.get("/api/local/backup", (c) => {
    const out = new PassThrough();
    // A failure half-way cuts the stream: the backup then lacks its last line, and no restore accepts it.
    writeBackup(deps.db, deps.files, out).catch((error: unknown) => {
      console.error("backup failed", error);
      out.destroy(error instanceof Error ? error : new Error(String(error)));
    });
    return new Response(Readable.toWeb(out) as ReadableStream, { headers: { "content-type": "application/gzip" } });
  });
}
