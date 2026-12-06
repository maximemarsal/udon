import { getPropertyDef, isDateValue, isEmptyValue, readValue, type TextContext } from "./properties";
import { byPosition } from "./reducer";
import type {
  FilterCondition,
  FilterGroup,
  ID,
  Page,
  PropValue,
  Property,
  View,
  ViewPropertySetting,
  ViewSort,
} from "./types";

/**
 * The view engine: pure functions shared by the browser (live views) and the server (API, exports).
 */

function isGroup(node: FilterCondition | FilterGroup): node is FilterGroup {
  return "combinator" in node;
}

function comparable(value: PropValue): string | number | boolean | null {
  if (isDateValue(value)) return value.start;
  if (Array.isArray(value)) return value.join(",");
  return value;
}

function matchCondition(
  page: Page,
  condition: FilterCondition,
  properties: Record<ID, Property>,
  ctx: TextContext,
): boolean {
  const property = properties[condition.propertyId];
  if (!property) return true;
  const def = getPropertyDef(property.type);
  if (!def) return true;
  const value = readValue(page, property);
  const target = condition.value ?? null;

  switch (condition.operator) {
    case "is_empty":
      return isEmptyValue(value);
    case "is_not_empty":
      return !isEmptyValue(value);
    case "contains":
    case "not_contains": {
      if (isEmptyValue(target)) return true;
      let found: boolean;
      if (Array.isArray(value)) {
        found = typeof target === "string" && value.includes(target);
      } else {
        const text = def.toText(value, property.config, ctx).toLowerCase();
        found = text.includes(String(comparable(target)).toLowerCase());
      }
      return condition.operator === "contains" ? found : !found;
    }
    case "eq":
    case "neq": {
      if (property.type !== "checkbox" && isEmptyValue(target)) return true;
      const equal = comparable(value) === comparable(target);
      return condition.operator === "eq" ? equal : !equal;
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      if (isEmptyValue(target)) return true;
      if (isEmptyValue(value)) return false;
      const a = comparable(value);
      const b = comparable(target);
      if (a === null || b === null || typeof a !== typeof b) return false;
      if (condition.operator === "gt") return a > b;
      if (condition.operator === "gte") return a >= b;
      if (condition.operator === "lt") return a < b;
      return a <= b;
    }
  }
}

export function matchesFilter(
  page: Page,
  filter: FilterGroup | null | undefined,
  properties: Record<ID, Property>,
  ctx: TextContext = {},
): boolean {
  if (!filter || filter.conditions.length === 0) return true;
  const results = filter.conditions.map((node) =>
    isGroup(node) ? matchesFilter(page, node, properties, ctx) : matchCondition(page, node, properties, ctx),
  );
  return filter.combinator === "and" ? results.every(Boolean) : results.some(Boolean);
}

export function sortRows(
  rows: Page[],
  sorts: ViewSort[] | undefined,
  properties: Record<ID, Property>,
  ctx: TextContext = {},
): Page[] {
  const active = (sorts ?? []).filter((sort) => properties[sort.propertyId]);
  const sorted = [...rows];
  sorted.sort((a, b) => {
    for (const sort of active) {
      const property = properties[sort.propertyId]!;
      const def = getPropertyDef(property.type);
      if (!def) continue;
      const va = readValue(a, property);
      const vb = readValue(b, property);
      const ea = isEmptyValue(va);
      const eb = isEmptyValue(vb);
      // Empty values always go last, whatever the direction.
      if (ea !== eb) return ea ? 1 : -1;
      if (ea && eb) continue;
      const order =
        property.type === "created_by" || property.type === "last_edited_by"
          ? def.toText(va, property.config, ctx).localeCompare(def.toText(vb, property.config, ctx))
          : def.compare(va, vb, property.config);
      if (order !== 0) return sort.direction === "asc" ? order : -order;
    }
    return byPosition(a, b);
  });
  return sorted;
}

/** Rows of a view: filtered, then sorted. Trashed rows are excluded. */
export function queryView(
  rows: Page[],
  view: View,
  properties: Record<ID, Property>,
  ctx: TextContext = {},
): Page[] {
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
