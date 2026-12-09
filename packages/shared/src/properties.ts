import { compareText, evaluateFormula, formulaText, FormulaError, isPageRef, newFormulaBudget, toJsDate, type FormulaBudget, type FormulaScope, type FormulaValue } from "./formula";
import { readReminder } from "./reminders";
import type {
  DateValue,
  FileRef,
  ID,
  Member,
  Page,
  PropValue,
  Property,
  PropertyConfig,
  PropertyType,
  Records,
  RollupFunction,
  SelectOption,
} from "./types";

/**
 * The logic half of a property type: validation, comparison, text rendering.
 * The display half (cell and editor) lives in the web app, keyed by the same `type`.
 * Adding a property type means adding one entry here and one cell component there.
 */
export interface PropertyTypeDef {
  type: PropertyType;
  /** Value is derived from the page itself or from other values, and cannot be written. */
  computed?: boolean;
  defaultConfig(): PropertyConfig;
  /** Returns the canonical stored value, or throws if the input is invalid. */
  normalize(value: unknown, config: PropertyConfig): PropValue;
  compare(a: PropValue, b: PropValue, config: PropertyConfig, ctx: ValueContext): number;
  /**
   * What `compare` orders by, when working it out costs something (an option's rank, a parsed date,
   * names): sorting works it out once per row instead of twice per comparison.
   */
  sortKey?(value: PropValue, config: PropertyConfig, ctx: ValueContext): SortKey;
  toText(value: PropValue, config: PropertyConfig, ctx: ValueContext): string;
}

/**
 * What reading a value may need beyond the row itself: people's names, and the other records
 * for relations, rollups and formulas. It also remembers what it computed: build one for a state
 * of the records (`createValueContext`), and the next from it when they change (`nextValueContext`),
 * which keeps what the change did not touch.
 */
export interface ValueContext {
  members?: Record<ID, Member>;
  records?: Records;
  now?: Date;
  /** How numbers are written (`fr-FR`, `en-US`): the language of the person reading them. The runtime's own when absent. */
  locale?: string;
  /** Internal: what was computed so far. */
  memo?: ValueMemo;
}

/** Keys are `row:property`. */
interface ValueMemo {
  /** Rollups and formulas, as `readValue` returns them. */
  values: Map<string, PropValue>;
  /** Formulas as the formulas reading them see them: lists and related rows, not their text. */
  /** Each result with what it cost to compute, which a formula reading it again pays again. */
  formulas: Map<string, { value: FormulaValue; cost: number }>;
  /** Why a formula produced nothing. */
  errors: Map<string, string>;
  /** Rows pointing at each row, by the relation that stores the link. */
  reverse: Map<ID, Map<ID, ID[]>>;
  /** Properties of each database, by name. */
  names: Map<ID, Map<string, Property>>;
  /** Rollups and formulas being computed, to notice one that reads itself. */
  running: Set<string>;
  /**
   * How many times a computation was cut short: a value reading itself, or too long a chain. What was
   * being computed then depends on where the reading started, and is not remembered.
   */
  cuts: number;
  /**
   * What each rollup and formula read while it was computed, beyond its own row: other pages
   * (`p:id`), other rollups and formulas (`k:row:property`), the rows pointing at a row through a
   * relation (`r:relation:row`), and the clock (`now`). Its own row needs no note: its key names it.
   * Schema and people are not followed either: a change of theirs starts afresh.
   */
  deps: Map<string, Set<string>>;
  /** The other way round: the rollups and formulas that read each of those. */
  dependents: Map<string, Set<string>>;
  /** Computations under way, innermost last. */
  frames: Frame[];
}

interface Frame {
  pageId: ID;
  /** What it read so far beyond its row; most formulas read nothing else, and keep nothing. */
  read: Set<string> | null;
}

/** Kept for readability at call sites that only format text. */
export type TextContext = ValueContext;

const newMemo = (): ValueMemo => ({
  values: new Map(),
  formulas: new Map(),
  errors: new Map(),
  reverse: new Map(),
  names: new Map(),
  running: new Set(),
  cuts: 0,
  deps: new Map(),
  dependents: new Map(),
  frames: [],
});

export function createValueContext(records: Records, members?: Record<ID, Member>, now: Date = new Date(), locale?: string): ValueContext {
  return { records, members, now, memo: newMemo(), ...(locale ? { locale } : {}) };
}

const topFrame = (ctx: ValueContext): Frame | undefined => ctx.memo?.frames[ctx.memo.frames.length - 1];

/** Notes that the computation under way read `node`. */
function note(ctx: ValueContext, node: string): void {
  const frame = topFrame(ctx);
  if (frame) (frame.read ??= new Set()).add(node);
}

