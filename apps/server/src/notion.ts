import path from "node:path";
import {
  MAX_OPTIONS,
  newId,
  OPTION_COLORS,
  parseCsv,
  positionsAfter,
  type DateValue,
  type FileRef,
  type ID,
  type Op,
  type PropertyConfig,
  type PropertyType,
  type PropValue,
  type SelectOption,
} from "@app/shared";
import { markdownToBlocks, safeHref, type Block } from "@app/shared/markdown";

/**
 * Turns the export of a Notion workspace ("Markdown & CSV") into what Udon stores: the operations
 * that create its pages, databases and rows, and the body of each page. Pure apart from reading the
 * archive and storing the files it refers to, which the caller provides.
 *
 * The export is a tree of files: a page is `Title <32 hex>.md`, what it contains sits in the folder
 * `Title <32 hex>/`; a database is `Title <32 hex>.csv` (or `_all.csv`, every row of it), its rows
 * are the `.md` files of its folder. Links between pages and to attachments are relative paths.
 * The CSV carries no types: each column's is deduced from its values.
 */

export interface ArchiveFile {
  /** Path inside the archive, `/` between folders, Unicode form C. */
  path: string;
  size: number;
  read(maxBytes: number): Promise<Buffer>;
}

export interface ImportOptions {
  parentId: ID | null;
  /** Where the imported pages go among the pages of `parentId`. */
  position: string;
  /** Title of the page that holds what was imported, when the export has several pages at its top. */
  wrapperTitle: string;
  /** Stores a file of the archive, for a page or a value: called once per file. Null leaves it out (a damaged file). */
  storeFile(file: ArchiveFile, mime: string): Promise<FileRef | null>;
}

export interface ImportPlan {
  ops: Op[];
  bodies: Map<ID, Block[]>;
  /** The pages created at `parentId`: one, holding everything. */
  rootId: ID;
  counts: { pages: number; databases: number; rows: number; files: number };
}

export class NotionImportError extends Error {
  constructor(readonly code: "empty" | "too-many-pages" | "too-many-rows" | "too-large-text") {
    super(code);
  }
}

export const MAX_IMPORTED_PAGES = 50_000;
export const MAX_IMPORTED_ROWS = 20_000;
export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
const MAX_TEXT_BYTES = 20 * 1024 * 1024;
const MAX_NAME = 200;
const MAX_TITLE = 2_000;
const MAX_TEXT_VALUE = 20_000;
const MAX_FILES_PER_VALUE = 50;

const NOTION_ID = /\s+[0-9a-f]{32}$/i;

/** The name Notion gave a file, without its id and extension. */
function baseTitle(file: string): string {
  const name = path.posix.basename(file).replace(/(_all)?\.(md|csv)$/i, "");
  return name.replace(NOTION_ID, "").trim();
}

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  heic: "image/heic",
  pdf: "application/pdf",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  m4a: "audio/x-m4a",
  wav: "audio/wav",
  ogg: "audio/ogg",
  txt: "text/plain",
  csv: "text/csv",
  json: "application/json",
  zip: "application/zip",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function mimeOf(file: string): string {
  return MIME[path.posix.extname(file).slice(1).toLowerCase()] ?? "application/octet-stream";
}

