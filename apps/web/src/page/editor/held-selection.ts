import { Extension, type Editor, type Range } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

const key = new PluginKey<DecorationSet>("heldSelection");

/**
 * Keeps a passage looking selected while the keyboard is in a field of the toolbar (a link, a comment):
 * the browser stops painting the selection as soon as the text loses focus.
 * It is a decoration on this screen only, never part of the document.
 */
export const HeldSelection = Extension.create({
  name: "heldSelection",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, current) {
            const range = tr.getMeta(key) as Range | null | undefined;
            if (range === undefined) return current.map(tr.mapping, tr.doc);
            return range ? DecorationSet.create(tr.doc, [Decoration.inline(range.from, range.to, { class: "held-selection" })]) : DecorationSet.empty;
          },
        },
        props: { decorations: (state) => key.getState(state) },
      }),
    ];
  },
});

export function holdSelection(editor: Editor, range: Range | null): void {
  if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(key, range));
}
