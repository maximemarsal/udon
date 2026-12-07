import type { Op } from "./ops";
import type { AccessLevel, ID, Page, Records, Role } from "./types";

export type EffectiveAccess = "none" | "read" | "write" | "admin";

/**
 * What a person may do with a page. The same function decides on the server and shapes the interface.
 *
 * - Owners and administrators always have full access, so no page can be locked away from everyone.
 * - Otherwise the closest page on the way up that names the person decides (a row counts as inside
 *   its database). A page marked restricted stops the search: without an entry, there is no access.
 * - With nothing on the way up, members may write and guests have no access.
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
    if (granted !== undefined) return granted;
    if (page.access?.restricted) return "none";
    cursor = page.parentId;
  }
  return role === "member" ? "write" : "none";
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
