import type { DateValue, ID } from "./types";

/**
 * The formula language: a small typed expression language evaluated in the browser.
 *
 *   if(prop("Payé"), "Soldé", dateBetween(now(), prop("Échéance"), "days") + " j de retard")
 *   prop("Lignes").map(current.prop("Quantité") * current.prop("Prix")).sum()
 *
 * Values are numbers, texts, booleans, dates, pages (rows reached through a relation) and lists.
 * `a.f(b)` is another way to write `f(a, b)`. Nothing here can run code: an expression is parsed
 * into a tree and the tree is walked.
 *
 * Messages are in French because they are shown as they are, under the formula being typed.
 */

export interface PageRef {
  page: ID;
}

export type FormulaValue = null | number | string | boolean | DateValue | PageRef | FormulaValue[];

export class FormulaError extends Error {
  constructor(
    message: string,
    /** Offset in the expression, when the error has a place. */
    public position?: number,
  ) {
    super(message);
    this.name = "FormulaError";
  }
}

/** What an expression is evaluated against. Supplied by the property engine. */
export interface FormulaScope {
  /** The row the formula belongs to. */
  pageId: ID;
  /**
   * Value of a property, by name, for the given row. Throws a FormulaError for an unknown name.
   * `budget` is what the evaluation asking has left: a formula read this way draws on it too.
   */
  prop(pageId: ID, name: string, budget: FormulaBudget): FormulaValue;
  titleOf(pageId: ID): string;
  now: Date;
}

// ------------------------------------------------------------------ parsing

type Node =
  | { t: "lit"; value: FormulaValue }
  | { t: "list"; items: Node[] }
  | { t: "var"; name: string; at: number }
  | { t: "call"; name: string; args: Node[]; at: number }
  | { t: "unary"; op: "-" | "not"; arg: Node }
  | { t: "binary"; op: string; left: Node; right: Node; at: number }
  | { t: "cond"; test: Node; then: Node; otherwise: Node };

interface Token {
  kind: "num" | "str" | "id" | "op" | "end";
  text: string;
  at: number;
}

const OPERATORS = ["&&", "||", "==", "!=", ">=", "<=", "+", "-", "*", "/", "%", "^", ">", "<", "!", "(", ")", "[", "]", ",", ".", "?", ":"];
const MAX_DEPTH = 120;

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index]!;
    if (/\s/.test(char)) {
      index++;
      continue;
    }
    const at = index;
    if (/[0-9]/.test(char) || (char === "." && /[0-9]/.test(source[index + 1] ?? ""))) {
      const match = /^[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?|^[0-9]+\.?/.exec(source.slice(index))!;
      tokens.push({ kind: "num", text: match[0], at });
      index += match[0].length;
      continue;
    }
    if (char === '"' || char === "'") {
      let text = "";
      index++;
      for (; ; index++) {
        const current = source[index];
        if (current === undefined) throw new FormulaError("Il manque le guillemet qui ferme ce texte.", at);
        if (current === char) break;
        if (current === "\\") {
          const next = source[++index];
          text += next === "n" ? "\n" : next === "t" ? "\t" : (next ?? "");
        } else text += current;
      }
      index++;
      tokens.push({ kind: "str", text, at });
      continue;
    }
    if (/[\p{L}_]/u.test(char)) {
      const match = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(source.slice(index))!;
      tokens.push({ kind: "id", text: match[0], at });
      index += match[0].length;
      continue;
    }
    const operator = OPERATORS.find((candidate) => source.startsWith(candidate, index));
    if (!operator) throw new FormulaError(`Caractère inattendu : « ${char} ».`, at);
    tokens.push({ kind: "op", text: operator, at });
    index += operator.length;
  }
  tokens.push({ kind: "end", text: "", at: source.length });
  return tokens;
}

const BINARY: Record<string, number> = {
  "||": 1, or: 1,
  "&&": 2, and: 2,
  "==": 3, "!=": 3,
  ">": 4, ">=": 4, "<": 4, "<=": 4,
  "+": 5, "-": 5,
  "*": 6, "/": 6, "%": 6,
  "^": 8,
};

