import {
  canWrite,
  dayString,
  getPropertyDef,
  isDateValue,
  isDerived,
  isIdList,
  isLiveRow,
  isMirror,
  newId,
  nextValueContext,
  positionBetween,
  resolveAccess,
  toJsDate,
  viewColumns,
  type Calculation,
  type DateToken,
  type FilterOperator,
  type ID,
  type Op,
  type Page,
  type PropertyConfig,
  type PropValue,
  type Property,
  type PropertyType,
  type RollupFunction,
  type StatusGroup,
  type ValueContext,
  type View,
  type ViewType,
} from "@app/shared";
import {
  AtSign,
  Calendar,
  ChartColumn,
  ChartGantt,
  ClipboardList,
  CircleChevronDown,
  Clock,
  Columns3,
  Hash,
  LayoutGrid,
  Link2,
  List,
  ListOrdered,
  Loader,
  MousePointerClick,
  Paperclip,
  Phone,
  Search,
  Sigma,
  SquareCheck,
  Table2,
  Text,
  Type,
  UserRound,
  Users,
  ArrowUpRight,
  type LucideIcon,
} from "lucide-react";
import { useEffect } from "react";
import { create } from "zustand";
import { locale, t, tContext } from "../i18n";
import { propertiesByDatabase, rowsByDatabase, templatesByDatabase } from "../lib/hooks";
import { databaseEnd, ensureDatabase, mutate, useStore } from "../lib/store";

/**
 * The display half of the property registry (the logic half is in the shared package).
 * A property type appears in the interface once it has an entry here and a cell in `cells.tsx`.
 */
export const propertyMeta: Record<PropertyType, { label: string; icon: LucideIcon; hint?: string }> = {
  title: { label: t("Titre"), icon: Type },
  text: { label: t("Texte"), icon: Text },
  number: { label: t("Nombre"), icon: Hash },
  select: { label: t("Sélection"), icon: CircleChevronDown },
  multi_select: { label: t("Sélection multiple"), icon: List },
  status: { label: t("Statut"), icon: Loader, hint: t("À faire, en cours, terminé") },
  date: { label: t("Date"), icon: Calendar },
  person: { label: t("Personne"), icon: Users },
  files: { label: t("Fichiers"), icon: Paperclip },
  checkbox: { label: t("Case à cocher"), icon: SquareCheck },
  url: { label: t("URL"), icon: Link2 },
  email: { label: t("E-mail"), icon: AtSign },
  phone: { label: t("Téléphone"), icon: Phone },
  relation: { label: t("Relation"), icon: ArrowUpRight, hint: t("Lier des lignes d'une autre base") },
  rollup: { label: t("Agrégation"), icon: Search, hint: t("Calculer à partir des lignes liées") },
  formula: { label: t("Formule"), icon: Sigma },
  button: { label: t("Bouton"), icon: MousePointerClick, hint: t("Modifier la ligne en un clic") },
  unique_id: { label: t("Numéro"), icon: ListOrdered, hint: t("Numéro automatique de chaque ligne") },
  created_time: { label: t("Date de création"), icon: Clock },
  created_by: { label: t("Créé par"), icon: UserRound },
  last_edited_time: { label: t("Dernière modification"), icon: Clock },
  last_edited_by: { label: t("Modifié par"), icon: UserRound },
};

/** Types a person can pick when adding or converting a property, in the order they are offered. */
export const creatableTypes = (Object.keys(propertyMeta) as PropertyType[]).filter((type) => type !== "title" && getPropertyDef(type));

export const viewMeta: Record<ViewType, { label: string; icon: LucideIcon }> = {
  table: { label: t("Table"), icon: Table2 },
  board: { label: tContext("vue", "Tableau"), icon: Columns3 },
  calendar: { label: t("Calendrier"), icon: Calendar },
  gallery: { label: t("Galerie"), icon: LayoutGrid },
  list: { label: t("Liste"), icon: List },
  timeline: { label: t("Chronologie"), icon: ChartGantt },
  chart: { label: t("Graphique"), icon: ChartColumn },
  form: { label: t("Formulaire"), icon: ClipboardList },
};

export const statusGroupLabels: Record<StatusGroup, string> = { todo: t("À faire"), in_progress: t("En cours"), done: t("Terminé") };

