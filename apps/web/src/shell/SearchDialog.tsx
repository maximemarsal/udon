import { foldText, type ID, type Page, type SearchHit } from "@app/shared";
import { useNavigate } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { PageIcon } from "../collab/PageIcon";
import { t } from "../i18n";
import { api } from "../lib/api";
import { useStore } from "../lib/store";
import { cx, panel, Spinner } from "../ui";

const useSearch = create<{ open: boolean }>(() => ({ open: false }));
export const openSearch = () => useSearch.setState({ open: true });

const RECENT_KEY = "search.recent";
const MAX_RECENT = 8;
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

function readRecent(): ID[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is ID => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** Remembers that a page was opened, so an empty search can offer the way back to it. */
export function trackVisit(pageId: ID): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([pageId, ...readRecent().filter((id) => id !== pageId)].slice(0, MAX_RECENT)));
  } catch {
    // Private browsing: recent pages are simply not remembered.
  }
}

/** The "Rechercher" entry of the sidebar. The dialog itself lives at the root, so the shortcut works with the sidebar closed. */
export function SearchButton() {
  return (
    <button type="button" className="flex h-[30px] w-full items-center gap-2 rounded-md px-2 text-left text-muted hover:bg-hover" onClick={openSearch}>
      <span className="flex size-5 items-center justify-center">
        <Search className="size-4" strokeWidth={1.75} />
      </span>
      <span className="flex-1">{t("Rechercher")}</span>
      <kbd className="rounded border border-line px-1 font-sans text-[11px] text-faint">{isMac ? "⌘K" : "Ctrl K"}</kbd>
    </button>
  );
}

/** Marks the part of `text` that matches the query, whatever its case and accents. */
function Highlighted({ text, needle }: { text: string; needle: string }) {
  const index = needle ? foldText(text).indexOf(needle) : -1;
  if (index === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <mark className="rounded-sm bg-accent/20 text-inherit">{text.slice(index, index + needle.length)}</mark>
      {text.slice(index + needle.length)}
    </>
  );
}

/** Search across the workspace, opened from the sidebar or with Ctrl/Cmd+K. */
export function SearchDialog() {
  const open = useSearch((state) => state.open);
  const workspaceId = useStore((state) => state.workspace?.id);
  // Read only while the dialog is open: it is mounted all the time, and pages change all the time.
  const pages = useStore((state) => (open ? state.records.pages : null));
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ query: string; hits: SearchHit[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const needle = foldText(query.trim());

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        useSearch.setState((state) => ({ open: !state.open }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (open) return;
    setQuery("");
    setResult(null);
  }, [open]);

  // Asks the server shortly after the last keystroke; a slower, older answer never replaces a newer one.
  useEffect(() => {
    setIndex(0);
    setFailed(false);
    const text = query.trim();
    if (!open || !workspaceId || text === "") return;
    // Stopping the request, not only ignoring its answer, keeps a fast typist from queuing searches on the server.
    const request = new AbortController();
    const timer = setTimeout(() => {
      const url = `/api/workspaces/${workspaceId}/search?q=${encodeURIComponent(text)}`;
      api<{ hits: SearchHit[] }>("GET", url, undefined, {}, request.signal)
        .then(({ hits }) => !request.signal.aborted && setResult({ query: text, hits }))
        .catch(() => !request.signal.aborted && setFailed(true));
    }, 180);
    return () => {
      request.abort();
      clearTimeout(timer);
    };
  }, [query, open, workspaceId]);

  const recent = useMemo<SearchHit[]>(() => {
    if (!open) return [];
    return readRecent()
      .map((id) => pages?.[id])
      .filter((page): page is Page => page !== undefined && !page.deletedAt)
      .map((page) => ({ page, excerpt: null }));
    // Read when the dialog opens; pages renamed meanwhile are a detail.
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const searching = query.trim() !== "";
  const hits = searching ? (result?.hits ?? []) : recent;
  const waiting = searching && !failed && result?.query !== query.trim();

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const go = (hit: SearchHit | undefined) => {
    if (!hit) return;
    useSearch.setState({ open: false });
    void navigate({ to: "/p/$pageId", params: { pageId: hit.page.id } });
  };

  /** Where a result lives: its database for a row, its parent page otherwise. */
  const locationOf = (hit: SearchHit) => {
    const container = pages?.[hit.page.databaseId ?? hit.page.parentId ?? ""];
    return container ? container.title || t("Sans titre") : null;
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => useSearch.setState({ open: next })}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade-in fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content
          aria-describedby={undefined}
          className={cx(panel, "fixed left-1/2 top-[12vh] flex max-h-[70vh] w-[min(620px,calc(100vw-24px))] -translate-x-1/2 flex-col overflow-hidden")}
        >
          <Dialog.Title className="sr-only">{t("Rechercher")}</Dialog.Title>
          <div className="flex h-12 flex-none items-center gap-2.5 border-b border-line px-4">
            <Search className="size-[18px] flex-none text-faint" />
            <input
              autoFocus
              value={query}
              role="combobox"
              aria-expanded
              aria-controls="search-results"
              aria-label={t("Rechercher une page")}
              placeholder={t("Rechercher une page ou un passage…")}
              className="h-full min-w-0 flex-1 bg-transparent text-[15px] placeholder:text-faint"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "ArrowDown") setIndex((index + 1) % Math.max(1, hits.length));
                else if (event.key === "ArrowUp") setIndex((index - 1 + Math.max(1, hits.length)) % Math.max(1, hits.length));
                else if (event.key === "Enter") go(hits[index]);
                else return;
                event.preventDefault();
              }}
            />
            {waiting && <Spinner />}
          </div>
          <div ref={list} id="search-results" role="listbox" aria-label={t("Résultats")} className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {!searching && hits.length > 0 && <div className="px-2 pb-1 pt-1.5 text-xs font-medium text-faint">{t("Pages récentes")}</div>}
            {hits.map((hit, position) => {
              const location = locationOf(hit);
              return (
                <button
                  key={hit.page.id}
                  type="button"
                  role="option"
                  aria-selected={position === index}
                  className={cx("flex w-full items-start gap-2.5 rounded-md px-2 py-1.5 text-left", position === index && "bg-hover")}
                  onMouseMove={() => position !== index && setIndex(position)}
                  onClick={() => go(hit)}
                >
                  <PageIcon page={hit.page} className="mt-0.5 w-5 text-[15px]" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className={cx("truncate", !hit.page.title && "text-faint")}>
                        {hit.page.title ? <Highlighted text={hit.page.title} needle={needle} /> : t("Sans titre")}
                      </span>
                      {location && <span className="flex-none truncate text-xs text-faint">{location}</span>}
                    </span>
                    {hit.excerpt && (
                      <span className="line-clamp-2 text-[13px] text-muted">
                        <Highlighted text={hit.excerpt} needle={needle} />
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
            {hits.length === 0 && (
              <p className="px-3 py-6 text-center text-muted">
                {failed
                  ? t("La recherche est indisponible pour le moment.")
                  : !searching
                    ? t("Tapez quelques lettres pour chercher dans les titres et le contenu des pages.")
                    : waiting
                      ? t("Recherche…")
                      : t("Aucun résultat.")}
              </p>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
