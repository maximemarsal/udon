import { isAnswered, type OptionColor, type PropValue } from "@app/shared";
import { Check } from "lucide-react";
import { useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { t } from "../i18n";
import { Button, cx, TextInput } from "../ui";

/** A question as a form shows it, whether to a member in the app or to anyone through its public link. */
export interface FormField {
  id: string;
  name: string;
  type: string;
  required: boolean;
  options?: { id: string; name: string; color: OptionColor }[];
}

export type Answers = Record<string, PropValue>;

const INPUT_TYPES: Record<string, string> = { email: "email", url: "url", phone: "tel", number: "number" };
/** The longest answer each kind of text takes: an address as mail allows, a number with its spaces. */
const MAX_LENGTHS: Record<string, number> = { email: 254, phone: 50, url: 2_000 };
const AUTOCOMPLETE: Record<string, string> = { email: "email", phone: "tel", url: "url" };

/** Moves the focus, and the choice of a single answer, with the arrow keys among the options of a question. */
function arrowKeys(event: KeyboardEvent<HTMLDivElement>, choose: ((index: number) => void) | null) {
  const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
  if (step === 0) return;
  const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
  const at = options.indexOf(document.activeElement as HTMLButtonElement);
  if (at === -1 || options.length === 0) return;
  event.preventDefault();
  const next = (at + step + options.length) % options.length;
  options[next]!.focus();
  choose?.(next);
}

function Field({ field, value, invalid, onChange }: { field: FormField; value: PropValue | undefined; invalid: boolean; onChange(value: PropValue | undefined): void }) {
  const id = `form-${field.id}`;
  // What every control says of itself: required, wrong, and where the message about it is.
  const state = { "aria-required": field.required || undefined, "aria-invalid": invalid || undefined, "aria-describedby": invalid ? `${id}-error` : undefined };
  switch (field.type) {
    case "checkbox":
      return (
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input id={id} type="checkbox" className="size-4 accent-[var(--accent)]" checked={value === true} onChange={(event) => onChange(event.target.checked)} {...state} aria-labelledby={`${id}-label ${id}-yes`} />
          <span id={`${id}-yes`}>{t("Oui")}</span>
        </label>
      );
    case "select":
    case "status":
    case "multi_select": {
      const multi = field.type === "multi_select";
      const chosen = new Set(multi ? (Array.isArray(value) ? (value as string[]) : []) : typeof value === "string" ? [value] : []);
      const options = field.options ?? [];
      // One stop for the whole of a single choice, on the answer given or the first: the arrows go through the rest.
      const stop = multi ? null : (options.find((option) => chosen.has(option.id)) ?? options[0])?.id;
      return (
        <div
          id={id}
          tabIndex={-1}
          className="flex flex-wrap gap-1.5 outline-none"
          role={multi ? "group" : "radiogroup"}
          aria-labelledby={`${id}-label`}
          {...state}
          onFocus={(event) => {
            // Brought here for a missing answer: to its first option.
            if (event.target === event.currentTarget) event.currentTarget.querySelector<HTMLButtonElement>("button[tabindex='0'], button")?.focus();
          }}
          onKeyDown={(event) => arrowKeys(event, multi ? null : (index) => onChange(options[index]!.id))}
        >
          {options.map((option) => {
            const on = chosen.has(option.id);
            return (
              <button
                key={option.id}
                type="button"
                role={multi ? "checkbox" : "radio"}
                aria-checked={on}
                tabIndex={stop === null || stop === option.id ? 0 : -1}
                className={cx("tag h-7 cursor-pointer gap-1 px-2.5 text-sm outline-offset-2", on ? "ring-2 ring-accent" : "opacity-80 hover:opacity-100")}
                style={{ background: `var(--tag-${option.color})` }}
                onClick={() => {
                  if (!multi) return onChange(on ? undefined : option.id);
                  const next = on ? [...chosen].filter((item) => item !== option.id) : [...chosen, option.id];
                  onChange(next.length ? next : undefined);
                }}
              >
                {on && <Check className="size-3.5" />}
                {option.name}
              </button>
            );
          })}
        </div>
      );
    }
    case "date":
      return (
        <TextInput
          id={id}
          type="date"
          className="w-48"
          {...state}
          value={value && typeof value === "object" && "start" in value ? String(value.start).slice(0, 10) : ""}
          onChange={(event) => onChange(event.target.value ? { start: event.target.value } : undefined)}
        />
      );
    case "number":
      return (
        <TextInput
          id={id}
          type="number"
          inputMode="decimal"
          step="any"
          className="w-48"
          {...state}
          value={typeof value === "number" ? String(value) : ""}
          onChange={(event) => {
            const number = event.target.valueAsNumber;
            onChange(Number.isFinite(number) ? number : undefined);
          }}
        />
      );
    case "text":
      return (
        <textarea
          id={id}
          rows={3}
          maxLength={20_000}
          {...state}
          className="w-full resize-y rounded-md border border-line-strong bg-bg px-3 py-2 text-sm text-ink placeholder:text-faint focus:border-accent focus:ring-2 focus:ring-accent/20"
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value || undefined)}
        />
      );
    default:
      return (
        <TextInput
          id={id}
          type={INPUT_TYPES[field.type] ?? "text"}
          maxLength={MAX_LENGTHS[field.type] ?? 2_000}
          autoComplete={AUTOCOMPLETE[field.type]}
          {...state}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value || undefined)}
        />
      );
  }
}

