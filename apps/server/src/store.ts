import {
  applyOps,
  channelOfPage,
  databaseChannel,
  emptyRecords,
  newId,
  OpError,
  ownMembership,
  referencedIds,
  resolveAccess,
  runAutomations,
  runAutomationsOn,
  type AutomationNotice,
  type Change,
  type DatabaseRowsPage,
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
  covers,
  sharingSource,
  writeTargets,
} from "@app/shared";
import { and, asc, desc, eq, getTableColumns, gt, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { PgInsertValue, PgUpdateSetSource } from "drizzle-orm/pg-core";
import type { Db, DbTx } from "./db";
import { changes, members, pages, properties, user, views, workspaces } from "./db/schema";
import { ApiError } from "./errors";
import { notifyUsers } from "./features/notifications";
import { syncRowReminders } from "./features/reminder-sync";
import type { AccessScope, Hub, Visibility } from "./hub";
import { fromPage, toPage, toProperty, toView } from "./mapping";
import {
  accessOf,
  canRead,
  canShare,
  canWrite,
  filterReadable,
  isAdmin,
  loadChains,
  memberRole,
  MIN_PUBLIC_TOKEN_LENGTH,
  pageAccess,
  publicTokenIs,
  readablePages,
  type ChainNode,
  type Chains,
} from "./permissions";

/** Enforced when rows are added; the client holds a whole database in memory. */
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
  const allRowsOf = new Set<ID>();
  const allRowsOfProperty = new Set<ID>();
  for (const op of ops) {
    const refs = referencedIds(op);
    refs.pages.forEach((id) => pageIds.add(id));
    refs.properties.forEach((id) => propertyIds.add(id));
    refs.views.forEach((id) => viewIds.add(id));
    refs.ancestorsOf.forEach((id) => walkUp.add(id));
    refs.rowsOfDatabase.forEach((id) => allRowsOf.add(id));
    refs.rowsOfProperty.forEach((id) => allRowsOfProperty.add(id));
  }

  const loadPages = async (ids: ID[]) => {
    const missing = ids.filter((id) => !records.pages[id]);
    if (missing.length === 0) return [];
    const loaded: Page[] = [];
    // A batch at a time: a query names at most 65,535 values, and an import creates up to 50,000 pages.
    for (const batch of batches(missing)) {
      const rows = await trx
        .select()
        .from(pages)
        .where(and(eq(pages.workspaceId, workspaceId), inArray(pages.id, batch)));
      for (const row of rows) loaded.push((records.pages[row.id] = toPage(row)));
    }
    return loaded;
  };

  await loadPages([...pageIds]);

  // Ancestor chains: a page cannot go inside itself, nor under a page in the trash.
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

  // Operations that rewrite a whole column (a change of type, a deleted option) need every row.
  for (const propertyId of allRowsOfProperty) {
    const property = records.properties[propertyId];
    if (property) allRowsOf.add(property.databaseId);
  }
  for (const databaseId of allRowsOf) {
    const rows = await trx
      .select()
      .from(pages)
      .where(and(eq(pages.workspaceId, workspaceId), eq(pages.databaseId, databaseId)))
      .limit(MAX_ROWS_PER_DATABASE + 1);
    // Rewriting only some of the rows would leave the others wrong without anyone knowing.
    if (rows.length > MAX_ROWS_PER_DATABASE) {
      throw new ApiError(413, `Cette base compte plus de ${MAX_ROWS_PER_DATABASE} lignes : la modification ne peut pas s'appliquer à toutes.`);
    }
    for (const row of rows) records.pages[row.id] ??= toPage(row);
  }

  return records;
}

interface JournalContext {
  workspaceId: ID;
  txId: string;
  actorId: ID;
}

/** A journal entry waiting for its sequence number. */
type Entry = { channel: string; id: ID } & (
  | { entity: "page"; op: "upsert"; record: Page }
  | { entity: "property"; op: "upsert"; record: Property }
  | { entity: "view"; op: "upsert"; record: View }
  | { entity: EntityName; op: "delete"; record: null }
);

function numbered(entry: Entry, seq: number, ctx: Pick<Change, "workspaceId" | "txId" | "actorId">): Change {
  const head = { workspaceId: ctx.workspaceId, txId: ctx.txId, actorId: ctx.actorId, seq, channel: entry.channel, id: entry.id };
  if (entry.op === "delete") return { ...head, entity: entry.entity, op: "delete", record: null };
  if (entry.entity === "page") return { ...head, entity: "page", op: "upsert", record: { ...entry.record, seq } };
  if (entry.entity === "property") return { ...head, entity: "property", op: "upsert", record: { ...entry.record, seq } };
  return { ...head, entity: "view", op: "upsert", record: { ...entry.record, seq } };
}

/** Rows per statement: the widest table has 17 columns, and Postgres takes at most 65 535 parameters. */
const BATCH = 1_000;

function batches<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let offset = 0; offset < items.length; offset += BATCH) out.push(items.slice(offset, offset + BATCH));
  return out;
}

/** Appends the entries to the journal, in order, and returns their sequence numbers. */
async function journal(trx: DbTx, entries: Entry[], ctx: JournalContext): Promise<number[]> {
  const seqs: number[] = [];
  for (const batch of batches(entries)) {
    const rows = await trx
      .insert(changes)
      .values(batch.map(({ channel, id, entity, op, record }) => ({ ...ctx, channel, entity, entityId: id, op, record })))
      .returning({ seq: changes.seq });
    // Postgres returns the rows of a multi-row insert in the order of its values.
    seqs.push(...rows.map((row) => row.seq));
  }
  return seqs;
}

/**
 * Writes records in batches, never outside the workspace of the transaction. Those it had loaded
 * are updated in place; the others are new to it, and if one's id already exists anywhere, the
 * insert is refused instead of overwriting.
 */
