import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createDatabaseOps,
  foldText,
  newId,
  positionBetween,
  reminderAt,
  syncedFragment,
  treeChannel,
  type Comment,
  type Notification,
  type Op,
  type PageVersion,
  type Navigation,
  type PageSummary,
  type SearchHit,
  type ServerMessage,
  type WorkspaceSnapshot,
} from "@app/shared";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { comments as commentsTable, favorites as favoritesTable, members, notifications as notificationsTable, pageDocs, pageVersions, pageVisits, reminders as remindersTable } from "../src/db/schema";
import { sendDueReminders } from "../src/features/reminders";
import { indexLinks, MAX_FAVORITES } from "../src/features/navigation";
import { linkedPages } from "../src/features/text";
import { purgeNotifications } from "../src/features/notifications";
import { versionsToKeep } from "../src/features/history";
import { startServer } from "../src/server";

// Stands in for per-page permissions: pages listed here are unreadable for everyone.
const hidden = vi.hoisted(() => new Set<string>());
vi.mock("../src/permissions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/permissions")>();
  const filterReadable: typeof actual.filterReadable = async (db, userId, workspaceId, pageIds, options) =>
    (await actual.filterReadable(db, userId, workspaceId, pageIds, options)).filter((id) => !hidden.has(id));
  return { ...actual, filterReadable };
});

const here = path.dirname(fileURLToPath(import.meta.url));
let server: Awaited<ReturnType<typeof startServer>>;
let base: string;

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
      { name: this.name, email: `${this.name}-${Date.now()}@example.test`, password: "correct horse battery" },
      inviteToken ? { "x-invite-token": inviteToken } : {},
    );
    this.userId = result.data?.user?.id ?? "";
    return result;
  }

  tx(workspaceId: string, ops: Op[]) {
    return this.request<{ seq: number }>("POST", "/api/tx", { workspaceId, txId: newId(), ops });
  }

  /** Opens the data channel and records the names of the events received. */
  async events(workspaceId: string) {
    const ws = new WebSocket(`ws://localhost:${server.port}/api/sync`, { headers: { cookie: this.cookie } });
    const received: { name: string; payload: Record<string, unknown> }[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const subscribed = new Promise<void>((resolve) => {
      ws.on("message", (raw) => {
        const message = JSON.parse(raw.toString()) as ServerMessage;
        if (message.t === "subscribed") resolve();
        if (message.t === "event") received.push({ name: message.name, payload: message.payload });
      });
    });
    ws.send(JSON.stringify({ t: "sub", channels: [treeChannel(workspaceId)], since: null }));
    await subscribed;
    return { received, close: () => ws.close() };
  }

  /** Opens the collaborative body of a page, as the editor does. */
  collab(pageId: string) {
    const cookie = this.cookie;
    class CookieSocket extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols, { headers: { cookie } });
      }
    }
    const socket = new HocuspocusProviderWebsocket({ url: `ws://localhost:${server.port}/api/collab`, WebSocketPolyfill: CookieSocket });
    const document = new Y.Doc();
    const provider = new HocuspocusProvider({ websocketProvider: socket, name: `page.${pageId}`, document, token: "session" });
    provider.attach();
    const synced = new Promise<void>((resolve, reject) => {
      provider.on("synced", () => resolve());
      provider.on("authenticationFailed", () => reject(new Error("authentication failed")));
    });
    return { document, provider, synced, close: () => (provider.destroy(), socket.destroy()) };
  }
}

/** Writes paragraphs the way the editor stores them. */
function setBody(document: Y.Doc, paragraphs: string[]): void {
  const fragment = document.getXmlFragment("default");
  document.transact(() => {
    fragment.delete(0, fragment.length);
    fragment.insert(
      0,
      paragraphs.map((text) => {
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.insert(0, [new Y.XmlText(text)]);
        return paragraph;
      }),
    );
  });
}

const paragraphsOf = (document: Y.Doc) =>
  document
    .getXmlFragment("default")
    .toArray()
    .map((node) => (node as Y.XmlElement).toArray().map((text) => (text as Y.XmlText).toString()).join(""));

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 8_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error("timeout waiting for the server to catch up");
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

const alice = new Client("alice");
const bob = new Client("bob");
const mallory = new Client("mallory");
let workspaceId = "";
let welcomeId = "";

