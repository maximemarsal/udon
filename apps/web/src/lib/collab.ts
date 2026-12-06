import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import * as Y from "yjs";
import { wsUrl } from "./api";

export interface PageDoc {
  document: Y.Doc;
  provider: HocuspocusProvider;
  destroy(): void;
}

const open = new Set<PageDoc>();

/**
 * Opens the collaborative body of a page. The session cookie authenticates the connection.
 * Each open page has its own connection: sharing one socket between successive documents
 * lost edits when a page was closed and reopened quickly.
 */
export function openPageDoc(pageId: string): PageDoc {
  const document = new Y.Doc();
  const socket = new HocuspocusProviderWebsocket({ url: wsUrl("/api/collab") });
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name: `page.${pageId}`,
    document,
    token: "session",
  });
  provider.attach();
  const doc: PageDoc = {
    document,
    provider,
    destroy() {
      open.delete(doc);
      provider.destroy();
      socket.destroy();
      document.destroy();
    },
  };
  open.add(doc);
  return doc;
}

export function closeCollab(): void {
  for (const doc of [...open]) doc.destroy();
}

const CARET_COLORS = ["#e8590c", "#2f9e44", "#1971c2", "#9c36b5", "#c2255c", "#0c8599", "#e67700", "#5f3dc4"];

export function colorOf(id: string): string {
  let hash = 0;
  for (let index = 0; index < id.length; index++) hash = (hash * 31 + id.charCodeAt(index)) | 0;
  return CARET_COLORS[Math.abs(hash) % CARET_COLORS.length]!;
}