function parse(source: string): Node {
  const tokens = tokenize(source);
  let cursor = 0;
  let depth = 0;

  const peek = () => tokens[cursor]!;
  const next = () => tokens[cursor++]!;
  const isOp = (text: string) => peek().kind === "op" && peek().text === text;
  const expectOp = (text: string, hint: string) => {
    if (!isOp(text)) throw new FormulaError(hint, peek().at);
    cursor++;
  };
  const binaryOf = (token: Token) =>
    (token.kind === "op" || token.kind === "id") && Object.hasOwn(BINARY, token.text) ? BINARY[token.text] : undefined;

  function args(): Node[] {
    const list: Node[] = [];
    if (isOp(")")) return next(), list;
    for (;;) {
      list.push(expression(0));
      if (isOp(",")) {
        cursor++;
        continue;
      }
      expectOp(")", "Il manque une parenthèse fermante.");
      return list;
    }
  }

  function primary(): Node {
    const token = next();
    if (token.kind === "num") return { t: "lit", value: Number(token.text) };
    if (token.kind === "str") return { t: "lit", value: token.text };
    if (token.kind === "id") {
      if (token.text === "true") return { t: "lit", value: true };
      if (token.text === "false") return { t: "lit", value: false };
      if (token.text === "not") return { t: "unary", op: "not", arg: unary() };
      if (isOp("(")) return cursor++, { t: "call", name: token.text, args: args(), at: token.at };
      return { t: "var", name: token.text, at: token.at };
    }
    if (token.kind === "op" && token.text === "(") {
      const inner = expression(0);
      expectOp(")", "Il manque une parenthèse fermante.");
      return inner;
    }
    if (token.kind === "op" && token.text === "[") {
      const items: Node[] = [];
      if (isOp("]")) return next(), { t: "list", items };
      for (;;) {
        items.push(expression(0));
        if (isOp(",")) {
          cursor++;
          continue;
        }
        expectOp("]", "Il manque un crochet fermant.");
        return { t: "list", items };
      }
    }
    if (token.kind === "end") throw new FormulaError("La formule est incomplète.", token.at);
    throw new FormulaError(`« ${token.text} » n'est pas attendu ici.`, token.at);
  }

  function postfix(): Node {
    let node = primary();
    while (isOp(".")) {
      cursor++;
      const name = next();
      if (name.kind !== "id") throw new FormulaError("Un nom de fonction est attendu après le point.", name.at);
      expectOp("(", `Il manque les parenthèses après « ${name.text} ».`);
      node = { t: "call", name: name.text, args: [node, ...args()], at: name.at };
    }
    return node;
  }

  function unary(): Node {
    if (isOp("-")) return cursor++, { t: "unary", op: "-", arg: unary() };
    if (isOp("!")) return cursor++, { t: "unary", op: "not", arg: unary() };
    return postfix();
  }

  function expression(minimum: number): Node {
    if (++depth > MAX_DEPTH) throw new FormulaError("La formule est trop imbriquée.");
    let left = unary();
    for (;;) {
      const token = peek();
      const precedence = binaryOf(token);
      if (precedence === undefined || precedence < minimum) break;
      cursor++;
      // Power associates to the right, everything else to the left.
      const right = expression(token.text === "^" ? precedence : precedence + 1);
      left = { t: "binary", op: token.text === "and" ? "&&" : token.text === "or" ? "||" : token.text, left, right, at: token.at };
    }
    if (minimum === 0 && isOp("?")) {
      cursor++;
      const then = expression(0);
      expectOp(":", "Il manque « : » dans la condition.");
      left = { t: "cond", test: left, then, otherwise: expression(0) };
    }
    depth--;
    return left;
  }

  const tree = expression(0);
  if (peek().kind !== "end") throw new FormulaError(`« ${peek().text} » n'est pas attendu ici.`, peek().at);
  return tree;
}

const compiled = new Map<string, Node | FormulaError>();