async function writeRecords<T extends typeof pages | typeof properties | typeof views>(
  trx: DbTx,
  table: T,
  workspaceId: ID,
  rows: { values: PgInsertValue<T>; loaded: boolean }[],
): Promise<void> {
  const columns = Object.entries(getTableColumns(table)).filter(([key]) => key !== "id");
  // Each column takes the value proposed for its row.
  const proposed = Object.fromEntries(columns.map(([key, column]) => [key, sql.raw(`excluded."${column.name}"`)])) as PgUpdateSetSource<T>;
  for (const batch of batches(rows.filter((row) => row.loaded))) {
    await trx
      .insert(table)
      .values(batch.map((row) => row.values))
      .onConflictDoUpdate({ target: table.id, set: proposed, setWhere: eq(table.workspaceId, workspaceId) });
  }
  for (const batch of batches(rows.filter((row) => !row.loaded))) {
    const inserted = await trx.insert(table).values(batch.map((row) => row.values)).onConflictDoNothing().returning({ id: table.id });
    if (inserted.length < batch.length) throw new ApiError(409, "Cet identifiant est déjà utilisé.");
  }
}

/** Writes every record that differs between `before` and `after`, and journals each write. */
async function persistDiff(trx: DbTx, before: Records, after: Records, ctx: JournalContext): Promise<Change[]> {
  const entries: Entry[] = [];
  const written = { pages: [] as Page[], properties: [] as Property[], views: [] as View[] };
  const removed = { pages: [] as ID[], properties: [] as ID[], views: [] as ID[] };
  /** Databases that gain rows, and so may reach their limit. */
  const grown = new Set<ID>();

  for (const [id, page] of Object.entries(after.pages)) {
    const previous = before.pages[id];
    if (previous === page) continue;
    const channel = channelOfPage(page);
    // A page that changes container (page <-> database row) is announced on both sides.
    if (previous && channelOfPage(previous) !== channel) entries.push({ channel: channelOfPage(previous), id, entity: "page", op: "upsert", record: page });
    entries.push({ channel, id, entity: "page", op: "upsert", record: page });
    written.pages.push(page);
    if (page.databaseId && page.databaseId !== previous?.databaseId) grown.add(page.databaseId);
  }
  for (const [id, page] of Object.entries(before.pages)) {
    if (after.pages[id]) continue;
    entries.push({ channel: channelOfPage(page), id, entity: "page", op: "delete", record: null });
    removed.pages.push(id);
  }
  for (const [id, property] of Object.entries(after.properties)) {
    if (before.properties[id] === property) continue;
    // Gone with its database in this same transaction.
    if (!after.pages[property.databaseId] && before.pages[property.databaseId]) continue;
    entries.push({ channel: databaseChannel(property.databaseId), id, entity: "property", op: "upsert", record: property });
    written.properties.push(property);
  }
  for (const [id, property] of Object.entries(before.properties)) {
    if (after.properties[id]) continue;
    entries.push({ channel: databaseChannel(property.databaseId), id, entity: "property", op: "delete", record: null });
    removed.properties.push(id);
  }
  for (const [id, view] of Object.entries(after.views)) {
    if (before.views[id] === view) continue;
    entries.push({ channel: databaseChannel(view.databaseId), id, entity: "view", op: "upsert", record: view });
    written.views.push(view);
  }
  for (const [id, view] of Object.entries(before.views)) {
    if (after.views[id]) continue;
    entries.push({ channel: databaseChannel(view.databaseId), id, entity: "view", op: "delete", record: null });
    removed.views.push(id);
  }

  // The journal first: each record is stored with the sequence number of its last entry.
  const seqs = await journal(trx, entries, ctx);
  const out = entries.map((entry, index) => numbered(entry, seqs[index]!, ctx));
  const seqOf = new Map(out.map((change) => [`${change.entity}:${change.id}`, change.seq]));
  const seq = (entity: EntityName, id: ID) => seqOf.get(`${entity}:${id}`)!;

  const { workspaceId } = ctx;
  await writeRecords(trx, pages, workspaceId, written.pages.map((page) => ({ values: fromPage(page, seq("page", page.id)), loaded: page.id in before.pages })));
  // Reminders follow the date values that carry them, in the same transaction.
  await syncRowReminders(trx, workspaceId, written.pages.map((page) => ({ before: before.pages[page.id], after: page })));
  await writeRecords(trx, properties, workspaceId, written.properties.map((item) => ({ values: { ...item, seq: seq("property", item.id) }, loaded: item.id in before.properties })));
  await writeRecords(trx, views, workspaceId, written.views.map((item) => ({ values: { ...item, seq: seq("view", item.id) }, loaded: item.id in before.views })));

  for (const batch of batches(removed.views)) await trx.delete(views).where(and(eq(views.workspaceId, workspaceId), inArray(views.id, batch)));
  for (const batch of batches(removed.properties)) {
    await trx.delete(properties).where(and(eq(properties.workspaceId, workspaceId), inArray(properties.id, batch)));
  }
  // Everything inside a deleted page goes with it, whether or not this transaction had it loaded.
  for (const batch of batches(removed.pages)) {
    await trx.execute(sql`
      with recursive subtree as (
        select id from ${pages} where ${eq(pages.workspaceId, workspaceId)} and ${inArray(pages.id, batch)}
        union
        select child.id from ${pages} child join subtree on child.parent_id = subtree.id
          where child.workspace_id = ${workspaceId}
      )
      delete from ${pages} where id in (select id from subtree)`);
  }

  if (grown.size > 0) {
    const [full] = await trx
      .select({ databaseId: pages.databaseId })
      .from(pages)
      .where(and(eq(pages.workspaceId, workspaceId), inArray(pages.databaseId, [...grown])))
      .groupBy(pages.databaseId)
      .having(sql`count(*) > ${MAX_ROWS_PER_DATABASE}`)
      .limit(1);
    if (full) throw new ApiError(413, `Une base de données ne peut pas dépasser ${MAX_ROWS_PER_DATABASE} lignes, corbeille comprise.`);
  }

  return out;
}

