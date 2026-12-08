import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDatabaseOps, newId, positionBetween, type FileRef, type Op } from "@app/shared";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { files, pageDocs, pageVersions } from "../src/db/schema";
import { FILE_GRACE_MS, purgeFiles } from "../src/features/files";
import { startServer } from "../src/server";

const here = path.dirname(fileURLToPath(import.meta.url));
let server: Awaited<ReturnType<typeof startServer>>;
let base: string;
let cookie = "";
let workspaceId = "";

async function call(method: string, url: string, init: RequestInit = {}) {
  const response = await fetch(base + url, { method, ...init, headers: { origin: base, cookie, ...(init.headers as Record<string, string>) } });
  const setCookie = response.headers.getSetCookie();
  if (setCookie.length > 0) cookie = setCookie.map((value) => value.split(";")[0]).join("; ");
  return response;
}
const json = (body: unknown): RequestInit => ({ body: JSON.stringify(body), headers: { "content-type": "application/json" } });

beforeAll(async () => {
  server = await startServer({
    port: 0,
    databaseUrl: process.env.TEST_DATABASE_URL ?? null,
    dataDir: null,
    appUrl: null,
    secret: "test-secret-test-secret-test-secret",
    migrationsDir: path.resolve(here, "../drizzle"),
    webDist: null,
  });
  base = `http://localhost:${server.port}`;
  await call("POST", "/api/auth/sign-up/email", json({ name: "Files", email: `files-${Date.now()}@example.test`, password: "correct horse battery" }));
  const setup = await call("POST", "/api/setup", json({ workspaceName: "Fichiers" }));
  workspaceId = ((await setup.json()) as { workspace: { id: string } }).workspace.id;
});

afterAll(async () => {
  await server.close();
});

async function upload(name: string, type: string, content: string) {
  const form = new FormData();
  form.append("file", new File([content], name, { type }));
  const response = await call("POST", `/api/workspaces/${workspaceId}/files`, { body: form });
  return { status: response.status, file: ((await response.json()) as { file?: FileRef }).file };
}

it("stores an upload and serves it back to members only", async () => {
  const { status, file } = await upload("note.png", "image/png", "pretend-png");
  expect(status).toBe(200);
  expect(file).toMatchObject({ name: "note.png", mime: "image/png", size: 11 });

  const served = await call("GET", file!.url);
  expect(served.status).toBe(200);
  expect(served.headers.get("content-type")).toBe("image/png");
  expect(await served.text()).toBe("pretend-png");

  const part = await call("GET", file!.url, { headers: { range: "bytes=0-6" } });
  expect(part.status).toBe(206);
  expect(await part.text()).toBe("pretend");

  const anonymous = await fetch(base + file!.url);
  expect(anonymous.status).toBe(404);
});

it("never serves an uploaded page as a page of the site", async () => {
  const { file } = await upload("piège.html", "text/html", "<script>alert(1)</script>");
  const served = await call("GET", file!.url);
  expect(served.headers.get("content-type")).toBe("application/octet-stream");
  expect(served.headers.get("content-disposition")).toContain("attachment");
  expect(served.headers.get("content-security-policy")).toContain("sandbox");
});

it("brings in a PDF from an address only from the public internet", async () => {
  // The server itself, by name and by address: never read, whatever it serves.
  for (const url of [`${base}/api/instance`, `http://127.0.0.1:${server.port}/`, "file:///etc/hosts", "pas une adresse"]) {
    const response = await call("POST", `/api/workspaces/${workspaceId}/files/import`, json({ url }));
    expect(response.status, url).toBe(422);
  }
  const missing = await call("POST", `/api/workspaces/${workspaceId}/files/import`, json({}));
  expect(missing.status).toBe(400);
});

