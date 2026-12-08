import { describe, expect, it } from "vitest";
import { opSchema } from "../src/ops";
import {
  applyChange,
  applyChanges,
  applyOps,
  createDatabaseOps,
  emptyRecords,
  isInTrash,
  newId,
  OpError,
  positionBetween,
  propertiesOf,
  queryView,
  referencedIds,
  trashedAbove,
  viewColumns,
  type Change,
  type Op,
  type OpContext,
  type Page,
  type Records,
} from "../src";

const ctx: OpContext = { workspaceId: newId(), userId: "user-1", now: "2026-12-06T10:00:00.000Z" };

function setup() {
  const db = createDatabaseOps({
    parentId: null,
    position: positionBetween(null, null),
    title: "Clients",
    titlePropertyName: "Nom",
    viewName: "Table",
    extraProperties: [
      { name: "Montant", propertyType: "number" },
      { name: "Étape", propertyType: "select" },
      { name: "Signé", propertyType: "checkbox" },
    ],
  });
  let records = applyOps(emptyRecords(), db.ops, ctx);
  const props = propertiesOf(records, db.databaseId);
  const amount = props.find((p) => p.name === "Montant")!;
  const stage = props.find((p) => p.name === "Étape")!;
  const signed = props.find((p) => p.name === "Signé")!;
  records = applyOps(
    records,
    [
      {
        type: "property.update",
        id: stage.id,
        patch: { config: { options: [{ id: "lead", name: "Prospect", color: "gray" }, { id: "won", name: "Gagné", color: "green" }] } },
      },
    ],
    ctx,
  );
  return { db, records, amount, stage, signed };
}

function addRow(records: Records, databaseId: string, title: string, props: Record<string, unknown>, position: string) {
  const id = newId();
  const op = { type: "page.create", id, parentId: databaseId, kind: "page", title, position, props } as Op;
  return { id, records: applyOps(records, [op], ctx) };
}

