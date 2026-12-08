import { newId, type ID, type NotificationKind } from "@app/shared";
import { and, asc, eq, inArray, isNull, lte } from "drizzle-orm";
import type { MailSettings } from "../config";
import type { Db } from "../db";
import { notifications, outbox, pages, user as users, userSettings, workspaces } from "../db/schema";
import { filterReadable } from "../permissions";
import { buildMessage, type Mail } from "./message";
import { MAIL_ADDRESS, sendSmtp, SmtpError } from "./smtp";
import { isMailLanguage, notificationsMail, type MailLanguage, type NotificationItem } from "./templates";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
/** A mail is tried this many times at most: the waits between them add up to about a day. */
export const MAX_MAIL_ATTEMPTS = 12;
/** Wait after `attempts` failures: 1 min, 2, 4… up to 4 h. */
export const mailRetryDelayMs = (attempts: number) => Math.min(MINUTE_MS * 2 ** (attempts - 1), 4 * HOUR_MS);
/** By default a mail not sent within two days is dropped: what it said is stale. */
const DEFAULT_LIFETIME_MS = 48 * HOUR_MS;
/** How often mails waiting for another attempt, and unread notifications, are looked at. */
const SWEEP_MS = 30_000;
const BATCH = 20;

/** A notification is sent by mail when it is still unread this long after it came: the person was not there to see it. */
export const NOTIFICATION_MAIL_DELAY_MS = 10 * MINUTE_MS;
/** Older than this, it is not sent at all: news of last week is not news. */
const NOTIFICATION_MAIL_MAX_AGE_MS = 3 * 24 * HOUR_MS;
/** Notifications looked at in one pass. */
const DIGEST_BATCH = 500;

export interface QueuedMail extends Mail {
  /** Past this, the mail is not sent any more. */
  expiresAt?: Date;
}

export interface Mailer {
  /** Whether the instance sends mails: when it does not, links are given to copy instead. */
  readonly enabled: boolean;
  /** Writes the mail to the outbox, to be sent as soon as possible. */
  queue(mail: QueuedMail): Promise<void>;
  /** Sends a mail at once, for the test button: a failure comes back as the server said it. */
  sendNow(mail: Mail): Promise<void>;
  /** Sends now what is due, and waits until it is sent. */
  flush(): Promise<void>;
  /** Turns the notifications nobody read into mails. Returns how many mails were queued. */
  digest(now?: number): Promise<number>;
  /** Waits for the mail being sent, and stops sending. */
  close(): Promise<void>;
}

/** The language someone's mails are written in: the one they last used the interface in. */
export async function languageOf(db: Db, userId: ID): Promise<MailLanguage> {
  const [row] = await db.select({ language: userSettings.language }).from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  return isMailLanguage(row?.language) ? row.language : "fr";
}

/**
 * Sends the instance's mails from its outbox, in the background: a request only writes a mail, and a
 * mail server that is slow or down for a while delays mails, never the application. A mail sent, or
 * given up on, is deleted.
 */
