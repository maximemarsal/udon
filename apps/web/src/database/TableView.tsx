import { calculate, calculationsFor, canGroupBy, nestRows, roleProperty, type Calculation, type ID, type NestedRow, type Page, type Property, type PropertyConfig, type PropertyType, type RowGroup, type SortDirection, type ValueContext, type ViewPropertySetting } from "@app/shared";
import {
  closestCenter,
  DndContext,
  DragOverlay,
  pointerWithin,
  useDraggable,
  useDroppable,
  type CollisionDetection,
  type DragMoveEvent,
  type Modifier,
} from "@dnd-kit/core";
import { ArrowDown, ArrowUp, ChevronRight, Copy, EyeOff, FileText, GripVertical, ListTree, Maximize2, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { DropdownMenu, Popover } from "radix-ui";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { plural, t } from "../i18n";
import { useLocalStorage } from "../lib/hooks";
import { duplicatePage } from "../collab/duplicate";
import { useRowEditors } from "../lib/presence";
import { mutate, notify } from "../lib/store";
import { cx, IconButton, menuItem, panel } from "../ui";
import { EditorsMark, opensEditor, PropertyValue, startsOnTyping } from "./cells";
import { useHandleSensors } from "./drag";
import { dropOps, groupDefaults, GroupLabel, namedGroups, shownGroups } from "./grouping";
import { calculationLabels, formatDay, newPropertyOp, propertyMeta, writeValue } from "./meta";
import { PropertyMenu, TypeList, type ViewActions } from "./PropertyMenu";
import { useVisibleSpan, useVisibleWidth } from "./window";
import type { ViewProps } from "./DatabaseView";

const GUTTER = 32;
const MIN_WIDTH = 80;
/** Every line has the same height, so where a line sits is arithmetic: only those on screen are drawn. */
const ROW_HEIGHT = 34;
const GROUP_HEIGHT = 42;
/** Lines are drawn this far beyond the screen, so that scrolling never shows a blank. */
const MARGIN = 500;

/** A row being moved only goes up or down. */
const vertical: Modifier = ({ transform }) => ({ ...transform, x: 0 });
/** The line under the pointer when there is one, the nearest otherwise (the pointer left the table sideways). */
const collisions: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length > 0 ? hits : closestCenter(args);
};
const defaultWidth = (property: Property) => (property.type === "title" ? 300 : property.type === "checkbox" ? 120 : 190);

type Column = ViewPropertySetting & { property: Property };

/** One line of the table body. A row grouped by a property that holds several values has one line per group. */
interface RowItem {
  kind: "row";
  id: string;
  top: number;
  row: Page;
  group: RowGroup | null;
  index: number;
  /** Sub-items: how deep the row sits, how many hang from it, and whether they show. */
  depth: number;
  children: number;
  open: boolean;
}
interface GroupItem {
  kind: "group";
  id: string;
  top: number;
  group: RowGroup;
  open: boolean;
}
interface AddItem {
  kind: "add";
  id: string;
  top: number;
  group: RowGroup | null;
}
type Item = RowItem | GroupItem | AddItem;

const heightOf = (item: Item) => (item.kind === "group" ? GROUP_HEIGHT : ROW_HEIGHT);

/**
 * Stacks the lines of the body: rows, then the line that adds one; or the same under the name of each
 * group. With sub-items, `nest` puts each row under its parent.
 */
function layOut(
  rows: Page[],
  groups: RowGroup[] | null,
  collapsed: ReadonlySet<string>,
  canAdd: boolean,
  nest: ((rows: Page[]) => NestedRow[]) | null,
  expanded: ReadonlySet<ID>,
): { items: Item[]; height: number } {
  const items: Item[] = [];
  let top = 0;
  let index = 0;
  const stack = (list: Page[], group: RowGroup | null, addable: boolean) => {
    for (const { row, depth, children } of nest ? nest(list) : list.map((row) => ({ row, depth: 0, children: 0 }))) {
      items.push({ kind: "row", id: group ? `${row.id}|${group.key}` : row.id, top, row, group, index: index++, depth, children, open: expanded.has(row.id) });
      top += ROW_HEIGHT;
    }
    if (!addable) return;
    items.push({ kind: "add", id: `add|${group?.key ?? ""}`, top, group });
    top += ROW_HEIGHT;
  };
  if (!groups) stack(rows, null, canAdd);
  for (const group of groups ?? []) {
    const open = !collapsed.has(group.key);
    items.push({ kind: "group", id: `group|${group.key}`, top, group, open });
    top += GROUP_HEIGHT;
    // A computed group cannot receive a row, whether new or dropped.
    if (open) stack(group.rows, group, canAdd && group.value !== undefined);
  }
  return { items, height: top };
}

/** The calculation a column shows, when the one chosen still suits its type. */
function calculationOf(property: Property, chosen: Record<ID, Calculation>): Calculation | null {
  const calculation = chosen[property.id];
  return calculation && calculationsFor(property).includes(calculation) ? calculation : null;
}

function calculated(rows: Page[], property: Property, calculation: Calculation, values: ValueContext): string {
  const result = calculate(rows, property, calculation, values);
  return calculation === "earliest" || calculation === "latest" ? formatDay(result) : result;
}

