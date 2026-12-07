import { Extension, type Editor } from "@tiptap/core";
import { isNodeRangeSelection } from "@tiptap/extension-node-range";
import type { Node as ProseMirrorNode, ResolvedPos } from "@tiptap/pm/model";
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import type { Mappable } from "@tiptap/pm/transform";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { follow } from "./anchor";
import { fromElsewhere } from "./changes";

/** A run of whole blocks, as positions in the document: from before the first to after the last. */
export interface BlockRange {
  from: number;
  to: number;
}

/** Nodes whose children are blocks one can select, move or delete on their own. */
const CONTAINERS = new Set(["doc", "column", "detailsContent", "callout", "blockquote", "bulletList", "orderedList", "taskList"]);
/** A list item is selected as a whole from its first line; what follows inside it are blocks of their own. */
const ITEMS = new Set(["listItem", "taskItem"]);

/**
 * The whole blocks two positions span: the children, of the closest container holding both, that
 * the positions touch. Inside a table, a toggle title or a set of columns, that is the whole thing.
 */
export function blocksBetween($a: ResolvedPos, $b: ResolvedPos): BlockRange | null {
  const $from = $a.min($b);
  const $to = $a.max($b);
  for (let depth = $from.sharedDepth($to.pos); depth >= 0; depth--) {
    const container = $from.node(depth);
    let start = $from.index(depth);
    if (!CONTAINERS.has(container.type.name) && !(ITEMS.has(container.type.name) && start > 0)) continue;
    // A position between two blocks counts for the one after it, unless it closes the span.
    let end = $to.depth > depth ? $to.index(depth) + 1 : $to.index(depth);
    if ($from.pos < $to.pos) {
      // A span that only reaches the very start of its last block, or the very end of its first one, leaves that block out.
      if ($to.depth > depth && $to.pos - $from.posAtIndex(end - 1, depth) === $to.depth - depth && end - 1 > start) end--;
      if ($from.depth > depth && $from.posAtIndex(start + 1, depth) - $from.pos === $from.depth - depth && start + 1 < end) start++;
    }
    end = Math.max(end, start + 1);
    if (end > container.childCount) return null;
    return { from: $from.posAtIndex(start, depth), to: $from.posAtIndex(end, depth) };
  }
  return null;
}

/**
 * One or several whole blocks, next to each other in the same container: what Escape, the handle
 * of a block or a drag across blocks selects. Both ends sit on block boundaries; the anchor is the
 * side the selection started from.
 */
export class BlockSelection extends Selection {
  /** Whole blocks spanned by two positions, kept in the direction they were given. Null where there is no block. */
  static around($anchor: ResolvedPos, $head: ResolvedPos): BlockSelection | null {
    const range = blocksBetween($anchor, $head);
    if (!range) return null;
    const { doc } = $anchor;
    const backward = $head.pos < $anchor.pos;
    return new BlockSelection(doc.resolve(backward ? range.to : range.from), doc.resolve(backward ? range.from : range.to));
  }

  static of(doc: ProseMirrorNode, range: BlockRange): BlockSelection | null {
    return BlockSelection.around(doc.resolve(range.from), doc.resolve(range.to));
  }

  /** The selected blocks with their positions, in document order. */
  get blocks(): { node: ProseMirrorNode; pos: number }[] {
    const found: { node: ProseMirrorNode; pos: number }[] = [];
    const { $from, $to } = this;
    for (let index = $from.index(), pos = $from.pos; index < $to.index(); index++) {
      const node = $from.parent.child(index);
      found.push({ node, pos });
      pos += node.nodeSize;
    }
    return found;
  }

