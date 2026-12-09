import { describe, expect, it } from "vitest";
import { applyOps, chartSeries, createDatabaseOps, dayString, emptyRecords, formQuestions, isAnswered, nestRows, newId, positionBetween, readValue, relationRoleOps, roleProperty, rowSpan, shiftDependents, type OpContext } from "../src";

const alice: OpContext = { workspaceId: newId(), userId: "alice", now: "2026-12-09T10:00:00.000Z" };
const bob: OpContext = { ...alice, userId: "bob" };

function setup() {
  const created = createDatabaseOps({ parentId: null, position: positionBetween(null, null), title: "Devis", titlePropertyName: "Client", viewName: "Table" });
  const stage = newId();
  const amount = newId();
  const due = newId();
  const people = newId();
  const [sent, won] = [newId(), newId()];
  const rows = [newId(), newId(), newId()];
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
      { type: "property.create", id: amount, databaseId: created.databaseId, name: "Montant", propertyType: "number", position: "b1" },
      { type: "property.create", id: due, databaseId: created.databaseId, name: "Période", propertyType: "date", position: "b2" },
      { type: "property.create", id: people, databaseId: created.databaseId, name: "Suivi par", propertyType: "person", position: "b3" },
      { type: "page.create", id: rows[0]!, parentId: created.databaseId, kind: "page", title: "Martin", position: "a0", props: { [stage]: sent, [amount]: 1200, [due]: { start: "2026-12-20", end: "2026-12-10" } } },
      { type: "page.create", id: rows[1]!, parentId: created.databaseId, kind: "page", title: "Durand", position: "a1", props: { [stage]: won, [amount]: 800 } },
      { type: "page.create", id: rows[2]!, parentId: created.databaseId, kind: "page", title: "Petit", position: "a2", props: { [stage]: won, [amount]: 400, [due]: { start: "2026-12-15" } } },
    ],
    alice,
  );
  const property = (id: string) => records.properties[id]!;
  return { records, created, stage, amount, due, people, sent, won, rows, property };
}

describe("a chart", () => {
  it("counts rows by group, or sums and averages a number", () => {
    const { records, rows, property, stage, amount } = setup();
    const pages = rows.map((id) => records.pages[id]!);
    const count = chartSeries(pages, property(stage), { measure: "count", labels: { none: "Aucune", yes: "Oui", no: "Non" } });
    expect(count.map((point) => [point.label, point.value])).toEqual([
      ["Aucune", 0],
      ["Envoyé", 1],
      ["Gagné", 2],
    ]);
    expect(chartSeries(pages, property(stage), { measure: "count", hideEmpty: true }).map((point) => point.label)).toEqual(["Envoyé", "Gagné"]);
    const sum = chartSeries(pages, property(stage), { measure: "sum", of: property(amount), hideEmpty: true });
    expect(sum.map((point) => point.value)).toEqual([1200, 1200]);
    const average = chartSeries(pages, property(stage), { measure: "average", of: property(amount), hideEmpty: true });
    expect(average.map((point) => point.value)).toEqual([1200, 600]);
    expect(sum[1]!.color).toBe("green");
  });
});

describe("a timeline", () => {
  it("lays a row from the start to the end of its date, in order", () => {
    const { records, rows, property, due } = setup();
    expect(rowSpan(records.pages[rows[0]!]!, property(due))).toEqual({ start: "2026-12-10", end: "2026-12-20" });
    expect(rowSpan(records.pages[rows[2]!]!, property(due))).toEqual({ start: "2026-12-15", end: "2026-12-15" });
    expect(rowSpan(records.pages[rows[1]!]!, property(due))).toBeNull();
    // A moment falls on the day it happens where it is read, not on the day of its UTC text.
    const late = "2026-12-09T23:30:00.000Z";
    const timed = { ...records.pages[rows[0]!]!, props: { [due]: { start: late, includeTime: true } } };
    expect(rowSpan(timed, property(due))).toEqual({ start: dayString(new Date(late)), end: dayString(new Date(late)) });
  });
});