describe("reducer", () => {
  it("creates a database with a title property and a table view", () => {
    const { db, records } = setup();
    expect(records.pages[db.databaseId]?.kind).toBe("database");
    expect(propertiesOf(records, db.databaseId).map((p) => p.type)).toEqual(["title", "number", "select", "checkbox"]);
    expect(records.views[db.viewId]?.type).toBe("table");
  });

  it("makes a page created inside a database a row, and validates its values", () => {
    const { db, records, amount, stage } = setup();
    const row = addRow(records, db.databaseId, "Dupont", { [amount.id]: 1200, [stage.id]: "won" }, "a0");
    expect(row.records.pages[row.id]?.databaseId).toBe(db.databaseId);
    expect(row.records.pages[row.id]?.props[amount.id]).toBe(1200);
    expect(() => addRow(records, db.databaseId, "X", { [amount.id]: "douze" }, "a1")).toThrow(OpError);
    expect(() => addRow(records, db.databaseId, "X", { [stage.id]: "unknown" }, "a1")).toThrow(OpError);
  });

  it("merges property writes per key and clears on null", () => {
    const { db, records, amount, stage } = setup();
    const row = addRow(records, db.databaseId, "Dupont", { [amount.id]: 1 }, "a0");
    let next = applyOps(row.records, [{ type: "page.setProps", id: row.id, props: { [stage.id]: "lead" } }], ctx);
    expect(next.pages[row.id]?.props).toEqual({ [amount.id]: 1, [stage.id]: "lead" });
    next = applyOps(next, [{ type: "page.setProps", id: row.id, props: { [amount.id]: null } }], ctx);
    expect(next.pages[row.id]?.props).toEqual({ [stage.id]: "lead" });
  });

  it("refuses to move a page inside its own descendant", () => {
    const a = newId();
    const b = newId();
    const records = applyOps(
      emptyRecords(),
      [
        { type: "page.create", id: a, parentId: null, kind: "page", position: "a0" },
        { type: "page.create", id: b, parentId: a, kind: "page", position: "a0" },
      ],
      ctx,
    );
    expect(() => applyOps(records, [{ type: "page.move", id: a, parentId: b, position: "a0" }], ctx)).toThrow(/inside itself/);
  });

  it("puts nothing under a page in the trash, and brings back nothing that would show nowhere", () => {
    const [top, middle, child, other] = [newId(), newId(), newId(), newId()];
    let records = applyOps(
      emptyRecords(),
      [
        { type: "page.create", id: top, parentId: null, kind: "page", position: "a0" },
        { type: "page.create", id: middle, parentId: top, kind: "page", position: "a0" },
        { type: "page.create", id: child, parentId: middle, kind: "page", position: "a0" },
        { type: "page.create", id: other, parentId: null, kind: "page", position: "a1" },
        { type: "page.trash", id: child },
        { type: "page.trash", id: top },
      ],
      ctx,
    );
    expect(trashedAbove(records.pages, child)?.id).toBe(top);
    expect(isInTrash(records.pages, middle)).toBe(true);
    expect(isInTrash(records.pages, other)).toBe(false);
    // The middle page is not in the trash itself, but under a page that is.
    expect(() => applyOps(records, [{ type: "page.create", id: newId(), parentId: middle, kind: "page", position: "a1" }], ctx)).toThrow(/trash/);
    expect(() => applyOps(records, [{ type: "page.move", id: other, parentId: middle, position: "a1" }], ctx)).toThrow(/trash/);
    expect(() => applyOps(records, [{ type: "page.restore", id: child }], ctx)).toThrow(/trash/);

    // Moved out first, it comes back where it can be seen; or it comes back once what holds it does.
    const moved = applyOps(records, [{ type: "page.move", id: child, parentId: null, position: "a2" }, { type: "page.restore", id: child }], ctx);
    expect(moved.pages[child]).toMatchObject({ parentId: null, deletedAt: null });
    records = applyOps(records, [{ type: "page.restore", id: top }, { type: "page.restore", id: child }], ctx);
    expect(records.pages[child]).toMatchObject({ parentId: middle, deletedAt: null });
    expect(referencedIds({ type: "page.restore", id: child }).ancestorsOf).toEqual([child]);
    expect(referencedIds({ type: "page.create", id: other, parentId: middle, kind: "page", position: "a0" }).ancestorsOf).toEqual([middle]);
  });

  it("drops the sharing settings of a page that becomes a row: a row is shared through its database", () => {
    const { db, records } = setup();
    const id = newId();
    const access = { restricted: true, members: null, grants: { "user-1": "write" as const }, publicToken: "t".repeat(43) };
    const shared = applyOps(
      records,
      [
        { type: "page.create", id, parentId: null, kind: "page", position: "a0" },
        { type: "page.setAccess", id, access },
      ],
      ctx,
    );
    expect(shared.pages[id]?.access).toEqual(access);
    // Moved around the tree, the page keeps its settings.
    const elsewhere = applyOps(shared, [{ type: "page.move", id, parentId: null, position: "a1" }], ctx);
    expect(elsewhere.pages[id]?.access).toEqual(access);

    const row = applyOps(shared, [{ type: "page.move", id, parentId: db.databaseId, position: "a0" }], ctx).pages[id]!;
    expect(row.databaseId).toBe(db.databaseId);
    expect(row.access).toBeNull();
  });

  it("protects the title property and the last view", () => {
    const { db, records } = setup();
    expect(() => applyOps(records, [{ type: "property.delete", id: db.titlePropertyId }], ctx)).toThrow(OpError);
    expect(() => applyOps(records, [{ type: "view.delete", id: db.viewId }], ctx)).toThrow(OpError);
  });

  it("changes select options one at a time", () => {
    const { records, stage, amount } = setup();
    const optionsOf = (state: Records) => state.properties[stage.id]!.config.options!.map((option) => `${option.name}:${option.color}`);

    let next = applyOps(records, [{ type: "option.create", propertyId: stage.id, option: { id: "lost", name: "Perdu", color: "red" } }], ctx);
    next = applyOps(next, [{ type: "option.update", propertyId: stage.id, optionId: "lead", patch: { color: "blue" } }], ctx);
    next = applyOps(next, [{ type: "option.delete", propertyId: stage.id, optionId: "won" }], ctx);
    expect(optionsOf(next)).toEqual(["Prospect:blue", "Perdu:red"]);

    // Deleting again is harmless; creating twice, editing a deleted option or a non-select property is refused.
    expect(optionsOf(applyOps(next, [{ type: "option.delete", propertyId: stage.id, optionId: "won" }], ctx))).toEqual(optionsOf(next));
    expect(() => applyOps(next, [{ type: "option.create", propertyId: stage.id, option: { id: "lost", name: "Bis", color: "red" } }], ctx)).toThrow(OpError);
    expect(() => applyOps(next, [{ type: "option.update", propertyId: stage.id, optionId: "won", patch: { name: "Gagné !" } }], ctx)).toThrow(/no longer exists/);
    expect(() => applyOps(next, [{ type: "option.create", propertyId: amount.id, option: { id: "x", name: "X", color: "red" } }], ctx)).toThrow(OpError);
  });

  it("rejects pages from another workspace", () => {
    const { db, records } = setup();
    const other = { ...ctx, workspaceId: newId() };
    expect(() => applyOps(records, [{ type: "page.trash", id: db.databaseId }], other)).toThrow(/not found/);
  });
});

