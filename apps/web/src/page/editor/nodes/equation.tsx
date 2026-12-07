import { InputRule, mergeAttributes, Node } from "@tiptap/core";
import { Selection } from "@tiptap/pm/state";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { Popover } from "radix-ui";
import { useEffect, useMemo, useState } from "react";
import { t } from "../../../i18n";
import { cx, panel } from "../../../ui";
import { useJustInserted } from "../blocks";
import { useEditable } from "../context";
import { useDraft } from "../fields";
import { dataAttr, textOf } from "./attrs";
import { contained } from "./contained";

type Katex = (typeof import("katex"))["default"];

let loading: Promise<Katex> | null = null;

/** The formula renderer and its fonts are heavy and rarely needed: they are fetched on first use. */
function loadKatex(): Promise<Katex> {
  loading ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(
    ([module]) => module.default,
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

function useKatex(): Katex | null {
  const [katex, setKatex] = useState<Katex | null>(null);
  useEffect(() => {
    let current = true;
    loadKatex().then(
      (loaded) => current && setKatex(() => loaded),
      () => {},
    );
    return () => {
      current = false;
    };
  }, []);
  return katex;
}

function Formula({ latex, display }: { latex: string; display: boolean }) {
  const katex = useKatex();
  const html = useMemo(
    () => (katex ? katex.renderToString(latex, { displayMode: display, throwOnError: false, strict: "ignore" }) : null),
    [katex, latex, display],
  );
  // Until the renderer is there, and if it cannot be fetched, the source stays readable.
  if (html === null) return <code>{latex}</code>;
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}

function EquationView({ node, editor, getPos, updateAttributes }: ReactNodeViewProps) {
  const display = node.type.name === "equation";
  const latex = textOf(node.attrs.latex);
  const editable = useEditable(editor);
  const [open, setOpen] = useState(useJustInserted(node));
  const source = useDraft(latex, (next) => updateAttributes({ latex: next }));

  const close = () => {
    source.flush();
    setOpen(false);
  };

  /** Enter keeps the formula, and writing goes on right after it. */
  const validate = () => {
    close();
    const pos = getPos();
    if (pos === undefined) return;
    editor
      .chain()
      .focus()
      .command(({ tr }) => {
        tr.setSelection(Selection.near(tr.doc.resolve(pos + node.nodeSize), 1));
        return true;
      })
      .run();
  };

  const shown = latex ? (
    <Formula latex={latex} display={display} />
  ) : (
    <span className="text-faint">{display ? t("Ajouter une équation") : t("Équation")}</span>
  );

  return (
    <NodeViewWrapper as={display ? "div" : "span"} className={display ? "block-equation" : "inline-equation"}>
      {editable ? (
        <Popover.Root open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
          <Popover.Trigger asChild>
            <button type="button" aria-label={t("Modifier l'équation")} className="equation-trigger">
              {shown}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              align="center"
              sideOffset={6}
              className={cx(panel, "w-[420px] max-w-[90vw] p-2")}
              // The keyboard goes back to the text, not to the formula: typing would otherwise do nothing.
              onCloseAutoFocus={(event) => event.preventDefault()}
              onEscapeKeyDown={() => editor.commands.focus()}
            >
              <textarea
                autoFocus
                rows={display ? 3 : 1}
                value={source.draft}
                spellCheck={false}
                placeholder="E = mc^2"
                aria-label={t("Formule en LaTeX")}
                className="block w-full resize-none rounded-md bg-side px-2.5 py-2 font-mono text-[13px] placeholder:text-faint"
                onChange={(event) => source.change(event.target.value)}
                // The caret goes after the formula: selecting it all would have the first key typed replace it.
                onFocus={(event) => event.target.setSelectionRange(event.target.value.length, event.target.value.length)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    validate();
                  }
                }}
              />
              <p className="px-1 pt-1.5 text-xs text-faint">{display ? t("Syntaxe LaTeX · Entrée pour valider, Maj + Entrée pour une nouvelle ligne") : t("Syntaxe LaTeX · Entrée pour valider")}</p>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      ) : (
        shown
      )}
    </NodeViewWrapper>
  );
}

const latexAttr = { latex: dataAttr("latex", { fallback: "" }) };

/** A formula on its own line. */
export const Equation = Node.create({
  name: "equation",
  group: "block",
  atom: true,
  draggable: false,
  addAttributes: () => latexAttr,
  parseHTML: () => [{ tag: 'div[data-type="equation"]' }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes({ "data-type": "equation" }, HTMLAttributes)],
  renderText: ({ node }) => `$$${textOf(node.attrs.latex)}$$`,
  addNodeView: () => ReactNodeViewRenderer(contained(EquationView)),
});

/** A formula in the middle of a sentence. Typing `$$x^2$$` makes one. */
export const InlineEquation = Node.create({
  name: "inlineEquation",
  group: "inline",
  inline: true,
  atom: true,
  draggable: false,
  addAttributes: () => latexAttr,
  parseHTML: () => [{ tag: 'span[data-type="inline-equation"]' }],
  renderHTML: ({ HTMLAttributes }) => ["span", mergeAttributes({ "data-type": "inline-equation" }, HTMLAttributes)],
  renderText: ({ node }) => `$$${textOf(node.attrs.latex)}$$`,
  addNodeView: () => ReactNodeViewRenderer(contained(EquationView)),
  addInputRules() {
    return [
      new InputRule({
        find: /\$\$([^$\n]+)\$\$$/,
        handler: ({ state, range, match }) => {
          state.tr.replaceWith(range.from, range.to, this.type.create({ latex: match[1] }));
        },
      }),
    ];
  },
});
