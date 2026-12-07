import { foldText, resolveAccess, validMentions, type Comment, type CommentMention, type ID, type Member, type Page } from "@app/shared";
import { createContext, Fragment, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { locale, t } from "../i18n";
import { useStore } from "../lib/store";
import { Avatar, cx } from "../ui";

const MAX_SUGGESTIONS = 6;
/** Longer than any name: past this, an "@" left behind in the text is no longer a mention being typed. */
const MAX_QUERY = 40;

/**
 * Moves mentions along with an edit of the text they are in. The edit is whatever lies between
 * the common start and the common end of the two texts: a mention before it stays, one after it
 * shifts, and one it touches is no longer a mention, just the characters that remain.
 */
export function shiftMentions(mentions: CommentMention[], before: string, after: string): CommentMention[] {
  if (mentions.length === 0) return mentions;
  const shortest = Math.min(before.length, after.length);
  let start = 0;
  while (start < shortest && before[start] === after[start]) start++;
  let tail = 0;
  while (tail < shortest - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  const end = before.length - tail;
  const delta = after.length - before.length;
  return mentions.flatMap((mention) => {
    if (mention.start + mention.length <= start) return [mention];
    if (mention.start >= end) return [{ ...mention, start: mention.start + delta }];
    return [];
  });
}

/** The text as it is sent: trimmed, with the mentions that still fit it placed accordingly. */
export function trimmed(text: string, mentions: CommentMention[]): { body: string; mentions: CommentMention[] } {
  const body = text.trim();
  const offset = text.length - text.trimStart().length;
  return { body, mentions: validMentions(body, mentions.map((mention) => ({ ...mention, start: mention.start - offset }))) };
}

/**
 * The mention being typed at the caret, if any: an "@" at the start of a word, followed by the
 * beginning of a name. Names have spaces, so the query runs up to the caret on the same line.
 */
export function mentionQueryAt(text: string, caret: number, mentions: CommentMention[]): { at: number; query: string } | null {
  const at = text.lastIndexOf("@", caret - 1);
  if (at === -1 || caret - at > MAX_QUERY) return null;
  if (at > 0 && !/[\s(«"']/.test(text[at - 1]!)) return null;
  const query = text.slice(at + 1, caret);
  if (query.includes("\n") || mentions.some((mention) => mention.start === at)) return null;
  return { at, query };
}

/** The people who may open a page, the person themself aside: those it makes sense to name in a comment on it. */
export function useMentionable(page: Page): Member[] {
  const pageId = page.id;
  // Compared one by one: the panel is not drawn again each time some page of the workspace changes.
  const people = useStore(
    useShallow((state) =>
      Object.values(state.members).filter(
        (member) =>
          member.userId !== state.user?.id &&
          resolveAccess((id) => state.records.pages[id], pageId, member.userId, member.role) !== "none",
      ),
    ),
  );
  return useMemo(() => [...people].sort((a, b) => a.name.localeCompare(b.name, locale)), [people]);
}

/** The people a comment of the page being shown may name. Provided once by the panel, read by every text box in it. */
export const Mentionable = createContext<Member[]>([]);

export function matchingPeople(people: Member[], query: string): Member[] {
  const wanted = foldText(query.trim());
  return people.filter((member) => foldText(member.name).includes(wanted)).slice(0, MAX_SUGGESTIONS);
}

/** The list under a comment being written, once an "@" is typed. */
export function MentionSuggestions({ people, active, onPick, onHover }: { people: Member[]; active: number; onPick(member: Member): void; onHover(index: number): void }) {
  return (
    <ul role="listbox" aria-label={t("Personnes à mentionner")} className="border-t border-line p-1">
      {people.map((member, index) => (
        <li
          key={member.userId}
          role="option"
          aria-selected={index === active}
          className={cx("flex h-7 cursor-default items-center gap-2 rounded px-1.5 text-sm", index === active && "bg-hover")}
          // The text box keeps the focus: the click must not take it.
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => onHover(index)}
          onClick={() => onPick(member)}
        >
          <Avatar id={member.userId} name={member.name} size={18} />
          <span className="truncate">{member.name}</span>
        </li>
      ))}
    </ul>
  );
}

/** The parts of a text, in order: plain runs, and mentions with the person they name. */
function partsOf(text: string, mentions: CommentMention[]): { text: string; userId: ID | null }[] {
  const parts: { text: string; userId: ID | null }[] = [];
  let cursor = 0;
  for (const mention of validMentions(text, mentions)) {
    if (mention.start > cursor) parts.push({ text: text.slice(cursor, mention.start), userId: null });
    parts.push({ text: text.slice(mention.start, mention.start + mention.length), userId: mention.userId });
    cursor = mention.start + mention.length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), userId: null });
  return parts;
}

/** What someone wrote, with the people named in it standing out. A name follows the person if it changed since. */
export function CommentBody({ comment }: { comment: Comment }) {
  const members = useStore((state) => state.members);
  return (
    <p className="whitespace-pre-wrap break-words text-sm">
      {partsOf(comment.body, comment.mentions).map((part, index) =>
        part.userId === null ? (
          <Fragment key={index}>{part.text}</Fragment>
        ) : (
          <span key={index} className="rounded bg-accent-soft px-0.5 font-medium text-accent">
            {members[part.userId] ? `@${members[part.userId]!.name}` : part.text}
          </span>
        ),
      )}
    </p>
  );
}

/**
 * Sits exactly under the text box, same text and same wrapping, and paints the background of the
 * mentions: a text box cannot style a part of what it holds.
 */
export function MentionBackdrop({ text, mentions, scrollTop }: { text: string; mentions: CommentMention[]; scrollTop: number }) {
  if (mentions.length === 0) return null;
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className="whitespace-pre-wrap break-words px-2 py-1.5 text-sm text-transparent" style={{ transform: `translateY(${-scrollTop}px)` }}>
        {partsOf(text, mentions).map((part, index) =>
          part.userId === null ? <Fragment key={index}>{part.text}</Fragment> : <span key={index} className="rounded-sm bg-accent-soft">{part.text}</span>,
        )}
      </div>
    </div>
  );
}
