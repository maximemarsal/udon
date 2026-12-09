import { convertColumn } from "./convert";
import { MAX_AUTOMATIONS, MAX_OPTIONS } from "./limits";
import type { Op } from "./ops";
import { InvalidValueError, isDateValue, isIdList, isMirror, requirePropertyDef } from "./properties";
import { ownReminder } from "./reminders";
import { applyFormat, mergeAutomations, type ID, type Page, type PropValue, type Property, type PropertyConfig, type Records, type SelectOption, type View, type ViewConfig } from "./types";

export interface OpContext {
  workspaceId: ID;
  userId: ID;
  /** ISO timestamp used for created/updated fields. */
  now: string;
}

export type OpErrorCode = "not_found" | "invalid" | "conflict";

export class OpError extends Error {
  constructor(
    public code: OpErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "OpError";
  }
}

function getPage(records: Records, id: ID, ctx: OpContext): Page {
  const page = records.pages[id];
  if (!page || page.workspaceId !== ctx.workspaceId) throw new OpError("not_found", `page ${id} not found`);
  return page;
}

function getDatabase(records: Records, id: ID, ctx: OpContext): Page {
  const page = getPage(records, id, ctx);
  if (page.kind !== "database") throw new OpError("invalid", `page ${id} is not a database`);
  return page;
}

function getProperty(records: Records, id: ID, ctx: OpContext): Property {
  const property = records.properties[id];
  if (!property || property.workspaceId !== ctx.workspaceId) throw new OpError("not_found", `property ${id} not found`);
  return property;
}

function getView(records: Records, id: ID, ctx: OpContext): View {
  const view = records.views[id];
  if (!view || view.workspaceId !== ctx.workspaceId) throw new OpError("not_found", `view ${id} not found`);
  return view;
}

/**
 * Collections created while a batch of operations is being applied. Nobody else holds them yet, so
 * the next operations of the batch write into them instead of copying every entry again: importing
 * a few thousand rows would otherwise copy the whole collection once per row.
 */
let ownCollections: WeakSet<object> | null = null;

function write<T extends { id: ID }>(collection: Record<ID, T>, record: T): Record<ID, T> {
  if (ownCollections?.has(collection)) {
    collection[record.id] = record;
    return collection;
  }
  const next = { ...collection, [record.id]: record };
  ownCollections?.add(next);
  return next;
}

function putPage(records: Records, page: Page): Records {
  const pages = write(records.pages, page);
  return pages === records.pages ? records : { ...records, pages };
}

function putProperty(records: Records, property: Property): Records {
  const properties = write(records.properties, property);
  return properties === records.properties ? records : { ...records, properties };
}

function putView(records: Records, view: View): Records {
  const views = write(records.views, view);
  return views === records.views ? records : { ...records, views };
}

function touch(page: Page, ctx: OpContext): Page {
  return { ...page, updatedAt: ctx.now, updatedBy: ctx.userId };
}

export function propertiesOf(records: Records, databaseId: ID): Property[] {
  return Object.values(records.properties)
    .filter((property) => property.databaseId === databaseId)
    .sort(byPosition);
}

export function viewsOf(records: Records, databaseId: ID): View[] {
  return Object.values(records.views)
    .filter((view) => view.databaseId === databaseId)
    .sort(byPosition);
}

/** Views of one place a database is shown: the database itself (`null`), or one linked block. */
export function viewsOfLink(views: View[], linkId: ID | null): View[] {
  // Views recorded before links existed carry no `linkId` at all.
  return views.filter((view) => (view.linkId ?? null) === linkId);
}

