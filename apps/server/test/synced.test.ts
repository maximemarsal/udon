import path from "node:path";
import { fileURLToPath } from "node:url";
import { newId, positionBetween, SYNCED_BLOCK, syncedFragment, type Op, type PageAccess, type SearchHit } from "@app/shared";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { bodyText, copyOfBody, hiddenSyncedText } from "../src/features/text";
import { startServer } from "../src/server";

/**
 * A synced block shows, in any page, a content kept in the page it was created in. Whoever reads
 * a page showing the block gets that content only by opening the page it lives in, with their own
 * rights on that page: these tests try it with the people who must get nothing.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
let server: Awaited<ReturnType<typeof startServer>>;
let base: string;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(read: () => T | Promise<T>, done: (value: T) => boolean, timeoutMs = 8_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error("timeout waiting for the server to catch up");
    await pause(50);
  }
}

const paragraph = (text: string) => {
  const element = new Y.XmlElement("paragraph");
  element.insert(0, [new Y.XmlText(text)]);
  return element;
};

/** The block as the editor stores it: it only names the page and the fragment holding its content. */
const syncedBlock = (pageId: string, blockId: string) => {
  const element = new Y.XmlElement(SYNCED_BLOCK);
  element.setAttribute("pageId", pageId);
  element.setAttribute("blockId", blockId);
  return element;
};

const linesOf = (document: Y.Doc, fragment: string) =>
  document
    .getXmlFragment(fragment)
    .toArray()
    .map((node) => (node as Y.XmlElement).toArray().map((text) => (text as Y.XmlText).toString()).join(""));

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

  async signUp(inviteToken: string | null = null) {
    const result = await this.request<{ user?: { id: string } }>(
      "POST",
      "/api/auth/sign-up/email",
      { name: this.name, email: `${this.name}-${newId()}@example.test`, password: "correct horse battery" },
      inviteToken ? { "x-invite-token": inviteToken } : {},
    );
    this.userId = result.data?.user?.id ?? "";
    if (inviteToken) await this.request("POST", `/api/invites/${inviteToken}/accept`);
  }

  tx(ops: Op[]) {
    return this.request<{ seq: number }>("POST", "/api/tx", { workspaceId, txId: newId(), ops });
  }

  async search(query: string) {
    const found = await this.request<{ hits: SearchHit[] }>("GET", `/api/workspaces/${workspaceId}/search?q=${encodeURIComponent(query)}`);
    return found.data.hits;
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
    return { document, synced, close: () => (provider.destroy(), socket.destroy()) };
  }
}

const alice = new Client("alice"); // owner, wrote the block
const bob = new Client("bob"); // member, may edit the page the block lives in
const carol = new Client("carol"); // member, may only read it
const dave = new Client("dave"); // member, left out of it
const gina = new Client("gina"); // guest of the page showing a copy
const mallory = new Client("mallory"); // has an account, belongs to nothing
const visitor = new Client("visitor"); // holds public links only

let workspaceId = "";
const origin = newId();
const host = newId();
const blockId = newId();
const content = syncedFragment(blockId);
const originToken = "o".repeat(43);
const hostToken = "h".repeat(43);

const page = (id: string, title: string): Op => ({ type: "page.create", id, parentId: null, kind: "page", title, position: positionBetween(null, null) });
const access = (id: string, value: Partial<PageAccess>): Op => ({ type: "page.setAccess", id, access: { restricted: false, grants: {}, ...value } });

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
  const invite = await alice.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`, { role: "member" });
  for (const member of [bob, carol, dave]) await member.signUp(invite.data.token);
  await mallory.signUp();

  await alice.tx([page(origin, "Conditions"), page(host, "Devis")]);
  await alice.tx([access(origin, { restricted: true, grants: { [bob.userId]: "write", [carol.userId]: "read" }, publicToken: originToken })]);
  await alice.tx([access(host, { publicToken: hostToken })]);
  const guestInvite = await alice.request<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`, { role: "guest", pageId: host, singleUse: true });
  await gina.signUp(guestInvite.data.token);

  // The page the block was created in holds its content; the other page only shows the block.
  const written = alice.collab(origin);
  const copied = alice.collab(host);
  await Promise.all([written.synced, copied.synced]);
  written.document.transact(() => {
    written.document.getXmlFragment("default").insert(0, [paragraph("Nos conditions"), syncedBlock(origin, blockId)]);
    written.document.getXmlFragment(content).insert(0, [paragraph("Remise de dix pour cent dès mille euros")]);
  });
  copied.document.getXmlFragment("default").insert(0, [paragraph("Devis de printemps"), syncedBlock(origin, blockId)]);
  // Both bodies are stored once the search finds them.
  await until(
    async () => [await alice.search("remise"), await alice.search("printemps")],
    ([first, second]) => first!.length > 0 && second!.length > 0,
  );
  written.close();
  copied.close();
});