function compile(source: string): Node {
  let tree = compiled.get(source);
  if (!tree) {
    try {
      tree = parse(source);
    } catch (error) {
      tree = error instanceof FormulaError ? error : new FormulaError("Formule invalide.");
    }
    if (compiled.size > 500) compiled.clear();
    compiled.set(source, tree);
  }
  if (tree instanceof FormulaError) throw tree;
  return tree;
}

// ------------------------------------------------------------------ values

export function isPageRef(value: unknown): value is PageRef {
  return typeof value === "object" && value !== null && !Array.isArray(value) && "page" in value;
}

function isDate(value: unknown): value is DateValue {
  return typeof value === "object" && value !== null && !Array.isArray(value) && "start" in value;
}

const pad = (value: number, size = 2) => String(value).padStart(size, "0");

/** Reads a stored date. Day-only dates are local days, so "today" means the same thing for everyone looking. */
export function toJsDate(text: string): Date | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const date = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function dayString(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * The day a stored date falls on, where it is read: a day is itself, a moment (stored in UTC) the
 * local day it happens on. Cutting the moment's text would put 00:30 in Paris on the day before.
 */
export function localDay(text: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const date = toJsDate(text);
  return date ? dayString(date) : text.slice(0, 10);
}

function fromJsDate(date: Date, includeTime: boolean): DateValue {
  return includeTime ? { start: date.toISOString(), includeTime: true } : { start: dayString(date) };
}

function isEmpty(value: FormulaValue): boolean {
  return value === null || value === "" || (Array.isArray(value) && value.length === 0);
}

function truthy(value: FormulaValue): boolean {
  return value === true || (typeof value === "number" && value !== 0) || (typeof value !== "boolean" && typeof value !== "number" && !isEmpty(value));
}

const numberText = new Intl.NumberFormat("en-US", { maximumFractionDigits: 10, useGrouping: false });

export function formulaText(value: FormulaValue, scope: Pick<FormulaScope, "titleOf">): string {
  if (value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? numberText.format(value) : "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return value.map((item) => formulaText(item, scope)).filter(Boolean).join(", ");
  if (isPageRef(value)) return scope.titleOf(value.page);
  return value.end ? `${value.start} → ${value.end}` : value.start;
}

function toNumber(value: FormulaValue): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string") {
    const cleaned = value.replace(/[\s  €$%]/g, "").replace(",", ".");
    if (cleaned === "") return null;
    const number = Number(cleaned);
    return Number.isFinite(number) ? number : null;
  }
  return null;
}

// Built once: `localeCompare` with options sets a collator up again at every call.
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** The order of two texts as people expect it: case and accents ignored, "2" before "10". */
export function compareText(a: string, b: string): number {
  return collator.compare(a, b);
}

function compareValues(a: FormulaValue, b: FormulaValue, scope: FormulaScope): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (isDate(a) && isDate(b)) return (toJsDate(a.start)?.getTime() ?? 0) - (toJsDate(b.start)?.getTime() ?? 0);
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return compareText(formulaText(a, scope), formulaText(b, scope));
}

function equal(a: FormulaValue, b: FormulaValue, scope: FormulaScope): boolean {
  if (isEmpty(a) && isEmpty(b)) return true;
  if (typeof a === "number" || typeof b === "number" || typeof a === "boolean" || typeof b === "boolean") {
    return typeof a === typeof b && a === b;
  }
  if (isPageRef(a) && isPageRef(b)) return a.page === b.page;
  return formulaText(a, scope) === formulaText(b, scope);
}

// ------------------------------------------------------------------ evaluation

/** How many more nodes an evaluation may visit. Handed on to the formulas it reads, so they all draw on it. */
export interface FormulaBudget {
  left: number;
  /** The formulas already paid for in this evaluation: read again, they cost nothing more. */
  paid?: Set<string>;
}

/** What a formula read for itself may spend. */
export const newFormulaBudget = (): FormulaBudget => ({ left: STEP_BUDGET, paid: new Set() });

