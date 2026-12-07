import { resolveAccess, type Change, type EffectiveAccess, type ID, type Page, type PageAccess, type Role } from "@app/shared";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db, DbTx } from "./db";
import { members, pages } from "./db/schema";
import { toPage } from "./mapping";

/**
 * Every read and write decision goes through this module.
 *
 * A person belongs to a workspace with a role, and each page may narrow or widen what that role
 * gives (see `resolveAccess` in the shared package, which the interface uses too). Nothing here is
 * cached: each decision reads the page's chain of parents as it is now, inside the caller's
 * transaction when there is one, so a move or a change of sharing is effective at once.
 */
export type Access = EffectiveAccess;

const roleAccess: Record<Role, Access> = { owner: "admin", admin: "admin", member: "write", guest: "read" };
const ROLES = new Set<string>(["owner", "admin", "member", "guest"]);

export function canRead(access: Access): boolean {
  return access !== "none";
}

export function canWrite(access: Access): boolean {
  return access === "write" || access === "admin";
}

export function isAdmin(role: Role | null): boolean {
  return role === "owner" || role === "admin";
}

/** The person's role in the workspace, or null when they do not belong to it. */
export async function memberRole(db: Db | DbTx, userId: ID, workspaceId: ID): Promise<Role | null> {
  const [row] = await db
    .select({ role: members.role })
    .from(members)
    .where(and(eq(members.workspaceId, workspaceId), eq(members.userId, userId)))
    .limit(1);
  return row && ROLES.has(row.role) ? (row.role as Role) : null;
}

/** The roles of several people in a workspace, in one query. Those who do not belong to it are absent. */
export async function rolesOf(db: Db | DbTx, workspaceId: ID, userIds: Iterable<ID>): Promise<Map<ID, Role>> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ userId: members.userId, role: members.role })
    .from(members)
    .where(and(eq(members.workspaceId, workspaceId), inArray(members.userId, ids)));
  return new Map(rows.filter((row) => ROLES.has(row.role)).map((row) => [row.userId, row.role as Role]));
}

/**
 * What the role alone gives in the workspace. A guest "reads" the workspace in the sense that they
 * may connect to it; what they actually see is decided page by page.
 */
export async function workspaceAccess(db: Db | DbTx, userId: ID, workspaceId: ID): Promise<Access> {
  const role = await memberRole(db, userId, workspaceId);
  return role ? roleAccess[role] : "none";
}

/** The part of a page that decides access, for it and for what is inside it. */
export interface ChainNode {
  parentId: ID | null;
  access: PageAccess | null;
  deleted: boolean;
}

export type Chains = Map<ID, ChainNode>;

/** The given pages and every page above them, as they are now. Ids that do not exist are simply absent. */
export async function loadChains(db: Db | DbTx, workspaceId: ID, ids: Iterable<ID>): Promise<Chains> {
  const chains: Chains = new Map();
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return chains;
  const { rows } = await db.execute<{ id: ID; parent_id: ID | null; access: PageAccess | null; deleted: boolean }>(sql`
    with recursive up as (
      select id, parent_id, access, deleted_at is not null as deleted
        from ${pages} where ${eq(pages.workspaceId, workspaceId)} and ${inArray(pages.id, wanted)}
      union
      select parent.id, parent.parent_id, parent.access, parent.deleted_at is not null
        from ${pages} parent join up on parent.id = up.parent_id
        where parent.workspace_id = ${workspaceId}
    )
    select id, parent_id, access, deleted from up`);
  for (const row of rows) chains.set(row.id, { parentId: row.parent_id, access: row.access ?? null, deleted: row.deleted });
  return chains;
}

/** Access to a page known to `lookup`. A page that does not exist gives nothing, whatever the role. */
export function accessOf(
  lookup: (id: ID) => Pick<Page, "parentId" | "access"> | undefined,
  pageId: ID,
  userId: ID,
  role: Role,
): Access {
  return lookup(pageId) ? resolveAccess(lookup, pageId, userId, role) : "none";
}

/** Whether a page, or a page above it, is in the trash. */
export function isTrashed(chains: Chains, pageId: ID): boolean {
  let cursor: ID | null = pageId;
  for (let guard = 0; cursor !== null && guard < 1_000; guard++) {
    const node = chains.get(cursor);
    if (!node) return false;
    if (node.deleted) return true;
    cursor = node.parentId;
  }
  return false;
}

export async function pageAccess(db: Db | DbTx, userId: ID, pageId: ID): Promise<{ access: Access; page: Page } | null> {
  const [row] = await db.select().from(pages).where(eq(pages.id, pageId)).limit(1);
  if (!row) return null;
  const page = toPage(row);
  const role = await memberRole(db, userId, row.workspaceId);
  if (!role) return { access: "none", page };
  if (isAdmin(role)) return { access: "admin", page };
  const chains = await loadChains(db, row.workspaceId, [pageId]);
  return { access: accessOf((id) => chains.get(id), pageId, userId, role), page };
}

