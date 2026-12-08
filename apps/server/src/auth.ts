import { randomBytes } from "node:crypto";
import { APP_NAME } from "@app/shared";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { twoFactor as twoFactorPlugin } from "better-auth/plugins/two-factor";
import type { GoogleSettings } from "./config";
import { and, eq, like } from "drizzle-orm";
import type { Db } from "./db";
import { account, session, twoFactor, user, verification } from "./db/schema";
import type { AccountGate } from "./invites";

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
  /** Who may create an account. Without it, anybody may (tests of the library alone). */
  accountGate?: AccountGate;
  /** Lets people sign in with their Google account. Needs `appUrl`. */
  google?: GoogleSettings | null;
}

/** The headers of the request an authentication route runs for, when it runs for one. */
function requestHeaders(context: { headers?: Headers; request?: Request } | null | undefined): Headers | null {
  return context?.headers ?? context?.request?.headers ?? null;
}

export function createAuth(db: Db, options: AuthOptions) {
  const { sendPasswordReset, accountGate, google } = options;
  return betterAuth({
    appName: APP_NAME,
    secret: options.secret,
    ...(options.appUrl ? { baseURL: options.appUrl } : {}),
    database: drizzleAdapter(db, { provider: "pg", schema: { user, session, account, verification, twoFactor } }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      resetPasswordTokenExpiresIn: RESET_PASSWORD_TTL_S,
      // Whoever had the old password, or a session opened with it, is out once it changes.
      revokeSessionsOnPasswordReset: true,
      ...(sendPasswordReset ? { sendResetPassword: ({ user, token }) => sendPasswordReset(user, token) } : {}),
    },
    ...(google && options.appUrl
      ? {
          socialProviders: {
            google: {
              clientId: google.clientId,
              clientSecret: google.clientSecret,
              redirectURI: `${options.appUrl}/api/auth/callback/google`,
              // Somebody with several Google accounts picks one, rather than being signed in with the last used.
              prompt: "select_account" as const,
            },
          },
        }
      : {}),
    account: {
      accountLinking: {
        enabled: true,
        // Google has checked the address it gives. An existing account is joined to it only if its
        // own address was proven too: otherwise whoever created it with somebody else's address
        // would keep a way into it once that person signs in with Google. Such an account is
        // joined to Google from its settings, by someone signed in to both.
        trustedProviders: ["google"],
        requireLocalEmailVerified: true,
      },
    },
    databaseHooks: accountGate
      ? {
          user: {
            create: {
              before: async (_created, context) => {
                // Accounts created by the server itself, outside any request, are not gated.
                if (context) await accountGate.admit(requestHeaders(context));
              },
              after: async (created, context) => {
                if (context) await accountGate.created(created, requestHeaders(context));
              },
            },
          },
        }
      : undefined,
    plugins: [
      twoFactorPlugin({
        issuer: APP_NAME,
        // Ten codes of ten characters, each good once, for the day the phone is lost.
        backupCodeOptions: { amount: 10, length: 10 },
        // "Trust this device" keeps the code away for a month on that browser only.
        trustDeviceMaxAge: 30 * 24 * 60 * 60,
      }),
    ],
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    trustedOrigins: (request) => (options.appUrl ? [options.appUrl] : sameHostOrigins(request)),
    advanced: {
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      // The library skips its checks of origins and return addresses when it believes it runs under
      // tests: they stay on, so that tests see what production does.
      disableOriginCheck: false,
    },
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

/**
 * Turns off the authenticator app of an account, for somebody who lost both their phone and their
 * backup codes (`udon disable-2fa`): the password alone opens it again. Devices it trusted forget it.
 */
export async function disableTwoFactor(db: Db, email: string): Promise<"done" | "off" | "unknown"> {
  return db.transaction(async (trx) => {
    const [found] = await trx.select({ id: user.id, enabled: user.twoFactorEnabled }).from(user).where(eq(user.email, email.trim().toLowerCase())).limit(1);
    if (!found) return "unknown";
    const apps = await trx.delete(twoFactor).where(eq(twoFactor.userId, found.id)).returning({ id: twoFactor.id });
    await trx.update(user).set({ twoFactorEnabled: false, updatedAt: new Date() }).where(eq(user.id, found.id));
    await trx.delete(verification).where(and(like(verification.identifier, "trust-device-%"), eq(verification.value, found.id)));
    return found.enabled || apps.length > 0 ? "done" : "off";
  });
}