interface CellRef {
  /** The line: a row may have several, one per group it is in. */
  id: string;
  prop: ID;
}

/** Where a dragged row would land. */
interface Target {
  group: RowGroup | null;
  /** The row it lands before, or null for the end. */
  before: ID | null;
  /** Where to draw the line that shows the place, or null when only the group matters. */
  line: number | null;
}

/** What a line asks of the table. The object never changes, so a line is only drawn again when it has to. */
interface RowActions {
  edit(id: string, prop: ID, editing: boolean): void;
  tab(id: string, prop: ID, backwards: boolean): void;
  open(rowId: ID): void;
  trash(rowId: ID): void;
  /** Sub-items: shows or hides those of a row, and adds one under it. */
  toggle(rowId: ID): void;
  addChild(rowId: ID): void;
}

export function TableView({ database, view, db, rows, columns: allColumns, values, canEdit, canShape, embedded, update, openRow, addRow, fresh, onFreshHandled, onFilter }: ViewProps) {
  const columns = useMemo(() => allColumns.filter((column) => column.visible), [allColumns]);
  const [active, setActive] = useState<CellRef | null>(null);
  const [editing, setEditing] = useState<{ seed: string | null } | null>(null);
  const [dragWidth, setDragWidth] = useState<{ id: ID; width: number } | null>(null);
  const body = useRef<HTMLDivElement>(null);

  const widths = useMemo(() => columns.map((column) => (dragWidth?.id === column.id ? dragWidth.width : (column.width ?? defaultWidth(column.property)))), [columns, dragWidth]);
  const totalWidth = GUTTER + widths.reduce((sum, width) => sum + width, 0) + 44;
  // Where each column starts, from the left edge of the table.
  const offsets = useMemo(() => {
    let left = GUTTER;
    return widths.map((width) => ((left += width), left - width));
  }, [widths]);

  const sorts = view.config.sorts ?? [];
  const sorted = sorts.length > 0;
  const chosen = view.config.groupBy ? db.propertiesById[view.config.groupBy] : undefined;
  const grouping = chosen && canGroupBy(chosen) ? chosen : undefined;
  const groups = useMemo(() => (grouping ? shownGroups(view, grouping, namedGroups(rows, grouping, values)) : null), [view, grouping, rows, values]);
  // Folding a group is a way of reading, not a setting of the view: each person keeps their own.
  const [collapsed, setCollapsed] = useLocalStorage<string[]>(`collapsed.${view.id}`, []);
  // Sub-items sit under their parent, folded until opened: like groups, each person keeps their own.
  const parent = roleProperty(db.properties, "parent");
  const [expandedList, setExpanded] = useLocalStorage<string[]>(`expanded.${view.id}`, []);
  const expanded = useMemo(() => new Set(expandedList), [expandedList]);
  const nest = useMemo(() => (parent ? (list: Page[]) => nestRows(list, parent, expanded, values) : null), [parent, expanded, values]);
  const { items, height } = useMemo(() => layOut(rows, groups, new Set(collapsed), canEdit, nest, expanded), [rows, groups, collapsed, canEdit, nest, expanded]);
  const lines = useMemo(() => items.filter((item) => item.kind === "row"), [items]);
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);

  const [dragging, setDragging] = useState<RowItem | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const span = useVisibleSpan(body, MARGIN);
  // Across as well: a table of many properties only draws the cells of the columns on screen.
  const grid = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const across = useVisibleWidth(grid, scroller, MARGIN);
  const first = Math.max(0, offsets.findLastIndex((left) => left <= across.left));
  const after = offsets.findIndex((left) => left >= across.right);
  const last = after === -1 ? columns.length - 1 : Math.max(first, after - 1);
  // The selected line and the one being dragged stay drawn wherever the page is scrolled to: one holds the focus, the other the drag.
  const drawn = useMemo(
    () => items.filter((item) => (item.top + heightOf(item) > span.top && item.top < span.bottom) || item.id === active?.id || item.id === dragging?.id),
    [items, span, active?.id, dragging?.id],
  );

  // A row added a moment ago is named right away, where it appeared.
  useEffect(() => {
    if (!fresh) return;
    const title = db.properties.find((property) => property.type === "title");
    const line = lines.find((item) => item.row.id === fresh);
    if (title && line) {
      setActive({ id: line.id, prop: title.id });
      setEditing({ seed: null });
    }
    onFreshHandled();
  }, [fresh, lines, db.properties, onFreshHandled]);

  const saveColumns = (change: (column: Column) => { visible?: boolean; width?: number }) =>
    update({
      properties: allColumns.map((column) => {
        const next = { visible: column.visible, width: column.width, ...change(column) };
        return next.width === undefined ? { id: column.id, visible: next.visible } : { id: column.id, visible: next.visible, width: next.width };
      }),
    });

  // A new property opens its menu right away, so it can be named without another click.
  const [justAdded, setJustAdded] = useState<ID | null>(null);
  useLayoutEffect(() => {
    if (!justAdded || !db.propertiesById[justAdded]) return;
    // New properties are appended: bring the end of the table into view.
    if (scroller.current) scroller.current.scrollLeft = scroller.current.scrollWidth;
    setJustAdded(null);
  }, [justAdded, db.propertiesById]);

  const addProperty = (type: PropertyType, config?: PropertyConfig) => {
    const op = newPropertyOp(database.id, db.properties, type, config);
    setJustAdded(op.id);
    mutate([op]);
  };

  // What the lines call back into. Read through a ref, so the callbacks themselves never change.
  const live = useRef({ lines, columns, openRow, addRow, parent, expandedList, setExpanded });
  useLayoutEffect(() => {
    live.current = { lines, columns, openRow, addRow, parent, expandedList, setExpanded };
  });

  const move = useCallback((from: CellRef, dRow: number, dCol: number, wrap = false) => {
    const { lines, columns } = live.current;
    let rowIndex = lines.findIndex((line) => line.id === from.id);
    let colIndex = columns.findIndex((column) => column.id === from.prop);
    if (rowIndex === -1 || colIndex === -1) return;
    colIndex += dCol;
    if (wrap && colIndex >= columns.length) (colIndex = 0), (rowIndex += 1);
    if (wrap && colIndex < 0) (colIndex = columns.length - 1), (rowIndex -= 1);
    rowIndex += dRow;
    const line = lines[Math.max(0, Math.min(lines.length - 1, rowIndex))];
    const column = columns[Math.max(0, Math.min(columns.length - 1, colIndex))];
    if (line && column) setActive({ id: line.id, prop: column.id });
  }, []);

  const actions = useMemo<RowActions>(
    () => ({
      edit(id, prop, next) {
        setActive({ id, prop });
        setEditing(next ? { seed: null } : null);
      },
      tab: (id, prop, backwards) => move({ id, prop }, 0, backwards ? -1 : 1, true),
      open: (rowId) => live.current.openRow(rowId),
      trash: (rowId) => void mutate([{ type: "page.trash", id: rowId }]),
      toggle(rowId) {
        const { expandedList: current, setExpanded } = live.current;
        setExpanded(current.includes(rowId) ? current.filter((id) => id !== rowId) : [...current, rowId]);
      },
      addChild(rowId) {
        const { parent, addRow, expandedList: current, setExpanded } = live.current;
        if (!parent) return;
        if (!current.includes(rowId)) setExpanded([...current, rowId]);
        addRow({ [parent.id]: [rowId] });
      },
    }),
    [move],
  );

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!active || editing || event.metaKey || event.ctrlKey || event.altKey) return;
    const row = lines.find((line) => line.id === active.id)?.row;
    const property = db.propertiesById[active.prop];
    if (!row || !property) return;
    const editable = canEdit && (property.type === "checkbox" || opensEditor(property));
    switch (event.key) {
      case "ArrowUp": move(active, -1, 0); break;
      case "ArrowDown": move(active, 1, 0); break;
      case "ArrowLeft": move(active, 0, -1); break;
      case "ArrowRight": move(active, 0, 1); break;
      case "Tab": move(active, 0, event.shiftKey ? -1 : 1, true); break;
      case "Escape": setActive(null); (document.activeElement as HTMLElement | null)?.blur(); break;
      case "Enter":
      case " ":
        if (!editable) return;
        if (property.type === "checkbox") writeValue(row, property, row.props[property.id] !== true);
        else if (event.key === "Enter") setEditing({ seed: null });
        else return;
        break;
      case "Backspace":
      case "Delete":
        if (!editable) return;
        writeValue(row, property, property.type === "checkbox" ? false : null);
        break;
      default:
        if (event.key.length !== 1 || !editable || !startsOnTyping(property)) return;
        setEditing({ seed: event.key });
    }
    event.preventDefault();
  };

  const calculations = view.config.calculations ?? {};
  const setCalculation = (propertyId: ID, calculation: Calculation | null) => {
    const { [propertyId]: _removed, ...rest } = calculations;
    update({ calculations: calculation ? { ...rest, [propertyId]: calculation } : rest });
  };
  // The footer speaks of the rows the table shows: once each, even when a row sits in several groups.
  const counted = useMemo(() => (groups ? [...new Set(groups.flatMap((group) => group.rows))] : rows), [groups, rows]);
  const totals = useMemo(
    () =>
      columns.map((column) => {
        const calculation = calculationOf(column.property, view.config.calculations ?? {});
        return calculation ? { calculation, text: calculated(counted, column.property, calculation, values) } : null;
      }),
    [columns, view.config.calculations, counted, values],
  );

  // Rows are arranged by hand only when no sort decides their order; from one group to another, they always move.
  const movable = canEdit && (!sorted || groups !== null);
  const sensors = useHandleSensors();

  const targetOf = ({ active: moved, over, delta }: DragMoveEvent): Target | null => {
    const item = over ? byId.get(String(over.id)) : undefined;
    if (!over || !item || !dragging || (item.kind === "row" && item.row.id === dragging.row.id)) return null;
    const others = (item.group?.rows ?? rows).filter((row) => row.id !== dragging.row.id);
    if (item.kind === "add") return { group: item.group, before: null, line: sorted ? null : item.top };
    // Onto the name of a group: its first place when it is open, its last when its rows are folded away.
    if (item.kind === "group") return { group: item.group, before: item.open ? (others[0]?.id ?? null) : null, line: item.open && !sorted ? item.top + GROUP_HEIGHT : null };
    // Over the lower half of a line means after it: before the next one.
    const start = moved.rect.current.initial;
    const after = start !== null && start.top + delta.y + start.height / 2 > over.rect.top + over.rect.height / 2;
    if (nest) return nestedTarget(item, after);
    const at = others.findIndex((row) => row.id === item.row.id);
    return { group: item.group, before: after ? (others[at + 1]?.id ?? null) : item.row.id, line: sorted ? null : item.top + (after ? ROW_HEIGHT : 0) };
  };

  /**
   * With sub-items, a row moves among those under the same parent, and the line shows where it lands:
   * over a line deeper down, it goes after the sibling that line hangs from, below all it holds.
   * A drop elsewhere (under another parent, inside itself) is no place for it.
   */
  const nestedTarget = (item: RowItem, after: boolean): Target | null => {
    if (!dragging) return null;
    const shown = lines.filter((line) => line.group?.key === item.group?.key);
    const parentOf = (index: number) => {
      for (let at = index - 1; at >= 0; at--) if (shown[at]!.depth < shown[index]!.depth) return shown[at]!.row.id;
      return null;
    };
    const own = shown.findIndex((line) => line.row.id === dragging.row.id);
    let anchor = shown.indexOf(item);
    while (anchor > 0 && shown[anchor]!.depth > dragging.depth) anchor--;
    const line = shown[anchor];
    if (!line || line.depth !== dragging.depth || line.row.id === dragging.row.id) return null;
    if (own !== -1 && parentOf(anchor) !== parentOf(own)) return null;
    if (!after && line === item) return { group: item.group, before: line.row.id, line: sorted ? null : line.top };
    let end = anchor + 1;
    while (end < shown.length && shown[end]!.depth > dragging.depth) end++;
    const next = shown[end];
    // Right before itself is where it already is.
    if (next?.row.id === dragging.row.id) return null;
    const sibling = next && next.depth === dragging.depth ? next : undefined;
    return { group: item.group, before: sibling?.row.id ?? null, line: sorted ? null : shown[end - 1]!.top + ROW_HEIGHT };
  };

  // On every move rather than on every line entered: the two halves of one line are two different places.
  const onDragMove = (event: DragMoveEvent) => {
    const next = targetOf(event);
    setTarget((current) => (current?.group?.key === next?.group?.key && current?.before === next?.before && current?.line === next?.line && (current === null) === (next === null) ? current : next));
  };

  const onDragEnd = () => {
    const moved = dragging;
    const drop = target;
    setDragging(null);
    setTarget(null);
    if (!moved || !drop) return;
    const ops = dropOps({
      databaseId: database.id,
      row: moved.row,
      siblings: drop.group?.rows ?? rows,
      before: drop.before,
      ordered: !sorted,
      ...(grouping && moved.group && drop.group ? { grouping: { property: grouping, from: moved.group.key, to: drop.group } } : {}),
    });
    if (ops === null) return notify(t("Ce groupe est calculé : une ligne ne peut pas y être déposée."));
    if (ops.length > 0) mutate(ops);
  };

  const toggleGroup = (key: string) => setCollapsed(collapsed.includes(key) ? collapsed.filter((item) => item !== key) : [...collapsed, key]);

  return (
    <div ref={scroller} className={cx("overflow-x-auto", !embedded && "-mx-6 px-6 md:-mx-16 md:px-16")}>
      <DndContext
        sensors={sensors}
        collisionDetection={collisions}
        modifiers={[vertical]}
        // Only up and down: the handle sits at the left edge, where a sideways scroll would start at once.
        autoScroll={{ threshold: { x: 0, y: 0.2 } }}
        onDragStart={({ active: moved }) => {
          const item = byId.get(String(moved.id));
          if (item?.kind === "row") setDragging(item);
        }}
        onDragMove={onDragMove}
        onDragEnd={onDragEnd}
        onDragCancel={() => (setDragging(null), setTarget(null))}
      >
        <div
          ref={grid}
          role="grid"
          aria-label={database.title || t("Base de données")}
          aria-rowcount={lines.length + 1}
          aria-colcount={columns.length}
          style={{ width: totalWidth, minWidth: "100%" }}
          onKeyDown={onKeyDown}
          onBlur={(event) => {
            if (!editing && !event.currentTarget.contains(event.relatedTarget as Node | null)) setActive(null);
          }}
        >
          <div role="row" className="flex border-b border-line text-muted">
            <div style={{ width: GUTTER }} className="flex-none" />
            {columns.map((column, index) => {
              const sort = sorts.find((item) => item.propertyId === column.id)?.direction ?? null;
              return (
                <HeaderCell
                  key={column.id}
                  property={column.property}
                  properties={db.properties}
                  canEdit={canShape}
                  initiallyOpen={column.id === justAdded}
                  width={widths[index]!}
                  actions={{
                    sort,
                    onSort: (direction) => update({ sorts: direction ? [{ propertyId: column.id, direction }] : sorts.filter((item) => item.propertyId !== column.id) }),
                    onFilter: () => onFilter(column.property),
                    onHide: () => saveColumns((item) => (item.id === column.id ? { visible: false } : {})),
                  }}
                  onResize={(width) => setDragWidth({ id: column.id, width })}
                  onResizeEnd={(width) => {
                    saveColumns((item) => (item.id === column.id ? { width } : {}));
                    setDragWidth(null);
                  }}
                />
              );
            })}
            {canShape && <AddProperty onAdd={addProperty} />}
          </div>

          <div ref={body} role="rowgroup" className="relative" style={{ height }}>
            {drawn.map((item) =>
              item.kind === "row" ? (
                <TableRow
                  key={item.id}
                  item={item}
                  columns={columns}
                  widths={widths}
                  offsets={offsets}
                  first={first}
                  last={last}
                  values={values}
                  canEdit={canEdit}
                  movable={movable}
                  activeProp={active?.id === item.id ? active.prop : null}
                  editing={active?.id === item.id ? editing : null}
                  faded={dragging?.row.id === item.row.id}
                  actions={actions}
                  nested={parent !== undefined}
                />
              ) : item.kind === "group" ? (
                <GroupHeader
                  key={item.id}
                  item={item}
                  property={grouping!}
                  columns={columns}
                  widths={widths}
                  calculations={calculations}
                  values={values}
                  canEdit={canEdit}
                  targeted={target?.line === null && target.group?.key === item.group.key}
                  onToggle={() => toggleGroup(item.group.key)}
                  onHide={() => update({ hiddenGroups: [...(view.config.hiddenGroups ?? []), item.group.key] })}
                  onAdd={() => {
                    if (!item.open) toggleGroup(item.group.key);
                    addRow(groupDefaults(grouping!, item.group));
                  }}
                />
              ) : (
                <AddLine key={item.id} item={item} onAdd={() => addRow(item.group && grouping ? groupDefaults(grouping, item.group) : {})} />
              ),
            )}
            {target && target.line !== null && <div className="pointer-events-none absolute inset-x-0 z-30 -mt-px h-0.5 bg-accent" style={{ top: target.line }} />}
          </div>
          {groups?.length === 0 && <p className="border-b border-line py-6 text-center text-sm text-muted">{t("Tous les groupes sont masqués : affichez-les depuis « Grouper ».")}</p>}

          <div role="row" className="flex text-xs text-muted">
            <div style={{ width: GUTTER }} className="flex-none" />
            {columns.map((column, index) => {
              const total = totals[index];
              const choices = calculationsFor(column.property);
              return (
                <div key={column.id} style={{ width: widths[index] }} className="group/calc flex-none">
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger asChild disabled={!canShape || choices.length === 0}>
                      <button type="button" className="flex h-8 w-full items-center justify-end gap-1.5 px-2 hover:bg-hover data-[state=open]:bg-hover disabled:hover:bg-transparent">
                        {total ? (
                          <>
                            <span className="truncate text-faint">{calculationLabels[total.calculation]}</span>
                            <span className="flex-none text-sm tabular-nums text-ink">{total.text || "–"}</span>
                          </>
                        ) : column.property.type === "title" ? (
                          <span className="mr-auto text-faint">
                            {plural(counted.length, "{count} ligne", "{count} lignes")}
                          </span>
                        ) : (
                          canShape && choices.length > 0 && <span className="text-faint opacity-0 group-hover/calc:opacity-100 group-has-[[data-state=open]]/calc:opacity-100 pointer-coarse:opacity-100">{t("Calculer")}</span>
                        )}
                      </button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content align="end" sideOffset={2} collisionPadding={8} className={cx(panel, "max-h-80 w-52 overflow-y-auto p-1")}>
                        <DropdownMenu.Item className={menuItem} onSelect={() => setCalculation(column.id, null)}>
                          {t("Aucun calcul")}
                        </DropdownMenu.Item>
                        {choices.map((calculation) => (
                          <DropdownMenu.Item key={calculation} className={menuItem} onSelect={() => setCalculation(column.id, calculation)}>
                            <span className="flex-1">{calculationLabels[calculation]}</span>
                            {calculation === total?.calculation && <span className="text-xs text-faint">{t("actif")}</span>}
                          </DropdownMenu.Item>
                        ))}
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                </div>
              );
            })}
          </div>
        </div>
        <DragOverlay dropAnimation={null}>
          {dragging && (
            <div className="flex h-[34px] w-72 cursor-grabbing items-center gap-1.5 rounded-md border border-line bg-raised px-2 text-sm font-medium shadow-pop">
              {dragging.row.icon ? <span>{dragging.row.icon}</span> : <FileText className="size-4 flex-none text-faint" strokeWidth={1.75} />}
              <span className={cx("truncate", !dragging.row.title && "text-faint")}>{dragging.row.title || t("Sans titre")}</span>
            </div>
          )}
        </DragOverlay>
      </DndContext>
    </div>
  );
}