/** The kind of block that shows a file best, as the editor names them. */
function mediaKind(mime: string): "image" | "video" | "audio" | "pdf" | "file" {
  if (/^image\/(png|jpeg|gif|webp|avif|svg\+xml)$/.test(mime)) return "image";
  if (/^video\/(mp4|webm|ogg)$/.test(mime)) return "video";
  if (/^audio\//.test(mime)) return "audio";
  if (mime === "application/pdf") return "pdf";
  return "file";
}

function decodePath(reference: string): string {
  const bare = reference.replace(/^<|>$/g, "").split(/[?#]/)[0]!;
  try {
    return decodeURIComponent(bare);
  } catch {
    return bare;
  }
}

/** The archive path a relative reference of a file leads to, or null when it leaves the archive. */
function resolve(from: string, reference: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(reference) || reference.startsWith("/") || reference.startsWith("#")) return null;
  const joined = path.posix.normalize(path.posix.join(path.posix.dirname(from), decodePath(reference)));
  return joined.startsWith("../") || joined === ".." ? null : joined.normalize("NFC");
}

/** Every reference of a Markdown text: links and images, `[text](target)` and `![alt](target)`. */
function references(markdown: string): string[] {
  return [...markdown.matchAll(/\]\((<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\)/g)].map((match) => match[1]!);
}

interface Node {
  key: string;
  kind: "page" | "database" | "row";
  id: ID;
  title: string;
  file: ArchiveFile;
  /** The Markdown of a page or row, once read. */
  text: string;
  parent: Node | null;
  children: Node[];
}

// ------------------------------------------------------------------ values

const MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  janvier: 1, février: 2, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, août: 8, aout: 8, septembre: 9, octobre: 10, novembre: 11, décembre: 12, decembre: 12,
  janv: 1, févr: 2, fevr: 2, avr: 4, juil: 7, déc: 12,
};

const pad = (value: number) => String(value).padStart(2, "0");

function day(year: number, month: number, date: number): string | null {
  if (month < 1 || month > 12 || date < 1 || year < 1000 || year > 9999) return null;
  const check = new Date(Date.UTC(year, month - 1, date));
  return check.getUTCMonth() === month - 1 && check.getUTCDate() === date ? `${year}-${pad(month)}-${pad(date)}` : null;
}

function withTime(date: string, hours?: string, minutes?: string, meridiem?: string): { value: string; time: boolean } | null {
  if (hours === undefined) return { value: date, time: false };
  let hour = Number(hours);
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem.toLowerCase() === "pm" ? 12 : 0);
  }
  if (hour > 23 || Number(minutes) > 59) return null;
  return { value: `${date}T${pad(hour)}:${minutes}:00`, time: true };
}

const TIME = String.raw`(?:,?\s+(?:à\s+)?(\d{1,2})[:h](\d{2})(?:\s*([ap]m))?)?`;
const WORD_MONTH_FIRST = new RegExp(String.raw`^([a-zéûè]+)\.?\s+(\d{1,2}),?\s+(\d{4})${TIME}$`, "i");
const DAY_FIRST = new RegExp(String.raw`^(\d{1,2})(?:er)?\s+([a-zéûè]+)\.?\s+(\d{4})${TIME}$`, "i");
const ISO = new RegExp(String.raw`^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$`);
const SLASHES = new RegExp(String.raw`^(\d{1,4})[/.](\d{1,2})[/.](\d{1,4})${TIME}$`, "i");

/** How a column writes numeric dates whose order the values alone do not tell. */
type SlashOrder = "dmy" | "mdy";

function oneDate(text: string, order: SlashOrder): { value: string; time: boolean } | null {
  const value = text.trim().replace(/^@/, "");
  let match = WORD_MONTH_FIRST.exec(value);
  if (match) {
    const month = MONTHS[match[1]!.toLowerCase()];
    const date = month ? day(Number(match[3]), month, Number(match[2])) : null;
    return date ? withTime(date, match[4], match[5], match[6]) : null;
  }
  match = DAY_FIRST.exec(value);
  if (match) {
    const month = MONTHS[match[2]!.toLowerCase()];
    const date = month ? day(Number(match[3]), month, Number(match[1])) : null;
    return date ? withTime(date, match[4], match[5], match[6]) : null;
  }
  match = ISO.exec(value);
  if (match) {
    const date = day(Number(match[1]), Number(match[2]), Number(match[3]));
    return date ? withTime(date, match[4], match[5]) : null;
  }
  match = SLASHES.exec(value);
  if (match) {
    const [a, b, c] = [match[1]!, match[2]!, match[3]!];
    const date =
      a.length === 4 ? day(Number(a), Number(b), Number(c)) : c.length === 4 ? (order === "dmy" ? day(Number(c), Number(b), Number(a)) : day(Number(c), Number(a), Number(b))) : null;
    return date ? withTime(date, match[4], match[5], match[6]) : null;
  }
  return null;
}

