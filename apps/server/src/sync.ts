import { parseChannel, treeChannel, type ClientMessage, type ID, type Role, type ServerMessage } from "@app/shared";
import type { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import type { Db } from "./db";
import type { Hub, Subscriber } from "./hub";
import { accessOf, canRead, canWrite, filterVisibleChanges, loadChains, memberRole, pageAccess, rolesOf, type Access } from "./permissions";
import { accessChangedSince, changesSince, MAX_CATCH_UP } from "./store";

const HEARTBEAT_MS = 30_000;
const MAX_CHANNELS = 200;

const channelName = z.string().max(100);
const channelNames = z.array(channelName).max(1_000);
/** What a client may send. Anyone with an account can open this socket: nothing is taken on trust. */
const clientMessage: z.ZodType<ClientMessage> = z.discriminatedUnion("t", [
  z.object({ t: z.literal("sub"), channels: channelNames, since: z.number().int().min(0).nullable() }),
  z.object({ t: z.literal("unsub"), channels: channelNames }),
  z.object({ t: z.literal("focus"), channel: channelName, cell: z.object({ rowId: z.uuid(), propId: z.uuid() }).nullable() }),
  z.object({ t: z.literal("ping") }),
]);

/**
 * Whether the person may follow a channel, and in which workspace with which role.
 * The tree of a workspace is open to all its members, guests included: what each one receives
 * on it is filtered page by page. A database is followed as a whole or not at all.
 */
async function followable(db: Db, userId: ID, channel: string): Promise<{ workspaceId: ID; role: Role; access: Access } | null> {
  const parsed = parseChannel(channel);
  if (!parsed) return null;
  if (parsed.kind === "tree") {
    const role = await memberRole(db, userId, parsed.id);
    return role ? { workspaceId: parsed.id, role, access: "read" } : null;
  }
  const found = await pageAccess(db, userId, parsed.id);
  if (!found || found.page.kind !== "database" || !canRead(found.access)) return null;
  const role = await memberRole(db, userId, found.page.workspaceId);
  return role ? { workspaceId: found.page.workspaceId, role, access: found.access } : null;
}

/** Live channel for structured data. The connection is already authenticated when it gets here. */
export function attachSync(wss: WebSocketServer, deps: { db: Db; hub: Hub }): void {
  const { db, hub } = deps;
  const alive = new WeakMap<WebSocket, boolean>();
  /** The databases each connection may write to: only there may it say it is editing a value. */
  const writable = new WeakMap<Subscriber, Set<string>>();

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

  // Who sees what changed: the connections it may concern drop what they lost and are told to
  // load their view of the page tree again, which is how they discover what they gained.
  // Checked together: one query for the roles, one for the chains of every database followed.
  hub.onAccessChanged(async (workspaceId, scope) => {
    const concerned = [...hub.subscribersIn(workspaceId)].filter(([subscriber]) => scope.users === "all" || scope.users.has(subscriber.userId));
    if (concerned.length === 0) return;
    const roles = await rolesOf(db, workspaceId, concerned.map(([subscriber]) => subscriber.userId));
    const databases = concerned.flatMap(([, channels]) => channels.map(parseChannel).flatMap((parsed) => (parsed?.kind === "db" ? [parsed.id] : [])));
    const chains = await loadChains(db, workspaceId, databases);
    for (const [subscriber, channels] of concerned) {
      const role = roles.get(subscriber.userId);
      if (role) subscriber.roles.set(workspaceId, role);
      else subscriber.roles.delete(workspaceId);
      const reload = [treeChannel(workspaceId)];
      for (const channel of channels) {
        const parsed = parseChannel(channel);
        // The tree is open to every member; a database, to those who may read it (and while it exists).
        const access = role && parsed?.kind === "db" ? accessOf((id) => chains.get(id), parsed.id, subscriber.userId, role) : "none";
        if (!canWrite(access)) {
          writable.get(subscriber)?.delete(channel);
          hub.focus(channel, subscriber, null);
        }
        const kept = role && parsed && (parsed.kind === "tree" || canRead(access));
        if (kept) continue;
        hub.unsubscribe(channel, subscriber);
        if (!reload.includes(channel)) reload.push(channel);
      }
      subscriber.send({ t: "resync", channels: reload });
    }
  });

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
      userId,
      roles: new Map(),
      send(message) {
        if (catchingUp > 0) held.push(message);
        else send(message);
      },
    };

    ws.on("close", () => hub.unsubscribeAll(subscriber));
    ws.on("error", () => hub.unsubscribeAll(subscriber));

    const edits = new Set<string>();
    writable.set(subscriber, edits);

    // Messages are handled one after the other, in the order they were sent: a subscription checks
    // access before it takes effect, and what follows it (leaving the channel again, saying what is
    // being edited there) must not overtake it.
    let handled = Promise.resolve();
    ws.on("message", (raw) => {
      let message: ClientMessage;
      try {
        message = clientMessage.parse(JSON.parse(raw.toString()));
      } catch {
        return send({ t: "error", message: "invalid message" });
      }
      if (message.t === "ping") return send({ t: "pong" });
      handled = handled.then(() => handle(message));
    });

    const handle = async (message: Exclude<ClientMessage, { t: "ping" }>): Promise<void> => {
      try {
        if (message.t === "unsub") {
          for (const channel of message.channels) {
            hub.unsubscribe(channel, subscriber);
            edits.delete(channel);
          }
          return;
        }

        if (message.t === "focus") {
          // Someone who may only read cannot claim to be editing: nobody would see the edit arrive.
          if (message.cell === null || edits.has(message.channel)) hub.focus(message.channel, subscriber, message.cell);
          return;
        }

        if (message.t === "sub") {
          const channels = message.channels.slice(0, MAX_CHANNELS);
          const epoch = hub.accessEpoch;
          const allowed: { channel: string; workspaceId: ID; role: Role; access: Access }[] = [];
          for (const channel of channels) {
            const found = await followable(db, userId, channel);
            if (found) allowed.push({ channel, ...found });
          }
          if (ws.readyState !== ws.OPEN) return; // closed while access was being checked
          const names = allowed.map((item) => item.channel);
          // A channel refused now was followed before, from a tab that has not heard it was closed to
          // it: told to load it again, the tab finds it is gone.
          const refused = channels.filter((channel) => !names.includes(channel));
          if (refused.length > 0) send({ t: "resync", channels: refused });
          // Go live first, then catch up: duplicates are harmless, gaps are not.
          for (const item of allowed) {
            subscriber.roles.set(item.workspaceId, item.role);
            hub.subscribe(item.channel, subscriber, item.workspaceId);
            if (canWrite(item.access) && parseChannel(item.channel)?.kind === "db") edits.add(item.channel);
            else {
              edits.delete(item.channel);
              hub.focus(item.channel, subscriber, null);
            }
          }
          // Access changed while it was being checked: the re-check may have missed this connection.
          if (hub.accessEpoch !== epoch) {
            for (const workspaceId of new Set(allowed.map((item) => item.workspaceId))) {
              void hub.accessChanged(workspaceId, { users: new Set([userId]), publicLinks: false });
            }
          }
          catchingUp++;
          try {
            if (message.since !== null && names.length > 0) {
              const workspaceIds = [...new Set(allowed.map((item) => item.workspaceId))];
              const missed = await changesSince(db, workspaceIds, names, message.since);
              // Too much was missed, the journal no longer goes back that far, or what the person may
              // see changed meanwhile (the journal does not say what that opened): loaded again.
              if (missed === null || missed.length > MAX_CATCH_UP || (await accessChangedSince(db, workspaceIds, message.since))) {
                send({ t: "resync", channels: names });
              } else {
                // The journal holds every page of the tree: only those this person may see now leave.
                const visible = await filterVisibleChanges(db, missed, userId, subscriber.roles);
                if (visible.length > 0) send({ t: "changes", changes: visible });
              }
            }
            send({ t: "subscribed", channels: names });
            // Who is editing what there already. Queued behind the lists held meanwhile, which are older.
            for (const name of names) {
              const editors = hub.editorsOn(name);
              if (editors.length > 0) subscriber.send({ t: "focus", channel: name, editors });
            }
          } finally {
            catchingUp--;
            if (catchingUp === 0) for (const live of held.splice(0)) send(live);
          }
        }
      } catch (error) {
        console.error(error);
        send({ t: "error", message: "internal error" });
      }
    };
  });
}
