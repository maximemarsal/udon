import { foldText, type ID, type SearchHit } from "@app/shared";
import { and, asc, desc, eq, isNull, not, sql, type SQL } from "drizzle-orm";
import type { Hono } from "hono";
import type { Deps } from "../app";
import { pageDocs, pages } from "../db/schema";
import { firstReadable } from "../store";
import { requireUser, requireWorkspace } from "./http";

const MAX_HITS = 30;
const EXCERPT_RADIUS = 60;

const ACCENTED = "àáâãäåçèéêëìíîïñòóôõöùúûüýÿ";
const PLAIN = "aaaaaaceeeeiiiinooooouuuuyy";
// Capitals are listed too: under the "C" locale, `lower` leaves accented capitals as they are.
const FROM = ACCENTED + ACCENTED.toUpperCase();
const TO = PLAIN + PLAIN;

/** The database-side twin of `foldText`: lower case, common accents removed. Needs no extension. */
function folded(column: SQL | typeof pages.title | typeof pageDocs.text): SQL {
  return sql`translate(lower(${column}), ${FROM}, ${TO})`;
}

const hitColumns = {
  id: pages.id,
  title: pages.title,
  icon: pages.icon,
  kind: pages.kind,
  parentId: pages.parentId,
  databaseId: pages.databaseId,
};

/**
 * The passage around the first match, cut out by the database: only it travels, not the whole text
 * of every page looked at. Folding keeps each character in its place, so the match found in the
 * folded text is at the same place in the text itself.
 */
function excerptColumns(needle: string) {
  const at = sql`strpos(${folded(pageDocs.text)}, ${needle})`;
  const start = sql`greatest(1, ${at} - ${EXCERPT_RADIUS})`;
  return {
    passage: sql<string>`substr(${pageDocs.text}, ${start}, ${at} - ${start} + ${needle.length + EXCERPT_RADIUS})`,
    cutBefore: sql<boolean>`${start} > 1`,
    cutAfter: sql<boolean>`${at} + ${needle.length + EXCERPT_RADIUS} <= length(${pageDocs.text})`,
  };
}

function excerptOf(row: { passage: string; cutBefore: boolean; cutAfter: boolean }): string {
  const passage = row.passage.replace(/\s+/g, " ").trim();
  return `${row.cutBefore ? "…" : ""}${passage}${row.cutAfter ? "…" : ""}`;
}

export function registerSearchRoutes(app: Hono, deps: Deps): void {
  const { db } = deps;

  app.get("/api/workspaces/:workspaceId/search", async (c) => {
    const user = await requireUser(deps, c);
    const { workspaceId } = await requireWorkspace(deps, c, user.id);
    const needle = foldText((c.req.query("q") ?? "").trim().slice(0, 200));
    if (needle === "") return c.json({ hits: [] satisfies SearchHit[] });
    const escaped = needle.replace(/[\\%_]/g, "\\$&");
    // Templates are looked for in the menu that makes rows from them, not among pages and rows.
    const live = and(eq(pages.workspaceId, workspaceId), isNull(pages.deletedAt), eq(pages.template, false));
    const inTitle = sql`${folded(pages.title)} like ${`%${escaped}%`}`;
    const reader = { userId: user.id, workspaceId };

    // Titles first, those that start with the words first: the order results are shown in.
    const byTitle = await firstReadable(db, reader, MAX_HITS, (offset, size) =>
      db
        .select(hitColumns)
        .from(pages)
        .where(and(live, inTitle))
        .orderBy(desc(sql`${folded(pages.title)} like ${`${escaped}%`}`), asc(pages.title), asc(pages.id))
        .limit(size)
        .offset(offset),
      // Nothing a person cannot open may show in their results, not even a title; nor what sits in the trash.
      { live: true },
    );
    const byBody = await firstReadable(db, reader, MAX_HITS - byTitle.length, (offset, size) =>
      db
        .select({ ...hitColumns, ...excerptColumns(needle) })
        .from(pageDocs)
        .innerJoin(pages, eq(pages.id, pageDocs.pageId))
        .where(and(live, not(inTitle), sql`${folded(pageDocs.text)} like ${`%${escaped}%`}`))
        .orderBy(asc(pages.title), asc(pages.id))
        .limit(size)
        .offset(offset),
      { live: true },
    );

    const titled = new Set(byTitle.map((row) => row.id));
    const excerpts = new Map(byBody.map((row) => [row.id, excerptOf(row)]));
    const rank = (page: { id: ID; title: string }) => {
      if (!titled.has(page.id)) return 2;
      return foldText(page.title).startsWith(needle) ? 0 : 1;
    };
    const hits: SearchHit[] = [...byTitle, ...byBody]
      .sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title))
      .slice(0, MAX_HITS)
      .map((page) => ({
        page: { id: page.id, title: page.title, icon: page.icon, kind: page.kind, parentId: page.parentId, databaseId: page.databaseId },
        excerpt: excerpts.get(page.id) ?? null,
      }));
    return c.json({ hits });
  });
}
