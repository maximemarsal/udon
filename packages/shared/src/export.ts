import * as Y from "yjs";
import { SYNCED_BLOCK, syncedFragment } from "./collab";
import { safeHref, type Block } from "./markdown";
import { BODY_FRAGMENT } from "./ydoc";

/**
 * Turning a page into a file: its body, read from the document the editor writes, as Markdown or as
 * a page of HTML that opens anywhere. What only this instance knows (titles of linked pages, names
 * of people, addresses of files) comes from the context.
 */
export interface ExportContext {
  /** The title of a page that is linked or mentioned, or null when the reader does not see it. */
  pageTitle(id: string): string | null;
  /** The name of a person who is mentioned, or null. */
  personName(id: string): string | null;
  /** An address of the instance (`/p/…`, `/api/files/…`) as it should appear in the file: usually made absolute. */
  href(path: string): string;
  /** A day written `YYYY-MM-DD`, as it should read. */
  day(value: string): string;
  /** What stands for a page that has no title. */
  untitled: string;
}

/** A body as blocks (the editor's names), read from its document. Synced blocks are read where they are kept. */
export function docToBlocks(document: Y.Doc): Block[] {
  const blocks = readChildren(document.getXmlFragment(BODY_FRAGMENT), document, new Set());
  // The editor keeps an empty line at the end, to type after the last block: it is not part of the page.
  while (blocks.length > 0 && blocks.at(-1)!.type === "paragraph" && (blocks.at(-1)!.content ?? []).length === 0) blocks.pop();
  return blocks;
}

/** Guards against a synced block that would contain itself: never written so, but a document comes from outside. */
function readChildren(parent: Y.XmlFragment | Y.XmlElement, document: Y.Doc, seen: Set<string>): Block[] {
  const blocks: Block[] = [];
  for (const child of parent.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as { insert?: unknown; attributes?: Record<string, unknown> }[]) {
        if (typeof run.insert !== "string" || run.insert === "") continue;
        const marks = Object.entries(run.attributes ?? {}).map(([type, attrs]) => ({
          type,
          attrs: attrs && typeof attrs === "object" ? (attrs as Record<string, unknown>) : {},
        }));
        blocks.push({ type: "text", text: run.insert, ...(marks.length ? { marks: marks as unknown as Block["marks"] } : {}) });
      }
      continue;
    }
    if (!(child instanceof Y.XmlElement)) continue;
    const attrs = child.getAttributes() as Record<string, string | number | boolean | null>;
    if (child.nodeName === SYNCED_BLOCK) {
      const name = typeof attrs.blockId === "string" ? syncedFragment(attrs.blockId) : null;
      const content = name && document.share.has(name) && !seen.has(name) ? readChildren(document.getXmlFragment(name), document, new Set([...seen, name])) : [];
      blocks.push({ type: SYNCED_BLOCK, attrs, content });
      continue;
    }
    blocks.push({ type: child.nodeName, attrs, content: readChildren(child, document, seen) });
  }
  return blocks;
}

type Marks = Record<string, Record<string, unknown>>;

const marksOf = (block: Block): Marks => Object.fromEntries((block.marks ?? []).map((mark) => [mark.type, (mark.attrs ?? {}) as Record<string, unknown>]));
const attr = (block: Block, name: string): string => {
  const value = block.attrs?.[name];
  return value === null || value === undefined ? "" : String(value);
};

/** The plain text of a block and of everything inside it. */
function plainText(block: Block, context: ExportContext): string {
  if (block.type === "text") return block.text ?? "";
  if (block.type === "mention") return mentionText(block, context);
  if (block.type === "hardBreak") return " ";
  if (block.type === "inlineEquation") return attr(block, "latex");
  return (block.content ?? []).map((child) => plainText(child, context)).join("");
}

function mentionText(block: Block, context: ExportContext): string {
  const ref = attr(block, "ref");
  const kind = attr(block, "kind") || "user";
  if (kind === "date") return context.day(ref);
  if (kind === "page") return context.pageTitle(ref) ?? (attr(block, "label") || context.untitled);
  return `@${context.personName(ref) ?? (attr(block, "label") || ref)}`;
}

