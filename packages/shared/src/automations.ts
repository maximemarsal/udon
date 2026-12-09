import { dayString } from "./formula";
import type { Op } from "./ops";
import { isIdList } from "./properties";
import { applyOps, type OpContext } from "./reducer";
import { isTimeZone } from "./reminders";
import type { Automation, AutomationAction, ID, Page, PropValue, Property, PropertyType, Records } from "./types";

/**
 * Automations: what a database does by itself when a row arrives or a value changes. They run on
 * the server, in the transaction of the change that starts them and in the name of its author, so
 * they act the same whoever writes (the app, a form, the API, an import) and are undone by nobody
 * else's change in between. What they write does not start other automations: none can loop.
 */

/** Types whose change can be awaited for one value: a choice, a box. Others start on any change. */
export const AUTOMATION_TARGET_TYPES: readonly PropertyType[] = ["select", "status", "checkbox"];
/** Types a "set" action writes, with the values a button gives them. */
export const AUTOMATION_SET_TYPES: readonly PropertyType[] = ["checkbox", "select", "status", "date", "person", "text", "number", "url", "email", "phone"];
/** Types holding the people a notification goes to. */
export const AUTOMATION_PEOPLE_TYPES: readonly PropertyType[] = ["person", "created_by"];

/** A notification an automation sends: to whom, about which page (the row, or the database for several rows), saying what. */
export interface AutomationNotice {
  automationId: ID;
  pageId: ID;
  userId: ID;
  excerpt: string;
}

export interface AutomationRun {
  /** The records with what the automations wrote. */
  records: Records;
  /** What they wrote, as operations, applied to `records` already. */
  ops: Op[];
  notices: AutomationNotice[];
}

/** The day it is somewhere, as a date without time. */
export function dayIn(date: Date, timeZone: string | undefined): string {
  if (!timeZone || !isTimeZone(timeZone)) return dayString(date);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** A value as an automation compares it: a box never ticked is unticked. */
function current(row: Page, property: Property): PropValue {
  if (property.type === "title") return row.title;
  const value = row.props[property.id] ?? null;
  return property.type === "checkbox" ? value === true : value;
}

const same = (a: PropValue, b: PropValue) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Whether a change from `before` to `after` of a row starts the automation. */
export function triggers(automation: Automation, before: Page | undefined, after: Page, properties: Records["properties"]): boolean {
  if (automation.paused) return false;
  const added = !before || before.databaseId !== after.databaseId;
  const { trigger } = automation;
  if (trigger.type === "row_added") return added;
  if (added) return false;
  const property = properties[trigger.propertyId];
  if (!property || property.databaseId !== after.databaseId) return false;
  const was = current(before, property);
  const now = current(after, property);
  if (same(was, now)) return false;
  return trigger.to === undefined || (same(now, trigger.to) && !same(was, trigger.to));
}

/** The value an action writes, with `@today` and `@me` as they are at that moment. */
function resolve(action: Extract<AutomationAction, { type: "set" }>, property: Property | undefined, automation: Automation, ctx: OpContext): PropValue {
  if (property?.type === "date" && action.value === "@today") return { start: dayIn(new Date(ctx.now), automation.timeZone) };
  if (property?.type === "person" && action.value === "@me") return [ctx.userId];
  return action.value;
}

/** People a notification of an automation is for, about one row. */
function recipients(action: Extract<AutomationAction, { type: "notify" }>, row: Page, properties: Records["properties"]): ID[] {
  const people = new Set(action.people);
  for (const propertyId of action.propertyIds) {
    const property = properties[propertyId];
    if (property?.databaseId !== row.databaseId) continue;
    if (property.type === "created_by") people.add(row.createdBy);
    const value = row.props[propertyId];
    if (property.type === "person" && isIdList(value)) value.forEach((id) => people.add(id));
  }
  return [...people];
}

/**
 * Rows the operations write themselves. A row changed only as a consequence (the other side of a
 * relation, every row of a column whose type or options change) starts nothing: an automation
 * answers what someone did to a row.
 */
function writtenRows(ops: Op[]): Set<ID> {
  const ids = new Set<ID>();
  for (const op of ops) {
    if (op.type === "page.create" || op.type === "page.setProps" || op.type === "page.update" || op.type === "page.move") ids.add(op.id);
  }
  return ids;
}

/**
 * Runs the automations that operations start, from the records before them to the records after
 * them. An automation that can no longer apply (a property or an option it names was removed) is
 * skipped, never the change that started it.
 */
export function runAutomations(before: Records, after: Records, ops: Op[], ctx: OpContext): AutomationRun {
  return runAutomationsOn(before, after, writtenRows(ops), ctx);
}

/** The same, for rows written otherwise than by operations (a row copied, made from a template). */
export function runAutomationsOn(before: Records, after: Records, rowIds: Iterable<ID>, ctx: OpContext): AutomationRun {
  const fired = new Map<Automation, Page[]>();
  for (const id of rowIds) {
    const row = after.pages[id];
    if (!row?.databaseId || row.deletedAt || row.template) continue;
    const automations = after.pages[row.databaseId]?.automations;
    if (!automations) continue;
    const previous = before.pages[row.id];
    for (const automation of automations) {
      if (!triggers(automation, previous, row, after.properties)) continue;
      const rows = fired.get(automation);
      if (rows) rows.push(row);
      else fired.set(automation, [row]);
    }
  }

  let records = after;
  const written: Op[] = [];
  const notices: AutomationNotice[] = [];
  for (const [automation, rows] of fired) {
    const own: Op[] = [];
    for (const row of rows) {
      const props: Record<ID, PropValue> = {};
      for (const action of automation.actions) {
        if (action.type === "set") props[action.propertyId] = resolve(action, records.properties[action.propertyId], automation, ctx);
      }
      if (Object.keys(props).length > 0) own.push({ type: "page.setProps", id: row.id, props });
    }
    // All the rows of one automation at once: a large import is written in one pass. Should one row
    // refuse (made its own parent, say), the others are written one by one, and only it is left out.
    try {
      records = applyOps(records, own, ctx);
      written.push(...own);
    } catch {
      for (const op of own) {
        try {
          records = applyOps(records, [op], ctx);
          written.push(op);
        } catch {
          // Its values no longer fit this row or the database; whom it tells is still known.
        }
      }
    }

    // Each person hears once per notification: about the row, or about the database when several rows started it.
    for (const action of automation.actions) {
      if (action.type !== "notify") continue;
      const reached = new Map<ID, ID[]>();
      for (const row of rows) {
        for (const userId of recipients(action, records.pages[row.id] ?? row, records.properties)) {
          const rowIds = reached.get(userId) ?? [];
          rowIds.push(row.id);
          reached.set(userId, rowIds);
        }
      }
      const excerpt = action.message.trim() || automation.name;
      for (const [userId, rowIds] of reached) {
        notices.push({ automationId: automation.id, pageId: rowIds.length === 1 ? rowIds[0]! : rows[0]!.databaseId!, userId, excerpt });
      }
    }
  }
  return { records, ops: written, notices };
}
