import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { createDatabaseOps, newId, positionBetween, treeChannel, type FileRef, type Op } from "@app/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BackupError, restoreBackup, writeBackup } from "../src/backup";
import { appliedMigration, holdsData, knownMigrations, migrateTo, NewerDatabaseError, openDatabase, schema, type Db } from "../src/db";
import { backupCommand, CommandError, resetPasswordCommand, restoreCommand } from "../src/cli";
import { loadConfig } from "../src/config";
import { DataDirInUseError, lockHolderRunning, readLock, takeLock, type LockHandle } from "../src/local";
import { startServer } from "../src/server";
import { diskStore, type FileStore } from "../src/storage";
import { changesSince } from "../src/store";

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(here, "../drizzle");
const scratch = mkdtempSync(path.join(os.tmpdir(), "udon-backup-"));
const secret = "test-secret-test-secret-test-secret";
const email = `backup-${Date.now()}@example.test`;
const password = "correct horse battery";

const serverOptions = (dataDir: string | null, databaseUrl: string | null = null) => ({
  port: 0,
  databaseUrl,
  dataDir,
  appUrl: null,
  secret,
  migrationsDir,
  webDist: null,
});

/** A client with its own cookies, for one server. */
function client(base: string) {
  let cookie = "";
  return async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const init: RequestInit = { method, headers: { origin: base, cookie, ...headers } };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) {
      init.body = JSON.stringify(body);
      (init.headers as Record<string, string>)["content-type"] = "application/json";
    }
    const response = await fetch(base + url, init);
    const setCookie = response.headers.getSetCookie();
    if (setCookie.length > 0) cookie = setCookie.map((value) => value.split(";")[0]).join("; ");
    return response;
  };
}

async function backupOf(db: Db, files: FileStore | null): Promise<Buffer> {
  const out = new PassThrough();
  const parts: Buffer[] = [];
  out.on("data", (part: Buffer) => parts.push(part));
  await writeBackup(db, files, out);
  return Buffer.concat(parts);
}

/** The lines of a backup, to write a changed one with `gzipLines`. */
const linesOf = (backup: Buffer) => gunzipSync(backup).toString("utf8").trimEnd().split("\n");
const gzipLines = (lines: string[]) => gzipSync(`${lines.join("\n")}\n`);

