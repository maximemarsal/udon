import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { syncedFragment } from "../src/collab";
import { blocksToHtml, blocksToMarkdown, docToBlocks, exportFileName, htmlDocument, markdownTable, type ExportContext } from "../src/export";
import { markdownToBlocks, type Block } from "../src/markdown";
import { blocksToDocState } from "../src/ydoc";

const PAGE = "0b4f4e0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const HIDDEN = "1b4f4e0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b";

const context: ExportContext = {
  pageTitle: (id) => (id === PAGE ? "Fournisseurs" : null),
  personName: (id) => (id === "u1" ? "Alice" : null),
  href: (path) => `https://udon.example${path}`,
  day: (value) => `le ${value}`,
  untitled: "Sans titre",
};

/** A body as the editor stores it, read back as blocks. */
function stored(blocks: Block[]): Block[] {
  const document = new Y.Doc();
  Y.applyUpdate(document, blocksToDocState(blocks));
  return docToBlocks(document);
}

const fromMarkdown = (markdown: string) => stored(markdownToBlocks(markdown));
const text = (value: string, marks?: Block["marks"]): Block => ({ type: "text", text: value, ...(marks ? { marks } : {}) });
const paragraph = (...content: Block[]): Block => ({ type: "paragraph", content });

describe("export to Markdown", () => {
  it("gives back the Markdown a body was written from", () => {
    const source = [
      "# Titre",
      "Un **gras**, un _italique_, du ~~barré~~, du `code` et un [lien](https://example.com/a).",
      "- un\n- deux\n  - sous-point",
      "1. premier\n2. second",
      "- [x] fait\n- [ ] à faire",
      "> une citation",
      "```js\nconst a = 1;\n```",
      "---",
      "| A | B |\n| --- | --- |\n| 1 | 2 |",
    ].join("\n\n");
    expect(blocksToMarkdown(fromMarkdown(source), context)).toBe(`${source}\n`);
  });

  it("keeps marks that runs side by side share, and spaces outside the delimiters", () => {
    const bold = { type: "bold" as const };
    const italic = { type: "italic" as const };
    const body = [paragraph(text("a "), text("gras ", [bold]), text("et italique", [bold, italic]), text(" fin"))];
    expect(blocksToMarkdown(stored(body), context)).toBe("a **gras _et italique_** fin\n");
  });

  it("writes as text what Markdown would read as formatting", () => {
    const body = [paragraph(text("# pas un titre, *ni* [un lien] | ni `code`")), paragraph(text("1. pas une liste"))];
    expect(blocksToMarkdown(stored(body), context)).toBe("\\# pas un titre, \\*ni\\* \\[un lien\\] \\| ni \\`code\\`\n\n1\\. pas une liste\n");
    expect(blocksToMarkdown(stored([paragraph(text("a`b", [{ type: "code" }]))]), context)).toBe("`` a`b ``\n");
  });

  it("names linked pages, people and days, and leaves out pages the reader cannot see", () => {
    const document = new Y.Doc();
    document.transact(() => {
      const line = new Y.XmlElement("paragraph");
      const page = new Y.XmlElement("mention");
      page.setAttribute("kind", "page");
      page.setAttribute("ref", PAGE);
      const person = new Y.XmlElement("mention");
      person.setAttribute("kind", "user");
      person.setAttribute("ref", "u1");
      const day = new Y.XmlElement("mention");
      day.setAttribute("kind", "date");
      day.setAttribute("ref", "2026-12-24");
      line.insert(0, [new Y.XmlText("Voir "), page, new Y.XmlText(" avec "), person, new Y.XmlText(" "), day]);
      const link = new Y.XmlElement("pageLink");
      link.setAttribute("pageId", PAGE);
      const hidden = new Y.XmlElement("pageLink");
      hidden.setAttribute("pageId", HIDDEN);
      const image = new Y.XmlElement("media");
      image.setAttribute("kind", "image");
      image.setAttribute("src", "/api/files/f1");
      image.setAttribute("caption", "Plan");
      const script = new Y.XmlElement("bookmark");
      script.setAttribute("url", "javascript:alert(1)");
      document.getXmlFragment("default").insert(0, [line, link, hidden, image, script]);
    });
    expect(blocksToMarkdown(docToBlocks(document), context)).toBe(
      [
        "Voir [Fournisseurs](https://udon.example/p/0b4f4e0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b) avec @Alice le 2026-12-24",
        "[Fournisseurs](https://udon.example/p/0b4f4e0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b)",
        "![Plan](https://udon.example/api/files/f1)\n",
      ].join("\n\n"),
    );
  });

  it("reads synced blocks where the page keeps them", () => {
    const document = new Y.Doc();
    document.transact(() => {
      const block = new Y.XmlElement("syncedBlock");
      block.setAttribute("blockId", "b1");
      document.getXmlFragment("default").insert(0, [block]);
      const inside = new Y.XmlElement("paragraph");
      inside.insert(0, [new Y.XmlText("partagé")]);
      document.getXmlFragment(syncedFragment("b1")).insert(0, [inside]);
    });
    expect(blocksToMarkdown(docToBlocks(document), context)).toBe("partagé\n");
    // The empty line the editor keeps at the end is not part of the page.
    document.getXmlFragment("default").insert(1, [new Y.XmlElement("paragraph")]);
    expect(docToBlocks(document)).toHaveLength(1);
  });

  it("keeps a bar in code inside its cell, an address with parentheses whole, and a code block's language on its line", () => {
    const cell = (...content: Block[]): Block => ({ type: "tableCell", content: [paragraph(...content)] });
    const table: Block = { type: "table", content: [{ type: "tableRow", content: [cell(text("x|y", [{ type: "code" }])), cell(text("z"))] }] };
    expect(blocksToMarkdown([table], context)).toContain("| `x\\|y` | z |");
    const linked = blocksToMarkdown(stored([paragraph(text("wiki", [{ type: "link", attrs: { href: "https://fr.wikipedia.org/wiki/Udon_(nouilles)" } }]))]), context);
    expect(linked).toContain("[wiki](https://fr.wikipedia.org/wiki/Udon_%28nouilles%29)");
    expect(blocksToMarkdown([{ type: "codeBlock", attrs: { language: "js\n# titre" }, content: [{ type: "text", text: "x" }] }], context)).toBe("```js#titre\nx\n```\n");
  });

  it("writes tables of values with what would break them escaped", () => {
    expect(markdownTable(["Nom", "Note"], [["a|b", "x\ny"]])).toBe("| Nom | Note |\n| --- | --- |\n| a\\|b | x<br>y |");
  });
});