/**
 * Refuses the transaction unless its author may write everything it touches.
 * Rights are those from before the transaction: an operation cannot grant itself what the next one
 * needs. Pages created along the way inherit from where they are created.
 * What the author may not even read is reported exactly like something that does not exist.
 */
function authorize(ops: Op[], before: Records, chains: Chains, userId: ID, role: Role): void {
  const created = new Map<ID, ChainNode>();
  const lookup = (id: ID) => chains.get(id) ?? created.get(id);
  for (const op of ops) {
    // Joining an open teamspace one sees, or leaving one, takes no right over it.
    if (op.type === "page.setAccess" && before.pages[op.id]?.teamspace === true) {
      const own = ownMembership(before.pages[op.id]!.access, op.access, userId);
      if (own === "leave" || (own === "join" && canRead(accessOf(lookup, op.id, userId, role)))) continue;
    }
    const targets = writeTargets(op, before);
    if (targets.root && role === "guest") throw new ApiError(403, "Seuls les membres de l'espace peuvent placer une page à la racine.");
    for (const pageId of targets.pages) {
      if (!lookup(pageId)) continue; // Unknown: applying the operation says so.
      const access = accessOf(lookup, pageId, userId, role);
      if (!canRead(access)) throw new ApiError(404, "Page introuvable.");
      if (!canWrite(access)) throw new ApiError(403, "Vous avez un accès en lecture seule à cette page.");
    }
    // Removing a teamspace, or moving it, decides about everything in it for its whole team.
    const teamspace = (op.type === "page.move" || op.type === "page.trash" || op.type === "page.delete") && before.pages[op.id]?.teamspace === true;
    const reshares = teamspace || op.type === "page.setAccess" || (op.type === "page.move" && resharesByMoving(op, before, lookup));
    if (reshares && !canShare(accessOf(lookup, op.id, userId, role))) {
      if (role === "guest") throw new ApiError(403, "Les invités ne peuvent pas modifier le partage d'une page.");
      throw new ApiError(403, "Il faut un accès complet à cette page pour changer qui la voit.");
    }
    // A form's public link lets anyone add rows: opening one is sharing the database.
    const formDatabase = opensFormLink(op, before);
    if (formDatabase && (role === "guest" || !canShare(accessOf(lookup, formDatabase, userId, role)))) {
      throw new ApiError(403, "Il faut un accès complet à la base de données pour ouvrir son formulaire à tous.");
    }
    if (op.type === "page.create") created.set(op.id, { parentId: op.parentId, access: null, deleted: false });
  }
}

/**
 * A form's public link is its own: whoever knew another form's link (any of its respondents) could
 * otherwise give it to a form of theirs and receive the answers meant for the other. The unique
 * index says it too, but as a failed write; this says it as a refusal.
 */
async function assertFormLinksFree(trx: DbTx, ops: Op[], after: Records): Promise<void> {
  for (const op of ops) {
    if (op.type !== "view.create" && op.type !== "view.update") continue;
    const token = after.views[op.id]?.config.formToken;
    if (!token) continue;
    const [taken] = await trx
      .select({ id: views.id })
      .from(views)
      .where(and(sql`${views.config}->>'formToken' = ${token}`, sql`${views.id} <> ${op.id}`))
      .limit(1);
    if (taken) throw new ApiError(409, "Ce lien de formulaire est déjà utilisé.");
  }
}

/** The database whose form an operation opens to anyone with a new public link, if it does. */
function opensFormLink(op: Op, before: Records): ID | null {
  if (op.type === "view.create") return op.config?.formToken ? op.databaseId : null;
  if (op.type !== "view.update") return null;
  const token = op.patch.config?.formToken;
  const view = before.views[op.id];
  return token && view && token !== view.config.formToken ? view.databaseId : null;
}

/**
 * Putting a page in the trash, or deleting it for good, takes everything inside with it: refused
 * when something inside has settings of its own that keep it from the author. Nobody removes for
 * others what they cannot even see, and someone named on a page inside does not find it gone.
 */
async function authorizeRemoval(trx: DbTx, workspaceId: ID, ops: Op[], userId: ID, role: Role): Promise<void> {
  const roots = ops.flatMap((op) => (op.type === "page.trash" || op.type === "page.delete" ? [op.id] : []));
  if (roots.length === 0) return;
  // A page without settings of its own decides as the closest page above with some: only those need a look.
  const { rows } = await trx.execute<{ id: ID }>(sql`
    with recursive inside as (
      select id from ${pages} where ${eq(pages.workspaceId, workspaceId)} and ${inArray(pages.id, roots)}
      union
      select child.id from ${pages} child join inside on child.parent_id = inside.id
    )
    select page.id from ${pages} page join inside on inside.id = page.id where page.access is not null`);
  const guarded = rows.map((row) => row.id);
  if (guarded.length === 0) return;
  const chains = await loadChains(trx, workspaceId, guarded);
  if (guarded.some((id) => !canWrite(accessOf((pageId) => chains.get(pageId), id, userId, role)))) {
    throw new ApiError(403, "Cette page contient des pages auxquelles vous n'avez pas accès en modification : seule une personne qui peut toutes les modifier peut la supprimer.");
  }
}

/**
 * Whether a move changes who sees the page, which is deciding its sharing by another way: from
 * under the settings of one page to under those of another, or dropped into a database, where it
 * loses its own settings (a row is shared through its database). A page with settings of its own
 * keeps them wherever it goes, unless it becomes a row.
 */
function resharesByMoving(
  op: Extract<Op, { type: "page.move" }>,
  before: Records,
  lookup: (id: ID) => Pick<Page, "parentId" | "access"> | undefined,
): boolean {
  const page = before.pages[op.id];
  if (!page || page.parentId === op.parentId) return false;
  if (op.parentId !== null && before.pages[op.parentId]?.kind === "database") return page.access !== null;
  if (page.access?.restricted) return false;
  return sharingSource(lookup, page.parentId) !== sharingSource(lookup, op.parentId);
}

