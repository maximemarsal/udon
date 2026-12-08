import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createDatabaseOps,
  databaseChannel,
  newId,
  positionBetween,
  treeChannel,
  type Change,
  type FileRef,
  type Op,
  type Page,
  type PageAccess,
  type ServerMessage,
  type WorkspaceSnapshot,
} from "@app/shared";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { pages } from "../src/db/schema";
import { startServer } from "../src/server";

/**
 * Who may see and change what. Every way out of the server is tried by the people who must get
 * nothing: a stranger with an account, a guest invited to another page, and a member of the
 * workspace left out of a restricted page.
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

class Client {
  cookie = "";
  userId = "";
  constructor(public name: string) {}

  async raw(method: string, url: string, init: RequestInit = {}): Promise<Response> {
    const response = await fetch(base + url, {
      method,
      ...init,
      headers: { origin: base, cookie: this.cookie, ...(init.headers as Record<string, string>) },
    });
    const setCookie = response.headers.getSetCookie();
    if (setCookie.length > 0) {
      const jar = new Map(this.cookie.split("; ").filter(Boolean).map((pair) => [pair.split("=")[0]!, pair] as const));
      for (const value of setCookie) jar.set(value.split("=")[0]!, value.split(";")[0]!);
      this.cookie = [...jar.values()].join("; ");
    }
    return response;
  }

  async request<T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: T }> {
    const response = await this.raw(method, url, {
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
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

  tx(ops: Op[], txId: string = newId()) {
    return this.request<{ seq: number; changes?: Change[]; error?: string }>("POST", "/api/tx", { workspaceId, txId, ops });
  }

  async snapshot() {
    return (await this.request<WorkspaceSnapshot>("GET", `/api/workspaces/${workspaceId}/snapshot`)).data;
  }

  /** The pages of the tree this person is given, trash aside. */
  async sees() {
    return new Set((await this.snapshot()).pages.filter((page) => !page.deletedAt).map((page) => page.id));
  }

  async upload(name: string, content: string) {
    const form = new FormData();
    form.append("file", new File([content], name, { type: "image/png" }));
    const response = await this.raw("POST", `/api/workspaces/${workspaceId}/files`, { body: form });
    return { status: response.status, file: ((await response.json()) as { file?: FileRef }).file };
  }

  /** Opens the data channel and records everything received. */
  async live(channels: string[], since: number | null = null) {
    const ws = new WebSocket(`ws://localhost:${server.port}/api/sync`, { headers: { cookie: this.cookie } });
    const received: Change[] = [];
    const resyncs: string[][] = [];
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const subscribed = new Promise<string[]>((resolve) => {
      ws.on("message", (raw) => {
        const message = JSON.parse(raw.toString()) as ServerMessage;
        if (message.t === "subscribed") resolve(message.channels);
        if (message.t === "changes") received.push(...message.changes);
        if (message.t === "resync") resyncs.push(message.channels);
      });
    });
    ws.send(JSON.stringify({ t: "sub", channels, since }));
    const allowed = await subscribed;
    return { allowed, received, resyncs, ids: () => new Set(received.map((change) => change.id)), close: () => ws.close() };
  }

  /** Opens the collaborative body of a page, as the editor does; `token` stands for a public link. */
  collab(pageId: string, token = "session") {
    const cookie = this.cookie;
    class CookieSocket extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols, { headers: { cookie } });
      }
    }
    const socket = new HocuspocusProviderWebsocket({ url: `ws://localhost:${server.port}/api/collab`, WebSocketPolyfill: CookieSocket });
    const document = new Y.Doc();
    const provider = new HocuspocusProvider({ websocketProvider: socket, name: `page.${pageId}`, document, token });
    provider.attach();
    const synced = new Promise<boolean>((resolve) => {
      provider.on("synced", () => resolve(true));
      provider.on("authenticationFailed", () => resolve(false));
    });
    const text = document.getText("probe");
    return { document, text, synced, provider, close: () => { provider.destroy(); socket.destroy(); } };
  }
}

async function until(condition: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timeout");
    await pause(20);
  }
}

const alice = new Client("alice"); // owner
const bob = new Client("bob"); // member, named on the restricted page
const carol = new Client("carol"); // member, left out of the restricted page
const gina = new Client("gina"); // guest, invited to one page
const mallory = new Client("mallory"); // has an account, belongs to nothing
const anonymous = new Client("anonymous");
const outsiders = [carol, gina, mallory];

let workspaceId = "";
let memberInvite = "";
const open = newId();
const secret = newId();
const secretChild = newId();
const shared = newId();
const sharedChild = newId();
let vault = "";
let vaultRow = "";
let vaultTitleProperty = "";
let vaultView = "";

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

