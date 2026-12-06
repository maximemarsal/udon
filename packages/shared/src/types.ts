export type ID = string;

export const APP_NAME = "Atelier";

export type PageKind = "page" | "database";

/** A date or date range. Dates are `YYYY-MM-DD`, or full ISO strings when `includeTime` is set. */
export interface DateValue {
  start: string;
  end?: string | null;
  includeTime?: boolean;
}

export type PropValue = string | number | boolean | string[] | DateValue | null;

/**
 * A page, a database, or a database row.
 * A row is a page whose `databaseId` is set (and whose parent is that database).
 */
export interface Page {
  id: ID;
  workspaceId: ID;
  parentId: ID | null;
  databaseId: ID | null;
  kind: PageKind;
  title: string;
  icon: string | null;
  /** Row property values, keyed by property id. */
  props: Record<ID, PropValue>;
  /** Fractional index among siblings. */
  position: string;
  createdAt: string;
  createdBy: ID;
  updatedAt: string;
  updatedBy: ID;
  deletedAt: string | null;
  /** Sequence number of the last change applied to this record. 0 while optimistic. */
  seq: number;
}

export const PROPERTY_TYPES = [
  "title",
  "text",
  "number",
  "select",
  "multi_select",
  "status",
  "date",
  "checkbox",
  "url",
  "email",
  "phone",
  "person",
  "files",
  "relation",
  "rollup",
  "formula",
  "created_time",
  "created_by",
  "last_edited_time",
  "last_edited_by",
  "unique_id",
  "button",
] as const;

export type PropertyType = (typeof PROPERTY_TYPES)[number];

export const OPTION_COLORS = [
  "gray",
  "brown",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "red",
] as const;

export type OptionColor = (typeof OPTION_COLORS)[number];

export interface SelectOption {
  id: ID;
  name: string;
  color: OptionColor;
}

export type NumberFormat = "number" | "integer" | "percent" | "euro" | "dollar";

export interface PropertyConfig {
  options?: SelectOption[];
  numberFormat?: NumberFormat;
  [key: string]: unknown;
}

export interface Property {
  id: ID;
  workspaceId: ID;
  databaseId: ID;
  name: string;
  type: PropertyType;
  config: PropertyConfig;
  position: string;
  seq: number;
}

export const VIEW_TYPES = ["table", "board", "calendar"] as const;
export type ViewType = (typeof VIEW_TYPES)[number];

export type SortDirection = "asc" | "desc";

export interface ViewSort {
  propertyId: ID;
  direction: SortDirection;
}

export const FILTER_OPERATORS = [
  "contains",
  "not_contains",
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "is_empty",
  "is_not_empty",
] as const;

export type FilterOperator = (typeof FILTER_OPERATORS)[number];

export interface FilterCondition {
  propertyId: ID;
  operator: FilterOperator;
  value?: PropValue;
}

export interface FilterGroup {
  combinator: "and" | "or";
  conditions: (FilterCondition | FilterGroup)[];
}

export interface ViewPropertySetting {
  id: ID;
  visible: boolean;
  width?: number;
}

export interface ViewConfig {
  /** Column order and visibility. Properties missing from the list are appended, visible. */
  properties?: ViewPropertySetting[];
  sorts?: ViewSort[];
  filter?: FilterGroup | null;
  /** Board: property to group by. Calendar: date property to lay out by. */
  groupBy?: ID | null;
  [key: string]: unknown;
}

export interface View {
  id: ID;
  workspaceId: ID;
  databaseId: ID;
  name: string;
  type: ViewType;
  config: ViewConfig;
  position: string;
  seq: number;
}

export type Role = "owner" | "admin" | "member" | "guest";

export interface Member {
  userId: ID;
  name: string;
  email: string;
  image: string | null;
  role: Role;
}

export interface Records {
  pages: Record<ID, Page>;
  properties: Record<ID, Property>;
  views: Record<ID, View>;
}

export function emptyRecords(): Records {
  return { pages: {}, properties: {}, views: {} };
}
