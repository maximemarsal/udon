import { Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import type { Marked } from "marked";

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

let markdown: Marked | null = null;
let loading: Promise<Marked> | null = null;

/**
 * The reader of Markdown, fetched with the first paste that needs it: most people never paste any.
 * Markdown lets HTML through, and the editor drops the tags it does not know with what they hold:
 * `Array<string>` would lose its `<string>`. What looks like HTML in a text is kept as text.
 */
function loadMarkdown(): Promise<Marked> {
  loading ??= import("marked").then(
    ({ Marked }) =>
      (markdown = new Marked({
        gfm: true,
        renderer: { html: ({ text, block }) => (block ? `<p>${escape(text.trim())}</p>` : escape(text)) },
      })),
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

/**
 * What only Markdown writes this way: a heading, a list, a quote, a fence of code, a table, a rule,
 * or a link. Emphasis alone does not count: the editor already turns it into marks as it is pasted.
 */
const MARKDOWN = /^ {0,3}(#{1,6} |[-*+] |\d+[.)] |> ?\S|```|~~~|\|.+\|\s*$|([-*_] ?){3,}$)|\[[^\]\n]+\]\([^)\s]+\)/m;

/**
 * The HTML of a Markdown text, as the editor reads it. Markdown has no word for a task list: its
 * checkboxes become the lists of tasks of the editor.
 */
function toHtml(markdown: Marked, text: string): string {
  const page = new DOMParser().parseFromString(markdown.parse(text, { async: false }), "text/html");
  for (const box of page.querySelectorAll<HTMLInputElement>('li input[type="checkbox"]')) {
    const item = box.closest("li")!;
    item.dataset.type = "taskItem";
    item.dataset.checked = String(box.checked);
    item.parentElement!.dataset.type = "taskList";
    box.remove();
  }
  // A list of tasks holds nothing else: a line without a box, among lines with one, is a task still to do.
  for (const item of page.querySelectorAll<HTMLElement>('[data-type="taskList"] > li:not([data-type])')) {
    item.dataset.type = "taskItem";
    item.dataset.checked = "false";
  }
  // Markdown closes the code of a fence with a line break that is not part of the code.
  for (const code of page.querySelectorAll("pre > code")) code.textContent = code.textContent.replace(/\n$/, "");
  return page.body.innerHTML;
}

/**
 * Text copied from a Markdown file, a terminal or a chat lands as the blocks it describes, not as
 * lines of signs. Only when the clipboard holds nothing richer: what is copied from a page or from
 * this editor comes with its own HTML, which says it better.
 */
export const MarkdownPaste = Extension.create({
  name: "markdownPaste",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handlePaste(view, event) {
            const data = event.clipboardData;
            if (!view.editable || !data || data.types.includes("text/html")) return false;
            // In a block of code, signs are code.
            if (view.state.selection.$from.parent.type.spec.code) return false;
            const text = data.getData("text/plain");
            if (!MARKDOWN.test(text)) return false;
            // Pasted as HTML, the text goes through everything a paste goes through, and only once.
            if (markdown) return view.pasteHTML(toHtml(markdown, text));
            // The first time, the paste lands as soon as the reader has come, a moment later; as
            // plain text if it cannot come. Either paste carries no clipboard, and is not taken again here.
            loadMarkdown().then(
              (loaded) => !view.isDestroyed && view.pasteHTML(toHtml(loaded, text)),
              () => !view.isDestroyed && view.pasteText(text),
            );
            return true;
          },
        },
      }),
    ];
  },
});