/** Every row of every table, as Postgres writes them in one time zone, in a stable order. */
async function dump(db: Db): Promise<Record<string, unknown[]>> {
  return db.transaction(async (trx) => {
    await trx.execute(sql`set local timezone = 'UTC'`);
    const { rows: tables } = await trx.execute<{ name: string }>(
      sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`,
    );
    const result: Record<string, unknown[]> = {};
    for (const { name } of tables) {
      const { rows } = await trx.execute<{ row: string }>(sql`select row_to_json(t)::text as row from ${sql.raw(`"${name}"`)} t order by 1`);
      result[name] = rows.map(({ row }) => JSON.parse(row) as unknown);
    }
    return result;
  });
}

const fresh = () => openDatabase({ databaseUrl: null, dataDir: null, migrationsDir, migrate: false });
const latest = async () => (await knownMigrations(migrationsDir)).at(-1)!.folderMillis;
const previous = async () => (await knownMigrations(migrationsDir)).at(-2)!.folderMillis;

let source: Awaited<ReturnType<typeof startServer>>;
let call: ReturnType<typeof client>;
let workspaceId = "";
let pageId = "";
let file: FileRef;
let backup: Buffer;

beforeAll(async () => {
  // The source is whatever the other tests run on: the embedded database, or the one of TEST_DATABASE_URL.
  source = await startServer(serverOptions(null, process.env.TEST_DATABASE_URL ?? null));
  call = client(`http://localhost:${source.port}`);
  await call("POST", "/api/auth/sign-up/email", { name: "Sauvegarde", email, password });
  const setup = await call("POST", "/api/setup", { workspaceName: "Sauvegardé" });
  workspaceId = ((await setup.json()) as { workspace: { id: string } }).workspace.id;

  pageId = newId();
  const database = createDatabaseOps({ parentId: null, position: positionBetween(null, null), title: "Clients", titlePropertyName: "Nom", viewName: "Table" });
  const ops: Op[] = [
    { type: "page.create", id: pageId, parentId: null, kind: "page", title: "Devis été", position: positionBetween(null, null) },
    ...database.ops,
    { type: "page.create", id: newId(), parentId: database.databaseId, kind: "page", title: "Société Éléphant", position: positionBetween(null, null) },
  ];
  expect((await call("POST", "/api/tx", { workspaceId, txId: newId(), ops })).status).toBe(200);

  // A reply written before the comment it answers, by id: the order of a backup must not depend on it.
  const thread = (await (await call("POST", `/api/pages/${pageId}/comments`, { body: "À relire", mentions: [] })).json()) as { comment: { id: string } };
  expect((await call("POST", `/api/pages/${pageId}/comments`, { body: "C'est fait", mentions: [], threadId: thread.comment.id })).status).toBe(200);
  await source.db.execute(sql`update comments set id = '00000000-0000-4000-8000-000000000001' where id <> thread_id`);

  const form = new FormData();
  form.append("file", new File([Buffer.alloc(2_500_000, 7), "fin"], "plan.pdf", { type: "application/pdf" }));
  file = ((await (await call("POST", `/api/workspaces/${workspaceId}/files`, form)).json()) as { file: FileRef }).file;

  backup = await backupOf(source.db, source.files);
});

afterAll(async () => {
  await source.close();
});

describe("a backup", () => {
  it("holds every table and file, and says so on its last line", async () => {
    const lines = linesOf(backup).map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines[0]).toMatchObject({ udon: "backup", version: 2, migration: await latest() });
    const end = lines.at(-1)!.end as { tables: Record<string, number>; files: number };
    expect(end.files).toBe(1);
    expect(end.tables).toMatchObject({ user: 1, workspaces: 1, comments: 2 });
    expect(end.tables.pages).toBeGreaterThanOrEqual(4);
    // A file weighing more than one part is cut in parts.
    expect(lines.filter((line) => "chunk" in line)).toHaveLength(3);
    // A reply comes after the comment opening its thread, even when its id sorts first.
    const comments = lines[lines.findIndex((line) => line.table === "comments") + 1]!.rows as { id: string; thread_id: string }[];
    expect(comments.map((comment) => comment.id === comment.thread_id)).toEqual([true, false]);
  });

  it("comes back whole into an empty instance, which then works as before", async () => {
    const dataDir = path.join(scratch, "restored");
    mkdirSync(dataDir);
    const target = await openDatabase({ databaseUrl: null, dataDir, migrationsDir, migrate: false });
    const summary = await restoreBackup({ db: target.db, files: diskStore(path.join(dataDir, "files")), migrationsDir, input: Readable.from(backup) });
    expect(summary.files).toBe(1);

    const before = await dump(source.db);
    const after = await dump(target.db);
    // Each workspace is marked as changed at the restore: open tabs load their data again.
    const withoutMark = (rows: unknown[]) => rows.map((row) => ({ ...(row as object), access_seq: undefined }));
    expect({ ...after, workspaces: withoutMark(after.workspaces!) }).toEqual({ ...before, workspaces: withoutMark(before.workspaces!) });
    const lastBefore = Math.max(0, ...before.changes!.map((row) => (row as { seq: number }).seq));
    expect((after.workspaces as { access_seq: number }[]).every((row) => row.access_seq > lastBefore)).toBe(true);
    await target.close();

    const restored = await startServer(serverOptions(dataDir));
    try {
      const base = `http://localhost:${restored.port}`;
      const again = client(base);
      expect((await again("POST", "/api/auth/sign-in/email", { email, password })).status).toBe(200);
      const snapshot = (await (await again("GET", `/api/workspaces/${workspaceId}/snapshot`)).json()) as { pages: { title: string }[] };
      expect(snapshot.pages.map((page) => page.title)).toEqual(expect.arrayContaining(["Devis été", "Clients"]));
      const comments = (await (await again("GET", `/api/pages/${pageId}/comments`)).json()) as { comments: { body: string }[] };
      expect(comments.comments.map((comment) => comment.body).sort()).toEqual(["C'est fait", "À relire"]);
      const served = await again("GET", file.url);
      expect(served.headers.get("content-type")).toBe("application/pdf");
      expect(Buffer.from(await served.arrayBuffer()).subarray(-3).toString()).toBe("fin");

      // Counters go on after the restored rows: new work is written and journaled past them.
      expect((await again("POST", "/api/tx", { workspaceId, txId: newId(), ops: [{ type: "page.create", id: newId(), parentId: null, kind: "page", title: "Après", position: "a5" }] })).status).toBe(200);
      const journal = await changesSince(restored.db, [workspaceId], [treeChannel(workspaceId)], lastBefore);
      expect(journal?.length).toBeGreaterThan(0);

      // The folder is taken: a second server refuses it, and the command asks this one through its token.
      await expect(startServer(serverOptions(dataDir))).rejects.toBeInstanceOf(DataDirInUseError);
      const lock = readLock(dataDir)!;
      expect(lock.port).toBe(restored.port);
      expect((await fetch(`${base}/api/local/ping`)).status).toBe(404);
      expect((await fetch(`${base}/api/local/ping`, { headers: { authorization: "Bearer faux" } })).status).toBe(404);
      expect((await fetch(`${base}/api/local/ping`, { headers: { authorization: `Bearer ${lock.token}` } })).status).toBe(204);
      const viaServer = Buffer.from(await (await fetch(`${base}/api/local/backup`, { headers: { authorization: `Bearer ${lock.token}` } })).arrayBuffer());
      const copy = await fresh();
      const { rows } = await restored.db.execute<{ count: number }>(sql`select count(*)::int as count from pages`);
      const copied = await restoreBackup({ db: copy.db, files: diskStore(path.join(scratch, "copy-files")), migrationsDir, input: Readable.from(viaServer) });
      expect(copied).toMatchObject({ files: 1, tables: { pages: rows[0]!.count } });
      await copy.close();
    } finally {
      await restored.close();
    }
    expect(existsSync(path.join(dataDir, "udon.lock"))).toBe(false);
  });

  it("of an older version is brought up to date as it is restored", async () => {
    const old = await fresh();
    await migrateTo(old.db, migrationsDir, await previous());
    await accountOfAnOlderVersion(old.db, "ancien", "Ancien", "ancien@example.test");
    const oldBackup = await backupOf(old.db, null);
    await old.close();
    expect(JSON.parse(linesOf(oldBackup)[0]!)).toMatchObject({ migration: await previous() });

    const target = await fresh();
    await restoreBackup({ db: target.db, files: diskStore(path.join(scratch, "old-files")), migrationsDir, input: Readable.from(oldBackup) });
    expect(await appliedMigration(target.db)).toBe(await latest());
    expect((await target.db.select().from(schema.user)).map((row) => row.name)).toEqual(["Ancien"]);
    await target.close();

    // The rows go in at the level they were written at, then go through what came after: here a
    // later version that renames a column, which rows of the latest schema would not fit before it.
    const later = path.join(scratch, "later-migrations");
    cpSync(migrationsDir, later, { recursive: true });
    const journalFile = path.join(later, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalFile, "utf8")) as { entries: { idx: number; when: number; tag: string }[] };
    const last = journal.entries.at(-1)!;
    journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1_000, tag: "9999_rename_name" });
    writeFileSync(journalFile, JSON.stringify(journal));
    writeFileSync(path.join(later, "9999_rename_name.sql"), 'ALTER TABLE "user" RENAME COLUMN "name" TO "full_name";');
    const renamed = await fresh();
    await restoreBackup({ db: renamed.db, files: diskStore(path.join(scratch, "old-files")), migrationsDir: later, input: Readable.from(oldBackup) });
    const { rows } = await renamed.db.execute<{ full_name: string }>(sql`select full_name from "user"`);
    expect(rows.map((row) => row.full_name)).toEqual(["Ancien"]);
    await renamed.close();

    // A database already prepared by this version cannot take it: migrations only go forward.
    const prepared = await fresh();
    await migrateTo(prepared.db, migrationsDir);
    await expect(restoreBackup({ db: prepared.db, files: diskStore(path.join(scratch, "old-files")), migrationsDir, input: Readable.from(oldBackup) })).rejects.toThrow(
      /préparée par une version plus récente/,
    );
    await prepared.close();
  }, 60_000);
});

