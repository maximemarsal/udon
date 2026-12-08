import { describe, expect, it } from "vitest";
import {
  applyOps,
  createDatabaseOps,
  emptyRecords,
  inverseOf,
  newId,
  positionBetween,
  propertiesOf,
  type Op,
  type OpContext,
  type Property,
  type PropValue,
  type Records,
} from "../src";
import { opSchema } from "../src/ops";

const ctx: OpContext = { workspaceId: newId(), userId: "user-1", now: "2026-12-08T10:00:00.000Z" };
const later: OpContext = { ...ctx, userId: "user-2", now: "2026-12-08T11:00:00.000Z" };

/** What a person can see of the records: who wrote last, when, and sequence numbers aside. */
function visible(records: Records) {
  const strip = <T extends object>(collection: Record<string, T>, drop: string[]) =>
    Object.fromEntries(Object.entries(collection).map(([id, record]) => [id, Object.fromEntries(Object.entries(record).filter(([key]) => !drop.includes(key)))]));
  // In the trash or not: when it went there is the time of the latest move.
  const pages = Object.fromEntries(Object.entries(records.pages).map(([id, page]) => [id, { ...page, deletedAt: page.deletedAt !== null }]));
  return {
    pages: strip(pages, ["seq", "updatedAt", "updatedBy"]),
    properties: strip(records.properties, ["seq"]),
    views: strip(records.views, ["seq"]),
  };
}

/** Applies an inverse, after checking that the server would accept each of its operations as sent. */
function undo(before: Records, after: Records): Records {
  const inverse = inverseOf(before, after);
  expect(inverse.complete).toBe(true);
  for (const op of inverse.ops) expect(opSchema.safeParse(op).success, JSON.stringify(op)).toBe(true);
  return applyOps(after, inverse.ops, later);
}

/** Does, undoes and redoes: each step must land exactly where it should. */
function roundTrip(records: Records, ops: Op[]): { after: Records; back: Records } {
  const after = applyOps(records, ops, ctx);
  const back = undo(records, after);
  expect(visible(back)).toEqual(visible(records));
  const again = undo(after, back);
  expect(visible(again)).toEqual(visible(after));
  return { after, back };
}

/** Valid positions, each after the one before. */
let lastPosition: string | null = null;
const nextPosition = () => (lastPosition = positionBetween(lastPosition, null));

function setup() {
  const created = createDatabaseOps({ parentId: null, position: positionBetween(null, null), title: "Devis", titlePropertyName: "Nom", viewName: "Table" });
  const databaseId = created.databaseId;
  const add = (name: string, propertyType: Property["type"], config?: Property["config"]): Op => ({ type: "property.create", id: newId(), databaseId, name, propertyType, position: nextPosition(), ...(config ? { config } : {}) });
  const options = [
    { id: "o1", name: "Envoyé", color: "blue" as const },
    { id: "o2", name: "Signé", color: "green" as const },
    { id: "o3", name: "Perdu", color: "red" as const },
  ];
  let records = applyOps(emptyRecords(), [...created.ops, add("Montant", "number", { numberFormat: "euro" }), add("État", "select", { options }), add("Note", "text")], ctx);
  const property = (name: string) => propertiesOf(records, databaseId).find((item) => item.name === name)!;
  const rows: string[] = [];
  const values: Record<string, PropValue>[] = [
    { [property("Montant").id]: 1200, [property("État").id]: "o1", [property("Note").id]: "urgent" },
    { [property("Montant").id]: 80, [property("État").id]: "o2" },
    { [property("Note").id]: "42" },
  ];
  values.forEach((props, index) => {
    const id = newId();
    rows.push(id);
    records = applyOps(records, [{ type: "page.create", id, parentId: databaseId, kind: "page", title: `Ligne ${index}`, position: nextPosition(), props }], ctx);
  });
  const folder = newId();
  records = applyOps(records, [{ type: "page.create", id: folder, parentId: null, kind: "page", title: "Dossier", position: nextPosition() }], ctx);
  return { records, databaseId, rows, folder, viewId: created.viewId, property };
}

