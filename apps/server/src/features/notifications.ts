import { newId, treeChannel, type ID, type Notification, type NotificationKind } from "@app/shared";
import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, or, type SQL } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";
import type { Deps } from "../app";
import type { Db } from "../db";
import { notifications, pages, user as users } from "../db/schema";
import { ApiError } from "../errors";
import { canWrite, filterReadable, readersAmong } from "../permissions";
import { idParam, jsonBody, requirePage, requireUser, requireWorkspace, UNKNOWN_PERSON } from "./http";

const MAX_LISTED = 100;
/** How many batches the inbox reads at most to fill its list, when many notifications are about hidden pages. */
const MAX_BATCHES = 5;
/** How much of a comment a notification quotes. */
export const EXCERPT_LENGTH = 200;
/** Mentioning the same person on the same page again within this window does not notify twice. */
const MENTION_WINDOW_MS = 10 * 60 * 1000;
/** An automation telling someone the same thing about the same page again within this window, before they read it, does not. */
const AUTOMATION_WINDOW_MS = 10 * 60 * 1000;

/**
 * Notifies people about something that happened on a page. The actor is not notified, unless the
 * notification is for them, and nobody who could not open the page is.
 */
export async function notifyUsers(
  deps: Pick<Deps, "db" | "hub">,
  event: {
    workspaceId: ID;
    pageId: ID;
    actorId: ID;
    kind: NotificationKind;
    commentId?: ID | null;
    excerpt?: string;
    /** A reminder is addressed to whoever set it. */
    toActor?: boolean;
  },
  recipients: Iterable<ID>,
): Promise<void> {
  const page = { workspaceId: event.workspaceId, id: event.pageId };
  const reached = await readersAmong(deps.db, page, [...recipients].filter((userId) => event.toActor || userId !== event.actorId));
  if (reached.size > 0 && event.kind === "automation") {
    // A value switched back and forth does not fill an inbox: the same word about the same page,
    // still unread from a moment ago, is not said again.
    const said = await deps.db
      .select({ userId: notifications.userId })
      .from(notifications)
      .where(
        and(
          inArray(notifications.userId, [...reached]),
          eq(notifications.pageId, event.pageId),
          eq(notifications.kind, "automation"),
          eq(notifications.excerpt, (event.excerpt ?? "").slice(0, EXCERPT_LENGTH)),
          isNull(notifications.readAt),
          gt(notifications.createdAt, new Date(Date.now() - AUTOMATION_WINDOW_MS)),
        ),
      );
    for (const row of said) reached.delete(row.userId);
  }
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
      excerpt: (event.excerpt ?? "").slice(0, EXCERPT_LENGTH),
    })),
  );
  deps.hub.emit(treeChannel(event.workspaceId), "notifications", {}, reached);
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** A notification read this long ago is removed, and any other after a year: an inbox is not an archive. */
export const READ_NOTIFICATION_RETENTION_MS = 90 * DAY_MS;
export const NOTIFICATION_RETENTION_MS = 365 * DAY_MS;

/** Removes old notifications; returns how many. Runs with the purge of the journal. */
export async function purgeNotifications(db: Db, now = Date.now()): Promise<number> {
  const removed = await db
    .delete(notifications)
    .where(
      or(
        and(isNotNull(notifications.readAt), lt(notifications.readAt, new Date(now - READ_NOTIFICATION_RETENTION_MS))),
        lt(notifications.createdAt, new Date(now - NOTIFICATION_RETENTION_MS)),
      ),
    )
    .returning({ id: notifications.id });
  return removed.length;
}

/** `notifyUsers` after what it is about is saved: a failure is logged, the action itself stands. */
export async function notifySafely(...args: Parameters<typeof notifyUsers>): Promise<void> {
  await notifyUsers(...args).catch((error: unknown) => console.error("notification failed", error));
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
    const mine = and(eq(notifications.workspaceId, workspaceId), eq(notifications.userId, user.id));
    // Access may have been withdrawn since, or the page put in the trash: what was said about a page
    // goes with it. Pages are checked as the list is read, so hidden ones never shorten it.
    const readable = async (rows: { pageId: ID }[]) =>
      new Set(await filterReadable(db, user.id, workspaceId, [...new Set(rows.map((row) => row.pageId))], { live: true }));

    const list: Notification[] = [];
    let before: { createdAt: Date; id: ID } | null = null;
    for (let batch = 0; list.length < MAX_LISTED && batch < MAX_BATCHES; batch++) {
      const after: SQL | undefined = before
        ? or(lt(notifications.createdAt, before.createdAt), and(eq(notifications.createdAt, before.createdAt), lt(notifications.id, before.id)))
        : undefined;
      const rows: { notification: typeof notifications.$inferSelect; pageTitle: string; actorName: string | null }[] = await db
        .select({ notification: notifications, pageTitle: pages.title, actorName: users.name })
        .from(notifications)
        .innerJoin(pages, eq(pages.id, notifications.pageId))
        .leftJoin(users, eq(users.id, notifications.actorId))
        .where(and(mine, after))
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .limit(MAX_LISTED);
      const open = await readable(rows.map((row) => row.notification));
      for (const { notification, pageTitle, actorName } of rows) {
        if (!open.has(notification.pageId) || list.length >= MAX_LISTED) continue;
        list.push({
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
        });
      }
      if (rows.length < MAX_LISTED) break;
      const last: typeof notifications.$inferSelect = rows[rows.length - 1]!.notification;
      before = { createdAt: last.createdAt, id: last.id };
    }

    // The badge counts every unread notification about a page still open to the person, listed or not.
    const unreadRows = await db
      .selectDistinct({ pageId: notifications.pageId })
      .from(notifications)
      .where(and(mine, isNull(notifications.readAt)));
    const openUnread = await readable(unreadRows);
    const unread =
      openUnread.size === 0
        ? 0
        : await db.$count(notifications, and(mine, isNull(notifications.readAt), inArray(notifications.pageId, [...openUnread])));
    return c.json({ notifications: list, unread });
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
