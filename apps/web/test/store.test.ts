import {
  applyOps,
  channelOfPage,
  createDatabaseOps,
  emptyRecords,
  newId,
  propertiesOf,
  type Change,
  type ID,
  type Op,
  type Records,
  type Tx,
} from "@app/shared";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const workspaceId = "9b6f1c1e-0000-4000-8000-0000000000aa";
const user = { id: "9b6f1c1e-0000-4000-8000-0000000000bb", name: "Alice", email: "alice@test.localhost", image: null };

/**
 * The server, as far as the queue can tell: it applies each transaction it accepts with the shared
 * reducer and answers with the changes, numbered. It can be unreachable, fail, refuse, or hold its answer.
 */
const server = {
  records: emptyRecords(),
  seq: 0,
  /** Transactions received, in order, resent ones included. */
  received: [] as Tx[],
  /** Transactions applied, each once. */
  applied: new Set<string>(),
  mode: "up" as "up" | "down" | "failing" | "expired",
  refuse: null as ((tx: Tx) => string | null) | null,
  hold: null as Promise<void> | null,

  /** Applies operations as if someone sent them, and gives the changes a client receives. */
  apply(ops: Op[], txId: string | null = null, actorId = user.id): Change[] {
    const before = this.records;
    this.records = applyOps(before, ops, { workspaceId, userId: actorId, now: new Date().toISOString() });
    const changes: Change[] = [];
    const base = { workspaceId, txId, actorId };
    for (const entity of ["page", "property", "view"] as const) {
      const key = entity === "page" ? "pages" : entity === "property" ? "properties" : "views";
      const was = before[key] as Record<ID, { seq: number }>;
      const now = this.records[key] as Record<ID, { seq: number; databaseId?: ID | null }>;
      for (const [id, record] of Object.entries(now)) {
        if (was[id] === record) continue;
        const seq = ++this.seq;
        (now as Record<ID, unknown>)[id] = { ...record, seq };
        const channel = entity === "page" ? channelOfPage(record as never) : `db:${record.databaseId}`;
        changes.push({ ...base, seq, channel, id, entity, op: "upsert", record: { ...record, seq } } as Change);
      }
      for (const id of Object.keys(was)) {
        if (!now[id]) changes.push({ ...base, seq: ++this.seq, channel: "", id, entity, op: "delete", record: null });
      }
    }
    return changes;
  },
};

function respond(status: number, body: unknown) {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) };
}

async function fakeFetch(url: string, init: { method: string; body?: string }) {
  if (url !== "/api/tx" || init.method !== "POST") return respond(404, { error: "Introuvable." });
  if (server.mode === "down") throw new TypeError("Failed to fetch");
  const tx = JSON.parse(init.body!) as Tx;
  server.received.push(tx);
  if (server.hold) await server.hold;
  if (server.mode === "failing") return respond(503, { error: "Indisponible." });
  if (server.mode === "expired") return respond(401, { error: "Session expirée." });
  const refusal = server.refuse?.(tx);
  if (refusal) return respond(400, { error: refusal });
  if (server.applied.has(tx.txId)) return respond(200, { changes: [] });
  server.applied.add(tx.txId);
  try {
    return respond(200, { changes: server.apply(tx.ops, tx.txId) });
  } catch (error) {
    return respond(400, { error: (error as Error).message });
  }
}

let store: typeof import("../src/lib/store");

beforeAll(async () => {
  vi.useFakeTimers();
  // What the modules read of the browser when they load.
  vi.stubGlobal("window", { location: { protocol: "http:", host: "test.localhost" }, addEventListener: () => {} });
  vi.stubGlobal("document", { documentElement: {} });
  vi.stubGlobal("navigator", { language: "fr-FR" });
  vi.stubGlobal("fetch", fakeFetch);
  store = await import("../src/lib/store");
});

/** A database with an amount and a note, and one row, known to the server and to the tab. */
let ids: { databaseId: ID; rowId: ID; amount: ID; note: ID };