export const operatorLabels: Record<FilterOperator, string> = {
  contains: t("contient"),
  not_contains: t("ne contient pas"),
  eq: t("est"),
  neq: t("n'est pas"),
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  is_empty: t("est vide"),
  is_not_empty: t("n'est pas vide"),
};

export const dateOperatorLabels: Partial<Record<FilterOperator, string>> = {
  eq: t("est"),
  lt: t("est avant"),
  gt: t("est après"),
  lte: t("au plus tard"),
  gte: t("à partir de"),
  is_empty: t("est vide"),
  is_not_empty: t("n'est pas vide"),
};

export const dateTokenLabels: Record<DateToken, string> = {
  "@today": t("Aujourd'hui"),
  "@tomorrow": t("Demain"),
  "@yesterday": t("Hier"),
  "@this_week": t("Cette semaine"),
  "@next_week": t("La semaine prochaine"),
  "@last_week": t("La semaine dernière"),
  "@this_month": t("Ce mois-ci"),
  "@next_month": t("Le mois prochain"),
  "@last_month": t("Le mois dernier"),
  "@week_ago": t("Il y a une semaine"),
  "@month_ago": t("Il y a un mois"),
  "@week_ahead": t("Dans une semaine"),
  "@month_ahead": t("Dans un mois"),
};

export const calculationLabels: Record<Calculation, string> = {
  count_all: t("Nombre de lignes"),
  count_values: t("Valeurs renseignées"),
  count_unique: t("Valeurs uniques"),
  count_empty: t("Vides"),
  percent_empty: t("% vides"),
  percent_not_empty: t("% renseignées"),
  sum: t("Somme"),
  average: t("Moyenne"),
  median: t("Médiane"),
  min: t("Minimum"),
  max: t("Maximum"),
  range: t("Étendue"),
  checked: t("Cochées"),
  unchecked: t("Non cochées"),
  percent_checked: t("% cochées"),
  earliest: t("Plus ancienne"),
  latest: t("Plus récente"),
};

export const rollupLabels: Record<RollupFunction, string> = {
  show: t("Afficher les valeurs"),
  show_unique: t("Afficher les valeurs uniques"),
  count: t("Nombre de lignes liées"),
  count_values: t("Nombre de valeurs"),
  count_unique: t("Nombre de valeurs uniques"),
  sum: t("Somme"),
  average: t("Moyenne"),
  min: t("Minimum"),
  max: t("Maximum"),
  percent_checked: t("% cochées"),
  percent_not_empty: t("% renseignées"),
  earliest: t("Date la plus ancienne"),
  latest: t("Date la plus récente"),
};

/** Whether the value is worked out by the application (dates of creation, formulas, rollups…) rather than typed. */
export function isComputed(property: Property): boolean {
  return property.type !== "title" && getPropertyDef(property.type)?.computed === true;
}

export function uniqueName(base: string, taken: string[]): string {
  if (!taken.includes(base)) return base;
  for (let index = 2; ; index++) if (!taken.includes(`${base} ${index}`)) return `${base} ${index}`;
}

// ------------------------------------------------------------------ values

/** Databases a database reaches through its relations, at most `maxSteps` away, itself first. */
function reachedFrom(properties: Record<ID, Property>, databaseId: ID, maxSteps = Infinity): ID[] {
  const reached = [databaseId];
  let frontier = new Set([databaseId]);
  for (let step = 0; step < maxSteps && frontier.size > 0; step++) {
    const next = new Set<ID>();
    for (const property of Object.values(properties)) {
      const target = property.config.databaseId;
      if (property.type !== "relation" || !frontier.has(property.databaseId) || !target || reached.includes(target)) continue;
      reached.push(target);
      next.add(target);
    }
    frontier = next;
  }
  return reached;
}

const reachedCache = new WeakMap<Record<ID, Property>, Map<ID, ID[]>>();

/** Every database whose records a database's values may read, worked out once per state of the schema. */
function readDatabases(properties: Record<ID, Property>, databaseId: ID): ID[] {
  let known = reachedCache.get(properties);
  if (!known) reachedCache.set(properties, (known = new Map()));
  let reached = known.get(databaseId);
  if (!reached) known.set(databaseId, (reached = reachedFrom(properties, databaseId)));
  return reached;
}