/** A page, read by a computation: it depends on it from now on. */
function pageAt(ctx: ValueContext, id: ID): Page | undefined {
  const frame = topFrame(ctx);
  if (frame && frame.pageId !== id) (frame.read ??= new Set()).add(`p:${id}`);
  return ctx.records?.pages[id];
}

/** Computes the value of `key`, a property of `page`, noting what it reads. */
function tracked<T>(memo: ValueMemo, key: string, page: Page, compute: () => T): T {
  const frame: Frame = { pageId: page.id, read: null };
  memo.frames.push(frame);
  try {
    return compute();
  } finally {
    memo.frames.pop();
    // Kept even when it failed: a value not remembered is computed again anyway, and the ones reading it must follow it.
    if (memo.deps.has(key)) forgetDeps(memo, key);
    if (frame.read) {
      memo.deps.set(key, frame.read);
      for (const node of frame.read) {
        const readers = memo.dependents.get(node);
        if (readers) readers.add(key);
        else memo.dependents.set(node, new Set<string>().add(key));
      }
    }
  }
}

function forgetDeps(memo: ValueMemo, key: string): void {
  for (const node of memo.deps.get(key) ?? []) {
    const readers = memo.dependents.get(node);
    // Nothing kept for what nobody reads any more: rows come and go for as long as the tab stays open.
    if (readers?.delete(key) && readers.size === 0) memo.dependents.delete(node);
  }
  memo.deps.delete(key);
}

/** Drops the values of `keys` and what was computed from any of `nodes`, then what was computed from those, and so on. */
function invalidate(memo: ValueMemo, keys: string[], nodes: string[]): void {
  const queue = [...nodes];
  const dropped = new Set<string>();
  // Followed whether or not the value was kept: one that failed for its reader was not, and its readers still depend on it.
  const drop = (key: string) => {
    if (dropped.has(key)) return;
    dropped.add(key);
    forgetDeps(memo, key);
    memo.values.delete(key);
    memo.formulas.delete(key);
    memo.errors.delete(key);
    queue.push(`k:${key}`);
  };
  keys.forEach(drop);
  while (queue.length > 0) {
    const readers = memo.dependents.get(queue.pop()!);
    if (readers) [...readers].forEach(drop);
  }
}

/**
 * The ids a row of `databaseId` contributes to the rows on the other side of its relation `forwardId`.
 * A page that left the database keeps its values, but no longer counts.
 */
const linksOf = (page: Page | undefined, databaseId: ID | undefined, forwardId: ID): ID[] =>
  isLiveRow(page) && page.databaseId === databaseId && isIdList(page.props[forwardId]) ? page.props[forwardId] : [];

const sameIds = (a: ID[], b: ID[]) => a.length === b.length && a.every((id, index) => id === b[index]);

/**
 * The context for new records, taking over from `previous` what they leave valid: after a row is
 * edited, only what reads it is computed again, not every rollup and formula of the database. A
 * change of schema or of people starts afresh. `previous` keeps working, with nothing remembered.
 */
export function nextValueContext(previous: ValueContext | undefined, records: Records, members?: Record<ID, Member>, now: Date = new Date(), locale?: string): ValueContext {
  const memo = previous?.memo;
  const before = previous?.records;
  if (!memo || !before || before.properties !== records.properties || previous.members !== members || memo.frames.length > 0) {
    return createValueContext(records, members, now, locale);
  }
  // Moved, not shared: a computation still made with the old records must not fill the new memo.
  previous.memo = undefined;
  const stale: string[] = [];
  const keys: string[] = [];
  const computed = new Map<ID | null, ID[]>();
  const computedOf = (databaseId: ID | null) => {
    let ids = computed.get(databaseId);
    if (!ids) {
      ids = Object.values(records.properties)
        .filter((property) => property.databaseId === databaseId && (property.type === "formula" || property.type === "rollup"))
        .map((property) => property.id);
      computed.set(databaseId, ids);
    }
    return ids;
  };
  // `now()` moves on by the minute: a formula showing the time is not computed again at every edit.
  if (Math.floor((previous.now?.getTime() ?? 0) / 60_000) !== Math.floor(now.getTime() / 60_000)) stale.push("now");

  const changed: [Page | undefined, Page | undefined][] = [];
  if (before.pages !== records.pages) {
    for (const id in records.pages) if (records.pages[id] !== before.pages[id]) changed.push([before.pages[id], records.pages[id]]);
    for (const id in before.pages) if (!(id in records.pages)) changed.push([before.pages[id], undefined]);
  }
  for (const [old, next] of changed) {
    const id = (old ?? next)!.id;
    stale.push(`p:${id}`);
    // The values of the row itself: what they read of it is not noted, their keys say it.
    for (const databaseId of new Set([old?.databaseId ?? null, next?.databaseId ?? null])) {
      for (const propertyId of computedOf(databaseId)) keys.push(`${id}:${propertyId}`);
    }
  }

  // Rows pointing at a row change only when a row of the other side changes its links, or moves among them.
  for (const forwardId of [...memo.reverse.keys()]) {
    const databaseId = records.properties[forwardId]?.databaseId;
    let moved = false;
    for (const [old, next] of changed) {
      if (old?.databaseId !== databaseId && next?.databaseId !== databaseId) continue;
      const was = linksOf(old, databaseId, forwardId);
      const is = linksOf(next, databaseId, forwardId);
      if (sameIds(was, is) && (is.length === 0 || old?.position === next?.position)) continue;
      moved = true;
      for (const target of [...was, ...is]) stale.push(`r:${forwardId}:${target}`);
    }
    if (moved) memo.reverse.delete(forwardId);
  }

  invalidate(memo, keys, stale);
  return { records, members, now, memo, ...(locale ? { locale } : {}) };
}

