import { groupRows, isIdList, NO_GROUP, positionBetween, type ID, type Op, type Page, type PropValue, type Property, type RowGroup, type ValueContext, type View } from "@app/shared";
import { t } from "../i18n";
import { cx } from "../ui";
import { Tag } from "./editors";

/** Whether a row can sit in several groups at once: one per value it holds. */
const holdsSeveral = (property: Property) => property.type === "multi_select" || property.type === "person" || property.type === "relation";

/** The groups of a property, named the way the interface reads them. */
export function namedGroups(rows: Page[], property: Property, values: ValueContext): RowGroup[] {
  return groupRows(rows, property, values, { none: t("Sans {name}", { name: property.name.toLowerCase() }), yes: t("Cochée"), no: t("Non cochée") });
}

/**
 * The groups a view shows, in order. Those the person hid are left out; the "no value" group only
 * shows when it holds rows; a table may also leave out every empty group.
 */
export function shownGroups(view: View, property: Property, groups: RowGroup[]): RowGroup[] {
  const hidden = new Set(view.config.hiddenGroups ?? []);
  const hideEmpty = view.type === "table" && view.config.hideEmptyGroups === true;
  return groups.filter((group) => {
    if (hidden.has(group.key)) return false;
    if (group.rows.length > 0) return true;
    return !hideEmpty && (group.key !== NO_GROUP || property.type === "checkbox");
  });
}

export function GroupLabel({ group, property }: { group: RowGroup; property: Property }) {
  if (group.color) return <Tag option={{ name: group.label, color: group.color }} dot={property.type === "status"} />;
  return <span className={cx("min-w-0 truncate text-sm font-medium", group.key === NO_GROUP && "text-muted")}>{group.label || t("Sans titre")}</span>;
}

/** The values a new row needs to be born in a group. */
export function groupDefaults(property: Property, group: RowGroup): Record<ID, PropValue> {
  return group.value !== undefined && group.value !== null && group.value !== false ? { [property.id]: group.value } : {};
}

export interface RowDrop {
  databaseId: ID;
  row: Page;
  /** The rows of the place the row lands in, in the order they are shown. */
  siblings: Page[];
  /** The row it lands before, or null for the end. */
  before: ID | null;
  /** Whether rows keep the order they are arranged in by hand (no sort decides it). */
  ordered: boolean;
  /** Set when the view is grouped: the property, the group the row was taken from and the one it lands in. */
  grouping?: { property: Property; from: string; to: RowGroup };
}

/**
 * What dropping a row somewhere writes: the value of the group it lands in, and its place among
 * the rows there. Returns null when that group is computed and cannot receive a row.
 */
export function dropOps({ databaseId, row, siblings, before, ordered, grouping }: RowDrop): Op[] | null {
  const ops: Op[] = [];
  if (grouping && grouping.to.key !== grouping.from) {
    const { property, from, to } = grouping;
    if (to.value === undefined) return null;
    let value = to.value;
    if (holdsSeveral(property)) {
      // A row in several groups leaves the one it was dragged from, and keeps the others.
      const current = row.props[property.id];
      const kept = (isIdList(current) ? current : []).filter((id) => id !== from && id !== to.key);
      value = to.key === NO_GROUP ? (kept.length ? kept : null) : [...kept, to.key];
    }
    ops.push({ type: "page.setProps", id: row.id, props: { [property.id]: value } });
  }
  if (ordered) {
    const list = siblings.filter((item) => item.id !== row.id);
    const found = before ? list.findIndex((item) => item.id === before) : -1;
    const index = found === -1 ? list.length : found;
    const previous = list[index - 1]?.position ?? null;
    const next = list[index]?.position ?? null;
    const sameGroup = !grouping || grouping.to.key === grouping.from;
    const inPlace = sameGroup && (previous === null || previous < row.position) && (next === null || row.position < next);
    if (!inPlace && (previous === null || next === null || previous < next)) {
      ops.push({ type: "page.move", id: row.id, parentId: databaseId, position: positionBetween(previous, next) });
    }
  }
  return ops;
}
