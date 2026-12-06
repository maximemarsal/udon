import { MAX_OPTIONS, type Op } from "./ops";
import { InvalidValueError, requirePropertyDef } from "./properties";
import type { ID, Page, PropValue, Property, PropertyConfig, Records, SelectOption, View } from "./types";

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

function putPage(records: Records, page: Page): Records {
  return { ...records, pages: { ...records.pages, [page.id]: page } };
}

function putProperty(records: Records, property: Property): Records {
  return { ...records, properties: { ...records.properties, [property.id]: property } };
}

function putView(records: Records, view: View): Records {
  return { ...records, views: { ...records.views, [view.id]: view } };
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
      result[propertyId] = def.normalize(raw, property.config);
    } catch (error) {
      if (error instanceof InvalidValueError) throw new OpError("invalid", error.message);
      throw error;
    }
  }
  return result;
}

function mergeProps(current: Record<ID, PropValue>, patch: Record<ID, PropValue>): Record<ID, PropValue> {
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return next;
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
        if (parent.kind === "database") {
          if (op.kind !== "page") throw new OpError("invalid", "a database row must be a page, not a database");
          databaseId = parent.id;
        }
      }
      const props = databaseId && op.props ? mergeProps({}, normalizeProps(records, databaseId, op.props, ctx)) : {};
      const page: Page = {
        id: op.id,
        workspaceId: ctx.workspaceId,
        parentId: op.parentId,
        databaseId,
        kind: op.kind,
        title: op.title ?? "",
        icon: op.icon ?? null,
        props,
        position: op.position,
        createdAt: ctx.now,
        createdBy: ctx.userId,
        updatedAt: ctx.now,
        updatedBy: ctx.userId,
        deletedAt: null,
        seq: 0,
      };
      return putPage(records, page);
    }

    case "page.update": {
      const page = getPage(records, op.id, ctx);
      const next = touch(page, ctx);
      if (op.patch.title !== undefined) next.title = op.patch.title;
      if (op.patch.icon !== undefined) next.icon = op.patch.icon;
      return putPage(records, next);
    }

    case "page.setProps": {
      const page = getPage(records, op.id, ctx);
      if (!page.databaseId) throw new OpError("invalid", `page ${op.id} is not a database row`);
      const patch = normalizeProps(records, page.databaseId, op.props, ctx);
      return putPage(records, { ...touch(page, ctx), props: mergeProps(page.props, patch) });
    }

    case "page.move": {
      const page = getPage(records, op.id, ctx);
      let databaseId: ID | null = null;
      if (op.parentId !== null) {
        const parent = getPage(records, op.parentId, ctx);
        assertNoCycle(records, page.id, op.parentId);
        if (parent.kind === "database") {
          if (page.kind === "database") throw new OpError("invalid", "a database cannot be a row of another database");
          databaseId = parent.id;
        }
      }
      return putPage(records, { ...touch(page, ctx), parentId: op.parentId, databaseId, position: op.position });
    }

    case "page.trash": {
      const page = getPage(records, op.id, ctx);
      if (page.deletedAt) return records;
      return putPage(records, { ...touch(page, ctx), deletedAt: ctx.now });
    }

    case "page.restore": {
      const page = getPage(records, op.id, ctx);
      if (!page.deletedAt) return records;
      return putPage(records, { ...touch(page, ctx), deletedAt: null });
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
      return putProperty(records, property);
    }

    case "property.update": {
      const property = getProperty(records, op.id, ctx);
      const next: Property = { ...property };
      if (op.patch.name !== undefined) next.name = op.patch.name;
      if (op.patch.position !== undefined) next.position = op.patch.position;
      if (op.patch.propertyType !== undefined && op.patch.propertyType !== property.type) {
        if (property.type === "title" || op.patch.propertyType === "title") {
          throw new OpError("invalid", "the title property cannot change type");
        }
        // Options survive a switch between select and multi_select; other configs reset.
        const kept = property.config.options ? { options: property.config.options } : {};
        next.type = op.patch.propertyType;
        next.config = { ...defaultConfigFor(op.patch.propertyType), ...kept };
      }
      if (op.patch.config !== undefined) next.config = { ...next.config, ...op.patch.config };
      return putProperty(records, next);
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
      if (property.type !== "select" && property.type !== "multi_select") {
        throw new OpError("invalid", "only select properties have options");
      }
      const options = property.config.options ?? [];
      let next: SelectOption[];
      if (op.type === "option.create") {
        if (options.some((option) => option.id === op.option.id)) throw new OpError("conflict", "this option already exists");
        if (options.length >= MAX_OPTIONS) throw new OpError("invalid", "too many options");
        next = [...options, op.option];
      } else if (op.type === "option.update") {
        if (!options.some((option) => option.id === op.optionId)) throw new OpError("not_found", "this option no longer exists");
        next = options.map((option) => (option.id === op.optionId ? { ...option, ...definedOnly(op.patch) } : option));
      } else {
        // Deleting twice is fine: the second person wanted the same thing.
        next = options.filter((option) => option.id !== op.optionId);
      }
      return putProperty(records, { ...property, config: { ...property.config, options: next } });
    }

    case "view.create": {
      if (records.views[op.id]) throw new OpError("conflict", `view ${op.id} already exists`);
      const database = getDatabase(records, op.databaseId, ctx);
      const view: View = {
        id: op.id,
        workspaceId: ctx.workspaceId,
        databaseId: database.id,
        name: op.name,
        type: op.viewType,
        config: op.config ?? {},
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
      if (op.patch.config !== undefined) next.config = { ...view.config, ...op.patch.config };
      return putView(records, next);
    }

    case "view.delete": {
      const view = getView(records, op.id, ctx);
      if (viewsOf(records, view.databaseId).length <= 1) {
        throw new OpError("invalid", "a database keeps at least one view");
      }
      const { [view.id]: _removed, ...rest } = records.views;
      return { ...records, views: rest };
    }
  }
}

function definedOnly<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as Partial<T>;
}

export function applyOps(records: Records, ops: Op[], ctx: OpContext): Records {
  return ops.reduce((current, op) => applyOp(current, op, ctx), records);
}

/** Ids of the records an operation reads or writes, so the server can load exactly those. */
export function referencedIds(op: Op): { pages: ID[]; properties: ID[]; views: ID[]; ancestorsOf: ID[] } {
  const refs = { pages: [] as ID[], properties: [] as ID[], views: [] as ID[], ancestorsOf: [] as ID[] };
  switch (op.type) {
    case "page.create":
      refs.pages.push(op.id);
      if (op.parentId) refs.pages.push(op.parentId);
      if (op.props) refs.properties.push(...Object.keys(op.props));
      break;
    case "page.update":
    case "page.trash":
    case "page.restore":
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
      break;
    case "property.update":
    case "property.delete":
      refs.properties.push(op.id);
      break;
    case "option.create":
    case "option.update":
    case "option.delete":
      refs.properties.push(op.propertyId);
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