export function byPosition(a: { position: string; id: ID }, b: { position: string; id: ID }): number {
  if (a.position < b.position) return -1;
  if (a.position > b.position) return 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Validates and canonicalises row values against the database schema. `null` clears a value. */
function normalizeProps(
  records: Records,
  databaseId: ID,
  input: Record<ID, PropValue>,
  ctx: OpContext,
  rowId: ID,
  previous: Record<ID, PropValue> = {},
): Record<ID, PropValue> {
  const result: Record<ID, PropValue> = {};
  for (const [propertyId, raw] of Object.entries(input)) {
    const property = getProperty(records, propertyId, ctx);
    if (property.databaseId !== databaseId) {
      throw new OpError("invalid", `property ${propertyId} does not belong to database ${databaseId}`);
    }
    try {
      const def = requirePropertyDef(property.type);
      if (def.computed) throw new OpError("invalid", `property "${property.name}" cannot be written`);
      if (isMirror(property)) throw new OpError("invalid", `property "${property.name}" mirrors a relation: change it from the other side`);
      const value = def.normalize(raw, property.config);
      if (property.config.role && isIdList(value) && value.includes(rowId)) throw new OpError("invalid", `a row cannot be its own ${property.config.role === "parent" ? "parent" : "blocker"}`);
      // A reminder is for whoever sets it, whatever the operation says.
      result[propertyId] = isDateValue(value) ? ownReminder(value, asDate(previous[propertyId]), ctx.userId) : value;
    } catch (error) {
      if (error instanceof InvalidValueError) throw new OpError("invalid", error.message);
      throw error;
    }
  }
  return result;
}

/** Sub-items and dependencies are links between rows of one database, kept on the side that stores them. */
function assertRole(property: Property): void {
  if (!property.config.role) return;
  if (property.type !== "relation" || property.config.databaseId !== property.databaseId || property.config.reverseOf) {
    throw new OpError("invalid", "only a relation of a database to itself, on the side that stores it, has a role");
  }
}

const asDate = (value: PropValue | undefined) => (isDateValue(value) ? value : null);

/** A configuration with a change applied: `null` takes a setting away. */
function mergeConfig<T extends Record<string, unknown>>(current: T, patch: Record<string, unknown> | undefined): T {
  const next: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === null) delete next[key];
    else if (value !== undefined) next[key] = value;
  }
  return next as T;
}

function mergeProps(current: Record<ID, PropValue>, patch: Record<ID, PropValue>): Record<ID, PropValue> {
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return next;
}

/** Gives a row its number for every identifier property of its database, and advances their counters. */
function numberRow(records: Records, page: Page): Records {
  let next = records;
  let props = page.props;
  for (const property of propertiesOf(records, page.databaseId!)) {
    if (property.type !== "unique_id" || typeof props[property.id] === "number") continue;
    const number = typeof property.config.next === "number" ? property.config.next : 1;
    props = { ...props, [property.id]: number };
    next = putProperty(next, { ...property, config: { ...property.config, next: number + 1 } });
  }
  return props === page.props ? next : putPage(next, { ...page, props });
}

function rowsOf(records: Records, databaseId: ID, { templates = true }: { templates?: boolean } = {}): Page[] {
  return Object.values(records.pages).filter((page) => page.databaseId === databaseId && (templates || !page.template));
}

function assertNoCycle(records: Records, pageId: ID, newParentId: ID | null): void {
  let cursor = newParentId;
  let guard = 0;
  while (cursor !== null) {
    if (cursor === pageId) throw new OpError("invalid", "a page cannot be moved inside itself");
    cursor = records.pages[cursor]?.parentId ?? null;
    if (++guard > 10_000) throw new OpError("invalid", "page tree is too deep");
  }
}

/**
 * The nearest page above `id` that is in the trash, or `null`. Everything under a page in the trash
 * is in the trash with it. A chain that leaves the pages known stops there.
 */
export function trashedAbove(pages: Record<ID, Page | undefined>, id: ID): Page | null {
  let cursor = pages[id]?.parentId ?? null;
  for (let guard = 0; cursor !== null && guard < 10_000; guard++) {
    const page = pages[cursor];
    if (!page) return null;
    if (page.deletedAt) return page;
    cursor = page.parentId;
  }
  return null;
}

/** Whether a page is in the trash, by itself or through a page above it. */
export function isInTrash(pages: Record<ID, Page | undefined>, id: ID): boolean {
  return Boolean(pages[id]?.deletedAt) || trashedAbove(pages, id) !== null;
}

function assertLiveParent(records: Records, parentId: ID): void {
  if (isInTrash(records.pages, parentId)) throw new OpError("invalid", "a page in the trash takes no new pages");
}

function defaultConfigFor(type: Property["type"]): PropertyConfig {
  return requireDef(type).defaultConfig();
}

function requireDef(type: Property["type"]) {
  try {
    return requirePropertyDef(type);
  } catch (error) {
    if (error instanceof InvalidValueError) throw new OpError("invalid", error.message);
    throw error;
  }
}