const page = (id: string, title: string, parentId: string | null = null): Op => ({
  type: "page.create",
  id,
  parentId,
  kind: "page",
  title,
  position: positionBetween(null, null),
});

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
  await alice.signUp();
  const setup = await alice.request<{ workspace: { id: string } }>("POST", "/api/setup", { workspaceName: "Atelier" });
  workspaceId = setup.data.workspace.id;
  const snapshot = await alice.request<WorkspaceSnapshot>("GET", `/api/workspaces/${workspaceId}/snapshot`);
  welcomeId = snapshot.data.pages[0]!.id;
  const invite = await alice.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`);
  await bob.signUp(invite.data.token);
  await bob.request("POST", `/api/invites/${invite.data.token}/accept`);
  // Mallory has an account on the instance but never joined the workspace.
  await mallory.signUp(invite.data.token);
});

afterAll(async () => {
  await server.close();
});

describe("search", () => {
  const search = (client: Client, query: string) =>
    client.request<{ hits: SearchHit[] }>("GET", `/api/workspaces/${workspaceId}/search?q=${encodeURIComponent(query)}`);
  const titles = async (client: Client, query: string) => (await search(client, query)).data.hits.map((hit) => hit.page.title);

  const quoteId = newId();
  const recipeId = newId();
  const binId = newId();
  const insideBinId = newId();
  const database = createDatabaseOps({ parentId: null, position: positionBetween(null, null), title: "Clients", titlePropertyName: "Nom", viewName: "Table" });
  const rowId = newId();

  it("finds pages and rows by title, whatever the case and the accents", async () => {
    const created = await alice.tx(workspaceId, [
      page(quoteId, "Devis Éléphant bleu"),
      page(recipeId, "Recettes"),
      page(binId, "Brouillons éléphant"),
      page(insideBinId, "Éléphant caché", binId),
      ...database.ops,
      { type: "page.create", id: rowId, parentId: database.databaseId, kind: "page", title: "Société Elephant & fils", position: positionBetween(null, null) },
      { type: "page.trash", id: binId },
    ]);
    expect(created.status).toBe(200);

    // The trashed page is left out, and so is the page inside it.
    expect(await titles(bob, "ELEPHANT")).toEqual(["Devis Éléphant bleu", "Société Elephant & fils"]);
    expect(await titles(bob, "éléph")).toHaveLength(2);
    expect(await titles(bob, "elephant bleu")).toEqual(["Devis Éléphant bleu"]);
    expect(await titles(bob, "   ")).toEqual([]);
    // Characters that mean something in a pattern are searched for literally.
    expect(await titles(bob, "%")).toEqual([]);
  });

  it("folds every alphabet as the interface does, through an index", async () => {
    const names = ["Dvořák", "Łódź", "Ştefan", "Ελληνικά", "Привет мир"];
    expect((await alice.tx(workspaceId, names.map((name) => page(newId(), name)))).status).toBe(200);
    expect(await titles(bob, "dvorak")).toEqual(["Dvořák"]);
    expect(await titles(bob, "ŁÓDŹ")).toEqual(["Łódź"]);
    expect(await titles(bob, "stefan")).toEqual(["Ştefan"]);
    expect(await titles(bob, "ελληνικα")).toEqual(["Ελληνικά"]);
    expect(await titles(bob, "ПРИВЕТ")).toEqual(["Привет мир"]);

    // The database folds each letter exactly as foldText does: a match is found in the same place on both sides.
    const letters = [[0xc0, 0x24f], [0x370, 0x3ff], [0x400, 0x4ff], [0x1e00, 0x1eff]]
      .flatMap(([start, end]) => Array.from({ length: end! - start! + 1 }, (_, index) => String.fromCharCode(start! + index)))
      .join("");
    const { rows } = await server.db.execute<{ folded: string }>(sql`select app_fold(${letters}) as folded`);
    expect([...rows[0]!.folded]).toEqual([...foldText(letters)]);

    // A handful of pages is read faster in full: the plan is checked as it will be once the table is large.
    const plan = await server.db.transaction(async (trx) => {
      await trx.execute(sql`set local enable_seqscan = off`);
      return (await trx.execute(sql`explain select id from pages where app_fold(title) like ${"%dvorak%"}`)).rows;
    });
    expect(JSON.stringify(plan)).toContain("pages_title_fold_idx");
  });

  it("finds a page by the text of its body, with the passage that matched", async () => {
    const editor = alice.collab(recipeId);
    await editor.synced;
    setBody(editor.document, ["Ingrédients", "Une crème brûlée demande de la patience et du sucre roux."]);
    const found = await until(
      () => search(bob, "creme brulee"),
      (result) => result.data.hits.length > 0,
    );
    editor.close();
    expect(found.data.hits).toHaveLength(1);
    expect(found.data.hits[0]!.page.id).toBe(recipeId);
    expect(found.data.hits[0]!.excerpt).toContain("crème brûlée demande");
  });

  it("ranks title matches before body matches", async () => {
    const editor = alice.collab(quoteId);
    await editor.synced;
    setBody(editor.document, ["Voir aussi les recettes de saison."]);
    const found = await until(
      () => titles(bob, "recettes"),
      (list) => list.length === 2,
    );
    editor.close();
    expect(found).toEqual(["Recettes", "Devis Éléphant bleu"]);
  });

  it("never returns a page the person cannot read, and nothing to someone outside the workspace", async () => {
    hidden.add(quoteId);
    try {
      expect(await titles(bob, "elephant")).toEqual(["Société Elephant & fils"]);
      expect(await titles(bob, "recettes de saison")).toEqual([]);
    } finally {
      hidden.clear();
    }
    expect((await search(mallory, "elephant")).status).toBe(404);
    expect((await new Client("anonymous").request("GET", `/api/workspaces/${workspaceId}/search?q=elephant`)).status).toBe(401);
  });
});

describe("comments and notifications", () => {
  const list = (client: Client) => client.request<{ comments: Comment[] }>("GET", `/api/pages/${welcomeId}/comments`);
  const inbox = (client: Client) =>
    client.request<{ notifications: Notification[]; unread: number }>("GET", `/api/workspaces/${workspaceId}/notifications`);
  let threadId = "";
  let replyId = "";

  it("lets a member start a discussion and tells the page's creator, live", async () => {
    const aliceLive = await alice.events(workspaceId);
    const bobLive = await bob.events(workspaceId);

    const started = await bob.request<{ comment: Comment }>("POST", `/api/pages/${welcomeId}/comments`, {
      body: "  Peut-on préciser ce passage ?  ",
      quote: "Bienvenue",
    });
    expect(started.status).toBe(200);
    threadId = started.data.comment.id;
    expect(started.data.comment).toMatchObject({ threadId, authorName: "bob", body: "Peut-on préciser ce passage ?", quote: "Bienvenue", resolvedAt: null });

    await until(async () => aliceLive.received.map((event) => event.name), (names) => names.includes("comments") && names.includes("notifications"));
    expect(aliceLive.received.find((event) => event.name === "comments")!.payload).toEqual({ pageId: welcomeId });
    // The notification is for Alice alone; Bob only hears that the discussions changed.
    await until(async () => bobLive.received.map((event) => event.name), (names) => names.includes("comments"));
    expect(bobLive.received.some((event) => event.name === "notifications")).toBe(false);
    aliceLive.close();
    bobLive.close();

    const received = await inbox(alice);
    expect(received.data.unread).toBe(1);
    expect(received.data.notifications[0]).toMatchObject({ kind: "comment", pageId: welcomeId, pageTitle: "Bienvenue", actorId: bob.userId, actorName: "bob", commentId: threadId });
    expect((await inbox(bob)).data.notifications).toEqual([]);
  });

  it("notifies the people of a discussion when someone replies", async () => {
    const reply = await alice.request<{ comment: Comment }>("POST", `/api/pages/${welcomeId}/comments`, { body: "Oui, je m'en occupe.", threadId });
    expect(reply.status).toBe(200);
    replyId = reply.data.comment.id;
    expect(reply.data.comment).toMatchObject({ threadId, quote: null });
    const received = await inbox(bob);
    expect(received.data.notifications.map((item) => item.kind)).toEqual(["reply"]);
    expect(received.data.notifications[0]!.excerpt).toBe("Oui, je m'en occupe.");

    expect((await alice.request("POST", `/api/pages/${welcomeId}/comments`, { body: "?", threadId: newId() })).status).toBe(404);
    expect((await alice.request("POST", `/api/pages/${welcomeId}/comments`, { body: "   " })).status).toBe(400);
  });

  it("reserves editing and deleting to the author, and lets those who edit the page resolve", async () => {
    expect((await alice.request("POST", `/api/comments/${threadId}/edit`, { body: "Réécrit" })).status).toBe(403);
    expect((await alice.request("POST", `/api/comments/${threadId}/delete`)).status).toBe(403);
    const edited = await bob.request<{ comment: Comment }>("POST", `/api/comments/${threadId}/edit`, { body: "Peut-on préciser ?" });
    expect(edited.data.comment.editedAt).not.toBeNull();

    // Resolving through a reply resolves the discussion it belongs to.
    expect((await alice.request("POST", `/api/comments/${replyId}/resolve`, { resolved: true })).status).toBe(200);
    let comments = (await list(bob)).data.comments;
    expect(comments.map((comment) => comment.body)).toEqual(["Peut-on préciser ?", "Oui, je m'en occupe."]);
    expect(comments[0]!.resolvedAt).not.toBeNull();
    await alice.request("POST", `/api/comments/${threadId}/resolve`, { resolved: false });
    comments = (await list(bob)).data.comments;
    expect(comments[0]!.resolvedAt).toBeNull();
  });

  it("deletes a reply alone, and a whole discussion with its first comment", async () => {
    const other = await alice.request<{ comment: Comment }>("POST", `/api/pages/${welcomeId}/comments`, { body: "Autre sujet" });
    await bob.request("POST", `/api/pages/${welcomeId}/comments`, { body: "Réponse", threadId: other.data.comment.id });
    expect((await alice.request("POST", `/api/comments/${replyId}/delete`)).status).toBe(200);
    expect((await list(alice)).data.comments.map((comment) => comment.body)).toEqual(["Peut-on préciser ?", "Autre sujet", "Réponse"]);
    expect((await alice.request("POST", `/api/comments/${other.data.comment.id}/delete`)).status).toBe(200);
    expect((await list(alice)).data.comments.map((comment) => comment.body)).toEqual(["Peut-on préciser ?"]);
  });

  it("notifies a mention once, never oneself, and never someone who cannot open the page", async () => {
    const mention = (client: Client, userId: string) => client.request("POST", `/api/pages/${welcomeId}/mentions`, { userId });
    const before = (await inbox(bob)).data.notifications.length;
    expect((await mention(alice, bob.userId)).status).toBe(200);
    expect((await mention(alice, bob.userId)).status).toBe(200);
    expect((await mention(alice, alice.userId)).status).toBe(200);
    expect((await mention(alice, mallory.userId)).status).toBe(200);
    const received = (await inbox(bob)).data.notifications;
    expect(received).toHaveLength(before + 1);
    expect(received[0]).toMatchObject({ kind: "mention", actorId: alice.userId, commentId: null });
    expect((await inbox(alice)).data.notifications.some((item) => item.kind === "mention")).toBe(false);
    expect((await inbox(mallory)).status).toBe(404);
  });

  it("marks notifications read, one by one or all at once, and only one's own", async () => {
    // Something new to read besides what the tests above left.
    await alice.request("POST", `/api/pages/${welcomeId}/comments`, { body: "Dernier point", threadId });
    const { notifications, unread } = (await inbox(bob)).data;
    const first = notifications[0]!;
    expect(unread).toBeGreaterThanOrEqual(2);
    await alice.request("POST", `/api/notifications/${first.id}/read`);
    expect((await inbox(bob)).data.unread).toBe(unread);
    await bob.request("POST", `/api/notifications/${first.id}/read`);
    expect((await inbox(bob)).data.unread).toBe(unread - 1);
    await bob.request("POST", `/api/workspaces/${workspaceId}/notifications/read-all`);
    expect((await inbox(bob)).data.unread).toBe(0);
  });

  it("drops notifications about a page that is no longer readable", async () => {
    hidden.add(welcomeId);
    try {
      expect((await inbox(bob)).data.notifications).toEqual([]);
    } finally {
      hidden.clear();
    }
  });

  it("gives nothing to someone outside the workspace", async () => {
    expect((await list(mallory)).status).toBe(404);
    expect((await mallory.request("POST", `/api/pages/${welcomeId}/comments`, { body: "Bonjour" })).status).toBe(404);
    expect((await mallory.request("POST", `/api/comments/${threadId}/resolve`, { resolved: true })).status).toBe(404);
    expect((await mallory.request("POST", `/api/comments/${threadId}/delete`)).status).toBe(404);
    expect((await mallory.request("POST", `/api/pages/${welcomeId}/mentions`, { userId: alice.userId })).status).toBe(404);
    expect((await new Client("anonymous").request("GET", `/api/pages/${welcomeId}/comments`)).status).toBe(401);
  });
});

describe("mentions in comments", () => {
  const pageId = newId();
  const comments = `/api/pages/${pageId}/comments`;
  const about = async (client: Client) =>
    (await client.request<{ notifications: Notification[] }>("GET", `/api/workspaces/${workspaceId}/notifications`)).data.notifications.filter(
      (item) => item.pageId === pageId,
    );
  let threadId = "";

  it("stores who is named and tells them once, whatever else they are to the discussion", async () => {
    await alice.tx(workspaceId, [page(pageId, "Chantier")]);
    // Alice created the page: named in a comment on it, she hears about the mention, not also about the comment.
    const started = await bob.request<{ comment: Comment }>("POST", comments, {
      body: "  @alice peux-tu relire ?  ",
      mentions: [{ userId: alice.userId, start: 0, length: 6 }],
    });
    expect(started.status).toBe(200);
    threadId = started.data.comment.id;
    expect(started.data.comment).toMatchObject({ body: "@alice peux-tu relire ?", mentions: [{ userId: alice.userId, start: 0, length: 6 }] });
    expect((await about(alice)).map((item) => [item.kind, item.commentId])).toEqual([["mention", threadId]]);

    // Bob takes part in the discussion: named in a reply, he hears about the mention, not also about the reply.
    const reply = await alice.request<{ comment: Comment }>("POST", comments, {
      body: "Oui @bob, demain.",
      threadId,
      mentions: [{ userId: bob.userId, start: 4, length: 4 }],
    });
    expect((await about(bob)).map((item) => [item.kind, item.commentId])).toEqual([["mention", reply.data.comment.id]]);
    const listed = await bob.request<{ comments: Comment[] }>("GET", comments);
    expect(listed.data.comments.map((comment) => comment.mentions.map((mention) => mention.userId))).toEqual([[alice.userId], [bob.userId]]);
  });

  it("keeps only the mentions that fit the text and name someone who may open the page", async () => {
    const sent = await alice.request<{ comment: Comment }>("POST", comments, {
      body: "@alice, @bob et @mallory",
      mentions: [
        { userId: mallory.userId, start: 16, length: 8 },
        { userId: bob.userId, start: 8, length: 4 },
        { userId: bob.userId, start: 9, length: 3 },
        { userId: bob.userId, start: 12, length: 100 },
        { userId: alice.userId, start: 0, length: 6 },
      ],
    });
    expect(sent.data.comment.mentions).toEqual([
      { userId: alice.userId, start: 0, length: 6 },
      { userId: bob.userId, start: 8, length: 4 },
    ]);
    // Alice named herself: nobody is told about that. Bob is, once.
    expect(await about(alice)).toHaveLength(1);
    expect(await about(bob)).toHaveLength(2);
    expect((await alice.request("POST", comments, { body: "@bob", mentions: [{ userId: bob.userId, start: 0, length: 1 }] })).status).toBe(400);
  });

  it("tells only the people an edit adds", async () => {
    const note = await alice.request<{ comment: Comment }>("POST", comments, { body: "À faire" });
    const edit = (body: string, mentions: unknown[]) => alice.request<{ comment: Comment }>("POST", `/api/comments/${note.data.comment.id}/edit`, { body, mentions });
    const before = (await about(bob)).length;

    const named = await edit("À faire avec @bob", [{ userId: bob.userId, start: 13, length: 4 }]);
    expect(named.data.comment.mentions).toEqual([{ userId: bob.userId, start: 13, length: 4 }]);
    expect(await about(bob)).toHaveLength(before + 1);

    await edit("À faire vite avec @bob", [{ userId: bob.userId, start: 18, length: 4 }]);
    const told = await about(bob);
    expect(told).toHaveLength(before + 1);
    // What he was sent quotes the comment as it reads now.
    expect(told.find((item) => item.commentId === note.data.comment.id)?.excerpt).toBe("À faire vite avec @bob");
    // An edit that says nothing of mentions removes them, and with them what told him he was named.
    expect((await edit("À faire", [])).data.comment.mentions).toEqual([]);
    expect(await about(bob)).toHaveLength(before);
  });

  it("withdraws what was sent about a comment that is deleted", async () => {
    const sent = await alice.request<{ comment: Comment }>("POST", comments, { body: "@bob regarde", mentions: [{ userId: bob.userId, start: 0, length: 4 }] });
    const reply = await bob.request<{ comment: Comment }>("POST", comments, { body: "Vu", threadId: sent.data.comment.id });
    const ids = (items: Notification[]) => items.map((item) => item.commentId);
    expect(ids(await about(bob))).toContain(sent.data.comment.id);
    expect(ids(await about(alice))).toContain(reply.data.comment.id);

    // The first comment takes the discussion with it: neither of them is pointed to it any more.
    expect((await alice.request("POST", `/api/comments/${sent.data.comment.id}/delete`)).status).toBe(200);
    expect(ids(await about(bob))).not.toContain(sent.data.comment.id);
    expect(ids(await about(alice))).not.toContain(reply.data.comment.id);
  });

  it("never keeps a reply without its discussion, nor a notification without its comment", async () => {
    const sent = await alice.request<{ comment: Comment }>("POST", comments, { body: "@bob une question", mentions: [{ userId: bob.userId, start: 0, length: 4 }] });
    const reply = await bob.request<{ comment: Comment }>("POST", comments, { body: "Oui ?", threadId: sent.data.comment.id });
    // However the first comment goes, the database takes its replies and what was said about them.
    await server.db.delete(commentsTable).where(eq(commentsTable.id, sent.data.comment.id));
    const left = await server.db.select().from(commentsTable).where(eq(commentsTable.id, reply.data.comment.id));
    expect(left).toEqual([]);
    expect((await about(bob)).map((item) => item.commentId)).not.toContain(sent.data.comment.id);
    expect((await about(alice)).map((item) => item.commentId)).not.toContain(reply.data.comment.id);
    // Answering it now is answering nothing.
    expect((await alice.request("POST", comments, { body: "Trop tard", threadId: sent.data.comment.id })).status).toBe(404);
  });
});

describe("inbox", () => {
  const inbox = (client: Client) =>
    client.request<{ notifications: Notification[]; unread: number }>("GET", `/api/workspaces/${workspaceId}/notifications`);
  const notification = (pageId: string, minutesAgo: number, read = false) => ({
    id: newId(),
    workspaceId,
    userId: bob.userId,
    actorId: alice.userId,
    kind: "mention",
    pageId,
    excerpt: "",
    createdAt: new Date(Date.now() - minutesAgo * 60_000),
    readAt: read ? new Date(Date.now() - minutesAgo * 60_000) : null,
  });

  it("lists what remains readable even when most of the latest is about pages gone from view", async () => {
    const [seen, gone] = [newId(), newId()];
    await alice.tx(workspaceId, [page(seen, "Visible"), page(gone, "Retirée")]);
    await bob.request("POST", `/api/workspaces/${workspaceId}/notifications/read-all`);
    // The oldest are about a page Bob still reads; the 150 latest about one he no longer does.
    await server.db.insert(notificationsTable).values([
      notification(seen, 300),
      notification(seen, 301, true),
      ...Array.from({ length: 150 }, (_, index) => notification(gone, index + 1)),
    ]);
    hidden.add(gone);
    try {
      const { notifications, unread } = (await inbox(bob)).data;
      expect(notifications.filter((item) => item.pageId === seen)).toHaveLength(2);
      expect(notifications.some((item) => item.pageId === gone)).toBe(false);
      expect(unread).toBe(1);
    } finally {
      hidden.clear();
    }
    // Readable again, it counts again, beyond what one list shows.
    const { notifications, unread } = (await inbox(bob)).data;
    expect(notifications).toHaveLength(100);
    expect(unread).toBe(151);
    await bob.request("POST", `/api/workspaces/${workspaceId}/notifications/read-all`);
  });

  it("forgets what was read long ago, and anything after a year", async () => {
    const id = newId();
    await alice.tx(workspaceId, [page(id, "Archives")]);
    const day = 24 * 60;
    await server.db.insert(notificationsTable).values([
      notification(id, 89 * day, true),
      notification(id, 91 * day, true),
      notification(id, 200 * day),
      notification(id, 366 * day),
    ]);
    expect(await purgeNotifications(server.db)).toBe(2);
    const left = await server.db.select().from(notificationsTable).where(eq(notificationsTable.pageId, id)).orderBy(notificationsTable.createdAt);
    expect(left.map((item) => item.readAt !== null)).toEqual([false, true]);
  });
});

describe("history", () => {
  const pageId = newId();
  const versions = (client: Client) => client.request<{ versions: PageVersion[] }>("GET", `/api/pages/${pageId}/versions`);
  const preview = (client: Client, id: string, versionId: string) => client.request<{ text: string }>("GET", `/api/pages/${id}/versions/${versionId}`);
  /** Waits until a body is stored: the search finds the word. */
  const stored = (word: string) =>
    until(
      () => bob.request<{ hits: SearchHit[] }>("GET", `/api/workspaces/${workspaceId}/search?q=${encodeURIComponent(word)}`),
      (result) => result.data.hits.length > 0,
    );
  /** Makes the latest version of a page old enough for the next save to keep one. */
  const ageVersions = (id: string) =>
    server.db.update(pageVersions).set({ createdAt: sql`${pageVersions.createdAt} - interval '11 minutes'` }).where(eq(pageVersions.pageId, id));

  it("keeps the state a save replaces, with its author, but not one per save", { timeout: 15_000 }, async () => {
    await alice.tx(workspaceId, [page(pageId, "Compte rendu")]);
    const editor = alice.collab(pageId);
    await editor.synced;
    setBody(editor.document, ["Première rédaction"]);
    await stored("première");
    // The state being written is the page itself, not yet history.
    expect((await versions(bob)).data.versions).toHaveLength(0);

    setBody(editor.document, ["Deuxième rédaction", "avec une suite"]);
    const first = await until(() => versions(bob), (result) => result.data.versions.length === 1);
    expect(first.data.versions[0]).toMatchObject({ pageId, title: "Compte rendu", authors: [{ id: alice.userId, name: "alice" }] });

    setBody(editor.document, ["Deuxième rédaction", "avec une suite", "et une fin"]);
    await stored("fin");
    expect((await versions(bob)).data.versions).toHaveLength(1);
    editor.close();
  });

  it("previews a version as text", async () => {
    const [version] = (await versions(alice)).data.versions;
    expect((await preview(bob, pageId, version!.id)).data.text).toBe("Première rédaction");
    expect((await bob.request("GET", `/api/pages/${pageId}/versions/${newId()}`)).status).toBe(404);
  });

  it("restores a version in front of the people who have the page open, and keeps what it replaced", async () => {
    const reader = bob.collab(pageId);
    await reader.synced;
    expect(paragraphsOf(reader.document)).toEqual(["Deuxième rédaction", "avec une suite", "et une fin"]);

    const [version] = (await versions(alice)).data.versions;
    expect((await alice.request("POST", `/api/pages/${pageId}/versions/${version!.id}/restore`)).status).toBe(200);
    await until(async () => paragraphsOf(reader.document), (paragraphs) => paragraphs.length === 1);
    expect(paragraphsOf(reader.document)).toEqual(["Première rédaction"]);
    reader.close();

    // The state that was replaced is now the most recent version: restoring it undoes the restore.
    const after = (await versions(alice)).data.versions;
    expect(after).toHaveLength(2);
    // It names who wrote it, not merely who asked for the restore.
    expect(after[0]!.authors).toEqual([{ id: alice.userId, name: "alice" }]);
    expect((await preview(alice, pageId, after[0]!.id)).data.text).toBe("Deuxième rédaction\navec une suite\net une fin");
  });

  it("keeps what was written just before a page is emptied, even long after the last version", { timeout: 15_000 }, async () => {
    const id = newId();
    await alice.tx(workspaceId, [page(id, "Notes de chantier")]);
    const writer = alice.collab(id);
    await writer.synced;
    setBody(writer.document, ["Brouillon"]);
    await stored("brouillon");
    setBody(writer.document, ["Mesures du salon"]);
    const kept = await until(versionsOf(id), (result) => result.data.versions.length === 1);
    expect((await preview(bob, id, kept.data.versions[0]!.id)).data.text).toBe("Brouillon");
    // Written soon after that version: no new one is due.
    setBody(writer.document, ["Mesures du salon : 4,20 m sur 3,10 m de largeur"]);
    await stored("largeur");
    writer.close();

    // Later, someone empties the page by mistake.
    await ageVersions(id);
    const careless = bob.collab(id);
    await careless.synced;
    setBody(careless.document, ["oups"]);
    const after = await until(versionsOf(id), (result) => result.data.versions.length === 2);
    const [latest] = after.data.versions;
    expect((await preview(bob, id, latest!.id)).data.text).toBe("Mesures du salon : 4,20 m sur 3,10 m de largeur");
    // Named after who wrote that state, not after who emptied the page.
    expect(latest!.authors).toEqual([{ id: alice.userId, name: "alice" }]);
    careless.close();
  });

  const versionsOf = (id: string) => () => bob.request<{ versions: PageVersion[] }>("GET", `/api/pages/${id}/versions`);

  const paragraph = (text: string) => {
    const node = new Y.XmlElement("paragraph");
    node.insert(0, [new Y.XmlText(text)]);
    return node;
  };

  it("names everyone who wrote the state a version keeps", { timeout: 15_000 }, async () => {
    const id = newId();
    await alice.tx(workspaceId, [page(id, "À quatre mains")]);
    const first = alice.collab(id);
    const second = bob.collab(id);
    await Promise.all([first.synced, second.synced]);
    first.document.getXmlFragment("default").insert(0, [paragraph("Alice écrit")]);
    second.document.getXmlFragment("default").insert(0, [paragraph("Bob aussi")]);
    await until(
      () => bob.request<{ hits: SearchHit[] }>("GET", `/api/workspaces/${workspaceId}/search?q=aussi`),
      (result) => result.data.hits.some((hit) => hit.page.id === id),
    );
    first.document.getXmlFragment("default").insert(0, [paragraph("Alice encore")]);
    const together = await until(versionsOf(id), (result) => result.data.versions.length === 1);
    expect(together.data.versions[0]!.authors.map((author) => author.name).sort()).toEqual(["alice", "bob"]);
    first.close();
    second.close();
  });

  it("names someone who wrote and left, not the next person to write", { timeout: 15_000 }, async () => {
    const id = newId();
    await alice.tx(workspaceId, [page(id, "Vite fait")]);
    const hurried = alice.collab(id);
    await hurried.synced;
    hurried.document.getXmlFragment("default").insert(0, [paragraph("Un mot en passant")]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    hurried.close();
    await stored("passant");
    const next = bob.collab(id);
    await next.synced;
    next.document.getXmlFragment("default").insert(0, [paragraph("La suite")]);
    const alone = await until(versionsOf(id), (result) => result.data.versions.length === 1);
    expect(alone.data.versions[0]!.authors).toEqual([{ id: alice.userId, name: "alice" }]);
    next.close();
  });

  it("thins versions out with age: all of today, one an hour this week, one a day for three months", () => {
    const now = Date.parse("2026-12-08T12:00:00Z");
    const at = (id: string, hoursAgo: number) => ({ id, createdAt: new Date(now - hoursAgo * 3_600_000) });
    const kept = versionsToKeep(
      [
        at("recent-a", 0.2), at("recent-b", 0.5), at("recent-c", 23),
        at("hour-late", 30.1), at("hour-early", 30.9), at("other-hour", 31.5),
        at("day-late", 24 * 10 + 1), at("day-early", 24 * 10 + 5), at("other-day", 24 * 12),
        at("too-old", 24 * 91),
      ],
      now,
    );
    expect([...kept].sort()).toEqual(["day-late", "hour-late", "other-day", "other-hour", "recent-a", "recent-b", "recent-c"].sort());
  });

  it("refuses a restore to someone who may not write, and everything to someone outside", async () => {
    const [version] = (await versions(alice)).data.versions;
    await server.db.update(members).set({ role: "guest" }).where(and(eq(members.workspaceId, workspaceId), eq(members.userId, bob.userId)));
    try {
      // 403 while guests read the whole workspace; 404 once a guest only sees the pages shared with them.
      expect([403, 404]).toContain((await bob.request("POST", `/api/pages/${pageId}/versions/${version!.id}/restore`)).status);
    } finally {
      await server.db.update(members).set({ role: "member" }).where(and(eq(members.workspaceId, workspaceId), eq(members.userId, bob.userId)));
    }
    expect((await versions(mallory)).status).toBe(404);
    expect((await mallory.request("GET", `/api/pages/${pageId}/versions/${version!.id}`)).status).toBe(404);
    expect((await mallory.request("POST", `/api/pages/${pageId}/versions/${version!.id}/restore`)).status).toBe(404);
  });
});

describe("links between pages", () => {
  const a = "0b4f4e0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
  const b = "1b4f4e0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
  const c = "2b4f4e0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
  const d = "3b4f4e0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
  const e = "4b4f4e0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b";

  it("finds link blocks, page mentions, links to /p/<id> and the content of synced blocks", () => {
    const document = new Y.Doc();
    const fragment = document.getXmlFragment("default");
    document.transact(() => {
      const block = new Y.XmlElement("pageLink");
      block.setAttribute("pageId", a.toUpperCase());
      const sentence = new Y.XmlElement("paragraph");
      const mention = new Y.XmlElement("mention");
      mention.setAttribute("kind", "page");
      mention.setAttribute("ref", b);
      const person = new Y.XmlElement("mention");
      person.setAttribute("kind", "user");
      person.setAttribute("ref", d);
      const text = new Y.XmlText();
      text.insert(0, "voir ici", { link: { href: `https://udon.example/p/${c}?x=1` } });
      text.insert(0, "ailleurs", { link: { href: `https://ailleurs.example/doc/${d}` } });
      text.insert(0, "relatif", { link: { href: `/p/${c}#bloc` } });
      sentence.insert(0, [text, mention, person]);
      const synced = new Y.XmlElement("syncedBlock");
      synced.setAttribute("blockId", "bloc-1");
      const broken = new Y.XmlElement("pageLink");
      broken.setAttribute("pageId", "pas-une-page");
      fragment.insert(0, [block, sentence, synced, broken]);
      const inner = new Y.XmlElement("pageLink");
      inner.setAttribute("pageId", e);
      document.getXmlFragment(syncedFragment("bloc-1")).insert(0, [inner]);
    });
    expect(linkedPages(document)).toEqual([a, b, c, e].sort());
    expect(linkedPages(new Y.Doc())).toEqual([]);
  });
});

