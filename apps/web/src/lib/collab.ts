import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import * as Y from "yjs";
import { wsUrl } from "./api";
import { collabToken, onCollabClose } from "./collab-state";

export interface PageDoc {
  document: Y.Doc;
  provider: HocuspocusProvider;
  destroy(): void;
}

/**
 * Opens the collaborative body of a page. The session cookie authenticates the connection,
 * or the public link when the page is read through one.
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
    token: collabToken(),
  });
  provider.attach();
  const doc: PageDoc = {
    document,
    provider,
    destroy() {
      forget();
      provider.destroy();
      socket.destroy();
      document.destroy();
    },
  };
  const forget = onCollabClose(() => doc.destroy());
  return doc;
}

/** Where a body opened to show a part of it stands: still arriving, readable, or refused to this person. */
export type BorrowedStatus = "loading" | "ready" | "denied";

export interface BorrowedDoc {
  doc: PageDoc;
  status(): BorrowedStatus;
  subscribe(listener: () => void): () => void;
  /** Gives the body back. It closes when the last borrower has done so. */
  release(): void;
}

interface Lender {
  doc: PageDoc;
  status: BorrowedStatus;
  borrowers: number;
  listeners: Set<() => void>;
}

const lent = new Map<string, Lender>();
// Registered before any body is opened, so it runs first: the bodies are then closed one by one.
onCollabClose(() => lent.clear());

/**
 * Opens the body of another page than the one on screen, to show a block that lives there.
 * Every block borrowing from the same page shares one connection.
 */
export function borrowPageDoc(pageId: string): BorrowedDoc {
  let lender = lent.get(pageId);
  // A refusal ends a connection for good: asking again, once the page was shared, takes a new one.
  if (!lender || lender.status === "denied") {
    const doc = openPageDoc(pageId);
    const created: Lender = { doc, status: doc.provider.isSynced ? "ready" : "loading", borrowers: 0, listeners: new Set() };
    const set = (status: BorrowedStatus) => {
      if (created.status === status) return;
      created.status = status;
      created.listeners.forEach((listener) => listener());
    };
    doc.provider.on("synced", () => set("ready"));
    // The page does not exist, was never shared with this person, or no longer is.
    doc.provider.on("authenticationFailed", () => set("denied"));
    doc.provider.on("close", ({ event }: { event: CloseEvent }) => {
      if (event.code === 4403) set("denied");
    });
    lent.set(pageId, (lender = created));
  }
  const borrowed = lender;
  borrowed.borrowers++;
  let released = false;
  return {
    doc: borrowed.doc,
    status: () => borrowed.status,
    subscribe(listener) {
      borrowed.listeners.add(listener);
      return () => borrowed.listeners.delete(listener);
    },
    release() {
      if (released) return;
      released = true;
      if (--borrowed.borrowers > 0) return;
      if (lent.get(pageId) === borrowed) lent.delete(pageId);
      borrowed.doc.destroy();
    },
  };
}