/** Headings of the body, in order, for a table of contents. */
function headings(blocks: Block[], context: ExportContext, found: { level: number; text: string }[] = []) {
  for (const block of blocks) {
    if (block.type === "heading") found.push({ level: Number(block.attrs?.level ?? 1), text: plainText(block, context) });
    else if (block.content && block.type !== "text") headings(block.content, context, found);
  }
  return found;
}

const isInline = (block: Block) => block.type === "text" || block.type === "mention" || block.type === "hardBreak" || block.type === "inlineEquation";

// --- Markdown ---------------------------------------------------------------------------------

/** Characters that would mean something in Markdown, written as themselves. */
function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_[\]<>|~]/g, (char) => `\\${char}`);
}

/** At the start of a line, what would make a heading, a quote or a list of a sentence. */
function escapeLineStart(line: string): string {
  const number = /^(\s*\d+)([.)]\s)/.exec(line);
  if (number) return `${number[1]}\\${line.slice(number[1]!.length)}`;
  return line.replace(/^(\s*)(#{1,6}\s|>|[-+*]\s|={3,}|-{3,})/, (_match, space: string, start: string) => `${space}\\${start}`);
}

/** The order marks open in, outermost first. Code is written per run, innermost: nothing is read inside it. */
const MARK_ORDER = ["link", "bold", "italic", "strike"];
const markdownDelimiters: Record<string, [string, string] | ((attrs: Record<string, unknown>, context: ExportContext) => [string, string])> = {
  // Parentheses and spaces would end the address early: they are written encoded, which means the same.
  link: (attrs, context) => ["[", `](${(linkTarget(String(attrs.href ?? ""), context) ?? "").replace(/[()\s<>]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`)})`],
  bold: ["**", "**"],
  italic: ["_", "_"],
  strike: ["~~", "~~"],
};

/** Code as Markdown: between more backticks than it holds, with spaces when it starts or ends with one. */
function codeSpan(code: string): string {
  const delimiter = "`".repeat(Math.max(0, ...[...code.matchAll(/`+/g)].map((match) => match[0].length)) + 1);
  return code.includes("`") ? `${delimiter} ${code} ${delimiter}` : `${delimiter}${code}${delimiter}`;
}

function linkTarget(href: string, context: ExportContext): string | null {
  const safe = safeHref(href);
  if (!safe) return null;
  return safe.startsWith("/") ? context.href(safe) : safe;
}

/** The inline content of a block as Markdown: marks open and close so that runs side by side share them. */
function inlineMarkdown(blocks: Block[], context: ExportContext): string {
  let out = "";
  const open: { type: string; attrs: Record<string, unknown> }[] = [];
  const closeFrom = (index: number) => {
    // Spaces at the end of a run go after the delimiters: `**word **` is not bold in Markdown.
    const trailing = /\s*$/.exec(out)![0];
    out = out.slice(0, out.length - trailing.length);
    while (open.length > index) {
      const mark = open.pop()!;
      const delimiter = markdownDelimiters[mark.type]!;
      out += (typeof delimiter === "function" ? delimiter(mark.attrs, context) : delimiter)[1];
    }
    out += trailing;
  };
  for (const block of blocks) {
    // Spaces alone change no mark: `** **` would be read as text.
    if (block.type === "text" && !block.marks?.some((mark) => mark.type === "code") && /^\s*$/.test(block.text ?? "")) {
      out += block.text ?? "";
      continue;
    }
    const marks = block.type === "text" ? marksOf(block) : {};
    if (marks.link && !linkTarget(String(marks.link.href ?? ""), context)) delete marks.link;
    const wanted = MARK_ORDER.filter((type) => marks[type]);
    // Marks stay open as long as the runs keep them, in the same order and the same link.
    let keep = 0;
    while (keep < open.length && keep < wanted.length && open[keep]!.type === wanted[keep] && (wanted[keep] !== "link" || open[keep]!.attrs.href === marks.link!.href)) keep++;
    closeFrom(keep);
    let text: string;
    if (block.type === "text") text = marks.code ? codeSpan(block.text ?? "") : escapeMarkdown(block.text ?? "");
    else if (block.type === "hardBreak") text = "\\\n";
    else if (block.type === "inlineEquation") text = `$${attr(block, "latex")}$`;
    else if (block.type === "mention" && attr(block, "kind") === "page") {
      const title = escapeMarkdown(mentionText(block, context));
      text = `[${title}](${context.href(`/p/${attr(block, "ref")}`)})`;
    } else text = escapeMarkdown(plainText(block, context));
    // Spaces at the start go before the delimiters opened for this run.
    const leading = wanted.length > keep ? /^\s*/.exec(text)![0] : "";
    out += leading;
    for (const type of wanted.slice(keep)) {
      const delimiter = markdownDelimiters[type]!;
      out += (typeof delimiter === "function" ? delimiter(marks[type]!, context) : delimiter)[0];
      open.push({ type, attrs: marks[type]! });
    }
    out += text.slice(leading.length);
  }
  closeFrom(0);
  return out;
}