  /** One block more, or one less, on the moving side. At the edge of a list or a callout, the selection becomes that list or callout. */
  extend(direction: -1 | 1): BlockSelection | null {
    const { $anchor, $head } = this;
    const depth = $anchor.depth;
    const forward = $head.pos > $anchor.pos;
    const anchorBlock = forward ? $anchor.index() : $anchor.index() - 1;
    const headBlock = (forward ? $head.index() - 1 : $head.index()) + direction;
    if (headBlock < 0 || headBlock >= $anchor.parent.childCount) {
      if (depth === 0) return null;
      const { doc } = $anchor;
      return BlockSelection.around(doc.resolve($anchor.before(depth)), doc.resolve($anchor.after(depth)));
    }
    const at = (index: number) => $anchor.doc.resolve($anchor.posAtIndex(index, depth));
    return headBlock >= anchorBlock ? new BlockSelection(at(anchorBlock), at(headBlock + 1)) : new BlockSelection(at(anchorBlock + 1), at(headBlock));
  }

  eq(other: Selection): boolean {
    return other instanceof BlockSelection && other.anchor === this.anchor && other.head === this.head;
  }

  map(doc: ProseMirrorNode, mapping: Mappable): Selection {
    return resolveBlocks(doc, mapping.map(this.anchor, this.anchor < this.head ? 1 : -1), mapping.map(this.head, this.anchor < this.head ? -1 : 1));
  }

  toJSON(): { type: string; anchor: number; head: number } {
    return { type: "blocks", anchor: this.anchor, head: this.head };
  }

  static fromJSON(doc: ProseMirrorNode, json: { anchor: number; head: number }): Selection {
    return resolveBlocks(doc, json.anchor, json.head);
  }

  getBookmark(): BlockBookmark {
    return new BlockBookmark(this.anchor, this.head);
  }
}

// The blocks are shown as selected by a decoration, not by the selection of the browser.
BlockSelection.prototype.visible = false;
try {
  Selection.jsonID("blocks", BlockSelection);
} catch {
  // Registered already: this module was evaluated again by a hot reload.
}

/** The selection of the blocks between two positions that may have moved, or the caret nearby when no block is left there. */
function resolveBlocks(doc: ProseMirrorNode, anchor: number, head: number): Selection {
  const $head = doc.resolve(Math.min(head, doc.content.size));
  if (anchor === head) return Selection.near($head);
  return BlockSelection.around(doc.resolve(Math.min(anchor, doc.content.size)), $head) ?? Selection.near($head);
}

class BlockBookmark {
  constructor(
    private anchor: number,
    private head: number,
  ) {}

  map(mapping: Mappable): BlockBookmark {
    return new BlockBookmark(mapping.map(this.anchor), mapping.map(this.head));
  }

  resolve(doc: ProseMirrorNode): Selection {
    return resolveBlocks(doc, this.anchor, this.head);
  }
}

/** The whole blocks the selection is in, whatever kind of selection it is. */
export function selectedBlocks(state: EditorState): BlockRange | null {
  const { selection } = state;
  return selection instanceof BlockSelection ? { from: selection.from, to: selection.to } : blocksBetween(selection.$from, selection.$to);
}

/** Selects whole blocks. Returns false where the range holds none. */
export function selectBlocks(editor: Editor, range: BlockRange): boolean {
  return editor.commands.command(({ tr, dispatch }) => {
    const selection = BlockSelection.of(tr.doc, range);
    if (!selection) return false;
    if (dispatch) tr.setSelection(selection);
    return true;
  });
}

/** Puts a copy of the blocks right after them, and selects the copy. */
export function duplicateBlocks(editor: Editor, range: BlockRange): boolean {
  return editor.commands.command(({ tr, dispatch }) => {
    const copy = tr.doc.slice(range.from, range.to).content;
    if (copy.size === 0) return false;
    if (dispatch) {
      tr.insert(range.to, copy);
      const selection = BlockSelection.of(tr.doc, { from: range.to, to: range.to + copy.size });
      if (selection) tr.setSelection(selection);
      tr.scrollIntoView();
    }
    return true;
  });
}