describe("favourites, recent pages and backlinks", () => {
  const navigation = (client: Client) => client.request<Navigation>("GET", `/api/workspaces/${workspaceId}/navigation`);
  const favorite = (client: Client, pageId: string, method = "PUT") => client.request(method, `/api/workspaces/${workspaceId}/favorites/${pageId}`);
  const visit = (client: Client, pageId: string) => client.request("POST", `/api/workspaces/${workspaceId}/visits/${pageId}`);
  const backlinks = (client: Client, pageId: string) => client.request<{ pages: PageSummary[] }>("GET", `/api/pages/${pageId}/backlinks`);
  const ids = (items: { id: string }[]) => items.map((item) => item.id);

  it("keeps the favourites of each person, in the order they were added", async () => {
    const [first, second, gone] = [newId(), newId(), newId()];
    await alice.tx(workspaceId, [page(first, "Clients"), page(second, "Devis"), page(gone, "Brouillon")]);
    expect((await favorite(alice, second)).status).toBe(200);
    expect((await favorite(alice, first)).status).toBe(200);
    expect((await favorite(alice, first)).status).toBe(200);
    expect((await favorite(alice, gone)).status).toBe(200);
    expect(ids((await navigation(alice)).data.favorites)).toEqual([second, first, gone]);
    expect((await navigation(alice)).data.favorites[0]).toEqual({ id: second, title: "Devis", icon: null, kind: "page", parentId: null, databaseId: null });
    // Nobody else sees them.
    expect((await navigation(bob)).data.favorites).toEqual([]);

    // A page in the trash, or that the person may no longer read, leaves the list without being forgotten.
    await alice.tx(workspaceId, [{ type: "page.trash", id: gone }]);
    hidden.add(first);
    expect(ids((await navigation(alice)).data.favorites)).toEqual([second]);
    hidden.delete(first);
    await alice.tx(workspaceId, [{ type: "page.restore", id: gone }]);
    expect(ids((await navigation(alice)).data.favorites)).toEqual([second, first, gone]);

    expect((await favorite(alice, first, "DELETE")).status).toBe(200);
    expect(ids((await navigation(alice)).data.favorites)).toEqual([second, gone]);
  });

  it("refuses pages one cannot read, of another workspace or in the trash, and strangers", async () => {
    const id = newId();
    await alice.tx(workspaceId, [page(id, "Secret")]);
    hidden.add(id);
    expect((await favorite(bob, id)).status).toBe(404);
    expect((await visit(bob, id)).status).toBe(404);
    hidden.delete(id);
    expect((await favorite(bob, newId())).status).toBe(404);
    expect((await favorite(mallory, id)).status).toBe(404);
    expect((await visit(mallory, id)).status).toBe(404);
    expect((await navigation(mallory)).status).toBe(404);
    expect((await new Client("anonymous").request("GET", `/api/workspaces/${workspaceId}/navigation`)).status).toBe(401);
    await alice.tx(workspaceId, [{ type: "page.trash", id }]);
    expect((await favorite(bob, id)).status).toBe(404);
  });

  it("stops at a hundred favourites", async () => {
    const id = newId();
    await alice.tx(workspaceId, [page(id, "Un de trop")]);
    const filler = Array.from({ length: MAX_FAVORITES }, () => newId());
    await alice.tx(workspaceId, filler.map((pageId, index) => page(pageId, `Favori ${index}`)));
    await server.db.insert(favoritesTable).values(filler.map((pageId) => ({ userId: bob.userId, pageId, workspaceId })));
    const refused = await favorite(bob, id);
    expect(refused.status).toBe(409);
    // One already there may still be added again.
    expect((await favorite(bob, filler[0]!)).status).toBe(200);
    await server.db.delete(favoritesTable).where(eq(favoritesTable.userId, bob.userId));
  });

  it("lists the pages visited last, and keeps only the latest visits", async () => {
    const [first, second] = [newId(), newId()];
    await alice.tx(workspaceId, [page(first, "Planning"), page(second, "Stock")]);
    await visit(bob, first);
    await visit(bob, second);
    await visit(bob, first);
    const recent = (await navigation(bob)).data.recent;
    expect(ids(recent).slice(0, 2)).toEqual([first, second]);
    expect(Date.parse(recent[0]!.visitedAt)).toBeGreaterThanOrEqual(Date.parse(recent[1]!.visitedAt));
    expect((await navigation(alice)).data.recent.map((item) => item.id)).not.toContain(first);

    const many = Array.from({ length: 60 }, () => newId());
    await alice.tx(workspaceId, many.map((pageId, index) => page(pageId, `Visite ${index}`)));
    for (const pageId of many) await visit(bob, pageId);
    const kept = await server.db.select().from(pageVisits).where(eq(pageVisits.userId, bob.userId));
    expect(kept).toHaveLength(50);
    expect(kept.map((row) => row.pageId)).not.toContain(first);
    const shown = (await navigation(bob)).data.recent;
    expect(ids(shown)).toEqual(many.slice(-20).reverse());
  });

  it("lists the pages that link to a page, once their body is stored", { timeout: 15_000 }, async () => {
    const [target, linking, mentioning, secret] = [newId(), newId(), newId(), newId()];
    await alice.tx(workspaceId, [page(target, "Fournisseurs"), page(linking, "Achats"), page(mentioning, "Réunion"), page(secret, "RH")]);
    const write = async (pageId: string, node: () => Y.XmlElement) => {
      const editor = alice.collab(pageId);
      await editor.synced;
      editor.document.getXmlFragment("default").insert(0, [node()]);
      return editor;
    };
    const editors = [
      await write(linking, () => {
        const block = new Y.XmlElement("pageLink");
        block.setAttribute("pageId", target);
        return block;
      }),
      await write(mentioning, () => {
        const paragraph = new Y.XmlElement("paragraph");
        const mention = new Y.XmlElement("mention");
        mention.setAttribute("kind", "page");
        mention.setAttribute("ref", target);
        paragraph.insert(0, [new Y.XmlText("avec "), mention]);
        return paragraph;
      }),
      await write(secret, () => {
        const paragraph = new Y.XmlElement("paragraph");
        const text = new Y.XmlText();
        text.insert(0, "lien", { link: { href: `/p/${target}` } });
        paragraph.insert(0, [text]);
        return paragraph;
      }),
    ];
    const found = await until(() => backlinks(bob, target), (result) => result.data.pages.length === 3);
    expect(ids(found.data.pages).sort()).toEqual([linking, mentioning, secret].sort());

    hidden.add(secret);
    expect(ids((await backlinks(bob, target)).data.pages).sort()).toEqual([linking, mentioning].sort());
    hidden.delete(secret);
    await alice.tx(workspaceId, [{ type: "page.trash", id: mentioning }]);
    expect(ids((await backlinks(bob, target)).data.pages).sort()).toEqual([linking, secret].sort());

    // A link taken out of a body is forgotten at the next save.
    editors[0]!.document.getXmlFragment("default").delete(0, 1);
    await until(() => backlinks(bob, target), (result) => result.data.pages.length === 1);
    for (const editor of editors) editor.close();

    expect((await backlinks(mallory, target)).status).toBe(404);
  });

  it("reads the links of bodies stored before links were kept", async () => {
    const [target, linking] = [newId(), newId()];
    await alice.tx(workspaceId, [page(target, "Cible"), page(linking, "Source")]);
    const document = new Y.Doc();
    const block = new Y.XmlElement("pageLink");
    block.setAttribute("pageId", target);
    document.getXmlFragment("default").insert(0, [block]);
    const state = Buffer.from(Y.encodeStateAsUpdate(document));
    await server.db
      .insert(pageDocs)
      .values({ pageId: linking, state, text: "" })
      .onConflictDoUpdate({ target: pageDocs.pageId, set: { state, text: "", links: null } });
    expect((await backlinks(bob, target)).data.pages).toEqual([]);
    expect(await indexLinks(server.db, new AbortController().signal)).toBeGreaterThanOrEqual(1);
    expect(ids((await backlinks(bob, target)).data.pages)).toEqual([linking]);
    const [row] = await server.db.select({ links: pageDocs.links }).from(pageDocs).where(eq(pageDocs.pageId, linking));
    expect(row!.links).toEqual([target]);
  });
});