beforeEach(async () => {
  Object.assign(server, { records: emptyRecords(), seq: 0, received: [], applied: new Set(), mode: "up", refuse: null, hold: null });
  const made = createDatabaseOps({ parentId: null, position: "a0", title: "Devis", titlePropertyName: "Nom", viewName: "Table", extraProperties: [{ name: "Montant", propertyType: "number" }, { name: "Note", propertyType: "text" }] });
  const rowId = newId();
  const changes = server.apply([...made.ops, { type: "page.create", id: rowId, parentId: made.databaseId, kind: "page", title: "Escalier", position: "a0" }]);
  const [, amount, note] = propertiesOf(server.records, made.databaseId);
  ids = { databaseId: made.databaseId, rowId, amount: amount!.id, note: note!.id };
  // A fresh session: the history and the queue start empty.
  await store.signOut().catch(() => {});
  store.useStore.setState({ user: { ...user }, workspace: { id: workspaceId, name: "Atelier", role: "admin" }, boot: "ready" });
  store.applyChanges(changes);
});

afterEach(async () => {
  server.hold = null;
  server.mode = "up";
  await settle();
});

/** Lets the queue send everything it can, retries included. */
async function settle() {
  await vi.advanceTimersByTimeAsync(30_000);
}

const shown = (): Records => store.useStore.getState().records;
const amountOf = (records: Records) => records.pages[ids.rowId]!.props[ids.amount];
const setAmount = (value: number | null) => store.mutate([{ type: "page.setProps", id: ids.rowId, props: { [ids.amount]: value } }]);

describe("the queue of edits waiting for the server", () => {
  it("sends edits one at a time, in the order they were made", async () => {
    let release!: () => void;
    server.hold = new Promise((resolve) => (release = resolve));
    setAmount(1);
    setAmount(2);
    setAmount(3);
    await vi.advanceTimersByTimeAsync(0);
    // The second waits for the answer to the first.
    expect(server.received).toHaveLength(1);
    expect(amountOf(shown())).toBe(3);
    server.hold = null;
    release();
    await settle();
    expect(server.received.map((tx) => (tx.ops[0] as { props: Record<ID, number> }).props[ids.amount])).toEqual([1, 2, 3]);
    expect(amountOf(server.records)).toBe(3);
    expect(store.useStore.getState().pending).toEqual([]);
  });

  it("keeps edits on screen while the network is down, says so, and sends each once when it is back", async () => {
    server.mode = "down";
    setAmount(7);
    setAmount(8);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(store.useStore.getState().unsent).toBe(true);
    expect(amountOf(shown())).toBe(8);
    server.mode = "failing";
    await vi.advanceTimersByTimeAsync(10_000);
    server.mode = "up";
    await settle();
    expect(store.useStore.getState().unsent).toBe(false);
    expect(server.applied.size).toBe(2);
    expect(amountOf(server.records)).toBe(8);
    expect(amountOf(shown())).toBe(8);
  });

  it("drops only the edit the server refuses, and says why", async () => {
    server.refuse = (tx) => ((tx.ops[0] as { props?: Record<ID, unknown> }).props?.[ids.note] === "refusée" ? "Valeur refusée." : null);
    const verdicts: boolean[] = [];
    store.mutate([{ type: "page.setProps", id: ids.rowId, props: { [ids.amount]: 5 } }], (ok) => verdicts.push(ok));
    store.mutate([{ type: "page.setProps", id: ids.rowId, props: { [ids.note]: "refusée" } }], (ok) => verdicts.push(ok));
    store.mutate([{ type: "page.update", id: ids.rowId, patch: { title: "Escalier Durand" } }], (ok) => verdicts.push(ok));
    // Answers come at once; the notice stays a few seconds.
    await vi.advanceTimersByTimeAsync(100);
    expect(verdicts).toEqual([true, false, true]);
    const row = shown().pages[ids.rowId]!;
    expect([row.props[ids.amount], row.props[ids.note], row.title]).toEqual([5, undefined, "Escalier Durand"]);
    expect(store.useStore.getState().toasts.map((toast) => toast.message)).toContain("Modification refusée : Valeur refusée.");
  });

  it("ends the session when it has expired, and gives up what was waiting", async () => {
    server.mode = "expired";
    const verdicts: boolean[] = [];
    store.mutate([{ type: "page.setProps", id: ids.rowId, props: { [ids.amount]: 5 } }], (ok) => verdicts.push(ok));
    await settle();
    expect(store.useStore.getState().boot).toBe("anonymous");
    expect(store.useStore.getState().pending).toEqual([]);
    expect(verdicts).toEqual([false]);
  });
});