/**
 * The questions of a form and its send button. Says which required answer is missing before
 * anything is sent; `onSubmit` says whether the answers went, and they are cleared when they did.
 */
export function FormFields({
  fields,
  onSubmit,
  disabled,
  aside,
}: {
  fields: FormField[];
  onSubmit(answers: Answers): Promise<boolean> | boolean;
  disabled?: boolean;
  /** Shown beside each question's name: the form's settings, for whoever shapes it. */
  aside?(field: FormField): ReactNode;
}) {
  const [answers, setAnswers] = useState<Answers>({});
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const unanswered = new Set(fields.filter((field) => field.required && !isAnswered(answers[field.id])).map((field) => field.id));
    setMissing(unanswered);
    if (unanswered.size > 0) {
      document.getElementById(`form-${[...unanswered][0]}`)?.focus();
      return;
    }
    setSending(true);
    try {
      if (await onSubmit(answers)) setAnswers({});
    } finally {
      setSending(false);
    }
  };

  return (
    <form className="flex flex-col gap-5" onSubmit={(event) => void submit(event)} noValidate>
      {fields.map((field) => (
        <div key={field.id} className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <label id={`form-${field.id}-label`} htmlFor={`form-${field.id}`} className="min-w-0 flex-1 text-sm font-medium">
              {field.name}
              {field.required && (
                <>
                  <span className="ml-0.5 text-danger" aria-hidden="true">
                    *
                  </span>
                  <span className="sr-only"> ({t("obligatoire")})</span>
                </>
              )}
            </label>
            {aside?.(field)}
          </div>
          <Field
            field={field}
            invalid={missing.has(field.id)}
            value={answers[field.id]}
            onChange={(value) => {
              setAnswers((current) => {
                const { [field.id]: _old, ...rest } = current;
                return value === undefined ? rest : { ...rest, [field.id]: value };
              });
              if (missing.has(field.id)) setMissing((current) => new Set([...current].filter((id) => id !== field.id)));
            }}
          />
          {missing.has(field.id) && (
            <p id={`form-${field.id}-error`} className="text-xs text-danger">
              {t("Cette réponse est obligatoire.")}
            </p>
          )}
        </div>
      ))}
      <div>
        <Button type="submit" variant="primary" disabled={disabled || sending || fields.length === 0}>
          {t("Envoyer")}
        </Button>
      </div>
    </form>
  );
}
