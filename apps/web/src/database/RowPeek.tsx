import type { ID } from "@app/shared";
import { useNavigate } from "@tanstack/react-router";
import { ChevronsRight, Maximize2 } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useRef } from "react";
import { t } from "../i18n";
import { useCanEdit, usePage } from "../lib/hooks";
import { formatClass, isLocked } from "../page/format";
import { Editor } from "../page/LazyEditor";
import { PageHeader } from "../page/PageHeader";
import { cx, IconButton } from "../ui";
import { RowProperties } from "./RowProperties";
import { TemplateBanner } from "./TemplateBanner";

/**
 * A row opened beside its database: its properties and its page, without leaving the view.
 * The database stays usable behind it, so another row can be opened right away.
 */
export function RowPeek({ rowId, onClose }: { rowId: ID; onClose(): void }) {
  const page = usePage(rowId);
  const canEdit = useCanEdit(page);
  const editable = canEdit && !isLocked(page);
  const navigate = useNavigate();
  const body = useRef<HTMLDivElement>(null);
  const gone = !page || page.deletedAt !== null;

  // The row was deleted, here or by someone else.
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);

  if (gone) return null;
  return (
    <Dialog.Root open modal={false} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Content
          aria-describedby={undefined}
          className="pop fixed inset-y-0 right-0 z-40 flex w-[min(620px,100vw)] flex-col border-l border-line bg-bg shadow-pop outline-none"
          // Clicking in the database behind is not a way out: it is how the next row gets opened.
          onInteractOutside={(event) => event.preventDefault()}
          // A row without a name opens ready to be named, as it does on a page of its own.
          onOpenAutoFocus={(event) => {
            const title = (event.currentTarget as HTMLElement).querySelector<HTMLElement>("[data-page-title]:not([readonly])");
            if (!title || page.title) return;
            event.preventDefault();
            title.focus();
          }}
          // Escape first belongs to the text being written (closing a menu, leaving a field).
          onEscapeKeyDown={(event) => {
            if ((event.target as HTMLElement | null)?.closest?.(".ProseMirror, input, textarea")) event.preventDefault();
          }}
        >
          <Dialog.Title className="sr-only">{page.title || t("Sans titre")}</Dialog.Title>
          <div className="flex h-11 flex-none items-center gap-1 px-3">
            <IconButton label={t("Fermer")} onClick={onClose}>
              <ChevronsRight className="size-4" />
            </IconButton>
            <button
              type="button"
              className="flex h-7 items-center gap-1.5 rounded-md px-2 text-sm text-muted hover:bg-hover hover:text-ink"
              onClick={() => void navigate({ to: "/p/$pageId", params: { pageId: page.id } })}
            >
              <Maximize2 className="size-3.5" /> {t("Ouvrir en pleine page")}
            </button>
          </div>
          <TemplateBanner page={page} />
          <div className={cx("min-h-0 flex-1 overflow-y-auto px-6 pb-24 md:px-12", formatClass(page.format))} data-page-scroller>
            <PageHeader key={page.id} page={page} editable={editable} compact onEnter={() => body.current?.querySelector<HTMLElement>(".ProseMirror")?.focus()} />
            <RowProperties page={page} />
            <div ref={body} className="mt-3">
              {/* The body lives on the server: it opens once the row itself is confirmed there. */}
              {page.seq > 0 && <Editor key={page.id} pageId={page.id} editable={editable} />}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
