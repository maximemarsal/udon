import { positionBetween, type ID, type Op, type Page } from "@app/shared";
import { listedUnder, ROOT } from "../lib/hooks";

export type Place = "before" | "after" | "inside";

/** Where a dragged page would land, and where to draw the hint that says so. */
export interface Drop {
  parentId: ID | null;
  /** The sibling it goes in front of; `null` puts it last. */
  beforeId: ID | null;
  marker: { rowId: string; place: Place; depth: number };
}

/** Whether `pageId` is `ancestorId` or sits somewhere inside it. */
export function isInside(pages: Record<ID, Page>, pageId: ID | null, ancestorId: ID): boolean {
  for (let cursor = pageId, guard = 0; cursor !== null && guard < 1_000; guard++) {
    if (cursor === ancestorId) return true;
    cursor = pages[cursor]?.parentId ?? null;
  }
  return false;
}

/** The edges of a row reorder; the middle of a page nests. A database holds rows, never pages. */
export function placeIn(target: Page, ratio: number): Place {
  if (target.kind !== "page") return ratio < 0.5 ? "before" : "after";
  return ratio < 0.25 ? "before" : ratio > 0.75 ? "after" : "inside";
}

/** What dropping `dragged` on a row means, or `null` when the tree cannot take it there. */
export function dropOn(input: {
  pages: Record<ID, Page>;
  tree: Map<string, Page[]>;
  dragged: Page;
  target: Page;
  place: Place;
  depth: number;
  isOpen: boolean;
}): Drop | null {
  const { pages, tree, dragged, target, place, depth, isOpen } = input;
  if (target.id === dragged.id) return null;
  const others = (parentId: ID | null) => (tree.get(parentId ?? ROOT) ?? []).filter((page) => page.id !== dragged.id);
  // Next to a row is among the rows around it: a page shared on its own shows at the top level,
  // whatever its parent, which the person cannot see.
  const shownParent = listedUnder(pages, target) === ROOT ? null : target.parentId;

  let drop: Drop;
  if (place === "inside") {
    drop = { parentId: target.id, beforeId: null, marker: { rowId: target.id, place, depth } };
  } else if (place === "before") {
    drop = { parentId: shownParent, beforeId: target.id, marker: { rowId: target.id, place, depth } };
  } else {
    const children = others(target.id);
    if (isOpen && children.length > 0) {
      // Just under an open page is the top of its children, as the eye reads it.
      drop = { parentId: target.id, beforeId: children[0]!.id, marker: { rowId: target.id, place, depth: depth + 1 } };
    } else {
      const siblings = others(shownParent);
      const next = siblings[siblings.findIndex((page) => page.id === target.id) + 1];
      drop = { parentId: shownParent, beforeId: next?.id ?? null, marker: { rowId: target.id, place, depth } };
    }
  }
  // A page cannot contain itself.
  return isInside(pages, drop.parentId, dragged.id) ? null : drop;
}

/** The operation that puts a page at a place in the tree, or `null` when it is already there. */
export function moveOp(tree: Map<string, Page[]>, page: Page, parentId: ID | null, beforeId: ID | null): Op | null {
  const siblings = tree.get(parentId ?? ROOT) ?? [];
  const others = siblings.filter((item) => item.id !== page.id);
  const index = beforeId === null ? others.length : others.findIndex((item) => item.id === beforeId);
  if (index === -1) return null;
  if (page.parentId === parentId && siblings.findIndex((item) => item.id === page.id) === index) return null;
  return { type: "page.move", id: page.id, parentId, position: positionBetween(others[index - 1]?.position, others[index]?.position) };
}
