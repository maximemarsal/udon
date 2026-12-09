import type { Role } from "@app/shared";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { t } from "../i18n";
import { api } from "../lib/api";
import { continueWithGoogle, GoogleMark, takeGoogleError } from "../lib/google";
import { boot, openWorkspace, signOut, useStore } from "../lib/store";
import { Button, Spinner, TextInput } from "../ui";

function Frame({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  const name = useStore((state) => state.instance.name);
  return (
    <div className="fade-in flex min-h-full items-center justify-center bg-side px-4 py-12">
      <div className="w-full max-w-[380px]">
        <div className="mb-6 flex items-center gap-2 text-[15px] font-semibold">
          <span className="flex size-7 items-center justify-center rounded-md bg-accent text-sm font-bold text-accent-ink">
            {name[0]}
          </span>
          {name}
        </div>
        <div className="rounded-xl bg-raised p-7 shadow-pop">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {subtitle && <p className="mt-1.5 text-sm text-muted">{subtitle}</p>}
          <div className="mt-6">{children}</div>
        </div>
      </div>
    </div>
  );
}

function Field({ label, ...props }: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[13px] font-medium text-muted">{label}</span>
      <TextInput {...props} />
    </label>
  );
}

/** Runs a form submission, shows its error, and blocks double submits. */
function useSubmit(action: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Une erreur est survenue."));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, onSubmit };
}

function Submit({ busy, children }: { busy: boolean; children: ReactNode }) {
  return (
    <Button type="submit" variant="primary" disabled={busy} className="mt-2 h-9 w-full">
      {busy ? <Spinner className="border-white/40 border-t-white" /> : children}
    </Button>
  );
}

function FormError({ message }: { message: string | null }) {
  return message ? (
    <p role="alert" className="rounded-md bg-danger/10 px-3 py-2 text-[13px] text-danger">
      {message}
    </p>
  ) : null;
}

/** Very first visit: creates the owner account and the workspace in one go. */
export function FirstRun() {
  const [form, setForm] = useState({ name: "", email: "", password: "", workspaceName: "" });
  const update = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [key]: event.target.value });
  const { busy, error, onSubmit } = useSubmit(async () => {
    await api("POST", "/api/auth/sign-up/email", { name: form.name, email: form.email, password: form.password });
    await api("POST", "/api/setup", { workspaceName: form.workspaceName });
    await boot();
  });
  const googleError = useGoogleError();
  return (
    <Frame title={t("Bienvenue")} subtitle={t("Créez le premier compte : il sera propriétaire de cet espace de travail.")}>
      {googleError && (
        <div className="mb-3.5">
          <FormError message={googleError} />
        </div>
      )}
      <form onSubmit={onSubmit} className="space-y-3.5">
        <Field label={t("Nom de l'espace de travail")} value={form.workspaceName} onChange={update("workspaceName")} placeholder={t("Mon entreprise")} required autoFocus />
        <Field label={t("Votre nom")} value={form.name} onChange={update("name")} autoComplete="name" required />
        <Field label={t("Adresse e-mail")} type="email" value={form.email} onChange={update("email")} autoComplete="email" required />
        <Field label={t("Mot de passe")} type="password" value={form.password} onChange={update("password")} autoComplete="new-password" minLength={8} required />
        <FormError message={error} />
        <Submit busy={busy}>{t("Créer l'espace de travail")}</Submit>
      </form>
      <GoogleButton back="/" label={t("Créer le compte avec Google")} />
    </Frame>
  );
}

/** Signed in, but the instance has no workspace yet (setup was interrupted). */
export function Setup() {
  const [workspaceName, setWorkspaceName] = useState("");
  const { busy, error, onSubmit } = useSubmit(async () => {
    await api("POST", "/api/setup", { workspaceName });
    await boot();
  });
  return (
    <Frame title={t("Nommez votre espace")} subtitle={t("Il ne manque plus que le nom de l'espace de travail.")}>
      <form onSubmit={onSubmit} className="space-y-3.5">
        <Field label={t("Nom de l'espace de travail")} value={workspaceName} onChange={(event) => setWorkspaceName(event.target.value)} required autoFocus />
        <FormError message={error} />
        <Submit busy={busy}>{t("Continuer")}</Submit>
      </form>
    </Frame>
  );
}

