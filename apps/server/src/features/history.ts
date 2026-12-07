import { newId, type ID, type PageVersion } from "@app/shared";
import { and, desc, eq, inArray, notInArray } from "drizzle-orm";
import type { Hono } from "hono";
import * as Y from "yjs";
import type { Deps } from "../app";
import type { Db } from "../db";
import { pages, pageVersions, user as users } from "../db/schema";
import { ApiError } from "../errors";
import { canWrite } from "../permissions";
import { takeWriters } from "./documents";
import { idParam, requirePage, requireUser, UNKNOWN_PERSON } from "./http";
import { bodyText, documentFromState, replaceBody } from "./text";

/** A page being edited gets a new version at most this often. */
const VERSION_INTERVAL_MS = 10 * 60 * 1000;
const MAX_VERSIONS_PER_PAGE = 50;

/** Saves a state of a page body, with everyone who wrote in it since the version before, and forgets the oldest ones beyond the cap. */
export async function saveVersion(db: Db, input: { pageId: ID; state: Uint8Array; contributors: ID[] }): Promise<void> {
  const [page] = await db.select({ title: pages.title }).from(pages).where(eq(pages.id, input.pageId)).limit(1);
  if (!page) return;
  await db
    .insert(pageVersions)
    .values({ id: newId(), pageId: input.pageId, state: input.state, title: page.title, contributors: input.contributors });
  const kept = await db
    .select({ id: pageVersions.id })
    .from(pageVersions)
    .where(eq(pageVersions.pageId, input.pageId))
    .orderBy(desc(pageVersions.createdAt))
    .limit(MAX_VERSIONS_PER_PAGE);
  if (kept.length === MAX_VERSIONS_PER_PAGE) {
    await db.delete(pageVersions).where(
      and(
        eq(pageVersions.pageId, input.pageId),
        notInArray(pageVersions.id, kept.map((row) => row.id)),
      ),
    );
  }
}

/**
 * Called on every save of a body: keeps a version when the last one is old enough.
 * Returns whether it did, so the caller knows the contributors it passed have been named.
 */
export async function saveVersionIfDue(
  db: Db,
  saved: { pageId: ID; state: Uint8Array; text: string; contributors: ID[] },
): Promise<boolean> {
  const [latest] = await db
    .select({ createdAt: pageVersions.createdAt })
    .from(pageVersions)
    .where(eq(pageVersions.pageId, saved.pageId))
    .orderBy(desc(pageVersions.createdAt))
    .limit(1);
  // A page nobody has written in yet has nothing worth going back to.
  if (!latest && saved.text.trim() === "") return false;
  if (latest && Date.now() - latest.createdAt.getTime() < VERSION_INTERVAL_MS) return false;
  await saveVersion(db, { pageId: saved.pageId, state: saved.state, contributors: saved.contributors });
  return true;
}

export function registerHistoryRoutes(app: Hono, deps: Deps): void {
  const { db } = deps;

  app.get("/api/pages/:pageId/versions", async (c) => {
    const user = await requireUser(deps, c);
    const { page } = await requirePage(deps, c, user.id);
    // The saved states themselves stay in the database: a list only needs to say when and who.
    const rows = await db
      .select({
        id: pageVersions.id,
        pageId: pageVersions.pageId,
        title: pageVersions.title,
        createdAt: pageVersions.createdAt,
        createdBy: pageVersions.createdBy,
        contributors: pageVersions.contributors,
      })
      .from(pageVersions)
      .where(eq(pageVersions.pageId, page.id))
      .orderBy(desc(pageVersions.createdAt));
    // Versions saved before contributors were kept name one person at most.
    const authorsOf = (row: (typeof rows)[number]) => (row.contributors.length > 0 ? row.contributors : row.createdBy ? [row.createdBy] : []);
    const ids = [...new Set(rows.flatMap(authorsOf))];
    const names = new Map(
      ids.length > 0 ? (await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((row) => [row.id, row.name]) : [],
    );
    const versions: PageVersion[] = rows.map((row) => ({
      id: row.id,
      pageId: row.pageId,
      title: row.title,
      createdAt: row.createdAt.toISOString(),
      authors: authorsOf(row).map((id) => ({ id, name: names.get(id) ?? UNKNOWN_PERSON })),
    }));
    return c.json({ versions });
  });

  const findVersion = async (pageId: ID, versionId: ID) => {
    const [row] = await db
      .select()
      .from(pageVersions)
      .where(and(eq(pageVersions.id, versionId), eq(pageVersions.pageId, pageId)))
      .limit(1);
    if (!row) throw new ApiError(404, "Version introuvable.");
    return row;
  };

  app.get("/api/pages/:pageId/versions/:versionId", async (c) => {
    const user = await requireUser(deps, c);
    const { page } = await requirePage(deps, c, user.id);
    const row = await findVersion(page.id, idParam(c, "versionId"));
    return c.json({ text: bodyText(documentFromState(new Uint8Array(row.state))) });
  });

  app.post("/api/pages/:pageId/versions/:versionId/restore", async (c) => {
    const user = await requireUser(deps, c);
    const { page, access } = await requirePage(deps, c, user.id);
    if (!canWrite(access)) throw new ApiError(403, "Vous n'avez pas le droit de modifier cette page.");
    const row = await findVersion(page.id, idParam(c, "versionId"));

    // The restore is an edit of the live document, so everyone who has the page open sees it happen.
    const connection = await deps.collab.hocuspocus.openDirectConnection(`page.${page.id}`, { userId: user.id });
    try {
      if (!connection.document) throw new ApiError(409, "Cette page ne peut pas être restaurée pour le moment.");
      // What is being replaced becomes a version itself: a restore can always be undone. It is the
      // work of whoever wrote since the last version, or simply kept by the person restoring.
      const writers = takeWriters(page.id);
      await saveVersion(db, {
        pageId: page.id,
        state: Y.encodeStateAsUpdate(connection.document),
        contributors: writers.length > 0 ? writers : [user.id],
      });
      const source = documentFromState(new Uint8Array(row.state));
      await connection.transact((document) => replaceBody(document, source));
    } finally {
      await connection.disconnect();
    }
    return c.json({ ok: true });
  });
}
