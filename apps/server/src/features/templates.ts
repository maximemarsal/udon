import { createDatabaseOps, newId, OPTION_COLORS, positionBetween, positionsAfter, STATUS_GROUPS, treeChannel, type ID, type Op, type PageSummary } from "@app/shared";
import { MarkdownLimitError, markdownToBlocks, type Block } from "@app/shared/markdown";
import { blocksToDocState } from "@app/shared/ydoc";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";
import type { Deps } from "../app";
import { pageDocs, pages, pageTemplates } from "../db/schema";
import { ApiError } from "../errors";
import { canWrite, filterReadable, pageAccess } from "../permissions";
import { executeTx } from "../store";
import { createCopier } from "./duplicate";
import { idParam, jsonBody, requireUser, requireWorkspace } from "./http";
import { summaryColumns } from "./navigation";
import { bodyIndex, documentFromState } from "./text";

/** More than a gallery shows usefully. */
export const MAX_TEMPLATES = 200;

const name = z.string().trim().min(1).max(100);

/**
 * A page described in full, for the templates the application offers: its body in Markdown, and
 * possibly a database inside it, shown at the end of the body.
 */
const describedPage = z.object({
  title: z.string().max(500),
  icon: z.string().max(32).nullable(),
  markdown: z.string().max(100_000),
  database: z
    .object({
      title: z.string().max(500),
      titleName: name,
      viewName: name,
      properties: z
        .array(
          z.object({
            name,
            type: z.enum(["text", "number", "select", "multi_select", "status", "date", "checkbox", "url", "email", "phone", "person"]),
            options: z
              .array(z.object({ name, color: z.enum(OPTION_COLORS), group: z.enum(STATUS_GROUPS).optional() }))
              .max(30)
              .optional(),
          }),
        )
        .max(20),
    })
    .optional(),
});

const useInput = z.union([z.object({ pageId: z.string().uuid() }), z.object({ page: describedPage })]);


