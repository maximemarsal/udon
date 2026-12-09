import { describe, expect, it } from "vitest";
import { applyOps, chartSeries, createDatabaseOps, emptyRecords, formQuestions, isAnswered, newId, positionBetween, rowSpan, type OpContext } from "../src";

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
      ["Période", false],
    ]);
    expect(questions.some((question) => question.property.id === due)).toBe(true);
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
