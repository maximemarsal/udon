import {
  applyFormat,
  emptyRecords,
  isDateValue,
  newId,
  positionBetween,
  resolveAccess,
  treeChannel,
  type Change,
  type ID,
  type Page,
  type PageAccess,
  type Property,
  type Role,
} from "@app/shared";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Hono } from "hono";
import * as Y from "yjs";
import type { Deps } from "../app";
import type { DbTx } from "../db";
import { pageDocs, pages, properties, views } from "../db/schema";
import { ApiError } from "../errors";
import { toPage, toProperty, toView } from "../mapping";
import { accessOf, canRead, canShare, canWrite, isAdmin, isTrashed, loadChains, memberRole, pageAccess } from "../permissions";
import { commitRecords, type DirectWrite } from "../store";
import { idParam, requireUser } from "./http";
import { bodyIndex, copyOfBody, documentFromState, eachBodyNode } from "./text";
import { syncBodyReminders } from "./reminder-sync";

/** A copy is one transaction: beyond this many pages and rows it would hold the workspace for too long. */
const MAX_COPIED_PAGES = 2_000;
const CHUNK = 500;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const UUID_ONLY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type IdMap = ReadonlyMap<ID, ID>;

/**
 * Points everything that names a copied record at its copy: ids used as values, as keys, or inside
 * an address. Ids of what was not copied are left alone, so a link to the outside still leads there.
 * Returns the value itself when nothing in it changed.
 */
function repoint<T>(value: T, ids: IdMap): T {
  if (typeof value === "string") return value.replace(UUID, (id) => ids.get(id.toLowerCase()) ?? id) as T;
  if (Array.isArray(value)) {
    const next = value.map((item) => repoint(item, ids));
    return (next.some((item, index) => item !== value[index]) ? next : value) as T;
  }
  if (value !== null && typeof value === "object") {
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const nextKey = repoint(key, ids);
      const nextItem = repoint(item, ids);
      changed ||= nextKey !== key || nextItem !== item;
      next[nextKey] = nextItem;
    }
    return (changed ? next : value) as T;
  }
  return value;
}

/** A copy of a page body where links follow the copies, and passages no longer carry discussions that were not copied. */
function copyBody(source: Y.Doc, ids: IdMap, userId: ID): { document: Y.Doc; reminds: boolean } {
  const copy = copyOfBody(source);
  let reminds = false;
  copy.transact(() => {
    eachBodyNode(copy, (node) => {
      if (node instanceof Y.XmlElement) {
        for (const [name, value] of Object.entries(node.getAttributes() as Record<string, unknown>)) {
          const next = repoint(value, ids);
          if (next !== value) node.setAttribute(name, next as string);
        }
        // A day mentioned with a reminder reminds whoever made the copy, as the dates of its rows do.
        if (node.nodeName === "mention" && node.getAttribute("kind") === "date" && node.getAttribute("remind") != null) {
          node.setAttribute("remindBy", userId);
          reminds = true;
        }
        return;
      }
      let index = 0;
      for (const part of node.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
        const length = typeof part.insert === "string" ? part.insert.length : 1;
        const marks: Record<string, unknown> = {};
        for (const [name, value] of Object.entries(part.attributes ?? {})) {
          // Overlapping discussions are stored under "comment--<hash>".
          if (name === "comment" || name.startsWith("comment--")) marks[name] = null;
          else if (repoint(value, ids) !== value) marks[name] = repoint(value, ids);
        }
        if (Object.keys(marks).length > 0) node.format(index, length, marks);
        index += length;
      }
    });
  });
  return { document: copy, reminds };
}

/** The database blocks of the bodies that show a database through a link of their own. */
function linkedBlocks(bodies: Iterable<Y.Doc>): { databaseId: ID; linkId: ID }[] {
  const found: { databaseId: ID; linkId: ID }[] = [];
  for (const body of bodies) {
    eachBodyNode(body, (node) => {
      if (!(node instanceof Y.XmlElement) || node.nodeName !== "databaseBlock") return;
      const [databaseId, linkId] = [node.getAttribute("databaseId"), node.getAttribute("linkId")];
      if (typeof databaseId === "string" && typeof linkId === "string" && UUID_ONLY.test(databaseId) && UUID_ONLY.test(linkId)) {
        found.push({ databaseId: databaseId.toLowerCase(), linkId: linkId.toLowerCase() });
      }
    });
  }
  return found;
}

