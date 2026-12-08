import { Lexer, type Token, type Tokens } from "marked";

/** Adds items one by one: `push(...items)` passes them as arguments, and a long page has more than a call can take. */
function append<T>(target: T[], items: Iterable<T>): void {
  for (const item of items) target.push(item);
}

/**
 * A block of a page as the editor stores it (ProseMirror JSON, with the editor's names): what the
 * API writes and an import brings in. `blocksToDoc` (ydoc.ts) turns a list of them into a page body.
 */
export interface Block {
  type: string;
  attrs?: Record<string, string | number | boolean | null>;
  content?: Block[];
  text?: string;
  marks?: Mark[];
}

export interface Mark {
  type: "bold" | "italic" | "strike" | "code" | "link";
  attrs?: { href: string };
}

export interface MarkdownOptions {
  /**
   * What a link of the text points to once in the workspace, or null to keep only its text.
   * By default, web and mail addresses are kept and anything else is dropped.
   */
  link?(href: string): string | null;
  /** The block an image of the text becomes (an uploaded file), or null to leave it out. By default, a picture shown from its address. */
  image?(src: string, alt: string): Block | null;
  /** The most nodes a text may give, all levels and runs of text counted (a cell, its paragraph and its text are three). */
  maxBlocks?: number;
}

/** A text too deeply nested, or that would give too many blocks, to be read without holding the server. */
export class MarkdownLimitError extends Error {}

/** Lists and quotes inside one another: a page of a real text is far from this, and reading goes recursive. */
export const MAX_MARKDOWN_DEPTH = 64;
/**
 * Blocks a text may give by default. Writing them into a page body takes a few microseconds each, on
 * the one thread of the server, and every reader loads them: 50,000 is a book.
 */
export const MAX_MARKDOWN_BLOCKS = 50_000;