describe("a form", () => {
  it("asks for the visible properties a stranger can fill in, the title always", () => {
    const { records, created, stage, amount, people, due } = setup();
    const view = Object.values(records.views)[0]!;
    const titleId = Object.values(records.properties).find((item) => item.type === "title")!.id;
    const shaped = {
      ...view,
      config: {
        properties: [
          { id: titleId, visible: false },
          { id: amount, visible: true },
          { id: stage, visible: false },
          { id: people, visible: true },
        ],
        formRequired: [amount],
      },
    };
    const questions = formQuestions(shaped, Object.values(records.properties).filter((item) => item.databaseId === created.databaseId));
    // People are not asked: a stranger would see the workspace's members.
    expect(questions.map((question) => [question.property.name, question.required])).toEqual([
      ["Client", false],
      ["Montant", true],
    ]);
    // Not listed by the form, as a property added after it was published: not asked.
    expect(questions.some((question) => question.property.id === due)).toBe(false);
    expect([isAnswered("  "), isAnswered(0), isAnswered([]), isAnswered(false), isAnswered("Oui")]).toEqual([false, true, false, false, true]);
  });

  it("is published in the name of whoever turned its link on, whatever an operation claims", () => {
    const { records } = setup();
    const view = Object.values(records.views)[0]!;
    const token = "a".repeat(43);
    const published = applyOps(records, [{ type: "view.update", id: view.id, patch: { config: { formToken: token, formBy: "mallory" } } }], alice);
    expect(published.views[view.id]!.config).toMatchObject({ formToken: token, formBy: "alice" });
    // Someone else changing the heading leaves the link in Alice's name.
    const edited = applyOps(published, [{ type: "view.update", id: view.id, patch: { config: { formTitle: "Demande de devis" } } }], bob);
    expect(edited.views[view.id]!.config.formBy).toBe("alice");
    // A new link is in the name of whoever made it; no link, no name.
    const renewed = applyOps(edited, [{ type: "view.update", id: view.id, patch: { config: { formToken: "b".repeat(43) } } }], bob);
    expect(renewed.views[view.id]!.config.formBy).toBe("bob");
    const closed = applyOps(renewed, [{ type: "view.update", id: view.id, patch: { config: { formToken: null } } }], bob);
    expect(closed.views[view.id]!.config).not.toHaveProperty("formBy");
  });
});

describe("sub-items", () => {
  function tree() {
    const created = createDatabaseOps({ parentId: null, position: positionBetween(null, null), title: "Projet", titlePropertyName: "Tâche", viewName: "Table" });
    let records = applyOps(emptyRecords(), created.ops, alice);
    const properties = () => Object.values(records.properties).filter((item) => item.databaseId === created.databaseId);
    records = applyOps(records, relationRoleOps(created.databaseId, properties(), "parent", { forward: "Élément parent", mirror: "Sous-éléments" }), alice);
    const parent = roleProperty(properties(), "parent")!;
    const mirror = properties().find((item) => item.config.reverseOf === parent.id)!;
    const [a, b, c, d] = [newId(), newId(), newId(), newId()];
    records = applyOps(
      records,
      [
        { type: "page.create", id: a, parentId: created.databaseId, kind: "page", title: "Cuisine", position: "a0" },
        { type: "page.create", id: b, parentId: created.databaseId, kind: "page", title: "Démolition", position: "a1", props: { [parent.id]: [a] } },
        { type: "page.create", id: c, parentId: created.databaseId, kind: "page", title: "Évacuer les gravats", position: "a2", props: { [parent.id]: [b] } },
        { type: "page.create", id: d, parentId: created.databaseId, kind: "page", title: "Salle de bain", position: "a3" },
      ],
      alice,
    );
    return { records, created, parent, mirror, a, b, c, d };
  }

  it("hang from one parent, never from themselves", () => {
    const { records, parent, mirror, a, b, d } = tree();
    expect(parent.config).toMatchObject({ role: "parent", limit: 1, pairedId: mirror.id });
    expect(readValue(records.pages[a]!, mirror, { records })).toEqual([b]);
    expect(() => applyOps(records, [{ type: "page.setProps", id: b, props: { [parent.id]: [a, d] } }], alice)).toThrow(/too many/);
    expect(() => applyOps(records, [{ type: "page.setProps", id: a, props: { [parent.id]: [a] } }], alice)).toThrow(/own parent/);
    // A role belongs to a relation of the database to itself.
    expect(() => applyOps(records, [{ type: "property.update", id: mirror.id, patch: { config: { role: "parent" } } }], alice)).toThrow(/role/);
  });

  it("are shown under their parent while it is open", () => {
    const { records, parent, a, b, c, d } = tree();
    const rows = [a, b, c, d].map((id) => records.pages[id]!);
    const shape = (expanded: string[]) => nestRows(rows, parent, new Set(expanded)).map((item) => [item.row.title, item.depth, item.children]);
    expect(shape([])).toEqual([
      ["Cuisine", 0, 1],
      ["Salle de bain", 0, 0],
    ]);
    expect(shape([a, b])).toEqual([
      ["Cuisine", 0, 1],
      ["Démolition", 1, 1],
      ["Évacuer les gravats", 2, 0],
      ["Salle de bain", 0, 0],
    ]);
    // A sub-item whose parent is filtered out stands at the top.
    expect(nestRows([b, c, d].map((id) => records.pages[id]!), parent, new Set()).map((item) => item.row.title)).toEqual(["Démolition", "Salle de bain"]);
    // Rows that are each other's parents still show.
    const looped = applyOps(records, [{ type: "page.setProps", id: a, props: { [parent.id]: [c] } }], alice);
    const shown = nestRows([a, b, c, d].map((id) => looped.pages[id]!), parent, new Set([a, b, c]));
    expect(shown.map((item) => item.row.title).sort()).toEqual(["Cuisine", "Démolition", "Évacuer les gravats", "Salle de bain"].sort());
  });
});

