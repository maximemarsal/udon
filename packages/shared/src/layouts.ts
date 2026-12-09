import { isDateValue, readValue, type ValueContext } from "./properties";
import type { Page, Property, PropValue, View } from "./types";
import { groupRows, viewColumns, type RowGroup } from "./views";

// ------------------------------------------------------------------ forms

/** Property types a form asks for: what someone can type or pick without seeing the rest of the workspace. */
export const FORM_QUESTION_TYPES = ["title", "text", "number", "select", "multi_select", "status", "date", "checkbox", "url", "email", "phone"] as const;

const asked = new Set<string>(FORM_QUESTION_TYPES);

export interface FormQuestion {
  property: Property;
  required: boolean;
}

/** The questions of a form view: the visible properties it can ask for, in the view's order. The title always comes. */
export function formQuestions(view: View, properties: Property[]): FormQuestion[] {
  const required = new Set(view.config.formRequired ?? []);
  return viewColumns(view, properties)
    .filter((column) => asked.has(column.property.type) && (column.visible || column.property.type === "title"))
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
  const day = (text: string) => text.slice(0, 10);
  if (isDateValue(value)) {
    const start = day(value.start);
    const end = value.end ? day(value.end) : start;
    return end < start ? { start: end, end: start } : { start, end };
  }
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) return { start: day(value), end: day(value) };
  return null;
}