export class InvalidValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidValueError";
  }
}

function fail(message: string): never {
  throw new InvalidValueError(message);
}

export function isEmptyValue(value: PropValue | undefined): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/** A list of ids (options, people, related rows), as opposed to a list of files. */
export function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function isFileList(value: unknown): value is FileRef[] {
  return Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "object" && item !== null && "url" in item);
}

export function isDateValue(value: unknown): value is DateValue {
  return typeof value === "object" && value !== null && !Array.isArray(value) && "start" in value;
}

/** A type's sort keys are either all numbers or all texts. */
export type SortKey = string | number;

export function compareSortKeys(a: SortKey, b: SortKey): number {
  return typeof a === "number" && typeof b === "number" ? a - b : compareText(String(a), String(b));
}

/** A type ordered by a key: `compare` and `sortKey` cannot disagree. Empty values sort last regardless of direction; handled by the caller. */
function keyed(sortKey: (value: PropValue, config: PropertyConfig, ctx: ValueContext) => SortKey): Pick<PropertyTypeDef, "compare" | "sortKey"> {
  return { sortKey, compare: (a, b, config, ctx) => compareSortKeys(sortKey(a, config, ctx), sortKey(b, config, ctx)) };
}

const byText = keyed((value) => String(value ?? ""));
const byNumber = keyed((value) => (typeof value === "number" ? value : 0));

function compareStrings(a: PropValue, b: PropValue): number {
  return compareText(String(a ?? ""), String(b ?? ""));
}

const dateStart = (value: PropValue) => (isDateValue(value) ? (toJsDate(value.start)?.getTime() ?? 0) : 0);

/** Order for values whose type is only known when computed (formulas, rollups). */
function compareAny(a: PropValue, b: PropValue): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  if (isDateValue(a) && isDateValue(b)) return dateStart(a) - dateStart(b);
  return compareStrings(isDateValue(a) ? a.start : a, isDateValue(b) ? b.start : b);
}

function stringType(type: PropertyType, maxLength = 20_000): PropertyTypeDef {
  return {
    type,
    defaultConfig: () => ({}),
    normalize(value) {
      if (value === null || value === undefined) return null;
      if (typeof value !== "string") fail(`${type} expects a string`);
      if (value.length > maxLength) fail(`${type} is too long`);
      return value === "" ? null : value;
    },
    ...byText,
    toText: (value) => (typeof value === "string" ? value : ""),
  };
}

export function optionsOf(config: PropertyConfig): SelectOption[] {
  return Array.isArray(config.options) ? config.options : [];
}

function optionIndex(config: PropertyConfig, id: PropValue): number {
  const index = optionsOf(config).findIndex((option) => option.id === id);
  return index === -1 ? Number.MAX_SAFE_INTEGER : index;
}

function optionName(config: PropertyConfig, id: string): string {
  return optionsOf(config).find((option) => option.id === id)?.name ?? "";
}

