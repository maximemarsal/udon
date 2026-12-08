import { isInTrash, type Change, type ID, type Page, type PropValue } from "@app/shared";
import { t } from "../i18n";
import { api } from "../lib/api";
import { useCanEdit, usePage } from "../lib/hooks";
import { applyChanges, madePage, mutate, notify, useStore } from "../lib/store";
import { router } from "../router";

/**
 * Whether the person may put a copy next to this page: it takes the right to add a page there.
 * The server has the last word; this only decides whether the menu offers it.
 */
export function useCanDuplicate(page: Page): boolean {
  const canWriteParent = useCanEdit(usePage(page.parentId));
  const role = useStore((state) => state.workspace?.role);
  // A copy lands next to the original: nothing new goes inside a page in the trash.
  const inTrash = useStore((state) => isInTrash(state.records.pages, page.id));
  if (inTrash || !role) return false;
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
    madePage(copy.pageId);
    if (page.databaseId) notify(t("Ligne dupliquée."));
    else void router.navigate({ to: "/p/$pageId", params: { pageId: copy.pageId } });
  } catch (error) {
    notify(error instanceof Error ? error.message : t("La duplication a échoué."));
  }
}

/**
 * Makes a new row of a database from one of its templates: its values, its body and what is inside
 * it, copied by the server, then `props` on top (those a filtered view gives its new rows).
 * Returns the new row, or null when it could not be made.
 */
export async function rowFromTemplate(template: Page, props: Record<ID, PropValue> = {}): Promise<ID | null> {
  if (template.seq === 0) {
    notify(t("Ce modèle est encore en cours d'enregistrement. Réessayez dans un instant."));
    return null;
  }
  try {
    const made = await api<{ pageId: ID; changes: Change[] }>("POST", `/api/pages/${template.id}/duplicate`, { as: "row" });
    applyChanges(made.changes);
    madePage(made.pageId);
    if (Object.keys(props).length > 0) mutate([{ type: "page.setProps", id: made.pageId, props }]);
    return made.pageId;
  } catch (error) {
    notify(error instanceof Error ? error.message : t("La ligne n'a pas pu être créée depuis ce modèle."));
    return null;
  }
}
