import { Download, KeyRound, ShieldCheck, UserRound } from "lucide-react";
import { Dialog } from "radix-ui";
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { t } from "../i18n";
import { api } from "../lib/api";
import { copyText } from "../lib/clipboard";
import { GoogleMark, linkGoogle, takeGoogleError } from "../lib/google";
import { encodeQr, qrPath } from "../lib/qr";
import { notify, useStore } from "../lib/store";
import { Button, cx, panel, Spinner, TextInput } from "../ui";

interface LinkedAccount {
  providerId: string;
}

/** Runs an action of a form, with its error shown beside it. */
function useAction<T extends unknown[]>(action: (...args: T) => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (...args: T) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action(...args);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Une erreur est survenue."));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, setError };
}

function Section({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section className="border-t border-line py-4 first:border-t-0 first:pt-0">
      <h3 className="flex items-center gap-1.5 text-sm font-medium">
        {icon} {title}
      </h3>
      <div className="mt-2.5 space-y-2.5">{children}</div>
    </section>
  );
}

function ErrorLine({ message }: { message: string | null }) {
  return message ? (
    <p role="alert" className="text-[13px] text-danger">
      {message}
    </p>
  ) : null;
}

/** Asks for the password before an operation that changes how the account is protected. */
function PasswordCheck({ label, busy, error, onConfirm, onCancel }: { label: string; busy: boolean; error: string | null; onConfirm(password: string): void; onCancel(): void }) {
  const [password, setPassword] = useState("");
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        onConfirm(password);
      }}
    >
      <TextInput type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder={t("Votre mot de passe")} aria-label={t("Votre mot de passe")} autoComplete="current-password" required autoFocus />
      <ErrorLine message={error} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? <Spinner className="border-white/40 border-t-white" /> : label}
        </Button>
        <Button onClick={onCancel}>{t("Annuler")}</Button>
      </div>
    </form>
  );
}

/** Brings a step that just opened into view: the dialog scrolls, and its buttons may be below. */
const intoView = (node: HTMLElement | null) => node?.scrollIntoView({ block: "nearest" });

