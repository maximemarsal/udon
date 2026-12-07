import { mergeAttributes, Node, type JSONContent } from "@tiptap/core";

export const MAX_COLUMNS = 5;

/** Blocks side by side. Each column is a small page of its own. */
export const ColumnList = Node.create({
  name: "columnList",
  group: "block",
  content: `column{2,${MAX_COLUMNS}}`,
  defining: true,
  isolating: true,
  parseHTML: () => [{ tag: 'div[data-type="columns"]' }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes({ "data-type": "columns" }, HTMLAttributes), 0],
});

export const Column = Node.create({
  name: "column",
  content: "block+",
  defining: true,
  // Deleting backwards at the start of a column must not pour its text into the previous one.
  isolating: true,
  parseHTML: () => [{ tag: 'div[data-type="column"]' }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes({ "data-type": "column" }, HTMLAttributes), 0],
});

const emptyColumn: JSONContent = { type: "column", content: [{ type: "paragraph" }] };

export const columnsContent = (count: number): JSONContent => ({ type: "columnList", content: Array.from({ length: count }, () => emptyColumn) });
