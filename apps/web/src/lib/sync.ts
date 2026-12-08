import type { CellEditor, Change, ClientMessage, EditedCell, ServerMessage } from "@app/shared";
import { wsUrl } from "./api";
import { dispatchServerEvent } from "./events";

interface Handlers {
  onChanges(changes: Change[]): void;
  /** The server no longer keeps enough history: these channels must be reloaded from a snapshot. */
  onResync(channels: string[]): void;
  /** Who is editing which value of a followed database, everyone listed again. */
  onFocus(channel: string, editors: CellEditor[]): void;
  onStatus(online: boolean): void;
  /** Called after several failed attempts, to check whether the session is still valid. */
  onStruggling(): void;
}

const PING_MS = 25_000;
const PONG_TIMEOUT_MS = 10_000;

/**
 * The live channel for structured data. It only carries confirmed changes from the server;
 * writes go through HTTP. Each channel remembers the last sequence it has seen, so a
 * reconnection asks only for what was missed.
 */
export function createSyncClient(handlers: Handlers) {
  let socket: WebSocket | null = null;
  let stopped = true;
  let attempts = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  let pongTimer: ReturnType<typeof setTimeout> | undefined;
  const cursors = new Map<string, number>();
  /** The value this tab is editing in each followed database, told again after a reconnection. */
  const focused = new Map<string, EditedCell>();

  const send = (message: ClientMessage) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  };

  const cleanup = () => {
    clearInterval(pingTimer);
    clearTimeout(pongTimer);
  };

  const connect = () => {
    if (stopped) return;
    const ws = new WebSocket(wsUrl("/api/sync"));
    socket = ws;

    ws.onopen = () => {
      attempts = 0;
      handlers.onStatus(true);
      for (const [channel, since] of cursors) send({ t: "sub", channels: [channel], since });
      // The server handles messages in order: each of these comes after the subscription it needs.
      for (const [channel, cell] of focused) if (cursors.has(channel)) send({ t: "focus", channel, cell });
      pingTimer = setInterval(() => {
        send({ t: "ping" });
        clearTimeout(pongTimer);
        pongTimer = setTimeout(() => ws.close(), PONG_TIMEOUT_MS);
      }, PING_MS);
    };

    ws.onmessage = (event) => {
      let message: ServerMessage;
      try {
        message = JSON.parse(String(event.data)) as ServerMessage;
      } catch {
        return;
      }
      if (message.t === "pong") clearTimeout(pongTimer);
      else if (message.t === "changes") {
        for (const change of message.changes) {
          if (cursors.has(change.channel)) cursors.set(change.channel, Math.max(cursors.get(change.channel)!, change.seq));
        }
        handlers.onChanges(message.changes);
      } else if (message.t === "resync") handlers.onResync(message.channels);
      else if (message.t === "focus") handlers.onFocus(message.channel, message.editors);
      else if (message.t === "event") dispatchServerEvent(message.name, message.payload);
    };

    ws.onclose = () => {
      if (socket !== ws) return;
      cleanup();
      socket = null;
      if (stopped) return;
      handlers.onStatus(false);
      attempts += 1;
      if (attempts === 3) handlers.onStruggling();
      retryTimer = setTimeout(connect, Math.min(15_000, 500 * 2 ** Math.min(attempts, 5)) + Math.random() * 300);
    };
  };

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      connect();
    },
    stop() {
      stopped = true;
      clearTimeout(retryTimer);
      cleanup();
      cursors.clear();
      focused.clear();
      socket?.close();
      socket = null;
    },
    /** Follows a channel from the sequence of the snapshot the caller just loaded. */
    subscribe(channel: string, since: number) {
      cursors.set(channel, since);
      send({ t: "sub", channels: [channel], since });
      // A value opened before the channel was followed is told now, behind the subscription it needs.
      const cell = focused.get(channel);
      if (cell) send({ t: "focus", channel, cell });
    },
    /** Stops following a channel, for good: it is not asked for again after a reconnection. */
    unsubscribe(channel: string) {
      focused.delete(channel);
      if (cursors.delete(channel)) send({ t: "unsub", channels: [channel] });
    },
    /** Says which value of a followed database this tab is editing, or that it stopped (`null`). */
    focus(channel: string, cell: EditedCell | null) {
      const known = focused.get(channel);
      if (known?.rowId === cell?.rowId && known?.propId === cell?.propId) return;
      if (cell) focused.set(channel, cell);
      else focused.delete(channel);
      // Not followed yet: the subscription will say it.
      if (cursors.has(channel)) send({ t: "focus", channel, cell });
    },
  };
}