/**
 * Among `pageIds`, those the user may read. Used wherever a list of pages leaves the server.
 * With `live`, what sits in the trash is left out too: only the trashed page itself carries the
 * mark, so the pages inside it are found by the same walk up.
 */
export async function filterReadable(db: Db | DbTx, userId: ID, workspaceId: ID, pageIds: ID[], options: { live?: boolean } = {}): Promise<ID[]> {
  const role = await memberRole(db, userId, workspaceId);
  if (!role || pageIds.length === 0) return [];
  const chains = await loadChains(db, workspaceId, pageIds);
  return pageIds.filter(
    (id) => canRead(accessOf((ancestor) => chains.get(ancestor), id, userId, role)) && !(options.live && isTrashed(chains, id)),
  );
}

/** Among the given people, those who may read the page: two queries, however many they are. */
export async function readersAmong(db: Db | DbTx, page: { workspaceId: ID; id: ID }, userIds: Iterable<ID>): Promise<Set<ID>> {
  const roles = await rolesOf(db, page.workspaceId, userIds);
  if (roles.size === 0) return new Set();
  const chains = await loadChains(db, page.workspaceId, [page.id]);
  const readers = [...roles].filter(([userId, role]) => canRead(accessOf((id) => chains.get(id), page.id, userId, role)));
  return new Set(readers.map(([userId]) => userId));
}

/**
 * Among the page tree of a workspace, the pages the user may read. Database rows are not part of
 * the tree, yet pages nest in them: the way up from those goes through the row and its database,
 * fetched here, or a restricted database would not hide what its rows contain.
 */
export async function readablePages(db: Db | DbTx, workspaceId: ID, tree: Page[], userId: ID, role: Role): Promise<Page[]> {
  if (isAdmin(role)) return tree;
  const byId = new Map(tree.map((page) => [page.id, page]));
  const outside = tree.flatMap((page) => (page.parentId !== null && !byId.has(page.parentId) ? [page.parentId] : []));
  const chains = await loadChains(db, workspaceId, outside);
  const lookup = (id: ID) => byId.get(id) ?? chains.get(id);
  return tree.filter((page) => canRead(accessOf(lookup, page.id, userId, role)));
}

/**
 * Removes from a list of journal entries the pages the reader may not see now.
 * Only the page tree needs it: rows travel on the channel of their database, which is checked
 * as a whole when subscribing. A page that no longer exists is dropped too, since nothing says
 * who could read it; its deletion entry still goes through.
 */
export async function filterVisibleChanges(db: Db, changes: Change[], userId: ID, roles: ReadonlyMap<ID, Role>): Promise<Change[]> {
  const guarded = (change: Change) => change.entity === "page" && change.op === "upsert" && change.channel.startsWith("tree:");
  const idsByWorkspace = new Map<ID, Set<ID>>();
  for (const change of changes) {
    if (!guarded(change) || isAdmin(roles.get(change.workspaceId) ?? null)) continue;
    let ids = idsByWorkspace.get(change.workspaceId);
    if (!ids) idsByWorkspace.set(change.workspaceId, (ids = new Set()));
    ids.add(change.id);
  }
  if (idsByWorkspace.size === 0) return changes;
  const chainsByWorkspace = new Map<ID, Chains>();
  for (const [workspaceId, ids] of idsByWorkspace) chainsByWorkspace.set(workspaceId, await loadChains(db, workspaceId, ids));
  return changes.filter((change) => {
    if (!guarded(change)) return true;
    const role = roles.get(change.workspaceId);
    if (!role) return false;
    if (isAdmin(role)) return true;
    const chains = chainsByWorkspace.get(change.workspaceId)!;
    return canRead(accessOf((id) => chains.get(id), change.id, userId, role));
  });
}

/** A public link is a secret: short ones are refused when the link is created. */
export const MIN_PUBLIC_TOKEN_LENGTH = 32;

/** The page whose public link is `token`. Written exactly as `pages_public_token_idx`, so the index serves it. */
export function publicTokenIs(token: string) {
  return sql`(${pages.access}->>'publicToken') = ${token}`;
}

/** The page a public link points to, provided neither it nor a page above it is in the trash. */
export async function findPublicPage(db: Db, token: string): Promise<Page | null> {
  if (token.length < MIN_PUBLIC_TOKEN_LENGTH) return null;
  const [row] = await db
    .select()
    .from(pages)
    .where(and(publicTokenIs(token), isNull(pages.deletedAt), isNull(pages.databaseId)))
    .limit(1);
  if (!row) return null;
  const chains = await loadChains(db, row.workspaceId, [row.id]);
  return isTrashed(chains, row.id) ? null : toPage(row);
}
