import type { ID } from "@app/shared";
import { KeyRound, Pause, Play, Send, Trash2, Webhook } from "lucide-react";
import { Dialog } from "radix-ui";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { locale, t } from "../i18n";
import { api } from "../lib/api";
import { notify, useStore } from "../lib/store";
import { CopyField } from "../page/ShareButton";
import { Button, cx, IconButton, panel, TextInput } from "../ui";

interface ApiKeyInfo {
  id: ID;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  createdBy: { id: ID; name: string };
}

interface WebhookInfo {
  id: ID;
  url: string;
  createdAt: string;
  createdBy: { id: ID; name: string };
  failures: number;
  lastAttemptAt: string | null;
  lastStatus: number | null;
  lastError: string | null;
  disabledAt: string | null;
}

type TestResult = { ok: true; status: number } | { ok: false; status: number | null; reason: string };

const failure = (error: unknown, fallback: string) => notify(error instanceof Error ? error.message : fallback);
const day = (iso: string) => new Date(iso).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" });

/** Why a delivery failed, from the word the server keeps. */
function reasonText(reason: string | null, status: number | null): string {
  switch (reason) {
    case "status":
      return t("le destinataire a répondu {status}", { status: status ?? "?" });
    case "timeout":
      return t("pas de réponse à temps");
    case "dns":
      return t("nom de domaine introuvable");
    case "refused":
      return t("connexion refusée");
    case "private":
      return t("adresse sur un réseau privé");
    case "invalid":
      return t("adresse invalide");
    case "creator":
      return t("la personne qui l'a créé a quitté l'espace");
    default:
      return t("connexion impossible");
  }
}

function webhookState(webhook: WebhookInfo): { text: string; tone: "ok" | "warn" | "off" } {
  if (webhook.disabledAt) {
    return { text: webhook.lastError ? t("Arrêté : {reason}", { reason: reasonText(webhook.lastError, webhook.lastStatus) }) : t("En pause"), tone: "off" };
  }
  if (webhook.failures > 0) {
    const reason = reasonText(webhook.lastError, webhook.lastStatus);
    const text = webhook.failures === 1 ? t("En échec ({count} essai) : {reason}", { count: 1, reason }) : t("En échec ({count} essais) : {reason}", { count: webhook.failures, reason });
    return { text, tone: "warn" };
  }
  return { text: webhook.lastAttemptAt ? t("Actif, dernier envoi le {date}", { date: day(webhook.lastAttemptAt) }) : t("Actif, rien envoyé encore"), tone: "ok" };
}