describe("setting the scene", () => {
  it("creates a workspace with members, a guest, and a restricted area", async () => {
    await alice.signUp();
    const setup = await alice.request<{ workspace: { id: string } }>("POST", "/api/setup", { workspaceName: "Atelier" });
    workspaceId = setup.data.workspace.id;

    const invite = await alice.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`, { role: "member" });
    memberInvite = invite.data.token;
    for (const member of [bob, carol]) {
      expect((await member.signUp(memberInvite)).status).toBe(200);
      expect((await member.request("POST", `/api/invites/${memberInvite}/accept`)).status).toBe(200);
    }
    expect((await mallory.signUp(memberInvite)).status).toBe(200); // never accepts

    const database = createDatabaseOps({ parentId: secret, position: positionBetween(null, null), title: "Coffre", titlePropertyName: "Nom", viewName: "Tableau" });
    vault = database.databaseId;
    vaultTitleProperty = database.titlePropertyId;
    vaultView = database.viewId;
    vaultRow = newId();
    const created = await alice.tx([
      page(open, null, "Ouvert"),
      page(secret, null, "Secret"),
      page(secretChild, secret, "Sous-page secrète"),
      page(shared, null, "Partagé"),
      page(sharedChild, shared, "Sous-page partagée"),
      ...database.ops,
      page(vaultRow, vault, "Ligne du coffre"),
    ]);
    expect(created.status).toBe(200);
    expect((await alice.tx([access(secret, { restricted: true, grants: { [bob.userId]: "write" } })])).status).toBe(200);

    const guestInvite = await alice.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`, { role: "guest", pageId: shared, singleUse: true });
    expect(guestInvite.status).toBe(200);
    const info = await anonymous.request<{ role: string; pageTitle: string }>("GET", `/api/invites/${guestInvite.data.token}`);
    expect(info.data).toMatchObject({ role: "guest", pageTitle: "Partagé" });
    expect((await gina.signUp(guestInvite.data.token)).status).toBe(200);
    const accepted = await gina.request<{ pageId: string }>("POST", `/api/invites/${guestInvite.data.token}/accept`);
    expect(accepted.data.pageId).toBe(shared);
  });
});

describe("reading", () => {
  it("gives each person their own view of the page tree", async () => {
    const everything = [open, secret, secretChild, shared, sharedChild, vault];
    for (const id of everything) expect(await alice.sees()).toContain(id);
    for (const id of everything) expect(await bob.sees()).toContain(id);

    const carolSees = await carol.sees();
    for (const id of [open, shared, sharedChild]) expect(carolSees).toContain(id);
    for (const id of [secret, secretChild, vault]) expect(carolSees).not.toContain(id);

    expect([...(await gina.sees())].sort()).toEqual([shared, sharedChild].sort());
    expect((await mallory.request("GET", `/api/workspaces/${workspaceId}/snapshot`)).status).toBe(404);
    expect((await anonymous.request("GET", `/api/workspaces/${workspaceId}/snapshot`)).status).toBe(401);
  });

  it("shows a guest the names of the people, never their addresses", async () => {
    const members = (await gina.snapshot()).members;
    expect(members).toHaveLength(4);
    expect(members.filter((member) => member.email !== "").map((member) => member.userId)).toEqual([gina.userId]);
    const listed = await gina.request<{ members: { email: string; userId: string }[] }>("GET", `/api/workspaces/${workspaceId}/members`);
    expect(listed.data.members.filter((member) => member.email !== "").map((member) => member.userId)).toEqual([gina.userId]);
    expect((await carol.snapshot()).members.every((member) => member.email !== "")).toBe(true);
    expect((await mallory.request("GET", `/api/workspaces/${workspaceId}/members`)).status).toBe(404);
  });

  it("refuses single pages, rows and databases to those who may not read them", async () => {
    for (const person of outsiders) {
      for (const id of [secret, secretChild, vault, vaultRow]) {
        expect((await person.request("GET", `/api/pages/${id}`)).status, `${person.name} ${id}`).toBe(404);
      }
      expect((await person.request("GET", `/api/databases/${vault}/snapshot`)).status).toBe(404);
    }
    expect((await mallory.request("GET", `/api/pages/${open}`)).status).toBe(404);
    expect((await gina.request("GET", `/api/pages/${open}`)).status).toBe(404);
    expect((await gina.request("GET", `/api/pages/${sharedChild}`)).status).toBe(200);
    expect((await bob.request("GET", `/api/pages/${vaultRow}`)).status).toBe(200);
    expect((await bob.request("GET", `/api/databases/${vault}/snapshot`)).status).toBe(200);
  });

  it("lists in the trash only what the person could read", async () => {
    const [trashedOpen, trashedSecret, trashedRow] = [newId(), newId(), newId()];
    await alice.tx([page(trashedOpen, null, "Brouillon"), page(trashedSecret, secret, "Brouillon secret"), page(trashedRow, vault, "Ligne jetée")]);
    await alice.tx([trashedOpen, trashedSecret, trashedRow].map((id): Op => ({ type: "page.trash", id })));
    const trash = async (person: Client) => {
      const result = await person.request<{ pages: Page[] }>("GET", `/api/workspaces/${workspaceId}/trash`);
      return { status: result.status, ids: (result.data?.pages ?? []).map((item) => item.id).sort() };
    };
    expect((await trash(bob)).ids).toEqual([trashedOpen, trashedSecret, trashedRow].sort());
    expect((await trash(carol)).ids).toEqual([trashedOpen]);
    expect((await trash(gina)).ids).toEqual([]);
    expect((await trash(mallory)).status).toBe(404);
  });

  it("serves files to the people of the workspace only, and takes them from those who can edit", async () => {
    const { file } = await alice.upload("plan.png", "plan");
    expect((await carol.raw("GET", file!.url)).status).toBe(200);
    expect((await gina.raw("GET", file!.url)).status).toBe(200);
    expect((await mallory.raw("GET", file!.url)).status).toBe(404);
    expect((await anonymous.raw("GET", file!.url)).status).toBe(404);

    expect((await mallory.upload("x.png", "x")).status).toBe(403);
    expect((await gina.upload("x.png", "x")).status).toBe(403); // reads one page, edits none
    expect((await carol.upload("x.png", "x")).status).toBe(200);
  });
});