describe("undoing and redoing", () => {
  it("takes a value back, on screen and on the server, and does it again", async () => {
    setAmount(1200);
    await settle();
    expect(store.step("undo")).toBe(true);
    expect(amountOf(shown())).toBeUndefined();
    await settle();
    expect(amountOf(server.records)).toBeUndefined();
    expect(store.step("redo")).toBe(true);
    await settle();
    expect(amountOf(server.records)).toBe(1200);
    expect(store.step("redo")).toBe(false);
  });

  it("undoes a title typed in one go as one change, and a pause makes two", async () => {
    const title = (value: string) => store.mutate([{ type: "page.update", id: ids.rowId, patch: { title: value } }]);
    title("E");
    await vi.advanceTimersByTimeAsync(300);
    title("Es");
    await vi.advanceTimersByTimeAsync(300);
    title("Esc");
    await vi.advanceTimersByTimeAsync(5_000);
    title("Esc.");
    store.step("undo");
    expect(shown().pages[ids.rowId]!.title).toBe("Esc");
    store.step("undo");
    expect(shown().pages[ids.rowId]!.title).toBe("Escalier");
    await settle();
    expect(server.records.pages[ids.rowId]!.title).toBe("Escalier");
  });

  it("undoes in one go what one action sent in several transactions, and resends it in transactions the server takes", async () => {
    // An import: more rows than one transaction takes, sent in batches from one click.
    const rows = Array.from({ length: 700 }, (_, index): Op => ({ type: "page.create", id: newId(), parentId: ids.databaseId, kind: "page", title: `Ligne ${index}`, position: `b${String(index).padStart(4, "0")}` }));
    store.mutate(rows.slice(0, 400));
    store.mutate(rows.slice(400));
    await settle();
    server.received = [];
    store.step("undo");
    await settle();
    const live = Object.values(server.records.pages).filter((page) => page.databaseId === ids.databaseId && !page.deletedAt);
    expect(live.map((page) => page.id)).toEqual([ids.rowId]);
    expect(server.received.map((tx) => tx.ops.length)).toEqual([500, 200]);
  });

  it("has nothing to undo for a change the server refused", async () => {
    setAmount(1);
    await settle();
    server.refuse = () => "Non.";
    setAmount(2);
    await settle();
    server.refuse = null;
    store.step("undo");
    await settle();
    // The refused change never happened: undoing takes back the one before it.
    expect(amountOf(shown())).toBeUndefined();
  });

  it("forgets what was undone once something new is done", async () => {
    setAmount(1);
    store.step("undo");
    setAmount(2);
    expect(store.step("redo")).toBe(false);
    await settle();
    expect(amountOf(server.records)).toBe(2);
  });

  it("says so when what changed since prevents undoing, and moves on to the change before", async () => {
    const note = (value: string) => store.mutate([{ type: "page.setProps", id: ids.rowId, props: { [ids.note]: value } }]);
    note("à rappeler");
    await settle();
    const propertyCreated = newId();
    store.mutate([{ type: "property.create", id: propertyCreated, databaseId: ids.databaseId, name: "Ville", propertyType: "text", position: "a9" }]);
    store.mutate([{ type: "page.setProps", id: ids.rowId, props: { [propertyCreated]: "Lyon" } }]);
    await settle();
    // Someone else removes the property meanwhile, and the live channel tells this tab.
    store.applyChanges(server.apply([{ type: "property.delete", id: propertyCreated }], null, "someone-else"));
    expect(store.step("undo")).toBe(false);
    expect(store.useStore.getState().toasts.map((toast) => toast.message)).toContain("Impossible d'annuler : ce qui a changé depuis l'empêche.");
    store.step("undo"); // the property made: already gone, removing it again is refused too
    store.step("undo");
    expect(shown().pages[ids.rowId]!.props[ids.note]).toBeUndefined();
  });

  it("sends a page the server made to the trash", async () => {
    const copy = newId();
    store.applyChanges(server.apply([{ type: "page.create", id: copy, parentId: ids.databaseId, kind: "page", title: "Copie", position: "c000" }]));
    store.madePage(copy);
    store.step("undo");
    await settle();
    expect(server.records.pages[copy]!.deletedAt).not.toBeNull();
  });
});
