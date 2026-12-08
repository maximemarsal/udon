import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { createWriteStream, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import type { Duplex } from "node:stream";
import { serve } from "@hono/node-server";
import { WebSocketServer } from "ws";
import { createApp } from "./app";
import { createAuth, getSessionUser, isTrustedOrigin } from "./auth";
import { createCollab } from "./collab";
import type { Config, GoogleSettings, MailSettings } from "./config";
import { writeBackup } from "./backup";
import { openDatabase } from "./db";
import { FILE_PURGE_EVERY_MS, purgeFiles } from "./features/files";
import { removeImportLeftovers } from "./features/imports";
import { indexLinks } from "./features/navigation";
import { purgeNotifications } from "./features/notifications";
import { startReminders } from "./features/reminders";
import { Hub } from "./hub";
import { accountGate } from "./invites";
import { takeLock } from "./local";
import { passwordResetSender } from "./mail/flows";
import { createMailer } from "./mail/outbox";
import { diskStore, s3Store, type S3Settings } from "./storage";
import { JOURNAL_RETENTION_MS, purgeJournal } from "./store";
import { attachSync } from "./sync";
import { createWebhooks } from "./webhooks";

export type ServerOptions = Pick<Config, "port" | "databaseUrl" | "appUrl" | "secret" | "migrationsDir" | "webDist"> & {
  /** `null` keeps the embedded database in memory. */
  dataDir: string | null;
  /** Whether a reverse proxy in front of the server reports the address of the client. Off by default. */
  trustProxy?: boolean;
  /** A bucket for uploaded files; by default they go to `dataDir/files` (a temporary folder without one). */
  s3?: S3Settings | null;
  /** Whether webhooks may call addresses of private networks. Off by default. */
  webhookPrivateNetworks?: boolean;
  /** How mails are sent; none by default. Needs `appUrl`. */
  mail?: MailSettings | null;
  /** Signing in with Google; off by default. Needs `appUrl`. */
  google?: GoogleSettings | null;
};

function toHeaders(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) value.forEach((item) => headers.append(key, item));
    else if (value !== undefined) headers.set(key, value);
  }
  return headers;
}