function parseDate(text: string, order: SlashOrder): DateValue | null {
  const [from, to, ...rest] = text.split(/\s+→\s+/);
  if (rest.length > 0) return null;
  const start = oneDate(from!, order);
  if (!start) return null;
  if (to === undefined) return start.time ? { start: start.value, includeTime: true } : { start: start.value };
  const end = oneDate(to, order);
  if (!end) return null;
  return start.time || end.time ? { start: start.value, end: end.value, includeTime: true } : { start: start.value, end: end.value };
}

/** Numeric dates are day first unless a value shows otherwise: a day past 12 in second place. */
function slashOrder(values: string[]): SlashOrder {
  let dayFirst = false;
  let monthFirst = false;
  for (const value of values) {
    const match = /^(\d{1,2})[/.](\d{1,2})[/.]\d{4}/.exec(value.trim());
    if (!match) continue;
    if (Number(match[1]) > 12) dayFirst = true;
    if (Number(match[2]) > 12) monthFirst = true;
  }
  return monthFirst && !dayFirst ? "mdy" : "dmy";
}

type NumberFormat = "number" | "percent" | "euro" | "dollar";

function parseNumber(text: string): { value: number; format: NumberFormat } | null {
  let value = text.trim().replace(/[\s  ]/g, "");
  let format: NumberFormat = "number";
  if (/%$/.test(value)) (format = "percent"), (value = value.slice(0, -1));
  if (/^€|€$/.test(value)) (format = "euro"), (value = value.replace("€", ""));
  else if (/^-?\$|\$$/.test(value)) (format = "dollar"), (value = value.replace("$", ""));
  let normal: string | null = null;
  if (/^-?\d+(\.\d+)?$/.test(value)) normal = value;
  else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(value)) normal = value.replace(/,/g, "");
  else if (/^-?\d+,\d+$/.test(value)) normal = value.replace(",", ".");
  else if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(value)) normal = value.replace(/\./g, "").replace(",", ".");
  if (normal === null) return null;
  const number = Number(normal);
  if (!Number.isFinite(number)) return null;
  return { value: format === "percent" ? number / 100 : number, format };
}

const TRUE = new Set(["yes", "oui", "true", "vrai", "✓", "x"]);
const FALSE = new Set(["no", "non", "false", "faux", ""]);

/** The items of a list cell as Notion writes them: `a, b, c`. */
const items = (value: string) =>
  value
    .split(/,\s+/)
    .map((item) => item.trim())
    .filter(Boolean);

/** The items of a relation cell: `Title (path/to/Title id.md)`, or `Title (https://www.notion.so/…id)`. */
function relationItems(value: string): { title: string; reference: string }[] | null {
  const found: { title: string; reference: string }[] = [];
  const pattern = /\s*(.*?)\s+\(([^()]*?(?:\.md|[0-9a-f]{32}[^()]*))\)\s*(?:,|$)/giy;
  let match: RegExpExecArray | null;
  let end = 0;
  while ((match = pattern.exec(value)) !== null) {
    found.push({ title: match[1]!, reference: match[2]! });
    end = pattern.lastIndex;
    if (end >= value.length) break;
  }
  return end >= value.trimEnd().length && found.length > 0 ? found : null;
}

interface Column {
  name: string;
  type: PropertyType;
  config?: PropertyConfig;
  /** The value of a cell, once every row and file exists. */
  value(cell: string): Promise<PropValue>;
}

const truncate = (text: string, length: number) => (text.length > length ? text.slice(0, length) : text);

