import { describe, expect, it } from "vitest";
import { applyOps, createDatabaseOps, dayIn, emptyRecords, inverseOf, newId, positionBetween, runAutomations, type Automation, type OpContext, type Records } from "../src";
import { opSchema } from "../src/ops";

const alice: OpContext = { workspaceId: newId(), userId: "alice", now: "2026-12-09T23:30:00.000Z" };
const bob: OpContext = { ...alice, userId: "bob" };

function setup() {
  const created = createDatabaseOps({ parentId: null, position: positionBetween(null, null), title: "Devis", titlePropertyName: "Client", viewName: "Table" });
  const [stage, done, owner, author, note] = [newId(), newId(), newId(), newId(), newId()];
  const [sent, won] = [newId(), newId()];
  const row = newId();
  const records = applyOps(
    emptyRecords(),
    [
      ...created.ops,
      {
        type: "property.create",
        id: stage,
        databaseId: created.databaseId,
        name: "Étape",
        propertyType: "select",
        config: { options: [{ id: sent, name: "Envoyé", color: "blue" }, { id: won, name: "Gagné", color: "green" }] },
        position: "b0",
      },
      { type: "property.create", id: done, databaseId: created.databaseId, name: "Signé le", propertyType: "date", position: "b1" },
      { type: "property.create", id: owner, databaseId: created.databaseId, name: "Suivi par", propertyType: "person", position: "b2" },
      { type: "property.create", id: author, databaseId: created.databaseId, name: "Créé par", propertyType: "created_by", position: "b3" },
      { type: "property.create", id: note, databaseId: created.databaseId, name: "Note", propertyType: "text", position: "b4" },
      { type: "page.create", id: row, parentId: created.databaseId, kind: "page", title: "Boulangerie", position: "a0", props: { [stage]: sent, [owner]: ["carol"] } },
    ],
    alice,
  );
  const automate = (records: Records, automations: Automation[]) =>
    applyOps(records, [{ type: "page.update", id: created.databaseId, patch: { automations: Object.fromEntries(automations.map((item) => [item.id, item])) } }], alice);
  return { records, databaseId: created.databaseId, stage, done, owner, author, note, sent, won, row, automate };
}

/** Applies a change as the server does: the operations, then the automations they start. */
function change(before: Records, ops: Parameters<typeof applyOps>[1], ctx: OpContext) {
  return runAutomations(before, applyOps(before, ops, ctx), ops, ctx);
}