describe("a restore refuses", () => {
  const attempt = async (input: Buffer, prepare?: (db: Db) => Promise<void>) => {
    const target = await fresh();
    try {
      await prepare?.(target.db);
      const error = await restoreBackup({ db: target.db, files: diskStore(path.join(scratch, "refused-files")), migrationsDir, input: Readable.from(input) }).then(
        () => null,
        (caught: unknown) => caught,
      );
      return { error, restoredAnything: await holdsData(target.db) };
    } finally {
      await target.close();
    }
  };

  it("a database that already holds data", async () => {
    const { error } = await attempt(backup, async (db) => {
      await migrateTo(db, migrationsDir);
      await db.insert(schema.user).values({ id: "déjà", name: "Déjà là", email: "deja@example.test", emailVerified: false, createdAt: new Date(), updatedAt: new Date() });
    });
    expect(error).toBeInstanceOf(BackupError);
    expect((error as Error).message).toMatch(/base vide/);
  });

  it("a backup of a newer version", async () => {
    const lines = linesOf(backup);
    const header = JSON.parse(lines[0]!) as Record<string, unknown>;
    for (const changed of [{ ...header, migration: (await latest()) + 1 }, { ...header, version: 3 }]) {
      const { error, restoredAnything } = await attempt(gzipLines([JSON.stringify(changed), ...lines.slice(1)]));
      expect((error as Error).message).toMatch(/plus récente/);
      expect(restoredAnything).toBe(false);
    }
  });

  it("anything else than a whole backup, and restores nothing of it", async () => {
    const lines = linesOf(backup);
    const cases = {
      "not compressed": Buffer.from("bonjour"),
      "another file": gzipSync("{}\n"),
      "cut inside its compressed data": backup.subarray(0, Math.floor(backup.length * 0.9)),
      "without its last line": gzipLines(lines.slice(0, -1)),
      "with a table cut short": gzipLines(lines.filter((line, index) => !(line.startsWith('{"rows":') && lines[index - 1] === '{"table":"session"}'))),
      "with rows the others contradict": gzipLines(lines.filter((line, index) => !(line.startsWith('{"rows":') && lines[index - 1] === '{"table":"pages"}'))),
      "with a file cut short": gzipLines(lines.filter((line) => line !== lines.find((candidate) => candidate.startsWith('{"chunk":')))),
    };
    for (const [name, input] of Object.entries(cases)) {
      const { error, restoredAnything } = await attempt(input);
      expect(error, name).toBeInstanceOf(BackupError);
      expect(restoredAnything, name).toBe(false);
    }
  }, 60_000);
});

