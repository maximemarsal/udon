import { formQuestions, optionsOf, type ID, type PropValue } from "@app/shared";
import { Copy, Globe, Link2Off } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "../i18n";
import { copyText } from "../lib/clipboard";
import { useCanShare } from "../lib/hooks";
import { mutate, notify } from "../lib/store";
import { newPublicToken } from "../page/ShareButton";
import { Button, cx } from "../ui";
import type { ViewProps } from "./DatabaseView";
import { FormFields, type FormField } from "./FormFields";
import { newRowOp } from "./meta";
import { Switch } from "./pickers";

export const formUrl = (token: string) => `${location.origin}/form/${token}`;

/** A heading of the form, edited in place by whoever shapes the view and saved when left. */
function EditableText({ value, placeholder, onSave, editable, className, multiline }: { value: string; placeholder: string; onSave(value: string): void; editable: boolean; className: string; multiline?: boolean }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  if (!editable) return value ? <p className={cx(className, "whitespace-pre-wrap")}>{value}</p> : null;
  const save = () => draft.trim() !== value && onSave(draft.trim());
  const shared = {
    value: draft,
    placeholder,
    "aria-label": placeholder,
    className: cx(className, "w-full resize-none rounded-md bg-transparent outline-none placeholder:text-faint hover:bg-hover/60 focus:bg-hover/60"),
    onChange: (event: { target: { value: string } }) => setDraft(event.target.value),
    onBlur: save,
  };
  return multiline ? <textarea rows={2} maxLength={2_000} {...shared} /> : <input maxLength={200} {...shared} onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()} />;
}

/**
 * The database as a form to fill in: each visible property is a question, and each answer a new
 * row. Members fill it in here; anyone holding its public link fills it in without an account.
 */
export function FormView({ database, view, db, canEdit, canShape, update }: ViewProps) {
  const canPublish = useCanShare(database) && canShape;
  const questions = formQuestions(view, db.properties);
  const required = new Set(view.config.formRequired ?? []);
  const fields: FormField[] = questions.map(({ property, required: needed }) => ({
    id: property.id,
    name: property.name,
    type: property.type,
    required: needed,
    ...(property.type === "select" || property.type === "multi_select" || property.type === "status" ? { options: optionsOf(property.config) } : {}),
  }));
  const token = view.config.formToken ?? null;

  const submit = (answers: Record<ID, PropValue>) => {
    const titleId = questions.find((question) => question.property.type === "title")?.property.id;
    const { [titleId ?? ""]: title, ...props } = answers;
    const sent = mutate([{ ...newRowOp(database.id, [...db.rows, ...db.templates], props), ...(typeof title === "string" ? { title: title.trim() } : {}) }]);
    if (sent) notify(t("Réponse ajoutée à la base."));
    return sent;
  };

  return (
    <div className="py-4">
      {canPublish && (
        <div className="mx-auto mb-4 flex max-w-2xl flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm">
          <Globe className="size-4 flex-none text-muted" />
          <span className="min-w-0 flex-1">
            {token ? t("Toute personne ayant le lien peut répondre, sans compte.") : t("Partager ce formulaire avec un lien public")}
          </span>
          {token && (
            <Button className="h-7 px-2" onClick={() => copyText(formUrl(token), t("Lien du formulaire copié"))}>
              <Copy className="size-3.5" /> {t("Copier le lien")}
            </Button>
          )}
          <Switch label={t("Lien public du formulaire")} checked={token !== null} onChange={(on) => update({ formToken: on ? newPublicToken() : null })} />
        </div>
      )}
      {!canPublish && token && (
        <p className="mx-auto mb-4 flex max-w-2xl items-center gap-2 text-sm text-muted">
          <Globe className="size-4" /> {t("Ce formulaire a un lien public.")}
        </p>
      )}

      <div className="mx-auto max-w-2xl rounded-xl border border-line bg-raised p-6 shadow-[0_1px_2px_rgb(0_0_0/0.05)]">
        <EditableText
          value={view.config.formTitle ?? ""}
          placeholder={database.title || t("Formulaire")}
          editable={canShape}
          className="mb-1 px-1 text-2xl font-semibold"
          onSave={(formTitle) => update({ formTitle })}
        />
        {!canShape && !view.config.formTitle && <h2 className="mb-1 text-2xl font-semibold">{database.title || t("Formulaire")}</h2>}
        <EditableText
          value={view.config.formDescription ?? ""}
          placeholder={t("Ajouter une description…")}
          editable={canShape}
          multiline
          className="mb-5 px-1 text-sm text-muted"
          onSave={(formDescription) => update({ formDescription })}
        />
        {fields.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Link2Off className="size-4" /> {t("Aucune question : choisissez-les dans « Questions », au-dessus.")}
          </p>
        ) : (
          <FormFields
            fields={fields}
            disabled={!canEdit}
            onSubmit={submit}
            aside={
              canShape
                ? (field) => (
                    <label className="flex items-center gap-1.5 text-xs text-muted">
                      {t("Obligatoire")}
                      <Switch
                        label={t("{name} est obligatoire", { name: field.name })}
                        checked={required.has(field.id)}
                        onChange={(on) => update({ formRequired: on ? [...required, field.id] : [...required].filter((id) => id !== field.id) })}
                      />
                    </label>
                  )
                : undefined
            }
          />
        )}
      </div>
    </div>
  );
}
