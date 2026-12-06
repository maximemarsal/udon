import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { APP_NAME, newId, positionBetween, txSchema, type ID, type Role } from "@app/shared";
import { serveStatic } from "@hono/node-server/serve-static";
import { and, eq, gt, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { getSessionUser, isTrustedOrigin, type Auth } from "./auth";
import type { Config } from "./config";
import type { Db } from "./db";
import { invites, members, workspaces } from "./db/schema";
import { ApiError } from "./errors";
import type { Hub } from "./hub";
import { canRead, pageAccess, workspaceAccess } from "./permissions";
import { databaseSnapshot, executeTx, listMembers, trashedPages, workspaceSnapshot } from "./store";

export interface Deps {
  db: Db;
  auth: Auth;
  hub: Hub;
  config: Pick<Config, "webDist" | "appUrl">;
}

const uuid = z.uuid();
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Largest request body accepted. A transaction of ordinary edits is a few kilobytes. */
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function param(c: Context, name: string): ID {
  const parsed = uuid.safeParse(c.req.param(name));
  if (!parsed.success) throw new ApiError(404, "Introuvable.");
  return parsed.data;
}

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(400, "Requête invalide.");
  return parsed.data;
}

export async function findValidInvite(db: Db, token: string) {
  const [row] = await db
    .select({ token: invites.token, workspaceId: invites.workspaceId, role: invites.role, workspaceName: workspaces.name })
    .from(invites)
    .innerJoin(workspaces, eq(workspaces.id, invites.workspaceId))
    .where(and(eq(invites.token, token), gt(invites.expiresAt, new Date())))
    .limit(1);
  return row ?? null;
}

async function hasWorkspace(db: Db): Promise<boolean> {
  const [row] = await db.select({ id: workspaces.id }).from(workspaces).limit(1);
  return Boolean(row);
}

