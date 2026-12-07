import { mergeAttributes, Node } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeViewWrapper, ReactNodeViewRenderer, useEditorState, type ReactNodeViewProps } from "@tiptap/react";
import { t } from "../../../i18n";
import { contained } from "./contained";

interface Entry {
  level: number;
  text: string;
}

const isEntry = (node: ProseMirrorNode) => node.type.name === "heading" && node.textContent.trim() !== "";

/**
 * The headings of each block of the page, kept per block: a keystroke makes a new page but keeps
 * every block it did not touch, so only the block being written in is walked again.
 */
const headings = new WeakMap<ProseMirrorNode, Entry[]>();

function entriesIn(block: ProseMirrorNode): Entry[] {
  let found = headings.get(block);
  if (found) return found;
  const list: Entry[] = [];
  if (isEntry(block)) list.push({ level: block.attrs.level as number, text: block.textContent });
  else if (!block.isTextblock)
    block.descendants((node) => {
      if (isEntry(node)) list.push({ level: node.attrs.level as number, text: node.textContent });
      return !node.isTextblock;
    });
  found = list;
  headings.set(block, found);
  return found;
}

function entriesOf(doc: ProseMirrorNode): Entry[] {
  const entries: Entry[] = [];
  doc.forEach((block) => entries.push(...entriesIn(block)));
  return entries;
}

/** The headings of the page as a list that stays up to date. A click goes to the heading. */
export const TableOfContents = Node.create({
  name: "tableOfContents",
  group: "block",
  atom: true,
  draggable: false,
  parseHTML: () => [{ tag: 'div[data-type="toc"]' }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes({ "data-type": "toc" }, HTMLAttributes)],
  addNodeView: () => ReactNodeViewRenderer(contained(TocView)),
});

function TocView({ editor }: ReactNodeViewProps) {
  // Without positions, typing elsewhere leaves the list as it was, and the summary is not drawn again.
  const entries = useEditorState({ editor, selector: ({ editor: current }) => entriesOf(current.state.doc) });
  const top = Math.min(...entries.map((entry) => entry.level));

  // The heading is found at the click, by its rank among the headings.
  const go = (rank: number) => {
    let pos: number | null = null;
    let seen = 0;
    editor.state.doc.descendants((node, at) => {
      if (pos !== null) return false;
      if (isEntry(node) && seen++ === rank) pos = at;
      return !node.isTextblock;
    });
    if (pos === null) return;
    const target = editor.view.nodeDOM(pos);
    if (target instanceof HTMLElement) target.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <NodeViewWrapper as="nav" className="block-toc" aria-label={t("Sommaire")}>
      {entries.length === 0 ? (
        <p className="text-faint">{t("Les titres de la page apparaîtront ici.")}</p>
      ) : (
        entries.map((entry, rank) => (
          <button key={rank} type="button" style={{ paddingLeft: (entry.level - top) * 18 + 4 }} onClick={() => go(rank)}>
            {entry.text}
          </button>
        ))
      )}
    </NodeViewWrapper>
  );
}
