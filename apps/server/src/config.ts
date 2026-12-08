import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSender, type Sender } from "./mail/message";
import { parseSmtpUrl, type SmtpSettings } from "./mail/smtp";
import type { S3Settings } from "./storage";

const here = path.dirname(fileURLToPath(import.meta.url));

function firstExisting(candidates: string[]): string | null {
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

export interface Config {
  port: number;
  dataDir: string;
  databaseUrl: string | null;
  appUrl: string | null;
  secret: string;
  migrationsDir: string;
  webDist: string | null;
  /** Whether a reverse proxy in front of the server reports the address of the client. */
  trustProxy: boolean;
  /** An S3-compatible bucket for uploaded files, or null to keep them in `DATA_DIR/files`. */
  s3: S3Settings | null;
  /** Whether webhooks may call addresses of private networks (a receiver next to the server). */
  webhookPrivateNetworks: boolean;
  /** How mails leave, or null when none is sent: links are then copied by hand. */
  mail: MailSettings | null;
  /** The OAuth client that lets people sign in with their Google account, or null. */
  google: GoogleSettings | null;
}

export interface GoogleSettings {
  clientId: string;
  clientSecret: string;
}

/**
 * The OAuth client described by `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Google sends people
 * back to an address registered in advance: it is built from `APP_URL`, never from a request.
 */
function googleSettings(env: NodeJS.ProcessEnv, appUrl: string | null): GoogleSettings | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId && !clientSecret) return null;
  if (!clientId || !clientSecret) throw new Error("GOOGLE_CLIENT_ID et GOOGLE_CLIENT_SECRET vont ensemble : définissez les deux.");
  if (!appUrl) throw new Error("GOOGLE_CLIENT_ID est défini : APP_URL est nécessaire aussi, pour l'adresse de retour de Google.");
  return { clientId, clientSecret };
}

export interface MailSettings {
  /** The server mails go through, or `log` to write them to the console instead (development). */
  transport: SmtpSettings | "log";
  from: Sender;
}

/**
 * The mail server described by `SMTP_URL` and `SMTP_FROM`. Links in mails need the public address of
 * the instance: it is never taken from a request, whose Host header anyone may write.
 */
function mailSettings(env: NodeJS.ProcessEnv, appUrl: string | null): MailSettings | null {
  const url = env.SMTP_URL?.trim();
  if (!url) return null;
  if (!appUrl) throw new Error("SMTP_URL est défini : APP_URL est nécessaire aussi, pour écrire les liens des e-mails.");
  const from = env.SMTP_FROM?.trim();
  if (url === "log") return { transport: "log", from: parseSender(from || `Udon <udon@${new URL(appUrl).hostname || "localhost"}>`) };
  if (!from) throw new Error("SMTP_URL est défini : SMTP_FROM est nécessaire aussi (exemple : Udon <udon@monentreprise.fr>).");
  return { transport: parseSmtpUrl(url), from: parseSender(from) };
}

/** The bucket described by the `S3_*` variables, when `S3_BUCKET` is set. */
function s3Settings(env: NodeJS.ProcessEnv): S3Settings | null {
  const bucket = env.S3_BUCKET?.trim();
  if (!bucket) return null;
  const accessKeyId = env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY?.trim();
  if (!accessKeyId || !secretAccessKey) throw new Error("S3_BUCKET is set: S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are needed too.");
  const endpoint = env.S3_ENDPOINT?.trim().replace(/\/$/, "") || null;
  return {
    bucket,
    region: env.S3_REGION?.trim() || "us-east-1",
    accessKeyId,
    secretAccessKey,
    endpoint,
    // Services other than AWS mostly expect the bucket in the path.
    pathStyle: env.S3_FORCE_PATH_STYLE ? /^(1|true|yes)$/i.test(env.S3_FORCE_PATH_STYLE) : endpoint !== null,
    prefix: env.S3_PREFIX ?? "files",
  };
}

/**
 * Every setting is optional. With no environment at all, the server stores everything
 * under `./data`, including an embedded database and a generated session secret.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = path.resolve(env.DATA_DIR ?? "data");
  mkdirSync(dataDir, { recursive: true });

  let secret = env.APP_SECRET ?? "";
  if (!secret) {
    const secretFile = path.join(dataDir, "secret");
    if (existsSync(secretFile)) {
      secret = readFileSync(secretFile, "utf8").trim();
    } else {
      secret = randomBytes(32).toString("hex");
      writeFileSync(secretFile, secret, { mode: 0o600 });
    }
  }

  const migrationsDir = firstExisting([
    env.MIGRATIONS_DIR ?? "",
    path.resolve(here, "../drizzle"),
    path.resolve(here, "drizzle"),
  ].filter(Boolean));
  if (!migrationsDir) throw new Error("Migrations folder not found");

  const appUrl = env.APP_URL?.replace(/\/$/, "") || null;
  return {
    // `--port` wins over PORT so that, in development, the API never takes the port a tool reserved for the front end.
    port: Number(argument("--port") ?? env.PORT ?? 3000),
    dataDir,
    databaseUrl: env.DATABASE_URL || null,
    appUrl,
    secret,
    migrationsDir,
    webDist: firstExisting([env.WEB_DIST ?? "", path.resolve(here, "../../web/dist"), path.resolve(here, "public")].filter(Boolean)),
    trustProxy: /^(1|true|yes)$/i.test(env.TRUST_PROXY ?? ""),
    s3: s3Settings(env),
    webhookPrivateNetworks: /^(1|true|yes)$/i.test(env.WEBHOOK_PRIVATE_NETWORKS ?? ""),
    mail: mailSettings(env, appUrl),
    google: googleSettings(env, appUrl),
  };
}
