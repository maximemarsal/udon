import { treeChannel, type ID, type Navigation, type PageSummary } from "@app/shared";
import { and, asc, desc, eq, isNull, ne, notInArray, sql } from "drizzle-orm";
import type { Hono } from "hono";
import type { Deps } from "../app";
import type { Db } from "../db";
import { favorites, pageDocs, pages, pageVisits } from "../db/schema";
import { ApiError } from "../errors";
import { filterReadable } from "../permissions";
import { idParam, requirePage, requireUser, requireWorkspace } from "./http";
import { documentFromState, linkedPages } from "./text";

/** More favourites than a sidebar can show usefully. */
export const MAX_FAVORITES = 100;
/** Visits kept per person and workspace; the list shows fewer, once unreadable pages are left out. */
const VISITS_KEPT = 50;
const RECENT_SHOWN = 20;
const BACKLINKS_SHOWN = 100;
/** Bodies read at a time when indexing the links of those stored before links were kept. */
const INDEX_BATCH = 20;

/** What a list of pages gives of each: enough to show it and find it in the tree. */
export const summaryColumns = {
  id: pages.id,
  title: pages.title,
  icon: pages.icon,
  kind: pages.kind,
  parentId: pages.parentId,
  databaseId: pages.databaseId,
};

/** Those of `items` the person may read and that are not in the trash, in their order. */
async function readableOnly<T extends { id: ID }>(db: Db, userId: ID, workspaceId: ID, items: T[]): Promise<T[]> {
  const readable = new Set(await filterReadable(db, userId, workspaceId, items.map((item) => item.id), { live: true }));
  return items.filter((item) => readable.has(item.id));
}

/** A page of the workspace that the person may read and that is not in the trash, or a 404. */
async function requireLivePage(deps: Deps, userId: ID, workspaceId: ID, pageId: ID): Promise<void> {
  const [page] = await deps.db.select({ id: pages.id }).from(pages).where(and(eq(pages.id, pageId), eq(pages.workspaceId, workspaceId))).limit(1);
  if (!page || (await readableOnly(deps.db, userId, workspaceId, [page])).length === 0) throw new ApiError(404, "Page introuvable.");
}

