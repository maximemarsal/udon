import { newId, positionsAfter } from "./factories";
import { dayString, localDay, toJsDate } from "./formula";
import type { Op } from "./ops";
import { isDateValue, isIdList, readValue, type ValueContext } from "./properties";
import type { DateValue, ID, Page, Property, PropValue, RelationRole, View } from "./types";
import { groupRows, viewColumns, type RowGroup } from "./views";

// ------------------------------------------------------------------ forms

/** Property types a form asks for: what someone can type or pick without seeing the rest of the workspace. */
export const FORM_QUESTION_TYPES = ["title", "text", "number", "select", "multi_select", "status", "date", "checkbox", "url", "email", "phone"] as const;

const asked = new Set<string>(FORM_QUESTION_TYPES);

export interface FormQuestion {
  property: Property;
  required: boolean;
}

/**
 * The questions of a form view: the properties it lists as shown that it can ask for, in the view's
 * order, and always the title. A property the form does not list is not asked: one added to the
 * database after the form was published does not show to the public until someone chooses it.
 */
export function formQuestions(view: View, properties: Property[]): FormQuestion[] {
  const required = new Set(view.config.formRequired ?? []);
  const chosen = new Set((view.config.properties ?? []).filter((setting) => setting.visible).map((setting) => setting.id));
  return viewColumns(view, properties)
    .filter((column) => asked.has(column.property.type) && (chosen.has(column.property.id) || column.property.type === "title"))
    .map((column) => ({ property: column.property, required: required.has(column.property.id) }));
}

/** Whether an answer counts as given, for a required question. */
export function isAnswered(value: PropValue | undefined): boolean {
  if (value === undefined || value === null || value === false) return false;
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

// ------------------------------------------------------------------ charts

export const CHART_TYPES = ["bar", "horizontal", "line", "donut"] as const;
export type ChartType = (typeof CHART_TYPES)[number];
export const CHART_MEASURES = ["count", "sum", "average"] as const;
export type ChartMeasure = (typeof CHART_MEASURES)[number];

export interface ChartPoint {
  key: string;
  label: string;
  color?: RowGroup["color"];
  value: number;
  rows: number;
}

/**
 * What a chart shows: one point per group of rows, with how many rows it holds or the sum or
 * average of a number among them. A row with several values counts in each of its groups, as on a board.
 */
export function chartSeries(
  rows: Page[],
  groupBy: Property,
  options: { measure: ChartMeasure; of?: Property | null; hideEmpty?: boolean; labels?: { none: string; yes: string; no: string } },
  ctx: ValueContext = {},
): ChartPoint[] {
  const groups = groupRows(rows, groupBy, ctx, options.labels);
  const points = groups.map((group) => {
    let value = group.rows.length;
    if (options.measure !== "count" && options.of) {
      const numbers = group.rows.map((row) => readValue(row, options.of!, ctx)).filter((item): item is number => typeof item === "number" && Number.isFinite(item));
      const sum = numbers.reduce((total, item) => total + item, 0);
      value = options.measure === "sum" ? sum : numbers.length ? sum / numbers.length : 0;
    }
    return { key: group.key, label: group.label, ...(group.color ? { color: group.color } : {}), value, rows: group.rows.length };
  });
  return options.hideEmpty ? points.filter((point) => point.rows > 0) : points;
}

// ------------------------------------------------------------------ timeline

/** The days a row covers on a timeline, from a date property: its start, and its end when it has one. */
export function rowSpan(row: Page, property: Property, ctx: ValueContext = {}): { start: string; end: string } | null {
  const value = readValue(row, property, ctx);
  const day = localDay;
  if (isDateValue(value)) {
    const start = day(value.start);
    const end = value.end ? day(value.end) : start;
    return end < start ? { start: end, end: start } : { start, end };
  }
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) return { start: day(value), end: day(value) };
  return null;
}

/** Moves a stored date by whole days, keeping its time of day. */
export function shiftDay(value: string, days: number): string {
  const date = toJsDate(value);
  if (!date) return value;
  date.setDate(date.getDate() + days);
  return value.length > 10 ? date.toISOString() : dayString(date);
}

const dayOf = localDay;
const daysFrom = (from: string, to: string) => Math.round((toJsDate(to)!.getTime() - toJsDate(from)!.getTime()) / 86_400_000);

// ------------------------------------------------------------------ sub-items and dependencies

/** The relation of a database to itself that holds a role: the parent of each row, or the rows it waits for. */
export function roleProperty(properties: Property[], role: RelationRole): Property | undefined {
  return properties.find((property) => property.type === "relation" && property.config.role === role && property.config.databaseId === property.databaseId && !property.config.reverseOf);
}

/**
 * Turns on sub-items or dependencies: a relation of the database to itself, and its other side.
 * A parent item is one row; a task may wait for several.
 */