interface Env {
  scope: FormulaScope;
  vars: Record<string, FormulaValue>;
  budget: FormulaBudget;
}

/** Nodes one evaluation may visit. A formula over a few thousand related rows stays far below. */
const STEP_BUDGET = 200_000;
const MAX_TEXT = 100_000;

const UNITS: Record<string, "year" | "quarter" | "month" | "week" | "day" | "hour" | "minute"> = {};
for (const [unit, names] of Object.entries({
  year: "year years an ans année années annee annees",
  quarter: "quarter quarters trimestre trimestres",
  month: "month months mois",
  week: "week weeks semaine semaines",
  day: "day days jour jours",
  hour: "hour hours heure heures",
  minute: "minute minutes",
})) {
  for (const name of names.split(" ")) UNITS[name] = unit as (typeof UNITS)[string];
}

function unitOf(value: FormulaValue, at: number) {
  const key = typeof value === "string" ? value.toLowerCase() : "";
  const unit = Object.hasOwn(UNITS, key) ? UNITS[key] : undefined;
  if (!unit) throw new FormulaError('Unité inconnue. Utilisez "days", "weeks", "months", "years", "hours" ou "minutes".', at);
  return unit;
}

function needDate(value: FormulaValue, name: string, at: number): { date: Date; timed: boolean } | null {
  if (value === null) return null;
  if (!isDate(value)) throw new FormulaError(`${name}() attend une date.`, at);
  const date = toJsDate(value.start);
  return date ? { date, timed: value.includeTime === true } : null;
}

function flatten(values: FormulaValue[]): FormulaValue[] {
  return values.length === 1 && Array.isArray(values[0]) ? values[0] : values;
}

function numbersOf(values: FormulaValue[]): number[] {
  return flatten(values)
    .map(toNumber)
    .filter((value): value is number => value !== null);
}

function listOf(value: FormulaValue): FormulaValue[] {
  return Array.isArray(value) ? value : value === null ? [] : [value];
}

type Fn = (args: FormulaValue[], env: Env, at: number) => FormulaValue;

function shiftDate(args: FormulaValue[], sign: 1 | -1, name: string, at: number): FormulaValue {
  const source = needDate(args[0] ?? null, name, at);
  const amount = toNumber(args[1] ?? null);
  if (!source || amount === null) return null;
  const unit = unitOf(args[2] ?? "days", at);
  const date = new Date(source.date);
  const delta = sign * amount;
  if (unit === "year") date.setFullYear(date.getFullYear() + delta);
  else if (unit === "quarter") date.setMonth(date.getMonth() + delta * 3);
  else if (unit === "month") date.setMonth(date.getMonth() + delta);
  else if (unit === "week") date.setDate(date.getDate() + delta * 7);
  else if (unit === "day") date.setDate(date.getDate() + delta);
  else if (unit === "hour") date.setTime(date.getTime() + delta * 3_600_000);
  else date.setTime(date.getTime() + delta * 60_000);
  return fromJsDate(date, source.timed || unit === "hour" || unit === "minute");
}

function formatDate(date: Date, pattern: string): string {
  const name = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, options).format(date);
  return pattern.replace(/YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|HH|H|mm/g, (token) => {
    switch (token) {
      case "YYYY": return String(date.getFullYear());
      case "YY": return pad(date.getFullYear() % 100);
      case "MMMM": return name({ month: "long" });
      case "MMM": return name({ month: "short" });
      case "MM": return pad(date.getMonth() + 1);
      case "M": return String(date.getMonth() + 1);
      case "DD": return pad(date.getDate());
      case "D": return String(date.getDate());
      case "dddd": return name({ weekday: "long" });
      case "ddd": return name({ weekday: "short" });
      case "HH": return pad(date.getHours());
      case "H": return String(date.getHours());
      default: return pad(date.getMinutes());
    }
  });
}

