import { SYNCED_BLOCK, syncedFragment } from "@app/shared";
import * as Y from "yjs";

/** Name of the fragment the editor writes the page body into. */
const BODY = "default";

interface Reading {
  lines: string[];
  text: string;
  /** Fragments already read: a synced block is read once, wherever else the page shows it again. */
  seen: Set<string>;
}

function collect(node: Y.XmlFragment | Y.XmlElement | Y.XmlText | Y.XmlHook, reading: Reading): void {
  if (node instanceof Y.XmlText) {
    for (const part of node.toDelta() as { insert?: unknown }[]) {
      if (typeof part.insert === "string") reading.text += part.insert;
    }
    return;
  }
  if (node instanceof Y.XmlHook) return;
  if (node instanceof Y.XmlElement && node.nodeName === SYNCED_BLOCK) return collectSynced(node, reading);
  for (const child of node.toArray()) {
    const before = reading.text;
    collect(child as Y.XmlElement | Y.XmlText, reading);
    // An element that directly holds text is a line of its own: paragraph, heading, list item…
    if (child instanceof Y.XmlElement && child.toArray().some((inner) => inner instanceof Y.XmlText) && reading.text !== before) {
      reading.lines.push(reading.text);
      reading.text = "";
    }
  }
}

/**
 * A synced block reads as its content when that content is kept in this document, at the place of
 * the block. A copy of a block of another page is left out: its text belongs to that page.
 */
function collectSynced(block: Y.XmlElement, reading: Reading): void {
  const blockId = block.getAttribute("blockId");
  const document = block.doc;
  if (typeof blockId !== "string" || !document) return;
  const name = syncedFragment(blockId);
  if (reading.seen.has(name) || !document.share.has(name)) return;
  reading.seen.add(name);
  collect(document.getXmlFragment(name), reading);
}

/** The body of a page as plain text, one line per block, synced blocks included. Formatting and embedded objects are left out. */
export function bodyText(document: Y.Doc): string {
  const reading: Reading = { lines: [], text: "", seen: new Set() };
  collect(document.getXmlFragment(BODY), reading);
  if (reading.text) reading.lines.push(reading.text);
  return reading.lines.join("\n");
}

export function documentFromState(state: Uint8Array): Y.Doc {
  const document = new Y.Doc();
  Y.applyUpdate(document, state);
  return document;
}

/** Replaces the body of `target` with a copy of the body of `source`, as one change. */
export function replaceBody(target: Y.Doc, source: Y.Doc): void {
  const from = source.getXmlFragment(BODY);
  const to = target.getXmlFragment(BODY);
  target.transact(() => {
    to.delete(0, to.length);
    to.insert(0, from.toArray().map((node) => (node as Y.XmlElement | Y.XmlText).clone()));
  });
}

/**
 * The fragments of the synced blocks whose content this document keeps, once each. A block showing
 * the content of another page has its fragment in that page, and is not counted.
 */
function keptFragments(document: Y.Doc): string[] {
  const names = new Set<string>();
  const walk = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const blockId = child.nodeName === SYNCED_BLOCK ? child.getAttribute("blockId") : undefined;
      if (typeof blockId === "string" && document.share.has(syncedFragment(blockId))) names.add(syncedFragment(blockId));
      else walk(child);
    }
  };
  walk(document.getXmlFragment(BODY));
  return [...names];
}

/**
 * A new document holding a copy of the body of `source`, without its editing history. The content
 * of the synced blocks the page keeps goes with it: the copy keeps its own, which no longer follows the original.
 */
export function copyOfBody(source: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  replaceBody(copy, source);
  copy.transact(() => {
    for (const name of keptFragments(source)) {
      const nodes = source.getXmlFragment(name).toArray().map((node) => (node as Y.XmlElement | Y.XmlText).clone());
      copy.getXmlFragment(name).insert(0, nodes);
    }
  });
  return copy;
}

/** Visits every element and every run of text of a body and of the synced blocks it keeps, outermost first. */
export function eachBodyNode(document: Y.Doc, visit: (node: Y.XmlElement | Y.XmlText) => void): void {
  const walk = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (child instanceof Y.XmlHook) continue;
      visit(child);
      if (child instanceof Y.XmlElement) walk(child);
    }
  };
  const kept = keptFragments(document);
  walk(document.getXmlFragment(BODY));
  for (const name of kept) walk(document.getXmlFragment(name));
}
