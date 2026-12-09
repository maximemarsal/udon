import { APP_NAME, type NotificationKind } from "@app/shared";

/** The languages of the interface; the mails someone receives are in theirs. */
export type MailLanguage = "fr" | "en";

export const isMailLanguage = (value: unknown): value is MailLanguage => value === "fr" || value === "en";

/** What a template gives: the message but its recipient. */
export interface MailContent {
  subject: string;
  text: string;
  html: string;
}

const escape = (value: string) =>
  value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);

interface Layout {
  /** Paragraphs of text, as written: escaped here. */
  paragraphs: string[];
  /** The one thing to do, as a button, with its address written out under it for clients that show no button. */
  action?: { label: string; link: string };
  /** Smaller text at the end. */
  footer?: string;
  /** Blocks of HTML already escaped, between the paragraphs and the button. */
  extra?: string;
}

/** A plain, readable message: no picture, no tracking, styles inline (mail clients drop the others). */
function render(language: MailLanguage, subject: string, layout: Layout, text: string): MailContent {
  const paragraph = (content: string) => `<p style="margin:0 0 16px;line-height:1.5">${escape(content)}</p>`;
  const button = layout.action
    ? `<p style="margin:24px 0"><a href="${escape(layout.action.link)}" style="display:inline-block;background:#2f6feb;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:600">${escape(layout.action.label)}</a></p>` +
      `<p style="margin:0 0 16px;font-size:13px;color:#6b6b6b;word-break:break-all">${escape(layout.action.link)}</p>`
    : "";
  const footer = layout.footer ? `<p style="margin:24px 0 0;font-size:12px;color:#8a8a8a;line-height:1.5">${escape(layout.footer)}</p>` : "";
  const html = `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><title>${escape(subject)}</title></head>
<body style="margin:0;padding:24px;background:#f6f6f4;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;font-size:15px;color:#1f1f1f">
<div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:10px;padding:28px">
<p style="margin:0 0 20px;font-weight:700">${escape(APP_NAME)}</p>
${layout.paragraphs.map(paragraph).join("\n")}${layout.extra ?? ""}${button}${footer}
</div></body></html>`;
  return { subject, text: `${text.trim()}\n`, html };
}

const lines = (...parts: (string | false | null | undefined)[]) => parts.filter((part): part is string => typeof part === "string").join("\n\n");

export function resetPasswordMail(language: MailLanguage, link: string): MailContent {
  const copy =
    language === "fr"
      ? {
          subject: `Réinitialiser votre mot de passe ${APP_NAME}`,
          intro: `Une demande de réinitialisation du mot de passe de votre compte ${APP_NAME} a été faite. Pour choisir un nouveau mot de passe, ouvrez ce lien : il est valable une heure et ne sert qu'une fois.`,
          action: "Choisir un nouveau mot de passe",
          footer: "Si vous n'avez rien demandé, ignorez ce message : votre mot de passe ne change pas.",
        }
      : {
          subject: `Reset your ${APP_NAME} password`,
          intro: `Someone asked to reset the password of your ${APP_NAME} account. To choose a new password, open this link: it works for one hour, and once.`,
          action: "Choose a new password",
          footer: "If you did not ask for this, ignore this message: your password stays as it is.",
        };
  return render(language, copy.subject, { paragraphs: [copy.intro], action: { label: copy.action, link }, footer: copy.footer }, lines(copy.intro, link, copy.footer));
}

export interface InvitationDetails {
  inviter: string;
  workspace: string;
  link: string;
  /** For a guest: the one page the invitation opens. */
  pageTitle: string | null;
  expiresAt: Date;
}

export function invitationMail(language: MailLanguage, details: InvitationDetails): MailContent {
  const date = details.expiresAt.toLocaleDateString(language === "fr" ? "fr-FR" : "en-US", { day: "numeric", month: "long", year: "numeric" });
  const copy =
    language === "fr"
      ? {
          subject: details.pageTitle
            ? `${details.inviter} vous a partagé « ${details.pageTitle} »`
            : `${details.inviter} vous invite à rejoindre ${details.workspace}`,
          intro: details.pageTitle
            ? `${details.inviter} vous invite à consulter la page « ${details.pageTitle} » de l'espace ${details.workspace}, sur ${APP_NAME}.`
            : `${details.inviter} vous invite à rejoindre l'espace de travail ${details.workspace}, sur ${APP_NAME}.`,
          action: details.pageTitle ? "Ouvrir la page" : "Rejoindre l'espace",
          footer: `Cette invitation est personnelle : elle ne sert qu'une fois, jusqu'au ${date}. Si vous ne vous attendiez pas à ce message, ignorez-le.`,
        }
      : {
          subject: details.pageTitle
            ? `${details.inviter} shared “${details.pageTitle}” with you`
            : `${details.inviter} invited you to join ${details.workspace}`,
          intro: details.pageTitle
            ? `${details.inviter} invited you to read the page “${details.pageTitle}” of the ${details.workspace} workspace, on ${APP_NAME}.`
            : `${details.inviter} invited you to join the ${details.workspace} workspace, on ${APP_NAME}.`,
          action: details.pageTitle ? "Open the page" : "Join the workspace",
          footer: `This invitation is yours alone: it works once, until ${date}. If you did not expect this message, ignore it.`,
        };
  return render(
    language,
    copy.subject,
    { paragraphs: [copy.intro], action: { label: copy.action, link: details.link }, footer: copy.footer },
    lines(copy.intro, details.link, copy.footer),
  );
}

