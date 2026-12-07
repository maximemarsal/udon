import CodeBlock from "@tiptap/extension-code-block";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "../../../i18n";
import { writeClipboard } from "../../../lib/clipboard";
import { notify } from "../../../lib/store";
import { changedRanges } from "../changes";
import { useEditable } from "../context";
import { textOf } from "./attrs";
import { contained } from "./contained";

/** Languages of the picker: the ones the highlighter knows, under the names people use. */
const LANGUAGES: [id: string, label: string][] = [
  ["bash", "Bash"],
  ["c", "C"],
  ["cpp", "C++"],
  ["csharp", "C#"],
  ["css", "CSS"],
  ["diff", "Diff"],
  ["go", "Go"],
  ["graphql", "GraphQL"],
  ["xml", "HTML, XML"],
  ["ini", "INI, TOML"],
  ["java", "Java"],
  ["javascript", "JavaScript"],
  ["json", "JSON"],
  ["kotlin", "Kotlin"],
  ["less", "Less"],
  ["lua", "Lua"],
  ["makefile", "Makefile"],
  ["markdown", "Markdown"],
  ["objectivec", "Objective-C"],
  ["perl", "Perl"],
  ["php", "PHP"],
  ["python", "Python"],
  ["r", "R"],
  ["ruby", "Ruby"],
  ["rust", "Rust"],
  ["scss", "SCSS"],
  ["shell", "Shell"],
  ["sql", "SQL"],
  ["swift", "Swift"],
  ["typescript", "TypeScript"],
  ["vbnet", "VB.NET"],
  ["wasm", "WebAssembly"],
  ["yaml", "YAML"],
];

/** Short names typed after ``` and what they stand for in the picker. */
const ALIASES: Record<string, string> = {
  sh: "bash",
  zsh: "bash",
  "c++": "cpp",
  cs: "csharp",
  html: "xml",
  svg: "xml",
  toml: "ini",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  kt: "kotlin",
  md: "markdown",
  py: "python",
  rb: "ruby",
  rs: "rust",
  ts: "typescript",
  tsx: "typescript",
  yml: "yaml",
};

const languageOf = (node: ProseMirrorNode): string => {
  const name = textOf(node.attrs.language).toLowerCase();
  return ALIASES[name] ?? name;
};

// ---------------------------------------------------------------- colours

interface Hast {
  type: string;
  value?: string;
  properties?: { className?: unknown };
  children?: Hast[];
}

interface Highlighter {
  registered(name: string): boolean;
  highlight(language: string, value: string): Hast;
}

let highlighter: Highlighter | null = null;
let loading: Promise<void> | null = null;

/** The grammars weigh more than the rest of the editor: they are fetched when a page shows code. */
function loadHighlighter(): Promise<void> {
  loading ??= import("lowlight").then(
    ({ common, createLowlight }) => {
      highlighter = createLowlight(common);
    },
    () => {
      // Offline: the code stays readable without colours, and the next page tries again.
      loading = null;
    },
  );
  return loading;
}

interface Span {
  from: number;
  to: number;
  className: string;
}

// Blocks are immutable: one that did not change between two versions of the page is not parsed again.
const parsed = new WeakMap<ProseMirrorNode, Span[]>();

function spansOf(node: ProseMirrorNode): Span[] {
  if (!highlighter) return [];
  const known = parsed.get(node);
  if (known) return known;
  const spans: Span[] = [];
  const language = languageOf(node);
  if (language && highlighter.registered(language)) {
    let offset = 0;
    const walk = (nodes: Hast[], classes: string[]) => {
      for (const child of nodes) {
        if (child.children) {
          const own = Array.isArray(child.properties?.className) ? (child.properties.className as string[]) : [];
          walk(child.children, [...classes, ...own]);
        } else if (child.value) {
          const end = offset + child.value.length;
          if (classes.length > 0) spans.push({ from: offset, to: end, className: classes.join(" ") });
          offset = end;
        }
      }
    };
    walk(highlighter.highlight(language, node.textContent).children ?? [], []);
  }
  parsed.set(node, spans);
  return spans;
}

