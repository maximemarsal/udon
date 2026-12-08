import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";
import { newId, positionBetween, type FileRef, type Op } from "@app/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { files, pageDocs, pages } from "../src/db/schema";
import { documentFromState } from "../src/features/text";
import { planNotionImport, type ArchiveFile } from "../src/notion";
import { startServer } from "../src/server";
import { openZip, ZipError } from "../src/zip";

/**
 * Importing the export of a Notion workspace: the ZIP is read from disk, the tree of pages and
 * databases comes back in Udon with its links, pictures and files, every column gets a type
 * deduced from its values, and an export Udon cannot read leaves nothing behind.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
let server: Awaited<ReturnType<typeof startServer>>;
let base: string;
let workspaceId = "";

// ------------------------------------------------------------------ a ZIP writer, for the tests

interface ZipInput {
  name: string;
  data: Buffer | string;
  /** Stored as it is instead of deflated. */
  store?: boolean;
}

/** An archive as zip tools write them; with `zip64`, sizes and offsets go in ZIP64 records. */
function zip(inputs: ZipInput[], options: { zip64?: boolean } = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const input of inputs) {
    const data = Buffer.isBuffer(input.data) ? input.data : Buffer.from(input.data, "utf8");
    const packed = input.store ? data : deflateRawSync(data);
    const name = Buffer.from(input.name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(options.zip64 ? 45 : 20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(input.store ? 0 : 8, 8);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, packed);

    const extra = options.zip64 ? Buffer.alloc(28) : Buffer.alloc(0);
    if (options.zip64) {
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(24, 2);
      extra.writeBigUInt64LE(BigInt(data.length), 4);
      extra.writeBigUInt64LE(BigInt(packed.length), 12);
      extra.writeBigUInt64LE(BigInt(offset), 20);
    }
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(options.zip64 ? 45 : 20, 4);
    central.writeUInt16LE(options.zip64 ? 45 : 20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(input.store ? 0 : 8, 10);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(options.zip64 ? 0xffffffff : packed.length, 20);
    central.writeUInt32LE(options.zip64 ? 0xffffffff : data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt32LE(options.zip64 ? 0xffffffff : offset, 42);
    centrals.push(central, name, extra);
    offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  if (!options.zip64) {
    end.writeUInt16LE(inputs.length, 8);
    end.writeUInt16LE(inputs.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
  }
  const record = Buffer.alloc(56);
  record.writeUInt32LE(0x06064b50, 0);
  record.writeBigUInt64LE(44n, 4);
  record.writeUInt16LE(45, 12);
  record.writeUInt16LE(45, 14);
  record.writeBigUInt64LE(BigInt(inputs.length), 24);
  record.writeBigUInt64LE(BigInt(inputs.length), 32);
  record.writeBigUInt64LE(BigInt(directory.length), 40);
  record.writeBigUInt64LE(BigInt(offset), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(offset + directory.length), 8);
  locator.writeUInt32LE(1, 16);
  end.writeUInt16LE(0xffff, 8);
  end.writeUInt16LE(0xffff, 10);
  end.writeUInt32LE(0xffffffff, 12);
  end.writeUInt32LE(0xffffffff, 16);
  return Buffer.concat([...locals, directory, record, locator, end]);
}

async function onDisk(bytes: Buffer): Promise<string> {
  const file = path.join(tmpdir(), `udon-test-${newId()}.zip`);
  await writeFile(file, bytes);
  return file;
}

// ------------------------------------------------------------------ an export, as Notion writes it

const id = () => newId().replace(/-/g, "");
const ids = { projets: id(), roadmap: id(), taches: id(), site: id(), logo: id(), clients: id(), annuaire: id(), durand: id(), martin: id() };
const enc = (text: string) => encodeURIComponent(text).replace(/%2F/g, "/");
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a5e90000000049454e44ae426082", "hex");

const P = `Projets ${ids.projets}`;
const T = `${P}/Tâches ${ids.taches}`;
const C = `Clients ${ids.clients}`;
const A = `${C}/Annuaire ${ids.annuaire}`;

const tachesHeader = "Nom,Statut,Tags,Échéance,Estimation,Fait,Client,Pièces,Lien";
const relationTo = (name: string, who: string) => `${name} (${enc(`../${A}/${name} ${who}.md`)})`;
const notionExport: ZipInput[] = [
  {
    name: `${P}.md`,
    data: [
      "# Projets",
      "",
      "Notre **feuille de route**.",
      "",
      `[Roadmap](${enc(`${P}/Roadmap ${ids.roadmap}.md`)})`,
      "",
      `![logo.png](${enc(`${P}/logo.png`)})`,
      "",
      `[Tâches](${enc(`${T}_all.csv`)})`,
      "",
      `Voir [les clients](${enc(`${C}.md`)}) et [la roadmap en ligne](https://www.notion.so/Roadmap-${ids.roadmap}?pvs=21).`,
      "",
      `[contrat.pdf](${enc(`${P}/contrat.pdf`)})`,
    ].join("\n"),
  },
  { name: `${P}/Roadmap ${ids.roadmap}.md`, data: "# Roadmap\n\n- [x] Maquette\n- [ ] Mise en ligne\n" },
  { name: `${P}/logo.png`, data: PNG, store: true },
  { name: `${P}/contrat.pdf`, data: "%PDF-1.4 contrat" },
  // The view's file has only the rows it showed; `_all` has them all.
  { name: `${T}.csv`, data: `﻿${tachesHeader}\nSite web,En cours,"web, design","December 8, 2026",1 200 €,Yes,${relationTo("Durand", ids.durand)},,https://exemple.fr\n` },
  {
    name: `${T}_all.csv`,
    data: [
      `﻿${tachesHeader}`,
      `Site web,En cours,"web, design","December 8, 2026",1 200 €,Yes,"${relationTo("Durand", ids.durand)}",${enc(`Tâches ${ids.taches}/Site web ${ids.site}/brief.pdf`)},https://exemple.fr`,
      `Logo,Fait,"design, print","December 10, 2026 → December 12, 2026",350 €,No,"${relationTo("Durand", ids.durand)}, ${relationTo("Martin", ids.martin)}",,https://exemple.fr/logo`,
      `Flyer,En cours,print,,80 €,No,,,`,
    ].join("\n"),
  },
  { name: `${T}/Site web ${ids.site}.md`, data: "# Site web\n\nStatut: En cours\nTags: web, design\n\nCorps de la **tâche**.\n" },
  { name: `${T}/Site web ${ids.site}/brief.pdf`, data: "%PDF-1.4 brief" },
  { name: `${C}.md`, data: `# Clients\n\nNos clients.\n\n[Annuaire](${enc(`${A}.csv`)})\n` },
  { name: `${A}.csv`, data: "Nom,Ville\nDurand,Lyon\nMartin,Lyon\n" },
  { name: `${A}/Durand ${ids.durand}.md`, data: "# Durand\n\nVille: Lyon\n\nClient depuis 2020.\n" },
  { name: `${A}/Martin ${ids.martin}.md`, data: "# Martin\n\nVille: Lyon\n" },
  { name: "__MACOSX/._Projets.md", data: "junk" },
];

// ------------------------------------------------------------------ people

class Client {
  cookie = "";
  userId = "";
  constructor(public name: string) {}

  async request<T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: T }> {
    const raw = Buffer.isBuffer(body);
    const response = await fetch(base + url, {
      method,
      headers: { origin: base, cookie: this.cookie, ...(raw ? { "content-type": "application/zip" } : { "content-type": "application/json" }), ...headers },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    const setCookie = response.headers.getSetCookie();
    if (setCookie.length > 0) this.cookie = setCookie.map((value) => value.split(";")[0]).join("; ");
    const text = await response.text();
    return { status: response.status, data: (text && /json/.test(response.headers.get("content-type") ?? "") ? JSON.parse(text) : text) as T };
  }

  async signUp(inviteToken?: string) {
    const result = await this.request<{ user?: { id: string } }>(
      "POST",
      "/api/auth/sign-up/email",
      { name: this.name, email: `${this.name}-${newId()}@example.test`, password: "correct horse battery" },
      inviteToken ? { "x-invite-token": inviteToken } : {},
    );
    this.userId = result.data.user!.id;
  }

  importNotion(archive: Buffer, title = "Notion (essai)") {
    return this.request<{ pageId: string; pages: number; databases: number; rows: number; files: number; error?: string }>(
      "POST",
      `/api/workspaces/${workspaceId}/import/notion?title=${encodeURIComponent(title)}`,
      archive,
    );
  }
}

const alice = new Client("alice");
const bob = new Client("bob");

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
  await alice.signUp();
  workspaceId = (await alice.request<{ workspace: { id: string } }>("POST", "/api/setup", { workspaceName: "Import" })).data.workspace.id;
  const invite = await alice.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`);
  await bob.signUp(invite.data.token);
  await bob.request("POST", `/api/invites/${invite.data.token}/accept`);
});

afterAll(async () => {
  await server.close();
});

type Row = { id: string; title: string; properties: Record<string, unknown> };
type Body = { type: string; attrs?: Record<string, unknown>; content?: Body[]; text?: string; marks?: { type: string; attrs?: { href?: string } }[] };

/** A page body as blocks, read back from what was stored. */
async function blocksOf(pageId: string): Promise<Body[]> {
  const [stored] = await server.db.select().from(pageDocs).where(eq(pageDocs.pageId, pageId));
  const document = documentFromState(new Uint8Array(stored!.state));
  const toJson = (node: Y.XmlElement | Y.XmlText): Body[] => {
    if (node instanceof Y.XmlText) {
      return (node.toDelta() as { insert: string; attributes?: Record<string, { href?: string }> }[]).map((part) => ({
        type: "text",
        text: part.insert,
        ...(part.attributes ? { marks: Object.entries(part.attributes).map(([type, attrs]) => ({ type, attrs })) } : {}),
      }));
    }
    const attrs = node.getAttributes();
    return [{ type: node.nodeName, ...(Object.keys(attrs).length > 0 ? { attrs } : {}), content: node.toArray().flatMap((child) => toJson(child as Y.XmlElement)) }];
  };
  return document
    .getXmlFragment("default")
    .toArray()
    .flatMap((child) => toJson(child as Y.XmlElement));
}

describe("an import from Notion", () => {
  it("brings back the tree, the text, the pictures and files, and the databases with typed columns", async () => {
    const before = await server.db.select().from(files).where(eq(files.workspaceId, workspaceId));
    const imported = await alice.importNotion(zip(notionExport));
    expect(imported.status).toBe(200);
    expect(imported.data).toMatchObject({ pages: 4, databases: 2, rows: 5 });
    // The logo, the contract and the brief, once each.
    expect(imported.data.files).toBe(3);
    expect((await server.db.select().from(files).where(eq(files.workspaceId, workspaceId))).length).toBe(before.length + 3);

    const all = await server.db.select().from(pages).where(eq(pages.workspaceId, workspaceId));
    const byTitle = (title: string) => all.filter((page) => page.title === title);
    const wrapper = all.find((page) => page.id === imported.data.pageId)!;
    expect(wrapper).toMatchObject({ title: "Notion (essai)", parentId: null, kind: "page" });
    const [projets] = byTitle("Projets");
    const [clients] = byTitle("Clients");
    const [roadmap] = byTitle("Roadmap");
    const [taches] = byTitle("Tâches");
    const [annuaire] = byTitle("Annuaire");
    expect(projets!.parentId).toBe(wrapper.id);
    expect(clients!.parentId).toBe(wrapper.id);
    expect(roadmap!.parentId).toBe(projets!.id);
    expect(taches).toMatchObject({ kind: "database", parentId: projets!.id });
    expect(annuaire).toMatchObject({ kind: "database", parentId: clients!.id });
    // In the order the parent's text gives them, not by name: Roadmap before Tâches.
    expect(roadmap!.position < taches!.position).toBe(true);

    // The wrapper shows what it holds, by name since nothing mentions them.
    expect((await blocksOf(wrapper.id)).map((block) => [block.type, block.attrs])).toEqual([
      ["pageLink", { pageId: clients!.id }],
      ["pageLink", { pageId: projets!.id }],
    ]);

    // Links to pages inside become those pages; the picture and the PDF become files of the workspace.
    const body = await blocksOf(projets!.id);
    expect(body.map((block) => block.type)).toEqual(["paragraph", "pageLink", "media", "databaseBlock", "paragraph", "media"]);
    expect(body[1]!.attrs).toEqual({ pageId: roadmap!.id });
    expect(body[3]!.attrs).toEqual({ databaseId: taches!.id });
    const logo = body[2]!.attrs as { kind: string; src: string; name: string; mime: string; caption?: string };
    expect(logo).toMatchObject({ kind: "image", name: "logo.png", mime: "image/png" });
    expect(logo.caption ?? "").toBe("");
    const picture = await fetch(base + logo.src, { headers: { cookie: alice.cookie } });
    expect(Buffer.from(await picture.arrayBuffer())).toEqual(PNG);
    expect(body[5]!.attrs).toMatchObject({ kind: "pdf", name: "contrat.pdf", mime: "application/pdf" });
    const links = body[4]!.content!.flatMap((part) => part.marks?.filter((mark) => mark.type === "link").map((mark) => mark.attrs!.href) ?? []);
    // A relative link and a notion.so address both lead to the imported pages.
    expect(links).toEqual([`/p/${clients!.id}`, `/p/${roadmap!.id}`]);
    expect(body[0]!.content!.find((part) => part.text === "feuille de route")!.marks!.map((mark) => mark.type)).toEqual(["bold"]);
    expect((await blocksOf(roadmap!.id)).map((block) => block.type)).toEqual(["taskList"]);

    // Read as a script reads them: columns by name, options by name.
    const key = (await alice.request<{ secret: string }>("POST", `/api/workspaces/${workspaceId}/api-keys`, { name: "Vérification" })).data.secret;
    const v1 = async <T>(url: string) => (await (await fetch(`${base}/api/v1${url}`, { headers: { authorization: `Bearer ${key}` } })).json()) as T;
    const schema = await v1<{ database: { properties: { name: string; type: string; options?: string[] }[] } }>(`/databases/${taches!.id}`);
    expect(Object.fromEntries(schema.database.properties.map((property) => [property.name, property.type]))).toEqual({
      Nom: "title",
      Statut: "select",
      Tags: "multi_select",
      Échéance: "date",
      Estimation: "number",
      Fait: "checkbox",
      Client: "relation",
      Pièces: "files",
      Lien: "url",
    });
    expect(schema.database.properties.find((property) => property.name === "Tags")!.options).toEqual(["web", "design", "print"]);

    const { rows } = await v1<{ rows: Row[] }>(`/databases/${taches!.id}/rows`);
    expect(rows.map((row) => row.title)).toEqual(["Site web", "Logo", "Flyer"]);
    const directory = await v1<{ rows: Row[] }>(`/databases/${annuaire!.id}/rows`);
    const durand = directory.rows.find((row) => row.title === "Durand")!;
    const martin = directory.rows.find((row) => row.title === "Martin")!;
    expect(directory.rows.map((row) => row.properties.Ville)).toEqual(["Lyon", "Lyon"]);
    const [site, logoRow, flyer] = rows;
    expect(site!.properties).toMatchObject({
      Statut: "En cours",
      Tags: ["web", "design"],
      Échéance: { start: "2026-12-08" },
      Estimation: 1200,
      Fait: true,
      Client: [durand.id],
      Lien: "https://exemple.fr",
    });
    expect((site!.properties.Pièces as FileRef[]).map((file) => [file.name, file.mime])).toEqual([["brief.pdf", "application/pdf"]]);
    expect(logoRow!.properties).toMatchObject({ Échéance: { start: "2026-12-10", end: "2026-12-12" }, Fait: false, Client: [durand.id, martin.id], Tags: ["design", "print"] });
    expect(flyer!.properties).toMatchObject({ Tags: ["print"], Client: null, Échéance: null });

    // A row keeps its text, without the lines of properties Notion writes above it.
    const [siteBody] = await server.db.select().from(pageDocs).where(eq(pageDocs.pageId, site!.id));
    expect(siteBody!.text).toContain("Corps de la tâche.");
    expect(siteBody!.text).not.toContain("Statut");
  });

  it("reads an export sent as an archive of parts, in ZIP64", async () => {
    const part = zip([{ name: `Seule page ${id()}.md`, data: "# Seule page\n\nBonjour." }], { zip64: true });
    const imported = await alice.importNotion(zip([{ name: "Export-Part-1.zip", data: part, store: true }]));
    expect(imported.status).toBe(200);
    expect(imported.data).toMatchObject({ pages: 1, databases: 0, rows: 0, files: 0 });
    // A single page at the top is imported as it is, without a page around it.
    const [page] = await server.db.select().from(pages).where(eq(pages.id, imported.data.pageId));
    expect(page).toMatchObject({ title: "Seule page", parentId: null });
  });

  it("refuses what it cannot read, and then keeps nothing of it", async () => {
    const count = async () => ({
      pages: (await server.db.select().from(pages).where(eq(pages.workspaceId, workspaceId))).length,
      files: (await server.db.select().from(files).where(eq(files.workspaceId, workspaceId))).length,
    });
    const before = await count();

    const notZip = await alice.importNotion(Buffer.from("ceci n'est pas une archive"));
    expect(notZip).toMatchObject({ status: 422, data: { error: "Ce fichier n'est pas une archive ZIP lisible." } });
    const noPages = await alice.importNotion(zip([{ name: "photo.png", data: PNG }]));
    expect(noPages).toMatchObject({ status: 422, data: { error: "Cette archive ne contient pas de pages Notion : exportez au format « Markdown & CSV »." } });

    // A page whose bytes do not match its checksum: the picture stored before it goes too.
    const damaged = zip([
      { name: `A ${id()}.md`, data: `# A\n\n![x](x.png)` },
      { name: "x.png", data: PNG, store: true },
      { name: `B ${id()}.md`, data: "# B\n\nTexte original", store: true },
    ]);
    const at = damaged.indexOf("Texte original");
    damaged.write("Texte modifié!", at, "latin1");
    expect(await alice.importNotion(damaged)).toMatchObject({ status: 422, data: { error: "Cette archive est abîmée : téléchargez l'exportation de nouveau." } });
    expect(await count()).toEqual(before);

    // Guests do not bring pages into the workspace.
    expect((await alice.request("POST", `/api/workspaces/${workspaceId}/members/${bob.userId}`, { role: "guest" })).status).toBe(200);
    expect(await bob.importNotion(zip(notionExport))).toMatchObject({ status: 403, data: { error: "Seuls les membres de l'espace peuvent importer des pages." } });
    expect(await count()).toEqual(before);
  });
});

