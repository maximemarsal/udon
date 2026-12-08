import path from "node:path";
import type { Assume } from "drizzle-orm";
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
  migrationsDir: string;
}

export async function openDatabase(options: DatabaseOptions): Promise<Database> {
  if (options.databaseUrl) {
    const { default: pg } = await import("pg");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    const pool = new pg.Pool({ connectionString: options.databaseUrl, max: 10 });
    const db = drizzle(pool, { schema });
    await migrate(db, { migrationsFolder: options.migrationsDir });
    return { db: db as unknown as Db, kind: "postgres", close: () => pool.end() };
  }

  const { PGlite } = await import("@electric-sql/pglite");
  // Search indexes text by trigrams (see the migration `search_folding`).
  const { pg_trgm } = await import("@electric-sql/pglite/contrib/pg_trgm");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  const extensions = { pg_trgm };
  const client = options.dataDir ? new PGlite(path.join(options.dataDir, "pg"), { extensions }) : new PGlite({ extensions });
  await client.waitReady;
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: options.migrationsDir });
  return { db: db as unknown as Db, kind: "embedded", close: () => client.close() };
}
