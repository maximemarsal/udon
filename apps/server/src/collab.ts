import { Database } from "@hocuspocus/extension-database";
import { Hocuspocus, type Connection } from "@hocuspocus/server";
import { eq, inArray, sql } from "drizzle-orm";
import type { WebSocket } from "ws";
import { z } from "zod";
import { getSessionUser, type Auth } from "./auth";
import type { Db } from "./db";
import { pageDocs, pages } from "./db/schema";
import { noteWriter, onDocumentStored } from "./features/documents";
import type { Hub } from "./hub";
import { accessOf, canRead, canWrite, findPublicPage, loadChains, pageAccess, rolesOf, type Access } from "./permissions";

const DOCUMENT_PREFIX = "page.";
/** What an anonymous reader of a public link sends in place of a session. */
const PUBLIC_TOKEN_PREFIX = "public:";
const uuid = z.uuid();
const FORBIDDEN = { code: 4403, reason: "forbidden" };

/** Who is behind a connection to a page body: a signed-in person, or the holder of a public link. */
type Reader = { userId: string; name: string } | { publicToken: string };

/** What a visitor without an account is called on the cursors of others, in the languages of the interface. */
const VISITOR_NAMES = new Set(["Visiteur", "Visitor"]);

function pageIdOf(documentName: string): string | null {
  if (!documentName.startsWith(DOCUMENT_PREFIX)) return null;
  const parsed = uuid.safeParse(documentName.slice(DOCUMENT_PREFIX.length));
  return parsed.success ? parsed.data : null;
}

/**
 * Collaborative page bodies. Each page body is one Yjs document named `page.<id>`,
 * merged by the CRDT and stored as a single binary blob in Postgres.
 */