/**
 * One line of the table. Its handle opens the actions on a click and moves the line when dragged.
 * Drawn again only when its own row, its columns or its selection change: a table shows dozens.
 */
const TableRow = memo(function TableRow({
  item,
  columns,
  widths,
  offsets,
  first,
  last,
  values,
  canEdit,
  movable,
  activeProp,
  editing,
  faded,
  actions,
  nested,
}: {
  item: RowItem;
  columns: Column[];
  widths: number[];
  offsets: number[];
  /** The columns on screen, from `first` to `last`: only their cells are drawn. */
  first: number;
  last: number;
  values: ValueContext;
  canEdit: boolean;
  movable: boolean;
  /** The selected cell of this line, if it has one, and the edit in progress there. */
  activeProp: ID | null;
  editing: { seed: string | null } | null;
  faded: boolean;
  actions: RowActions;
  /** The database has sub-items: titles leave room for the arrow that opens them. */
  nested: boolean;
}) {
  const { row } = item;
  // Who else is editing a value of this row: drawn over the line, so a name can stand above its cell.
  const editors = useRowEditors(row.id);
  // The selected cell is drawn wherever the table is scrolled to: it holds the keyboard focus.
  const selected = activeProp ? columns.findIndex((column) => column.id === activeProp) : -1;
  const from = selected === -1 ? first : Math.min(first, selected);
  const to = selected === -1 ? last : Math.max(last, selected);
  // The cells left out on the left are stood in for by a blank of their width, so the others stay where they belong.
  const before = (offsets[from] ?? GUTTER) - GUTTER;
  const draggable = useDraggable({ id: item.id, disabled: !movable });
  const droppable = useDroppable({ id: item.id, disabled: !movable });
  const root = useRef<HTMLDivElement | null>(null);
  // The menu of a line exists from the first time it is asked for: a table draws dozens of lines and opens few menus.
  const [menu, setMenu] = useState<boolean | null>(null);
  const wasOpen = useRef(false);
  // A new sub-item is named where it appears: it is made once the menu is gone, which would otherwise take the focus back to its button.
  const naming = useRef(false);

  // Keyboard focus follows the selected cell whenever no editor has it.
  useEffect(() => {
    if (activeProp && !editing) root.current?.querySelector<HTMLElement>(`[data-prop="${activeProp}"]`)?.focus();
  }, [activeProp, editing]);

  const handle = movable ? (
    <IconButton
      label={t("Glisser pour déplacer, cliquer pour les actions")}
      className="cursor-grab touch-none active:cursor-grabbing"
      {...draggable.attributes}
      {...draggable.listeners}
      // The press may be the start of a drag: the menu waits for the click.
      onPointerDown={(event) => {
        wasOpen.current = menu === true;
        draggable.listeners?.onPointerDown?.(event);
        event.preventDefault();
      }}
      onClick={() => {
        if (!wasOpen.current) setMenu(true);
      }}
    >
      <GripVertical className="size-4" />
    </IconButton>
  ) : (
    <IconButton label={t("Actions sur la ligne")} onClick={menu === null ? () => setMenu(true) : undefined}>
      <MoreHorizontal className="size-4" />
    </IconButton>
  );

  return (
    <div
      ref={(node) => {
        root.current = node;
        draggable.setNodeRef(node);
        droppable.setNodeRef(node);
      }}
      role="row"
      aria-rowindex={item.index + 2}
      style={{ top: item.top, height: ROW_HEIGHT }}
      className={cx("group/row absolute inset-x-0 flex border-b border-line", faded && "opacity-40")}
    >
      <div style={{ width: GUTTER }} className="flex flex-none items-center justify-center opacity-0 focus-within:opacity-100 group-hover/row:opacity-100 has-[[data-state=open]]:opacity-100 pointer-coarse:opacity-100">
        {menu === null ? (
          handle
        ) : (
          <DropdownMenu.Root open={menu} onOpenChange={setMenu}>
            <DropdownMenu.Trigger asChild>{handle}</DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="start"
                sideOffset={4}
                className={cx(panel, "w-52 p-1")}
                onCloseAutoFocus={(event) => {
                  if (!naming.current) return;
                  naming.current = false;
                  event.preventDefault();
                  actions.addChild(row.id);
                }}
              >
                <DropdownMenu.Item className={menuItem} onSelect={() => actions.open(row.id)}>
                  <Maximize2 className="size-4 text-muted" /> {t("Ouvrir la page")}
                </DropdownMenu.Item>
                {canEdit && nested && (
                  <DropdownMenu.Item
                    className={menuItem}
                    onSelect={() => {
                      naming.current = true;
                    }}
                  >
                    <ListTree className="size-4 text-muted" /> {t("Ajouter un sous-élément")}
                  </DropdownMenu.Item>
                )}
                {canEdit && (
                  <DropdownMenu.Item className={menuItem} onSelect={() => void duplicatePage(row)}>
                    <Copy className="size-4 text-muted" /> {t("Dupliquer")}
                  </DropdownMenu.Item>
                )}
                {canEdit && (
                  <DropdownMenu.Item className={menuItem} onSelect={() => actions.trash(row.id)}>
                    <Trash2 className="size-4 text-muted" /> {t("Supprimer")}
                  </DropdownMenu.Item>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}
      </div>
      {before > 0 && <div style={{ width: before }} className="flex-none" />}
      {columns.slice(from, to + 1).map((column, offset) => {
        const index = from + offset;
        const property = column.property;
        const isActive = activeProp === column.id;
        const isEditing = isActive && editing !== null;
        return (
          <div
            key={column.id}
            role="gridcell"
            tabIndex={-1}
            data-prop={column.id}
            data-cell={`${row.id}:${column.id}`}
            aria-colindex={index + 1}
            aria-selected={isActive}
            style={{ width: widths[index] }}
            className={cx("relative flex-none cursor-default overflow-hidden border-r border-line outline-none", isActive && !isEditing && "z-10 ring-2 ring-inset ring-accent/70")}
            onClick={() => {
              if (!isEditing) actions.edit(item.id, column.id, canEdit && opensEditor(property));
            }}
          >
            {nested && property.type === "title" ? (
              <div className="flex h-full min-w-0">
                <div className="flex flex-none items-center justify-end" style={{ width: 22 + item.depth * 20 }}>
                  {item.children > 0 && (
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-expanded={item.open}
                      aria-label={item.open ? t("Masquer les sous-éléments") : t("Afficher les sous-éléments")}
                      title={plural(item.children, "{count} sous-élément", "{count} sous-éléments")}
                      className="flex size-5 items-center justify-center rounded text-muted hover:bg-hover hover:text-ink"
                      onClick={(event) => {
                        event.stopPropagation();
                        actions.toggle(row.id);
                      }}
                    >
                      <ChevronRight className={cx("size-3.5 transition-transform", item.open && "rotate-90")} />
                    </button>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <PropertyValue
                    page={row}
                    property={property}
                    values={values}
                    variant="cell"
                    readOnly={!canEdit}
                    editing={isEditing}
                    seed={isEditing ? editing.seed : null}
                    onEditing={(next) => actions.edit(item.id, column.id, next)}
                    onTab={(backwards) => actions.tab(item.id, column.id, backwards)}
                  />
                </div>
              </div>
            ) : (
              <PropertyValue
                page={row}
                property={property}
                values={values}
                variant="cell"
                readOnly={!canEdit}
                editing={isEditing}
                seed={isEditing ? editing.seed : null}
                onEditing={(next) => actions.edit(item.id, column.id, next)}
                onTab={(backwards) => actions.tab(item.id, column.id, backwards)}
              />
            )}
            {property.type === "title" && !isEditing && (
              <button
                type="button"
                tabIndex={-1}
                className="absolute right-1.5 top-1/2 flex h-6 -translate-y-1/2 items-center gap-1 rounded bg-raised px-1.5 text-xs font-medium text-muted opacity-0 shadow-pop hover:text-ink group-hover/row:opacity-100"
                onClick={(event) => {
                  event.stopPropagation();
                  actions.open(row.id);
                }}
              >
                <Maximize2 className="size-3" /> {t("Ouvrir")}
              </button>
            )}
          </div>
        );
      })}
      {editors.length > 0 &&
        columns.slice(from, to + 1).map((column, offset) => {
          const index = from + offset;
          const here = editors.filter((editor) => editor.propId === column.id);
          return here.length > 0 ? (
            <EditorsMark key={column.id} userIds={here.map((editor) => editor.userId)} tag="above" className="inset-y-0" style={{ left: offsets[index], width: widths[index] }} />
          ) : null;
        })}
    </div>
  );
});

/** The name of a group, its number of rows, and what each column calculates for it. */
const GroupHeader = memo(function GroupHeader({
  item,
  property,
  columns,
  widths,
  calculations,
  values,
  canEdit,
  targeted,
  onToggle,
  onHide,
  onAdd,
}: {
  item: GroupItem;
  property: Property;
  columns: Column[];
  widths: number[];
  calculations: Record<ID, Calculation>;
  values: ValueContext;
  canEdit: boolean;
  /** A dragged row is about to land in this group, at no particular place. */
  targeted: boolean;
  onToggle(): void;
  onHide(): void;
  onAdd(): void;
}) {
  const { setNodeRef } = useDroppable({ id: item.id });
  const { group } = item;
  return (
    <div ref={setNodeRef} role="row" style={{ top: item.top, height: GROUP_HEIGHT }} className={cx("group/head absolute inset-x-0 flex items-end border-b border-line", targeted && "bg-accent-soft")}>
      <div role="rowheader" style={{ width: GUTTER + (widths[0] ?? 0) }} className={cx("sticky left-0 z-[1] flex h-[34px] flex-none items-center gap-2 pl-1 pr-2", targeted ? "bg-accent-soft" : "bg-bg")}>
        <IconButton label={item.open ? t("Replier le groupe") : t("Déplier le groupe")} aria-expanded={item.open} onClick={onToggle}>
          <ChevronRight className={cx("size-4 transition-transform", item.open && "rotate-90")} />
        </IconButton>
        <GroupLabel group={group} property={property} />
        <span className="text-xs tabular-nums text-faint">{group.rows.length}</span>
        {canEdit && (
          <div className="flex items-center opacity-0 focus-within:opacity-100 group-hover/head:opacity-100 has-[[data-state=open]]:opacity-100 pointer-coarse:opacity-100">
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <IconButton label={t("Actions sur le groupe")}>
                  <MoreHorizontal className="size-4" />
                </IconButton>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content align="start" sideOffset={4} className={cx(panel, "w-52 p-1")}>
                  <DropdownMenu.Item className={menuItem} onSelect={onHide}>
                    <EyeOff className="size-4 text-muted" /> {t("Masquer le groupe")}
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            {group.value !== undefined && (
              <IconButton label={t("Ajouter une ligne à ce groupe")} onClick={onAdd}>
                <Plus className="size-4" />
              </IconButton>
            )}
          </div>
        )}
      </div>
      {columns.slice(1).map((column, index) => {
        const calculation = calculationOf(column.property, calculations);
        return (
          <div key={column.id} style={{ width: widths[index + 1] }} className="flex h-[34px] flex-none items-center justify-end px-2 text-xs tabular-nums text-muted">
            {calculation && <span className="truncate">{calculated(group.rows, column.property, calculation, values)}</span>}
          </div>
        );
      })}
    </div>
  );
});

/** The line that adds a row: at the end of the table, or at the end of each group. */
function AddLine({ item, onAdd }: { item: AddItem; onAdd(): void }) {
  const { setNodeRef } = useDroppable({ id: item.id });
  return (
    <div ref={setNodeRef} role="row" style={{ top: item.top, height: ROW_HEIGHT }} className="absolute inset-x-0 border-b border-line">
      <button type="button" className="flex h-full w-full items-center gap-1.5 text-left text-faint hover:bg-hover hover:text-muted" style={{ paddingLeft: GUTTER + 8 }} onClick={onAdd}>
        <Plus className="size-4" /> {t("Nouvelle ligne")}
      </button>
    </div>
  );
}

function HeaderCell({
  property,
  properties,
  canEdit,
  initiallyOpen,
  width,
  actions,
  onResize,
  onResizeEnd,
}: {
  property: Property;
  properties: Property[];
  canEdit: boolean;
  initiallyOpen: boolean;
  width: number;
  actions: ViewActions;
  onResize(width: number): void;
  onResizeEnd(width: number): void;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const Icon = propertyMeta[property.type].icon;
  const drag = useRef<{ startX: number; startWidth: number; width: number } | null>(null);
  const sort: SortDirection | null = actions.sort;
  const endResize = () => {
    if (!drag.current) return;
    const { width: final, startWidth } = drag.current;
    drag.current = null;
    if (final !== startWidth) onResizeEnd(final);
  };

  return (
    <div role="columnheader" style={{ width }} className="relative flex-none border-r border-line">
      <Popover.Root open={open && canEdit} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button type="button" className={cx("flex h-[34px] w-full items-center gap-1.5 px-2 text-left text-sm data-[state=open]:bg-hover", canEdit ? "hover:bg-hover" : "cursor-default")}>
            <Icon className="size-4 flex-none" strokeWidth={1.75} />
            <span className="min-w-0 flex-1 truncate">{property.name}</span>
            {sort && (sort === "asc" ? <ArrowUp className="size-3.5 flex-none" /> : <ArrowDown className="size-3.5 flex-none" />)}
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="start" sideOffset={2} collisionPadding={8} className={cx(panel, "w-72 p-1")}>
            <PropertyMenu property={property} properties={properties} view={actions} onClose={() => setOpen(false)} />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {canEdit && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("Redimensionner {name}", { name: property.name })}
          // Wider under a finger, and never the start of a scroll: the table would slide away instead of the column growing.
          className="absolute -right-[3px] top-0 z-20 h-full w-[5px] cursor-col-resize touch-none hover:bg-accent/50 active:bg-accent pointer-coarse:-right-2 pointer-coarse:w-4"
          onPointerDown={(event) => {
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { startX: event.clientX, startWidth: width, width };
          }}
          onPointerMove={(event) => {
            if (!drag.current) return;
            drag.current.width = Math.max(MIN_WIDTH, Math.round(drag.current.startWidth + event.clientX - drag.current.startX));
            onResize(drag.current.width);
          }}
          onPointerUp={endResize}
          // A touch the browser takes back (a gesture of its own) ends the resize where it stands.
          onPointerCancel={endResize}
        />
      )}
    </div>
  );
}

/** The "+" that adds a property: at the end of a table header, or under the properties of a row. */
export function AddProperty({ onAdd, children }: { onAdd(type: PropertyType, config?: PropertyConfig): void; children?: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const added = useRef(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        {children ?? (
          <button type="button" aria-label={t("Ajouter une propriété")} title={t("Ajouter une propriété")} className="flex h-[34px] w-11 flex-none items-center justify-center hover:bg-hover data-[state=open]:bg-hover">
            <Plus className="size-4" />
          </button>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={2}
          collisionPadding={8}
          className={cx(panel, "w-64 p-1")}
          // After a creation, focus goes to the menu of the new property, not back to this button.
          onCloseAutoFocus={(event) => {
            if (added.current) event.preventDefault();
            added.current = false;
          }}
        >
          <TypeList
            key={String(open)}
            onPick={(type, config) => {
              added.current = true;
              onAdd(type, config);
              setOpen(false);
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
