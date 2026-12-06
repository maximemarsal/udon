import { byPosition, propertiesOf, viewsOf, type ID, type Page, type Property, type View } from "@app/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { ensureDatabase, useStore, type LoadStatus } from "./store";

export function usePage(pageId: ID | null | undefined): Page | undefined {
  return useStore((state) => (pageId ? state.records.pages[pageId] : undefined));
}

export const ROOT = "root";

/** Pages of the sidebar tree grouped by parent. Database rows and trashed pages are left out. */
export function useTree(): Map<string, Page[]> {
  const pages = useStore((state) => state.records.pages);
  return useMemo(() => {
    const tree = new Map<string, Page[]>();
    for (const page of Object.values(pages)) {
      if (page.databaseId || page.deletedAt) continue;
      const key = page.parentId ?? ROOT;
      const list = tree.get(key);
      if (list) list.push(page);
      else tree.set(key, [page]);
    }
    for (const list of tree.values()) list.sort(byPosition);
    return tree;
  }, [pages]);
}

export interface LoadedDatabase {
  status: LoadStatus;
  properties: Property[];
  propertiesById: Record<ID, Property>;
  views: View[];
  rows: Page[];
}

/** Loads a database on first use and returns its live content. */
export function useDatabase(databaseId: ID | null | undefined): LoadedDatabase {
  const status = useStore((state) => (databaseId ? state.databases[databaseId] : undefined));
  const records = useStore((state) => state.records);
  // A database created a moment ago exists here before it exists on the server.
  const unconfirmed = useStore((state) => (databaseId ? state.records.pages[databaseId]?.seq === 0 : false));
  useEffect(() => {
    if (databaseId && !unconfirmed) ensureDatabase(databaseId);
  }, [databaseId, unconfirmed]);
  return useMemo(() => {
    if (!databaseId) return { status: "loading", properties: [], propertiesById: {}, views: [], rows: [] };
    const properties = propertiesOf(records, databaseId);
    return {
      status: status ?? "loading",
      properties,
      propertiesById: Object.fromEntries(properties.map((property) => [property.id, property])),
      views: viewsOf(records, databaseId),
      rows: Object.values(records.pages).filter((page) => page.databaseId === databaseId),
    };
  }, [databaseId, status, records]);
}

/** Chain of parents of a page, outermost first. */
export function useAncestors(page: Page | undefined): Page[] {
  const pages = useStore((state) => state.records.pages);
  return useMemo(() => {
    const chain: Page[] = [];
    let cursor = page?.parentId ? pages[page.parentId] : undefined;
    for (let guard = 0; cursor && guard < 100; guard++) {
      chain.unshift(cursor);
      cursor = cursor.parentId ? pages[cursor.parentId] : undefined;
    }
    return chain;
  }, [page, pages]);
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