const inTable = ($pos: ResolvedPos) => {
  for (let depth = $pos.depth; depth > 0; depth--) if ($pos.node(depth).type.name === "table") return true;
  return false;
};

/** A selection of text that runs over several blocks: here, such a selection is a selection of those blocks. */
function spansBlocks(selection: Selection): boolean {
  if (!(selection instanceof TextSelection) || selection.empty || selection.$from.sameParent(selection.$to)) return false;
  const whole = blocksBetween(selection.$from, selection.$to);
  const first = blocksBetween(selection.$from, selection.$from);
  return whole !== null && first !== null && (whole.from !== first.from || whole.to !== first.to);
}

/**
 * Mod-A selects the text of the block first, and every block of the page when pressed again.
 * It is an extension of its own to come before the editor's own "select all".
 */
const SelectAllBlocks = Extension.create({
  name: "selectAllBlocks",
  priority: 150,
  addKeyboardShortcuts() {
    return {
      "Mod-a": () =>
        this.editor.commands.command(({ state, tr, dispatch }) => {
          const { selection, doc } = state;
          const line = selection.$from.parent;
          const within = selection instanceof TextSelection && selection.$from.sameParent(selection.$to) && line.isTextblock;
          const next =
            within && selection.to - selection.from < line.content.size
              ? TextSelection.create(doc, selection.$from.start(), selection.$from.end())
              : BlockSelection.of(doc, { from: 0, to: doc.content.size });
          if (!next) return false;
          if (dispatch) tr.setSelection(next);
          return true;
        }),
    };
  },
});

const key = new PluginKey("blockSelection");
const SETTLE = "settle";

/**
 * Selecting whole blocks, as one does with the mouse in a file manager: Escape selects the block
 * the caret is in and gives the caret back when pressed again, Shift with the arrows adds the next
 * one, dragging across blocks or pressing Mod-A twice selects them all. What is selected can then
 * be deleted, copied, duplicated (Mod-D), moved by its handle or turned into something else, as one.
 */
