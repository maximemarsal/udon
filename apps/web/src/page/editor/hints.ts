import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { t } from "../../i18n";
import { changedRanges } from "./changes";

/** Blocks whose hint shows whenever they are empty: without it, an empty title or toggle is invisible. */
const STANDING: Record<string, (node: ProseMirrorNode) => string> = {
  heading: (node) => t("Titre {level}", { level: node.attrs.level }),
  detailsSummary: () => t("Titre du bloc dépliant"),
};

const WRITING = t("Écrivez, ou tapez « / » pour insérer un bloc");

function hint(node: ProseMirrorNode, pos: number, text: string, className = "is-empty"): Decoration {
  return Decoration.node(pos, pos + node.nodeSize, { class: className, "data-placeholder": text }, { standing: className === "is-empty" });
}

const hintsKey = new PluginKey<DecorationSet>("hints");

/**
 * The grey hint of an empty block: always for titles and toggles, and on the line being written.
 *
 * Tiptap's Placeholder, once asked to look inside blocks, treats the boundary next to a selected
 * block as part of the line before it and never clears that hint: they pile up over the page.
 * It also calls back while a remote change is applied, where a mistake empties the page for good.
 * This one only reads the state it is given.
 */
export const Hints = Extension.create({
  name: "hints",

  addProseMirrorPlugins() {
    const editor = this.editor;
    const standing = (node: ProseMirrorNode, pos: number): Decoration[] => {
      const text = STANDING[node.type.name];
      return text && node.content.size === 0 ? [hint(node, pos, text(node))] : [];
    };

    return [
      new Plugin<DecorationSet>({
        key: hintsKey,
        state: {
          init: (_config, state) => {
            const found: Decoration[] = [];
            state.doc.descendants((node, pos) => {
              found.push(...standing(node, pos));
              return !node.isTextblock;
            });
            return DecorationSet.create(state.doc, found);
          },
          // Only the blocks a change touched are looked at again: typing does not walk the whole page.
          apply: (tr, current) => {
            if (!tr.docChanged) return current;
            let set = current.map(tr.mapping, tr.doc);
            for (const [from, to] of changedRanges(tr)) {
              tr.doc.nodesBetween(from, to, (node, pos) => {
                if (STANDING[node.type.name]) {
                  // A search also returns the hint of the title just before, which ends where this one starts.
                  const own = set.find(pos, pos + node.nodeSize, (spec) => spec.standing === true).filter((decoration) => decoration.from === pos);
                  set = set.remove(own).add(tr.doc, standing(node, pos));
                }
                return !node.isTextblock;
              });
            }
            return set;
          },
        },
        props: {
          decorations(state) {
            if (!editor.isEditable) return null;
            const titles = hintsKey.getState(state)!;
            const { selection } = state;
            const line = selection.$anchor.parent;
            const writing =
              selection instanceof TextSelection && selection.empty && line.isTextblock && line.content.size === 0 && !line.type.spec.code && !STANDING[line.type.name];
            return writing ? titles.add(state.doc, [hint(line, selection.$anchor.before(), WRITING, "is-empty is-writing")]) : titles;
          },
        },
      }),
    ];
  },
});