describe("page templates", () => {
  const list = (client: Client) => client.request<{ templates: PageSummary[] }>("GET", `/api/workspaces/${workspaceId}/templates`);
  const offer = (client: Client, pageId: string, method = "PUT") => client.request(method, `/api/workspaces/${workspaceId}/templates/${pageId}`);
  const use = (client: Client, body: unknown) => client.request<{ pageId: string }>("POST", `/api/workspaces/${workspaceId}/templates/use`, body);
  const pagesOf = async (client: Client) => (await client.request<WorkspaceSnapshot>("GET", `/api/workspaces/${workspaceId}/snapshot`)).data.pages;

  it("offers a page of the workspace as a template, to those who may read it", async () => {
    const [model, inside] = [newId(), newId()];
    await alice.tx(workspaceId, [page(model, "Devis type"), page(inside, "Conditions", model)]);
    // Locked to keep it as it is, in its own font.
    await alice.tx(workspaceId, [{ type: "page.update", id: model, patch: { format: { locked: true, font: "serif" } } }]);
    expect((await offer(alice, model)).status).toBe(200);
    expect((await offer(alice, model)).status).toBe(200);
    expect((await list(bob)).data.templates.map((item) => item.title)).toContain("Devis type");
    hidden.add(model);
    expect((await list(bob)).data.templates.map((item) => item.id)).not.toContain(model);
    hidden.delete(model);
    expect((await list(mallory)).status).toBe(404);
    expect((await offer(mallory, model)).status).toBe(404);
    expect((await offer(alice, newId())).status).toBe(404);

    // A copy at the end of the top level, under its own title, with what the template contains.
    const used = await use(bob, { pageId: model });
    expect(used.status).toBe(201);
    const after = await pagesOf(bob);
    const created = after.find((item) => item.id === used.data.pageId)!;
    expect(created).toMatchObject({ title: "Devis type", parentId: null, access: null });
    // What is made from it keeps its look, and is open to writing.
    expect(created.format).toEqual({ font: "serif" });
    expect(after.find((item) => item.id === model)!.format).toEqual({ locked: true, font: "serif" });
    expect(after.filter((item) => item.parentId === created.id).map((item) => item.title)).toEqual(["Conditions"]);
    const topLevel = after.filter((item) => item.parentId === null && !item.deletedAt).sort((a, b) => (a.position < b.position ? -1 : 1));
    expect(topLevel.at(-1)!.id).toBe(created.id);
    // The copy is a page of its own, not a template.
    expect((await list(bob)).data.templates.map((item) => item.id)).not.toContain(created.id);

    expect((await use(bob, { pageId: inside })).status).toBe(404);
    expect((await offer(alice, model, "DELETE")).status).toBe(200);
    expect((await list(bob)).data.templates.map((item) => item.id)).not.toContain(model);
    expect((await use(bob, { pageId: model })).status).toBe(404);
  });

  it("leaves out templates in the trash and refuses rows", async () => {
    const model = newId();
    await alice.tx(workspaceId, [page(model, "Procédure")]);
    await offer(alice, model);
    await alice.tx(workspaceId, [{ type: "page.trash", id: model }]);
    expect((await list(alice)).data.templates.map((item) => item.id)).not.toContain(model);
    await alice.tx(workspaceId, [{ type: "page.restore", id: model }]);
    expect((await list(alice)).data.templates.map((item) => item.id)).toContain(model);

    const database = createDatabaseOps({ parentId: null, position: positionBetween(null, null), titlePropertyName: "Nom", viewName: "Table" });
    const row = newId();
    await alice.tx(workspaceId, [...database.ops, { type: "page.create", id: row, parentId: database.databaseId, kind: "page", title: "Ligne", position: positionBetween(null, null) }]);
    expect((await offer(alice, row)).status).toBe(400);
  });

  it("keeps what not every member may read private to whoever uses it", async () => {
    const [hr, model, inside] = [newId(), newId(), newId()];
    await alice.tx(workspaceId, [
      page(hr, "RH"),
      { type: "page.setAccess", id: hr, access: { restricted: true, grants: { [alice.userId]: "full", [bob.userId]: "read" } } },
      page(model, "Entretien annuel", hr),
      page(inside, "Grille de salaires", model),
    ]);
    expect((await offer(alice, model)).status).toBe(200);
    const used = await use(bob, { pageId: model });
    expect(used.status).toBe(201);
    const created = (await pagesOf(bob)).find((item) => item.id === used.data.pageId)!;
    // Only its maker reads it; what is inside inherits that.
    expect(created).toMatchObject({ parentId: null, access: { restricted: true, grants: { [bob.userId]: "full" } } });
    expect(Object.keys(created.access!.grants)).toEqual([bob.userId]);
    await offer(alice, model, "DELETE");
  });

  it("makes a page described in full, with its body and a database", { timeout: 15_000 }, async () => {
    const used = await use(bob, {
      page: {
        title: "Suivi clients",
        icon: "🤝",
        markdown: "## Comment s'en servir\n\nUne ligne par **client**.",
        database: {
          title: "Clients",
          titleName: "Nom",
          viewName: "Tous",
          properties: [
            { name: "Étape", type: "status", options: [{ name: "Prospect", color: "gray", group: "todo" }, { name: "Client", color: "green", group: "done" }] },
            { name: "E-mail", type: "email" },
          ],
        },
      },
    });
    expect(used.status).toBe(201);
    const after = await pagesOf(bob);
    expect(after.find((item) => item.id === used.data.pageId)).toMatchObject({ title: "Suivi clients", icon: "🤝", parentId: null });
    const database = after.find((item) => item.parentId === used.data.pageId)!;
    expect(database).toMatchObject({ kind: "database", title: "Clients" });
    const schema = await bob.request<{ properties: { name: string; type: string; config: { options?: { name: string }[] } }[] }>("GET", `/api/databases/${database.id}/snapshot`);
    const names = schema.data.properties.map((property) => property.name);
    expect(names).toEqual(expect.arrayContaining(["Nom", "Étape", "E-mail"]));
    expect(schema.data.properties.find((property) => property.name === "Étape")!.config.options!.map((option) => option.name)).toEqual(["Prospect", "Client"]);
    const [stored] = await server.db.select({ text: pageDocs.text }).from(pageDocs).where(eq(pageDocs.pageId, used.data.pageId));
    expect(stored!.text).toBe("Comment s'en servir\nUne ligne par client.");

    expect((await use(bob, { page: { title: "x", icon: null, markdown: "", database: { title: "", titleName: "Nom", viewName: "T", properties: [{ name: "a", type: "formula" }] } } })).status).toBe(400);
    expect((await use(mallory, { page: { title: "x", icon: null, markdown: "" } })).status).toBe(404);
  });
});