export function relationRoleOps(databaseId: ID, properties: Property[], role: RelationRole, names: { forward: string; mirror: string }): Op[] {
  const forward = newId();
  const mirror = newId();
  const last = [...properties].sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0)).at(-1)?.position;
  const [first, second] = positionsAfter(last, 2) as [string, string];
  return [
    { type: "property.create", id: forward, databaseId, name: names.forward, propertyType: "relation", position: first, config: { databaseId, role, ...(role === "parent" ? { limit: 1 as const } : {}) } },
    { type: "property.create", id: mirror, databaseId, name: names.mirror, propertyType: "relation", position: second, config: { databaseId, reverseOf: forward } },
    { type: "property.update", id: forward, patch: { config: { pairedId: mirror } } },
  ];
}

export interface NestedRow {
  row: Page;
  depth: number;
  /** How many of the rows given hang directly from this one. */
  children: number;
}

/**
 * Rows as a tree of sub-items, in the order given at each level: a row whose parent is among the
 * rows sits under it, shown while its parent is `expanded`; any other row is at the top. Rows that
 * are each other's parents, which no edit should make but a merge could, stand at the top too.
 */
export function nestRows(rows: Page[], parent: Property, expanded: ReadonlySet<ID>, ctx: ValueContext = {}): NestedRow[] {
  const present = new Set(rows.map((row) => row.id));
  const parentOf = new Map<ID, ID>();
  const children = new Map<ID, Page[]>();
  for (const row of rows) {
    const value = readValue(row, parent, ctx);
    const id = isIdList(value) ? value.find((item) => item !== row.id && present.has(item)) : undefined;
    if (!id) continue;
    parentOf.set(row.id, id);
    const list = children.get(id);
    if (list) list.push(row);
    else children.set(id, [row]);
  }
  // Rows reached from the top, whatever is folded: the others are caught in a loop of parents.
  const reached = new Set<ID>();
  const reach = (row: Page) => {
    if (reached.has(row.id)) return;
    reached.add(row.id);
    for (const child of children.get(row.id) ?? []) reach(child);
  };
  for (const row of rows) if (!parentOf.has(row.id)) reach(row);

  const out: NestedRow[] = [];
  const placed = new Set<ID>();
  const place = (row: Page, depth: number) => {
    if (placed.has(row.id)) return;
    placed.add(row.id);
    const below = children.get(row.id) ?? [];
    out.push({ row, depth, children: below.length });
    if (expanded.has(row.id)) for (const child of below) place(child, depth + 1);
  };
  for (const row of rows) if (!parentOf.has(row.id) || !reached.has(row.id)) place(row, 0);
  return out;
}

/**
 * New dates for the tasks waiting on those whose dates changed (`moved`): a task that would start
 * before the one it waits for is over is pushed to the day after, keeping its length, and so on
 * down the chain. Tasks with room to spare stay where they are.
 */
export function shiftDependents(rows: Page[], date: Property, blockedBy: Property, moved: ReadonlyMap<ID, DateValue>, ctx: ValueContext = {}): Map<ID, DateValue> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const waiting = new Map<ID, ID[]>();
  for (const row of rows) {
    const blockers = readValue(row, blockedBy, ctx);
    if (!isIdList(blockers)) continue;
    for (const id of blockers) {
      if (id === row.id) continue;
      const list = waiting.get(id);
      if (list) list.push(row.id);
      else waiting.set(id, [row.id]);
    }
  }
  const dates = new Map(moved);
  const valueOf = (id: ID) => {
    if (dates.has(id)) return dates.get(id)!;
    const row = byId.get(id);
    const value = row ? readValue(row, date, ctx) : null;
    return isDateValue(value) ? value : null;
  };
  const shifted = new Map<ID, DateValue>();
  // Each push carries the tasks it went through: a task waiting, through others, on itself is not
  // pushed by that loop, which would push it again and again. A cap stays, against the unforeseen.
  const queue: { id: ID; through: ReadonlySet<ID> }[] = [...moved.keys()].map((id) => ({ id, through: new Set([id]) }));
  let budget = rows.length * 4 + 16;
  while (queue.length > 0 && budget > 0) {
    const { id, through } = queue.shift()!;
    const blocker = valueOf(id);
    if (!blocker) continue;
    const end = dayOf(blocker.end ?? blocker.start);
    for (const next of waiting.get(id) ?? []) {
      if (through.has(next) || moved.has(next)) continue;
      const task = valueOf(next);
      if (!task || dayOf(task.start) > end) continue;
      if (--budget < 0) break;
      const days = daysFrom(dayOf(task.start), end) + 1;
      const value: DateValue = { ...task, start: shiftDay(task.start, days), ...(task.end ? { end: shiftDay(task.end, days) } : {}) };
      dates.set(next, value);
      shifted.set(next, value);
      queue.push({ id: next, through: new Set([...through, next]) });
    }
  }
  return shifted;
}
