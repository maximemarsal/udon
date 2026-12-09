import type { Reminder } from "./reminders";

export type ID = string;

export const APP_NAME = "Udon";

export type PageKind = "page" | "database";

/** A date or date range. Dates are `YYYY-MM-DD`, or full ISO strings when `includeTime` is set. */
export interface DateValue {
  start: string;
  end?: string | null;
  includeTime?: boolean;
  /** A notification before the date, to whoever set it. */
  reminder?: Reminder;
}

/** A file stored by the server: an upload in a page, or a value of a `files` property. */
export interface FileRef {
  id: ID;
  name: string;
  /** Address the file is served from, relative to the site. */
  url: string;
  size: number;
  mime: string;
}

export type PropValue = string | number | boolean | string[] | DateValue | FileRef[] | null;

/**
 * What someone may do with a page, from least to most: read it, comment on it, edit it, and
 * with full access also decide who else reaches it (sharing, public link).
 */
export type AccessLevel = "none" | "read" | "comment" | "write" | "full";

/** The levels a page can give every member at once; "no access" is `restricted`. */
export type MembersLevel = Exclude<AccessLevel, "none">;

/**
 * Who reaches a page, when it differs from the rest of the workspace. Pages inside inherit it.
 * Administrators always keep access, so a page can never be orphaned.
 */
export interface PageAccess {
  /** When true, members reach the page only through an entry in `grants`. */
  restricted: boolean;
  /** When not restricted, what every member gets here; absent, what the page above gives (full access at the top). */
  members?: MembersLevel | null;
  /** Level per user id. An entry wins over the workspace role, for members and guests alike. */
  grants: Record<ID, AccessLevel>;
  /** Secret of the public read-only link, when one is enabled. */
  publicToken?: string | null;
}

/** The fonts a page can be written in: the interface's own, a serif or a monospaced one. */
export const PAGE_FONTS = ["default", "serif", "mono"] as const;
export type PageFont = (typeof PAGE_FONTS)[number];

/**
 * How a page is laid out, and whether it is locked against changes made by accident. Only what
 * differs from the default is kept. Locking is a safeguard, not a permission: whoever may edit the
 * page may unlock it. A locked database keeps its rows editable; its properties and views are fixed.
 */
export interface PageFormat {
  fullWidth?: true;
  smallText?: true;
  font?: Exclude<PageFont, "default">;
  locked?: true;
}

/** A change of format: each setting given is set, `false` or `"default"` going back to the default. */
export interface PageFormatPatch {
  fullWidth?: boolean;
  smallText?: boolean;
  font?: PageFont;
  locked?: boolean;
}

/**
 * A database's automations once `changes` are made: each one given takes the place of the one of its
 * id, or comes last when new; null takes it out. The others stay as they are, in their order.
 */
export function mergeAutomations(current: Automation[], changes: Record<ID, Automation | null>): Automation[] {
  const next = current.flatMap((item) => (item.id in changes ? (changes[item.id] ? [changes[item.id]!] : []) : [item]));
  for (const [id, automation] of Object.entries(changes)) if (automation && !current.some((item) => item.id === id)) next.push(automation);
  return next;
}

/** A format with a change applied, or undefined when everything is back to the default. */
export function applyFormat(format: PageFormat | undefined, patch: PageFormatPatch): PageFormat | undefined {
  const next: PageFormat = { ...format };
  if (patch.fullWidth !== undefined) setFlag(next, "fullWidth", patch.fullWidth);
  if (patch.smallText !== undefined) setFlag(next, "smallText", patch.smallText);
  if (patch.locked !== undefined) setFlag(next, "locked", patch.locked);
  if (patch.font !== undefined) {
    if (patch.font === "default") delete next.font;
    else next.font = patch.font;
  }
  return Object.keys(next).length ? next : undefined;
}

function setFlag(format: PageFormat, key: "fullWidth" | "smallText" | "locked", on: boolean) {
  if (on) format[key] = true;
  else delete format[key];
}

/** What sets `before` again once `after` holds: the settings that differ, back to their earlier value. */
export function revertFormat(before: PageFormat | undefined, after: PageFormat | undefined): PageFormatPatch {
  const patch: PageFormatPatch = {};
  if (Boolean(before?.fullWidth) !== Boolean(after?.fullWidth)) patch.fullWidth = Boolean(before?.fullWidth);
  if (Boolean(before?.smallText) !== Boolean(after?.smallText)) patch.smallText = Boolean(before?.smallText);
  if (Boolean(before?.locked) !== Boolean(after?.locked)) patch.locked = Boolean(before?.locked);
  if ((before?.font ?? "default") !== (after?.font ?? "default")) patch.font = before?.font ?? "default";
  return patch;
}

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
  /** Cover image address, or null. */
  cover: string | null;
  /** Sharing settings of this page, or null to inherit them from the parent. */
  access: PageAccess | null;
  /** Row property values, keyed by property id. */
  props: Record<ID, PropValue>;
  /** Fractional index among siblings. */
  position: string;
  createdAt: string;
  createdBy: ID;
  updatedAt: string;
  updatedBy: ID;
  deletedAt: string | null;
  /**
   * Set on a row that is a template of its database: a model new rows are copied from. Templates
   * are rows for everything that stores them, and for nothing that shows or counts rows.
   */
  template?: true;
  /**
   * Set on a page of the top level that is a teamspace: a section of the sidebar for a team, whose
   * pages are inside it. Its members are the people its sharing names; a closed teamspace is a
   * restricted page, which only they (and administrators) see. It stays at the top level.
   */
  teamspace?: true;
  /** Layout and lock of the page; absent while everything is as by default. */
  format?: PageFormat;
  /** On a database: what happens by itself when its rows are added or changed. */
  automations?: Automation[];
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

