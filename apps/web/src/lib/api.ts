import { t, translateRemote } from "../i18n";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Thrown when the server could not be reached at all. */
export class NetworkError extends Error {
  constructor() {
    super(t("Serveur injoignable."));
    this.name = "NetworkError";
  }
}

const authMessages: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: t("Adresse e-mail ou mot de passe incorrect."),
  USER_ALREADY_EXISTS: t("Un compte existe déjà avec cette adresse e-mail."),
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: t("Un compte existe déjà avec cette adresse e-mail."),
  PASSWORD_TOO_SHORT: t("Le mot de passe doit contenir au moins 8 caractères."),
  INVALID_EMAIL: t("Cette adresse e-mail n'est pas valide."),
  INVALID_TOKEN: t("Ce lien a expiré ou a déjà servi. Demandez-en un nouveau."),
  PASSWORD_TOO_LONG: t("Ce mot de passe est trop long."),
  INVALID_PASSWORD: t("Mot de passe incorrect."),
  INVITE_REQUIRED: t("Une invitation valide est nécessaire pour créer un compte."),
  INVALID_CODE: t("Code incorrect. Vérifiez l'heure de votre téléphone si cela se répète."),
  INVALID_BACKUP_CODE: t("Code de secours incorrect ou déjà utilisé."),
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: t("Trop d'essais. Reconnectez-vous avec votre mot de passe."),
  ACCOUNT_TEMPORARILY_LOCKED: t("Trop de codes incorrects : réessayez dans un quart d'heure."),
  INVALID_TWO_FACTOR_COOKIE: t("Le délai pour saisir le code est dépassé. Reconnectez-vous."),
  SESSION_EXPIRED: t("Pour cette opération, reconnectez-vous d'abord : votre session a plus d'un jour."),
  FAILED_TO_UNLINK_LAST_ACCOUNT: t("C'est votre seul moyen de connexion : choisissez d'abord un mot de passe."),
  PASSWORD_ALREADY_SET: t("Ce compte a déjà un mot de passe."),
};

export async function api<T>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      signal,
      credentials: "same-origin",
      headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new NetworkError();
  }
  const text = await response.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // A proxy answered with something that is not ours.
  }
  if (!response.ok) {
    const payload = (data ?? {}) as { error?: string; message?: string; code?: string };
    const message =
      (payload.code && authMessages[payload.code]) ||
      (payload.error && translateRemote(payload.error)) ||
      // The sign-in limits answer in English, without a code.
      (response.status === 429 ? t("Trop de tentatives. Réessayez dans une minute.") : null) ||
      payload.message ||
      t("Erreur {status}", { status: response.status });
    throw new ApiError(response.status, message, payload.code);
  }
  return data as T;
}

export function wsUrl(path: string): string {
  const { protocol, host } = window.location;
  return `${protocol === "https:" ? "wss:" : "ws:"}//${host}${path}`;
}
