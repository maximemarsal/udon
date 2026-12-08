import { covers, newId, type FileRef, type ID } from "@app/shared";
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { PUBLIC_COOKIE, type Deps } from "../app";
import { getSessionUser } from "../auth";
import type { Db } from "../db";
import { files, pageDocs, pages, pageVersions } from "../db/schema";
import { ApiError } from "../errors";
import { findPublicPage, memberRole } from "../permissions";
import type { FileStore } from "../storage";
import { idParam, requireUser } from "./http";
import { fetchPublic } from "./outbound";

export const MAX_FILE_BYTES = 50 * 1024 * 1024;
const uuid = z.uuid();

/** Types a browser may display in place. Everything else is offered as a download. */
const INLINE = /^(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm|ogg)|audio\/(mpeg|mp4|ogg|wav|webm|aac|flac|x-m4a)|application\/pdf)$/;

export function fileUrl(id: ID, name: string): string {
  return `/api/files/${id}/${encodeURIComponent(name)}`;
}

export function cleanName(name: string): string {
  const base = name.replace(/[\\/\u0000-\u001f]/g, "_").trim().slice(0, 200);
  return base || "fichier";
}

/**
 * Whether the person may add files to the workspace: members may, and so may a guest who can
 * edit at least one page, since a file is always added from a page being edited.
 */
async function mayUpload(db: Db, userId: ID, workspaceId: ID): Promise<boolean> {
  const role = await memberRole(db, userId, workspaceId);
  if (!role) return false;
  if (role !== "guest") return true;
  const shared = await db
    .select()
    .from(pages)
    .where(and(eq(pages.workspaceId, workspaceId), sql`jsonb_exists(${pages.access}->'grants', ${userId}::text)`));
  return shared.some((row) => {
    const granted = row.access?.grants[userId];
    return granted !== undefined && covers(granted, "write");
  });
}

/**
 * Records a file for the workspace, then stores its content. In that order, a process stopped
 * in between leaves a record nothing refers to, which the purge removes, never content no record names.
 * A store that fails may still have kept part of the content (a full disk, a lost answer): the record
 * goes only once the content is gone, and otherwise stays for the purge to remove both.
 */
async function storeFile(deps: Deps, file: { workspaceId: ID; userId: ID; name: string; mime: string; bytes: Buffer }): Promise<FileRef> {
  const id = newId();
  const name = cleanName(file.name);
  await deps.db.insert(files).values({ id, workspaceId: file.workspaceId, name, mime: file.mime, size: file.bytes.length, createdBy: file.userId });
  try {
    await deps.files.put(id, file.bytes, file.mime);
  } catch (error) {
    await deps.files
      .remove(id)
      .then(() => deps.db.delete(files).where(eq(files.id, id)))
      .catch(() => undefined);
    throw error;
  }
  return { id, name, url: fileUrl(id, name), size: file.bytes.length, mime: file.mime };
}

const importBody = z.object({ url: z.string().min(1).max(2_000) });

/** The last part of an address, as a file name ending in `.pdf`. */
function nameFromUrl(address: string): string {
  const last = new URL(address).pathname.split("/").filter(Boolean).at(-1) ?? "";
  let name = "document";
  try {
    name = decodeURIComponent(last) || name;
  } catch {
    name = last || name;
  }
  return /\.pdf$/i.test(name) ? name : `${name}.pdf`;
}

/** A file recorded but gone from the store (removed by hand, a bucket emptied): reported as missing. */
const missing = (error: unknown): never => {
  console.error(error);
  throw new ApiError(404, "Fichier introuvable.");
};

