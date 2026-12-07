import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button, cx, TextInput } from "../../ui";
import { normalizeUrl } from "./urls";

/**
 * Edits one attribute of a block as text. What is typed stays local and is saved shortly after,
 * so each key press is not a change sent to everyone, and a change made by someone else is
 * followed unless a local one is about to be saved.
 */
export function useDraft(value: string, commit: (next: string) => void) {
  const [draft, setDraft] = useState(value);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef({ draft, value, commit });
  latest.current = { draft, value, commit };

  useEffect(() => {
    if (!dirty.current) setDraft(value);
  }, [value]);

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    if (!dirty.current) return;
    dirty.current = false;
    if (latest.current.draft !== latest.current.value) latest.current.commit(latest.current.draft);
  }, []);
  useEffect(() => flush, [flush]);

  const change = (next: string) => {
    setDraft(next);
    dirty.current = true;
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 400);
  };
  return { draft, change, flush };
}

/** What a block shows before it has content: a quiet line inviting to fill it. */
export function EmptyBlock({ icon, children, onClick }: { icon: ReactNode; children: ReactNode; onClick?(): void }) {
  return (
    <button type="button" className="block-empty" disabled={!onClick} onClick={onClick}>
      {icon}
      <span className="truncate">{children}</span>
    </button>
  );
}

/** One field to paste a link into. Refuses anything that is not a web address. */
export function UrlForm({
  placeholder,
  submitLabel,
  autoFocus,
  className,
  onSubmit,
}: {
  placeholder: string;
  submitLabel: string;
  autoFocus?: boolean;
  className?: string;
  onSubmit(url: string): void;
}) {
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState(false);
  return (
    <form
      className={cx("flex items-center gap-2", className)}
      onSubmit={(event) => {
        event.preventDefault();
        const url = normalizeUrl(value);
        if (url) onSubmit(url);
        else setInvalid(true);
      }}
    >
      <TextInput
        autoFocus={autoFocus}
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        aria-invalid={invalid}
        className={cx("h-8", invalid && "border-danger")}
        onChange={(event) => {
          setValue(event.target.value);
          setInvalid(false);
        }}
      />
      <Button type="submit" variant="primary" className="flex-none">
        {submitLabel}
      </Button>
    </form>
  );
}
