import { createHmac, randomUUID } from "node:crypto";
import { parseChannel, type Change, type ID } from "@app/shared";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "./db";
import { webhooks, workspaces } from "./db/schema";
import { PostError, postJson } from "./features/outbound";
import type { Hub } from "./hub";
import { canRead, filterVisibleChanges, memberRole, pageAccess } from "./permissions";
import { journalAfter } from "./store";

/** Entries sent in one delivery, at most. */
export const WEBHOOK_BATCH = 100;
const TIMEOUT_MS = 10_000;
/** After this many failures in a row, the webhook is turned off: the waits before them add up to about two days. */
export const MAX_FAILURES = 18;
/** Wait before the next attempt after `failures` failures in a row: 30 s, 1 min, 2 min… up to 6 h. */
export const retryDelayMs = (failures: number) => Math.min(30_000 * 2 ** (failures - 1), 6 * 60 * 60 * 1000);
/** How often webhooks waiting for a retry are looked at. */
const SWEEP_MS = 30_000;

export type WebhookRow = typeof webhooks.$inferSelect;

/** One change as a receiver gets it: what happened to which record, who did it, and the record as that change left it. */
export interface WebhookEvent {
  seq: number;
  type: `${Change["entity"]}.${Change["op"]}`;
  id: ID;
  actorId: ID;
  record: unknown;
}

export interface WebhookPayload {
  /** Unique per attempt: a retry carries the same events under a new one (`seq` tells them apart). */
  deliveryId: string;
  webhookId: ID;
  workspaceId: ID;
  sentAt: string;
  /** Set on the delivery sent by the "test" button: it carries no change. */
  test?: true;
  /**
   * Set when changes could not be sent: the webhook was stopped longer than the journal keeps them.
   * Those after `after` up to `upTo` included are lost; the receiver reads again what it keeps.
   */
  missed?: { after: number; upTo: number };
  events: WebhookEvent[];
}