describe("live channels", () => {
  it("refuses to subscribe those who may not read", async () => {
    for (const person of outsiders) {
      const live = await person.live([databaseChannel(vault)]);
      expect(live.allowed).toEqual([]);
      live.close();
    }
    const stranger = await mallory.live([treeChannel(workspaceId)]);
    expect(stranger.allowed).toEqual([]);
    stranger.close();
  });

  it("sends each connection only the pages its user may read, live and when catching up", async () => {
    const tree = treeChannel(workspaceId);
    const lives = { bob: await bob.live([tree, databaseChannel(vault)]), carol: await carol.live([tree]), gina: await gina.live([tree]) };
    const rename = (id: string, title: string): Op => ({ type: "page.update", id, patch: { title } });
    const start = (await alice.request<{ seq: number }>("GET", `/api/workspaces/${workspaceId}/snapshot`)).data.seq;
    await alice.tx([rename(secret, "Secret !"), rename(secretChild, "Sous-page secrète !"), rename(vault, "Coffre !"), rename(vaultRow, "Ligne !")]);
    await alice.tx([rename(open, "Ouvert !"), rename(shared, "Partagé !")]);

    await until(() => lives.bob.ids().has(shared) && lives.carol.ids().has(shared) && lives.gina.ids().has(shared));
    expect(lives.bob.ids()).toEqual(new Set([secret, secretChild, vault, vaultRow, open, shared]));
    expect(lives.carol.ids()).toEqual(new Set([open, shared]));
    expect(lives.gina.ids()).toEqual(new Set([shared]));
    for (const live of Object.values(lives)) live.close();

    // The journal holds every page: a reconnection must not hand over those the person may not read.
    const hidden = [secret, secretChild, vault];
    const carolCatchUp = await carol.live([tree], start);
    expect(carolCatchUp.ids()).toEqual(new Set([open, shared]));
    for (const id of hidden) expect(carolCatchUp.ids().has(id)).toBe(false);
    const ginaCatchUp = await gina.live([tree], start);
    expect([...ginaCatchUp.ids()]).toEqual([shared]);
    expect(JSON.stringify(carolCatchUp.received)).not.toContain("Secret");
    carolCatchUp.close();
    ginaCatchUp.close();

    // From before the sharing was set, the journal cannot say what it opened or closed: the tab loads its data again.
    const fromTheStart = await gina.live([tree], 0);
    await until(() => fromTheStart.resyncs.length > 0);
    expect(fromTheStart.resyncs[0]).toEqual([tree]);
    expect(fromTheStart.received).toEqual([]);
    fromTheStart.close();
  });

  it("opens the text of a page only to its readers, and lets only its editors write", async () => {
    for (const person of outsiders) {
      const refused = person.collab(secret);
      expect(await refused.synced, person.name).toBe(false);
      refused.close();
    }
    const writer = alice.collab(shared);
    const reader = gina.collab(shared);
    const witness = bob.collab(shared);
    expect(await Promise.all([writer.synced, reader.synced, witness.synced])).toEqual([true, true, true]);
    writer.text.insert(0, "bonjour");
    await until(() => reader.text.toString() === "bonjour");
    reader.text.insert(0, "pirate ");
    await pause(400);
    expect(witness.text.toString()).toBe("bonjour");
    for (const connection of [writer, reader, witness]) connection.close();
  });
});