const indent = (text: string, prefix: string, first = prefix) =>
  text
    .split("\n")
    .map((line, index) => (index === 0 ? first : line === "" ? prefix.trimEnd() : prefix) + line)
    .join("\n");

function fence(code: string): string {
  const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((match) => match[0].length));
  return "`".repeat(longest + 1);
}

function cellMarkdown(cell: Block, context: ExportContext): string {
  const lines = (cell.content ?? []).map((block) => (isInline(block) ? inlineMarkdown([block], context) : inlineMarkdown(block.content ?? [], context)));
  // A bar left as it is, in code or a link, would end the cell: tables read an escaped bar as one, even in code.
  return lines.join("<br>").replace(/\\?\n/g, "<br>").replace(/(?<!\\)\|/g, "\\|") || " ";
}

function blocksMarkdown(blocks: Block[], context: ExportContext, all: Block[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    const part = blockMarkdown(block, context, all);
    if (part !== null) parts.push(part);
  }
  return parts.join("\n\n");
}

const LISTS = new Set(["bulletList", "orderedList", "taskList"]);

function listMarkdown(block: Block, context: ExportContext, all: Block[]): string {
  const ordered = block.type === "orderedList";
  let number = Number(block.attrs?.start ?? 1) || 1;
  return (block.content ?? [])
    .map((item) => {
      const marker = ordered ? `${number++}. ` : block.type === "taskList" ? `- [${item.attrs?.checked ? "x" : " "}] ` : "- ";
      // A list inside an item follows its text directly: a blank line would make the whole list loose.
      const parts = (item.content ?? []).map((child) => ({ child, text: blockMarkdown(child, context, all) })).filter((part) => part.text !== null);
      const body = parts.map((part, index) => (index === 0 ? "" : LISTS.has(part.child.type) ? "\n" : "\n\n") + part.text).join("");
      return indent(body, " ".repeat(ordered ? marker.length : 2), marker);
    })
    .join("\n");
}