export interface NotificationItem {
  kind: NotificationKind;
  actor: string;
  pageTitle: string;
  excerpt: string;
  link: string;
}

const what: Record<MailLanguage, Record<NotificationKind, (actor: string, page: string) => string>> = {
  fr: {
    mention: (actor, page) => `${actor} vous a mentionné dans « ${page} »`,
    comment: (actor, page) => `${actor} a commenté « ${page} »`,
    reply: (actor, page) => `${actor} a répondu dans « ${page} »`,
    reminder: (_actor, page) => `Rappel : « ${page} »`,
    automation: (_actor, page) => `Automatisation : « ${page} »`,
  },
  en: {
    mention: (actor, page) => `${actor} mentioned you in “${page}”`,
    comment: (actor, page) => `${actor} commented on “${page}”`,
    reply: (actor, page) => `${actor} replied in “${page}”`,
    reminder: (_actor, page) => `Reminder: “${page}”`,
    automation: (_actor, page) => `Automation: “${page}”`,
  },
};

/** What someone missed: the notifications they have not read, gathered in one message. */
export function notificationsMail(language: MailLanguage, details: { workspace: string; items: NotificationItem[]; inboxLink: string }): MailContent {
  const untitled = language === "fr" ? "Sans titre" : "Untitled";
  const titled = details.items.map((item) => ({ ...item, line: what[language][item.kind](item.actor, item.pageTitle || untitled) }));
  const count = details.items.length;
  const subject =
    count === 1
      ? titled[0]!.line
      : language === "fr"
        ? `${count} nouvelles notifications dans ${details.workspace}`
        : `${count} new notifications in ${details.workspace}`;
  const intro =
    language === "fr"
      ? `Voici ce qui s'est passé dans ${details.workspace} pendant votre absence.`
      : `Here is what happened in ${details.workspace} while you were away.`;
  const footer =
    language === "fr"
      ? `Vous recevez cet e-mail pour les notifications que vous n'avez pas lues dans ${APP_NAME}. Pour ne plus en recevoir, désactivez « Notifications par e-mail » dans le menu de l'espace.`
      : `You receive this email for notifications you have not read in ${APP_NAME}. To stop them, turn off “Email notifications” in the workspace menu.`;
  const extra = titled
    .map(
      (item) =>
        `<div style="margin:0 0 16px;padding:12px 14px;border:1px solid #e6e6e3;border-radius:8px">` +
        `<a href="${escape(item.link)}" style="color:#1f1f1f;font-weight:600;text-decoration:none">${escape(item.line)}</a>` +
        (item.excerpt ? `<p style="margin:6px 0 0;color:#555555;line-height:1.5">${escape(item.excerpt)}</p>` : "") +
        `</div>`,
    )
    .join("\n");
  const text = lines(intro, ...titled.map((item) => `${item.line}\n${item.excerpt ? `${item.excerpt}\n` : ""}${item.link}`), footer);
  return render(
    language,
    subject,
    { paragraphs: [intro], extra, action: { label: language === "fr" ? "Ouvrir la boîte de réception" : "Open the inbox", link: details.inboxLink }, footer },
    text,
  );
}

export function testMail(language: MailLanguage, appUrl: string): MailContent {
  const copy =
    language === "fr"
      ? {
          subject: `${APP_NAME} : e-mail d'essai`,
          intro: `Les e-mails envoyés par ${APP_NAME} arrivent bien jusqu'à vous : mots de passe oubliés, invitations et notifications partiront de la même façon.`,
          action: `Ouvrir ${APP_NAME}`,
        }
      : {
          subject: `${APP_NAME} test email`,
          intro: `Emails from ${APP_NAME} reach you: forgotten passwords, invitations and notifications will be sent the same way.`,
          action: `Open ${APP_NAME}`,
        };
  return render(language, copy.subject, { paragraphs: [copy.intro], action: { label: copy.action, link: appUrl } }, lines(copy.intro, appUrl));
}
