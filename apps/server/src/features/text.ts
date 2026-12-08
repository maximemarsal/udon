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

/** A link to a page of this instance: `/p/<id>`, alone or as the path of a full address. */
const PAGE_PATH = /^(?:https?:\/\/[^/?#]+)?\/p\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function collectLinks(node: Y.XmlFragment | Y.XmlElement | Y.XmlText | Y.XmlHook, found: Set<string>, seen: Set<string>): void {
  if (node instanceof Y.XmlText) {
    for (const part of node.toDelta() as { attributes?: { link?: { href?: unknown } } }[]) {
      const href = part.attributes?.link?.href;
      const match = typeof href === "string" ? PAGE_PATH.exec(href.trim()) : null;
      if (match) found.add(match[1]!.toLowerCase());
    }
    return;
  }
  if (node instanceof Y.XmlHook) return;
  if (node instanceof Y.XmlElement) {
    const target =
      node.nodeName === "pageLink" ? node.getAttribute("pageId") : node.nodeName === "mention" && node.getAttribute("kind") === "page" ? node.getAttribute("ref") : null;
    if (typeof target === "string" && UUID.test(target)) found.add(target.toLowerCase());
    if (node.nodeName === SYNCED_BLOCK) {
      // The content of a synced block counts where it is kept, as for the text.
      const blockId = node.getAttribute("blockId");
      const name = typeof blockId === "string" ? syncedFragment(blockId) : null;
      if (name && node.doc?.share.has(name) && !seen.has(name)) {
        seen.add(name);
        collectLinks(node.doc.getXmlFragment(name), found, seen);
      }
      return;
    }
  }
  for (const child of node.toArray()) collectLinks(child as Y.XmlElement | Y.XmlText, found, seen);
}

/**
 * The pages a body links to: blocks that open a page, page mentions, and links to `/p/<id>`. They
 * are kept with the body, for the backlinks of each page.
 */
export function linkedPages(document: Y.Doc): string[] {
  const found = new Set<string>();
  collectLinks(document.getXmlFragment(BODY), found, new Set());
  return [...found].sort();
}

/** What is kept beside a body, read from it: its text for search, and the pages it links to. */
export function bodyIndex(document: Y.Doc): { text: string; links: string[] } {
  return { text: bodyText(document), links: linkedPages(document) };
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
 * The fragments of the synced blocks whose content this document keeps and its body shows, once
 * each, those shown inside another one included. A block showing the content of another page has
 * its fragment in that page, and is not counted.
 */
function keptFragments(document: Y.Doc): string[] {
  const names = new Set<string>();
  const walk = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const blockId = child.nodeName === SYNCED_BLOCK ? child.getAttribute("blockId") : undefined;
      if (typeof blockId !== "string") walk(child);
      else if (document.share.has(syncedFragment(blockId)) && !names.has(syncedFragment(blockId))) {
        names.add(syncedFragment(blockId));
        walk(document.getXmlFragment(syncedFragment(blockId)));
      }
    }
  };
  walk(document.getXmlFragment(BODY));
  return [...names];
}

/** The fragments of synced blocks this document keeps and its body does not show. */
function hiddenFragments(document: Y.Doc): string[] {
  const prefix = syncedFragment("");
  const shown = new Set(keptFragments(document));
  return [...document.share.keys()].filter((name) => name.startsWith(prefix) && !shown.has(name));
}

/**
 * Empties what `hiddenSyncedText` finds, as one change. The blocks still showing it elsewhere are
 * left empty: this is for content nobody should read any more. Returns how many blocks lost text.
 */
export function clearHiddenSynced(document: Y.Doc): number {
  let cleared = 0;
  document.transact(() => {
    for (const name of hiddenFragments(document)) {
      const fragment = document.getXmlFragment(name);
      if (fragment.length === 0) continue;
      fragment.delete(0, fragment.length);
      cleared++;
    }
  });
  return cleared;
}

/** Longest passage given of each content a page keeps without showing it. */
const PASSAGE_LENGTH = 160;

/**
 * The text a document keeps for synced blocks its body no longer shows: removed from the page, or
 * moved to another one, which goes on writing there. Nobody sees it in the page, yet whoever opens
 * the page receives it, a public link included. One passage for each such block that holds text.
 */
export function hiddenSyncedText(document: Y.Doc): string[] {
  const passages: string[] = [];
  for (const name of hiddenFragments(document)) {
    const reading: Reading = { lines: [], text: "", seen: new Set([name]) };
    collect(document.getXmlFragment(name), reading);
    if (reading.text) reading.lines.push(reading.text);
    const text = reading.lines.join(" ").replace(/\s+/g, " ").trim();
    if (text) passages.push(text.length > PASSAGE_LENGTH ? `${text.slice(0, PASSAGE_LENGTH - 1).trimEnd()}…` : text);
  }
  return passages;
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
