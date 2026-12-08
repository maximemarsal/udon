import type { ID } from "@app/shared";
import { create } from "zustand";

export interface Peer {
  id: string;
  name: string;
  color: string;
}

/** On a phone the sidebar is a drawer over the page: closed until asked for, and never remembered. */
export function isNarrowScreen(): boolean {
  return window.matchMedia("(max-width: 767px)").matches;
}

/** Interface state that is not data: nothing here is ever sent to the server. */
export const useUi = create<{
  sidebarOpen: boolean;
  peers: Peer[];
  /**
   * The discussions panel beside the page, and the discussion to bring into view. `asked` changes
   * at each request, so asking again for the same discussion brings it back into view.
   */
  comments: { open: boolean; threadId: ID | null; asked: number };
}>(() => ({
  sidebarOpen: !isNarrowScreen() && localStorage.getItem("sidebar") !== "closed",
  peers: [],
  comments: { open: false, threadId: null, asked: 0 },
}));

/** Opens the discussions panel, on one discussion when given. */
export function openComments(threadId: ID | null = null): void {
  useUi.setState((state) => ({ comments: { open: true, threadId, asked: state.comments.asked + 1 } }));
}

export function closeComments(): void {
  useUi.setState((state) => ({ comments: { ...state.comments, open: false, threadId: null } }));
}

export function setSidebarOpen(open: boolean): void {
  if (!isNarrowScreen()) localStorage.setItem("sidebar", open ? "open" : "closed");
  useUi.setState({ sidebarOpen: open });
}