describe("a large import", () => {
  it("brings thousands of rows and hundreds of pages in one go", async () => {
    const root = `Wiki ${id()}`;
    const inputs: ZipInput[] = [{ name: `${root}.md`, data: "# Wiki\n" }];
    for (let index = 0; index < 300; index++) inputs.push({ name: `${root}/Page ${index} ${id()}.md`, data: `# Page ${index}\n\nTexte de la page ${index}.\n` });
    const lines = ["Nom,Statut,Montant,Échéance"];
    for (let index = 0; index < 2_000; index++) lines.push(`Ligne ${index},${["À faire", "En cours", "Fait"][index % 3]},${index * 10} €,"December ${(index % 28) + 1}, 2026"`);
    inputs.push({ name: `${root}/Suivi ${id()}.csv`, data: lines.join("\n") });
    const imported = await alice.importNotion(zip(inputs));
    expect(imported.status).toBe(200);
    expect(imported.data).toMatchObject({ pages: 301, databases: 1, rows: 2_000 });
  }, 120_000);
});

describe("the ZIP reader", () => {
  it("refuses an entry that inflates past the size it declares", async () => {
    const big = Buffer.alloc(1024 * 1024, "a");
    const archive = zip([{ name: "bombe.txt", data: big }]);
    // Declare one byte instead of a megabyte, in both headers.
    const central = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    archive.writeUInt32LE(1, central + 24);
    archive.writeUInt32LE(1, 22);
    const reader = await openZip(await onDisk(archive));
    try {
      expect(reader.entries[0]!.size).toBe(1);
      await expect(reader.read(reader.entries[0]!, 10 * 1024 * 1024)).rejects.toMatchObject({ code: "damaged" });
      await expect(reader.read(reader.entries[0]!, 0)).rejects.toBeInstanceOf(ZipError);
    } finally {
      await reader.close();
    }
  });

  it("refuses encrypted entries and archives split over several files", async () => {
    const archive = zip([{ name: "secret.md", data: "# Secret" }]);
    const central = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    archive.writeUInt16LE(0x0801, central + 8);
    const reader = await openZip(await onDisk(archive));
    await expect(reader.read(reader.entries[0]!, 1024)).rejects.toMatchObject({ code: "encrypted" });
    await reader.close();

    const split = zip([{ name: "a.md", data: "# A" }]);
    split.writeUInt16LE(1, split.length - 22 + 4);
    await expect(openZip(await onDisk(split))).rejects.toMatchObject({ code: "split" });
  });
});

