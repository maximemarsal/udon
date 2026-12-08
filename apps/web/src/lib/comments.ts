import type { Comment, CommentMention, ID } from "@app/shared";
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { api } from "./api";
import { onServerEvent } from "./events";
import { createWatchers, sharedRead } from "./reads";
import { useStore } from "./store";

/** Discussions of the pages read in this session and followed since, as last read from the server. */
const useCommentStore = create<{ byPage: Record<ID, Comment[]> }>(() => ({ byPage: {} }));

const none: Comment[] = [];
/** The pages whose discussions are on screen right now. */
const shown = createWatchers<ID>();

const load = sharedRead(async (pageId: ID) => {
  try {
    const { comments } = await api<{ comments: Comment[] }>("GET", `/api/pages/${pageId}/comments`);
    useCommentStore.setState((state) => ({ byPage: { ...state.byPage, [pageId]: comments } }));
  } catch {
    // Offline or no longer allowed: what is on screen stays until the next successful read.
  }
});

/** What is on screen is read again; what is not is forgotten, and read when it is shown again. */
function outdated(pageId: ID): void {
  if (shown.has(pageId)) void load(pageId, true);
  else if (pageId in useCommentStore.getState().byPage) {
    useCommentStore.setState((state) => ({ byPage: Object.fromEntries(Object.entries(state.byPage).filter(([id]) => id !== pageId)) }));
  }
}

// The server only says that the discussions of a page changed.
onServerEvent("comments", (payload) => {
  if (typeof payload.pageId === "string") outdated(payload.pageId);
});

useStore.subscribe((state, previous) => {
  if (state.user?.id !== previous.user?.id) useCommentStore.setState({ byPage: {} });
  // Events sent while the connection was down are lost: catch up when it comes back.
  else if (state.online && !previous.online) {
    for (const pageId of new Set([...shown.keys(), ...Object.keys(useCommentStore.getState().byPage)])) outdated(pageId);
  }
});

/** Every comment of a page, oldest first. Reads them on first use and keeps them current. */
export function useComments(pageId: ID): Comment[] {
  const comments = useCommentStore((state) => state.byPage[pageId]);
  useEffect(() => {
    const done = shown.add(pageId);
    // Discussions already read have been followed since: coming back to a page asks nothing.
    if (!(pageId in useCommentStore.getState().byPage)) void load(pageId);
    return done;
  }, [pageId]);
  return comments ?? none;
}

/** Ids of the discussions of a page still open: only the text they are about is highlighted. */
export function useOpenThreads(pageId: ID): ReadonlySet<ID> {
  const comments = useComments(pageId);
  return useMemo(
    () => new Set(comments.filter((comment) => comment.threadId === comment.id && comment.resolvedAt === null).map((comment) => comment.id)),
    [comments],
  );
}

/** Shows the outcome of a write of ours at once; the event that follows confirms it with a read. */
function patch(pageId: ID, change: (comments: Comment[]) => Comment[]): void {
  useCommentStore.setState((state) => {
    const known = state.byPage[pageId];
    return known ? { byPage: { ...state.byPage, [pageId]: change(known) } } : state;
  });
}

async function post(pageId: ID, input: { body: string; mentions: CommentMention[]; quote?: string | null; threadId?: ID }): Promise<Comment> {
  const { comment } = await api<{ comment: Comment }>("POST", `/api/pages/${pageId}/comments`, input);
  patch(pageId, (comments) => (comments.some((item) => item.id === comment.id) ? comments : [...comments, comment]));
  return comment;
}

/**
 * Starts a discussion on a page, optionally about a passage of its text.
 * Resolves with the id of the discussion.
 */
export async function createThread(pageId: ID, body: string, quote: string | null, mentions: CommentMention[] = []): Promise<ID> {
  return (await post(pageId, { body, mentions, quote })).id;
}

export async function replyToThread(pageId: ID, threadId: ID, body: string, mentions: CommentMention[]): Promise<void> {
  await post(pageId, { body, mentions, threadId });
}

export async function editComment(comment: Comment, body: string, mentions: CommentMention[]): Promise<void> {
  const { comment: edited } = await api<{ comment: Comment }>("POST", `/api/comments/${comment.id}/edit`, { body, mentions });
  patch(comment.pageId, (comments) => comments.map((item) => (item.id === edited.id ? edited : item)));
}

/** Deletes a comment; deleting the first comment of a discussion deletes the discussion. */
export async function deleteComment(comment: Comment): Promise<void> {
  await api("POST", `/api/comments/${comment.id}/delete`, {});
  const gone = (item: Comment) => (comment.threadId === comment.id ? item.threadId === comment.id : item.id === comment.id);
  patch(comment.pageId, (comments) => comments.filter((item) => !gone(item)));
}

export async function setThreadResolved(thread: Comment, resolved: boolean): Promise<void> {
  await api("POST", `/api/comments/${thread.id}/resolve`, { resolved });
  const resolvedAt = resolved ? new Date().toISOString() : null;
  patch(thread.pageId, (comments) => comments.map((item) => (item.id === thread.threadId ? { ...item, resolvedAt } : item)));
}