/** What other programs use to work with the workspace: keys of the REST API, and webhooks. Administrators only. */
export function IntegrationsDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const workspace = useStore((state) => state.workspace)!;
  const base = `/api/workspaces/${workspace.id}`;
  const [keys, setKeys] = useState<ApiKeyInfo[]>([]);
  const [hooks, setHooks] = useState<WebhookInfo[]>([]);
  const [keyName, setKeyName] = useState("");
  const [hookUrl, setHookUrl] = useState("");
  /** Secrets created while the dialog is open, by key or webhook id: shown until it closes, never again. */
  const [secrets, setSecrets] = useState<Record<ID, string>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [keyList, hookList] = await Promise.all([api<{ keys: ApiKeyInfo[] }>("GET", `${base}/api-keys`), api<{ webhooks: WebhookInfo[] }>("GET", `${base}/webhooks`)]);
      setKeys(keyList.keys);
      setHooks(hookList.webhooks);
    } catch (error) {
      failure(error, t("Impossible de charger les intégrations."));
    }
  }, [base]);

  useEffect(() => {
    if (open) void load();
    else setSecrets({});
  }, [open, load]);

  const act = async (run: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    try {
      await run();
      await load();
    } catch (error) {
      failure(error, fallback);
    } finally {
      setBusy(false);
    }
  };

  const createKey = (event: FormEvent) => {
    event.preventDefault();
    const name = keyName.trim();
    if (!name) return;
    void act(async () => {
      const created = await api<{ key: ApiKeyInfo; secret: string }>("POST", `${base}/api-keys`, { name });
      setSecrets((all) => ({ ...all, [created.key.id]: created.secret }));
      setKeyName("");
    }, t("Impossible de créer la clé."));
  };

  const createHook = (event: FormEvent) => {
    event.preventDefault();
    const url = hookUrl.trim();
    if (!url) return;
    void act(async () => {
      const created = await api<{ webhook: WebhookInfo; secret: string }>("POST", `${base}/webhooks`, { url });
      setSecrets((all) => ({ ...all, [created.webhook.id]: created.secret }));
      setHookUrl("");
    }, t("Impossible d'ajouter le webhook."));
  };

  const test = (webhook: WebhookInfo) =>
    void act(async () => {
      const result = await api<TestResult>("POST", `/api/webhooks/${webhook.id}/test`);
      notify(result.ok ? t("Le destinataire a bien reçu l'envoi d'essai.") : t("L'envoi d'essai a échoué : {reason}.", { reason: reasonText(result.reason, result.status) }));
    }, t("Impossible d'envoyer l'essai."));

  const newSecret = (kind: "key" | "webhook", id: ID) =>
    secrets[id] ? (
      <div className="mt-1.5">
        <CopyField label={kind === "key" ? t("Clé d'API") : t("Secret de signature")} value={secrets[id]} />
        <p className="mt-1 text-xs text-muted">
          {kind === "key" ? t("Copiez-la maintenant : elle ne sera plus affichée.") : t("Copiez-le maintenant : il ne sera plus affiché.")}
        </p>
      </div>
    ) : null;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade-in fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content className={cx(panel, "fixed left-1/2 top-[10vh] flex max-h-[80vh] w-[min(600px,calc(100vw-32px))] -translate-x-1/2 flex-col p-5")}>
          <Dialog.Title className="text-base font-semibold">{t("API et webhooks")}</Dialog.Title>
          <Dialog.Description className="mt-1 text-muted">
            {t("D'autres programmes (scripts, n8n, Make, Zapier…) lisent et modifient l'espace avec une clé d'API, et sont prévenus de chaque changement par un webhook. Une clé agit avec les droits de la personne qui l'a créée.")}
          </Dialog.Description>

          <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
            <h3 className="flex items-center gap-1.5 text-sm font-medium">
              <KeyRound className="size-4 text-muted" /> {t("Clés d'API")}
            </h3>
            <ul className="mt-1">
              {keys.map((key) => (
                <li key={key.id} className="py-1.5">
                  <div className="flex items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate">
                        {key.name} <span className="font-mono text-xs text-muted">{key.prefix}…</span>
                      </div>
                      <div className="truncate text-xs text-muted">
                        {t("Créée par {name} le {date}", { name: key.createdBy.name, date: day(key.createdAt) })} ·{" "}
                        {key.lastUsedAt ? t("utilisée le {date}", { date: day(key.lastUsedAt) }) : t("jamais utilisée")}
                      </div>
                    </div>
                    <IconButton label={t("Supprimer la clé")} disabled={busy} onClick={() => void act(() => api("POST", `/api/api-keys/${key.id}/delete`), t("Impossible de supprimer la clé."))}>
                      <Trash2 className="size-4" />
                    </IconButton>
                  </div>
                  {newSecret("key", key.id)}
                </li>
              ))}
            </ul>
            <form className="mt-2 flex gap-2" onSubmit={createKey}>
              <TextInput value={keyName} onChange={(event) => setKeyName(event.target.value)} placeholder={t("Nom de la clé, par exemple « Facturation »")} maxLength={100} aria-label={t("Nom de la clé")} className="h-8" />
              <Button type="submit" variant="outline" className="flex-none" disabled={busy || !keyName.trim()}>
                {t("Créer une clé")}
              </Button>
            </form>

            <h3 className="mt-6 flex items-center gap-1.5 text-sm font-medium">
              <Webhook className="size-4 text-muted" /> {t("Webhooks")}
            </h3>
            <p className="mt-0.5 text-xs text-muted">
              {t("Chaque changement que la personne qui l'a créé peut voir est envoyé à l'adresse, signé, dans l'ordre. Un envoi qui échoue est retenté pendant deux jours, sans rien perdre.")}
            </p>
            <ul className="mt-1">
              {hooks.map((webhook) => {
                const state = webhookState(webhook);
                return (
                  <li key={webhook.id} className="py-1.5">
                    <div className="flex items-center gap-1">
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-mono text-xs">{webhook.url}</div>
                        <div className={cx("truncate text-xs", state.tone === "warn" ? "text-danger" : "text-muted")}>{state.text}</div>
                      </div>
                      <IconButton label={t("Envoyer un essai")} disabled={busy} onClick={() => test(webhook)}>
                        <Send className="size-4" />
                      </IconButton>
                      {webhook.disabledAt ? (
                        <IconButton label={t("Reprendre les envois")} disabled={busy} onClick={() => void act(() => api("POST", `/api/webhooks/${webhook.id}/enable`), t("Impossible de reprendre les envois."))}>
                          <Play className="size-4" />
                        </IconButton>
                      ) : (
                        <IconButton label={t("Mettre en pause")} disabled={busy} onClick={() => void act(() => api("POST", `/api/webhooks/${webhook.id}/disable`), t("Impossible de mettre en pause."))}>
                          <Pause className="size-4" />
                        </IconButton>
                      )}
                      <IconButton label={t("Supprimer le webhook")} disabled={busy} onClick={() => void act(() => api("POST", `/api/webhooks/${webhook.id}/delete`), t("Impossible de supprimer le webhook."))}>
                        <Trash2 className="size-4" />
                      </IconButton>
                    </div>
                    {newSecret("webhook", webhook.id)}
                  </li>
                );
              })}
            </ul>
            <form className="mt-2 flex gap-2" onSubmit={createHook}>
              <TextInput value={hookUrl} onChange={(event) => setHookUrl(event.target.value)} placeholder="https://…" type="url" maxLength={2000} aria-label={t("Adresse du webhook")} className="h-8" />
              <Button type="submit" variant="outline" className="flex-none" disabled={busy || !hookUrl.trim()}>
                {t("Ajouter")}
              </Button>
            </form>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
