import { parseChannel, type ClientMessage, type ID, type ServerMessage } from "@app/shared";
import type { WebSocket, WebSocketServer } from "ws";
import type { Db } from "./db";
import type { Hub, Subscriber } from "./hub";
import { canRead, pageAccess, workspaceAccess } from "./permissions";
import { changesSince, MAX_CATCH_UP } from "./store";

const HEARTBEAT_MS = 30_000;
const MAX_CHANNELS = 200;

async function mayRead(db: Db, userId: ID, channel: string): Promise<boolean> {
  const parsed = parseChannel(channel);
  if (!parsed) return false;
  if (parsed.kind === "tree") return canRead(await workspaceAccess(db, userId, parsed.id));
  const found = await pageAccess(db, userId, parsed.id);
  return Boolean(found && found.page.kind === "database" && canRead(found.access));
}

/** Live channel for structured data. The connection is already authenticated when it gets here. */
export function attachSync(wss: WebSocketServer, deps: { db: Db; hub: Hub }): void {
  const { db, hub } = deps;
  const alive = new WeakMap<WebSocket, boolean>();

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, HEARTBEAT_MS);
  wss.on("close", () => clearInterval(heartbeat));

  wss.on("connection", (ws: WebSocket, _request: unknown, userId: ID) => {
    alive.set(ws, true);
    ws.on("pong", () => alive.set(ws, true));

    const send = (message: ServerMessage) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
    };
    // While a subscription catches up, live changes wait: the client must never see a newer
    // change before the older ones it missed, or its cursor would skip them after a reconnection.
    let catchingUp = 0;
    const held: ServerMessage[] = [];
    const subscriber: Subscriber = {
      send(message) {
        if (catchingUp > 0) held.push(message);
        else send(message);
      },
    };

    ws.on("close", () => hub.unsubscribeAll(subscriber));
    ws.on("error", () => hub.unsubscribeAll(subscriber));

    ws.on("message", async (raw) => {
      let message: ClientMessage;
      try {
        message = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        return send({ t: "error", message: "invalid message" });
      }
      try {
        if (message.t === "ping") return send({ t: "pong" });

        if (message.t === "unsub") {
          for (const channel of message.channels) hub.unsubscribe(channel, subscriber);
          return;
        }

        if (message.t === "sub") {
          const channels = message.channels.slice(0, MAX_CHANNELS);
          const allowed: string[] = [];
          for (const channel of channels) {
            if (await mayRead(db, userId, channel)) allowed.push(channel);
          }
          if (ws.readyState !== ws.OPEN) return; // closed while access was being checked
          // Go live first, then catch up: duplicates are harmless, gaps are not.
          for (const channel of allowed) hub.subscribe(channel, subscriber);
          catchingUp++;
          try {
            if (message.since !== null && allowed.length > 0) {
              const missed = await changesSince(db, allowed, message.since);
              if (missed.length > MAX_CATCH_UP) send({ t: "resync", channels: allowed });
              else if (missed.length > 0) send({ t: "changes", changes: missed });
            }
            send({ t: "subscribed", channels: allowed });
          } finally {
            catchingUp--;
            if (catchingUp === 0) for (const live of held.splice(0)) send(live);
          }
        }
      } catch (error) {
        console.error(error);
        send({ t: "error", message: "internal error" });
      }
    });
  });
}