describe("the columns of a Notion database", () => {
  /** The types and values the import gives to a database of one CSV. */
  async function columns(csv: string) {
    const archive: ArchiveFile[] = [
      { path: `Base ${id()}.csv`, size: csv.length, read: async () => Buffer.from(csv, "utf8") },
    ];
    const plan = await planNotionImport(archive, { parentId: null, position: positionBetween(null, null), wrapperTitle: "Import", storeFile: async () => null });
    const created = plan.ops.filter((op): op is Extract<Op, { type: "property.create" }> => op.type === "property.create");
    const rows = plan.ops.filter((op): op is Extract<Op, { type: "page.create" }> => op.type === "page.create" && op.kind === "page");
    return {
      types: Object.fromEntries(created.map((op) => [op.name, op.propertyType])),
      config: (name: string) => created.find((op) => op.name === name)!.config,
      values: (name: string) => {
        const property = created.find((op) => op.name === name)!;
        return rows.map((row) => row.props?.[property.id] ?? null);
      },
    };
  }

  it("reads dates as Notion writes them, in English, in French and in figures", async () => {
    const result = await columns(
      [
        "Nom,Anglais,Français,Chiffres,Américain,Plage",
        `A,"December 8, 2026 3:45 PM",8 décembre 2026 15:45,25/12/2026,12/25/2026,"Jan 1, 2027 → Jan 3, 2027"`,
        `B,"February 29, 2028",1er mars 2027,03/04/2026,02/13/2026,2027-01-05`,
      ].join("\n"),
    );
    expect(result.types).toMatchObject({ Anglais: "date", Français: "date", Chiffres: "date", Américain: "date", Plage: "date" });
    expect(result.values("Anglais")).toEqual([{ start: "2026-12-08T15:45:00", includeTime: true }, { start: "2028-02-29" }]);
    expect(result.values("Français")).toEqual([{ start: "2026-12-08T15:45:00", includeTime: true }, { start: "2027-03-01" }]);
    // Day first, as a value past 12 in first place shows; month first, as one in second place does.
    expect(result.values("Chiffres")).toEqual([{ start: "2026-12-25" }, { start: "2026-04-03" }]);
    expect(result.values("Américain")).toEqual([{ start: "2026-12-25" }, { start: "2026-02-13" }]);
    expect(result.values("Plage")).toEqual([{ start: "2027-01-01", end: "2027-01-03" }, { start: "2027-01-05" }]);
  });

  it("tells numbers, amounts and percentages, and keeps text that is not one of them", async () => {
    const result = await columns(
      [
        "Nom,Montant,Part,Quantité,Note,Faux jour,Contact",
        `A,"1 234,50 €",50%,"1,200",Appeler lundi,31/02/2026,anne@exemple.fr`,
        `B,80 €,12.5%,3,Rien de prévu,01/01/2026,paul@exemple.fr`,
        `C,0 €,100%,-4,Relancer,02/01/2026,`,
      ].join("\n"),
    );
    expect(result.types).toEqual({ Nom: "title", Montant: "number", Part: "number", Quantité: "number", Note: "text", "Faux jour": "text", Contact: "email" });
    expect(result.config("Montant")).toEqual({ numberFormat: "euro" });
    expect(result.values("Montant")).toEqual([1234.5, 80, 0]);
    expect(result.config("Part")).toEqual({ numberFormat: "percent" });
    expect(result.values("Part")).toEqual([0.5, 0.125, 1]);
    expect(result.values("Quantité")).toEqual([1200, 3, -4]);
  });
});
