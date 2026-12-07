import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { createDatabaseOps, newId, positionsAfter, type Op } from "@app/shared";
import { and, eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db";
import * as schema from "../src/db/schema";
import { changes, pages } from "../src/db/schema";
import { Hub } from "../src/hub";
import { publicTokenIs } from "../src/permissions";
import { executeTx } from "../src/store";

/**
 * What large workspaces cost: queries per transaction, and the indexes the hot lookups rely on.
 * The store runs here without HTTP, on a database that counts every query it is sent.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const client = new PGlite();
let queries = 0;
const db = drizzle(client, { schema, logger: { logQuery: () => void queries++ } }) as unknown as Db;
const hub = new Hub();
const userId = "owner";
const workspaceId = newId();

beforeAll(async () => {
  await migrate(drizzle(client), { migrationsFolder: path.resolve(here, "../drizzle") });
  await db.insert(schema.user).values({ id: userId, name: "Owner", email: "owner@example.test" });
  await db.insert(schema.workspaces).values({ id: workspaceId, name: "Atelier" });
  await db.insert(schema.members).values({ workspaceId, userId, role: "owner" });
});

afterAll(async () => {
  await client.close();
});

const tx = (ops: Op[]) => executeTx(db, hub, userId, { workspaceId, txId: newId(), ops });

async function measured<T>(run: () => Promise<T>): Promise<{ result: T; queries: number; ms: number }> {
  const [startQueries, start] = [queries, performance.now()];
  const result = await run();
  return { result, queries: queries - startQueries, ms: Math.round(performance.now() - start) };
}

/** Adds rows straight to the table, as many as needed, without going through transactions. */
async function insertRows(databaseId: string, count: number): Promise<void> {
  await db.execute(sql`
    insert into ${pages} (id, workspace_id, database_id, parent_id, kind, title, position, created_at, created_by, updated_at, updated_by)
    select gen_random_uuid(), ${workspaceId}, ${databaseId}, ${databaseId}, 'page', '', 'a' || lpad(n::text, 6, '0'), now(), ${userId}, now(), ${userId}
    from generate_series(1, ${count}) n`);
}

describe("a transaction over thousands of rows", () => {
  it("is written in batches, not one query per record", async () => {
    const database = createDatabaseOps({ parentId: null, position: "a0", title: "Factures", titlePropertyName: "Nom", viewName: "Table" });
    const amount = newId();
    await tx([...database.ops, { type: "property.create", id: amount, databaseId: database.databaseId, name: "Montant", propertyType: "text", position: "a5" }]);

    const ROWS = 3_000;
    const positions = positionsAfter(null, ROWS);
    const created = await measured(async () => {
      for (let offset = 0; offset < ROWS; offset += 500) {
        await tx(positions.slice(offset, offset + 500).map((position, index): Op => ({
          type: "page.create",
          id: newId(),
          parentId: database.databaseId,
          kind: "page",
          title: `Facture ${offset + index}`,
          position,
          props: { [amount]: String(offset + index) },
        })));
      }
    });

    const converted = await measured(() => tx([{ type: "property.update", id: amount, patch: { propertyType: "number" } }]));
    console.info(`${ROWS} rows: created in ${created.queries} queries (${created.ms} ms), converted in ${converted.queries} queries (${converted.ms} ms)`);

    // Every row converted, journalled once, and announced with the sequence number it was stored with.
    expect(converted.result.changes).toHaveLength(ROWS + 1);
    const seqs = converted.result.changes.map((change) => change.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    const stored = await db.select({ id: pages.id, props: pages.props, seq: pages.seq }).from(pages).where(eq(pages.databaseId, database.databaseId));
    const announced = new Map(converted.result.changes.map((change) => [change.id, change.seq]));
    expect(stored.every((row) => typeof row.props[amount] === "number" && row.seq === announced.get(row.id))).toBe(true);
    const [journal] = await db.select({ count: sql<number>`count(*)::int` }).from(changes).where(eq(changes.txId, converted.result.changes[0]!.txId!));
    expect(journal!.count).toBe(ROWS + 1);

    expect(created.queries).toBeLessThan(6 * 25);
    expect(converted.queries).toBeLessThan(40);
  }, 120_000);

  it("refuses to grow a database past its limit, and to convert one that already is", async () => {
    const database = createDatabaseOps({ parentId: null, position: "a1", title: "Archives", titlePropertyName: "Nom", viewName: "Table" });
    const note = newId();
    await tx([...database.ops, { type: "property.create", id: note, databaseId: database.databaseId, name: "Note", propertyType: "text", position: "a5" }]);
    await insertRows(database.databaseId, 20_000);

    const row: Op = { type: "page.create", id: newId(), parentId: database.databaseId, kind: "page", title: "Une de trop", position: "b0" };
    await expect(tx([row])).rejects.toMatchObject({ status: 413 });

    // Rows added before the limit existed: converting only some of them would be silent damage.
    await insertRows(database.databaseId, 1);
    await expect(tx([{ type: "property.update", id: note, patch: { propertyType: "number" } }])).rejects.toMatchObject({ status: 413 });
  }, 60_000);
});

describe("a change of sharing", () => {
  it("answers its author without waiting for live connections to be checked again", async () => {
    const shared = newId();
    await tx([{ type: "page.create", id: shared, parentId: null, kind: "page", title: "Partagé", position: "c0" }]);
    let release = () => {};
    const checking = new Promise<void>((resolve) => (release = resolve));
    hub.onAccessChanged(() => checking);
    try {
      const answered = await Promise.race([
        tx([{ type: "page.setAccess", id: shared, access: { restricted: true, grants: {} } }]).then(() => true),
        new Promise((resolve) => setTimeout(() => resolve(false), 2_000)),
      ]);
      expect(answered).toBe(true);
    } finally {
      release();
    }
  });
});

describe("a public link", () => {
  it("is found through an index, and names one page only", async () => {
    const plan = await db.transaction(async (trx) => {
      await trx.execute(sql`set local enable_seqscan = off`);
      const query = trx.select().from(pages).where(and(publicTokenIs("x".repeat(40)), isNull(pages.deletedAt), isNull(pages.databaseId)));
      const result = await trx.execute(sql`explain ${query}`);
      return JSON.stringify(result.rows);
    });
    expect(plan).toContain("pages_public_token_idx");

    const token = "t".repeat(40);
    const withToken = (id: string) => ({
      id,
      workspaceId,
      kind: "page" as const,
      access: { restricted: false, grants: {}, publicToken: token },
      position: "z0",
      createdAt: new Date(),
      createdBy: userId,
      updatedAt: new Date(),
      updatedBy: userId,
    });
    await db.insert(pages).values(withToken(newId()));
    await expect(db.insert(pages).values(withToken(newId()))).rejects.toThrow();
  });
});