function blockMarkdown(block: Block, context: ExportContext, all: Block[]): string | null {
  const children = block.content ?? [];
  switch (block.type) {
    case "paragraph": {
      const text = inlineMarkdown(children, context);
      return text.trim() === "" ? null : text.split("\n").map(escapeLineStart).join("\n");
    }
    case "heading":
      return `${"#".repeat(Math.min(6, Math.max(1, Number(block.attrs?.level ?? 1))))} ${inlineMarkdown(children, context)}`;
    case "bulletList":
    case "orderedList":
    case "taskList":
      return listMarkdown(block, context, all);
    case "blockquote":
      return indent(blocksMarkdown(children, context, all), "> ");
    case "callout": {
      const body = blocksMarkdown(children, context, all);
      return indent(`${attr(block, "icon")} ${body}`.trim(), "> ");
    }
    case "codeBlock": {
      const code = plainText(block, context);
      const marks = fence(code);
      // The language is one word: a line break or a backtick in it would end the fence's first line.
      return `${marks}${attr(block, "language").replace(/[\s`]/g, "")}\n${code}\n${marks}`;
    }
    case "horizontalRule":
      return "---";
    case "table": {
      const rows = children.map((row) => (row.content ?? []).map((cell) => cellMarkdown(cell, context)));
      if (rows.length === 0) return null;
      const width = Math.max(...rows.map((row) => row.length));
      const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, index) => cells[index] ?? " ").join(" | ")} |`;
      return [line(rows[0]!), `|${" --- |".repeat(width)}`, ...rows.slice(1).map(line)].join("\n");
    }
    case "details": {
      const summary = children.find((child) => child.type === "detailsSummary");
      const content = children.find((child) => child.type === "detailsContent");
      return `<details>\n<summary>${escapeHtml(summary ? plainText(summary, context) : "")}</summary>\n\n${blocksMarkdown(content?.content ?? [], context, all)}\n\n</details>`;
    }
    case "columnList":
    case "column":
    case "detailsContent":
    case SYNCED_BLOCK:
      return blocksMarkdown(children, context, all) || null;
    case "media": {
      const src = linkTarget(attr(block, "src"), context);
      if (!src) return null;
      const label = attr(block, "caption") || attr(block, "name");
      return attr(block, "kind") === "image" ? `![${escapeMarkdown(label)}](${src})` : `[${escapeMarkdown(label || src)}](${src})`;
    }
    case "embed":
    case "bookmark": {
      const url = linkTarget(attr(block, "url"), context);
      return url ? `[${escapeMarkdown(attr(block, "title") || url)}](${url})` : null;
    }
    case "equation":
      return `$$\n${attr(block, "latex")}\n$$`;
    case "tableOfContents": {
      const list = headings(all, context);
      return list.length ? list.map((heading) => `${"  ".repeat(Math.max(0, heading.level - 1))}- ${escapeMarkdown(heading.text)}`).join("\n") : null;
    }
    case "pageLink":
    case "databaseBlock": {
      const id = attr(block, block.type === "pageLink" ? "pageId" : "databaseId");
      const title = id ? context.pageTitle(id) : null;
      return title === null ? null : `[${escapeMarkdown(title || context.untitled)}](${context.href(`/p/${id}`)})`;
    }
    default:
      return children.length ? blocksMarkdown(children, context, all) || null : null;
  }
}

/** The body of a page as Markdown (CommonMark with GitHub's tables, task lists and strike-through). */
export function blocksToMarkdown(blocks: Block[], context: ExportContext): string {
  const text = blocksMarkdown(blocks, context, blocks);
  return text ? `${text}\n` : "";
}

// --- HTML -------------------------------------------------------------------------------------

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

function inlineHtml(blocks: Block[], context: ExportContext): string {
  return blocks
    .map((block) => {
      if (block.type === "hardBreak") return "<br>";
      if (block.type === "inlineEquation") return `<code class="math">${escapeHtml(attr(block, "latex"))}</code>`;
      if (block.type === "mention") {
        const text = escapeHtml(mentionText(block, context));
        if (attr(block, "kind") === "page") return `<a class="mention" href="${escapeHtml(context.href(`/p/${attr(block, "ref")}`))}">${text}</a>`;
        return `<span class="mention">${text}</span>`;
      }
      if (block.type !== "text") return escapeHtml(plainText(block, context));
      const marks = marksOf(block);
      let html = escapeHtml(block.text ?? "");
      if (marks.code) html = `<code>${html}</code>`;
      if (marks.highlight) html = `<mark>${html}</mark>`;
      if (marks.strike) html = `<s>${html}</s>`;
      if (marks.underline) html = `<u>${html}</u>`;
      if (marks.italic) html = `<em>${html}</em>`;
      if (marks.bold) html = `<strong>${html}</strong>`;
      const href = marks.link ? linkTarget(String(marks.link.href ?? ""), context) : null;
      if (href) html = `<a href="${escapeHtml(href)}">${html}</a>`;
      return html;
    })
    .join("");
}

const slug = (text: string, index: number) => `h-${index}-${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "")}`;

class HtmlWriter {
  private headingIndex = 0;
  constructor(
    private context: ExportContext,
    private all: Block[],
  ) {}

  blocks(blocks: Block[]): string {
    return blocks.map((block) => this.block(block)).join("\n");
  }