describe("automations", () => {
  it("acts when a value changes to the one awaited, and only then", () => {
    const s = setup();
    const records = s.automate(s.records, [
      {
        id: newId(),
        name: "Devis signé",
        trigger: { type: "property_changed", propertyId: s.stage, to: s.won },
        actions: [
          { type: "set", propertyId: s.done, value: "@today" },
          { type: "notify", people: ["dave"], propertyIds: [s.owner, s.author], message: "Un devis est signé" },
        ],
        timeZone: "Europe/Paris",
      },
    ]);
    const run = change(records, [{ type: "page.setProps", id: s.row, props: { [s.stage]: s.won } }], bob);
    // The day where the automation was set up: in Paris it is already the 10th.
    expect(run.records.pages[s.row]!.props[s.done]).toEqual({ start: "2026-12-10" });
    expect(run.ops).toHaveLength(1);
    expect(run.notices.map((notice) => notice.userId).sort()).toEqual(["alice", "carol", "dave"]);
    expect(run.notices[0]).toMatchObject({ pageId: s.row, excerpt: "Un devis est signé" });

    // Already there: another change of the row does not start it again.
    const again = change(run.records, [{ type: "page.setProps", id: s.row, props: { [s.note]: "relancer" } }], bob);
    expect(again.ops).toEqual([]);
    expect(again.notices).toEqual([]);
    // Any other value is not the one awaited.
    const back = change(run.records, [{ type: "page.setProps", id: s.row, props: { [s.stage]: s.sent } }], bob);
    expect(back.notices).toEqual([]);
  });

  it("acts on rows added, with @me as the author of the change, once per transaction", () => {
    const s = setup();
    const records = s.automate(s.records, [
      { id: newId(), name: "Nouveau devis", trigger: { type: "row_added" }, actions: [{ type: "set", propertyId: s.owner, value: "@me" }, { type: "notify", people: ["alice"], propertyIds: [], message: "" }] },
    ]);
    const [a, b] = [newId(), newId()];
    const run = change(
      records,
      [
        { type: "page.create", id: a, parentId: s.databaseId, kind: "page", title: "Fleuriste", position: "a1" },
        { type: "page.create", id: b, parentId: s.databaseId, kind: "page", title: "Garage", position: "a2" },
      ],
      bob,
    );
    expect(run.records.pages[a]!.props[s.owner]).toEqual(["bob"]);
    expect(run.records.pages[b]!.props[s.owner]).toEqual(["bob"]);
    // Two rows at once: one notification, about the database, with the automation's name.
    expect(run.notices).toEqual([{ automationId: expect.any(String), pageId: s.databaseId, userId: "alice", excerpt: "Nouveau devis" }]);
    // Changing an existing row is not adding one.
    expect(change(run.records, [{ type: "page.update", id: a, patch: { title: "Fleuriste du port" } }], bob).ops).toEqual([]);
  });

  it("never lets an automation start another, nor a stale one block the change", () => {
    const s = setup();
    const records = s.automate(s.records, [
      { id: newId(), name: "Signé", trigger: { type: "property_changed", propertyId: s.stage }, actions: [{ type: "set", propertyId: s.note, value: "signé" }] },
      // Writes what the first one watches: it would loop if automations started one another.
      { id: newId(), name: "Retour", trigger: { type: "property_changed", propertyId: s.note }, actions: [{ type: "set", propertyId: s.stage, value: s.sent }] },
      // Names an option that does not exist (any more).
      { id: newId(), name: "Cassée", trigger: { type: "property_changed", propertyId: s.stage }, actions: [{ type: "set", propertyId: s.stage, value: newId() }] },
      { id: newId(), name: "En pause", paused: true, trigger: { type: "property_changed", propertyId: s.stage }, actions: [{ type: "set", propertyId: s.done, value: "@today" }] },
    ]);
    const run = change(records, [{ type: "page.setProps", id: s.row, props: { [s.stage]: s.won } }], bob);
    expect(run.records.pages[s.row]!.props).toMatchObject({ [s.stage]: s.won, [s.note]: "signé" });
    expect(run.records.pages[s.row]!.props[s.done]).toBeUndefined();
    expect(run.ops).toHaveLength(1);
  });

  it("belongs to databases only", () => {
    const s = setup();
    expect(() => applyOps(s.records, [{ type: "page.update", id: s.row, patch: { automations: {} } }], alice)).toThrow(/database/);
    const only = { id: newId(), name: "x", trigger: { type: "row_added" as const }, actions: [{ type: "set" as const, propertyId: s.note, value: "x" }] };
    const cleared = applyOps(s.automate(s.records, [only]), [{ type: "page.update", id: s.databaseId, patch: { automations: { [only.id]: null } } }], alice);
    expect(cleared.pages[s.databaseId]).not.toHaveProperty("automations");
  });

  it("is undone like any change of the database", () => {
    const s = setup();
    const after = s.automate(s.records, [{ id: newId(), name: "x", trigger: { type: "row_added" }, actions: [{ type: "set", propertyId: s.note, value: "x" }] }]);
    const back = applyOps(after, inverseOf(s.records, after).ops, alice);
    expect(back.pages[s.databaseId]).not.toHaveProperty("automations");
  });

  it("is changed one at a time: two people changing two automations keep both, and undo takes back only its own", () => {
    const s = setup();
    const make = (name: string): Automation => ({ id: newId(), name, trigger: { type: "row_added" }, actions: [{ type: "set", propertyId: s.note, value: name }] });
    const [first, second] = [make("Un"), make("Deux")];
    const both = s.automate(s.records, [first, second]);
    // Alice pauses the first while Bob, from the same list, renames the second.
    const paused = applyOps(both, [{ type: "page.update", id: s.databaseId, patch: { automations: { [first.id]: { ...first, paused: true } } } }], alice);
    const renamed = applyOps(paused, [{ type: "page.update", id: s.databaseId, patch: { automations: { [second.id]: { ...second, name: "Deux bis" } } } }], alice);
    expect(renamed.pages[s.databaseId]!.automations!.map((item) => [item.name, item.paused ?? false])).toEqual([
      ["Un", true],
      ["Deux bis", false],
    ]);
    // Alice undoes her pause: Bob's new name stays.
    const undone = applyOps(renamed, inverseOf(both, paused).ops, alice);
    expect(undone.pages[s.databaseId]!.automations!.map((item) => [item.name, item.paused ?? false])).toEqual([
      ["Un", false],
      ["Deux bis", false],
    ]);
    // An automation is set under its own id only.
    expect(opSchema.safeParse({ type: "page.update", id: s.databaseId, patch: { automations: { [newId()]: first } } }).success).toBe(false);
  });

  it("counts days where it was set up", () => {
    expect(dayIn(new Date("2026-12-09T23:30:00Z"), "Europe/Paris")).toBe("2026-12-10");
    expect(dayIn(new Date("2026-12-09T23:30:00Z"), "America/New_York")).toBe("2026-12-09");
  });
});
