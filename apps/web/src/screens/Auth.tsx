import { useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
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
      setError(cause instanceof Error ? cause.message : "Une erreur est survenue.");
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
    <Frame title="Bienvenue" subtitle="Créez le premier compte : il sera propriétaire de cet espace de travail.">
      <form onSubmit={onSubmit} className="space-y-3.5">
        <Field label="Nom de l'espace de travail" value={form.workspaceName} onChange={update("workspaceName")} placeholder="Mon entreprise" required autoFocus />
        <Field label="Votre nom" value={form.name} onChange={update("name")} autoComplete="name" required />
        <Field label="Adresse e-mail" type="email" value={form.email} onChange={update("email")} autoComplete="email" required />
        <Field label="Mot de passe" type="password" value={form.password} onChange={update("password")} autoComplete="new-password" minLength={8} required />
        <FormError message={error} />
        <Submit busy={busy}>Créer l'espace de travail</Submit>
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
    <Frame title="Nommez votre espace" subtitle="Il ne manque plus que le nom de l'espace de travail.">
      <form onSubmit={onSubmit} className="space-y-3.5">
        <Field label="Nom de l'espace de travail" value={workspaceName} onChange={(event) => setWorkspaceName(event.target.value)} required autoFocus />
        <FormError message={error} />
        <Submit busy={busy}>Continuer</Submit>
      </form>
    </Frame>
  );
}

function SignInForm({ after, submitLabel = "Se connecter" }: { after: () => Promise<void>; submitLabel?: string }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { busy, error, onSubmit } = useSubmit(async () => {
    await api("POST", "/api/auth/sign-in/email", { email, password });
    await after();
  });
  return (
    <form onSubmit={onSubmit} className="space-y-3.5">
      <Field label="Adresse e-mail" type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required autoFocus />
      <Field label="Mot de passe" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required />
      <FormError message={error} />
      <Submit busy={busy}>{submitLabel}</Submit>
    </form>
  );
}

export function Login() {
  return (
    <Frame title="Connexion" subtitle="Pour créer un compte, demandez un lien d'invitation à un administrateur.">
      <SignInForm after={boot} />
    </Frame>
  );
}

export function NoWorkspace() {
  const user = useStore((state) => state.user);
  return (
    <Frame title="Aucun espace de travail" subtitle={`Le compte ${user?.email ?? ""} n'appartient à aucun espace. Ouvrez le lien d'invitation qu'un administrateur vous a envoyé.`}>
      <Button variant="outline" className="w-full" onClick={() => void signOut()}>
        Se déconnecter
      </Button>
    </Frame>
  );
}

export function BootError() {
  return (
    <Frame title="Serveur injoignable" subtitle="Impossible de joindre le serveur. Vérifiez qu'il est démarré, puis réessayez.">
      <Button variant="primary" className="w-full" onClick={() => window.location.reload()}>
        Réessayer
      </Button>
    </Frame>
  );
}

/** Landing page of an invitation link: join with the current account, a new one, or an existing one. */
export function InviteScreen() {
  const { token } = useParams({ strict: false }) as { token: string };
  const navigate = useNavigate();
  const user = useStore((state) => state.user);
  const bootStatus = useStore((state) => state.boot);
  const [invite, setInvite] = useState<{ workspaceName: string } | "invalid" | null>(null);
  const [mode, setMode] = useState<"signup" | "signin">("signup");
  const [form, setForm] = useState({ name: "", email: "", password: "" });

  useEffect(() => {
    api<{ workspaceName: string }>("GET", `/api/invites/${encodeURIComponent(token)}`)
      .then(setInvite)
      .catch(() => setInvite("invalid"));
  }, [token]);

  const join = async () => {
    await api("POST", `/api/invites/${encodeURIComponent(token)}/accept`, {});
    await boot();
    await navigate({ to: "/" });
  };
  const signUp = useSubmit(async () => {
    await api("POST", "/api/auth/sign-up/email", form, { "x-invite-token": token });
    await join();
  });
  const accept = useSubmit(join);

  if (invite === null || bootStatus === "loading") return <FullPageSpinner />;
  if (invite === "invalid") {
    return (
      <Frame title="Invitation invalide" subtitle="Ce lien a expiré ou n'existe pas. Demandez-en un nouveau à un administrateur.">
        <Button variant="outline" className="w-full" onClick={() => void navigate({ to: "/" })}>
          Retour à l'accueil
        </Button>
      </Frame>
    );
  }

  const title = `Rejoindre ${invite.workspaceName}`;
  if (user) {
    return (
      <Frame title={title} subtitle={`Vous êtes connecté en tant que ${user.email}.`}>
        <form onSubmit={accept.onSubmit} className="space-y-3.5">
          <FormError message={accept.error} />
          <Submit busy={accept.busy}>Rejoindre l'espace de travail</Submit>
        </form>
      </Frame>
    );
  }

  const update = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [key]: event.target.value });
  return (
    <Frame title={title} subtitle="Vous avez été invité à collaborer dans cet espace de travail.">
      {mode === "signup" ? (
        <form onSubmit={signUp.onSubmit} className="space-y-3.5">
          <Field label="Votre nom" value={form.name} onChange={update("name")} autoComplete="name" required autoFocus />
          <Field label="Adresse e-mail" type="email" value={form.email} onChange={update("email")} autoComplete="email" required />
          <Field label="Mot de passe" type="password" value={form.password} onChange={update("password")} autoComplete="new-password" minLength={8} required />
          <FormError message={signUp.error} />
          <Submit busy={signUp.busy}>Créer mon compte et rejoindre</Submit>
        </form>
      ) : (
        <SignInForm after={join} submitLabel="Se connecter et rejoindre" />
      )}
      <button
        type="button"
        className="mt-4 w-full text-center text-[13px] text-muted hover:text-ink"
        onClick={() => setMode(mode === "signup" ? "signin" : "signup")}
      >
        {mode === "signup" ? "J'ai déjà un compte" : "Créer un nouveau compte"}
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