const text = (value: FormulaValue | undefined, env: Env) => formulaText(value ?? null, env.scope);
const capped = (value: string) => (value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) : value);
const datePart = (name: string, read: (date: Date) => number): Fn => (args, _env, at) => {
  const source = needDate(args[0] ?? null, name, at);
  return source ? read(source.date) : null;
};

const FUNCTIONS: Record<string, Fn> = {
  // Logic
  empty: (args) => isEmpty(args[0] ?? null),
  not: (args) => !truthy(args[0] ?? null),

  // Numbers
  abs: (args) => ((n) => (n === null ? null : Math.abs(n)))(toNumber(args[0] ?? null)),
  ceil: (args) => ((n) => (n === null ? null : Math.ceil(n)))(toNumber(args[0] ?? null)),
  floor: (args) => ((n) => (n === null ? null : Math.floor(n)))(toNumber(args[0] ?? null)),
  sqrt: (args) => ((n) => (n === null || n < 0 ? null : Math.sqrt(n)))(toNumber(args[0] ?? null)),
  sign: (args) => ((n) => (n === null ? null : Math.sign(n)))(toNumber(args[0] ?? null)),
  exp: (args) => ((n) => (n === null ? null : Math.exp(n)))(toNumber(args[0] ?? null)),
  ln: (args) => ((n) => (n === null || n <= 0 ? null : Math.log(n)))(toNumber(args[0] ?? null)),
  log10: (args) => ((n) => (n === null || n <= 0 ? null : Math.log10(n)))(toNumber(args[0] ?? null)),
  pi: () => Math.PI,
  round(args) {
    const number = toNumber(args[0] ?? null);
    if (number === null) return null;
    const factor = 10 ** Math.max(0, Math.min(10, Math.trunc(toNumber(args[1] ?? 0) ?? 0)));
    return Math.round(number * factor) / factor;
  },
  pow: (args) => {
    const [base, exponent] = [toNumber(args[0] ?? null), toNumber(args[1] ?? null)];
    const result = base === null || exponent === null ? null : base ** exponent;
    return result !== null && Number.isFinite(result) ? result : null;
  },
  mod: (args) => {
    const [a, b] = [toNumber(args[0] ?? null), toNumber(args[1] ?? null)];
    return a === null || b === null || b === 0 ? null : a % b;
  },
  toNumber: (args) => toNumber(args[0] ?? null),
  sum: (args) => numbersOf(args).reduce((total, value) => total + value, 0),
  min: (args) => ((values) => (values.length ? Math.min(...values) : null))(numbersOf(args)),
  max: (args) => ((values) => (values.length ? Math.max(...values) : null))(numbersOf(args)),
  average: (args) => ((values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null))(numbersOf(args)),
  median(args) {
    const values = numbersOf(args).sort((a, b) => a - b);
    if (values.length === 0) return null;
    const middle = Math.floor(values.length / 2);
    return values.length % 2 ? values[middle]! : (values[middle - 1]! + values[middle]!) / 2;
  },

  // Text
  format: (args, env) => text(args[0], env),
  lower: (args, env) => text(args[0], env).toLowerCase(),
  upper: (args, env) => text(args[0], env).toUpperCase(),
  trim: (args, env) => text(args[0], env).trim(),
  length: (args, env) => (Array.isArray(args[0]) ? args[0].length : [...text(args[0], env)].length),
  startsWith: (args, env) => text(args[0], env).startsWith(text(args[1], env)),
  endsWith: (args, env) => text(args[0], env).endsWith(text(args[1], env)),
  replace: (args, env) => text(args[0], env).replace(text(args[1], env), () => text(args[2], env)),
  replaceAll: (args, env) => capped(text(args[0], env).split(text(args[1], env) || "\u0000").join(text(args[2], env))),
  repeat: (args, env) => capped(text(args[0], env).repeat(Math.max(0, Math.min(1_000, Math.trunc(toNumber(args[1] ?? 0) ?? 0))))),
  substring(args, env) {
    const characters = [...text(args[0], env)];
    const start = Math.trunc(toNumber(args[1] ?? 0) ?? 0);
    const end = args[2] === undefined || args[2] === null ? undefined : Math.trunc(toNumber(args[2]) ?? 0);
    return characters.slice(start, end).join("");
  },
  split: (args, env) => text(args[0], env).split(text(args[1] ?? ",", env)).map((part) => part.trim()),
  contains(args, env) {
    const [haystack, needle] = [args[0] ?? null, args[1] ?? null];
    if (Array.isArray(haystack)) return haystack.some((item) => equal(item, needle, env.scope));
    return text(haystack, env).toLowerCase().includes(text(needle, env).toLowerCase());
  },
  concat(args, env) {
    if (args.some(Array.isArray)) return args.flatMap(listOf);
    return capped(args.map((value) => text(value, env)).join(""));
  },
  join: (args, env) => capped(listOf(args[0] ?? null).map((item) => text(item, env)).join(text(args[1] ?? ", ", env))),

  // Lists
  first: (args) => listOf(args[0] ?? null)[0] ?? null,
  last: (args) => listOf(args[0] ?? null).at(-1) ?? null,
  at: (args) => listOf(args[0] ?? null).at(Math.trunc(toNumber(args[1] ?? 0) ?? 0)) ?? null,
  slice(args) {
    const end = args[2] === undefined || args[2] === null ? undefined : Math.trunc(toNumber(args[2]) ?? 0);
    return listOf(args[0] ?? null).slice(Math.trunc(toNumber(args[1] ?? 0) ?? 0), end);
  },
  reverse: (args) => [...listOf(args[0] ?? null)].reverse(),
  sort: (args, env) => [...listOf(args[0] ?? null)].sort((a, b) => compareValues(a, b, env.scope)),
  flat: (args) => listOf(args[0] ?? null).flatMap(listOf),
  unique(args, env) {
    const seen: FormulaValue[] = [];
    for (const item of listOf(args[0] ?? null)) if (!seen.some((known) => equal(known, item, env.scope))) seen.push(item);
    return seen;
  },

  // Dates
  now: (_args, env) => fromJsDate(env.scope.now, true),
  today: (_args, env) => fromJsDate(env.scope.now, false),
  dateAdd: (args, _env, at) => shiftDate(args, 1, "dateAdd", at),
  dateSubtract: (args, _env, at) => shiftDate(args, -1, "dateSubtract", at),
  dateBetween(args, _env, at) {
    const [a, b] = [needDate(args[0] ?? null, "dateBetween", at), needDate(args[1] ?? null, "dateBetween", at)];
    if (!a || !b) return null;
    const unit = unitOf(args[2] ?? "days", at);
    if (unit === "year" || unit === "quarter" || unit === "month") {
      let months = (a.date.getFullYear() - b.date.getFullYear()) * 12 + a.date.getMonth() - b.date.getMonth();
      // A month counts once the day of the month is reached.
      if (months > 0 && a.date.getDate() < b.date.getDate()) months--;
      if (months < 0 && a.date.getDate() > b.date.getDate()) months++;
      return Math.trunc(months / (unit === "year" ? 12 : unit === "quarter" ? 3 : 1));
    }
    if (unit === "week" || unit === "day") {
      // Whole days between calendar days, so a daylight-saving change does not eat one.
      const days = Math.round(
        (Date.UTC(a.date.getFullYear(), a.date.getMonth(), a.date.getDate()) - Date.UTC(b.date.getFullYear(), b.date.getMonth(), b.date.getDate())) / 86_400_000,
      );
      return unit === "week" ? Math.trunc(days / 7) : days;
    }
    return Math.trunc((a.date.getTime() - b.date.getTime()) / (unit === "hour" ? 3_600_000 : 60_000));
  },
  formatDate(args, env, at) {
    const source = needDate(args[0] ?? null, "formatDate", at);
    return source ? formatDate(source.date, text(args[1] ?? "DD/MM/YYYY", env)) : "";
  },
  parseDate(args, env) {
    const raw = text(args[0], env).trim();
    const french = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(raw);
    const date = french ? new Date(Number(french[3]), Number(french[2]) - 1, Number(french[1])) : toJsDate(raw);
    return date ? fromJsDate(date, !french && raw.length > 10) : null;
  },
  dateStart: (args) => (isDate(args[0]) ? { start: args[0].start, ...(args[0].includeTime ? { includeTime: true } : {}) } : null),
  dateEnd: (args) => (isDate(args[0]) ? { start: args[0].end ?? args[0].start, ...(args[0].includeTime ? { includeTime: true } : {}) } : null),
  year: datePart("year", (date) => date.getFullYear()),
  month: datePart("month", (date) => date.getMonth() + 1),
  date: datePart("date", (date) => date.getDate()),
  /** Day of the week, Monday = 1 … Sunday = 7. */
  day: datePart("day", (date) => date.getDay() || 7),
  hour: datePart("hour", (date) => date.getHours()),
  minute: datePart("minute", (date) => date.getMinutes()),
};

