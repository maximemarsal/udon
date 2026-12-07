import { mergeAttributes, Node, type JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

export const MAX_COLUMNS = 5;

/** The narrowest a column may be dragged to, in pixels. */
const MIN_WIDTH = 80;
/** How far from the middle of the gap between two columns the pointer may be to grab it. */
const GRIP = 10;

/** Blocks side by side. Each column is a small page of its own. */
export const ColumnList = Node.create({
  name: "columnList",
  group: "block",
  content: `column{2,${MAX_COLUMNS}}`,
  defining: true,
  isolating: true,
  parseHTML: () => [{ tag: 'div[data-type="columns"]' }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes({ "data-type": "columns" }, HTMLAttributes), 0],

  addProseMirrorPlugins() {
    return [columnResizing()];
  },
});

const weightOf = (node: ProseMirrorNode): number => {
  const width = node.attrs.width as unknown;
  return typeof width === "number" && Number.isFinite(width) && width > 0 ? width : 1;
};

export const Column = Node.create({
  name: "column",
  content: "block+",
  defining: true,
  // Deleting backwards at the start of a column must not pour its text into the previous one.
  isolating: true,

  addAttributes() {
    return {
      // Its share of the row, against the others: 1 each when nobody resized them.
      width: {
        default: null,
        parseHTML: (element) => {
          const width = Number.parseFloat(element.getAttribute("data-width") ?? "");
          return Number.isFinite(width) && width > 0 ? width : null;
        },
        renderHTML: (attributes) => (attributes.width ? { "data-width": String(attributes.width), style: `flex-grow: ${attributes.width}` } : {}),
      },
    };
  },

  parseHTML: () => [{ tag: 'div[data-type="column"]' }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes({ "data-type": "column" }, HTMLAttributes), 0],

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("div");
      dom.dataset.type = "column";
      dom.style.flexGrow = String(weightOf(node));
      return {
        dom,
        contentDOM: dom,
        update(next) {
          if (next.type !== node.type) return false;
          dom.style.flexGrow = String(weightOf(next));
          return true;
        },
        // Dragging the gap sets the widths on screen as the pointer moves: not a change of the page.
        ignoreMutation: (mutation) => mutation.type === "attributes" && mutation.target === dom,
      };
    };
  },
});

const emptyColumn: JSONContent = { type: "column", content: [{ type: "paragraph" }] };

export const columnsContent = (count: number): JSONContent => ({ type: "columnList", content: Array.from({ length: count }, () => emptyColumn) });

interface Gap {
  list: HTMLElement;
  /** The column on the left of the gap; the one on its right follows. */
  index: number;
}

/** The gap between two columns under the pointer, if any. */
function gapAt(view: EditorView, event: MouseEvent): Gap | null {
  const target = event.target instanceof Element ? event.target : null;
  const list = target?.closest<HTMLElement>('[data-type="columns"]');
  if (!list || !view.dom.contains(list)) return null;
  const columns = [...list.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child.dataset.type === "column");
  // Stacked on a narrow screen: there is nothing to resize.
  if (getComputedStyle(list).flexDirection !== "row") return null;
  for (let index = 0; index < columns.length - 1; index++) {
    const middle = (columns[index]!.getBoundingClientRect().right + columns[index + 1]!.getBoundingClientRect().left) / 2;
    if (Math.abs(event.clientX - middle) <= GRIP) return { list, index };
  }
  return null;
}

/**
 * Widths of columns, set by dragging the gap between two of them. The two columns share what they
 * had between them; the others keep theirs. One change is written when the button is released, so
 * that the others see the result without receiving every step of the drag.
 */
function columnResizing(): Plugin {
  // A line drawn over the gap, outside the page: the page itself only changes through the editor.
  let line: HTMLElement | null = null;
  const show = (view: EditorView, gap: Gap | null) => {
    // The editor's own element: ProseMirror does not take a class set on it for a change of the page.
    view.dom.classList.toggle("is-over-column-gap", gap !== null);
    if (!gap) return void line?.remove();
    line ??= Object.assign(document.createElement("div"), { className: "column-resize-line" });
    const columns = gap.list.children;
    const list = gap.list.getBoundingClientRect();
    const middle = (columns[gap.index]!.getBoundingClientRect().right + columns[gap.index + 1]!.getBoundingClientRect().left) / 2;
    Object.assign(line.style, { left: `${middle - 1}px`, top: `${list.top}px`, height: `${list.height}px` });
    if (!line.isConnected) document.body.append(line);
  };

  return new Plugin({
    view: () => ({ destroy: () => line?.remove() }),
    props: {
      handleDOMEvents: {
        mousemove(view, event) {
          if (event.buttons === 0) show(view, view.editable ? gapAt(view, event) : null);
          return false;
        },
        mouseleave(view) {
          if (!document.body.classList.contains("is-resizing-columns")) show(view, null);
          return false;
        },
        mousedown(view, event) {
          if (event.button !== 0 || !view.editable) return false;
          const gap = gapAt(view, event);
          if (!gap) return false;
          event.preventDefault();
          const columns = [...gap.list.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child.dataset.type === "column");
          const widths = columns.map((column) => column.getBoundingClientRect().width);
          const pair = widths[gap.index]! + widths[gap.index + 1]!;
          const startX = event.clientX;
          let left = widths[gap.index]!;
          document.body.classList.add("is-resizing-columns");

          const move = (moving: MouseEvent) => {
            left = Math.min(Math.max(widths[gap.index]! + moving.clientX - startX, MIN_WIDTH), pair - MIN_WIDTH);
            const next = widths.with(gap.index, left).with(gap.index + 1, pair - left);
            next.forEach((width, index) => (columns[index]!.style.flexGrow = String(width)));
            show(view, gap);
          };
          const release = () => {
            document.removeEventListener("mousemove", move);
            document.removeEventListener("mouseup", release);
            document.body.classList.remove("is-resizing-columns");
            if (view.isDestroyed) return void line?.remove();
            show(view, null);
            const listPos = view.posAtDOM(gap.list, 0) - 1;
            const node = view.state.doc.nodeAt(listPos);
            // Someone else changed the columns meanwhile: what is on screen is redrawn from the page.
            if (node?.type.name !== "columnList" || node.childCount !== columns.length || left === widths[gap.index]) {
              columns.forEach((column, index) => node?.maybeChild(index) && (column.style.flexGrow = String(weightOf(node.child(index)))));
              return;
            }
            // Shares of the row, around 1 each, so that a column added later takes an even part.
            const final = widths.with(gap.index, left).with(gap.index + 1, pair - left);
            const average = final.reduce((sum, width) => sum + width, 0) / final.length;
            const tr = view.state.tr;
            let pos = listPos + 1;
            node.forEach((column, _offset, index) => {
              tr.setNodeAttribute(pos, "width", Math.round((final[index]! / average) * 1000) / 1000);
              pos += column.nodeSize;
            });
            view.dispatch(tr);
          };
          document.addEventListener("mousemove", move);
          document.addEventListener("mouseup", release);
          return true;
        },
      },
    },
  });
}