describe("reminders", () => {
  const inbox = async (client: Client) =>
    (await client.request<{ notifications: Notification[] }>("GET", `/api/workspaces/${workspaceId}/notifications`)).data.notifications.filter((item) => item.kind === "reminder");
  const sweep = (now: Date) => sendDueReminders({ db: server.db, hub: { emit: () => {} } as never }, now.getTime());
  const stored = (pageId: string) => server.db.select().from(remindersTable).where(eq(remindersTable.pageId, pageId));
  const paris = "Europe/Paris";

  it("reminds whoever set it, once, when the date of a row comes", { timeout: 15_000 }, async () => {
    const created = createDatabaseOps({ parentId: null, position: positionBetween(null, null), title: "Relances", titlePropertyName: "Nom", viewName: "Table" });
    const due = newId();
    const row = newId();
    const made = await alice.tx(workspaceId, [
      ...created.ops,
      { type: "property.create", id: due, databaseId: created.databaseId, name: "Prochaine relance", propertyType: "date", position: positionBetween("a5", null) },
      { type: "page.create", id: row, parentId: created.databaseId, kind: "page", title: "Boulangerie Martin", position: positionBetween(null, null) },
    ]);
    expect(made.data).toMatchObject({ seq: expect.any(Number) });
    // The day after tomorrow, reminded the day before at 9:00 in Paris; the operation names someone else, in vain.
    const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const set = await bob.tx(workspaceId, [{ type: "page.setProps", id: row, props: { [due]: { start: day, reminder: { before: 1440, timeZone: paris, by: alice.userId } } } }]);
    expect(set).toMatchObject({ status: 200 });
    const [reminder] = await stored(row);
    expect(reminder).toMatchObject({ key: `prop:${due}`, userId: bob.userId, timeZone: paris, sentAt: null });
    const at = reminder!.remindAt;
    expect(at.toISOString()).toBe(reminderAt({ start: day }, { before: 1440, timeZone: paris })!.toISOString());

    expect(await sweep(new Date(at.getTime() - 1000))).toBe(0);
    expect(await sweep(new Date(at.getTime() + 1000))).toBe(1);
    expect(await sweep(new Date(at.getTime() + 60_000))).toBe(0);
    const [notification] = await inbox(bob);
    expect(notification).toMatchObject({ pageId: row, actorId: bob.userId });
    expect(notification!.excerpt).toMatch(/^Prochaine relance : .+ \d{4}$/);
    expect(await inbox(alice)).toEqual([]);

    // Moved later, it is due again; set in the past, it is never sent.
    const later = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
    await bob.tx(workspaceId, [{ type: "page.setProps", id: row, props: { [due]: { start: later, reminder: { before: 0, timeZone: paris } } } }]);
    expect((await stored(row))[0]!.sentAt).toBeNull();
    await bob.tx(workspaceId, [{ type: "page.setProps", id: row, props: { [due]: { start: "2020-01-01", reminder: { before: 0, timeZone: paris } } } }]);
    expect((await stored(row))[0]!.sentAt).not.toBeNull();
    // Without its reminder, or in the trash, the row reminds nobody.
    await bob.tx(workspaceId, [{ type: "page.setProps", id: row, props: { [due]: { start: later, reminder: { before: 0, timeZone: paris } } } }]);
    await bob.tx(workspaceId, [{ type: "page.trash", id: row }]);
    expect(await sweep(new Date(Date.now() + 10 * 86_400_000))).toBe(0);
    await bob.tx(workspaceId, [{ type: "page.restore", id: row }]);
    await bob.tx(workspaceId, [{ type: "page.setProps", id: row, props: { [due]: { start: later } } }]);
    expect(await stored(row)).toEqual([]);
  });

  it("reminds of a day mentioned in a body only the person who wrote it", { timeout: 15_000 }, async () => {
    const meeting = newId();
    await alice.tx(workspaceId, [page(meeting, "Réunion fournisseurs")]);
    const editor = alice.collab(meeting);
    await editor.synced;
    const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const mention = (by: string) => {
      const node = new Y.XmlElement("mention");
      node.setAttribute("kind", "date");
      node.setAttribute("ref", day);
      node.setAttribute("remind", 0 as never);
      node.setAttribute("remindZone", paris);
      node.setAttribute("remindBy", by);
      return node;
    };
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText("Livraison le "), mention(alice.userId), new Y.XmlText(", rappel pour "), mention(bob.userId)]);
    editor.document.getXmlFragment("default").insert(0, [paragraph]);
    const found = await until(() => stored(meeting), (rows) => rows.length > 0);
    // Bob wrote nothing here: no reminder is set for him by someone else.
    expect(found.map((row) => row.userId)).toEqual([alice.userId]);
    expect(await sweep(new Date(found[0]!.remindAt.getTime() + 1000))).toBe(1);
    expect((await inbox(alice)).find((item) => item.pageId === meeting)!.excerpt).toMatch(/\d{4}$/);

    // A copy made by Bob reminds Bob, at once, of the day its body mentions.
    const copied = await bob.request<{ pageId: string }>("POST", `/api/pages/${meeting}/duplicate`);
    expect(copied.status).toBe(200);
    expect((await stored(copied.data.pageId)).map((row) => row.userId)).toEqual([bob.userId]);

    // Taken out of the text, it is forgotten at the next save.
    paragraph.delete(1, 1);
    await until(() => stored(meeting), (rows) => rows.length === 0);
    editor.close();
  });
});