export function createApp(deps: Deps): Hono {
  const { db, auth, hub } = deps;
  const app = new Hono();

  const requireUser = async (c: Context) => {
    const user = await getSessionUser(auth, c.req.raw.headers);
    if (!user) throw new ApiError(401, "Connexion requise.");
    return user;
  };

  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json({ error: error.message }, error.status);
    console.error(error);
    return c.json({ error: "Erreur interne." }, 500);
  });

  app.use("/api/*", async (c, next) => {
    if (!SAFE_METHODS.has(c.req.method) && !isTrustedOrigin(c.req.raw.headers, deps.config.appUrl)) {
      throw new ApiError(403, "Origine non autorisée.");
    }
    await next();
  });
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: () => {
        throw new ApiError(413, "Requête trop volumineuse.");
      },
    }),
  );

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.get("/api/instance", async (c) => c.json({ name: APP_NAME, setupRequired: !(await hasWorkspace(db)) }));

  // Once the instance has a workspace, creating an account requires an invitation.
  app.post("/api/auth/sign-up/email", async (c, next) => {
    if (await hasWorkspace(db)) {
      const token = c.req.header("x-invite-token");
      if (!token || !(await findValidInvite(db, token))) {
        throw new ApiError(403, "Une invitation valide est nécessaire pour créer un compte.");
      }
    }
    await next();
  });

  app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));

  app.get("/api/me", async (c) => {
    const user = await requireUser(c);
    const rows = await db
      .select({ id: workspaces.id, name: workspaces.name, role: members.role })
      .from(members)
      .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
      .where(eq(members.userId, user.id));
    return c.json({
      user: { id: user.id, name: user.name, email: user.email, image: user.image ?? null },
      workspaces: rows.map((row) => ({ ...row, role: row.role as Role })),
    });
  });

  // First run: the first account creates the workspace and owns it.
  app.post("/api/setup", async (c) => {
    const user = await requireUser(c);
    const input = await body(c, z.object({ workspaceName: z.string().trim().min(1).max(100) }));
    const workspaceId = newId();
    await db.transaction(async (trx) => {
      await trx.execute(sql`select pg_advisory_xact_lock(1)`);
      const [existing] = await trx.select({ id: workspaces.id }).from(workspaces).limit(1);
      if (existing) throw new ApiError(409, "Cette instance est déjà configurée.");
      await trx.insert(workspaces).values({ id: workspaceId, name: input.workspaceName });
      await trx.insert(members).values({ workspaceId, userId: user.id, role: "owner" });
    });
    await executeTx(db, hub, user.id, {
      workspaceId,
      txId: newId(),
      ops: [
        {
          type: "page.create",
          id: newId(),
          parentId: null,
          kind: "page",
          title: "Bienvenue",
          icon: "👋",
          position: positionBetween(null, null),
        },
      ],
    });
    return c.json({ workspace: { id: workspaceId, name: input.workspaceName, role: "owner" as Role } });
  });

  app.post("/api/workspaces/:workspaceId/invites", async (c) => {
    const user = await requireUser(c);
    const workspaceId = param(c, "workspaceId");
    if ((await workspaceAccess(db, user.id, workspaceId)) !== "admin") {
      throw new ApiError(403, "Seuls les administrateurs peuvent inviter.");
    }
    const token = randomBytes(24).toString("base64url");
    await db.insert(invites).values({
      token,
      workspaceId,
      role: "member",
      createdBy: user.id,
      expiresAt: new Date(Date.now() + INVITE_TTL_MS),
    });
    return c.json({ token });
  });

  app.get("/api/invites/:token", async (c) => {
    const invite = await findValidInvite(db, c.req.param("token"));
    if (!invite) throw new ApiError(404, "Invitation invalide ou expirée.");
    return c.json({ workspaceName: invite.workspaceName });
  });

  app.post("/api/invites/:token/accept", async (c) => {
    const user = await requireUser(c);
    const invite = await findValidInvite(db, c.req.param("token"));
    if (!invite) throw new ApiError(404, "Invitation invalide ou expirée.");
    await db
      .insert(members)
      .values({ workspaceId: invite.workspaceId, userId: user.id, role: invite.role })
      .onConflictDoNothing();
    return c.json({ workspaceId: invite.workspaceId });
  });

  app.get("/api/workspaces/:workspaceId/snapshot", async (c) => {
    const user = await requireUser(c);
    const workspaceId = param(c, "workspaceId");
    if (!canRead(await workspaceAccess(db, user.id, workspaceId))) throw new ApiError(404, "Espace introuvable.");
    return c.json(await workspaceSnapshot(db, workspaceId));
  });

  app.get("/api/workspaces/:workspaceId/members", async (c) => {
    const user = await requireUser(c);
    const workspaceId = param(c, "workspaceId");
    if (!canRead(await workspaceAccess(db, user.id, workspaceId))) throw new ApiError(404, "Espace introuvable.");
    return c.json({ members: await listMembers(db, workspaceId) });
  });

  app.get("/api/workspaces/:workspaceId/trash", async (c) => {
    const user = await requireUser(c);
    const workspaceId = param(c, "workspaceId");
    if (!canRead(await workspaceAccess(db, user.id, workspaceId))) throw new ApiError(404, "Espace introuvable.");
    return c.json({ pages: await trashedPages(db, workspaceId) });
  });

  app.get("/api/databases/:databaseId/snapshot", async (c) => {
    const user = await requireUser(c);
    const found = await pageAccess(db, user.id, param(c, "databaseId"));
    if (!found || !canRead(found.access) || found.page.kind !== "database") throw new ApiError(404, "Base introuvable.");
    return c.json(await databaseSnapshot(db, found.page));
  });

  app.get("/api/pages/:pageId", async (c) => {
    const user = await requireUser(c);
    const found = await pageAccess(db, user.id, param(c, "pageId"));
    if (!found || !canRead(found.access)) throw new ApiError(404, "Page introuvable.");
    return c.json({ page: found.page });
  });

  app.post("/api/tx", async (c) => {
    const user = await requireUser(c);
    const parsed = txSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw new ApiError(400, "Transaction invalide.");
    return c.json(await executeTx(db, hub, user.id, parsed.data));
  });

  app.all("/api/*", () => {
    throw new ApiError(404, "Introuvable.");
  });

  // In production the same process serves the built front end, with history fallback.
  const webDist = deps.config.webDist;
  if (webDist && existsSync(path.join(webDist, "index.html"))) {
    app.use("/*", serveStatic({ root: webDist }));
    app.get("/*", serveStatic({ root: webDist, path: "index.html" }));
  }

  return app;
}
