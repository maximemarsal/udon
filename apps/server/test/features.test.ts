import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createDatabaseOps,
  newId,
  positionBetween,
  treeChannel,
  type Comment,
  type Notification,
  type Op,
  type PageVersion,
  type SearchHit,
  type ServerMessage,
  type WorkspaceSnapshot,
} from "@app/shared";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { members } from "../src/db/schema";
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

  it("reserves editing and deleting to the author, and lets anyone resolve", async () => {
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
    expect(await about(bob)).toHaveLength(before + 1);
    // An edit that says nothing of mentions removes them.
    expect((await edit("À faire", [])).data.comment.mentions).toEqual([]);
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
});

describe("history", () => {
  const pageId = newId();
  const versions = (client: Client) => client.request<{ versions: PageVersion[] }>("GET", `/api/pages/${pageId}/versions`);

  it("keeps a version of a body being written, with its author, but not one per save", async () => {
    await alice.tx(workspaceId, [page(pageId, "Compte rendu")]);
    const editor = alice.collab(pageId);
    await editor.synced;
    setBody(editor.document, ["Première rédaction"]);
    const first = await until(() => versions(bob), (result) => result.data.versions.length === 1);
    expect(first.data.versions[0]).toMatchObject({ pageId, title: "Compte rendu", authors: [{ id: alice.userId, name: "alice" }] });

    setBody(editor.document, ["Deuxième rédaction", "avec une suite"]);
    // Wait for that save to be searchable: it went through the same hook and added no version.
    await until(
      () => bob.request<{ hits: SearchHit[] }>("GET", `/api/workspaces/${workspaceId}/search?q=suite`),
      (result) => result.data.hits.length === 1,
    );
    expect((await versions(bob)).data.versions).toHaveLength(1);
    editor.close();
  });

  it("previews a version as text", async () => {
    const [version] = (await versions(alice)).data.versions;
    const preview = await bob.request<{ text: string }>("GET", `/api/pages/${pageId}/versions/${version!.id}`);
    expect(preview.data.text).toBe("Première rédaction");
    expect((await bob.request("GET", `/api/pages/${pageId}/versions/${newId()}`)).status).toBe(404);
  });

  it("restores a version in front of the people who have the page open, and keeps what it replaced", async () => {
    const reader = bob.collab(pageId);
    await reader.synced;
    expect(paragraphsOf(reader.document)).toEqual(["Deuxième rédaction", "avec une suite"]);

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
    const undone = await alice.request<{ text: string }>("GET", `/api/pages/${pageId}/versions/${after[0]!.id}`);
    expect(undone.data.text).toBe("Deuxième rédaction\navec une suite");
  });

  it("names everyone who wrote in a version, present or not when it is saved", async () => {
    const sharedId = newId();
    const leftId = newId();
    await alice.tx(workspaceId, [page(sharedId, "À quatre mains"), page(leftId, "Vite fait")]);
    const versionsOf = (id: string) => () => bob.request<{ versions: PageVersion[] }>("GET", `/api/pages/${id}/versions`);

    // Two people write before the page is saved: the version is theirs both.
    const first = alice.collab(sharedId);
    const second = bob.collab(sharedId);
    await Promise.all([first.synced, second.synced]);
    const paragraph = (text: string) => {
      const node = new Y.XmlElement("paragraph");
      node.insert(0, [new Y.XmlText(text)]);
      return node;
    };
    first.document.getXmlFragment("default").insert(0, [paragraph("Alice écrit")]);
    second.document.getXmlFragment("default").insert(0, [paragraph("Bob aussi")]);
    const together = await until(versionsOf(sharedId), (result) => result.data.versions.length === 1);
    expect(together.data.versions[0]!.authors.map((author) => author.name).sort()).toEqual(["alice", "bob"]);
    first.close();
    second.close();

    // Someone writes and leaves at once: the page is saved after they are gone, and still names them.
    const hurried = alice.collab(leftId);
    await hurried.synced;
    hurried.document.getXmlFragment("default").insert(0, [paragraph("Un mot en passant")]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    hurried.close();
    const alone = await until(versionsOf(leftId), (result) => result.data.versions.length === 1);
    expect(alone.data.versions[0]!.authors).toEqual([{ id: alice.userId, name: "alice" }]);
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
