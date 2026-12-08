import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { APIError } from "better-auth/api";
import type { ID } from "@app/shared";
import type { Db, DbTx } from "./db";
import { invites, user, workspaces } from "./db/schema";

/**
 * Cookie that carries an invitation through a sign-in with Google: the browser leaves for Google
 * and comes back to the authentication library, which is when the account gets created.
 */
export const INVITE_COOKIE = "udon_invite";
/** Long enough to choose a Google account, and no more. */
export const INVITE_COOKIE_MAX_AGE_S = 15 * 60;
/** Header in which the sign-up form gives the invitation it was opened from. */
export const INVITE_HEADER = "x-invite-token";

/**
 * An invitation still works while it is not expired, not revoked, and not used up. A single-use
 * one is claimed by the account created with it: from then on it works for that account only.
 */
export const usableInvites = (userId: ID | null) =>
  and(
    gt(invites.expiresAt, new Date()),
    isNull(invites.revokedAt),
    sql`not (${invites.singleUse} and ${invites.usedAt} is not null)`,
    userId === null ? isNull(invites.claimedBy) : sql`(${invites.claimedBy} is null or ${invites.claimedBy} = ${userId})`,
  );

export async function findValidInvite(db: Db | DbTx, token: string, userId: ID | null = null) {
  const [row] = await db
    .select({
      token: invites.token,
      workspaceId: invites.workspaceId,
      role: invites.role,
      pageId: invites.pageId,
      singleUse: invites.singleUse,
      email: invites.email,
      createdBy: invites.createdBy,
      workspaceName: workspaces.name,
    })
    .from(invites)
    .innerJoin(workspaces, eq(workspaces.id, invites.workspaceId))
    .where(and(eq(invites.token, token), usableInvites(userId)))
    .limit(1);
  return row ?? null;
}

export async function hasWorkspace(db: Db): Promise<boolean> {
  const [row] = await db.select({ id: workspaces.id }).from(workspaces).limit(1);
  return Boolean(row);
}

function cookieValue(header: string | null | undefined, name: string): string | null {
  for (const part of header?.split(";") ?? []) {
    const separator = part.indexOf("=");
    if (separator !== -1 && part.slice(0, separator).trim() === name) {
      try {
        return decodeURIComponent(part.slice(separator + 1).trim()) || null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** The invitation a request creates an account with: the sign-up form's header, or the cookie set before leaving for Google. */
export function inviteTokenOf(headers: Headers | null | undefined): string | null {
  return headers?.get(INVITE_HEADER) || cookieValue(headers?.get("cookie"), INVITE_COOKIE);
}

/**
 * Who may create an account, whatever the way (a password, Google): anybody while the instance has
 * no workspace, to set it up; afterwards, only someone holding a valid invitation.
 */
export function accountGate(db: Db) {
  return {
    async admit(headers: Headers | null): Promise<void> {
      if (!(await hasWorkspace(db))) return;
      const token = inviteTokenOf(headers);
      if (!token || !(await findValidInvite(db, token))) {
        throw new APIError("FORBIDDEN", { code: "INVITE_REQUIRED", message: "Une invitation valide est nécessaire pour créer un compte." });
      }
    },
    /**
     * A single-use invitation is claimed by the account it created: the same link cannot create a
     * second one. An invitation sent to an address proves the mailbox: an account created with it
     * under that address has it verified.
     */
    async created(account: { id: string; email: string }, headers: Headers | null): Promise<void> {
      const token = inviteTokenOf(headers);
      const invite = token ? await findValidInvite(db, token) : null;
      if (!token || !invite) return;
      if (invite.singleUse) await db.update(invites).set({ claimedBy: account.id }).where(and(eq(invites.token, token), isNull(invites.claimedBy)));
      if (invite.email && invite.email === account.email.toLowerCase()) {
        await db.update(user).set({ emailVerified: true }).where(eq(user.id, account.id));
      }
    },
  };
}

export type AccountGate = ReturnType<typeof accountGate>;
