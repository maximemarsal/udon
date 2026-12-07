import { locale, t } from "../../i18n";

/** Days are stored as local calendar dates, `YYYY-MM-DD`: a deadline is the same day for everyone. */
export function toIsoDay(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function fromIsoDay(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

const long = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" });

/** A day the way one says it: "Aujourd'hui", "Demain", otherwise the full date. */
export function formatDay(value: string): string {
  const date = fromIsoDay(value);
  if (!date) return value;
  const today = new Date();
  if (value === toIsoDay(today)) return t("Aujourd'hui");
  if (value === toIsoDay(addDays(today, 1))) return t("Demain");
  if (value === toIsoDay(addDays(today, -1))) return t("Hier");
  return long.format(date);
}
