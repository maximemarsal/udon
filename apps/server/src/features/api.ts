import {
  createValueContext,
  emptyRecords,
  formatUniqueId,
  getPropertyDef,
  InvalidValueError,
  isDateValue,
  isIdList,
  newId,
  optionsOf,
  positionBetween,
  readValue,
  type ID,
  type Op,
  type Page,
  type Property,
  type PropValue,
  type Role,
} from "@app/shared";
import { MarkdownLimitError, markdownToBlocks } from "@app/shared/markdown";
import { blocksToDocState } from "@app/shared/ydoc";
import { and, eq, isNull, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import * as Y from "yjs";
import { z } from "zod";
import type { Deps } from "../app";
import { apiKeys, pageDocs, pages, properties as propertiesTable } from "../db/schema";
import { ApiError } from "../errors";
import { toProperty } from "../mapping";
import { canRead, canWrite, isTrashed, loadChains, memberRole, pageAccess } from "../permissions";
import { databaseSnapshot, databaseRows, executeTx, workspaceSnapshot } from "../store";
import { takeAuthors } from "./documents";
import { saveVersion } from "./history";
import { API_KEY_PREFIX, hashKey } from "./integrations";
import { bodyIndex, bodyText, documentFromState, replaceBody } from "./text";

/**
 * The REST API, for scripts and automations: `/api/v1`, with a key in `Authorization: Bearer`.
 * A key acts as the person who created it, in its workspace, with what that person may do there
 * now. Values of database rows are read and written by property name, options by their name.
 */

interface KeyContext {
  userId: ID;
  workspaceId: ID;
  role: Role;
}

type Env = { Variables: { key: KeyContext } };

/** A refusal about one field of the request, named so that the caller knows which. */
export class ApiFieldError extends ApiError {
  constructor(
    status: 400 | 422,
    message: string,
    readonly field: string,
  ) {
    super(status, message);
  }
}

/** How often the last use of a key is written down, at most: not on every request. */
const LAST_USED_EVERY_MS = 60_000;
/**
 * Requests one key may make in a minute: enough for any script, not for one gone wild. A bucket
 * that refills at this pace, holding at most a minute's worth: no burst past it at the turn of a minute.
 */
export const API_REQUESTS_PER_MINUTE = 600;
const MAX_MARKDOWN = 500_000;
/** Values a person cannot write: computed from the row or from other values. */
const READ_ONLY = new Set<Property["type"]>(["formula", "rollup", "created_time", "created_by", "last_edited_time", "last_edited_by", "unique_id", "button", "files"]);
/** Values computed from other rows than the row itself, which this API does not compute. */
const NOT_EXPOSED = new Set<Property["type"]>(["formula", "rollup", "button"]);

const icon = z.string().max(64).nullable();
const propertyInput = z.record(z.string().min(1).max(200), z.unknown());
// Strict: a field misspelt (`parentID`) is refused, not ignored, which would put the page elsewhere.
const createInput = z.strictObject({
  parentId: z.uuid().nullable().default(null),
  title: z.string().max(2_000).default(""),
  icon: icon.optional(),
  properties: propertyInput.optional(),
  markdown: z.string().max(MAX_MARKDOWN).optional(),
});
const updateInput = z.strictObject({
  title: z.string().max(2_000).optional(),
  icon: icon.optional(),
  properties: propertyInput.optional(),
  markdown: z.string().max(MAX_MARKDOWN).optional(),
});

/** The body of a request as the schema reads it; refused naming the first field at fault. */
async function bodyOf<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const field = issue?.code === "unrecognized_keys" ? issue.keys[0] : issue?.path.join(".");
  throw field ? new ApiFieldError(400, "Requête invalide.", field) : new ApiError(400, "Requête invalide.");
}

function kindOf(page: Page): "page" | "database" | "row" {
  return page.kind === "database" ? "database" : page.databaseId ? "row" : "page";
}