/** A public link is 256 random bits written in base64url, as the interface makes them. */
const PUBLIC_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** Checks the new sharing settings themselves: who is named, the public link, and that the author stays in. */
async function authorizeSharing(
  trx: DbTx,
  workspaceId: ID,
  ops: Op[],
  after: Records,
  chains: Chains,
  userId: ID,
  role: Role,
): Promise<void> {
  for (const op of ops) {
    if (op.type !== "page.setAccess") continue;
    const page = after.pages[op.id];
    if (!page?.access) continue;

    const named = Object.keys(page.access.grants);
    if (named.length > 0) {
      const known = await trx
        .select({ userId: members.userId })
        .from(members)
        .where(and(eq(members.workspaceId, workspaceId), inArray(members.userId, named)));
      if (known.length !== named.length) throw new ApiError(400, "Le partage ne peut nommer que des membres de l'espace.");
    }

    const token = page.access.publicToken;
    if (token) {
      if (page.kind !== "page" || page.teamspace) throw new ApiError(400, "Seule une page peut avoir un lien public.");
      if (!PUBLIC_TOKEN.test(token) || token.length < MIN_PUBLIC_TOKEN_LENGTH) throw new ApiError(400, "Ce lien public n'est pas assez aléatoire pour rester secret.");
      const [taken] = await trx
        .select({ id: pages.id })
        .from(pages)
        .where(and(publicTokenIs(token), sql`${pages.id} <> ${page.id}`))
        .limit(1);
      if (taken) throw new ApiError(409, "Ce lien public est déjà utilisé.");
    }

    // Administrators keep access whatever the settings; anyone else could lock themselves out for good.
    // Except by joining or leaving a teamspace, which is adding or taking out one's own name on purpose.
    const lookup = (id: ID) => after.pages[id] ?? chains.get(id);
    const own = page.teamspace === true && ownMembership(chains.get(page.id)?.access, page.access, userId) !== null;
    if (!own && !canShare(accessOf(lookup, page.id, userId, role))) {
      throw new ApiError(400, "Vous ne pouvez pas vous retirer l'accès complet à cette page.");
    }
  }
}

/** Whether a chain of parents carries any sharing setting. */
function hasSharing(chains: Chains, from: ID | null): boolean {
  let cursor = from;
  for (let guard = 0; cursor !== null && guard < 1_000; guard++) {
    const node = chains.get(cursor);
    if (!node) return false;
    if (node.access) return true;
    cursor = node.parentId;
  }
  return false;
}

/**
 * Who may see something differently after the operations, or null when nobody may.
 * - New sharing settings: for the people they start or stop naming (or name differently), and for
 *   everyone when the page becomes restricted or stops being so; for holders of public links when
 *   the link changes. Anyone else goes up past the page exactly as before.
 * - A move across a shared boundary, or one that changes the page's own settings: everyone.
 * - A page going to the trash, or deleted, or moved: holders of public links, which may be anywhere
 *   inside.
 */
function accessScope(ops: Op[], before: Records, after: Records, chains: Chains): AccessScope | null {
  const users = new Set<ID>();
  let everyone = false;
  let publicLinks = false;
  for (const op of ops) {
    if (op.type === "page.setAccess") {
      const [was, now] = [before.pages[op.id]?.access ?? null, after.pages[op.id]?.access ?? null];
      everyone ||= Boolean(was?.restricted) !== Boolean(now?.restricted) || (was?.members ?? null) !== (now?.members ?? null);
      publicLinks ||= (was?.publicToken ?? null) !== (now?.publicToken ?? null);
      for (const userId of new Set([...Object.keys(was?.grants ?? {}), ...Object.keys(now?.grants ?? {})])) {
        if (was?.grants[userId] !== now?.grants[userId]) users.add(userId);
      }
    } else if (op.type === "page.trash" || op.type === "page.delete") {
      publicLinks = true;
    } else if (op.type === "page.move") {
      const page = before.pages[op.id];
      if (!page || page.parentId === op.parentId) continue;
      // A public page inside goes with it, and may leave the reach of its link.
      publicLinks = true;
      everyone ||= page.access !== (after.pages[op.id]?.access ?? null) || hasSharing(chains, page.parentId) || hasSharing(chains, op.parentId);
    }
  }
  if (everyone) return { users: "all", publicLinks: true };
  return users.size > 0 || publicLinks ? { users, publicLinks } : null;
}

/** Each connection receives a page of the tree only if its user may read it as it is now. */
function visibleTo(lookup: (id: ID) => Pick<Page, "parentId" | "access"> | undefined): Visibility {
  return (change, subscriber) => {
    if (change.entity !== "page" || change.op !== "upsert" || !change.channel.startsWith("tree:")) return true;
    const subscriberRole = subscriber.roles.get(change.workspaceId);
    return subscriberRole !== undefined && canRead(resolveAccess(lookup, change.id, subscriber.userId, subscriberRole));
  };
}

/**
 * Applies operations to a workspace: all succeed together or none does.
 * Transactions of one workspace run one at a time, so journal sequence order is commit order.
 * `opsOf` runs once the workspace is locked, for operations that depend on what is stored.
 * A `system` commit is the server acting by itself, in the name of `userId`: nobody's rights are
 * checked, and the changes are not sent to `unseenBy`, someone the transaction itself removes.
 */