function reject(socket: Duplex, status: string): void {
  socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

/** How long the body of one request may take to arrive. */
const REQUEST_TIMEOUT_MS = 2 * 60 * 60 * 1000;

/** How many backups taken before an upgrade are kept, the most recent ones. */
const UPGRADE_BACKUPS_KEPT = 5;

/**
 * Saves the database before migrations change it, in `DATA_DIR/backups`. Files are left out: no
 * migration touches them, and they can weigh far more than the rest.
 */
async function backupBeforeUpgrade(db: Parameters<typeof writeBackup>[0], dataDir: string): Promise<void> {
  const folder = path.join(dataDir, "backups");
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `avant-mise-a-jour-${new Date().toISOString().replace(/[:.]/g, "-")}.udon`);
  // Written aside, then named: a backup cut short by a crash is never taken for one, nor kept in place of a good one.
  const partial = `${file}.partial`;
  try {
    await writeBackup(db, null, createWriteStream(partial, { mode: 0o600 }));
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
  renameSync(partial, file);
  console.log(`Sauvegarde de la base avant la mise à jour : ${file}`);
  const complete = readdirSync(folder).filter((name) => name.startsWith("avant-mise-a-jour-") && name.endsWith(".udon"));
  for (const name of complete.sort().slice(0, -UPGRADE_BACKUPS_KEPT)) rmSync(path.join(folder, name));
}

export async function startServer(options: ServerOptions) {
  // The embedded database belongs to one process: a second server on the same folder would corrupt it.
  const embeddedDir = options.databaseUrl ? null : options.dataDir;
  // Taken before the database opens, so that no `udon` command opens it too while it migrates.
  const lock = embeddedDir ? await takeLock(embeddedDir) : null;
  const dataDir = options.dataDir;
  let database: Awaited<ReturnType<typeof openDatabase>>;
  try {
    database = await openDatabase({ ...options, beforeUpgrade: dataDir ? (db) => backupBeforeUpgrade(db, dataDir) : undefined });
  } catch (error) {
    lock?.release();
    throw error;
  }
  const { db } = database;
  const mailer = createMailer({ db, settings: options.mail ?? null, appUrl: options.appUrl });
  const auth = createAuth(db, {
    ...options,
    accountGate: accountGate(db),
    sendPasswordReset: mailer.enabled && options.appUrl ? passwordResetSender(db, mailer, options.appUrl) : undefined,
  });
  const hub = new Hub();
  const collab = createCollab({ db, auth, hub });
  const files = options.s3 ? s3Store(options.s3) : diskStore(path.join(options.dataDir ?? path.join(os.tmpdir(), "udon-files"), "files"));
  const webhooks = createWebhooks({ db, hub, privateNetworks: options.webhookPrivateNetworks ?? false });
  const app = createApp({ db, auth, hub, collab, files, webhooks, mailer, config: options, localToken: () => lock?.token ?? null });

  const syncWss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  const collabWss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
  attachSync(syncWss, { db, hub });

  // The journal is kept as long as a tab may stay away and catch up; older entries are removed
  // a minute after start, then four times a day, with old notifications. Unused files are looked for
  // once a day: that reads every body. Stopping the server stops a purge between two batches.
  let purging: Promise<unknown> = Promise.resolve();
  const stopping = new AbortController();
  let lastFilePurge = 0;
  const purge = () => {
    purging = purging
      .then(() => purgeJournal(db, new Date(Date.now() - JOURNAL_RETENTION_MS)))
      .catch((error: unknown) => console.error("journal purge failed", error))
      .then(() => purgeNotifications(db))
      .catch((error: unknown) => console.error("notification purge failed", error))
      .then(async () => {
        if (Date.now() - lastFilePurge < FILE_PURGE_EVERY_MS || stopping.signal.aborted) return;
        lastFilePurge = Date.now();
        await purgeFiles(db, files, { signal: stopping.signal, live: () => collab.openStates() });
      })
      .catch((error: unknown) => {
        if (!stopping.signal.aborted) console.error("file purge failed", error);
      })
      .then(() => removeImportLeftovers(options.dataDir))
      .catch((error: unknown) => console.error("import leftovers removal failed", error));
  };
  const remindersSweep = startReminders({ db, hub });
  const firstPurge = setTimeout(purge, 60_000);
  const purges = setInterval(purge, 6 * 60 * 60 * 1000);
  firstPurge.unref();
  purges.unref();
  // Bodies stored before links were kept are read once, in the background, for backlinks.
  const indexing = indexLinks(db, stopping.signal)
    .then((count) => {
      if (count > 0) console.log(`Liens indexés pour ${count} page(s).`);
    })
    .catch((error: unknown) => {
      if (!stopping.signal.aborted) console.error("link indexing failed", error);
    });

  const http = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const server = serve(
      // A request may take its time to arrive: a Notion export of a gigabyte, sent over an ordinary
      // connection, takes longer than Node's default five minutes. Headers still have to come quickly.
      { fetch: app.fetch, port: options.port, hostname: "0.0.0.0", serverOptions: { requestTimeout: REQUEST_TIMEOUT_MS } },
      () => resolve(server),
    );
  });

  // One port for everything: HTTP, the data channel and the text channel.
  http.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    // Anyone can send a handshake: nothing in it may throw out of this listener.
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      const headers = toHeaders(request);
      if (!isTrustedOrigin(headers, options.appUrl)) return reject(socket, "403 Forbidden");

      if (url.pathname === "/api/sync") {
        getSessionUser(auth, headers)
          .then((user) => {
            if (!user) return reject(socket, "401 Unauthorized");
            syncWss.handleUpgrade(request, socket, head, (ws) => syncWss.emit("connection", ws, request, user.id));
          })
          .catch(() => reject(socket, "500 Internal Server Error"));
        return;
      }

      if (url.pathname === "/api/collab") {
        // Authentication happens per document, inside the collaboration protocol.
        const webRequest = new Request(`http://localhost${url.pathname}${url.search}`, { headers });
        collabWss.handleUpgrade(request, socket, head, (ws) => collab.handle(ws, webRequest));
        return;
      }

      reject(socket, "404 Not Found");
    } catch {
      reject(socket, "400 Bad Request");
    }
  });

  const port = (http.address() as AddressInfo).port;
  lock?.listening(port);

  return {
    port,
    db,
    /** The authentication library, as the routes use it. */
    auth,
    databaseKind: database.kind,
    /** Where uploaded files are kept. */
    files,
    webhooks,
    mailer,
    async close() {
      clearTimeout(firstPurge);
      clearInterval(purges);
      // Writers go first, so that nothing is typed while the pages are saved, then every page waiting
      // to be saved is written, those their last reader just left included: before anything else, as
      // a stop may not wait long. A purge under way stops at its next batch.
      collabWss.close();
      for (const ws of collabWss.clients) ws.terminate();
      await new Promise((resolve) => setImmediate(resolve));
      await collab.flush();
      stopping.abort();
      await purging;
      await indexing;
      await remindersSweep.close();
      for (const ws of syncWss.clients) ws.terminate();
      syncWss.close();
      await new Promise<void>((resolve) => http.close(() => resolve()));
      await webhooks.close();
      await mailer.close();
      await database.close();
      lock?.release();
    },
  };
}
