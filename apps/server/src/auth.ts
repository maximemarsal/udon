import { randomBytes } from "node:crypto";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { Db } from "./db";
import { account, session, user, verification } from "./db/schema";

/** Origins served by the host the request was addressed to: same-origin requests only. */
function sameHostOrigins(request: Request | undefined): string[] {
  const host = request?.headers.get("x-forwarded-host") ?? request?.headers.get("host");
  return host ? [`http://${host}`, `https://${host}`] : [];
}

/**
 * Refuses requests a browser sends on behalf of another site. Browsers put an Origin on every
 * write and on every WebSocket handshake; tools that send none are not acting for a web page.
 */
export function isTrustedOrigin(headers: Headers, appUrl: string | null): boolean {
  const origin = headers.get("origin");
  if (!origin) return true;
  if (appUrl) return origin === new URL(appUrl).origin;
  const host = headers.get("x-forwarded-host") ?? headers.get("host");
  return Boolean(host) && (origin === `http://${host}` || origin === `https://${host}`);
}

/**
 * Header in which the server writes the address a request comes from, for sign-in rate limiting.
 * It never comes from the client: `clientAddress` in app.ts overwrites whatever was sent.
 */
export const CLIENT_IP_HEADER = "x-client-ip";

/** How long a link to reset a password works. */
export const RESET_PASSWORD_TTL_S = 60 * 60;

export interface AuthOptions {
  secret: string;
  appUrl: string | null;
  /**
   * Sends someone the token that lets them choose a new password. Without it, nobody can ask for
   * one: the operator gives a link by hand (`udon reset-password`).
   */
  sendPasswordReset?: (user: { id: string; email: string }, token: string) => Promise<void>;
}

export function createAuth(db: Db, options: AuthOptions) {
  const { sendPasswordReset } = options;
  return betterAuth({
    secret: options.secret,
    ...(options.appUrl ? { baseURL: options.appUrl } : {}),
    database: drizzleAdapter(db, { provider: "pg", schema: { user, session, account, verification } }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      resetPasswordTokenExpiresIn: RESET_PASSWORD_TTL_S,
      // Whoever had the old password, or a session opened with it, is out once it changes.
      revokeSessionsOnPasswordReset: true,
      ...(sendPasswordReset ? { sendResetPassword: ({ user, token }) => sendPasswordReset(user, token) } : {}),
    },
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    trustedOrigins: (request) => (options.appUrl ? [options.appUrl] : sameHostOrigins(request)),
    advanced: { ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] } },
    telemetry: { enabled: false },
  });
}

export type Auth = ReturnType<typeof createAuth>;

export async function getSessionUser(auth: Auth, headers: Headers) {
  const result = await auth.api.getSession({ headers });
  return result?.user ?? null;
}

/**
 * A token to choose a new password, made without any mail: the operator hands the link over
 * (`udon reset-password`). Null when no account has this address.
 */
export async function passwordResetToken(auth: Auth, email: string): Promise<string | null> {
  const context = await auth.$context;
  const found = await context.internalAdapter.findUserByEmail(email.trim().toLowerCase());
  if (!found) return null;
  const token = randomBytes(24).toString("base64url");
  await context.internalAdapter.createVerificationValue({
    value: found.user.id,
    identifier: `reset-password:${token}`,
    expiresAt: new Date(Date.now() + RESET_PASSWORD_TTL_S * 1000),
  });
  return token;
}
