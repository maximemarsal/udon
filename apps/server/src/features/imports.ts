import { createWriteStream } from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { newId, positionBetween, type FileRef, type ID } from "@app/shared";
import { opSchema } from "@app/shared/schema";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Hono } from "hono";
import type { Deps } from "../app";
import type { Db } from "../db";
import { files as filesTable, pageDocs, pages } from "../db/schema";
import { ApiError } from "../errors";
import { MAX_ATTACHMENT_BYTES, NotionImportError, planNotionImport, type ArchiveFile } from "../notion";
import { memberRole } from "../permissions";
import { executeTx } from "../store";
import { MAX_ZIP_ENTRIES, openZip, ZipError, type ZipArchive } from "../zip";
import { cleanName, fileUrl } from "./files";
import { idParam, requireUser } from "./http";

/** The largest export accepted, as sent. */
export const MAX_IMPORT_BYTES = 1024 * 1024 * 1024;
/** Archives inside the export (Notion splits a big one in parts) are written out first, up to this much. */
const MAX_NESTED_BYTES = 4 * MAX_IMPORT_BYTES;
const INSERT_CHUNK = 200;
/** Page bodies written at a time, by size: a statement past 1 GB is refused by Postgres. */
const BODY_CHUNK_BYTES = 32 * 1024 * 1024;
/** Imports run at once on the server: each may take gigabytes of disk while it runs. */
const MAX_RUNNING_IMPORTS = 2;
/** A temporary file of an import older than this belongs to no import still running: a server stopped during one. */
const LEFTOVER_AGE_MS = 6 * 60 * 60 * 1000;

/** Removes what imports cut short by a stopped server left in the temporary folder. Runs with the purges. */
export async function removeImportLeftovers(dataDir: string | null, now = Date.now()): Promise<void> {
  const folder = path.join(dataDir ?? tmpdir(), "tmp");
  const names = await readdir(folder).catch(() => [] as string[]);
  for (const name of names) {
    if (!/^import-[0-9a-f-]{36}\.zip$/.test(name)) continue;
    const file = path.join(folder, name);
    const { mtimeMs } = await stat(file).catch(() => ({ mtimeMs: now }));
    if (now - mtimeMs > LEFTOVER_AGE_MS) await rm(file, { force: true });
  }
}

/** Groups of items whose sizes add up to at most `max` (an item larger than that alone). */
function bySize<T>(items: T[], size: (item: T) => number, max: number): T[][] {
  const groups: T[][] = [];
  let group: T[] = [];
  let total = 0;
  for (const item of items) {
    if (group.length > 0 && (total + size(item) > max || group.length >= INSERT_CHUNK)) (groups.push(group), (group = []), (total = 0));
    group.push(item);
    total += size(item);
  }
  if (group.length > 0) groups.push(group);
  return groups;
}

/** Removes stored files of an import that did not go through, content and record. */
async function forget(db: Db, store: Deps["files"], ids: string[]): Promise<void> {
  await Promise.all(ids.map((id) => store.remove(id).catch(() => undefined)));
  for (let offset = 0; offset < ids.length; offset += INSERT_CHUNK) {
    await db
      .delete(filesTable)
      .where(inArray(filesTable.id, ids.slice(offset, offset + INSERT_CHUNK)))
      .catch(() => undefined);
  }
}

function zipFailure(error: ZipError): ApiError {
  switch (error.code) {
    case "split":
      return new ApiError(422, "Les archives en plusieurs fichiers ne sont pas prises en charge.");
    case "too-many":
      return new ApiError(422, "Cette archive contient trop de fichiers.");
    case "encrypted":
      return new ApiError(422, "Cette archive contient des fichiers protégés par un mot de passe.");
    case "method":
      return new ApiError(422, "Cette archive est compressée d'une façon non prise en charge.");
    case "too-large":
      return new ApiError(422, "Un fichier de cette exportation est trop volumineux.");
    case "damaged":
      return new ApiError(422, "Cette archive est abîmée : téléchargez l'exportation de nouveau.");
    default:
      return new ApiError(422, "Ce fichier n'est pas une archive ZIP lisible.");
  }
}

function importFailure(error: NotionImportError): ApiError {
  switch (error.code) {
    case "empty":
      return new ApiError(422, "Cette archive ne contient pas de pages Notion : exportez au format « Markdown & CSV ».");
    case "too-many-pages":
      return new ApiError(422, "Cette exportation contient trop de pages : importez-la en plusieurs fois.");
    case "too-many-rows":
      return new ApiError(422, "Une base de cette exportation dépasse 20 000 lignes.");
    case "too-much-text":
      return new ApiError(422, "Cette exportation contient trop de texte pour un seul import : importez-la en plusieurs fois.");
    case "too-many-files":
      return new ApiError(422, "Les fichiers joints de cette exportation dépassent 8 Go : importez-la en plusieurs fois.");
    case "too-complex":
      return new ApiError(422, `La page « ${error.page ?? ""} » est trop longue ou trop imbriquée pour être importée.`);
    default:
      return new ApiError(422, "Une page de cette exportation est trop volumineuse.");
  }
}

/** Counts what goes through, failing once past `max`. */
function limit(max: number): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      seen += chunk.length;
      if (seen > max) done(new ApiError(413, "Cette archive dépasse la taille maximale de 1 Go."));
      else done(null, chunk);
    },
  });
}