describe("view engine", () => {
  it("filters and sorts rows, empty values last", () => {
    const { db, records, amount, stage, signed } = setup();
    let r = records;
    const a = addRow(r, db.databaseId, "Bernard", { [amount.id]: 500, [stage.id]: "won", [signed.id]: true }, "a0");
    r = a.records;
    const b = addRow(r, db.databaseId, "Arnaud", { [amount.id]: 2000, [stage.id]: "lead" }, "a1");
    r = b.records;
    const c = addRow(r, db.databaseId, "Camille", {}, "a2");
    r = c.records;
    const rows = Object.values(r.pages).filter((p) => p.databaseId === db.databaseId);
    const view = r.views[db.viewId]!;

    const byAmountDesc = queryView(rows, { ...view, config: { sorts: [{ propertyId: amount.id, direction: "desc" }] } }, r.properties);
    expect(byAmountDesc.map((p) => p.title)).toEqual(["Arnaud", "Bernard", "Camille"]);

    const byTitle = queryView(rows, { ...view, config: { sorts: [{ propertyId: db.titlePropertyId, direction: "asc" }] } }, r.properties);
    expect(byTitle.map((p) => p.title)).toEqual(["Arnaud", "Bernard", "Camille"]);

    const won = queryView(
      rows,
      { ...view, config: { filter: { combinator: "and", conditions: [{ propertyId: stage.id, operator: "eq", value: "won" }] } } },
      r.properties,
    );
    expect(won.map((p) => p.title)).toEqual(["Bernard"]);

    const bigOrSigned = queryView(
      rows,
      {
        ...view,
        config: {
          filter: {
            combinator: "or",
            conditions: [
              { propertyId: amount.id, operator: "gt", value: 1000 },
              { propertyId: signed.id, operator: "eq", value: true },
            ],
          },
        },
      },
      r.properties,
    );
    expect(bigOrSigned.map((p) => p.title).sort()).toEqual(["Arnaud", "Bernard"]);

    const empty = queryView(
      rows,
      { ...view, config: { filter: { combinator: "and", conditions: [{ propertyId: amount.id, operator: "is_empty" }] } } },
      r.properties,
    );
    expect(empty.map((p) => p.title)).toEqual(["Camille"]);
  });

  it("orders columns with the title first and appends new properties", () => {
    const { db, records, amount } = setup();
    const view = { ...records.views[db.viewId]!, config: { properties: [{ id: amount.id, visible: true, width: 120 }] } };
    const columns = viewColumns(view, propertiesOf(records, db.databaseId));
    expect(columns[0]?.property.type).toBe("title");
    expect(columns[1]?.property.id).toBe(amount.id);
    expect(columns).toHaveLength(4);
  });
});

