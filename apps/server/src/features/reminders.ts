import { isDateValue } from "@app/shared";
import { and, asc, eq, inArray, isNull, lte } from "drizzle-orm";
import type { Deps } from "../app";
import { pages, properties, reminders } from "../db/schema";
import { languageOf } from "../mail/outbox";
import { filterReadable } from "../permissions";
import { notifyUsers } from "./notifications";

/** How often due reminders are looked for. */
export const REMINDER_SWEEP_MS = 30_000;
/** Reminders looked at in one pass. */
const SWEEP_BATCH = 100;
/** A reminder due longer ago than this, the server having been stopped meanwhile, is not sent: it is no longer a reminder. */
const STALE_MS = 24 * 60 * 60 * 1000;

/** How a reminded date reads in a notification, in the language and time zone of the person reminded. */
export function describeDate(date: { start: string; includeTime?: boolean }, timeZone: string, language: "fr" | "en"): string {
  const locale = language === "fr" ? "fr-FR" : "en-US";
  if (date.includeTime) {
    return new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "short", timeZone }).format(new Date(date.start));
  }
  // A day is the same day everywhere: it is read as written.
  return new Intl.DateTimeFormat(locale, { dateStyle: "full", timeZone: "UTC" }).format(new Date(`${date.start.slice(0, 10)}T00:00:00Z`));
}

/**
 * Sends what is due. Each reminder is taken by setting when it went before anything is sent, so that two
 * servers on the same database never send one twice. Returns how many notifications went.
 */
export async function sendDueReminders(deps: Pick<Deps, "db" | "hub">, now = Date.now()): Promise<number> {
  const { db } = deps;
  const candidates = await db
    .select({ id: reminders.id })
    .from(reminders)
    .where(and(isNull(reminders.sentAt), lte(reminders.remindAt, new Date(now))))
    .orderBy(asc(reminders.remindAt))
    .limit(SWEEP_BATCH);
  if (candidates.length === 0) return 0;
  const due = await db
    .update(reminders)
    .set({ sentAt: new Date(now) })
    // Still due: one pushed later since it was read waits for its new time.
    .where(and(inArray(reminders.id, candidates.map((row) => row.id)), isNull(reminders.sentAt), lte(reminders.remindAt, new Date(now))))
    .returning();

  let sent = 0;
  for (const reminder of due) {
    if (reminder.remindAt.getTime() < now - STALE_MS) continue;
    // Asked now: the page may have gone to the trash, or out of reach of the person, since.
    const [readable] = await filterReadable(db, reminder.userId, reminder.workspaceId, [reminder.pageId], { live: true });
    if (!readable) continue;
    let label = "";
    if (reminder.key.startsWith("prop:")) {
      // The property may have been removed or changed since: the value of the row is what counts.
      const propertyId = reminder.key.slice("prop:".length);
      const [found] = await db
        .select({ name: properties.name, type: properties.type, props: pages.props })
        .from(properties)
        .innerJoin(pages, eq(pages.id, reminder.pageId))
        .where(eq(properties.id, propertyId))
        .limit(1);
      const value = found?.props[propertyId];
      if (!found || found.type !== "date" || !isDateValue(value) || !value.reminder) continue;
      label = found.name;
    }
    const language = await languageOf(db, reminder.userId);
    const when = describeDate(reminder.date, reminder.timeZone, language);
    await notifyUsers(
      deps,
      { workspaceId: reminder.workspaceId, pageId: reminder.pageId, actorId: reminder.userId, kind: "reminder", excerpt: label ? `${label} : ${when}` : when, toActor: true },
      [reminder.userId],
    );
    sent++;
  }
  return sent + (candidates.length === SWEEP_BATCH ? await sendDueReminders(deps, now) : 0);
}

/** Looks for due reminders in the background until stopped; a pass under way is waited for. */
export function startReminders(deps: Pick<Deps, "db" | "hub">): { close(): Promise<void> } {
  let running: Promise<unknown> | null = null;
  const timer = setInterval(() => {
    running ??= sendDueReminders(deps)
      .catch((error: unknown) => console.error("reminders failed", error))
      .finally(() => {
        running = null;
      });
  }, REMINDER_SWEEP_MS);
  timer.unref();
  return {
    async close() {
      clearInterval(timer);
      await running;
    },
  };
}
