import { newId, treeChannel, validMentions, type Comment, type ID } from "@app/shared";
import { and, asc, eq, inArray, not } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";
import type { Deps } from "../app";
import { comments, notifications, user as users } from "../db/schema";
import { ApiError } from "../errors";
import { canComment, canRead, canWrite, pageAccess, readersAmong, type Access } from "../permissions";
import { idParam, jsonBody, requirePage, requireUser, UNKNOWN_PERSON } from "./http";
import { EXCERPT_LENGTH, forgetComments, notifySafely } from "./notifications";

const body = z.string().trim().min(1).max(10_000);
/** Positions are those in the body once trimmed, which is how it is stored. */
const mentions = z
  .array(z.object({ userId: z.string().min(1).max(64), start: z.number().int().min(0), length: z.number().int().min(2).max(200) }))
  .max(50)
  .default([]);

/** What a notification quotes of a comment. */
const excerptOf = (text: string) => text.slice(0, EXCERPT_LENGTH);

/** Postgres refusing a row that points to one that is gone. */
const isForeignKeyViolation = (error: unknown) =>
  typeof error === "object" && error !== null && ((error as { code?: string }).code ?? (error as { cause?: { code?: string } }).cause?.code) === "23503";

function toComment(row: typeof comments.$inferSelect, authorName: string): Comment {
  return {
    id: row.id,
    pageId: row.pageId,
    threadId: row.threadId,
    authorId: row.authorId,
    authorName,
    body: row.body,
    mentions: row.mentions,
    quote: row.quote,
    createdAt: row.createdAt.toISOString(),
    editedAt: row.editedAt ? row.editedAt.toISOString() : null,
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
  };
}

