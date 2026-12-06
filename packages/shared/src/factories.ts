import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import type { Op } from "./ops";
import type { ID } from "./types";

export function newId(): ID {
  return crypto.randomUUID();
}

/** A position strictly between two siblings. Pass `null` for "before the first" or "after the last". */
export function positionBetween(before: string | null | undefined, after: string | null | undefined): string {
  const a = before ?? null;
  const b = after ?? null;
  // Two clients can generate the same key concurrently; ordering then falls back to the id.
  if (a !== null && b !== null && a >= b) return generateKeyBetween(a, null);
  return generateKeyBetween(a, b);
}

export function positionsAfter(last: string | null | undefined, count: number): string[] {
  return generateNKeysBetween(last ?? null, null, count);
}

export interface NewDatabase {
  databaseId: ID;
  titlePropertyId: ID;
  viewId: ID;
  ops: Op[];
}

/** A database is always born with a title property and one table view. */
export function createDatabaseOps(input: {
  parentId: ID | null;
  position: string;
  title?: string;
  titlePropertyName: string;
  viewName: string;
  extraProperties?: { name: string; propertyType: Extract<Op, { type: "property.create" }>["propertyType"] }[];
}): NewDatabase {
  const databaseId = newId();
  const titlePropertyId = newId();
  const viewId = newId();
  const extras = input.extraProperties ?? [];
  const positions = positionsAfter(null, extras.length + 1);
  const ops: Op[] = [
    {
      type: "page.create",
      id: databaseId,
      parentId: input.parentId,
      kind: "database",
      title: input.title ?? "",
      position: input.position,
    },
    {
      type: "property.create",
      id: titlePropertyId,
      databaseId,
      name: input.titlePropertyName,
      propertyType: "title",
      position: positions[0]!,
    },
    ...extras.map(
      (extra, index): Op => ({
        type: "property.create",
        id: newId(),
        databaseId,
        name: extra.name,
        propertyType: extra.propertyType,
        position: positions[index + 1]!,
      }),
    ),
    {
      type: "view.create",
      id: viewId,
      databaseId,
      name: input.viewName,
      viewType: "table",
      position: positionBetween(null, null),
    },
  ];
  return { databaseId, titlePropertyId, viewId, ops };
}
