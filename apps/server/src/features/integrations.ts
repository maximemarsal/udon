import { createHash, randomBytes } from "node:crypto";
import { newId, type ID } from "@app/shared";
import { asc, eq } from "drizzle-orm";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { Deps } from "../app";
import { apiKeys, user as users, webhooks } from "../db/schema";
import { ApiError } from "../errors";
import { isAdmin, memberRole } from "../permissions";
import { currentSeq } from "../store";
import { idParam, jsonBody, requireUser, UNKNOWN_PERSON } from "./http";

/** Keys and webhooks a workspace may hold: enough for any use, and a bound to what one person can create. */
export const MAX_API_KEYS = 50;
export const MAX_WEBHOOKS = 20;

/** A key of the REST API: recognisable at a glance (and by secret scanners), random past its prefix. */
export const API_KEY_PREFIX = "udon_";
export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

const name = z.string().trim().min(1).max(100);
const webhookUrl = z
  .string()
  .trim()
  .max(2_000)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
    } catch {
      return false;
    }
  });

export interface ApiKeyInfo {
  id: ID;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  createdBy: { id: ID; name: string };
}

export interface WebhookInfo {
  id: ID;
  url: string;
  createdAt: string;
  createdBy: { id: ID; name: string };
  failures: number;
  lastAttemptAt: string | null;
  lastStatus: number | null;
  /** Why the last attempt failed: `status` (see `lastStatus`), `timeout`, `dns`, `refused`, `private`, `network`, `creator`. */
  lastError: string | null;
  disabledAt: string | null;
}

const iso = (value: Date | null) => (value ? value.toISOString() : null);

