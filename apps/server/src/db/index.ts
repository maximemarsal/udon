import path from "node:path";
import { sql, type Assume } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema";

export { schema };

/** What raw queries return with both drivers: node-postgres and PGlite each give their rows as `rows`. */
interface Rows<T> {
  rows: T[];
}
interface QueryResult extends PgQueryResultHKT {
  readonly type: Rows<Assume<this["row"], Record<string, unknown>>>;
}

/** Either a real Postgres or the embedded one: the rest of the server does not need to know. */
export type Db = PgDatabase<QueryResult, typeof schema>;
export type DbTx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface Database {
  db: Db;
  kind: "postgres" | "embedded";
  close(): Promise<void>;
}

export interface DatabaseOptions {
  databaseUrl: string | null;
  /** Folder for the embedded database. `null` keeps it in memory (tests). */
  dataDir: string | null;
  /** The embedded database's folder inside `dataDir`: `pg` but for a restore, which fills a new one aside. */
  embeddedFolder?: string;
  migrationsDir: string;
  /**
   * `false` opens the database as it is, for a restore that first brings it to the level of a backup.
   * By default every migration is applied, after `beforeUpgrade` when the database already holds a
   * schema this version changes.
   */
  migrate?: boolean;
  beforeUpgrade?: (db: Db) => Promise<void>;
}

/** Thrown when the database was last migrated by a more recent version of the application. */
export class NewerDatabaseError extends Error {}

interface Migration {
  sql: string[];
  bps: boolean;
  folderMillis: number;
  hash: string;
}

/** The migrations this version knows, oldest first. Each is named by its date (`folderMillis`). */
export async function knownMigrations(migrationsDir: string): Promise<Migration[]> {
  const { readMigrationFiles } = await import("drizzle-orm/migrator");
  return readMigrationFiles({ migrationsFolder: migrationsDir }) as Migration[];
}

/** Whether a table exists. Checked apart: a query naming a missing table fails before it runs. */
async function tableExists(db: Db, name: string): Promise<boolean> {
  const { rows } = await db.execute<{ found: boolean }>(sql`select to_regclass(${name}) is not null as found`);
  return rows[0]?.found === true;
}

/** The date of the last migration applied to the database, or `null` before the first one. */
export async function appliedMigration(db: Db): Promise<number | null> {
  if (!(await tableExists(db, "drizzle.__drizzle_migrations"))) return null;
  const { rows } = await db.execute<{ at: string | null }>(sql`select max(created_at)::text as at from drizzle.__drizzle_migrations`);
  const at = rows[0]?.at;
  return at === null || at === undefined ? null : Number(at);
}

/**
 * Applies the known migrations not applied yet, up to the one dated `upTo` included, in one
 * transaction: a migration that fails leaves the database as it was.
 */
export async function migrateTo(db: Db, migrationsDir: string, upTo = Number.POSITIVE_INFINITY): Promise<void> {
  const migrations = (await knownMigrations(migrationsDir)).filter((migration) => migration.folderMillis <= upTo);
  // What `migrate()` of both drivers does, with a chosen list: drizzle has no public way to stop at a migration.
  const internals = db as unknown as { dialect: { migrate(list: Migration[], session: unknown, config: object): Promise<void> }; session: unknown };
  await internals.dialect.migrate(migrations, internals.session, {});
}

/** Whether the tables hold anything: an account or a workspace. */
export async function holdsData(db: Db): Promise<boolean> {
  if (!(await tableExists(db, "public.user"))) return false;
  const { rows } = await db.execute<{ found: boolean }>(sql`select exists (select 1 from "user") or exists (select 1 from workspaces) as found`);
  return rows[0]?.found === true;
}

/**
 * Brings the schema up to date. Refuses a database a newer version has migrated: running older code
 * on it could lose what that version stores. Before changing a schema that holds data, `beforeUpgrade`
 * runs (a backup).
 */
async function upgrade(db: Db, options: DatabaseOptions): Promise<void> {
  const known = await knownMigrations(options.migrationsDir);
  const latest = known.at(-1)?.folderMillis ?? 0;
  const applied = await appliedMigration(db);
  if (applied !== null && applied > latest) {
    throw new NewerDatabaseError(
      "Cette base de données a été mise à jour par une version plus récente d'Udon. Installez cette version (ou une plus récente) : l'ancienne pourrait perdre des données.",
    );
  }
  if (applied !== null && applied < latest && options.beforeUpgrade && (await holdsData(db))) await options.beforeUpgrade(db);
  await migrateTo(db, options.migrationsDir);
}

export async function openDatabase(options: DatabaseOptions): Promise<Database> {
  const database = await connect(options);
  if (options.migrate !== false) {
    try {
      await upgrade(database.db, options);
    } catch (error) {
      await database.close();
      throw error;
    }
  }
  return database;
}

async function connect(options: DatabaseOptions): Promise<Database> {
  if (options.databaseUrl) {
    const { default: pg } = await import("pg");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const pool = new pg.Pool({ connectionString: options.databaseUrl, max: 10 });
    const db = drizzle(pool, { schema });
    return { db: db as unknown as Db, kind: "postgres", close: () => pool.end() };
  }

  const { PGlite } = await import("@electric-sql/pglite");
  // Search indexes text by trigrams (see the migration `search_folding`).
  const { pg_trgm } = await import("@electric-sql/pglite/contrib/pg_trgm");
  const { drizzle } = await import("drizzle-orm/pglite");
  const extensions = { pg_trgm };
  const client = options.dataDir ? new PGlite(path.join(options.dataDir, options.embeddedFolder ?? "pg"), { extensions }) : new PGlite({ extensions });
  await client.waitReady;
  const db = drizzle(client, { schema });
  return { db: db as unknown as Db, kind: "embedded", close: () => client.close() };
}