export function registerImportRoutes(app: Hono, deps: Deps): void {
  const { db, hub } = deps;
  let running = 0;

  /**
   * The export of a Notion workspace or page, "Markdown & CSV", sent as the body of the request.
   * Everything comes in one transaction, at the top of the sidebar: all of it, or nothing.
   */
  app.post("/api/workspaces/:workspaceId/import/notion", async (c) => {
    const user = await requireUser(deps, c);
    const workspaceId = idParam(c, "workspaceId");
    const role = await memberRole(db, user.id, workspaceId);
    if (!role) throw new ApiError(403, "Vous n'avez pas le droit de modifier cet espace.");
    if (role === "guest") throw new ApiError(403, "Seuls les membres de l'espace peuvent importer des pages.");
    if (Number(c.req.header("content-length")) > MAX_IMPORT_BYTES) throw new ApiError(413, "Cette archive dépasse la taille maximale de 1 Go.");
    const body = c.req.raw.body;
    if (!body) throw new ApiError(400, "Aucun fichier reçu.");
    const title = (c.req.query("title") ?? "").trim().slice(0, 200) || "Import Notion";
    if (running >= MAX_RUNNING_IMPORTS) throw new ApiError(429, "D'autres imports sont en cours : réessayez dans quelques minutes.");

    // Next to the data, where there is room for it; the system's temporary folder for a server without one.
    const folder = path.join(deps.config.dataDir ?? tmpdir(), "tmp");
    const temporary: string[] = [];
    const archives: ZipArchive[] = [];
    const storedFiles: (FileRef & { name: string })[] = [];
    const temp = () => {
      const file = path.join(folder, `import-${newId()}.zip`);
      temporary.push(file);
      return file;
    };

    // Taken from here to the `finally` that gives it back, whatever fails in between.
    running++;
    try {
      await mkdir(folder, { recursive: true });
      const received = temp();
      await pipeline(Readable.fromWeb(body as import("node:stream/web").ReadableStream<Uint8Array>), limit(MAX_IMPORT_BYTES), createWriteStream(received));

      const entries: ArchiveFile[] = [];
      // Every part counts towards the entries of one archive: each costs memory while the import is read.
      const add = (archive: ZipArchive) => {
        if (entries.length + archive.entries.length > MAX_ZIP_ENTRIES) throw new ZipError("too-many");
        for (const entry of archive.entries) {
          if (!entry.directory) entries.push({ path: entry.name, size: entry.size, read: (max) => archive.read(entry, max) });
        }
      };
      const top = await openZip(received);
      archives.push(top);
      const pagesAtTop = top.entries.some((entry) => /\.(md|csv)$/i.test(entry.name));
      if (pagesAtTop) add(top);
      else {
        // A big export comes as an archive of archives, one per part.
        let extracted = 0;
        for (const entry of top.entries) {
          if (entry.directory || !/\.zip$/i.test(entry.name) || /(^|\/)__MACOSX\//.test(entry.name)) continue;
          extracted += entry.size;
          if (extracted > MAX_NESTED_BYTES) throw new ApiError(413, "Les archives de cette exportation dépassent 4 Go une fois décompressées : importez-la en plusieurs fois.");
          const file = temp();
          await top.extract(entry, file, MAX_NESTED_BYTES);
          const part = await openZip(file);
          archives.push(part);
          add(part);
        }
      }

      const [last] = await db
        .select({ position: sql<string | null>`max(${pages.position} collate "C")` })
        .from(pages)
        .where(and(eq(pages.workspaceId, workspaceId), isNull(pages.parentId)));
      const plan = await planNotionImport(entries, {
        parentId: null,
        position: positionBetween(last?.position ?? null, null),
        wrapperTitle: title,
        async storeFile(file, mime) {
          let bytes: Buffer;
          try {
            bytes = await file.read(MAX_ATTACHMENT_BYTES);
          } catch (error) {
            // A damaged picture is left out rather than failing all the rest.
            if (error instanceof ZipError) return null;
            throw error;
          }
          const id = newId();
          const name = cleanName(path.posix.basename(file.path));
          // Recorded before it is stored, and marked unused: if the server stops before the import
          // is written, the purge of unused files takes it away like any other.
          await db.insert(filesTable).values({ id, workspaceId, name, mime, size: bytes.length, createdBy: user.id, unusedSince: new Date() });
          const ref: FileRef = { id, name, url: fileUrl(id, name), size: bytes.length, mime };
          storedFiles.push(ref);
          await deps.files.put(id, bytes, mime);
          return ref;
        },
      });

      for (const op of plan.ops) {
        const checked = opSchema.safeParse(op);
        if (!checked.success) {
          console.error("Notion import produced an invalid operation", op.type, checked.error.issues);
          throw new ApiError(422, "Cette exportation contient des données qu'Udon ne sait pas reprendre.");
        }
      }

      const bodies = [...plan.bodies].map(([pageId, body]) => ({ pageId, ...body }));
      await executeTx(db, hub, user.id, { workspaceId, txId: newId(), ops: plan.ops }, async (trx) => {
        for (let offset = 0; offset < storedFiles.length; offset += INSERT_CHUNK) {
          const batch = storedFiles.slice(offset, offset + INSERT_CHUNK).map((file) => file.id);
          await trx.update(filesTable).set({ unusedSince: null }).where(inArray(filesTable.id, batch));
        }
        for (const group of bySize(bodies, (body) => body.state.byteLength + body.text.length, BODY_CHUNK_BYTES)) {
          await trx.insert(pageDocs).values(group);
        }
      });
      return c.json({ pageId: plan.rootId satisfies ID, ...plan.counts });
    } catch (error) {
      // Nothing was recorded: the files stored for it go too.
      await forget(db, deps.files, storedFiles.map((file) => file.id));
      if (error instanceof ZipError) throw zipFailure(error);
      if (error instanceof NotionImportError) throw importFailure(error);
      throw error;
    } finally {
      running--;
      await Promise.all(archives.map((archive) => archive.close().catch(() => undefined)));
      await Promise.all(temporary.map((file) => rm(file, { force: true })));
    }
  });
}