describe("undoing and redoing", () => {
  it("gives back the values of a row, cleared ones included", () => {
    const { records, rows, property } = setup();
    roundTrip(records, [{ type: "page.setProps", id: rows[0]!, props: { [property("Montant").id]: 99, [property("Note").id]: null, [property("État").id]: "o3" } }]);
  });

  it("gives back a title, an icon and a cover", () => {
    const { records, folder } = setup();
    roundTrip(records, [{ type: "page.update", id: folder, patch: { title: "Archives", icon: "📁", cover: "/c.jpg" } }]);
  });

  it("gives back the format of a page, setting by setting", () => {
    const { records, folder } = setup();
    const { after } = roundTrip(records, [{ type: "page.update", id: folder, patch: { format: { fullWidth: true, font: "serif", locked: true } } }]);
    expect(after.pages[folder]!.format).toEqual({ fullWidth: true, font: "serif", locked: true });
    roundTrip(after, [{ type: "page.update", id: folder, patch: { format: { font: "default", smallText: true, locked: false } } }]);
  });

  it("puts a page back where it was, with its sharing settings", () => {
    const { records, folder, databaseId } = setup();
    const shared = applyOps(records, [{ type: "page.setAccess", id: folder, access: { restricted: true, grants: { "user-1": "write" } } }], ctx);
    // Dropped into a database, the page becomes a row and loses its own settings.
    roundTrip(shared, [{ type: "page.move", id: folder, parentId: databaseId, position: nextPosition() }]);
  });

  it("takes a page out of the trash, and back in", () => {
    const { records, rows } = setup();
    const { after } = roundTrip(records, [{ type: "page.trash", id: rows[1]! }]);
    roundTrip(after, [{ type: "page.restore", id: rows[1]! }]);
  });

  it("sends a page made to the trash, and brings it back to redo", () => {
    const { records, databaseId, property } = setup();
    const id = newId();
    const after = applyOps(records, [{ type: "page.create", id, parentId: databaseId, kind: "page", title: "Nouveau", position: nextPosition(), props: { [property("Montant").id]: 5 } }], ctx);
    expect(inverseOf(records, after).ops).toEqual([{ type: "page.trash", id }]);
    const back = undo(records, after);
    expect(back.pages[id]!.deletedAt).not.toBeNull();
    expect(visible(undo(after, back))).toEqual(visible(after));
  });

  it("sends a database made with its schema, views and rows to the trash in one operation", () => {
    const made = createDatabaseOps({ parentId: null, position: nextPosition(), title: "Clients", titlePropertyName: "Nom", viewName: "Table", extraProperties: [{ name: "Ville", propertyType: "text" }] });
    const records = emptyRecords();
    const after = applyOps(records, [...made.ops, { type: "page.create", id: newId(), parentId: made.databaseId, kind: "page", title: "Durand", position: nextPosition() }], ctx);
    expect(inverseOf(records, after).ops).toEqual([{ type: "page.trash", id: made.databaseId }]);
  });

  it("brings back a property removed, with the values rows held", () => {
    const { records, property } = setup();
    const { after } = roundTrip(records, [{ type: "property.delete", id: property("Montant").id }]);
    expect(after.properties[property("Montant").id]).toBeUndefined();
  });

  it("removes a property made", () => {
    const { records, databaseId } = setup();
    roundTrip(records, [{ type: "property.create", id: newId(), databaseId, name: "Ville", propertyType: "text", position: nextPosition() }]);
  });

  it("converts a property back, with the exact values and options it had", () => {
    const { records, property } = setup();
    // Text to select makes options of the values; going back must not keep them.
    roundTrip(records, [{ type: "property.update", id: property("Note").id, patch: { propertyType: "select" } }]);
    roundTrip(records, [{ type: "property.update", id: property("État").id, patch: { propertyType: "text" } }]);
    roundTrip(records, [{ type: "property.update", id: property("Montant").id, patch: { propertyType: "unique_id" } }]);
  });

  it("gives back an option removed, and the rows that held it", () => {
    const { records, property, rows } = setup();
    const { after } = roundTrip(records, [{ type: "option.delete", propertyId: property("État").id, optionId: "o1" }]);
    expect(after.pages[rows[0]!]!.props[property("État").id]).toBeUndefined();
  });

  it("gives back the names, colours and order of options", () => {
    const { records, property } = setup();
    const id = property("État").id;
    roundTrip(records, [
      { type: "option.update", propertyId: id, optionId: "o3", patch: { name: "Abandonné", color: "gray", before: "o1" } },
      { type: "option.create", propertyId: id, option: { id: "o4", name: "Relancé", color: "yellow" } },
    ]);
  });

  it("gives back a view's settings, taking away those it did not have", () => {
    const { records, viewId, property } = setup();
    const { after } = roundTrip(records, [
      {
        type: "view.update",
        id: viewId,
        patch: {
          name: "Tous",
          config: {
            sorts: [{ propertyId: property("Montant").id, direction: "desc" }],
            filter: { combinator: "and", conditions: [{ propertyId: property("Note").id, operator: "is_not_empty" }] },
            groupBy: property("État").id,
          },
        },
      },
    ]);
    expect(Object.keys(records.views[viewId]!.config)).toEqual([]);
    expect(Object.keys(after.views[viewId]!.config).sort()).toEqual(["filter", "groupBy", "sorts"]);
  });

  it("brings back a view removed, and removes a view made", () => {
    const { records, databaseId } = setup();
    const second = newId();
    const { after } = roundTrip(records, [{ type: "view.create", id: second, databaseId, name: "Tableau", viewType: "board", position: nextPosition() }]);
    roundTrip(after, [{ type: "view.delete", id: second }]);
  });

  it("leaves in place the only view of a place: a database always has one to show", () => {
    const { records, databaseId } = setup();
    const after = applyOps(records, [{ type: "view.create", id: newId(), databaseId, linkId: newId(), name: "Table", viewType: "table", position: nextPosition() }], ctx);
    expect(inverseOf(records, after).ops).toEqual([]);
  });

  it("says when a change cannot be undone: a page deleted for good", () => {
    const { records, rows } = setup();
    const trashed = applyOps(records, [{ type: "page.trash", id: rows[2]! }], ctx);
    const gone = applyOps(trashed, [{ type: "page.delete", id: rows[2]! }], ctx);
    expect(inverseOf(trashed, gone).complete).toBe(false);
  });

  it("takes a configuration setting away with null", () => {
    const { records, viewId, property } = setup();
    const grouped = applyOps(records, [{ type: "view.update", id: viewId, patch: { config: { groupBy: property("État").id } } }], ctx);
    const ungrouped = applyOps(grouped, [{ type: "view.update", id: viewId, patch: { config: { groupBy: null } } }], ctx);
    expect("groupBy" in ungrouped.views[viewId]!.config).toBe(false);
    expect(opSchema.safeParse({ type: "property.update", id: property("Montant").id, patch: { config: { numberFormat: null } } }).success).toBe(true);
  });
});
