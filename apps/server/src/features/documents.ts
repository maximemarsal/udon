import type { ID } from "@app/shared";
import { eq } from "drizzle-orm";
import type * as Y from "yjs";
import type { Db } from "../db";
import { pageDocs } from "../db/schema";
import { saveVersion } from "./history";
import { syncBodyReminders } from "./reminder-sync";
import { bodyIndex } from "./text";

/**
 * Who wrote in each page, in two parts: since the last save, and in what is stored but in no
 * version yet. A version keeps the stored state, so it names the second. Kept in memory only:
 * after a restart, a version names whoever may write in the page at that moment instead.
 */
const unsaved = new Map<ID, Set<ID>>();
const unversioned = new Map<ID, Set<ID>>();

const take = (map: Map<ID, Set<ID>>, pageId: ID): Set<ID> => {
  const found = map.get(pageId) ?? new Set<ID>();
  map.delete(pageId);
  return found;
};

/** Called for every change a signed-in person makes to the body of a page. */
export function noteWriter(pageId: ID, userId: ID): void {
  const known = unsaved.get(pageId);
  if (known) known.add(userId);
  else unsaved.set(pageId, new Set([userId]));
}

/**
 * Who wrote since the last save. Taken by the save before anything is awaited: whoever writes from
 * then on belongs to the next one.
 */
export function takeUnsaved(pageId: ID): Set<ID> {
  return take(unsaved, pageId);
}

/** Everyone who wrote since the last version, stored or not: for a version of the page as it is now. */
export function takeAuthors(pageId: ID): ID[] {
  return [...new Set([...take(unversioned, pageId), ...take(unsaved, pageId)])];
}

/** The signed-in people who have a document open and may write in it. */
function writersPresent(document: Y.Doc): ID[] {
  // The live document knows its connections; each carries the user the server authenticated.
  const connections =
    (document as Y.Doc & { getConnections?: () => { readOnly?: boolean; context?: { userId?: unknown } }[] }).getConnections?.() ?? [];
  const users = new Set<ID>();
  for (const connection of connections) {
    if (!connection.readOnly && typeof connection.context?.userId === "string") users.add(connection.context.userId);
  }
  return [...users];
}

/**
 * Called each time the body of a page is saved. The place for what derives from it: the text kept
 * for search, the reminders of the days it mentions, and the version kept for history. `previous` is the state this save replaced, when a
 * version of it is due; `wrote` are the people whose changes this save stores.
 */
export async function onDocumentStored(
  db: Db,
  saved: { pageId: ID; document: Y.Doc; wrote: Set<ID>; previous: Uint8Array | null },
): Promise<void> {
  const { pageId } = saved;
  await db.update(pageDocs).set(bodyIndex(saved.document)).where(eq(pageDocs.pageId, pageId));
  await syncBodyReminders(db, saved);
  if (saved.previous) {
    const authors = take(unversioned, pageId);
    await saveVersion(db, {
      pageId,
      state: saved.previous,
      contributors: authors.size > 0 ? [...authors] : writersPresent(saved.document),
    });
  }
  // What this save stored is in no version yet.
  const pending = unversioned.get(pageId);
  if (pending) for (const userId of saved.wrote) pending.add(userId);
  else if (saved.wrote.size > 0) unversioned.set(pageId, new Set(saved.wrote));
}
