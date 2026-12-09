import type { Op } from "./ops";
import type { AccessLevel, ID, Page, PageAccess, Records, Role } from "./types";

export type EffectiveAccess = AccessLevel | "admin";

const RANK: Record<EffectiveAccess, number> = { none: 0, read: 1, comment: 2, write: 3, full: 4, admin: 5 };

/** Whether `access` gives at least what `level` gives. */
export const covers = (access: EffectiveAccess, level: EffectiveAccess): boolean => RANK[access] >= RANK[level];

export const canRead = (access: EffectiveAccess): boolean => RANK[access] >= RANK.read;
export const canComment = (access: EffectiveAccess): boolean => RANK[access] >= RANK.comment;
export const canWrite = (access: EffectiveAccess): boolean => RANK[access] >= RANK.write;
/** Whether the person decides who else reaches the page: sharing settings and public link. */
export const canShare = (access: EffectiveAccess): boolean => RANK[access] >= RANK.full;

/**
 * What joining an open teamspace gives: writing in it. Where every member already has full access
 * (a teamspace that gives members no level of its own), joining keeps it.
 */
export function joinLevel(access: PageAccess | null | undefined): AccessLevel {
  return !access?.members || access.members === "full" ? "full" : "write";
}

/**
 * Whether new settings of a teamspace only add or take out the name of `userId`: joining an open
 * teamspace, at the level joining gives, or leaving one. Each is the person's own business, which
 * needs no right to decide who else sees it. Nobody leaves an exclusion (a "none" entry): that would
 * open the teamspace to them.
 */
export function ownMembership(previous: PageAccess | null | undefined, next: PageAccess | null | undefined, userId: ID): "join" | "leave" | null {
  if (!previous || !next) return null;
  const others = (access: PageAccess) => {
    const grants = Object.entries(access.grants)
      .filter(([id]) => id !== userId)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return JSON.stringify([access.restricted, access.members ?? null, access.publicToken ?? null, grants]);
  };
  if (others(previous) !== others(next)) return null;
  const was = previous.grants[userId];
  const is = next.grants[userId];
  if (was !== undefined && was !== "none" && is === undefined) return "leave";
  if (was === undefined && !previous.restricted && is === joinLevel(previous)) return "join";
  return null;
}

/**
 * What a person may do with a page. The same function decides on the server and shapes the interface.
 *
 * - Owners and administrators always have every right, so no page can be locked away from everyone.
 * - Otherwise the closest page on the way up that names the person decides (a row counts as inside
 *   its database). A page marked restricted stops the search: without an entry, there is no access.
 *   For a member, a page that gives members a level decides too.
 * - With nothing on the way up, members have full access and guests none.
 * - A guest never decides who else reaches a page: full access given to a guest is editing.
 *
 * `lookup` returns the pages the caller knows; an unknown ancestor ends the walk.
 */
export function resolveAccess(
  lookup: (id: ID) => Pick<Page, "parentId" | "access"> | undefined,
  pageId: ID,
  userId: ID,
  role: Role,
): EffectiveAccess {
  if (role === "owner" || role === "admin") return "admin";
  let cursor: ID | null = pageId;
  for (let guard = 0; cursor !== null && guard < 1_000; guard++) {
    const page = lookup(cursor);
    if (!page) break;
    const granted: AccessLevel | undefined = page.access?.grants[userId];
    if (granted !== undefined) return role === "guest" && granted === "full" ? "write" : granted;
    if (page.access?.restricted) return "none";
    if (role === "member" && page.access?.members) return page.access.members;
    cursor = page.parentId;
  }
  return role === "member" ? "full" : "none";
}

/**
 * The page whose settings decide access below `from` (itself included), or null when nothing on
 * the way up has any: moving a page from under one to under another changes who sees it.
 */
export function sharingSource(lookup: (id: ID) => Pick<Page, "parentId" | "access"> | undefined, from: ID | null): ID | null {
  let cursor = from;
  for (let guard = 0; cursor !== null && guard < 1_000; guard++) {
    const page = lookup(cursor);
    if (!page) return null;
    if (page.access) return cursor;
    cursor = page.parentId;
  }
  return null;
}

/**
 * What an operation writes to: the pages its author must be allowed to edit, and whether it places
 * a page at the root of the workspace (which guests may not do). Schema and views are edited
 * through their database. Records the operation names but `records` does not hold are left out:
 * applying the operation reports them missing.
 */
export function writeTargets(op: Op, records: Pick<Records, "properties" | "views">): { pages: ID[]; root: boolean } {
  const through = (databaseId: ID | undefined) => ({ pages: databaseId ? [databaseId] : [], root: false });
  switch (op.type) {
    case "page.create":
      return { pages: op.parentId ? [op.parentId] : [], root: op.parentId === null };
    case "page.move":
      return { pages: op.parentId ? [op.id, op.parentId] : [op.id], root: op.parentId === null };
    case "page.update":
    case "page.setProps":
    case "page.trash":
    case "page.restore":
    case "page.delete":
    case "page.setAccess":
      return { pages: [op.id], root: false };
    case "property.create":
    case "view.create":
      return through(op.databaseId);
    case "property.update":
    case "property.delete":
      return through(records.properties[op.id]?.databaseId);
    case "option.create":
    case "option.update":
    case "option.delete":
      return through(records.properties[op.propertyId]?.databaseId);
    case "view.update":
    case "view.delete":
      return through(records.views[op.id]?.databaseId);
  }
}
