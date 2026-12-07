import { dayString, toJsDate } from "./formula";
import {
  compareSortKeys,
  formatNumber,
  getPropertyDef,
  isDateValue,
  isEmptyValue,
  isFileList,
  isIdList,
  optionsOf,
  readValue,
  type SortKey,
  type ValueContext,
} from "./properties";
import { byPosition } from "./reducer";
import type {
  Calculation,
  FilterCondition,
  FilterGroup,
  ID,
  OptionColor,
  Page,
  PropValue,
  Property,
  View,
  ViewPropertySetting,
  ViewSort,
} from "./types";

/**
 * The view engine: filters, sorts, groups and column footers, as pure functions. Only the browser
 * runs it: computed values are read from the records in memory, so the server does not filter or sort.
 */

export function isFilterGroup(node: FilterCondition | FilterGroup): node is FilterGroup {
  return "combinator" in node;
}

/**
 * Relative days a date filter can name instead of a fixed date, so "due this week" stays true
 * next week. They are stored as the filter value and resolved when the view is computed.
 */
export const DATE_TOKENS = [
  "@today",
  "@tomorrow",
  "@yesterday",
  "@this_week",
  "@next_week",
  "@last_week",
  "@this_month",
  "@next_month",
  "@last_month",
  "@week_ago",
  "@month_ago",
  "@week_ahead",
  "@month_ahead",
] as const;
export type DateToken = (typeof DATE_TOKENS)[number];

function shifted(base: Date, days: number, months = 0): Date {
  return new Date(base.getFullYear(), base.getMonth() + months, base.getDate() + days);
}

/** The days a filter value covers, both ends included. Weeks start on Monday. */
export function resolveDays(value: PropValue | undefined, now: Date): { start: string; end: string } | null {
  if (isDateValue(value)) {
    const start = value.start.slice(0, 10);
    return { start, end: (value.end ?? value.start).slice(0, 10) };
  }
  if (typeof value !== "string") return null;
  if (!value.startsWith("@")) return /^\d{4}-\d{2}-\d{2}/.test(value) ? { start: value.slice(0, 10), end: value.slice(0, 10) } : null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const monday = shifted(today, -((today.getDay() + 6) % 7));
  const span = (start: Date, end: Date) => ({ start: dayString(start), end: dayString(end) });
  const month = (offset: number) => span(new Date(today.getFullYear(), today.getMonth() + offset, 1), new Date(today.getFullYear(), today.getMonth() + offset + 1, 0));
  switch (value as DateToken) {
    case "@today": return span(today, today);
    case "@tomorrow": return span(shifted(today, 1), shifted(today, 1));
    case "@yesterday": return span(shifted(today, -1), shifted(today, -1));
    case "@this_week": return span(monday, shifted(monday, 6));
    case "@next_week": return span(shifted(monday, 7), shifted(monday, 13));
    case "@last_week": return span(shifted(monday, -7), shifted(monday, -1));
    case "@this_month": return month(0);
    case "@next_month": return month(1);
    case "@last_month": return month(-1);
    case "@week_ago": return span(shifted(today, -7), shifted(today, -7));
    case "@month_ago": return span(shifted(today, 0, -1), shifted(today, 0, -1));
    case "@week_ahead": return span(shifted(today, 7), shifted(today, 7));
    case "@month_ahead": return span(shifted(today, 0, 1), shifted(today, 0, 1));
    default: return null;
  }
}

const TIMESTAMPS = new Set(["created_time", "last_edited_time"]);
/** Types whose single value is an id (an option, a person): filters match the id, not the name. */
const BY_ID = new Set(["select", "status", "created_by", "last_edited_by"]);

/** The local day a value falls on, for the types that are dates. */
export function dayOf(value: PropValue, property: Property): string | null {
  const raw = isDateValue(value) ? value.start : TIMESTAMPS.has(property.type) && typeof value === "string" ? value : null;
  if (raw === null) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const date = toJsDate(raw);
  return date ? dayString(date) : null;
}

function comparable(value: PropValue): string | number | boolean | null {
  if (isDateValue(value)) return value.start;
  if (isIdList(value)) return value.join(",");
  if (Array.isArray(value)) return value.map((file) => file.name).join(",");
  return value;
}

