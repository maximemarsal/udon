import { Lexer, type Token, type Tokens } from "marked";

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
}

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
          content.push(...inner.content);
          break;
        }
        case "codespan":
          text(decode((token as Tokens.Codespan).text), [...marks.filter((mark) => mark.type === "link"), { type: "code" }]);
          break;
        case "link": {
          const href = this.link((token as Tokens.Link).href);
          const inner = this.inline((token as Tokens.Link).tokens, href ? [...marks.filter((mark) => mark.type !== "link"), { type: "link", attrs: { href } }] : marks, blocks);
          content.push(...inner.content);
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
          if ((token as Tokens.Text).tokens) content.push(...this.inline((token as Tokens.Text).tokens, marks, blocks).content);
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
          out.push(...this.paragraphs((token as Tokens.Paragraph).tokens));
          break;
        case "text":
          out.push(...this.paragraphs((token as Tokens.Text).tokens ?? [{ type: "text", raw: token.raw, text: (token as Tokens.Text).text } as Tokens.Text]));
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
          out.push(this.table(token as Tokens.Table));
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
    // A list where some lines have a box is a list of tasks: a line without one is a task to do.
    if (list.items.some((item) => item.task)) {
      return {
        type: "taskList",
        content: list.items.map((item) => ({ type: "taskItem", attrs: { checked: Boolean(item.checked) }, content: this.item(item) })),
      };
    }
    const items = list.items.map((item) => ({ type: "listItem", content: this.item(item) }));
    if (!list.ordered) return { type: "bulletList", content: items };
    const start = typeof list.start === "number" ? list.start : 1;
    return { type: "orderedList", attrs: { start }, content: items };
  }

  private table(table: Tokens.Table): Block {
    const cell = (type: string, tokens: Token[]): Block => ({ type, attrs: { colspan: 1, rowspan: 1, colwidth: null }, content: [paragraph(trimBreaks(this.inline(tokens, []).content))] });
    const rows: Block[] = [{ type: "tableRow", content: table.header.map((head) => cell("tableHeader", head.tokens)) }];
    for (const row of table.rows) rows.push({ type: "tableRow", content: row.map((value) => cell("tableCell", value.tokens)) });
    return { type: "table", content: rows };
  }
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

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };

/** The lexer writes `&`, `<`, `>` and quotes of the text as entities: the editor holds the characters. */
function decode(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, name: string) => ENTITIES[name]!);
}

/**
 * `<aside>…</aside>`, a passage set apart, becomes a callout, its leading emoji as icon. Notion
 * writes its callouts this way.
 */
const ASIDE = /^<aside>[ \t]*\n?([\s\S]*?)\n?[ \t]*<\/aside>[ \t]*$/gm;
const LEADING_EMOJI = /^\s*(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*)\s*/u;

/** The blocks a Markdown text describes. */
export function markdownToBlocks(markdown: string, options: MarkdownOptions = {}): Block[] {
  const reader = new Reader(options);
  const lex = (text: string) => reader.blocks(new Lexer({ gfm: true }).lex(text));
  const out: Block[] = [];
  let at = 0;
  const source = markdown.replace(/\r\n?/g, "\n");
  for (const match of source.matchAll(ASIDE)) {
    out.push(...lex(source.slice(at, match.index)));
    const inner = match[1]!;
    const emoji = LEADING_EMOJI.exec(inner);
    const content = lex(emoji ? inner.slice(emoji[0].length) : inner);
    out.push({ type: "callout", attrs: emoji ? { icon: emoji[1]! } : {}, content: content.length ? content : [paragraph([])] });
    at = match.index + match[0].length;
  }
  out.push(...lex(source.slice(at)));
  return out;
}
