import type { ID, Notification } from "@app/shared";
import { useEffect } from "react";
import { create } from "zustand";
import { api } from "./api";
import { onServerEvent } from "./events";
import { createWatchers, sharedRead } from "./reads";
import { useStore } from "./store";

interface Inbox {
  items: Notification[];
  unread: number;
  /** The workspace these were read for and are followed in; `null` until read, and when they went out of date unseen. */
  current: ID | null;
}

const empty: Inbox = { items: [], unread: 0, current: null };
const useNotificationStore = create<Inbox>(() => empty);
/** Whether the inbox is on screen: with the sidebar put away, nobody is looking at it. */
const shown = createWatchers<"inbox">();

const load = sharedRead(async (workspaceId: ID) => {
  try {
    const result = await api<{ notifications: Notification[]; unread: number }>("GET", `/api/workspaces/${workspaceId}/notifications`);
    if (useStore.getState().workspace?.id === workspaceId) {
      useNotificationStore.setState({ items: result.notifications, unread: result.unread, current: workspaceId });
    }
  } catch {
    // The inbox shows what it last knew.
  }
});

/** An inbox on screen is read again; otherwise it is when it is next shown. */
function outdated(): void {
  const workspace = useStore.getState().workspace;
  if (workspace && shown.has("inbox")) void load(workspace.id, true);
  else useNotificationStore.setState({ current: null });
}

onServerEvent("notifications", outdated);

useStore.subscribe((state, previous) => {
  if (state.user?.id !== previous.user?.id) useNotificationStore.setState(empty);
  // Events sent while the connection was down are lost: catch up when it comes back.
  else if (state.online && !previous.online) outdated();
});

/** What was addressed to the person, most recent first, kept current while the hook is mounted. */
export function useNotifications(): { items: Notification[]; unread: number } {
  const state = useNotificationStore();
  const workspaceId = useStore((store) => store.workspace?.id);
  useEffect(() => {
    const done = shown.add("inbox");
    // Read once and followed since: showing the sidebar again asks nothing.
    if (workspaceId && useNotificationStore.getState().current !== workspaceId) void load(workspaceId);
    return done;
  }, [workspaceId]);
  return state;
}

function markLocally(match: (item: Notification) => boolean): void {
  const now = new Date().toISOString();
  useNotificationStore.setState((state) => {
    let marked = 0;
    const items = state.items.map((item) => (item.readAt === null && match(item) ? (marked++, { ...item, readAt: now }) : item));
    // The count covers more than the list shows: it goes down by what was marked here.
    return { items, unread: Math.max(0, state.unread - marked) };
  });
}

export function markNotificationRead(id: ID): void {
  markLocally((item) => item.id === id);
  void api("POST", `/api/notifications/${id}/read`, {}).catch(outdated);
}

export function markAllNotificationsRead(): void {
  const workspace = useStore.getState().workspace;
  if (!workspace) return;
  markLocally(() => true);
  useNotificationStore.setState({ unread: 0 });
  void api("POST", `/api/workspaces/${workspace.id}/notifications/read-all`, {}).catch(outdated);
}

/** Tells someone they were mentioned on a page. Never throws: a lost notification must not block writing. */
export function notifyMention(pageId: ID, userId: ID): void {
  if (userId === useStore.getState().user?.id) return;
  void api("POST", `/api/pages/${pageId}/mentions`, { userId }).catch(() => {});
}