/** The option a row has when nothing was chosen: the first one of the "to do" stage. */
export function defaultStatusOption(config: PropertyConfig): SelectOption | undefined {
  const options = optionsOf(config);
  return options.find((option) => (option.group ?? "todo") === "todo") ?? options[0];
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function isValidDateString(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (DATE_ONLY.test(value)) return !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
  return !Number.isNaN(Date.parse(value));
}

function singleOption(type: "select" | "status"): PropertyTypeDef {
  return {
    type,
    defaultConfig: () =>
      type === "status"
        ? {
            options: [
              { id: "todo", name: "To do", color: "gray", group: "todo" },
              { id: "in_progress", name: "In progress", color: "blue", group: "in_progress" },
              { id: "done", name: "Done", color: "green", group: "done" },
            ],
          }
        : { options: [] },
    normalize(value, config) {
      if (value === null || value === undefined || value === "") return null;
      if (typeof value !== "string") fail(`${type} expects an option id`);
      if (!optionsOf(config).some((option) => option.id === value)) fail(`unknown ${type} option`);
      return value;
    },
    ...keyed((value, config) => optionIndex(config, value)),
    toText: (value, config) => (typeof value === "string" ? optionName(config, value) : ""),
  };
}

function idList(type: PropertyType, max: number, text: PropertyTypeDef["toText"]): PropertyTypeDef {
  return {
    type,
    defaultConfig: () => ({}),
    normalize(value, config) {
      if (value === null || value === undefined) return null;
      if (!isIdList(value)) fail(`${type} expects a list of ids`);
      const unique = [...new Set(value)];
      if (unique.length > (config?.limit ?? max)) fail(`${type} has too many entries`);
      return unique.length === 0 ? null : unique;
    },
    ...keyed(text),
    toText: text,
  };
}

function derived(type: PropertyType, toText: PropertyTypeDef["toText"], order: Pick<PropertyTypeDef, "compare" | "sortKey"> = { compare: compareAny }): PropertyTypeDef {
  return { type, computed: true, defaultConfig: () => ({}), normalize: () => fail(`${type} is computed`), ...order, toText };
}

const memberName = (ctx: ValueContext, id: string) => ctx.members?.[id]?.name ?? "";

function pageTitle(ctx: ValueContext, id: ID): string {
  return pageAt(ctx, id)?.title ?? "";
}

/** Text of a value whose type is only known when computed. */
function anyText(value: PropValue, config: PropertyConfig, ctx: ValueContext): string {
  if (typeof value === "number") return formatNumber(value, config, ctx.locale);
  if (typeof value === "boolean") return value ? "✓" : "";
  if (isDateValue(value)) return value.end ? `${value.start} → ${value.end}` : value.start;
  return typeof value === "string" ? value : "";
}

export function formatUniqueId(value: PropValue, config: PropertyConfig): string {
  if (typeof value !== "number") return "";
  return config.prefix ? `${config.prefix}-${value}` : String(value);
}

/** Addresses a file value may point to: this server's uploads, or a plain web link. */
const SAFE_FILE_URL = /^(\/api\/files\/|https?:\/\/)/i;

const defs: PropertyTypeDef[] = [
  { ...stringType("title", 2_000), computed: true },
  stringType("text"),
  stringType("url", 2_000),
  stringType("email", 320),
  stringType("phone", 64),
  {
    type: "number",
    defaultConfig: () => ({ numberFormat: "number" }),
    normalize(value) {
      if (value === null || value === undefined || value === "") return null;
      if (typeof value !== "number" || !Number.isFinite(value)) fail("number expects a finite number");
      return value;
    },
    ...byNumber,
    toText: (value, config, ctx) => formatNumber(value, config, ctx.locale),
  },
  {
    type: "checkbox",
    defaultConfig: () => ({}),
    normalize(value) {
      if (value === null || value === undefined) return false;
      if (typeof value !== "boolean") fail("checkbox expects a boolean");
      return value;
    },
    ...keyed((value) => Number(value === true)),
    toText: (value) => (value === true ? "✓" : ""),
  },
  singleOption("select"),
  singleOption("status"),
  {
    type: "multi_select",
    defaultConfig: () => ({ options: [] }),
    normalize(value, config) {
      if (value === null || value === undefined) return null;
      if (!isIdList(value)) fail("multi_select expects a list of option ids");
      const known = new Set(optionsOf(config).map((option) => option.id));
      const unique = [...new Set(value)];
      if (unique.some((id) => !known.has(id))) fail("unknown multi_select option");
      return unique.length === 0 ? null : unique;
    },
    ...keyed((value, config) => optionIndex(config, isIdList(value) && value[0] !== undefined ? value[0] : null)),
    toText: (value, config) =>
      isIdList(value) ? value.map((id) => optionName(config, id)).filter(Boolean).join(", ") : "",
  },
  {
    type: "date",
    defaultConfig: () => ({}),
    normalize(value) {
      if (value === null || value === undefined) return null;
      if (!isDateValue(value)) fail("date expects { start, end? }");
      if (!isValidDateString(value.start)) fail("date.start is not a valid date");
      const end = value.end ?? null;
      if (end !== null && !isValidDateString(end)) fail("date.end is not a valid date");
      const result: DateValue = { start: value.start };
      if (end !== null) result.end = end;
      if (value.includeTime === true) result.includeTime = true;
      const reminder = readReminder(value.reminder, result.includeTime);
      if (typeof reminder === "string") fail(reminder);
      if (reminder) result.reminder = reminder;
      return result;
    },
    ...keyed(dateStart),
    toText: (value) => (isDateValue(value) ? (value.end ? `${value.start} → ${value.end}` : value.start) : ""),
  },
  idList("person", 100, (value, _config, ctx) => (isIdList(value) ? value.map((id) => memberName(ctx, id)).filter(Boolean).join(", ") : "")),
  idList("relation", 500, (value, _config, ctx) => (isIdList(value) ? value.map((id) => pageTitle(ctx, id)).filter(Boolean).join(", ") : "")),
  {
    type: "files",
    defaultConfig: () => ({}),
    normalize(value) {
      if (value === null || value === undefined) return null;
      if (!Array.isArray(value) || value.length > 50) fail("files expects a list of files");
      const files = value.map((item): FileRef => {
        const file = item as Partial<FileRef> | null;
        if (!file || typeof file.id !== "string" || typeof file.name !== "string" || typeof file.url !== "string") fail("invalid file");
        if (!SAFE_FILE_URL.test(file.url)) fail("a file must be an upload or a web link");
        return { id: file.id, name: file.name, url: file.url, size: Number(file.size) || 0, mime: typeof file.mime === "string" ? file.mime : "" };
      });
      return files.length === 0 ? null : files;
    },
    ...keyed(fileNames),
    toText: (value) => fileNames(value),
  },
  derived("created_time", (value) => (typeof value === "string" ? value : ""), byText),
  derived("last_edited_time", (value) => (typeof value === "string" ? value : ""), byText),
  derived(
    "created_by",
    (value, _config, ctx) => (typeof value === "string" ? memberName(ctx, value) : ""),
    keyed((value, _config, ctx) => memberName(ctx, String(value ?? ""))),
  ),
  derived(
    "last_edited_by",
    (value, _config, ctx) => (typeof value === "string" ? memberName(ctx, value) : ""),
    keyed((value, _config, ctx) => memberName(ctx, String(value ?? ""))),
  ),
  { ...derived("unique_id", formatUniqueId, byNumber), defaultConfig: () => ({ prefix: "", next: 1 }) },
  { ...derived("formula", anyText), defaultConfig: () => ({ expression: "" }) },
  {
    ...derived("rollup", (value, config, ctx) =>
      typeof value === "number" && (config.aggregate === "percent_checked" || config.aggregate === "percent_not_empty")
        ? formatNumber(value, { numberFormat: "percent" }, ctx.locale)
        : anyText(value, config, ctx),
    ),
    defaultConfig: () => ({ aggregate: "show" }),
  },
  { ...derived("button", () => ""), defaultConfig: () => ({ label: "", actions: [] }) },
];

function fileNames(value: PropValue): string {
  return isFileList(value) ? value.map((file) => file.name).join(", ") : "";
}

const registry = new Map<PropertyType, PropertyTypeDef>(defs.map((def) => [def.type, def]));

/** Property types that are fully supported. */
export const IMPLEMENTED_PROPERTY_TYPES: PropertyType[] = defs.map((def) => def.type);

export function getPropertyDef(type: PropertyType): PropertyTypeDef | undefined {
  return registry.get(type);
}

export function requirePropertyDef(type: PropertyType): PropertyTypeDef {
  const def = registry.get(type);
  if (!def) throw new InvalidValueError(`property type "${type}" is not available yet`);
  return def;
}

/** Whether rows store nothing for this property: it is computed, or it mirrors a relation kept on the other side. */
export function isDerived(property: Property): boolean {
  return property.type === "title" ? false : registry.get(property.type)?.computed === true || isMirror(property);
}

export function isMirror(property: Property): boolean {
  return property.type === "relation" && typeof property.config.reverseOf === "string";
}

// ------------------------------------------------------------------ reading values

const NO_CONTEXT: ValueContext = {};

/** How deep rollups and formulas may read one another. A longer chain is a mistake, and would exhaust the stack. */
const MAX_NESTING = 60;

/**
 * Computes a rollup or a formula, unless that very value is already being computed further up:
 * it then reads itself, directly or through others, and gets `looped()` rather than recursing
 * without end. A chain that never comes back to itself goes through untouched.
 */
function guarded<T>(memo: ValueMemo, key: string, compute: () => T, looped: () => T): T {
  if (memo.running.has(key) || memo.running.size > MAX_NESTING) {
    memo.cuts++;
    return looped();
  }
  memo.running.add(key);
  try {
    return compute();
  } finally {
    memo.running.delete(key);
  }
}

function titlePropertyOf(ctx: ValueContext, databaseId: ID): Property | undefined {
  for (const property of Object.values(ctx.records?.properties ?? {})) {
    if (property.databaseId === databaseId && property.type === "title") return property;
  }
  return undefined;
}

/** Whether a page counts as a row of its database: one in the trash does not, nor a template. */
export const isLiveRow = (page: Page | undefined): page is Page => Boolean(page && !page.deletedAt && !page.template);

/** Rows whose relation `forwardId` points at each row, built once per context. */
function reverseIndex(ctx: ValueContext, forwardId: ID): Map<ID, ID[]> {
  const known = ctx.memo?.reverse.get(forwardId);
  if (known) return known;
  const index = new Map<ID, ID[]>();
  const forward = ctx.records?.properties[forwardId];
  if (forward && ctx.records) {
    const sources = Object.values(ctx.records.pages)
      .filter((page) => page.databaseId === forward.databaseId && isLiveRow(page))
      .sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0));
    for (const source of sources) {
      const targets = source.props[forwardId];
      if (!isIdList(targets)) continue;
      for (const target of targets) {
        const list = index.get(target);
        if (list) list.push(source.id);
        else index.set(target, [source.id]);
      }
    }
  }
  ctx.memo?.reverse.set(forwardId, index);
  return index;
}

