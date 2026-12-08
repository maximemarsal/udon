import { canWrite, foldText, isInTrash, resolveAccess, type ID, type Page } from "@app/shared";
import { CornerDownRight, Search } from "lucide-react";
import { Dialog } from "radix-ui";
import { useMemo, useState } from "react";
import { rich, t } from "../i18n";
import { useStore } from "../lib/store";
import { cx, panel } from "../ui";
import { PageIcon } from "./PageIcon";
import { isInside } from "./treeMove";

/** Enough to pick from; a name typed finds the others. */
const MAX_LISTED = 50;

/** Picks where a page goes: the top of the workspace, or inside another page. */
export function MoveDialog({ page, onMove, onClose }: { page: Page; onMove(parentId: ID | null): void; onClose(): void }) {
  const pages = useStore((state) => state.records.pages);
  const user = useStore((state) => state.user);
  const role = useStore((state) => state.workspace?.role);
  const [query, setQuery] = useState("");
  const needle = foldText(query.trim());

  // Pages hold pages; databases hold rows. A page goes where the person may add one, never inside
  // itself or anything it contains, nor in the trash.
  const matches = useMemo(() => {
    if (!user || !role) return [];
    const writable = (id: ID) => canWrite(resolveAccess((other) => pages[other], id, user.id, role));
    return Object.values(pages)
      .filter((item) => item.kind === "page" && !item.databaseId && !isInTrash(pages, item.id) && !isInside(pages, item.id, page.id))
      .filter((item) => foldText(item.title).includes(needle) && writable(item.id))
      .sort((a, b) => a.title.localeCompare(b.title));
  }, [pages, page.id, needle, user, role]);
  const destinations = matches.slice(0, MAX_LISTED);
  // Two pages may bear the same name, a page and its copy to begin with: where each one sits tells them apart.
  const whereIs = (item: Page): string => {
    const names: string[] = [];
    for (let parent = item.parentId ? pages[item.parentId] : undefined, guard = 0; parent && guard < 100; guard++) {
      names.unshift(parent.title || t("Sans titre"));
      parent = parent.parentId ? pages[parent.parentId] : undefined;
    }
    return names.join(" / ");
  };
  const choice = "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-hover disabled:opacity-40 disabled:hover:bg-transparent";

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade-in fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content
          aria-describedby={undefined}
          className={cx(panel, "fixed left-1/2 top-[16vh] flex max-h-[60vh] w-[min(440px,calc(100vw-24px))] -translate-x-1/2 flex-col overflow-hidden")}
        >
          <Dialog.Title className="px-4 pt-3 text-sm text-muted">
            {rich("Déplacer {page} vers…", { page: <span className="font-medium text-ink">{page.title || t("Sans titre")}</span> })}
          </Dialog.Title>
          <div className="flex h-11 flex-none items-center gap-2 border-b border-line px-4">
            <Search className="size-4 flex-none text-faint" />
            <input
              autoFocus
              value={query}
              aria-label={t("Filtrer les pages")}
              placeholder={t("Filtrer les pages…")}
              className="h-full min-w-0 flex-1 bg-transparent placeholder:text-faint"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {needle === "" && (
              <button type="button" className={choice} disabled={page.parentId === null || role === "guest"} onClick={() => onMove(null)}>
                <CornerDownRight className="size-4 flex-none text-muted" /> {t("Racine de l'espace")}
              </button>
            )}
            {destinations.map((item) => (
              <button key={item.id} type="button" className={choice} disabled={item.id === page.parentId} onClick={() => onMove(item.id)}>
                <PageIcon page={item} className="w-4" />
                <span className={cx("min-w-0 flex-1 truncate", !item.title && "text-faint")}>{item.title || t("Sans titre")}</span>
                <span className="max-w-[50%] flex-none truncate text-xs text-faint">
                  {item.id === page.parentId ? t("emplacement actuel") : whereIs(item)}
                </span>
              </button>
            ))}
            {destinations.length === 0 && needle !== "" && <p className="px-3 py-5 text-center text-muted">{t("Aucune page ne correspond.")}</p>}
            {matches.length > MAX_LISTED && (
              <p className="px-3 py-2 text-center text-xs text-faint">{matches.length - MAX_LISTED === 1
                  ? t("Et 1 autre : tapez un nom pour la trouver.")
                  : t("Et {count} autres : tapez un nom pour les trouver.", { count: matches.length - MAX_LISTED })}</p>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