export function createCollab(deps: { db: Db; auth: Auth; hub: Hub }) {
  const { db, auth, hub } = deps;

  /** What the reader may do with the page now: nothing, read, or write. A public link only ever reads. */
  const rights = async (reader: Reader, pageId: string): Promise<{ workspaceId: string; read: boolean; write: boolean } | null> => {
    if ("publicToken" in reader) {
      const page = await findPublicPage(db, reader.publicToken);
      return page ? { workspaceId: page.workspaceId, read: page.id === pageId, write: false } : null;
    }
    const found = await pageAccess(db, reader.userId, pageId);
    return found ? { workspaceId: found.page.workspaceId, read: canRead(found.access), write: canWrite(found.access) } : null;
  };

  const hocuspocus = new Hocuspocus({
    quiet: true,
    debounce: 1_500,
    maxDebounce: 8_000,
    async onAuthenticate({ token, documentName, requestHeaders, connectionConfig }): Promise<Reader> {
      const pageId = pageIdOf(documentName);
      if (!pageId) throw new Error("unauthorized");
      let reader: Reader;
      if (token.startsWith(PUBLIC_TOKEN_PREFIX)) {
        reader = { publicToken: token.slice(PUBLIC_TOKEN_PREFIX.length) };
      } else {
        const user = await getSessionUser(auth, requestHeaders);
        if (!user) throw new Error("unauthorized");
        reader = { userId: user.id, name: user.name };
      }
      const found = await rights(reader, pageId);
      if (!found?.read) throw new Error("forbidden");
      if (!found.write) connectionConfig.readOnly = true;
      return reader;
    },
    // Presence is what each browser says of itself: it is rewritten here with who the connection is,
    // so that nobody's cursor can carry the name, or the place in the list of readers, of someone else.
    async beforeHandleAwareness({ states, context }) {
      const reader = context as Reader | undefined;
      if (!reader) return;
      for (const [clientId, state] of states) {
        const user = state.user as { name?: unknown; color?: unknown } | undefined;
        if (!user || typeof user !== "object") continue;
        const color = typeof user.color === "string" && /^#[0-9a-f]{6}$/i.test(user.color) ? user.color : "#888888";
        state.user =
          "userId" in reader
            ? { id: reader.userId, name: reader.name, color }
            : { id: `visitor-${clientId}`, name: typeof user.name === "string" && VISITOR_NAMES.has(user.name) ? user.name : "Visiteur", color };
      }
    },
    // Remembered so that a version of the page can name everyone who wrote in it.
    async onChange({ documentName, context }) {
      const pageId = pageIdOf(documentName);
      const reader = context as Reader;
      if (pageId && "userId" in reader) noteWriter(pageId, reader.userId);
    },
    extensions: [
      new Database({
        async fetch({ documentName }) {
          const pageId = pageIdOf(documentName);
          if (!pageId) return null;
          const [row] = await db.select({ state: pageDocs.state }).from(pageDocs).where(eq(pageDocs.pageId, pageId)).limit(1);
          return row ? new Uint8Array(row.state) : null;
        },
        async store({ documentName, state, document }) {
          const pageId = pageIdOf(documentName);
          if (!pageId) return;
          const values = { pageId, state: new Uint8Array(state), updatedAt: new Date() };
          // Only while the page exists: one deleted for good while open has nowhere to be saved.
          const [stored] = await db
            .insert(pageDocs)
            .select(
              db
                .select({ pageId: pages.id, state: sql<Uint8Array>`${values.state}::bytea`.as("state"), text: sql<string>`''`.as("text"), updatedAt: sql<Date>`now()`.as("updated_at") })
                .from(pages)
                .where(eq(pages.id, pageId)),
            )
            .onConflictDoUpdate({ target: pageDocs.pageId, set: { state: sql`excluded.state`, updatedAt: sql`excluded.updated_at` } })
            .returning({ pageId: pageDocs.pageId });
          if (!stored) return closeAll(documentName);
          await onDocumentStored(db, { pageId, state: values.state, document }).catch((error) => console.error(error));
        },
      }),
    ],
  });

  /** Closes every connection to a body: its page is gone. */
  function closeAll(documentName: string): void {
    for (const connection of hocuspocus.documents.get(documentName)?.getConnections() ?? []) connection.close(FORBIDDEN);
  }

  // Who sees what changed: the open page bodies of the workspace are checked again for the readers
  // it may concern, so one who lost a page stops receiving its text at once, and one reduced to
  // reading can no longer write. A body whose page was deleted for good closes for everyone.
  // Checked together: one query for the pages, one for their chains, one for the roles.
  hub.onAccessChanged(async (workspaceId, scope) => {
    const open = [...hocuspocus.documents.values()].flatMap((document) => {
      const pageId = pageIdOf(document.name);
      return pageId ? [{ document, pageId }] : [];
    });
    if (open.length === 0) return;
    const found = await db
      .select({ id: pages.id, workspaceId: pages.workspaceId })
      .from(pages)
      .where(inArray(pages.id, open.map((item) => item.pageId)));
    const workspaceOf = new Map(found.map((row) => [row.id, row.workspaceId]));

    const concerned: { pageId: string; connection: Connection; reader: Reader }[] = [];
    for (const { document, pageId } of open) {
      if (!workspaceOf.has(pageId)) {
        closeAll(document.name);
        continue;
      }
      if (workspaceOf.get(pageId) !== workspaceId) continue;
      for (const connection of document.getConnections()) {
        const reader = connection.context as Reader;
        if ("userId" in reader ? scope.users === "all" || scope.users.has(reader.userId) : scope.publicLinks) {
          concerned.push({ pageId, connection, reader });
        }
      }
    }
    if (concerned.length === 0) return;

    const chains = await loadChains(db, workspaceId, concerned.map((item) => item.pageId));
    const roles = await rolesOf(db, workspaceId, concerned.flatMap(({ reader }) => ("userId" in reader ? [reader.userId] : [])));
    const publicPages = new Map<string, string | null>();
    for (const { reader } of concerned) {
      if ("publicToken" in reader && !publicPages.has(reader.publicToken)) {
        publicPages.set(reader.publicToken, (await findPublicPage(db, reader.publicToken))?.id ?? null);
      }
    }
    for (const { pageId, connection, reader } of concerned) {
      let access: Access = "none";
      if ("publicToken" in reader) access = publicPages.get(reader.publicToken) === pageId ? "read" : "none";
      else {
        const role = roles.get(reader.userId);
        if (role) access = accessOf((id) => chains.get(id), pageId, reader.userId, role);
      }
      if (!canRead(access)) connection.close(FORBIDDEN);
      else connection.readOnly = !canWrite(access);
    }
  });

  return {
    hocuspocus,
    handle(ws: WebSocket, request: Request) {
      const connection = hocuspocus.handleConnection(ws, request);
      // A protocol violation (oversized or malformed frame) ends this connection, never the process.
      ws.on("error", () => ws.terminate());
      ws.on("message", (data: Buffer | ArrayBuffer | Buffer[]) => {
        const bytes = Array.isArray(data) ? Buffer.concat(data) : data instanceof ArrayBuffer ? Buffer.from(data) : data;
        try {
          connection.handleMessage(new Uint8Array(bytes));
        } catch {
          ws.close(1003);
        }
      });
      ws.on("close", (code, reason) => connection.handleClose({ code, reason: reason.toString() } as Parameters<typeof connection.handleClose>[0]));
    },
    /**
     * Persists every pending document, and waits until it is written. Call before shutting down: the
     * last seconds of typing are otherwise lost. A store already running is awaited too, within ten seconds.
     */
    async flush() {
      const storeOf = (name: string) => `onStoreDocument-${name}`;
      const { debouncer, documents } = hocuspocus;
      const pending = [...documents.values()]
        .filter((document) => !document.isLoading && debouncer.isDebounced(storeOf(document.name)))
        .map((document) => Promise.resolve(debouncer.executeNow(storeOf(document.name))));
      const results = await Promise.allSettled(pending);
      for (const result of results) if (result.status === "rejected") console.error("A page could not be saved on shutdown:", result.reason);
      const deadline = Date.now() + 10_000;
      const busy = () => [...documents.values()].some((document) => debouncer.isCurrentlyExecuting(storeOf(document.name)));
      while (busy() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    },
  };
}

export type Collab = ReturnType<typeof createCollab>;