function relatedRows(page: Page, relation: Property, ctx: ValueContext): Page[] {
  const ids = readValue(page, relation, ctx);
  if (!isIdList(ids) || !ctx.records) return [];
  const rows: Page[] = [];
  for (const id of ids) {
    const row = pageAt(ctx, id);
    if (isLiveRow(row)) rows.push(row);
  }
  return rows;
}

/** The property a rollup reads on the related rows: the chosen one, or their title when none (or a stale one) is set. */
function rollupTarget(property: Property, relation: Property, ctx: ValueContext): Property | undefined {
  const database = relation.config.databaseId;
  const chosen = property.config.targetId ? ctx.records?.properties[property.config.targetId] : undefined;
  if (chosen && chosen.databaseId === database) return chosen;
  return database ? titlePropertyOf(ctx, database) : undefined;
}

function rollup(page: Page, property: Property, ctx: ValueContext): PropValue {
  const records = ctx.records;
  const relation = property.config.relationId ? records?.properties[property.config.relationId] : undefined;
  if (!records || !relation || relation.type !== "relation" || relation.databaseId !== property.databaseId) return null;
  const rows = relatedRows(page, relation, ctx);
  const fn: RollupFunction = property.config.aggregate ?? "show";
  if (fn === "count") return rows.length;

  const target = rollupTarget(property, relation, ctx);
  if (!target) return null;
  const def = registry.get(target.type);
  const values = rows.map((row) => readValue(row, target, ctx));
  const filled = values.filter((value) => !isEmptyValue(value) && value !== false);
  const texts = () => filled.map((value) => def?.toText(value, target.config, ctx) ?? "").filter(Boolean);
  const numbers = values.filter((value): value is number => typeof value === "number");

  switch (fn) {
    case "show":
      return texts().join(", ") || null;
    case "show_unique":
      return [...new Set(texts())].join(", ") || null;
    case "count_values":
      return filled.length;
    case "count_unique":
      return new Set(texts()).size;
    case "sum":
      return numbers.reduce((total, value) => total + value, 0);
    case "average":
      return numbers.length ? numbers.reduce((total, value) => total + value, 0) / numbers.length : null;
    case "min":
      return numbers.length ? Math.min(...numbers) : null;
    case "max":
      return numbers.length ? Math.max(...numbers) : null;
    case "percent_checked":
      return rows.length ? values.filter((value) => value === true).length / rows.length : null;
    case "percent_not_empty":
      return rows.length ? filled.length / rows.length : null;
    case "earliest":
    case "latest": {
      const dates = values.filter(isDateValue).sort((a, b) => dateStart(a) - dateStart(b));
      const picked = fn === "earliest" ? dates[0] : dates.at(-1);
      return picked ? { start: picked.start, ...(picked.includeTime ? { includeTime: true } : {}) } : null;
    }
  }
}

