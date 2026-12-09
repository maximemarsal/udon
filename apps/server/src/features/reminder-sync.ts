import { isDateValue, readReminder, reminderAt, type DateValue, type ID, type Page } from "@app/shared";
import { and, eq, inArray, like, notInArray, sql } from "drizzle-orm";
import * as Y from "yjs";
import type { Db, DbTx } from "../db";
import { pages, reminders, user as users } from "../db/schema";
import { eachBodyNode } from "./text";

/*
 * Keeps the table of reminders in step with what they are read from: the values of rows, as each
 * transaction writes them, and the mentions of days in bodies, as each body is saved. Sending them is
 * in `reminders.ts`.
 */

interface Wanted {
  key: string;
  userId: ID;
  remindAt: Date;
  date: { start: string; includeTime?: boolean };
  timeZone: string;
}

/** The reminders the values of a row ask for, one per date property that has one. */
function rowReminders(page: Page | undefined): Wanted[] {
  if (!page?.databaseId || page.template) return [];
  const wanted: Wanted[] = [];
  for (const [propertyId, value] of Object.entries(page.props)) {
    if (!isDateValue(value) || !value.reminder?.by) continue;
    const remindAt = reminderAt(value, value.reminder);
    if (!remindAt) continue;
    wanted.push({ key: `prop:${propertyId}`, userId: value.reminder.by, remindAt, date: dateOf(value), timeZone: value.reminder.timeZone });
  }
  return wanted;
}

const dateOf = (value: DateValue) => ({ start: value.start, ...(value.includeTime ? { includeTime: true } : {}) });
const sameReminders = (a: Wanted[], b: Wanted[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Writes what a set of reminders became: those gone are removed, the others written. One that keeps its
 * moment and its person keeps whether it was sent; one already past when set is never sent.
 */
async function writeReminders(trx: DbTx | Db, workspaceId: ID, pageId: ID, scope: "prop:" | "body:", wanted: Wanted[], now: Date): Promise<void> {
  const keys = wanted.map((item) => item.key);
  await trx
    .delete(reminders)
    .where(and(eq(reminders.pageId, pageId), like(reminders.key, `${scope}%`), keys.length > 0 ? notInArray(reminders.key, keys) : undefined));
  if (wanted.length === 0) return;
  // Only people with an account are reminded: an operation made by the server itself names nobody.
  const known = new Set(
    (await trx.select({ id: users.id }).from(users).where(inArray(users.id, [...new Set(wanted.map((item) => item.userId))]))).map((row) => row.id),
  );
  const rows = wanted
    .filter((item) => known.has(item.userId))
    .map((item) => ({ id: crypto.randomUUID(), workspaceId, pageId, ...item, sentAt: item.remindAt <= now ? now : null }));
  if (rows.length === 0) return;
  await trx
    .insert(reminders)
    .values(rows)
    .onConflictDoUpdate({
      target: [reminders.pageId, reminders.key],
      set: {
        userId: sql`excluded.user_id`,
        remindAt: sql`excluded.remind_at`,
        date: sql`excluded.date`,
        timeZone: sql`excluded.time_zone`,
        sentAt: sql`case when ${reminders.remindAt} = excluded.remind_at and ${reminders.userId} = excluded.user_id then ${reminders.sentAt} else excluded.sent_at end`,
      },
    });
}

/** Called with every row written by a transaction: their reminders follow their values. */
export async function syncRowReminders(trx: DbTx, workspaceId: ID, written: { before: Page | undefined; after: Page }[], now = new Date()): Promise<void> {
  for (const { before, after } of written) {
    const previous = rowReminders(before);
    const next = rowReminders(after);
    if (sameReminders(previous, next)) continue;
    await writeReminders(trx, workspaceId, after.id, "prop:", next, now);
  }
}

/** The day mentions of a body that carry a reminder. */
function mentionedReminders(document: Y.Doc): (Omit<Wanted, "key" | "userId"> & { by: unknown })[] {
  const found: (Omit<Wanted, "key" | "userId"> & { by: unknown })[] = [];
  eachBodyNode(document, (node) => {
    if (!(node instanceof Y.XmlElement) || node.nodeName !== "mention" || node.getAttribute("kind") !== "date") return;
    const day = node.getAttribute("ref");
    // Kept as three plain attributes, merged between people like the rest of the document.
    const before = node.getAttribute("remind") as unknown;
    if (before === null || before === undefined) return;
    const reminder = readReminder({ before, timeZone: node.getAttribute("remindZone"), by: node.getAttribute("remindBy") }, false);
    if (typeof day !== "string" || !reminder || typeof reminder === "string") return;
    const remindAt = reminderAt({ start: day }, reminder);
    if (remindAt) found.push({ remindAt, date: { start: day }, timeZone: reminder.timeZone, by: reminder.by });
  });
  return found;
}

/**
 * Called each time a body is saved. A reminder is for whoever its mention names, but a new one is taken
 * only from someone who wrote in this save: nobody sets a reminder for someone else.
 */
export async function syncBodyReminders(db: Db | DbTx, saved: { pageId: ID; document: Y.Doc; wrote: Set<ID> }, now = new Date()): Promise<void> {
  const mentioned = mentionedReminders(saved.document);
  const existing = await db.select({ key: reminders.key }).from(reminders).where(and(eq(reminders.pageId, saved.pageId), like(reminders.key, "body:%")));
  if (mentioned.length === 0 && existing.length === 0) return;
  const kept = new Set(existing.map((row) => row.key));
  const wanted = new Map<string, Wanted>();
  for (const { by, ...item } of mentioned) {
    if (typeof by !== "string") continue;
    // The same day, reminded at the same moment to the same person, is one reminder however often it is mentioned.
    const key = `body:${item.date.start}:${item.remindAt.toISOString()}:${by}`;
    if (kept.has(key) || saved.wrote.has(by)) wanted.set(key, { ...item, key, userId: by });
  }
  const [page] = await db.select({ workspaceId: pages.workspaceId }).from(pages).where(eq(pages.id, saved.pageId)).limit(1);
  if (!page) return;
  await writeReminders(db, page.workspaceId, saved.pageId, "body:", [...wanted.values()], now);
}
