import { Database } from "@hocuspocus/extension-database";
import { Hocuspocus } from "@hocuspocus/server";
import { eq } from "drizzle-orm";
import type { WebSocket } from "ws";
import { z } from "zod";
import { getSessionUser, type Auth } from "./auth";
import type { Db } from "./db";
import { pageDocs } from "./db/schema";
import { canRead, canWrite, pageAccess } from "./permissions";

const DOCUMENT_PREFIX = "page.";
const uuid = z.uuid();

function pageIdOf(documentName: string): string | null {
  if (!documentName.startsWith(DOCUMENT_PREFIX)) return null;
  const parsed = uuid.safeParse(documentName.slice(DOCUMENT_PREFIX.length));
  return parsed.success ? parsed.data : null;
}

/**
 * Collaborative page bodies. Each page body is one Yjs document named `page.<id>`,
 * merged by the CRDT and stored as a single binary blob in Postgres.
 */
export function createCollab(deps: { db: Db; auth: Auth }) {
  const { db, auth } = deps;

  const hocuspocus = new Hocuspocus({
    quiet: true,
    debounce: 1_500,
    maxDebounce: 8_000,
    async onAuthenticate({ documentName, requestHeaders, connectionConfig }) {
      const user = await getSessionUser(auth, requestHeaders);
      const pageId = pageIdOf(documentName);
      if (!user || !pageId) throw new Error("unauthorized");
      const found = await pageAccess(db, user.id, pageId);
      if (!found || !canRead(found.access)) throw new Error("forbidden");
      if (!canWrite(found.access)) connectionConfig.readOnly = true;
      return { userId: user.id };
    },
    extensions: [
      new Database({
        async fetch({ documentName }) {
          const pageId = pageIdOf(documentName);
          if (!pageId) return null;
          const [row] = await db.select({ state: pageDocs.state }).from(pageDocs).where(eq(pageDocs.pageId, pageId)).limit(1);
          return row ? new Uint8Array(row.state) : null;
        },
        async store({ documentName, state }) {
          const pageId = pageIdOf(documentName);
          if (!pageId) return;
          const values = { pageId, state: new Uint8Array(state), updatedAt: new Date() };
          await db.insert(pageDocs).values(values).onConflictDoUpdate({ target: pageDocs.pageId, set: values });
        },
      }),
    ],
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
    /** Persists every pending document. Call before shutting down. */
    async flush() {
      hocuspocus.flushPendingStores();
      await new Promise((resolve) => setTimeout(resolve, 200));
    },
  };
}
