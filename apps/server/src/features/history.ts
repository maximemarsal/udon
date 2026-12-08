import { newId, type ID, type PageVersion } from "@app/shared";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Hono } from "hono";
import * as Y from "yjs";
import type { Deps } from "../app";
import type { Db } from "../db";
import { pageDocs, pages, pageVersions, user as users } from "../db/schema";
import { ApiError } from "../errors";
import { canWrite } from "../permissions";
import { takeAuthors } from "./documents";
import { idParam, requirePage, requireUser, UNKNOWN_PERSON } from "./http";
import { bodyText, documentFromState, replaceBody } from "./text";

/** A page being edited gets a new version at most this often. */
const VERSION_INTERVAL_MS = 10 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * Which versions of a page stay, newest first: all of the last day, then the last of each hour for a
 * week, then the last of each day for three months. A page worked on every day keeps months of
 * history, at a few hundred versions at most.
 */
export function versionsToKeep(versions: { id: ID; createdAt: Date }[], now: number): Set<ID> {
  const kept = new Set<ID>();
  const buckets = new Set<string>();
  for (const version of [...versions].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())) {
    const age = now - version.createdAt.getTime();
    if (age < DAY) {
      kept.add(version.id);
      continue;
    }
    if (age >= 90 * DAY) continue;
    const span = age < 7 * DAY ? HOUR : DAY;
    const bucket = `${span}:${Math.floor(version.createdAt.getTime() / span)}`;
    if (buckets.has(bucket)) continue;
    buckets.add(bucket);
    kept.add(version.id);
  }
  return kept;
}

/** Saves a state of a page body, with everyone who wrote in it since the version before, and thins out the older ones. */
export async function saveVersion(db: Db, input: { pageId: ID; state: Uint8Array; contributors: ID[] }): Promise<void> {
  const [page] = await db.select({ title: pages.title }).from(pages).where(eq(pages.id, input.pageId)).limit(1);
  if (!page) return;
  await db
    .insert(pageVersions)
    .values({ id: newId(), pageId: input.pageId, state: input.state, title: page.title, contributors: input.contributors });
  const versions = await db
    .select({ id: pageVersions.id, createdAt: pageVersions.createdAt })
    .from(pageVersions)
    .where(eq(pageVersions.pageId, input.pageId));
  const kept = versionsToKeep(versions, Date.now());
  const dropped = versions.filter((version) => !kept.has(version.id)).map((version) => version.id);
  if (dropped.length > 0) await db.delete(pageVersions).where(inArray(pageVersions.id, dropped));
}

/**
 * Asked before a body is saved: when the last version is old enough, the state stored until now,
 * which this save is about to replace. That state is what a version keeps: had it kept the state
 * being saved, what was written just before a change (a page emptied by mistake) would be in no version.
 * A page nobody has written in yet has nothing worth going back to.
 */
export async function stateToKeep(db: Db, pageId: ID): Promise<Uint8Array | null> {
  const [latest] = await db
    .select({ createdAt: pageVersions.createdAt })
    .from(pageVersions)
    .where(eq(pageVersions.pageId, pageId))
    .orderBy(desc(pageVersions.createdAt))
    .limit(1);
  if (latest && Date.now() - latest.createdAt.getTime() < VERSION_INTERVAL_MS) return null;
  const [stored] = await db
    .select({ state: pageDocs.state })
    .from(pageDocs)
    .where(and(eq(pageDocs.pageId, pageId), sql`btrim(${pageDocs.text}) <> ''`))
    .limit(1);
  return stored ? new Uint8Array(stored.state) : null;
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
      const writers = takeAuthors(page.id);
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
