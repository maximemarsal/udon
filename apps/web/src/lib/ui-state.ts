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
export const useUi = create<{ sidebarOpen: boolean; peers: Peer[] }>(() => ({
  sidebarOpen: !isNarrowScreen() && localStorage.getItem("sidebar") !== "closed",
  peers: [],
}));

export function setSidebarOpen(open: boolean): void {
  if (!isNarrowScreen()) localStorage.setItem("sidebar", open ? "open" : "closed");
  useUi.setState({ sidebarOpen: open });
}