  private block(block: Block): string {
    const context = this.context;
    const children = block.content ?? [];
    switch (block.type) {
      case "paragraph":
        return `<p>${inlineHtml(children, context) || "<br>"}</p>`;
      case "heading": {
        const level = Math.min(6, Math.max(1, Number(block.attrs?.level ?? 1)) + 1);
        const text = plainText(block, context);
        return `<h${level} id="${escapeHtml(slug(text, this.headingIndex++))}">${inlineHtml(children, context)}</h${level}>`;
      }
      case "bulletList":
        return `<ul>${children.map((item) => `<li>${this.blocks(item.content ?? [])}</li>`).join("")}</ul>`;
      case "orderedList": {
        const start = Number(block.attrs?.start ?? 1) || 1;
        return `<ol${start !== 1 ? ` start="${start}"` : ""}>${children.map((item) => `<li>${this.blocks(item.content ?? [])}</li>`).join("")}</ol>`;
      }
      case "taskList":
        return `<ul class="tasks">${children
          .map((item) => `<li><input type="checkbox" disabled${item.attrs?.checked ? " checked" : ""}> <div>${this.blocks(item.content ?? [])}</div></li>`)
          .join("")}</ul>`;
      case "blockquote":
        return `<blockquote>${this.blocks(children)}</blockquote>`;
      case "callout":
        return `<aside class="callout"><span class="callout-icon">${escapeHtml(attr(block, "icon"))}</span><div>${this.blocks(children)}</div></aside>`;
      case "codeBlock": {
        const language = attr(block, "language");
        return `<pre><code${language ? ` class="language-${escapeHtml(language)}"` : ""}>${escapeHtml(plainText(block, context))}</code></pre>`;
      }
      case "horizontalRule":
        return "<hr>";
      case "table":
        return `<table>${children
          .map(
            (row) =>
              `<tr>${(row.content ?? [])
                .map((cell) => {
                  const tag = cell.type === "tableHeader" ? "th" : "td";
                  const span = ["colspan", "rowspan"].map((name) => (Number(cell.attrs?.[name] ?? 1) > 1 ? ` ${name}="${Number(cell.attrs?.[name])}"` : "")).join("");
                  return `<${tag}${span}>${this.blocks(cell.content ?? [])}</${tag}>`;
                })
                .join("")}</tr>`,
          )
          .join("")}</table>`;
      case "details": {
        const summary = children.find((child) => child.type === "detailsSummary");
        const content = children.find((child) => child.type === "detailsContent");
        return `<details open><summary>${inlineHtml(summary?.content ?? [], context)}</summary>${this.blocks(content?.content ?? [])}</details>`;
      }
      case "columnList":
        return `<div class="columns">${children.map((column) => `<div class="column">${this.blocks(column.content ?? [])}</div>`).join("")}</div>`;
      case "column":
      case "detailsContent":
      case SYNCED_BLOCK:
        return this.blocks(children);
      case "media": {
        const src = linkTarget(attr(block, "src"), context);
        if (!src) return "";
        const caption = attr(block, "caption");
        const name = attr(block, "name") || caption || src;
        const shown =
          attr(block, "kind") === "image"
            ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(caption || name)}">`
            : `<a class="file" href="${escapeHtml(src)}">${escapeHtml(name)}</a>`;
        return `<figure>${shown}${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ""}</figure>`;
      }
      case "embed":
      case "bookmark": {
        const url = linkTarget(attr(block, "url"), context);
        if (!url) return "";
        const title = attr(block, "title");
        const description = attr(block, "description");
        return `<p class="bookmark"><a href="${escapeHtml(url)}">${escapeHtml(title || url)}</a>${description ? `<br><small>${escapeHtml(description)}</small>` : ""}</p>`;
      }
      case "equation":
        return `<pre class="math">${escapeHtml(attr(block, "latex"))}</pre>`;
      case "tableOfContents": {
        const list = headings(this.all, context);
        return list.length
          ? `<nav class="toc"><ul>${list
              .map((heading, index) => `<li style="margin-left:${(heading.level - 1) * 1.2}em"><a href="#${escapeHtml(slug(heading.text, index))}">${escapeHtml(heading.text)}</a></li>`)
              .join("")}</ul></nav>`
          : "";
      }
      case "pageLink":
      case "databaseBlock": {
        const id = attr(block, block.type === "pageLink" ? "pageId" : "databaseId");
        const title = id ? context.pageTitle(id) : null;
        return title === null ? "" : `<p class="page-link"><a href="${escapeHtml(context.href(`/p/${id}`))}">${escapeHtml(title || context.untitled)}</a></p>`;
      }
      default:
        return children.length ? this.blocks(children) : "";
    }
  }
}

