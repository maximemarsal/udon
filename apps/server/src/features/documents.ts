import type { ID } from "@app/shared";
import { eq } from "drizzle-orm";
import type * as Y from "yjs";
import type { Db } from "../db";
import { pageDocs } from "../db/schema";
import { saveVersionIfDue } from "./history";
import { bodyText } from "./text";

/**
 * Who wrote in each page since its last version. Kept in memory only: after a restart, the next
 * version of a page names whoever has it open instead.
 */
const writers = new Map<ID, Set<ID>>();

/** Called for every change a signed-in person makes to the body of a page. */
export function noteWriter(pageId: ID, userId: ID): void {
  const known = writers.get(pageId);
  if (known) known.add(userId);
  else writers.set(pageId, new Set([userId]));
}

/** Hands over the people who wrote in a page since the last call, and starts counting again. */
export function takeWriters(pageId: ID): ID[] {
  const known = writers.get(pageId);
  writers.delete(pageId);
  return known ? [...known] : [];
}

/** The signed-in people who have a document open. */
function present(document: Y.Doc): ID[] {
  // The live document knows its connections; each carries the user the server authenticated.
  const connections = (document as Y.Doc & { getConnections?: () => { context?: { userId?: unknown } }[] }).getConnections?.() ?? [];
  const users = new Set<ID>();
  for (const connection of connections) {
    if (typeof connection.context?.userId === "string") users.add(connection.context.userId);
  }
  return [...users];
}

/**
 * Called each time the body of a page is saved. The place for what derives from it:
 * the text kept for search, the versions kept for history.
 */
export async function onDocumentStored(db: Db, saved: { pageId: ID; state: Uint8Array; document: Y.Doc }): Promise<void> {
  const text = bodyText(saved.document);
  await db.update(pageDocs).set({ text }).where(eq(pageDocs.pageId, saved.pageId));
  // Taken before anything is awaited: whoever writes from now on belongs to the next version.
  const wrote = takeWriters(saved.pageId);
  const contributors = wrote.length > 0 ? wrote : present(saved.document);
  const kept = await saveVersionIfDue(db, { pageId: saved.pageId, state: saved.state, text, contributors });
  // No version this time: their work is still waiting for one.
  if (!kept) for (const userId of wrote) noteWriter(saved.pageId, userId);
}