async function commit(
  db: Db,
  hub: Hub,
  userId: ID,
  target: { workspaceId: ID; txId: ID },
  opsOf: (trx: DbTx) => Promise<Op[]>,
  system: boolean,
  unseenBy?: ID,
  finish?: (trx: DbTx, after: Records) => Promise<void>,
  onBehalf = false,
): Promise<{ seq: number; changes: Change[] }> {
  const { workspaceId, txId } = target;
  const ctx: OpContext = { workspaceId, userId, now: new Date().toISOString() };

  // Someone outside the workspace is turned away before queueing behind the writes of its members.
  if (!system && !(await memberRole(db, userId, workspaceId))) throw new ApiError(403, "Vous n'avez pas le droit de modifier cet espace.");
  const published = await db.transaction(async (trx) => {
    await trx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${workspaceId}::text, 0))`);
    // Read once the workspace is locked, like everything else: roles change under the same lock,
    // so someone removed a moment ago no longer writes.
    let role: Role | null = null;
    if (!system) {
      role = await memberRole(trx, userId, workspaceId);
      if (!role) throw new ApiError(403, "Vous n'avez pas le droit de modifier cet espace.");
    }
    // A client that lost the response retries with the same id: answer with what was already committed.
    const already = await journalOfTx(trx, workspaceId, txId);
    if (already.length > 0) {
      // Only to its author: the answer holds records, and someone else may not be allowed to read them.
      if (already.some((change) => change.actorId !== userId)) throw new ApiError(409, "Cet identifiant de transaction est déjà utilisé.");
      return { replayed: true as const, changes: already };
    }
    const ops = await opsOf(trx);
    const before = await loadRecords(trx, workspaceId, ops);
    // The chain of parents of every page written to decides who may do it, and who sees the result.
    const chains = await loadChains(trx, workspaceId, ops.flatMap((op) => writeTargets(op, before).pages));
    if (role) authorize(ops, before, chains, userId, role);
    if (role && !isAdmin(role)) await authorizeRemoval(trx, workspaceId, ops, userId, role);
    let after: Records;
    try {
      after = applyOps(before, ops, ctx);
    } catch (error) {
      if (error instanceof OpError) throw new ApiError(opErrorStatus[error.code], error.message);
      throw error;
    }
    if (role) await authorizeSharing(trx, workspaceId, ops, after, chains, userId, role);
    await assertFormLinksFree(trx, ops, after);
    // What the change starts, written with it, in the name of its author: they write the rows it touched.
    let notices: AutomationNotice[] = [];
    if (!system) ({ records: after, notices } = runAutomations(before, after, ops, ctx));
    // What the server writes on its own authority changes who belongs to the workspace.
    const scope = accessScope(ops, before, after, chains);
    // Marked before the entries are written: those carry higher numbers, so a tab that receives them
    // live is past the mark and is not made to load everything again when it reconnects.
    if (scope || system) await markAccessChanged(trx, workspaceId);
    const changes = await persistDiff(trx, before, after, { workspaceId, txId, actorId: userId });
    await finish?.(trx, after);

    const readable = visibleTo((id) => after.pages[id] ?? chains.get(id));
    const visible: Visibility = (change, subscriber) => subscriber.userId !== unseenBy && readable(change, subscriber);
    return { replayed: false as const, changes, visible, scope, notices };
  });

  if (!published.replayed) {
    hub.publish(published.changes, published.visible);
    // Not waited for: the author has nothing to wait for, and the hub reports its own failures.
    if (published.scope) void hub.accessChanged(workspaceId, published.scope);
    if (published.notices.length > 0) void sendNotices(db, hub, workspaceId, userId, published.notices, onBehalf);
  }
  // The author gets the confirmed records back directly, without depending on the live channel.
  return { seq: published.changes.at(-1)?.seq ?? 0, changes: published.changes };
}

/** The notifications automations send once their change is committed. One failing loses only itself. */
async function sendNotices(db: Db, hub: Hub, workspaceId: ID, actorId: ID, notices: AutomationNotice[], toActor: boolean): Promise<void> {
  const groups = new Map<string, { pageId: ID; excerpt: string; userIds: ID[] }>();
  for (const notice of notices) {
    const key = JSON.stringify([notice.pageId, notice.excerpt]);
    const group = groups.get(key) ?? { pageId: notice.pageId, excerpt: notice.excerpt, userIds: [] };
    group.userIds.push(notice.userId);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    try {
      await notifyUsers({ db, hub }, { workspaceId, pageId: group.pageId, actorId, kind: "automation", excerpt: group.excerpt, toActor }, group.userIds);
    } catch (error) {
      console.error("automation notification failed", error);
    }
  }
}

/**
 * Applies a client transaction, provided its author may write everything it touches. `finish` runs
 * in the same transaction once the records are stored, for what hangs off them (the body of a new page).
 */
export function executeTx(
  db: Db,
  hub: Hub,
  userId: ID,
  tx: Tx,
  finish?: (trx: DbTx, after: Records) => Promise<void>,
  /** `onBehalf`: the author stands in for someone else (a form's publisher, for its answers), and hears from automations too. */
  options: { onBehalf?: boolean } = {},
): Promise<{ seq: number; changes: Change[] }> {
  return commit(db, hub, userId, tx, async () => tx.ops, false, undefined, finish, options.onBehalf);
}

/** Records the server builds by itself, as the records it read and what they become. */
export interface DirectWrite {
  before: Records;
  after: Records;
  /** Runs in the same transaction once the records are stored, for what hangs off them (page bodies). */
  finish?(trx: DbTx): Promise<void>;
}

/**
 * Writes records that no sequence of operations describes (the copy of a page and of everything
 * inside it), journalled and announced like any other change. `build` runs once the workspace is
 * locked, so nothing it read can change before the result is stored. Rights are its business:
 * nothing is checked here.
 */
export async function commitRecords(
  db: Db,
  hub: Hub,
  actorId: ID,
  workspaceId: ID,
  build: (trx: DbTx) => Promise<DirectWrite>,
): Promise<Change[]> {
  const published = await db.transaction(async (trx) => {
    await trx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${workspaceId}::text, 0))`);
    const write = await build(trx);
    let { before, after } = write;
    // A row added this way (a copy, one made from a template) to a database that was there is a row
    // added like any other, for automations: they run against its database as stored, with what the
    // copy writes on top. The rows of a database copied with them are not: nothing was added to it.
    let notices: AutomationNotice[] = [];
    const created = (id: ID) => after.pages[id] !== undefined && before.pages[id] === undefined;
    const added = Object.values(after.pages).filter((page) => page.databaseId && !page.template && created(page.id) && !created(page.databaseId));
    if (added.length > 0) {
      const databases = [...new Set(added.map((page) => page.databaseId!))];
      const stored = await loadRecords(trx, workspaceId, databases.map((id) => ({ type: "page.update", id, patch: {} }) as Op));
      const over = (records: Records): Records => ({
        pages: { ...stored.pages, ...records.pages },
        properties: { ...stored.properties, ...records.properties },
        views: { ...stored.views, ...records.views },
      });
      before = over(before);
      const ctx: OpContext = { workspaceId, userId: actorId, now: new Date().toISOString() };
      ({ records: after, notices } = runAutomationsOn(before, over(after), added.map((page) => page.id), ctx));
    }
    const { finish } = write;
    const changes = await persistDiff(trx, before, after, { workspaceId, txId: newId(), actorId });
    await finish?.(trx);
    const parents = Object.values(after.pages).flatMap((page) => (page.parentId ? [page.parentId] : []));
    const chains = await loadChains(trx, workspaceId, parents);
    return { changes, notices, visible: visibleTo((id) => after.pages[id] ?? chains.get(id)) };
  });
  hub.publish(published.changes, published.visible);
  if (published.notices.length > 0) void sendNotices(db, hub, workspaceId, actorId, published.notices, false);
  return published.changes;
}