/** Addresses a link may lead to: the web, mail, phone, and pages of this site. Never a script. */
export function safeHref(href: string): string | null {
  const value = href.trim();
  if (/^\/(?!\/)/.test(value) || value.startsWith("#")) return value;
  try {
    const url = new URL(value);
    return ["http:", "https:", "mailto:", "tel:"].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

const defaultImage = (src: string, alt: string): Block | null => {
  const href = safeHref(src);
  return href && /^https?:/.test(href) ? { type: "media", attrs: { kind: "image", src: href, caption: alt } } : null;
};

const MAX_HEADING = 3;
const paragraph = (content: Block[]): Block => (content.length > 0 ? { type: "paragraph", content } : { type: "paragraph" });

class Reader {
  constructor(private options: MarkdownOptions) {}

  private link(href: string): string | null {
    return this.options.link ? this.options.link(href) : safeHref(href);
  }

  private image(src: string, alt: string): Block | null {
    return (this.options.image ?? defaultImage)(src, alt);
  }

  /** Text with its marks. Images and anything that is a block of its own come out in `blocks`. */
  inline(tokens: Token[] | undefined, marks: Mark[], blocks: Block[] = []): { content: Block[]; blocks: Block[] } {
    const content: Block[] = [];
    const text = (value: string, extra: Mark[] = marks) => {
      if (!value) return;
      const last = content.at(-1);
      // Neighbouring texts with the same marks are one text: the editor would merge them anyway.
      if (last?.type === "text" && JSON.stringify(last.marks ?? []) === JSON.stringify(extra)) last.text += value;
      else content.push(extra.length > 0 ? { type: "text", text: value, marks: extra } : { type: "text", text: value });
    };
    for (const token of tokens ?? []) {
      switch (token.type) {
        case "strong":
        case "em":
        case "del": {
          const type = token.type === "strong" ? "bold" : token.type === "em" ? "italic" : "strike";
          const inner = this.inline((token as Tokens.Strong).tokens, marks.some((mark) => mark.type === type) ? marks : [...marks, { type }], blocks);
          append(content, inner.content);
          break;
        }
        case "codespan": {
          // Code is written as it is, and takes no other mark in the editor: inside a link, the link wins.
          const link = marks.find((mark) => mark.type === "link");
          text((token as Tokens.Codespan).text, link ? [link] : [{ type: "code" }]);
          break;
        }
        case "link": {
          const href = this.link((token as Tokens.Link).href);
          const inner = this.inline((token as Tokens.Link).tokens, href ? [...marks.filter((mark) => mark.type !== "link"), { type: "link", attrs: { href } }] : marks, blocks);
          append(content, inner.content);
          break;
        }
        case "image": {
          const block = this.image((token as Tokens.Image).href, (token as Tokens.Image).text);
          if (block) blocks.push(block);
          break;
        }
        case "br":
          content.push({ type: "hardBreak" });
          break;
        case "text":
          if ((token as Tokens.Text).tokens) append(content, this.inline((token as Tokens.Text).tokens, marks, blocks).content);
          else text(decode((token as Tokens.Text).text));
          break;
        case "escape":
          text((token as Tokens.Escape).text);
          break;
        case "checkbox":
          break;
        default:
          // Raw HTML and the rest stay as the text they are written as.
          text("raw" in token && typeof token.raw === "string" ? token.raw : "");
      }
    }
    // Merging happens only between plain neighbours: a mark opened by a strong inside them is kept apart.
    return { content: mergeTexts(content), blocks };
  }

  /** A paragraph, and the images it held right after it. */
  paragraphs(tokens: Token[] | undefined): Block[] {
    const { content, blocks } = this.inline(tokens, []);
    const hasText = content.some((node) => node.type !== "hardBreak" && (node.text ?? "").trim() !== "");
    return [...(hasText ? [paragraph(trimBreaks(content))] : []), ...blocks];
  }

  blocks(tokens: Token[]): Block[] {
    const out: Block[] = [];
    for (const token of tokens) {
      switch (token.type) {
        case "space":
        case "def":
        // The box of a task: the list says whether it is ticked.
        case "checkbox":
          break;
        case "heading": {
          const { content, blocks } = this.inline((token as Tokens.Heading).tokens, []);
          out.push({ type: "heading", attrs: { level: Math.min((token as Tokens.Heading).depth, MAX_HEADING) }, ...(content.length ? { content } : {}) }, ...blocks);
          break;
        }
        case "paragraph":
          append(out, this.paragraphs((token as Tokens.Paragraph).tokens));
          break;
        case "text":
          append(out, this.paragraphs((token as Tokens.Text).tokens ?? [{ type: "text", raw: token.raw, text: (token as Tokens.Text).text } as Tokens.Text]));
          break;
        case "blockquote": {
          const inner = this.blocks((token as Tokens.Blockquote).tokens);
          out.push({ type: "blockquote", content: inner.length ? inner : [paragraph([])] });
          break;
        }
        case "code": {
          const code = token as Tokens.Code;
          const language = code.lang?.trim().split(/\s/)[0]?.toLowerCase() || null;
          out.push({ type: "codeBlock", attrs: { language }, ...(code.text ? { content: [{ type: "text", text: code.text }] } : {}) });
          break;
        }
        case "hr":
          out.push({ type: "horizontalRule" });
          break;
        case "list":
          out.push(this.list(token as Tokens.List));
          break;
        case "table":
          append(out, this.table(token as Tokens.Table));
          break;
        case "html": {
          // Kept as the text it is written as: the editor knows no HTML of its own.
          const raw = (token as Tokens.HTML).text.trim();
          if (raw) out.push(paragraph([{ type: "text", text: raw }]));
          break;
        }
        default:
          if ("raw" in token && typeof token.raw === "string" && token.raw.trim()) out.push(paragraph([{ type: "text", text: token.raw.trim() }]));
      }
    }
    return out;
  }

  /** A list item holds a paragraph first, then anything else, nested lists included. */
  private item(item: Tokens.ListItem): Block[] {
    const content = this.blocks(item.tokens);
    if (content[0]?.type !== "paragraph") content.unshift(paragraph([]));
    return content;
  }

  private list(list: Tokens.List): Block {
    // A box with nothing after it is not a task for GFM, but it is how Notion writes an empty one, and how a template offers one to fill.
    const boxes = list.items.map((item) => (item.task ? { checked: Boolean(item.checked) } : emptyBox(item)));
    // A list where some lines have a box is a list of tasks: a line without one is a task to do.
    if (boxes.some(Boolean)) {
      return {
        type: "taskList",
        content: list.items.map((item, index) => {
          const box = boxes[index];
          const empty = box && !item.task;
          return { type: "taskItem", attrs: { checked: box?.checked ?? false }, content: empty ? [paragraph([])] : this.item(item) };
        }),
      };
    }
    const items = list.items.map((item) => ({ type: "listItem", content: this.item(item) }));
    if (!list.ordered) return { type: "bulletList", content: items };
    const start = typeof list.start === "number" ? list.start : 1;
    return { type: "orderedList", attrs: { start }, content: items };
  }

  /** A table, and the images its cells held, after it: a cell holds text only. */
  private table(table: Tokens.Table): Block[] {
    const images: Block[] = [];
    const cell = (type: string, tokens: Token[]): Block => ({
      type,
      attrs: { colspan: 1, rowspan: 1, colwidth: null },
      content: [paragraph(trimBreaks(this.inline(tokens, [], images).content))],
    });
    const rows: Block[] = [{ type: "tableRow", content: table.header.map((head) => cell("tableHeader", head.tokens)) }];
    for (const row of table.rows) rows.push({ type: "tableRow", content: row.map((value) => cell("tableCell", value.tokens)) });
    return [{ type: "table", content: rows }, ...images];
  }
}

/** The box of a task left empty: an item whose only text is `[ ]` or `[x]`. */
function emptyBox(item: Tokens.ListItem): { checked: boolean } | null {
  const box = /^\[([ xX])\]$/.exec(item.text.trim());
  return box ? { checked: box[1] !== " " } : null;
}

function mergeTexts(content: Block[]): Block[] {
  const merged: Block[] = [];
  for (const node of content) {
    const last = merged.at(-1);
    if (node.type === "text" && last?.type === "text" && JSON.stringify(last.marks ?? []) === JSON.stringify(node.marks ?? [])) last.text += node.text ?? "";
    else merged.push({ ...node });
  }
  return merged;
}

/** A paragraph does not start or end with a line break: what is left once images are taken out of it. */
function trimBreaks(content: Block[]): Block[] {
  let start = 0;
  let end = content.length;
  while (start < end && content[start]!.type === "hardBreak") start++;
  while (end > start && content[end - 1]!.type === "hardBreak") end--;
  return content.slice(start, end);
}

/**
 * Named characters the lexer leaves as written (it reads numbered ones itself, and writes `&` of the
 * text as `&amp;`): the usual ones of French and English texts. A rarer name stays as written.
 */
const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "©", reg: "®", trade: "™",
  hellip: "…", mdash: "—", ndash: "–", laquo: "«", raquo: "»", lsquo: "‘", rsquo: "’", ldquo: "“",
  rdquo: "”", euro: "€", pound: "£", deg: "°", middot: "·", times: "×", divide: "÷", sect: "§",
  para: "¶", bull: "•", eacute: "é", egrave: "è", ecirc: "ê", agrave: "à", acirc: "â", ccedil: "ç",
  ugrave: "ù", ucirc: "û", icirc: "î", ocirc: "ô", oelig: "œ", Eacute: "É", Agrave: "À", Ccedil: "Ç",
};

/** The text as the editor holds it: characters, not the entities that name them. Code is never read so. */
function decode(text: string): string {
  return text.replace(/&([a-zA-Z]+);/g, (whole, name: string) => ENTITIES[name] ?? whole);
}

/** The emoji a callout starts with, which becomes its icon. */
const LEADING_EMOJI = /^\s*(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*)\s*/u;

/**
 * Emphasis is read in a time that grows with the length of a paragraph times the `*`, `_` and `~`
 * it holds, which a text can leave unclosed by the thousand. Past this much, a paragraph keeps its
 * signs as written: no real paragraph comes near (one of 10,000 characters with 200 signs is 2,000,000).
 */
const MAX_INLINE_WORK = 4_000_000;

class GuardedLexer extends Lexer {
  override inlineTokens(src: string, tokens: Token[] = []): Token[] {
    let signs = 0;
    for (let index = 0; index < src.length; index++) {
      const code = src.charCodeAt(index);
      if (code === 42 || code === 95 || code === 126) signs++;
    }
    if (signs * src.length <= MAX_INLINE_WORK) return super.inlineTokens(src, tokens);
    tokens.push({ type: "text", raw: src, text: src } as Tokens.Text);
    return tokens;
  }
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** The code fence still open after a line: the one it opens, or none once it closes the open one. */
function fenceAfter(line: string, open: string | null): string | null {
  const match = FENCE.exec(line);
  if (!match) return open;
  const marker = match[1]!;
  if (open === null) return marker;
  return marker[0] === open[0] && marker.length >= open.length && line.slice(match[0].length).trim() === "" ? null : open;
}

/**
 * The text cut where a callout stands, `<aside>` … `</aside>` as Notion writes it (a passage set
 * apart, its leading emoji as icon): a line at a time, outside code
 * blocks, so that HTML shown as code stays code and an aside never closed costs one pass.
 */
function splitAsides(source: string): { text: string; aside: boolean }[] {
  const lines = source.split("\n");
  const parts: { text: string; aside: boolean }[] = [];
  let plain: string[] = [];
  let fence: string | null = null;
  // Once a search for `</aside>` reached the end, no later aside can close either.
  let closable = true;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const opening = fence === null && closable ? /^[ \t]*<aside>/.exec(line) : null;
    let end = -1;
    const inner: string[] = [];
    if (opening) {
      let innerFence: string | null = null;
      for (let at = index; at < lines.length; at++) {
        const text = at === index ? line.slice(opening[0].length) : lines[at]!;
        const closing = innerFence === null ? /<\/aside>[ \t]*$/.exec(text) : null;
        if (closing) {
          inner.push(text.slice(0, closing.index));
          end = at;
          break;
        }
        inner.push(text);
        innerFence = fenceAfter(text, innerFence);
      }
      if (end < 0) closable = false;
    }
    if (end < 0) {
      plain.push(line);
      fence = fenceAfter(line, fence);
      continue;
    }
    parts.push({ text: plain.join("\n"), aside: false }, { text: inner.join("\n"), aside: true });
    plain = [];
    index = end;
  }
  parts.push({ text: plain.join("\n"), aside: false });
  return parts;
}

/** One mark of nesting at the start of a line: a quote, or a list item followed by its space. */
const NESTING = /[ \t]*(?:>|(?:[*+-]|\d{1,9}[.)])(?=[ \t]|$))/y;

