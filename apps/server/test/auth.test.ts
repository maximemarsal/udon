import { createHmac } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { newId } from "@app/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { disableTwoFactor } from "../src/auth";
import { disableTwoFactorCommand } from "../src/cli";
import type { Config } from "../src/config";
import { invites, user } from "../src/db/schema";
import { startServer } from "../src/server";

const here = path.dirname(fileURLToPath(import.meta.url));
const appUrl = "http://udon.test";
const PASSWORD = "correct horse battery";

/** The code an authenticator app shows for the secret of an `otpauth://` address (RFC 6238). */
function totp(uri: string, at = Date.now()): string {
  const encoded = new URL(uri).searchParams.get("secret")!.replace(/=+$/, "").toUpperCase();
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of encoded) bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => Number.parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const digest = createHmac("sha1", key).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0xf;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** A session token as the session cookie carries it: signed with the instance's secret. */
async function signedToken(token: string): Promise<string> {
  const signature = createHmac("sha256", "test-secret-test-secret-test-secret").update(token).digest("base64");
  return encodeURIComponent(`${token}.${signature}`);
}

describe("accounts: two-step sign-in, Google, who may create an account", () => {
  let server: Awaited<ReturnType<typeof startServer>>;
  let base = "";
  let workspaceId = "";

  /** A browser: keeps its cookies as the server sets and removes them. */
  class Client {
    cookies = new Map<string, string>();
    userId = "";
    email: string;
    constructor(public name: string) {
      this.email = `${name}-${newId().slice(0, 8)}@example.test`;
    }
    async request<T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
      const response = await fetch(base + url, {
        method,
        redirect: "manual",
        headers: {
          origin: appUrl,
          cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      for (const line of response.headers.getSetCookie()) {
        const [pair, ...attributes] = line.split(";");
        const separator = pair!.indexOf("=");
        const name = pair!.slice(0, separator).trim();
        const value = pair!.slice(separator + 1).trim();
        const expired = attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute));
        if (!value || expired) this.cookies.delete(name);
        else this.cookies.set(name, value);
      }
      const text = await response.text();
      return { status: response.status, data: (text ? JSON.parse(text) : null) as T, headers: response.headers };
    }
    async signUp(inviteToken?: string) {
      const result = await this.request<{ user: { id: string } }>(
        "POST",
        "/api/auth/sign-up/email",
        { name: this.name, email: this.email, password: PASSWORD },
        inviteToken ? { "x-invite-token": inviteToken } : {},
      );
      this.userId = result.data.user.id;
    }
    signIn(password = PASSWORD) {
      return this.request<{ twoFactorRedirect?: boolean; twoFactorMethods?: string[] }>("POST", "/api/auth/sign-in/email", { email: this.email, password });
    }
    async signedIn(): Promise<boolean> {
      return (await this.request("GET", "/api/me")).status === 200;
    }
    async twoFactorEnabled(): Promise<boolean> {
      const [row] = await server.db.select({ enabled: user.twoFactorEnabled }).from(user).where(eq(user.id, this.userId));
      return row!.enabled;
    }
  }

  /** Signs a new browser in as `who`: the password, then the code when one is asked. */
  const browserOf = (who: Client) => {
    const browser = new Client(who.name);
    browser.email = who.email;
    browser.userId = who.userId;
    return browser;
  };

  const alice = new Client("alice");

  beforeAll(async () => {
    server = await startServer({
      port: 0,
      databaseUrl: process.env.TEST_DATABASE_URL ?? null,
      dataDir: null,
      appUrl,
      secret: "test-secret-test-secret-test-secret",
      migrationsDir: path.resolve(here, "../drizzle"),
      webDist: null,
      google: { clientId: "udon-test.apps.googleusercontent.com", clientSecret: "test-client-secret" },
    });
    base = `http://localhost:${server.port}`;
    await alice.signUp();
    workspaceId = (await alice.request<{ workspace: { id: string } }>("POST", "/api/setup", { workspaceName: "Atelier" })).data.workspace.id;
  });

  afterAll(async () => {
    await server.close();
  });

  describe("two-step sign-in", () => {
    const carol = new Client("carol");
    let uri = "";
    let backupCodes: string[] = [];

    beforeAll(async () => {
      const invite = await alice.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`);
      await carol.signUp(invite.data.token);
    });

    it("is set up with the password, and protects the account once a first code is confirmed", async () => {
      expect((await carol.request("POST", "/api/auth/two-factor/enable", { password: "not the password" })).status).toBe(400);
      const enabled = await carol.request<{ totpURI: string; backupCodes: string[] }>("POST", "/api/auth/two-factor/enable", { password: PASSWORD });
      expect(enabled.status).toBe(200);
      uri = enabled.data.totpURI;
      backupCodes = enabled.data.backupCodes;
      expect(new URL(uri).protocol).toBe("otpauth:");
      expect(new URL(uri).searchParams.get("issuer")).toBe("Udon");
      expect(backupCodes).toHaveLength(10);
      expect(new Set(backupCodes).size).toBe(10);
      // Until a code from the app is confirmed, a typo in the setup cannot lock anybody out.
      expect(await carol.twoFactorEnabled()).toBe(false);
      expect((await browserOf(carol).signIn()).data.twoFactorRedirect).toBeUndefined();

      expect((await carol.request("POST", "/api/auth/two-factor/verify-totp", { code: "000000" === totp(uri) ? "111111" : "000000" })).status).toBe(401);
      expect(await carol.twoFactorEnabled()).toBe(false);
      expect((await carol.request("POST", "/api/auth/two-factor/verify-totp", { code: totp(uri) })).status).toBe(200);
      expect(await carol.twoFactorEnabled()).toBe(true);
      // The browser that set it up stays signed in.
      expect(await carol.signedIn()).toBe(true);
    });

    it("asks for a code after the password, and opens nothing before it", async () => {
      const browser = browserOf(carol);
      const signIn = await browser.signIn();
      expect(signIn.status).toBe(200);
      expect(signIn.data).toEqual({ twoFactorRedirect: true, twoFactorMethods: ["totp"] });
      expect(await browser.signedIn()).toBe(false);

      expect((await browser.request("POST", "/api/auth/two-factor/verify-totp", { code: "12345" })).status).toBe(401);
      expect(await browser.signedIn()).toBe(false);
      expect((await browser.request("POST", "/api/auth/two-factor/verify-totp", { code: totp(uri) })).status).toBe(200);
      expect(await browser.signedIn()).toBe(true);

      // A code without the password first leads nowhere.
      const stranger = browserOf(carol);
      expect((await stranger.request("POST", "/api/auth/two-factor/verify-totp", { code: totp(uri) })).status).toBe(401);
      expect(await stranger.signedIn()).toBe(false);
    });

    it("takes a backup code instead, once", async () => {
      const browser = browserOf(carol);
      await browser.signIn();
      expect((await browser.request("POST", "/api/auth/two-factor/verify-backup-code", { code: backupCodes[0] })).status).toBe(200);
      expect(await browser.signedIn()).toBe(true);

      const again = browserOf(carol);
      await again.signIn();
      expect((await again.request("POST", "/api/auth/two-factor/verify-backup-code", { code: backupCodes[0] })).status).toBe(401);
      expect(await again.signedIn()).toBe(false);
      expect((await again.request("POST", "/api/auth/two-factor/verify-backup-code", { code: backupCodes[1] })).status).toBe(200);
      expect(await again.signedIn()).toBe(true);
    });

    it("skips the code for a month on a browser that asked to be trusted, and only there", async () => {
      const trusted = browserOf(carol);
      await trusted.signIn();
      await trusted.request("POST", "/api/auth/two-factor/verify-totp", { code: totp(uri), trustDevice: true });
      await trusted.request("POST", "/api/auth/sign-out", {});
      expect(await trusted.signedIn()).toBe(false);
      const back = await trusted.signIn();
      expect(back.data.twoFactorRedirect).toBeUndefined();
      expect(await trusted.signedIn()).toBe(true);

      expect((await browserOf(carol).signIn()).data.twoFactorRedirect).toBe(true);
    });

    it("gives new backup codes for the password, and the old ones stop working", async () => {
      const renewed = await carol.request<{ backupCodes: string[] }>("POST", "/api/auth/two-factor/generate-backup-codes", { password: PASSWORD });
      expect(renewed.status).toBe(200);
      const browser = browserOf(carol);
      await browser.signIn();
      expect((await browser.request("POST", "/api/auth/two-factor/verify-backup-code", { code: backupCodes[2] })).status).toBe(401);
      expect((await browser.request("POST", "/api/auth/two-factor/verify-backup-code", { code: renewed.data.backupCodes[0] })).status).toBe(200);
      backupCodes = renewed.data.backupCodes;
    });

    it("is turned off with the password only", async () => {
      expect((await carol.request("POST", "/api/auth/two-factor/disable", { password: "not the password" })).status).toBe(400);
      expect(await carol.twoFactorEnabled()).toBe(true);
      expect((await carol.request("POST", "/api/auth/two-factor/disable", { password: PASSWORD })).status).toBe(200);
      expect(await carol.twoFactorEnabled()).toBe(false);
      const browser = browserOf(carol);
      expect((await browser.signIn()).data.twoFactorRedirect).toBeUndefined();
      expect(await browser.signedIn()).toBe(true);
    });

    it("is turned off by the operator for somebody who lost their phone and their codes", async () => {
      await carol.request("POST", "/api/auth/two-factor/enable", { password: PASSWORD }).then(({ data }) =>
        carol.request("POST", "/api/auth/two-factor/verify-totp", { code: totp((data as { totpURI: string }).totpURI), trustDevice: true }),
      );
      expect(await carol.twoFactorEnabled()).toBe(true);
      expect(await disableTwoFactor(server.db, carol.email.toUpperCase())).toBe("done");
      expect(await carol.twoFactorEnabled()).toBe(false);
      expect((await browserOf(carol).signIn()).data.twoFactorRedirect).toBeUndefined();
      expect(await disableTwoFactor(server.db, carol.email)).toBe("off");
      expect(await disableTwoFactor(server.db, "nobody@example.test")).toBe("unknown");
    });
  });

  it("the command goes through the running server", async () => {
    const dave = new Client("dave");
    const invite = await alice.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`);
    await dave.signUp(invite.data.token);
    const enabled = await dave.request<{ totpURI: string }>("POST", "/api/auth/two-factor/enable", { password: PASSWORD });
    await dave.request("POST", "/api/auth/two-factor/verify-totp", { code: totp(enabled.data.totpURI) });
    expect(await dave.twoFactorEnabled()).toBe(true);
    // Without a data folder there is no lock: the command opens the database itself, which only a
    // server of its own can do on Postgres. The embedded case is covered by the backup tests' lock.
    if (!process.env.TEST_DATABASE_URL) return;
    const errors = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const config = { databaseUrl: process.env.TEST_DATABASE_URL, dataDir: "", appUrl, port: 0, migrationsDir: path.resolve(here, "../drizzle") } as unknown as Config;
      await disableTwoFactorCommand(config, dave.email);
      expect(String(errors.mock.calls.at(-1)?.[0])).toContain("est désactivée");
    } finally {
      errors.mockRestore();
    }
    expect(await dave.twoFactorEnabled()).toBe(false);
  });

  it("sets a first password only for an account that has none, and answers in the library's words", async () => {
    // Alice signed up with a password: the route refuses, with the library's code, not a server error.
    const refused = await alice.request<{ code?: string }>("POST", "/api/me/password", { newPassword: "another password" });
    expect(refused.status).toBe(400);
    expect(refused.data.code).toBe("PASSWORD_ALREADY_SET");
    expect((await new Client("nobody").request("POST", "/api/me/password", { newPassword: "another password" })).status).toBe(401);

    // An account created through Google has no password: give one such an account, then a password.
    const context = await server.auth.$context;
    const email = `kim-${newId().slice(0, 8)}@example.test`;
    const created = await context.internalAdapter.createUser({ name: "Kim", email, emailVerified: true }, { method: "oauth", oauth: { providerId: "google" } });
    await context.internalAdapter.createAccount({ userId: created.id, providerId: "google", accountId: `google-${newId()}` });
    const session = await context.internalAdapter.createSession(created.id);
    const kim = new Client("kim");
    kim.email = email;
    kim.userId = created.id;
    kim.cookies.set("better-auth.session_token", await signedToken(session.token));
    expect(await kim.signedIn()).toBe(true);
    expect((await kim.request("POST", "/api/me/password", { newPassword: "short" })).status).toBe(400);
    expect((await kim.request("POST", "/api/me/password", { newPassword: "kim's own password" })).status).toBe(200);
    expect((await browserOf(kim).signIn("kim's own password")).status).toBe(200);
  });

  describe("Google", () => {
    it("says it is there, and sends people to Google to come back to this instance", async () => {
      expect((await alice.request<{ google: boolean }>("GET", "/api/instance")).data.google).toBe(true);
      const browser = new Client("erin");
      const started = await browser.request<{ url: string; redirect: boolean }>("POST", "/api/auth/sign-in/social", {
        provider: "google",
        callbackURL: `${appUrl}/`,
        errorCallbackURL: `${appUrl}/`,
      });
      expect(started.status).toBe(200);
      const url = new URL(started.data.url);
      expect(url.origin).toBe("https://accounts.google.com");
      expect(url.searchParams.get("redirect_uri")).toBe(`${appUrl}/api/auth/callback/google`);
      expect(url.searchParams.get("client_id")).toBe("udon-test.apps.googleusercontent.com");
      expect(url.searchParams.get("prompt")).toBe("select_account");
      // The way back is checked against the instance: another site cannot be named.
      const elsewhere = await browser.request("POST", "/api/auth/sign-in/social", { provider: "google", callbackURL: "https://evil.test/" });
      expect(elsewhere.status).toBe(403);
    });

    it("carries an invitation to Google in a cookie only the authentication routes receive", async () => {
      const invite = await alice.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`);
      const browser = new Client("frank");
      expect((await browser.request("POST", "/api/invites/not-a-token/google", {})).status).toBe(404);
      const carried = await browser.request("POST", `/api/invites/${invite.data.token}/google`, {});
      expect(carried.status).toBe(200);
      const line = carried.headers.getSetCookie().find((value) => value.startsWith("udon_invite="))!;
      expect(line).toContain(`udon_invite=${invite.data.token}`);
      expect(line).toMatch(/Path=\/api\/auth/);
      expect(line).toMatch(/HttpOnly/);
      expect(line).toMatch(/SameSite=Lax/);

      // Back from Google, even from a failed attempt, the invitation is not kept for a later account.
      const back = await fetch(`${base}/api/auth/callback/google?code=x&state=y`, { headers: { cookie: `udon_invite=${invite.data.token}` }, redirect: "manual" });
      expect(back.headers.getSetCookie().find((value) => value.startsWith("udon_invite="))).toMatch(/^udon_invite=;.*Max-Age=0/);
    });
  });

  describe("who may create an account", () => {
    /**
     * Creates an account through the library itself, as the way back from Google does: the form's
     * early check in front of it is not there, only the library's own gate.
     */
    const createThroughLibrary = (email: string, headers: Record<string, string> = {}) =>
      server.auth.api.signUpEmail({ body: { name: "Grace", email, password: PASSWORD }, headers: new Headers({ origin: appUrl, ...headers }) });

    it("refuses anybody without an invitation, whatever the way", async () => {
      const email = `grace-${newId().slice(0, 8)}@example.test`;
      const form = await fetch(`${base}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { origin: appUrl, "content-type": "application/json" },
        body: JSON.stringify({ name: "Grace", email, password: PASSWORD }),
      });
      expect(form.status).toBe(403);
      await expect(createThroughLibrary(email)).rejects.toMatchObject({ statusCode: 403, body: { code: "INVITE_REQUIRED" } });
      await expect(createThroughLibrary(email, { cookie: "udon_invite=made-up" })).rejects.toMatchObject({ statusCode: 403 });
      expect(await server.db.select().from(user).where(eq(user.email, email))).toHaveLength(0);
    });

    it("accepts the invitation from the cookie set before leaving for Google, and claims a single-use one", async () => {
      const invite = await alice.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`, { singleUse: true });
      const email = `heidi-${newId().slice(0, 8)}@example.test`;
      const created = await createThroughLibrary(email, { cookie: `other=1; udon_invite=${invite.data.token}` });
      const [row] = await server.db.select({ claimedBy: invites.claimedBy }).from(invites).where(eq(invites.token, invite.data.token));
      expect(row!.claimedBy).toBe(created.user.id);
      // The same link creates no second account.
      await expect(createThroughLibrary(`ivan-${newId().slice(0, 8)}@example.test`, { cookie: `udon_invite=${invite.data.token}` })).rejects.toMatchObject({
        statusCode: 403,
      });
    });

    it("never counts the address of an invitation as proven: whoever invited holds the same link", async () => {
      const email = `judy-${newId().slice(0, 8)}@example.test`;
      await server.db.insert(invites).values({
        token: `mailed-${newId()}`,
        workspaceId,
        role: "member",
        createdBy: alice.userId,
        expiresAt: new Date(Date.now() + 60_000),
        singleUse: true,
        email,
      });
      const [invite] = await server.db.select({ token: invites.token }).from(invites).where(eq(invites.email, email));
      const judy = new Client("judy");
      judy.email = email;
      await judy.signUp(invite!.token);
      const [row] = await server.db.select({ verified: user.emailVerified }).from(user).where(eq(user.id, judy.userId));
      expect(row!.verified).toBe(false);
      // Nor does Google join that account by its address alone: only from its settings, once signed in.
      expect((await server.auth.$context).options.account?.accountLinking).toMatchObject({ disableImplicitLinking: true });
    });
  });
});