const NOTHING: never[] = [];
const contexts = new Map<ID, { inputs: unknown[]; values: ValueContext }>();

/**
 * What a database's values are computed from: people's names, and the databases it reads (itself
 * and those its relations lead to, however far) with their rows and properties. Each list keeps its
 * identity while it is unchanged (`rowsByDatabase`), so comparing them one by one is cheap.
 */
function inputsOf(state: ReturnType<typeof useStore.getState>, databaseId: ID): unknown[] {
  const rows = rowsByDatabase(state.records.pages);
  const templates = templatesByDatabase(state.records.pages);
  const properties = propertiesByDatabase(state.records.properties);
  const inputs: unknown[] = [state.members];
  for (const id of readDatabases(state.records.properties, databaseId)) {
    // Templates show values too, on their own page: formulas of theirs follow their edits.
    inputs.push(state.records.pages[id], rows.get(id) ?? NOTHING, templates.get(id) ?? NOTHING, properties.get(id) ?? NOTHING);
  }
  return inputs;
}

/**
 * The day it is. A value context reads the clock once, when it is made (`today()`, `now()`, filters
 * such as "this week"): a new day makes new ones, even when nothing else changed since the evening before.
 */
const useToday = create<{ day: string }>(() => ({ day: dayString(new Date()) }));
let midnight: ReturnType<typeof setTimeout> | null = null;

function waitForMidnight(): void {
  if (midnight) return;
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  // A second late, so that the new date is surely the next day.
  midnight = setTimeout(() => {
    midnight = null;
    useToday.setState({ day: dayString(new Date()) });
    waitForMidnight();
  }, next.getTime() - now.getTime() + 1_000);
}

/**
 * What reading a value needs beyond its row. One context per database, shared by every cell that
 * shows it, so a formula or a rollup is computed once however often it is shown. It is replaced
 * only when something it reads changes, or on a new day: editing an unrelated page computes nothing
 * again, and editing a row computes again only what reads that row.
 */
export function useValues(databaseId: ID | null | undefined): ValueContext {
  useEffect(waitForMidnight, []);
  const day = useToday((state) => state.day);
  return useStore((state) => {
    const key = databaseId ?? "";
    const inputs = [day, ...(databaseId ? inputsOf(state, databaseId) : [state.members])];
    const known = contexts.get(key);
    if (known && known.inputs.length === inputs.length && known.inputs.every((input, index) => input === inputs[index])) return known.values;
    // Taken over from the previous one: what the change did not touch is not computed again.
    const values = nextValueContext(known?.values, state.records, state.members, new Date(), locale);
    contexts.set(key, { inputs, values });
    return values;
  });
}

/**
 * Loads the databases this one reads through relations, and theirs: rollups and formulas go two steps
 * away. Says whether this one and those are here in full, every row arrived.
 */
export function useRelatedDatabases(databaseId: ID | null | undefined): boolean {
  // A text: whoever asks is drawn again when the list changes, not whenever a property does.
  const key = useStore((state) => (databaseId ? reachedFrom(state.records.properties, databaseId, 2).slice(1).sort().join(",") : ""));
  useEffect(() => {
    for (const id of key ? key.split(",") : []) ensureDatabase(id);
  }, [key]);
  return useStore((state) =>
    [databaseId, ...(key ? key.split(",") : [])].every((id) => !id || (state.databases[id] !== "loading" && !state.databaseProgress[id])),
  );
}

/**
 * Writes one value of a row. The title is the page title; everything else lives in `props`.
 * The mirror side of a relation stores nothing: the change is written on the rows that point here.
 */