/** `onSecondStep` hears when a code is asked after the password, and when the person starts over. */
function SignInForm({
  after,
  submitLabel = t("Se connecter"),
  onSecondStep,
}: {
  after: () => Promise<void>;
  submitLabel?: string;
  onSecondStep?(asked: boolean): void;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [secondStep, setSecondStep] = useState(false);
  const ask = (asked: boolean) => {
    setSecondStep(asked);
    onSecondStep?.(asked);
  };
  const { busy, error, onSubmit } = useSubmit(async () => {
    const result = await api<{ twoFactorRedirect?: boolean }>("POST", "/api/auth/sign-in/email", { email, password });
    if (result?.twoFactorRedirect) {
      setPassword("");
      ask(true);
      return;
    }
    await after();
  });
  if (secondStep) return <SecondStep after={after} onRestart={() => ask(false)} />;
  return (
    <form onSubmit={onSubmit} className="space-y-3.5">
      <Field label={t("Adresse e-mail")} type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required autoFocus />
      <Field label={t("Mot de passe")} type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required />
      <FormError message={error} />
      <Submit busy={busy}>{submitLabel}</Submit>
    </form>
  );
}

/**
 * After the password of an account protected by an authenticator app: the code it shows, or one of
 * the backup codes. The password step is gone by then: a code alone opens nothing elsewhere.
 */
function SecondStep({ after, onRestart }: { after: () => Promise<void>; onRestart(): void }) {
  const [backup, setBackup] = useState(false);
  const [code, setCode] = useState("");
  const [trustDevice, setTrustDevice] = useState(false);
  const { busy, error, onSubmit } = useSubmit(async () => {
    const value = backup ? code.trim() : code.replace(/\s/g, "");
    await api("POST", backup ? "/api/auth/two-factor/verify-backup-code" : "/api/auth/two-factor/verify-totp", { code: value, trustDevice });
    await after();
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3.5">
      <p className="text-sm text-muted">
        {backup
          ? t("Saisissez l'un des codes de secours reçus en activant la double authentification. Chacun ne sert qu'une fois.")
          : t("Saisissez le code à 6 chiffres affiché par votre application d'authentification.")}
      </p>
      {backup ? (
        <Field key="backup" label={t("Code de secours")} value={code} onChange={(event) => setCode(event.target.value)} autoComplete="one-time-code" spellCheck={false} required autoFocus />
      ) : (
        <Field
          key="totp"
          label={t("Code de vérification")}
          value={code}
          onChange={(event) => setCode(event.target.value)}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]{6,7}"
          maxLength={7}
          required
          autoFocus
        />
      )}
      <label className="flex items-center gap-2 text-[13px] text-muted">
        <input type="checkbox" checked={trustDevice} onChange={(event) => setTrustDevice(event.target.checked)} className="size-3.5 accent-accent" />
        {t("Ne plus demander de code sur cet appareil pendant 30 jours")}
      </label>
      <FormError message={error} />
      <Submit busy={busy}>{t("Vérifier")}</Submit>
      <div className="flex justify-between gap-3 text-[13px]">
        <button
          type="button"
          className="text-muted hover:text-ink"
          onClick={() => {
            setBackup(!backup);
            setCode("");
          }}
        >
          {backup ? t("Utiliser l'application") : t("Utiliser un code de secours")}
        </button>
        <button type="button" className="text-muted hover:text-ink" onClick={onRestart}>
          {t("Recommencer")}
        </button>
      </div>
    </form>
  );
}

/** Signing in with Google, when the instance offers it: under the form, apart from it. */
function GoogleButton({ back, invite, label = t("Continuer avec Google") }: { back: string; invite?: string; label?: string }) {
  const google = useStore((state) => state.instance.google);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!google) return null;
  return (
    <div className="mt-4 space-y-3">
      <div className="flex items-center gap-3 text-xs text-faint">
        <span className="h-px flex-1 bg-line" />
        {t("ou")}
        <span className="h-px flex-1 bg-line" />
      </div>
      <Button
        variant="outline"
        className="h-9 w-full"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError(null);
          // On success the page goes to Google: nothing to reset.
          continueWithGoogle(back, invite).catch((cause: unknown) => {
            setBusy(false);
            setError(cause instanceof Error ? cause.message : t("Une erreur est survenue."));
          });
        }}
      >
        {busy ? <Spinner /> : <GoogleMark className="size-4" />}
        {label}
      </Button>
      <FormError message={error} />
    </div>
  );
}

/** What went wrong on the way back from Google, read once from the address. */
function useGoogleError(): string | null {
  const [error] = useState(takeGoogleError);
  return error;
}

function TextLink({ onClick, children }: { onClick(): void; children: ReactNode }) {
  return (
    <button type="button" className="mt-4 w-full text-center text-[13px] text-muted hover:text-ink" onClick={onClick}>
      {children}
    </button>
  );
}

