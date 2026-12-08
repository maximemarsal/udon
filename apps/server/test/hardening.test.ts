import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createDatabaseOps,
  newId,
  positionBetween,
  positionsAfter,
  treeChannel,
  type Change,
  type Op,
  type Page,
  type PageAccess,
  type SearchHit,
  type ServerMessage,
  type WorkspaceSnapshot,
} from "@app/shared";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { startServer } from "../src/server";

/**
 * Defects found by reading the code, each pinned by the scenario that showed it: a page nested in
 * a row, an invitation whose author left, sharing settings changed outside the journal…
 */
const here = path.dirname(fileURLToPath(import.meta.url));
let server: Awaited<ReturnType<typeof startServer>>;
let base: string;

beforeAll(async () => {
  server = await startServer({
    port: 0,
    databaseUrl: process.env.TEST_DATABASE_URL ?? null,
    dataDir: null,
    appUrl: null,
    secret: "test-secret-test-secret-test-secret",
    migrationsDir: path.resolve(here, "../drizzle"),
    webDist: null,
  });
  base = `http://localhost:${server.port}`;
});

afterAll(async () => {
  await server.close();
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timeout");
    await pause(20);
  }
}

class Client {
  cookie = "";
  userId = "";
  constructor(public name: string) {}

  async request<T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: T }> {
    const response = await fetch(base + url, {
      method,
      headers: { "content-type": "application/json", origin: base, cookie: this.cookie, ...headers },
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
    this.userId = result.data?.user?.id ?? "";
    return result;
  }

  /** Creates the account and joins the workspace through an invitation. */
  async join(inviteToken: string) {
    expect((await this.signUp(inviteToken)).status).toBe(200);
    return this.request<{ pageId: string | null }>("POST", `/api/invites/${inviteToken}/accept`);
  }

  tx(ops: Op[]) {
    return this.request<{ seq: number; changes?: Change[]; error?: string }>("POST", "/api/tx", { workspaceId, txId: newId(), ops });
  }

  async status(ops: Op[]) {
    return (await this.tx(ops)).status;
  }

  /** The pages of the tree this person is given, trash aside. */
  async sees() {
    const snapshot = (await this.request<WorkspaceSnapshot>("GET", `/api/workspaces/${workspaceId}/snapshot`)).data;
    return new Set(snapshot.pages.filter((page) => !page.deletedAt).map((page) => page.id));
  }

  async page(id: string) {
    return (await this.request<{ page: Page }>("GET", `/api/pages/${id}`)).data.page;
  }

  /** Opens the data channel on the page tree and records everything received. */
  async live() {
    const ws = new WebSocket(`ws://localhost:${server.port}/api/sync`, { headers: { cookie: this.cookie } });
    const changes: Change[] = [];
    const resyncs: string[][] = [];
    const events: { name: string; payload: Record<string, unknown> }[] = [];
    const errors: string[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const subscribed = new Promise<void>((resolve) => {
      ws.on("message", (raw) => {
        const message = JSON.parse(raw.toString()) as ServerMessage;
        if (message.t === "subscribed") resolve();
        if (message.t === "changes") changes.push(...message.changes);
        if (message.t === "resync") resyncs.push(message.channels);
        if (message.t === "event") events.push({ name: message.name, payload: message.payload });
        if (message.t === "error") errors.push(message.message);
      });
    });
    ws.send(JSON.stringify({ t: "sub", channels: [treeChannel(workspaceId)], since: null }));
    await subscribed;
    return { changes, resyncs, events, errors, send: (message: unknown) => ws.send(JSON.stringify(message)), close: () => ws.close() };
  }

  /** Opens the body of a page, as the editor does; `token` stands for a public link. */
  async collab(pageId: string, token = "session") {
    const cookie = this.cookie;
    class CookieSocket extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols, { headers: { cookie } });
      }
    }
    const socket = new HocuspocusProviderWebsocket({ url: `ws://localhost:${server.port}/api/collab`, WebSocketPolyfill: CookieSocket });
    const provider = new HocuspocusProvider({ websocketProvider: socket, name: `page.${pageId}`, document: new Y.Doc(), token });
    provider.attach();
    await new Promise<void>((resolve, reject) => {
      provider.on("synced", () => resolve());
      provider.on("authenticationFailed", () => reject(new Error("authentication failed")));
    });
    return { text: provider.document.getText("probe"), close: () => (provider.destroy(), socket.destroy()) };
  }
}