/**
 * A copy is shared as its original is: it lands beside it, under the same pages, so the same people
 * reach it, and nobody kept out of the original finds the copy open to them. Only the public link
 * stays with the original: publishing the copy is a choice of its own.
 */
function accessOfCopy(access: PageAccess | null): PageAccess | null {
  if (!access) return null;
  const { publicToken: _link, ...settings } = access;
  return { ...settings, grants: { ...settings.grants }, publicToken: null };
}

/** Settings that give `userId` full access, the rest as it was. */
function withOwner(access: PageAccess | null, userId: ID): PageAccess {
  const base = access ?? { restricted: false, grants: {}, publicToken: null };
  return { ...base, grants: { ...base.grants, [userId]: "full" } };
}

/** The page and everything inside it that is not in the trash and that the person may read. */
async function readableSubtree(trx: DbTx, source: Page, userId: ID, role: Role): Promise<Page[]> {
  const found: Page[] = [source];
  const chains = await loadChains(trx, source.workspaceId, [source.id]);
  const byId = new Map<ID, Page>([[source.id, source]]);
  const lookup = (id: ID) => byId.get(id) ?? chains.get(id);
  for (let frontier = [source.id]; frontier.length > 0; ) {
    const next: ID[] = [];
    for (let offset = 0; offset < frontier.length; offset += CHUNK) {
      const rows = await trx
        .select()
        .from(pages)
        .where(
          and(
            eq(pages.workspaceId, source.workspaceId),
            inArray(pages.parentId, frontier.slice(offset, offset + CHUNK)),
            isNull(pages.deletedAt),
          ),
        );
      for (const row of rows) {
        const page = toPage(row);
        byId.set(page.id, page);
        // What is inside a page the person cannot read is not looked at, even if shared with them separately.
        if (!isAdmin(role) && !canRead(accessOf(lookup, page.id, userId, role))) continue;
        found.push(page);
        next.push(page.id);
      }
      if (found.length > MAX_COPIED_PAGES) {
        throw new ApiError(413, `Trop d'éléments à dupliquer d'un coup : la limite est de ${MAX_COPIED_PAGES} pages et lignes.`);
      }
    }
    frontier = next;
  }
  return found;
}

/**
 * Where a copy goes: beside its original ("Dupliquer"), at the end of its database as a new row made
 * from a row template, or at the end of the top level as a new page made from a page template.
 */
export type Placement = "beside" | "row" | "top";