/** Functions whose arguments are expressions evaluated once per item, with `current` and `index` bound. */
const EACH = new Set(["map", "filter", "find", "some", "every"]);

export const FORMULA_FUNCTIONS: string[] = [...Object.keys(FUNCTIONS), ...EACH, "if", "ifs", "prop", "id"].sort();

function evaluate(node: Node, env: Env): FormulaValue {
  if (--env.budget.left < 0) throw new FormulaError("Cette formule demande trop de calculs.");
  switch (node.t) {
    case "lit":
      return node.value;
    case "list":
      return node.items.map((item) => evaluate(item, env));
    case "var": {
      if (Object.hasOwn(env.vars, node.name)) return env.vars[node.name]!;
      if (node.name === "current" || node.name === "index") {
        throw new FormulaError(`« ${node.name} » n'existe qu'à l'intérieur de map(), filter(), find(), some() ou every().`, node.at);
      }
      throw new FormulaError(`« ${node.name} » est inconnu. Pour lire une propriété, écrivez prop("${node.name}").`, node.at);
    }
    case "unary": {
      const value = evaluate(node.arg, env);
      if (node.op === "not") return !truthy(value);
      const number = toNumber(value);
      return number === null ? null : -number;
    }
    case "cond":
      return truthy(evaluate(node.test, env)) ? evaluate(node.then, env) : evaluate(node.otherwise, env);
    case "binary":
      return binary(node, env);
    case "call":
      return call(node, env);
  }
}

