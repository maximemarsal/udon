import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createDatabaseOps,
  databaseChannel,
  newId,
  positionBetween,
  treeChannel,
  type CellEditor,
  type Change,
  type ClientMessage,
  type DatabaseSnapshot,
  type Op,
  type Page,
  type ServerMessage,
  type WorkspaceSnapshot,
} from "@app/shared";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { changes, pages, workspaces } from "../src/db/schema";
import { startServer } from "../src/server";
import { JOURNAL_RETENTION_MS, purgeJournal } from "../src/store";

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
    const email = `${this.name}-${Date.now()}@example.test`;
    const result = await this.request<{ user?: { id: string } }>(
      "POST",
      "/api/auth/sign-up/email",
      { name: this.name, email, password: "correct horse battery" },
      inviteToken ? { "x-invite-token": inviteToken } : {},
    );
    this.userId = result.data?.user?.id ?? "";
    return result;
  }

  tx(workspaceId: string, ops: Op[]) {
    return this.request<{ seq: number; error?: string }>("POST", "/api/tx", { workspaceId, txId: newId(), ops });
  }

  /** Opens the data channel and records every change received. */
  async live(channels: string[], since: number | null = null) {
    const ws = new WebSocket(`ws://localhost:${server.port}/api/sync`, { headers: { cookie: this.cookie } });
    const received: Change[] = [];
    /** Channels the server said to load again. */
    const resynced: string[] = [];
    /** The last list of editors received, per channel. */
    const editors = new Map<string, CellEditor[]>();
    const waiters: (() => void)[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const subscribed = new Promise<string[]>((resolve) => {
      ws.on("message", (raw) => {
        const message = JSON.parse(raw.toString()) as ServerMessage;
        if (message.t === "subscribed") resolve(message.channels);
        if (message.t === "changes") received.push(...message.changes);
        if (message.t === "resync") resynced.push(...message.channels);
        if (message.t === "focus") editors.set(message.channel, message.editors);
        waiters.splice(0).forEach((wake) => wake());
      });
    });
    ws.send(JSON.stringify({ t: "sub", channels, since }));
    const allowed = await subscribed;
    const until = async (done: () => boolean, what: string, timeoutMs = 3_000) => {
      const deadline = Date.now() + timeoutMs;
      while (!done()) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error(`timeout waiting for ${what}`);
        await Promise.race([new Promise<void>((wake) => waiters.push(wake)), new Promise((r) => setTimeout(r, remaining))]);
      }
    };
    return {
      allowed,
      received,
      resynced,
      send: (message: ClientMessage) => ws.send(JSON.stringify(message)),
      close: () => ws.close(),
      waitFor: (predicate: (changes: Change[]) => boolean, timeoutMs?: number) => until(() => predicate(received), `changes (${received.length} received)`, timeoutMs),
      /** Waits until the editors last listed for a channel are, in any order, these ones. */
      waitForEditors: (channel: string, expected: CellEditor[]) => {
        const key = (editor: CellEditor) => `${editor.userId}/${editor.rowId}/${editor.propId}`;
        const wanted = expected.map(key).sort().join();
        return until(() => (editors.get(channel) ?? []).map(key).sort().join() === wanted, `editors ${wanted} on ${channel}, got ${JSON.stringify(editors.get(channel))}`);
      },
      editorsOn: (channel: string) => editors.get(channel) ?? [],
    };
  }

  /** Opens the collaborative body of a page, as the editor does. */
  collab(pageId: string) {
    const cookie = this.cookie;
    class CookieSocket extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols, { headers: { cookie } });
      }
    }
    const socket = new HocuspocusProviderWebsocket({
      url: `ws://localhost:${server.port}/api/collab`,
      WebSocketPolyfill: CookieSocket,
    });
    const document = new Y.Doc();
    const provider = new HocuspocusProvider({ websocketProvider: socket, name: `page.${pageId}`, document, token: "session" });
    provider.attach();
    const synced = new Promise<void>((resolve, reject) => {
      provider.on("synced", () => resolve());
      provider.on("authenticationFailed", () => reject(new Error("authentication failed")));
    });
    return { document, provider, synced, close: () => { provider.destroy(); socket.destroy(); } };
  }
}