export const BlockSelect = Extension.create({
  name: "blockSelection",
  // After the menus opened by typing and the tables, which use the same keys for themselves.
  priority: 50,

  addExtensions() {
    return [SelectAllBlocks];
  },

  addKeyboardShortcuts() {
    const select = (find: (state: EditorState) => Selection | null, follow = false) => () =>
      this.editor.commands.command(({ state, tr, dispatch }) => {
        const selection = find(state);
        if (!selection) return false;
        if (dispatch) {
          tr.setSelection(selection);
          if (follow) tr.scrollIntoView();
        }
        return true;
      });

    const extend = (direction: -1 | 1) =>
      select((state) => {
        const { selection } = state;
        if (selection instanceof BlockSelection) return selection.extend(direction) ?? selection;
        // Inside a block the keys extend the selection of text line by line, up to its first or last line.
        const outward = direction < 0 ? selection.head <= selection.anchor : selection.head >= selection.anchor;
        if (!outward || inTable(selection.$head) || !this.editor.view.endOfTextblock(direction < 0 ? "up" : "down")) return null;
        const current = BlockSelection.around(selection.$anchor, selection.$head);
        return current && (current.extend(direction) ?? current);
      }, true);

    // Writing goes on at the end of what was selected.
    const caret = (state: EditorState) => (state.selection instanceof BlockSelection ? Selection.near(state.selection.$to, -1) : null);

    return {
      Escape: select((state) => caret(state) ?? BlockSelection.around(state.selection.$from, state.selection.$to)),
      "Shift-ArrowUp": extend(-1),
      "Shift-ArrowDown": extend(1),
      "Mod-d": () => {
        const range = selectedBlocks(this.editor.state);
        return range ? duplicateBlocks(this.editor, range) : false;
      },
      Enter: select(caret),
    };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    // While the mouse button is down the browser owns the selection: it becomes blocks on release.
    let pressed = false;
    let shown: { doc: ProseMirrorNode; selection: Selection; decorations: DecorationSet } | null = null;
    // The selected blocks, followed in the shared document: someone else's change redraws the block
    // that holds them, and the selection comes back from the library as text, or as a caret elsewhere.
    let held: { selection: BlockSelection; anchor: () => number | null; head: () => number | null } | null = null;

    const mark = (doc: ProseMirrorNode, selection: BlockSelection) =>
      DecorationSet.create(
        doc,
        selection.blocks.map(({ node, pos }) => Decoration.node(pos, pos + node.nodeSize, { class: "is-selected-block" })),
      );

    return [
      new Plugin({
        key,
        props: {
          handleDOMEvents: {
            mousedown(view, event) {
              if (event.button !== 0) return false;
              pressed = true;
              // A press that turns into a drag of the selected text ends with `dragend`, without `mouseup`.
              const release = () => {
                document.removeEventListener("mouseup", release);
                document.removeEventListener("dragend", release);
                pressed = false;
                if (!view.isDestroyed && spansBlocks(view.state.selection)) view.dispatch(view.state.tr.setMeta(key, SETTLE));
              };
              document.addEventListener("mouseup", release);
              document.addEventListener("dragend", release);
              return false;
            },
          },
          decorations(state) {
            const { selection } = state;
            if (shown?.selection === selection && shown.doc === state.doc) return shown.decorations;
            const blocks = selection instanceof BlockSelection ? selection : pressed && spansBlocks(selection) ? BlockSelection.around(selection.$anchor, selection.$head) : null;
            shown = { doc: state.doc, selection, decorations: blocks ? mark(state.doc, blocks) : DecorationSet.empty };
            return shown.decorations;
          },
        },
        appendTransaction(transactions: readonly Transaction[], before: EditorState, state: EditorState) {
          if (pressed || !editor.isEditable) return null;
          const { selection } = state;
          // Blocks moved by their handle come back selected in the way of the library that moves them.
          if (isNodeRangeSelection(selection)) {
            const blocks = BlockSelection.around(selection.$from, selection.$to);
            return blocks && state.tr.setSelection(blocks);
          }
          const settled = transactions.some((tr) => tr.getMeta(key) === SETTLE);
          const moved = transactions.some((tr) => tr.selectionSet) && !transactions.some((tr) => tr.docChanged || fromElsewhere(tr));
          // Undoing brings the selection back as text: over several blocks, it was a selection of blocks.
          const undone = transactions.some((tr) => (tr.getMeta(ySyncPluginKey) as { isUndoRedoOperation?: boolean } | undefined)?.isUndoRedoOperation === true);
          // Blocks dropped somewhere stay selected where they land.
          const dropped = transactions.some((tr) => tr.getMeta("uiEvent") === "drop");
          // Someone else's change: the blocks stay selected as they were.
          if (held?.selection === before.selection && !(selection instanceof BlockSelection) && transactions.some(fromElsewhere)) {
            const [anchor, head] = [held.anchor(), held.head()];
            const size = state.doc.content.size;
            const blocks = anchor !== null && head !== null && anchor !== head && Math.max(anchor, head) <= size ? BlockSelection.around(state.doc.resolve(anchor), state.doc.resolve(head)) : null;
            return blocks && state.tr.setSelection(blocks);
          }
          if (!(settled || moved || undone || dropped) || !spansBlocks(selection)) return null;
          const blocks = BlockSelection.around(selection.$anchor, selection.$head);
          return blocks && state.tr.setSelection(blocks);
        },
        view: () => ({
          update(view) {
            const { selection } = view.state;
            if (!(selection instanceof BlockSelection)) held = null;
            else if (held?.selection !== selection) held = { selection, anchor: follow(editor, selection.anchor), head: follow(editor, selection.head) };
          },
          destroy() {
            held = null;
          },
        }),
      }),
    ];
  },
});