// ------------------------------------------------------------------ the import

export async function planNotionImport(files: ArchiveFile[], options: ImportOptions): Promise<ImportPlan> {
  const usable = files.filter((file) => !/(^|\/)(__MACOSX\/|\._|\.DS_Store$)/.test(file.path));
  const byPath = new Map(usable.map((file) => [file.path, file]));

  // The pages and databases, by the path of their file without its extension.
  const nodes = new Map<string, Node>();
  for (const file of usable) {
    if (/\.md$/i.test(file.path)) {
      const key = file.path.slice(0, -3);
      nodes.set(key, { key, kind: "page", id: newId(), title: baseTitle(file.path), file, text: "", parent: null, children: [] });
    }
  }
  for (const file of usable) {
    const all = /_all\.csv$/i.test(file.path);
    if (!all && !/\.csv$/i.test(file.path)) continue;
    const key = file.path.slice(0, all ? -8 : -4);
    // The `_all` file has every row; the other one only those of the view that was exported.
    if (!all && byPath.has(`${key}_all.csv`)) continue;
    if (nodes.has(key)) continue;
    nodes.set(key, { key, kind: "database", id: newId(), title: baseTitle(file.path), file, text: "", parent: null, children: [] });
  }
  if (nodes.size === 0) throw new NotionImportError("empty");
  if (nodes.size > MAX_IMPORTED_PAGES) throw new NotionImportError("too-many-pages");

  // A file's parent is the page or database whose folder holds it, the nearest one up.
  for (const node of nodes.values()) {
    for (let folder = path.posix.dirname(node.key); folder !== "." && folder !== "/"; folder = path.posix.dirname(folder)) {
      const owner = nodes.get(folder);
      if (owner) {
        node.parent = owner;
        break;
      }
    }
    if (node.kind === "page" && node.parent?.kind === "database") node.kind = "row";
  }
  // A row holds no pages in Udon: what Notion kept inside a row goes next to its database.
  for (const node of nodes.values()) {
    if (node.kind === "row") continue;
    while (node.parent && node.parent.kind !== "page") node.parent = node.parent.parent;
  }

  for (const node of nodes.values()) {
    if (node.kind === "database") continue;
    if (node.file.size > MAX_TEXT_BYTES) throw new NotionImportError("too-large-text");
    node.text = (await node.file.read(MAX_TEXT_BYTES)).toString("utf8").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
    const heading = /^#\s+(.+?)\s*#*\s*(\n|$)/.exec(node.text);
    if (heading) {
      node.title = heading[1]!.trim();
      node.text = node.text.slice(heading[0].length);
    }
  }

  // Order among siblings: as the parent's text mentions them, then by name.
  const mentioned = new Map<Node, number>();
  for (const node of nodes.values()) {
    references(node.text).forEach((reference, index) => {
      const target = resolve(node.file.path, reference);
      const found = target && (nodes.get(target.replace(/(_all)?\.(md|csv)$/i, "")) ?? null);
      if (found && found.parent === node && !mentioned.has(found)) mentioned.set(found, index);
    });
  }
  const order = (a: Node, b: Node) =>
    (mentioned.get(a) ?? Number.MAX_SAFE_INTEGER) - (mentioned.get(b) ?? Number.MAX_SAFE_INTEGER) || a.title.localeCompare(b.title) || a.key.localeCompare(b.key);
  const roots: Node[] = [];
  for (const node of nodes.values()) (node.parent ? node.parent.children : roots).push(node);
  for (const node of nodes.values()) node.children.sort(order);
  roots.sort(order);

  // Attachments, stored once each, as they are first needed.
  const stored = new Map<string, Promise<FileRef | null>>();
  const store = (filePath: string): Promise<FileRef | null> => {
    let pending = stored.get(filePath);
    if (!pending) {
      const file = byPath.get(filePath);
      pending =
        file && !/\.(md|csv)$/i.test(filePath) && file.size <= MAX_ATTACHMENT_BYTES ? options.storeFile(file, mimeOf(filePath)) : Promise.resolve(null);
      stored.set(filePath, pending);
    }
    return pending;
  };
  const nodeAt = (target: string) => nodes.get(target.replace(/(_all)?\.(md|csv)$/i, "")) ?? null;
  // Notion also links by address (`https://www.notion.so/Title-<id>`): pages are found by the id in their file name.
  const byNotionId = new Map<string, Node>();
  for (const node of nodes.values()) {
    const id = /([0-9a-f]{32})(_all)?$/i.exec(node.key)?.[1]?.toLowerCase();
    if (id && !byNotionId.has(id)) byNotionId.set(id, node);
  }
  /** The imported page a reference of a file leads to: by its path, or by the Notion id of an address. */
  const target = (from: string, reference: string): Node | null => {
    const local = resolve(from, reference);
    if (local !== null) return nodeAt(local);
    if (!/^https?:\/\/([\w-]+\.)?notion\.(so|site)\//i.test(reference)) return null;
    const id = /([0-9a-f]{32})(?:[?#]|$)/i.exec(reference.split(/[?#]/)[0]!)?.[1]?.toLowerCase();
    return id ? (byNotionId.get(id) ?? null) : null;
  };

  const ops: Op[] = [];
  const later: Op[] = [];
  const bodies = new Map<ID, Block[]>();
  let rowCount = 0;

  const rootId = roots.length === 1 ? roots[0]!.id : newId();
  if (roots.length > 1) {
    ops.push({ type: "page.create", id: rootId, parentId: options.parentId, kind: "page", title: truncate(options.wrapperTitle, MAX_TITLE), position: options.position });
    bodies.set(rootId, roots.map(blockFor));
  }

  /** The block that shows a page inside its parent: a link to it, or a database in the text. */
  function blockFor(node: Node): Block {
    return node.kind === "database" ? { type: "databaseBlock", attrs: { databaseId: node.id } } : { type: "pageLink", attrs: { pageId: node.id } };
  }

  /** The body of a page or row, its links and pictures pointing into the workspace. */
  async function bodyOf(node: Node, text: string): Promise<Block[]> {
    // Files first: the conversion asks for them one at a time and cannot wait.
    const files = new Map<string, FileRef>();
    for (const reference of references(text)) {
      const target = resolve(node.file.path, reference);
      if (!target || nodeAt(target)) continue;
      const file = await store(target);
      if (file) files.set(target, file);
    }
    const blocks = markdownToBlocks(text, {
      link(href) {
        const page = target(node.file.path, href);
        if (page) return `/p/${page.id}`;
        const local = resolve(node.file.path, href);
        return local === null ? safeHref(href) : (files.get(local)?.url ?? null);
      },
      image(src, alt): Block | null {
        const target = resolve(node.file.path, src);
        if (target === null) {
          const href = safeHref(src);
          return href && /^https?:/.test(href) ? { type: "media", attrs: { kind: "image", src: href, caption: alt } } : null;
        }
        const file = files.get(target);
        if (!file) return null;
        // Notion writes the file name as the text of a picture without a caption.
        const caption = alt === file.name || alt === path.posix.basename(target) ? "" : alt;
        return { type: "media", attrs: { kind: mediaKind(file.mime), src: file.url, name: file.name, size: file.size, mime: file.mime, caption } };
      },
    });

    // A line that is only a link to a page inside this one shows that page, as Udon shows its sub-pages;
    // one that is only a link to a file shows the file.
    const shown = new Set<ID>();
    const byUrl = new Map([...files.values()].map((file) => [file.url, file]));
    const result = blocks.map((block): Block => {
      const only = block.type === "paragraph" && block.content?.length === 1 ? block.content[0]! : null;
      const href = only?.marks?.find((mark) => mark.type === "link")?.attrs?.href;
      if (!href) return block;
      const child = node.children.find((candidate) => `/p/${candidate.id}` === href);
      if (child && !shown.has(child.id)) {
        shown.add(child.id);
        return blockFor(child);
      }
      const file = byUrl.get(href);
      if (file && mediaKind(file.mime) !== "image") return { type: "media", attrs: { kind: mediaKind(file.mime), src: file.url, name: file.name, size: file.size, mime: file.mime } };
      return block;
    });
    // Every page inside this one is shown in it: one that sat only in the sidebar would be hard to find.
    for (const child of node.children) if (!shown.has(child.id)) result.push(blockFor(child));
    return result;
  }

  async function createPage(node: Node, parentId: ID | null, position: string): Promise<void> {
    ops.push({ type: "page.create", id: node.id, parentId, kind: "page", title: truncate(node.title, MAX_TITLE), position });
    bodies.set(node.id, await bodyOf(node, node.text));
    await createChildren(node);
  }

  async function createChildren(node: Node): Promise<void> {
    const positions = positionsAfter(null, node.children.length);
    for (const [index, child] of node.children.entries()) {
      if (child.kind === "database") await createDatabase(child, node.id, positions[index]!);
      else await createPage(child, node.id, positions[index]!);
    }
  }

  async function createDatabase(node: Node, parentId: ID | null, position: string): Promise<void> {
    if (node.file.size > MAX_TEXT_BYTES) throw new NotionImportError("too-large-text");
    const lines = parseCsv((await node.file.read(MAX_TEXT_BYTES)).toString("utf8"));
    const header = lines[0] ?? ["Name"];
    const data = lines.slice(1);
    const rows = nodesOf(node);
    if (Math.max(data.length, rows.length) > MAX_IMPORTED_ROWS) throw new NotionImportError("too-many-rows");

    // Unique, non-empty names: a property is found by its name.
    const names: string[] = [];
    for (const raw of header) {
      const base = truncate(raw.trim() || "Sans nom", MAX_NAME - 6);
      let name = base;
      for (let copy = 2; names.some((taken) => taken.toLowerCase() === name.toLowerCase()); copy++) name = `${base} (${copy})`;
      names.push(name);
    }
    const columns = names.slice(1).map((name, index) =>
      column(
        name,
        data.map((cells) => cells[index + 1] ?? ""),
        node.file.path,
      ),
    );

    const titleId = newId();
    const positions = positionsAfter(null, columns.length + 1);
    ops.push({ type: "page.create", id: node.id, parentId, kind: "database", title: truncate(node.title, MAX_TITLE), position });
    ops.push({ type: "property.create", id: titleId, databaseId: node.id, name: names[0]!, propertyType: "title", position: positions[0]! });
    const propertyIds = columns.map(() => newId());
    columns.forEach((col, index) =>
      ops.push({ type: "property.create", id: propertyIds[index]!, databaseId: node.id, name: col.name, propertyType: col.type, ...(col.config ? { config: col.config } : {}), position: positions[index + 1]! }),
    );
    ops.push({ type: "view.create", id: newId(), databaseId: node.id, name: "Table", viewType: "table", position: positions[0]! });

    // Each line of the CSV meets the page of the same title, in order; pages without a line still come.
    const waiting = new Map<string, Node[]>();
    for (const row of rows) waiting.set(row.title.trim(), [...(waiting.get(row.title.trim()) ?? []), row]);
    const entries: { title: string; cells: string[]; page: Node | null }[] = data.map((cells) => {
      const title = (cells[0] ?? "").trim();
      return { title, cells, page: waiting.get(title)?.shift() ?? null };
    });
    for (const left of waiting.values()) for (const page of left) entries.push({ title: page.title, cells: [], page });

    const rowPositions = positionsAfter(null, entries.length);
    for (const [index, entry] of entries.entries()) {
      const id = entry.page?.id ?? newId();
      const props: Record<ID, PropValue> = {};
      const relations: Record<ID, PropValue> = {};
      for (const [columnIndex, col] of columns.entries()) {
        const cell = entry.cells[columnIndex + 1];
        if (cell === undefined || cell.trim() === "") continue;
        const value = await col.value(cell);
        if (value === null) continue;
        (col.type === "relation" ? relations : props)[propertyIds[columnIndex]!] = value;
      }
      ops.push({
        type: "page.create",
        id,
        parentId: node.id,
        kind: "page",
        title: truncate(entry.title, MAX_TITLE),
        position: rowPositions[index]!,
        ...(Object.keys(props).length > 0 ? { props } : {}),
      });
      // Related rows may be created later in the import: the links are set once they all exist.
      if (Object.keys(relations).length > 0) later.push({ type: "page.setProps", id, props: relations });
      if (entry.page) bodies.set(id, await bodyOf(entry.page, withoutProperties(entry.page.text, names)));
      rowCount++;
    }
    for (const row of rows) await createChildren(row);
  }

  /** The rows of a database: the pages of its folder. */
  function nodesOf(database: Node): Node[] {
    return database.children.filter((child) => child.kind === "row");
  }

  /** The type of a column, deduced from its values, and how a cell becomes a value of that type. */
  function column(name: string, cells: string[], csvPath: string): Column {
    const values = cells.map((cell) => cell.trim()).filter(Boolean);
    const text: Column = { name, type: "text", value: async (cell) => truncate(cell, MAX_TEXT_VALUE) };
    if (values.length === 0) return text;

    // Rows of another database, written `Title (path.md)`.
    const related = values.map(relationItems);
    if (related.every((list) => list !== null)) {
      const targets = related.flatMap((list) => list!.map((item) => target(csvPath, item.reference)));
      const database = targets[0]?.kind === "row" ? targets[0].parent : null;
      if (database && targets.every((target) => target?.kind === "row" && target.parent === database)) {
        return {
          name,
          type: "relation",
          config: { databaseId: database.id },
          value: async (cell) => {
            const ids = (relationItems(cell) ?? []).map((item) => target(csvPath, item.reference)?.id).filter((id): id is ID => !!id);
            return ids.length > 0 ? [...new Set(ids)].slice(0, 500) : null;
          },
        };
      }
    }

    // Files of the archive, or web addresses.
    const fileTargets = (cell: string) => items(cell).map((item) => (/^https?:\/\//i.test(item) ? item : resolve(csvPath, item)));
    // Web addresses alone are links, not files: at least one file of the archive tells a column of files.
    const targets = values.flatMap(fileTargets);
    if (targets.every((target) => target !== null && (/^https?:/i.test(target) || byPath.has(target))) && targets.some((target) => target !== null && byPath.has(target))) {
      return {
        name,
        type: "files",
        value: async (cell) => {
          const refs: FileRef[] = [];
          for (const target of fileTargets(cell).slice(0, MAX_FILES_PER_VALUE)) {
            if (!target) continue;
            if (/^https?:/i.test(target)) {
              const name = decodePath(target.split("/").pop() || target) || target;
              refs.push({ id: newId(), name: truncate(name, 300), url: target, size: 0, mime: "" });
            } else {
              const file = await store(target);
              if (file) refs.push(file);
            }
          }
          return refs.length > 0 ? refs : null;
        },
      };
    }

    const lower = values.map((value) => value.toLowerCase());
    if (lower.every((value) => TRUE.has(value) || FALSE.has(value)) && lower.some((value) => TRUE.has(value) || value === "no" || value === "non")) {
      return { name, type: "checkbox", value: async (cell) => TRUE.has(cell.trim().toLowerCase()) };
    }

    const numbers = values.map(parseNumber);
    if (numbers.every((number) => number !== null)) {
      const formats = new Set(numbers.map((number) => number!.format));
      const format = formats.size === 1 ? [...formats][0]! : "number";
      return {
        name,
        type: "number",
        ...(format !== "number" ? { config: { numberFormat: format } } : {}),
        value: async (cell) => parseNumber(cell)?.value ?? null,
      };
    }

    const order = slashOrder(values);
    if (values.every((value) => parseDate(value, order) !== null)) {
      return { name, type: "date", value: async (cell) => parseDate(cell, order) };
    }
    if (values.every((value) => /^https?:\/\/\S+$/i.test(value))) return { name, type: "url", value: async (cell) => truncate(cell.trim(), MAX_TEXT_VALUE) };
    if (values.every((value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))) return { name, type: "email", value: async (cell) => truncate(cell.trim(), MAX_TEXT_VALUE) };

    // Options: short values that come back. A list of them when cells hold several.
    const short = (value: string) => value.length <= 100 && !value.includes("\n");
    const tokens = values.flatMap(items);
    const distinctTokens = [...new Set(tokens)];
    const several = values.some((value) => items(value).length > 1);
    if (several && tokens.every(short) && distinctTokens.length <= MAX_OPTIONS && distinctTokens.length < tokens.length) {
      const options = optionsFor(distinctTokens);
      const idOf = new Map(options.map((option) => [option.name, option.id]));
      return {
        name,
        type: "multi_select",
        config: { options },
        value: async (cell) => {
          const ids = [...new Set(items(cell).map((item) => idOf.get(truncate(item, MAX_NAME))).filter((id): id is string => !!id))];
          return ids.length > 0 ? ids : null;
        },
      };
    }
    const distinct = [...new Set(values)];
    if (!several && values.every(short) && distinct.length <= Math.min(MAX_OPTIONS, 100) && distinct.length <= Math.ceil(values.length * 0.6)) {
      const options = optionsFor(distinct);
      const idOf = new Map(options.map((option) => [option.name, option.id]));
      return { name, type: "select", config: { options }, value: async (cell) => idOf.get(truncate(cell.trim(), MAX_NAME)) ?? null };
    }
    return text;
  }

  for (const [index, root] of roots.entries()) {
    const parentId = roots.length === 1 ? options.parentId : rootId;
    const position = roots.length === 1 ? options.position : positionsAfter(null, roots.length)[index]!;
    if (root.kind === "database") await createDatabase(root, parentId, position);
    else await createPage(root, parentId, position);
  }

  const created = [...stored.values()];
  const fileCount = (await Promise.all(created)).filter(Boolean).length;
  return {
    ops: [...ops, ...later],
    bodies,
    rootId,
    counts: {
      pages: [...nodes.values()].filter((node) => node.kind === "page").length + (roots.length > 1 ? 1 : 0),
      databases: [...nodes.values()].filter((node) => node.kind === "database").length,
      rows: rowCount,
      files: fileCount,
    },
  };
}

function optionsFor(names: string[]): SelectOption[] {
  const seen = new Set<string>();
  const options: SelectOption[] = [];
  for (const raw of names) {
    const name = truncate(raw, MAX_NAME);
    if (seen.has(name)) continue;
    seen.add(name);
    options.push({ id: newId(), name, color: OPTION_COLORS[options.length % OPTION_COLORS.length]! });
  }
  return options;
}

/** The text of a row without the `Property: value` lines Notion writes under its title. */
function withoutProperties(text: string, names: string[]): string {
  const known = new Set(names.map((name) => name.toLowerCase()));
  const lines = text.split("\n");
  let index = 0;
  while (index < lines.length && lines[index]!.trim() === "") index++;
  const start = index;
  while (index < lines.length) {
    const match = /^([^:]{1,200}):\s/.exec(lines[index]!);
    if (!match || !known.has(match[1]!.trim().toLowerCase())) break;
    index++;
  }
  return index > start ? lines.slice(index).join("\n") : text;
}