const alice = new Client("alice");
const bob = new Client("bob");
const mallory = new Client("mallory");
let workspaceId = "";
let welcomePageId = "";

describe("first run and invitations", () => {
  it("lets the first account create the workspace", async () => {
    const instance = await alice.request<{ setupRequired: boolean }>("GET", "/api/instance");
    expect(instance.data.setupRequired).toBe(true);

    expect((await alice.signUp()).status).toBe(200);
    const setup = await alice.request<{ workspace: { id: string } }>("POST", "/api/setup", { workspaceName: "Atelier Dupont" });
    expect(setup.status).toBe(200);
    workspaceId = setup.data.workspace.id;

    const snapshot = await alice.request<WorkspaceSnapshot>("GET", `/api/workspaces/${workspaceId}/snapshot`);
    expect(snapshot.data.pages.map((page) => page.title)).toEqual(["Bienvenue"]);
    expect(snapshot.data.members.map((member) => member.role)).toEqual(["owner"]);
    welcomePageId = snapshot.data.pages[0]!.id;
  });

  it("refuses sign-up without an invitation once set up, and accepts it with one", async () => {
    expect((await mallory.signUp()).status).toBe(403);
    expect((await mallory.signUp("not-a-token")).status).toBe(403);

    const invite = await alice.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`);
    expect(invite.status).toBe(200);
    expect((await bob.signUp(invite.data.token)).status).toBe(200);
    expect((await bob.request("GET", `/api/workspaces/${workspaceId}/snapshot`)).status).toBe(404);
    expect((await bob.request("POST", `/api/invites/${invite.data.token}/accept`)).status).toBe(200);
    const snapshot = await bob.request<WorkspaceSnapshot>("GET", `/api/workspaces/${workspaceId}/snapshot`);
    expect(snapshot.data.members).toHaveLength(2);
  });

  it("rejects unauthenticated access", async () => {
    const anonymous = new Client("anonymous");
    expect((await anonymous.request("GET", `/api/workspaces/${workspaceId}/snapshot`)).status).toBe(401);
    expect((await anonymous.request("POST", "/api/tx", {})).status).toBe(401);
    await expect(
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://localhost:${server.port}/api/sync`);
        ws.once("open", () => resolve("open"));
        ws.once("error", reject);
      }),
    ).rejects.toThrow(/401/);
  });
});