describe("a backup being written", () => {
  it("stops, without waiting forever, when its destination goes away", async () => {
    const out = new PassThrough();
    // A reader that takes a little, then leaves.
    out.once("data", () => out.destroy());
    await expect(writeBackup(source.db, source.files, out)).rejects.toThrow();
  });

  it("fails rather than leave out files the store cannot read", async () => {
    const broken: FileStore = {
      ...source.files,
      read: () => Promise.reject(new Error("accès refusé")),
    };
    await expect(writeBackup(source.db, broken, new PassThrough().resume())).rejects.toThrow(/n'ont pas pu être lus.*accès refusé/);
  });

  it("goes on without a file that is missing, and says which", async () => {
    const missing: FileStore = { ...source.files, read: () => Promise.reject(Object.assign(new Error("absent"), { code: "ENOENT" })) };
    const out = new PassThrough();
    const parts: Buffer[] = [];
    out.on("data", (part: Buffer) => parts.push(part));
    const summary = await writeBackup(source.db, missing, out);
    expect(summary).toMatchObject({ files: 0, missingFiles: [file.id] });
    expect(JSON.parse(linesOf(Buffer.concat(parts)).at(-1)!)).toMatchObject({ end: { files: 0, missingFiles: [file.id] } });
  });
});

describe("a backup and the store", () => {
  it("saves a file cut short in the store as it is, says so, and restores it", async () => {
    const short: FileStore = {
      ...source.files,
      read: async () => new Response("début").body!,
    };
    const out = new PassThrough();
    const parts: Buffer[] = [];
    out.on("data", (part: Buffer) => parts.push(part));
    const summary = await writeBackup(source.db, short, out);
    expect(summary).toMatchObject({ files: 1, damagedFiles: [file.id] });
    const target = await fresh();
    try {
      const restored = await restoreBackup({ db: target.db, files: diskStore(path.join(scratch, "short-files")), migrationsDir, input: Readable.from(Buffer.concat(parts)) });
      expect(restored).toMatchObject({ files: 1, damagedFiles: [file.id] });
      expect(readFileSync(path.join(scratch, "short-files", file.id), "utf8")).toBe("début");
    } finally {
      await target.close();
    }
  });

  it("leaves the database free while a slow reader takes the backup", async () => {
    const out = new PassThrough({ highWaterMark: 16 });
    const writing = writeBackup(source.db, source.files, out);
    // Nothing reads yet: the backup waits on its reader, past the snapshot.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const answered = await Promise.race([
      source.db.execute(sql`select count(*) from workspaces`).then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3_000)),
    ]);
    expect(answered).toBe(true);
    out.resume();
    await writing;
  });
});

