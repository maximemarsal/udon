import * as Y from "yjs";
import type { Block } from "./markdown";

/** The fragment of a page document that holds its body, as the editor's collaboration names it. */
export const BODY_FRAGMENT = "default";

/**
 * Writes blocks into a fragment the way the editor's collaboration does (y-prosemirror): an element
 * per block, named after it, with its attributes; the texts side by side in one text, each with its
 * marks as formatting. The editor reads it back as the same blocks.
 */
function write(blocks: Block[], into: Y.XmlFragment | Y.XmlElement): void {
  const nodes: (Y.XmlElement | Y.XmlText)[] = [];
  let pending: Block[] = [];
  const flush = () => {
    if (pending.length === 0) return;
    const text = new Y.XmlText();
    text.applyDelta(
      pending.map((node) => ({
        insert: node.text ?? "",
        ...(node.marks?.length ? { attributes: Object.fromEntries(node.marks.map((mark) => [mark.type, mark.attrs ?? {}])) } : {}),
      })),
    );
    nodes.push(text);
    pending = [];
  };
  for (const block of blocks) {
    if (block.type === "text") {
      if (block.text) pending.push(block);
      continue;
    }
    flush();
    const element = new Y.XmlElement(block.type);
    for (const [key, value] of Object.entries(block.attrs ?? {})) {
      if (value !== null && value !== undefined) element.setAttribute(key, value as string);
    }
    if (block.content?.length) write(block.content, element);
    nodes.push(element);
  }
  flush();
  // Built apart, then put in: Yjs keeps what is written into a node until it joins the document. The
  // node is always new and empty; its length is not read, since that warns before it joins. In parts:
  // Yjs passes the nodes of one insert as arguments, and a long list has more than a call can take.
  for (let at = 0; at < nodes.length; at += INSERT_BATCH) into.insert(at, nodes.slice(at, at + INSERT_BATCH));
}

const INSERT_BATCH = 5_000;

/** A new page document whose body is `blocks`, encoded as stored. */
export function blocksToDocState(blocks: Block[]): Uint8Array {
  const document = new Y.Doc();
  // A page holds at least one block: an empty one is an empty line.
  write(blocks.length > 0 ? blocks : [{ type: "paragraph" }], document.getXmlFragment(BODY_FRAGMENT));
  return Y.encodeStateAsUpdate(document);
}
