import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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

  return {
    // `--port` wins over PORT so that, in development, the API never takes the port a tool reserved for the front end.
    port: Number(argument("--port") ?? env.PORT ?? 3000),
    dataDir,
    databaseUrl: env.DATABASE_URL || null,
    appUrl: env.APP_URL?.replace(/\/$/, "") || null,
    secret,
    migrationsDir,
    webDist: firstExisting([env.WEB_DIST ?? "", path.resolve(here, "../../web/dist"), path.resolve(here, "public")].filter(Boolean)),
    trustProxy: /^(1|true|yes)$/i.test(env.TRUST_PROXY ?? ""),
    s3: s3Settings(env),
    webhookPrivateNetworks: /^(1|true|yes)$/i.test(env.WEBHOOK_PRIVATE_NETWORKS ?? ""),
  };
}