describe("writing", () => {
  const status = async (person: Client, ops: Op[]) => (await person.tx(ops)).status;
  const rename = (id: string): Op => ({ type: "page.update", id, patch: { title: "piraté" } });

  it("answers as if the page did not exist to someone who may not read it", async () => {
    for (const person of [carol, gina]) {
      expect(await status(person, [rename(secret)])).toBe(404);
      expect(await status(person, [rename(vaultRow)])).toBe(404);
      expect(await status(person, [{ type: "page.setProps", id: vaultRow, props: { [vaultTitleProperty]: "piraté" } }])).toBe(404);
      expect(await status(person, [page(newId(), secret, "intrus")])).toBe(404);
      expect(await status(person, [page(newId(), vault, "ligne intruse")])).toBe(404);
      expect(await status(person, [{ type: "page.trash", id: secretChild }])).toBe(404);
      expect(await status(person, [access(secret, null)])).toBe(404);
      expect(await status(person, [{ type: "property.create", id: newId(), databaseId: vault, name: "x", propertyType: "text", position: "a0" }])).toBe(404);
      expect(await status(person, [{ type: "property.update", id: vaultTitleProperty, patch: { name: "x" } }])).toBe(404);
      expect(await status(person, [{ type: "view.update", id: vaultView, patch: { name: "x" } }])).toBe(404);
      expect(await status(person, [{ type: "view.delete", id: vaultView }])).toBe(404);
    }
    expect(await status(mallory, [rename(open)])).toBe(403);
    // Nothing moves into or out of an area the author cannot write.
    const own = newId();
    expect(await status(carol, [page(own, null, "À moi")])).toBe(200);
    expect(await status(carol, [{ type: "page.move", id: own, parentId: secret, position: "a0" }])).toBe(404);
    expect(await status(carol, [{ type: "page.move", id: secretChild, parentId: null, position: "a0" }])).toBe(404);
    // A transaction cannot grant itself what its next operation needs.
    expect(await status(carol, [access(secret, { grants: { [carol.userId]: "write" } }), rename(secret)])).toBe(404);
    const stored = await alice.request<{ page: Page }>("GET", `/api/pages/${secret}`);
    expect(stored.data.page.title).toBe("Secret !");
    expect(stored.data.page.access?.grants).toEqual({ [bob.userId]: "write" });
  });

  it("refuses to change what the person may only read, and keeps guests out of the root", async () => {
    expect(await status(gina, [rename(shared)])).toBe(403);
    expect(await status(gina, [page(newId(), shared, "sous-page")])).toBe(403);
    expect(await status(gina, [{ type: "page.trash", id: sharedChild }])).toBe(403);
    expect(await status(gina, [page(newId(), null, "racine")])).toBe(403);

    // Promoted to editor of the page, the guest writes inside it, and nowhere else.
    expect(await status(alice, [access(shared, { grants: { [gina.userId]: "write" } })])).toBe(200);
    expect(await status(gina, [{ type: "page.update", id: shared, patch: { title: "Partagé" } }])).toBe(200);
    expect(await status(gina, [page(newId(), shared, "Note de l'invitée")])).toBe(200);
    expect((await gina.upload("croquis.png", "croquis")).status).toBe(200);
    expect(await status(gina, [page(newId(), null, "racine")])).toBe(403);
    expect(await status(gina, [{ type: "page.move", id: sharedChild, parentId: null, position: "a0" }])).toBe(403);
    expect(await status(gina, [rename(open)])).toBe(404);
    expect(await status(gina, [access(shared, { grants: { [gina.userId]: "write", [carol.userId]: "none" } })])).toBe(403);

    // Dropped into a database, a page loses its own settings: a guest cannot unshare it that way.
    const kept = newId();
    const board = createDatabaseOps({ parentId: shared, position: positionBetween(null, null), title: "Tableau", titlePropertyName: "Nom", viewName: "Tableau" });
    expect(await status(alice, [page(kept, shared, "Réservé"), ...board.ops])).toBe(200);
    expect(await status(alice, [access(kept, { restricted: true, grants: { [gina.userId]: "write" } })])).toBe(200);
    expect(await status(gina, [{ type: "page.move", id: kept, parentId: board.databaseId, position: "a0" }])).toBe(403);
    // A page without settings of its own goes in as a row.
    const note = newId();
    expect(await status(gina, [page(note, shared, "Note"), { type: "page.move", id: note, parentId: board.databaseId, position: "a0" }])).toBe(200);
    expect(await status(alice, [{ type: "page.trash", id: kept }, { type: "page.trash", id: board.databaseId }])).toBe(200);
  });

  it("checks the sharing settings themselves", async () => {
    // Bob edits the restricted page, but deciding who else sees it takes full access…
    expect(await status(bob, [access(secret, { restricted: true, grants: { [bob.userId]: "write", [carol.userId]: "read" } })])).toBe(403);
    expect(await status(bob, [access(secret, { restricted: true, grants: { [bob.userId]: "write" }, publicToken: "b".repeat(43) })])).toBe(403);
    expect(await status(alice, [access(secret, { restricted: true, grants: { [bob.userId]: "full" } })])).toBe(200);
    // …which still does not let him lock himself out…
    expect(await status(bob, [access(secret, { restricted: true, grants: { [carol.userId]: "read" } })])).toBe(400);
    expect(await status(bob, [access(secret, { restricted: true, grants: { [bob.userId]: "write" } })])).toBe(400);
    // …nor name someone who is not in the workspace, nor publish with a guessable link.
    expect(await status(bob, [access(secret, { restricted: true, grants: { [bob.userId]: "full", [mallory.userId]: "read" } })])).toBe(400);
    expect(await status(alice, [access(open, { publicToken: "court" })])).toBe(400);
    expect(await status(alice, [access(open, { publicToken: "a".repeat(40) + "!!!" })])).toBe(400);
    const token = "t".repeat(43);
    expect(await status(alice, [access(open, { publicToken: token })])).toBe(200);
    expect(await status(alice, [access(shared, { grants: { [gina.userId]: "write" }, publicToken: token })])).toBe(409);
    expect(await status(alice, [access(vault, { publicToken: "v".repeat(43) })])).toBe(400);
    expect(await status(alice, [access(vaultRow, { grants: { [carol.userId]: "read" } })])).toBe(400);
    expect(await status(alice, [access(open, null)])).toBe(200);
    // An administrator may leave themselves out: they keep access whatever the settings.
    expect(await status(alice, [access(secret, { restricted: true, grants: { [bob.userId]: "write" } })])).toBe(200);
  });

  it("does not replay a transaction to someone other than its author", async () => {
    const txId = newId();
    const first = await alice.tx([{ type: "page.update", id: secret, patch: { title: "Secret" } }], txId);
    expect(first.status).toBe(200);
    const again = await alice.tx([{ type: "page.update", id: secret, patch: { title: "Secret" } }], txId);
    expect(again.data.seq).toBe(first.data.seq);
    const stolen = await carol.tx([{ type: "page.update", id: open, patch: { title: "Ouvert" } }], txId);
    expect(stolen.status).toBe(409);
    expect(JSON.stringify(stolen.data)).not.toContain("Secret");
  });
});

