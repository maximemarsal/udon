import {
  getPropertyDef,
  IMPLEMENTED_PROPERTY_TYPES,
  isDateValue,
  type Page,
  type PropValue,
  type Property,
  type PropertyType,
} from "@app/shared";
import {
  AtSign,
  Calendar,
  CircleChevronDown,
  Clock,
  Hash,
  Link2,
  List,
  Phone,
  SquareCheck,
  Text,
  Type,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { mutate } from "../lib/store";

/**
 * The display half of the property registry (the logic half is in the shared package).
 * A property type appears in the interface once it has an entry here and a cell in `cells.tsx`.
 */
export const propertyMeta: Partial<Record<PropertyType, { label: string; icon: LucideIcon }>> = {
  title: { label: "Titre", icon: Type },
  text: { label: "Texte", icon: Text },
  number: { label: "Nombre", icon: Hash },
  select: { label: "Sélection", icon: CircleChevronDown },
  multi_select: { label: "Sélection multiple", icon: List },
  date: { label: "Date", icon: Calendar },
  checkbox: { label: "Case à cocher", icon: SquareCheck },
  url: { label: "URL", icon: Link2 },
  email: { label: "E-mail", icon: AtSign },
  phone: { label: "Téléphone", icon: Phone },
  created_time: { label: "Date de création", icon: Clock },
  created_by: { label: "Créé par", icon: UserRound },
  last_edited_time: { label: "Dernière modification", icon: Clock },
  last_edited_by: { label: "Modifié par", icon: UserRound },
};

/** Types a person can pick when adding or converting a property. */
export const creatableTypes = IMPLEMENTED_PROPERTY_TYPES.filter((type) => type !== "title" && propertyMeta[type]);

export function isComputed(property: Property): boolean {
  return property.type !== "title" && getPropertyDef(property.type)?.computed === true;
}

export function uniqueName(base: string, taken: string[]): string {
  if (!taken.includes(base)) return base;
  for (let index = 2; ; index++) if (!taken.includes(`${base} ${index}`)) return `${base} ${index}`;
}

/** Writes one value of a row. The title is the page title; everything else lives in `props`. */
export function writeValue(page: Page, property: Property, value: PropValue): void {
  if (property.type === "title") {
    const title = typeof value === "string" ? value : "";
    if (title !== page.title) mutate([{ type: "page.update", id: page.id, patch: { title } }]);
    return;
  }
  const current = page.props[property.id] ?? null;
  if (JSON.stringify(current) === JSON.stringify(value)) return;
  mutate([{ type: "page.setProps", id: page.id, props: { [property.id]: value } }]);
}

const dayFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const momentFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function parseDay(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const date = match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDay(value: string): string {
  const date = parseDay(value);
  return date ? (value.length > 10 ? momentFormat.format(date) : dayFormat.format(date)) : "";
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

/** Reads what a person typed as a number: accepts spaces, a decimal comma, a currency or percent sign. */
export function parseNumber(input: string, percent: boolean): number | null | undefined {
  const text = input.trim();
  if (text === "") return null;
  const cleaned = text.replace(/[\s  €$]/g, "").replace(",", ".");
  const isPercent = cleaned.endsWith("%");
  const number = Number(isPercent ? cleaned.slice(0, -1) : cleaned);
  if (!Number.isFinite(number)) return undefined;
  return isPercent && percent ? number / 100 : number;
}