/**
 * A transaction the server writes on its own authority, in the name of `actorId`: someone joining
 * through an invitation, someone removed. `prepare` runs once the workspace is locked; it writes
 * what lives outside the journal (who belongs to the workspace) and returns the operations that go
 * with it, so both are committed together or not at all. Rights are the caller's business.
 */
export function executeAsServer(
  db: Db,
  hub: Hub,
  actorId: ID,
  workspaceId: ID,
  prepare: (trx: DbTx) => Promise<Op[]>,
  options: { unseenBy?: ID } = {},
): Promise<{ seq: number; changes: Change[] }> {
  return commit(db, hub, actorId, { workspaceId, txId: newId() }, prepare, true, options.unseenBy);
}

/**
 * The operation that opens a page to someone invited to it, or none when there is nothing to open:
 * the person reads it already (an invitation never narrows what a role or the page gives), the
 * page names them, it is a row (shared through its database), or it no longer exists.
 */
export async function readGrantOps(trx: DbTx, page: { workspaceId: ID; id: ID }, userId: ID): Promise<Op[]> {
  const found = await pageAccess(trx, userId, page.id);
  if (!found || found.page.workspaceId !== page.workspaceId || found.page.databaseId !== null) return [];
  const access = found.page.access ?? { restricted: false, grants: {} };
  if (canRead(found.access) || access.grants[userId] !== undefined) return [];
  return [{ type: "page.setAccess", id: page.id, access: { ...access, grants: { ...access.grants, [userId]: "read" } } }];
}

/** The operations that take a person's name out of every sharing setting of the workspace. */
export async function unnameOps(trx: DbTx, workspaceId: ID, userId: ID): Promise<Op[]> {
  // Rows refuse settings of their own now, yet some kept those they had before: the name goes from
  // them directly. Nobody else sees the difference, and the person is no longer there to see it.
  await trx
    .update(pages)
    .set({ access: sql`jsonb_set(${pages.access}, '{grants}', (${pages.access}->'grants') - ${userId}::text)` })
    .where(and(eq(pages.workspaceId, workspaceId), isNotNull(pages.databaseId), sql`jsonb_exists(${pages.access}->'grants', ${userId}::text)`));
  const named = await trx
    .select({ id: pages.id, access: pages.access })
    .from(pages)
    .where(and(eq(pages.workspaceId, workspaceId), isNull(pages.databaseId), sql`jsonb_exists(${pages.access}->'grants', ${userId}::text)`));
  return named.flatMap(({ id, access }): Op[] => {
    if (!access) return [];
    const { [userId]: _gone, ...grants } = access.grants;
    return [{ type: "page.setAccess", id, access: { ...access, grants } }];
  });
}

/**
 * For someone who stops being a guest: the entries naming them that only hold them below what
 * their new role gives (read access to a page open to every member, say) are removed, so they are
 * not left behind their colleagues. Entries that open a restricted page to them stay.
 */
export async function narrowingGrantOps(trx: DbTx, workspaceId: ID, userId: ID, role: Role): Promise<Op[]> {
  const named = await trx
    .select({ id: pages.id, access: pages.access })
    .from(pages)
    .where(and(eq(pages.workspaceId, workspaceId), isNull(pages.databaseId), sql`jsonb_exists(${pages.access}->'grants', ${userId}::text)`));
  if (named.length === 0) return [];
  const chains = await loadChains(trx, workspaceId, named.map((page) => page.id));
  return named.flatMap(({ id, access }): Op[] => {
    const level = access?.grants[userId];
    const node = chains.get(id);
    if (!access || !level || !node) return [];
    const { [userId]: _given, ...grants } = access.grants;
    const without = { ...access, grants };
    const lookup = (pageId: ID) => (pageId === id ? { parentId: node.parentId, access: without } : chains.get(pageId));
    return covers(resolveAccess(lookup, id, userId, role), level) ? [{ type: "page.setAccess", id, access: without }] : [];
  });
}

/** Takes a number of the journal's sequence as the mark of a change of who sees what (`workspaces.accessSeq`). */
async function markAccessChanged(trx: DbTx, workspaceId: ID): Promise<void> {
  await trx
    .update(workspaces)
    .set({ accessSeq: sql`nextval(pg_get_serial_sequence('changes', 'seq'))` })
    .where(eq(workspaces.id, workspaceId));
}