describe("levels of access", () => {
  const status = async (person: Client, ops: Op[]) => (await person.tx(ops)).status;
  const rename = (id: string): Op => ({ type: "page.update", id, patch: { title: "Renommé" } });
  const wiki = newId();
  const notes = newId();
  const comment = (client: Client, pageId: string, body = "Une remarque") =>
    client.request<{ comment: { id: string } }>("POST", `/api/pages/${pageId}/comments`, { body });
  const resolve = (client: Client, commentId: string) => client.request("POST", `/api/comments/${commentId}/resolve`, { resolved: true });

  it("lets each person read, comment, edit or share, as the page says", async () => {
    expect(await status(alice, [page(wiki, null, "Wiki"), page(notes, wiki, "Notes")])).toBe(200);

    // Every member may read the wiki, nothing more.
    expect(await status(alice, [access(wiki, { members: "read" })])).toBe(200);
    expect(await status(carol, [rename(notes)])).toBe(403);
    expect((await comment(bob, notes)).status).toBe(403);

    // Bob may also comment; Carol may also edit, without deciding who sees the page.
    expect(await status(alice, [access(wiki, { members: "read", grants: { [bob.userId]: "comment", [carol.userId]: "write" } })])).toBe(200);
    const asked = await comment(bob, notes);
    expect(asked.status).toBe(200);
    expect(await status(bob, [rename(notes)])).toBe(403);
    expect(await status(carol, [rename(notes)])).toBe(200);
    expect(await status(carol, [access(notes, { restricted: true, grants: { [carol.userId]: "write" } })])).toBe(403);
    // Moving the notes out of the wiki would show them to everyone: that is sharing too.
    expect(await status(carol, [{ type: "page.move", id: notes, parentId: null, position: "a0" }])).toBe(403);
    expect(await status(carol, [{ type: "page.move", id: notes, parentId: wiki, position: "a1" }])).toBe(200);

    // A discussion is closed by those who edit the page or took part in it.
    const started = await comment(alice, notes, "À relire");
    expect((await resolve(bob, started.data.comment.id)).status).toBe(403);
    expect((await resolve(bob, asked.data.comment.id)).status).toBe(200);
    expect((await resolve(carol, started.data.comment.id)).status).toBe(200);

    // Full access is what sharing takes.
    expect(await status(alice, [access(wiki, { members: "full" })])).toBe(200);
    // Carol has it now, through every member: lowering everyone would lower her too.
    expect(await status(carol, [access(notes, { members: "write" })])).toBe(400);
    expect(await status(carol, [access(notes, { members: "read", grants: { [carol.userId]: "full" } })])).toBe(200);
    expect(await status(bob, [rename(notes)])).toBe(403);
    expect((await comment(bob, notes)).status).toBe(403);
    expect(await status(alice, [access(notes, null), access(wiki, null), { type: "page.trash", id: wiki }])).toBe(200);
  });

  it("lets nobody remove for others what they cannot edit, hidden inside a page they can", async () => {
    const [folder, hr, notes] = [newId(), newId(), newId()];
    expect(await status(alice, [page(folder, null, "Équipe"), page(hr, folder, "Salaires"), page(notes, folder, "Notes")])).toBe(200);
    expect(await status(alice, [access(hr, { restricted: true, grants: { [bob.userId]: "write" } })])).toBe(200);
    // Carol edits the folder but does not even know the salaries are there.
    for (const op of ["page.trash", "page.delete"] as const) expect(await status(carol, [{ type: op, id: folder }])).toBe(403);
    expect(await status(carol, [{ type: "page.trash", id: notes }])).toBe(200);
    // Bob may edit everything inside: he may put it all in the trash, then delete it.
    expect(await status(bob, [{ type: "page.trash", id: folder }])).toBe(200);
    expect(await status(bob, [{ type: "page.delete", id: folder }])).toBe(200);
  });

  it("never lets a guest decide who sees a page, not even by moving it", async () => {
    const [area, inner, lobby] = [newId(), newId(), newId()];
    expect(await status(alice, [page(area, null, "Dossier client"), page(inner, area, "Plans"), page(lobby, null, "Accueil")])).toBe(200);
    expect(await status(alice, [access(area, { restricted: true, grants: { [gina.userId]: "full" } }), access(lobby, { grants: { [gina.userId]: "write" } })])).toBe(200);
    // Full access given to a guest is editing.
    expect(await status(gina, [rename(inner)])).toBe(200);
    expect(await status(gina, [access(inner, { grants: { [carol.userId]: "read" } })])).toBe(403);
    // Out of the restricted area, the plans would be open to every member.
    expect(await status(gina, [{ type: "page.move", id: inner, parentId: lobby, position: "a0" }])).toBe(403);
    expect(await status(gina, [{ type: "page.move", id: inner, parentId: area, position: "a1" }])).toBe(200);
    expect(await status(alice, [{ type: "page.trash", id: area }, { type: "page.trash", id: lobby }])).toBe(200);
  });
});

