import { eq } from "drizzle-orm";
import type { Hono } from "hono";
import type * as Y from "yjs";
import type { Deps } from "../app";
import { pageDocs } from "../db/schema";
import { ApiError } from "../errors";
import { canWrite } from "../permissions";
import { requirePage, requireUser } from "./http";
import { clearHiddenSynced, documentFromState, hiddenSyncedText } from "./text";

export function registerSyncedRoutes(app: Hono, deps: Deps): void {
  /**
   * What the body of a page holds without showing it: the content of synced blocks taken out of
   * the page. Asked before the page is published, since its link would hand that content out too.
   */
  app.get("/api/pages/:pageId/hidden-text", async (c) => {
    const user = await requireUser(deps, c);
    const { page } = await requirePage(deps, c, user.id);
    // What people have open is ahead of what is stored.
    let document: Y.Doc | null = deps.collab.hocuspocus.documents.get(`page.${page.id}`) ?? null;
    if (!document) {
      const [stored] = await deps.db.select({ state: pageDocs.state }).from(pageDocs).where(eq(pageDocs.pageId, page.id)).limit(1);
      document = stored ? documentFromState(new Uint8Array(stored.state)) : null;
    }
    return c.json({ passages: document ? hiddenSyncedText(document) : [] });
  });

  /** Empties that content, in front of the people who have the page open. */
  app.post("/api/pages/:pageId/hidden-text/clear", async (c) => {
    const user = await requireUser(deps, c);
    const { page, access } = await requirePage(deps, c, user.id);
    if (!canWrite(access)) throw new ApiError(403, "Vous n'avez pas le droit de modifier cette page.");
    const connection = await deps.collab.hocuspocus.openDirectConnection(`page.${page.id}`, { userId: user.id });
    let cleared = 0;
    try {
      if (!connection.document) throw new ApiError(409, "Cette page ne peut pas être modifiée pour le moment.");
      await connection.transact((document) => {
        cleared = clearHiddenSynced(document);
      });
    } finally {
      await connection.disconnect();
    }
    return c.json({ cleared });
  });
}
