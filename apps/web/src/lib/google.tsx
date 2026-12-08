import { t } from "../i18n";
import { api } from "./api";

/**
 * Leaves for Google to sign in, and comes back to `back` (a path of this instance). An invitation
 * goes along in a cookie: an account created on the way back needs one, as with a password.
 */
export async function continueWithGoogle(back: string, invite?: string): Promise<void> {
  if (invite) await api("POST", `/api/invites/${encodeURIComponent(invite)}/google`, {});
  const url = `${window.location.origin}${back}`;
  const { url: google } = await api<{ url: string }>("POST", "/api/auth/sign-in/social", {
    provider: "google",
    callbackURL: url,
    newUserCallbackURL: url,
    errorCallbackURL: url,
  });
  window.location.assign(google);
}

/** Leaves for Google to join a Google account to the one signed in, and comes back to `back`. */
export async function linkGoogle(back: string): Promise<void> {
  const url = `${window.location.origin}${back}`;
  const { url: google } = await api<{ url: string }>("POST", "/api/auth/link-social", { provider: "google", callbackURL: url, errorCallbackURL: url });
  window.location.assign(google);
}

/**
 * What went wrong on the way back from Google, said in words, from the `error` the authentication
 * library put in the address. It is taken out of the address, so that a reload does not show it again.
 */
export function takeGoogleError(): string | null {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("error");
  if (!code) return null;
  params.delete("error");
  params.delete("error_description");
  const search = params.toString();
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`);
  switch (code) {
    case "access_denied":
      return t("Connexion avec Google annulée.");
    case "INVITE_REQUIRED":
      return t("Aucun compte n'utilise cette adresse Google. Pour en créer un, ouvrez le lien d'invitation qu'un administrateur vous a envoyé.");
    case "account_not_linked":
      return t("Un compte existe déjà avec cette adresse. Connectez-vous avec votre mot de passe, puis liez Google depuis « Mon compte ».");
    case "email_does_not_match":
      return t("Ce compte Google a une autre adresse que la vôtre : choisissez celui de la même adresse.");
    case "account_already_linked_to_different_user":
      return t("Ce compte Google est déjà lié à un autre compte.");
    default:
      return t("La connexion avec Google a échoué ({code}).", { code });
  }
}

/** The "G" of Google, in its colours. */
export function GoogleMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 18 18" aria-hidden="true" className={className}>
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.33-1.58-5.04-3.7H.96v2.33A9 9 0 0 0 9 18z" />
      <path fill="#FBBC05" d="M3.96 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3-2.33z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3 2.33C4.67 5.16 6.66 3.58 9 3.58z" />
    </svg>
  );
}