export function registerFileRoutes(app: Hono, deps: Deps): void {
  const { db, auth } = deps;

  app.post(
    "/api/workspaces/:workspaceId/files",
    bodyLimit({
      maxSize: MAX_FILE_BYTES + 64 * 1024,
      onError: () => {
        throw new ApiError(413, "Ce fichier dépasse la taille maximale de 50 Mo.");
      },
    }),
    async (c) => {
      const user = await requireUser(deps, c);
      const workspaceId = idParam(c, "workspaceId");
      if (!(await mayUpload(db, user.id, workspaceId))) {
        throw new ApiError(403, "Vous n'avez pas le droit d'ajouter des fichiers à cet espace.");
      }
      const form = await c.req.parseBody().catch(() => null);
      const upload = form?.file;
      if (!(upload instanceof File)) throw new ApiError(400, "Aucun fichier reçu.");
      if (upload.size > MAX_FILE_BYTES) throw new ApiError(413, "Ce fichier dépasse la taille maximale de 50 Mo.");

      const mime = /^[\w.+-]+\/[\w.+-]+$/.test(upload.type) ? upload.type : "application/octet-stream";
      const file = await storeFile(deps, { workspaceId, userId: user.id, name: upload.name, mime, bytes: Buffer.from(await upload.arrayBuffer()) });
      return c.json({ file });
    },
  );

  /**
   * A PDF found at an address is brought onto this server, then shown like one sent from the
   * computer: a page of another site cannot be shown in a frame safely, a file of this server can.
   */
  app.post("/api/workspaces/:workspaceId/files/import", async (c) => {
    const user = await requireUser(deps, c);
    const workspaceId = idParam(c, "workspaceId");
    if (!(await mayUpload(db, user.id, workspaceId))) {
      throw new ApiError(403, "Vous n'avez pas le droit d'ajouter des fichiers à cet espace.");
    }
    const body = importBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new ApiError(400, "Lien invalide.");
    const fetched = await fetchPublic(body.data.url, {
      accept: "application/pdf",
      types: /^application\/(pdf|octet-stream)\b|^binary\/octet-stream\b/i,
      maxBytes: MAX_FILE_BYTES,
      tooLarge: "refuse",
      timeoutMs: 30_000,
    });
    // Whatever the server says it is, only a real PDF is kept.
    if (!fetched || !fetched.body.subarray(0, 1024).includes("%PDF-")) {
      throw new ApiError(422, "Ce lien ne mène pas à un PDF que le serveur peut lire.");
    }
    const file = await storeFile(deps, { workspaceId, userId: user.id, name: nameFromUrl(fetched.url), mime: "application/pdf", bytes: fetched.body });
    return c.json({ file });
  });

  app.get("/api/files/:id/:name?", async (c) => {
    const id = uuid.safeParse(c.req.param("id"));
    if (!id.success) throw new ApiError(404, "Fichier introuvable.");
    const [row] = await db.select().from(files).where(eq(files.id, id.data)).limit(1);
    if (!row) throw new ApiError(404, "Fichier introuvable.");
    // The address of a file is a secret only the pages showing it reveal. It opens for the people
    // of the workspace, and for the anonymous reader of one of its public pages.
    const user = await getSessionUser(auth, c.req.raw.headers);
    const belongs = user !== null && (await memberRole(db, user.id, row.workspaceId)) !== null;
    if (!belongs) {
      const publicPage = await findPublicPage(db, getCookie(c, PUBLIC_COOKIE) ?? "");
      if (publicPage?.workspaceId !== row.workspaceId) throw new ApiError(404, "Fichier introuvable.");
    }

    // The size recorded at upload: the store is asked for the content only.
    const size = row.size;

    const inline = INLINE.test(row.mime);
    const headers: Record<string, string> = {
      "content-type": inline ? row.mime : "application/octet-stream",
      "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=31536000, immutable",
      "accept-ranges": "bytes",
    };
    // A file never runs as a page of this site, whatever it contains.
    if (!inline) headers["content-security-policy"] = "sandbox; default-src 'none'";

    // Video and audio players ask for parts of the file.
    const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header("range") ?? "");
    if (range && (range[1] || range[2]) && size > 0) {
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start > end || start >= size) {
        return c.body(null, 416, { "content-range": `bytes */${size}` });
      }
      const stream = await deps.files.read(row.id, { start, end }).catch(missing);
      return c.body(stream, 206, { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) });
    }
    const stream = await deps.files.read(row.id).catch(missing);
    return c.body(stream, 200, { ...headers, "content-length": String(size) });
  });
}

const HOUR_MS = 60 * 60 * 1000;
/** How long after its upload a file may first be found unused: it is sent before the body that shows it is saved. */
export const FILE_GRACE_MS = 24 * HOUR_MS;
/**
 * How often unused files are looked for, at most: their purge reads every body. A file goes only
 * once two purges at least this far apart found it unused, since a reference may move from a row not
 * yet read to one already read while a purge reads them (a block cut from one page and pasted into another).
 */