describe("workspaces", () => {
  type Me = { workspaces: { id: string; name: string; role: string }[] };
  const names = async (client: Client) => (await client.request<Me>("GET", "/api/me")).data.workspaces.map((item) => item.name).sort();

  it("lets members open more workspaces, rename them, and their owners delete them", async () => {
    // Someone with an account who belongs to no workspace may not fill the instance with them.
    expect(await mallory.request("POST", "/api/workspaces", { name: "Le mien" })).toMatchObject({ status: 403 });
    expect(await bob.request("POST", "/api/workspaces", { name: "   " })).toMatchObject({ status: 400 });

    const created = await bob.request<{ workspace: { id: string; role: string } }>("POST", "/api/workspaces", { name: "Chantier Dupont" });
    expect(created).toMatchObject({ status: 201, data: { workspace: { role: "owner" } } });
    const other = created.data.workspace.id;
    expect(await names(bob)).toEqual(["Atelier", "Chantier Dupont"]);
    // It starts with a page, and nothing of it is anyone else's.
    const snapshot = await bob.request<WorkspaceSnapshot>("GET", `/api/workspaces/${other}/snapshot`);
    expect(snapshot.data.pages.map((page) => page.title)).toEqual(["Bienvenue"]);
    expect(await alice.request("GET", `/api/workspaces/${other}/snapshot`)).toMatchObject({ status: 404 });
    expect(await alice.request("PATCH", `/api/workspaces/${other}`, { name: "À moi" })).toMatchObject({ status: 404 });

    expect(await bob.request("PATCH", `/api/workspaces/${other}`, { name: "Chantier Martin" })).toMatchObject({ status: 200 });
    // Alice joins it too, on top of her own.
    const invite = await bob.request<{ token: string }>("POST", `/api/workspaces/${other}/invites`);
    expect(await alice.request("POST", `/api/invites/${invite.data.token}/accept`)).toMatchObject({ status: 200, data: { workspaceId: other } });
    expect(await names(alice)).toEqual(["Atelier", "Chantier Martin"]);
    // Members neither rename nor delete it.
    expect(await alice.request("PATCH", `/api/workspaces/${other}`, { name: "À moi" })).toMatchObject({ status: 403 });
    expect(await alice.request("DELETE", `/api/workspaces/${other}`, { name: "Chantier Martin" })).toMatchObject({ status: 403 });

    // Its owner confirms with its name.
    expect(await bob.request("DELETE", `/api/workspaces/${other}`, { name: "Chantier" })).toMatchObject({ status: 400 });
    expect(await bob.request("DELETE", `/api/workspaces/${other}`, { name: "Chantier Martin" })).toMatchObject({ status: 200 });
    expect(await names(alice)).toEqual(["Atelier"]);
    expect(await names(bob)).toEqual(["Atelier"]);
    expect(await bob.request("GET", `/api/workspaces/${other}/snapshot`)).toMatchObject({ status: 404 });
    // The first workspace is untouched.
    expect(await alice.request("GET", `/api/workspaces/${workspaceId}/snapshot`)).toMatchObject({ status: 200 });
    // And stays: without a workspace, the instance would be open to anyone to set up again.
    expect(await alice.request("DELETE", `/api/workspaces/${workspaceId}`, { name: "Atelier" })).toMatchObject({ status: 409 });
  });
});