afterAll(async () => {
  await server.close();
});

describe("the text of a page", () => {
  const body = (build: (document: Y.Doc) => void) => {
    const document = new Y.Doc();
    build(document);
    return bodyText(document);
  };

  it("reads a synced block as its content, at the place of the block", () => {
    const text = body((document) => {
      document.getXmlFragment("default").insert(0, [paragraph("avant"), syncedBlock(origin, blockId), paragraph("après")]);
      document.getXmlFragment(content).insert(0, [paragraph("un"), paragraph("deux")]);
    });
    expect(text).toBe("avant\nun\ndeux\naprès");
  });

  it("reads it once when the page shows it twice", () => {
    const text = body((document) => {
      document.getXmlFragment("default").insert(0, [syncedBlock(origin, blockId), paragraph("entre"), syncedBlock(origin, blockId)]);
      document.getXmlFragment(content).insert(0, [paragraph("partagé")]);
    });
    expect(text).toBe("partagé\nentre");
  });

  it("leaves out the copy of a block kept in another page, and a block that names nothing", () => {
    const text = body((document) => {
      document.getXmlFragment("default").insert(0, [paragraph("seul"), syncedBlock(origin, newId()), new Y.XmlElement(SYNCED_BLOCK)]);
    });
    expect(text).toBe("seul");
  });

  it("goes with a copy of the page: the content of the blocks it keeps, not that of the blocks it shows", () => {
    const kept = newId();
    const shown = newId();
    const source = new Y.Doc();
    source.getXmlFragment("default").insert(0, [syncedBlock(origin, kept), syncedBlock(newId(), shown)]);
    source.getXmlFragment(syncedFragment(kept)).insert(0, [paragraph("gardé ici")]);
    const copy = copyOfBody(source);
    expect(bodyText(copy)).toBe("gardé ici");
    expect(copy.share.has(syncedFragment(shown))).toBe(false);
    // The copy keeps its own: writing in it leaves the original as it was.
    copy.getXmlFragment(syncedFragment(kept)).insert(0, [paragraph("ajouté")]);
    expect(bodyText(source)).toBe("gardé ici");
  });

  it("finds the text kept for blocks the body no longer shows, and only that", () => {
    const [shown, inner, removed, emptied] = [newId(), newId(), newId(), newId()];
    const document = new Y.Doc();
    document.getXmlFragment("default").insert(0, [paragraph("corps"), syncedBlock(origin, shown)]);
    document.getXmlFragment(syncedFragment(shown)).insert(0, [paragraph("visible"), syncedBlock(origin, inner)]);
    document.getXmlFragment(syncedFragment(inner)).insert(0, [paragraph("visible aussi, à l'intérieur")]);
    document.getXmlFragment(syncedFragment(removed)).insert(0, [paragraph("Tarifs"), paragraph("  réservés  aux   partenaires ")]);
    document.getXmlFragment(syncedFragment(emptied)).insert(0, [paragraph("")]);
    expect(hiddenSyncedText(document)).toEqual(["Tarifs réservés aux partenaires"]);

    document.getXmlFragment(syncedFragment(removed)).insert(0, [paragraph("x".repeat(400))]);
    const [passage] = hiddenSyncedText(document);
    expect(passage).toHaveLength(160);
    expect(passage!.endsWith("…")).toBe(true);
  });
});

