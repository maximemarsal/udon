import type { Page } from "@app/shared";
import { Link, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { t } from "../i18n";
import { api, ApiError } from "../lib/api";
import { setPublicToken } from "../lib/collab-state";
import { readAsVisitor, useStore } from "../lib/store";
import { Cover } from "../page/Cover";
import { formatClass, titleSize, widthClass } from "../page/format";
import { Editor } from "../page/LazyEditor";
import { cx, Spinner } from "../ui";

/** What the server gives of a page to the holder of its public link. */
type PublicPageData = Pick<Page, "id" | "kind" | "title" | "icon" | "cover" | "format" | "updatedAt">;

/** The rest of a page record, which a public reader never receives and the page does not show. */
const hidden: Omit<Page, keyof PublicPageData> = {
  workspaceId: "",
  parentId: null,
  databaseId: null,
  access: null,
  props: {},
  position: "",
  createdAt: "",
  createdBy: "",
  updatedBy: "",
  deletedAt: null,
  seq: 0,
};

/**
 * A page read through its public link: title, icon, cover and body, read-only, with no account.
 * Only this page is public. What it embeds from the workspace (sub-pages, databases, mentions)
 * shows as unavailable; its images and files load, because the link also opens those.
 */
export function PublicPage() {
  const { token } = useParams({ strict: false }) as { token: string };
  const instanceName = useStore((state) => state.instance.name);
  const booting = useStore((state) => state.boot === "loading");
  const reader = useStore((state) => state.user);
  const [page, setPage] = useState<Page | "missing" | "error" | null>(null);
  const pageId = page !== null && typeof page === "object" ? page.id : null;
  // Someone signed in who can also open the page in their workspace is offered the way there.
  const inWorkspace = useStore((state) => state.workspace !== null && pageId !== null && pageId in state.records.pages);

  useEffect(() => {
    let cancelled = false;
    setPage(null);
    api<{ page: PublicPageData }>("GET", `/api/public/${encodeURIComponent(token)}`)
      .then((result) => {
        if (cancelled) return;
        // Before the body mounts: it opens its connection with whatever stands in for the session.
        setPublicToken(token);
        setPage({ ...hidden, ...result.page });
      })
      .catch((error) => {
        if (!cancelled) setPage(error instanceof ApiError && error.status < 500 ? "missing" : "error");
      });
    return () => {
      cancelled = true;
      setPublicToken(null);
    };
  }, [token]);

  // The page body shows who reads it; someone without an account reads as a visitor.
  useEffect(() => {
    if (!booting) readAsVisitor();
  }, [booting]);

  const title = page !== null && typeof page === "object" ? page.title || t("Sans titre") : null;
  useEffect(() => {
    if (title) document.title = title;
    return () => {
      document.title = instanceName;
    };
  }, [title, instanceName]);

  if (page === null || booting) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (page === "missing" || page === "error") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-lg font-medium">{page === "missing" ? t("Cette page n'est pas publique") : t("Serveur injoignable")}</p>
        <p className="text-muted">
          {page === "missing"
            ? t("Le lien n'existe pas, ou la personne qui l'a créé a cessé de le partager.")
            : t("Vérifiez votre connexion, puis rechargez la page.")}
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-11 flex-none items-center gap-2 px-4 text-sm">
        <span className="flex size-5 items-center justify-center rounded bg-accent text-xs font-bold text-accent-ink">{instanceName[0]}</span>
        <span className="min-w-0 flex-1 truncate font-medium">{page.title || t("Sans titre")}</span>
        <span className="rounded-md bg-hover px-2 py-1 text-xs text-muted">{t("Lecture seule")}</span>
        {inWorkspace && (
          <Link to="/p/$pageId" params={{ pageId: page.id }} className="rounded-md px-2 py-1 text-muted hover:bg-hover hover:text-ink">
            {t("Ouvrir dans l'espace")}
          </Link>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto" data-page-scroller>
        <Cover page={page} editable={false} />
        <main className={cx("mx-auto w-full pb-24", widthClass(page), formatClass(page.format), page.cover ? "pt-2" : "pt-14")}>
          {page.icon && <div className="pb-2 text-[58px] leading-none">{page.icon}</div>}
          <h1 className={cx("page-title font-bold leading-[1.2] tracking-tight", titleSize(false, page.format?.smallText), !page.title && "text-faint")}>{page.title || t("Sans titre")}</h1>
          <div className="mt-3">
            {reader && <Editor key={page.id} pageId={page.id} editable={false} />}
          </div>
        </main>
      </div>
    </div>
  );
}