function matchCondition(page: Page, condition: FilterCondition, properties: Record<ID, Property>, ctx: ValueContext): boolean {
  const property = properties[condition.propertyId];
  if (!property) return true;
  const def = getPropertyDef(property.type);
  if (!def) return true;
  const value = readValue(page, property, ctx);
  const target = condition.value ?? null;
  const operator = condition.operator;

  if (operator === "is_empty") return isEmptyValue(value) || value === false;
  if (operator === "is_not_empty") return !isEmptyValue(value) && value !== false;

  // Dates compare by day, against a fixed date or a relative one.
  const day = dayOf(value, property);
  const days = day !== null || property.type === "date" || TIMESTAMPS.has(property.type) ? resolveDays(target, ctx.now ?? new Date()) : null;
  if (days) {
    if (day === null) return operator === "neq";
    switch (operator) {
      case "eq": case "contains": return day >= days.start && day <= days.end;
      case "neq": case "not_contains": return day < days.start || day > days.end;
      case "lt": return day < days.start;
      case "lte": return day <= days.end;
      case "gt": return day > days.end;
      case "gte": return day >= days.start;
    }
  }

  switch (operator) {
    case "contains":
    case "not_contains": {
      if (isEmptyValue(target)) return true;
      let found: boolean;
      if (isIdList(value) || BY_ID.has(property.type)) {
        // Options, people and related rows are matched by id.
        const ids = isIdList(value) ? value : typeof value === "string" ? [value] : [];
        const wanted = isIdList(target) ? target : typeof target === "string" ? [target] : [];
        found = wanted.some((id) => ids.includes(id));
      } else {
        const text = def.toText(value, property.config, ctx).toLowerCase();
        found = text.includes(String(comparable(target)).toLowerCase());
      }
      return operator === "contains" ? found : !found;
    }
    case "eq":
    case "neq": {
      if (property.type !== "checkbox" && typeof value !== "boolean" && isEmptyValue(target)) return true;
      let equal: boolean;
      if (typeof target === "boolean" || typeof value === "boolean") equal = (value === true) === (target === true);
      else if (typeof target === "number" || typeof value === "number") equal = value === target;
      else if (isIdList(value) || BY_ID.has(property.type)) equal = comparable(value) === comparable(target);
      else equal = def.toText(value, property.config, ctx).toLowerCase() === String(comparable(target) ?? "").toLowerCase();
      return operator === "eq" ? equal : !equal;
    }
    default: {
      if (isEmptyValue(target)) return true;
      if (isEmptyValue(value)) return false;
      const a = comparable(value);
      const b = comparable(target);
      if (a === null || b === null || typeof a !== typeof b) return false;
      if (operator === "gt") return a > b;
      if (operator === "gte") return a >= b;
      if (operator === "lt") return a < b;
      return a <= b;
    }
  }
}

export function matchesFilter(
  page: Page,
  filter: FilterGroup | null | undefined,
  properties: Record<ID, Property>,
  ctx: ValueContext = {},
): boolean {
  if (!filter || filter.conditions.length === 0) return true;
  const results = filter.conditions.map((node) =>
    isFilterGroup(node) ? matchesFilter(page, node, properties, ctx) : matchCondition(page, node, properties, ctx),
  );
  return filter.combinator === "and" ? results.every(Boolean) : results.some(Boolean);
}

/** How many conditions a filter holds, groups included. */
export function countConditions(filter: FilterGroup | null | undefined): number {
  return (filter?.conditions ?? []).reduce((total, node) => total + (isFilterGroup(node) ? countConditions(node) : 1), 0);
}

const EMPTY = Symbol("empty");

export function sortRows(rows: Page[], sorts: ViewSort[] | undefined, properties: Record<ID, Property>, ctx: ValueContext = {}): Page[] {
  const active = (sorts ?? []).flatMap((sort) => {
    const property = properties[sort.propertyId];
    const def = property && getPropertyDef(property.type);
    if (!property || !def) return [];
    const { sortKey } = def;
    return [
      {
        sign: sort.direction === "asc" ? 1 : -1,
        key(row: Page): PropValue | typeof EMPTY {
          const value = readValue(row, property, ctx);
          if (isEmptyValue(value)) return EMPTY;
          return sortKey ? sortKey(value, property.config, ctx) : value;
        },
        compare: sortKey ? (a: PropValue, b: PropValue) => compareSortKeys(a as SortKey, b as SortKey) : (a: PropValue, b: PropValue) => def.compare(a, b, property.config, ctx),
      },
    ];
  });
  // Values are read, and their keys worked out, once per row: a comparator would do it twice per comparison.
  const decorated = rows.map((row) => ({ row, keys: active.map((sort) => sort.key(row)) }));
  decorated.sort((a, b) => {
    for (const [index, sort] of active.entries()) {
      const ka = a.keys[index]!;
      const kb = b.keys[index]!;
      // Empty values always go last, whatever the direction.
      if (ka === EMPTY || kb === EMPTY) {
        if (ka !== kb) return ka === EMPTY ? 1 : -1;
        continue;
      }
      const order = sort.compare(ka, kb);
      if (order !== 0) return sort.sign * order;
    }
    return byPosition(a.row, b.row);
  });
  return decorated.map((item) => item.row);
}

