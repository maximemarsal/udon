import { removePageTree } from "./reducer";
import type { ID, Member, Page, Property, Records, View } from "./types";

export type EntityName = "page" | "property" | "view";

/** One entry of the change journal: the full new state of a record, or its deletion. */
export type Change = {
  seq: number;
  workspaceId: ID;
  channel: string;
  id: ID;
  /** Transaction that produced the change, so its author can drop the optimistic copy. */
  txId: string | null;
  actorId: ID;
} & (
  | { entity: "page"; op: "upsert"; record: Page }
  | { entity: "property"; op: "upsert"; record: Property }
  | { entity: "view"; op: "upsert"; record: View }
  | { entity: EntityName; op: "delete"; record: null }
);

export const treeChannel = (workspaceId: ID) => `tree:${workspaceId}`;
export const databaseChannel = (databaseId: ID) => `db:${databaseId}`;

export function channelOfPage(page: Page): string {
  return page.databaseId ? databaseChannel(page.databaseId) : treeChannel(page.workspaceId);
}

export function parseChannel(channel: string): { kind: "tree" | "db"; id: ID } | null {
  const [kind, id] = channel.split(":");
  if ((kind === "tree" || kind === "db") && id) return { kind, id };
  return null;
}

/** A value of a row that someone has open for editing. */
export interface EditedCell {
  rowId: ID;
  propId: ID;
}

/** Who is editing which value of a database, as the server stamps it: one entry per connection. */
export interface CellEditor extends EditedCell {
  userId: ID;
}

export type ClientMessage =
  | { t: "sub"; channels: string[]; since: number | null }
  | { t: "unsub"; channels: string[] }
  /** The value this connection is editing in a followed database, or `null` when it stops. */
  | { t: "focus"; channel: string; cell: EditedCell | null }
  | { t: "ping" };

export type ServerMessage =
  | { t: "changes"; changes: Change[] }
  /** The client is too far behind on these channels and must reload their snapshot. */
  | { t: "resync"; channels: string[] }
  | { t: "subscribed"; channels: string[] }
  /**
   * Something outside the record journal changed (comments, notifications…). It carries no content:
   * the client asks the server for it, which checks access again.
   */
  | { t: "event"; name: string; payload: Record<string, unknown> }
  /** Everyone editing a value of a database right now, the receiver included. Replaces the previous list. */
  | { t: "focus"; channel: string; editors: CellEditor[] }
  | { t: "pong" }
  | { t: "error"; message: string };

export interface WorkspaceSnapshot {
  seq: number;
  pages: Page[];
  members: Member[];
}

/**
 * A database as it stands at `seq`, with its first rows. The others follow in pages, through
 * `next`: a large database shows before all of it has arrived.
 */
export interface DatabaseSnapshot {
  seq: number;
  database: Page;
  properties: Property[];
  views: View[];
  rows: Page[];
  /** How many rows the database has in all, those to come included. */
  total: number;
  /** Where the next rows start, for `GET /api/databases/:id/rows?after=`; `null` when all are here. */
  next: string | null;
  /**
   * The last position of the database, rows still to come, templates and the trash included: a row
   * added before every row has arrived goes after it.
   */
  last: string | null;
}

export interface DatabaseRowsPage {
  rows: Page[];
  next: string | null;
}

const collections = { page: "pages", property: "properties", view: "views" } as const;

/**
 * Applies a confirmed change to a record set.
 * A change is ignored when the record already carries an equal or newer sequence,
 * which makes application idempotent and independent of delivery order.
 */
export function applyChange(records: Records, change: Change, tombstones: Map<ID, number>, own?: WeakSet<object>): Records {
  const key = collections[change.entity];
  const collection = records[key] as Record<ID, { seq: number }>;
  const knownSeq = Math.max(collection[change.id]?.seq ?? 0, tombstones.get(change.id) ?? 0);
  if (change.seq <= knownSeq) return records;

  if (change.op === "delete") {
    tombstones.set(change.id, change.seq);
    // A page leaves with everything inside it.
    if (change.entity === "page") return removePageTree(records, change.id);
    if (!(change.id in collection)) return records;
    const { [change.id]: _removed, ...rest } = collection;
    return { ...records, [key]: rest };
  }
  const record = { ...change.record, seq: change.seq };
  if (own?.has(collection)) {
    collection[change.id] = record;
    return records;
  }
  const next = { ...collection, [change.id]: record };
  own?.add(next);
  return { ...records, [key]: next };
}

/**
 * Applies confirmed changes in order. Each collection is copied once, however many changes touch it:
 * the answer to a large import would otherwise copy every record once per row.
 */
export function applyChanges(records: Records, changes: Change[], tombstones: Map<ID, number>): Records {
  const own = new WeakSet<object>();
  return changes.reduce((current, change) => applyChange(current, change, tombstones, own), records);
}