describe("applyChange", () => {
  it("is idempotent and ignores stale changes", () => {
    const { db, records } = setup();
    const page = records.pages[db.databaseId]!;
    const change = (seq: number, title: string): Change => ({
      seq, workspaceId: ctx.workspaceId, channel: "tree", id: page.id, txId: null, actorId: "u",
      entity: "page", op: "upsert", record: { ...page, title },
    });
    const tombstones = new Map<string, number>();
    let r = applyChange(records, change(5, "v5"), tombstones);
    r = applyChange(r, change(3, "v3"), tombstones);
    r = applyChange(r, change(5, "v5 again"), tombstones);
    expect(r.pages[page.id]?.title).toBe("v5");
    r = applyChange(r, { ...change(7, ""), op: "delete", record: null } as Change, tombstones);
    expect(r.pages[page.id]).toBeUndefined();
    r = applyChange(r, change(6, "late"), tombstones);
    expect(r.pages[page.id]).toBeUndefined();
  });
});

describe("batches", () => {
  const create = (id: string, position: string): Op => ({ type: "page.create", id, parentId: null, kind: "page", title: id, position });

  it("applies a batch without touching the records it started from", () => {
    const [a, b, c] = [newId(), newId(), newId()];
    const before = applyOps(emptyRecords(), [create(a, "a1")], ctx);
    const frozen = { ...before.pages };
    const after = applyOps(before, [create(b, "a2"), create(c, "a3"), { type: "page.update", id: a, patch: { title: "renamed" } }], ctx);
    expect(before.pages).toEqual(frozen);
    expect(Object.keys(after.pages)).toHaveLength(3);
    expect(after.pages[a]!.title).toBe("renamed");
  });

  it("merges a change of format into the page's, and keeps nothing once all is back to the default", () => {
    const a = newId();
    let records = applyOps(emptyRecords(), [create(a, "a1")], ctx);
    expect(records.pages[a]!.format).toBeUndefined();
    // Two people change two settings, each sending only theirs: both are kept.
    records = applyOps(records, [{ type: "page.update", id: a, patch: { format: { fullWidth: true } } }], ctx);
    records = applyOps(records, [{ type: "page.update", id: a, patch: { format: { font: "mono", locked: true } } }], ctx);
    expect(records.pages[a]!.format).toEqual({ fullWidth: true, font: "mono", locked: true });
    records = applyOps(records, [{ type: "page.update", id: a, patch: { format: { fullWidth: false, font: "default", locked: false } } }], ctx);
    expect(records.pages[a]!.format).toBeUndefined();
    expect(opSchema.safeParse({ type: "page.update", id: a, patch: { format: { width: "wide" } } }).success).toBe(false);
    expect(opSchema.safeParse({ type: "page.update", id: a, patch: { format: { font: "comic" } } }).success).toBe(false);
  });

  it("leaves no trace of a batch that fails halfway", () => {
    const a = newId();
    const before = applyOps(emptyRecords(), [create(a, "a1")], ctx);
    expect(() => applyOps(before, [create(newId(), "a2"), create(a, "a3")], ctx)).toThrow();
    expect(Object.keys(before.pages)).toEqual([a]);
    // The next batch starts from collections of its own, not from the ones the failed batch wrote into.
    const after = applyOps(before, [create(newId(), "a4")], ctx);
    expect(Object.keys(after.pages)).toHaveLength(2);
    expect(Object.keys(before.pages)).toEqual([a]);
  });

  it("applies confirmed changes in one pass, leaving the starting records alone", () => {
    const page = applyOps(emptyRecords(), [create(newId(), "a1")], ctx);
    const record = Object.values(page.pages)[0]!;
    const other = { ...record, id: newId() };
    const base = emptyRecords();
    const upsert = (seq: number, page: Page): Change => ({
      seq,
      workspaceId: ctx.workspaceId,
      channel: "tree",
      id: page.id,
      txId: null,
      actorId: ctx.userId,
      entity: "page",
      op: "upsert",
      record: page,
    });
    const changes = [upsert(1, record), upsert(2, other), upsert(3, { ...record, title: "later" })];
    const next = applyChanges(base, changes, new Map());
    expect(base.pages).toEqual({});
    expect(next.pages[record.id]).toMatchObject({ title: "later", seq: 3 });
    expect(next.pages[other.id]!.seq).toBe(2);
  });
});