/** The body of a page as HTML, without the page around it. */
export function blocksToHtml(blocks: Block[], context: ExportContext): string {
  return new HtmlWriter(context, blocks).blocks(blocks);
}

/** A table of plain texts, as Markdown. */
export function markdownTable(header: string[], rows: string[][]): string {
  const cell = (text: string) => escapeMarkdown(text).replace(/\n/g, "<br>") || " ";
  const line = (cells: string[]) => `| ${header.map((_, index) => cell(cells[index] ?? "")).join(" | ")} |`;
  return [line(header), `|${" --- |".repeat(header.length)}`, ...rows.map(line)].join("\n");
}

/** A table of plain texts, as HTML. */
export function htmlTable(header: string[], rows: string[][]): string {
  const cells = (tag: string, texts: string[]) => texts.map((text) => `<${tag}>${escapeHtml(text).replace(/\n/g, "<br>")}</${tag}>`).join("");
  return `<table><thead><tr>${cells("th", header)}</tr></thead><tbody>${rows.map((row) => `<tr>${cells("td", header.map((_, index) => row[index] ?? ""))}</tr>`).join("")}</tbody></table>`;
}

const STYLE = `
:root { color-scheme: light; }
body { margin: 0; font: 16px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #37352f; }
article { max-width: 720px; margin: 48px auto; padding: 0 24px; }
h1 { font-size: 2.2em; line-height: 1.2; margin: 0 0 .6em; }
h2 { font-size: 1.6em; margin: 1.4em 0 .4em; } h3 { font-size: 1.3em; margin: 1.2em 0 .3em; } h4 { font-size: 1.1em; margin: 1em 0 .2em; }
p { margin: .3em 0; } a { color: inherit; text-decoration-color: rgba(55,53,47,.4); }
blockquote { margin: .6em 0; padding-left: 1em; border-left: 3px solid currentColor; }
pre { background: #f7f6f3; border-radius: 4px; padding: 1em; overflow-x: auto; font-size: .875em; white-space: pre-wrap; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .875em; background: rgba(135,131,120,.15); color: #eb5757; border-radius: 3px; padding: .15em .3em; }
pre code { background: none; color: inherit; padding: 0; }
mark { background: #fbf3db; }
table { border-collapse: collapse; margin: .8em 0; width: 100%; } th, td { border: 1px solid #e9e9e7; padding: .4em .6em; text-align: left; vertical-align: top; } th { background: #f7f6f3; }
td p, th p, li p { margin: 0; }
ul.tasks { list-style: none; padding-left: .2em; } ul.tasks li { display: flex; gap: .5em; align-items: baseline; }
.callout { display: flex; gap: .7em; background: #f1f1ef; border-radius: 4px; padding: 1em; margin: .6em 0; }
.columns { display: flex; gap: 2em; } .column { flex: 1; min-width: 0; }
figure { margin: 1em 0; } img { max-width: 100%; } figcaption { color: #787774; font-size: .875em; }
.mention { color: #787774; } .bookmark, .page-link { margin: .5em 0; }
details { margin: .4em 0; } summary { cursor: pointer; }
hr { border: none; border-top: 1px solid #e9e9e7; margin: 1.5em 0; }
@media print { article { margin: 0 auto; } a { text-decoration: none; } }
`;

/** A page of HTML that stands on its own: title, the page's content, and a style close to the editor's. */
export function htmlDocument({ title, icon, content, lang }: { title: string; icon: string | null; content: string; lang: string }): string {
  const heading = `${icon ? `${escapeHtml(icon)} ` : ""}${escapeHtml(title)}`;
  return `<!doctype html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<article>
<h1>${heading}</h1>
${content}
</article>
</body>
</html>
`;
}

/** A name for the file a page is saved to: its title without what file systems refuse. */
export function exportFileName(title: string, extension: string, untitled: string): string {
  const base = title
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "");
  // By characters, not by UTF-16 units: an emoji cut in half would leave a broken name.
  const short = [...base].slice(0, 100).join("").trim();
  return `${short || untitled}.${extension}`;
}
