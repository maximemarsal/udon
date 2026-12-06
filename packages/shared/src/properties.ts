import type {
  DateValue,
  Member,
  Page,
  PropValue,
  Property,
  PropertyConfig,
  PropertyType,
  SelectOption,
} from "./types";

/**
 * The logic half of a property type: validation, comparison, text rendering.
 * The display half (cell and editor) lives in the web app, keyed by the same `type`.
 * Adding a property type means adding one entry here and one cell component there.
 */
export interface PropertyTypeDef {
  type: PropertyType;
  /** Value is derived from the page itself and cannot be written. */
  computed?: boolean;
  defaultConfig(): PropertyConfig;
  /** Returns the canonical stored value, or throws if the input is invalid. */
  normalize(value: unknown, config: PropertyConfig): PropValue;
  compare(a: PropValue, b: PropValue, config: PropertyConfig): number;
  toText(value: PropValue, config: PropertyConfig, ctx: TextContext): string;
}

export interface TextContext {
  members?: Record<string, Member>;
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

/** Empty values sort last regardless of direction; handled by the caller. */
function compareStrings(a: PropValue, b: PropValue): number {
  return String(a ?? "").localeCompare(String(b ?? ""), undefined, { numeric: true, sensitivity: "base" });
}

function compareNumbers(a: PropValue, b: PropValue): number {
  return (typeof a === "number" ? a : 0) - (typeof b === "number" ? b : 0);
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
    compare: compareStrings,
    toText: (value) => (typeof value === "string" ? value : ""),
  };
}

function optionsOf(config: PropertyConfig): SelectOption[] {
  return Array.isArray(config.options) ? config.options : [];
}

function optionIndex(config: PropertyConfig, id: PropValue): number {
  const index = optionsOf(config).findIndex((option) => option.id === id);
  return index === -1 ? Number.MAX_SAFE_INTEGER : index;
}

function optionName(config: PropertyConfig, id: string): string {
  return optionsOf(config).find((option) => option.id === id)?.name ?? "";
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function isValidDateString(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (DATE_ONLY.test(value)) return !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
  return !Number.isNaN(Date.parse(value));
}

export function isDateValue(value: unknown): value is DateValue {
  return typeof value === "object" && value !== null && !Array.isArray(value) && "start" in value;
}

function timestampType(type: PropertyType): PropertyTypeDef {
  return {
    type,
    computed: true,
    defaultConfig: () => ({}),
    normalize: () => fail(`${type} is computed`),
    compare: compareStrings,
    toText: (value) => (typeof value === "string" ? value : ""),
  };
}

function userType(type: PropertyType): PropertyTypeDef {
  return {
    type,
    computed: true,
    defaultConfig: () => ({}),
    normalize: () => fail(`${type} is computed`),
    compare: compareStrings,
    toText: (value, _config, ctx) => (typeof value === "string" ? (ctx.members?.[value]?.name ?? "") : ""),
  };
}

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
    compare: compareNumbers,
    toText: (value, config) => formatNumber(value, config),
  },
  {
    type: "checkbox",
    defaultConfig: () => ({}),
    normalize(value) {
      if (value === null || value === undefined) return false;
      if (typeof value !== "boolean") fail("checkbox expects a boolean");
      return value;
    },
    compare: (a, b) => Number(a === true) - Number(b === true),
    toText: (value) => (value === true ? "✓" : ""),
  },
  {
    type: "select",
    defaultConfig: () => ({ options: [] }),
    normalize(value, config) {
      if (value === null || value === undefined || value === "") return null;
      if (typeof value !== "string") fail("select expects an option id");
      if (!optionsOf(config).some((option) => option.id === value)) fail("unknown select option");
      return value;
    },
    compare: (a, b, config) => optionIndex(config, a) - optionIndex(config, b),
    toText: (value, config) => (typeof value === "string" ? optionName(config, value) : ""),
  },
  {
    type: "multi_select",
    defaultConfig: () => ({ options: [] }),
    normalize(value, config) {
      if (value === null || value === undefined) return null;
      if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
        fail("multi_select expects a list of option ids");
      }
      const known = new Set(optionsOf(config).map((option) => option.id));
      const unique = [...new Set(value as string[])];
      if (unique.some((id) => !known.has(id))) fail("unknown multi_select option");
      return unique.length === 0 ? null : unique;
    },
    compare(a, b, config) {
      const first = (value: PropValue) => (Array.isArray(value) && value[0] !== undefined ? value[0] : null);
      return optionIndex(config, first(a)) - optionIndex(config, first(b));
    },
    toText: (value, config) =>
      Array.isArray(value) ? value.map((id) => optionName(config, id)).filter(Boolean).join(", ") : "",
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
      return result;
    },
    compare: (a, b) => compareStrings(isDateValue(a) ? a.start : null, isDateValue(b) ? b.start : null),
    toText: (value) => (isDateValue(value) ? (value.end ? `${value.start} → ${value.end}` : value.start) : ""),
  },
  timestampType("created_time"),
  timestampType("last_edited_time"),
  userType("created_by"),
  userType("last_edited_by"),
];

const registry = new Map<PropertyType, PropertyTypeDef>(defs.map((def) => [def.type, def]));

/** Property types that are fully supported today. The others are declared but not yet built. */
export const IMPLEMENTED_PROPERTY_TYPES: PropertyType[] = defs.map((def) => def.type);

export function getPropertyDef(type: PropertyType): PropertyTypeDef | undefined {
  return registry.get(type);
}

export function requirePropertyDef(type: PropertyType): PropertyTypeDef {
  const def = registry.get(type);
  if (!def) throw new InvalidValueError(`property type "${type}" is not available yet`);
  return def;
}

/** Reads the value of a property for a row, including computed ones. */
export function readValue(page: Page, property: Property): PropValue {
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
      return page.props[property.id] === true;
    default:
      return page.props[property.id] ?? null;
  }
}

export function formatNumber(value: PropValue, config: PropertyConfig, locale?: string): string {
  if (typeof value !== "number") return "";
  switch (config.numberFormat) {
    case "integer":
      return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value);
    case "percent":
      return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 }).format(value);
    case "euro":
      return new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" }).format(value);
    case "dollar":
      return new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(value);
    default:
      return new Intl.NumberFormat(locale, { maximumFractionDigits: 10 }).format(value);
  }
}