export function registerTemplateRoutes(app: Hono, deps: Deps): void {
  const { db, hub } = deps;
  const copy = createCopier(deps);
  /** Everyone of the workspace reads the list again. */
  const changed = (workspaceId: ID) => hub.emit(treeChannel(workspaceId), "templates", {});

  /** The page named in the route, that the person may change, and that is a page of its own (not a row). */
  const requireTemplateCandidate = async (userId: ID, workspaceId: ID, pageId: ID) => {
    const found = await pageAccess(db, userId, pageId);
    if (!found || found.page.workspaceId !== workspaceId || !canWrite(found.access)) throw new ApiError(404, "Page introuvable.");
    if (found.page.databaseId) throw new ApiError(400, "Une ligne de base a ses propres modèles, dans sa base.");
    return found.page;
  };

  // The templates of the workspace that the person may read, oldest first.
  app.get("/api/workspaces/:workspaceId/templates", async (c) => {
    const user = await requireUser(deps, c);
    const { workspaceId } = await requireWorkspace(deps, c, user.id);
    const rows = await db
      .select(summaryColumns)
      .from(pageTemplates)
      .innerJoin(pages, eq(pages.id, pageTemplates.pageId))
      .where(and(eq(pageTemplates.workspaceId, workspaceId), isNull(pages.deletedAt)))
      .orderBy(asc(pageTemplates.createdAt), asc(pageTemplates.pageId))
      .limit(MAX_TEMPLATES);
    const readable = new Set(await filterReadable(db, user.id, workspaceId, rows.map((row) => row.id), { live: true }));
    return c.json({ templates: rows.filter((row) => readable.has(row.id)) satisfies PageSummary[] });
  });

  // Offering a page as a template, or no longer, is for whoever may change it.
  app.put("/api/workspaces/:workspaceId/templates/:pageId", async (c) => {
    const user = await requireUser(deps, c);
    const { workspaceId, access } = await requireWorkspace(deps, c, user.id);
    if (!canWrite(access)) throw new ApiError(403, "Les invités ne peuvent pas ajouter de modèle.");
    const page = await requireTemplateCandidate(user.id, workspaceId, idParam(c, "pageId"));
    if (page.deletedAt) throw new ApiError(400, "Une page de la corbeille ne peut pas servir de modèle.");
    await db.transaction(async (trx) => {
      // Counted and added under one lock: two added at once do not both find room for one.
      await trx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`templates:${workspaceId}`}, 0))`);
      const [{ count } = { count: 0 }] = await trx.select({ count: sql<number>`count(*)::int` }).from(pageTemplates).where(eq(pageTemplates.workspaceId, workspaceId));
      if (count >= MAX_TEMPLATES) throw new ApiError(409, "Cet espace a déjà 200 modèles : retirez-en un d'abord.");
      await trx.insert(pageTemplates).values({ pageId: page.id, workspaceId, addedBy: user.id }).onConflictDoNothing();
    });
    changed(workspaceId);
    return c.json({ ok: true });
  });

  app.delete("/api/workspaces/:workspaceId/templates/:pageId", async (c) => {
    const user = await requireUser(deps, c);
    const { workspaceId, access } = await requireWorkspace(deps, c, user.id);
    // Whoever may offer a template may take it back, and nobody else.
    if (!canWrite(access)) throw new ApiError(403, "Les invités ne peuvent pas retirer de modèle.");
    const page = await requireTemplateCandidate(user.id, workspaceId, idParam(c, "pageId"));
    await db.delete(pageTemplates).where(eq(pageTemplates.pageId, page.id));
    changed(workspaceId);
    return c.json({ ok: true });
  });

  // A new page at the end of the top level, copied from a template of the workspace or described in full.
  app.post("/api/workspaces/:workspaceId/templates/use", async (c) => {
    const user = await requireUser(deps, c);
    const { workspaceId, access } = await requireWorkspace(deps, c, user.id);
    if (!canWrite(access)) throw new ApiError(403, "Vous n'avez pas le droit d'ajouter une page à cet endroit.");
    const input = await jsonBody(c, useInput);

    if ("pageId" in input) {
      const [offered] = await db.select({ pageId: pageTemplates.pageId }).from(pageTemplates).where(and(eq(pageTemplates.pageId, input.pageId), eq(pageTemplates.workspaceId, workspaceId)));
      if (!offered) throw new ApiError(404, "Modèle introuvable.");
      const { pageId, changes } = await copy(user.id, input.pageId, "top");
      return c.json({ pageId, changes }, 201);
    }

    const { page } = input;
    let blocks: Block[];
    try {
      blocks = markdownToBlocks(page.markdown);
    } catch (error) {
      if (error instanceof MarkdownLimitError) throw new ApiError(422, "Ce texte est trop long ou trop imbriqué pour une page.");
      throw error;
    }
    const [last] = await db
      .select({ position: pages.position })
      .from(pages)
      .where(and(eq(pages.workspaceId, workspaceId), isNull(pages.parentId)))
      .orderBy(desc(sql`${pages.position} collate "C"`))
      .limit(1);
    const pageId = newId();
    const ops: Op[] = [
      { type: "page.create", id: pageId, parentId: null, kind: "page", title: page.title, position: positionBetween(last?.position ?? null, null), ...(page.icon ? { icon: page.icon } : {}) },
    ];
    if (page.database) {
      const { database } = page;
      const created = createDatabaseOps({ parentId: pageId, position: positionBetween(null, null), title: database.title, titlePropertyName: database.titleName, viewName: database.viewName });
      ops.push(...created.ops);
      const positions = positionsAfter(created.ops.find((op) => op.type === "property.create")!.position, database.properties.length);
      database.properties.forEach((property, index) => {
        const options = property.options?.map((option) => ({ id: newId(), ...option }));
        ops.push({
          type: "property.create",
          id: newId(),
          databaseId: created.databaseId,
          name: property.name,
          propertyType: property.type,
          position: positions[index]!,
          ...(options ? { config: { options } } : {}),
        });
      });
      // The database shows where the body ends, as one inserted from the editor.
      blocks.push({ type: "databaseBlock", attrs: { databaseId: created.databaseId } });
    }
    const state = blocksToDocState(blocks);
    const { changes } = await executeTx(db, hub, user.id, { workspaceId, txId: newId(), ops }, async (trx) => {
      await trx.insert(pageDocs).values({ pageId, state, ...bodyIndex(documentFromState(state)) });
    });
    return c.json({ pageId, changes }, 201);
  });
}
