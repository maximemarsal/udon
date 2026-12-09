import { isAnswered, type OptionColor, type PropValue } from "@app/shared";
import { Check } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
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

function Field({ field, value, onChange }: { field: FormField; value: PropValue | undefined; onChange(value: PropValue | undefined): void }) {
  const id = `form-${field.id}`;
  switch (field.type) {
    case "checkbox":
      return (
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input id={id} type="checkbox" className="size-4 accent-[var(--accent)]" checked={value === true} onChange={(event) => onChange(event.target.checked)} />
          {t("Oui")}
        </label>
      );
    case "select":
    case "status":
    case "multi_select": {
      const multi = field.type === "multi_select";
      const chosen = new Set(multi ? (Array.isArray(value) ? (value as string[]) : []) : typeof value === "string" ? [value] : []);
      return (
        <div className="flex flex-wrap gap-1.5" role={multi ? "group" : "radiogroup"} aria-labelledby={`${id}-label`}>
          {(field.options ?? []).map((option) => {
            const on = chosen.has(option.id);
            return (
              <button
                key={option.id}
                type="button"
                role={multi ? "checkbox" : "radio"}
                aria-checked={on}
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
          maxLength={2_000}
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
                <span className="ml-0.5 text-danger" aria-label={t("obligatoire")}>
                  *
                </span>
              )}
            </label>
            {aside?.(field)}
          </div>
          <Field
            field={field}
            value={answers[field.id]}
            onChange={(value) => {
              setAnswers((current) => {
                const { [field.id]: _old, ...rest } = current;
                return value === undefined ? rest : { ...rest, [field.id]: value };
              });
              if (missing.has(field.id)) setMissing((current) => new Set([...current].filter((id) => id !== field.id)));
            }}
          />
          {missing.has(field.id) && <p className="text-xs text-danger">{t("Cette réponse est obligatoire.")}</p>}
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
