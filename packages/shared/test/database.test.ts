import { describe, expect, it, vi } from "vitest";
// The web app has no test runner of its own: its CSV text handling is pure, and tested here.
import { csvRow, parseCsv, protectCell, unprotectCell } from "../../../apps/web/src/database/csv-text";
import {
  applyOps,
  calculate,
  checkFormula,
  createDatabaseOps,
  createValueContext,
  emptyRecords,
  evaluateFormula,
  formatNumber,
  formulaProblem,
  groupRows,
  NO_GROUP,
  matchesFilter,
  newId,
  nextValueContext,
  OpError,
  positionBetween,
  positionsAfter,
  propertiesOf,
  queryView,
  readValue,
  canComment,
  canRead,
  canShare,
  canWrite,
  resolveAccess,
  resolveDays,
  sortRows,
  valueText,
  viewsOf,
  viewsOfLink,
  type FormulaScope,
  type Op,
  type OpContext,
  type Page,
  type Property,
  type PropValue,
  type Records,
  type View,
} from "../src";
import { opSchema } from "../src/ops";

const ctx: OpContext = { workspaceId: newId(), userId: "user-1", now: "2026-12-06T10:00:00.000Z" };
const NOW = new Date(2026, 11, 9, 15, 30); // Wednesday 9 December 2026

function database(title: string, extra: { name: string; propertyType: Property["type"]; config?: Property["config"] }[]) {
  const created = createDatabaseOps({ parentId: null, position: positionBetween(null, null), title, titlePropertyName: "Nom", viewName: "Table" });
  const positions = positionsAfter("a9", extra.length);
  const ops: Op[] = [
    ...created.ops,
    ...extra.map(
      (property, index): Op => ({
        type: "property.create",
        id: newId(),
        databaseId: created.databaseId,
        name: property.name,
        propertyType: property.propertyType,
        position: positions[index]!,
        ...(property.config ? { config: property.config } : {}),
      }),
    ),
  ];
  return { id: created.databaseId, ops };
}

function row(records: Records, databaseId: string, title: string, props: Record<string, PropValue> = {}, at = ctx): { id: string; records: Records } {
  const id = newId();
  const count = Object.values(records.pages).filter((page) => page.databaseId === databaseId).length;
  const next = applyOps(records, [{ type: "page.create", id, parentId: databaseId, kind: "page", title, position: positionsAfter(null, count + 1).at(-1)!, props }], at);
  return { id, records: next };
}

const named = (records: Records, databaseId: string, name: string) => propertiesOf(records, databaseId).find((property) => property.name === name)!;

/** Two related databases: quotes, and the lines of each quote. */
function quotes() {
  const quote = database("Devis", [{ name: "Payé", propertyType: "checkbox" }, { name: "Échéance", propertyType: "date" }]);
  const line = database("Lignes", [{ name: "Quantité", propertyType: "number" }, { name: "Prix", propertyType: "number" }]);
  let records = applyOps(emptyRecords(), [...quote.ops, ...line.ops], ctx);

  const forwardId = newId();
  const mirrorId = newId();
  records = applyOps(
    records,
    [
      { type: "property.create", id: forwardId, databaseId: line.id, name: "Devis", propertyType: "relation", position: "b1", config: { databaseId: quote.id, pairedId: mirrorId } },
      { type: "property.create", id: mirrorId, databaseId: quote.id, name: "Lignes", propertyType: "relation", position: "b1", config: { databaseId: line.id, reverseOf: forwardId } },
      { type: "property.create", id: newId(), databaseId: line.id, name: "Total", propertyType: "formula", position: "b2", config: { expression: 'prop("Quantité") * prop("Prix")' } },
    ],
    ctx,
  );
  const total = named(records, line.id, "Total");
  records = applyOps(
    records,
    [
      { type: "property.create", id: newId(), databaseId: quote.id, name: "Montant", propertyType: "rollup", position: "b2", config: { relationId: mirrorId, targetId: total.id, aggregate: "sum" } },
      {
        type: "property.create",
        id: newId(),
        databaseId: quote.id,
        name: "Résumé",
        propertyType: "formula",
        position: "b3",
        config: { expression: 'prop("Lignes").map(current.prop("Quantité") * current.prop("Prix")).sum() + " € en " + prop("Lignes").length() + " lignes"' },
      },
    ],
    ctx,
  );

  const first = row(records, quote.id, "Cuisine Martin", { [named(records, quote.id, "Échéance").id]: { start: "2026-12-01" } });
  const second = row(first.records, quote.id, "Escalier Durand");
  records = second.records;
  const quantity = named(records, line.id, "Quantité").id;
  const price = named(records, line.id, "Prix").id;
  for (const [title, q, p, target] of [["Plan de travail", 2, 450, first.id], ["Pose", 8, 55, first.id], ["Marches", 14, 90, second.id]] as const) {
    records = row(records, line.id, title, { [quantity]: q, [price]: p, [forwardId]: [target] }).records;
  }
  return { records, quote, line, forwardId, mirrorId, first: first.id, second: second.id };
}

