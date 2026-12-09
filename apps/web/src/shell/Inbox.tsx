import type { Notification } from "@app/shared";
import { useNavigate } from "@tanstack/react-router";
import { AlarmClock, CheckCheck, Inbox, Zap } from "lucide-react";
import { Popover } from "radix-ui";
import { useState, type ReactNode } from "react";
import { timeAgo } from "../collab/time";
import { personName, plural, rich, t } from "../i18n";
import { markAllNotificationsRead, markNotificationRead, useNotifications } from "../lib/notifications";
import { openComments } from "../lib/ui-state";
import { Avatar, cx, IconButton, panel } from "../ui";

type Parts = { actor: ReactNode; page: ReactNode };

const sentences: Record<Notification["kind"], (parts: Parts) => ReactNode> = {
  mention: (parts) => rich("{actor} vous a mentionné dans {page}", parts),
  comment: (parts) => rich("{actor} a commenté {page}", parts),
  reply: (parts) => rich("{actor} a répondu dans {page}", parts),
  reminder: (parts) => rich("Rappel : {page}", parts),
  automation: (parts) => rich("Automatisation : {page}", parts),
};

/** Whether the app was opened from the link of a notification mail (`/?inbox=1`): the inbox opens once, by itself. */
let openedFromMail = new URLSearchParams(window.location.search).has("inbox");

/** The "Boîte de réception" entry of the sidebar: mentions, replies and reminders addressed to the person. */
export function InboxButton() {
  const { items, unread } = useNotifications();
  const navigate = useNavigate();
  const [open, setOpen] = useState(() => {
    const fromMail = openedFromMail;
    openedFromMail = false;
    return fromMail;
  });

  const follow = (item: Notification) => {
    if (item.readAt === null) markNotificationRead(item.id);
    setOpen(false);
    void navigate({ to: "/p/$pageId", params: { pageId: item.pageId } });
    // A comment leads to its discussion, not just to the page.
    if (item.commentId) openComments(item.commentId);
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="flex h-[30px] w-full items-center gap-2 rounded-md px-2 text-left text-muted hover:bg-hover data-[state=open]:bg-hover">
          <span className="flex size-5 items-center justify-center">
            <Inbox className="size-4" strokeWidth={1.75} />
          </span>
          <span className="flex-1">{t("Boîte de réception")}</span>
          {unread > 0 && (
            <span className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-danger px-1 text-[11px] font-semibold text-white" aria-label={plural(unread, "{count} non lue", "{count} non lues")}>
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="right"
          align="start"
          sideOffset={8}
          collisionPadding={8}
          className={cx(panel, "flex max-h-[70vh] w-[min(400px,calc(100vw-16px))] flex-col")}
        >
          <div className="flex h-11 flex-none items-center gap-1 border-b border-line pl-4 pr-2">
            <h2 className="flex-1 font-medium">{t("Boîte de réception")}</h2>
            {unread > 0 && (
              <IconButton label={t("Tout marquer comme lu")} onClick={markAllNotificationsRead}>
                <CheckCheck className="size-4" />
              </IconButton>
            )}
          </div>
          {items.length === 0 ? (
            <p className="px-6 py-10 text-center text-muted">{t("Rien pour l'instant. Les mentions, les réponses et les rappels qui vous sont adressés arrivent ici.")}</p>
          ) : (
            <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
              {items.map((item) => (
                  <li key={item.id}>
                    <button type="button" className="flex w-full gap-2.5 rounded-md px-2 py-2 text-left hover:bg-hover" onClick={() => follow(item)}>
                      {item.kind === "reminder" || item.kind === "automation" ? (
                        <span className="flex size-[26px] flex-none items-center justify-center rounded-full bg-accent-soft text-accent">
                          {item.kind === "reminder" ? <AlarmClock className="size-3.5" strokeWidth={2} /> : <Zap className="size-3.5" strokeWidth={2} />}
                        </span>
                      ) : (
                        <Avatar id={item.actorId} name={personName(item.actorName)} size={26} />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm">
                          {sentences[item.kind]({
                            actor: <span className="font-medium">{personName(item.actorName)}</span>,
                            page: <span className="font-medium">{item.pageTitle || t("Sans titre")}</span>,
                          })}
                        </span>
                        {item.excerpt && <span className="line-clamp-2 text-[13px] text-muted">{item.excerpt}</span>}
                        <span className="block text-xs text-faint">{timeAgo(item.createdAt)}</span>
                      </span>
                      {item.readAt === null && <span className="mt-1.5 size-2 flex-none rounded-full bg-accent" aria-label={t("Non lue")} />}
                    </button>
                  </li>
              ))}
            </ul>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
