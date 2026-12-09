import type { ID } from "@app/shared";
import type { HttpBindings } from "@hono/node-server";
import type { Context } from "hono";
import { z } from "zod";
import type { Deps } from "../app";
import { getSessionUser } from "../auth";
import { ApiError } from "../errors";
import { canRead, pageAccess, workspaceAccess, type Access } from "../permissions";

const uuid = z.uuid();

/** Stands for the name of someone whose account no longer exists. */
export const UNKNOWN_PERSON = "Compte supprimé";

export function idParam(c: Context, name: string): ID {
  const parsed = uuid.safeParse(c.req.param(name));
  if (!parsed.success) throw new ApiError(404, "Introuvable.");
  return parsed.data;
}

/** Reads the JSON body. `whenEmpty` stands for a request sent without one, where every field is optional. */
export async function jsonBody<T>(c: Context, schema: z.ZodType<T>, whenEmpty: unknown = null): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => whenEmpty));
  if (!parsed.success) throw new ApiError(400, "Requête invalide.");
  return parsed.data;
}

export async function requireUser(deps: Deps, c: Context) {
  const user = await getSessionUser(deps.auth, c.req.raw.headers);
  if (!user) throw new ApiError(401, "Connexion requise.");
  return user;
}

/** The page named in the route, for someone who may at least read it. Unreadable and missing look the same. */
export async function requirePage(deps: Deps, c: Context, userId: ID, name = "pageId") {
  const found = await pageAccess(deps.db, userId, idParam(c, name));
  if (!found || !canRead(found.access)) throw new ApiError(404, "Page introuvable.");
  return found;
}

export async function requireWorkspace(deps: Deps, c: Context, userId: ID): Promise<{ workspaceId: ID; access: Access }> {
  const workspaceId = idParam(c, "workspaceId");
  const access = await workspaceAccess(deps.db, userId, workspaceId);
  if (!canRead(access)) throw new ApiError(404, "Espace introuvable.");
  return { workspaceId, access };
}

/**
 * The address a request comes from, for rate limiting. Headers are written by whoever sends the
 * request, so they count only when the operator says a reverse proxy stands in front, and then
 * only the last entry of `X-Forwarded-For`: the one that proxy added itself.
 */
export function clientAddress(c: Context, trustProxy: boolean): string | null {
  if (trustProxy) {
    const forwarded = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim();
    if (forwarded) return forwarded;
  }
  return (c.env as Partial<HttpBindings> | undefined)?.incoming?.socket.remoteAddress ?? null;
}
