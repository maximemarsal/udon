import type { CommentMention, Member } from "@app/shared";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { notify } from "../lib/store";
import { Button, cx } from "../ui";
import { matchingPeople, Mentionable, MentionBackdrop, mentionQueryAt, MentionSuggestions, shiftMentions, trimmed } from "./mentions";

const failed = (error: unknown) => notify(error instanceof Error ? error.message : t("L'action a échoué."));

/**
 * A text box that sends on Enter (Shift+Enter for a new line) and keeps the text when sending fails.
 * Typing "@" offers the people who may open the page; a mention is the name in the text plus a note of whom it stands for.
 */
export function Composer({
  placeholder,
  submitLabel,
  onSubmit,
  onCancel,
  initial,
  compact = false,
  autoFocus = false,
}: {
  placeholder: string;
  submitLabel: string;
  onSubmit(body: string, mentions: CommentMention[]): Promise<void>;
  onCancel?(): void;
  initial?: { body: string; mentions: CommentMention[] };
  compact?: boolean;
  autoFocus?: boolean;
}) {
  const people = useContext(Mentionable);
  const [draft, setDraft] = useState({ text: initial?.body ?? "", mentions: initial?.mentions ?? [] });
  const { text, mentions } = draft;
  const [caret, setCaret] = useState(text.length);
  const [sending, setSending] = useState(false);
  const [focused, setFocused] = useState(autoFocus);
  const [scrollTop, setScrollTop] = useState(0);
  // The list of people: which one is highlighted, and the "@" it was closed on with Escape.
  const [active, setActive] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  /** Where the caret goes once a picked name is in the text. */
  const caretAfter = useRef<number | null>(null);

  useLayoutEffect(() => {
    const element = area.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
    if (caretAfter.current !== null) {
      element.setSelectionRange(caretAfter.current, caretAfter.current);
      caretAfter.current = null;
    }
  }, [text]);

  useEffect(() => {
    if (!autoFocus || !area.current) return;
    area.current.focus();
    area.current.setSelectionRange(area.current.value.length, area.current.value.length);
  }, [autoFocus]);

  const typing = focused ? mentionQueryAt(text, caret, mentions) : null;
  const suggested = typing && typing.at !== dismissedAt ? matchingPeople(people, typing.query) : [];

  const pick = (member: Member) => {
    if (!typing) return;
    const name = `@${member.name}`;
    const next = `${text.slice(0, typing.at)}${name} ${text.slice(caret)}`;
    const named = { userId: member.userId, start: typing.at, length: name.length };
    caretAfter.current = typing.at + name.length + 1;
    setCaret(caretAfter.current);
    setDraft({ text: next, mentions: [...shiftMentions(mentions, text, next), named].sort((a, b) => a.start - b.start) });
  };

  const submit = async () => {
    const sent = trimmed(text, mentions);
    if (!sent.body || sending) return;
    setSending(true);
    try {
      await onSubmit(sent.body, sent.mentions);
      setDraft({ text: "", mentions: [] });
    } catch (error) {
      failed(error);
    } finally {
      setSending(false);
    }
  };

  const expanded = !compact || focused || text !== "";
  return (
    <div className={cx("rounded-md border border-line-strong bg-bg focus-within:border-accent", !compact && "p-1")}>
      <div className="relative">
        <MentionBackdrop text={text} mentions={mentions} scrollTop={scrollTop} />
        <textarea
          ref={area}
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label={placeholder}
          className="relative block max-h-40 w-full resize-none bg-transparent px-2 py-1.5 text-sm placeholder:text-faint"
          onChange={(event) => {
            const next = event.target.value;
            setDraft({ text: next, mentions: shiftMentions(mentions, text, next) });
            setCaret(event.target.selectionStart);
            setActive(0);
            setDismissedAt(null);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (suggested.length > 0 && typing) {
              // While the list is open the keys that would send or leave choose or close instead.
              const move = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
              if (move !== 0) setActive((active + move + suggested.length) % suggested.length);
              else if (event.key === "Enter" || event.key === "Tab") pick(suggested[Math.min(active, suggested.length - 1)]!);
              else if (event.key === "Escape") setDismissedAt(typing.at);
              else return;
              event.preventDefault();
              event.stopPropagation();
            } else if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void submit();
            } else if (event.key === "Escape" && onCancel) {
              event.stopPropagation();
              onCancel();
            }
          }}
        />
      </div>
      {suggested.length > 0 && (
        <MentionSuggestions people={suggested} active={Math.min(active, suggested.length - 1)} onPick={pick} onHover={setActive} />
      )}
      {expanded && (
        <div className="flex justify-end gap-1 px-1 pb-1">
          {onCancel && (
            <Button className="h-7 px-2" onMouseDown={(event) => event.preventDefault()} onClick={onCancel}>
              {t("Annuler")}
            </Button>
          )}
          <Button
            variant="primary"
            className="h-7 px-2.5"
            disabled={text.trim() === "" || sending}
            // Keeps the text box focused, so the button does not vanish under the click.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void submit()}
          >
            {submitLabel}
          </Button>
        </div>
      )}
    </div>
  );
}
