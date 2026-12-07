import { locale, t } from "../i18n";

const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
const sameYear = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });
const otherYear = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
const moment = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** "à l'instant", "il y a 5 minutes", "hier", then a date: how long ago something happened. */
export function timeAgo(iso: string, now = Date.now()): string {
  const date = new Date(iso);
  const seconds = Math.round((now - date.getTime()) / 1000);
  if (seconds < 45) return t("à l'instant");
  if (seconds < 3_600) return relative.format(-Math.max(1, Math.round(seconds / 60)), "minute");
  if (seconds < 86_400) return relative.format(-Math.round(seconds / 3_600), "hour");
  if (seconds < 7 * 86_400) return relative.format(-Math.round(seconds / 86_400), "day");
  return (date.getFullYear() === new Date(now).getFullYear() ? sameYear : otherYear).format(date);
}

/** A full date with the time, for a version or a tooltip. */
export function exactTime(iso: string): string {
  return moment.format(new Date(iso));
}