describe("the content of a synced block", () => {
  it("is kept in the page the block was created in, not in the pages showing it", async () => {
    const reader = bob.collab(origin);
    const elsewhere = bob.collab(host);
    expect(await Promise.all([reader.synced, elsewhere.synced])).toEqual([true, true]);
    expect(linesOf(reader.document, content)).toEqual(["Remise de dix pour cent dès mille euros"]);
    expect(linesOf(elsewhere.document, "default")).toEqual(["Devis de printemps", ""]);
    expect(linesOf(elsewhere.document, content)).toEqual([]);
    reader.close();
    elsewhere.close();
  });

  it("opens only to those who may read that page, even when they read a page showing the block", async () => {
    for (const person of [dave, gina]) {
      const shown = person.collab(host);
      expect(await shown.synced, person.name).toBe(true);
      shown.close();
    }
    for (const person of [dave, gina, mallory, visitor]) {
      const refused = person.collab(origin);
      expect(await refused.synced, person.name).toBe(false);
      expect(linesOf(refused.document, content), person.name).toEqual([]);
      refused.close();
    }
  });

  it("is written by the editors of that page only", async () => {
    const editor = bob.collab(origin);
    const reader = carol.collab(origin);
    const witness = alice.collab(origin);
    expect(await Promise.all([editor.synced, reader.synced, witness.synced])).toEqual([true, true, true]);

    editor.document.getXmlFragment(content).push([paragraph("Valable jusqu'en juin")]);
    await until(
      () => linesOf(reader.document, content),
      (lines) => lines.length === 2,
    );
    reader.document.getXmlFragment(content).push([paragraph("Gratuit pour moi")]);
    await pause(400);
    expect(linesOf(witness.document, content)).toEqual(["Remise de dix pour cent dès mille euros", "Valable jusqu'en juin"]);
    for (const connection of [editor, reader, witness]) connection.close();
  });

  it("follows the public link of that page, and no other", async () => {
    // The link of a page showing the block reads that page, and not the content kept elsewhere.
    const shown = visitor.collab(host, `public:${hostToken}`);
    expect(await shown.synced).toBe(true);
    expect(linesOf(shown.document, content)).toEqual([]);
    const refused = visitor.collab(origin, `public:${hostToken}`);
    expect(await refused.synced).toBe(false);

    const published = visitor.collab(origin, `public:${originToken}`);
    const witness = alice.collab(origin);
    expect(await Promise.all([published.synced, witness.synced])).toEqual([true, true]);
    expect(linesOf(published.document, content)).toContain("Remise de dix pour cent dès mille euros");
    published.document.getXmlFragment(content).push([paragraph("vandale")]);
    await pause(400);
    expect(linesOf(witness.document, content)).not.toContain("vandale");
    for (const connection of [shown, refused, published, witness]) connection.close();
  });
});

describe("searching", () => {
  const titles = async (person: Client, query: string) => (await person.search(query)).map((hit) => hit.page.title);

  it("finds the content under the page it is kept in, with the passage that matched", async () => {
    const hits = await bob.search("remise de dix");
    expect(hits.map((hit) => hit.page.id)).toEqual([origin]);
    expect(hits[0]!.excerpt).toContain("Remise de dix pour cent");
    expect(await titles(carol, "remise")).toEqual(["Conditions"]);
  });

  it("gives nothing of it to those who only read a page showing the block", async () => {
    for (const person of [dave, gina]) {
      expect(await titles(person, "printemps"), person.name).toEqual(["Devis"]);
      expect(await titles(person, "remise"), person.name).toEqual([]);
    }
  });
});

describe("publishing a page", () => {
  const hidden = async (person: Client, pageId: string) => person.request<{ passages: string[] }>("GET", `/api/pages/${pageId}/hidden-text`);

  it("tells what the page keeps of a synced block taken out of it, to those who may read it only", async () => {
    expect((await hidden(bob, origin)).data.passages).toEqual([]);
    // The block is cut from its page and pasted elsewhere: its content stays where it was written.
    const editor = alice.collab(origin);
    expect(await editor.synced).toBe(true);
    const body = editor.document.getXmlFragment("default");
    body.delete(1, 1);
    const passages = await until(
      async () => (await hidden(bob, origin)).data.passages,
      (found) => found.length > 0,
    );
    expect(passages).toEqual(["Remise de dix pour cent dès mille euros Valable jusqu'en juin"]);
    // A page showing a copy keeps nothing of it.
    expect((await hidden(alice, host)).data.passages).toEqual([]);
    for (const person of [dave, gina]) expect((await hidden(person, origin)).status, person.name).toBe(404);
    for (const person of [mallory, visitor]) expect([401, 404], person.name).toContain((await hidden(person, origin)).status);
    editor.close();
  });

  it("empties that content on request of an editor, in front of whoever has the page open", async () => {
    const clear = (person: Client) => person.request<{ cleared: number }>("POST", `/api/pages/${origin}/hidden-text/clear`);
    const witness = alice.collab(origin);
    expect(await witness.synced).toBe(true);
    expect((await clear(carol)).status).toBe(403);
    expect((await clear(dave)).status).toBe(404);
    expect((await clear(bob)).data.cleared).toBe(1);
    await until(
      () => linesOf(witness.document, content),
      (lines) => lines.length === 0,
    );
    expect(linesOf(witness.document, "default")).toEqual(["Nos conditions"]);
    expect((await hidden(bob, origin)).data.passages).toEqual([]);
    expect((await clear(bob)).data.cleared).toBe(0);
    witness.close();
  });
});