/** Rows of a view: filtered, then sorted. Trashed rows are excluded. */
export function queryView(rows: Page[], view: View, properties: Record<ID, Property>, ctx: ValueContext = {}): Page[] {
  const visible = rows.filter((row) => !row.deletedAt && matchesFilter(row, view.config.filter, properties, ctx));
  return sortRows(visible, view.config.sorts, properties, ctx);
}

/**
 * Column order for a view. Starts from the view's own list, drops deleted properties,
 * and appends properties created since. The title column always comes first.
 */
export function viewColumns(view: View, properties: Property[]): (ViewPropertySetting & { property: Property })[] {
  const byId = new Map(properties.map((property) => [property.id, property]));
  const seen = new Set<ID>();
  const columns: (ViewPropertySetting & { property: Property })[] = [];
  for (const setting of view.config.properties ?? []) {
    const property = byId.get(setting.id);
    if (!property || seen.has(setting.id)) continue;
    seen.add(setting.id);
    columns.push({ ...setting, property });
  }
  for (const property of [...properties].sort(byPosition)) {
    if (!seen.has(property.id)) columns.push({ id: property.id, visible: true, property });
  }
  const titleIndex = columns.findIndex((column) => column.property.type === "title");
  if (titleIndex > 0) columns.unshift(...columns.splice(titleIndex, 1));
  return columns;
}

// ------------------------------------------------------------------ grouping

export const NO_GROUP = "";

export interface RowGroup {
  /** Stable key of the group: an option, person or row id, "true"/"false", a text, or `NO_GROUP`. */
  key: string;
  label: string;
  color?: OptionColor;
  /** The value a row takes when it is put in this group, or undefined when the group cannot receive rows. */
  value: PropValue | undefined;
  rows: Page[];
}

/** Property types rows can be grouped by. */
export function canGroupBy(property: Property): boolean {
  return ["select", "status", "multi_select", "person", "checkbox", "relation", "text", "number", "created_by", "last_edited_by", "formula", "rollup"].includes(property.type);
}

/**
 * Splits rows into groups by the value of a property. Options keep their order and exist even
 * when empty; a row with several values (multi-select, people, relations) appears in each.
 */
export function groupRows(rows: Page[], property: Property, ctx: ValueContext = {}, labels: { none: string; yes: string; no: string } = { none: "", yes: "✓", no: "✗" }): RowGroup[] {
  const groups = new Map<string, RowGroup>();
  const group = (key: string, label: string, value: PropValue | undefined, color?: OptionColor): RowGroup => {
    let found = groups.get(key);
    if (!found) groups.set(key, (found = { key, label, value, rows: [], ...(color ? { color } : {}) }));
    return found;
  };
  const writable = !getPropertyDef(property.type)?.computed && typeof property.config.reverseOf !== "string";
  const multi = property.type === "multi_select" || property.type === "person" || property.type === "relation";
  const valueFor = (id: string): PropValue | undefined => (writable ? (multi ? [id] : id) : undefined);

  if (property.type === "checkbox") {
    group("false", labels.no, false);
    group("true", labels.yes, true);
  } else if (property.type === "select" || property.type === "status" || property.type === "multi_select") {
    if (property.type !== "status") group(NO_GROUP, labels.none, null);
    for (const option of optionsOf(property.config)) group(option.id, option.name, valueFor(option.id), option.color);
  } else {
    group(NO_GROUP, labels.none, writable ? null : undefined);
  }

  const def = getPropertyDef(property.type);
  // Like the cell, a group never names a linked row the person cannot read, or one in the trash.
  const shownIds = (ids: string[]) => (property.type === "relation" ? ids.filter((id) => ctx.records?.pages[id] && !ctx.records.pages[id]!.deletedAt) : ids);
  for (const row of rows) {
    const value = readValue(row, property, ctx);
    if (property.type === "checkbox") {
      groups.get(String(value === true))!.rows.push(row);
    } else if (isIdList(value) && value.length > 0) {
      const ids = shownIds(value);
      if (ids.length === 0) (groups.get(NO_GROUP) ?? group(NO_GROUP, labels.none, writable ? null : undefined)).rows.push(row);
      for (const id of ids) {
        const label = property.type === "person" ? (ctx.members?.[id]?.name ?? "") : property.type === "relation" ? (ctx.records?.pages[id]?.title ?? "") : "";
        (groups.get(id) ?? group(id, label, valueFor(id))).rows.push(row);
      }
    } else if (property.type === "select" || property.type === "status") {
      // A status always resolves to an option when there is one; a select may be empty.
      const key = typeof value === "string" && groups.has(value) ? value : NO_GROUP;
      (groups.get(key) ?? group(NO_GROUP, labels.none, null)).rows.push(row);
    } else if (isEmptyValue(value) || isFileList(value)) {
      (groups.get(NO_GROUP) ?? group(NO_GROUP, labels.none, writable ? null : undefined)).rows.push(row);
    } else {
      const text = def?.toText(value, property.config, ctx) ?? "";
      const stored = property.type === "created_by" || property.type === "last_edited_by" ? undefined : writable ? value : undefined;
      group(text, text, stored).rows.push(row);
    }
  }
  return [...groups.values()];
}

