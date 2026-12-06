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

export type ClientMessage =
  | { t: "sub"; channels: string[]; since: number | null }
  | { t: "unsub"; channels: string[] }
  | { t: "ping" };

export type ServerMessage =
  | { t: "changes"; changes: Change[] }
  /** The client is too far behind on these channels and must reload their snapshot. */
  | { t: "resync"; channels: string[] }
  | { t: "subscribed"; channels: string[] }
  | { t: "pong" }
  | { t: "error"; message: string };

export interface WorkspaceSnapshot {
  seq: number;
  pages: Page[];
  members: Member[];
}

export interface DatabaseSnapshot {
  seq: number;
  database: Page;
  properties: Property[];
  views: View[];
  rows: Page[];
}

const collections = { page: "pages", property: "properties", view: "views" } as const;

/**
 * Applies a confirmed change to a record set.
 * A change is ignored when the record already carries an equal or newer sequence,
 * which makes application idempotent and independent of delivery order.
 */
export function applyChange(records: Records, change: Change, tombstones: Map<ID, number>): Records {
  const key = collections[change.entity];
  const collection = records[key] as Record<ID, { seq: number }>;
  const knownSeq = Math.max(collection[change.id]?.seq ?? 0, tombstones.get(change.id) ?? 0);
  if (change.seq <= knownSeq) return records;

  if (change.op === "delete") {
    tombstones.set(change.id, change.seq);
    if (!(change.id in collection)) return records;
    const { [change.id]: _removed, ...rest } = collection;
    return { ...records, [key]: rest };
  }
  return { ...records, [key]: { ...collection, [change.id]: { ...change.record, seq: change.seq } } };
}