export function createMailer(deps: { db: Db; settings: MailSettings | null; appUrl: string | null }): Mailer {
  const { db, settings } = deps;
  const clientName = deps.appUrl ? new URL(deps.appUrl).hostname || "localhost" : "localhost";
  let running: Promise<void> | null = null;
  let again = false;
  let stopped = false;

  async function deliver(mail: Mail): Promise<void> {
    if (!settings) throw new SmtpError("Aucun serveur d'envoi d'e-mails n'est configuré (SMTP_URL).");
    if (!MAIL_ADDRESS.test(mail.to)) throw new SmtpError(`Adresse e-mail invalide : ${mail.to}`, 553);
    if (settings.transport === "log") {
      console.log(`E-mail pour ${mail.to} : ${mail.subject}\n${mail.text}`);
      return;
    }
    await sendSmtp(settings.transport, { from: settings.from.address, to: mail.to, clientName }, buildMessage(mail, settings.from));
  }

  /** Sends what is due, a few at a time, until nothing is. */
  async function drain(): Promise<void> {
    while (!stopped) {
      const now = new Date();
      const due = await db.select().from(outbox).where(lte(outbox.nextAttemptAt, now)).orderBy(asc(outbox.nextAttemptAt)).limit(BATCH);
      if (due.length === 0) return;
      for (const row of due) {
        if (stopped) return;
        if (row.expiresAt < new Date()) {
          console.error(`mail to ${row.recipient} dropped: not sent in time (${row.lastError ?? "no attempt"})`);
          await db.delete(outbox).where(eq(outbox.id, row.id));
          continue;
        }
        try {
          await deliver({ to: row.recipient, subject: row.subject, text: row.text, html: row.html });
          await db.delete(outbox).where(eq(outbox.id, row.id));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const attempts = row.attempts + 1;
          if ((error instanceof SmtpError && error.permanent) || attempts >= MAX_MAIL_ATTEMPTS) {
            console.error(`mail to ${row.recipient} dropped: ${message}`);
            await db.delete(outbox).where(eq(outbox.id, row.id));
          } else {
            await db
              .update(outbox)
              .set({ attempts, lastError: message.slice(0, 500), nextAttemptAt: new Date(Date.now() + mailRetryDelayMs(attempts)) })
              .where(eq(outbox.id, row.id));
          }
        }
      }
    }
  }

  /** Starts sending, or asks the run under way to look again once done. */
  function wake(): void {
    if (stopped || !settings) return;
    if (running) {
      again = true;
      return;
    }
    running = drain()
      .catch((error: unknown) => console.error("mail sending failed", error))
      .finally(() => {
        running = null;
        if (again) {
          again = false;
          wake();
        }
      });
  }

  async function digest(now = Date.now()): Promise<number> {
    const considered = await db
      .select({
        id: notifications.id,
        userId: notifications.userId,
        workspaceId: notifications.workspaceId,
        pageId: notifications.pageId,
        actorId: notifications.actorId,
        kind: notifications.kind,
        excerpt: notifications.excerpt,
        createdAt: notifications.createdAt,
        readAt: notifications.readAt,
      })
      .from(notifications)
      .where(and(isNull(notifications.emailedAt), lte(notifications.createdAt, new Date(now - NOTIFICATION_MAIL_DELAY_MS))))
      .orderBy(asc(notifications.createdAt))
      .limit(DIGEST_BATCH);
    if (considered.length === 0) return 0;

    // Grouped per person and workspace: one mail tells of everything they missed there.
    const groups = new Map<string, typeof considered>();
    for (const row of considered) {
      if (!settings || row.readAt || row.createdAt.getTime() < now - NOTIFICATION_MAIL_MAX_AGE_MS) continue;
      const key = `${row.userId} ${row.workspaceId}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }

    const people = new Set([...groups.values()].flatMap((rows) => rows.flatMap((row) => [row.userId, row.actorId])));
    const names = new Map<ID, { name: string; email: string }>();
    const choices = new Map<ID, { language: string | null; emailNotifications: boolean }>();
    if (people.size > 0) {
      const found = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, [...people]));
      for (const person of found) names.set(person.id, person);
      const chosen = await db.select().from(userSettings).where(inArray(userSettings.userId, [...people]));
      for (const choice of chosen) choices.set(choice.userId, choice);
    }

    const mails: QueuedMail[] = [];
    for (const rows of groups.values()) {
      const { userId, workspaceId } = rows[0]!;
      const recipient = names.get(userId);
      const choice = choices.get(userId);
      if (!recipient || choice?.emailNotifications === false) continue;
      // Asked now: access may have been withdrawn, or the page put in the trash, since.
      const readable = new Set(await filterReadable(db, userId, workspaceId, [...new Set(rows.map((row) => row.pageId))], { live: true }));
      const shown = rows.filter((row) => readable.has(row.pageId));
      if (shown.length === 0) continue;
      const [workspace] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
      const titles = new Map(
        (await db.select({ id: pages.id, title: pages.title }).from(pages).where(inArray(pages.id, shown.map((row) => row.pageId)))).map((page) => [page.id, page.title]),
      );
      const language = isMailLanguage(choice?.language) ? choice.language : "fr";
      const items: NotificationItem[] = shown.map((row) => ({
        kind: row.kind as NotificationKind,
        actor: names.get(row.actorId)?.name ?? (language === "fr" ? "Quelqu'un" : "Someone"),
        pageTitle: titles.get(row.pageId) ?? "",
        excerpt: row.excerpt,
        link: `${deps.appUrl}/p/${row.pageId}`,
      }));
      mails.push({ to: recipient.email, ...notificationsMail(language, { workspace: workspace?.name ?? "", items, inboxLink: `${deps.appUrl}/?inbox=1` }) });
    }

    // Every notification looked at is settled, mailed or not: none is looked at twice.
    await db.transaction(async (trx) => {
      if (mails.length > 0) await trx.insert(outbox).values(mails.map((mail) => outboxRow(mail)));
      await trx
        .update(notifications)
        .set({ emailedAt: new Date(now) })
        .where(inArray(notifications.id, considered.map((row) => row.id)));
    });
    if (mails.length > 0) wake();
    return mails.length + (considered.length === DIGEST_BATCH ? await digest(now) : 0);
  }

  /** The pass of the sweep under way: passes never overlap, and stopping waits for it. */
  let digesting: Promise<unknown> | null = null;
  const sweep = setInterval(() => {
    wake();
    digesting ??= digest()
      .catch((error: unknown) => console.error("notification mails failed", error))
      .finally(() => {
        digesting = null;
      });
  }, SWEEP_MS);
  sweep.unref();
  // Mails left waiting by the previous run go first.
  wake();

  return {
    enabled: settings !== null,
    async queue(mail) {
      if (!settings) throw new Error("mails are not configured");
      await db.insert(outbox).values(outboxRow(mail));
      wake();
    },
    sendNow: deliver,
    async flush() {
      wake();
      while (running) await running;
    },
    digest,
    async close() {
      stopped = true;
      clearInterval(sweep);
      await digesting;
      await running;
    },
  };
}

function outboxRow(mail: QueuedMail): typeof outbox.$inferInsert {
  return {
    id: newId(),
    recipient: mail.to,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    expiresAt: mail.expiresAt ?? new Date(Date.now() + DEFAULT_LIFETIME_MS),
    // Set here rather than by the database: its clock counts microseconds, and a mail written within
    // the millisecond the sender reads would look due later than it is.
    nextAttemptAt: new Date(),
  };
}