describe("real-time data", () => {
  const database = createDatabaseOps({
    parentId: null,
    position: positionBetween(null, null),
    title: "Clients",
    titlePropertyName: "Nom",
    viewName: "Table",
    extraProperties: [
      { name: "Montant", propertyType: "number" },
      { name: "Notes", propertyType: "text" },
    ],
  });
  const rowId = newId();
  let amountId = "";
  let notesId = "";

  it("broadcasts a new database to the other user", async () => {
    const bobTree = await bob.live([treeChannel(workspaceId)]);
    expect(bobTree.allowed).toEqual([treeChannel(workspaceId)]);

    expect((await alice.tx(workspaceId, database.ops)).status).toBe(200);
    await bobTree.waitFor((changes) => changes.some((change) => change.id === database.databaseId));
    const change = bobTree.received.find((item) => item.id === database.databaseId)!;
    expect(change.entity).toBe("page");
    expect(change.actorId).toBe(alice.userId);
    bobTree.close();

    const snapshot = await bob.request<DatabaseSnapshot>("GET", `/api/databases/${database.databaseId}/snapshot`);
    expect(snapshot.data.properties.map((property) => property.type).sort()).toEqual(["number", "text", "title"]);
    amountId = snapshot.data.properties.find((property) => property.name === "Montant")!.id;
    notesId = snapshot.data.properties.find((property) => property.name === "Notes")!.id;
  });

  it("keeps both edits when two users change different cells of the same row at once", async () => {
    const channel = databaseChannel(database.databaseId);
    const aliceLive = await alice.live([channel]);
    const bobLive = await bob.live([channel]);

    await alice.tx(workspaceId, [
      { type: "page.create", id: rowId, parentId: database.databaseId, kind: "page", title: "Dupont", position: "a0" },
    ]);
    await bobLive.waitFor((changes) => changes.some((change) => change.id === rowId));

    const [a, b] = await Promise.all([
      alice.tx(workspaceId, [{ type: "page.setProps", id: rowId, props: { [amountId]: 1200 } }]),
      bob.tx(workspaceId, [{ type: "page.setProps", id: rowId, props: { [notesId]: "À rappeler" } }]),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);

    const lastSeq = Math.max(a.data.seq, b.data.seq);
    for (const live of [aliceLive, bobLive]) {
      await live.waitFor((changes) => changes.some((change) => change.seq === lastSeq));
      const final = live.received.filter((change) => change.id === rowId).sort((x, y) => x.seq - y.seq).at(-1)!;
      expect(final.op).toBe("upsert");
      if (final.entity === "page" && final.op === "upsert") {
        expect(final.record.props).toEqual({ [amountId]: 1200, [notesId]: "À rappeler" });
      }
    }
    aliceLive.close();
    bobLive.close();
  });

  it("rejects invalid values and leaves nothing half-applied", async () => {
    const otherRow = newId();
    const result = await alice.tx(workspaceId, [
      { type: "page.create", id: otherRow, parentId: database.databaseId, kind: "page", title: "Ne doit pas exister", position: "a1" },
      { type: "page.setProps", id: otherRow, props: { [amountId]: "pas un nombre" as unknown as number } },
    ]);
    expect(result.status).toBe(400);
    const snapshot = await alice.request<DatabaseSnapshot>("GET", `/api/databases/${database.databaseId}/snapshot`);
    expect(snapshot.data.rows.map((row) => row.title)).toEqual(["Dupont"]);
  });

  it("refuses a position nothing could later be placed beside", async () => {
    const page = (position: string): Op => ({ type: "page.create", id: newId(), parentId: null, kind: "page", title: "Rangée", position });
    // A key ending in zero, too short for its head, or not a key at all, would break every later insertion beside it.
    for (const position of ["a10", "b0", "z1", "", "a 1"]) expect((await alice.tx(workspaceId, [page(position)])).status, position).toBe(400);
    expect((await alice.tx(workspaceId, [page(positionBetween("a1", null))])).status).toBe(200);
  });

  it("applies a retried transaction only once", async () => {
    const tx = { workspaceId, txId: newId(), ops: [{ type: "page.create", id: newId(), parentId: database.databaseId, kind: "page", title: "Une seule fois", position: "a5" }] };
    const first = await alice.request<{ seq: number; changes: Change[] }>("POST", "/api/tx", tx);
    const retry = await alice.request<{ seq: number; changes: Change[] }>("POST", "/api/tx", tx);
    expect([first.status, retry.status]).toEqual([200, 200]);
    expect(retry.data.seq).toBe(first.data.seq);
    expect(retry.data.changes).toHaveLength(1);
    await alice.tx(workspaceId, [{ type: "page.trash", id: tx.ops[0]!.id }]);
  });

  it("replays missed changes after a reconnection", async () => {
    const before = await bob.request<DatabaseSnapshot>("GET", `/api/databases/${database.databaseId}/snapshot`);
    await alice.tx(workspaceId, [{ type: "page.update", id: rowId, patch: { title: "Dupont SARL" } }]);
    await alice.tx(workspaceId, [{ type: "page.setProps", id: rowId, props: { [amountId]: 1500 } }]);

    const bobLive = await bob.live([databaseChannel(database.databaseId)], before.data.seq);
    await bobLive.waitFor((changes) => changes.length >= 2);
    const last = bobLive.received.at(-1)!;
    expect(last.entity === "page" && last.op === "upsert" && last.record.title).toBe("Dupont SARL");
    expect(last.entity === "page" && last.op === "upsert" && last.record.props[amountId]).toBe(1500);
    expect(bobLive.received.every((change) => change.seq > before.data.seq)).toBe(true);
    bobLive.close();
  });

  it("lists deleted rows in the trash so they can be restored", async () => {
    const trash = await bob.request<{ pages: Page[] }>("GET", `/api/workspaces/${workspaceId}/trash`);
    const deleted = trash.data.pages.find((page) => page.title === "Une seule fois")!;
    expect(deleted.databaseId).toBe(database.databaseId);
    expect(deleted.deletedAt).not.toBeNull();

    expect((await bob.tx(workspaceId, [{ type: "page.restore", id: deleted.id }])).status).toBe(200);
    const snapshot = await bob.request<DatabaseSnapshot>("GET", `/api/databases/${database.databaseId}/snapshot`);
    expect(snapshot.data.rows.map((row) => row.title)).toContain("Une seule fois");
    const after = await bob.request<{ pages: Page[] }>("GET", `/api/workspaces/${workspaceId}/trash`);
    expect(after.data.pages.map((page) => page.id)).not.toContain(deleted.id);
  });

  it("puts nothing under a page in the trash, however far up it is", async () => {
    const [top, middle, child, loose] = [newId(), newId(), newId(), newId()];
    const made = await bob.tx(workspaceId, [
      { type: "page.create", id: loose, parentId: null, kind: "page", title: "Brouillon", position: "a7" },
      { type: "page.create", id: top, parentId: null, kind: "page", title: "Archives", position: "a8" },
      { type: "page.create", id: middle, parentId: top, kind: "page", title: "2025", position: "a0" },
      { type: "page.create", id: child, parentId: middle, kind: "page", title: "Bilan", position: "a0" },
    ]);
    expect(made.status).toBe(200);
    expect((await bob.tx(workspaceId, [{ type: "page.trash", id: child }])).status).toBe(200);
    expect((await bob.tx(workspaceId, [{ type: "page.trash", id: top }])).status).toBe(200);

    // The server reads the whole chain, not only the pages the operation names.
    const refused = [
      await bob.tx(workspaceId, [{ type: "page.restore", id: child }]),
      await bob.tx(workspaceId, [{ type: "page.create", id: newId(), parentId: middle, kind: "page", position: "a1" }]),
      await bob.tx(workspaceId, [{ type: "page.move", id: loose, parentId: middle, position: "a1" }]),
    ];
    expect(refused.map((result) => [result.status, /trash/.test(JSON.stringify(result.data))])).toEqual([
      [400, true],
      [400, true],
      [400, true],
    ]);
    const back = await bob.tx(workspaceId, [
      { type: "page.move", id: child, parentId: null, position: "a9" },
      { type: "page.restore", id: child },
    ]);
    expect(back.status).toBe(200);
  });

  it("keeps both options when two users add one to the same property at once", async () => {
    const statusId = newId();
    await alice.tx(workspaceId, [
      { type: "property.create", id: statusId, databaseId: database.databaseId, name: "Statut", propertyType: "select", position: "a9" },
    ]);
    const [a, b] = await Promise.all([
      alice.tx(workspaceId, [{ type: "option.create", propertyId: statusId, option: { id: "devis", name: "Devis", color: "blue" } }]),
      bob.tx(workspaceId, [{ type: "option.create", propertyId: statusId, option: { id: "signe", name: "Signé", color: "green" } }]),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const snapshot = await alice.request<DatabaseSnapshot>("GET", `/api/databases/${database.databaseId}/snapshot`);
    const options = snapshot.data.properties.find((property) => property.id === statusId)!.config.options!;
    expect(options.map((option) => option.name).sort()).toEqual(["Devis", "Signé"]);
  });

  it("merges view settings changed by two users instead of overwriting them", async () => {
    const before = await alice.request<DatabaseSnapshot>("GET", `/api/databases/${database.databaseId}/snapshot`);
    const view = before.data.views[0]!;
    const [a, b] = await Promise.all([
      alice.tx(workspaceId, [{ type: "view.update", id: view.id, patch: { config: { sorts: [{ propertyId: amountId, direction: "desc" }] } } }]),
      bob.tx(workspaceId, [{ type: "view.update", id: view.id, patch: { config: { properties: [{ id: amountId, visible: true, width: 220 }] } } }]),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const after = await alice.request<DatabaseSnapshot>("GET", `/api/databases/${database.databaseId}/snapshot`);
    const config = after.data.views[0]!.config;
    expect(config.sorts).toEqual([{ propertyId: amountId, direction: "desc" }]);
    expect(config.properties).toEqual([{ id: amountId, visible: true, width: 220 }]);
  });

  it("takes a view setting away with null, keeping the others: undoing gives back a view without it", async () => {
    const before = await alice.request<DatabaseSnapshot>("GET", `/api/databases/${database.databaseId}/snapshot`);
    const view = before.data.views[0]!;
    await alice.tx(workspaceId, [{ type: "view.update", id: view.id, patch: { config: { sorts: [{ propertyId: amountId, direction: "asc" }], groupBy: amountId } } }]);
    const cleared = await alice.tx(workspaceId, [{ type: "view.update", id: view.id, patch: { config: { sorts: null, groupBy: null } } }]);
    expect(cleared.status).toBe(200);
    const after = await alice.request<DatabaseSnapshot>("GET", `/api/databases/${database.databaseId}/snapshot`);
    const config = after.data.views.find((item) => item.id === view.id)!.config;
    expect("sorts" in config || "groupBy" in config).toBe(false);
    expect(config.properties).toEqual([{ id: amountId, visible: true, width: 220 }]);
  });

  it("stores the views of a linked block with the database, apart from its own", async () => {
    const linkId = newId();
    const viewId = newId();
    const bobLive = await bob.live([databaseChannel(database.databaseId)]);
    const created = await alice.tx(workspaceId, [
      { type: "view.create", id: viewId, databaseId: database.databaseId, linkId, name: "Suivi", viewType: "table", position: "a5", config: { hideEmptyGroups: true } },
    ]);
    expect(created.status).toBe(200);
    await bobLive.waitFor((changes) => changes.some((change) => change.id === viewId));
    bobLive.close();

    const snapshot = await bob.request<DatabaseSnapshot>("GET", `/api/databases/${database.databaseId}/snapshot`);
    const stored = snapshot.data.views.find((view) => view.id === viewId)!;
    expect(stored.linkId).toBe(linkId);
    expect(stored.config.hideEmptyGroups).toBe(true);
    expect(snapshot.data.views.filter((view) => view.linkId === null).map((view) => view.id)).toEqual([database.viewId]);

    // Each is the last view of its place, whatever the other place holds.
    expect((await alice.tx(workspaceId, [{ type: "view.delete", id: viewId }])).status).toBe(400);
    expect((await alice.tx(workspaceId, [{ type: "view.delete", id: database.viewId }])).status).toBe(400);
  });

  it("purges the journal past its retention, and has a tab away for longer load its data again", async () => {
    const away = await bob.request<DatabaseSnapshot>("GET", `/api/databases/${database.databaseId}/snapshot`);
    await alice.tx(workspaceId, [{ type: "page.update", id: rowId, patch: { title: "Dupont & fils" } }]);
    // Every entry of the workspace is older than the retention; another workspace's are not touched.
    await server.db.update(changes).set({ createdAt: new Date(Date.now() - JOURNAL_RETENTION_MS - 60_000) }).where(eq(changes.workspaceId, workspaceId));
    const [otherBefore] = await server.db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(changes).where(sql`${changes.workspaceId} <> ${workspaceId}`);
    expect(await purgeJournal(server.db, new Date(Date.now() - JOURNAL_RETENTION_MS))).toBeGreaterThan(0);
    const [left] = await server.db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(changes).where(eq(changes.workspaceId, workspaceId));
    const [otherAfter] = await server.db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(changes).where(sql`${changes.workspaceId} <> ${workspaceId}`);
    expect([left!.n, otherAfter!.n]).toEqual([0, otherBefore!.n]);

    // The change it missed is gone from the journal: it is told to load again, not sent nothing.
    const stale = await bob.live([databaseChannel(database.databaseId)], away.data.seq);
    expect(stale.resynced).toEqual([databaseChannel(database.databaseId)]);
    expect(stale.received).toEqual([]);
    stale.close();

    // Loaded again, the tab follows from where the journal stands, though nothing is left in it.
    const fresh = await bob.request<DatabaseSnapshot>("GET", `/api/databases/${database.databaseId}/snapshot`);
    expect(fresh.data.seq).toBeGreaterThan(away.data.seq);
    const live = await bob.live([databaseChannel(database.databaseId)], fresh.data.seq);
    expect(live.resynced).toEqual([]);
    await alice.tx(workspaceId, [{ type: "page.update", id: rowId, patch: { title: "Dupont SARL" } }]);
    await live.waitFor((received) => received.some((change) => change.entity === "page" && change.op === "upsert" && change.record.title === "Dupont SARL"));
    live.close();
  });

  it("does not let a stranger subscribe or write", async () => {
    const stranger = new Client("stranger");
    const invite = await alice.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`);
    await stranger.signUp(invite.data.token); // has an account, never accepted the invitation
    const live = await stranger.live([treeChannel(workspaceId), databaseChannel(database.databaseId)]);
    expect(live.allowed).toEqual([]);
    live.close();
    const write = await stranger.tx(workspaceId, [{ type: "page.trash", id: rowId }]);
    expect(write.status).toBe(403);
    expect((await stranger.request("GET", `/api/workspaces/${workspaceId}/trash`)).status).toBe(404);
  });

  describe("who is editing which value", () => {
    const channel = () => databaseChannel(database.databaseId);
    const editing = (client: Client, propId = amountId): CellEditor => ({ userId: client.userId, rowId, propId });

    it("tells the others which value someone is editing, and when they stop", async () => {
      const aliceLive = await alice.live([channel()]);
      const bobLive = await bob.live([channel()]);
      // Who is editing is the connection's own account, whatever the message would claim.
      aliceLive.send({ t: "focus", channel: channel(), cell: { rowId, propId: amountId, userId: bob.userId } as never });
      await bobLive.waitForEditors(channel(), [editing(alice)]);
      // Moving on to the next value replaces the previous one.
      aliceLive.send({ t: "focus", channel: channel(), cell: { rowId, propId: notesId } });
      await bobLive.waitForEditors(channel(), [editing(alice, notesId)]);
      bobLive.send({ t: "focus", channel: channel(), cell: { rowId, propId: amountId } });
      await aliceLive.waitForEditors(channel(), [editing(alice, notesId), editing(bob)]);
      aliceLive.send({ t: "focus", channel: channel(), cell: null });
      await bobLive.waitForEditors(channel(), [editing(bob)]);
      aliceLive.close();
      bobLive.close();
    });

    it("lists who is already editing to whoever arrives, and forgets whoever leaves", async () => {
      const aliceLive = await alice.live([channel()]);
      aliceLive.send({ t: "focus", channel: channel(), cell: { rowId, propId: amountId } });
      await aliceLive.waitForEditors(channel(), [editing(alice)]);
      const bobLive = await bob.live([channel()]);
      await bobLive.waitForEditors(channel(), [editing(alice)]);
      aliceLive.close();
      await bobLive.waitForEditors(channel(), []);
      bobLive.close();
    });

    it("handles what follows a subscription only once the subscription is done", async () => {
      const bobLive = await bob.live([channel()]);
      const aliceLive = await alice.live([]);
      // Sent together, as a reconnecting tab does: the subscription checks access before it takes effect.
      aliceLive.send({ t: "sub", channels: [channel()], since: null });
      aliceLive.send({ t: "focus", channel: channel(), cell: { rowId, propId: amountId } });
      await bobLive.waitForEditors(channel(), [editing(alice)]);
      // And the other way round: leaving right after asking to follow leaves for good.
      aliceLive.send({ t: "unsub", channels: [channel()] });
      await bobLive.waitForEditors(channel(), []);
      aliceLive.close();
      bobLive.close();
    });

    it("takes no edit from someone who may only read, and drops theirs when write access goes", async () => {
      const aliceLive = await alice.live([channel()]);
      const bobLive = await bob.live([channel()]);
      bobLive.send({ t: "focus", channel: channel(), cell: { rowId, propId: amountId } });
      await aliceLive.waitForEditors(channel(), [editing(bob)]);

      const readOnly = { restricted: false, grants: { [bob.userId]: "read" as const } };
      expect((await alice.tx(workspaceId, [{ type: "page.setAccess", id: database.databaseId, access: readOnly }])).status).toBe(200);
      await aliceLive.waitForEditors(channel(), []);
      expect(bobLive.allowed).toEqual([channel()]); // still following: reading is allowed

      bobLive.send({ t: "focus", channel: channel(), cell: { rowId, propId: notesId } });
      aliceLive.send({ t: "focus", channel: channel(), cell: { rowId, propId: amountId } });
      await aliceLive.waitForEditors(channel(), [editing(alice)]);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(aliceLive.editorsOn(channel())).toEqual([editing(alice)]);

      expect((await alice.tx(workspaceId, [{ type: "page.setAccess", id: database.databaseId, access: null }])).status).toBe(200);
      aliceLive.close();
      bobLive.close();
    });
  });
});

describe("real-time text", () => {
  it("merges concurrent typing from two users and persists the page body", async () => {
    const a = alice.collab(welcomePageId);
    const b = bob.collab(welcomePageId);
    await Promise.all([a.synced, b.synced]);

    a.document.getText("body").insert(0, "Bonjour ");
    b.document.getText("body").insert(0, "tout le monde");
    await expect.poll(() => a.document.getText("body").toString() === b.document.getText("body").toString() && a.document.getText("body").length === 21, { timeout: 3_000 }).toBe(true);
    const merged = a.document.getText("body").toString();
    expect(merged).toContain("Bonjour ");
    expect(merged).toContain("tout le monde");

    a.close();
    b.close();
    await new Promise((resolve) => setTimeout(resolve, 2_500)); // let the debounced store run

    const c = alice.collab(welcomePageId);
    await c.synced;
    expect(c.document.getText("body").toString()).toBe(merged);
    c.close();
  });

  it("refuses the page body to someone outside the workspace", async () => {
    const outsider = new Client("outsider");
    const invite = await alice.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`);
    await outsider.signUp(invite.data.token);
    const attempt = outsider.collab(welcomePageId);
    await expect(attempt.synced).rejects.toThrow(/authentication failed/);
    attempt.close();
  });
});

describe("hostile input", () => {
  const healthy = async () => (await fetch(`${base}/api/health`)).status;

  /** Sends raw bytes to the server and resolves with whatever comes back before the socket closes. */
  const raw = (payload: string) =>
    new Promise<string>((resolve) => {
      const socket = net.connect(server.port, "localhost", () => socket.write(payload));
      let answer = "";
      socket.on("data", (chunk) => (answer += chunk.toString()));
      socket.on("close", () => resolve(answer));
      socket.on("error", () => resolve(answer));
      setTimeout(() => socket.destroy(), 1_000);
    });

  const handshake = (target: string, host: string) =>
    `GET ${target} HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n";

  it("survives malformed WebSocket handshakes and frames", async () => {
    expect(await raw(handshake("//", "localhost"))).toMatch(/^HTTP\/1\.1 400/);
    await raw(handshake("/api/collab", "a b"));
    expect(await healthy()).toBe(200);

    // A frame with a reserved opcode on the text channel.
    await new Promise<void>((resolve) => {
      const socket = net.connect(server.port, "localhost", () => socket.write(handshake("/api/collab", "localhost")));
      socket.once("data", () => socket.write(Buffer.from([0x83, 0x80, 0, 0, 0, 0])));
      socket.on("close", () => resolve());
      socket.on("error", () => resolve());
      setTimeout(() => socket.destroy(), 1_000);
    });
    expect(await healthy()).toBe(200);
  });

  it("refuses writes and live connections made on behalf of another site", async () => {
    const forged = await alice.request("POST", "/api/tx", { workspaceId, txId: newId(), ops: [{ type: "page.trash", id: welcomePageId }] }, { origin: "https://evil.example" });
    expect(forged.status).toBe(403);
    await expect(
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://localhost:${server.port}/api/sync`, { headers: { cookie: alice.cookie, origin: "https://evil.example" } });
        ws.once("open", () => resolve("open"));
        ws.once("error", reject);
      }),
    ).rejects.toThrow(/403/);
  });

  it("refuses oversized and endlessly nested input", async () => {
    const huge = await alice.request("POST", "/api/tx", { workspaceId, txId: newId(), ops: [], padding: "x".repeat(3 * 1024 * 1024) });
    expect(huge.status).toBe(413);

    const snapshot = await alice.request<WorkspaceSnapshot>("GET", `/api/workspaces/${workspaceId}/snapshot`);
    const databaseId = snapshot.data.pages.find((page) => page.kind === "database")!.id;
    const views = (await alice.request<DatabaseSnapshot>("GET", `/api/databases/${databaseId}/snapshot`)).data.views;
    let filter: unknown = { combinator: "and", conditions: [] };
    for (let depth = 0; depth < 50; depth++) filter = { combinator: "and", conditions: [filter] };
    const nested = await alice.request("POST", "/api/tx", { workspaceId, txId: newId(), ops: [{ type: "view.update", id: views[0]!.id, patch: { config: { filter } } }] });
    expect(nested.status).toBe(400);
    const bloated = await alice.tx(workspaceId, [{ type: "view.update", id: views[0]!.id, patch: { config: { junk: "x".repeat(300_000) } as never } }]);
    expect(bloated.status).toBe(400);
  });

  it("cannot take over a record of another workspace by reusing its id", async () => {
    const foreignWorkspace = newId();
    const foreignPage = newId();
    await server.db.insert(workspaces).values({ id: foreignWorkspace, name: "Ailleurs" });
    await server.db.insert(pages).values({
      id: foreignPage,
      workspaceId: foreignWorkspace,
      kind: "page",
      title: "Confidentiel",
      position: "a0",
      createdAt: new Date(),
      createdBy: alice.userId,
      updatedAt: new Date(),
      updatedBy: alice.userId,
    });

    const attempt = await alice.tx(workspaceId, [{ type: "page.create", id: foreignPage, parentId: null, kind: "page", title: "À moi", position: "a9" }]);
    expect(attempt.status).toBe(409);
    const [untouched] = await server.db.select().from(pages).where(eq(pages.id, foreignPage));
    expect(untouched).toMatchObject({ workspaceId: foreignWorkspace, title: "Confidentiel" });
    expect((await alice.request("GET", `/api/pages/${foreignPage}`)).status).toBe(404);
  });
});