/** Copies pages with everything inside them; see `copy`. */
export function createCopier(deps: Deps) {
  const { db, hub } = deps;

  /** The body of a page as it is now: what people have open is ahead of what is stored. */
  const liveBody = (pageId: ID, stored: Uint8Array | undefined): Y.Doc | null => {
    const open = deps.collab.hocuspocus.documents.get(`page.${pageId}`);
    return open ?? (stored ? documentFromState(stored) : null);
  };

  /** With "row", the source is a template, and the copy a new row of its database, made from it. */
  const copy = async (trx: DbTx, sourceId: ID, userId: ID, rootId: ID, placement: Placement): Promise<DirectWrite> => {
    const asRow = placement === "row";
    const atTop = placement === "top";
    const found = await pageAccess(trx, userId, sourceId);
    if (!found || !canRead(found.access)) throw new ApiError(404, "Page introuvable.");
    const source = found.page;
    if (asRow && !source.template) throw new ApiError(400, "Cette page n'est pas un modèle.");
    const role = await memberRole(trx, userId, source.workspaceId);
    if (!role) throw new ApiError(404, "Page introuvable.");
    const sourceChain = await loadChains(trx, source.workspaceId, [source.id]);
    if (isTrashed(sourceChain, source.id)) {
      throw new ApiError(400, "Une page dans la corbeille ne peut pas être dupliquée.");
    }
    if (atTop && source.databaseId) throw new ApiError(400, "Une ligne de base ne peut pas servir de modèle de page.");
    // The copy lands next to the original, or at the top level: the person must be allowed to add a page there.
    const parentId = atTop ? null : source.parentId;
    const destination = parentId ? await pageAccess(trx, userId, parentId) : null;
    if (parentId ? !destination || !canWrite(destination.access) : role === "guest") {
      throw new ApiError(403, "Vous n'avez pas le droit d'ajouter une page à cet endroit.");
    }

    // A page made from a template is a new page of the top level, which every member sees. Made from
    // one that members do not all see (in a closed teamspace, under a restricted page), it is the
    // maker's alone: nobody kept out of the original finds its content open to them.
    const hidden = atTop && !canRead(resolveAccess((id) => sourceChain.get(id), source.id, "", "member"));
    const originals = await readableSubtree(trx, source, userId, role);
    const now = new Date().toISOString();
    const ids = new Map<ID, ID>(originals.map((page) => [page.id, page.id === source.id ? rootId : newId()]));
    const before = emptyRecords();
    const after = emptyRecords();

    // Schema and views of every database inside the copy. A row copied alone stays in its database.
    const databaseIds = originals.filter((page) => page.kind === "database").map((page) => page.id);
    const schema: Property[] = [];
    // Mirrors of a relation that stays outside, by the id of that relation. Read from the outside, they
    // would show nothing in the copy: nothing there points at its rows. They become relations of their
    // own instead, holding the rows they showed: the copy shows what the original did, its rollups too.
    const frozen = new Map<ID, ID>();
    if (databaseIds.length > 0) {
      const rows = await trx.select().from(properties).where(inArray(properties.databaseId, databaseIds));
      for (const row of rows) {
        const property = toProperty(row);
        const { reverseOf } = property.config;
        if (typeof reverseOf === "string" && !rows.some((other) => other.id === reverseOf)) frozen.set(reverseOf, property.id);
        schema.push(property);
        ids.set(property.id, newId());
      }
      for (const property of schema) {
        const { pairedId, reverseOf, ...config } = property.config;
        // A relation whose other side is in a database left outside shows on this side only.
        const alone = typeof reverseOf === "string" ? !ids.has(reverseOf) : typeof pairedId === "string" && !ids.has(pairedId);
        const kept = alone ? config : property.config;
        const id = ids.get(property.id)!;
        after.properties[id] = { ...property, id, databaseId: ids.get(property.databaseId)!, config: repoint(kept, ids), seq: 0 };
      }
    }

    // The bodies, as they are now: what people have open is ahead of what is stored.
    const bodies = new Map<ID, Y.Doc>();
    for (let offset = 0; offset < originals.length; offset += CHUNK) {
      const chunk = originals.slice(offset, offset + CHUNK).map((page) => page.id);
      const stored = await trx.select({ pageId: pageDocs.pageId, state: pageDocs.state }).from(pageDocs).where(inArray(pageDocs.pageId, chunk));
      const states = new Map(stored.map((row) => [row.pageId, new Uint8Array(row.state)]));
      for (const pageId of chunk) {
        const body = liveBody(pageId, states.get(pageId));
        if (body) bodies.set(pageId, body);
      }
    }

    // A block of a copied body that shows a database through a link gets views of its own, copies
    // of the original block's, under a new link: arranging the copy must not rearrange the original.
    // Unless the person may not add views to that database: the copy then shares the original's, as before.
    const blocks = linkedBlocks(bodies.values());
    const chains = await loadChains(trx, source.workspaceId, blocks.map((block) => block.databaseId));
    const relinked = new Set(
      blocks
        .filter(({ databaseId }) => ids.has(databaseId) || canWrite(accessOf((id) => chains.get(id), databaseId, userId, role)))
        .map(({ databaseId, linkId }) => `${databaseId}:${linkId}`),
    );
    // Of a database inside the copy, its own views go with it; those of blocks in pages left out stay.
    const wanted = [
      ...(databaseIds.length > 0 ? [and(inArray(views.databaseId, databaseIds), isNull(views.linkId))] : []),
      ...(blocks.length > 0 ? [and(inArray(views.databaseId, blocks.map((block) => block.databaseId)), inArray(views.linkId, blocks.map((block) => block.linkId)))] : []),
    ];
    const shown = wanted.length > 0 ? await trx.select().from(views).where(and(eq(views.workspaceId, source.workspaceId), or(...wanted))) : [];
    for (const view of shown.map(toView)) {
      const linkId = view.linkId ?? null;
      if (linkId !== null && !relinked.has(`${view.databaseId}:${linkId}`)) continue;
      if (linkId !== null && !ids.has(linkId)) ids.set(linkId, newId());
      const id = newId();
      // A form's public link stays with the original: the copy is not open to strangers.
      const { formToken: _token, formBy: _by, ...config } = view.config;
      after.views[id] = {
        ...view,
        id,
        databaseId: ids.get(view.databaseId) ?? view.databaseId,
        linkId: linkId === null ? null : ids.get(linkId)!,
        config: repoint(config, ids),
        seq: 0,
      };
    }

    // Positions compare character by character, as everywhere else, whatever the collation.
    const [following] = asRow || atTop
      ? []
      : await trx
          .select({ position: pages.position })
          .from(pages)
          .where(
            and(
              eq(pages.workspaceId, source.workspaceId),
              source.parentId ? eq(pages.parentId, source.parentId) : isNull(pages.parentId),
              sql`${pages.position} collate "C" > ${source.position}`,
            ),
          )
          .orderBy(sql`${pages.position} collate "C"`)
          .limit(1);
    // A row made from a template comes last, as a row added by hand does.
    const [lastRow] = asRow
      ? await trx
          .select({ position: pages.position })
          .from(pages)
          .where(eq(pages.databaseId, source.databaseId!))
          .orderBy(sql`${pages.position} collate "C" desc`)
          .limit(1)
      : [];
    // A page made from a template comes last at the top level, as a page added there by hand does.
    const [lastTop] = atTop
      ? await trx
          .select({ position: pages.position })
          .from(pages)
          .where(and(eq(pages.workspaceId, source.workspaceId), isNull(pages.parentId)))
          .orderBy(sql`${pages.position} collate "C" desc`)
          .limit(1)
      : [];

    // A copy of a teamspace is a page: a team is not made by copying another one.
    for (const { template, teamspace: _teamspace, ...page } of originals) {
      const isRoot = page.id === source.id;
      const id = ids.get(page.id)!;
      after.pages[id] = {
        ...page,
        // A copy of a template is another template; a row made from one is not, but the templates of the
        // databases inside it stay templates.
        ...(template && !(asRow && isRoot) ? { template } : {}),
        id,
        parentId: isRoot ? parentId : ids.get(page.parentId!)!,
        databaseId: page.databaseId ? (ids.get(page.databaseId) ?? page.databaseId) : null,
        title: isRoot && page.title && placement === "beside" ? `${page.title} (copie)` : page.title,
        // A template is often locked to keep it as it is: what is made from it is a new page, to be written in.
        ...(isRoot && placement !== "beside" ? { format: applyFormat(page.format, { locked: false }) } : {}),
        // A row is shared through its database. Whoever makes the copy may do with it what a copy is
        // for, even of a page they could only read: they decide about it, without anyone else gaining.
        // A page made from a template is shared as a new page of the top level is.
        access: page.databaseId
          ? null
          : isRoot && atTop
            ? hidden
              ? { restricted: true, grants: { [userId]: "full" }, publicToken: null }
              : null
            : isRoot && !canShare(found.access) ? withOwner(accessOfCopy(page.access), userId) : accessOfCopy(page.access),
        // The reminders of a copy are for whoever made it, not for whoever set them on the original.
        props: ownReminders(repoint(page.props, ids), userId),
        // The automations of a copied database act on the copy's own properties.
        ...(page.automations ? { automations: repoint(page.automations, ids) } : {}),
        position: !isRoot
          ? page.position
          : asRow
            ? positionBetween(lastRow?.position ?? null, null)
            : atTop
              ? positionBetween(lastTop?.position ?? null, null)
              : positionBetween(page.position, following?.position),
        createdAt: now,
        createdBy: userId,
        updatedAt: now,
        updatedBy: userId,
        seq: 0,
      };
    }

    for (const [relationId, mirrorId] of frozen) {
      const mirror = ids.get(mirrorId)!;
      const sources = await trx
        .select({ id: pages.id, props: pages.props })
        .from(pages)
        .where(and(eq(pages.workspaceId, source.workspaceId), isNull(pages.deletedAt), sql`jsonb_exists(${pages.props}, ${relationId})`))
        .orderBy(sql`${pages.position} collate "C"`, pages.id);
      const pointing = new Map<ID, ID[]>();
      for (const row of sources) {
        const targets = (row.props as Record<ID, unknown>)[relationId];
        if (!Array.isArray(targets)) continue;
        for (const target of targets) if (typeof target === "string") pointing.set(target, [...(pointing.get(target) ?? []), row.id]);
      }
      for (const [originalId, found] of pointing) {
        const copy = after.pages[ids.get(originalId) ?? ""];
        if (!copy || copy.databaseId !== after.properties[mirror]!.databaseId) continue;
        after.pages[copy.id] = { ...copy, props: { ...copy.props, [mirror]: found } };
      }
    }

    // A row copied inside its own database is a new row: it takes the next number of each identifier.
    if (source.databaseId && !after.pages[rootId]!.template) {
      const root = after.pages[rootId]!;
      const props = { ...root.props };
      for (const row of await trx.select().from(properties).where(eq(properties.databaseId, source.databaseId))) {
        const property = toProperty(row);
        if (property.type !== "unique_id") continue;
        const number = typeof property.config.next === "number" ? property.config.next : 1;
        props[property.id] = number;
        before.properties[property.id] = property;
        after.properties[property.id] = { ...property, config: { ...property.config, next: number + 1 } };
      }
      after.pages[rootId] = { ...root, props };
    }

    // Last, once every id the bodies may name has its copy.
    const copies = [...bodies].map(([pageId, body]) => ({ pageId: ids.get(pageId)!, ...copyBody(body, ids, userId) }));
    const copiedBodies = copies.map(({ pageId, document }) => ({ pageId, state: Y.encodeStateAsUpdate(document), ...bodyIndex(document) }));

    return {
      before,
      after,
      async finish() {
        for (let offset = 0; offset < copiedBodies.length; offset += CHUNK) {
          await trx.insert(pageDocs).values(copiedBodies.slice(offset, offset + CHUNK));
        }
        // Their reminders are taken at once, as if the person had written them: nothing waits for an edit.
        for (const { pageId, document, reminds } of copies) if (reminds) await syncBodyReminders(trx, { pageId, document, wrote: new Set([userId]) });
      },
    };
  };

  /** Makes the copy and tells everyone concerned; returns the id of the copy and what the author shows at once. */
  return async (userId: ID, sourceId: ID, placement: Placement) => {
    const [row] = await db.select({ workspaceId: pages.workspaceId }).from(pages).where(eq(pages.id, sourceId)).limit(1);
    if (!row) throw new ApiError(404, "Page introuvable.");
    const rootId = newId();
    const changes = await commitRecords(db, hub, userId, row.workspaceId, (trx) => copy(trx, sourceId, userId, rootId, placement));
    // The author shows the copy without waiting for the live channel; rows of copied databases load with them.
    const shown = (change: Change) => change.id === rootId || change.channel === treeChannel(row.workspaceId);
    return { pageId: rootId, workspaceId: row.workspaceId, changes: changes.filter(shown) };
  };
}

export function registerDuplicateRoutes(app: Hono, deps: Deps): void {
  const copy = createCopier(deps);

  // Copies a page, or a database row, with everything inside it, right after the original. With
  // `{ as: "row" }`, makes a new row of a database from one of its templates, after its last row.
  app.post("/api/pages/:pageId/duplicate", async (c) => {
    const user = await requireUser(deps, c);
    const asRow = (await c.req.json().catch(() => null))?.as === "row";
    const { pageId, changes } = await copy(user.id, idParam(c, "pageId"), asRow ? "row" : "beside");
    return c.json({ pageId, changes });
  });
}

function ownReminders(props: Page["props"], userId: ID): Page["props"] {
  let owned: Page["props"] | null = null;
  for (const [key, value] of Object.entries(props)) {
    if (!isDateValue(value) || !value.reminder) continue;
    owned ??= { ...props };
    owned[key] = { ...value, reminder: { ...value.reminder, by: userId } };
  }
  return owned ?? props;
}