function propertyNamed(ctx: ValueContext, databaseId: ID, name: string): Property | undefined {
  let names = ctx.memo?.names.get(databaseId);
  if (!names) {
    names = new Map();
    for (const property of Object.values(ctx.records?.properties ?? {})) {
      if (property.databaseId !== databaseId) continue;
      names.set(property.name, property);
      const folded = property.name.trim().toLowerCase();
      if (!names.has(folded)) names.set(folded, property);
    }
    ctx.memo?.names.set(databaseId, names);
  }
  return names.get(name) ?? names.get(name.trim().toLowerCase());
}

/** A value as formulas see it: names instead of ids, related rows as pages. `budget` is that of the formula reading. */
function formulaInput(page: Page, property: Property, ctx: ValueContext, budget: FormulaBudget): FormulaValue {
  if (property.type === "formula") return formula(page, property, ctx, budget);
  const value = readValue(page, property, ctx);
  switch (property.type) {
    case "select":
    case "status":
      return typeof value === "string" ? optionName(property.config, value) : null;
    case "multi_select":
      return isIdList(value) ? value.map((id) => optionName(property.config, id)).filter(Boolean) : [];
    case "person":
      return isIdList(value) ? value.map((id) => memberName(ctx, id)).filter(Boolean) : [];
    case "relation":
      return isIdList(value) ? value.filter((id) => isLiveRow(pageAt(ctx, id))).map((id) => ({ page: id })) : [];
    case "files":
      return isFileList(value) ? value.map((file) => file.name) : [];
    case "created_time":
    case "last_edited_time":
      return typeof value === "string" ? { start: value, includeTime: true } : null;
    case "created_by":
    case "last_edited_by":
      return typeof value === "string" ? memberName(ctx, value) : null;
    case "unique_id":
      return formatUniqueId(value, property.config) || null;
    case "rollup": {
      // "Show" rollups hand the individual values over, so a formula can sum or filter them.
      const fn = property.config.aggregate ?? "show";
      if (fn !== "show" && fn !== "show_unique") return isFileList(value) ? null : (value as FormulaValue);
      const relation = property.config.relationId ? ctx.records?.properties[property.config.relationId] : undefined;
      const target = relation ? rollupTarget(property, relation, ctx) : undefined;
      if (!relation || !target || !ctx.memo) return [];
      // `readValue` above stopped a rollup that shows itself; following its rows one by one must stop as well.
      return guarded(ctx.memo, `${page.id}:${property.id}`, () => relatedRows(page, relation, ctx).map((row) => formulaInput(row, target, ctx, budget)), () => []);
    }
    case "button":
      return null;
    default:
      return isFileList(value) ? null : (value as FormulaValue);
  }
}

