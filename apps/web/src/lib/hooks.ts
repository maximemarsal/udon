import {
  byPosition,
  canComment,
  canShare,
  canWrite,
  resolveAccess,
  type EffectiveAccess,
  type ID,
  type Page,
  type Property,
  type View,
} from "@app/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { ensureDatabase, useStore, type LoadStatus } from "./store";

export function usePage(pageId: ID | null | undefined): Page | undefined {
  return useStore((state) => (pageId ? state.records.pages[pageId] : undefined));
}

/**
 * What the person may do with this page, by the same rule as the server, applied to the pages
 * loaded here. The server has the last word; this only shapes the interface.
 */
export function useAccess(page: Page | undefined): EffectiveAccess {
  const pageId = page?.id;
  // The answer is a word: whoever asks is drawn again when it changes, not whenever a page does.
  return useStore((state) =>
    pageId && state.user && state.workspace
      ? resolveAccess((id) => state.records.pages[id], pageId, state.user.id, state.workspace.role)
      : "none",
  );
}

/** Whether the person may change this page. */
export function useCanEdit(page: Page | undefined): boolean {
  return canWrite(useAccess(page));
}

/** Whether the person may take part in the discussions of this page. */
export function useCanComment(page: Page | undefined): boolean {
  return canComment(useAccess(page));
}

/** Whether the person decides who else reaches this page. */
export function useCanShare(page: Page | undefined): boolean {
  return canShare(useAccess(page));
}

export const ROOT = "root";

const NO_PAGES: Page[] = [];

interface Outline {
  /** Pages of the sidebar tree grouped by parent, in order. */
  tree: Map<string, Page[]>;
  /** What is in the trash, most recently deleted first. */
  trashed: Page[];
}

let outlined: { pages: Record<ID, Page>; outline: Outline } | null = null;

const sameList = <T,>(known: T[] | undefined, list: T[]): known is T[] =>
  known !== undefined && known.length === list.length && known.every((page, index) => page === list[index]);

/**
 * What the sidebar shows of the pages. Database rows are left out of the tree, and a page whose
 * parent is not visible to this person (a page shared from inside a restricted area, the one page
 * a guest was invited to) is listed at the top level.
 *
 * Worked out once per state of the pages, whoever asks. A list keeps its identity as long as what
 * is in it did not change: editing a database row, or a page elsewhere in the tree, then draws
 * nothing again in the sidebar.
 */
/**
 * Where the sidebar lists a page: under its parent, at the top level, or nowhere (`null`).
 * A parent that is not loaded here is one the person cannot read, and the page was shared on its
 * own: it goes at the top. A page without settings of its own is read through its parent, so its
 * missing parent is a database row, loaded with its database only: like the row, it stays out of
 * the tree, rather than show at the top until the database is opened.
 */
export function listedUnder(pages: Record<ID, Page>, page: Page): string | null {
  if (page.deletedAt || page.databaseId) return null;
  if (page.parentId === null) return ROOT;
  if (pages[page.parentId]) return page.parentId;
  return page.access ? ROOT : null;
}

function outlineOf(pages: Record<ID, Page>): Outline {
  if (outlined?.pages === pages) return outlined.outline;
  const previous = outlined?.outline;
  const tree = new Map<string, Page[]>();
  let trashed: Page[] = [];
  for (const page of Object.values(pages)) {
    if (page.deletedAt) trashed.push(page);
    const key = listedUnder(pages, page);
    if (key === null) continue;
    const list = tree.get(key);
    if (list) list.push(page);
    else tree.set(key, [page]);
  }
  let same = previous !== undefined && previous.tree.size === tree.size;
  for (const [key, list] of tree) {
    list.sort(byPosition);
    const known = previous?.tree.get(key);
    if (sameList(known, list)) tree.set(key, known);
    else same = false;
  }
  trashed.sort((a, b) => (a.deletedAt! < b.deletedAt! ? 1 : -1));
  const knownTrash = previous?.trashed;
  if (sameList(knownTrash, trashed)) trashed = knownTrash;
  const outline = { tree: same && previous ? previous.tree : tree, trashed };
  outlined = { pages, outline };
  return outline;
}

/** The sidebar tree as it is now, for what acts on it without showing it. */
export function currentTree(): Map<string, Page[]> {
  return outlineOf(useStore.getState().records.pages).tree;
}

/** Pages of the sidebar tree grouped by parent. */
export function useTree(): Map<string, Page[]> {
  return useStore((state) => outlineOf(state.records.pages).tree);
}

/** The pages listed under a page of the sidebar tree, or at its top level for `ROOT`. */
export function useChildPages(parentId: string): Page[] {
  return useStore((state) => outlineOf(state.records.pages).tree.get(parentId) ?? NO_PAGES);
}

