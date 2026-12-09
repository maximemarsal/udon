import { formQuestions, isAnswered, newId, optionsOf, positionBetween, type ID, type PropValue, type View } from "@app/shared";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";
import type { Deps } from "../app";
import type { Db } from "../db";
import { pages, properties, views } from "../db/schema";
import { ApiError } from "../errors";
import { toProperty, toView } from "../mapping";
import { canWrite, isTrashed, loadChains, pageAccess } from "../permissions";
import { executeTx } from "../store";
import { clientAddress } from "./http";

/** Answers one address may send in a window: enough for a few people behind one connection, not for a flood. */
const PER_WINDOW = 10;
const WINDOW_MS = 10 * 60_000;
const FORM_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/**
 * The form a public link points to, while it may still be used: the link is on, the database is
 * out of the trash, and whoever published it may still add rows to it. Anything else answers as
 * a link that does not exist.
 */
async function publishedForm(db: Db, token: string) {
  if (!FORM_TOKEN.test(token)) return null;
  const [row] = await db
    .select()
    .from(views)
    .where(sql`${views.config}->>'formToken' = ${token}`)
    .limit(1);
  if (!row) return null;
  const view: View = toView(row);
  if (view.type !== "form" || view.config.formToken !== token || !view.config.formBy) return null;
  const found = await pageAccess(db, view.config.formBy, view.databaseId);
  if (!found || found.page.kind !== "database" || !canWrite(found.access)) return null;
  const chains = await loadChains(db, view.workspaceId, [view.databaseId]);
  if (isTrashed(chains, view.databaseId)) return null;
  const schema = (await db.select().from(properties).where(eq(properties.databaseId, view.databaseId))).map(toProperty);
  return { view, database: found.page, questions: formQuestions(view, schema), publisher: view.config.formBy };
}

/**
 * The public side of a form view: anyone holding its link reads its questions and sends answers,
 * each becoming a row of the database, added in the name of whoever published the form. Only
 * what the form asks is taken, and the rest of the database stays out of sight.
 */
export function registerFormRoutes(app: Hono, deps: Deps): void {
  const { db, hub } = deps;
  const sent = new Map<string, number[]>();

  app.get("/api/forms/:token", async (c) => {
    const form = await publishedForm(db, c.req.param("token"));
    if (!form) throw new ApiError(404, "Ce formulaire n'existe pas ou n'accepte plus de réponses.");
    return c.json({
      title: form.view.config.formTitle || form.database.title,
      description: form.view.config.formDescription ?? "",
      icon: form.database.icon,
      questions: form.questions.map(({ property, required }) => ({
        id: property.id,
        name: property.name,
        type: property.type,
        required,
        ...(property.type === "select" || property.type === "multi_select" || property.type === "status"
          ? { options: optionsOf(property.config).map((option) => ({ id: option.id, name: option.name, color: option.color })) }
          : {}),
      })),
    });
  });

  app.post("/api/forms/:token", async (c) => {
    const address = clientAddress(c, deps.config.trustProxy ?? false) ?? "unknown";
    const now = Date.now();
    const recent = (sent.get(address) ?? []).filter((time) => now - time < WINDOW_MS);
    if (recent.length >= PER_WINDOW) throw new ApiError(429, "Trop de réponses envoyées : réessayez dans quelques minutes.");
    const form = await publishedForm(db, c.req.param("token"));
    if (!form) throw new ApiError(404, "Ce formulaire n'existe pas ou n'accepte plus de réponses.");
    const body = z.object({ answers: z.record(z.string(), z.unknown()) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new ApiError(400, "Réponses invalides.");

    let title = "";
    const props: Record<ID, PropValue> = {};
    for (const { property, required } of form.questions) {
      const answer = body.data.answers[property.id] as PropValue | undefined;
      if (!isAnswered(answer)) {
        if (required) throw new ApiError(400, "Une réponse obligatoire manque.");
        continue;
      }
      if (property.type === "title") {
        if (typeof answer !== "string") throw new ApiError(400, "Réponses invalides.");
        title = answer.trim().slice(0, 2_000);
      } else props[property.id] = answer!;
    }

    const [last] = await db
      .select({ position: pages.position })
      .from(pages)
      .where(and(eq(pages.databaseId, form.database.id), isNull(pages.deletedAt)))
      .orderBy(desc(sql`${pages.position} collate "C"`))
      .limit(1);
    sent.set(address, [...recent, now]);
    // The values are checked as those of any row: a wrong one refuses the whole answer.
    await executeTx(db, hub, form.publisher, {
      workspaceId: form.view.workspaceId,
      txId: newId(),
      ops: [{ type: "page.create", id: newId(), parentId: form.database.id, kind: "page", title, position: positionBetween(last?.position ?? null, null), props }],
    });
    // Old entries go, so that the map does not grow with every address ever seen.
    if (sent.size > 10_000) for (const [key, times] of sent) if (times.every((time) => now - time >= WINDOW_MS)) sent.delete(key);
    return c.json({ ok: true }, 201);
  });
}