/**
 * The result of a formula as formulas see it, computed once per context however many formulas
 * read it. Throws a FormulaError when there is none. Without a `budget` it is read for itself;
 * with one it is read by another formula, and computed on what that one has left.
 */
function formula(page: Page, property: Property, ctx: ValueContext, budget?: FormulaBudget): FormulaValue {
  const records = ctx.records;
  if (!records) return null;
  const memo = (ctx.memo ??= newMemo());
  const key = `${page.id}:${property.id}`;
  note(ctx, `k:${key}`);
  const known = memo.formulas.get(key);
  if (known !== undefined) {
    // A result remembered from another row costs what it cost the first time, once per evaluation:
    // whether a formula has too much to compute must not depend on which row was computed first.
    if (budget && !(budget.paid ??= new Set()).has(key)) {
      budget.paid.add(key);
      if ((budget.left -= known.cost) < 0) throw new FormulaError("Cette formule demande trop de calculs.");
    }
    return known.value;
  }
  const spending = budget ?? newFormulaBudget();
  const start = spending.left;
  const cuts = memo.cuts;
  const scope: FormulaScope = {
    pageId: page.id,
    // Read only by the formulas that ask for the time: only those follow the clock.
    get now() {
      note(ctx, "now");
      return ctx.now ?? new Date();
    },
    titleOf: (id) => pageTitle(ctx, id),
    prop(pageId, name, left) {
      const row = pageAt(ctx, pageId);
      if (!row?.databaseId) return null;
      const target = propertyNamed(ctx, row.databaseId, name);
      if (!target) throw new FormulaError(`Aucune propriété ne s'appelle « ${name} ».`);
      return formulaInput(row, target, ctx, left);
    },
  };
  const value = tracked(memo, key, page, () =>
    guarded(
      memo,
      key,
      () => evaluateFormula(property.config.expression ?? "", scope, spending),
      () => {
        if (memo.running.has(key)) throw new FormulaError("Cette formule dépend d'elle-même.");
        throw new FormulaError("Cette formule passe par trop d'autres formules.");
      },
    ),
  );
  // Only a whole result is remembered: a failure may be the reader's, whose budget ran out, and not this formula's.
  if (memo.cuts === cuts) memo.formulas.set(key, { value, cost: start - spending.left });
  (spending.paid ??= new Set()).add(key);
  return value;
}

function formulaResult(page: Page, property: Property, ctx: ValueContext): PropValue {
  try {
    const value = formula(page, property, ctx);
    ctx.memo?.errors.delete(`${page.id}:${property.id}`);
    if (value === null || typeof value === "number" || typeof value === "boolean") return value;
    if (typeof value === "string") return value === "" ? null : value;
    if (isDateValue(value)) return value;
    const text = formulaText(isPageRef(value) ? value : (value as FormulaValue[]), { titleOf: (id) => pageTitle(ctx, id) });
    return text === "" ? null : text;
  } catch (error) {
    ctx.memo?.errors.set(`${page.id}:${property.id}`, error instanceof FormulaError ? error.message : "Formule invalide.");
    return null;
  }
}

