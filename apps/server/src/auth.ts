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

export function createAuth(db: Db, options: { secret: string; appUrl: string | null }) {
  return betterAuth({
    secret: options.secret,
    ...(options.appUrl ? { baseURL: options.appUrl } : {}),
    database: drizzleAdapter(db, { provider: "pg", schema: { user, session, account, verification } }),
    emailAndPassword: { enabled: true, minPasswordLength: 8 },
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