/**
 * The single definition of what every operation means.
 * Runs in the browser for optimistic updates and on the server as the source of truth.
 * `records` may be partial: it only needs the records the operation touches.
 */
export function applyOp(records: Records, op: Op, ctx: OpContext): Records {
  switch (op.type) {
    case "page.create": {
      if (records.pages[op.id]) throw new OpError("conflict", `page ${op.id} already exists`);
      let databaseId: ID | null = null;
      if (op.parentId !== null) {
        const parent = getPage(records, op.parentId, ctx);
        assertLiveParent(records, parent.id);
        if (parent.kind === "database") {
          if (op.kind !== "page") throw new OpError("invalid", "a database row must be a page, not a database");
          databaseId = parent.id;
        }
      }
      if (op.template && !databaseId) throw new OpError("invalid", "only a row of a database can be a template");
      if (op.teamspace && (op.parentId !== null || op.kind !== "page")) throw new OpError("invalid", "a teamspace is a page of the top level");
      const props = databaseId && op.props ? mergeProps({}, normalizeProps(records, databaseId, op.props, ctx, op.id)) : {};
      const page: Page = {
        id: op.id,
        workspaceId: ctx.workspaceId,
        parentId: op.parentId,
        databaseId,
        kind: op.kind,
        title: op.title ?? "",
        icon: op.icon ?? null,
        cover: null,
        access: null,
        props,
        position: op.position,
        createdAt: ctx.now,
        createdBy: ctx.userId,
        updatedAt: ctx.now,
        updatedBy: ctx.userId,
        deletedAt: null,
        ...(op.template ? { template: true as const } : {}),
        ...(op.teamspace ? { teamspace: true as const } : {}),
        seq: 0,
      };
      const created = putPage(records, page);
      // A template takes no number: the rows made from it each take theirs.
      return databaseId && !page.template ? numberRow(created, page) : created;
    }

    case "page.update": {
      const page = getPage(records, op.id, ctx);
      const next = touch(page, ctx);
      if (op.patch.title !== undefined) next.title = op.patch.title;
      if (op.patch.icon !== undefined) next.icon = op.patch.icon;
      if (op.patch.cover !== undefined) next.cover = op.patch.cover;
      if (op.patch.format !== undefined) {
        const format = applyFormat(page.format, op.patch.format);
        if (format) next.format = format;
        else delete next.format;
      }
      if (op.patch.automations !== undefined) {
        if (page.kind !== "database") throw new OpError("invalid", "only a database has automations");
        const automations = mergeAutomations(page.automations ?? [], op.patch.automations);
        if (automations.length > MAX_AUTOMATIONS) throw new OpError("invalid", "too many automations");
        if (automations.length > 0) next.automations = automations;
        else delete next.automations;
      }
      return putPage(records, next);
    }

    case "page.setProps": {
      const page = getPage(records, op.id, ctx);
      if (!page.databaseId) throw new OpError("invalid", `page ${op.id} is not a database row`);
      const patch = normalizeProps(records, page.databaseId, op.props, ctx, page.id, page.props);
      return putPage(records, { ...touch(page, ctx), props: mergeProps(page.props, patch) });
    }

    case "page.move": {
      const page = getPage(records, op.id, ctx);
      if (page.teamspace && op.parentId !== null) throw new OpError("invalid", "a teamspace stays at the top level");
      let databaseId: ID | null = null;
      if (op.parentId !== null) {
        const parent = getPage(records, op.parentId, ctx);
        assertNoCycle(records, page.id, op.parentId);
        assertLiveParent(records, parent.id);
        if (parent.kind === "database") {
          if (page.kind === "database") throw new OpError("invalid", "a database cannot be a row of another database");
          databaseId = parent.id;
        }
      }
      // A row is shared through its database: settings of its own could never be changed again
      // (`page.setAccess` refuses rows) while its title and values would already show to every reader.
      const access = databaseId ? null : page.access;
      const { template: _template, ...rest } = touch(page, ctx);
      // A template stays one among the rows of its own database only.
      const moved: Page = { ...rest, ...(databaseId === page.databaseId && page.template ? { template: true as const } : {}), parentId: op.parentId, databaseId, access, position: op.position };
      const next = putPage(records, moved);
      // A page dropped into a database becomes a row of it.
      return databaseId && databaseId !== page.databaseId ? numberRow(next, moved) : next;
    }

    case "page.trash": {
      const page = getPage(records, op.id, ctx);
      if (page.deletedAt) return records;
      return putPage(records, { ...touch(page, ctx), deletedAt: ctx.now });
    }

    case "page.restore": {
      const page = getPage(records, op.id, ctx);
      if (!page.deletedAt) return records;
      // Back under a page still in the trash, it would show nowhere: neither in the tree nor in the trash.
      if (trashedAbove(records.pages, page.id)) throw new OpError("invalid", "a page inside a page in the trash comes back with it, or moved elsewhere");
      return putPage(records, { ...touch(page, ctx), deletedAt: null });
    }

    case "page.delete": {
      const page = getPage(records, op.id, ctx);
      if (!page.deletedAt) throw new OpError("invalid", "only a page in the trash can be deleted for good");
      return removePageTree(records, page.id);
    }

    case "page.setAccess": {
      const page = getPage(records, op.id, ctx);
      if (page.databaseId) throw new OpError("invalid", "a database row is shared through its database");
      const given = op.access;
      // Members are given a level only where the page is open to them.
      const members = given && !given.restricted ? (given.members ?? null) : null;
      const access = given && (given.restricted || members || Object.keys(given.grants).length > 0 || given.publicToken)
        ? { restricted: given.restricted, members, grants: given.grants, publicToken: given.publicToken ?? null }
        : null;
      return putPage(records, { ...touch(page, ctx), access });
    }

    case "property.create": {
      if (records.properties[op.id]) throw new OpError("conflict", `property ${op.id} already exists`);
      const database = getDatabase(records, op.databaseId, ctx);
      if (op.propertyType === "title" && propertiesOf(records, database.id).some((p) => p.type === "title")) {
        throw new OpError("invalid", "a database has exactly one title property");
      }
      const property: Property = {
        id: op.id,
        workspaceId: ctx.workspaceId,
        databaseId: database.id,
        name: op.name,
        type: op.propertyType,
        config: { ...defaultConfigFor(op.propertyType), ...op.config },
        position: op.position,
        seq: 0,
      };
      assertRole(property);
      if (property.type !== "unique_id") return putProperty(records, property);
      // The rows that already exist are numbered now; later ones as they are created.
      const { config, values } = convertColumn(rowsOf(records, database.id, { templates: false }), property, "unique_id", property.config);
      let next = putProperty(records, { ...property, config });
      for (const [rowId, value] of values) {
        const row = next.pages[rowId]!;
        next = putPage(next, { ...row, props: mergeProps(row.props, { [property.id]: value }) });
      }
      return next;
    }

    case "property.update": {
      const property = getProperty(records, op.id, ctx);
      const next: Property = { ...property };
      if (op.patch.name !== undefined) next.name = op.patch.name;
      if (op.patch.position !== undefined) next.position = op.patch.position;
      let converted: Map<string, PropValue> | null = null;
      if (op.patch.propertyType !== undefined && op.patch.propertyType !== property.type) {
        if (property.type === "title" || op.patch.propertyType === "title") {
          throw new OpError("invalid", "the title property cannot change type");
        }
        // Options survive a switch between the option types; other settings start afresh.
        const kept = property.config.options?.length ? { options: property.config.options } : {};
        const config = mergeConfig({ ...defaultConfigFor(op.patch.propertyType), ...kept }, op.patch.config);
        // Templates keep their values through a conversion, but are not numbered: a row made from one is.
        const numbered = op.patch.propertyType === "unique_id";
        const rows = rowsOf(records, property.databaseId, { templates: !numbered });
        const result = convertColumn(rows, property, op.patch.propertyType, config);
        next.type = op.patch.propertyType;
        next.config = result.config;
        converted = result.values;
        if (numbered) {
          for (const row of rowsOf(records, property.databaseId)) if (row.template && row.props[property.id] !== undefined) converted.set(row.id, null);
        }
      } else if (op.patch.config !== undefined) {
        next.config = mergeConfig(next.config, op.patch.config);
      }
      assertRole(next);
      let result = putProperty(records, next);
      for (const [rowId, value] of converted ?? []) {
        const row = result.pages[rowId]!;
        result = putPage(result, { ...row, props: mergeProps(row.props, { [property.id]: value }) });
      }
      return result;
    }

    case "property.delete": {
      const property = getProperty(records, op.id, ctx);
      if (property.type === "title") throw new OpError("invalid", "the title property cannot be deleted");
      const { [property.id]: _removed, ...rest } = records.properties;
      return { ...records, properties: rest };
    }

    case "option.create":
    case "option.update":
    case "option.delete": {
      const property = getProperty(records, op.propertyId, ctx);
      if (property.type !== "select" && property.type !== "multi_select" && property.type !== "status") {
        throw new OpError("invalid", "only select and status properties have options");
      }
      const options = property.config.options ?? [];
      let next: SelectOption[];
      let result = records;
      if (op.type === "option.create") {
        if (options.some((option) => option.id === op.option.id)) throw new OpError("conflict", "this option already exists");
        if (options.length >= MAX_OPTIONS) throw new OpError("invalid", "too many options");
        next = [...options, op.option];
      } else if (op.type === "option.update") {
        const current = options.find((option) => option.id === op.optionId);
        if (!current) throw new OpError("not_found", "this option no longer exists");
        const { before, ...patch } = op.patch;
        const updated = { ...current, ...definedOnly(patch) };
        if (before === undefined) {
          next = options.map((option) => (option.id === op.optionId ? updated : option));
        } else {
          const others = options.filter((option) => option.id !== op.optionId);
          const index = before === null ? -1 : others.findIndex((option) => option.id === before);
          next = index === -1 ? [...others, updated] : [...others.slice(0, index), updated, ...others.slice(index)];
        }
      } else {
        // Deleting twice is fine: the second person wanted the same thing.
        next = options.filter((option) => option.id !== op.optionId);
        // Rows that had the option lose it.
        for (const row of rowsOf(records, property.databaseId)) {
          const value = row.props[property.id];
          if (value === op.optionId) result = putPage(result, { ...row, props: mergeProps(row.props, { [property.id]: null }) });
          else if (isIdList(value) && value.includes(op.optionId)) {
            const kept = value.filter((id) => id !== op.optionId);
            result = putPage(result, { ...row, props: mergeProps(row.props, { [property.id]: kept.length ? kept : null }) });
          }
        }
      }
      return putProperty(result, { ...property, config: { ...property.config, options: next } });
    }

    case "view.create": {
      if (records.views[op.id]) throw new OpError("conflict", `view ${op.id} already exists`);
      const database = getDatabase(records, op.databaseId, ctx);
      const view: View = {
        id: op.id,
        workspaceId: ctx.workspaceId,
        databaseId: database.id,
        linkId: op.linkId ?? null,
        name: op.name,
        type: op.viewType,
        config: publishedBy(op.config ?? {}, {}, ctx),
        position: op.position,
        seq: 0,
      };
      return putView(records, view);
    }

    case "view.update": {
      const view = getView(records, op.id, ctx);
      const next: View = { ...view };
      if (op.patch.name !== undefined) next.name = op.patch.name;
      if (op.patch.viewType !== undefined) next.type = op.patch.viewType;
      if (op.patch.position !== undefined) next.position = op.patch.position;
      if (op.patch.config !== undefined) next.config = publishedBy(mergeConfig(view.config, op.patch.config), view.config, ctx);
      return putView(records, next);
    }

    case "view.delete": {
      const view = getView(records, op.id, ctx);
      // The database and each of its linked blocks keep a view of their own to show.
      if (viewsOfLink(viewsOf(records, view.databaseId), view.linkId ?? null).length <= 1) {
        throw new OpError("invalid", "a database keeps at least one view");
      }
      const { [view.id]: _removed, ...rest } = records.views;
      return { ...records, views: rest };
    }
  }
}