export function writeValue(page: Page, property: Property, value: PropValue): void {
  if (property.type === "title") {
    const title = typeof value === "string" ? value : "";
    if (title !== page.title) mutate([{ type: "page.update", id: page.id, patch: { title } }]);
    return;
  }
  if (isMirror(property)) {
    const { pages, properties } = useStore.getState().records;
    const forward = properties[property.config.reverseOf!];
    if (!forward) return;
    const wanted = new Set(isIdList(value) ? value : []);
    const ops: Op[] = [];
    for (const row of Object.values(pages)) {
      // Only the rows the mirror shows: a template keeps the links it was given.
      if (row.databaseId !== forward.databaseId || !isLiveRow(row)) continue;
      const stored = row.props[forward.id];
      const current = isIdList(stored) ? stored : [];
      const linked = current.includes(page.id);
      if (linked === wanted.has(row.id)) continue;
      // A relation that holds one row at most (a parent item) is moved here rather than added to.
      const next = linked ? current.filter((id) => id !== page.id) : forward.config.limit === 1 ? [page.id] : [...current, page.id];
      ops.push({ type: "page.setProps", id: row.id, props: { [forward.id]: next.length ? next : null } });
    }
    if (ops.length) mutate(ops);
    return;
  }
  if (isDerived(property)) return;
  const current = page.props[property.id] ?? null;
  if (JSON.stringify(current) === JSON.stringify(value)) return;
  mutate([{ type: "page.setProps", id: page.id, props: { [property.id]: value } }]);
}

// ------------------------------------------------------------------ creating things

/** Settings a new property starts with, beyond what the type itself defaults to. */
export function startingConfig(type: PropertyType): PropertyConfig | undefined {
  if (type === "status") {
    return {
      options: [
        { id: "todo", name: t("À faire"), color: "gray", group: "todo" },
        { id: "in_progress", name: t("En cours"), color: "blue", group: "in_progress" },
        { id: "done", name: t("Terminé"), color: "green", group: "done" },
      ],
    };
  }
  if (type === "button") return { label: t("Valider"), actions: [] };
  return undefined;
}

export function newPropertyOp(databaseId: ID, existing: Property[], type: PropertyType, config?: PropertyConfig, name?: string): Extract<Op, { type: "property.create" }> {
  // A rollup follows the first relation of the database until told otherwise.
  const relation = type === "rollup" ? existing.find((property) => property.type === "relation") : undefined;
  const merged = { ...startingConfig(type), ...(relation ? { relationId: relation.id } : {}), ...config };
  return {
    type: "property.create",
    id: newId(),
    databaseId,
    name: uniqueName(name ?? propertyMeta[type].label, existing.map((property) => property.name)),
    propertyType: type,
    position: positionBetween(existing.reduce<string | null>((max, property) => (max === null || property.position > max ? property.position : max), null), null),
    ...(Object.keys(merged).length ? { config: merged } : {}),
  };
}

/**
 * Columns of a view, in order. A table shows a new property at once; a board or a calendar
 * keeps its cards light, and a public form stays as published: they show only the properties
 * someone chose.
 */
export function shownColumns(view: View, properties: Property[]) {
  const chosen = new Set((view.config.properties ?? []).filter((setting) => setting.visible).map((setting) => setting.id));
  return viewColumns(view, properties).map((column) =>
    // A table shows every property until told otherwise; cards and forms only those chosen.
    view.type === "table" || column.property.type === "title" || chosen.has(column.id) ? column : { ...column, visible: false },
  );
}

/**
 * Gives a database shown in another page its own first view, and returns the link the views of
 * that block hang on. Views are edited through their database: someone who may only read it gets
 * no link, and the block shows the views of the database itself.
 */
export function linkDatabase(databaseId: ID): ID | null {
  const { records, user, workspace } = useStore.getState();
  if (!user || !workspace) return null;
  const access = resolveAccess((id) => records.pages[id], databaseId, user.id, workspace.role);
  if (!canWrite(access)) return null;
  const linkId = newId();
  const created = mutate([{ type: "view.create", id: newId(), databaseId, linkId, name: viewMeta.table.label, viewType: "table", position: positionBetween(null, null) }]);
  return created ? linkId : null;
}

/** A new row, placed after the last one, even one not loaded yet. `props` are the values it is born with (the column of a board, the day of a calendar). */
export function newRowOp(databaseId: ID, rows: Page[], props: Record<ID, PropValue> = {}): Extract<Op, { type: "page.create" }> {
  return { type: "page.create", id: newId(), parentId: databaseId, kind: "page", position: positionBetween(databaseEnd(databaseId, rows), null), ...(Object.keys(props).length ? { props } : {}) };
}

// ------------------------------------------------------------------ dates and numbers