/**
 * Refuses a text nested deeper than `MAX_MARKDOWN_DEPTH`, before it is read: the lexer reads each
 * level in a call of its own, and would spend seconds before running out of stack. A line counts the
 * quotes and list markers it starts with, and its indentation before them, two columns a level.
 */
function checkDepth(lines: string[]): void {
  let fence: string | null = null;
  for (const line of lines) {
    if (fence === null) {
      const indent = /^[ \t]*/.exec(line)![0].replace(/\t/g, "    ").length;
      let depth = 0;
      NESTING.lastIndex = 0;
      while (NESTING.exec(line) && depth <= MAX_MARKDOWN_DEPTH) depth++;
      if (depth > 0 && depth + Math.floor(indent / 2) > MAX_MARKDOWN_DEPTH) throw new MarkdownLimitError("too deep");
    }
    fence = fenceAfter(line, fence);
  }
}

/** How many blocks, all levels counted: walked without recursion. */
function countBlocks(blocks: Block[]): number {
  let count = 0;
  const stack = [blocks];
  for (let list = stack.pop(); list; list = stack.pop()) {
    count += list.length;
    for (const block of list) if (block.content) stack.push(block.content);
  }
  return count;
}

/** The blocks a Markdown text describes. Throws `MarkdownLimitError` past the limits. */
export function markdownToBlocks(markdown: string, options: MarkdownOptions = {}): Block[] {
  const source = markdown.replace(/\r\n?/g, "\n");
  checkDepth(source.split("\n"));
  const reader = new Reader(options);
  const lex = (text: string) => reader.blocks(new GuardedLexer({ gfm: true }).lex(text));
  const out: Block[] = [];
  for (const part of splitAsides(source)) {
    if (!part.aside) {
      append(out, lex(part.text));
      continue;
    }
    const emoji = LEADING_EMOJI.exec(part.text);
    const content = lex(emoji ? part.text.slice(emoji[0].length) : part.text);
    out.push({ type: "callout", attrs: emoji ? { icon: emoji[1]! } : {}, content: content.length ? content : [paragraph([])] });
  }
  if (countBlocks(out) > (options.maxBlocks ?? MAX_MARKDOWN_BLOCKS)) throw new MarkdownLimitError("too many blocks");
  return out;
}
