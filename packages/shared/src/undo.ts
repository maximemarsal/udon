import type { Op } from "./ops";
import { isMirror, requirePropertyDef } from "./properties";
import { revertFormat, type Automation, type ID, type Property, type PropValue, type Records, type SelectOption, type View } from "./types";

export interface Inverse {
  /** The operations that bring back the records as they were, in the order they apply. */
  ops: Op[];
  /** False when something cannot be brought back: a page deleted for good. */
  complete: boolean;
}

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Keys of either record whose values differ. */
function changedKeys(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => !same(before[key], after[key]));
}

/** What a configuration change must say to turn `after` back into `before`: `null` takes a setting away. */
function configPatch(before: Record<string, unknown>, after: Record<string, unknown>, skip: string[] = []): Record<string, unknown> | null {
  const keys = changedKeys(before, after).filter((key) => !skip.includes(key));
  return keys.length ? Object.fromEntries(keys.map((key) => [key, before[key] ?? null])) : null;
}

/** The record changes between two states, collection by collection. */
function diff<T extends { id: ID }>(before: Record<ID, T>, after: Record<ID, T>) {
  const created: T[] = [];
  const removed: T[] = [];
  const changed: [T, T][] = [];
  if (before === after) return { created, removed, changed };
  for (const [id, record] of Object.entries(after)) {
    const previous = before[id];
    if (!previous) created.push(record);
    else if (previous !== record) changed.push([previous, record]);
  }
  for (const [id, record] of Object.entries(before)) if (!after[id]) removed.push(record);
  return { created, removed, changed };
}

/** Options to create, change and remove so that a list reads as it did, order included. */
function optionOps(propertyId: ID, before: SelectOption[], after: SelectOption[]): { early: Op[]; late: Op[] } {
  const early: Op[] = [];
  const late: Op[] = [];
  const known = new Map(after.map((option) => [option.id, option]));
  for (const option of before) {
    const now = known.get(option.id);
    if (!now) early.push({ type: "option.create", propertyId, option });
    else if (now.name !== option.name || now.color !== option.color || now.group !== option.group) {
      early.push({ type: "option.update", propertyId, optionId: option.id, patch: { name: option.name, color: option.color, ...(option.group ? { group: option.group } : {}) } });
    }
  }
  const wanted = new Set(before.map((option) => option.id));
  // Options that did not exist go once the rows are given back theirs: removing one empties the rows that hold it.
  for (const option of after) if (!wanted.has(option.id)) late.push({ type: "option.delete", propertyId, optionId: option.id });
  // Order: from the last to the first, each goes right before the one that followed it.
  const order = after.filter((option) => wanted.has(option.id)).map((option) => option.id);
  for (const option of before) if (!known.has(option.id)) order.push(option.id);
  if (!same(order, before.map((option) => option.id))) {
    for (let index = before.length - 1; index >= 0; index--) {
      early.push({ type: "option.update", propertyId, optionId: before[index]!.id, patch: { before: before[index + 1]?.id ?? null } });
    }
  }
  return { early, late };
}

/** Whether a row value of this property is written by people, rather than computed or mirrored. */
function writable(property: Property | undefined): boolean {
  if (!property || isMirror(property)) return false;
  try {
    return !requirePropertyDef(property.type).computed;
  } catch {
    return false;
  }
}

/**
 * The operations that undo what happened between two states of the records: the state before a
 * batch of operations and the state it left. Working from what changed, rather than from the
 * operations, catches everything they did along the way: rows numbered, values converted, emptied
 * when an option goes. A page created comes back out to the trash, with what was made inside it.
 * Undoing the result gives the operations that redo it.
 */
