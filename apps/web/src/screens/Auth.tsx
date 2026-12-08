import type { Role } from "@app/shared";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { t } from "../i18n";
import { api } from "../lib/api";
import { boot, signOut, useStore } from "../lib/store";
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
  return (
    <Frame title={t("Bienvenue")} subtitle={t("Créez le premier compte : il sera propriétaire de cet espace de travail.")}>
      <form onSubmit={onSubmit} className="space-y-3.5">
        <Field label={t("Nom de l'espace de travail")} value={form.workspaceName} onChange={update("workspaceName")} placeholder={t("Mon entreprise")} required autoFocus />
        <Field label={t("Votre nom")} value={form.name} onChange={update("name")} autoComplete="name" required />
        <Field label={t("Adresse e-mail")} type="email" value={form.email} onChange={update("email")} autoComplete="email" required />
        <Field label={t("Mot de passe")} type="password" value={form.password} onChange={update("password")} autoComplete="new-password" minLength={8} required />
        <FormError message={error} />
        <Submit busy={busy}>{t("Créer l'espace de travail")}</Submit>
      </form>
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

function SignInForm({ after, submitLabel = t("Se connecter") }: { after: () => Promise<void>; submitLabel?: string }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { busy, error, onSubmit } = useSubmit(async () => {
    await api("POST", "/api/auth/sign-in/email", { email, password });
    await after();
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3.5">
      <Field label={t("Adresse e-mail")} type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required autoFocus />
      <Field label={t("Mot de passe")} type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required />
      <FormError message={error} />
      <Submit busy={busy}>{submitLabel}</Submit>
    </form>
  );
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
  if (forgot) return <ForgotPassword onBack={() => setForgot(false)} />;
  return (
    <Frame title={t("Connexion")} subtitle={t("Pour créer un compte, demandez un lien d'invitation à un administrateur.")}>
      <SignInForm after={boot} />
      <TextLink onClick={() => setForgot(true)}>{t("Mot de passe oublié ?")}</TextLink>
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
  const [form, setForm] = useState({ name: "", email: "", password: "" });

  useEffect(() => {
    api<InviteInfo>("GET", `/api/invites/${encodeURIComponent(token)}`)
      .then(setInvite)
      .catch(() => setInvite("invalid"));
  }, [token]);

  const join = async () => {
    const { pageId } = await api<{ pageId: string | null }>("POST", `/api/invites/${encodeURIComponent(token)}/accept`, {});
    await boot();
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
      {mode === "signup" ? (
        <form onSubmit={signUp.onSubmit} className="space-y-3.5">
          <Field label={t("Votre nom")} value={form.name} onChange={update("name")} autoComplete="name" required autoFocus />
          <Field label={t("Adresse e-mail")} type="email" value={form.email} onChange={update("email")} autoComplete="email" required />
          <Field label={t("Mot de passe")} type="password" value={form.password} onChange={update("password")} autoComplete="new-password" minLength={8} required />
          <FormError message={signUp.error} />
          <Submit busy={signUp.busy}>{t("Créer mon compte et rejoindre")}</Submit>
        </form>
      ) : (
        <SignInForm after={join} submitLabel={t("Se connecter et rejoindre")} />
      )}
      <button
        type="button"
        className="mt-4 w-full text-center text-[13px] text-muted hover:text-ink"
        onClick={() => setMode(mode === "signup" ? "signin" : "signup")}
      >
        {mode === "signup" ? t("J'ai déjà un compte") : t("Créer un nouveau compte")}
      </button>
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
