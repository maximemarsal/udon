import type { Comment, ID, Page } from "@app/shared";
import { Check, MessageSquare, MoreHorizontal, Pencil, RotateCcw, Trash2, X } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { personName, t } from "../i18n";
import { createThread, deleteComment, editComment, replyToThread, setThreadResolved, useComments } from "../lib/comments";
import { useCanComment, useCanEdit } from "../lib/hooks";
import { notify, useStore } from "../lib/store";
import { closeComments, useUi } from "../lib/ui-state";
import { Avatar, Button, cx, IconButton, menuItem, panel } from "../ui";
import { Composer } from "./Composer";
import { CommentBody, Mentionable, useMentionable } from "./mentions";
import { exactTime, timeAgo } from "./time";

interface Thread {
  root: Comment;
  replies: Comment[];
}

/** Groups the comments of a page into discussions, most recently started first. */
export function threadsOf(comments: Comment[]): Thread[] {
  const threads = new Map<ID, Thread>();
  for (const comment of comments) if (comment.threadId === comment.id) threads.set(comment.id, { root: comment, replies: [] });
  for (const comment of comments) if (comment.threadId !== comment.id) threads.get(comment.threadId)?.replies.push(comment);
  return [...threads.values()].reverse();
}

const failed = (error: unknown) => notify(error instanceof Error ? error.message : t("L'action a échoué."));

