import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
  };
}