describe("export to HTML", () => {
  it("escapes the text and keeps only safe addresses", () => {
    const body = [
      paragraph(text("<script>alert(1)</script>"), text("lien", [{ type: "link", attrs: { href: "javascript:alert(1)" } }])),
      paragraph(text("ici", [{ type: "link", attrs: { href: "/p/abc" } }])),
    ];
    const html = blocksToHtml(stored(body), context);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;lien");
    expect(html).not.toContain("javascript:");
    expect(html).toContain('<a href="https://udon.example/p/abc">ici</a>');
  });

  it("renders lists, tasks, code and a table of contents that leads to the headings", () => {
    const blocks = fromMarkdown("# Un\n\n- [x] fait\n\n```\na < b\n```");
    blocks.unshift({ type: "tableOfContents", attrs: {} });
    const html = blocksToHtml(blocks, context);
    expect(html).toContain('<a href="#h-0-un">Un</a>');
    expect(html).toContain('<h2 id="h-0-un">Un</h2>');
    expect(html).toContain('<input type="checkbox" disabled checked>');
    expect(html).toContain("<pre><code>a &lt; b</code></pre>");
  });

  it("makes a page that stands on its own", () => {
    const page = htmlDocument({ title: "Devis <2026>", icon: "📄", content: "<p>x</p>", lang: "fr" });
    expect(page).toMatch(/^<!doctype html>/);
    expect(page).toContain("<title>Devis &lt;2026&gt;</title>");
    expect(page).toContain("<h1>📄 Devis &lt;2026&gt;</h1>");
  });
});

describe("exportFileName", () => {
  it("keeps the title without what file systems refuse", () => {
    expect(exportFileName('Devis: client/2026 "A"?', "md", "Sans titre")).toBe("Devis client 2026 A.md");
    expect(exportFileName("  ..  ", "html", "Sans titre")).toBe("Sans titre.html");
    // Long titles are cut by characters: an emoji is kept whole or not at all.
    expect(exportFileName(`${"a".repeat(99)}😀😀`, "md", "Sans titre")).toBe(`${"a".repeat(99)}😀.md`);
  });
});