describe("formulas", () => {
  const scope: FormulaScope = {
    pageId: "row",
    now: NOW,
    titleOf: () => "Titre",
    prop(_pageId, name) {
      const values: Record<string, PropValue> = { Prix: 12.5, Nom: "Chêne", Payé: false, Échéance: { start: "2026-12-01" }, Étiquettes: ["a", "b", "c"] };
      if (!(name in values)) throw new Error("unknown");
      return values[name] as never;
    },
  };
  const run = (expression: string) => evaluateFormula(expression, scope);

  it("computes with numbers, text and conditions", () => {
    expect(run("1 + 2 * 3")).toBe(7);
    expect(run("(1 + 2) * 3")).toBe(9);
    expect(run("2 ^ 3 ^ 2")).toBe(512);
    expect(run('prop("Prix") * 2')).toBe(25);
    expect(run('prop("Nom") + " massif"')).toBe("Chêne massif");
    expect(run('if(prop("Payé"), "Soldé", "À relancer")')).toBe("À relancer");
    expect(run('prop("Prix") > 10 and not prop("Payé") ? "cher" : "ok"')).toBe("cher");
    expect(run("round(10 / 3, 2)")).toBe(3.33);
    expect(run("10 / 0")).toBeNull();
    expect(run('ifs(false, 1, 2 > 1, "deux", "sinon")')).toBe("deux");
  });

  it("works on lists and reads method calls like function calls", () => {
    expect(run('prop("Étiquettes").length()')).toBe(3);
    expect(run('prop("Étiquettes").map(upper(current)).join("-")')).toBe("A-B-C");
    expect(run("[3, 1, 2].sort().first()")).toBe(1);
    expect(run("[1, 2, 3, 4].filter(current % 2 == 0).sum()")).toBe(6);
    expect(run('contains(prop("Étiquettes"), "b")')).toBe(true);
    expect(run("[1, 2, 2, 3].unique().length()")).toBe(3);
  });

  it("computes with dates", () => {
    expect(run('dateBetween(now(), prop("Échéance"), "days")')).toBe(8);
    expect(run('dateAdd(prop("Échéance"), 1, "months")')).toEqual({ start: "2027-01-01" });
    expect(run('formatDate(prop("Échéance"), "DD/MM/YYYY")')).toBe("01/12/2026");
    expect(run("today()")).toEqual({ start: "2026-12-09" });
    expect(run('year(prop("Échéance")) + "-" + day(prop("Échéance"))')).toBe("2026-2");
  });

  it("explains what is wrong instead of failing silently", () => {
    expect(checkFormula("1 +")?.message).toMatch(/incomplète/);
    expect(checkFormula('prop("Prix"')?.message).toMatch(/parenthèse/);
    expect(checkFormula('"abc')?.message).toMatch(/guillemet/);
    expect(() => run("inconnue(1)")).toThrow(/n'existe pas/);
    expect(() => run("Prix * 2")).toThrow(/prop\("Prix"\)/);
    expect(() => run("constructor")).toThrow();
    expect(() => run('prop("Prix").constructor()')).toThrow(/n'existe pas/);
  });

  it("refuses to compute without end", () => {
    const nested = "[1,2,3,4,5,6,7,8,9,10]" + ".map([1,2,3,4,5,6,7,8,9,10].map([1,2,3,4,5,6,7,8,9,10].map([1,2,3,4,5,6,7,8,9,10].map([1,2,3,4,5,6,7,8,9,10].map(1)))))";
    expect(() => run(nested)).toThrow(/trop de calculs/);
    expect(checkFormula("(".repeat(500) + "1" + ")".repeat(500))?.message).toMatch(/imbriquée/);
  });
});

describe("relations, rollups and formulas across databases", () => {
  it("shows a relation from both sides while storing it once", () => {
    const { records, quote, line, forwardId, mirrorId, first, second } = quotes();
    const values = createValueContext(records, {}, NOW);
    const mirror = records.properties[mirrorId]!;
    const lines = (id: string) => valueText(records.pages[id]!, mirror, values);
    expect(lines(first)).toBe("Plan de travail, Pose");
    expect(lines(second)).toBe("Marches");
    expect(Object.keys(records.pages[first]!.props)).not.toContain(mirrorId);

    // The mirror side cannot be written directly: the stored side is the only truth.
    expect(() => applyOps(records, [{ type: "page.setProps", id: first, props: { [mirrorId]: [newId()] } }], ctx)).toThrow(/mirrors a relation/);
    expect(propertiesOf(records, line.id).some((property) => property.id === forwardId)).toBe(true);
    expect(propertiesOf(records, quote.id).some((property) => property.id === mirrorId)).toBe(true);
  });

  it("rolls up a formula of related rows, and formulas follow relations", () => {
    const { records, quote, first, second } = quotes();
    const values = createValueContext(records, {}, NOW);
    const amount = named(records, quote.id, "Montant");
    const summary = named(records, quote.id, "Résumé");
    expect(readValue(records.pages[first]!, amount, values)).toBe(2 * 450 + 8 * 55);
    expect(readValue(records.pages[second]!, amount, values)).toBe(14 * 90);
    expect(readValue(records.pages[first]!, summary, values)).toBe("1340 € en 2 lignes");
  });

  it("leaves templates out of what relations, rollups and views show", () => {
    const { records: start, quote, line, forwardId, mirrorId, first } = quotes();
    const quantity = named(start, line.id, "Quantité").id;
    const price = named(start, line.id, "Prix").id;
    const template = newId();
    const records = applyOps(
      start,
      [{ type: "page.create", id: template, parentId: line.id, kind: "page", title: "Ligne type", position: "z0", template: true, props: { [quantity]: 1, [price]: 1_000, [forwardId]: [first] } }],
      ctx,
    );
    const values = createValueContext(records, {}, NOW);
    expect(valueText(records.pages[first]!, records.properties[mirrorId]!, values)).toBe("Plan de travail, Pose");
    expect(readValue(records.pages[first]!, named(records, quote.id, "Montant"), values)).toBe(2 * 450 + 8 * 55);
    const view = viewsOf(records, line.id)[0]!;
    const lines = Object.values(records.pages).filter((page) => page.databaseId === line.id);
    const shown = queryView(lines, view, Object.fromEntries(propertiesOf(records, line.id).map((property) => [property.id, property])), values);
    expect(shown.map((page) => page.title)).not.toContain("Ligne type");
    expect(shown).toHaveLength(3);
    // A template moved out of its database becomes a plain page.
    const moved = applyOps(records, [{ type: "page.move", id: template, parentId: null, position: "z1" }], ctx);
    expect(moved.pages[template]!.template).toBeUndefined();
  });

  it("groups by relation without naming rows the person cannot read", () => {
    const { records, line, forwardId, first, second } = quotes();
    const forward = records.properties[forwardId]!;
    const lines = Object.values(records.pages).filter((page) => page.databaseId === line.id);
    const all = groupRows(lines, forward, createValueContext(records, {}, NOW));
    expect(all.map((group) => group.key).sort()).toEqual([NO_GROUP, first, second].sort());

    // A guest who was given the lines but not the quotes: every line falls in the group without value.
    const { [first]: _first, [second]: _second, ...readable } = records.pages;
    const partial = groupRows(lines, forward, createValueContext({ ...records, pages: readable }, {}, NOW));
    expect(partial.map((group) => [group.key, group.rows.length])).toEqual([[NO_GROUP, lines.length]]);
  });

  it("ignores related rows that are in the trash", () => {
    const { records, quote, line, first } = quotes();
    const pose = Object.values(records.pages).find((page) => page.databaseId === line.id && page.title === "Pose")!;
    const trashed = applyOps(records, [{ type: "page.trash", id: pose.id }], ctx);
    expect(readValue(trashed.pages[first]!, named(trashed, quote.id, "Montant"), createValueContext(trashed, {}, NOW))).toBe(900);
  });

  it("reports a formula that depends on itself", () => {
    const { records, quote, first } = quotes();
    const loop = applyOps(
      records,
      [{ type: "property.create", id: newId(), databaseId: quote.id, name: "Boucle", propertyType: "formula", position: "c1", config: { expression: 'prop("Boucle") + 1' } }],
      ctx,
    );
    const values = createValueContext(loop, {}, NOW);
    const property = named(loop, quote.id, "Boucle");
    expect(readValue(loop.pages[first]!, property, values)).toBeNull();
    expect(formulaProblem(loop.pages[first]!, property, values)).toMatch(/elle-même/);
  });

  it("does not keep a value cut short by too long a chain, once the chain can be read", () => {
    const { records, quote, first } = quotes();
    // Each formula reads the previous one: read from the far end, the chain is too long to follow.
    const chain = applyOps(
      records,
      Array.from({ length: 70 }, (_, index): Op => ({
        type: "property.create",
        id: newId(),
        databaseId: quote.id,
        name: `F${index}`,
        propertyType: "formula",
        position: `c${String(index).padStart(2, "0")}`,
        config: { expression: index === 0 ? "1" : `prop("F${index - 1}") + 1` },
      })),
      ctx,
    );
    const values = createValueContext(chain, {}, NOW);
    const last = named(chain, quote.id, "F69");
    expect(readValue(chain.pages[first]!, last, values)).toBeNull();
    expect(formulaProblem(chain.pages[first]!, last, values)).toMatch(/trop d'autres formules/);
    // Read from the start, as the columns of a table are, each step is one more: the end is reached.
    for (let index = 0; index < 70; index++) readValue(chain.pages[first]!, named(chain, quote.id, `F${index}`), values);
    expect(readValue(chain.pages[first]!, last, values)).toBe(70);
  });

  it("gives nothing to a rollup that feeds on itself, instead of recursing without end", () => {
    const { records: base, quote, line, forwardId, mirrorId, first } = quotes();
    const [x, y] = [newId(), newId()];
    const records = applyOps(
      base,
      [
        { type: "property.create", id: x, databaseId: quote.id, name: "X", propertyType: "rollup", position: "c1", config: { relationId: mirrorId, targetId: y, aggregate: "sum" } },
        { type: "property.create", id: y, databaseId: line.id, name: "Y", propertyType: "rollup", position: "c1", config: { relationId: forwardId, targetId: x, aggregate: "sum" } },
      ],
      ctx,
    );
    const values = createValueContext(records, {}, NOW);
    const pose = Object.values(records.pages).find((page) => page.title === "Pose")!;
    expect(readValue(records.pages[first]!, records.properties[x]!, values)).toBe(0);
    expect(readValue(pose, records.properties[y]!, values)).toBe(0);
  });

  it("survives a rollup that reads itself through a relation of a database to itself", () => {
    const tasks = database("Tâches", []);
    const [parent, self] = [newId(), newId()];
    let records = applyOps(
      emptyRecords(),
      [
        ...tasks.ops,
        { type: "property.create", id: parent, databaseId: tasks.id, name: "Parent", propertyType: "relation", position: "b1", config: { databaseId: tasks.id } },
        { type: "property.create", id: self, databaseId: tasks.id, name: "Boucle", propertyType: "rollup", position: "b2", config: { relationId: parent, targetId: self, aggregate: "show" } },
        { type: "property.create", id: newId(), databaseId: tasks.id, name: "Lue", propertyType: "formula", position: "b3", config: { expression: 'prop("Boucle").length()' } },
      ],
      ctx,
    );
    const a = row(records, tasks.id, "A");
    const b = row(a.records, tasks.id, "B", { [parent]: [a.id] });
    records = applyOps(b.records, [{ type: "page.setProps", id: a.id, props: { [parent]: [b.id] } }], ctx);
    const values = createValueContext(records, {}, NOW);
    expect(readValue(records.pages[a.id]!, records.properties[self]!, values)).toBeNull();
    // A formula is handed the values of a "show" rollup one by one: that path must stop too.
    const read = named(records, tasks.id, "Lue");
    expect(readValue(records.pages[a.id]!, read, values)).toBe(1);
    expect(formulaProblem(records.pages[a.id]!, read, values)).toBeNull();
  });

  it("follows a chain of rollups that never comes back to itself", () => {
    const { records: base, quote, line, forwardId } = quotes();
    const records = applyOps(
      base,
      [{ type: "property.create", id: newId(), databaseId: line.id, name: "Montant du devis", propertyType: "rollup", position: "c1", config: { relationId: forwardId, targetId: named(base, quote.id, "Montant").id, aggregate: "sum" } }],
      ctx,
    );
    const pose = Object.values(records.pages).find((page) => page.title === "Pose")!;
    expect(readValue(pose, named(records, line.id, "Montant du devis"), createValueContext(records, {}, NOW))).toBe(2 * 450 + 8 * 55);
  });
});

describe("values computed again after a change", () => {
  // The same people throughout: other people start afresh.
  const people = {};
  /** Every rollup, formula and mirrored relation of both databases, as text. */
  const everything = (records: Records, values: ReturnType<typeof createValueContext>) =>
    Object.values(records.pages)
      .filter((page) => page.databaseId)
      .flatMap((page) =>
        propertiesOf(records, page.databaseId!)
          .filter((property) => property.type === "rollup" || property.type === "formula" || property.type === "relation")
          .map((property) => `${page.title}.${property.name}=${valueText(page, property, values)}`),
      )
      .sort();
  const cached = (values: ReturnType<typeof createValueContext>, key: string) => (values.memo as unknown as { values: Map<string, unknown> }).values.has(key);

  it("gives what a fresh context gives, whatever changed, and keeps what the change did not touch", () => {
    const { records: start, quote, line, forwardId, first, second } = quotes();
    const quantity = named(start, line.id, "Quantité").id;
    const amount = named(start, quote.id, "Montant").id;
    const lines = Object.values(start.pages).filter((page) => page.databaseId === line.id);
    const pose = lines.find((page) => page.title === "Pose")!.id;
    const elsewhere = newId();
    const steps: [string, Op[]][] = [
      ["a quantity", [{ type: "page.setProps", id: pose, props: { [quantity]: 9 } }]],
      ["a link moved to the other quote", [{ type: "page.setProps", id: pose, props: { [forwardId]: [second] } }]],
      ["a title shown through the relation", [{ type: "page.update", id: second, patch: { title: "Escalier Durand fils" } }]],
      ["a line put before the others", [{ type: "page.move", id: pose, parentId: line.id, position: "0" }]],
      ["a line in the trash", [{ type: "page.trash", id: pose }]],
      ["a line back", [{ type: "page.restore", id: pose }]],
      ["a new line", [{ type: "page.create", id: newId(), parentId: line.id, kind: "page", title: "Vernis", position: "z", props: { [quantity]: 1, [forwardId]: [first] } }]],
      // Keeping its position and its values: only the database it is in says it no longer counts.
      ["a line moved out of its database", [
        { type: "page.create", id: elsewhere, parentId: null, kind: "page", title: "Ailleurs", position: "zz" },
        { type: "page.move", id: pose, parentId: elsewhere, position: "0" },
      ]],
      ["a line moved back", [{ type: "page.move", id: pose, parentId: line.id, position: "0" }]],
    ];
    let records = start;
    let values = createValueContext(records, people, NOW);
    expect(everything(records, values)).toEqual(everything(records, createValueContext(records, people, NOW)));
    for (const [, ops] of steps) {
      records = applyOps(records, ops, ctx);
      values = nextValueContext(values, records, people, NOW);
      expect(everything(records, values)).toEqual(everything(records, createValueContext(records, people, NOW)));
    }

    // A quantity changed on a line of the first quote: the second keeps its amount without computing it again.
    const marches = lines.find((page) => page.title === "Marches")!.id;
    records = applyOps(records, [{ type: "page.setProps", id: marches, props: { [quantity]: 15 } }], ctx);
    const after = nextValueContext(values, records, people, NOW);
    expect(cached(after, `${first}:${amount}`)).toBe(true);
    expect(cached(after, `${second}:${amount}`)).toBe(false);
    expect(readValue(records.pages[second]!, named(records, quote.id, "Montant"), after)).toBe(15 * 90 + 9 * 55);
  });

  it("starts afresh on a change of schema, and the context it took over from still works", () => {
    const { records, quote, first } = quotes();
    const values = createValueContext(records, people, NOW);
    const amount = named(records, quote.id, "Montant");
    expect(readValue(records.pages[first]!, amount, values)).toBe(1340);
    const renamed = applyOps(records, [{ type: "property.update", id: named(records, quote.id, "Payé").id, patch: { name: "Réglé" } }], ctx);
    const next = nextValueContext(values, renamed, people, NOW);
    expect(cached(next, `${first}:${amount.id}`)).toBe(false);
    expect(readValue(records.pages[first]!, amount, values)).toBe(1340);
  });

  it("follows the clock by the minute, only for formulas that read it", () => {
    const table = database("Horloge", [{ name: "Heure", propertyType: "formula", config: { expression: "formatDate(now(), \"HH:mm\")" } }, { name: "Fixe", propertyType: "formula", config: { expression: "1 + 1" } }]);
    let records = applyOps(emptyRecords(), table.ops, ctx);
    const created = row(records, table.id, "Ligne");
    records = created.records;
    const clock = named(records, table.id, "Heure");
    const fixed = named(records, table.id, "Fixe");
    const at = (minutes: number) => new Date(2026, 11, 9, 15, minutes, 0);
    const values = createValueContext(records, people, at(30));
    const before = readValue(records.pages[created.id]!, clock, values);
    readValue(records.pages[created.id]!, fixed, values);
    const sameMinute = nextValueContext(values, records, people, new Date(at(30).getTime() + 20_000));
    expect(cached(sameMinute, `${created.id}:${clock.id}`)).toBe(true);
    const later = nextValueContext(sameMinute, records, people, at(31));
    expect(cached(later, `${created.id}:${clock.id}`)).toBe(false);
    expect(cached(later, `${created.id}:${fixed.id}`)).toBe(true);
    expect(readValue(records.pages[created.id]!, clock, later)).not.toBe(before);
  });
});

describe("formulas that read other formulas", () => {
  function chain(expressions: string[]) {
    const db = database("Calculs", [
      { name: "N", propertyType: "number" },
      ...expressions.map((expression, index) => ({ name: `F${index + 1}`, propertyType: "formula" as const, config: { expression } })),
    ]);
    const created = row(applyOps(emptyRecords(), db.ops, ctx), db.id, "Ligne");
    const records = applyOps(created.records, [{ type: "page.setProps", id: created.id, props: { [named(created.records, db.id, "N").id]: 3 } }], ctx);
    return { records, page: records.pages[created.id]!, formula: (index: number) => named(records, db.id, `F${index}`) };
  }

  it("computes a formula once, however many formulas read it", () => {
    // Each formula reads the previous one twice: 2^29 evaluations of the first one if nothing is remembered.
    const { records, page, formula } = chain(['prop("N")', ...Array.from({ length: 29 }, (_, index) => `prop("F${index + 1}") + prop("F${index + 1}")`)]);
    const values = createValueContext(records, {}, NOW);
    expect(readValue(page, formula(30), values)).toBe(3 * 2 ** 29);
    expect(readValue(page, formula(2), values)).toBe(6);
  });

  it("counts the formulas a formula reads against its own budget", () => {
    // About 140 000 steps: fine alone, too much twice over.
    const list = "[1,2,3,4,5,6,7,8,9]";
    const heavy = `${list}.map(${list}.map(${list}.map(${list}.map(${list}.map(1))))).length()`;
    const { records, page, formula } = chain([heavy, heavy, 'prop("F1") + prop("F2")']);
    const values = createValueContext(records, {}, NOW);
    expect(formulaProblem(page, formula(3), values)).toMatch(/trop de calculs/);
    // Running out while computing for another formula says nothing about the formula itself.
    expect(readValue(page, formula(1), values)).toBe(9);
    expect(formulaProblem(page, formula(2), values)).toBeNull();
  });

  it("charges a result remembered from another row as if it were computed again", () => {
    // F2 reads F1 on its own row; F1 alone fits in the budget, F1 twice over does not.
    const list = "[1,2,3,4,5,6,7,8,9]";
    const heavy = `${list}.map(${list}.map(${list}.map(${list}.map(${list}.map(1))))).length()`;
    const { records, page, formula } = chain([heavy, `prop("F1") + ${heavy}`]);
    // F1 computed first, then F2: the same verdict as F2 computed alone.
    const warm = createValueContext(records, {}, NOW);
    expect(readValue(page, formula(1), warm)).toBe(9);
    expect(formulaProblem(page, formula(2), warm)).toMatch(/trop de calculs/);
    expect(formulaProblem(page, formula(2), createValueContext(records, {}, NOW))).toMatch(/trop de calculs/);
  });

  it("keeps lists and related rows whole for the formula that reads them", () => {
    const { records, page, formula } = chain(["[3, 1, 2].sort()", 'prop("F1").first() + prop("F1").length()']);
    const values = createValueContext(records, {}, NOW);
    expect(readValue(page, formula(1), values)).toBe("1, 2, 3");
    expect(readValue(page, formula(2), values)).toBe(4);
  });
});

describe("changing a schema that already has rows", () => {
  function clients() {
    const db = database("Clients", [{ name: "Ville", propertyType: "text" }, { name: "CA", propertyType: "text" }]);
    let records = applyOps(emptyRecords(), db.ops, ctx);
    const city = named(records, db.id, "Ville");
    const revenue = named(records, db.id, "CA");
    const ids: string[] = [];
    for (const [title, town, amount, minute] of [["Dupont", "Lyon", "1 200,50 €", 1], ["Martin", "lyon", "abc", 2], ["Petit", "Nantes, Paris", "80", 3]] as const) {
      const added = row(records, db.id, title, { [city.id]: town, [revenue.id]: amount }, { ...ctx, now: `2026-12-06T10:0${minute}:00.000Z` });
      records = added.records;
      ids.push(added.id);
    }
    return { records, db, city, revenue, ids };
  }

  it("converts the values of every row when a type changes", () => {
    const { records, city, revenue, ids } = clients();
    const next = applyOps(
      records,
      [
        { type: "property.update", id: revenue.id, patch: { propertyType: "number" } },
        { type: "property.update", id: city.id, patch: { propertyType: "multi_select" } },
      ],
      ctx,
    );
    expect(ids.map((id) => next.pages[id]!.props[revenue.id])).toEqual([1200.5, undefined, 80]);
    const options = next.properties[city.id]!.config.options!;
    expect(options.map((option) => option.name)).toEqual(["Lyon", "Nantes", "Paris"]);
    expect(valueText(next.pages[ids[1]!]!, next.properties[city.id]!)).toBe("Lyon");
    expect(valueText(next.pages[ids[2]!]!, next.properties[city.id]!)).toBe("Nantes, Paris");

    // And back to text: nothing typed is lost on the way.
    const back = applyOps(next, [{ type: "property.update", id: city.id, patch: { propertyType: "text" } }], ctx);
    expect(ids.map((id) => back.pages[id]!.props[city.id])).toEqual(["Lyon", "Lyon", "Nantes, Paris"]);
  });

  it("removes a deleted option from the rows that used it", () => {
    const { records, city, ids } = clients();
    const selects = applyOps(records, [{ type: "property.update", id: city.id, patch: { propertyType: "multi_select" } }], ctx);
    const nantes = selects.properties[city.id]!.config.options!.find((option) => option.name === "Nantes")!;
    const next = applyOps(selects, [{ type: "option.delete", propertyId: city.id, optionId: nantes.id }], ctx);
    expect(valueText(next.pages[ids[2]!]!, next.properties[city.id]!)).toBe("Paris");
    expect(next.pages[ids[0]!]).toBe(selects.pages[ids[0]!]);
  });

  it("numbers existing rows by creation date, then each new row", () => {
    const { records, db, ids } = clients();
    const idProperty = newId();
    let next = applyOps(
      records,
      [{ type: "property.create", id: idProperty, databaseId: db.id, name: "N°", propertyType: "unique_id", position: "c1", config: { prefix: "CLI" } }],
      ctx,
    );
    expect(ids.map((id) => next.pages[id]!.props[idProperty])).toEqual([1, 2, 3]);
    const added = row(next, db.id, "Nouveau");
    next = added.records;
    expect(valueText(next.pages[added.id]!, next.properties[idProperty]!)).toBe("CLI-4");
    expect(next.properties[idProperty]!.config.next).toBe(5);
    // A number is given by the database, never chosen by whoever writes the row.
    expect(() => row(next, db.id, "Forcé", { [idProperty]: 99 })).toThrow(/cannot be written/);
  });

  it("gives every row a status and keeps options in the order people put them", () => {
    const db = database("Tâches", [{ name: "État", propertyType: "status" }]);
    let records = applyOps(emptyRecords(), db.ops, ctx);
    const status = named(records, db.id, "État");
    const task = row(records, db.id, "Peindre");
    records = task.records;
    expect(valueText(records.pages[task.id]!, status)).toBe("To do");
    records = applyOps(records, [{ type: "option.update", propertyId: status.id, optionId: "done", patch: { before: "todo" } }], ctx);
    expect(records.properties[status.id]!.config.options!.map((option) => option.id)).toEqual(["done", "todo", "in_progress"]);
    records = applyOps(records, [{ type: "option.update", propertyId: status.id, optionId: "done", patch: { before: null, name: "Fini" } }], ctx);
    expect(records.properties[status.id]!.config.options!.map((option) => option.name)).toEqual(["To do", "In progress", "Fini"]);
  });
});

describe("views", () => {
  function tasks() {
    const db = database("Tâches", [
      { name: "État", propertyType: "status" },
      { name: "Date", propertyType: "date" },
      { name: "Heures", propertyType: "number" },
      { name: "Fait", propertyType: "checkbox" },
    ]);
    let records = applyOps(emptyRecords(), db.ops, ctx);
    const p = (name: string) => named(records, db.id, name);
    const data: [string, string, string | null, number | null, boolean][] = [
      ["Devis", "done", "2026-12-09", 2, true],
      ["Commande", "in_progress", "2026-12-12", 1.5, false],
      ["Pose", "todo", "2026-12-21", 8, false],
      ["Facture", "todo", null, null, false],
    ];
    for (const [title, state, day, hours, done] of data) {
      records = row(records, db.id, title, {
        [p("État").id]: state,
        ...(day ? { [p("Date").id]: { start: day } } : {}),
        ...(hours !== null ? { [p("Heures").id]: hours } : {}),
        [p("Fait").id]: done,
      }).records;
    }
    const rows = Object.values(records.pages).filter((page): page is Page => page.databaseId === db.id);
    return { records, db, rows, p };
  }

  it("filters dates relative to today", () => {
    const { records, rows, p } = tasks();
    const properties = records.properties;
    const values = createValueContext(records, {}, NOW);
    const titles = (operator: "eq" | "gt" | "lt" | "is_empty", value?: PropValue) =>
      rows
        .filter((item) => matchesFilter(item, { combinator: "and", conditions: [{ propertyId: p("Date").id, operator, value }] }, properties, values))
        .map((item) => item.title);
    expect(resolveDays("@this_week", NOW)).toEqual({ start: "2026-12-07", end: "2026-12-13" });
    expect(titles("eq", "@today")).toEqual(["Devis"]);
    expect(titles("eq", "@this_week")).toEqual(["Devis", "Commande"]);
    expect(titles("gt", "@this_week")).toEqual(["Pose"]);
    expect(titles("lt", "@tomorrow")).toEqual(["Devis"]);
    expect(titles("is_empty")).toEqual(["Facture"]);
  });

  it("nests filter groups", () => {
    const { records, rows, p } = tasks();
    const filter = {
      combinator: "or" as const,
      conditions: [
        { propertyId: p("Fait").id, operator: "eq" as const, value: true },
        { combinator: "and" as const, conditions: [{ propertyId: p("État").id, operator: "eq" as const, value: "todo" }, { propertyId: p("Heures").id, operator: "gte" as const, value: 8 }] },
      ],
    };
    expect(rows.filter((item) => matchesFilter(item, filter, records.properties)).map((item) => item.title)).toEqual(["Devis", "Pose"]);
  });

  it("groups rows by option, in the order of the options, empty groups included", () => {
    const { records, rows, p } = tasks();
    const groups = groupRows(rows, p("État"), createValueContext(records));
    expect(groups.map((group) => [group.key, group.rows.map((item) => item.title)])).toEqual([
      ["todo", ["Pose", "Facture"]],
      ["in_progress", ["Commande"]],
      ["done", ["Devis"]],
    ]);
    expect(groups[0]!.value).toBe("todo");
    const done = groupRows(rows, p("Fait"));
    expect(done.map((group) => [group.value, group.rows.length])).toEqual([[false, 3], [true, 1]]);
  });

  it("sorts by several properties, empty values last whatever the direction", () => {
    const { records, rows, p } = tasks();
    const titles = (sorts: { propertyId: string; direction: "asc" | "desc" }[]) => sortRows(rows, sorts, records.properties, createValueContext(records)).map((item) => item.title);
    expect(titles([{ propertyId: p("Heures").id, direction: "asc" }])).toEqual(["Commande", "Devis", "Pose", "Facture"]);
    expect(titles([{ propertyId: p("Heures").id, direction: "desc" }])).toEqual(["Pose", "Devis", "Commande", "Facture"]);
    expect(titles([{ propertyId: p("État").id, direction: "asc" }, { propertyId: p("Nom").id, direction: "desc" }])).toEqual(["Pose", "Facture", "Commande", "Devis"]);
    expect(titles([{ propertyId: p("Nom").id, direction: "asc" }])).toEqual(["Commande", "Devis", "Facture", "Pose"]);
    expect(titles([])).toEqual(["Devis", "Commande", "Pose", "Facture"]);
  });

  it("orders text without regard to case or accents, and numbers inside it by value", () => {
    const db = database("Pièces", []);
    let records = applyOps(emptyRecords(), db.ops, ctx);
    for (const title of ["étagère 10", "Etagère 2", "établi", "Banc"]) records = row(records, db.id, title).records;
    const rows = Object.values(records.pages).filter((page) => page.databaseId === db.id);
    const sorted = sortRows(rows, [{ propertyId: named(records, db.id, "Nom").id, direction: "asc" }], records.properties);
    expect(sorted.map((item) => item.title)).toEqual(["Banc", "établi", "Etagère 2", "étagère 10"]);
  });

  it("reads each value once per row when sorting", () => {
    const { records, rows, p } = tasks();
    let reads = 0;
    const counted = Array.from({ length: 50 }, (_, index) => {
      const source = rows[index % rows.length]!;
      const props = { ...source.props, [p("Heures").id]: (index * 7) % 50 };
      return Object.defineProperty({ ...source, id: `row-${index}` }, "props", { get: () => (reads++, props) });
    });
    const sorted = sortRows(counted, [{ propertyId: p("Heures").id, direction: "asc" }], records.properties, createValueContext(records));
    expect(reads).toBe(counted.length);
    expect(sorted.map((item) => item.props[p("Heures").id])).toEqual(Array.from({ length: 50 }, (_, index) => index));
  });

  it("builds a number format once, not at every number", () => {
    const expected = [1, 2, 3, 4].map((value) => new Intl.NumberFormat("fr-FR", { style: "percent", maximumFractionDigits: 2 }).format(value / 8));
    const built = vi.spyOn(Intl, "NumberFormat");
    expect([1, 2, 3, 4].map((value) => formatNumber(value / 8, { numberFormat: "percent" }, "fr-FR"))).toEqual(expected);
    expect(built.mock.calls.length).toBeLessThanOrEqual(1);
    built.mockRestore();
  });

  it("computes column footers", () => {
    const { rows, p } = tasks();
    expect(calculate(rows, p("Heures"), "sum")).toBe(new Intl.NumberFormat(undefined, { maximumFractionDigits: 10 }).format(11.5));
    expect(calculate(rows, p("Heures"), "count_empty")).toBe("1");
    expect(calculate(rows, p("Heures"), "median")).toBe("2");
    expect(calculate(rows, p("Fait"), "checked")).toBe("1");
    expect(calculate(rows, p("Date"), "latest")).toBe("2026-12-21");
  });
});

describe("views of a linked block", () => {
  function linked() {
    const db = database("Chantiers", []);
    const link = newId();
    const [first, second] = [newId(), newId()];
    const records = applyOps(
      emptyRecords(),
      [
        ...db.ops,
        { type: "view.create", id: first, databaseId: db.id, linkId: link, name: "Table", viewType: "table", position: "a1" },
        { type: "view.create", id: second, databaseId: db.id, linkId: link, name: "Tableau", viewType: "board", position: "a2" },
      ],
      ctx,
    );
    return { records, db, link, first, second };
  }

  it("keeps the views of a block apart from those of the database", () => {
    const { records, db, link } = linked();
    const all = viewsOf(records, db.id);
    expect(all).toHaveLength(3);
    expect(viewsOfLink(all, null).map((view) => view.name)).toEqual(["Table"]);
    expect(viewsOfLink(all, link).map((view) => view.name)).toEqual(["Table", "Tableau"]);
    expect(viewsOfLink(all, newId())).toEqual([]);
  });

  it("counts a view recorded before links existed as one of the database", () => {
    const { records, db } = linked();
    const [own] = viewsOfLink(viewsOf(records, db.id), null);
    const { linkId: _linkId, ...legacy } = own!;
    expect(viewsOfLink([legacy as View], null)).toHaveLength(1);
  });

  it("leaves the database and each block at least one view", () => {
    const { records, db, first, second } = linked();
    const own = viewsOfLink(viewsOf(records, db.id), null)[0]!;
    // Two other views exist, but they belong to the block: the database would be left with none.
    expect(() => applyOps(records, [{ type: "view.delete", id: own.id }], ctx)).toThrow(OpError);
    const next = applyOps(records, [{ type: "view.delete", id: second }], ctx);
    expect(viewsOf(next, db.id).map((view) => view.id)).not.toContain(second);
    expect(() => applyOps(next, [{ type: "view.delete", id: first }], ctx)).toThrow(OpError);
  });

  it("accepts a link and the table grouping settings in operations", () => {
    const id = newId();
    const created = opSchema.safeParse({ type: "view.create", id, databaseId: newId(), linkId: newId(), name: "Table", viewType: "table", position: "a1" });
    expect(created.success).toBe(true);
    expect(opSchema.safeParse({ type: "view.create", id, databaseId: newId(), linkId: "pas-un-id", name: "Table", viewType: "table", position: "a1" }).success).toBe(false);
    const grouped = opSchema.safeParse({ type: "view.update", id, patch: { config: { groupBy: newId(), hideEmptyGroups: true, hiddenGroups: ["todo"] } } });
    expect(grouped.success).toBe(true);
    expect(opSchema.safeParse({ type: "view.update", id, patch: { config: { hideEmptyGroups: "oui" } } }).success).toBe(false);
  });
});

describe("access to a page", () => {
  const pages: Record<string, Pick<Page, "parentId" | "access">> = {
    root: { parentId: null, access: null },
    private: { parentId: "root", access: { restricted: true, grants: { paul: "read" } } },
    inside: { parentId: "private", access: null },
    shared: { parentId: null, access: { restricted: false, grants: { guest: "write", paul: "none" } } },
    handbook: { parentId: null, access: { restricted: false, members: "read", grants: { lea: "comment", guest: "full" } } },
    chapter: { parentId: "handbook", access: null },
    draft: { parentId: "handbook", access: { restricted: false, members: "write", grants: {} } },
  };
  const access = (page: string, user: string, role: "owner" | "admin" | "member" | "guest") => resolveAccess((id) => pages[id], page, user, role);

  it("inherits from the closest page that says something about the person", () => {
    expect(access("root", "anne", "member")).toBe("full");
    expect(access("inside", "anne", "member")).toBe("none");
    expect(access("inside", "paul", "member")).toBe("read");
    expect(access("shared", "paul", "member")).toBe("none");
    expect(access("inside", "anne", "admin")).toBe("admin");
  });

  it("gives members the level a page sets for all of them, unless they are named", () => {
    expect(access("chapter", "anne", "member")).toBe("read");
    expect(access("chapter", "lea", "member")).toBe("comment");
    expect(access("draft", "anne", "member")).toBe("write");
    // The closest page decides: a level for every member there wins over a name further up.
    expect(access("draft", "lea", "member")).toBe("write");
    // Guests are not members: a level for every member gives them nothing.
    expect(access("chapter", "nobody", "guest")).toBe("none");
  });

  it("orders the levels, and never lets a guest share", () => {
    expect(access("chapter", "guest", "guest")).toBe("write");
    expect([canRead, canComment, canWrite, canShare].map((can) => can("comment"))).toEqual([true, true, false, false]);
    expect([canRead, canComment, canWrite, canShare].map((can) => can("full"))).toEqual([true, true, true, true]);
    expect(canRead("none")).toBe(false);
  });

  it("gives guests nothing but what was shared with them", () => {
    expect(access("root", "guest", "guest")).toBe("none");
    expect(access("shared", "guest", "guest")).toBe("write");
    expect(access("inside", "guest", "guest")).toBe("none");
  });
});

describe("CSV text", () => {
  it("keeps a spreadsheet from running a cell as a formula, and reads it back as it was", () => {
    const texts = ["=1+1", "+33 6 12", "-moins", "@SOMME(A1)", "\tonglet", "'=déjà protégé", "''+deux", "texte", "", "'apostrophe seule", "1-2"];
    const protectedTexts = texts.map(protectCell);
    expect(protectedTexts.slice(0, 4)).toEqual(["'=1+1", "'+33 6 12", "'-moins", "'@SOMME(A1)"]);
    expect(protectedTexts.every((text) => !/^[=+\-@\t\r]/.test(text))).toBe(true);
    expect(protectedTexts.slice(7)).toEqual(["texte", "", "'apostrophe seule", "1-2"]);
    for (const separator of [";", ","]) {
      const [line] = parseCsv(csvRow([...protectedTexts, "-12,5"], separator) + "\r\n");
      expect(line!.slice(0, -1).map(unprotectCell)).toEqual(texts);
      // A number is written as is: a spreadsheet reads a negative number as a number, nothing more.
      expect(line!.at(-1)).toBe("-12,5");
    }
  });
});
