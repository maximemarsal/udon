import type { CellEditor, Change, EditedCell, ID, Role, ServerMessage } from "@app/shared";

export interface Subscriber {
  userId: ID;
  /** Role in each workspace the connection follows, as of its last subscription or access change. */
  roles: Map<ID, Role>;
  send(message: ServerMessage): void;
}

/** Decides whether one subscriber may receive one change. Without it, a channel is all or nothing. */
export type Visibility = (change: Change, subscriber: Subscriber) => boolean;

/** Who may see something differently after a change: some people or everyone, and holders of public links or not. */
export interface AccessScope {
  users: ReadonlySet<ID> | "all";
  publicLinks: boolean;
}

export const EVERYONE: AccessScope = { users: "all", publicLinks: true };

/** Edits announced within this delay go out together: a burst of announcements costs one message per receiver. */
export const FOCUS_DELAY_MS = 50;

function widened(scope: AccessScope, more: AccessScope): AccessScope {
  const users = scope.users === "all" || more.users === "all" ? "all" : new Set([...scope.users, ...more.users]);
  return { users, publicLinks: scope.publicLinks || more.publicLinks };
}

type AccessListener = (workspaceId: ID, scope: AccessScope) => Promise<void>;

/**
 * In-process fan-out of committed changes to live connections.
 * To run several server instances, replace this with Postgres LISTEN/NOTIFY or Redis
 * behind the same methods.
 */
export class Hub {
  private channels = new Map<string, Set<Subscriber>>();
  private subscriptions = new Map<Subscriber, Set<string>>();
  /** Workspace each followed channel belongs to, so access can be re-checked workspace by workspace. */
  private workspaces = new Map<string, ID>();
  private accessListeners: AccessListener[] = [];
  /** Per workspace, the re-check that waits for the running one, and the end of the queue. */
  private waiting = new Map<ID, { scope: AccessScope; done: Promise<void> }>();
  private queued = new Map<ID, Promise<void>>();
  /** Per channel, the value each connection is editing. Lives as long as the connection follows the channel. */
  private editing = new Map<string, Map<Subscriber, EditedCell>>();
  /** Channels whose list of edits is waiting to go out. */
  private focusDue = new Set<string>();
  private publishListeners: ((workspaceIds: ReadonlySet<ID>) => void)[] = [];

  /** Called after each publication with the workspaces it touched: webhooks follow the journal from there. */
  onPublish(listener: (workspaceIds: ReadonlySet<ID>) => void): void {
    this.publishListeners.push(listener);
  }

  subscribe(channel: string, subscriber: Subscriber, workspaceId: ID): void {
    let set = this.channels.get(channel);
    if (!set) this.channels.set(channel, (set = new Set()));
    set.add(subscriber);
    this.workspaces.set(channel, workspaceId);
    let own = this.subscriptions.get(subscriber);
    if (!own) this.subscriptions.set(subscriber, (own = new Set()));
    own.add(channel);
  }

  unsubscribe(channel: string, subscriber: Subscriber): void {
    // Whoever stops following a database stops editing it, whatever the reason: closed, refused, gone.
    this.focus(channel, subscriber, null);
    const set = this.channels.get(channel);
    if (set) {
      set.delete(subscriber);
      if (set.size === 0) {
        this.channels.delete(channel);
        this.workspaces.delete(channel);
      }
    }
    this.subscriptions.get(subscriber)?.delete(channel);
  }

  unsubscribeAll(subscriber: Subscriber): void {
    for (const channel of [...(this.subscriptions.get(subscriber) ?? [])]) this.unsubscribe(channel, subscriber);
    this.subscriptions.delete(subscriber);
  }

  /** Every live connection following something in a workspace, with the channels it follows there. */
  subscribersIn(workspaceId: ID): Map<Subscriber, string[]> {
    const found = new Map<Subscriber, string[]>();
    for (const [channel, owner] of this.workspaces) {
      if (owner !== workspaceId) continue;
      for (const subscriber of this.channels.get(channel) ?? []) {
        const list = found.get(subscriber);
        if (list) list.push(channel);
        else found.set(subscriber, [channel]);
      }
    }
    return found;
  }

