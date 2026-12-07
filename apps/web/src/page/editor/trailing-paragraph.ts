import { Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { fromElsewhere } from "./changes";

/**
 * A page that ends with a picture, a table or a list gets an empty line after it, to go on writing.
 * Only what this person does adds it: added on every change, as the editor's own version does, the
 * line would be written by each reader opening the page (and refused), and twice when two people
 * open it together.
 */
export const TrailingParagraph = Extension.create({
  name: "trailingParagraph",

  addProseMirrorPlugins() {
    const { editor } = this;
    return [
      new Plugin({
        appendTransaction(transactions, _before, state) {
          if (!editor.isEditable) return null;
          const own = transactions.filter((tr) => !fromElsewhere(tr));
          if (!own.some((tr) => tr.docChanged || tr.selectionSet)) return null;
          const { paragraph } = state.schema.nodes;
          if (!paragraph || state.doc.lastChild?.type === paragraph) return null;
          return state.tr.insert(state.doc.content.size, paragraph.create());
        },
      }),
    ];
  },
});
