import { RESET_PASSWORD_TTL_S } from "../auth";
import type { Db } from "../db";
import { languageOf, type Mailer } from "./outbox";
import { resetPasswordMail } from "./templates";

/** Mails to reset the password of one account, at most, in an hour: the address cannot be flooded from many places. */
const RESETS_PER_HOUR = 3;
const HOUR_MS = 60 * 60 * 1000;

/** Writes the mail that carries a link to choose a new password, in the language of its recipient. */
export function passwordResetSender(db: Db, mailer: Mailer, appUrl: string) {
  const recent = new Map<string, number[]>();
  return async (user: { id: string; email: string }, token: string): Promise<void> => {
    const now = Date.now();
    for (const [id, times] of recent) if (times.every((time) => time <= now - HOUR_MS)) recent.delete(id);
    const times = (recent.get(user.id) ?? []).filter((time) => time > now - HOUR_MS);
    // The answer to the request stays the same: whoever asks learns nothing from it.
    if (times.length >= RESETS_PER_HOUR) return;
    recent.set(user.id, [...times, now]);
    const language = await languageOf(db, user.id);
    await mailer.queue({
      to: user.email,
      ...resetPasswordMail(language, `${appUrl}/reset/${encodeURIComponent(token)}`),
      expiresAt: new Date(now + RESET_PASSWORD_TTL_S * 1000),
    });
  };
}
