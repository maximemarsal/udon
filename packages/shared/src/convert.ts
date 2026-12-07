import { MAX_OPTIONS } from "./limits";
import { formatUniqueId, isDateValue, isIdList, optionsOf, parseNumberText } from "./properties";
import { OPTION_COLORS, type Page, type PropValue, type Property, type PropertyConfig, type PropertyType, type SelectOption } from "./types";

/**
 * What happens to the values of a column when its type changes. The same code runs in the browser
 * and on the server over the same rows, so it must not depend on anything but its arguments:
 * no locale, no clock, no people's names.
 */

const TEXT_LIKE = new Set<PropertyType>(["text", "url", "email", "phone"]);
const MAX_TEXT: Partial<Record<PropertyType, number>> = { text: 20_000, url: 2_000, email: 320, phone: 64 };

/** A stored value as plain text, or null when its type has no faithful text form here. */
function asText(value: PropValue, from: Property): string | null {
  if (value === null) return null;
  switch (from.type) {
    case "text":
    case "url":
    case "email":
    case "phone":
      return typeof value === "string" ? value : null;
    case "number":
      return typeof value === "number" ? String(value) : null;
    case "unique_id":
      return formatUniqueId(value, from.config) || null;
    case "checkbox":
      return value === true ? "✓" : null;
    case "select":
    case "status":
      return typeof value === "string" ? (optionsOf(from.config).find((option) => option.id === value)?.name ?? null) : null;
    case "multi_select": {
      if (!isIdList(value)) return null;
      const names = value.map((id) => optionsOf(from.config).find((option) => option.id === id)?.name).filter(Boolean);
      return names.length ? names.join(", ") : null;
    }
    case "date":
      return isDateValue(value) ? (value.end ? `${value.start} → ${value.end}` : value.start) : null;
    default:
      return null;
  }
}

function parseDay(text: string): string | null {
  const trimmed = text.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  const french = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(trimmed);
  const parts = iso ? [iso[1]!, iso[2]!, iso[3]!] : french ? [french[3]!, french[2]!.padStart(2, "0"), french[1]!.padStart(2, "0")] : null;
  if (!parts) return null;
  const day = parts.join("-");
  return Number.isNaN(Date.parse(`${day}T00:00:00Z`)) ? null : day;
}

const TRUE_WORDS = new Set(["true", "vrai", "oui", "yes", "x", "1", "✓"]);

/** Converts every value of a column. Returns the new configuration and the value of each row that changes. */
export function convertColumn(
  rows: Page[],
  from: Property,
  toType: PropertyType,
  baseConfig: PropertyConfig,
): { config: PropertyConfig; values: Map<string, PropValue> } {
  const values = new Map<string, PropValue>();
  let config = baseConfig;
  const ordered = [...rows].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1));

  if (toType === "unique_id") {
    // Existing rows are numbered in the order they were created.
    ordered.forEach((row, index) => values.set(row.id, index + 1));
    return { config: { ...config, next: ordered.length + 1 }, values };
  }

  const hasOptions = toType === "select" || toType === "multi_select" || toType === "status";
  let options: SelectOption[] = hasOptions ? [...optionsOf(config)] : [];
  if (toType === "status") options = options.map((option) => (option.group ? option : { ...option, group: "todo" }));
  const optionNamed = (name: string): string | null => {
    const wanted = name.trim();
    if (wanted === "") return null;
    const existing = options.find((option) => option.name.toLowerCase() === wanted.toLowerCase());
    if (existing) return existing.id;
    if (options.length >= MAX_OPTIONS) return null;
    let serial = options.length;
    while (options.some((option) => option.id === `c${serial}`)) serial++;
    const created: SelectOption = { id: `c${serial}`, name: wanted.slice(0, 200), color: OPTION_COLORS[(options.length + 1) % OPTION_COLORS.length]! };
    if (toType === "status") created.group = "todo";
    options.push(created);
    return created.id;
  };

  const convert = (value: PropValue): PropValue => {
    const keepsIds = (from.type === "select" || from.type === "status" || from.type === "multi_select") && hasOptions;
    if (keepsIds) {
      const ids = (isIdList(value) ? value : typeof value === "string" ? [value] : []).filter((id) => options.some((option) => option.id === id));
      if (toType === "multi_select") return ids.length ? ids : null;
      return ids[0] ?? null;
    }
    if (toType === "checkbox") {
      if (from.type === "number") return typeof value === "number" && value !== 0;
      const text = asText(value, from);
      return text !== null && TRUE_WORDS.has(text.trim().toLowerCase());
    }
    if (toType === "number" && from.type === "checkbox") return value === true ? 1 : null;
    const text = asText(value, from);
    if (text === null) return null;
    if (TEXT_LIKE.has(toType)) return text.slice(0, MAX_TEXT[toType]) || null;
    if (toType === "number") return parseNumberText(text);
    if (toType === "date") {
      const day = parseDay(text);
      return day ? { start: day } : null;
    }
    if (toType === "select" || toType === "status") return optionNamed(text);
    if (toType === "multi_select") {
      const ids = [...new Set(text.split(",").map(optionNamed).filter((id): id is string => id !== null))];
      return ids.length ? ids : null;
    }
    // People, relations, files and computed types cannot be derived from anything else.
    return null;
  };

  for (const row of ordered) {
    const current = row.props[from.id];
    if (current === undefined) continue;
    const next = convert(current);
    if (JSON.stringify(next) !== JSON.stringify(current)) values.set(row.id, next);
  }
  if (hasOptions) config = { ...config, options };
  return { config, values };
}
