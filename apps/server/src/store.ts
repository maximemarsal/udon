import {
  applyOps,
  channelOfPage,
  databaseChannel,
  emptyRecords,
  OpError,
  referencedIds,
  type Change,
  type DatabaseSnapshot,
  type EntityName,
  type ID,
  type Member,
  type Op,
  type OpContext,
  type Page,
  type Property,
  type Records,
  type Role,
  type Tx,
  type View,
  type WorkspaceSnapshot,
} from "@app/shared";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db, DbTx } from "./db";
import { changes, members, pages, properties, user, views } from "./db/schema";
import { ApiError } from "./errors";
import type { Hub } from "./hub";
import { fromPage, toPage, toProperty, toView } from "./mapping";
import { canWrite, workspaceAccess } from "./permissions";

const MAX_ROWS_PER_DATABASE = 20_000;
const MAX_TRASH_LISTED = 500;
export const MAX_CATCH_UP = 2_000;

const opErrorStatus = { not_found: 404, invalid: 400, conflict: 409 } as const;

/** Loads only the records the operations touch, plus the schema of every database involved. */
async function loadRecords(trx: DbTx, workspaceId: ID, ops: Op[]): Promise<Records> {
  const records = emptyRecords();
  const pageIds = new Set<ID>();
  const propertyIds = new Set<ID>();
  const viewIds = new Set<ID>();
  const walkUp = new Set<ID>();
  for (const op of ops) {
    const refs = referencedIds(op);
    refs.pages.forEach((id) => pageIds.add(id));
    refs.properties.forEach((id) => propertyIds.add(id));
    refs.views.forEach((id) => viewIds.add(id));
    refs.ancestorsOf.forEach((id) => walkUp.add(id));
  }

  const loadPages = async (ids: ID[]) => {
    const missing = ids.filter((id) => !records.pages[id]);
    if (missing.length === 0) return [];
    const rows = await trx
      .select()
      .from(pages)
      .where(and(eq(pages.workspaceId, workspaceId), inArray(pages.id, missing)));
    for (const row of rows) records.pages[row.id] = toPage(row);
    return rows.map(toPage);
  };

  await loadPages([...pageIds]);

  // Ancestor chains, needed to refuse moving a page inside its own subtree.
  let frontier = [...walkUp];
  for (let depth = 0; frontier.length > 0 && depth < 200; depth++) {
    await loadPages(frontier);
    frontier = frontier
      .map((id) => records.pages[id]?.parentId)
      .filter((id): id is ID => typeof id === "string" && !records.pages[id]);
  }

  if (propertyIds.size > 0) {
    const rows = await trx
      .select()
      .from(properties)
      .where(and(eq(properties.workspaceId, workspaceId), inArray(properties.id, [...propertyIds])));
    for (const row of rows) records.properties[row.id] = toProperty(row);
  }
  if (viewIds.size > 0) {
    const rows = await trx
      .select()
      .from(views)
      .where(and(eq(views.workspaceId, workspaceId), inArray(views.id, [...viewIds])));
    for (const row of rows) records.views[row.id] = toView(row);
  }

  const databaseIds = new Set<ID>();
  for (const page of Object.values(records.pages)) {
    if (page.kind === "database") databaseIds.add(page.id);
    if (page.databaseId) databaseIds.add(page.databaseId);
  }
  for (const property of Object.values(records.properties)) databaseIds.add(property.databaseId);
  for (const view of Object.values(records.views)) databaseIds.add(view.databaseId);

  if (databaseIds.size > 0) {
    const ids = [...databaseIds];
    await loadPages(ids);
    // Sequential on purpose: a transaction runs on a single connection.
    const propertyRows = await trx
      .select()
      .from(properties)
      .where(and(eq(properties.workspaceId, workspaceId), inArray(properties.databaseId, ids)));
    const viewRows = await trx
      .select()
      .from(views)
      .where(and(eq(views.workspaceId, workspaceId), inArray(views.databaseId, ids)));
    for (const row of propertyRows) records.properties[row.id] = toProperty(row);
    for (const row of viewRows) records.views[row.id] = toView(row);
  }

  return records;
}

interface JournalContext {
  workspaceId: ID;
  txId: string;
  actorId: ID;
}