/** Backup codes, shown once: to copy or download, and keep somewhere else than the phone. */
function BackupCodes({ codes, onDone }: { codes: string[]; onDone(): void }) {
  const name = useStore((state) => state.instance.name);
  const text = codes.join("\n");
  const download = () => {
    const url = URL.createObjectURL(new Blob([`${t("Codes de secours {name}", { name })}\n\n${text}\n`], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name.toLowerCase()}-codes-de-secours.txt`;
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="space-y-2.5" ref={intoView}>
      <p className="text-[13px] text-muted">
        {t("Gardez ces codes ailleurs que sur votre téléphone. Chacun permet une connexion si vous n'avez plus votre application ; ils ne seront plus affichés.")}
      </p>
      <ul className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-md bg-side px-4 py-3 font-mono text-[13px]" aria-label={t("Codes de secours")}>
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => copyText(text, t("Codes copiés."))}>
          {t("Copier")}
        </Button>
        <Button variant="outline" onClick={download}>
          <Download className="size-4" /> {t("Télécharger")}
        </Button>
        <Button variant="primary" onClick={onDone}>
          {t("C'est noté")}
        </Button>
      </div>
    </div>
  );
}

/** The address an authenticator app scans, drawn here: it carries the secret, which never leaves the page. */
function SetupCode({ uri }: { uri: string }) {
  const code = useMemo(() => encodeQr(uri), [uri]);
  const secret = new URL(uri).searchParams.get("secret") ?? "";
  const side = code.size + 8;
  return (
    <div className="flex flex-wrap items-center gap-4">
      <svg viewBox={`0 0 ${side} ${side}`} role="img" aria-label={t("QR code à scanner avec votre application d'authentification")} className="size-40 flex-none rounded-md bg-white" shapeRendering="crispEdges">
        <path d={qrPath(code)} fill="#000" />
      </svg>
      <div className="min-w-0 flex-1 space-y-1.5 text-[13px] text-muted">
        <p>{t("Scannez ce code avec votre application d'authentification (Google Authenticator, Microsoft Authenticator, 1Password, Bitwarden…).")}</p>
        <p>{t("Ou saisissez cette clé à la main :")}</p>
        <p className="select-all break-all font-mono text-ink">{secret.match(/.{1,4}/g)?.join(" ")}</p>
      </div>
    </div>
  );
}

type TwoFactorStep =
  | { kind: "idle" }
  | { kind: "password"; purpose: "enable" | "codes" | "disable" }
  | { kind: "scan"; uri: string; codes: string[] }
  | { kind: "codes"; codes: string[] };

function TwoFactorSection({ enabled, onChange }: { enabled: boolean; onChange(enabled: boolean): void }) {
  const [step, setStep] = useState<TwoFactorStep>({ kind: "idle" });
  const [code, setCode] = useState("");
  const action = useAction(async (password: string) => {
    if (step.kind !== "password") return;
    if (step.purpose === "enable") {
      const result = await api<{ totpURI: string; backupCodes: string[] }>("POST", "/api/auth/two-factor/enable", { password });
      setStep({ kind: "scan", uri: result.totpURI, codes: result.backupCodes });
    } else if (step.purpose === "codes") {
      const result = await api<{ backupCodes: string[] }>("POST", "/api/auth/two-factor/generate-backup-codes", { password });
      setStep({ kind: "codes", codes: result.backupCodes });
    } else {
      await api("POST", "/api/auth/two-factor/disable", { password });
      onChange(false);
      setStep({ kind: "idle" });
      notify(t("Double authentification désactivée."));
    }
  });
  const verify = useAction(async (event: FormEvent) => {
    event.preventDefault();
    if (step.kind !== "scan") return;
    await api("POST", "/api/auth/two-factor/verify-totp", { code: code.replace(/\s/g, "") });
    onChange(true);
    setCode("");
    setStep({ kind: "codes", codes: step.codes });
  });

  if (step.kind === "password") {
    const label = step.purpose === "enable" ? t("Continuer") : step.purpose === "codes" ? t("Créer de nouveaux codes") : t("Désactiver");
    return <PasswordCheck label={label} busy={action.busy} error={action.error} onConfirm={(password) => void action.run(password)} onCancel={() => setStep({ kind: "idle" })} />;
  }
  if (step.kind === "scan") {
    return (
      <form className="space-y-2.5" ref={intoView} onSubmit={(event) => void verify.run(event)}>
        <SetupCode uri={step.uri} />
        <TextInput
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder={t("Code à 6 chiffres")}
          aria-label={t("Code de vérification")}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={7}
          required
          autoFocus
        />
        <ErrorLine message={verify.error} />
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={verify.busy}>
            {verify.busy ? <Spinner className="border-white/40 border-t-white" /> : t("Activer")}
          </Button>
          <Button onClick={() => setStep({ kind: "idle" })}>{t("Annuler")}</Button>
        </div>
      </form>
    );
  }
  if (step.kind === "codes") return <BackupCodes codes={step.codes} onDone={() => setStep({ kind: "idle" })} />;
  return (
    <>
      <p className="text-[13px] text-muted">
        {enabled
          ? t("Activée : après votre mot de passe, un code de votre application d'authentification est demandé.")
          : t("Après votre mot de passe, un code affiché par une application de votre téléphone sera demandé : un mot de passe volé ne suffira plus.")}
      </p>
      <div className="flex flex-wrap gap-2">
        {enabled ? (
          <>
            <Button variant="outline" onClick={() => setStep({ kind: "password", purpose: "codes" })}>
              {t("Nouveaux codes de secours")}
            </Button>
            <Button variant="outline" onClick={() => setStep({ kind: "password", purpose: "disable" })}>
              {t("Désactiver")}
            </Button>
          </>
        ) : (
          <Button variant="primary" onClick={() => setStep({ kind: "password", purpose: "enable" })}>
            {t("Activer la double authentification")}
          </Button>
        )}
      </div>
    </>
  );
}

function PasswordSection({ hasPassword, onSet }: { hasPassword: boolean; onSet(): void }) {
  const [form, setForm] = useState({ current: "", next: "", confirmation: "" });
  const [open, setOpen] = useState(false);
  const action = useAction(async (event: FormEvent) => {
    event.preventDefault();
    if (form.next !== form.confirmation) throw new Error(t("Les deux mots de passe ne sont pas identiques."));
    if (hasPassword) {
      await api("POST", "/api/auth/change-password", { currentPassword: form.current, newPassword: form.next, revokeOtherSessions: true });
      notify(t("Mot de passe changé. Vos autres sessions ont été fermées."));
    } else {
      await api("POST", "/api/me/password", { newPassword: form.next });
      notify(t("Mot de passe enregistré."));
      onSet();
    }
    setForm({ current: "", next: "", confirmation: "" });
    setOpen(false);
  });
  const update = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: event.target.value });
  if (!open) {
    return (
      <>
        {!hasPassword && <p className="text-[13px] text-muted">{t("Vous vous connectez avec Google. Un mot de passe permet aussi de vous connecter sans lui.")}</p>}
        <Button variant="outline" onClick={() => setOpen(true)}>
          {hasPassword ? t("Changer le mot de passe") : t("Choisir un mot de passe")}
        </Button>
      </>
    );
  }
  return (
    <form className="space-y-2" onSubmit={(event) => void action.run(event)}>
      {hasPassword && (
        <TextInput type="password" value={form.current} onChange={update("current")} placeholder={t("Mot de passe actuel")} aria-label={t("Mot de passe actuel")} autoComplete="current-password" required autoFocus />
      )}
      <TextInput type="password" value={form.next} onChange={update("next")} placeholder={t("Nouveau mot de passe")} aria-label={t("Nouveau mot de passe")} autoComplete="new-password" minLength={8} required autoFocus={!hasPassword} />
      <TextInput type="password" value={form.confirmation} onChange={update("confirmation")} placeholder={t("Confirmez le mot de passe")} aria-label={t("Confirmez le mot de passe")} autoComplete="new-password" minLength={8} required />
      <ErrorLine message={action.error} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={action.busy}>
          {action.busy ? <Spinner className="border-white/40 border-t-white" /> : t("Enregistrer")}
        </Button>
        <Button onClick={() => setOpen(false)}>{t("Annuler")}</Button>
      </div>
    </form>
  );
}

/**
 * What a person sets for their own account: their name, their password, Google, and two-step sign-in.
 * `returnError` is what went wrong on the way back from linking Google.
 */
export function AccountDialog({ open, onOpenChange, returnError }: { open: boolean; onOpenChange(open: boolean): void; returnError?: string | null }) {
  const user = useStore((state) => state.user)!;
  const google = useStore((state) => state.instance.google);
  const [accounts, setAccounts] = useState<LinkedAccount[] | null>(null);
  const [name, setName] = useState(user.name);
  const load = useCallback(() => {
    api<LinkedAccount[]>("GET", "/api/auth/list-accounts")
      .then(setAccounts)
      .catch((error: unknown) => notify(error instanceof Error ? error.message : t("Impossible de charger votre compte.")));
  }, []);
  useEffect(() => {
    if (!open) return;
    setName(user.name);
    load();
  }, [open, load, user.name]);

  const saveName = useAction(async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || trimmed === user.name) return;
    await api("POST", "/api/auth/update-user", { name: trimmed });
    useStore.setState((state) => ({ user: state.user && { ...state.user, name: trimmed } }));
    notify(t("Nom enregistré."));
  });
  const googleAction = useAction(async (linked: boolean) => {
    if (linked) {
      await api("POST", "/api/auth/unlink-account", { providerId: "google" });
      load();
    } else {
      await linkGoogle(`${window.location.pathname}?account=1`);
    }
  });

  const hasPassword = accounts?.some((account) => account.providerId === "credential") ?? false;
  const googleLinked = accounts?.some((account) => account.providerId === "google") ?? false;
  const setTwoFactor = (enabled: boolean) => useStore.setState((state) => ({ user: state.user && { ...state.user, twoFactorEnabled: enabled } }));

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade-in fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content className={cx(panel, "fixed left-1/2 top-[10vh] flex max-h-[80vh] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 flex-col p-5")}>
          <Dialog.Title className="text-base font-semibold">{t("Mon compte")}</Dialog.Title>
          <Dialog.Description className="mt-1 text-muted">{user.email}</Dialog.Description>
          <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
            {accounts === null ? (
              <div className="flex justify-center py-8">
                <Spinner />
              </div>
            ) : (
              <>
                <Section icon={<UserRound className="size-4 text-muted" />} title={t("Nom")}>
                  <form className="flex gap-2" onSubmit={(event) => void saveName.run(event)}>
                    <TextInput value={name} onChange={(event) => setName(event.target.value)} aria-label={t("Votre nom")} autoComplete="name" maxLength={100} required className="h-8" />
                    <Button type="submit" variant="outline" disabled={saveName.busy || name.trim() === user.name}>
                      {t("Enregistrer")}
                    </Button>
                  </form>
                  <ErrorLine message={saveName.error} />
                </Section>
                <Section icon={<KeyRound className="size-4 text-muted" />} title={t("Mot de passe")}>
                  <PasswordSection hasPassword={hasPassword} onSet={load} />
                </Section>
                {(google || googleLinked) && (
                  <Section icon={<GoogleMark className="size-4" />} title={t("Connexion avec Google")}>
                    <p className="text-[13px] text-muted">
                      {googleLinked
                        ? t("Votre compte Google est lié : vous pouvez vous connecter avec lui.")
                        : t("Liez le compte Google de la même adresse pour vous connecter en un clic.")}
                    </p>
                    <ErrorLine message={googleAction.error ?? returnError ?? null} />
                    <Button variant="outline" disabled={googleAction.busy || (!google && !googleLinked)} onClick={() => void googleAction.run(googleLinked)}>
                      {googleLinked ? t("Délier Google") : t("Lier mon compte Google")}
                    </Button>
                  </Section>
                )}
                <Section icon={<ShieldCheck className="size-4 text-muted" />} title={t("Double authentification")}>
                  {hasPassword ? (
                    <TwoFactorSection enabled={user.twoFactorEnabled === true} onChange={setTwoFactor} />
                  ) : (
                    <p className="text-[13px] text-muted">
                      {t("Elle protège la connexion par mot de passe. Avec Google, c'est la sécurité de votre compte Google qui s'applique.")}
                    </p>
                  )}
                </Section>
              </>
            )}
          </div>
          <div className="mt-4 flex justify-end">
            <Dialog.Close asChild>
              <Button variant="outline">{t("Fermer")}</Button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Whether the page was opened on the way back from linking Google, and what went wrong then. */
export function takeAccountReturn(): { open: boolean; error: string | null } {
  const params = new URLSearchParams(window.location.search);
  if (params.get("account") !== "1") return { open: false, error: null };
  const error = takeGoogleError();
  const rest = new URLSearchParams(window.location.search);
  rest.delete("account");
  const search = rest.toString();
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`);
  return { open: true, error };
}