/** What is in the trash, among the pages loaded here. */
export function useTrashed(): Page[] {
  return useStore((state) => outlineOf(state.records.pages).trashed);
}

export interface LoadedDatabase {
  status: LoadStatus;
  properties: Property[];
  propertiesById: Record<ID, Property>;
  views: View[];
  rows: Page[];
  /** The templates new rows can be made from, in their order. */
  templates: Page[];
}

/**
 * Records grouped by database, worked out once per state of a collection whoever asks. A group
 * keeps its identity while its members do: renaming a page elsewhere, or editing another
 * database, leaves the lists of this one untouched, and nothing computed from them runs again.
 */
function byDatabase<T extends { id: ID; databaseId: ID | null }>(order?: (a: T, b: T) => number, keep?: (item: T) => boolean): (source: Record<ID, T>) => Map<ID, T[]> {
  let last: { source: Record<ID, T>; groups: Map<ID, T[]> } | null = null;
  return (source) => {
    if (last?.source === source) return last.groups;
    const groups = new Map<ID, T[]>();
    for (const item of Object.values(source)) {
      if (!item.databaseId || (keep && !keep(item))) continue;
      const list = groups.get(item.databaseId);
      if (list) list.push(item);
      else groups.set(item.databaseId, [item]);
    }
    for (const [databaseId, list] of groups) {
      if (order) list.sort(order);
      const known = last?.groups.get(databaseId);
      if (sameList(known, list)) groups.set(databaseId, known);
    }
    last = { source, groups };
    return groups;
  };
}

export const rowsByDatabase = byDatabase<Page>(undefined, (page) => !page.template);
export const templatesByDatabase = byDatabase<Page>(byPosition, (page) => page.template === true && !page.deletedAt);
export const propertiesByDatabase = byDatabase<Property>(byPosition);
const viewsByDatabase = byDatabase<View>(byPosition);

const NO_PROPERTIES: Property[] = [];
const NO_VIEWS: View[] = [];

/** The properties of a database, in order. */
export function useProperties(databaseId: ID | null | undefined): Property[] {
  return useStore((state) => (databaseId && propertiesByDatabase(state.records.properties).get(databaseId)) || NO_PROPERTIES);
}

/** Loads a database on first use and returns its live content. */
export function useDatabase(databaseId: ID | null | undefined): LoadedDatabase {
  const status = useStore((state) => (databaseId ? state.databases[databaseId] : undefined));
  const properties = useProperties(databaseId);
  const views = useStore((state) => (databaseId && viewsByDatabase(state.records.views).get(databaseId)) || NO_VIEWS);
  const rows = useStore((state) => (databaseId && rowsByDatabase(state.records.pages).get(databaseId)) || NO_PAGES);
  const templates = useStore((state) => (databaseId && templatesByDatabase(state.records.pages).get(databaseId)) || NO_PAGES);
  // A database created a moment ago exists here before it exists on the server.
  const unconfirmed = useStore((state) => (databaseId ? state.records.pages[databaseId]?.seq === 0 : false));
  // `status` goes back to unknown when a database that was refused is shared with this person.
  useEffect(() => {
    if (databaseId && !unconfirmed && status === undefined) ensureDatabase(databaseId);
  }, [databaseId, unconfirmed, status]);
  // Kept apart from the rows: filters and sorts depend on it, and a row edit must not make it new.
  const propertiesById = useMemo(() => Object.fromEntries(properties.map((property) => [property.id, property])), [properties]);
  return useMemo(
    () => ({ status: databaseId ? (status ?? "loading") : "loading", properties, propertiesById, views, rows, templates }),
    [databaseId, status, properties, propertiesById, views, rows, templates],
  );
}

/** Chain of parents of a page, outermost first. */
export function useAncestors(page: Page | undefined): Page[] {
  const parentId = page?.parentId ?? null;
  // Compared one by one: the chain is the same until one of its pages changes.
  return useStore(
    useShallow((state) => {
      const chain: Page[] = [];
      let cursor = parentId ? state.records.pages[parentId] : undefined;
      for (let guard = 0; cursor && guard < 100; guard++) {
        chain.unshift(cursor);
        cursor = cursor.parentId ? state.records.pages[cursor.parentId] : undefined;
      }
      return chain;
    }),
  );
}

export function useLocalStorage<T>(key: string, fallback: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : (JSON.parse(raw) as T);
    } catch {
      return fallback;
    }
  });
  const keyRef = useRef(key);
  keyRef.current = key;
  return [
    value,
    (next: T) => {
      setValue(next);
      try {
        localStorage.setItem(keyRef.current, JSON.stringify(next));
      } catch {
        // Private browsing: the preference simply does not persist.
      }
    },
  ];
}