describe("a backup of the first format", () => {
  it("files before tables, is still restored", async () => {
    const lines = linesOf(backup);
    const header = { ...(JSON.parse(lines[0]!) as Record<string, unknown>), version: 1 };
    const isFileLine = (line: string) => /^\{"(file|chunk|fileEnd)":/.test(line);
    const reordered = [JSON.stringify(header), ...lines.slice(1, -1).filter(isFileLine), ...lines.slice(1, -1).filter((line) => !isFileLine(line)), lines.at(-1)!];
    const target = await fresh();
    try {
      const summary = await restoreBackup({ db: target.db, files: diskStore(path.join(scratch, "v1-files")), migrationsDir, input: Readable.from(gzipLines(reordered)) });
      expect(summary.files).toBe(1);
      expect(summary.tables.pages).toBeGreaterThan(0);
    } finally {
      await target.close();
    }
  });
});

describe("the udon command", () => {
  const configOf = (dataDir: string) => ({ ...loadConfig({ DATA_DIR: dataDir, APP_SECRET: secret }), migrationsDir });

  it("writes a checked backup under its name only, and restores it in place of the current database", async () => {
    const dataDir = path.join(scratch, "command");
    mkdirSync(path.join(dataDir, "files"), { recursive: true });
    // An instance with its own data, the one a restore replaces.
    const current = await openDatabase({ databaseUrl: null, dataDir, migrationsDir });
    await current.db.insert(schema.user).values({ id: "ancien", name: "Ancien", email: "ancien@example.test", emailVerified: false, createdAt: new Date(), updatedAt: new Date() });
    await current.close();
    const config = configOf(dataDir);

    const written = path.join(scratch, "command-backup.udon");
    await backupCommand(config, written);
    expect(existsSync(written)).toBe(true);
    expect(existsSync(`${written}.partial`)).toBe(false);

    const source = path.join(scratch, "command-source.udon");
    writeFileSync(source, backup);
    // Without --replace, data is never put aside.
    await expect(restoreCommand(config, source, false)).rejects.toThrow(/--replace/);

    // A backup that fails half-way changes nothing: the current database stays, and nothing is left aside.
    const damaged = path.join(scratch, "command-damaged.udon");
    writeFileSync(damaged, gzipLines(linesOf(backup).slice(0, -1)));
    await expect(restoreCommand(config, damaged, true)).rejects.toBeInstanceOf(BackupError);
    expect(readdirSync(dataDir).filter((name) => name.startsWith("pg"))).toEqual(["pg"]);
    const unchanged = await openDatabase({ databaseUrl: null, dataDir, migrationsDir, migrate: false });
    expect((await unchanged.db.select().from(schema.user)).map((row) => row.id)).toEqual(["ancien"]);
    await unchanged.close();

    await restoreCommand(config, source, true);
    const aside = readdirSync(dataDir).filter((name) => name.startsWith("pg-avant-restauration-"));
    expect(aside).toHaveLength(1);
    const restored = await openDatabase({ databaseUrl: null, dataDir, migrationsDir, migrate: false });
    expect((await restored.db.select().from(schema.user)).map((row) => row.email)).toEqual([email]);
    await restored.close();
    expect(existsSync(path.join(dataDir, "udon.lock"))).toBe(false);
  }, 60_000);

  it("prints a link to choose a new password, through the running server or with the database closed", async () => {
    const dataDir = path.join(scratch, "reset");
    mkdirSync(dataDir);
    const config = configOf(dataDir);
    const printed = async (address: string) => {
      const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      try {
        await resetPasswordCommand(config, address);
        return String(write.mock.calls.at(-1)?.[0] ?? "").trim();
      } finally {
        write.mockRestore();
      }
    };
    const running = await startServer({ ...config, port: 0, databaseUrl: null });
    const base = `http://localhost:${running.port}`;
    const post = (url: string, body: unknown) =>
      fetch(base + url, { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      expect((await post("/api/auth/sign-up/email", { name: "Léa", email: "lea@example.test", password: "ancien mot de passe" })).status).toBe(200);
      // The server holds the folder: it makes the link, on the port it listens on.
      const link = await printed("LEA@example.test");
      expect(link).toMatch(new RegExp(`^http://localhost:${running.port}/reset/`));
      const token = decodeURIComponent(link.split("/reset/")[1]!);
      expect((await post("/api/auth/reset-password", { token, newPassword: "nouveau mot de passe" })).status).toBe(200);
      expect((await post("/api/auth/sign-in/email", { email: "lea@example.test", password: "nouveau mot de passe" })).status).toBe(200);
    } finally {
      await running.close();
    }
    // Stopped: the command opens the database itself, and lets go of the folder.
    expect(await printed("lea@example.test")).toMatch(/\/reset\/\S+$/);
    expect(existsSync(path.join(dataDir, "udon.lock"))).toBe(false);
    await expect(resetPasswordCommand(config, "personne@example.test")).rejects.toBeInstanceOf(CommandError);
    await expect(resetPasswordCommand(config, undefined)).rejects.toThrow(/adresse e-mail/);
  }, 60_000);

  it("replaces an embedded database that no longer opens", async () => {
    const dataDir = path.join(scratch, "damaged");
    mkdirSync(path.join(dataDir, "pg"), { recursive: true });
    writeFileSync(path.join(dataDir, "pg", "PG_VERSION"), "17");
    const source = path.join(scratch, "command-source.udon");
    await expect(restoreCommand(configOf(dataDir), source, false)).rejects.toThrow(/ne s'ouvre pas.*--replace/);
    await restoreCommand(configOf(dataDir), source, true);
    const restored = await openDatabase({ databaseUrl: null, dataDir, migrationsDir, migrate: false });
    expect((await restored.db.select().from(schema.user)).map((row) => row.email)).toEqual([email]);
    await restored.close();
    expect(readdirSync(dataDir).filter((name) => name.startsWith("pg-avant-restauration-"))).toHaveLength(1);
  }, 60_000);

  it("keeps away from a folder whose server is still starting, here or in another container", async () => {
    const dataDir = path.join(scratch, "starting");
    mkdirSync(dataDir);
    const lockFile = path.join(dataDir, "udon.lock");
    const here = { host: os.hostname(), boot: Math.round((Date.now() - os.uptime() * 1000) / 60_000), at: Date.now(), port: 0, token: "t" };
    // Another live process of this machine that took the folder and listens on no port yet.
    writeFileSync(lockFile, JSON.stringify({ ...here, pid: process.ppid }));
    expect(await lockHolderRunning(readLock(dataDir)!)).toBe(true);
    await expect(backupCommand(configOf(dataDir), path.join(scratch, "starting.udon"))).rejects.toThrow(/ne répond pas d'ici/);
    await expect(restoreCommand(configOf(dataDir), path.join(scratch, "command-source.udon"), true)).rejects.toBeInstanceOf(DataDirInUseError);
    await expect(startServer(serverOptions(dataDir))).rejects.toBeInstanceOf(DataDirInUseError);
    // One left by this very process id, as a new container gets the id of the one before, is stale.
    writeFileSync(lockFile, JSON.stringify({ ...here, pid: process.pid }));
    expect(await lockHolderRunning(readLock(dataDir)!)).toBe(false);
    // So is one written before the machine restarted, whatever process now has its id.
    writeFileSync(lockFile, JSON.stringify({ ...here, pid: process.ppid, boot: here.boot - 600 }));
    expect(await lockHolderRunning(readLock(dataDir)!)).toBe(false);
    // From another container, whose process cannot be seen: by when it last said it runs.
    writeFileSync(lockFile, JSON.stringify({ ...here, pid: 1, host: "un-autre-conteneur" }));
    expect(await lockHolderRunning(readLock(dataDir)!)).toBe(true);
    writeFileSync(lockFile, JSON.stringify({ ...here, pid: 1, host: "un-autre-conteneur", at: Date.now() - 10 * 60_000 }));
    expect(await lockHolderRunning(readLock(dataDir)!)).toBe(false);
  });

  it("gives the folder to one process only when two take it at once", async () => {
    const dataDir = path.join(scratch, "race");
    const results = await Promise.allSettled([takeLock(dataDir), takeLock(dataDir), takeLock(dataDir)]);
    const taken = results.filter((result): result is PromiseFulfilledResult<LockHandle> => result.status === "fulfilled");
    expect(taken).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected").every((result) => (result as PromiseRejectedResult).reason instanceof DataDirInUseError)).toBe(true);
    taken[0]!.value.release();
    expect(existsSync(path.join(dataDir, "udon.lock"))).toBe(false);
  });
});

/** An account written with the columns every version has: a database left at an older migration lacks the newer ones. */
function accountOfAnOlderVersion(db: Db, id: string, name: string, email: string) {
  return db.execute(sql`insert into "user" (id, name, email, email_verified, created_at, updated_at) values (${id}, ${name}, ${email}, false, now(), now())`);
}

describe("an upgrade", () => {
  it("saves the database first, keeping the last few backups", async () => {
    const dataDir = path.join(scratch, "upgrade");
    mkdirSync(path.join(dataDir, "backups"), { recursive: true });
    const old = await openDatabase({ databaseUrl: null, dataDir, migrationsDir, migrate: false });
    await migrateTo(old.db, migrationsDir, await previous());
    await accountOfAnOlderVersion(old.db, "avant", "Avant", "avant@example.test");
    await old.close();
    const older = ["2001", "2002", "2003", "2004", "2005"].map((year) => `avant-mise-a-jour-${year}-01-01T00-00-00-000Z.udon`);
    for (const name of older) writeFileSync(path.join(dataDir, "backups", name), "");

    const server = await startServer(serverOptions(dataDir));
    await server.close();
    const kept = readdirSync(path.join(dataDir, "backups")).sort();
    expect(kept).toHaveLength(5);
    expect(kept).not.toContain(older[0]);
    const saved = readFileSync(path.join(dataDir, "backups", kept.at(-1)!));
    expect(JSON.parse(linesOf(saved)[0]!)).toMatchObject({ migration: await previous() });
    expect(linesOf(saved)).toContain('{"table":"user"}');

    // Up to date, it is not saved again.
    const again = await startServer(serverOptions(dataDir));
    await again.close();
    expect(readdirSync(path.join(dataDir, "backups"))).toHaveLength(5);
  });

  it("is not saved for a database that holds nothing yet", async () => {
    const dataDir = path.join(scratch, "empty");
    mkdirSync(dataDir);
    const empty = await openDatabase({ databaseUrl: null, dataDir, migrationsDir, migrate: false });
    await migrateTo(empty.db, migrationsDir, await previous());
    await empty.close();
    const server = await startServer(serverOptions(dataDir));
    await server.close();
    expect(existsSync(path.join(dataDir, "backups"))).toBe(false);
  });

  it("never goes backwards: an older version refuses a database a newer one migrated", async () => {
    const dataDir = path.join(scratch, "newer");
    mkdirSync(dataDir);
    const database = await openDatabase({ databaseUrl: null, dataDir, migrationsDir });
    await database.db.execute(sql`insert into drizzle.__drizzle_migrations (hash, created_at) values ('plus-récente', ${(await latest()) + 1})`);
    await database.close();
    await expect(openDatabase({ databaseUrl: null, dataDir, migrationsDir })).rejects.toBeInstanceOf(NewerDatabaseError);
    await expect(startServer(serverOptions(dataDir))).rejects.toBeInstanceOf(NewerDatabaseError);
  });
});

it("tells a tab ahead of the journal to load its data again", async () => {
  const channels = [treeChannel(workspaceId)];
  const { rows } = await source.db.execute<{ last: string }>(sql`select coalesce(max(seq), 0)::text as last from changes`);
  const last = Number(rows[0]!.last);
  expect(await changesSince(source.db, [workspaceId], channels, last)).toEqual([]);
  expect(await changesSince(source.db, [workspaceId], channels, last + 1_000)).toBeNull();
});