/** A value as a script reads it: options by their name, dates as `{ start, end }`, people and pages by id. */
function valueOut(page: Page, property: Property): unknown {
  const value = readValue(page, property, createValueContext(emptyRecords()));
  switch (property.type) {
    case "select":
    case "status":
      return typeof value === "string" ? (optionsOf(property.config).find((option) => option.id === value)?.name ?? null) : null;
    case "multi_select":
      return isIdList(value) ? value.map((id) => optionsOf(property.config).find((option) => option.id === id)?.name).filter(Boolean) : [];
    case "unique_id":
      return formatUniqueId(value, property.config) || null;
    default:
      return value;
  }
}

/** The stored value of what a script sends for a property. Throws, naming the property, if it does not fit. */
function valueIn(input: unknown, property: Property): PropValue {
  const field = `properties.${property.name}`;
  if (READ_ONLY.has(property.type)) throw new ApiFieldError(422, "Cette propriété ne peut pas être modifiée.", field);
  const option = (name: unknown) => {
    if (typeof name !== "string") throw new ApiFieldError(422, "Valeur invalide pour cette propriété.", field);
    const found = optionsOf(property.config).find((candidate) => candidate.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (!found) throw new ApiFieldError(422, "Cette option n'existe pas dans la propriété.", field);
    return found.id;
  };
  let value: unknown = input;
  if (input !== null && input !== undefined) {
    if (property.type === "select" || property.type === "status") value = option(input);
    else if (property.type === "multi_select") value = Array.isArray(input) ? input.map(option) : [option(input)];
    else if (property.type === "date" && typeof input === "string") value = { start: input };
  }
  try {
    const normalized = getPropertyDef(property.type)?.normalize(value ?? null, property.config) ?? null;
    if (property.type === "date" && normalized !== null && !isDateValue(normalized)) throw new InvalidValueError("date");
    return normalized;
  } catch (error) {
    if (error instanceof InvalidValueError) throw new ApiFieldError(422, "Valeur invalide pour cette propriété.", field);
    throw error;
  }
}

export function registerApiRoutes(app: Hono, deps: Deps): void {
  const { db, hub } = deps;
  const api = new Hono<Env>();
  /** What each key may still send, counted in memory: a restart fills the buckets again. */
  const buckets = new Map<ID, { tokens: number; at: number }>();
  let lastSweep = Date.now();

  api.use("*", async (c, next) => {
    const key = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
    if (!key?.startsWith(API_KEY_PREFIX)) throw new ApiError(401, "Clé d'API manquante ou invalide.");
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.hash, hashKey(key))).limit(1);
    if (!row) throw new ApiError(401, "Clé d'API manquante ou invalide.");
    const now = Date.now();
    const perMs = API_REQUESTS_PER_MINUTE / 60_000;
    if (now - lastSweep > 60_000) {
      // A bucket idle for a minute is full again: forgotten, so the map stays as small as the keys in use.
      for (const [id, entry] of buckets) if (now - entry.at >= 60_000) buckets.delete(id);
      lastSweep = now;
    }
    const bucket = buckets.get(row.id) ?? { tokens: API_REQUESTS_PER_MINUTE, at: now };
    bucket.tokens = Math.min(API_REQUESTS_PER_MINUTE, bucket.tokens + (now - bucket.at) * perMs);
    bucket.at = now;
    buckets.set(row.id, bucket);
    if (bucket.tokens < 1) {
      c.header("Retry-After", String(Math.ceil((1 - bucket.tokens) / perMs / 1000)));
      throw new ApiError(429, "Trop de requêtes avec cette clé : réessayez dans une minute.");
    }
    bucket.tokens -= 1;
    // The key speaks for its creator only while they belong to the workspace.
    const role = await memberRole(db, row.userId, row.workspaceId);
    if (!role) throw new ApiError(401, "Cette clé d'API ne donne plus accès à son espace.");
    if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > LAST_USED_EVERY_MS) {
      await db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, row.id));
    }
    c.set("key", { userId: row.userId, workspaceId: row.workspaceId, role });
    await next();
  });

  const origin = (c: Context) => deps.config.appUrl ?? new URL(c.req.url).origin;

  /** A page of the key's workspace the key may read. Unreadable, elsewhere and missing look the same. */
  const readable = async (c: Context<Env>, id: string | undefined) => {
    const parsed = z.uuid().safeParse(id);
    const key = c.get("key");
    const found = parsed.success ? await pageAccess(db, key.userId, parsed.data) : null;
    if (!found || found.page.workspaceId !== key.workspaceId || !canRead(found.access)) throw new ApiError(404, "Page introuvable.");
    return found;
  };

  const propertiesOf = async (databaseId: ID): Promise<Property[]> =>
    (await db.select().from(propertiesTable).where(eq(propertiesTable.databaseId, databaseId))).map(toProperty).sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0));

  /**
   * Which of these pages are in the trash, themselves or inside a page that is: what a page holds goes
   * to the trash with it, though only the page itself carries the date.
   */
  const trashedAmong = async (workspaceId: ID, ids: ID[]): Promise<Set<ID>> => {
    const chains = await loadChains(db, workspaceId, ids);
    return new Set(ids.filter((id) => isTrashed(chains, id)));
  };

  const pageOut = (c: Context, page: Page, trashed: boolean, props?: Property[]) => ({
    id: page.id,
    object: kindOf(page),
    parentId: page.parentId,
    databaseId: page.databaseId,
    title: page.title,
    icon: page.icon,
    url: `${origin(c)}/p/${page.id}`,
    createdAt: page.createdAt,
    createdBy: page.createdBy,
    updatedAt: page.updatedAt,
    updatedBy: page.updatedBy,
    trashed,
    ...(props ? { properties: Object.fromEntries(props.filter((property) => !NOT_EXPOSED.has(property.type)).map((property) => [property.name, valueOut(page, property)])) } : {}),
  });

  /** The stored values for what a script sends by property name; the title property sets the title. */
  const propsIn = (input: Record<string, unknown>, props: Property[]): { props: Record<ID, PropValue>; title?: string } => {
    const result: { props: Record<ID, PropValue>; title?: string } = { props: {} };
    for (const [name, value] of Object.entries(input)) {
      const property = props.find((candidate) => candidate.name === name) ?? props.find((candidate) => candidate.name.toLowerCase() === name.toLowerCase());
      if (!property) throw new ApiFieldError(422, "Aucune propriété ne porte ce nom.", `properties.${name}`);
      if (property.type === "title") {
        if (value !== null && typeof value !== "string") throw new ApiFieldError(422, "Valeur invalide pour cette propriété.", `properties.${name}`);
        result.title = value ?? "";
      } else result.props[property.id] = valueIn(value, property);
    }
    return result;
  };

  /** The body of a page as plain text: what people have open is ahead of what is stored. */
  const textOf = async (pageId: ID): Promise<string> => {
    const live = deps.collab.hocuspocus.documents.get(`page.${pageId}`);
    if (live) return bodyText(live);
    const [stored] = await db.select({ state: pageDocs.state }).from(pageDocs).where(eq(pageDocs.pageId, pageId)).limit(1);
    return stored ? bodyText(documentFromState(new Uint8Array(stored.state))) : "";
  };

  /** The body a Markdown text describes, refused before anything is written when it is past the limits. */
  const stateOf = (markdown: string): Uint8Array => {
    try {
      return blocksToDocState(markdownToBlocks(markdown));
    } catch (error) {
      if (error instanceof MarkdownLimitError) throw new ApiFieldError(422, "Ce texte est trop long ou trop imbriqué pour une page.", "markdown");
      throw error;
    }
  };

  api.get("/me", async (c) => {
    const key = c.get("key");
    return c.json({ userId: key.userId, workspaceId: key.workspaceId, role: key.role });
  });

  // Pages and databases the key may read, rows left out: they are listed with their database.
  api.get("/pages", async (c) => {
    const key = c.get("key");
    const snapshot = await workspaceSnapshot(db, key.workspaceId, { userId: key.userId, role: key.role });
    const parent = c.req.query("parentId");
    const listed = snapshot.pages.filter((page) => !page.databaseId && (parent === undefined || page.parentId === (parent === "" ? null : parent)));
    const trashed = await trashedAmong(key.workspaceId, listed.map((page) => page.id));
    return c.json({ pages: listed.filter((page) => !trashed.has(page.id)).map((page) => pageOut(c, page, false)) });
  });

  api.get("/pages/:pageId", async (c) => {
    const { page } = await readable(c, c.req.param("pageId"));
    const props = page.databaseId ? await propertiesOf(page.databaseId) : undefined;
    const trashed = (await trashedAmong(page.workspaceId, [page.id])).has(page.id);
    return c.json({ page: { ...pageOut(c, page, trashed, props), text: page.kind === "database" ? "" : await textOf(page.id) } });
  });

  /** Creates a page, or a row when the parent is a database, with its body written from Markdown. */
  const create = async (c: Context<Env>, input: z.infer<typeof createInput>) => {
    const key = c.get("key");
    let props: Property[] = [];
    if (input.parentId) {
      const { page: parent } = await readable(c, input.parentId);
      if (parent.databaseId) throw new ApiFieldError(422, "Une ligne de base ne contient pas d'autres pages.", "parentId");
      if (parent.kind === "database") props = await propertiesOf(parent.id);
    }
    if (input.properties && props.length === 0) throw new ApiFieldError(422, "Seules les lignes d'une base ont des propriétés.", "properties");
    const values = propsIn(input.properties ?? {}, props);
    const [last] = await db
      .select({ position: sql<string | null>`max(${pages.position} collate "C")` })
      .from(pages)
      .where(and(eq(pages.workspaceId, key.workspaceId), input.parentId ? eq(pages.parentId, input.parentId) : isNull(pages.parentId)));
    const id = newId();
    const op: Op = {
      type: "page.create",
      id,
      parentId: input.parentId,
      kind: "page",
      title: values.title ?? input.title,
      position: positionBetween(last?.position ?? null, null),
      ...(input.icon !== undefined ? { icon: input.icon } : {}),
      ...(Object.keys(values.props).length ? { props: values.props } : {}),
    };
    const state = input.markdown ? stateOf(input.markdown) : null;
    const { changes } = await executeTx(db, hub, key.userId, { workspaceId: key.workspaceId, txId: newId(), ops: [op] }, async (trx) => {
      if (state) await trx.insert(pageDocs).values({ pageId: id, state, ...bodyIndex(documentFromState(state)) });
    });
    const created = changes.find((change) => change.entity === "page" && change.id === id)!.record as Page;
    return c.json({ page: { ...pageOut(c, created, false, props.length ? props : undefined), text: state ? await textOf(id) : "" } }, 201);
  };

  api.post("/pages", async (c) => create(c, await bodyOf(c, createInput)));

  api.patch("/pages/:pageId", async (c) => {
    const key = c.get("key");
    const { page, access } = await readable(c, c.req.param("pageId"));
    if (!canWrite(access)) throw new ApiError(403, "Vous n'avez pas le droit de modifier cette page.");
    const input = await bodyOf(c, updateInput);
    if ((await trashedAmong(page.workspaceId, [page.id])).has(page.id)) throw new ApiError(409, "Cette page est dans la corbeille : restaurez-la pour la modifier.");
    const props = page.databaseId ? await propertiesOf(page.databaseId) : [];
    if (input.properties && !page.databaseId) throw new ApiFieldError(422, "Seules les lignes d'une base ont des propriétés.", "properties");
    if (input.markdown !== undefined && page.kind === "database") throw new ApiFieldError(422, "Une base n'a pas de texte.", "markdown");
    const values = propsIn(input.properties ?? {}, props);
    // Read before anything is written: a text refused changes nothing, title included.
    const source = input.markdown !== undefined ? documentFromState(stateOf(input.markdown)) : null;
    const title = values.title ?? input.title;
    const ops: Op[] = [];
    if (title !== undefined || input.icon !== undefined) {
      ops.push({ type: "page.update", id: page.id, patch: { ...(title !== undefined ? { title } : {}), ...(input.icon !== undefined ? { icon: input.icon } : {}) } });
    }
    if (Object.keys(values.props).length) ops.push({ type: "page.setProps", id: page.id, props: values.props });
    let current = page;
    if (ops.length) {
      const { changes } = await executeTx(db, hub, key.userId, { workspaceId: key.workspaceId, txId: newId(), ops });
      current = (changes.findLast((change) => change.entity === "page" && change.id === page.id)?.record as Page | undefined) ?? page;
    }
    if (source) {
      // An edit of the live document, seen by whoever has the page open; what it replaces is kept as a version.
      const connection = await deps.collab.hocuspocus.openDirectConnection(`page.${page.id}`, { userId: key.userId });
      try {
        if (!connection.document) throw new ApiError(409, "Cette page ne peut pas être modifiée pour le moment.");
        const writers = takeAuthors(page.id);
        await saveVersion(db, { pageId: page.id, state: Y.encodeStateAsUpdate(connection.document), contributors: writers.length > 0 ? writers : [key.userId] });
        await connection.transact((document) => replaceBody(document, source));
      } finally {
        await connection.disconnect();
      }
    }
    return c.json({ page: { ...pageOut(c, current, false, page.databaseId ? props : undefined), text: current.kind === "database" ? "" : await textOf(page.id) } });
  });

  // To the trash, from which it can be restored for thirty days.
  api.delete("/pages/:pageId", async (c) => {
    const key = c.get("key");
    const { page } = await readable(c, c.req.param("pageId"));
    if (page.deletedAt === null) await executeTx(db, hub, key.userId, { workspaceId: key.workspaceId, txId: newId(), ops: [{ type: "page.trash", id: page.id }] });
    return c.json({ ok: true });
  });

  const readableDatabase = async (c: Context<Env>) => {
    const { page } = await readable(c, c.req.param("databaseId"));
    if (page.kind !== "database") throw new ApiError(404, "Base introuvable.");
    return page;
  };

  api.get("/databases/:databaseId", async (c) => {
    const database = await readableDatabase(c);
    const props = await propertiesOf(database.id);
    const trashed = (await trashedAmong(database.workspaceId, [database.id])).has(database.id);
    return c.json({
      database: {
        ...pageOut(c, database, trashed),
        properties: props.map((property) => ({
          id: property.id,
          name: property.name,
          type: property.type,
          readOnly: READ_ONLY.has(property.type),
          ...(["select", "multi_select", "status"].includes(property.type) ? { options: optionsOf(property.config).map((option) => option.name) } : {}),
        })),
      },
    });
  });

  // Rows a page at a time (up to 2,000), in the order of the database; `cursor` comes from the previous answer.
  api.get("/databases/:databaseId/rows", async (c) => {
    const database = await readableDatabase(c);
    const cursor = c.req.query("cursor");
    const [props, found] = await Promise.all([propertiesOf(database.id), cursor ? databaseRows(db, database.id, cursor) : databaseSnapshot(db, database)]);
    const rows = found.rows.filter((row) => !row.template);
    // A row is in the trash on its own, or with its database.
    const databaseTrashed = (await trashedAmong(database.workspaceId, [database.id])).has(database.id);
    return c.json({ rows: rows.map((row) => pageOut(c, row, databaseTrashed || row.deletedAt !== null, props)), nextCursor: found.next });
  });

  api.post("/databases/:databaseId/rows", async (c) => {
    const database = await readableDatabase(c);
    return create(c, { ...(await bodyOf(c, createInput.omit({ parentId: true }))), parentId: database.id });
  });

  api.all("*", () => {
    throw new ApiError(404, "Introuvable.");
  });

  app.route("/api/v1", api);
}
