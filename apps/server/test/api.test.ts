import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDatabaseOps, newId, positionBetween, type Op, type PageAccess } from "@app/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiKeys, pageDocs, pageVersions, webhooks, workspaces } from "../src/db/schema";
import { API_REQUESTS_PER_MINUTE } from "../src/features/api";
import { PostError, postJson } from "../src/features/outbound";
import { bodyText, documentFromState } from "../src/features/text";
import { startServer } from "../src/server";
import { purgeJournal } from "../src/store";
import { signature, type WebhookPayload } from "../src/webhooks";

/**
 * The REST API and webhooks, as a script and a receiver see them. A key acts as its creator with the
 * access they have now; a webhook sees what its creator may see, and loses nothing when it fails.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
let server: Awaited<ReturnType<typeof startServer>>;
let base: string;
let workspaceId = "";

class Client {
  cookie = "";
  userId = "";
  constructor(public name: string) {}

  async request<T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: T }> {
    const response = await fetch(base + url, {
      method,
      headers: { origin: base, cookie: this.cookie, "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = response.headers.getSetCookie();
    if (setCookie.length > 0) this.cookie = setCookie.map((value) => value.split(";")[0]).join("; ");
    const text = await response.text();
    return { status: response.status, data: (text ? JSON.parse(text) : null) as T };
  }

  async signUp(inviteToken?: string) {
    const result = await this.request<{ user?: { id: string } }>(
      "POST",
      "/api/auth/sign-up/email",
      { name: this.name, email: `${this.name}-${newId()}@example.test`, password: "correct horse battery" },
      inviteToken ? { "x-invite-token": inviteToken } : {},
    );
    this.userId = result.data.user!.id;
  }

  tx(ops: Op[]) {
    return this.request<{ error?: string }>("POST", "/api/tx", { workspaceId, txId: newId(), ops });
  }
}

/** A script: no cookie, no origin, only its key. */
function script(key: string | null) {
  return async <T = Record<string, unknown>>(method: string, url: string, body?: unknown) => {
    const response = await fetch(`${base}/api/v1${url}`, {
      method,
      headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, data: (text ? JSON.parse(text) : null) as T };
  };
}

const alice = new Client("alice");
const bob = new Client("bob");
const carol = new Client("carol");

beforeAll(async () => {
  server = await startServer({
    port: 0,
    databaseUrl: process.env.TEST_DATABASE_URL ?? null,
    dataDir: null,
    appUrl: null,
    secret: "test-secret-test-secret-test-secret",
    migrationsDir: path.resolve(here, "../drizzle"),
    webDist: null,
    // The receiver of the tests listens on this machine.
    webhookPrivateNetworks: true,
  });
  base = `http://localhost:${server.port}`;
  await alice.signUp();
  workspaceId = (await alice.request<{ workspace: { id: string } }>("POST", "/api/setup", { workspaceName: "Intégrations" })).data.workspace.id;
  for (const person of [bob, carol]) {
    const invite = await alice.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`);
    await person.signUp(invite.data.token);
    await person.request("POST", `/api/invites/${invite.data.token}/accept`);
  }
});

afterAll(async () => {
  await server.close();
});

const createKey = (client: Client, name = "Script") => client.request<{ key: { id: string; prefix: string }; secret: string; error?: string }>("POST", `/api/workspaces/${workspaceId}/api-keys`, { name });
const restricted = (grants: PageAccess["grants"] = {}): PageAccess => ({ restricted: true, grants });

describe("API keys", () => {
  it("are made by administrators, shown once, then known by their start only", async () => {
    expect((await createKey(bob)).status).toBe(403);
    const created = await createKey(alice, "Facturation");
    expect(created.status).toBe(200);
    expect(created.data.secret).toMatch(/^udon_[\w-]{43}$/);
    expect(created.data.secret.startsWith(created.data.key.prefix)).toBe(true);
    const listed = await alice.request<{ keys: Record<string, unknown>[] }>("GET", `/api/workspaces/${workspaceId}/api-keys`);
    expect(listed.data.keys).toHaveLength(1);
    expect(JSON.stringify(listed.data)).not.toContain(created.data.secret);
    expect((await bob.request("GET", `/api/workspaces/${workspaceId}/api-keys`)).status).toBe(403);

    const call = script(created.data.secret);
    expect((await call("GET", "/me")).data).toEqual({ userId: alice.userId, workspaceId, role: "owner" });
    const used = await alice.request<{ keys: { lastUsedAt: string | null }[] }>("GET", `/api/workspaces/${workspaceId}/api-keys`);
    expect(used.data.keys[0]!.lastUsedAt).not.toBeNull();

    // Deleted, it opens nothing any more.
    expect((await alice.request("POST", `/api/api-keys/${created.data.key.id}/delete`)).status).toBe(200);
    expect((await call("GET", "/me")).status).toBe(401);
  });

  it("is the only way in: no key, a wrong key or a session cookie get nothing", async () => {
    expect((await script(null)("GET", "/me")).status).toBe(401);
    expect((await script("udon_pas-une-vraie-cle")("GET", "/me")).status).toBe(401);
    expect((await script("autre-chose")("GET", "/pages")).status).toBe(401);
    // A browser session does not open the API: a page elsewhere cannot use it with someone's cookies.
    expect((await alice.request("GET", "/api/v1/me")).status).toBe(401);
  });

  it("slows down a key that makes too many requests, and only that key", async () => {
    const busy = (await createKey(alice, "Boucle")).data.secret;
    const calm = script((await createKey(alice, "Calme")).data.secret);
    const get = () => fetch(`${base}/api/v1/me`, { headers: { authorization: `Bearer ${busy}` } });
    // A minute's worth goes through at once, then the key gets what refills while the loop runs (ten a second).
    let refused: Response | null = null;
    let accepted = 0;
    for (let i = 0; i < 2 * API_REQUESTS_PER_MINUTE && !refused; i++) {
      const response = await get();
      if (response.status === 429) refused = response;
      else {
        expect(response.status).toBe(200);
        accepted++;
      }
    }
    expect(refused).not.toBeNull();
    expect(accepted).toBeGreaterThanOrEqual(API_REQUESTS_PER_MINUTE);
    expect(accepted).toBeLessThan(API_REQUESTS_PER_MINUTE + 150);
    const wait = Number(refused!.headers.get("retry-after"));
    expect(wait).toBeGreaterThanOrEqual(1);
    expect(wait).toBeLessThanOrEqual(60);
    expect(((await refused!.json()) as { error: string }).error).toBe("Trop de requêtes avec cette clé : réessayez dans une minute.");
    expect((await calm("GET", "/me")).status).toBe(200);
  });

  it("acts with what its creator may do now, and dies with their admin role", async () => {
    expect((await alice.request("POST", `/api/workspaces/${workspaceId}/members/${bob.userId}`, { role: "admin" })).status).toBe(200);
    const { secret } = (await createKey(bob, "Bob")).data;
    const call = script(secret);
    const secretPage = newId();
    expect((await alice.tx([{ type: "page.create", id: secretPage, parentId: null, kind: "page", title: "Salaires", position: positionBetween(null, null) }])).status).toBe(200);
    expect((await alice.tx([{ type: "page.setAccess", id: secretPage, access: restricted() }])).status).toBe(200);

    // As an administrator, Bob reaches every page.
    expect((await call("GET", `/pages/${secretPage}`)).status).toBe(200);

    // Only an administrator may create a key: demoted, Bob loses the ones he made, and promoting him back does not revive them.
    expect((await alice.request("POST", `/api/workspaces/${workspaceId}/members/${bob.userId}`, { role: "member" })).status).toBe(200);
    expect((await call("GET", `/pages/${secretPage}`)).status).toBe(401);
    expect((await call("PATCH", `/pages/${secretPage}`, { title: "Vu" })).status).toBe(401);
    expect((await server.db.select().from(apiKeys).where(eq(apiKeys.workspaceId, workspaceId))).map((key) => key.name)).not.toContain("Bob");
    expect((await alice.request("POST", `/api/workspaces/${workspaceId}/members/${bob.userId}`, { role: "admin" })).status).toBe(200);
    expect((await call("GET", "/me")).status).toBe(401);

    // A key of his made while admin again still reads only what he may see, and goes when he leaves.
    const again = script((await createKey(bob, "Bob encore")).data.secret);
    expect((await again("GET", `/pages/${secretPage}`)).status).toBe(200);
    expect((await alice.request("DELETE", `/api/workspaces/${workspaceId}/members/${bob.userId}`)).status).toBe(200);
    expect((await again("GET", "/me")).status).toBe(401);
  });
});

describe("pages through the API", () => {
  let call: ReturnType<typeof script>;
  beforeAll(async () => {
    call = script((await createKey(alice)).data.secret);
  });

  it("creates a page with its text written in Markdown, which the editor then opens", async () => {
    const created = await call<{ page: { id: string; object: string; title: string; url: string; text: string } }>("POST", "/pages", {
      title: "Compte rendu",
      icon: "📝",
      markdown: "# Réunion\n\n- point **un**\n- point deux\n\n[Site](https://example.com)",
    });
    expect(created.status).toBe(201);
    expect(created.data.page).toMatchObject({ object: "page", title: "Compte rendu", text: "Réunion\npoint un\npoint deux\nSite" });
    expect(created.data.page.url).toBe(`${base}/p/${created.data.page.id}`);
    const [stored] = await server.db.select().from(pageDocs).where(eq(pageDocs.pageId, created.data.page.id));
    expect(stored!.text).toContain("point deux");

    // Under it, and listed by parent.
    const child = await call<{ page: { id: string } }>("POST", "/pages", { parentId: created.data.page.id, title: "Annexe" });
    expect(child.status).toBe(201);
    const children = await call<{ pages: { id: string }[] }>("GET", `/pages?parentId=${created.data.page.id}`);
    expect(children.data.pages.map((page) => page.id)).toEqual([child.data.page.id]);

    // Rewritten: what it held is kept as a version.
    const rewritten = await call<{ page: { text: string } }>("PATCH", `/pages/${created.data.page.id}`, { title: "Compte rendu final", markdown: "Tout est **fait**." });
    expect(rewritten.status).toBe(200);
    expect(rewritten.data.page.text).toBe("Tout est fait.");
    const versions = await server.db.select().from(pageVersions).where(eq(pageVersions.pageId, created.data.page.id));
    expect(versions).toHaveLength(1);
    expect(bodyText(documentFromState(new Uint8Array(versions[0]!.state)))).toContain("point deux");

    expect((await call("DELETE", `/pages/${child.data.page.id}`)).status).toBe(200);
    expect((await call<{ page: { trashed: boolean } }>("GET", `/pages/${child.data.page.id}`)).data.page.trashed).toBe(true);
  });

  it("refuses Markdown nested too deep, and then changes nothing at all", async () => {
    const deep = "- ".repeat(600) + "x";
    const refused = await call<{ field?: string }>("POST", "/pages", { title: "Trop", markdown: deep });
    expect(refused.status).toBe(422);
    expect(refused.data.field).toBe("markdown");

    const created = await call<{ page: { id: string } }>("POST", "/pages", { title: "Intact", markdown: "Premier jet" });
    const id = created.data.page.id;
    const patched = await call<{ field?: string }>("PATCH", `/pages/${id}`, { title: "Renommé", markdown: deep });
    expect(patched.status).toBe(422);
    expect(patched.data.field).toBe("markdown");
    const after = await call<{ page: { title: string; text: string } }>("GET", `/pages/${id}`);
    expect(after.data.page).toMatchObject({ title: "Intact", text: "Premier jet" });
    expect(await server.db.select().from(pageVersions).where(eq(pageVersions.pageId, id))).toHaveLength(0);
  });

  it("reads and writes rows of a database by property and option names", async () => {
    const database = createDatabaseOps({ parentId: null, position: positionBetween(null, null), title: "Affaires", titlePropertyName: "Nom", viewName: "Table" });
    const options = ["Prospect", "Gagné"].map((name) => ({ id: newId(), name, color: "blue" as const }));
    const tags = ["web", "print"].map((name) => ({ id: newId(), name, color: "gray" as const }));
    const prop = (name: string, propertyType: Extract<Op, { type: "property.create" }>["propertyType"], config?: Extract<Op, { type: "property.create" }>["config"]): Op => ({
      type: "property.create",
      id: newId(),
      databaseId: database.databaseId,
      name,
      propertyType,
      position: positionBetween(null, null),
      ...(config ? { config } : {}),
    });
    expect(
      (
        await alice.tx([
          ...database.ops,
          prop("Montant", "number"),
          prop("Étape", "select", { options }),
          prop("Tags", "multi_select", { options: tags }),
          prop("Échéance", "date"),
          prop("Signé", "checkbox"),
          prop("Créée", "created_time"),
        ])
      ).status,
    ).toBe(200);

    const described = await call<{ database: { properties: { name: string; type: string; readOnly: boolean; options?: string[] }[] } }>("GET", `/databases/${database.databaseId}`);
    expect(described.data.database.properties.find((property) => property.name === "Étape")).toMatchObject({ type: "select", readOnly: false, options: ["Prospect", "Gagné"] });
    expect(described.data.database.properties.find((property) => property.name === "Créée")!.readOnly).toBe(true);

    const row = await call<{ page: { id: string; object: string; title: string; properties: Record<string, unknown> } }>("POST", `/databases/${database.databaseId}/rows`, {
      properties: { Nom: "Boulangerie Martin", Montant: 1200, étape: "prospect", Tags: ["web", "Print"], Échéance: "2026-12-31", Signé: false },
    });
    expect(row.status).toBe(201);
    expect(row.data.page).toMatchObject({ object: "row", title: "Boulangerie Martin" });
    expect(row.data.page.properties).toMatchObject({ Nom: "Boulangerie Martin", Montant: 1200, Étape: "Prospect", Tags: ["web", "print"], Échéance: { start: "2026-12-31" }, Signé: false });

    const updated = await call<{ page: { properties: Record<string, unknown> } }>("PATCH", `/pages/${row.data.page.id}`, { properties: { Étape: "Gagné", Signé: true, Montant: null } });
    expect(updated.data.page.properties).toMatchObject({ Étape: "Gagné", Signé: true, Montant: null });

    // Each refusal says which field is wrong, and nothing is written.
    for (const [properties, field, error] of [
      [{ Étape: "Perdu" }, "properties.Étape", "Cette option n'existe pas dans la propriété."],
      [{ Montant: "beaucoup" }, "properties.Montant", "Valeur invalide pour cette propriété."],
      [{ Inconnue: 1 }, "properties.Inconnue", "Aucune propriété ne porte ce nom."],
      [{ Créée: "2020-01-01" }, "properties.Créée", "Cette propriété ne peut pas être modifiée."],
    ] as const) {
      const refused = await call<{ field: string; error: string }>("PATCH", `/pages/${row.data.page.id}`, { properties: { Signé: false, ...properties } });
      expect(refused.status, field).toBe(422);
      expect(refused.data).toEqual({ field, error });
    }
    expect((await call<{ page: { properties: Record<string, unknown> } }>("GET", `/pages/${row.data.page.id}`)).data.page.properties.Signé).toBe(true);
    expect((await call("POST", "/pages", { title: "Pas une ligne", properties: { Nom: "x" } })).status).toBe(422);

    // The people of the workspace see the row the script wrote, live data included.
    const rows = await call<{ rows: { id: string; properties: Record<string, unknown> }[]; nextCursor: string | null }>("GET", `/databases/${database.databaseId}/rows`);
    expect(rows.data.rows.map((found) => found.id)).toEqual([row.data.page.id]);
    expect(rows.data.rows[0]!.properties.Créée).toEqual(expect.any(String));
    expect(rows.data.nextCursor).toBeNull();
    const seenByCarol = await carol.request<{ rows: { id: string }[] }>("GET", `/api/databases/${database.databaseId}/snapshot`);
    expect(seenByCarol.data.rows.map((found) => found.id)).toEqual([row.data.page.id]);
  });

  it("answers unknown addresses and bad bodies plainly", async () => {
    expect((await call("GET", `/pages/${newId()}`)).status).toBe(404);
    expect((await call("GET", "/pages/pas-un-id")).status).toBe(404);
    expect((await call("GET", "/rien")).status).toBe(404);
    expect((await call("POST", "/pages", { title: 3 })).status).toBe(400);
  });

  it("refuses a misspelt field rather than ignore it, which could put a page elsewhere", async () => {
    const misspelt = await call("POST", "/pages", { title: "Faute", parentID: newId() });
    expect(misspelt).toMatchObject({ status: 400, data: { error: "Requête invalide.", field: "parentID" } });
    const page = await call<{ page: { id: string } }>("POST", "/pages", { title: "Bonne" });
    expect(await call("PATCH", `/pages/${page.data.page.id}`, { Properties: { Statut: "Fait" } })).toMatchObject({ status: 400, data: { field: "Properties" } });
  });

  it("counts what a page in the trash holds as in the trash too", async () => {
    const parent = await call<{ page: { id: string } }>("POST", "/pages", { title: "Archives" });
    const child = await call<{ page: { id: string; trashed: boolean } }>("POST", "/pages", { title: "Dans les archives", parentId: parent.data.page.id });
    expect(child.data.page.trashed).toBe(false);
    expect((await call("DELETE", `/pages/${parent.data.page.id}`)).status).toBe(200);

    const listed = await call<{ pages: { id: string }[] }>("GET", "/pages");
    expect(listed.data.pages.map((page) => page.id)).not.toContain(child.data.page.id);
    expect((await call<{ page: { trashed: boolean } }>("GET", `/pages/${child.data.page.id}`)).data.page.trashed).toBe(true);
    expect(await call("PATCH", `/pages/${child.data.page.id}`, { markdown: "Encore là ?" })).toMatchObject({
      status: 409,
      data: { error: "Cette page est dans la corbeille : restaurez-la pour la modifier." },
    });
  });
});

describe("webhooks", () => {
  let receiver: Server;
  let receiverUrl = "";
  const received: { headers: IncomingMessage["headers"]; body: string }[] = [];
  let answer = 200;

  beforeAll(async () => {
    receiver = createServer((request, response) => {
      let body = "";
      request.on("data", (part: Buffer) => (body += part.toString()));
      request.on("end", () => {
        received.push({ headers: request.headers, body });
        response.statusCode = answer;
        response.end("ok");
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
  });
  afterAll(() => new Promise<void>((resolve) => receiver.close(() => resolve())));

  const deliveries = () => received.map((delivery) => JSON.parse(delivery.body) as WebhookPayload);
  const titles = () => deliveries().flatMap((payload) => payload.events.map((event) => (event.record as { title?: string } | null)?.title));
  const settled = async () => {
    // A commit starts the deliveries without waiting: let them start, then end.
    await new Promise((resolve) => setTimeout(resolve, 50));
    await server.webhooks.idle();
  };

  it("are signed, carry each change once, in order, and resume after a failure", async () => {
    expect((await bob.request("POST", `/api/workspaces/${workspaceId}/webhooks`, { url: receiverUrl })).status).toBe(404);
    expect((await carol.request("POST", `/api/workspaces/${workspaceId}/webhooks`, { url: receiverUrl })).status).toBe(403);
    expect((await alice.request("POST", `/api/workspaces/${workspaceId}/webhooks`, { url: "ftp://example.com" })).status).toBe(400);
    const created = await alice.request<{ webhook: { id: string }; secret: string }>("POST", `/api/workspaces/${workspaceId}/webhooks`, { url: receiverUrl });
    expect(created.status).toBe(200);
    const { id } = created.data.webhook;

    // Nothing from before it existed.
    await settled();
    expect(received).toHaveLength(0);

    const first = newId();
    await alice.tx([{ type: "page.create", id: first, parentId: null, kind: "page", title: "Premier", position: "a1" }]);
    await settled();
    expect(received).toHaveLength(1);
    const [delivery] = received;
    const payload = JSON.parse(delivery!.body) as WebhookPayload;
    expect(payload).toMatchObject({ webhookId: id, workspaceId, events: [{ type: "page.upsert", id: first, actorId: alice.userId }] });
    const [, timestamp] = /^t=(\d+),/.exec(String(delivery!.headers["udon-signature"]))!;
    // What a receiver computes on its side, with its own HMAC.
    const expected = createHmac("sha256", created.data.secret).update(`${timestamp}.${delivery!.body}`).digest("hex");
    expect(delivery!.headers["udon-signature"]).toBe(`t=${timestamp},v1=${expected}`);
    expect(signature(created.data.secret, Number(timestamp), delivery!.body)).toBe(delivery!.headers["udon-signature"]);
    expect(Math.abs(Number(timestamp) - Date.now() / 1000)).toBeLessThan(60);
    expect(delivery!.headers["udon-delivery-id"]).toBe(payload.deliveryId);

    // The receiver fails: the change waits, the next ones queue behind it.
    answer = 500;
    await alice.tx([{ type: "page.update", id: first, patch: { title: "Deuxième" } }]);
    await settled();
    const [failing] = await server.db.select().from(webhooks).where(eq(webhooks.id, id));
    expect(failing).toMatchObject({ failures: 1, lastStatus: 500, lastError: "status" });
    expect(failing!.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    await alice.tx([{ type: "page.update", id: first, patch: { title: "Troisième" } }]);
    await settled();
    // Waiting for its retry, it is not sent the new change ahead of the old one.
    expect(received).toHaveLength(2);

    answer = 200;
    await server.db.update(webhooks).set({ nextAttemptAt: new Date(0) }).where(eq(webhooks.id, id));
    server.webhooks.start(id);
    await settled();
    expect(titles()).toEqual(["Premier", "Deuxième", "Deuxième", "Troisième"]);
    const [recovered] = await server.db.select().from(webhooks).where(eq(webhooks.id, id));
    expect(recovered).toMatchObject({ failures: 0, lastStatus: 200, lastError: null, nextAttemptAt: null });

    // The test button sends a delivery without changes.
    const test = await alice.request<{ ok: boolean; status: number }>("POST", `/api/webhooks/${id}/test`);
    expect(test.data).toEqual({ ok: true, status: 200 });
    expect(deliveries().at(-1)).toMatchObject({ test: true, events: [] });

    // Turned off, it sends nothing; turned on again, it catches up.
    await alice.request("POST", `/api/webhooks/${id}/disable`);
    await alice.tx([{ type: "page.update", id: first, patch: { title: "Pendant la pause" } }]);
    await settled();
    expect(titles().at(-1)).toBe("Troisième");
    await alice.request("POST", `/api/webhooks/${id}/enable`);
    await settled();
    expect(titles().at(-1)).toBe("Pendant la pause");

    expect((await alice.request("POST", `/api/webhooks/${id}/delete`)).status).toBe(200);
  });

  it("stop speaking once their creator is no longer an administrator", async () => {
    // Carol becomes an administrator and sets one up; a member again, she may not have one, so it turns itself off.
    expect((await alice.request("POST", `/api/workspaces/${workspaceId}/members/${carol.userId}`, { role: "admin" })).status).toBe(200);
    const first = await carol.request<{ webhook: { id: string } }>("POST", `/api/workspaces/${workspaceId}/webhooks`, { url: receiverUrl });
    expect((await alice.request("POST", `/api/workspaces/${workspaceId}/members/${carol.userId}`, { role: "member" })).status).toBe(200);
    received.length = 0;
    const open = newId();
    await alice.tx([{ type: "page.create", id: open, parentId: null, kind: "page", title: "Ouvert", position: "a3" }]);
    await settled();
    expect(titles()).toEqual([]);
    const [demoted] = await server.db.select().from(webhooks).where(eq(webhooks.id, first.data.webhook.id));
    expect(demoted).toMatchObject({ lastError: "creator", nextAttemptAt: null });
    expect(demoted!.disabledAt).not.toBeNull();

    // Administrator again, she sets up another; once she leaves, it speaks for nobody either.
    expect((await alice.request("POST", `/api/workspaces/${workspaceId}/members/${carol.userId}`, { role: "admin" })).status).toBe(200);
    const second = await carol.request<{ webhook: { id: string } }>("POST", `/api/workspaces/${workspaceId}/webhooks`, { url: receiverUrl });
    await alice.tx([{ type: "page.update", id: open, patch: { title: "Pendant son mandat" } }]);
    await settled();
    expect(titles()).toEqual(["Pendant son mandat"]);
    await alice.request("DELETE", `/api/workspaces/${workspaceId}/members/${carol.userId}`);
    await alice.tx([{ type: "page.update", id: open, patch: { title: "Après son départ" } }]);
    await settled();
    expect(titles()).toEqual(["Pendant son mandat"]);
    const [stopped] = await server.db.select().from(webhooks).where(eq(webhooks.id, second.data.webhook.id));
    expect(stopped).toMatchObject({ lastError: "creator" });
    expect(stopped!.disabledAt).not.toBeNull();
  });

  it("reach only the public internet unless the operator allows a private network", async () => {
    const port = (receiver.address() as AddressInfo).port;
    for (const address of [`http://127.0.0.1:${port}/`, `http://localhost:${port}/`, "http://[::1]/", "http://10.0.0.1/"]) {
      const refused = await postJson(address, "{}", { headers: {}, timeoutMs: 2_000, privateNetworks: false }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(refused, address).toBeInstanceOf(PostError);
      expect((refused as PostError).reason, address).toBe("private");
    }
    expect((await postJson(`http://127.0.0.1:${port}/`, "{}", { headers: {}, timeoutMs: 2_000, privateNetworks: true })).status).toBe(200);
  });

  it("say so when the journal no longer holds changes they could not send", async () => {
    const created = await alice.request<{ webhook: { id: string } }>("POST", `/api/workspaces/${workspaceId}/webhooks`, { url: receiverUrl });
    const { id } = created.data.webhook;
    await alice.request("POST", `/api/webhooks/${id}/disable`);
    await alice.tx([{ type: "page.create", id: newId(), parentId: null, kind: "page", title: "Pendant un long arrêt", position: "a3" }]);
    // Stopped past the 30 days the journal keeps: the purge takes what it never sent.
    await purgeJournal(server.db, new Date(Date.now() + 1_000));
    const [{ floor } = { floor: 0 }] = await server.db.select({ floor: workspaces.journalFloor }).from(workspaces).where(eq(workspaces.id, workspaceId));
    const [before] = await server.db.select().from(webhooks).where(eq(webhooks.id, id));
    expect(before!.deliveredSeq).toBeLessThan(floor);

    await alice.request("POST", `/api/webhooks/${id}/enable`);
    await settled();
    const mine = () => deliveries().filter((payload) => payload.webhookId === id);
    expect(mine()).toEqual([expect.objectContaining({ missed: { after: before!.deliveredSeq, upTo: floor }, events: [] })]);

    // Then it goes on with what comes next.
    await alice.tx([{ type: "page.create", id: newId(), parentId: null, kind: "page", title: "Après la reprise", position: "a4" }]);
    await settled();
    expect(mine().at(-1)!.events.map((event) => (event.record as { title: string }).title)).toEqual(["Après la reprise"]);
    expect((await alice.request("POST", `/api/webhooks/${id}/delete`)).status).toBe(200);
  });
});