const alice = new Client("alice"); // owner
const bob = new Client("bob"); // member
const carol = new Client("carol"); // member, left out of what is restricted
const gina = new Client("gina"); // guest, invited to the lobby

let workspaceId = "";
const lobby = newId();

const page = (id: string, parentId: string | null, title: string): Op => ({
  type: "page.create",
  id,
  parentId,
  kind: "page",
  title,
  position: positionBetween(null, null),
});
const access = (id: string, value: Partial<PageAccess> | null): Op => ({
  type: "page.setAccess",
  id,
  access: value && { restricted: false, grants: {}, ...value },
});
const invite = async (body: { role: "member" | "guest"; pageId?: string; singleUse?: boolean }, by: Client = alice) =>
  (await by.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`, body)).data.token;
const member = (userId: string) => `/api/workspaces/${workspaceId}/members/${userId}`;

beforeAll(async () => {
  await alice.signUp();
  workspaceId = (await alice.request<{ workspace: { id: string } }>("POST", "/api/setup", { workspaceName: "Atelier" })).data.workspace.id;
  const members = await invite({ role: "member" });
  for (const person of [bob, carol]) expect((await person.join(members)).status).toBe(200);
  expect(await alice.status([page(lobby, null, "Accueil")])).toBe(200);
  expect((await gina.join(await invite({ role: "guest", pageId: lobby }))).status).toBe(200);
});

describe("the page tree a person is given", () => {
  it("decides a page nested in a database row through the row and its database", async () => {
    const vault = createDatabaseOps({ parentId: null, position: positionBetween(null, null), title: "Coffre", titlePropertyName: "Nom", viewName: "Table" });
    const [row, nested, deeper] = [newId(), newId(), newId()];
    expect(await alice.status([...vault.ops, page(row, vault.databaseId, "Ligne"), page(nested, row, "Note dans la ligne"), page(deeper, nested, "Plus bas")])).toBe(200);
    expect(await alice.status([access(vault.databaseId, { restricted: true, grants: { [bob.userId]: "write", [gina.userId]: "read" } })])).toBe(200);

    // Rows are not part of the tree, but what is under them is: the way up goes through them.
    for (const reader of [alice, bob, gina]) {
      const seen = await reader.sees();
      for (const id of [nested, deeper]) expect(seen, reader.name).toContain(id);
    }
    const hidden = await carol.sees();
    for (const id of [vault.databaseId, nested, deeper]) expect(hidden).not.toContain(id);
    expect((await carol.request("GET", `/api/pages/${nested}`)).status).toBe(404);
  });
});

describe("accepting an invitation", () => {
  it("never takes away what the person could already do on the page", async () => {
    const [welcome, plan] = [newId(), newId()];
    expect(await alice.status([page(welcome, null, "Pour commencer"), page(plan, null, "Plan")])).toBe(200);

    // A new member invited "starting with this page" writes there like everywhere else.
    const dave = new Client("dave");
    expect((await dave.join(await invite({ role: "member", pageId: welcome }))).data.pageId).toBe(welcome);
    expect(await dave.status([{ type: "page.update", id: welcome, patch: { title: "Bienvenue Dave" } }])).toBe(200);
    expect((await alice.page(welcome)).access).toBeNull();

    // Someone already there who opens a link to a page they edit keeps editing it.
    expect((await carol.request("POST", `/api/invites/${await invite({ role: "guest", pageId: plan })}/accept`)).status).toBe(200);
    expect(await carol.status([{ type: "page.update", id: plan, patch: { title: "Plan de Carol" } }])).toBe(200);
    expect((await alice.page(plan)).access).toBeNull();
  });

  it("joins and opens the page in one go", async () => {
    const shared = newId();
    expect(await alice.status([page(shared, null, "Dossier")])).toBe(200);
    const frank = new Client("frank");
    expect((await frank.join(await invite({ role: "guest", pageId: shared, singleUse: true }))).status).toBe(200);
    expect([...(await frank.sees())]).toEqual([shared]);
  });

  it("stop working when whoever made them is no longer an administrator: nobody comes back through a link of their own", async () => {
    const eve = new Client("eve");
    expect((await eve.join(await invite({ role: "member" }))).status).toBe(200);
    expect((await alice.request("POST", member(eve.userId), { role: "admin" })).status).toBe(200);
    const [own, demoted] = [await invite({ role: "member" }, eve), await invite({ role: "member" }, eve)];
    const kept = await invite({ role: "member" });

    expect((await alice.request("POST", member(eve.userId), { role: "member" })).status).toBe(200);
    expect((await eve.request("GET", `/api/invites/${demoted}`)).status).toBe(404);
    expect((await alice.request("DELETE", member(eve.userId))).status).toBe(200);
    expect((await eve.request("POST", `/api/invites/${own}/accept`)).status).toBe(404);
    expect(await eve.request("GET", "/api/me").then((result) => (result.data as { workspaces: unknown[] }).workspaces)).toEqual([]);
    // Those made by administrators still in place keep working.
    expect((await new Client("gus").join(kept)).status).toBe(200);
  });

  it("let a single-use link create one account only", async () => {
    const token = await invite({ role: "member", singleUse: true });
    const [first, second] = [new Client("hana"), new Client("ivan")];
    expect((await first.signUp(token)).status).toBe(200);
    // The link is claimed by the account it created, even before it is accepted.
    expect((await second.signUp(token)).status).toBe(403);
    expect((await first.request("POST", `/api/invites/${token}/accept`)).status).toBe(200);
  });

  it("promote a guest invited as a member, without holding them below their colleagues", async () => {
    const [handbook, restricted] = [newId(), newId()];
    expect(await alice.status([page(handbook, null, "Guide"), page(restricted, null, "Direction")])).toBe(200);
    const jade = new Client("jade");
    expect((await jade.join(await invite({ role: "guest", pageId: handbook }))).status).toBe(200);
    expect(await alice.status([access(restricted, { restricted: true, grants: { [jade.userId]: "read" } })])).toBe(200);
    expect(await jade.status([{ type: "page.update", id: handbook, patch: { title: "Guide de Jade" } }])).toBe(403);

    expect((await jade.request("POST", `/api/invites/${await invite({ role: "member" })}/accept`)).status).toBe(200);
    const listed = await alice.request<{ members: { userId: string; role: string }[] }>("GET", `/api/workspaces/${workspaceId}/members`);
    expect(listed.data.members.find((person) => person.userId === jade.userId)?.role).toBe("member");
    // The read access the guest invitation gave her only narrowed what members get: it is gone.
    expect((await alice.page(handbook)).access).toBeNull();
    expect(await jade.status([{ type: "page.update", id: handbook, patch: { title: "Guide de Jade" } }])).toBe(200);
    // What opened a restricted page to her stays.
    expect((await alice.page(restricted)).access?.grants[jade.userId]).toBe("read");
  });
});

describe("removing someone", () => {
  it("takes their name out of the sharing settings through the journal, like any other change", async () => {
    const zoe = new Client("zoe");
    expect((await zoe.join(await invite({ role: "member" }))).status).toBe(200);
    const [named, alsoNamed] = [newId(), newId()];
    expect(await alice.status([page(named, null, "Partagé avec Zoé"), page(alsoNamed, null, "Restreint")])).toBe(200);
    expect(await alice.status([access(named, { grants: { [zoe.userId]: "read" } })])).toBe(200);
    expect(await alice.status([access(alsoNamed, { restricted: true, grants: { [zoe.userId]: "write", [bob.userId]: "write" } })])).toBe(200);

    const live = await bob.live();
    expect((await alice.request("DELETE", member(zoe.userId))).status).toBe(200);
    // Bob's copy of the pages follows without reloading anything: the change comes with its sequence number.
    const settings = (id: string) => live.changes.filter((change) => change.id === id && change.op === "upsert").at(-1)?.record as Page | undefined;
    await until(() => settings(named) !== undefined && settings(alsoNamed) !== undefined);
    expect(settings(named)!.access).toBeNull();
    expect(settings(alsoNamed)!.access).toEqual({ restricted: true, members: null, grants: { [bob.userId]: "write" }, publicToken: null });
    expect(settings(named)!.seq).toBeGreaterThan(0);
    expect((await alice.page(named)).access).toBeNull();
    live.close();
  });
});

describe("live events", () => {
  it("tell about the discussions of a page only to those who may read it", async () => {
    const quiet = newId();
    expect(await alice.status([page(quiet, null, "Discret")])).toBe(200);
    expect(await alice.status([access(quiet, { restricted: true, grants: { [bob.userId]: "read" } })])).toBe(200);
    const [reader, outsider] = [await bob.live(), await carol.live()];
    expect((await alice.request("POST", `/api/pages/${quiet}/comments`, { body: "Entre nous." })).status).toBe(200);
    expect((await alice.request("POST", `/api/pages/${lobby}/comments`, { body: "Pour tous." })).status).toBe(200);

    const about = (events: { name: string; payload: Record<string, unknown> }[]) => events.filter((event) => event.name === "comments").map((event) => event.payload.pageId);
    await until(() => about(reader.events).length === 2 && about(outsider.events).includes(lobby));
    expect(about(reader.events)).toEqual([quiet, lobby]);
    expect(about(outsider.events)).toEqual([lobby]);
    reader.close();
    outsider.close();
  });

  it("refuse a message that is not one of those a client sends", async () => {
    const live = await bob.live();
    for (const message of [{ t: "sub" }, { t: "sub", channels: "tree", since: null }, { t: "sub", channels: [treeChannel(workspaceId)], since: "0" }, { t: "unsub", channels: null }, { t: "nonsense" }, 7]) {
      live.send(message);
    }
    await until(() => live.errors.length === 6);
    expect(new Set(live.errors)).toEqual(new Set(["invalid message"]));
    // The connection is still good for what it followed.
    expect(await alice.status([{ type: "page.update", id: lobby, patch: { title: "Accueil !" } }])).toBe(200);
    await until(() => live.changes.some((change) => change.id === lobby));
    live.close();
  });
});

describe("lists that are cut to a size", () => {
  const many = (count: number, title: (index: number) => string, parentId: string | null = null) =>
    positionsAfter(null, count).map((position, index): Op => ({ type: "page.create", id: newId(), parentId, kind: "page", title: title(index), position }));
  const titles = (pages: { title: string }[]) => pages.map((item) => item.title).sort();

  it("find what a guest may read in search, however many pages they may not", async () => {
    // Hundreds of invoices the guest may not see, created first, and three she may.
    for (let batch = 0; batch < 2; batch++) expect(await alice.status(many(300, (index) => `Facture ${batch * 300 + index}`))).toBe(200);
    expect(await alice.status(many(3, (index) => `Facture visible ${index}`, lobby))).toBe(200);

    const search = await gina.request<{ hits: SearchHit[] }>("GET", `/api/workspaces/${workspaceId}/search?q=facture`);
    expect(titles(search.data.hits.map((hit) => hit.page))).toEqual(["Facture visible 0", "Facture visible 1", "Facture visible 2"]);
    // Someone who may read everything still gets a full page of results, best first.
    const all = await alice.request<{ hits: SearchHit[] }>("GET", `/api/workspaces/${workspaceId}/search?q=facture 1`);
    expect(all.data.hits).toHaveLength(30);
    expect(all.data.hits.every((hit) => hit.page.title.startsWith("Facture 1"))).toBe(true);
  }, 60_000);

  it("show a guest what she may read in the trash, however much she may not", async () => {
    const draft = newId();
    expect(await alice.status([page(draft, lobby, "Brouillon"), { type: "page.trash", id: draft }])).toBe(200);
    for (let batch = 0; batch < 2; batch++) {
      const hidden = many(255, (index) => `Ancien ${index}`);
      expect(await alice.status(hidden)).toBe(200);
      expect(await alice.status(hidden.map((op): Op => ({ type: "page.trash", id: (op as { id: string }).id })))).toBe(200);
    }

    const trash = await gina.request<{ pages: Page[] }>("GET", `/api/workspaces/${workspaceId}/trash`);
    expect(trash.data.pages.map((item) => item.id)).toEqual([draft]);
  }, 60_000);
});

describe("open page bodies", () => {
  it("close for the holder of a public link when a page above goes to the trash", async () => {
    const [folder, published] = [newId(), newId()];
    const token = "q".repeat(43);
    expect(await alice.status([page(folder, null, "Dossier public"), page(published, folder, "Tarifs"), access(published, { publicToken: token })])).toBe(200);
    const author = await alice.collab(published);
    const visitor = await new Client("visitor").collab(published, `public:${token}`);
    author.text.insert(0, "avant");
    await until(() => visitor.text.toString() === "avant");

    expect(await alice.status([{ type: "page.trash", id: folder }])).toBe(200);
    await pause(300);
    author.text.insert(0, "après ");
    await pause(300);
    expect(visitor.text.toString()).toBe("avant");
    for (const connection of [author, visitor]) connection.close();
  });

  it("close when their page is deleted for good, and nothing is saved into it any more", async () => {
    const doomed = newId();
    expect(await alice.status([page(doomed, null, "Éphémère")])).toBe(200);
    const [author, reader] = [await alice.collab(doomed), await bob.collab(doomed)];
    author.text.insert(0, "avant");
    await until(() => reader.text.toString() === "avant");

    const errors = vi.spyOn(console, "error");
    try {
      // Typed just before the deletion: still waiting to be saved when the page goes.
      author.text.insert(0, "dernier mot ");
      expect(await alice.status([{ type: "page.trash", id: doomed }])).toBe(200);
      expect(await alice.status([{ type: "page.delete", id: doomed }])).toBe(200);
      await pause(300);
      author.text.insert(0, "trop tard ");
      await pause(2_500); // past the delay before a body is saved
      expect(reader.text.toString()).not.toContain("trop tard");
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      for (const connection of [author, reader]) connection.close();
    }
  }, 10_000);
});

describe("a change of sharing", () => {
  it("asks to reload only the people it may change something for", async () => {
    const note = newId();
    expect(await alice.status([page(note, null, "Note d'équipe")])).toBe(200);
    const [named, bystander] = [await carol.live(), await bob.live()];

    // Naming Carol changes nothing for Bob, who keeps writing there as a member.
    expect(await alice.status([access(note, { grants: { [carol.userId]: "read" } })])).toBe(200);
    await until(() => named.resyncs.length === 1);
    await pause(200);
    expect(bystander.resyncs).toEqual([]);

    // Restricting the page changes it for everyone.
    expect(await alice.status([access(note, { restricted: true, grants: { [carol.userId]: "read" } })])).toBe(200);
    await until(() => named.resyncs.length === 2 && bystander.resyncs.length === 1);
    named.close();
    bystander.close();
  });
});