const highlightKey = new PluginKey<DecorationSet>("codeHighlight");

function decorationsOf(node: ProseMirrorNode, pos: number): Decoration[] {
  return spansOf(node).map((span) => Decoration.inline(pos + 1 + span.from, pos + 1 + span.to, { class: span.className }));
}

function decorate(doc: ProseMirrorNode, name: string): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== name) return !node.isTextblock;
    decorations.push(...decorationsOf(node, pos));
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

function hasCode(doc: ProseMirrorNode, name: string): boolean {
  let found = false;
  doc.descendants((node) => {
    if (node.type.name === name) found = true;
    return !found && !node.isTextblock;
  });
  return found;
}

/**
 * Colours the code blocks. A keystroke only recolours the blocks it touched: the others keep their
 * decorations, moved along, so a long page is not walked again as one types.
 */
function highlighting(name: string): Plugin<DecorationSet> {
  // Whether the page holds code, so that the highlighter is fetched only for pages that need it.
  let sawCode = false;
  return new Plugin<DecorationSet>({
    key: highlightKey,
    state: {
      init: (_config, state) => {
        sawCode = hasCode(state.doc, name);
        return decorate(state.doc, name);
      },
      apply: (tr, current) => {
        if (tr.getMeta(highlightKey)) return decorate(tr.doc, name);
        if (!tr.docChanged) return current;
        let set = current.map(tr.mapping, tr.doc);
        for (const [from, to] of changedRanges(tr)) {
          tr.doc.nodesBetween(from, to, (node, pos) => {
            if (!node.isTextblock) return true;
            // A block that stopped being code (turned into text, joined to the line above) loses its colours.
            set = set.remove(set.find(pos, pos + node.nodeSize));
            if (node.type.name === name) {
              sawCode = true;
              set = set.add(tr.doc, decorationsOf(node, pos));
            }
            return false;
          });
        }
        return set;
      },
    },
    props: { decorations: (state) => highlightKey.getState(state) },
    view(view) {
      let requested = false;
      const ensure = () => {
        if (highlighter || requested || !sawCode) return;
        requested = true;
        void loadHighlighter().then(() => {
          if (highlighter && !view.isDestroyed) view.dispatch(view.state.tr.setMeta(highlightKey, true));
        });
      };
      ensure();
      return { update: ensure };
    },
  });
}

// ---------------------------------------------------------------- view

function CodeBlockView({ node, editor, updateAttributes }: ReactNodeViewProps) {
  const language = languageOf(node);
  const [copied, setCopied] = useState(false);
  const editable = useEditable(editor);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_500);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = () => {
    void writeClipboard(node.textContent).then((copied) => (copied ? setCopied(true) : notify(t("La copie a été refusée par le navigateur."))));
  };

  return (
    <NodeViewWrapper className="block-code">
      <div className="block-code-bar" contentEditable={false}>
        {editable ? (
          <select value={language} aria-label={t("Langage")} onChange={(event) => updateAttributes({ language: event.target.value || null })}>
            <option value="">{t("Texte brut")}</option>
            {LANGUAGES.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
            {language && !LANGUAGES.some(([id]) => id === language) && <option value={language}>{language}</option>}
          </select>
        ) : (
          <span>{LANGUAGES.find(([id]) => id === language)?.[1] ?? (language || t("Texte brut"))}</span>
        )}
        <button type="button" onClick={copy}>
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          {copied ? t("Copié") : t("Copier")}
        </button>
      </div>
      <pre>
        <NodeViewContent<"code"> as="code" />
      </pre>
    </NodeViewWrapper>
  );
}

/** Code with a language picker, a copy button and colours. */
export const CodeBlockPlus = CodeBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer(contained(CodeBlockView));
  },
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), highlighting(this.name)];
  },
});
