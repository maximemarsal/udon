import type { ID } from "./types";

/**
 * A reminder on a date: a notification to the person who set it, some time before the date. A day
 * without a time is reminded at 9:00 in the time zone of that person, on the day or some days before.
 */
export interface Reminder {
  /** Minutes before the date: before its time, or before 9:00 on its day. */
  before: number;
  /** The time zone of whoever set it, for a day without a time. */
  timeZone: string;
  /** Who is reminded: whoever set it. Written by the reducer or the server, never taken as sent. */
  by?: ID;
}

const HOUR = 60;
const DAY = 24 * HOUR;

/** The reminders offered for a day: that day, the day before, two days before, a week before. */
export const DAY_REMINDERS = [0, DAY, 2 * DAY, 7 * DAY] as const;
/** The reminders offered for a time: at that time, then from five minutes to two days before. */
export const TIME_REMINDERS = [0, 5, 10, 15, 30, HOUR, 2 * HOUR, DAY, 2 * DAY] as const;
/** The hour a day without a time is reminded at. */
export const REMINDER_HOUR = 9;

export const remindersFor = (includeTime: boolean | undefined): readonly number[] => (includeTime ? TIME_REMINDERS : DAY_REMINDERS);

/** Whether the runtime knows this time zone. */
export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** The reminder of a date as given, checked: null when there is none, an error when it is not one. */
export function readReminder(value: unknown, includeTime: boolean | undefined): Reminder | null | string {
  if (value === undefined || value === null) return null;
  const reminder = value as Partial<Reminder>;
  if (typeof reminder !== "object") return "reminder expects { before, timeZone }";
  if (typeof reminder.before !== "number" || !remindersFor(includeTime).includes(reminder.before)) return "reminder.before is not one of the offered reminders";
  if (!isTimeZone(reminder.timeZone)) return "reminder.timeZone is not a time zone";
  return { before: reminder.before, timeZone: reminder.timeZone, ...(typeof reminder.by === "string" ? { by: reminder.by } : {}) };
}

/** The moment a day at an hour is in a time zone: the offset is that of the moment itself, summer time included. */
export function zonedTime(day: string, hour: number, timeZone: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!match) return null;
  const wall = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), hour);
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  // How far the time zone is from UTC at a given moment.
  const offset = (moment: number) => {
    const parts = Object.fromEntries(format.formatToParts(new Date(moment)).map((part) => [part.type, Number(part.value)]));
    return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!) - moment;
  };
  // Twice: the offset at the guess may differ from the one at the answer when summer time starts or ends in between.
  let moment = wall - offset(wall);
  moment = wall - offset(moment);
  return Number.isNaN(moment) ? null : new Date(moment);
}

/** When a reminder is due: before the time of the date, or before 9:00 on its day where it was set. */
export function reminderAt(date: { start: string; includeTime?: boolean }, reminder: Pick<Reminder, "before" | "timeZone">): Date | null {
  if (date.includeTime) {
    const start = new Date(date.start);
    return Number.isNaN(start.getTime()) ? null : new Date(start.getTime() - reminder.before * 60_000);
  }
  // Whole days are counted on the calendar, not in hours: "the day before" is at 9:00 on the day
  // before, even across a change of summer time.
  const day = new Date(`${date.start.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(day.getTime())) return null;
  const days = Math.floor(reminder.before / 1440);
  day.setUTCDate(day.getUTCDate() - days);
  const at = zonedTime(day.toISOString().slice(0, 10), REMINDER_HOUR, reminder.timeZone);
  if (!at || Number.isNaN(at.getTime())) return null;
  return new Date(at.getTime() - (reminder.before - days * 1440) * 60_000);
}

/**
 * The reminder of a date once written by `userId`: whoever sets a reminder is the one reminded, and a
 * reminder left as it was keeps its person, even when someone else moves the date.
 */
export function ownReminder<T extends { reminder?: Reminder }>(value: T, previous: { reminder?: Reminder } | null | undefined, userId: ID): T {
  if (!value.reminder) return value;
  const kept = previous?.reminder;
  const unchanged = kept?.by && kept.before === value.reminder.before && kept.timeZone === value.reminder.timeZone;
  return { ...value, reminder: { before: value.reminder.before, timeZone: value.reminder.timeZone, by: unchanged ? kept.by : userId } };
}