/** Whether who sees what changed in one of the workspaces after `since`: the journal alone cannot catch up then. */
export async function accessChangedSince(db: Db, workspaceIds: ID[], since: number): Promise<boolean> {
  if (workspaceIds.length === 0) return false;
  const [row] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(inArray(workspaces.id, workspaceIds), gt(workspaces.accessSeq, since)))
    .limit(1);
  return Boolean(row);
}

/**
 * Where the journal of a workspace stands: its last entry, the last one purged if none is left, or
 * the last change of access if more recent: a tab that loads its data now is past all of them.
 */
export async function currentSeq(db: Db, workspaceId: ID): Promise<number> {
  const [row] = await db
    .select({
      seq: sql<number>`greatest(${workspaces.journalFloor}, ${workspaces.accessSeq}, coalesce((select max(${changes.seq}) from ${changes} where ${changes.workspaceId} = ${workspaceId}), 0))`.mapWith(Number),
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  return row?.seq ?? 0;
}

export interface Viewer {
  userId: ID;
  role: Role;
}

/** The people of a workspace. A guest gets the names, which pages show, but nobody else's address. */
export async function listMembers(db: Db, workspaceId: ID, viewer: Viewer): Promise<Member[]> {
  const rows = await db
    .select({ userId: user.id, name: user.name, email: user.email, image: user.image, role: members.role })
    .from(members)
    .innerJoin(user, eq(user.id, members.userId))
    .where(eq(members.workspaceId, workspaceId))
    .orderBy(asc(members.createdAt));
  return rows.map((row) => ({
    ...row,
    email: viewer.role === "guest" && row.userId !== viewer.userId ? "" : row.email,
    role: row.role as Role,
  }));
}

// The sequence is read before the data: anything committed in between is replayed
// by the client's catch-up, and replays are idempotent.

/** The page tree of a workspace as one person sees it: only the pages they may read. */
export async function workspaceSnapshot(db: Db, workspaceId: ID, viewer: Viewer): Promise<WorkspaceSnapshot> {
  const seq = await currentSeq(db, workspaceId);
  const rows = await db
    .select()
    .from(pages)
    .where(and(eq(pages.workspaceId, workspaceId), isNull(pages.databaseId)));
  return {
    seq,
    pages: await readablePages(db, workspaceId, rows.map(toPage), viewer.userId, viewer.role),
    members: await listMembers(db, workspaceId, viewer),
  };
}

/** Rows sent at a time: the first ones show at once, the others follow while the person reads. */
export const ROWS_PER_PAGE = 2_000;

/** Where a page of rows ends: the position and id of its last row, and how many rows were sent before. */
interface RowCursor {
  position: string;
  id: ID;
  sent: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const encodeCursor = (cursor: RowCursor) => Buffer.from(JSON.stringify([cursor.position, cursor.id, cursor.sent])).toString("base64url");

function decodeCursor(text: string): RowCursor | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
    if (!Array.isArray(value) || value.length !== 3) return null;
    const [position, id, sent] = value as unknown[];
    if (typeof position !== "string" || position.length > 1_000 || typeof id !== "string" || !UUID.test(id)) return null;
    if (typeof sent !== "number" || !Number.isInteger(sent) || sent < 0) return null;
    return { position, id, sent };
  } catch {
    return null;
  }
}

/**
 * The live rows of a database in their order, from `after` on. Pages follow each other by the
 * position of the last row sent, not by an offset: a row added or moved meanwhile shifts nothing,
 * and comes on the live channel anyway, since it changed after the first page.
 */
async function rowsPage(db: Db, databaseId: ID, after: RowCursor | null): Promise<DatabaseRowsPage> {
  const sent = after?.sent ?? 0;
  // Only a database filled before the limit was enforced can exceed it: it shows its first rows.
  const wanted = Math.min(ROWS_PER_PAGE, MAX_ROWS_PER_DATABASE - sent);
  if (wanted <= 0) return { rows: [], next: null };
  const rows = await db
    .select()
    .from(pages)
    .where(
      and(
        eq(pages.databaseId, databaseId),
        isNull(pages.deletedAt),
        // Compared as a pair, in the order of the index: each page starts where the last one ended, without reading the rows before.
        after ? sql`(${pages.position} collate "C", ${pages.id}) > (${after.position} collate "C", ${after.id}::uuid)` : undefined,
      ),
    )
    .orderBy(sql`${pages.position} collate "C"`, asc(pages.id))
    .limit(wanted + 1);
  const more = rows.length > wanted;
  const kept = more ? rows.slice(0, wanted) : rows;
  const last = kept.at(-1);
  return {
    rows: kept.map(toPage),
    next: more && last ? encodeCursor({ position: last.position, id: last.id, sent: sent + kept.length }) : null,
  };
}

export async function databaseSnapshot(db: Db, database: Page): Promise<DatabaseSnapshot> {
  // Read first: the rows read after it are at least as recent, and what changes later comes on the live channel.
  const seq = await currentSeq(db, database.workspaceId);
  const [propertyRows, viewRows, first, [counted], [end]] = await Promise.all([
    db.select().from(properties).where(eq(properties.databaseId, database.id)),
    db.select().from(views).where(eq(views.databaseId, database.id)),
    rowsPage(db, database.id, null),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(pages)
      .where(and(eq(pages.databaseId, database.id), isNull(pages.deletedAt))),
    // Templates and the trash included: a row restored or made from a template never lands on a new row's place.
    db
      .select({ last: sql<string | null>`max(${pages.position} collate "C")` })
      .from(pages)
      .where(eq(pages.databaseId, database.id)),
  ]);
  return {
    seq,
    database,
    properties: propertyRows.map(toProperty),
    views: viewRows.map(toView),
    rows: first.rows,
    total: Math.min(counted?.total ?? first.rows.length, MAX_ROWS_PER_DATABASE),
    next: first.next,
    last: end?.last ?? null,
  };
}

/** The rows of a database that follow `after`, a cursor given by the snapshot or the previous page. */
export async function databaseRows(db: Db, databaseId: ID, after: string): Promise<DatabaseRowsPage> {
  const cursor = decodeCursor(after);
  if (!cursor) throw new ApiError(400, "Position invalide dans la base.");
  return rowsPage(db, databaseId, cursor);
}

/** Rows read at a time, and at most, while looking for what a person may read. */
const READ_BATCH = 500;
const MAX_SCANNED = 5_000;

/**
 * The first `wanted` items a person may read, in the order `batchAt` reads them. Cutting a list
 * first and filtering it after would leave someone who sees little of a large workspace with
 * nothing, even when some of it is theirs; past `MAX_SCANNED` rows, the search stops.
 * With `live`, what sits in the trash is left out.
 */
export async function firstReadable<T extends { id: ID }>(
  db: Db,
  reader: { userId: ID; workspaceId: ID },
  wanted: number,
  batchAt: (offset: number, size: number) => Promise<T[]>,
  options: { live?: boolean } = {},
): Promise<T[]> {
  const found: T[] = [];
  for (let offset = 0; found.length < wanted && offset < MAX_SCANNED; offset += READ_BATCH) {
    const batch = await batchAt(offset, READ_BATCH);
    const readable = new Set(await filterReadable(db, reader.userId, reader.workspaceId, batch.map((item) => item.id), options));
    found.push(...batch.filter((item) => readable.has(item.id)));
    if (batch.length < READ_BATCH) break;
  }
  return found.slice(0, wanted);
}

/**
 * What the person may read in the trash, most recent first, database rows included: rows are not
 * part of the workspace snapshot.
 */
export async function trashedPages(db: Db, workspaceId: ID, userId: ID): Promise<Page[]> {
  const rows = await firstReadable(db, { userId, workspaceId }, MAX_TRASH_LISTED, (offset, size) =>
    db
      .select()
      .from(pages)
      .where(and(eq(pages.workspaceId, workspaceId), isNotNull(pages.deletedAt)))
      .orderBy(desc(pages.deletedAt), asc(pages.id))
      .limit(size)
      .offset(offset),
  );
  return rows.map(toPage);
}

function toChange(row: typeof changes.$inferSelect): Change {
  // The journal holds what `persistDiff` wrote: an entity name, and a record of that entity or nothing.
  const entry = { channel: row.channel, id: row.entityId, entity: row.entity, op: row.op, record: row.record } as Entry;
  return numbered(entry, row.seq, row);
}

/** Entries of the journal of a workspace after `since`, oldest first, at most `limit`. */
export async function journalAfter(db: Db, workspaceId: ID, since: number, limit: number): Promise<Change[]> {
  const rows = await db
    .select()
    .from(changes)
    .where(and(eq(changes.workspaceId, workspaceId), gt(changes.seq, since)))
    .orderBy(asc(changes.seq))
    .limit(limit);
  return rows.map(toChange);
}

async function journalOfTx(trx: DbTx, workspaceId: ID, txId: string): Promise<Change[]> {
  const rows = await trx
    .select()
    .from(changes)
    .where(and(eq(changes.txId, txId), eq(changes.workspaceId, workspaceId)))
    .orderBy(asc(changes.seq));
  return rows.map(toChange);
}

/**
 * Journal entries after `since` for the given channels of these workspaces, oldest first, with one
 * extra row past the limit. `null` when the purge took entries after `since`: what was missed can no
 * longer be told, and the data must be loaded again.
 */
export async function changesSince(db: Db, workspaceIds: ID[], channels: string[], since: number): Promise<Change[] | null> {
  if (channels.length === 0) return [];
  const rows = await db
    .select()
    .from(changes)
    .where(and(inArray(changes.channel, channels), gt(changes.seq, since)))
    .orderBy(asc(changes.seq))
    .limit(MAX_CATCH_UP + 1);
  // Read after the entries: a purge in between makes this say they are gone, never the reverse.
  const [floor] = await db
    .select({
      seq: sql<number>`coalesce(max(${workspaces.journalFloor}), 0)`.mapWith(Number),
      // A tab may also be ahead of the journal: its data came from before a backup was restored.
      last: sql<number>`coalesce(pg_sequence_last_value(pg_get_serial_sequence('changes', 'seq')::regclass), 0)`.mapWith(Number),
    })
    .from(workspaces)
    .where(inArray(workspaces.id, workspaceIds));
  return since < (floor?.seq ?? 0) || since > (floor?.last ?? 0) ? null : rows.map(toChange);
}

/** How long the journal keeps a change. A tab away for longer loads its data again when it comes back. */
export const JOURNAL_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const PURGE_BATCH = 5_000;

/**
 * Removes journal entries written before `before`, a batch at a time, and returns how many went.
 * Each workspace keeps the last sequence number removed (its floor): a client that asks for what came
 * after an older one is told to load its data again, rather than sent a history with a hole in it.
 * Retried transactions are recognised by their entries: a client retries within minutes, not weeks.
 */
export async function purgeJournal(db: Db, before: Date): Promise<number> {
  let removed = 0;
  for (;;) {
    const batch = await db.transaction(async (trx) => {
      // The oldest entries have the lowest numbers: walking the key in order stops at the first recent one.
      const old = await trx
        .select({ seq: changes.seq, workspaceId: changes.workspaceId })
        .from(changes)
        .where(lt(changes.createdAt, before))
        .orderBy(asc(changes.seq))
        .limit(PURGE_BATCH);
      const floors = new Map<ID, number>();
      for (const entry of old) floors.set(entry.workspaceId, Math.max(floors.get(entry.workspaceId) ?? 0, entry.seq));
      for (const [workspaceId, seq] of floors) {
        await trx.update(workspaces).set({ journalFloor: sql`greatest(${workspaces.journalFloor}, ${seq})` }).where(eq(workspaces.id, workspaceId));
      }
      if (old.length > 0) await trx.delete(changes).where(inArray(changes.seq, old.map((entry) => entry.seq)));
      return old.length;
    });
    removed += batch;
    if (batch < PURGE_BATCH) return removed;
  }
}