  /**
   * Records the value a connection is editing in a channel it follows, or that it stopped (`null`).
   * The others following the channel hear of it shortly after, in one list.
   */
  focus(channel: string, subscriber: Subscriber, cell: EditedCell | null): void {
    let cells = this.editing.get(channel);
    const known = cells?.get(subscriber);
    if (known?.rowId === cell?.rowId && known?.propId === cell?.propId) return;
    if (cell) {
      if (!this.channels.get(channel)?.has(subscriber)) return;
      if (!cells) this.editing.set(channel, (cells = new Map()));
      cells.set(subscriber, cell);
    } else {
      cells!.delete(subscriber);
      if (cells!.size === 0) this.editing.delete(channel);
    }
    if (this.focusDue.has(channel)) return;
    this.focusDue.add(channel);
    setTimeout(() => {
      this.focusDue.delete(channel);
      const message: ServerMessage = { t: "focus", channel, editors: this.editorsOn(channel) };
      for (const receiver of this.channels.get(channel) ?? []) receiver.send(message);
    }, FOCUS_DELAY_MS);
  }

  /** Everyone editing a value in a channel, as receivers are told. */
  editorsOn(channel: string): CellEditor[] {
    return [...(this.editing.get(channel) ?? [])].map(([subscriber, cell]) => ({ userId: subscriber.userId, rowId: cell.rowId, propId: cell.propId }));
  }

  /** The people with a live connection on a channel. */
  usersOn(channel: string): Set<ID> {
    return new Set([...(this.channels.get(channel) ?? [])].map((subscriber) => subscriber.userId));
  }

  publish(changes: Change[], visible?: Visibility): void {
    if (changes.length > 0) {
      const workspaceIds = new Set(changes.map((change) => change.workspaceId));
      for (const listener of this.publishListeners) listener(workspaceIds);
    }
    const byChannel = new Map<string, Change[]>();
    for (const change of changes) {
      const list = byChannel.get(change.channel);
      if (list) list.push(change);
      else byChannel.set(change.channel, [change]);
    }
    for (const [channel, list] of byChannel) {
      for (const subscriber of this.channels.get(channel) ?? []) {
        const allowed = visible ? list.filter((change) => visible(change, subscriber)) : list;
        if (allowed.length > 0) subscriber.send({ t: "changes", changes: allowed });
      }
    }
  }

  /**
   * Tells live connections that something outside the journal changed, optionally only to some users.
   * The message carries no content: receivers fetch it, and the fetch checks their access.
   */
  emit(channel: string, name: string, payload: Record<string, unknown> = {}, onlyUsers?: ReadonlySet<ID>): void {
    for (const subscriber of this.channels.get(channel) ?? []) {
      if (!onlyUsers || onlyUsers.has(subscriber.userId)) subscriber.send({ t: "event", name, payload });
    }
  }

  /**
   * Gives the live connections of a person their new role in a workspace at once (`null`: they left
   * it), before the re-check that follows a change of role runs: what is published meanwhile is
   * filtered by the role they have now.
   */
  setRole(workspaceId: ID, userId: ID, role: Role | null): void {
    for (const subscriber of this.subscribersIn(workspaceId).keys()) {
      if (subscriber.userId !== userId) continue;
      if (role) subscriber.roles.set(workspaceId, role);
      else subscriber.roles.delete(workspaceId);
    }
  }

  /**
   * Counts the changes of who sees what. Whoever checks access before joining something live
   * (following a channel, opening a page body) compares it before and after: if it moved, the
   * re-check may have run before they joined, and they ask for one of their own.
   */
  accessEpoch = 0;

  /** Registers what must be re-checked when who-sees-what changes in a workspace. Listeners run in order. */
  onAccessChanged(listener: AccessListener): void {
    this.accessListeners.push(listener);
  }

  /**
   * Call after anything that changes who may see or edit what: sharing settings, a move across a
   * shared boundary, a role, a removal. Live connections in `scope` are re-checked so nobody keeps
   * receiving what they lost, and they load what they gained.
   *
   * Nobody needs to wait for it: the returned promise never fails, errors are logged. Re-checks of
   * a workspace run one after the other, each reading access as it is when it starts, so an older
   * one can never undo what a newer one decided; those waiting meanwhile are folded into one.
   */
  accessChanged(workspaceId: ID, scope: AccessScope = EVERYONE): Promise<void> {
    this.accessEpoch++;
    const waiting = this.waiting.get(workspaceId);
    if (waiting) {
      waiting.scope = widened(waiting.scope, scope);
      return waiting.done;
    }
    const entry = { scope, done: Promise.resolve() };
    entry.done = (this.queued.get(workspaceId) ?? Promise.resolve()).then(async () => {
      this.waiting.delete(workspaceId);
      for (const listener of this.accessListeners) {
        await listener(workspaceId, entry.scope).catch((error: unknown) => console.error("access re-check failed", error));
      }
      if (this.queued.get(workspaceId) === entry.done) this.queued.delete(workspaceId);
    });
    this.waiting.set(workspaceId, entry);
    this.queued.set(workspaceId, entry.done);
    return entry.done;
  }
}