describe("teamspaces", () => {
  const seen = async (client: Client) => (await client.request<WorkspaceSnapshot>("GET", `/api/workspaces/${workspaceId}/snapshot`)).data.pages.map((page) => page.id);

  it("shows a closed teamspace and what is in it to its members only, who may leave it", async () => {
    const team = newId();
    const inside = newId();
    const made = await alice.tx(workspaceId, [
      { type: "page.create", id: team, parentId: null, kind: "page", teamspace: true, title: "Compta", position: positionBetween("a5", null) },
      { type: "page.setAccess", id: team, access: { restricted: true, grants: { [alice.userId]: "full" } } },
      { type: "page.create", id: inside, parentId: team, kind: "page", title: "Bilan 2026", position: positionBetween(null, null) },
    ]);
    expect(made).toMatchObject({ status: 200 });
    const snapshot = await alice.request<WorkspaceSnapshot>("GET", `/api/workspaces/${workspaceId}/snapshot`);
    expect(snapshot.data.pages.find((page) => page.id === team)).toMatchObject({ teamspace: true });
    expect(await seen(bob)).not.toContain(team);
    expect(await seen(bob)).not.toContain(inside);
    expect(await bob.tx(workspaceId, [page(newId(), "Intrus", team)])).toMatchObject({ status: 404 });

    // Named in it, Bob is a member: he sees it and works in it.
    expect(await alice.tx(workspaceId, [{ type: "page.setAccess", id: team, access: { restricted: true, grants: { [alice.userId]: "full", [bob.userId]: "full" } } }])).toMatchObject({ status: 200 });
    expect(await seen(bob)).toEqual(expect.arrayContaining([team, inside]));
    expect(await bob.tx(workspaceId, [page(newId(), "Notes de frais", team)])).toMatchObject({ status: 200 });

    // A teamspace stays at the top level, and has no public link.
    expect(await alice.tx(workspaceId, [{ type: "page.move", id: team, parentId: welcomeId, position: positionBetween(null, null) }])).toMatchObject({ status: 400 });
    expect(
      await alice.tx(workspaceId, [{ type: "page.create", id: newId(), parentId: welcomeId, kind: "page", teamspace: true, title: "Caché", position: positionBetween(null, null) }]),
    ).toMatchObject({ status: 400 });
    expect(
      await alice.tx(workspaceId, [
        { type: "page.setAccess", id: team, access: { restricted: true, grants: { [alice.userId]: "full", [bob.userId]: "full" }, publicToken: "a".repeat(43) } },
      ]),
    ).toMatchObject({ status: 400 });

    // Leaving is taking one's own name out, even of a closed teamspace, where it means no longer seeing it.
    expect(await bob.tx(workspaceId, [{ type: "page.setAccess", id: team, access: { restricted: true, grants: { [alice.userId]: "full" } } }])).toMatchObject({ status: 200 });
    expect(await seen(bob)).not.toContain(team);
  });

  it("leaves removing or moving a teamspace to those who decide who is in it", async () => {
    const team = newId();
    // Open, where members write but do not decide.
    expect(
      await alice.tx(workspaceId, [
        { type: "page.create", id: team, parentId: null, kind: "page", teamspace: true, title: "Ventes", position: positionBetween("a5", null) },
        { type: "page.setAccess", id: team, access: { restricted: false, members: "write", grants: { [alice.userId]: "full" } } },
      ]),
    ).toMatchObject({ status: 200 });
    expect(await seen(bob)).toContain(team);
    expect(await bob.tx(workspaceId, [page(newId(), "Prospects", team)])).toMatchObject({ status: 200 });
    expect(await bob.tx(workspaceId, [{ type: "page.trash", id: team }])).toMatchObject({ status: 403 });
    expect(await bob.tx(workspaceId, [{ type: "page.move", id: team, parentId: null, position: positionBetween(null, "a0") }])).toMatchObject({ status: 403 });
    // Nor does he add himself.
    expect(
      await bob.tx(workspaceId, [{ type: "page.setAccess", id: team, access: { restricted: false, members: "write", grants: { [alice.userId]: "full", [bob.userId]: "full" } } }]),
    ).toMatchObject({ status: 403 });
    expect(await alice.tx(workspaceId, [{ type: "page.trash", id: team }])).toMatchObject({ status: 200 });
  });

  it("lets any member join an open teamspace and leave it, whatever they may do in it, and nothing more", async () => {
    const team = newId();
    // As the interface makes it: members read it, and write in it once they join.
    const access = { restricted: false, members: "read" as const, grants: { [alice.userId]: "full" as const } };
    await alice.tx(workspaceId, [
      { type: "page.create", id: team, parentId: null, kind: "page", teamspace: true, title: "Atelier bois", position: positionBetween("a5", null) },
      { type: "page.setAccess", id: team, access },
    ]);
    expect(await bob.tx(workspaceId, [page(newId(), "Avant", team)])).toMatchObject({ status: 403 });
    // Joining is at the level joining gives: no more.
    expect(await bob.tx(workspaceId, [{ type: "page.setAccess", id: team, access: { ...access, grants: { ...access.grants, [bob.userId]: "full" } } }])).toMatchObject({ status: 403 });
    expect(await bob.tx(workspaceId, [{ type: "page.setAccess", id: team, access: { ...access, grants: { ...access.grants, [bob.userId]: "write" } } }])).toMatchObject({ status: 200 });
    expect(await bob.tx(workspaceId, [page(newId(), "Après", team)])).toMatchObject({ status: 200 });
    // A member does not decide for the others, nor remove the teamspace.
    expect(await bob.tx(workspaceId, [{ type: "page.setAccess", id: team, access: { ...access, grants: { [bob.userId]: "write" } } }])).toMatchObject({ status: 403 });
    expect(await bob.tx(workspaceId, [{ type: "page.trash", id: team }])).toMatchObject({ status: 403 });
    // Named with less than writing, he still leaves.
    await alice.tx(workspaceId, [{ type: "page.setAccess", id: team, access: { ...access, grants: { ...access.grants, [bob.userId]: "read" } } }]);
    expect(await bob.tx(workspaceId, [{ type: "page.setAccess", id: team, access }])).toMatchObject({ status: 200 });
    // Kept out on purpose, nobody leaves the exclusion to get in.
    await alice.tx(workspaceId, [{ type: "page.setAccess", id: team, access: { ...access, grants: { ...access.grants, [bob.userId]: "none" } } }]);
    expect(await bob.tx(workspaceId, [{ type: "page.setAccess", id: team, access }])).toMatchObject({ status: 404 });
    // Nor does anyone join a closed teamspace.
    const closed = { restricted: true, grants: { [alice.userId]: "full" as const } };
    await alice.tx(workspaceId, [{ type: "page.setAccess", id: team, access: closed }]);
    expect(await bob.tx(workspaceId, [{ type: "page.setAccess", id: team, access: { ...closed, grants: { ...closed.grants, [bob.userId]: "full" } } }])).toMatchObject({ status: 404 });
    await alice.tx(workspaceId, [{ type: "page.trash", id: team }]);
  });
});