export function registerNavigationRoutes(app: Hono, deps: Deps): void {
  const { db } = deps;
  /** The other tabs and devices of the person follow. */
  const changed = (workspaceId: ID, userId: ID) => deps.hub.emit(treeChannel(workspaceId), "navigation", {}, new Set([userId]));

  // Favourites and recent pages are the person's own: nobody else sees them, and they follow them on every device.
  app.get("/api/workspaces/:workspaceId/navigation", async (c) => {
    const user = await requireUser(deps, c);
    const { workspaceId } = await requireWorkspace(deps, c, user.id);
    const mine = and(eq(favorites.userId, user.id), eq(favorites.workspaceId, workspaceId));
    const favorite = await db
      .select(summaryColumns)
      .from(favorites)
      .innerJoin(pages, eq(pages.id, favorites.pageId))
      .where(mine)
      .orderBy(asc(favorites.createdAt), asc(favorites.pageId));
    const visited = await db
      .select({ ...summaryColumns, visitedAt: pageVisits.visitedAt })
      .from(pageVisits)
      .innerJoin(pages, eq(pages.id, pageVisits.pageId))
      .where(and(eq(pageVisits.userId, user.id), eq(pageVisits.workspaceId, workspaceId)))
      .orderBy(desc(pageVisits.visitedAt))
      .limit(VISITS_KEPT);
    const recent = (await readableOnly(db, user.id, workspaceId, visited)).slice(0, RECENT_SHOWN);
    return c.json({
      favorites: (await readableOnly(db, user.id, workspaceId, favorite)) satisfies PageSummary[],
      recent: recent.map((page) => ({ ...page, visitedAt: page.visitedAt.toISOString() })),
    } satisfies Navigation);
  });

  app.put("/api/workspaces/:workspaceId/favorites/:pageId", async (c) => {
    const user = await requireUser(deps, c);
    const { workspaceId } = await requireWorkspace(deps, c, user.id);
    const pageId = idParam(c, "pageId");
    await requireLivePage(deps, user.id, workspaceId, pageId);
    await db.transaction(async (trx) => {
      // Counted and added under one lock, per person: two added at once do not both find room for one.
      await trx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`favorites:${user.id}:${workspaceId}`}, 0))`);
      const [{ count } = { count: 0 }] = await trx
        .select({ count: sql<number>`count(*)::int` })
        .from(favorites)
        .where(and(eq(favorites.userId, user.id), eq(favorites.workspaceId, workspaceId), ne(favorites.pageId, pageId)));
      if (count >= MAX_FAVORITES) throw new ApiError(409, "Vous avez déjà 100 favoris : retirez-en un d'abord.");
      await trx.insert(favorites).values({ userId: user.id, pageId, workspaceId }).onConflictDoNothing();
    });
    changed(workspaceId, user.id);
    return c.json({ ok: true });
  });

  app.delete("/api/workspaces/:workspaceId/favorites/:pageId", async (c) => {
    const user = await requireUser(deps, c);
    const { workspaceId } = await requireWorkspace(deps, c, user.id);
    await db.delete(favorites).where(and(eq(favorites.userId, user.id), eq(favorites.workspaceId, workspaceId), eq(favorites.pageId, idParam(c, "pageId"))));
    changed(workspaceId, user.id);
    return c.json({ ok: true });
  });

  // The client says when a page is opened. Only the latest visits of each person are kept.
  app.post("/api/workspaces/:workspaceId/visits/:pageId", async (c) => {
    const user = await requireUser(deps, c);
    const { workspaceId } = await requireWorkspace(deps, c, user.id);
    const pageId = idParam(c, "pageId");
    await requireLivePage(deps, user.id, workspaceId, pageId);
    const visitedAt = new Date();
    await db
      .insert(pageVisits)
      .values({ userId: user.id, pageId, workspaceId, visitedAt })
      .onConflictDoUpdate({ target: [pageVisits.userId, pageVisits.pageId], set: { visitedAt } });
    const mine = and(eq(pageVisits.userId, user.id), eq(pageVisits.workspaceId, workspaceId));
    const kept = db.select({ pageId: pageVisits.pageId }).from(pageVisits).where(mine).orderBy(desc(pageVisits.visitedAt)).limit(VISITS_KEPT);
    await db.delete(pageVisits).where(and(mine, notInArray(pageVisits.pageId, kept)));
    return c.json({ ok: true });
  });

  // The pages that link to this one, by a link block, a mention or a link in the text: those the person may read.
  app.get("/api/pages/:pageId/backlinks", async (c) => {
    const user = await requireUser(deps, c);
    const { page } = await requirePage(deps, c, user.id);
    const linking = await db
      .select(summaryColumns)
      .from(pageDocs)
      .innerJoin(pages, eq(pages.id, pageDocs.pageId))
      .where(
        and(
          sql`${pageDocs.links} @> array[${page.id}]::uuid[]`,
          eq(pages.workspaceId, page.workspaceId),
          isNull(pages.deletedAt),
          eq(pages.template, false),
          ne(pages.id, page.id),
        ),
      )
      .orderBy(desc(pages.updatedAt), asc(pages.id))
      .limit(BACKLINKS_SHOWN * 2);
    const readable = await readableOnly(db, user.id, page.workspaceId, linking);
    return c.json({ pages: readable.slice(0, BACKLINKS_SHOWN) satisfies PageSummary[] });
  });
}

/**
 * Reads the links of the bodies stored before links were kept, a few at a time, until none is left.
 * A body that cannot be read counts as linking to nothing, so that it is not read again and again.
 */
export async function indexLinks(db: Db, signal: AbortSignal): Promise<number> {
  let indexed = 0;
  while (!signal.aborted) {
    const batch = await db.select({ pageId: pageDocs.pageId, state: pageDocs.state }).from(pageDocs).where(isNull(pageDocs.links)).limit(INDEX_BATCH);
    if (batch.length === 0) break;
    for (const row of batch) {
      let links: string[] = [];
      try {
        links = linkedPages(documentFromState(new Uint8Array(row.state)));
      } catch (error) {
        console.error(`links of page ${row.pageId} unreadable`, error);
      }
      // A save since the read has set them already, from a newer body.
      await db.update(pageDocs).set({ links }).where(and(eq(pageDocs.pageId, row.pageId), isNull(pageDocs.links)));
      indexed++;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  return indexed;
}
