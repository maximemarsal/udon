import type { ChainedCommands, Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import {
  ChevronRight,
  Code2,
  Heading1,
  Heading2,
  Heading3,
  Lightbulb,
  List,
  ListChecks,
  ListOrdered,
  Pilcrow,
  TextQuote,
  type LucideIcon,
} from "lucide-react";
import { t } from "../../i18n";
import type { BlockRange } from "./block-selection";

export interface BlockKind {
  id: string;
  label: string;
  icon: LucideIcon;
  /** Whether the caret is in a block of this kind. Never true for containers of blocks of any kind. */
  isActive(editor: Editor): boolean;
  /** Turns the selected text blocks into this kind. They are plain blocks by then, out of any list. */
  apply(chain: ChainedCommands): ChainedCommands;
}

const LISTS = ["bulletList", "orderedList", "taskList"];
const inList = (editor: Editor) => LISTS.some((list) => editor.isActive(list));
/** Moves the text of each selected block into the title of a new toggle. */
const toToggle = (chain: ChainedCommands) =>
  chain.command(({ tr, state }) => {
    const { details, detailsSummary, detailsContent, paragraph } = state.schema.nodes;
    if (!details || !detailsSummary || !detailsContent || !paragraph) return false;
    const lines: number[] = [];
    tr.doc.nodesBetween(tr.selection.from, tr.selection.to, (node, pos, parent, index) => {
      if (!node.isTextblock) return true;
      if (parent?.canReplaceWith(index, index + 1, details)) lines.push(pos);
      return false;
    });
    // From the last one, so that the positions of those before it still hold.
    for (const pos of lines.reverse()) {
      const line = tr.doc.nodeAt(pos);
      if (!line) continue;
      // The title holds text and its marks; a mention, an equation or a break cannot go there. The
      // title stops at the first of them, and the rest of the line opens the content of the toggle,
      // in its order, instead of being lost or shuffled.
      const title: PMNode[] = [];
      const rest: PMNode[] = [];
      line.content.forEach((child) => {
        if (rest.length === 0 && child.isText) title.push(child.mark(child.marks.filter((mark) => detailsSummary.allowsMarkType(mark.type))));
        else rest.push(child);
      });
      // A break that cut the title is the cut itself; the breaks after it stay where they were.
      const first = paragraph.create(null, rest[0]?.type.name === "hardBreak" ? rest.slice(1) : rest);
      tr.replaceWith(pos, pos + line.nodeSize, details.create(null, [detailsSummary.create(null, title), detailsContent.create(null, first)]));
    }
    return lines.length > 0;
  });

/** A list item starts with a paragraph: a title among the selected blocks would otherwise end up inside the item before it. */
const toParagraphs = (chain: ChainedCommands) =>
  chain.command(({ tr, state }) => {
    const { paragraph } = state.schema.nodes;
    if (!paragraph) return false;
    tr.doc.nodesBetween(tr.selection.from, tr.selection.to, (node, pos, parent, index) => {
      if (!node.isTextblock) return true;
      // The shared attributes, such as the colour, carry over.
      if (node.type !== paragraph && parent?.canReplaceWith(index, index + 1, paragraph)) tr.setNodeMarkup(pos, paragraph, node.attrs);
      return false;
    });
    return true;
  });

/** What a block of text can become. Used by the selection toolbar and by the menu of the block handle. */
export const BLOCK_KINDS: BlockKind[] = [
  { id: "text", label: t("Texte"), icon: Pilcrow, isActive: (e) => e.isActive("paragraph"), apply: (c) => c.setParagraph() },
  { id: "h1", label: t("Titre 1"), icon: Heading1, isActive: (e) => e.isActive("heading", { level: 1 }), apply: (c) => c.setHeading({ level: 1 }) },
  { id: "h2", label: t("Titre 2"), icon: Heading2, isActive: (e) => e.isActive("heading", { level: 2 }), apply: (c) => c.setHeading({ level: 2 }) },
  { id: "h3", label: t("Titre 3"), icon: Heading3, isActive: (e) => e.isActive("heading", { level: 3 }), apply: (c) => c.setHeading({ level: 3 }) },
  { id: "bullets", label: t("Liste à puces"), icon: List, isActive: (e) => e.isActive("bulletList"), apply: (c) => c.toggleBulletList() },
  { id: "numbers", label: t("Liste numérotée"), icon: ListOrdered, isActive: (e) => e.isActive("orderedList"), apply: (c) => c.toggleOrderedList() },
  { id: "todo", label: t("Liste de tâches"), icon: ListChecks, isActive: (e) => e.isActive("taskList"), apply: (c) => c.toggleTaskList() },
  { id: "toggle", label: t("Bloc dépliant"), icon: ChevronRight, isActive: () => false, apply: toToggle },
  { id: "quote", label: t("Citation"), icon: TextQuote, isActive: (e) => e.isActive("blockquote"), apply: (c) => c.setBlockquote() },
  { id: "callout", label: t("Encadré"), icon: Lightbulb, isActive: () => false, apply: (c) => c.wrapIn("callout") },
  { id: "code", label: t("Code"), icon: Code2, isActive: (e) => e.isActive("codeBlock"), apply: (c) => c.setCodeBlock() },
];

/** Kinds of blocks the menu of the handle can turn into something else. */
export const TURNABLE = new Set(["paragraph", "heading", "codeBlock", "blockquote", "callout", "listItem", "taskItem", ...LISTS]);

const LIST_KINDS = new Set(["bullets", "numbers", "todo"]);

export function currentKind(editor: Editor): BlockKind {
  // Containers are looked at first: a paragraph in a list reads as a list.
  return [...BLOCK_KINDS].reverse().find((kind) => kind.id !== "text" && kind.isActive(editor)) ?? BLOCK_KINDS[0]!;
}

/**
 * Turns the blocks of the selection, or the whole blocks of `range`, into another kind.
 * Lists and quotes are left first, so that the result is what was asked and nothing more.
 * Callouts, toggles and columns keep their content inside, whatever it becomes; only a callout
 * turned as a whole, from its handle, is taken apart.
 */
export function turnInto(editor: Editor, kind: BlockKind, range?: BlockRange): boolean {
  let callout = false;
  if (range) {
    const { doc } = editor.state;
    const first = doc.nodeAt(range.from);
    const alone = first !== null && range.from + first.nodeSize === range.to;
    callout = alone && first.type.name === "callout";
    // A list item turned alone takes its first line with it, not the items nested under it.
    const item = alone && (first.type.name === "listItem" || first.type.name === "taskItem");
    const selection = item ? TextSelection.near(doc.resolve(range.from + 2)) : TextSelection.between(doc.resolve(range.from + 1), doc.resolve(range.to - 1));
    editor.view.dispatch(editor.state.tr.setSelection(selection));
  }
  const chain = editor.chain().focus();
  const wrapped = inList(editor) || editor.isActive("blockquote") || callout;
  // Between two kinds of list, the list is converted in place and keeps its nesting.
  const listToList = LIST_KINDS.has(kind.id) && inList(editor);
  const plain = wrapped && !listToList ? chain.clearNodes() : chain;
  return kind.apply(LIST_KINDS.has(kind.id) && !listToList ? toParagraphs(plain) : plain).run();
}