/**
 * Removes a page and everything known to be inside it: sub-pages, rows, and the schema of
 * databases among them. Works on whatever part of the tree `records` holds.
 */
export function removePageTree(records: Records, rootId: ID): Records {
  const doomed = new Set<ID>([rootId]);
  // Children are found by repeated passes: the tree is shallow and this runs on deletions only.
  for (let grew = true; grew; ) {
    grew = false;
    for (const page of Object.values(records.pages)) {
      if (!doomed.has(page.id) && page.parentId !== null && doomed.has(page.parentId)) {
        doomed.add(page.id);
        grew = true;
      }
    }
  }
  const keep = <T extends { id: ID }>(collection: Record<ID, T>, gone: (item: T) => boolean): Record<ID, T> => {
    let next: Record<ID, T> | null = null;
    for (const item of Object.values(collection)) {
      if (!gone(item)) continue;
      next ??= { ...collection };
      delete next[item.id];
    }
    return next ?? collection;
  };
  return {
    pages: keep(records.pages, (page) => doomed.has(page.id)),
    properties: keep(records.properties, (property) => doomed.has(property.databaseId)),
    views: keep(records.views, (view) => doomed.has(view.databaseId)),
  };
}

function definedOnly<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as Partial<T>;
}

/** Applies a batch in order. The records given are never modified: a batch that fails leaves no trace. */
export function applyOps(records: Records, ops: Op[], ctx: OpContext): Records {
  ownCollections = new WeakSet();
  try {
    return ops.reduce((current, op) => applyOp(current, op, ctx), records);
  } finally {
    ownCollections = null;
  }
}