export const FILE_PURGE_EVERY_MS = 20 * HOUR_MS;
const ANY_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** Rows of pages read at a time. */
const PAGE_BATCH = 500;
/** Bodies are read by their size: a page may weigh megabytes, and the history keeps many. */
const BODY_KEYS_BATCH = 5_000;
const BODY_BYTES = 16 * 1024 * 1024;
/** Files marked, unmarked or removed at a time. */
const FILE_BATCH = 200;

/**
 * The text of a body in which ids are looked for. A Yjs state keeps every string it holds in one
 * piece, as UTF-8: the attributes of a block (`src` of an image or a file) and those of text (`href`
 * of a link) alike. Read byte for byte, the bytes of an id read as the id.
 */
const bytesAsText = (state: Uint8Array) => Buffer.from(state.buffer, state.byteOffset, state.byteLength).toString("latin1");

/**
 * Lets the rest of the server go on between two batches. The embedded database answers in this
 * process: a purge that never waited would hold every request until it is done.
 */
const pause = (signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => setImmediate(() => (signal?.aborted ? reject(signal.reason) : resolve())));

/** Reads a table in the order of its key, a batch at a time, until `done` says there is nothing left to look for. */
async function readAll<T>(
  read: (last: string | null) => Promise<T[]>,
  key: (row: T) => string,
  visit: (row: T) => void,
  done: () => boolean,
  signal?: AbortSignal,
): Promise<void> {
  let last: string | null = null;
  while (!done()) {
    const rows = await read(last);
    if (rows.length === 0) return;
    rows.forEach(visit);
    last = key(rows.at(-1)!);
    await pause(signal);
  }
}

/**
 * Reads bodies a few megabytes at a time: first their keys and sizes, which Postgres knows without
 * reading them, then the bodies of each group whose sizes add up to `BODY_BYTES`.
 */
async function readBodies(
  keys: (last: string | null) => Promise<{ id: string; size: number }[]>,
  bodies: (ids: string[]) => Promise<{ state: Uint8Array }[]>,
  visit: (text: string) => void,
  done: () => boolean,
  signal?: AbortSignal,
): Promise<void> {
  let last: string | null = null;
  while (!done()) {
    const rows = await keys(last);
    if (rows.length === 0) return;
    last = rows.at(-1)!.id;
    let group: string[] = [];
    let size = 0;
    const flush = async () => {
      if (group.length === 0) return;
      for (const { state } of await bodies(group)) visit(bytesAsText(state));
      group = [];
      size = 0;
      await pause(signal);
    };
    for (const row of rows) {
      if (done()) return;
      if (size + row.size > BODY_BYTES) await flush();
      group.push(row.id);
      size += row.size;
    }
    await flush();
  }
}

function* chunks<T>(items: T[], size: number): Generator<T[]> {
  for (let index = 0; index < items.length; index += size) yield items.slice(index, index + size);
}

export interface PurgeOptions {
  now?: number;
  /** Stops the purge between two batches, as the server stops. */
  signal?: AbortSignal;
  /**
   * The bodies open for editing, as they are in memory: what was typed or pasted in the last seconds
   * is not saved yet, and a file it shows again must stay.
   */
  live?: () => Iterable<Uint8Array>;
}

/**
 * Removes the uploaded files nothing refers to any more, content and record, and returns how many.
 * A file is referred to by its id, in the address it is served at: from the body of a page, a value
 * of a row, a cover, or a version of a body kept by the history, since restoring it brings the file
 * back. Pages in the trash count, as they may come back; a page deleted for good takes its body and
 * versions with it, and so lets go of its files. Any id found counts, whatever holds it: a file is
 * kept when in doubt. Runs once a day with the purge of the journal; stopped between two batches, it
 * leaves everything as a later purge expects to find it.
 */