/** `t=<seconds>,v1=<hex>`: HMAC-SHA256 of `<seconds>.<body>` with the secret of the webhook. */
export function signature(secret: string, timestamp: number, body: string): string {
  return `t=${timestamp},v1=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

/** `reason` is the word kept in `lastError`: `status` when the receiver answered with an error. */
export type DeliveryResult = { ok: true; status: number } | { ok: false; status: number | null; reason: string };

/**
 * Sends the journal of each workspace to its webhooks, in order, each change once it is committed.
 * A webhook sees what its creator may see, as of the moment it is sent. What fails is sent again
 * later, from the same place: nothing is lost by a restart, nothing is skipped by a failure.
 */
export function createWebhooks(deps: { db: Db; hub: Hub; privateNetworks: boolean }) {
  const { db } = deps;
  /** Per webhook, the run in progress: one delivery at a time, so that they arrive in order. */
  const running = new Map<ID, Promise<void>>();
  /** Webhooks to look at again once their run ends: something was committed meanwhile. */
  const again = new Set<ID>();
  let stopped = false;

  async function post(webhook: Pick<WebhookRow, "id" | "url" | "secret">, payload: WebhookPayload): Promise<DeliveryResult> {
    const body = JSON.stringify(payload);
    const timestamp = Math.floor(Date.now() / 1000);
    try {
      const { status } = await postJson(webhook.url, body, {
        timeoutMs: TIMEOUT_MS,
        privateNetworks: deps.privateNetworks,
        headers: {
          "user-agent": "Udon-Webhooks/1",
          "udon-webhook-id": webhook.id,
          "udon-delivery-id": payload.deliveryId,
          "udon-signature": signature(webhook.secret, timestamp, body),
        },
      });
      return status >= 200 && status < 300 ? { ok: true, status } : { ok: false, status, reason: "status" };
    } catch (error) {
      return { ok: false, status: null, reason: error instanceof PostError ? error.reason : "network" };
    }
  }

  /** The changes of `batch` the creator may see now: a database's rows and columns only if they read the database. */
  async function visibleTo(userId: ID, workspaceId: ID, batch: Change[]): Promise<Change[] | null> {
    const role = await memberRole(db, userId, workspaceId);
    if (!role) return null;
    const tree = await filterVisibleChanges(
      db,
      batch.filter((change) => !change.channel.startsWith("db:")),
      userId,
      new Map([[workspaceId, role]]),
    );
    const readableDatabases = new Map<ID, boolean>();
    for (const change of batch) {
      const channel = parseChannel(change.channel);
      if (channel?.kind !== "db" || readableDatabases.has(channel.id)) continue;
      const found = await pageAccess(db, userId, channel.id);
      readableDatabases.set(channel.id, Boolean(found && canRead(found.access)));
    }
    const kept = new Set(tree);
    return batch.filter((change) => kept.has(change) || readableDatabases.get(parseChannel(change.channel)?.id ?? "") === true);
  }

  async function record(id: ID, values: Partial<WebhookRow>): Promise<void> {
    await db.update(webhooks).set(values).where(eq(webhooks.id, id));
  }

  const envelope = (webhook: WebhookRow) => ({ deliveryId: randomUUID(), webhookId: webhook.id, workspaceId: webhook.workspaceId, sentAt: new Date().toISOString() });

  /** Records how a delivery went: the cursor moves to `delivered` once received, or a retry is planned. Whether it was received. */
  async function settle(webhook: WebhookRow, result: DeliveryResult, delivered: number): Promise<boolean> {
    const now = new Date();
    if (result.ok) {
      await record(webhook.id, { deliveredSeq: delivered, failures: 0, nextAttemptAt: null, lastAttemptAt: now, lastStatus: result.status, lastError: null });
      return true;
    }
    const failures = webhook.failures + 1;
    await record(webhook.id, {
      failures,
      lastAttemptAt: now,
      lastStatus: result.status,
      lastError: result.reason,
      ...(failures >= MAX_FAILURES ? { disabledAt: now, nextAttemptAt: null } : { nextAttemptAt: new Date(now.getTime() + retryDelayMs(failures)) }),
    });
    return false;
  }

  /** Delivers what the journal holds past the webhook's cursor, a batch at a time, until done or failing. */
  async function run(id: ID): Promise<void> {
    for (let batches = 0; batches < 50 && !stopped; batches++) {
      const [webhook] = await db.select().from(webhooks).where(eq(webhooks.id, id));
      if (!webhook || webhook.disabledAt || (webhook.nextAttemptAt && webhook.nextAttemptAt > new Date())) return;
      const [workspace] = await db.select({ floor: workspaces.journalFloor }).from(workspaces).where(eq(workspaces.id, webhook.workspaceId));
      if (workspace && webhook.deliveredSeq < workspace.floor) {
        // Stopped longer than the journal is kept: the purge took changes it never sent. It says so,
        // for the receiver to read again what it keeps, and goes on from what is left.
        const result = await post(webhook, { ...envelope(webhook), missed: { after: webhook.deliveredSeq, upTo: workspace.floor }, events: [] });
        if (!(await settle(webhook, result, workspace.floor))) return;
        continue;
      }
      const batch = await journalAfter(db, webhook.workspaceId, webhook.deliveredSeq, WEBHOOK_BATCH);
      if (batch.length === 0) return;
      const last = batch.at(-1)!.seq;
      const visible = await visibleTo(webhook.createdBy, webhook.workspaceId, batch);
      if (visible === null) {
        // Its creator left the workspace: it speaks for nobody any more.
        await record(id, { disabledAt: new Date(), lastError: "creator", lastAttemptAt: new Date() });
        return;
      }
      if (visible.length === 0) {
        await record(id, { deliveredSeq: last });
        continue;
      }
      const result = await post(webhook, {
        ...envelope(webhook),
        events: visible.map((change) => ({ seq: change.seq, type: `${change.entity}.${change.op}`, id: change.id, actorId: change.actorId, record: change.record })),
      });
      if (!(await settle(webhook, result, last))) return;
    }
    // A long journal: the rest goes on in a run of its own, after others had their turn.
    if (!stopped) again.add(id);
  }

  function start(id: ID): void {
    if (stopped) return;
    if (running.has(id)) {
      again.add(id);
      return;
    }
    const done = run(id)
      .catch((error: unknown) => console.error("webhook delivery failed", error))
      .finally(() => {
        running.delete(id);
        if (again.delete(id)) start(id);
      });
    running.set(id, done);
  }

  /** Starts the webhooks of these workspaces that are on and not waiting for a retry. */
  async function poke(workspaceIds: Iterable<ID>): Promise<void> {
    for (const workspaceId of workspaceIds) {
      const rows = await db
        .select({ id: webhooks.id })
        .from(webhooks)
        .where(and(eq(webhooks.workspaceId, workspaceId), isNull(webhooks.disabledAt), sql`(${webhooks.nextAttemptAt} is null or ${webhooks.nextAttemptAt} <= now())`));
      for (const row of rows) start(row.id);
    }
  }

  /** Webhooks due for a retry, and any left behind (a server stopped mid-way). */
  async function sweep(): Promise<void> {
    const rows = await db
      .select({ id: webhooks.id })
      .from(webhooks)
      .where(
        and(
          isNull(webhooks.disabledAt),
          sql`(${webhooks.nextAttemptAt} is null or ${webhooks.nextAttemptAt} <= now())`,
          sql`exists (select 1 from changes c where c.workspace_id = ${webhooks.workspaceId} and c.seq > ${webhooks.deliveredSeq})`,
        ),
      );
    for (const row of rows) start(row.id);
  }

  deps.hub.onPublish((workspaceIds) => {
    poke(workspaceIds).catch((error: unknown) => console.error("webhook delivery failed", error));
  });
  const timer = setInterval(() => sweep().catch((error: unknown) => console.error("webhook sweep failed", error)), SWEEP_MS);
  timer.unref();
  const first = setTimeout(() => sweep().catch((error: unknown) => console.error("webhook sweep failed", error)), 1_000);
  first.unref();

  return {
    /** Sends a delivery without changes, to check the address answers; nothing is recorded. */
    test(webhook: Pick<WebhookRow, "id" | "url" | "secret" | "workspaceId">): Promise<DeliveryResult> {
      return post(webhook, { deliveryId: randomUUID(), webhookId: webhook.id, workspaceId: webhook.workspaceId, sentAt: new Date().toISOString(), test: true, events: [] });
    },
    /** Looks at a webhook now: just turned on again, for instance. */
    start,
    /** Waits for the deliveries in progress, and starts no other. */
    async close(): Promise<void> {
      stopped = true;
      clearInterval(timer);
      clearTimeout(first);
      await Promise.all(running.values());
    },
    /** For tests: waits until no delivery is in progress. */
    async idle(): Promise<void> {
      while (running.size > 0) await Promise.all(running.values());
    },
  };
}

export type Webhooks = ReturnType<typeof createWebhooks>;
