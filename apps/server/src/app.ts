import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { APP_NAME, newId, positionBetween, type Op, type PageFormat, type Role } from "@app/shared";
import { txSchema } from "@app/shared/schema";
import type { HttpBindings } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { and, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import { isAPIError } from "better-auth/api";
import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import { getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { CLIENT_IP_HEADER, getSessionUser, isTrustedOrigin, passwordResetToken, type Auth } from "./auth";
import type { Collab } from "./collab";
import type { Config } from "./config";
import type { Db, DbTx } from "./db";
import { apiKeys, invites, members, pages, userSettings, webhooks, workspaces } from "./db/schema";
import { ApiError } from "./errors";
import type { FileStore } from "./storage";
import { registerFeatures } from "./features";
import { clientAddress, idParam, jsonBody, requireUser } from "./features/http";
import { createWorkspace } from "./features/workspaces";
import type { Hub } from "./hub";
import { findValidInvite, hasWorkspace, usableInvites, INVITE_COOKIE, INVITE_COOKIE_MAX_AGE_S, INVITE_HEADER } from "./invites";
import { registerLocalRoutes } from "./local";
import { MAIL_ADDRESS } from "./mail/smtp";
import { languageOf, type Mailer } from "./mail/outbox";
import { invitationMail, testMail } from "./mail/templates";
import type { Webhooks } from "./webhooks";
import { canRead, findPublicPage, isAdmin, memberRole, pageAccess } from "./permissions";
import {
  databaseRows,
  databaseSnapshot,
  executeAsServer,
  executeTx,
  listMembers,
  narrowingGrantOps,
  readGrantOps,
  trashedPages,
  unnameOps,
  workspaceSnapshot,
} from "./store";

export interface Deps {
  db: Db;
  auth: Auth;
  hub: Hub;
  /** The live page bodies, for features that read or rewrite a document (history). */
  collab: Pick<Collab, "hocuspocus">;
  config: Pick<Config, "webDist" | "appUrl"> & Partial<Pick<Config, "google">> & { dataDir: string | null; trustProxy?: boolean };
  /** Where the content of uploaded files is kept. */
  files: FileStore;
  /** The token of the running server's lock, for the `udon` command; `null` when it takes none. */
  localToken?: () => string | null;
  /** Sends the journal to the workspaces' webhooks. */
  webhooks: Webhooks;
  /** Sends mails, when the instance is set up for it. */
  mailer: Mailer;
}

const uuid = z.uuid();
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Invitations one person may send by mail in an hour: a team brought in at once, not a mailing. */
const MAILED_INVITES_PER_HOUR = 50;
/** Largest request body accepted. A transaction of ordinary edits is a few kilobytes. */
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/**
 * Cookie that lets the anonymous reader of a public page load the files it shows.
 * It is only sent to the file routes, and the browser never exposes it to scripts.
 */
export const PUBLIC_COOKIE = "public_token";
const PUBLIC_COOKIE_MAX_AGE = 24 * 60 * 60;
/** Roles from least to most: an invitation may raise a role, never lower it. */
const ROLE_RANK: Record<Role, number> = { guest: 0, member: 1, admin: 2, owner: 3 };

export function createApp(deps: Deps): Hono {
  const { db, auth, hub } = deps;
  const app = new Hono();

  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json({ error: error.message, ...("field" in error ? { field: error.field } : {}) }, error.status);
    // The authentication library's refusals, from the routes that call it: its code and message, as its own routes answer.
    if (isAPIError(error)) return c.json(error.body ?? {}, error.statusCode as ContentfulStatusCode);
    console.error(error);
    return c.json({ error: "Erreur interne." }, 500);
  });

  // A database of thousands of rows is tens of megabytes of JSON, a tenth of that compressed.
  // Uploaded files are left as they are: most are compressed already, and they are read in ranges.
  const compressor = compress();
  // Backups come gzipped already.
  app.use("*", (c, next) => (c.req.path.startsWith("/api/files/") || c.req.path.startsWith("/api/local/") ? next() : compressor(c, next)));

  app.use("/api/*", async (c, next) => {
    if (!SAFE_METHODS.has(c.req.method) && !isTrustedOrigin(c.req.raw.headers, deps.config.appUrl)) {
      throw new ApiError(403, "Origine non autorisée.");
    }
    await next();
  });
  const limitBody = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: () => {
      throw new ApiError(413, "Requête trop volumineuse.");
    },
  });
  // File uploads and imports carry their own, larger limits.
  app.use("/api/*", (c, next) => (/^\/api\/workspaces\/[^/]+\/(files|import\/notion)$/.test(c.req.path) ? next() : limitBody(c, next)));

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.get("/api/instance", async (c) =>
    c.json({
      name: APP_NAME,
      setupRequired: !(await hasWorkspace(db)),
      mail: deps.mailer.enabled,
      google: Boolean(deps.config.google),
    }),
  );

  // Once the instance has a workspace, creating an account requires an invitation. The
  // authentication library checks it for every way of creating one (`accountGate`); this answers
  // the form sooner, before the password is hashed.
  app.post("/api/auth/sign-up/email", async (c, next) => {
    if (!(await hasWorkspace(db))) return next();
    const token = c.req.header(INVITE_HEADER);
    if (!token || !(await findValidInvite(db, token))) throw new ApiError(403, "Une invitation valide est nécessaire pour créer un compte.");
    await next();
  });

  app.on(["GET", "POST"], "/api/auth/*", async (c) => {
    // The authentication library limits attempts per address: give it the real one, never the client's claim.
    const headers = new Headers(c.req.raw.headers);
    const address = clientAddress(c, deps.config.trustProxy ?? false);
    if (address) headers.set(CLIENT_IP_HEADER, address);
    else headers.delete(CLIENT_IP_HEADER);
    const response = await auth.handler(new Request(c.req.raw, { headers }));
    // Back from Google, the invitation has done its work, used or not: it is not kept for a later account.
    if (c.req.path.startsWith("/api/auth/callback/") && getCookie(c, INVITE_COOKIE) !== undefined) {
      const cleared = new Response(response.body, response);
      cleared.headers.append("set-cookie", `${INVITE_COOKIE}=; Path=/api/auth; Max-Age=0; HttpOnly; SameSite=Lax${securedRequest(c) ? "; Secure" : ""}`);
      return cleared;
    }
    return response;
  });

  app.get("/api/me", async (c) => {
    const user = await requireUser(deps, c);
    const rows = await db
      .select({ id: workspaces.id, name: workspaces.name, role: members.role })
      .from(members)
      .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
      .where(eq(members.userId, user.id));
    const [settings] = await db.select().from(userSettings).where(eq(userSettings.userId, user.id)).limit(1);
    return c.json({
      user: { id: user.id, name: user.name, email: user.email, image: user.image ?? null, twoFactorEnabled: user.twoFactorEnabled === true },
      workspaces: rows.map((row) => ({ ...row, role: row.role as Role })),
      settings: { language: settings?.language ?? null, emailNotifications: settings?.emailNotifications ?? true },
    });
  });

  // A first password, for an account created with Google. One that has a password changes it by
  // giving the current one (`/api/auth/change-password`).
  app.post("/api/me/password", async (c) => {
    await requireUser(deps, c);
    const { newPassword } = await jsonBody(c, z.object({ newPassword: z.string() }));
    await auth.api.setPassword({ body: { newPassword }, headers: c.req.raw.headers });
    return c.json({ ok: true });
  });

  // What someone chooses for themselves. The interface sends its language when it starts: mails follow it.
  app.post("/api/me/settings", async (c) => {
    const user = await requireUser(deps, c);
    const input = await jsonBody(c, z.object({ language: z.enum(["fr", "en"]).optional(), emailNotifications: z.boolean().optional() }));
    const values = { ...input, updatedAt: new Date() };
    await db.insert(userSettings).values({ userId: user.id, ...values }).onConflictDoUpdate({ target: userSettings.userId, set: values });
    return c.json({ ok: true });
  });

  // Sends a mail to whoever asks, at once: the answer of the mail server comes back as it is, for an
  // administrator setting the instance up, of the workspace it was set up with. Anyone else, the
  // owner of a workspace made since included, learns nothing from it.
  let lastTest = 0;
  app.post("/api/mail/test", async (c) => {
    const user = await requireUser(deps, c);
    const [first] = await db.select({ id: workspaces.id }).from(workspaces).orderBy(workspaces.createdAt, workspaces.id).limit(1);
    const [admin] = first
      ? await db
          .select({ role: members.role })
          .from(members)
          .where(and(eq(members.userId, user.id), eq(members.workspaceId, first.id), sql`${members.role} in ('owner', 'admin')`))
          .limit(1)
      : [];
    if (!admin) throw new ApiError(403, "Seuls les administrateurs peuvent envoyer un e-mail d'essai.");
    if (!deps.mailer.enabled || !deps.config.appUrl) throw new ApiError(409, "Aucun serveur d'envoi d'e-mails n'est configuré.");
    if (Date.now() - lastTest < 5_000) throw new ApiError(429, "Patientez quelques secondes avant un nouvel essai.");
    lastTest = Date.now();
    try {
      await deps.mailer.sendNow({ to: user.email, ...testMail(await languageOf(db, user.id), deps.config.appUrl) });
      return c.json({ ok: true, to: user.email });
    } catch (error) {
      return c.json({ ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  });

  // First run: the first account creates the workspace and owns it.
  app.post("/api/setup", async (c) => {
    const user = await requireUser(deps, c);
    const input = await jsonBody(c, z.object({ workspaceName: z.string().trim().min(1).max(100) }));
    const workspace = await createWorkspace(db, hub, user.id, input.workspaceName, async (trx) => {
      await trx.execute(sql`select pg_advisory_xact_lock(1)`);
      const [existing] = await trx.select({ id: workspaces.id }).from(workspaces).limit(1);
      if (existing) throw new ApiError(409, "Cette instance est déjà configurée.");
    });
    return c.json({ workspace });
  });

  const requireMember = async (c: Context) => {
    const user = await requireUser(deps, c);
    const workspaceId = idParam(c, "workspaceId");
    const role = await memberRole(db, user.id, workspaceId);
    if (!role) throw new ApiError(404, "Espace introuvable.");
    return { user, workspaceId, role };
  };

  const requireAdmin = async (c: Context) => {
    const found = await requireMember(c);
    if (!isAdmin(found.role)) throw new ApiError(403, "Seuls les administrateurs gèrent les membres et les invitations.");
    return found;
  };

  // An invitation makes a member, or a guest who sees only the page it names.
  app.post("/api/workspaces/:workspaceId/invites", async (c) => {
    const { user, workspaceId } = await requireAdmin(c);
    const input = await jsonBody(
      c,
      z.object({
        role: z.enum(["member", "guest"]).default("member"),
        pageId: uuid.nullable().default(null),
        singleUse: z.boolean().default(false),
        /** Sends the invitation to this address; it then works once. */
        email: z.string().trim().toLowerCase().max(254).regex(MAIL_ADDRESS).nullable().default(null),
      }),
      {},
    );
    if (input.role === "guest" && !input.pageId) throw new ApiError(400, "Une invitation d'invité doit désigner une page.");
    let pageTitle: string | null = null;
    if (input.pageId) {
      const [page] = await db
        .select({ databaseId: pages.databaseId, title: pages.title })
        .from(pages)
        .where(and(eq(pages.id, input.pageId), eq(pages.workspaceId, workspaceId)))
        .limit(1);
      if (!page) throw new ApiError(404, "Page introuvable.");
      if (page.databaseId) throw new ApiError(400, "Une ligne se partage par sa base de données.");
      pageTitle = page.title;
    }
    const appUrl = deps.config.appUrl;
    if (input.email && (!deps.mailer.enabled || !appUrl)) throw new ApiError(409, "Aucun serveur d'envoi d'e-mails n'est configuré.");
    if (input.email) {
      // The instance's mail server sends them: a stolen session would otherwise send its spam through it.
      const [sent] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(invites)
        .where(and(eq(invites.createdBy, user.id), isNotNull(invites.email), gt(invites.createdAt, new Date(Date.now() - 60 * 60_000))));
      if ((sent?.count ?? 0) >= MAILED_INVITES_PER_HOUR) throw new ApiError(429, "Trop d'invitations envoyées par e-mail : réessayez dans une heure.");
    }
    const token = randomBytes(24).toString("base64url");
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
    // A link sent to one address is for that person only.
    const singleUse = input.singleUse || input.email !== null;
    await db.insert(invites).values({ token, workspaceId, role: input.role, pageId: input.pageId, singleUse, email: input.email, createdBy: user.id, expiresAt });
    if (input.email && appUrl) {
      const [workspace] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
      // Written in the inviter's language: nothing is known yet of the person invited.
      const language = await languageOf(db, user.id);
      const mail = invitationMail(language, {
        inviter: user.name,
        workspace: workspace?.name ?? "",
        link: `${appUrl}/invite/${token}`,
        pageTitle: input.role === "guest" ? pageTitle || (language === "fr" ? "Sans titre" : "Untitled") : null,
        expiresAt,
      });
      await deps.mailer.queue({ to: input.email, ...mail, expiresAt });
    }
    return c.json({ token, expiresAt: expiresAt.toISOString() });
  });

  // Invitations that still work, with their links: an administrator can copy one again or revoke it.
  app.get("/api/workspaces/:workspaceId/invites", async (c) => {
    const { workspaceId } = await requireAdmin(c);
    const rows = await db
      .select({
        token: invites.token,
        role: invites.role,
        pageId: invites.pageId,
        pageTitle: pages.title,
        singleUse: invites.singleUse,
        email: invites.email,
        createdAt: invites.createdAt,
        expiresAt: invites.expiresAt,
      })
      .from(invites)
      .leftJoin(pages, eq(pages.id, invites.pageId))
      .where(and(eq(invites.workspaceId, workspaceId), usableInvites(null)))
      .orderBy(invites.createdAt);
    return c.json({
      invites: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString(), expiresAt: row.expiresAt.toISOString() })),
    });
  });

  app.delete("/api/workspaces/:workspaceId/invites/:token", async (c) => {
    const { workspaceId } = await requireAdmin(c);
    await db
      .update(invites)
      .set({ revokedAt: new Date() })
      .where(and(eq(invites.token, c.req.param("token")), eq(invites.workspaceId, workspaceId), isNull(invites.revokedAt)));
    return c.json({ ok: true });
  });

  app.get("/api/invites/:token", async (c) => {
    // The account a single-use link created still sees it, to accept it.
    const viewer = await getSessionUser(auth, c.req.raw.headers);
    const invite = await findValidInvite(db, c.req.param("token"), viewer?.id ?? null);
    if (!invite) throw new ApiError(404, "Invitation invalide ou expirée.");
    const [page] = invite.pageId ? await db.select({ title: pages.title }).from(pages).where(eq(pages.id, invite.pageId)).limit(1) : [];
    return c.json({ workspaceName: invite.workspaceName, role: invite.role as Role, pageId: invite.pageId, pageTitle: page?.title ?? null });
  });

  // Whether cookies are to travel only encrypted: by the address the instance is reached at, or, without
  // one, by the request itself, through a proxy only when the proxy is trusted to say so.
  const securedRequest = (c: Context) =>
    deps.config.appUrl
      ? deps.config.appUrl.startsWith("https:")
      : new URL(c.req.url).protocol === "https:" || (deps.config.trustProxy === true && c.req.header("x-forwarded-proto") === "https");

  // Before leaving for Google: the invitation goes in a cookie that only the authentication routes
  // receive, for the account created on the way back. The browser sends it back from Google's
  // redirect (a top-level navigation), never from another site's request.
  app.post("/api/invites/:token/google", async (c) => {
    const token = c.req.param("token");
    if (!deps.config.google) throw new ApiError(409, "La connexion avec Google n'est pas configurée sur ce serveur.");
    if (!(await findValidInvite(db, token))) throw new ApiError(404, "Invitation invalide ou expirée.");
    setCookie(c, INVITE_COOKIE, token, {
      path: "/api/auth",
      httpOnly: true,
      sameSite: "Lax",
      secure: securedRequest(c),
      maxAge: INVITE_COOKIE_MAX_AGE_S,
    });
    return c.json({ ok: true });
  });

  app.post("/api/invites/:token/accept", async (c) => {
    const user = await requireUser(deps, c);
    const token = c.req.param("token");
    // Read once to know which workspace to lock, and again under the lock, which decides.
    const invite = await findValidInvite(db, token, user.id);
    if (!invite) throw new ApiError(404, "Invitation invalide ou expirée.");
    // Joining and opening the page happen together or not at all, in the name of whoever invited.
    await executeAsServer(db, hub, invite.createdBy, invite.workspaceId, async (trx) => {
      // Transactions of a workspace run one at a time: two people cannot use a single-use invitation at once.
      if (!(await findValidInvite(trx, token, user.id))) throw new ApiError(404, "Invitation invalide ou expirée.");
      if (invite.singleUse) await trx.update(invites).set({ usedAt: new Date() }).where(eq(invites.token, token));
      const role = invite.role as Role;
      const current = await memberRole(trx, user.id, invite.workspaceId);
      let narrowing: Op[] = [];
      if (!current) {
        await trx.insert(members).values({ workspaceId: invite.workspaceId, userId: user.id, role });
      } else if (ROLE_RANK[role] > ROLE_RANK[current]) {
        // An invitation never demotes; one that gives more, a guest invited as a member, promotes.
        await trx.update(members).set({ role }).where(and(eq(members.workspaceId, invite.workspaceId), eq(members.userId, user.id)));
        if (current === "guest") narrowing = await narrowingGrantOps(trx, invite.workspaceId, user.id, role);
      }
      const opening = invite.pageId ? await readGrantOps(trx, { workspaceId: invite.workspaceId, id: invite.pageId }, user.id) : [];
      return [...narrowing, ...opening];
    });
    // Everyone reloads the list of people, which the journal does not carry.
    void hub.accessChanged(invite.workspaceId);
    return c.json({ workspaceId: invite.workspaceId, pageId: invite.pageId });
  });

  app.get("/api/workspaces/:workspaceId/snapshot", async (c) => {
    const { user, workspaceId, role } = await requireMember(c);
    return c.json(await workspaceSnapshot(db, workspaceId, { userId: user.id, role }));
  });

  app.get("/api/workspaces/:workspaceId/members", async (c) => {
    const { user, workspaceId, role } = await requireMember(c);
    return c.json({ members: await listMembers(db, workspaceId, { userId: user.id, role }) });
  });

  /**
   * Gives someone a role, or removes them when `nextRole` is null. Owners decide about owners;
   * administrators about everybody else. It runs as a transaction of the workspace, which makes
   * the count of owners reliable (a workspace never ends up without one) and puts what a removal
   * changes in the sharing settings in the journal, where every client finds it.
   */
  const changeMember = async (c: Context, nextRole: Role | null) => {
    const user = await requireUser(deps, c);
    const workspaceId = idParam(c, "workspaceId");
    const targetId = c.req.param("userId") ?? "";
    const prepare = async (trx: DbTx) => {
      const actorRole = await memberRole(trx, user.id, workspaceId);
      if (!actorRole) throw new ApiError(404, "Espace introuvable.");
      const leaving = nextRole === null && targetId === user.id;
      if (!isAdmin(actorRole) && !leaving) throw new ApiError(403, "Seuls les administrateurs gèrent les membres et les invitations.");
      const targetRole = await memberRole(trx, targetId, workspaceId);
      if (!targetRole) throw new ApiError(404, "Cette personne ne fait pas partie de l'espace.");
      if ((targetRole === "owner" || nextRole === "owner") && actorRole !== "owner") {
        throw new ApiError(403, "Seul un propriétaire peut modifier le rôle d'un propriétaire.");
      }
      if (targetRole === "owner" && nextRole !== "owner") {
        const owners = await trx.select({ userId: members.userId }).from(members).where(and(eq(members.workspaceId, workspaceId), eq(members.role, "owner")));
        if (owners.length <= 1) throw new ApiError(409, "L'espace doit garder au moins un propriétaire.");
      }
      const target = and(eq(members.workspaceId, workspaceId), eq(members.userId, targetId));
      // Invitations go with the right to make them: someone removed could otherwise come back
      // through a link of their own.
      // So do keys of the API and webhooks: invited again, they would otherwise speak for them once more.
      if (isAdmin(targetRole) && !isAdmin(nextRole)) {
        await trx
          .update(invites)
          .set({ revokedAt: new Date() })
          .where(and(eq(invites.workspaceId, workspaceId), eq(invites.createdBy, targetId), isNull(invites.revokedAt)));
        await trx.delete(apiKeys).where(and(eq(apiKeys.workspaceId, workspaceId), eq(apiKeys.userId, targetId)));
        await trx
          .update(webhooks)
          .set({ disabledAt: new Date(), nextAttemptAt: null, lastError: "creator" })
          .where(and(eq(webhooks.workspaceId, workspaceId), eq(webhooks.createdBy, targetId), isNull(webhooks.disabledAt)));
      }
      if (nextRole) {
        const ops = targetRole === "guest" && nextRole !== "guest" ? await narrowingGrantOps(trx, workspaceId, targetId, nextRole) : [];
        await trx.update(members).set({ role: nextRole }).where(target);
        return ops;
      }
      await trx.delete(members).where(target);
      // Their name leaves every sharing setting too: invited again later, they start from nothing.
      return unnameOps(trx, workspaceId, targetId);
    };
    // Someone removed is not sent what their removal changes.
    await executeAsServer(db, hub, user.id, workspaceId, prepare, { unseenBy: nextRole ? undefined : targetId });
    hub.setRole(workspaceId, targetId, nextRole);
    // Everyone reloads the list of people, and the person concerned what they may now see.
    void hub.accessChanged(workspaceId);
    return c.json({ ok: true });
  };

  app.post("/api/workspaces/:workspaceId/members/:userId", async (c) => {
    const input = await jsonBody(c, z.object({ role: z.enum(["owner", "admin", "member", "guest"]) }));
    return changeMember(c, input.role);
  });

  // Removing someone from the workspace; anyone may also leave by removing themselves.
  app.delete("/api/workspaces/:workspaceId/members/:userId", (c) => changeMember(c, null));

  app.get("/api/workspaces/:workspaceId/trash", async (c) => {
    const { user, workspaceId } = await requireMember(c);
    return c.json({ pages: await trashedPages(db, workspaceId, user.id) });
  });

  // A public link: the page it names and nothing else, readable without an account.
  app.get("/api/public/:token", async (c) => {
    const token = c.req.param("token");
    const page = await findPublicPage(db, token);
    if (!page) throw new ApiError(404, "Page introuvable.");
    setCookie(c, PUBLIC_COOKIE, token, {
      path: "/api/files",
      httpOnly: true,
      sameSite: "Lax",
      secure: securedRequest(c),
      maxAge: PUBLIC_COOKIE_MAX_AGE,
    });
    c.header("cache-control", "no-store");
    c.header("referrer-policy", "no-referrer");
    // Only what the page shows leaves: no sharing settings, no people, no position in the workspace.
    return c.json({
      page: { id: page.id, kind: page.kind, title: page.title, icon: page.icon, cover: page.cover, format: publicFormat(page.format), updatedAt: page.updatedAt },
    });
  });

  const readableDatabase = async (c: Context) => {
    const user = await requireUser(deps, c);
    const found = await pageAccess(db, user.id, idParam(c, "databaseId"));
    if (!found || !canRead(found.access) || found.page.kind !== "database") throw new ApiError(404, "Base introuvable.");
    return found.page;
  };

  app.get("/api/databases/:databaseId/snapshot", async (c) => c.json(await databaseSnapshot(db, await readableDatabase(c))));

  // Asked again for every page: access may have been withdrawn while the rows were coming.
  app.get("/api/databases/:databaseId/rows", async (c) => {
    const database = await readableDatabase(c);
    return c.json(await databaseRows(db, database.id, c.req.query("after") ?? ""));
  });

  app.get("/api/pages/:pageId", async (c) => {
    const user = await requireUser(deps, c);
    const found = await pageAccess(db, user.id, idParam(c, "pageId"));
    if (!found || !canRead(found.access)) throw new ApiError(404, "Page introuvable.");
    return c.json({ page: found.page });
  });

  app.post("/api/tx", async (c) => {
    const user = await requireUser(deps, c);
    const parsed = txSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw new ApiError(400, "Transaction invalide.");
    return c.json(await executeTx(db, hub, user.id, parsed.data));
  });

  registerFeatures(app, deps);
  registerLocalRoutes(app, {
    db,
    files: deps.files,
    token: deps.localToken ?? (() => null),
    spoolDir: deps.config.dataDir ?? undefined,
    resetToken: (email) => passwordResetToken(auth, email),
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

/** The layout of a page as a visitor of its public link sees it: the lock concerns only those who edit. */
function publicFormat(format: PageFormat | undefined): PageFormat | undefined {
  if (!format) return undefined;
  const { locked: _locked, ...shown } = format;
  return Object.keys(shown).length ? shown : undefined;
}