/** Keys of the REST API and webhooks, managed by the administrators of a workspace. */
export function registerIntegrationRoutes(app: Hono, deps: Deps): void {
  const { db } = deps;

  const requireAdmin = async (c: Context, workspaceId: ID) => {
    const user = await requireUser(deps, c);
    const role = await memberRole(db, user.id, workspaceId);
    if (!role) throw new ApiError(404, "Espace introuvable.");
    if (!isAdmin(role)) throw new ApiError(403, "Seuls les administrateurs gèrent les clés d'API et les webhooks.");
    return user;
  };

  const keyRow = async (c: Context) => {
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, idParam(c, "keyId")));
    if (!row) throw new ApiError(404, "Clé introuvable.");
    await requireAdmin(c, row.workspaceId);
    return row;
  };

  const webhookRow = async (c: Context) => {
    const [row] = await db.select().from(webhooks).where(eq(webhooks.id, idParam(c, "webhookId")));
    if (!row) throw new ApiError(404, "Webhook introuvable.");
    await requireAdmin(c, row.workspaceId);
    return row;
  };

  const listKeys = async (workspaceId: ID): Promise<ApiKeyInfo[]> => {
    const rows = await db
      .select({ key: apiKeys, userName: users.name })
      .from(apiKeys)
      .leftJoin(users, eq(users.id, apiKeys.userId))
      .where(eq(apiKeys.workspaceId, workspaceId))
      .orderBy(asc(apiKeys.createdAt));
    return rows.map(({ key, userName }) => ({
      id: key.id,
      name: key.name,
      prefix: key.prefix,
      createdAt: key.createdAt.toISOString(),
      lastUsedAt: iso(key.lastUsedAt),
      createdBy: { id: key.userId, name: userName ?? UNKNOWN_PERSON },
    }));
  };

  const listWebhooks = async (workspaceId: ID): Promise<WebhookInfo[]> => {
    const rows = await db
      .select({ webhook: webhooks, userName: users.name })
      .from(webhooks)
      .leftJoin(users, eq(users.id, webhooks.createdBy))
      .where(eq(webhooks.workspaceId, workspaceId))
      .orderBy(asc(webhooks.createdAt));
    return rows.map(({ webhook, userName }) => ({
      id: webhook.id,
      url: webhook.url,
      createdAt: webhook.createdAt.toISOString(),
      createdBy: { id: webhook.createdBy, name: userName ?? UNKNOWN_PERSON },
      failures: webhook.failures,
      lastAttemptAt: iso(webhook.lastAttemptAt),
      lastStatus: webhook.lastStatus,
      lastError: webhook.lastError,
      disabledAt: iso(webhook.disabledAt),
    }));
  };

  app.get("/api/workspaces/:workspaceId/api-keys", async (c) => {
    const workspaceId = idParam(c, "workspaceId");
    await requireAdmin(c, workspaceId);
    return c.json({ keys: await listKeys(workspaceId) });
  });

  // The key acts as the administrator who creates it. It is shown here once, and never again.
  app.post("/api/workspaces/:workspaceId/api-keys", async (c) => {
    const workspaceId = idParam(c, "workspaceId");
    const user = await requireAdmin(c, workspaceId);
    const input = await jsonBody(c, z.object({ name }));
    if ((await listKeys(workspaceId)).length >= MAX_API_KEYS) throw new ApiError(422, "Cet espace a déjà trop de clés d'API : supprimez celles qui ne servent plus.");
    const key = `${API_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
    const id = newId();
    await db.insert(apiKeys).values({ id, workspaceId, userId: user.id, name: input.name, prefix: key.slice(0, API_KEY_PREFIX.length + 6), hash: hashKey(key) });
    const created = (await listKeys(workspaceId)).find((info) => info.id === id)!;
    return c.json({ key: created, secret: key });
  });

  app.post("/api/api-keys/:keyId/delete", async (c) => {
    const row = await keyRow(c);
    await db.delete(apiKeys).where(eq(apiKeys.id, row.id));
    return c.json({ ok: true });
  });

  app.get("/api/workspaces/:workspaceId/webhooks", async (c) => {
    const workspaceId = idParam(c, "workspaceId");
    await requireAdmin(c, workspaceId);
    return c.json({ webhooks: await listWebhooks(workspaceId) });
  });

  // Told of what changes from now on. The secret signs each delivery; it is shown here once.
  app.post("/api/workspaces/:workspaceId/webhooks", async (c) => {
    const workspaceId = idParam(c, "workspaceId");
    const user = await requireAdmin(c, workspaceId);
    const input = await jsonBody(c, z.object({ url: webhookUrl }));
    if ((await listWebhooks(workspaceId)).length >= MAX_WEBHOOKS) throw new ApiError(422, "Cet espace a déjà trop de webhooks : supprimez ceux qui ne servent plus.");
    const id = newId();
    const secret = `whsec_${randomBytes(32).toString("base64url")}`;
    await db.insert(webhooks).values({ id, workspaceId, createdBy: user.id, url: input.url, secret, deliveredSeq: await currentSeq(db, workspaceId) });
    const created = (await listWebhooks(workspaceId)).find((info) => info.id === id)!;
    return c.json({ webhook: created, secret });
  });

  app.post("/api/webhooks/:webhookId/delete", async (c) => {
    const row = await webhookRow(c);
    await db.delete(webhooks).where(eq(webhooks.id, row.id));
    return c.json({ ok: true });
  });

  // Turned on again, after failures or by hand: it picks up where it stopped, changes made since included
  // (or, past the 30 days the journal keeps, with a delivery that says some were missed).
  app.post("/api/webhooks/:webhookId/enable", async (c) => {
    const row = await webhookRow(c);
    // The person turning it on now answers for what it sees.
    const user = await requireUser(deps, c);
    await db
      .update(webhooks)
      .set({ disabledAt: null, failures: 0, nextAttemptAt: null, lastError: null, createdBy: user.id })
      .where(eq(webhooks.id, row.id));
    deps.webhooks.start(row.id);
    return c.json({ webhook: (await listWebhooks(row.workspaceId)).find((info) => info.id === row.id)! });
  });

  app.post("/api/webhooks/:webhookId/disable", async (c) => {
    const row = await webhookRow(c);
    // Paused by hand: no failure to show for it.
    await db.update(webhooks).set({ disabledAt: new Date(), nextAttemptAt: null, lastError: null }).where(eq(webhooks.id, row.id));
    return c.json({ webhook: (await listWebhooks(row.workspaceId)).find((info) => info.id === row.id)! });
  });

  // Sends a delivery without changes now, and says what the address answered.
  app.post("/api/webhooks/:webhookId/test", async (c) => {
    const row = await webhookRow(c);
    return c.json(await deps.webhooks.test(row));
  });
}
