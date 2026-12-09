import {
  APP_NAME,
  applyChanges as applyConfirmed,
  applyOps,
  canWrite,
  databaseChannel,
  emptyRecords,
  inverseOf,
  newId,
  OpError,
  parseChannel,
  resolveAccess,
  treeChannel,
  writeTargets,
  type Change,
  type DatabaseRowsPage,
  type DatabaseSnapshot,
  type EditedCell,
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
import { language, t } from "../i18n";
import { api, ApiError } from "./api";
import { closeCollab } from "./collab-state";
import { createHistory, runKey, type Direction } from "./history";
import { clearEditors, setEditors } from "./presence";
import { createSyncClient } from "./sync";

export interface User {
  id: ID;
  name: string;
  email: string;
  image: string | null;
  /** Whether signing in with the password also asks for a code from an authenticator app. */
  twoFactorEnabled?: boolean;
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

export interface UserSettings {
  language: "fr" | "en" | null;
  emailNotifications: boolean;
}

export type BootStatus = "loading" | "anonymous" | "setup" | "no-workspace" | "ready" | "error";
export type LoadStatus = "loading" | "ready" | "missing";

interface State {
  boot: BootStatus;
  /**
   * `mail`: whether the instance sends mails (forgotten passwords, invitations, notifications).
   * `google`: whether people may sign in with their Google account.
   */
  instance: { name: string; setupRequired: boolean; mail: boolean; google: boolean };
  user: User | null;
  /** What the person chose for themselves. */
  settings: UserSettings;
  workspace: WorkspaceInfo | null;
  /** Every workspace the person belongs to, the open one among them. */
  workspaces: WorkspaceInfo[];
  members: Record<ID, Member>;
  /** Records as last confirmed by the server. */
  base: Records;
  /** Local transactions not confirmed yet, oldest first. */
  pending: PendingTx[];
  /** What the interface shows: pending transactions replayed over `base`. */
  records: Records;
  databases: Record<ID, LoadStatus>;
  /** Databases shown while the rest of their rows is still coming: how many are here, out of how many. */
  databaseProgress: Record<ID, { loaded: number; total: number }>;
  online: boolean;
  /** Edits are waiting for the network to come back. They stay on screen and are sent as soon as it does. */
  unsent: boolean;
  toasts: { id: number; message: string }[];
}

const initial: State = {
  boot: "loading",
  instance: { name: APP_NAME, setupRequired: false, mail: false, google: false },
  user: null,
  settings: { language: null, emailNotifications: true },
  workspace: null,
  workspaces: [],
  members: {},
  base: emptyRecords(),
  pending: [],
  records: emptyRecords(),
  databases: {},
  databaseProgress: {},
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

/** Takes in changes the server confirmed, whichever way they arrived: the live channel, or the answer to a request. */
export function applyChanges(changes: Change[]): void {
  if (changes.length === 0) return;
  const state = get();
  const base = applyConfirmed(state.base, changes, tombstones);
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

/**
 * Loads the page tree as this person sees it. With `replace`, what the server no longer sends is
 * dropped: pages deleted or no longer shared with them, and everything of the databases among them.
 */
async function loadWorkspace(workspaceId: ID, replace: boolean): Promise<void> {
  const snapshot = await api<WorkspaceSnapshot>("GET", `/api/workspaces/${workspaceId}/snapshot`);
  if (get().workspace?.id !== workspaceId) return;
  const members = Object.fromEntries(snapshot.members.map((member) => [member.userId, member]));
  if (!replace) {
    commitBase(mergeSnapshot(get().base, { pages: snapshot.pages }), { members });
  } else {
    const sent = new Set(snapshot.pages.map((page) => page.id));
    // What arrived on the live channel after the snapshot was taken is newer than it, and stays.
    const kept = (records: Records, pageId: ID) => sent.has(pageId) || (records.pages[pageId]?.seq ?? 0) > snapshot.seq;
    const drop = (records: Records): Records => ({
      pages: withoutKeys(records.pages, (page) => kept(records, page.databaseId ?? page.id)),
      properties: withoutKeys(records.properties, (property) => kept(records, property.databaseId)),
      views: withoutKeys(records.views, (view) => kept(records, view.databaseId)),
    });
    const base = mergeSnapshot(get().base, { pages: snapshot.pages }, drop);
    // A database that is gone stops being followed; one that was refused and is back loads again.
    const databases: State["databases"] = {};
    for (const [databaseId, status] of Object.entries(get().databases)) {
      const visible = Boolean(base.pages[databaseId]);
      if (visible === (status !== "missing")) databases[databaseId] = status;
      else unfollowDatabase(databaseId);
    }
    commitBase(base, { members, databases });
  }
  sync.subscribe(treeChannel(workspaceId), snapshot.seq);
}

/** The latest load of each database: an earlier one still fetching rows gives way to it. */
const databaseLoads = new Map<ID, number>();
let loadCount = 0;
/**
 * Databases loaded again to drop what the server no longer sends. The drop waits for a load that gets
 * every row: one cut short by the network, or overtaken by another load, hands it over to the next.
 */
const replacing = new Set<ID>();
/** The last position each database had when it was loaded, the rows of it not here included. */
const databaseEnds = new Map<ID, string>();

/**
 * Where a database ends as far as this tab knows: after its rows here and after those still to come
 * or in the trash, which the server counted when the database was loaded. A row added goes after it.
 */
export function databaseEnd(databaseId: ID, rows: Page[]): string | null {
  return rows.reduce<string | null>((max, row) => (max === null || row.position > max ? row.position : max), databaseEnds.get(databaseId) ?? null);
}

function setProgress(databaseId: ID, progress: { loaded: number; total: number } | null): void {
  set((state) => {
    if (!progress && !state.databaseProgress[databaseId]) return state;
    const { [databaseId]: _done, ...others } = state.databaseProgress;
    return { databaseProgress: progress ? { ...state.databaseProgress, [databaseId]: progress } : others };
  });
}

/**
 * Loads a database: its schema, its views and its first rows, shown at once, then the rest of its
 * rows page after page. The live channel is followed from the first page on, so that nothing
 * written meanwhile is missed. With `replace`, what the server no longer sends is dropped once
 * every row has arrived. Until then the database says it is still loading, even while a load cut
 * short waits to be tried again: what is shown is not all of it.
 */
async function loadDatabase(databaseId: ID, replace: boolean): Promise<void> {
  const load = ++loadCount;
  databaseLoads.set(databaseId, load);
  if (replace) replacing.add(databaseId);
  // `user` is a new object at every sign-in: comparing it tells a new session, even of the same person.
  const { user, workspace } = get();
  // Signed out, moved to another workspace, forgotten, or loaded again meanwhile: what arrives is no longer wanted.
  const wanted = () =>
    Boolean(workspace) && get().user === user && get().workspace?.id === workspace?.id && databaseLoads.get(databaseId) === load && get().databases[databaseId] !== "missing";

  try {
    const snapshot = await api<DatabaseSnapshot>("GET", `/api/databases/${databaseId}/snapshot`);
    if (!wanted()) return;
    if (snapshot.last) databaseEnds.set(databaseId, snapshot.last);
    const stale = <T extends { seq: number }>(record: T) => record.seq <= snapshot.seq;
    const drop = replacing.has(databaseId)
      ? (records: Records): Records => ({
          pages: { ...records.pages },
          properties: withoutKeys(records.properties, (p) => !(p.databaseId === databaseId && stale(p))),
          views: withoutKeys(records.views, (view) => !(view.databaseId === databaseId && stale(view))),
        })
      : undefined;
    commitBase(
      mergeSnapshot(get().base, { pages: [snapshot.database, ...snapshot.rows], properties: snapshot.properties, views: snapshot.views }, drop),
      { databases: { ...get().databases, [databaseId]: "ready" } },
    );
    sync.subscribe(databaseChannel(databaseId), snapshot.seq);

    const sent = new Set(snapshot.rows.map((row) => row.id));
    for (let next = snapshot.next; next; ) {
      setProgress(databaseId, { loaded: sent.size, total: Math.max(snapshot.total, sent.size) });
      const page = await api<DatabaseRowsPage>("GET", `/api/databases/${databaseId}/rows?after=${encodeURIComponent(next)}`);
      if (!wanted()) return;
      for (const row of page.rows) sent.add(row.id);
      commitBase(mergeSnapshot(get().base, { pages: page.rows }));
      next = page.next;
    }
    // A row the server did not send, and that has not changed since, is gone or hidden from this person.
    if (replacing.delete(databaseId)) {
      const base = get().base;
      commitBase({ ...base, pages: withoutKeys(base.pages, (page) => !(page.databaseId === databaseId && stale(page) && !sent.has(page.id))) });
    }
    setProgress(databaseId, null);
  } catch (error) {
    // A load another one took over has nothing more to say: its failure is not the database's.
    if (wanted()) throw error;
  }
}

/** Loads a database (schema, views, rows) once and keeps it live for the rest of the session. */
export function ensureDatabase(databaseId: ID): void {
  if (get().databases[databaseId]) return;
  set((state) => ({ databases: { ...state.databases, [databaseId]: "loading" } }));
  const workspaceId = get().workspace?.id;
  const attempt = (delay: number): void => {
    loadDatabase(databaseId, false).catch((error) => {
      if (get().workspace?.id !== workspaceId) return;
      if (error instanceof ApiError && error.status === 401) return resetSession("anonymous");
      // Refused, even after some of its rows arrived: what did arrive goes too.
      if (error instanceof ApiError && error.status < 500) return forgetDatabase(databaseId);
      // The network or the server is having a moment: the database is not gone.
      setTimeout(() => attempt(Math.min(delay * 2, 15_000)), delay);
    });
  };
  attempt(1_000);
}

/** Fetches a page that is not in memory yet, typically a database row opened from a link. */
export async function fetchPage(pageId: ID): Promise<Page | null> {
  // Someone reading a public link has no session: the server would only refuse.
  if (!get().workspace) return null;
  try {
    const { page } = await api<{ page: Page }>("GET", `/api/pages/${pageId}`);
    if (page.workspaceId !== get().workspace?.id) {
      // A link to a page of another of the person's workspaces opens that workspace, on the page.
      if (get().workspaces.some((workspace) => workspace.id === page.workspaceId)) void openWorkspace(page.workspaceId, { stay: true });
      return null;
    }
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

/** Forgets a database this person may no longer read, with its rows, schema and views. */
function forgetDatabase(databaseId: ID): void {
  unfollowDatabase(databaseId);
  replacing.delete(databaseId);
  setProgress(databaseId, null);
  const base = get().base;
  commitBase(
    {
      pages: withoutKeys(base.pages, (page) => page.databaseId !== databaseId),
      properties: withoutKeys(base.properties, (property) => property.databaseId !== databaseId),
      views: withoutKeys(base.views, (view) => view.databaseId !== databaseId),
    },
    { databases: { ...get().databases, [databaseId]: "missing" } },
  );
}

const RELOAD_ATTEMPTS = 4;

/**
 * Loads again what the server says changed wholesale: too much history was missed, or who may see
 * what is no longer the same. For the page tree this starts with the person's own role, which
 * may be what changed, down to no longer belonging to the workspace at all.
 */
async function reload(channel: string, attempt = 1): Promise<void> {
  const parsed = parseChannel(channel);
  const workspace = get().workspace;
  if (!parsed || !workspace) return;
  try {
    if (parsed.kind === "db") return await loadDatabase(parsed.id, true);
    if (parsed.id !== workspace.id) return;
    const me = await api<{ workspaces: WorkspaceInfo[] }>("GET", "/api/me");
    const current = me.workspaces.find((item) => item.id === workspace.id);
    if (!current) {
      resetSession("loading");
      return await boot();
    }
    if (get().workspace?.id !== workspace.id) return;
    set({ workspace: current, workspaces: me.workspaces });
    await loadWorkspace(workspace.id, true);
  } catch (error) {
    if (get().workspace?.id !== workspace.id) return;
    if (error instanceof ApiError && error.status === 401) return resetSession("anonymous");
    if (error instanceof ApiError && error.status < 500) {
      if (parsed.kind === "db") forgetDatabase(parsed.id);
      return;
    }
    // The network or the server is having a moment; a reconnection of the live channel asks again anyway.
    if (attempt < RELOAD_ATTEMPTS) setTimeout(() => void reload(channel, attempt + 1), 1_000 * 2 ** attempt);
  }
}

const sync = createSyncClient({
  onChanges: applyChanges,
  onResync(channels) {
    for (const channel of channels) void reload(channel);
  },
  onFocus: (channel, editors) => setEditors(channel, editors, get().user?.id),
  onStatus(online) {
    set({ online });
    // Who was editing what is no longer known; the server tells again once the channels are followed anew.
    if (!online) clearEditors();
  },
  onStruggling() {
    api("GET", "/api/me").catch((error) => {
      if (error instanceof ApiError && error.status === 401) resetSession("anonymous");
    });
  },
});

function unfollowDatabase(databaseId: ID): void {
  sync.unsubscribe(databaseChannel(databaseId));
  clearEditors(databaseChannel(databaseId));
}

/** Per database, the value this tab says it is editing, and which part of the interface said so. */
const announced = new Map<ID, { owner: object; cell: EditedCell }>();
const announcing = new Set<ID>();

/**
 * Tells the others following a database which of its values this tab is editing (`null`: none any
 * more). Only the part of the interface that said it can take it back. Moving from one value to the
 * next takes back, then says again: both are sent as one, once the moment's work is done.
 */
export function announceEditing(databaseId: ID, owner: object, cell: EditedCell | null): void {
  if (cell) announced.set(databaseId, { owner, cell });
  else if (announced.get(databaseId)?.owner === owner) announced.delete(databaseId);
  else return;
  if (announcing.has(databaseId)) return;
  announcing.add(databaseId);
  queueMicrotask(() => {
    announcing.delete(databaseId);
    sync.focus(databaseChannel(databaseId), announced.get(databaseId)?.cell ?? null);
  });
}

// ---------------------------------------------------------------- writes

let flushing = false;
/** Who waits to know whether the server accepted a transaction, by transaction id. */
const verdicts = new Map<string, (accepted: boolean) => void>();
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
          notify(t("Votre session a expiré."));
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
      const base = applyConfirmed(state.base, confirmed, tombstones);
      // A later transaction that built on a refused one no longer applies; the server refuses it in turn.
      const pending = state.pending.filter((item) => item.txId !== tx.txId);
      set({ base, pending, records: overlay(base, pending), unsent: false });
      if (refusal) notify(t("Modification refusée : {reason}", { reason: refusal }));
      const settle = verdicts.get(tx.txId);
      verdicts.delete(tx.txId);
      try {
        settle?.(refusal === null);
      } catch (error) {
        // A caller's mistake must not stop the rest of the queue from being sent.
        console.error(error);
      }
    }
  } finally {
    flushing = false;
    if (get().pending.length === 0 && get().unsent) set({ unsent: false });
  }
}

const history = createHistory();

/**
 * Applies operations immediately on screen and sends them to the server.
 * Returns false when the operations are invalid, in which case nothing changes.
 * `onVerdict` learns, once the server has answered, whether it accepted them; it is never called
 * when this returns false, since nothing was sent. What they did can be undone.
 */
export function mutate(ops: Op[], onVerdict?: (accepted: boolean) => void): boolean {
  return perform(ops, "change", onVerdict);
}

function perform(ops: Op[], origin: "change" | Direction, onVerdict?: (accepted: boolean) => void): boolean {
  const state = get();
  if (!state.user || !state.workspace || ops.length === 0) return false;
  // The server decides; this only spares a change that would flash on screen before being refused.
  const { id: userId } = state.user;
  const { role } = state.workspace;
  const refused = ops.some((op) => {
    const targets = writeTargets(op, state.records);
    const readOnly = (pageId: ID) => {
      if (!state.records.pages[pageId]) return false; // created by this very batch, or checked by the server
      const access = resolveAccess((id) => state.records.pages[id], pageId, userId, role);
      return !canWrite(access);
    };
    return (targets.root && role === "guest") || targets.pages.some(readOnly);
  });
  if (refused) {
    notify(t("Vous avez un accès en lecture seule."));
    return false;
  }
  const ctx: OpContext = { workspaceId: state.workspace.id, userId: state.user.id, now: new Date().toISOString() };
  let records: Records;
  try {
    records = applyOps(state.records, ops, ctx);
  } catch (error) {
    if (origin !== "change") notify(origin === "undo" ? t("Impossible d'annuler : ce qui a changé depuis l'empêche.") : t("Impossible de rétablir : ce qui a changé depuis l'empêche."));
    else notify(error instanceof OpError ? t("Action impossible : {reason}", { reason: error.message }) : t("Action impossible."));
    return false;
  }
  const txId = newId();
  history.record(origin, txId, inverseOf(state.records, records), origin === "change" ? runKey(ops) : null);
  verdicts.set(txId, (accepted) => {
    if (!accepted) history.forget(txId);
    onVerdict?.(accepted);
  });
  set({ records, pending: [...state.pending, { txId, ops, ctx }] });
  void flush();
  return true;
}

/** The most operations the server takes in one transaction. */
const MAX_OPS = 500;

/**
 * Takes back the latest change made in this tab (`undo`), or does again the latest one taken back
 * (`redo`). Someone else may have changed the same values since: the values come back as they were
 * here, as if typed again. Returns false when there was nothing to do, or it could not be done.
 */
export function step(direction: Direction): boolean {
  const ops = history.take(direction);
  if (!ops) return false;
  for (let start = 0; start < ops.length; start += MAX_OPS) {
    if (!perform(ops.slice(start, start + MAX_OPS), direction)) return false;
  }
  return true;
}

/**
 * Records a page the server made at the person's request (a copy, a row from a template), so that
 * undoing sends it to the trash like any page they made here.
 */
export function madePage(pageId: ID): void {
  history.record("change", null, { ops: [{ type: "page.trash", id: pageId }], complete: true });
}

window.addEventListener("beforeunload", (event) => {
  if (get().pending.length > 0) event.preventDefault();
});

// ---------------------------------------------------------------- session

function resetSession(boot: BootStatus): void {
  sync.stop();
  announced.clear();
  replacing.clear();
  databaseEnds.clear();
  clearEditors();
  closeCollab();
  tombstones.clear();
  // What was waiting to be sent is dropped with the session: it will never be accepted.
  for (const settle of verdicts.values()) settle(false);
  verdicts.clear();
  history.clear();
  set({ ...initial, instance: get().instance, boot, toasts: get().toasts });
}

/** Works out who is using the app and loads their workspace. */
export async function boot(): Promise<void> {
  try {
    // Asked together: who the person is does not depend on what the instance is called.
    const [instance, me] = await Promise.all([
      api<State["instance"]>("GET", "/api/instance"),
      api<{ user: User; workspaces: WorkspaceInfo[]; settings: UserSettings }>("GET", "/api/me").catch((error) => {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }),
    ]);
    set({ instance });
    if (!me) return resetSession("anonymous");
    set({ settings: me.settings });
    // Mails are written in the language the interface was last used in.
    if (me.settings.language !== language) updateSettings({ language }).catch(() => {});
    const workspace = await chooseWorkspace(me.workspaces);
    if (!workspace) {
      set({ user: me.user, workspace: null, workspaces: [], boot: instance.setupRequired ? "setup" : "no-workspace" });
      return;
    }
    rememberWorkspace(workspace.id);
    set({ user: me.user, workspace, workspaces: me.workspaces });
    sync.start();
    await loadWorkspace(workspace.id, false);
    set({ boot: "ready" });
  } catch {
    set({ boot: "error" });
  }
}

const WORKSPACE_KEY = "workspace";
let goHome: () => Promise<void> = async () => {};

/** Given by the router, which itself depends on this store. */
export function setHomeNavigation(navigate: () => Promise<void>): void {
  goHome = navigate;
}

/** The workspace the person just asked to open: it wins over the page in the address. */
let requested: ID | null = null;

function rememberWorkspace(id: ID): void {
  try {
    localStorage.setItem(WORKSPACE_KEY, id);
  } catch {
    // Private browsing: the first workspace opens next time.
  }
}

/**
 * The workspace to open: the one of the page in the address, then the one used last in this
 * browser, then the first. Asking the server about the page is only worth it with a choice to make.
 */
async function chooseWorkspace(workspaces: WorkspaceInfo[]): Promise<WorkspaceInfo | undefined> {
  const asked = workspaces.find((workspace) => workspace.id === requested);
  requested = null;
  if (asked || workspaces.length < 2) return asked ?? workspaces[0];
  const pageId = /^\/p\/([0-9a-f-]{36})/i.exec(location.pathname)?.[1];
  if (pageId) {
    const page = await api<{ page: Page }>("GET", `/api/pages/${pageId}`).catch(() => null);
    const found = workspaces.find((workspace) => workspace.id === page?.page.workspaceId);
    if (found) return found;
  }
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(WORKSPACE_KEY);
  } catch {
    // As if nothing had been chosen.
  }
  return workspaces.find((workspace) => workspace.id === saved) ?? workspaces[0];
}

/**
 * Opens another of the person's workspaces: everything of the current one is put away first. It
 * opens on its home, unless `stay`: a link to one of its pages opens it on that page.
 */
export async function openWorkspace(workspaceId: ID, options: { stay?: boolean } = {}): Promise<void> {
  if (get().pending.length > 0 && !window.confirm(t("Des modifications sont encore en cours d'envoi. Changer d'espace maintenant les perdra."))) return;
  rememberWorkspace(workspaceId);
  requested = workspaceId;
  resetSession("loading");
  if (!options.stay) await goHome();
  await boot();
}

/** Makes a new workspace, owned by the person, and opens it. */
export async function createWorkspace(name: string): Promise<void> {
  const { workspace } = await api<{ workspace: WorkspaceInfo }>("POST", "/api/workspaces", { name });
  await openWorkspace(workspace.id);
}

/**
 * Lets someone without an account read a public page: the page body shows each reader to the
 * others, so the reader needs a name. It gives no right to anything; a signed-in person keeps theirs.
 */
export function readAsVisitor(): void {
  if (!get().user) set({ user: { id: VISITOR_ID, name: t("Visiteur"), email: "", image: null } });
}

/** The id of the stand-in for someone reading a public page without an account. */
export const VISITOR_ID = "visitor";

/** Saves a choice of the person: shown at once, put back if the server refuses it. */
export async function updateSettings(change: Partial<UserSettings>): Promise<void> {
  const before = get().settings;
  set({ settings: { ...before, ...change } });
  try {
    await api("POST", "/api/me/settings", change);
  } catch (error) {
    set({ settings: before });
    throw error;
  }
}

export async function signOut(): Promise<void> {
  await api("POST", "/api/auth/sign-out", {}).catch(() => {});
  resetSession("anonymous");
  await boot();
}
