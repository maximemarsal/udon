import type { Page, PageFont, PageFormatPatch } from "@app/shared";
import { copyText } from "../lib/clipboard";
import { useNavigate } from "@tanstack/react-router";
import { Check, ChevronRight, Copy, Download, FileCode2, FileText, History, LayoutTemplate, Link2, Lock, MessageSquare, MoreHorizontal, MoveHorizontal, Printer, Star, Trash2, Type } from "lucide-react";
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
import { cx, IconButton, menuItem, menuLabel, panel } from "../ui";
import { exportPage, printPage } from "./export";
import { isLocked, setFormat } from "./format";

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
  const canFormat = canEdit && !page.deletedAt;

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
            {canFormat && hasBody && <FormatItems page={page} />}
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
            {canFormat && (
              <SettingItem
                icon={<Lock className="size-4 text-muted" />}
                label={page.kind === "database" ? t("Verrouiller la base") : t("Verrouiller la page")}
                checked={isLocked(page)}
                onChange={(locked) => setFormat(page, { locked })}
              />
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

const fonts: { font: PageFont; label: string; className: string }[] = [
  { font: "default", label: t("Par défaut"), className: "font-sans" },
  { font: "serif", label: t("Serif"), className: "page-font-serif" },
  { font: "mono", label: t("Mono"), className: "page-font-mono" },
];

/** The look of a page: its font, the size of its text and the width of its column. The menu stays open to compare. */
function FormatItems({ page }: { page: Page }) {
  const current = page.format?.font ?? "default";
  const change = (patch: PageFormatPatch) => (event: Event) => {
    event.preventDefault();
    setFormat(page, patch);
  };
  return (
    <>
      <div className={menuLabel}>{t("Police")}</div>
      <div className="flex gap-1 px-1 pb-1">
        {fonts.map(({ font, label, className }) => (
          <DropdownMenu.Item
            key={font}
            aria-checked={current === font}
            role="menuitemradio"
            className={cx(
              "flex h-14 flex-1 cursor-default flex-col items-center justify-center rounded-md text-xs outline-none data-[highlighted]:bg-hover",
              current === font ? "text-accent" : "text-muted",
            )}
            onSelect={change({ font })}
          >
            <span className={cx("text-xl leading-tight", className)}>Aa</span>
            {label}
          </DropdownMenu.Item>
        ))}
      </div>
      <SettingItem icon={<Type className="size-4 text-muted" />} label={t("Petit texte")} checked={page.format?.smallText === true} onChange={(smallText) => setFormat(page, { smallText })} />
      <SettingItem icon={<MoveHorizontal className="size-4 text-muted" />} label={t("Pleine largeur")} checked={page.format?.fullWidth === true} onChange={(fullWidth) => setFormat(page, { fullWidth })} />
      <DropdownMenu.Separator className="my-1 h-px bg-line" />
    </>
  );
}

/** A setting turned on or off from the menu, which stays open so the change can be seen. */
function SettingItem({ icon, label, checked, onChange }: { icon: React.ReactNode; label: string; checked: boolean; onChange(checked: boolean): void }) {
  return (
    <DropdownMenu.CheckboxItem
      className={menuItem}
      checked={checked}
      onSelect={(event) => event.preventDefault()}
      onCheckedChange={onChange}
    >
      {icon} <span className="flex-1">{label}</span>
      <span aria-hidden className={cx("relative h-[16px] w-7 flex-none rounded-full transition-colors", checked ? "bg-accent" : "bg-line-strong")}>
        <span className={cx("absolute top-0.5 size-3 rounded-full bg-white shadow transition-[left]", checked ? "left-3.5" : "left-0.5")} />
      </span>
    </DropdownMenu.CheckboxItem>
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
