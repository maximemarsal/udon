import { newId, positionBetween, type ID, type Role } from "@app/shared";
import { and, eq, ne, sql } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";
import type { Deps } from "../app";
import type { Db, DbTx } from "../db";
import { files, members, workspaces } from "../db/schema";
import { ApiError } from "../errors";
import type { Hub } from "../hub";
import { isAdmin, memberRole } from "../permissions";
import { executeTx } from "../store";
import { idParam, jsonBody, requireUser } from "./http";

export const MAX_WORKSPACE_NAME = 100;
const workspaceName = z.string().trim().min(1).max(MAX_WORKSPACE_NAME);
/** Workspaces one person may own: as many as a business has teams or clients to keep apart, not a flood of them. */
const MAX_OWNED_WORKSPACES = 20;

/**
 * Makes a workspace owned by `userId`, with a first page to land on. The page is written by a
 * transaction like any other, so it is in the journal from the start.
 */
export async function createWorkspace(
  db: Db,
  hub: Hub,
  userId: ID,
  name: string,
  /** Runs inside the transaction that creates the workspace, before it: a check that may still refuse. */
  check?: (trx: DbTx) => Promise<void>,
): Promise<{ id: ID; name: string; role: Role }> {
  const id = newId();
  await db.transaction(async (trx) => {
    await check?.(trx);
    await trx.insert(workspaces).values({ id, name });
    await trx.insert(members).values({ workspaceId: id, userId, role: "owner" });
  });
  await executeTx(db, hub, userId, {
    workspaceId: id,
    txId: newId(),
    ops: [{ type: "page.create", id: newId(), parentId: null, kind: "page", title: "Bienvenue", icon: "👋", position: positionBetween(null, null) }],
  });
  return { id, name, role: "owner" };
}

/**
 * More workspaces on the same instance: one for each company, association or project, each with
 * its own people, pages and settings. Who may open one is someone the instance already trusts:
 * a member of a workspace, not only a guest invited to read a page.
 */
export function registerWorkspaceRoutes(app: Hono, deps: Deps): void {
  const { db, hub } = deps;

  app.post("/api/workspaces", async (c) => {
    const user = await requireUser(deps, c);
    const input = await jsonBody(c, z.object({ name: workspaceName }));
    const workspace = await createWorkspace(db, hub, user.id, input.name, async (trx) => {
      const [trusted] = await trx
        .select({ role: members.role })
        .from(members)
        .where(and(eq(members.userId, user.id), ne(members.role, "guest")))
        .limit(1);
      if (!trusted) throw new ApiError(403, "Seuls les membres d'un espace peuvent en créer un autre.");
      const [owned] = await trx
        .select({ count: sql<number>`count(*)::int` })
        .from(members)
        .where(and(eq(members.userId, user.id), eq(members.role, "owner")));
      if ((owned?.count ?? 0) >= MAX_OWNED_WORKSPACES) throw new ApiError(409, "Vous possédez déjà le nombre maximal d'espaces de travail.");
    });
    return c.json({ workspace }, 201);
  });

  app.patch("/api/workspaces/:workspaceId", async (c) => {
    const user = await requireUser(deps, c);
    const workspaceId = idParam(c, "workspaceId");
    const role = await memberRole(db, user.id, workspaceId);
    if (!role) throw new ApiError(404, "Espace introuvable.");
    if (!isAdmin(role)) throw new ApiError(403, "Seuls les administrateurs peuvent renommer l'espace.");
    const input = await jsonBody(c, z.object({ name: workspaceName }));
    await db.update(workspaces).set({ name: input.name }).where(eq(workspaces.id, workspaceId));
    // Every member reads the name again with their list of workspaces.
    void hub.accessChanged(workspaceId);
    return c.json({ ok: true });
  });

  // Deleting a workspace removes everything in it for everyone, at once: its owners only, who
  // confirm by typing its name.
  app.delete("/api/workspaces/:workspaceId", async (c) => {
    const user = await requireUser(deps, c);
    const workspaceId = idParam(c, "workspaceId");
    const input = await jsonBody(c, z.object({ name: z.string() }));
    const stored = await db.transaction(async (trx) => {
      // Every workspace is locked, in one order, so that two deleted at once do not both find the other still there.
      const all = await trx.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).orderBy(workspaces.id).for("update");
      const workspace = all.find((row) => row.id === workspaceId);
      const role = workspace ? await memberRole(trx, user.id, workspaceId) : null;
      if (!workspace || !role) throw new ApiError(404, "Espace introuvable.");
      if (role !== "owner") throw new ApiError(403, "Seul un propriétaire peut supprimer l'espace.");
      if (input.name.trim() !== workspace.name) throw new ApiError(400, "Le nom saisi n'est pas celui de l'espace.");
      // The last one stays: an instance without a workspace is one being set up, open to anyone
      // to create an account without an invitation and take it.
      if (all.length <= 1) throw new ApiError(409, "C'est le dernier espace de cette instance : il ne peut pas être supprimé.");
      const ids = await trx.select({ id: files.id }).from(files).where(eq(files.workspaceId, workspaceId));
      // Everything else in it goes with it (foreign keys).
      await trx.execute(sql`delete from ${workspaces} where ${workspaces.id} = ${workspaceId}`);
      return ids.map((row) => row.id);
    });
    // The content of its files is no longer reachable: removed when it can be, as a backup restored over it does.
    await Promise.all(stored.map((id) => deps.files.remove(id).catch(() => undefined)));
    // Those still connected find that they no longer belong to it.
    void hub.accessChanged(workspaceId);
    return c.json({ ok: true });
  });
}
