import type { Page } from "@app/shared";
import { copyText } from "../lib/clipboard";
import { useNavigate } from "@tanstack/react-router";
import { Check, ChevronRight, Copy, Download, FileCode2, FileText, History, LayoutTemplate, Link2, MessageSquare, MoreHorizontal, Printer, Star, Trash2 } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useState } from "react";
import { CommentsPanel } from "../collab/CommentsPanel";
import { duplicatePage, useCanDuplicate } from "../collab/duplicate";
import { HistoryDialog } from "../collab/HistoryDialog";
import { plural, t } from "../i18n";
import { useComments } from "../lib/comments";
import { useCanEdit } from "../lib/hooks";
import { setFavorite, useIsFavorite } from "../lib/navigation";
import { setTemplate, useIsTemplate } from "../lib/templates";
import { mutate, notify, useStore } from "../lib/store";
import { closeComments, openComments, useUi } from "../lib/ui-state";
import { cx, IconButton, menuItem, panel } from "../ui";
import { exportPage, printPage } from "./export";

/** Buttons at the right of the top bar: discussions, history, and the page menu. */
export function PageTools({ page }: { page: Page }) {
  const navigate = useNavigate();
  const canEdit = useCanEdit(page);
  const canDuplicate = useCanDuplicate(page);
  const commentsOpen = useUi((state) => state.comments.open);
  const openCount = useComments(page.id).filter((comment) => comment.threadId === comment.id && comment.resolvedAt === null).length;
  const [historyOpen, setHistoryOpen] = useState(false);
  // Only a page has a body to go back in time on; a database is made of its rows.
  const hasBody = page.kind === "page";
  const favorite = useIsFavorite(page.id);
  // A page of its own may be offered as a template by those who may change it; a row has its database's templates.
  const canOffer = useStore((state) => state.workspace?.role !== "guest") && canEdit && !page.databaseId && !page.deletedAt;

  return (
    <>
      {!page.deletedAt && (
        <IconButton
          label={favorite ? t("Retirer des favoris") : t("Ajouter aux favoris")}
          aria-pressed={favorite}
          className="size-7"
          onClick={() => setFavorite(page.id, !favorite)}
        >
          <Star className={cx("size-4", favorite && "fill-amber-400 text-amber-500")} strokeWidth={1.75} />
        </IconButton>
      )}
      <button
        type="button"
        aria-label={openCount > 0 ? plural(openCount, "Discussions ({count} ouverte)", "Discussions ({count} ouvertes)") : t("Discussions")}
        title={t("Discussions")}
        aria-pressed={commentsOpen}
        className={cx(
          "flex h-7 flex-none items-center gap-1 rounded-md px-1.5 text-sm text-muted hover:bg-hover hover:text-ink",
          commentsOpen && "bg-hover text-ink",
        )}
        onClick={() => (commentsOpen ? closeComments() : openComments())}
      >
        <MessageSquare className="size-4" strokeWidth={1.75} />
        {openCount > 0 && <span className="tabular-nums">{openCount}</span>}
      </button>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <IconButton label={t("Actions sur la page")} className="size-7">
            <MoreHorizontal className="size-4" />
          </IconButton>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="end" sideOffset={4} className={cx(panel, "w-60 p-1")}>
            <DropdownMenu.Item
              className={menuItem}
              onSelect={() => {
                copyText(`${window.location.origin}/p/${page.id}`, t("Lien copié."));
              }}
            >
              <Link2 className="size-4 text-muted" /> {t("Copier le lien")}
            </DropdownMenu.Item>
            {canDuplicate && (
              <DropdownMenu.Item className={menuItem} onSelect={() => void duplicatePage(page)}>
                <Copy className="size-4 text-muted" /> {t("Dupliquer")}
              </DropdownMenu.Item>
            )}
            {hasBody && (
              <DropdownMenu.Item className={menuItem} onSelect={() => setHistoryOpen(true)}>
                <History className="size-4 text-muted" /> {t("Historique")}
              </DropdownMenu.Item>
            )}
            {canOffer && <TemplateItem pageId={page.id} />}
            <DropdownMenu.Sub>
              <DropdownMenu.SubTrigger className={cx(menuItem, "data-[state=open]:bg-hover")}>
                <Download className="size-4 text-muted" /> <span className="flex-1">{t("Exporter")}</span>
                <ChevronRight className="size-4 text-faint" />
              </DropdownMenu.SubTrigger>
              <DropdownMenu.Portal>
                <DropdownMenu.SubContent sideOffset={4} collisionPadding={8} className={cx(panel, "w-56 p-1")}>
                  {/* A database is its rows: its views export them as CSV. */}
                  {hasBody && (
                    <>
                      <DropdownMenu.Item className={menuItem} onSelect={() => void exportPage(page, "markdown")}>
                        <FileText className="size-4 text-muted" /> {t("Markdown (.md)")}
                      </DropdownMenu.Item>
                      <DropdownMenu.Item className={menuItem} onSelect={() => void exportPage(page, "html")}>
                        <FileCode2 className="size-4 text-muted" /> {t("HTML (.html)")}
                      </DropdownMenu.Item>
                    </>
                  )}
                  <DropdownMenu.Item className={menuItem} onSelect={() => printPage(true)}>
                    <Download className="size-4 text-muted" /> {t("PDF")}
                  </DropdownMenu.Item>
                </DropdownMenu.SubContent>
              </DropdownMenu.Portal>
            </DropdownMenu.Sub>
            <DropdownMenu.Item className={menuItem} onSelect={() => printPage(false)}>
              <Printer className="size-4 text-muted" /> {t("Imprimer")}
            </DropdownMenu.Item>
            {canEdit && !page.deletedAt && (
              <>
                <DropdownMenu.Separator className="my-1 h-px bg-line" />
                <DropdownMenu.Item
                  className={menuItem}
                  onSelect={() => {
                    if (!mutate([{ type: "page.trash", id: page.id }])) return;
                    // A row goes back to its database; any other page leaves nothing to stay on.
                    void (page.databaseId ? navigate({ to: "/p/$pageId", params: { pageId: page.databaseId } }) : navigate({ to: "/" }));
                  }}
                >
                  <Trash2 className="size-4 text-muted" /> {t("Mettre à la corbeille")}
                </DropdownMenu.Item>
              </>
            )}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {hasBody && <HistoryDialog page={page} open={historyOpen} onOpenChange={setHistoryOpen} />}
    </>
  );
}

/** Offers the page as a template of the workspace, or no longer. */
function TemplateItem({ pageId }: { pageId: string }) {
  const offered = useIsTemplate(pageId);
  return (
    <DropdownMenu.Item className={menuItem} onSelect={() => void setTemplate(pageId, !offered)}>
      <LayoutTemplate className="size-4 text-muted" /> <span className="flex-1">{t("Proposer comme modèle")}</span>
      {offered && <Check className="size-4 text-accent" />}
    </DropdownMenu.Item>
  );
}

/** The panel beside the page that those buttons open. */
export function PageSidePanel({ page }: { page: Page }) {
  const open = useUi((state) => state.comments.open);
  if (!open) return null;
  return (
    <div className="contents print:hidden">
      <div className="fixed inset-0 z-30 bg-black/30 md:hidden" aria-hidden onClick={closeComments} />
      <CommentsPanel page={page} />
    </div>
  );
}
