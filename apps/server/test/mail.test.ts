import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import { newId, positionBetween, type Op } from "@app/shared";
import { eq, like } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { invites, notifications, outbox } from "../src/db/schema";
import { buildMessage, parseSender } from "../src/mail/message";
import { parseSmtpUrl, sendSmtp, SmtpError, type SmtpSettings } from "../src/mail/smtp";
import { startServer } from "../src/server";

/**
 * Mails as a mail server receives them: a small SMTP server stands for the operator's, with or
 * without encryption. Nothing here reaches the network.
 */
const here = path.dirname(fileURLToPath(import.meta.url));

interface Received {
  from: string;
  to: string;
  message: string;
  /** The user name given with AUTH, if any. */
  user: string | null;
  encrypted: boolean;
}

interface FakeOptions {
  tls?: { key: string; cert: string };
  /** `starttls`: offered after EHLO; `implicit`: TLS from the first byte (smtps). */
  mode?: "plain" | "starttls" | "implicit";
  auth?: boolean;
  /** Answers RCPT TO for an address; null accepts it. */
  rcpt?: (to: string) => string | null;
  /** Answers MAIL FROM, in place of accepting it. */
  mailFrom?: string;
}

/** An SMTP server that keeps what it is sent. */
async function fakeSmtp(options: FakeOptions = {}) {
  const received: Received[] = [];
  const mode = options.mode ?? "plain";
  const handle = (raw: net.Socket, startEncrypted: boolean) => {
    let socket: net.Socket = raw;
    let encrypted = startEncrypted;
    let buffer = "";
    let data: string | null = null;
    let from = "";
    let to = "";
    let user: string | null = null;
    let pendingLogin: "user" | "password" | null = null;
    const say = (line: string) => socket.write(`${line}\r\n`);
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        if (data !== null) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end === -1) return;
          data += buffer.slice(0, end + 2);
          buffer = buffer.slice(end + 5);
          received.push({ from, to, message: data.replace(/^\.\./gm, "."), user, encrypted });
          data = null;
          say("250 Queued");
          continue;
        }
        const end = buffer.indexOf("\r\n");
        if (end === -1) return;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (pendingLogin === "user") {
          user = Buffer.from(line, "base64").toString();
          pendingLogin = "password";
          say("334 UGFzc3dvcmQ6");
          continue;
        }
        if (pendingLogin === "password") {
          pendingLogin = null;
          say("235 OK");
          continue;
        }
        const [verb = "", ...rest] = line.split(" ");
        switch (verb.toUpperCase()) {
          case "EHLO": {
            const features = [mode === "starttls" && !encrypted ? "STARTTLS" : null, options.auth ? "AUTH PLAIN LOGIN" : null].filter(Boolean);
            if (features.length === 0) say("250 fake");
            else {
              say("250-fake");
              features.forEach((feature, index) => say(`250${index === features.length - 1 ? " " : "-"}${feature}`));
            }
            break;
          }
          case "STARTTLS": {
            say("220 Go ahead");
            socket.removeListener("data", onData);
            const secured = new tls.TLSSocket(socket, { isServer: true, key: options.tls!.key, cert: options.tls!.cert });
            secured.on("data", onData);
            secured.on("error", () => undefined);
            socket = secured;
            encrypted = true;
            break;
          }
          case "AUTH":
            if (rest[0] === "PLAIN") {
              user = Buffer.from(rest[1] ?? "", "base64").toString().split("\0")[1] ?? null;
              say("235 OK");
            } else {
              pendingLogin = "user";
              say("334 VXNlcm5hbWU6");
            }
            break;
          case "MAIL":
            from = /<(.*)>/.exec(line)![1]!;
            say(options.mailFrom ?? "250 OK");
            break;
          case "RCPT": {
            to = /<(.*)>/.exec(line)![1]!;
            say(options.rcpt?.(to) ?? "250 OK");
            break;
          }
          case "DATA":
            data = "";
            say("354 End with .");
            break;
          case "QUIT":
            say("221 Bye");
            socket.end();
            break;
          default:
            say("502 Unknown");
        }
      }
    };
    socket.on("data", onData);
    socket.on("error", () => undefined);
    say("220 fake ESMTP");
  };
  const server =
    mode === "implicit" ? tls.createServer({ key: options.tls!.key, cert: options.tls!.cert }, (socket) => handle(socket, true)) : net.createServer((socket) => handle(socket, false));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    received,
    port,
    settings: (extra: Partial<SmtpSettings> = {}): SmtpSettings => ({ host: "127.0.0.1", port, secure: mode === "implicit", user: null, password: null, ...extra }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** The body parts of a message, decoded: `text/plain` and `text/html`. */
function parts(message: string): Record<string, string> {
  const boundary = /boundary="([^"]+)"/.exec(message)![1]!;
  const found: Record<string, string> = {};
  for (const part of message.split(`--${boundary}`).slice(1, -1)) {
    const [head = "", body = ""] = part.split("\r\n\r\n");
    found[/Content-Type: ([^;]+)/.exec(head)![1]!] = Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8");
  }
  return found;
}

