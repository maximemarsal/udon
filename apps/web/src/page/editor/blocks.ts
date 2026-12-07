import type { Command, Editor, JSONContent, Range } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, Selection, TextSelection } from "@tiptap/pm/state";
import { useEffect, useState } from "react";
import { t } from "../../i18n";
import { notify } from "../../lib/store";

// Blocks this person inserted a moment ago. Their view opens its picker or its field straight away,
// which must not happen for people who merely receive the block.
const fresh = new WeakSet<ProseMirrorNode>();

/** Marks a node this person is inserting, for its view to know (see `useJustInserted`). */
export function markInserted(node: ProseMirrorNode): void {
  fresh.add(node);
}

/**
 * Whether the block was inserted here, just now. Read when its view first renders and kept for the
 * life of that view: a view drawn again later for the same block (after a reconnection) says no.
 */
export function useJustInserted(node: ProseMirrorNode): boolean {
  const [inserted] = useState(() => fresh.has(node));
  useEffect(() => {
    fresh.delete(node);
  }, [node]);
  return inserted;
}

/**
 * Fills a block from the form it opened for that: a link, a page to pick, a file to send. The form
 * goes away once filled, and the keyboard would go with it: the text takes it back, the block still
 * selected, so that Enter writes on below it.
 */
export function fillBlock(editor: Editor, update: (attrs: Record<string, unknown>) => void, attrs: Record<string, unknown>): void {
  const holder = document.activeElement;
  update(attrs);
  // A file takes a while to send: by then the keyboard may be busy somewhere else in the application.
  if (holder === document.body || editor.view.dom.contains(holder)) editor.commands.focus();
}

interface InsertOptions {
  /** Text typed to ask for the block (the "/command"), removed first. */
  range?: Range;
  /** Where the caret goes: on the block itself (default for blocks without text), or in the text that follows. */
  then?: "select" | "after";
}

/**
 * Puts a block where the caret is: in place of an empty paragraph, otherwise right after the
 * current block, climbing out of containers that cannot hold it (a list item, a table header).
 */
export function insertBlock(editor: Editor, content: JSONContent, options: InsertOptions = {}): boolean {
  // Focus is taken at once, not on the next frame: the new block may want it for its own field.
  if (!editor.view.hasFocus()) editor.view.focus();
  const done = editor.chain().command(place(content, options)).run();
  if (!done) notify(t("Ce bloc ne peut pas être inséré ici."));
  return done;
}

/** Whether a block could go where the caret is, without putting it there. */
export function canInsertBlock(editor: Editor, content: JSONContent, options: InsertOptions = {}): boolean {
  const can = editor.can().command(place(content, options));
  if (!can) notify(t("Ce bloc ne peut pas être inséré ici."));
  return can;
}

function place(content: JSONContent, options: InsertOptions): Command {
  return ({ tr, state, dispatch }) => {
    if (options.range) tr.delete(options.range.from, options.range.to);
    const node = state.schema.nodeFromJSON(content);
    const { $from } = tr.selection;
    for (let depth = $from.depth; depth > 0; depth--) {
      const parent = $from.node(depth - 1);
      const index = $from.index(depth - 1);
      const current = $from.node(depth);
      const replaces = depth === $from.depth && current.isTextblock && current.content.size === 0 && parent.canReplaceWith(index, index + 1, node.type);
      if (!replaces && !parent.canReplaceWith(index + 1, index + 1, node.type)) continue;
      if (!dispatch) return true;

      const at = replaces ? $from.before(depth) : $from.after(depth);
      if (replaces) tr.replaceWith(at, $from.after(depth), node);
      else tr.insert(at, node);
      markInserted(node);
      if (!node.isAtom) tr.setSelection(TextSelection.near(tr.doc.resolve(at + 1)));
      else if (options.then === "after") {
        const end = at + node.nodeSize;
        const $end = tr.doc.resolve(end);
        // Writing goes on under the block: a line is added when it is the last one of its container.
        const line = state.schema.nodes.paragraph!;
        if (!$end.nodeAfter && $end.parent.canReplaceWith($end.index(), $end.index(), line)) tr.insert(end, line.create());
        tr.setSelection(Selection.near(tr.doc.resolve(end), 1));
      } else tr.setSelection(NodeSelection.create(tr.doc, at));
      tr.scrollIntoView();
      return true;
    }
    return false;
  };
}