const dayFormat = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
const momentFormat = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const timeFormat = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
const monthFormat = new Intl.DateTimeFormat(locale, { month: "long" });
/** The twelve months as the language names them: "janvier", "février"… */
const months = Array.from({ length: 12 }, (_, index) => monthFormat.format(new Date(2000, index, 1)).toLowerCase());
/** Whether the language writes the month before the day: 3/12 is the 12th of March in the United States. */
const monthFirst = new Intl.DateTimeFormat(locale).formatToParts(new Date()).find((part) => part.type === "month" || part.type === "day")?.type === "month";

export function formatDay(value: string): string {
  const date = toJsDate(value);
  return date ? (value.length > 10 ? momentFormat.format(date) : dayFormat.format(date)) : "";
}

export function formatTime(value: string): string {
  const date = value.length > 10 ? toJsDate(value) : null;
  return date ? timeFormat.format(date) : "";
}

export function formatDate(value: PropValue): string {
  if (!isDateValue(value)) return "";
  const start = formatDay(value.start);
  return value.end ? `${start} → ${formatDay(value.end)}` : start;
}

export function formatMoment(value: PropValue): string {
  if (typeof value !== "string") return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : momentFormat.format(date);
}

/** Reads a day typed by hand, in the order the language writes it: `12/03/2026`, `12/03`, `12 mars 2026` or `2026-03-12`. */
export function parseTypedDay(input: string, reference = new Date()): string | null {
  const text = input.trim().toLowerCase();
  if (!text) return null;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  let day: number, month: number, year: number;
  if (iso) [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else {
    const numeric = /^(\d{1,2})[/.\- ](\d{1,2})(?:[/.\- ](\d{2,4}))?$/.exec(text);
    const named = /^(\d{1,2})(?:er)?\s+([a-zéûô]+)\.?(?:\s+(\d{2,4}))?$/.exec(text);
    if (numeric) [day, month] = monthFirst ? [Number(numeric[2]), Number(numeric[1])] : [Number(numeric[1]), Number(numeric[2])];
    else if (named) {
      const fold = (word: string) => word.normalize("NFD").replace(/\p{Diacritic}/gu, "");
      const word = fold(named[2]!);
      const index = word.length < 3 ? -1 : months.findIndex((name) => fold(name).startsWith(word));
      if (index === -1) return null;
      [day, month] = [Number(named[1]), index + 1];
    } else return null;
    const rawYear = (numeric ?? named)![3];
    year = rawYear === undefined ? reference.getFullYear() : rawYear.length <= 2 ? 2000 + Number(rawYear) : Number(rawYear);
  }
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return dayString(date);
}

const editable = new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: 10 });
const editablePercent = new Intl.NumberFormat(locale, { style: "percent", useGrouping: false, maximumFractionDigits: 4 });
/** Whether the language writes one and a half "1,5": a comma is then the decimal separator, otherwise it groups thousands. */
const decimalComma = editable.format(1.5).includes(",");

/** A number as it is edited in a field: the decimal separator of the language, no grouping. */
export function editableNumber(value: number, percent = false): string {
  return (percent ? editablePercent : editable).format(value);
}

/**
 * What was typed, with the decimal point `Number` reads: "1,5" in French, "1,500.5" in English.
 * `comma` says whether the text writes decimals with a comma; by default, as the language does.
 */
export function withDecimalPoint(text: string, comma = decimalComma): string {
  return comma ? text.replace(",", ".") : text.replace(/,/g, "");
}

/**
 * Reads what a person typed as a number: accepts spaces, the decimal separator of the language (or
 * the one given), a currency or percent sign. Null when nothing is written, undefined when it is not a number.
 */
export function parseNumber(input: string, percent: boolean, comma = decimalComma): number | null | undefined {
  const text = input.trim();
  if (text === "") return null;
  const cleaned = withDecimalPoint(text.replace(/[\s  €$]/g, ""), comma);
  const isPercent = cleaned.endsWith("%");
  const digits = isPercent ? cleaned.slice(0, -1) : cleaned;
  // A sign alone ("%") is nothing written, not zero.
  if (digits === "") return null;
  const number = Number(digits);
  if (!Number.isFinite(number)) return undefined;
  return isPercent && percent ? number / 100 : number;
}