function binary(node: Extract<Node, { t: "binary" }>, env: Env): FormulaValue {
  if (node.op === "&&") return truthy(evaluate(node.left, env)) && truthy(evaluate(node.right, env));
  if (node.op === "||") return truthy(evaluate(node.left, env)) || truthy(evaluate(node.right, env));
  const left = evaluate(node.left, env);
  const right = evaluate(node.right, env);
  switch (node.op) {
    case "==": return equal(left, right, env.scope);
    case "!=": return !equal(left, right, env.scope);
    case ">":
    case ">=":
    case "<":
    case "<=": {
      if (isEmpty(left) || isEmpty(right)) return false;
      const order = compareValues(left, right, env.scope);
      return node.op === ">" ? order > 0 : node.op === ">=" ? order >= 0 : node.op === "<" ? order < 0 : order <= 0;
    }
    case "+":
      // Adding to a text joins; adding lists joins them; otherwise it is arithmetic.
      if (Array.isArray(left) || Array.isArray(right)) return [...listOf(left), ...listOf(right)];
      if (typeof left === "string" || typeof right === "string" || isDate(left) || isDate(right) || isPageRef(left) || isPageRef(right)) {
        return capped(formulaText(left, env.scope) + formulaText(right, env.scope));
      }
  }
  const a = toNumber(left);
  const b = toNumber(right);
  if (a === null || b === null) return node.op === "+" || node.op === "-" ? (a ?? (b === null ? null : node.op === "-" ? -b : b)) : null;
  let result: number;
  if (node.op === "+") result = a + b;
  else if (node.op === "-") result = a - b;
  else if (node.op === "*") result = a * b;
  else if (node.op === "/") result = b === 0 ? Number.NaN : a / b;
  else if (node.op === "%") result = b === 0 ? Number.NaN : a % b;
  else result = a ** b;
  return Number.isFinite(result) ? result : null;
}

