import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createDatabaseOps,
  newId,
  positionBetween,
  positionsAfter,
  treeChannel,
  type Change,
  type DatabaseSnapshot,
  type Op,
  type Page,
  type SearchHit,
  type Property,
  type ServerMessage,
  type WorkspaceSnapshot,
} from "@app/shared";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { startServer } from "../src/server";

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
  }

  async tx(workspaceId: string, ops: Op[]) {
    const result = await this.request<{ seq: number }>("POST", "/api/tx", { workspaceId, txId: newId(), ops });
    expect(result.status).toBe(200);
  }

  duplicate(pageId: string) {
    return this.request<{ pageId: string; changes: Change[]; error?: string }>("POST", `/api/pages/${pageId}/duplicate`);
  }

  async tree(workspaceId: string) {
    return (await this.request<WorkspaceSnapshot>("GET", `/api/workspaces/${workspaceId}/snapshot`)).data.pages;
  }

  async database(databaseId: string) {
    return (await this.request<DatabaseSnapshot>("GET", `/api/databases/${databaseId}/snapshot`)).data;
  }

  /** Opens the data channel and records the changes it carries. */
  async live(workspaceId: string) {
    const ws = new WebSocket(`ws://localhost:${server.port}/api/sync`, { headers: { cookie: this.cookie } });
    const changes: Change[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const subscribed = new Promise<void>((resolve) => {
      ws.on("message", (raw) => {
        const message = JSON.parse(raw.toString()) as ServerMessage;
        if (message.t === "subscribed") resolve();
        if (message.t === "changes") changes.push(...message.changes);
      });
    });
    ws.send(JSON.stringify({ t: "sub", channels: [treeChannel(workspaceId)], since: null }));
    await subscribed;
    return { changes, close: () => ws.close() };
  }

  /** Opens the collaborative body of a page, as the editor does. */
  async collab(pageId: string) {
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
    await new Promise<void>((resolve, reject) => {
      provider.on("synced", () => resolve());
      provider.on("authenticationFailed", () => reject(new Error("authentication failed")));
    });
    /** Resolves once the server has received everything written in `document`. */
    const sent = async () => {
      const deadline = Date.now() + 5_000;
      while (provider.hasUnsyncedChanges) {
        if (Date.now() > deadline) throw new Error("timeout waiting for the server to receive the body");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    return { document, sent, close: () => (provider.destroy(), socket.destroy()) };
  }
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 8_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error("timeout waiting for the server to catch up");
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

const element = (name: string, attributes: Record<string, string>, children: (Y.XmlElement | Y.XmlText)[] = []) => {
  const node = new Y.XmlElement(name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (children.length > 0) node.insert(0, children);
  return node;
};

/** The body as a list of what matters here: per block, its attributes and its runs of text with their marks. */
const describeBody = (document: Y.Doc) =>
  document
    .getXmlFragment("default")
    .toArray()
    .map((node) => {
      const block = node as Y.XmlElement;
      return {
        name: block.nodeName,
        attributes: block.getAttributes(),
        text: block.toArray().flatMap((child) => (child instanceof Y.XmlText ? child.toDelta() : [])),
      };
    });

const alice = new Client("alice");
const bob = new Client("bob");
const mallory = new Client("mallory");
let workspaceId = "";

// A project page holding sub-pages, two related databases, and a relation to a database outside it.
const ids = {
  project: newId(),
  sub: newId(),
  trashed: newId(),
  secret: newId(),
  secretChild: newId(),
  note: newId(),
  number: newId(),
  inner: newId(),
  innerMirror: newId(),
  outer: newId(),
  outerMirror: newId(),
  task1: newId(),
  task2: newId(),
  person1: newId(),
  client1: newId(),
  thread: newId(),
};
const tasks = createDatabaseOps({ parentId: ids.project, position: "a1", title: "Tâches", titlePropertyName: "Nom", viewName: "Table" });
const people = createDatabaseOps({ parentId: ids.project, position: "a2", title: "Équipe", titlePropertyName: "Nom", viewName: "Table" });
const clients = createDatabaseOps({ parentId: null, position: "a5", title: "Clients", titlePropertyName: "Nom", viewName: "Table" });

const page = (id: string, title: string, parentId: string | null, position: string, props?: Record<string, string | string[]>): Op => ({
  type: "page.create",
  id,
  parentId,
  kind: "page",
  title,
  position,
  ...(props ? { props } : {}),
});
const property = (id: string, databaseId: string, name: string, propertyType: Property["type"], config: Property["config"] = {}): Op => ({
  type: "property.create",
  id,
  databaseId,
  name,
  propertyType,
  config,
  position: positionBetween("a0", null),
});

const byTitle = (pages: Page[], title: string) => pages.filter((item) => item.title === title);
const named = (snapshot: DatabaseSnapshot, name: string) => snapshot.properties.find((item) => item.name === name)!;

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
  const invite = await alice.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`);
  await bob.signUp(invite.data.token);
  await bob.request("POST", `/api/invites/${invite.data.token}/accept`);
  await mallory.signUp(invite.data.token);

  await alice.tx(workspaceId, [
    page(ids.project, "Projet", null, "a3"),
    { type: "page.update", id: ids.project, patch: { icon: "📁", cover: "/api/files/cover" } },
    page(ids.sub, "Plan", ids.project, "a0"),
    page(ids.trashed, "Abandonné", ids.project, "a3"),
    { type: "page.trash", id: ids.trashed },
    page(ids.secret, "Budget", ids.project, "a4"),
    page(ids.secretChild, "Détail du budget", ids.secret, "a0"),
    ...tasks.ops,
    ...people.ops,
    ...clients.ops,
    property(ids.note, tasks.databaseId, "Note", "text"),
    property(ids.number, tasks.databaseId, "N°", "unique_id", { prefix: "T" }),
    property(ids.inner, tasks.databaseId, "Responsable", "relation", { databaseId: people.databaseId, pairedId: ids.innerMirror }),
    property(ids.innerMirror, people.databaseId, "Tâches", "relation", { databaseId: tasks.databaseId, reverseOf: ids.inner }),
    property(ids.outer, tasks.databaseId, "Client", "relation", { databaseId: clients.databaseId, pairedId: ids.outerMirror }),
    property(ids.outerMirror, clients.databaseId, "Tâches", "relation", { databaseId: tasks.databaseId, reverseOf: ids.outer }),
    {
      type: "view.update",
      id: tasks.viewId,
      patch: { config: { sorts: [{ propertyId: ids.note, direction: "asc" }], calculations: { [ids.note]: "count_all" }, groupBy: ids.inner } },
    },
    page(ids.person1, "Chloé", people.databaseId, "a0"),
    page(ids.client1, "Menuiserie Durand", clients.databaseId, "a0"),
    page(ids.task1, "Poser le parquet", tasks.databaseId, "a0", { [ids.note]: "Urgent", [ids.inner]: [ids.person1], [ids.outer]: [ids.client1] }),
    page(ids.task2, "Peindre", tasks.databaseId, "a1"),
    // Bob, a plain member, is kept out of the budget.
    { type: "page.setAccess", id: ids.secret, access: { restricted: true, grants: { [alice.userId]: "write" } } },
  ]);
});

afterAll(async () => {
  await server.close();
});

describe("duplicating a page", () => {
  let copyId = "";
  let openBody: Awaited<ReturnType<Client["collab"]>>;

  it("copies the page next to the original, with everything inside it, in front of the others", async () => {
    // The body of the project stays open: the copy must hold what is on screen, saved or not.
    openBody = await alice.collab(ids.project);
    const linked = new Y.XmlText();
    linked.insert(0, "Voir le plan", { link: { href: `/p/${ids.sub}` }, comment: { threadId: ids.thread } });
    openBody.document.getXmlFragment("default").insert(0, [
      element("paragraph", {}, [linked]),
      element("databaseBlock", { databaseId: tasks.databaseId }),
      element("pageLink", { pageId: clients.databaseId }),
    ]);
    // The body of a row is closed again: the copy then comes from what is stored.
    const rowBody = await alice.collab(ids.task1);
    rowBody.document.getXmlFragment("default").insert(0, [element("paragraph", {}, [new Y.XmlText("Deux couches de vernis")])]);
    rowBody.close();
    await until(
      () => alice.request<{ hits: unknown[] }>("GET", `/api/workspaces/${workspaceId}/search?q=vernis`),
      (result) => result.data.hits.length === 1,
    );

    const bobLive = await bob.live(workspaceId);
    const result = await alice.duplicate(ids.project);
    expect(result.status).toBe(200);
    copyId = result.data.pageId;

    const tree = await alice.tree(workspaceId);
    const copy = tree.find((item) => item.id === copyId)!;
    expect(copy).toMatchObject({ title: "Projet (copie)", icon: "📁", cover: "/api/files/cover", parentId: null, access: null, createdBy: alice.userId });
    // Right after the original, before what followed it.
    const roots = tree.filter((item) => item.parentId === null).sort((a, b) => (a.position < b.position ? -1 : 1));
    expect(roots.map((item) => item.title).slice(-3)).toEqual(["Projet", "Projet (copie)", "Clients"]);

    const inside = tree.filter((item) => item.parentId === copyId);
    expect(inside.map((item) => item.title).sort()).toEqual(["Budget", "Plan", "Tâches", "Équipe"]);
    expect(tree.filter((item) => item.title === "Détail du budget")).toHaveLength(2);
    expect(byTitle(tree, "Abandonné")).toHaveLength(1);
    // The author already has what the tree shows; rows come with their database.
    expect(result.data.changes.map((change) => change.id).sort()).toEqual(tree.filter((item) => item.createdAt === copy.createdAt).map((item) => item.id).sort());

    // A page inside keeps its settings: the copy of the budget is as closed as the budget.
    expect(inside.find((item) => item.title === "Budget")!.access).toEqual({ restricted: true, members: null, grants: { [alice.userId]: "write" }, publicToken: null });

    // Bob sees the copy arrive, without the budget he may not read.
    await until(async () => bobLive.changes, (changes) => changes.some((change) => change.id === copyId));
    const received = bobLive.changes.flatMap((change) => (change.op === "upsert" && change.entity === "page" ? [change.record.title] : []));
    expect(received.sort()).toEqual(["Plan", "Projet (copie)", "Tâches", "Équipe"]);
    bobLive.close();
  });

  it("rewires what pointed inside the copy and keeps what pointed outside", async () => {
    const tree = await alice.tree(workspaceId);
    const tasksCopy = await alice.database(tree.find((item) => item.parentId === copyId && item.title === "Tâches")!.id);
    const peopleCopy = await alice.database(tree.find((item) => item.parentId === copyId && item.title === "Équipe")!.id);
    const original = await alice.database(tasks.databaseId);

    expect(tasksCopy.properties.map((item) => item.name).sort()).toEqual(original.properties.map((item) => item.name).sort());
    expect(tasksCopy.properties.every((item) => !original.properties.some((other) => other.id === item.id))).toBe(true);
    const inner = named(tasksCopy, "Responsable");
    const mirror = named(peopleCopy, "Tâches");
    expect(inner.config).toMatchObject({ databaseId: peopleCopy.database.id, pairedId: mirror.id });
    expect(mirror.config).toMatchObject({ databaseId: tasksCopy.database.id, reverseOf: inner.id });
    // The clients stay where they are: the copy points at them, and they gain no new column.
    const outer = named(tasksCopy, "Client");
    expect(outer.config.databaseId).toBe(clients.databaseId);
    expect(outer.config.pairedId).toBeUndefined();
    expect((await alice.database(clients.databaseId)).properties).toHaveLength(2);

    const note = named(tasksCopy, "Note");
    expect(tasksCopy.views).toHaveLength(1);
    expect(tasksCopy.views[0]!.config).toMatchObject({
      sorts: [{ propertyId: note.id, direction: "asc" }],
      calculations: { [note.id]: "count_all" },
      groupBy: inner.id,
    });

    expect(tasksCopy.rows.map((row) => row.title).sort()).toEqual(["Peindre", "Poser le parquet"]);
    const task = tasksCopy.rows.find((row) => row.title === "Poser le parquet")!;
    const person = peopleCopy.rows.find((row) => row.title === "Chloé")!;
    expect(person.id).not.toBe(ids.person1);
    expect(task.props).toEqual({
      [note.id]: "Urgent",
      [inner.id]: [person.id],
      [outer.id]: [ids.client1],
      [named(tasksCopy, "N°").id]: 1,
    });
    // Numbering goes on from where the original was.
    expect(named(tasksCopy, "N°").config).toMatchObject({ prefix: "T", next: 3 });

    const taskBody = await alice.collab(task.id);
    expect(describeBody(taskBody.document)).toEqual([{ name: "paragraph", attributes: {}, text: [{ insert: "Deux couches de vernis" }] }]);
    taskBody.close();
    // The copy is found by its text too.
    const hits = await alice.request<{ hits: unknown[] }>("GET", `/api/workspaces/${workspaceId}/search?q=vernis`);
    expect(hits.data.hits).toHaveLength(2);
  });

  it("keeps the rows a mirror showed when the relation behind it stays outside, rollups included", async () => {
    const countId = newId();
    await alice.tx(workspaceId, [property(countId, clients.databaseId, "Nombre de tâches", "rollup", { relationId: ids.outerMirror, aggregate: "count" })]);

    const result = await alice.duplicate(clients.databaseId);
    expect(result.status).toBe(200);
    const copy = await alice.database(result.data.pageId);
    const mirror = named(copy, "Tâches");
    // A relation of its own now, to the same tasks: nothing outside points at the copied clients.
    expect(mirror.config).toEqual({ databaseId: tasks.databaseId });
    expect(named(copy, "Nombre de tâches").config).toMatchObject({ relationId: mirror.id, aggregate: "count" });
    expect(copy.rows.find((row) => row.title === "Menuiserie Durand")!.props[mirror.id]).toEqual([ids.task1]);

    // The tasks gain no column, and still point at the original clients only.
    expect((await alice.database(tasks.databaseId)).rows.find((row) => row.id === ids.task1)!.props[ids.outer]).toEqual([ids.client1]);
    await alice.tx(workspaceId, [
      { type: "page.trash", id: result.data.pageId },
      { type: "page.delete", id: result.data.pageId },
      { type: "property.delete", id: countId },
    ]);
  });

  it("copies the body as it is on screen, with links following the copies and without the discussions", async () => {
    const tree = await alice.tree(workspaceId);
    const planCopy = tree.find((item) => item.parentId === copyId && item.title === "Plan")!;
    const tasksCopy = tree.find((item) => item.parentId === copyId && item.title === "Tâches")!;
    const body = await alice.collab(copyId);
    expect(describeBody(body.document)).toEqual([
      { name: "paragraph", attributes: {}, text: [{ insert: "Voir le plan", attributes: { link: { href: `/p/${planCopy.id}` } } }] },
      { name: "databaseBlock", attributes: { databaseId: tasksCopy.id }, text: [] },
      { name: "pageLink", attributes: { pageId: clients.databaseId }, text: [] },
    ]);
    body.close();
    // The original is untouched.
    expect(describeBody(openBody.document)[0]!.text).toEqual([
      { insert: "Voir le plan", attributes: { link: { href: `/p/${ids.sub}` }, comment: { threadId: ids.thread } } },
    ]);
    openBody.close();
  });

  it("copies only what the person may read", async () => {
    const result = await bob.duplicate(ids.project);
    expect(result.status).toBe(200);
    const inside = (await alice.tree(workspaceId)).filter((item) => item.parentId === result.data.pageId);
    expect(inside.map((item) => item.title).sort()).toEqual(["Plan", "Tâches", "Équipe"]);
  });

  it("gives a copied row the next number of its database and leaves the rest as it was", async () => {
    const result = await bob.duplicate(ids.task1);
    expect(result.status).toBe(200);
    expect(result.data.changes.map((change) => change.id)).toEqual([result.data.pageId]);
    const snapshot = await alice.database(tasks.databaseId);
    const rows = snapshot.rows.sort((a, b) => (a.position < b.position ? -1 : 1));
    expect(rows.map((row) => row.title)).toEqual(["Poser le parquet", "Poser le parquet (copie)", "Peindre"]);
    expect(rows[1]!.props).toEqual({ [ids.note]: "Urgent", [ids.inner]: [ids.person1], [ids.outer]: [ids.client1], [ids.number]: 3 });
    expect(named(snapshot, "N°").config.next).toBe(4);
    // A row has no views of its own to bring.
    expect(snapshot.views).toHaveLength(1);
  });

  it("needs the right to read the original and to add a page next to it", async () => {
    // Bob may read this page and what is inside, but not write in it.
    const shared = newId();
    const child = newId();
    await alice.tx(workspaceId, [
      page(shared, "Règlement", null, "a9"),
      page(child, "Annexe", shared, "a0"),
      { type: "page.setAccess", id: shared, access: { restricted: true, grants: { [bob.userId]: "read" } } },
    ]);
    expect((await bob.duplicate(child)).status).toBe(403);
    // At the top level a member may: the copy reaches the same people as the original, and he decides about it.
    const own = await bob.duplicate(shared);
    expect(own.status).toBe(200);
    const copy = (await bob.tree(workspaceId)).find((item) => item.id === own.data.pageId)!;
    expect(copy.access).toEqual({ restricted: true, members: null, grants: { [bob.userId]: "full" }, publicToken: null });

    // Whoever the original keeps out, the copy keeps out too, even on a page open to every member.
    const memo = newId();
    await alice.tx(workspaceId, [page(memo, "Note de service", null, "a8"), { type: "page.setAccess", id: memo, access: { restricted: false, grants: { [bob.userId]: "none" } } }]);
    const memoCopy = await alice.duplicate(memo);
    expect(memoCopy.status).toBe(200);
    expect((await bob.tree(workspaceId)).some((item) => item.id === memoCopy.data.pageId)).toBe(false);
    expect((await alice.tree(workspaceId)).find((item) => item.id === memoCopy.data.pageId)!.access?.grants).toEqual({ [bob.userId]: "none" });

    expect((await bob.duplicate(ids.secret)).status).toBe(404);
    expect((await mallory.duplicate(ids.project)).status).toBe(404);
    expect((await new Client("anonymous").duplicate(ids.project)).status).toBe(401);
    expect((await alice.duplicate(newId())).status).toBe(404);
    expect((await alice.duplicate(ids.trashed)).status).toBe(400);
  });

  it("refuses a copy too large to be made at once, and writes nothing of it", async () => {
    const big = createDatabaseOps({ parentId: null, position: "aB", title: "Archives", titlePropertyName: "Nom", viewName: "Table" });
    await alice.tx(workspaceId, big.ops);
    const positions = positionsAfter(null, 2_000);
    for (let offset = 0; offset < positions.length; offset += 500) {
      await alice.tx(
        workspaceId,
        positions.slice(offset, offset + 500).map((position): Op => page(newId(), "", big.databaseId, position)),
      );
    }
    const before = (await alice.tree(workspaceId)).length;
    const result = await alice.duplicate(big.databaseId);
    expect(result.status).toBe(413);
    expect(result.data.error).toContain("2000");
    expect((await alice.tree(workspaceId)).length).toBe(before);
  }, 60_000);
});

describe("duplicating a page that shows a database kept elsewhere", () => {
  const linkedView = (id: string, databaseId: string, linkId: string, name: string): Op => ({
    type: "view.create",
    id,
    databaseId,
    linkId,
    name,
    viewType: "board",
    config: { hiddenProperties: [] },
    position: "a5",
  });

  it("gives the copied block views of its own, copied from those of the original block", async () => {
    const [report, linkId, viewId] = [newId(), newId(), newId()];
    const ledger = createDatabaseOps({ parentId: null, position: "aC", title: "Registre", titlePropertyName: "Nom", viewName: "Table" });
    await alice.tx(workspaceId, [...ledger.ops, page(report, "Rapport", null, "aD"), linkedView(viewId, ledger.databaseId, linkId, "Vue du rapport")]);
    const body = await alice.collab(report);
    body.document.getXmlFragment("default").insert(0, [element("databaseBlock", { databaseId: ledger.databaseId, linkId })]);
    await body.sent();

    const result = await alice.duplicate(report);
    expect(result.status).toBe(200);
    body.close();
    const copied = await alice.collab(result.data.pageId);
    const [block] = describeBody(copied.document);
    copied.close();
    expect(block!.attributes.databaseId).toBe(ledger.databaseId);
    const copiedLink = block!.attributes.linkId as string;
    expect(copiedLink).not.toBe(linkId);

    // Changing how the copy shows the database leaves the original block as it was.
    const views = (await alice.database(ledger.databaseId)).views;
    expect(views.filter((view) => view.linkId === linkId).map((view) => view.id)).toEqual([viewId]);
    const own = views.filter((view) => view.linkId === copiedLink);
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ name: "Vue du rapport", type: "board", config: { hiddenProperties: [] } });
    expect(own[0]!.id).not.toBe(viewId);
  });

  it("leaves behind the views that blocks of pages not copied keep in a copied database", async () => {
    const [folder, elsewhere, linkId] = [newId(), newId(), newId()];
    const inventory = createDatabaseOps({ parentId: folder, position: "a0", title: "Inventaire", titlePropertyName: "Nom", viewName: "Table" });
    await alice.tx(workspaceId, [
      page(folder, "Classeur", null, "aE"),
      ...inventory.ops,
      page(elsewhere, "Ailleurs", null, "aF"),
      linkedView(newId(), inventory.databaseId, linkId, "Vue d'ailleurs"),
    ]);
    const result = await alice.duplicate(folder);
    expect(result.status).toBe(200);
    const copy = (await alice.tree(workspaceId)).find((item) => item.parentId === result.data.pageId)!;
    const views = (await alice.database(copy.id)).views;
    expect(views.map((view) => [view.name, view.linkId ?? null])).toEqual([["Table", null]]);
  });
});

describe("templates of a database", () => {
  const quotes = createDatabaseOps({ parentId: null, position: "a6", title: "Devis", titlePropertyName: "Nom", viewName: "Table" });
  const number = newId();
  const status = newId();
  const template = newId();
  const fromTemplate = (id: string) => alice.request<{ pageId: string; changes: Change[] }>("POST", `/api/pages/${id}/duplicate`, { as: "row" });

  beforeAll(async () => {
    await alice.tx(workspaceId, [
      ...quotes.ops,
      property(number, quotes.databaseId, "N°", "unique_id", { prefix: "D" }),
      property(status, quotes.databaseId, "Statut", "text"),
      page(newId(), "Devis existant", quotes.databaseId, "a0"),
      { ...(page(template, "Devis type", quotes.databaseId, "a1", { [status]: "Brouillon" }) as Extract<Op, { type: "page.create" }>), template: true },
    ]);
  });

  it("are kept as rows of their database, marked as templates and without a number", async () => {
    const snapshot = await alice.database(quotes.databaseId);
    const kept = snapshot.rows.find((row) => row.id === template)!;
    expect(kept.template).toBe(true);
    expect(kept.props).toEqual({ [status]: "Brouillon" });
    expect(snapshot.rows.find((row) => row.title === "Devis existant")!.template).toBeUndefined();
    expect(named(snapshot, "N°").config.next).toBe(2);
  });

  it("make new rows that take their values, their title and the next number, after the last row", async () => {
    const made = await fromTemplate(template);
    expect(made.status).toBe(200);
    const snapshot = await alice.database(quotes.databaseId);
    const row = snapshot.rows.find((item) => item.id === made.data.pageId)!;
    expect(row.template).toBeUndefined();
    expect(row.title).toBe("Devis type");
    expect(row.props).toEqual({ [status]: "Brouillon", [number]: 2 });
    expect(snapshot.rows.every((other) => other.id === row.id || other.position < row.position)).toBe(true);
  });

  it("copy into other templates, still without a number", async () => {
    const copied = await alice.duplicate(template);
    expect(copied.status).toBe(200);
    const snapshot = await alice.database(quotes.databaseId);
    const copy = snapshot.rows.find((item) => item.id === copied.data.pageId)!;
    expect(copy).toMatchObject({ template: true, title: "Devis type (copie)", props: { [status]: "Brouillon" } });
    expect(named(snapshot, "N°").config.next).toBe(3);
  });

  it("are not numbered by a property that becomes an identifier", async () => {
    await alice.tx(workspaceId, [{ type: "property.update", id: status, patch: { propertyType: "unique_id" } }]);
    const snapshot = await alice.database(quotes.databaseId);
    const numbered = snapshot.rows.filter((row) => typeof row.props[status] === "number");
    expect(numbered.map((row) => row.template ?? false)).toEqual([false, false]);
    // What the templates held under it meant something else: it goes.
    expect(snapshot.rows.filter((row) => row.template).map((row) => row.props[status])).toEqual([undefined, undefined]);
  });

  it("are the only pages a row can be made from", async () => {
    const existing = (await alice.database(quotes.databaseId)).rows.find((row) => row.title === "Devis existant")!;
    expect((await fromTemplate(existing.id)).status).toBe(400);
    // A template outside a database cannot exist.
    const loose = await alice.request("POST", "/api/tx", { workspaceId, txId: newId(), ops: [{ ...(page(newId(), "Seul", null, "a7") as object), template: true }] });
    expect(loose.status).toBe(400);
  });

  it("are left out of search, where pages and rows are looked for", async () => {
    const found = await alice.request<{ hits: SearchHit[] }>("GET", `/api/workspaces/${workspaceId}/search?q=${encodeURIComponent("devis type")}`);
    expect(found.data.hits.map((hit) => hit.page.title)).toEqual(["Devis type"]);
    expect(found.data.hits[0]!.page.id).not.toBe(template);
  });

  it("make rows whose own databases keep their templates", async () => {
    // A template holding a database of its own, which has a template of its own.
    const steps = createDatabaseOps({ parentId: template, position: "a0", title: "Étapes", titlePropertyName: "Nom", viewName: "Table" });
    const step = newId();
    await alice.tx(workspaceId, [...steps.ops, { ...(page(step, "Étape type", steps.databaseId, "a0") as Extract<Op, { type: "page.create" }>), template: true }]);

    const made = await fromTemplate(template);
    expect(made.status).toBe(200);
    const copies = made.data.changes.flatMap((change) => (change.entity === "page" && change.op === "upsert" ? [change.record] : []));
    expect(copies.find((copy) => copy.id === made.data.pageId)!.template).toBeUndefined();
    const database = copies.find((copy) => copy.kind === "database" && copy.parentId === made.data.pageId)!;
    const inside = await alice.database(database.id);
    expect(inside.rows.map((row) => [row.title, row.template])).toEqual([["Étape type", true]]);
  });
});

describe("rows made by copying", () => {
  it("start the automations of their database, as any row added; a database copied whole does not", async () => {
    const tasks = createDatabaseOps({ parentId: null, position: "a8", title: "Tâches", titlePropertyName: "Nom", viewName: "Table" });
    const [checked, model, existing, rule] = [newId(), newId(), newId(), newId()];
    await alice.tx(workspaceId, [
      ...tasks.ops,
      property(checked, tasks.databaseId, "À voir", "checkbox"),
      { ...(page(model, "Tâche type", tasks.databaseId, "a1") as Extract<Op, { type: "page.create" }>), template: true },
      page(existing, "Existante", tasks.databaseId, "a0"),
      {
        type: "page.update",
        id: tasks.databaseId,
        patch: { automations: { [rule]: { id: rule, name: "À voir", trigger: { type: "row_added" }, actions: [{ type: "set", propertyId: checked, value: true }] } } },
      },
    ]);
    const made = await alice.request<{ pageId: string }>("POST", `/api/pages/${model}/duplicate`, { as: "row" });
    const copied = await alice.duplicate(existing);
    const rows = (await alice.database(tasks.databaseId)).rows;
    expect(rows.find((row) => row.id === made.data.pageId)!.props[checked]).toBe(true);
    expect(rows.find((row) => row.id === copied.data.pageId)!.props[checked]).toBe(true);
    // The template itself is no row added.
    expect(rows.find((row) => row.id === model)!.props[checked]).toBeUndefined();

    const whole = await alice.duplicate(tasks.databaseId);
    expect(whole.status).toBe(200);
    const again = (await alice.database(whole.data.pageId)).rows;
    expect(again.filter((row) => row.title === "Existante").map((row) => row.props[checked])).toEqual([undefined]);
  });
});