/** Writes every record that differs between `before` and `after`, and journals each write. */
async function persistDiff(trx: DbTx, before: Records, after: Records, ctx: JournalContext): Promise<Change[]> {
  const out: Change[] = [];

  const journal = async (channel: string, entity: EntityName, id: ID, op: "upsert" | "delete", record: unknown) => {
    const [row] = await trx
      .insert(changes)
      .values({ workspaceId: ctx.workspaceId, channel, entity, entityId: id, op, record, txId: ctx.txId, actorId: ctx.actorId })
      .returning({ seq: changes.seq });
    return row!.seq;
  };
  const base = { workspaceId: ctx.workspaceId, txId: ctx.txId, actorId: ctx.actorId };

  // Writes never leave the workspace of the transaction. A record this workspace did not load is
  // new to it: if its id already exists elsewhere, the insert is refused instead of overwriting.
  const inWorkspace = (table: typeof pages | typeof properties | typeof views) => eq(table.workspaceId, ctx.workspaceId);
  const taken = (inserted: unknown[]) => {
    if (inserted.length === 0) throw new ApiError(409, "Cet identifiant est déjà utilisé.");
  };

  for (const [id, page] of Object.entries(after.pages)) {
    const previous = before.pages[id];
    if (previous === page) continue;
    const channel = channelOfPage(page);
    // A page that changes container (page <-> database row) is announced on both sides.
    const targets = previous && channelOfPage(previous) !== channel ? [channelOfPage(previous), channel] : [channel];
    let seq = 0;
    for (const target of targets) {
      seq = await journal(target, "page", id, "upsert", page);
      out.push({ ...base, seq, channel: target, id, entity: "page", op: "upsert", record: { ...page, seq } });
    }
    const values = fromPage(page, seq);
    if (previous) await trx.update(pages).set(values).where(and(eq(pages.id, id), inWorkspace(pages)));
    else taken(await trx.insert(pages).values(values).onConflictDoNothing().returning({ id: pages.id }));
  }

  for (const [id, property] of Object.entries(after.properties)) {
    if (before.properties[id] === property) continue;
    const channel = databaseChannel(property.databaseId);
    const seq = await journal(channel, "property", id, "upsert", property);
    out.push({ ...base, seq, channel, id, entity: "property", op: "upsert", record: { ...property, seq } });
    const values = { ...property, seq };
    if (before.properties[id]) await trx.update(properties).set(values).where(and(eq(properties.id, id), inWorkspace(properties)));
    else taken(await trx.insert(properties).values(values).onConflictDoNothing().returning({ id: properties.id }));
  }
  for (const [id, property] of Object.entries(before.properties)) {
    if (after.properties[id]) continue;
    const channel = databaseChannel(property.databaseId);
    const seq = await journal(channel, "property", id, "delete", null);
    out.push({ ...base, seq, channel, id, entity: "property", op: "delete", record: null });
    await trx.delete(properties).where(and(eq(properties.id, id), inWorkspace(properties)));
  }

  for (const [id, view] of Object.entries(after.views)) {
    if (before.views[id] === view) continue;
    const channel = databaseChannel(view.databaseId);
    const seq = await journal(channel, "view", id, "upsert", view);
    out.push({ ...base, seq, channel, id, entity: "view", op: "upsert", record: { ...view, seq } });
    const values = { ...view, seq };
    if (before.views[id]) await trx.update(views).set(values).where(and(eq(views.id, id), inWorkspace(views)));
    else taken(await trx.insert(views).values(values).onConflictDoNothing().returning({ id: views.id }));
  }
  for (const [id, view] of Object.entries(before.views)) {
    if (after.views[id]) continue;
    const channel = databaseChannel(view.databaseId);
    const seq = await journal(channel, "view", id, "delete", null);
    out.push({ ...base, seq, channel, id, entity: "view", op: "delete", record: null });
    await trx.delete(views).where(and(eq(views.id, id), inWorkspace(views)));
  }

  return out;
}

/**
 * Applies a client transaction: all operations succeed together or none does.
 * Transactions of one workspace run one at a time, so journal sequence order is commit order.
 */