/** A header, its encoded words decoded. */
function header(message: string, name: string): string {
  const head = message.split("\r\n\r\n")[0]!.replace(/\r\n /g, " ");
  const line = new RegExp(`^${name}: (.*)$`, "m").exec(head)![1]!;
  // Space between two encoded words is not part of the text (RFC 2047); any other is.
  return line.replace(/\?=\s+=\?/g, "?==?").replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_word, encoded: string) => Buffer.from(encoded, "base64").toString("utf8"));
}

/** A self-signed certificate for localhost, made by openssl, or null where it is not installed. */
function certificate(): { key: string; cert: string } | null {
  const folder = mkdtempSync(path.join(os.tmpdir(), "udon-cert-"));
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "key.pem", "-out", "cert.pem", "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"], {
      cwd: folder,
      stdio: "ignore",
    });
    return { key: readFileSync(path.join(folder, "key.pem"), "utf8"), cert: readFileSync(path.join(folder, "cert.pem"), "utf8") };
  } catch {
    return null;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const cert = certificate();
const sender = parseSender("Équipe Udon <udon@example.test>");
const envelope = { from: "udon@example.test", to: "lea@example.test", clientName: "udon.test" };

describe("the SMTP client", () => {
  it("reads the address of the mail server, its user and password URL-encoded", () => {
    expect(parseSmtpUrl("smtps://moi%40exemple.fr:p%40ss@smtp.exemple.fr")).toEqual({ host: "smtp.exemple.fr", port: 465, secure: true, user: "moi@exemple.fr", password: "p@ss" });
    expect(parseSmtpUrl("smtp://relais.local:25")).toMatchObject({ host: "relais.local", port: 25, secure: false, user: null });
    expect(parseSmtpUrl("smtp://relais.local").port).toBe(587);
    expect(() => parseSmtpUrl("https://smtp.exemple.fr")).toThrow(/smtp:\/\//);
    expect(parseSender("udon@example.test")).toEqual({ name: null, address: "udon@example.test" });
    expect(() => parseSender("Udon <pas une adresse>")).toThrow(/SMTP_FROM/);
  });

  it("delivers a message whose accents, in its subject and its body, arrive as written", async () => {
    const smtp = await fakeSmtp();
    const subject = "Réinitialiser votre mot de passe — « été » ".repeat(3).trim();
    await sendSmtp(smtp.settings(), envelope, buildMessage({ to: envelope.to, subject, text: "Bonjour Léa,\n.\nÀ bientôt", html: "<p>Bonjour Léa</p>" }, sender));
    await smtp.close();
    const [mail] = smtp.received;
    expect(mail).toMatchObject({ from: "udon@example.test", to: "lea@example.test", user: null });
    expect(header(mail!.message, "Subject")).toBe(subject);
    expect(header(mail!.message, "From")).toBe("Équipe Udon <udon@example.test>");
    // Every header line stays within what servers accept.
    for (const line of mail!.message.split("\r\n")) expect(line.length).toBeLessThanOrEqual(998);
    expect(parts(mail!.message)).toEqual({ "text/plain": "Bonjour Léa,\r\n.\r\nÀ bientôt", "text/html": "<p>Bonjour Léa</p>" });
    // A line holding a dot alone does not end the message early.
    const raw = await fakeSmtp();
    await sendSmtp(raw.settings(), envelope, "Subject: x\r\n\r\navant\r\n.\r\naprès\r\n");
    await raw.close();
    expect(raw.received[0]!.message).toBe("Subject: x\r\n\r\navant\r\n.\r\naprès\r\n");
  });

  it("never sends a password over a connection left unencrypted", async () => {
    const smtp = await fakeSmtp({ auth: true });
    await expect(sendSmtp(smtp.settings({ user: "moi", password: "secret" }), envelope, "Subject: x\r\n\r\ny\r\n")).rejects.toThrow(/chiffrée/);
    await smtp.close();
    expect(smtp.received).toHaveLength(0);
  });

  it.skipIf(!cert)("encrypts with STARTTLS, then signs in, and checks the certificate", async () => {
    const smtp = await fakeSmtp({ mode: "starttls", auth: true, tls: cert! });
    await sendSmtp(smtp.settings({ host: "localhost", user: "moi", password: "secret", ca: cert!.cert }), envelope, "Subject: x\r\n\r\ny\r\n");
    expect(smtp.received[0]).toMatchObject({ user: "moi", encrypted: true });
    // A certificate the system does not trust is refused: nothing is sent.
    await expect(sendSmtp(smtp.settings({ host: "localhost", user: "moi", password: "secret" }), envelope, "Subject: x\r\n\r\ny\r\n")).rejects.toThrow(SmtpError);
    await smtp.close();
    expect(smtp.received).toHaveLength(1);
  });

  it.skipIf(!cert)("speaks TLS from the first byte with smtps, and signs in with LOGIN when PLAIN is not offered", async () => {
    const smtp = await fakeSmtp({ mode: "implicit", auth: true, tls: cert! });
    await sendSmtp(smtp.settings({ host: "localhost", user: "moi", password: "secret", ca: cert!.cert }), envelope, "Subject: x\r\n\r\ny\r\n");
    await smtp.close();
    expect(smtp.received[0]).toMatchObject({ user: "moi", encrypted: true });
  });

  it("tells a refusal for good from one for now", async () => {
    const smtp = await fakeSmtp({ rcpt: (to) => (to.startsWith("absent") ? "550 No such user" : to.startsWith("plein") ? "452 Mailbox full" : null) });
    const refusal = (to: string) => sendSmtp(smtp.settings(), { ...envelope, to }, "Subject: x\r\n\r\ny\r\n").catch((error: SmtpError) => error);
    expect(await refusal("absent@example.test")).toMatchObject({ code: 550, permanent: true });
    expect(await refusal("plein@example.test")).toMatchObject({ code: 452, permanent: false });
    // An address that would carry a command is refused before anything is sent.
    expect(await refusal("x@example.test>\r\nRCPT TO:<autre@example.test")).toMatchObject({ permanent: true });
    await smtp.close();
    expect(smtp.received).toHaveLength(0);

    // A sender the server refuses is the instance set up wrong: every mail would get it, and each is kept.
    const strict = await fakeSmtp({ mailFrom: "550 Sender not allowed" });
    expect(await sendSmtp(strict.settings(), envelope, "Subject: x\r\n\r\ny\r\n").catch((error: SmtpError) => error)).toMatchObject({ code: 550, permanent: false });
    await strict.close();
  });
});

describe("mails of the instance", () => {
  const appUrl = "http://udon.test";
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  let server: Awaited<ReturnType<typeof startServer>>;
  let base = "";
  let workspaceId = "";
  /** What RCPT answers for the next mails, by address. */
  const refusals = new Map<string, string>();

  class Client {
    cookie = "";
    userId = "";
    email: string;
    constructor(public name: string) {
      this.email = `${name}-${newId().slice(0, 8)}@example.test`;
    }
    async request<T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: T }> {
      const response = await fetch(base + url, {
        method,
        headers: { origin: appUrl, cookie: this.cookie, "content-type": "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const setCookie = response.headers.getSetCookie();
      if (setCookie.length > 0) this.cookie = setCookie.map((value) => value.split(";")[0]).join("; ");
      const text = await response.text();
      return { status: response.status, data: (text ? JSON.parse(text) : null) as T };
    }
    async signUp(inviteToken?: string) {
      const result = await this.request<{ user: { id: string } }>(
        "POST",
        "/api/auth/sign-up/email",
        { name: this.name, email: this.email, password: "correct horse battery" },
        inviteToken ? { "x-invite-token": inviteToken } : {},
      );
      this.userId = result.data.user.id;
    }
    tx(ops: Op[]) {
      return this.request("POST", "/api/tx", { workspaceId, txId: newId(), ops });
    }
  }

  const alice = new Client("alice");
  const bob = new Client("bob");
  const mailsTo = (address: string) => smtp.received.filter((mail) => mail.to === address);
  const linkIn = (mail: Received, pattern: RegExp) => pattern.exec(parts(mail.message)["text/plain"]!)?.[1] ?? null;

  beforeAll(async () => {
    smtp = await fakeSmtp({ rcpt: (to) => refusals.get(to) ?? null });
    server = await startServer({
      port: 0,
      databaseUrl: process.env.TEST_DATABASE_URL ?? null,
      dataDir: null,
      appUrl,
      secret: "test-secret-test-secret-test-secret",
      migrationsDir: path.resolve(here, "../drizzle"),
      webDist: null,
      mail: { transport: smtp.settings(), from: parseSender("Udon <udon@example.test>") },
    });
    base = `http://localhost:${server.port}`;
    await alice.signUp();
    workspaceId = (await alice.request<{ workspace: { id: string } }>("POST", "/api/setup", { workspaceName: "Atelier" })).data.workspace.id;
    const invite = await alice.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`);
    await bob.signUp(invite.data.token);
    await bob.request("POST", `/api/invites/${invite.data.token}/accept`);
  });

  afterAll(async () => {
    await server.close();
    await smtp.close();
  });

  beforeEach(() => {
    smtp.received.length = 0;
    refusals.clear();
  });

  it("says the instance sends mails, and keeps the language each person uses", async () => {
    expect((await alice.request<{ mail: boolean }>("GET", "/api/instance")).data.mail).toBe(true);
    expect((await bob.request("POST", "/api/me/settings", { language: "en" })).status).toBe(200);
    expect((await bob.request<{ settings: unknown }>("GET", "/api/me")).data.settings).toEqual({ language: "en", emailNotifications: true });
    expect((await bob.request("POST", "/api/me/settings", { language: "de" })).status).toBe(400);
  });

  it("sends a link to choose a new password, which works once and closes the sessions opened before", async () => {
    expect((await bob.request("POST", "/api/auth/request-password-reset", { email: bob.email })).status).toBe(200);
    await server.mailer.flush();
    const [mail] = mailsTo(bob.email);
    // In Bob's language, chosen above.
    expect(header(mail!.message, "Subject")).toBe("Reset your Udon password");
    const token = linkIn(mail!, /http:\/\/udon\.test\/reset\/(\S+)/);
    expect(token).not.toBeNull();

    const stranger = new Client("stranger");
    expect((await stranger.request("POST", "/api/auth/reset-password", { token, newPassword: "un tout nouveau" })).status).toBe(200);
    expect((await bob.request("GET", "/api/me")).status).toBe(401);
    expect((await stranger.request("POST", "/api/auth/reset-password", { token, newPassword: "encore un autre" })).status).toBe(400);
    expect((await bob.request("POST", "/api/auth/sign-in/email", { email: bob.email, password: "un tout nouveau" })).status).toBe(200);

    // An address without an account gets the same answer, and no mail.
    expect((await stranger.request("POST", "/api/auth/request-password-reset", { email: "personne@example.test" })).status).toBe(200);
    await server.mailer.flush();
    expect(smtp.received).toHaveLength(1);
  });

  it("does not flood an address with links to reset its password", async () => {
    for (let attempt = 0; attempt < 5; attempt++) await alice.request("POST", "/api/auth/request-password-reset", { email: alice.email });
    await server.mailer.flush();
    // Bob's reset above took none of Alice's three.
    expect(mailsTo(alice.email)).toHaveLength(3);
  });

  it("sends an invitation to an address, for that person alone", async () => {
    const sent = await alice.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`, { role: "member", email: "Nouveau@Example.test" });
    expect(sent.status).toBe(200);
    await server.mailer.flush();
    const [mail] = mailsTo("nouveau@example.test");
    expect(header(mail!.message, "Subject")).toBe("alice vous invite à rejoindre Atelier");
    expect(linkIn(mail!, /http:\/\/udon\.test\/invite\/(\S+)/)).toBe(sent.data.token);
    const [stored] = await server.db.select().from(invites).where(eq(invites.token, sent.data.token));
    expect(stored).toMatchObject({ email: "nouveau@example.test", singleUse: true });
    const listed = await alice.request<{ invites: { email: string | null }[] }>("GET", `/api/workspaces/${workspaceId}/invites`);
    expect(listed.data.invites.map((invite) => invite.email)).toContain("nouveau@example.test");
    expect((await alice.request("POST", `/api/workspaces/${workspaceId}/invites`, { email: "pas une adresse" })).status).toBe(400);

    // So many in an hour is no team brought in, but a mailing: refused, links without mail still made.
    const expiresAt = new Date(Date.now() + 60_000);
    await server.db
      .insert(invites)
      .values(Array.from({ length: 50 }, (_, index) => ({ token: `lot-${newId()}`, workspaceId, role: "member", createdBy: stored!.createdBy, expiresAt, singleUse: true, email: `lot${index}@example.test` })));
    expect((await alice.request("POST", `/api/workspaces/${workspaceId}/invites`, { email: "encore@example.test" })).status).toBe(429);
    expect((await alice.request("POST", `/api/workspaces/${workspaceId}/invites`, {})).status).toBe(200);
    await server.db.delete(invites).where(like(invites.token, "lot-%"));
  });

  it("tries again a mail the server refuses for now, and drops one it refuses for good", async () => {
    refusals.set("plein@example.test", "452 Mailbox full");
    refusals.set("absent@example.test", "550 No such user");
    for (const to of ["plein@example.test", "absent@example.test"]) await server.mailer.queue({ to, subject: "Essai", text: "x", html: "<p>x</p>" });
    await server.mailer.flush();
    const waiting = await server.db.select().from(outbox);
    expect(waiting.map((row) => [row.recipient, row.attempts])).toEqual([["plein@example.test", 1]]);
    expect(waiting[0]!.lastError).toMatch(/452/);
    expect(waiting[0]!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 50_000);

    // Its turn comes again: accepted this time, and gone from the outbox.
    refusals.clear();
    await server.db.update(outbox).set({ nextAttemptAt: new Date() });
    await server.mailer.flush();
    expect(mailsTo("plein@example.test")).toHaveLength(1);
    expect(await server.db.select().from(outbox)).toHaveLength(0);

    // Past its time, a mail is not sent at all.
    await server.mailer.queue({ to: "tard@example.test", subject: "Trop tard", text: "x", html: "x", expiresAt: new Date(Date.now() - 1) });
    await server.mailer.flush();
    expect(mailsTo("tard@example.test")).toHaveLength(0);
    expect(await server.db.select().from(outbox)).toHaveLength(0);
  });

  it("sends an administrator a test mail at once, with what the server said when it fails", async () => {
    const sent = await alice.request<{ ok: boolean; to: string }>("POST", "/api/mail/test");
    expect(sent.data).toEqual({ ok: true, to: alice.email });
    expect(mailsTo(alice.email)).toHaveLength(1);
    expect((await bob.request("POST", "/api/mail/test")).status).toBe(403);
    // Owning a workspace of one's own does not make one the administrator of the instance.
    const own = await bob.request<{ workspace: { id: string } }>("POST", "/api/workspaces", { name: "Le sien" });
    expect(own.status).toBe(201);
    expect((await bob.request("POST", "/api/mail/test")).status).toBe(403);
    await bob.request("DELETE", `/api/workspaces/${own.data.workspace.id}`, { name: "Le sien" });
    await new Promise((resolve) => setTimeout(resolve, 5_100));
    refusals.set(alice.email, "550 Relay denied");
    const failed = await alice.request<{ ok: boolean; detail: string }>("POST", "/api/mail/test");
    expect(failed.data.ok).toBe(false);
    expect(failed.data.detail).toMatch(/550 Relay denied/);
  });

  it("tells by mail of notifications left unread, once, to those who want them and may still read the page", async () => {
    const page = newId();
    const hidden = newId();
    await alice.tx([
      { type: "page.create", id: page, parentId: null, kind: "page", title: "Devis", position: positionBetween(null, null) },
      { type: "page.create", id: hidden, parentId: null, kind: "page", title: "Salaires", position: positionBetween(null, null) },
    ]);
    await alice.request("POST", `/api/pages/${page}/mentions`, { userId: bob.userId });
    await alice.request("POST", `/api/pages/${hidden}/mentions`, { userId: bob.userId });
    await alice.tx([{ type: "page.setAccess", id: hidden, access: { restricted: true, grants: {} } }]);

    // Not yet: Bob may see it in the app.
    expect(await server.mailer.digest()).toBe(0);
    const later = Date.now() + 11 * 60 * 1000;
    expect(await server.mailer.digest(later)).toBe(1);
    await server.mailer.flush();
    const [mail] = mailsTo(bob.email);
    expect(header(mail!.message, "Subject")).toBe("alice mentioned you in “Devis”");
    expect(parts(mail!.message)["text/plain"]).toContain(`http://udon.test/p/${page}`);
    expect(parts(mail!.message)["text/plain"]).not.toContain("Salaires");
    // Never twice.
    expect(await server.mailer.digest(later)).toBe(0);
    const left = await server.db.select().from(notifications).where(eq(notifications.userId, bob.userId));
    expect(left.every((row) => row.emailedAt !== null)).toBe(true);

    // Read in time, or with mails turned off: nothing is sent, and neither is looked at again.
    const notification = (values: Partial<typeof notifications.$inferInsert> = {}) => ({
      id: newId(),
      workspaceId,
      userId: bob.userId,
      actorId: alice.userId,
      kind: "comment",
      pageId: page,
      createdAt: new Date(),
      ...values,
    });
    await server.db.insert(notifications).values(notification({ readAt: new Date() }));
    expect(await server.mailer.digest(later)).toBe(0);
    await bob.request("POST", "/api/me/settings", { emailNotifications: false });
    await server.db.insert(notifications).values(notification());
    expect(await server.mailer.digest(later)).toBe(0);
    await bob.request("POST", "/api/me/settings", { emailNotifications: true });
    expect(await server.mailer.digest(later)).toBe(0);
    // News too old to be news is not sent either.
    await server.db.insert(notifications).values(notification({ createdAt: new Date(later - 4 * 24 * 60 * 60 * 1000) }));
    expect(await server.mailer.digest(later)).toBe(0);
    await server.mailer.flush();
    expect(mailsTo(bob.email)).toHaveLength(1);
  }, 30_000);
});

describe("an instance without mails", () => {
  it("says so, refuses to send invitations by mail, and still sets notifications aside", async () => {
    const server = await startServer({
      port: 0,
      // A database of its own: the one of the tests above already has a workspace.
      databaseUrl: null,
      dataDir: null,
      appUrl: null,
      secret: "test-secret-test-secret-test-secret",
      migrationsDir: path.resolve(here, "../drizzle"),
      webDist: null,
    });
    try {
      const base = `http://localhost:${server.port}`;
      const call = async (cookie: string, method: string, url: string, body?: unknown) => {
        const response = await fetch(base + url, { method, headers: { origin: base, cookie, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: response.status, cookie: response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; "), data: (await response.json().catch(() => null)) as Record<string, unknown> };
      };
      expect((await call("", "GET", "/api/instance")).data.mail).toBe(false);
      const { cookie } = await call("", "POST", "/api/auth/sign-up/email", { name: "Zoé", email: `zoe-${newId()}@example.test`, password: "correct horse battery" });
      const setup = await call(cookie, "POST", "/api/setup", { workspaceName: "Sans e-mails" });
      const workspace = (setup.data.workspace as { id: string }).id;
      expect((await call(cookie, "POST", `/api/workspaces/${workspace}/invites`, { email: "quelqu@example.test" })).status).toBe(409);
      expect((await call(cookie, "POST", "/api/auth/request-password-reset", { email: "quelqu@example.test" })).status).toBe(400);
      expect(await server.mailer.digest(Date.now() + 60 * 60 * 1000)).toBe(0);
    } finally {
      await server.close();
    }
  });
});
