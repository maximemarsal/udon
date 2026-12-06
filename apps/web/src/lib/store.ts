import {
  applyChange,
  applyOps,
  databaseChannel,
  emptyRecords,
  newId,
  OpError,
  parseChannel,
  treeChannel,
  type Change,
  type DatabaseSnapshot,
  type ID,
  type Member,
  type Op,
  type OpContext,
  type Page,
  type Property,
  type Records,
  type Role,
  type View,
  type WorkspaceSnapshot,
} from "@app/shared";
import { create } from "zustand";
import { api, ApiError } from "./api";
import { closeCollab } from "./collab";
import { createSyncClient } from "./sync";

export interface User {
  id: ID;
  name: string;
  email: string;
  image: string | null;
}

export interface WorkspaceInfo {
  id: ID;
  name: string;
  role: Role;
}

interface PendingTx {
  txId: string;
  ops: Op[];
  ctx: OpContext;
}

export type BootStatus = "loading" | "anonymous" | "setup" | "no-workspace" | "ready" | "error";
export type LoadStatus = "loading" | "ready" | "missing";

interface State {
  boot: BootStatus;
  instance: { name: string; setupRequired: boolean };
  user: User | null;
  workspace: WorkspaceInfo | null;
  members: Record<ID, Member>;
  /** Records as last confirmed by the server. */
  base: Records;
  /** Local transactions not confirmed yet, oldest first. */
  pending: PendingTx[];
  /** What the interface shows: pending transactions replayed over `base`. */
  records: Records;
  databases: Record<ID, LoadStatus>;
  online: boolean;
  /** Edits are waiting for the network to come back. They stay on screen and are sent as soon as it does. */
  unsent: boolean;
  toasts: { id: number; message: string }[];
}

const initial: State = {
  boot: "loading",
  instance: { name: "Atelier", setupRequired: false },
  user: null,
  workspace: null,
  members: {},
  base: emptyRecords(),
  pending: [],
  records: emptyRecords(),
  databases: {},
  online: true,
  unsent: false,
  toasts: [],
};

export const useStore = create<State>(() => initial);

const { getState: get, setState: set } = useStore;

/** Highest sequence at which each record was deleted, so a late upsert cannot resurrect it. */
const tombstones = new Map<ID, number>();

function overlay(base: Records, pending: PendingTx[]): Records {
  let records = base;
  for (const tx of pending) {
    try {
      records = applyOps(records, tx.ops, tx.ctx);
    } catch {
      // The server state moved under this transaction; the server will give the verdict.
    }
  }
  return records;
}

let toastId = 0;
export function notify(message: string): void {
  const id = ++toastId;
  set((state) => ({ toasts: [...state.toasts.filter((toast) => toast.message !== message), { id, message }] }));
  setTimeout(() => set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) })), 5_000);
}

// ---------------------------------------------------------------- confirmed data

function applyChanges(changes: Change[]): void {
  if (changes.length === 0) return;
  const state = get();
  let base = state.base;
  for (const change of changes) base = applyChange(base, change, tombstones);
  if (base !== state.base) set({ base, records: overlay(base, state.pending) });
  if (changes.some((change) => !state.members[change.actorId])) void refreshMembers();
}

type Snapshot = { pages?: Page[]; properties?: Property[]; views?: View[] };

function isNewer(record: { id: ID; seq: number }, known: { seq: number } | undefined): boolean {
  return record.seq >= (known?.seq ?? 0) && record.seq >= (tombstones.get(record.id) ?? 0);
}

/** Merges a snapshot, keeping whatever the live channel already delivered that is newer. */
function mergeSnapshot(base: Records, snapshot: Snapshot, drop?: (records: Records) => Records): Records {
  const next: Records = drop
    ? drop(base)
    : { pages: { ...base.pages }, properties: { ...base.properties }, views: { ...base.views } };
  for (const page of snapshot.pages ?? []) if (isNewer(page, next.pages[page.id])) next.pages[page.id] = page;
  for (const property of snapshot.properties ?? []) {
    if (isNewer(property, next.properties[property.id])) next.properties[property.id] = property;
  }
  for (const view of snapshot.views ?? []) if (isNewer(view, next.views[view.id])) next.views[view.id] = view;
  return next;
}

function commitBase(base: Records, extra: Partial<State> = {}): void {
  set((state) => ({ ...extra, base, records: overlay(base, state.pending) }));
}