export async function purgeFiles(db: Db, store: FileStore, options: PurgeOptions = {}): Promise<number> {
  const { now = Date.now(), signal, live } = options;
  const cutoff = new Date(now - FILE_GRACE_MS);

  // Files old enough to go, with when they were first found unused.
  const candidates = new Map<ID, Date | null>();
  await readAll(
    (last) =>
      db
        .select({ id: files.id, unusedSince: files.unusedSince })
        .from(files)
        .where(and(lt(files.createdAt, cutoff), last ? gt(files.id, last) : undefined))
        .orderBy(asc(files.id))
        .limit(5_000),
    (row) => row.id,
    (row) => candidates.set(row.id, row.unusedSince),
    () => false,
    signal,
  );
  if (candidates.size === 0) return 0;

  // Every place a file may be named, across workspaces: a page pasted from one workspace into another keeps its addresses.
  const unused = new Set(candidates.keys());
  const see = (text: string | null) => {
    if (text) for (const [id] of text.matchAll(ANY_ID)) unused.delete(id.toLowerCase());
  };
  const done = () => unused.size === 0;
  await readAll(
    (last) =>
      db
        .select({ id: pages.id, text: sql<string | null>`concat_ws(' ', ${pages.cover}, ${pages.icon}, ${pages.props}::text)` })
        .from(pages)
        .where(last ? gt(pages.id, last) : undefined)
        .orderBy(asc(pages.id))
        .limit(PAGE_BATCH),
    (row) => row.id,
    (row) => see(row.text),
    done,
    signal,
  );
  await readBodies(
    (last) =>
      db
        .select({ id: pageDocs.pageId, size: sql<number>`octet_length(${pageDocs.state})::int` })
        .from(pageDocs)
        .where(last ? gt(pageDocs.pageId, last) : undefined)
        .orderBy(asc(pageDocs.pageId))
        .limit(BODY_KEYS_BATCH),
    (ids) => db.select({ state: pageDocs.state }).from(pageDocs).where(inArray(pageDocs.pageId, ids)),
    see,
    done,
    signal,
  );
  await readBodies(
    (last) =>
      db
        .select({ id: pageVersions.id, size: sql<number>`octet_length(${pageVersions.state})::int` })
        .from(pageVersions)
        .where(last ? gt(pageVersions.id, last) : undefined)
        .orderBy(asc(pageVersions.id))
        .limit(BODY_KEYS_BATCH),
    (ids) => db.select({ state: pageVersions.state }).from(pageVersions).where(inArray(pageVersions.id, ids)),
    see,
    done,
    signal,
  );
  // Read last, the closest to the removals: the open bodies, unsaved edits included.
  for (const state of live?.() ?? []) see(bytesAsText(state));
  signal?.throwIfAborted();

  const usedAgain = [...candidates].filter(([id, since]) => since !== null && !unused.has(id)).map(([id]) => id);
  const newlyUnused = [...unused].filter((id) => candidates.get(id) === null);
  const markedBefore = new Date(now - FILE_PURGE_EVERY_MS);
  const due = [...unused].filter((id) => {
    const since = candidates.get(id);
    return since != null && since < markedBefore;
  });

  for (const batch of chunks(usedAgain, FILE_BATCH)) {
    await db.update(files).set({ unusedSince: null }).where(inArray(files.id, batch));
  }
  for (const batch of chunks(newlyUnused, FILE_BATCH)) {
    await db
      .update(files)
      .set({ unusedSince: new Date(now) })
      .where(and(inArray(files.id, batch), isNull(files.unusedSince)));
  }

  // The content goes first: a record whose content could not be removed stays, and is tried again next time.
  let removed = 0;
  let failures = 0;
  for (const batch of chunks(due, FILE_BATCH)) {
    if (signal?.aborted) break;
    const results = await Promise.allSettled(batch.map((id) => store.remove(id)));
    const gone = batch.filter((_, index) => results[index]!.status === "fulfilled");
    const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failed && failures === 0) console.error("file purge: content could not be removed", failed.reason);
    failures += batch.length - gone.length;
    if (gone.length === 0) continue;
    const deleted = await db
      .delete(files)
      .where(and(inArray(files.id, gone), isNotNull(files.unusedSince)))
      .returning({ id: files.id });
    removed += deleted.length;
  }
  if (failures > 0) console.error(`file purge: ${failures} file(s) kept for the next purge`);
  return removed;
}