/** Ids of the records an operation reads or writes, so the server can load exactly those. */
export function referencedIds(op: Op): {
  pages: ID[];
  properties: ID[];
  views: ID[];
  ancestorsOf: ID[];
  /** Databases whose rows must all be loaded. */
  rowsOfDatabase: ID[];
  /** Properties whose database must have all its rows loaded. */
  rowsOfProperty: ID[];
} {
  const refs = {
    pages: [] as ID[],
    properties: [] as ID[],
    views: [] as ID[],
    ancestorsOf: [] as ID[],
    rowsOfDatabase: [] as ID[],
    rowsOfProperty: [] as ID[],
  };
  switch (op.type) {
    case "page.create":
      refs.pages.push(op.id);
      if (op.parentId) {
        refs.pages.push(op.parentId);
        refs.ancestorsOf.push(op.parentId);
      }
      if (op.props) refs.properties.push(...Object.keys(op.props));
      break;
    case "page.restore":
      refs.pages.push(op.id);
      refs.ancestorsOf.push(op.id);
      break;
    case "page.update":
    case "page.trash":
    case "page.delete":
    case "page.setAccess":
      refs.pages.push(op.id);
      break;
    case "page.setProps":
      refs.pages.push(op.id);
      refs.properties.push(...Object.keys(op.props));
      break;
    case "page.move":
      refs.pages.push(op.id);
      if (op.parentId) {
        refs.pages.push(op.parentId);
        refs.ancestorsOf.push(op.parentId);
      }
      break;
    case "property.create":
      refs.properties.push(op.id);
      refs.pages.push(op.databaseId);
      // Numbering existing rows needs all of them.
      if (op.propertyType === "unique_id") refs.rowsOfDatabase.push(op.databaseId);
      break;
    case "property.update":
      refs.properties.push(op.id);
      // A change of type converts the values every row holds.
      if (op.patch.propertyType !== undefined) refs.rowsOfProperty.push(op.id);
      break;
    case "property.delete":
      refs.properties.push(op.id);
      break;
    case "option.create":
    case "option.update":
      refs.properties.push(op.propertyId);
      break;
    case "option.delete":
      refs.properties.push(op.propertyId);
      // Rows that used the option lose it.
      refs.rowsOfProperty.push(op.propertyId);
      break;
    case "view.create":
      refs.views.push(op.id);
      refs.pages.push(op.databaseId);
      break;
    case "view.update":
    case "view.delete":
      refs.views.push(op.id);
      break;
  }
  return refs;
}

/**
 * A form's public link adds rows in the name of whoever published it: the reducer writes who that
 * is from the author of the operation, never from what it carries, and keeps it while the link stays.
 */
function publishedBy(config: ViewConfig, previous: ViewConfig, ctx: OpContext): ViewConfig {
  const { formBy: _claimed, ...rest } = config;
  if (!rest.formToken) return rest;
  const by = rest.formToken === previous.formToken && previous.formBy ? previous.formBy : ctx.userId;
  return { ...rest, formBy: by };
}
