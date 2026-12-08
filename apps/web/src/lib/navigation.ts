import { trashedAbove, type ID, type Navigation, type Page, type PageSummary } from "@app/shared";
import { useCallback, useEffect, useState } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { t } from "../i18n";
import { api, ApiError } from "./api";
import { onServerEvent } from "./events";
import { sharedRead } from "./reads";
import { notify, useStore } from "./store";

/** Shown by the search when nothing is typed; the server keeps more. */
const RECENT_SHOWN = 8;

interface NavigationState {
  /** Ids only: titles and icons come from the pages loaded here, so a rename shows at once. */
  favorites: ID[];
  recent: ID[];
  /** The workspace these were read for; `null` until read. */
  current: ID | null;
}

const empty: NavigationState = { favorites: [], recent: [], current: null };
const useNavigationStore = create<NavigationState>(() => empty);

/** Bumped by every change made here: a read sent before it must not undo it on screen. */
let changes = 0;

const ids = (pages: PageSummary[]) => pages.map((page) => page.id);

const load = sharedRead(async (workspaceId: ID) => {
  const before = changes;
  try {
    const result = await api<Navigation>("GET", `/api/workspaces/${workspaceId}/navigation`);
    if (useStore.getState().workspace?.id !== workspaceId || changes !== before) return;
    useNavigationStore.setState({ favorites: ids(result.favorites), recent: ids(result.recent), current: workspaceId });
  } catch {
    // What was known stays on screen.
  }
});

function reload(): void {
  const workspaceId = useStore.getState().workspace?.id;
  if (workspaceId) void load(workspaceId, true);
}

// Favourites changed in another tab or on another device.
onServerEvent("navigation", reload);

useStore.subscribe((state, previous) => {
  if (state.user?.id !== previous.user?.id || state.workspace?.id !== previous.workspace?.id) {
    useNavigationStore.setState(empty);
    if (state.workspace) void load(state.workspace.id);
  } else if (state.online && !previous.online) reload();
});

// Recent pages used to be kept in this browser only.
try {
  localStorage.removeItem("search.recent");
} catch {
  // Nothing was kept.
}

/** Those of `ids` that are loaded here and not in the trash, nor inside a page that is. */
function livePages(pages: Record<ID, Page | undefined>, list: ID[]): Page[] {
  const found: Page[] = [];
  for (const id of list) {
    const page = pages[id];
    if (page && !page.deletedAt && !trashedAbove(pages, id)) found.push(page);
  }
  return found;
}

/** Starts reading the favourites and the recent pages of the workspace, if not done yet. */
function useLoaded(): void {
  const workspaceId = useStore((state) => state.workspace?.id);
  useEffect(() => {
    if (workspaceId && useNavigationStore.getState().current !== workspaceId) void load(workspaceId);
  }, [workspaceId]);
}

/** The person's favourite pages, in the order they were added. */
export function useFavorites(): Page[] {
  useLoaded();
  const list = useNavigationStore((state) => state.favorites);
  return useStore(useShallow((state) => livePages(state.records.pages, list)));
}

export function useIsFavorite(pageId: ID): boolean {
  useLoaded();
  return useNavigationStore((state) => state.favorites.includes(pageId));
}

/** The pages the person opened last, most recent first, read again from the server. */
export function useRecentPages(active: boolean): Page[] {
  const workspaceId = useStore((state) => state.workspace?.id);
  useEffect(() => {
    // Read again each time the search opens: other devices count too.
    if (active && workspaceId) void load(workspaceId, true);
  }, [active, workspaceId]);
  const list = useNavigationStore((state) => state.recent);
  return useStore(useShallow((state) => (active ? livePages(state.records.pages, list).slice(0, RECENT_SHOWN) : [])));
}

export function setFavorite(pageId: ID, favorite: boolean): void {
  const workspaceId = useStore.getState().workspace?.id;
  if (!workspaceId) return;
  changes++;
  useNavigationStore.setState((state) => ({
    favorites: favorite ? [...state.favorites.filter((id) => id !== pageId), pageId] : state.favorites.filter((id) => id !== pageId),
  }));
  api(favorite ? "PUT" : "DELETE", `/api/workspaces/${workspaceId}/favorites/${pageId}`)
    .catch((error: unknown) => notify(error instanceof ApiError ? error.message : t("Les favoris n'ont pas pu être enregistrés.")))
    .finally(() => {
      changes++;
      void load(workspaceId, true);
    });
}

/** Remembers that a page was opened, on every device of the person. Never throws. */
export function trackVisit(pageId: ID): void {
  const workspaceId = useStore.getState().workspace?.id;
  if (!workspaceId) return;
  changes++;
  useNavigationStore.setState((state) => ({ recent: [pageId, ...state.recent.filter((id) => id !== pageId)] }));
  void api("POST", `/api/workspaces/${workspaceId}/visits/${pageId}`).catch(() => {});
}

/**
 * The pages that link to this one, read when it opens and again on `refresh`. A body is indexed
 * when it is saved: a link just typed elsewhere shows a few seconds later.
 */
export function useBacklinks(pageId: ID): { pages: PageSummary[] | null; refresh(): void } {
  const [state, setState] = useState<{ pageId: ID; pages: PageSummary[] } | null>(null);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    api<{ pages: PageSummary[] }>("GET", `/api/pages/${pageId}/backlinks`, undefined, {}, request.signal)
      .then((result) => !request.signal.aborted && setState({ pageId, pages: result.pages }))
      .catch(() => {
        // None shown rather than an error under a title.
      });
    return () => request.abort();
  }, [pageId, asked]);
  const refresh = useCallback(() => setAsked((count) => count + 1), []);
  return { pages: state?.pageId === pageId ? state.pages : null, refresh };
}