describe("dependencies", () => {
  it("push the tasks waiting on one that ends later, keeping their length", () => {
    const created = createDatabaseOps({ parentId: null, position: positionBetween(null, null), title: "Chantier", titlePropertyName: "Tâche", viewName: "Table" });
    let records = applyOps(emptyRecords(), created.ops, alice);
    const properties = () => Object.values(records.properties).filter((item) => item.databaseId === created.databaseId);
    const when = newId();
    records = applyOps(records, [{ type: "property.create", id: when, databaseId: created.databaseId, name: "Dates", propertyType: "date", position: "a5" }], alice);
    records = applyOps(records, relationRoleOps(created.databaseId, properties(), "blocked_by", { forward: "Bloqué par", mirror: "Bloque" }), alice);
    const blockedBy = roleProperty(properties(), "blocked_by")!;
    const [plumbing, tiles, paint, roof] = [newId(), newId(), newId(), newId()];
    records = applyOps(
      records,
      [
        { type: "page.create", id: plumbing, parentId: created.databaseId, kind: "page", title: "Plomberie", position: "a0", props: { [when]: { start: "2026-12-01", end: "2026-12-03" } } },
        { type: "page.create", id: tiles, parentId: created.databaseId, kind: "page", title: "Carrelage", position: "a1", props: { [when]: { start: "2026-12-04", end: "2026-12-05" }, [blockedBy.id]: [plumbing] } },
        { type: "page.create", id: paint, parentId: created.databaseId, kind: "page", title: "Peinture", position: "a2", props: { [when]: { start: "2026-12-06T09:00:00.000Z", includeTime: true }, [blockedBy.id]: [tiles] } },
        { type: "page.create", id: roof, parentId: created.databaseId, kind: "page", title: "Toiture", position: "a3", props: { [when]: { start: "2026-12-20" }, [blockedBy.id]: [plumbing] } },
      ],
      alice,
    );
    const rows = [plumbing, tiles, paint, roof].map((id) => records.pages[id]!);
    const date = records.properties[when]!;
    // Plumbing takes two more days: tiling moves two days, painting after it; the roof had room.
    const shifted = shiftDependents(rows, date, blockedBy, new Map([[plumbing, { start: "2026-12-01", end: "2026-12-05" }]]));
    expect(Object.fromEntries(shifted)).toEqual({
      [tiles]: { start: "2026-12-06", end: "2026-12-07" },
      [paint]: { start: "2026-12-08T09:00:00.000Z", includeTime: true },
    });
    // Ending earlier pushes nothing.
    expect(shiftDependents(rows, date, blockedBy, new Map([[plumbing, { start: "2026-12-01", end: "2026-12-02" }]])).size).toBe(0);
    expect(() => applyOps(records, [{ type: "page.setProps", id: tiles, props: { [blockedBy.id]: [tiles] } }], alice)).toThrow(/own blocker/);
    // Tasks waiting on each other are pushed a bounded number of times.
    const looped = applyOps(records, [{ type: "page.setProps", id: plumbing, props: { [blockedBy.id]: [paint] } }], alice);
    const again = shiftDependents([plumbing, tiles, paint, roof].map((id) => looped.pages[id]!), date, blockedBy, new Map([[plumbing, { start: "2026-12-01", end: "2026-12-05" }]]));
    expect(again.has(tiles)).toBe(true);
    // A loop the moved task is not part of: tiles and painting wait on each other. Each is pushed
    // once, past what it waits on outside the loop, and not again and again by the other.
    const circle = applyOps(records, [{ type: "page.setProps", id: tiles, props: { [blockedBy.id]: [plumbing, paint] } }], alice);
    const many = [plumbing, tiles, paint, roof].map((id) => circle.pages[id]!);
    for (let index = 0; index < 200; index++) many.push({ ...circle.pages[roof]!, id: newId() });
    const round = shiftDependents(many, date, blockedBy, new Map([[plumbing, { start: "2026-12-01", end: "2026-12-10" }]]));
    expect(round.get(tiles)!.start).toBe("2026-12-11");
    expect(round.get(paint)!.start < "2026-12-20").toBe(true);
  });
});
