import type { Page } from "@app/shared";
import { Link } from "@tanstack/react-router";
import { ChevronsRight, CloudOff } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { DatabaseView, RowProperties } from "../database/lazy";
import { TemplateBanner } from "../database/TemplateBanner";
import { t } from "../i18n";
import { useAncestors, useCanEdit, usePage } from "../lib/hooks";
import { fetchPage, mutate, useStore } from "../lib/store";
import { setSidebarOpen, useUi } from "../lib/ui-state";
import { pageRoute } from "../router";
import { PageIcon } from "../shell/Shell";
import { Avatar, Button, cx, IconButton, Spinner } from "../ui";
import { Backlinks } from "./Backlinks";
import { Cover } from "./Cover";
import { Editor } from "./LazyEditor";
import { PageHeader } from "./PageHeader";
import { PageSidePanel, PageTools } from "./PageTools";
import { ShareButton } from "./ShareButton";

export function PageScreen() {
  const { pageId } = pageRoute.useParams();
  const page = usePage(pageId);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    setMissing(false);
    if (useStore.getState().records.pages[pageId]) return;
    let cancelled = false;
    void fetchPage(pageId).then((found) => {
      if (!cancelled && !found) setMissing(true);
    });
    return () => {
      cancelled = true;
    };
    // Also when a page known a moment ago is gone, for instance a creation the server refused.
  }, [pageId, page === undefined]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    document.title = page ? page.title || t("Sans titre") : useStore.getState().instance.name;
    // Leaving the page (another screen, sign-out) must not keep its title on the tab.
    return () => {
      document.title = useStore.getState().instance.name;
    };
  }, [page?.title, page]);

  if (!page) {
    return (
      <>
        <Topbar />
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
          {missing ? (
            <>
              <p className="text-lg font-medium">{t("Page introuvable")}</p>
              <p className="text-muted">{t("Elle n'existe pas, ou vous n'y avez pas accès.")}</p>
            </>
          ) : (
            <Spinner />
          )}
        </div>
      </>
    );
  }
  return <PageView key={page.id} page={page} />;
}

function Topbar({ page }: { page?: Page }) {
  const sidebarOpen = useUi((state) => state.sidebarOpen);
  const peers = useUi((state) => state.peers);
  const online = useStore((state) => state.online);
  const unsent = useStore((state) => state.unsent);
  const ancestors = useAncestors(page);
  const trail = page ? [...ancestors, page] : [];

  return (
    <header className="flex h-11 flex-none items-center gap-1 px-3 print:hidden">
      {!sidebarOpen && (
        <IconButton label={t("Afficher la barre latérale")} onClick={() => setSidebarOpen(true)}>
          <ChevronsRight className="size-4" />
        </IconButton>
      )}
      <nav aria-label={t("Fil d'Ariane")} className="flex min-w-0 flex-1 items-center text-sm">
        {trail.map((item, index) => (
          <Fragment key={item.id}>
            {index > 0 && <span className="px-0.5 text-faint">/</span>}
            <Link
              to="/p/$pageId"
              params={{ pageId: item.id }}
              className="flex h-6 min-w-0 max-w-56 items-center gap-1.5 rounded px-1.5 hover:bg-hover"
            >
              <PageIcon page={item} className="text-sm" />
              <span className={cx("truncate", !item.title && "text-faint")}>{item.title || t("Sans titre")}</span>
            </Link>
          </Fragment>
        ))}
      </nav>
      {(!online || unsent) && (
        <span className="flex items-center gap-1.5 rounded-md bg-hover px-2 py-1 text-xs text-muted" role="status">
          <CloudOff className="size-3.5" />
          {unsent ? t("Hors ligne : vos modifications seront envoyées au retour du réseau") : t("Hors ligne, reconnexion…")}
        </span>
      )}
      {peers.length > 0 && (
        <div className="flex items-center -space-x-1.5 px-2" aria-label={t("Personnes sur cette page")}>
          {peers.slice(0, 5).map((peer) => (
            <span key={peer.id} className="rounded-full ring-2 ring-bg">
              <Avatar id={peer.id} name={peer.name} size={24} />
            </span>
          ))}
        </div>
      )}
      {page && (
        <>
          <ShareButton page={page} />
          <PageTools page={page} />
        </>
      )}
    </header>
  );
}

/** The highest of a page and its parents that is in the trash. */
function trashedAncestor(page: Page, pages: Record<string, Page>): Page | undefined {
  let trashed: Page | undefined;
  for (let cursor: Page | undefined = page, guard = 0; cursor && guard < 100; guard++) {
    if (cursor.deletedAt) trashed = cursor;
    cursor = cursor.parentId ? pages[cursor.parentId] : undefined;
  }
  return trashed;
}

function PageView({ page }: { page: Page }) {
  const canEdit = useCanEdit(page);
  // The page itself, or a parent, may be in the trash. Only that page is followed: a change anywhere
  // else in the workspace does not draw the page and its editor again.
  const trashed = useStore((state) => trashedAncestor(page, state.records.pages));
  const isDatabase = page.kind === "database";
  const bodyRef = useRef<HTMLDivElement>(null);

  return (
    <>
      <Topbar page={page} />
      <TemplateBanner page={page} />
      {trashed && (
        <div className="flex flex-none items-center justify-center gap-3 bg-danger/10 px-4 py-2 text-sm text-danger print:hidden">
          {trashed.id === page.id ? t("Cette page est dans la corbeille.") : t("Cette page se trouve dans une page mise à la corbeille.")}
          <Button variant="outline" className="h-7 border-danger/40 text-danger" onClick={() => mutate([{ type: "page.restore", id: trashed.id }])}>
            {t("Restaurer")}
          </Button>
        </div>
      )}
      <div className="flex min-h-0 flex-1 print:block">
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto" data-page-scroller>
          <Cover page={page} editable={canEdit} />
          <div className={cx("mx-auto w-full", page.cover ? "pt-2" : "pt-14", isDatabase ? "px-6 md:px-16" : "max-w-[788px] px-6 md:px-10")}>
            <PageHeader page={page} editable={canEdit} onEnter={() => bodyRef.current?.querySelector<HTMLElement>(".ProseMirror")?.focus()} />
            <Backlinks page={page} />
            {page.databaseId && <RowProperties page={page} />}
            <div ref={bodyRef} className="mt-3">
              {isDatabase ? (
                <DatabaseView database={page} />
              ) : (
                // The body lives on the server: it opens once the page itself is confirmed there.
                page.seq > 0 && <Editor key={page.id} pageId={page.id} editable={canEdit} />
              )}
            </div>
          </div>
        </div>
        <PageSidePanel page={page} />
      </div>
    </>
  );
}