export function inverseOf(before: Records, after: Records): Inverse {
  const pages = diff(before.pages, after.pages);
  const properties = diff(before.properties, after.properties);
  const views = diff(before.views, after.views);

  const createdPages = new Set(pages.created.map((page) => page.id));
  const createdProperties = new Set(properties.created.map((property) => property.id));
  /** Inside something made by the batch: it goes away with it. */
  const madeHere = (databaseId: ID) => createdPages.has(databaseId);

  const restored: Op[] = [];
  const schema: Op[] = [];
  const rows: Op[] = [];
  const optionsLate: Op[] = [];
  const viewOps: Op[] = [];
  const removals: Op[] = [];
  const trashed: Op[] = [];

  for (const property of properties.removed) {
    if (madeHere(property.databaseId)) continue;
    schema.push({ type: "property.create", id: property.id, databaseId: property.databaseId, name: property.name, propertyType: property.type, config: property.config, position: property.position });
  }
  for (const [was, now] of properties.changed) {
    const patch: Extract<Op, { type: "property.update" }>["patch"] = {};
    if (was.name !== now.name) patch.name = was.name;
    if (was.position !== now.position) patch.position = was.position;
    if (was.type !== now.type) {
      patch.propertyType = was.type;
      // A change of type starts from the defaults of the type: the whole configuration is given back.
      const gone = Object.keys(now.config).filter((key) => !(key in was.config));
      patch.config = { ...Object.fromEntries(gone.map((key) => [key, null])), ...was.config };
    } else {
      // Numbers given stay given: a row undone keeps its own in the trash, and the next row takes a new one.
      const config = configPatch(was.config, now.config, ["options", "next"]);
      if (config) patch.config = config;
      const { early, late } = optionOps(was.id, was.config.options ?? [], now.config.options ?? []);
      schema.push(...early);
      optionsLate.push(...late);
    }
    if (Object.keys(patch).length) schema.unshift({ type: "property.update", id: was.id, patch });
  }
  for (const property of properties.created) {
    if (!madeHere(property.databaseId)) removals.push({ type: "property.delete", id: property.id });
  }

  for (const page of pages.created) {
    if (page.parentId === null || !createdPages.has(page.parentId)) trashed.push({ type: "page.trash", id: page.id });
  }
  for (const [was, now] of pages.changed) {
    if (was.deletedAt === null && now.deletedAt !== null) restored.push({ type: "page.restore", id: was.id });
    if (was.parentId !== now.parentId || was.position !== now.position) {
      rows.push({ type: "page.move", id: was.id, parentId: was.parentId, position: was.position });
    }
    if (!was.databaseId && !same(was.access, now.access)) rows.push({ type: "page.setAccess", id: was.id, access: was.access });
    const patch: Extract<Op, { type: "page.update" }>["patch"] = {};
    if (was.title !== now.title) patch.title = was.title;
    if (was.icon !== now.icon) patch.icon = was.icon;
    if (was.cover !== now.cover) patch.cover = was.cover;
    const format = revertFormat(was.format, now.format);
    if (Object.keys(format).length) patch.format = format;
    // Only the automations this change touched go back: one someone else changed since stays theirs.
    const automations: Record<ID, Automation | null> = {};
    for (const id of new Set([...(was.automations ?? []), ...(now.automations ?? [])].map((item) => item.id))) {
      const before = was.automations?.find((item) => item.id === id) ?? null;
      if (!same(before, now.automations?.find((item) => item.id === id) ?? null)) automations[id] = before;
    }
    if (Object.keys(automations).length) patch.automations = automations;
    if (Object.keys(patch).length) rows.push({ type: "page.update", id: was.id, patch });
    if (was.databaseId) {
      const props: Record<ID, PropValue> = {};
      for (const key of changedKeys(was.props, now.props)) {
        if (!createdProperties.has(key) && writable(before.properties[key])) props[key] = was.props[key] ?? null;
      }
      if (Object.keys(props).length) rows.push({ type: "page.setProps", id: was.id, props });
    }
    if (was.deletedAt !== null && now.deletedAt === null) trashed.push({ type: "page.trash", id: was.id });
  }

  for (const view of views.removed) {
    if (madeHere(view.databaseId)) continue;
    viewOps.push({ type: "view.create", id: view.id, databaseId: view.databaseId, linkId: view.linkId ?? null, name: view.name, viewType: view.type, config: view.config, position: view.position });
  }
  for (const [was, now] of views.changed) {
    const patch: Extract<Op, { type: "view.update" }>["patch"] = {};
    if (was.name !== now.name) patch.name = was.name;
    if (was.type !== now.type) patch.viewType = was.type;
    if (was.position !== now.position) patch.position = was.position;
    const config = configPatch(was.config, now.config);
    if (config) patch.config = config;
    if (Object.keys(patch).length) viewOps.push({ type: "view.update", id: was.id, patch });
  }
  for (const view of views.created) {
    if (madeHere(view.databaseId)) continue;
    // The only view of a place stays: a database always has one to show. Removing the block takes it out of sight.
    if (!soleView(after, view)) viewOps.push({ type: "view.delete", id: view.id });
  }

  return {
    ops: [...restored, ...schema, ...rows, ...optionsLate, ...viewOps, ...removals, ...trashed],
    complete: pages.removed.length === 0,
  };
}

function soleView(records: Records, view: View): boolean {
  return !Object.values(records.views).some((other) => other.id !== view.id && other.databaseId === view.databaseId && (other.linkId ?? null) === (view.linkId ?? null));
}
