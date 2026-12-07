import { createReadStream } from "node:fs";
import { mkdir, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { newId, type FileRef, type ID } from "@app/shared";
import { and, eq, sql } from "drizzle-orm";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { PUBLIC_COOKIE, type Deps } from "../app";
import { getSessionUser } from "../auth";
import type { Db } from "../db";
import { files, pages } from "../db/schema";
import { ApiError } from "../errors";
import { findPublicPage, memberRole } from "../permissions";
import { idParam, requireUser } from "./http";

export const MAX_FILE_BYTES = 50 * 1024 * 1024;
const uuid = z.uuid();

/** Types a browser may display in place. Everything else is offered as a download. */
const INLINE = /^(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm|ogg)|audio\/(mpeg|mp4|ogg|wav|webm|aac|flac|x-m4a)|application\/pdf)$/;

export function fileUrl(id: ID, name: string): string {
  return `/api/files/${id}/${encodeURIComponent(name)}`;
}

function folderOf(deps: Deps): string {
  // Without a data folder (tests), files go to a temporary one.
  return path.join(deps.config.dataDir ?? path.join(os.tmpdir(), "atelier-files"), "files");
}

function cleanName(name: string): string {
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
  return shared.some((row) => row.access?.grants[userId] === "write");
}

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

      const id = newId();
      const name = cleanName(upload.name);
      const mime = /^[\w.+-]+\/[\w.+-]+$/.test(upload.type) ? upload.type : "application/octet-stream";
      const folder = folderOf(deps);
      await mkdir(folder, { recursive: true });
      await writeFile(path.join(folder, id), Buffer.from(await upload.arrayBuffer()));
      try {
        await db.insert(files).values({ id, workspaceId, name, mime, size: upload.size, createdBy: user.id });
      } catch (error) {
        await unlink(path.join(folder, id)).catch(() => {});
        throw error;
      }
      const file: FileRef = { id, name, url: fileUrl(id, name), size: upload.size, mime };
      return c.json({ file });
    },
  );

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

    const location = path.join(folderOf(deps), row.id);
    const size = await stat(location).then((info) => info.size, () => null);
    if (size === null) throw new ApiError(404, "Fichier introuvable.");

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
      const stream = Readable.toWeb(createReadStream(location, { start, end })) as ReadableStream;
      return c.body(stream, 206, { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) });
    }
    const stream = Readable.toWeb(createReadStream(location)) as ReadableStream;
    return c.body(stream, 200, { ...headers, "content-length": String(size) });
  });
}