export const STATUS_GROUPS = ["todo", "in_progress", "done"] as const;
export type StatusGroup = (typeof STATUS_GROUPS)[number];

export interface SelectOption {
  id: ID;
  name: string;
  color: OptionColor;
  /** Status options only: the stage the option belongs to. */
  group?: StatusGroup;
}

export type NumberFormat = "number" | "integer" | "percent" | "euro" | "dollar";

export const ROLLUP_FUNCTIONS = [
  "show",
  "show_unique",
  "count",
  "count_values",
  "count_unique",
  "sum",
  "average",
  "min",
  "max",
  "percent_checked",
  "percent_not_empty",
  "earliest",
  "latest",
] as const;
export type RollupFunction = (typeof ROLLUP_FUNCTIONS)[number];

/** What a button does to its row when pressed. `@today` stands for the day it is pressed, `@me` for who presses it. */
export interface ButtonAction {
  propertyId: ID;
  value: PropValue;
}

/**
 * What starts an automation: a row arriving in the database (made there, moved there, answered by a
 * form), or a value of an existing row changing, to anything or to one value (a status, a box ticked).
 */
export type AutomationTrigger = { type: "row_added" } | { type: "property_changed"; propertyId: ID; to?: string | boolean };

/**
 * What an automation does with the row that started it: set one of its values (`@today` and `@me`
 * as on a button, `@me` being who made the change), or tell people in their inbox.
 */
export type AutomationAction =
  | { type: "set"; propertyId: ID; value: PropValue }
  | { type: "notify"; people: ID[]; propertyIds: ID[]; message: string };

export interface Automation {
  id: ID;
  name: string;
  paused?: true;
  trigger: AutomationTrigger;
  actions: AutomationAction[];
  /** Where "today" is counted, as it was where the automation was set up. */
  timeZone?: string;
}

/** What a relation of a database to itself may stand for: sub-items hang from a parent, a task waits for those blocking it. */
export const RELATION_ROLES = ["parent", "blocked_by"] as const;
export type RelationRole = (typeof RELATION_ROLES)[number];

export interface PropertyConfig {
  /** select, multi_select, status */
  options?: SelectOption[];
  /** number, and formulas or rollups that produce a number */
  numberFormat?: NumberFormat;
  /** relation: the database the rows point to */
  databaseId?: ID;
  /** relation: set on the mirror side; its values are read from that property of the other database */
  reverseOf?: ID;
  /** relation: the mirror property in the other database, when the relation shows on both sides */
  pairedId?: ID;
  /** relation: how many rows it may hold, when fewer than usual (a parent item: one) */
  limit?: 1;
  /** relation of a database to itself: what it says of a row (its parent item, the rows it waits for) */
  role?: RelationRole;
  /** rollup: the relation to follow, the property to read there, and how to combine the values */
  relationId?: ID;
  targetId?: ID;
  aggregate?: RollupFunction;
  /** formula */
  expression?: string;
  /** unique_id: optional prefix, and the number the next row receives */
  prefix?: string;
  next?: number;
  /** button */
  label?: string;
  actions?: ButtonAction[];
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

export const VIEW_TYPES = ["table", "board", "calendar", "gallery", "list", "timeline", "chart", "form"] as const;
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

export const CALCULATIONS = [
  "count_all",
  "count_values",
  "count_unique",
  "count_empty",
  "percent_empty",
  "percent_not_empty",
  "sum",
  "average",
  "median",
  "min",
  "max",
  "range",
  "checked",
  "unchecked",
  "percent_checked",
  "earliest",
  "latest",
] as const;
export type Calculation = (typeof CALCULATIONS)[number];

export interface ViewConfig {
  /** Column order and visibility. Properties missing from the list are appended, visible. */
  properties?: ViewPropertySetting[];
  sorts?: ViewSort[];
  filter?: FilterGroup | null;
  /** Board: the property whose values are the columns. Table: optional grouping. */
  groupBy?: ID | null;
  /** Calendar: the date property rows are laid out by. */
  dateBy?: ID | null;
  /** Table: what the footer shows under each column. */
  calculations?: Record<ID, Calculation>;
  /** Board and table groups hidden by the person, by group key. */
  hiddenGroups?: string[];
  /** Table: groups without a row are left out. */
  hideEmptyGroups?: boolean;
  /** The template "New" makes rows from in this view; none for an empty row. */
  defaultTemplate?: ID | null;
  /** Gallery: what the top of a card shows: nothing, the page's cover, or the first image of a files property. */
  cardCover?: "none" | "cover" | ID | null;
  cardSize?: "small" | "medium" | "large";
  /** Timeline: how much time the screen spans, and whether moving a task pushes those waiting on it. */
  timelineScale?: "week" | "month" | "quarter";
  shiftDependents?: boolean;
  /** Chart: its kind, grouped by `groupBy`, measuring a count of rows or a number property. */
  chartType?: "bar" | "horizontal" | "line" | "donut";
  chartMeasure?: "count" | "sum" | "average";
  chartMeasureBy?: ID | null;
  /** Form: its heading, the questions that need an answer, and its public link. */
  formTitle?: string;
  formDescription?: string;
  formRequired?: ID[];
  /** Secret of the public link of the form: anyone holding it may add a row. */
  formToken?: string | null;
  /** Who published the form: rows sent through the link are added in their name. Set by the reducer. */
  formBy?: ID | null;
  [key: string]: unknown;
}

export interface View {
  id: ID;
  workspaceId: ID;
  databaseId: ID;
  /**
   * Set when the view belongs to a linked block (the database shown in some other page) rather
   * than to the database itself: each block has its own views over the same rows.
   */
  linkId: ID | null;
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