/** Why the formula of this row produced nothing, if it failed. Only known after the value was read. */
export function formulaProblem(page: Page, property: Property, ctx: ValueContext): string | null {
  readValue(page, property, ctx);
  return ctx.memo?.errors.get(`${page.id}:${property.id}`) ?? null;
}

/** Reads the value of a property for a row, including computed ones. */
export function readValue(page: Page, property: Property, ctx: ValueContext = NO_CONTEXT): PropValue {
  const stored = page.props[property.id] ?? null;
  switch (property.type) {
    case "title":
      return page.title === "" ? null : page.title;
    case "created_time":
      return page.createdAt;
    case "last_edited_time":
      return page.updatedAt;
    case "created_by":
      return page.createdBy;
    case "last_edited_by":
      return page.updatedBy;
    case "checkbox":
      return stored === true;
    case "number":
    case "unique_id":
      return typeof stored === "number" ? stored : null;
    case "text":
    case "url":
    case "email":
    case "phone":
      return typeof stored === "string" ? stored : null;
    case "select":
      return typeof stored === "string" && optionsOf(property.config).some((option) => option.id === stored) ? stored : null;
    case "status":
      return typeof stored === "string" && optionsOf(property.config).some((option) => option.id === stored)
        ? stored
        : (defaultStatusOption(property.config)?.id ?? null);
    case "multi_select": {
      if (!isIdList(stored)) return null;
      const known = new Set(optionsOf(property.config).map((option) => option.id));
      const kept = stored.filter((id) => known.has(id));
      return kept.length ? kept : null;
    }
    case "date":
      return isDateValue(stored) ? stored : null;
    case "person":
      return isIdList(stored) && stored.length ? stored : null;
    case "files":
      return isFileList(stored) ? stored : null;
    case "relation": {
      if (!isMirror(property)) return isIdList(stored) && stored.length ? stored : null;
      note(ctx, `r:${property.config.reverseOf}:${page.id}`);
      const sources = reverseIndex(ctx, property.config.reverseOf!).get(page.id);
      return sources?.length ? sources : null;
    }
    case "button":
      return null;
    case "rollup":
    case "formula": {
      if (!ctx.records) return null;
      // The guard against values that read themselves lives in the memo: a context always has one here.
      const memo = (ctx.memo ??= newMemo());
      const key = `${page.id}:${property.id}`;
      note(ctx, `k:${key}`);
      const cached = memo.values.get(key);
      if (cached !== undefined) return cached;
      // Asked for while being computed, a value is empty for whoever asks; the computation under way then replaces it.
      const cuts = memo.cuts;
      const value =
        property.type === "formula"
          ? formulaResult(page, property, ctx)
          : tracked(memo, key, page, () => guarded(memo, key, () => rollup(page, property, ctx), () => null));
      if (memo.cuts === cuts) memo.values.set(key, value);
      return value;
    }
    default:
      return stored;
  }
}

/** The text of a value, as shown in search, exports, filters and sorting. */
export function valueText(page: Page, property: Property, ctx: ValueContext = NO_CONTEXT): string {
  return registry.get(property.type)?.toText(readValue(page, property, ctx), property.config, ctx) ?? "";
}

const NUMBER_FORMATS: Record<NonNullable<PropertyConfig["numberFormat"]>, Intl.NumberFormatOptions> = {
  number: { maximumFractionDigits: 10 },
  integer: { maximumFractionDigits: 0 },
  percent: { style: "percent", maximumFractionDigits: 2 },
  euro: { style: "currency", currency: "EUR" },
  dollar: { style: "currency", currency: "USD" },
};

/** Formatters by locale and format. Building one costs far more than using it, and a table formats thousands of numbers. */
const numberFormatters = new Map<string, Intl.NumberFormat>();

export function formatNumber(value: PropValue, config: PropertyConfig, locale?: string): string {
  if (typeof value !== "number") return "";
  const format = config.numberFormat && Object.hasOwn(NUMBER_FORMATS, config.numberFormat) ? config.numberFormat : "number";
  const key = `${locale ?? ""}:${format}`;
  let formatter = numberFormatters.get(key);
  if (!formatter) numberFormatters.set(key, (formatter = new Intl.NumberFormat(locale, NUMBER_FORMATS[format])));
  return formatter.format(value);
}

/** Reads what a person typed as a number: spaces, a decimal comma, a currency or percent sign are fine. */
export function parseNumberText(input: string): number | null {
  const cleaned = input.replace(/[\s  €$]/g, "").replace(",", ".");
  if (cleaned === "") return null;
  const percent = cleaned.endsWith("%");
  const number = Number(percent ? cleaned.slice(0, -1) : cleaned);
  if (!Number.isFinite(number)) return null;
  return percent ? number / 100 : number;
}
