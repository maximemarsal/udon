import { markdownToBlocks, safeHref, type Block } from "@app/shared/markdown";
import { blocksToDocState, BODY_FRAGMENT } from "@app/shared/ydoc";
import { getSchema, Node } from "@tiptap/core";
import CodeBlock from "@tiptap/extension-code-block";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";

/**
 * The editor's own blocks bring the whole application with them (React, the store): these stand for
 * them here, with their names, contents and attributes (see `nodes/callout.tsx` and `nodes/media.tsx`).
 */
const Callout = Node.create({ name: "callout", group: "block", content: "block+", addAttributes: () => ({ icon: { default: "💡" } }) });
const Media = Node.create({
  name: "media",
  group: "block",
  atom: true,
  addAttributes: () => Object.fromEntries(["kind", "src", "name", "size", "mime", "width", "caption", "source"].map((name) => [name, { default: null }])),
});

// The blocks the editor knows, as configured in `extensions.ts`, without what needs a page open.
const schema = getSchema([StarterKit.configure({ undoRedo: false, codeBlock: false, trailingNode: false }), CodeBlock, TaskList, TaskItem.configure({ nested: true }), TableKit, Callout, Media]);

/** What the editor reads from the stored document: the body is checked against its schema. */
function asEditorReadsIt(blocks: Block[]): ProseMirrorNode {
  const document = new Y.Doc();
  Y.applyUpdate(document, blocksToDocState(blocks));
  const root = yXmlFragmentToProseMirrorRootNode(document.getXmlFragment(BODY_FRAGMENT), schema);
  root.check();
  return root;
}

/** A short picture of a tree of blocks: names, nesting and texts with their marks. */
function outline(node: ProseMirrorNode): unknown {
  if (node.isText) return node.marks.length ? `${node.text}[${node.marks.map((mark) => (mark.type.name === "link" ? `link:${mark.attrs.href}` : mark.type.name)).join(",")}]` : node.text;
  const children: unknown[] = [];
  node.forEach((child) => children.push(outline(child)));
  return children.length ? { [node.type.name]: children } : node.type.name;
}

const read = (markdown: string, options?: Parameters<typeof markdownToBlocks>[1]) => {
  const root = asEditorReadsIt(markdownToBlocks(markdown, options));
  return (outline(root) as { doc: unknown[] }).doc;
};

