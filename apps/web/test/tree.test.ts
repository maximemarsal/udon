import { newId, type ID, type Page } from "@app/shared";
import { beforeAll, describe, expect, it, vi } from "vitest";

let tree: typeof import("../src/collab/treeMove");
let hooks: typeof import("../src/lib/hooks");

// The modules read the browser as they load.
beforeAll(async () => {
  vi.stubGlobal("window", { location: { protocol: "http:", host: "test.localhost" }, addEventListener: () => {} });
  vi.stubGlobal("document", { documentElement: {} });
  vi.stubGlobal("navigator", { language: "fr-FR" });
  [tree, hooks] = await Promise.all([import("../src/collab/treeMove"), import("../src/lib/hooks")]);
});

const workspaceId = newId();

function page(title: string, position: string, fields: Partial<Page> = {}): Page {
  return {
    id: newId(),
    workspaceId,
    parentId: null,
    databaseId: null,
    kind: "page",
    title,
    icon: null,
    cover: null,
    access: null,
    props: {},
    position,
    createdAt: "2026-12-01T10:00:00.000Z",
    createdBy: "alice",
    updatedAt: "2026-12-01T10:00:00.000Z",
    updatedBy: "alice",
    deletedAt: null,
    seq: 1,
    ...fields,
  };
}

// What a person may hold: their pages, one shared with them alone under a page they cannot see,
// and the sub-page of a database row, whose row is loaded only with its database.
const notes = page("Notes", "a0");
const plan = page("Plan", "a0", { parentId: notes.id });
const shared = page("Devis partagé", "a1", { parentId: newId(), access: { restricted: false, grants: { bruno: "write" }, publicToken: null } });
const underRow = page("Compte rendu", "a0", { parentId: newId() });
const trashed = page("Ancien", "a2", { deletedAt: "2026-12-02T10:00:00.000Z" });
const pages: Record<ID, Page> = Object.fromEntries([notes, plan, shared, underRow, trashed].map((item) => [item.id, item]));

describe("the sidebar tree", () => {
  it("lists a page under its parent, at the top when shared on its own, and leaves out what belongs to a row", () => {
    const { listedUnder, ROOT } = hooks;
    expect(listedUnder(pages, notes)).toBe(ROOT);
    expect(listedUnder(pages, plan)).toBe(notes.id);
    expect(listedUnder(pages, shared)).toBe(ROOT);
    expect(listedUnder(pages, underRow)).toBeNull();
    expect(listedUnder(pages, trashed)).toBeNull();
  });

  it("drops next to a page among the pages shown around it, not under its hidden parent", () => {
    const { dropOn, moveOp } = tree;
    const shown = new Map<string, Page[]>([
      [hooks.ROOT, [notes, shared]],
      [notes.id, [plan]],
    ]);
    const drop = dropOn({ pages, tree: shown, dragged: plan, target: shared, place: "after", depth: 0, isOpen: false });
    expect(drop).toMatchObject({ parentId: null, beforeId: null });
    expect(moveOp(shown, plan, drop!.parentId, drop!.beforeId)).toMatchObject({ type: "page.move", id: plan.id, parentId: null });
    expect(dropOn({ pages, tree: shown, dragged: plan, target: shared, place: "before", depth: 0, isOpen: false })).toMatchObject({ parentId: null, beforeId: shared.id });
  });
});