const withoutKeys = <T,>(source: Record<ID, T>, keep: (value: T) => boolean): Record<ID, T> =>
  Object.fromEntries(Object.entries(source).filter(([, value]) => keep(value)));

async function loadWorkspace(workspaceId: ID, replace: boolean): Promise<void> {
  const snapshot = await api<WorkspaceSnapshot>("GET", `/api/workspaces/${workspaceId}/snapshot`);
  const drop = replace
    ? (records: Records): Records => ({
        ...records,
        pages: withoutKeys(records.pages, (page) => page.databaseId !== null || page.seq > snapshot.seq),
        properties: { ...records.properties },
        views: { ...records.views },
      })
    : undefined;
  commitBase(mergeSnapshot(get().base, { pages: snapshot.pages }, drop), {
    members: Object.fromEntries(snapshot.members.map((member) => [member.userId, member])),
  });
  sync.subscribe(treeChannel(workspaceId), snapshot.seq);
}

async function loadDatabase(databaseId: ID, replace: boolean): Promise<void> {
  const snapshot = await api<DatabaseSnapshot>("GET", `/api/databases/${databaseId}/snapshot`);
  const stale = <T extends { seq: number }>(record: T) => record.seq <= snapshot.seq;
  const drop = replace
    ? (records: Records): Records => ({
        pages: withoutKeys(records.pages, (page) => !(page.databaseId === databaseId && stale(page))),
        properties: withoutKeys(records.properties, (p) => !(p.databaseId === databaseId && stale(p))),
        views: withoutKeys(records.views, (view) => !(view.databaseId === databaseId && stale(view))),
      })
    : undefined;
  commitBase(
    mergeSnapshot(
      get().base,
      { pages: [snapshot.database, ...snapshot.rows], properties: snapshot.properties, views: snapshot.views },
      drop,
    ),
    { databases: { ...get().databases, [databaseId]: "ready" } },
  );
  sync.subscribe(databaseChannel(databaseId), snapshot.seq);
}

/** Loads a database (schema, views, rows) once and keeps it live for the rest of the session. */
export function ensureDatabase(databaseId: ID): void {
  if (get().databases[databaseId]) return;
  set((state) => ({ databases: { ...state.databases, [databaseId]: "loading" } }));
  const workspaceId = get().workspace?.id;
  const attempt = (delay: number): void => {
    loadDatabase(databaseId, false).catch((error) => {
      if (get().workspace?.id !== workspaceId) return;
      if (error instanceof ApiError && error.status < 500) {
        set((state) => ({ databases: { ...state.databases, [databaseId]: "missing" } }));
      } else {
        // The network or the server is having a moment: the database is not gone.
        setTimeout(() => attempt(Math.min(delay * 2, 15_000)), delay);
      }
    });
  };
  attempt(1_000);
}

/** Fetches a page that is not in memory yet, typically a database row opened from a link. */
export async function fetchPage(pageId: ID): Promise<Page | null> {
  try {
    const { page } = await api<{ page: Page }>("GET", `/api/pages/${pageId}`);
    if (page.workspaceId !== get().workspace?.id) return null;
    commitBase(mergeSnapshot(get().base, { pages: [page] }));
    return page;
  } catch {
    return null;
  }
}

/** Loads what is in the trash. Deleted database rows are only known this way. */
export async function loadTrash(): Promise<void> {
  const workspace = get().workspace;
  if (!workspace) return;
  try {
    const { pages } = await api<{ pages: Page[] }>("GET", `/api/workspaces/${workspace.id}/trash`);
    if (get().workspace?.id === workspace.id) commitBase(mergeSnapshot(get().base, { pages }));
  } catch {
    // The pages already in memory are still listed.
  }
}

let refreshingMembers = false;
async function refreshMembers(): Promise<void> {
  const workspace = get().workspace;
  if (!workspace || refreshingMembers) return;
  refreshingMembers = true;
  try {
    const { members } = await api<{ members: Member[] }>("GET", `/api/workspaces/${workspace.id}/members`);
    set({ members: Object.fromEntries(members.map((member) => [member.userId, member])) });
  } catch {
    // Names will show on the next successful refresh.
  } finally {
    setTimeout(() => (refreshingMembers = false), 5_000);
  }
}

