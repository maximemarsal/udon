import type { ID, Page } from "./types";

/**
 * A comment on a page. The first comment of a discussion is its thread: `threadId === id`.
 *
 * Names travel with what people wrote or did, so that someone who joined a minute ago,
 * or has left the workspace since, is still named.
 */
export interface Comment {
  id: ID;
  pageId: ID;
  threadId: ID;
  authorId: ID;
  authorName: string;
  body: string;
  /** People named in the body, in the order they appear. */
  mentions: CommentMention[];
  /** For a discussion started on a passage of text: the passage, as it was. */
  quote: string | null;
  createdAt: string;
  editedAt: string | null;
  /** Set on the first comment when the discussion is resolved. */
  resolvedAt: string | null;
}

/**
 * Someone named in a comment. The body stays plain text, readable anywhere as it is: the mention
 * only says which part of it, "@" included, stands for whom.
 */
export interface CommentMention {
  userId: ID;
  /** Position of the "@" in the body, and how many characters the name takes with it. */
  start: number;
  length: number;
}

/** Keeps the mentions that fit the body: inside it, on an "@", in order and without overlap. */
export function validMentions(body: string, mentions: CommentMention[]): CommentMention[] {
  const kept: CommentMention[] = [];
  let end = 0;
  for (const mention of [...mentions].sort((a, b) => a.start - b.start)) {
    if (mention.start < end || mention.length < 2 || mention.start + mention.length > body.length || body[mention.start] !== "@") continue;
    kept.push(mention);
    end = mention.start + mention.length;
  }
  return kept;
}

export type NotificationKind = "mention" | "comment" | "reply" | "reminder" | "automation";

export interface Notification {
  id: ID;
  kind: NotificationKind;
  pageId: ID;
  pageTitle: string;
  actorId: ID;
  actorName: string;
  commentId: ID | null;
  excerpt: string;
  createdAt: string;
  readAt: string | null;
}

/** What a list of pages shows of each one: enough to name it and open it. */
export type PageSummary = Pick<Page, "id" | "title" | "icon" | "kind" | "parentId" | "databaseId">;

/** Someone's ways back to pages in a workspace: their favourites, in the order added, and the pages they opened last. */
export interface Navigation {
  favorites: PageSummary[];
  recent: (PageSummary & { visitedAt: string })[];
}

export interface SearchHit {
  page: PageSummary;
  /** Passage of the body that matched, when the match is not in the title. */
  excerpt: string | null;
}

/** What a linked page says of itself, read by the server for a bookmark. */
export interface LinkPreview {
  title: string | null;
  description: string | null;
  site: string | null;
}

/** A saved state of a page body, which the page can be brought back to. */
export interface PageVersion {
  id: ID;
  pageId: ID;
  title: string;
  createdAt: string;
  /** Everyone who wrote in the page between the previous version and this one. Empty when the server no longer knows. */
  authors: { id: ID; name: string }[];
}

/** Name of the block that shows a content kept in sync wherever it is pasted. */
export const SYNCED_BLOCK = "syncedBlock";

/**
 * Where the content of a synced block lives: a fragment of its own, beside the body, in the
 * document of the page the block was created in. Whoever can read that page can read the block,
 * and nothing else has to be stored or shared.
 */
export function syncedFragment(blockId: ID): string {
  return `sync.${blockId}`;
}

/**
 * Lower-cases and strips accents one character at a time, so a position in the result is the same
 * position in the original. Search uses it on both sides: to match, and to show where it matched.
 */
export function foldText(text: string): string {
  let out = "";
  for (const char of text) {
    const lower = char.toLowerCase();
    const base = lower.normalize("NFD").replace(/\p{Diacritic}/gu, "");
    out += base.length === char.length ? base : lower.length === char.length ? lower : char;
  }
  return out;
}