/** The discussions of a page, in a panel beside it. */
export function CommentsPanel({ page }: { page: Page }) {
  const comments = useComments(page.id);
  const people = useMentionable(page.id);
  const may = { comment: useCanComment(page), edit: useCanEdit(page) };
  const focusedId = useUi((state) => state.comments.threadId);
  const asked = useUi((state) => state.comments.asked);
  const threads = useMemo(() => threadsOf(comments), [comments]);
  const open = threads.filter((thread) => thread.root.resolvedAt === null);
  const resolved = threads.filter((thread) => thread.root.resolvedAt !== null);
  const [tab, setTab] = useState<"open" | "resolved">("open");
  const [flash, setFlash] = useState<ID | null>(null);
  const list = useRef<HTMLDivElement>(null);

  // Something asked for one discussion (a click on commented text, a notification): bring it into
  // view, and the passage it is about too. The id may name a reply; its discussion is what gets shown.
  const focusedThread = focusedId ? (comments.find((comment) => comment.id === focusedId)?.threadId ?? null) : null;
  useEffect(() => {
    if (!focusedThread) return;
    const thread = threads.find((item) => item.root.id === focusedThread);
    if (!thread) return;
    setTab(thread.root.resolvedAt === null ? "open" : "resolved");
    setFlash(focusedThread);
    document.querySelector(`.editor [data-comment="${CSS.escape(focusedThread)}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const timer = setTimeout(() => setFlash(null), 1_600);
    return () => clearTimeout(timer);
    // Only when asked, not each time the discussions refresh.
  }, [focusedThread, asked]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    if (flash) list.current?.querySelector(`[data-thread="${flash}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [flash, tab]);

  const shown = tab === "open" ? open : resolved;
  return (
    <aside
      aria-label={t("Discussions")}
      className="flex w-[340px] flex-none flex-col border-l border-line bg-bg max-md:fixed max-md:inset-y-0 max-md:right-0 max-md:z-40 max-md:w-[min(360px,92vw)] max-md:shadow-xl"
    >
      <div className="flex h-11 flex-none items-center gap-1 pl-4 pr-2">
        <h2 className="flex-1 font-medium">{t("Discussions")}</h2>
        <IconButton label={t("Fermer les discussions")} onClick={closeComments}>
          <X className="size-4" />
        </IconButton>
      </div>
      <div className="flex flex-none items-center gap-1 px-3 pb-2" role="tablist" aria-label={t("Filtrer les discussions")}>
        {(
          [
            ["open", t("Ouvertes"), open.length],
            ["resolved", t("Résolues"), resolved.length],
          ] as const
        ).map(([id, label, count]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={cx("h-7 rounded-md px-2 text-sm", tab === id ? "bg-hover font-medium text-ink" : "text-muted hover:bg-hover")}
            onClick={() => setTab(id)}
          >
            {label} <span className="text-faint">{count}</span>
          </button>
        ))}
      </div>
      <div ref={list} className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 pb-6">
        <Mentionable.Provider value={people}>
          {tab === "open" && may.comment && (
            <Composer
              placeholder={t("Ajouter un commentaire sur la page…")}
              submitLabel={t("Commenter")}
              onSubmit={async (body, mentions) => void (await createThread(page.id, body, null, mentions))}
            />
          )}
          {shown.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 pt-10 text-center text-muted">
              <MessageSquare className="size-6 text-faint" strokeWidth={1.5} />
              {tab === "open" ? t("Aucune discussion ouverte sur cette page.") : t("Aucune discussion résolue.")}
            </div>
          ) : (
            shown.map((thread) => <ThreadCard key={thread.root.id} thread={thread} flashing={flash === thread.root.id} may={may} />)
          )}
        </Mentionable.Provider>
      </div>
    </aside>
  );
}

/** What the person may do in the discussions of the page, as the server decides it. */
interface Rights {
  comment: boolean;
  edit: boolean;
}

function ThreadCard({ thread, flashing, may }: { thread: Thread; flashing: boolean; may: Rights }) {
  const { root, replies } = thread;
  const isResolved = root.resolvedAt !== null;
  const me = useStore((state) => state.user?.id);
  // Closing a discussion is for those who edit the page, or who took part in it.
  const mayResolve = may.comment && (may.edit || [root, ...replies].some((comment) => comment.authorId === me));
  return (
    <section
      data-thread={root.id}
      aria-label={t("Discussion")}
      className={cx(
        "group/thread rounded-lg border border-line bg-raised p-3 transition-shadow duration-500",
        flashing && "ring-2 ring-accent/60",
      )}
    >
      {root.quote && (
        <blockquote className="mb-2 line-clamp-3 border-l-2 border-accent/60 pl-2 text-sm text-muted">{root.quote}</blockquote>
      )}
      <CommentItem
        comment={root}
        actions={
          mayResolve && (
            <IconButton
              label={isResolved ? t("Rouvrir la discussion") : t("Résoudre la discussion")}
              onClick={() => void setThreadResolved(root, !isResolved).catch(failed)}
            >
              {isResolved ? <RotateCcw className="size-3.5" /> : <Check className="size-4" />}
            </IconButton>
          )
        }
      />
      {replies.map((reply) => (
        <CommentItem key={reply.id} comment={reply} />
      ))}
      {!isResolved && may.comment && (
        <div className="mt-2">
          <Composer compact placeholder={t("Répondre…")} submitLabel={t("Répondre")} onSubmit={(body, mentions) => replyToThread(root.pageId, root.id, body, mentions)} />
        </div>
      )}
    </section>
  );
}

function CommentItem({ comment, actions }: { comment: Comment; actions?: React.ReactNode }) {
  const isMine = useStore((state) => state.user?.id === comment.authorId);
  const [editing, setEditing] = useState(false);
  const editRequested = useRef(false);
  const isRoot = comment.threadId === comment.id;

  return (
    <article className={cx("group/comment flex gap-2", !isRoot && "mt-3")}>
      <Avatar id={comment.authorId} name={personName(comment.authorName)} size={22} />
      <div className="min-w-0 flex-1">
        <div className="flex h-[22px] items-center gap-1.5">
          <span className="truncate text-sm font-medium">{personName(comment.authorName)}</span>
          <time className="flex-none text-xs text-faint" dateTime={comment.createdAt} title={exactTime(comment.createdAt)}>
            {timeAgo(comment.createdAt)}
          </time>
          {comment.editedAt && <span className="flex-none text-xs text-faint">{t("(modifié)")}</span>}
          <span className="flex-1" />
          <span className="flex flex-none items-center opacity-0 focus-within:opacity-100 group-hover/comment:opacity-100 has-[[data-state=open]]:opacity-100 max-md:opacity-100">
            {actions}
            {isMine && (
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <IconButton label={t("Actions sur le commentaire")}>
                    <MoreHorizontal className="size-4" />
                  </IconButton>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    align="end"
                    sideOffset={4}
                    className={cx(panel, "w-56 p-1")}
                    // Editing starts once the menu is gone, so that the text takes the focus rather than the menu's button.
                    onCloseAutoFocus={(event) => {
                      if (!editRequested.current) return;
                      editRequested.current = false;
                      event.preventDefault();
                      setEditing(true);
                    }}
                  >
                    <DropdownMenu.Item className={menuItem} onSelect={() => (editRequested.current = true)}>
                      <Pencil className="size-4 text-muted" /> {t("Modifier")}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item className={menuItem} onSelect={() => void deleteComment(comment).catch(failed)}>
                      <Trash2 className="size-4 text-muted" /> {isRoot ? t("Supprimer la discussion") : t("Supprimer")}
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            )}
          </span>
        </div>
        {editing ? (
          <div className="mt-1">
            <Composer
              compact
              autoFocus
              initial={comment}
              placeholder={t("Modifier le commentaire…")}
              submitLabel={t("Enregistrer")}
              onCancel={() => setEditing(false)}
              onSubmit={async (body, mentions) => {
                const same = body === comment.body && JSON.stringify(mentions) === JSON.stringify(comment.mentions);
                if (!same) await editComment(comment, body, mentions);
                setEditing(false);
              }}
            />
          </div>
        ) : (
          <CommentBody comment={comment} />
        )}
      </div>
    </article>
  );
}