export async function executeTx(db: Db, hub: Hub, userId: ID, tx: Tx): Promise<{ seq: number; changes: Change[] }> {
  if (!canWrite(await workspaceAccess(db, userId, tx.workspaceId))) {
    throw new ApiError(403, "Vous n'avez pas le droit de modifier cet espace.");
  }
  const ctx: OpContext = { workspaceId: tx.workspaceId, userId, now: new Date().toISOString() };

  const published = await db.transaction(async (trx) => {
    await trx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${tx.workspaceId}::text, 0))`);
    // A client that lost the response retries with the same id: answer with what was already committed.
    const already = await journalOfTx(trx, tx.workspaceId, tx.txId);
    if (already.length > 0) return { replayed: true, changes: already };
    const before = await loadRecords(trx, tx.workspaceId, tx.ops);
    let after: Records;
    try {
      after = applyOps(before, tx.ops, ctx);
    } catch (error) {
      if (error instanceof OpError) throw new ApiError(opErrorStatus[error.code], error.message);
      throw error;
    }
    const changes = await persistDiff(trx, before, after, { workspaceId: tx.workspaceId, txId: tx.txId, actorId: userId });
    return { replayed: false, changes };
  });

  if (!published.replayed) hub.publish(published.changes);
  // The author gets the confirmed records back directly, without depending on the live channel.
  return { seq: published.changes.at(-1)?.seq ?? 0, changes: published.changes };
}

async function currentSeq(db: Db, workspaceId: ID): Promise<number> {
  const [row] = await db
    .select({ seq: sql<number>`coalesce(max(${changes.seq}), 0)`.mapWith(Number) })
    .from(changes)
    .where(eq(changes.workspaceId, workspaceId));
  return row?.seq ?? 0;
}

export async function listMembers(db: Db, workspaceId: ID): Promise<Member[]> {
  const rows = await db
    .select({ userId: user.id, name: user.name, email: user.email, image: user.image, role: members.role })
    .from(members)
    .innerJoin(user, eq(user.id, members.userId))
    .where(eq(members.workspaceId, workspaceId))
    .orderBy(asc(members.createdAt));
  return rows.map((row) => ({ ...row, role: row.role as Role }));
}

// The sequence is read before the data: anything committed in between is replayed
// by the client's catch-up, and replays are idempotent.

export async function workspaceSnapshot(db: Db, workspaceId: ID): Promise<WorkspaceSnapshot> {
  const seq = await currentSeq(db, workspaceId);
  const rows = await db
    .select()
    .from(pages)
    .where(and(eq(pages.workspaceId, workspaceId), isNull(pages.databaseId)));
  return { seq, pages: rows.map(toPage), members: await listMembers(db, workspaceId) };
}

export async function databaseSnapshot(db: Db, database: Page): Promise<DatabaseSnapshot> {
  const seq = await currentSeq(db, database.workspaceId);
  const [propertyRows, viewRows, rowRows] = await Promise.all([
    db.select().from(properties).where(eq(properties.databaseId, database.id)),
    db.select().from(views).where(eq(views.databaseId, database.id)),
    db
      .select()
      .from(pages)
      .where(and(eq(pages.databaseId, database.id), isNull(pages.deletedAt)))
      .limit(MAX_ROWS_PER_DATABASE),
  ]);
  return {
    seq,
    database,
    properties: propertyRows.map(toProperty),
    views: viewRows.map(toView),
    rows: rowRows.map(toPage),
  };
}

/** Everything in the trash, database rows included: rows are not part of the workspace snapshot. */
export async function trashedPages(db: Db, workspaceId: ID): Promise<Page[]> {
  const rows = await db
    .select()
    .from(pages)
    .where(and(eq(pages.workspaceId, workspaceId), isNotNull(pages.deletedAt)))
    .orderBy(desc(pages.deletedAt))
    .limit(MAX_TRASH_LISTED);
  return rows.map(toPage);
}

function toChange(row: typeof changes.$inferSelect): Change {
  {
    const base = {
      seq: row.seq,
      workspaceId: row.workspaceId,
      channel: row.channel,
      id: row.entityId,
      txId: row.txId,
      actorId: row.actorId,
    };
    if (row.op === "delete") return { ...base, entity: row.entity as EntityName, op: "delete", record: null } as Change;
    return {
      ...base,
      entity: row.entity,
      op: "upsert",
      record: { ...(row.record as Page | Property | View), seq: row.seq },
    } as Change;
  }
}

async function journalOfTx(trx: DbTx, workspaceId: ID, txId: string): Promise<Change[]> {
  const rows = await trx
    .select()
    .from(changes)
    .where(and(eq(changes.txId, txId), eq(changes.workspaceId, workspaceId)))
    .orderBy(asc(changes.seq));
  return rows.map(toChange);
}

/** Journal entries after `since` for the given channels, oldest first. Returns one extra row past the limit. */
export async function changesSince(db: Db, channels: string[], since: number): Promise<Change[]> {
  if (channels.length === 0) return [];
  const rows = await db
    .select()
    .from(changes)
    .where(and(inArray(changes.channel, channels), gt(changes.seq, since)))
    .orderBy(asc(changes.seq))
    .limit(MAX_CATCH_UP + 1);
  return rows.map(toChange);
}