describe("purge of unused files", () => {
  const tx = (ops: Op[]) => call("POST", "/api/tx", json({ workspaceId, txId: newId(), ops }));
  const page = (id: string, title: string, parentId: string | null = null, props?: Extract<Op, { type: "page.create" }>["props"]): Op => ({
    type: "page.create",
    id,
    parentId,
    kind: "page",
    title,
    position: positionBetween(null, null),
    ...(props ? { props } : {}),
  });

  /** A body as the editor stores it: a file block, and a paragraph with a link to a file. */
  function body(blocks: { media?: FileRef; link?: FileRef; text?: string }): Uint8Array {
    const document = new Y.Doc();
    const fragment = document.getXmlFragment("default");
    if (blocks.media) {
      const media = new Y.XmlElement("media");
      media.setAttribute("kind", "image");
      media.setAttribute("src", blocks.media.url);
      media.setAttribute("name", blocks.media.name);
      fragment.push([media]);
    }
    const paragraph = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();
    paragraph.insert(0, [text]);
    fragment.push([paragraph]);
    text.insert(0, blocks.text ?? "Texte");
    if (blocks.link) text.insert(text.length, " devis", { link: { href: blocks.link.url } });
    return Y.encodeStateAsUpdate(document);
  }
  const saveBody = (pageId: string, state: Uint8Array) =>
    server.db.insert(pageDocs).values({ pageId, state }).onConflictDoUpdate({ target: pageDocs.pageId, set: { state } });

  /** Uploaded long enough ago to be removed if unused. */
  async function oldUpload(name: string): Promise<FileRef> {
    const { file } = await upload(name, "image/png", `contenu de ${name}`);
    await server.db
      .update(files)
      .set({ createdAt: sql`${files.createdAt} - interval '2 days'` })
      .where(eq(files.id, file!.id));
    return file!;
  }
  /** Runs the purge as two runs a grace period apart would: the first marks, the second removes. */
  async function purgeTwice(): Promise<void> {
    await purgeFiles(server.db, server.files);
    await server.db
      .update(files)
      .set({ unusedSince: sql`${files.unusedSince} - interval '25 hours'` })
      .where(sql`${files.unusedSince} is not null`);
    await purgeFiles(server.db, server.files);
  }
  const exists = async (file: FileRef) => {
    const [row] = await server.db.select({ id: files.id }).from(files).where(eq(files.id, file.id));
    const content = await server.files.read(file.id).then(
      (stream) => new Response(stream).text(),
      () => null,
    );
    return { row: row !== undefined, content };
  };

  it("keeps a file only an old version of a body still shows", async () => {
    const file = await oldUpload("avant.png");
    const pageId = newId();
    expect((await tx([page(pageId, "Compte rendu")])).status).toBe(200);
    await server.db.insert(pageVersions).values({ id: newId(), pageId, state: body({ media: file }), title: "Compte rendu" });
    await saveBody(pageId, body({ text: "L'image a été retirée" }));

    await purgeTwice();
    expect(await exists(file)).toEqual({ row: true, content: "contenu de avant.png" });

    // The history thinned out: nothing refers to the file any more.
    await server.db.delete(pageVersions).where(eq(pageVersions.pageId, pageId));
    await purgeTwice();
    expect(await exists(file)).toEqual({ row: false, content: null });
  });

  it("keeps the files of a page in the trash, and removes them once it is deleted for good", async () => {
    const [cover, inBody, linked, attached, shared] = await Promise.all(
      ["couverture.png", "schéma.png", "devis.png", "pièce.png", "partagé.png"].map((name) => oldUpload(name)),
    );
    const { databaseId, ops } = createDatabaseOps({ parentId: null, position: positionBetween(null, null), title: "Dossiers", titlePropertyName: "Nom", viewName: "Table" });
    const attachments = newId();
    const pageId = newId();
    const rowId = newId();
    const otherId = newId();
    const created = await tx([
      ...ops,
      { type: "property.create", id: attachments, databaseId, name: "Pièces", propertyType: "files", position: positionBetween("a0", null) },
      page(pageId, "Projet"),
      { type: "page.update", id: pageId, patch: { cover: cover!.url } },
      page(rowId, "Dossier", databaseId, { [attachments]: [attached!] }),
      page(otherId, "Ailleurs"),
    ]);
    expect(created.status).toBe(200);
    await saveBody(pageId, body({ media: inBody, link: linked }));
    // The same file shown by another page stays when the first goes.
    await saveBody(otherId, body({ media: shared }));
    await saveBody(rowId, body({ media: shared }));

    expect((await tx([{ type: "page.trash", id: pageId }, { type: "page.trash", id: databaseId }])).status).toBe(200);
    await purgeTwice();
    for (const file of [cover, inBody, linked, attached, shared]) expect((await exists(file!)).row, file!.name).toBe(true);

    expect((await tx([{ type: "page.delete", id: pageId }, { type: "page.delete", id: databaseId }])).status).toBe(200);
    // Found unused once: kept a while longer, since a reference may be moving from one page to another.
    await purgeFiles(server.db, server.files);
    for (const file of [cover, inBody, linked, attached]) expect(await exists(file!), file!.name).toEqual({ row: true, content: `contenu de ${file!.name}` });

    await purgeTwice();
    for (const file of [cover, inBody, linked, attached]) expect(await exists(file!), file!.name).toEqual({ row: false, content: null });
    expect((await exists(shared!)).row).toBe(true);
    expect((await call("GET", cover!.url)).status).toBe(404);
  });

  it("leaves alone a file just uploaded, and forgets that a file was unused once it is used again", async () => {
    const { file: fresh } = await upload("à-insérer.png", "image/png", "frais");
    const later = await oldUpload("plus-tard.png");
    await purgeFiles(server.db, server.files);
    const marks = await server.db.select({ id: files.id, unusedSince: files.unusedSince }).from(files).where(inArray(files.id, [fresh!.id, later.id]));
    expect(Object.fromEntries(marks.map((row) => [row.id, row.unusedSince !== null]))).toEqual({ [fresh!.id]: false, [later.id]: true });

    const pageId = newId();
    expect((await tx([page(pageId, "Finalement")])).status).toBe(200);
    await saveBody(pageId, body({ media: later }));
    await server.db
      .update(files)
      .set({ unusedSince: new Date(Date.now() - FILE_GRACE_MS - 60_000) })
      .where(eq(files.id, later.id));
    await purgeFiles(server.db, server.files);
    const [row] = await server.db.select({ unusedSince: files.unusedSince }).from(files).where(eq(files.id, later.id));
    expect(row).toEqual({ unusedSince: null });
    expect((await exists(fresh!)).row).toBe(true);
  });
  it("stops between two batches when told to, leaving everything as the next purge expects it", async () => {
    const file = await oldUpload("interrompu.png");
    await server.db.update(files).set({ unusedSince: new Date(Date.now() - FILE_GRACE_MS - 60_000) }).where(eq(files.id, file.id));
    // Stopped while it reads the pages: after its first batch.
    const stop = new AbortController();
    let reads = 0;
    const interrupted = new Proxy(server.db, {
      get(target, key, receiver) {
        if (key === "select") return (...args: unknown[]) => (++reads === 2 && stop.abort(), (target.select as (...a: unknown[]) => unknown)(...args));
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    await expect(purgeFiles(interrupted, server.files, { signal: stop.signal })).rejects.toThrow();
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(await exists(file)).toEqual({ row: true, content: "contenu de interrompu.png" });
    await purgeFiles(server.db, server.files);
    expect(await exists(file)).toEqual({ row: false, content: null });
  });

  it("keeps a file a body open for editing shows again, before it is saved", async () => {
    const file = await oldUpload("collé.png");
    await server.db.update(files).set({ unusedSince: new Date(Date.now() - FILE_GRACE_MS - 60_000) }).where(eq(files.id, file.id));
    await purgeFiles(server.db, server.files, { live: () => [body({ media: file })] });
    expect((await exists(file)).row).toBe(true);
    // Found in use: its mark is gone, and it starts over.
    const [row] = await server.db.select({ unusedSince: files.unusedSince }).from(files).where(eq(files.id, file.id));
    expect(row).toEqual({ unusedSince: null });
  });

  it("reads bodies a few megabytes at a time, and finds a file named by the last of them", async () => {
    const file = await oldUpload("au-fond.png");
    const pageIds = Array.from({ length: 120 }, () => newId());
    expect((await tx(pageIds.map((id, index) => page(id, `Page ${index}`)))).status).toBe(200);
    const last = pageIds.reduce((a, b) => (a > b ? a : b));
    for (const id of pageIds) await saveBody(id, body({ text: "x".repeat(200_000), ...(id === last ? { media: file } : {}) }));
    await purgeTwice();
    expect((await exists(file)).row).toBe(true);
  }, 60_000);
});

it("records an upload before storing it: a store that fails leaves nothing behind, or leaves it to the purge", async () => {
  const { put, remove } = server.files;
  const count = async () => (await server.db.select({ id: files.id }).from(files)).length;
  const before = await count();
  server.files.put = () => Promise.reject(new Error("disque plein"));
  try {
    expect((await upload("perdu.png", "image/png", "rien")).status).toBe(500);
    expect(await count()).toBe(before);
    // What was written cannot be removed either: the record stays, for the purge to remove both.
    server.files.remove = () => Promise.reject(new Error("disque en panne"));
    expect((await upload("perdu.png", "image/png", "rien")).status).toBe(500);
    expect(await count()).toBe(before + 1);
  } finally {
    server.files.put = put;
    server.files.remove = remove;
  }
});
