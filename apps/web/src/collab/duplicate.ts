import type { Change, ID, Page } from "@app/shared";
import { t } from "../i18n";
import { api } from "../lib/api";
import { useCanEdit, usePage } from "../lib/hooks";
import { applyChanges, notify, useStore } from "../lib/store";
import { router } from "../router";

/**
 * Whether the person may put a copy next to this page: it takes the right to add a page there.
 * The server has the last word; this only decides whether the menu offers it.
 */
export function useCanDuplicate(page: Page): boolean {
  const canWriteParent = useCanEdit(usePage(page.parentId));
  const role = useStore((state) => state.workspace?.role);
  if (page.deletedAt || !role) return false;
  return page.parentId ? canWriteParent : role !== "guest";
}

/**
 * Copies a page with everything inside it, right after the original, and opens the copy.
 * A database row is copied in place: the person stays where they are and sees it appear.
 */
export async function duplicatePage(page: Page): Promise<void> {
  // The copy is made by the server from what it holds: a page it does not know yet has nothing to copy.
  if (page.seq === 0) return notify(t("Cette page est encore en cours d'enregistrement. Réessayez dans un instant."));
  try {
    const copy = await api<{ pageId: ID; changes: Change[] }>("POST", `/api/pages/${page.id}/duplicate`, {});
    applyChanges(copy.changes);
    if (page.databaseId) notify(t("Ligne dupliquée."));
    else void router.navigate({ to: "/p/$pageId", params: { pageId: copy.pageId } });
  } catch (error) {
    notify(error instanceof Error ? error.message : t("La duplication a échoué."));
  }
}