export function Login() {
  const [forgot, setForgot] = useState(false);
  const [secondStep, setSecondStep] = useState(false);
  const googleError = useGoogleError();
  if (forgot) return <ForgotPassword onBack={() => setForgot(false)} />;
  return (
    <Frame
      title={secondStep ? t("Vérification en deux étapes") : t("Connexion")}
      subtitle={secondStep ? undefined : t("Pour créer un compte, demandez un lien d'invitation à un administrateur.")}
    >
      {googleError && !secondStep && (
        <div className="mb-3.5">
          <FormError message={googleError} />
        </div>
      )}
      <SignInForm after={boot} onSecondStep={setSecondStep} />
      {!secondStep && (
        <>
          <GoogleButton back={`${window.location.pathname}${window.location.search}`} />
          <TextLink onClick={() => setForgot(true)}>{t("Mot de passe oublié ?")}</TextLink>
        </>
      )}
    </Frame>
  );
}

/**
 * Asks for a link to choose a new password, sent by mail. The answer is the same whether an account has
 * the address or not: nobody learns from it who has one. Without mails, the operator gives the link.
 */
function ForgotPassword({ onBack }: { onBack(): void }) {
  const mail = useStore((state) => state.instance.mail);
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const { busy, error, onSubmit } = useSubmit(async () => {
    await api("POST", "/api/auth/request-password-reset", { email });
    setSent(true);
  });
  const back = <TextLink onClick={onBack}>{t("Retour à la connexion")}</TextLink>;
  if (!mail) {
    return (
      <Frame title={t("Mot de passe oublié")} subtitle={t("Ce serveur n'envoie pas d'e-mails. Demandez à la personne qui l'administre un lien pour choisir un nouveau mot de passe : elle l'obtient avec la commande « udon reset-password ».")}>
        {back}
      </Frame>
    );
  }
  if (sent) {
    return (
      <Frame title={t("Vérifiez vos e-mails")} subtitle={t("Si un compte existe avec l'adresse {email}, il vient de recevoir un lien pour choisir un nouveau mot de passe, valable une heure.", { email })}>
        {back}
      </Frame>
    );
  }
  return (
    <Frame title={t("Mot de passe oublié")} subtitle={t("Indiquez l'adresse de votre compte : vous recevrez un lien pour choisir un nouveau mot de passe.")}>
      <form onSubmit={onSubmit} className="space-y-3.5">
        <Field label={t("Adresse e-mail")} type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required autoFocus />
        <FormError message={error} />
        <Submit busy={busy}>{t("Recevoir un lien")}</Submit>
      </form>
      {back}
    </Frame>
  );
}

/** Landing page of a link to reset a password: a new one, twice. Every session of the account is closed then. */
export function ResetPasswordScreen() {
  const { token } = useParams({ strict: false }) as { token: string };
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [done, setDone] = useState(false);
  const { busy, error, onSubmit } = useSubmit(async () => {
    if (password !== confirmation) throw new Error(t("Les deux mots de passe ne sont pas identiques."));
    await api("POST", "/api/auth/reset-password", { newPassword: password, token });
    setDone(true);
  });
  const signIn = async () => {
    await boot();
    await navigate({ to: "/" });
  };
  if (done) {
    return (
      <Frame title={t("Mot de passe changé")} subtitle={t("Connectez-vous avec votre nouveau mot de passe. Les sessions ouvertes avec l'ancien ont été fermées.")}>
        <Button variant="primary" className="h-9 w-full" onClick={() => void signIn()}>
          {t("Se connecter")}
        </Button>
      </Frame>
    );
  }
  return (
    <Frame title={t("Nouveau mot de passe")} subtitle={t("Choisissez le mot de passe de votre compte : 8 caractères au moins.")}>
      <form onSubmit={onSubmit} className="space-y-3.5">
        <Field label={t("Nouveau mot de passe")} type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" minLength={8} required autoFocus />
        <Field label={t("Confirmez le mot de passe")} type="password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="new-password" minLength={8} required />
        <FormError message={error} />
        <Submit busy={busy}>{t("Changer le mot de passe")}</Submit>
      </form>
    </Frame>
  );
}

export function NoWorkspace() {
  const user = useStore((state) => state.user);
  return (
    <Frame title={t("Aucun espace de travail")} subtitle={t("Le compte {email} n'appartient à aucun espace. Ouvrez le lien d'invitation qu'un administrateur vous a envoyé.", { email: user?.email ?? "" })}>
      <Button variant="outline" className="w-full" onClick={() => void signOut()}>
        {t("Se déconnecter")}
      </Button>
    </Frame>
  );
}

export function BootError() {
  return (
    <Frame title={t("Serveur injoignable")} subtitle={t("Impossible de joindre le serveur. Vérifiez qu'il est démarré, puis réessayez.")}>
      <Button variant="primary" className="w-full" onClick={() => window.location.reload()}>
        {t("Réessayer")}
      </Button>
    </Frame>
  );
}

