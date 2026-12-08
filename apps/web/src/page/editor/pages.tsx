import type { ID, Page } from "@app/shared";
import { Search } from "lucide-react";
import { useEffect, useMemo, useState, type MouseEvent } from "react";
import { t } from "../../i18n";
import { usePage } from "../../lib/hooks";
import { fetchPage, useStore } from "../../lib/store";
import { router } from "../../router";
import { PageIcon } from "../../shell/Shell";
import { cx } from "../../ui";

export const titleOf = (page: Pick<Page, "title">) => page.title || t("Sans titre");

/** Accent-insensitive, case-insensitive form of a text, to search in. */
export const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/**
 * A page referred to from the text. It may not be in memory (a database row, a page seen through
 * a link): it is fetched once, and `missing` tells when it does not exist or cannot be read.
 */
export function useLinkedPage(pageId: ID | null): { page: Page | undefined; missing: boolean } {
  const page = usePage(pageId);
  const [missing, setMissing] = useState(false);
  const known = page !== undefined;
  useEffect(() => {
    setMissing(false);
    if (!pageId || known) return;
    let current = true;
    void fetchPage(pageId).then((found) => {
      if (current && !found) setMissing(true);
    });
    return () => {
      current = false;
    };
  }, [pageId, known]);
  return { page, missing };
}

/** Props of a link that opens a page inside the application, and in a new tab when asked the usual way. */
export function pageLinkProps(pageId: ID) {
  return {
    href: `/p/${pageId}`,
    onClick: (event: MouseEvent) => {
      event.stopPropagation();
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
      event.preventDefault();
      void router.navigate({ to: "/p/$pageId", params: { pageId } });
    },
  };
}

/** Pages matching what is typed, most recently changed first. */
export function searchPages(pages: Record<ID, Page>, query: string, options: { kind?: Page["kind"]; except?: ID; limit: number }): Page[] {
  const needle = plain(query.trim());
  return Object.values(pages)
    .filter((page) => !page.deletedAt && !page.template && page.id !== options.except && (!options.kind || page.kind === options.kind) && plain(titleOf(page)).includes(needle))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, options.limit);
}

/** A search field over the pages of the workspace, with the results under it. */
export function PagePicker({
  kind,
  except,
  placeholder,
  empty,
  autoFocus,
  onPick,
}: {
  kind?: Page["kind"];
  except?: ID;
  placeholder: string;
  empty: string;
  autoFocus?: boolean;
  onPick(page: Page): void;
}) {
  const pages = useStore((state) => state.records.pages);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const results = useMemo(() => searchPages(pages, query, { kind, except, limit: 8 }), [pages, query, kind, except]);
  const active = Math.min(index, results.length - 1);

  return (
    <div>
      <label className="flex h-8 items-center gap-2 rounded-md border border-line-strong bg-bg px-2.5 focus-within:border-accent">
        <Search className="size-4 flex-none text-faint" />
        <input
          autoFocus={autoFocus}
          value={query}
          placeholder={placeholder}
          aria-label={placeholder}
          className="min-w-0 flex-1 bg-transparent text-sm placeholder:text-faint"
          onChange={(event) => {
            setQuery(event.target.value);
            setIndex(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") setIndex(Math.min(active + 1, results.length - 1));
            else if (event.key === "ArrowUp") setIndex(Math.max(active - 1, 0));
            else if (event.key === "Enter" && results[active]) onPick(results[active]);
            else return;
            event.preventDefault();
          }}
        />
      </label>
      <div role="listbox" aria-label={placeholder} className="mt-1 max-h-64 overflow-y-auto">
        {results.length === 0 ? (
          <p className="px-2 py-1.5 text-sm text-muted">{empty}</p>
        ) : (
          results.map((page, position) => (
            <button
              key={page.id}
              type="button"
              role="option"
              aria-selected={position === active}
              className={cx("flex h-8 w-full items-center gap-2 rounded px-2 text-left text-sm", position === active && "bg-hover")}
              onMouseMove={() => setIndex(position)}
              onClick={() => onPick(page)}
            >
              <PageIcon page={page} />
              <span className="min-w-0 flex-1 truncate">{titleOf(page)}</span>
              {page.parentId && pages[page.parentId] && <span className="max-w-[40%] flex-none truncate text-xs text-faint">{titleOf(pages[page.parentId]!)}</span>}
            </button>
          ))
        )}
      </div>
    </div>
  );
}