function call(node: Extract<Node, { t: "call" }>, env: Env): FormulaValue {
  const { name, args, at } = node;

  if (name === "if") {
    if (args.length < 2) throw new FormulaError("if() attend une condition, puis une valeur si vrai et une valeur si faux.", at);
    return truthy(evaluate(args[0]!, env)) ? evaluate(args[1]!, env) : args[2] ? evaluate(args[2], env) : null;
  }
  if (name === "ifs") {
    for (let index = 0; index + 1 < args.length; index += 2) {
      if (truthy(evaluate(args[index]!, env))) return evaluate(args[index + 1]!, env);
    }
    return args.length % 2 === 1 ? evaluate(args.at(-1)!, env) : null;
  }
  if (name === "and") return args.every((arg) => truthy(evaluate(arg, env)));
  if (name === "or") return args.some((arg) => truthy(evaluate(arg, env)));

  if (name === "prop") {
    // prop("Nom") reads the row being computed; page.prop("Nom") reads a related row.
    const values = args.map((arg) => evaluate(arg, env));
    const [target, property] = values.length >= 2 ? [values[0]!, values[1]!] : [null, values[0] ?? null];
    if (typeof property !== "string") throw new FormulaError('prop() attend le nom d\'une propriété entre guillemets, par exemple prop("Nom").', at);
    if (values.length < 2) return env.scope.prop(env.scope.pageId, property, env.budget);
    if (target === null) return null;
    if (Array.isArray(target)) return target.map((item) => (isPageRef(item) ? env.scope.prop(item.page, property, env.budget) : null));
    if (!isPageRef(target)) throw new FormulaError(".prop() s'applique à une ligne reliée par une relation.", at);
    return env.scope.prop(target.page, property, env.budget);
  }
  if (name === "id") {
    const target = args[0] ? evaluate(args[0], env) : null;
    return isPageRef(target) ? target.page : env.scope.pageId;
  }

  if (EACH.has(name)) {
    if (args.length !== 2) throw new FormulaError(`${name}() attend une liste et une expression, par exemple liste.${name}(current > 0).`, at);
    const items = listOf(evaluate(args[0]!, env));
    const run = (item: FormulaValue, index: number) => evaluate(args[1]!, { ...env, vars: { ...env.vars, current: item, index } });
    if (name === "map") return items.map(run);
    if (name === "filter") return items.filter((item, index) => truthy(run(item, index)));
    if (name === "find") return items.find((item, index) => truthy(run(item, index))) ?? null;
    if (name === "some") return items.some((item, index) => truthy(run(item, index)));
    return items.every((item, index) => truthy(run(item, index)));
  }

  const fn = Object.hasOwn(FUNCTIONS, name) ? FUNCTIONS[name] : undefined;
  if (!fn) throw new FormulaError(`La fonction « ${name} » n'existe pas.`, at);
  return fn(args.map((arg) => evaluate(arg, env)), env, at);
}

/** Checks that an expression can be read, without evaluating it. Returns the problem, or null. */
export function checkFormula(expression: string): FormulaError | null {
  if (expression.trim() === "") return null;
  try {
    compile(expression);
    return null;
  } catch (error) {
    return error instanceof FormulaError ? error : new FormulaError("Formule invalide.");
  }
}

/**
 * Evaluates an expression for one row. Throws a FormulaError that explains what is wrong.
 * A formula read by another one is given the `budget` of its reader rather than a new one:
 * however formulas read one another, what a row costs stays bounded.
 */
export function evaluateFormula(expression: string, scope: FormulaScope, budget: FormulaBudget = { left: STEP_BUDGET }): FormulaValue {
  if (expression.trim() === "") return null;
  return evaluate(compile(expression), { scope, vars: {}, budget });
}
