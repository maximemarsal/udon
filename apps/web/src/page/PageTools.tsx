import type { Page } from "@app/shared";
import { copyText } from "../lib/clipboard";
import { useNavigate } from "@tanstack/react-router";
import { Copy, History, Link2, MessageSquare, MoreHorizontal, Star, Trash2 } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useState } from "react";
import { CommentsPanel } from "../collab/CommentsPanel";
import { duplicatePage, useCanDuplicate } from "../collab/duplicate";
import { HistoryDialog } from "../collab/HistoryDialog";
import { plural, t } from "../i18n";
import { useComments } from "../lib/comments";
import { useCanEdit } from "../lib/hooks";
import { setFavorite, useIsFavorite } from "../lib/navigation";
import { mutate, notify } from "../lib/store";
import { closeComments, openComments, useUi } from "../lib/ui-state";
import { cx, IconButton, menuItem, panel } from "../ui";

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

/** The panel beside the page that those buttons open. */
export function PageSidePanel({ page }: { page: Page }) {
  const open = useUi((state) => state.comments.open);
  if (!open) return null;
  return (
    <>
      <div className="fixed inset-0 z-30 bg-black/30 md:hidden" aria-hidden onClick={closeComments} />
      <CommentsPanel page={page} />
    </>
  );
}