const sync = createSyncClient({
  onChanges: applyChanges,
  onResync(channels) {
    for (const channel of channels) {
      const parsed = parseChannel(channel);
      if (!parsed) continue;
      void (parsed.kind === "tree" ? loadWorkspace(parsed.id, true) : loadDatabase(parsed.id, true)).catch(() => {});
    }
  },
  onStatus: (online) => set({ online }),
  onStruggling() {
    api("GET", "/api/me").catch((error) => {
      if (error instanceof ApiError && error.status === 401) resetSession("anonymous");
    });
  },
});

// ---------------------------------------------------------------- writes

let flushing = false;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends pending transactions one at a time, in order, so the server sees edits in the order they were made.
 * Nothing is given up on because the network is down: the queue waits and the same transaction id is
 * safe to send again. Only a transaction the server refuses is dropped, and only that one.
 */
async function flush(): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    for (let failures = 0; ; ) {
      const tx = get().pending[0];
      const workspace = get().workspace;
      if (!tx || !workspace) return;
      let confirmed: Change[] = [];
      let refusal: string | null = null;
      try {
        const result = await api<{ changes: Change[] }>("POST", "/api/tx", {
          workspaceId: workspace.id,
          txId: tx.txId,
          ops: tx.ops,
        });
        confirmed = result.changes;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          resetSession("anonymous");
          notify("Votre session a expiré.");
          return;
        }
        if (!(error instanceof ApiError) || error.status >= 500) {
          failures++;
          if (failures === 3) set({ unsent: true });
          await sleep(Math.min(500 * 2 ** failures, 10_000));
          continue;
        }
        refusal = error.message;
      }
      failures = 0;
      const state = get();
      if (state.workspace?.id !== workspace.id) return;
      let base = state.base;
      for (const change of confirmed) base = applyChange(base, change, tombstones);
      // A later transaction that built on a refused one no longer applies; the server refuses it in turn.
      const pending = state.pending.filter((item) => item.txId !== tx.txId);
      set({ base, pending, records: overlay(base, pending), unsent: false });
      if (refusal) notify(`Modification refusée : ${refusal}`);
    }
  } finally {
    flushing = false;
    if (get().pending.length === 0 && get().unsent) set({ unsent: false });
  }
}

/**
 * Applies operations immediately on screen and sends them to the server.
 * Returns false when the operations are invalid, in which case nothing changes.
 */
export function mutate(ops: Op[]): boolean {
  const state = get();
  if (!state.user || !state.workspace || ops.length === 0) return false;
  if (state.workspace.role === "guest") {
    notify("Vous avez un accès en lecture seule.");
    return false;
  }
  const ctx: OpContext = { workspaceId: state.workspace.id, userId: state.user.id, now: new Date().toISOString() };
  let records: Records;
  try {
    records = applyOps(state.records, ops, ctx);
  } catch (error) {
    notify(error instanceof OpError ? `Action impossible : ${error.message}` : "Action impossible.");
    return false;
  }
  set({ records, pending: [...state.pending, { txId: newId(), ops, ctx }] });
  void flush();
  return true;
}

window.addEventListener("beforeunload", (event) => {
  if (get().pending.length > 0) event.preventDefault();
});

// ---------------------------------------------------------------- session

function resetSession(boot: BootStatus): void {
  sync.stop();
  closeCollab();
  tombstones.clear();
  set({ ...initial, instance: get().instance, boot, toasts: get().toasts });
}

/** Works out who is using the app and loads their workspace. */
export async function boot(): Promise<void> {
  try {
    const instance = await api<State["instance"]>("GET", "/api/instance");
    set({ instance });
    let me: { user: User; workspaces: WorkspaceInfo[] };
    try {
      me = await api("GET", "/api/me");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return resetSession("anonymous");
      throw error;
    }
    const workspace = me.workspaces[0];
    if (!workspace) {
      set({ user: me.user, workspace: null, boot: instance.setupRequired ? "setup" : "no-workspace" });
      return;
    }
    set({ user: me.user, workspace });
    sync.start();
    await loadWorkspace(workspace.id, false);
    set({ boot: "ready" });
  } catch {
    set({ boot: "error" });
  }
}

export async function signOut(): Promise<void> {
  await api("POST", "/api/auth/sign-out", {}).catch(() => {});
  resetSession("anonymous");
  await boot();
}