describe("Markdown into a page", () => {
  it("gives the blocks the editor knows, which it reads back as they were written", () => {
    const markdown = [
      "# Titre",
      "",
      "Du **gras**, de l'*italique*, du ~~barré~~, du `code` et un [lien](https://example.com/a?b=1&c=2).",
      "Deuxième ligne  ",
      "après un saut.",
      "",
      "- un",
      "  - dedans",
      "- deux",
      "",
      "3. trois",
      "4. quatre",
      "",
      "- [x] fait",
      "- [ ] à faire",
      "",
      "> cité",
      "",
      "```ts",
      "const a = 1 < 2;",
      "```",
      "",
      "---",
      "",
      "| Nom | Âge |",
      "| --- | --- |",
      "| Léa | 3 |",
    ].join("\n");
    expect(read(markdown)).toEqual([
      { heading: ["Titre"] },
      {
        paragraph: [
          "Du ",
          "gras[bold]",
          ", de l'",
          "italique[italic]",
          ", du ",
          "barré[strike]",
          ", du ",
          "code[code]",
          " et un ",
          "lien[link:https://example.com/a?b=1&c=2]",
          ".\nDeuxième ligne",
          "hardBreak",
          "après un saut.",
        ],
      },
      { bulletList: [{ listItem: [{ paragraph: ["un"] }, { bulletList: [{ listItem: [{ paragraph: ["dedans"] }] }] }] }, { listItem: [{ paragraph: ["deux"] }] }] },
      { orderedList: [{ listItem: [{ paragraph: ["trois"] }] }, { listItem: [{ paragraph: ["quatre"] }] }] },
      { taskList: [{ taskItem: [{ paragraph: ["fait"] }] }, { taskItem: [{ paragraph: ["à faire"] }] }] },
      { blockquote: [{ paragraph: ["cité"] }] },
      { codeBlock: ["const a = 1 < 2;"] },
      "horizontalRule",
      { table: [{ tableRow: [{ tableHeader: [{ paragraph: ["Nom"] }] }, { tableHeader: [{ paragraph: ["Âge"] }] }] }, { tableRow: [{ tableCell: [{ paragraph: ["Léa"] }] }, { tableCell: [{ paragraph: ["3"] }] }] }] },
    ]);
    const root = asEditorReadsIt(markdownToBlocks(markdown));
    expect(root.child(3).attrs.start).toBe(3);
    expect(root.child(4).child(0).attrs.checked).toBe(true);
    expect(root.child(4).child(1).attrs.checked).toBe(false);
    expect(root.child(6).attrs.language).toBe("ts");
  });

  it("never lets a link run a script, and keeps its text", () => {
    expect(read("[clic](javascript:alert(1)) et [ici](data:text/html,x)")).toEqual([{ paragraph: ["clic et ici"] }]);
    expect(safeHref("/p/abc")).toBe("/p/abc");
    expect(safeHref("//ailleurs.example")).toBeNull();
    expect(safeHref("mailto:a@example.com")).toBe("mailto:a@example.com");
  });

  it("puts images in blocks of their own, through what the caller makes of them", () => {
    const blocks = markdownToBlocks("Avant ![plan](plan.png) après\n\n![](https://example.com/x.png)", {
      image: (src, alt) => (src === "plan.png" ? { type: "media", attrs: { kind: "image", src: "/api/files/1/plan.png", name: "plan.png", caption: alt } } : null),
    });
    expect(blocks.map((block) => block.type)).toEqual(["paragraph", "media"]);
    expect(asEditorReadsIt(blocks).child(1).attrs).toMatchObject({ kind: "image", src: "/api/files/1/plan.png", caption: "plan" });
    // By default, only an image on the web is shown.
    expect(markdownToBlocks("![](https://example.com/x.png) ![](local.png)").map((block) => block.attrs?.src)).toEqual(["https://example.com/x.png"]);
  });

  it("turns a passage set apart into a callout with its icon, as Notion writes them", () => {
    const root = asEditorReadsIt(markdownToBlocks("Avant\n\n<aside>\n💡 Une **idée**\n\n</aside>\n\nAprès"));
    expect((outline(root) as { doc: unknown[] }).doc).toEqual([{ paragraph: ["Avant"] }, { callout: [{ paragraph: ["Une ", "idée[bold]"] }] }, { paragraph: ["Après"] }]);
    expect(root.child(1).attrs.icon).toBe("💡");
  });

  it("leaves code alone: an aside shown as HTML in a code block stays code", () => {
    const code = "<aside>\nhello\n</aside>";
    expect(markdownToBlocks("```html\n" + code + "\n```")).toEqual([{ type: "codeBlock", attrs: { language: "html" }, content: [{ type: "text", text: code }] }]);
    // An aside of its own may hold code that writes one.
    const blocks = markdownToBlocks("<aside>\n```\n</aside>\n```\n</aside>");
    expect(blocks.map((block) => block.type)).toEqual(["callout"]);
    expect(blocks[0]!.content![0]).toMatchObject({ type: "codeBlock", content: [{ text: "</aside>" }] });
  });

  it("reads hostile text in a time that grows with its length, not its square", () => {
    for (const text of ["<aside>\n".repeat(40_000), "*a".repeat(250_000), "_a".repeat(250_000), ("_" + "a".repeat(499)).repeat(1000)]) {
      const start = performance.now();
      const blocks = markdownToBlocks(text);
      expect(performance.now() - start).toBeLessThan(1500);
      expect(blocks.length).toBeGreaterThan(0);
    }
    // Signs left as written, past what a real paragraph holds.
    expect(markdownToBlocks("*a".repeat(5_000))[0]!.content![0]).toEqual({ type: "text", text: "*a".repeat(5_000) });
  });

  it("keeps raw HTML and odd characters as the text they are", () => {
    expect(read("Array<string> & <b>gras</b>\n\n<div>bloc</div>")).toEqual([{ paragraph: ["Array<string> & <b>gras</b>"] }, { paragraph: ["<div>bloc</div>"] }]);
    expect(markdownToBlocks("")).toEqual([]);
    expect(read("")).toEqual(["paragraph"]);
  });
});