// ------------------------------------------------------------------ calculations

/** The calculations that make sense for a property. */
export function calculationsFor(property: Property): Calculation[] {
  const counts: Calculation[] = ["count_all", "count_values", "count_unique", "count_empty", "percent_empty", "percent_not_empty"];
  if (property.type === "checkbox") return ["count_all", "checked", "unchecked", "percent_checked"];
  if (property.type === "number" || property.type === "formula" || property.type === "rollup") {
    return [...counts, "sum", "average", "median", "min", "max", "range"];
  }
  if (property.type === "date" || property.type === "created_time" || property.type === "last_edited_time") return [...counts, "earliest", "latest"];
  if (property.type === "button") return [];
  return counts;
}


/** The footer value of a column. Dates are returned as stored (`YYYY-MM-DD` or ISO) for the caller to format. */
export function calculate(rows: Page[], property: Property, calculation: Calculation, ctx: ValueContext = {}): string {
  const def = getPropertyDef(property.type);
  const values = rows.map((row) => readValue(row, property, ctx));
  const filled = values.filter((value) => !isEmptyValue(value) && value !== false);
  const numbers = values.filter((value): value is number => typeof value === "number").sort((a, b) => a - b);
  const number = (value: number | null) => (value === null ? "" : formatNumber(value, property.config, ctx.locale));
  const percent = (part: number, whole: number) => (whole === 0 ? "" : formatNumber(part / whole, { numberFormat: "percent" }, ctx.locale));
  const sum = numbers.reduce((total, value) => total + value, 0);

  switch (calculation) {
    case "count_all": return String(rows.length);
    case "count_values": return String(filled.length);
    case "count_unique": return String(new Set(filled.map((value) => def?.toText(value, property.config, ctx) ?? "")).size);
    case "count_empty": return String(rows.length - filled.length);
    case "percent_empty": return percent(rows.length - filled.length, rows.length);
    case "percent_not_empty": return percent(filled.length, rows.length);
    case "checked": return String(values.filter((value) => value === true).length);
    case "unchecked": return String(values.filter((value) => value !== true).length);
    case "percent_checked": return percent(values.filter((value) => value === true).length, rows.length);
    case "sum": return numbers.length ? number(sum) : "";
    case "average": return numbers.length ? number(sum / numbers.length) : "";
    case "median": {
      if (numbers.length === 0) return "";
      const middle = Math.floor(numbers.length / 2);
      return number(numbers.length % 2 ? numbers[middle]! : (numbers[middle - 1]! + numbers[middle]!) / 2);
    }
    case "min": return numbers.length ? number(numbers[0]!) : "";
    case "max": return numbers.length ? number(numbers.at(-1)!) : "";
    case "range": return numbers.length ? number(numbers.at(-1)! - numbers[0]!) : "";
    case "earliest":
    case "latest": {
      const days = values
        .map((value) => (isDateValue(value) ? value.start : typeof value === "string" ? value : null))
        .filter((value): value is string => value !== null)
        .sort((a, b) => (toJsDate(a)?.getTime() ?? 0) - (toJsDate(b)?.getTime() ?? 0));
      return (calculation === "earliest" ? days[0] : days.at(-1)) ?? "";
    }
  }
}
