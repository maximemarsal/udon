import type { ClientMessage } from "@app/shared";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** A socket that records what is sent, and opens or closes when the test says so. */
class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: ClientMessage[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data) as ClientMessage);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
}

let sync: typeof import("../src/lib/sync");
let presence: typeof import("../src/lib/presence");

beforeAll(async () => {
  vi.useFakeTimers();
  // What the modules read of the browser when they load.
  vi.stubGlobal("window", { location: { protocol: "http:", host: "test.localhost" } });
  vi.stubGlobal("document", { documentElement: {} });
  vi.stubGlobal("navigator", { language: "fr-FR" });
  vi.stubGlobal("WebSocket", FakeSocket);
  sync = await import("../src/lib/sync");
  presence = await import("../src/lib/presence");
});

const channel = "db:9b6f1c1e-0000-4000-8000-000000000001";
const cell = { rowId: "9b6f1c1e-0000-4000-8000-000000000002", propId: "9b6f1c1e-0000-4000-8000-000000000003" };

/** Clients started by a test, stopped after it: a live one would reconnect on its own timers. */
const started: { stop(): void }[] = [];

function client() {
  const handlers = { onChanges: vi.fn(), onResync: vi.fn(), onFocus: vi.fn(), onStatus: vi.fn(), onStruggling: vi.fn() };
  const instance = sync.createSyncClient(handlers);
  started.push(instance);
  instance.start();
  const socket = FakeSocket.all.at(-1)!;
  socket.open();
  return { instance, socket, handlers };
}

describe("saying which value is being edited", () => {
  beforeEach(() => void (FakeSocket.all = []));
  afterEach(() => started.splice(0).forEach((instance) => instance.stop()));

  it("waits for the channel to be followed, then says it right behind the subscription", () => {
    const { instance, socket } = client();
    instance.focus(channel, cell);
    expect(socket.sent).toEqual([]);
    instance.subscribe(channel, 10);
    expect(socket.sent).toEqual([
      { t: "sub", channels: [channel], since: 10 },
      { t: "focus", channel, cell },
    ]);
  });

  it("says each change once, and says it again after a reconnection, after the subscription", () => {
    const { instance, socket } = client();
    instance.subscribe(channel, 10);
    instance.focus(channel, cell);
    instance.focus(channel, { ...cell });
    expect(socket.sent.filter((message) => message.t === "focus")).toHaveLength(1);

    socket.close();
    vi.runOnlyPendingTimers();
    const again = FakeSocket.all.at(-1)!;
    expect(again).not.toBe(socket);
    again.open();
    expect(again.sent).toEqual([
      { t: "sub", channels: [channel], since: 10 },
      { t: "focus", channel, cell },
    ]);

    instance.focus(channel, null);
    instance.unsubscribe(channel);
    again.close();
    vi.runOnlyPendingTimers();
    const third = FakeSocket.all.at(-1)!;
    expect(third).not.toBe(again);
    third.open();
    expect(third.sent).toEqual([]);
  });

  it("hands the lists the server sends to the store", () => {
    const { socket, handlers } = client();
    const editors = [{ userId: "u1", ...cell }];
    socket.onmessage?.({ data: JSON.stringify({ t: "focus", channel, editors }) });
    expect(handlers.onFocus).toHaveBeenCalledWith(channel, editors);
  });
});

describe("who else is editing", () => {
  beforeEach(() => presence.clearEditors());

  it("leaves out the person's own tabs, and counts someone in two tabs on one value once", () => {
    presence.setEditors(
      channel,
      [
        { userId: "me", ...cell },
        { userId: "bruno", ...cell },
        { userId: "bruno", ...cell },
        { userId: "carla", rowId: cell.rowId, propId: "other" },
      ],
      "me",
    );
    const byRow = presence.usePresence.getState().byRow.get(cell.rowId)!;
    expect(byRow.map((editor) => `${editor.userId}/${editor.propId}`)).toEqual([`bruno/${cell.propId}`, "carla/other"]);
  });

  it("forgets a channel, or all of them, without touching the others", () => {
    const other = "db:9b6f1c1e-0000-4000-8000-000000000009";
    presence.setEditors(channel, [{ userId: "bruno", ...cell }], "me");
    presence.setEditors(other, [{ userId: "carla", rowId: "row", propId: "prop" }], "me");
    presence.clearEditors(channel);
    const state = presence.usePresence.getState();
    expect(Object.keys(state.byChannel)).toEqual([other]);
    expect([...state.byRow.keys()]).toEqual(["row"]);
    presence.clearEditors();
    expect(presence.usePresence.getState().byRow.size).toBe(0);
  });

  it("changes nothing when there was nothing to forget", () => {
    const before = presence.usePresence.getState();
    presence.setEditors(channel, [{ userId: "me", ...cell }], "me");
    presence.clearEditors(channel);
    expect(presence.usePresence.getState()).toBe(before);
  });
});