interface InviteInfo {
  workspaceName: string;
  role: Role;
  pageId: string | null;
  pageTitle: string | null;
}

/** Landing page of an invitation link: join with the current account, a new one, or an existing one. */
export function InviteScreen() {
  const { token } = useParams({ strict: false }) as { token: string };
  const navigate = useNavigate();
  const user = useStore((state) => state.user);
  const bootStatus = useStore((state) => state.boot);
  const [invite, setInvite] = useState<InviteInfo | "invalid" | null>(null);
  const [mode, setMode] = useState<"signup" | "signin">("signup");
  const [secondStep, setSecondStep] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", password: "" });

  useEffect(() => {
    api<InviteInfo>("GET", `/api/invites/${encodeURIComponent(token)}`)
      .then(setInvite)
      .catch(() => setInvite("invalid"));
  }, [token]);

  const join = async () => {
    const { workspaceId, pageId } = await api<{ workspaceId: string; pageId: string | null }>("POST", `/api/invites/${encodeURIComponent(token)}/accept`, {});
    // Someone already in another workspace lands in the one they were invited to, where this screen sends them.
    await openWorkspace(workspaceId, { stay: true });
    // An invitation to a page lands on that page.
    if (pageId) await navigate({ to: "/p/$pageId", params: { pageId } });
    else await navigate({ to: "/" });
  };
  // Once the account exists the person is signed in: if joining failed, sending the form again only retries joining.
  const signedUp = useRef(false);
  const signUp = useSubmit(async () => {
    if (!signedUp.current) {
      await api("POST", "/api/auth/sign-up/email", form, { "x-invite-token": token });
      signedUp.current = true;
    }
    await join();
  });
  const accept = useSubmit(join);
  const googleError = useGoogleError();

  if (invite === null || bootStatus === "loading") return <FullPageSpinner />;
  if (invite === "invalid") {
    return (
      <Frame title={t("Invitation invalide")} subtitle={t("Ce lien a expiré ou n'existe pas. Demandez-en un nouveau à un administrateur.")}>
        <Button variant="outline" className="w-full" onClick={() => void navigate({ to: "/" })}>
          {t("Retour à l'accueil")}
        </Button>
      </Frame>
    );
  }

  const title = t("Rejoindre {workspace}", { workspace: invite.workspaceName });
  const pageName = invite.pageTitle || t("Sans titre");
  const purpose =
    invite.role === "guest"
      ? t("Vous avez été invité à consulter la page « {page} ».", { page: pageName })
      : invite.pageId
        ? t("Vous avez été invité à collaborer dans cet espace de travail, à commencer par la page « {page} ».", { page: pageName })
        : t("Vous avez été invité à collaborer dans cet espace de travail.");
  if (user) {
    return (
      <Frame title={title} subtitle={`${purpose} ${t("Vous êtes connecté en tant que {email}.", { email: user.email })}`}>
        <form onSubmit={accept.onSubmit} className="space-y-3.5">
          <FormError message={accept.error} />
          <Submit busy={accept.busy}>{invite.role === "guest" ? t("Ouvrir la page") : t("Rejoindre l'espace de travail")}</Submit>
        </form>
      </Frame>
    );
  }

  const update = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [key]: event.target.value });
  return (
    <Frame title={title} subtitle={purpose}>
      {googleError && (
        <div className="mb-3.5">
          <FormError message={googleError} />
        </div>
      )}
      {mode === "signup" ? (
        <form onSubmit={signUp.onSubmit} className="space-y-3.5">
          <Field label={t("Votre nom")} value={form.name} onChange={update("name")} autoComplete="name" required autoFocus />
          <Field label={t("Adresse e-mail")} type="email" value={form.email} onChange={update("email")} autoComplete="email" required />
          <Field label={t("Mot de passe")} type="password" value={form.password} onChange={update("password")} autoComplete="new-password" minLength={8} required />
          <FormError message={signUp.error} />
          <Submit busy={signUp.busy}>{t("Créer mon compte et rejoindre")}</Submit>
        </form>
      ) : (
        <SignInForm after={join} submitLabel={t("Se connecter et rejoindre")} onSecondStep={setSecondStep} />
      )}
      {!secondStep && (
        <>
          <GoogleButton back={`/invite/${encodeURIComponent(token)}`} invite={token} />
          <button
            type="button"
            className="mt-4 w-full text-center text-[13px] text-muted hover:text-ink"
            onClick={() => setMode(mode === "signup" ? "signin" : "signup")}
          >
            {mode === "signup" ? t("J'ai déjà un compte") : t("Créer un nouveau compte")}
          </button>
        </>
      )}
    </Frame>
  );
}

export function FullPageSpinner() {
  return (
    <div className="flex h-full items-center justify-center">
      <Spinner />
    </div>
  );
}
