import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import type { Hono } from "hono";
import { disableTwoFactor } from "./auth";
import { writeBackup } from "./backup";
import type { Db } from "./db";
import { ApiError } from "./errors";
import type { FileStore } from "./storage";

/**
 * The embedded database belongs to one process. A process that opens it takes `DATA_DIR/udon.lock`
 * first, with a token only processes that can read the data folder know, and a running server adds
 * its port. The `udon` command uses them to ask the running server for a backup rather than opening
 * the database behind its back; a second server, or a restore, refuses the folder.
 *
 * Whether the holder still runs: on the same machine (the same container), by its process, the
 * machine not having restarted since; from another container sharing the volume, where neither its
 * process nor its port can be seen, by the time it last wrote the lock, every half minute.
 */
interface Lock {
  pid: number;
  port: number;
  token: string;
  /** The machine, or container, of the holder. */
  host: string;
  /** When that machine started, in minutes: a process id from before a restart names another process. */
  boot: number;
  /** When the holder last said it runs. */
  at: number;
}

const HEARTBEAT_MS = 30_000;
const STALE_MS = 3 * 60_000;

const lockPath = (dataDir: string) => path.join(dataDir, "udon.lock");
/** The locks this process holds: a lock with its process id and another token is one a previous container left. */
const heldHere = new Set<string>();
const bootMinute = () => Math.round((Date.now() - os.uptime() * 1000) / 60_000);

export function readLock(dataDir: string): Lock | null {
  try {
    const lock = JSON.parse(readFileSync(lockPath(dataDir), "utf8")) as Partial<Lock>;
    if (typeof lock.port !== "number" || typeof lock.token !== "string" || typeof lock.pid !== "number") return null;
    // A lock written before the host was recorded: taken for one of this machine.
    return { host: os.hostname(), boot: bootMinute(), at: 0, ...lock } as Lock;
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
 * Whether the process that wrote the lock may still hold the database. One that answers does. One
 * that does not answer yet (it is opening the database, or migrating it) does too while its process
 * lives. Our own process id in a lock this process does not hold is one a previous container left:
 * a container starts its server under the same id every time.
 */
export async function lockHolderRunning(lock: Lock): Promise<boolean> {
  if (await lockHolderAnswers(lock)) return true;
  if (lock.host !== os.hostname()) return Date.now() - lock.at < STALE_MS;
  if (Math.abs(lock.boot - bootMinute()) > 1) return false;
  if (lock.pid === process.pid) return heldHere.has(lock.token);
  try {
    process.kill(lock.pid, 0);
    return true;
  } catch (error) {
    // Another user's process is alive too: only "no such process" frees the folder.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export class DataDirInUseError extends Error {}

function inUse(dataDir: string, lock: Lock | null): string {
  const who = lock ? (lock.host === os.hostname() ? `processus ${lock.pid}` : `machine ou conteneur ${lock.host}`) : "un autre processus";
  return `Un serveur Udon utilise déjà ce dossier de données (${dataDir}, ${who}). Arrêtez-le d'abord ; s'il est déjà arrêté, supprimez ${lockPath(dataDir)}.`;
}

/** Writes a file whole, under its name only once complete: a reader never sees half a lock. */
function writeWhole(file: string, content: string, replace: boolean): void {
  const partial = `${file}.${randomBytes(6).toString("hex")}`;
  writeFileSync(partial, content, { mode: 0o600 });
  try {
    // A link is refused when the name is taken: of two processes taking the folder at once, one wins.
    if (replace) renameSync(partial, file);
    else linkSync(partial, file);
  } finally {
    rmSync(partial, { force: true });
  }
}

export interface LockHandle {
  token: string;
  /** Tells the port, once the server listens. */
  listening(port: number): void;
  release(): void;
}

/**
 * Takes the folder, before the database is opened, or refuses it to a holder that still runs. A lock
 * its holder left behind is taken over. Kept fresh until released.
 */
export async function takeLock(dataDir: string): Promise<LockHandle> {
  mkdirSync(dataDir, { recursive: true });
  const token = randomBytes(32).toString("base64url");
  let port = 0;
  const content = () => JSON.stringify({ pid: process.pid, port, token, host: os.hostname(), boot: bootMinute(), at: Date.now() } satisfies Lock);
  for (let attempt = 0; ; attempt++) {
    try {
      writeWhole(lockPath(dataDir), content(), false);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const lock = readLock(dataDir);
      if (attempt >= 2 || (lock && (await lockHolderRunning(lock)))) throw new DataDirInUseError(inUse(dataDir, lock));
      // Removed only if it is still the one found stale: another process may have just taken the folder.
      if (readLock(dataDir)?.token === lock?.token) rmSync(lockPath(dataDir), { force: true });
    }
  }
  heldHere.add(token);
  const ours = () => readLock(dataDir)?.token === token;
  const refresh = () => {
    if (ours()) writeWhole(lockPath(dataDir), content(), true);
  };
  const heartbeat = setInterval(() => {
    try {
      refresh();
    } catch (error) {
      console.error("data folder lock could not be refreshed", error);
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();
  return {
    token,
    listening(at) {
      port = at;
      refresh();
    },
    release() {
      clearInterval(heartbeat);
      heldHere.delete(token);
      // Only its own lock: another process may have taken over a folder this one no longer held.
      if (ours() && existsSync(lockPath(dataDir))) rmSync(lockPath(dataDir));
    },
  };
}

function sameToken(given: string | undefined, expected: string): boolean {
  const a = Buffer.from(given ?? "");
  const b = Buffer.from(`Bearer ${expected}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** What the `udon` command asks of a running server. A wrong or missing token is told nothing exists here. */
export function registerLocalRoutes(
  app: Hono,
  deps: { db: Db; files: FileStore; token: () => string | null; spoolDir?: string; resetToken?: (email: string) => Promise<string | null> },
): void {
  app.use("/api/local/*", async (c, next) => {
    const token = deps.token();
    if (!token || !sameToken(c.req.header("authorization"), token)) throw new ApiError(404, "Introuvable.");
    await next();
  });

  app.get("/api/local/ping", (c) => c.body(null, 204));

  // A link to choose a new password, for `udon reset-password`: the operator, who can read the data folder, hands it over.
  app.post("/api/local/reset-password", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { email?: unknown } | null;
    if (typeof body?.email !== "string" || !deps.resetToken) throw new ApiError(400, "Requête invalide.");
    return c.json({ token: await deps.resetToken(body.email) });
  });

  // For `udon disable-2fa`: somebody lost the phone with their authenticator app, and its backup codes.
  app.post("/api/local/disable-2fa", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { email?: unknown } | null;
    if (typeof body?.email !== "string") throw new ApiError(400, "Requête invalide.");
    return c.json({ outcome: await disableTwoFactor(deps.db, body.email) });
  });

  app.get("/api/local/backup", (c) => {
    const out = new PassThrough();
    // A failure half-way cuts the stream: the backup then lacks its last line, and no restore accepts it.
    writeBackup(deps.db, deps.files, out, { spoolDir: deps.spoolDir }).catch((error: unknown) => {
      console.error("backup failed", error);
      out.destroy(error instanceof Error ? error : new Error(String(error)));
    });
    return new Response(Readable.toWeb(out) as ReadableStream, { headers: { "content-type": "application/gzip" } });
  });
}