export function registerCommentRoutes(app: Hono, deps: Deps): void {
  const { db, hub } = deps;

  /** A comment, for someone who may read the page it is on, with what they may do there. */
  const requireComment = async (userId: ID, commentId: ID): Promise<{ row: typeof comments.$inferSelect; access: Access }> => {
    const [row] = await db.select().from(comments).where(eq(comments.id, commentId)).limit(1);
    const found = row ? await pageAccess(db, userId, row.pageId) : null;
    if (!row || !found || !canRead(found.access)) throw new ApiError(404, "Commentaire introuvable.");
    return { row, access: found.access };
  };

  const requireCommenting = (access: Access) => {
    if (!canComment(access)) throw new ApiError(403, "Vous pouvez lire cette page, mais pas la commenter.");
  };

  /** The mentions that fit the text and name someone who may open the page. */
  const mentionsIn = async (page: { workspaceId: ID; id: ID }, text: string, sent: z.infer<typeof mentions>) => {
    const fitting = validMentions(text, sent);
    const readers = await readersAmong(db, page, fitting.map((mention) => mention.userId));
    return fitting.filter((mention) => readers.has(mention.userId));
  };

  /** Tells the readers of the page who are connected: to anyone else, even that it has discussions is not known. */
  const changed = async (row: Pick<typeof comments.$inferSelect, "workspaceId" | "pageId">) => {
    const channel = treeChannel(row.workspaceId);
    const readers = await readersAmong(db, { workspaceId: row.workspaceId, id: row.pageId }, hub.usersOn(channel));
    hub.emit(channel, "comments", { pageId: row.pageId }, readers);
  };

  app.get("/api/pages/:pageId/comments", async (c) => {
    const user = await requireUser(deps, c);
    const { page } = await requirePage(deps, c, user.id);
    const rows = await db
      .select({ comment: comments, authorName: users.name })
      .from(comments)
      .leftJoin(users, eq(users.id, comments.authorId))
      .where(eq(comments.pageId, page.id))
      .orderBy(asc(comments.createdAt));
    return c.json({ comments: rows.map((row) => toComment(row.comment, row.authorName ?? UNKNOWN_PERSON)) });
  });

  // Starts a discussion, or replies to one when `threadId` is given.
  app.post("/api/pages/:pageId/comments", async (c) => {
    const user = await requireUser(deps, c);
    const { page, access } = await requirePage(deps, c, user.id);
    requireCommenting(access);
    const input = await jsonBody(
      c,
      z.object({ body, mentions, quote: z.string().trim().max(2_000).nullable().optional(), threadId: z.uuid().optional() }),
    );
    const id = newId();
    const thread = input.threadId
      ? await db.select().from(comments).where(and(eq(comments.threadId, input.threadId), eq(comments.pageId, page.id)))
      : [];
    if (input.threadId && !thread.some((comment) => comment.id === input.threadId)) {
      throw new ApiError(404, "Cette discussion n'existe plus.");
    }
    const values = {
      id,
      workspaceId: page.workspaceId,
      pageId: page.id,
      threadId: input.threadId ?? id,
      authorId: user.id,
      body: input.body,
      mentions: await mentionsIn(page, input.body, input.mentions),
      quote: input.threadId ? null : input.quote || null,
    };
    // A discussion deleted meanwhile takes its replies with it: the database refuses one more.
    const [row] = await db
      .insert(comments)
      .values(values)
      .returning()
      .catch((error: unknown) => {
        if (input.threadId && isForeignKeyViolation(error)) throw new ApiError(404, "Cette discussion n'existe plus.");
        throw error;
      });
    await changed(row!);

    // One notification per person, for the most direct reason: named, then answered, then owner of the page.
    // The comment is saved: a notification that fails is reported, not answered with an error to send it again.
    const event = { workspaceId: page.workspaceId, pageId: page.id, actorId: user.id, commentId: id, excerpt: input.body };
    const mentioned = new Set(row!.mentions.map((mention) => mention.userId));
    const participants = new Set(thread.map((comment) => comment.authorId).filter((authorId) => !mentioned.has(authorId)));
    await notifySafely(deps, { ...event, kind: "mention" }, mentioned);
    await notifySafely(deps, { ...event, kind: "reply" }, participants);
    if (!participants.has(page.createdBy) && !mentioned.has(page.createdBy)) {
      await notifySafely(deps, { ...event, kind: "comment" }, [page.createdBy]);
    }
    return c.json({ comment: toComment(row!, user.name) });
  });

  app.post("/api/comments/:commentId/edit", async (c) => {
    const user = await requireUser(deps, c);
    const { row, access } = await requireComment(user.id, idParam(c, "commentId"));
    if (row.authorId !== user.id) throw new ApiError(403, "Seul l'auteur peut modifier ce commentaire.");
    requireCommenting(access);
    const input = await jsonBody(c, z.object({ body, mentions }));
    const kept = await mentionsIn({ workspaceId: row.workspaceId, id: row.pageId }, input.body, input.mentions);
    const [updated] = await db
      .update(comments)
      .set({ body: input.body, mentions: kept, editedAt: new Date() })
      .where(eq(comments.id, row.id))
      .returning();
    await changed(row);

    // What was sent about the comment now quotes it as it reads; people no longer named stop being
    // told they are, and people the edit adds are told (those already named were, when it was written).
    const now = new Set(kept.map((mention) => mention.userId));
    const unnamed = row.mentions.map((mention) => mention.userId).filter((userId) => !now.has(userId));
    if (unnamed.length > 0) {
      await db
        .delete(notifications)
        .where(and(eq(notifications.commentId, row.id), eq(notifications.kind, "mention"), inArray(notifications.userId, unnamed)));
    }
    const told = await db
      .update(notifications)
      .set({ excerpt: excerptOf(input.body) })
      .where(and(eq(notifications.commentId, row.id), not(eq(notifications.excerpt, excerptOf(input.body)))))
      .returning({ userId: notifications.userId });
    const already = new Set(row.mentions.map((mention) => mention.userId));
    await notifySafely(
      deps,
      { workspaceId: row.workspaceId, pageId: row.pageId, actorId: user.id, kind: "mention", commentId: row.id, excerpt: input.body },
      [...now].filter((userId) => !already.has(userId)),
    );
    const refreshed = new Set([...unnamed, ...told.map((item) => item.userId)]);
    if (refreshed.size > 0) hub.emit(treeChannel(row.workspaceId), "notifications", {}, refreshed);
    return c.json({ comment: toComment(updated!, user.name) });
  });

  // Deleting the first comment of a discussion deletes the discussion.
  app.post("/api/comments/:commentId/delete", async (c) => {
    const user = await requireUser(deps, c);
    const { row } = await requireComment(user.id, idParam(c, "commentId"));
    if (row.authorId !== user.id) throw new ApiError(403, "Seul l'auteur peut supprimer ce commentaire.");
    const gone = await db
      .delete(comments)
      .where(row.threadId === row.id ? eq(comments.threadId, row.id) : eq(comments.id, row.id))
      .returning({ id: comments.id });
    await changed(row);
    await forgetComments(deps, row.workspaceId, gone.map((comment) => comment.id));
    return c.json({ ok: true });
  });

  app.post("/api/comments/:commentId/resolve", async (c) => {
    const user = await requireUser(deps, c);
    const { row, access } = await requireComment(user.id, idParam(c, "commentId"));
    requireCommenting(access);
    // Closing a discussion is for those who edit the page, or who took part in it.
    if (!canWrite(access)) {
      const [took] = await db
        .select({ id: comments.id })
        .from(comments)
        .where(and(eq(comments.threadId, row.threadId), eq(comments.authorId, user.id)))
        .limit(1);
      if (!took) throw new ApiError(403, "Seuls ceux qui modifient la page ou qui ont pris part à la discussion peuvent la résoudre.");
    }
    const input = await jsonBody(c, z.object({ resolved: z.boolean() }));
    // The state of a discussion lives on its first comment, whichever comment was named.
    await db.update(comments).set({ resolvedAt: input.resolved ? new Date() : null }).where(eq(comments.id, row.threadId));
    await changed(row);
    return c.json({ ok: true });
  });
}
