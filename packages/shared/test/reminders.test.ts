import { describe, expect, it } from "vitest";
import { applyOps, createDatabaseOps, emptyRecords, newId, positionBetween, reminderAt, zonedTime, type DateValue, type OpContext } from "../src";
import { opSchema } from "../src/ops";

const alice: OpContext = { workspaceId: newId(), userId: "alice", now: "2026-12-08T10:00:00.000Z" };
const bob: OpContext = { ...alice, userId: "bob" };

describe("when a reminder is due", () => {
  it("reminds a day at 9:00 where it was set, summer time included", () => {
    expect(zonedTime("2026-12-10", 9, "Europe/Paris")!.toISOString()).toBe("2026-12-10T08:00:00.000Z");
    expect(zonedTime("2026-07-10", 9, "Europe/Paris")!.toISOString()).toBe("2026-07-10T07:00:00.000Z");
    expect(zonedTime("2026-12-10", 9, "America/New_York")!.toISOString()).toBe("2026-12-10T14:00:00.000Z");
    // The days summer time starts and ends: 9:00 is still 9:00.
    expect(zonedTime("2026-03-29", 9, "Europe/Paris")!.toISOString()).toBe("2026-03-29T07:00:00.000Z");
    expect(zonedTime("2026-10-25", 9, "Europe/Paris")!.toISOString()).toBe("2026-10-25T08:00:00.000Z");
    expect(zonedTime("pas une date", 9, "Europe/Paris")).toBeNull();
  });

  it("counts back from the time of a date, or from 9:00 on its day", () => {
    expect(reminderAt({ start: "2026-12-10" }, { before: 24 * 60, timeZone: "Europe/Paris" })!.toISOString()).toBe("2026-12-09T08:00:00.000Z");
    expect(reminderAt({ start: "2026-12-10T15:30:00.000Z", includeTime: true }, { before: 30, timeZone: "Europe/Paris" })!.toISOString()).toBe("2026-12-10T15:00:00.000Z");
    // The day before a change of summer time is still at 9:00, either way.
    expect(reminderAt({ start: "2026-03-29" }, { before: 24 * 60, timeZone: "Europe/Paris" })!.toISOString()).toBe("2026-03-28T08:00:00.000Z");
    expect(reminderAt({ start: "2026-10-25" }, { before: 24 * 60, timeZone: "Europe/Paris" })!.toISOString()).toBe("2026-10-24T07:00:00.000Z");
    expect(reminderAt({ start: "2026-04-02" }, { before: 7 * 24 * 60, timeZone: "Europe/Paris" })!.toISOString()).toBe("2026-03-26T08:00:00.000Z");
  });
});

describe("a reminder on a date property", () => {
  function setup() {
    const created = createDatabaseOps({ parentId: null, position: positionBetween(null, null), title: "Tâches", titlePropertyName: "Nom", viewName: "Table" });
    const due = newId();
    const row = newId();
    const records = applyOps(
      emptyRecords(),
      [
        ...created.ops,
        { type: "property.create", id: due, databaseId: created.databaseId, name: "Échéance", propertyType: "date", position: "b0" },
        { type: "page.create", id: row, parentId: created.databaseId, kind: "page", title: "Relancer", position: "a0" },
      ],
      alice,
    );
    const set = (value: DateValue, ctx = alice) => (current: typeof records) => applyOps(current, [{ type: "page.setProps", id: row, props: { [due]: value } }], ctx);
    const read = (current: typeof records) => current.pages[row]!.props[due] as DateValue;
    return { records, set, read };
  }
  const paris = { timeZone: "Europe/Paris" };

  it("is for whoever sets it, whatever the operation says, and stays theirs when someone else moves the date", () => {
    const { records, set, read } = setup();
    let current = set({ start: "2026-12-10", reminder: { before: 0, ...paris, by: "mallory" } })(records);
    expect(read(current).reminder).toEqual({ before: 0, timeZone: "Europe/Paris", by: "alice" });
    current = set({ start: "2026-12-11", reminder: { before: 0, ...paris, by: "alice" } }, bob)(current);
    expect(read(current).reminder?.by).toBe("alice");
    // Changing the reminder itself makes it the reminder of whoever changed it.
    current = set({ start: "2026-12-11", reminder: { before: 24 * 60, ...paris } }, bob)(current);
    expect(read(current).reminder?.by).toBe("bob");
    current = set({ start: "2026-12-11" }, bob)(current);
    expect(read(current).reminder).toBeUndefined();
  });

  it("takes only the reminders offered, in a known time zone", () => {
    const { records, set } = setup();
    expect(() => set({ start: "2026-12-10", reminder: { before: 5, ...paris } })(records)).toThrow(/offered/);
    expect(() => set({ start: "2026-12-10T10:00:00.000Z", includeTime: true, reminder: { before: 5, ...paris } })(records)).not.toThrow();
    expect(() => set({ start: "2026-12-10", reminder: { before: 0, timeZone: "Mars/Olympus" } })(records)).toThrow(/time zone/);
    expect(opSchema.safeParse({ type: "page.setProps", id: newId(), props: { [newId()]: { start: "2026-12-10", reminder: { before: -1, timeZone: "UTC" } } } }).success).toBe(false);
  });
});