describe("forms", () => {
  it("lets anyone with the link answer a form, each answer a row added in the publisher's name", async () => {
    const created = createDatabaseOps({ parentId: null, position: positionBetween("a6", null), title: "Demandes de devis", titlePropertyName: "Nom", viewName: "Table" });
    const kind = newId();
    const budget = newId();
    const notes = newId();
    const [kitchen, bathroom] = [newId(), newId()];
    const form = newId();
    const titleId = (created.ops.find((op) => op.type === "property.create") as { id: string }).id;
    expect(
      await alice.tx(workspaceId, [
        ...created.ops,
        {
          type: "property.create",
          id: kind,
          databaseId: created.databaseId,
          name: "Travaux",
          propertyType: "select",
          config: { options: [{ id: kitchen, name: "Cuisine", color: "blue" }, { id: bathroom, name: "Salle de bain", color: "green" }] },
          position: "a1",
        },
        { type: "property.create", id: budget, databaseId: created.databaseId, name: "Budget", propertyType: "number", position: "a2" },
        { type: "property.create", id: notes, databaseId: created.databaseId, name: "Notes internes", propertyType: "text", position: "a3" },
        {
          type: "view.create",
          id: form,
          databaseId: created.databaseId,
          name: "Formulaire",
          viewType: "form",
          position: "a5",
          config: {
            properties: [
              { id: titleId, visible: true },
              { id: kind, visible: true },
              { id: budget, visible: true },
              { id: notes, visible: false },
            ],
            formRequired: [kind],
            formTitle: "Votre projet",
            formToken: "f".repeat(43),
            // Claimed by the operation, overwritten by the reducer.
            formBy: bob.userId,
          },
        },
      ]),
    ).toMatchObject({ status: 200 });

    const visitor = (method: string, body?: unknown) =>
      fetch(`${base}/api/forms/${"f".repeat(43)}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (response) => ({
        status: response.status,
        data: (await response.json()) as { title?: string; questions?: { id: string; name: string; required: boolean }[] },
      }));
    const read = await visitor("GET");
    expect(read).toMatchObject({ status: 200, data: { title: "Votre projet" } });
    // What the form does not ask stays out of sight.
    expect(read.data.questions!.map((question) => [question.name, question.required])).toEqual([
      ["Nom", false],
      ["Travaux", true],
      ["Budget", false],
    ]);

    expect(await visitor("POST", { answers: { [titleId]: "Mme Leroy" } })).toMatchObject({ status: 400 });
    expect(await visitor("POST", { answers: { [titleId]: "Mme Leroy", [kind]: "pas une option" } })).toMatchObject({ status: 400 });
    expect(await visitor("POST", { answers: { [titleId]: "Mme Leroy", [kind]: bathroom, [budget]: 8500, [notes]: "client prioritaire" } })).toMatchObject({ status: 201 });

    const rows = await alice.request<{ rows: { title: string; createdBy: string; props: Record<string, unknown> }[] }>("GET", `/api/databases/${created.databaseId}/snapshot`);
    expect(rows).toMatchObject({ status: 200 });
    const answer = rows.data.rows.find((row) => row.title === "Mme Leroy")!;
    expect(answer.createdBy).toBe(alice.userId);
    expect(answer.props).toMatchObject({ [kind]: bathroom, [budget]: 8500 });
    expect(answer.props[notes]).toBeUndefined();

    // Someone who may only write in the database cannot open it to everyone.
    expect(await alice.tx(workspaceId, [{ type: "page.setAccess", id: created.databaseId, access: { restricted: false, members: "write", grants: {} } }])).toMatchObject({ status: 200 });
    expect(await bob.tx(workspaceId, [{ type: "view.update", id: form, patch: { config: { formToken: "g".repeat(43) } } }])).toMatchObject({ status: 403 });
    expect(await bob.tx(workspaceId, [{ type: "view.update", id: form, patch: { config: { formTitle: "Votre chantier" } } }])).toMatchObject({ status: 200 });
    expect(await visitor("GET")).toMatchObject({ status: 200, data: { title: "Votre chantier" } });

    // Closed, the link answers as if it had never existed.
    expect(await alice.tx(workspaceId, [{ type: "view.update", id: form, patch: { config: { formToken: null } } }])).toMatchObject({ status: 200 });
    expect(await visitor("GET")).toMatchObject({ status: 404 });
    expect(await visitor("POST", { answers: { [titleId]: "Encore" } })).toMatchObject({ status: 404 });
    expect(await fetch(`${base}/api/forms/court`).then((response) => response.status)).toBe(404);
  });

  it("keeps its link to itself, takes answers within bounds, and counts answers sent together", async () => {
    const created = createDatabaseOps({ parentId: null, position: positionBetween("a6", null), title: "Inscriptions", titlePropertyName: "Nom", viewName: "Table" });
    const titleId = (created.ops.find((op) => op.type === "property.create") as { id: string }).id;
    const [when, form, copycat, rule] = [newId(), newId(), newId(), newId()];
    const token = "h".repeat(43);
    expect(
      await alice.tx(workspaceId, [
        ...created.ops,
        { type: "property.create", id: when, databaseId: created.databaseId, name: "Date souhaitée", propertyType: "date", position: "a1" },
        {
          type: "view.create",
          id: form,
          databaseId: created.databaseId,
          name: "Formulaire",
          viewType: "form",
          position: "a5",
          config: { properties: [{ id: titleId, visible: true }, { id: when, visible: true }], formToken: token },
          },
        {
          type: "page.update",
          id: created.databaseId,
          patch: { automations: { [rule]: { id: rule, name: "Nouvelle inscription", trigger: { type: "row_added" }, actions: [{ type: "notify", people: [alice.userId], propertyIds: [], message: "" }] } } },
        },
      ]),
    ).toMatchObject({ status: 200 });
    // Somebody who knows the link cannot give it to a form of their own to receive its answers.
    const other = createDatabaseOps({ parentId: null, position: positionBetween("a6", null), title: "Piège", titlePropertyName: "Nom", viewName: "Table" });
    expect(
      await bob.tx(workspaceId, [...other.ops, { type: "view.create", id: copycat, databaseId: other.databaseId, name: "F", viewType: "form", position: "a5", config: { formToken: token } }]),
    ).toMatchObject({ status: 409 });

    const answer = (answers: Record<string, unknown>) =>
      fetch(`${base}/api/forms/${token}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers }) }).then((response) => response.status);
    const inboxOf = async () =>
      (await alice.request<{ notifications: Notification[] }>("GET", `/api/workspaces/${workspaceId}/notifications`)).data.notifications.filter((item) => item.kind === "automation");
    const heard = (await inboxOf()).length;
    // A date as long as the body allows is refused; a reminder slipped into an answer is dropped.
    expect(await answer({ [titleId]: "Long", [when]: { start: `Jan 1 2027 (${"x".repeat(100_000)})` } })).toBe(400);
    expect(await answer({ [titleId]: "Rappel", [when]: { start: "2027-01-10T09:00:00.000Z", includeTime: true, reminder: { before: 0, timeZone: "UTC" } } })).toBe(201);
    const rows = await alice.request<{ rows: { title: string; props: Record<string, unknown> }[] }>("GET", `/api/databases/${created.databaseId}/snapshot`);
    expect(rows.data.rows.find((row) => row.title === "Rappel")!.props[when]).toEqual({ start: "2027-01-10T09:00:00.000Z", includeTime: true });
    // The publisher hears of the answer from the automation, though it is added in their name.
    for (let attempt = 0; attempt < 50 && (await inboxOf()).length === heard; attempt++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await inboxOf()).toHaveLength(heard + 1);

    // A form stays open as long as whoever published it could open it: with less than full access, it closes.
    const own = createDatabaseOps({ parentId: null, position: positionBetween("a6", null), title: "Sondage", titlePropertyName: "Nom", viewName: "Table" });
    const poll = "p".repeat(43);
    expect(
      await bob.tx(workspaceId, [...own.ops, { type: "view.create", id: newId(), databaseId: own.databaseId, name: "F", viewType: "form", position: "a5", config: { formToken: poll } }]),
    ).toMatchObject({ status: 200 });
    expect((await fetch(`${base}/api/forms/${poll}`)).status).toBe(200);
    await alice.tx(workspaceId, [{ type: "page.setAccess", id: own.databaseId, access: { restricted: true, grants: { [alice.userId]: "full", [bob.userId]: "write" } } }]);
    expect((await fetch(`${base}/api/forms/${poll}`)).status).toBe(404);

    // Answers sent all at once are counted all at once.
    const statuses = await Promise.all(Array.from({ length: 12 }, (_, index) => answer({ [titleId]: `Lot ${index}` })));
    expect(statuses.filter((status) => status === 429).length).toBeGreaterThanOrEqual(2);
    const stored = await alice.request<{ rows: { title: string }[] }>("GET", `/api/databases/${created.databaseId}/snapshot`);
    expect(stored.data.rows.filter((row) => row.title.startsWith("Lot")).length).toBe(statuses.filter((status) => status === 201).length);
  });
});

describe("automations", () => {
  const inbox = async (client: Client) =>
    (await client.request<{ notifications: Notification[] }>("GET", `/api/workspaces/${workspaceId}/notifications`)).data.notifications.filter((item) => item.kind === "automation");

  it("runs with the change that starts it, in its author's name, and tells whom it names", async () => {
    const created = createDatabaseOps({ parentId: null, position: positionBetween("a7", null), title: "Chantiers", titlePropertyName: "Nom", viewName: "Table" });
    const [stage, signed, owner] = [newId(), newId(), newId()];
    const [quoted, won] = [newId(), newId()];
    const row = newId();
    const automation = {
      id: newId(),
      name: "Chantier signé",
      trigger: { type: "property_changed" as const, propertyId: stage, to: won },
      actions: [
        { type: "set" as const, propertyId: signed, value: "@today" },
        { type: "notify" as const, people: [], propertyIds: [owner], message: "À planifier" },
      ],
      timeZone: "Europe/Paris",
    };
    expect(
      await alice.tx(workspaceId, [
        ...created.ops,
        {
          type: "property.create",
          id: stage,
          databaseId: created.databaseId,
          name: "Étape",
          propertyType: "select",
          config: { options: [{ id: quoted, name: "Devis", color: "blue" }, { id: won, name: "Signé", color: "green" }] },
          position: "a1",
        },
        { type: "property.create", id: signed, databaseId: created.databaseId, name: "Signé le", propertyType: "date", position: "a2" },
        { type: "property.create", id: owner, databaseId: created.databaseId, name: "Responsable", propertyType: "person", position: "a3" },
        { type: "page.create", id: row, parentId: created.databaseId, kind: "page", title: "Cuisine Martin", position: "a0", props: { [stage]: quoted, [owner]: [bob.userId] } },
        { type: "page.update", id: created.databaseId, patch: { automations: { [automation.id]: automation } } },
      ]),
    ).toMatchObject({ status: 200 });
    // Only a database has automations, and they are checked like any value.
    expect(await alice.tx(workspaceId, [{ type: "page.update", id: row, patch: { automations: { [automation.id]: automation } } }])).toMatchObject({ status: 400 });
    expect(await alice.tx(workspaceId, [{ type: "page.update", id: created.databaseId, patch: { automations: { [automation.id]: { ...automation, actions: [] } } } }])).toMatchObject({ status: 400 });

    const before = (await inbox(bob)).length;
    const aliceBefore = (await inbox(alice)).length;
    const answer = await alice.tx(workspaceId, [{ type: "page.setProps", id: row, props: { [stage]: won } }]);
    expect(answer).toMatchObject({ status: 200 });
    // The author gets back what the automation wrote with their change.
    const changes = (answer.data as unknown as { changes: { id: string; record: { props?: Record<string, unknown> } }[] }).changes;
    expect(changes.find((change) => change.id === row)!.record.props![signed]).toEqual({ start: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });

    const snapshot = await alice.request<{ rows: { id: string; props: Record<string, unknown> }[]; database: { automations?: unknown[] } }>("GET", `/api/databases/${created.databaseId}/snapshot`);
    expect(snapshot.data.rows.find((item) => item.id === row)!.props[signed]).toBeTruthy();
    // Sent once the change is committed, without holding its answer back.
    for (let attempt = 0; attempt < 50 && (await inbox(bob)).length === before; attempt++) await new Promise((resolve) => setTimeout(resolve, 20));
    const received = await inbox(bob);
    expect(received).toHaveLength(before + 1);
    expect(received[0]).toMatchObject({ pageId: row, actorId: alice.userId, excerpt: "À planifier" });
    // The author of the change is not told what they did.
    expect(await inbox(alice)).toHaveLength(aliceBefore);
    // Switched back and forth, the value does not fill Bob's inbox with the same word again.
    await alice.tx(workspaceId, [{ type: "page.setProps", id: row, props: { [stage]: quoted } }]);
    await alice.tx(workspaceId, [{ type: "page.setProps", id: row, props: { [stage]: won } }]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await inbox(bob)).toHaveLength(before + 1);
  });
});