describe("when access changes", () => {
  const tree = () => treeChannel(workspaceId);

  it("takes a page away from open connections as soon as it is restricted", async () => {
    const live = await bob.live([tree(), databaseChannel(vault)]);
    const body = bob.collab(secret);
    const author = alice.collab(secret);
    expect(await Promise.all([body.synced, author.synced])).toEqual([true, true]);

    expect((await alice.tx([access(secret, { restricted: true })])).status).toBe(200);
    await until(() => live.resyncs.length > 0);
    expect(live.resyncs[0]).toEqual([tree(), databaseChannel(vault)]);
    expect(await bob.sees()).not.toContain(secret);
    expect((await bob.request("GET", `/api/databases/${vault}/snapshot`)).status).toBe(404);

    const before = live.received.length;
    await alice.tx([{ type: "page.setProps", id: vaultRow, props: { [vaultTitleProperty]: "après" } }, { type: "page.update", id: secretChild, patch: { title: "après" } }]);
    author.text.insert(0, "après");
    await pause(400);
    expect(live.received.length).toBe(before);
    expect(body.text.toString()).toBe("");
    for (const connection of [body, author]) connection.close();
    live.close();
  });

  it("shows a newly shared page, read-only first, then editable", async () => {
    const live = await carol.live([tree()]);
    expect((await alice.tx([access(secret, { restricted: true, grants: { [carol.userId]: "read" } })])).status).toBe(200);
    await until(() => live.resyncs.length > 0);
    const seen = await carol.sees();
    for (const id of [secret, secretChild, vault]) expect(seen).toContain(id);
    expect((await carol.tx([{ type: "page.update", id: secret, patch: { title: "non" } }])).status).toBe(403);

    const refused = carol.collab(secret);
    const reader = carol.collab(secret);
    const author = alice.collab(secret);
    expect(await Promise.all([refused.synced, reader.synced, author.synced])).toEqual([true, true, true]);
    refused.text.insert(0, "refusé");
    await pause(300);
    expect(author.text.toString()).not.toContain("refusé");
    refused.close();

    // The same open connection becomes writable, then read-only again, without reconnecting.
    // Connections are checked again once the author has their answer; the page reloads after that.
    const reloads = live.resyncs.length;
    await alice.tx([access(secret, { restricted: true, grants: { [carol.userId]: "write" } })]);
    await until(() => live.resyncs.length > reloads);
    reader.text.insert(reader.text.length, " accepté");
    await until(() => author.text.toString().includes("accepté"));
    await alice.tx([access(secret, { restricted: true, grants: { [carol.userId]: "read" } })]);
    await until(() => live.resyncs.length > reloads + 1);
    reader.text.insert(reader.text.length, " trop tard");
    await pause(300);
    expect(author.text.toString()).not.toContain("trop tard");
    for (const connection of [reader, author]) connection.close();
    live.close();
  });

  it("follows a page moved into or out of a restricted area", async () => {
    const live = await bob.live([tree()]);
    const moving = newId();
    await alice.tx([page(moving, null, "Mobile")]);
    await until(() => live.ids().has(moving));
    await alice.tx([{ type: "page.move", id: moving, parentId: secret, position: "a0" }]);
    await until(() => live.resyncs.length > 0);
    expect(await bob.sees()).not.toContain(moving);
    expect((await bob.request("GET", `/api/pages/${moving}`)).status).toBe(404);
    await alice.tx([{ type: "page.move", id: moving, parentId: null, position: "a0" }]);
    await until(() => live.resyncs.length > 1);
    expect(await bob.sees()).toContain(moving);
    live.close();
  });
});

