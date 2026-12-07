import { newId, treeChannel, type ID, type Notification, type NotificationKind } from "@app/shared";
import { and, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";
import type { Deps } from "../app";
import { notifications, pages, user as users } from "../db/schema";
import { ApiError } from "../errors";
import { canWrite, filterReadable, readersAmong } from "../permissions";
import { idParam, jsonBody, requirePage, requireUser, requireWorkspace, UNKNOWN_PERSON } from "./http";

const MAX_LISTED = 100;
/** Mentioning the same person on the same page again within this window does not notify twice. */
const MENTION_WINDOW_MS = 10 * 60 * 1000;

/**
 * Notifies people about something that happened on a page. The actor is never notified,
 * and neither is anyone who could not open the page.
 */
export async function notifyUsers(
  deps: Deps,
  event: { workspaceId: ID; pageId: ID; actorId: ID; kind: NotificationKind; commentId?: ID | null; excerpt?: string },
  recipients: Iterable<ID>,
): Promise<void> {
  const page = { workspaceId: event.workspaceId, id: event.pageId };
  const reached = await readersAmong(deps.db, page, [...recipients].filter((userId) => userId !== event.actorId));
  if (reached.size === 0) return;
  await deps.db.insert(notifications).values(
    [...reached].map((userId) => ({
      id: newId(),
      workspaceId: event.workspaceId,
      userId,
      actorId: event.actorId,
      kind: event.kind,
      pageId: event.pageId,
      commentId: event.commentId ?? null,
      excerpt: (event.excerpt ?? "").slice(0, 200),
    })),
  );
  deps.hub.emit(treeChannel(event.workspaceId), "notifications", {}, reached);
}

/** Withdraws what was sent about comments that no longer exist: nobody is pointed to a discussion that is gone. */
export async function forgetComments(deps: Deps, workspaceId: ID, commentIds: ID[]): Promise<void> {
  if (commentIds.length === 0) return;
  const gone = await deps.db.delete(notifications).where(inArray(notifications.commentId, commentIds)).returning({ userId: notifications.userId });
  if (gone.length > 0) deps.hub.emit(treeChannel(workspaceId), "notifications", {}, new Set(gone.map((row) => row.userId)));
}

export function registerNotificationRoutes(app: Hono, deps: Deps): void {
  const { db } = deps;

  app.get("/api/workspaces/:workspaceId/notifications", async (c) => {
    const user = await requireUser(deps, c);
    const { workspaceId } = await requireWorkspace(deps, c, user.id);
    const rows = await db
      .select({ notification: notifications, pageTitle: pages.title, actorName: users.name })
      .from(notifications)
      .innerJoin(pages, eq(pages.id, notifications.pageId))
      .leftJoin(users, eq(users.id, notifications.actorId))
      .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.userId, user.id)))
      .orderBy(desc(notifications.createdAt))
      .limit(MAX_LISTED);
    // Access may have been withdrawn since: what was said about a page goes with the page.
    const readable = new Set(await filterReadable(db, user.id, workspaceId, [...new Set(rows.map((row) => row.notification.pageId))]));
    const list: Notification[] = rows
      .filter((row) => readable.has(row.notification.pageId))
      .map(({ notification, pageTitle, actorName }) => ({
        id: notification.id,
        kind: notification.kind as NotificationKind,
        pageId: notification.pageId,
        pageTitle,
        actorId: notification.actorId,
        actorName: actorName ?? UNKNOWN_PERSON,
        commentId: notification.commentId,
        excerpt: notification.excerpt,
        createdAt: notification.createdAt.toISOString(),
        readAt: notification.readAt ? notification.readAt.toISOString() : null,
      }));
    return c.json({ notifications: list, unread: list.filter((item) => item.readAt === null).length });
  });

  app.post("/api/notifications/:notificationId/read", async (c) => {
    const user = await requireUser(deps, c);
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.id, idParam(c, "notificationId")), eq(notifications.userId, user.id), isNull(notifications.readAt)));
    return c.json({ ok: true });
  });

  app.post("/api/workspaces/:workspaceId/notifications/read-all", async (c) => {
    const user = await requireUser(deps, c);
    const { workspaceId } = await requireWorkspace(deps, c, user.id);
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.userId, user.id), isNull(notifications.readAt)));
    return c.json({ ok: true });
  });

  // The editor calls this when someone is mentioned in the body of a page.
  app.post("/api/pages/:pageId/mentions", async (c) => {
    const user = await requireUser(deps, c);
    const { page, access } = await requirePage(deps, c, user.id);
    if (!canWrite(access)) throw new ApiError(403, "Vous n'avez pas le droit de modifier cette page.");
    const input = await jsonBody(c, z.object({ userId: z.string().min(1).max(64) }));
    const [recent] = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(
          eq(notifications.pageId, page.id),
          eq(notifications.userId, input.userId),
          eq(notifications.actorId, user.id),
          eq(notifications.kind, "mention"),
          gt(notifications.createdAt, new Date(Date.now() - MENTION_WINDOW_MS)),
        ),
      )
      .limit(1);
    if (!recent) await notifyUsers(deps, { workspaceId: page.workspaceId, pageId: page.id, actorId: user.id, kind: "mention" }, [input.userId]);
    return c.json({ ok: true });
  });
}
