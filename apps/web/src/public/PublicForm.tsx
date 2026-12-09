import { useParams } from "@tanstack/react-router";
import { CircleCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { FormFields, type Answers, type FormField } from "../database/FormFields";
import { t } from "../i18n";
import { api, ApiError } from "../lib/api";
import { notify, useStore } from "../lib/store";
import { Button, Spinner } from "../ui";

interface PublicFormData {
  title: string;
  description: string;
  icon: string | null;
  questions: FormField[];
}

/**
 * A form answered through its public link, with no account: its questions, and a thank-you once
 * sent. Nothing else of the workspace shows: not even the rows already sent.
 */
export function PublicForm() {
  const { token } = useParams({ strict: false }) as { token: string };
  const instanceName = useStore((state) => state.instance.name);
  const [form, setForm] = useState<PublicFormData | "missing" | "error" | null>(null);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setForm(null);
    api<PublicFormData>("GET", `/api/forms/${encodeURIComponent(token)}`)
      .then((result) => !cancelled && setForm(result))
      .catch((error) => !cancelled && setForm(error instanceof ApiError && error.status < 500 ? "missing" : "error"));
    return () => {
      cancelled = true;
    };
  }, [token]);

  const title = form !== null && typeof form === "object" ? form.title : null;
  useEffect(() => {
    if (title) document.title = title;
    return () => {
      document.title = instanceName;
    };
  }, [title, instanceName]);

  if (form === null) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (form === "missing" || form === "error") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-lg font-medium">{form === "missing" ? t("Ce formulaire n'accepte plus de réponses") : t("Serveur injoignable")}</p>
        <p className="text-muted">
          {form === "missing" ? t("Le lien n'existe pas, ou la personne qui l'a créé l'a fermé.") : t("Vérifiez votre connexion, puis rechargez la page.")}
        </p>
      </div>
    );
  }

  const submit = async (answers: Answers) => {
    try {
      await api("POST", `/api/forms/${encodeURIComponent(token)}`, { answers });
      setSent(true);
      return true;
    } catch (error) {
      notify(error instanceof Error ? error.message : t("Serveur injoignable."));
      return false;
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-side px-4 py-10">
      <main className="mx-auto max-w-2xl rounded-xl border border-line bg-raised p-6 shadow-[0_1px_2px_rgb(0_0_0/0.05)] sm:p-8">
        {form.icon && <div className="mb-2 text-4xl leading-none">{form.icon}</div>}
        <h1 className="text-2xl font-semibold">{form.title || t("Formulaire")}</h1>
        {form.description && <p className="mt-1 whitespace-pre-wrap text-sm text-muted">{form.description}</p>}
        <div className="mt-6">
          {sent ? (
            <div className="flex flex-col items-start gap-3">
              <p className="flex items-center gap-2 font-medium">
                <CircleCheck className="size-5 text-[var(--text-green)]" /> {t("Merci, votre réponse a été envoyée.")}
              </p>
              <Button onClick={() => setSent(false)}>{t("Envoyer une autre réponse")}</Button>
            </div>
          ) : (
            <FormFields fields={form.questions} onSubmit={submit} />
          )}
        </div>
      </main>
      <p className="mt-4 text-center text-xs text-faint">{instanceName}</p>
    </div>
  );
}