describe("invitations", () => {
  const invites = `/api/workspaces/WORKSPACE/invites`;
  const url = () => invites.replace("WORKSPACE", workspaceId);

  it("belong to administrators", async () => {
    for (const person of [bob, gina]) {
      expect((await person.request("POST", url(), { role: "member" })).status).toBe(403);
      expect((await person.request("GET", url())).status).toBe(403);
      expect((await person.request("DELETE", `${url()}/${memberInvite}`)).status).toBe(403);
    }
    expect((await mallory.request("POST", url(), { role: "member" })).status).toBe(404);
    expect((await alice.request("POST", url(), { role: "guest" })).status).toBe(400);
    expect((await alice.request("POST", url(), { role: "owner" })).status).toBe(400);
    expect((await alice.request("POST", url(), { role: "guest", pageId: vaultRow })).status).toBe(400);
  });

  it("work once when single-use, and not at all once revoked", async () => {
    const single = await alice.request<{ token: string }>("POST", url(), { role: "guest", pageId: open, singleUse: true });
    const first = new Client("first");
    const second = new Client("second");
    expect((await first.signUp(single.data.token)).status).toBe(200);
    // The first account claims the link: no second one is created with it.
    expect((await second.signUp(single.data.token)).status).toBe(403);
    expect((await first.request("GET", `/api/invites/${single.data.token}`)).status).toBe(200);
    expect((await mallory.request("POST", `/api/invites/${single.data.token}/accept`)).status).toBe(404);
    expect((await first.request("POST", `/api/invites/${single.data.token}/accept`)).status).toBe(200);
    expect((await first.request("POST", `/api/invites/${single.data.token}/accept`)).status).toBe(404);
    expect((await anonymous.request("GET", `/api/invites/${single.data.token}`)).status).toBe(404);
    expect((await new Client("third").signUp(single.data.token)).status).toBe(403);
    expect([...(await first.sees())]).toEqual([open]);
    expect((await mallory.request("GET", `/api/workspaces/${workspaceId}/snapshot`)).status).toBe(404);

    const listed = async () => (await alice.request<{ invites: { token: string; role: string }[] }>("GET", url())).data.invites.map((invite) => invite.token);
    expect(await listed()).toContain(memberInvite);
    expect(await listed()).not.toContain(single.data.token);
    expect((await alice.request("DELETE", `${url()}/${memberInvite}`)).status).toBe(200);
    expect(await listed()).not.toContain(memberInvite);
    expect((await mallory.request("POST", `/api/invites/${memberInvite}/accept`)).status).toBe(404);
    expect((await new Client("late").signUp(memberInvite)).status).toBe(403);
  });

  it("never demote someone who already belongs to the workspace", async () => {
    const guestLink = await alice.request<{ token: string }>("POST", url(), { role: "guest", pageId: secret });
    expect((await bob.request("POST", `/api/invites/${guestLink.data.token}/accept`)).status).toBe(200);
    const roles = new Map((await alice.snapshot()).members.map((member) => [member.userId, member.role]));
    expect(roles.get(bob.userId)).toBe("member");
    expect(await bob.sees()).toContain(secret); // the invitation still opened its page, to read
    expect((await bob.tx([{ type: "page.update", id: secret, patch: { title: "non" } }])).status).toBe(403);
  });
});

describe("members", () => {
  const member = (userId: string) => `/api/workspaces/${workspaceId}/members/${userId}`;

  it("are managed by administrators, and owners by owners", async () => {
    expect((await bob.request("POST", member(carol.userId), { role: "guest" })).status).toBe(403);
    expect((await bob.request("DELETE", member(carol.userId))).status).toBe(403);
    expect((await mallory.request("DELETE", member(carol.userId))).status).toBe(404);
    expect((await alice.request("POST", member(mallory.userId), { role: "member" })).status).toBe(404);

    expect((await alice.request("POST", member(bob.userId), { role: "admin" })).status).toBe(200);
    expect((await bob.request("POST", member(alice.userId), { role: "member" })).status).toBe(403);
    expect((await bob.request("DELETE", member(alice.userId))).status).toBe(403);
    expect((await bob.request("POST", member(bob.userId), { role: "owner" })).status).toBe(403);
    expect((await bob.request("POST", member(carol.userId), { role: "guest" })).status).toBe(200);
  });

  it("never leave a workspace without an owner", async () => {
    expect((await alice.request("POST", member(alice.userId), { role: "admin" })).status).toBe(409);
    expect((await alice.request("DELETE", member(alice.userId))).status).toBe(409);
    expect((await alice.request("POST", member(bob.userId), { role: "owner" })).status).toBe(200);
    expect((await alice.request("POST", member(bob.userId), { role: "member" })).status).toBe(200);
  });

  it("apply a change of role or a removal to open connections at once", async () => {
    // Carol became a guest: the pages open to every member are gone for her, what names her stays.
    expect([...(await carol.sees())].sort()).toEqual([secret, secretChild, vault].sort());
    const live = await carol.live([treeChannel(workspaceId), databaseChannel(vault)]);
    const body = carol.collab(secret);
    const author = alice.collab(secret);
    expect(await Promise.all([body.synced, author.synced])).toEqual([true, true]);
    const seenBefore = body.text.toString();

    expect((await alice.request("DELETE", member(carol.userId))).status).toBe(200);
    await until(() => live.resyncs.length > 0);
    expect(live.resyncs[0]).toEqual([treeChannel(workspaceId), databaseChannel(vault)]);
    expect((await carol.request("GET", `/api/workspaces/${workspaceId}/snapshot`)).status).toBe(404);
    expect((await carol.request("GET", `/api/pages/${secret}`)).status).toBe(404);
    author.text.insert(0, "sans elle ");
    await alice.tx([{ type: "page.update", id: secret, patch: { title: "Secret sans Carol" } }]);
    await pause(400);
    expect(body.text.toString()).toBe(seenBefore);
    expect(live.received).toEqual([]);
    for (const connection of [body, author]) connection.close();
    live.close();

    // Her name left the sharing settings: invited again, she starts from nothing.
    const [row] = await server.db.select({ access: pages.access }).from(pages).where(eq(pages.id, secret));
    expect(Object.keys(row!.access!.grants)).not.toContain(carol.userId);
    expect((await gina.request("DELETE", member(gina.userId))).status).toBe(200); // anyone may leave
    expect((await gina.request("GET", `/api/workspaces/${workspaceId}/snapshot`)).status).toBe(404);

    // A tab of hers that was away comes back to channels closed to her: it is told to load them
    // again, which is how it finds out they are gone.
    const back = await carol.live([treeChannel(workspaceId), databaseChannel(vault)], 0);
    await until(() => back.resyncs.length > 0);
    expect(back.allowed).toEqual([]);
    expect(back.resyncs[0]).toEqual([treeChannel(workspaceId), databaseChannel(vault)]);
    back.close();
  });
});

describe("public link", () => {
  const token = "p".repeat(43);
  const published = newId();
  const child = newId();
  let fileUrl = "";

  it("opens one page, read-only, to anyone who holds the link", async () => {
    await alice.tx([page(published, null, "Tarifs"), page(child, published, "Notes internes")]);
    fileUrl = (await alice.upload("logo.png", "logo")).file!.url;
    expect((await alice.tx([access(published, { publicToken: token })])).status).toBe(200);

    const visitor = new Client("visitor");
    expect((await visitor.request("GET", `/api/public/${"x".repeat(43)}`)).status).toBe(404);
    expect((await visitor.request("GET", "/api/public/court")).status).toBe(404);
    expect((await visitor.raw("GET", fileUrl)).status).toBe(404);

    const opened = await visitor.request<{ page: Record<string, unknown> }>("GET", `/api/public/${token}`);
    expect(opened.status).toBe(200);
    expect(opened.data.page).toMatchObject({ id: published, title: "Tarifs" });
    expect(Object.keys(opened.data.page).sort()).toEqual(["cover", "icon", "id", "kind", "title", "updatedAt"]);
    // The link opens the files its page shows, and nothing of the rest of the application.
    expect((await visitor.raw("GET", fileUrl)).status).toBe(200);
    expect((await visitor.request("GET", `/api/pages/${published}`)).status).toBe(401);
    expect((await visitor.request("GET", `/api/workspaces/${workspaceId}/snapshot`)).status).toBe(401);

    // The layout of the page comes with it; whether it is locked is for those who edit it.
    expect((await alice.tx([{ type: "page.update", id: published, patch: { format: { fullWidth: true, font: "serif", locked: true } } }])).status).toBe(200);
    expect((await alice.request<{ page: Page }>("GET", `/api/pages/${published}`)).data.page.format).toEqual({ fullWidth: true, font: "serif", locked: true });
    expect((await visitor.request<{ page: Record<string, unknown> }>("GET", `/api/public/${token}`)).data.page.format).toEqual({ fullWidth: true, font: "serif" });
    expect((await alice.tx([{ type: "page.update", id: published, patch: { format: { fullWidth: false, font: "default", locked: false } } }])).status).toBe(200);
    expect((await alice.request<{ page: Page }>("GET", `/api/pages/${published}`)).data.page.format).toBeUndefined();

    const author = alice.collab(published);
    const reader = visitor.collab(published, `public:${token}`);
    expect(await Promise.all([author.synced, reader.synced])).toEqual([true, true]);
    author.text.insert(0, "nos tarifs");
    await until(() => reader.text.toString() === "nos tarifs");
    reader.text.insert(0, "vandale ");
    await pause(300);
    expect(author.text.toString()).toBe("nos tarifs");

    // Who has the page open is for the people of the workspace, not for whoever holds the link,
    // whether they were there first or came after.
    const colleague = bob.collab(published);
    expect(await colleague.synced).toBe(true);
    author.provider.setAwarenessField("user", { name: "alice", color: "#112233" });
    const late = visitor.collab(published, `public:${token}`);
    expect(await late.synced).toBe(true);
    const others = (connection: { provider: HocuspocusProvider }) =>
      [...connection.provider.awareness!.getStates()].filter(([clientId, state]) => clientId !== connection.provider.awareness!.clientID && state.user);
    await until(() => others(colleague).length > 0);
    await pause(200);
    expect(others(reader)).toEqual([]);
    expect(others(late)).toEqual([]);
    colleague.close();
    late.close();

    // The link is for that page alone.
    for (const other of [child, secret, open]) {
      const refused = visitor.collab(other, `public:${token}`);
      expect(await refused.synced).toBe(false);
      refused.close();
    }
    const guessed = visitor.collab(published, "public:" + "x".repeat(43));
    expect(await guessed.synced).toBe(false);
    guessed.close();

    // Turning the link off closes everything it opened.
    expect((await alice.tx([access(published, null)])).status).toBe(200);
    expect((await visitor.request("GET", `/api/public/${token}`)).status).toBe(404);
    expect((await visitor.raw("GET", fileUrl)).status).toBe(404);
    author.text.insert(0, "brouillon : ");
    await pause(400);
    expect(reader.text.toString()).not.toContain("brouillon");
    for (const connection of [author, reader]) connection.close();
  });

  it("stops working when its page goes to the trash", async () => {
    const visitor = new Client("visitor");
    await alice.tx([access(published, { publicToken: token })]);
    expect((await visitor.request("GET", `/api/public/${token}`)).status).toBe(200);
    await alice.tx([{ type: "page.trash", id: published }]);
    expect((await visitor.request("GET", `/api/public/${token}`)).status).toBe(404);
    expect((await visitor.raw("GET", fileUrl)).status).toBe(404);
    const refused = visitor.collab(published, `public:${token}`);
    expect(await refused.synced).toBe(false);
    refused.close();
  });
});
