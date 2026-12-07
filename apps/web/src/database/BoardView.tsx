import { canGroupBy, type ID, type Page, type Property, type RowGroup, type ValueContext } from "@app/shared";
import {
  DndContext,
  DragOverlay,
  pointerWithin,
  useDraggable,
  useDroppable,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
} from "@dnd-kit/core";
import { EyeOff, FileText, MoreHorizontal, Plus } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { t } from "../i18n";
import { mutate, notify } from "../lib/store";
import { cx, IconButton, menuItem, panel } from "../ui";
import { ValueDisplay } from "./cells";
import { useCardSensors } from "./drag";
import { dropOps, groupDefaults, GroupLabel, namedGroups, shownGroups } from "./grouping";
import { writeValue } from "./meta";
import type { ViewProps } from "./DatabaseView";

/** A column shows this many cards, and as many more each time it is asked to: a long column stays light. */
const PAGE = 50;

/** Cards are preferred over the column behind them, so a card can be dropped at a precise place. */
const collisions: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  const card = hits.find((hit) => String(hit.id).startsWith("card|"));
  return card ? [card] : hits;
};

/** Drag ids: `col|<group key>` for a column, `card|<row id>|<group key>` for a card. A group key may hold any text. */
function parseId(id: unknown): { kind: "col" | "card"; group: string; rowId?: ID } {
  const text = String(id);
  if (text.startsWith("col|")) return { kind: "col", group: text.slice(4) };
  const rest = text.slice(5);
  const cut = rest.indexOf("|");
  return { kind: "card", rowId: rest.slice(0, cut), group: rest.slice(cut + 1) };
}

interface Target {
  group: string;
  /** The card the dragged one lands before, or null for the end of the column. */
  before: ID | null;
}

export function BoardView({ database, view, db, rows, columns, values, canEdit, embedded, update, openRow, addRow, fresh, onFreshHandled }: ViewProps) {
  const chosen = view.config.groupBy ? db.propertiesById[view.config.groupBy] : undefined;
  const property = chosen && canGroupBy(chosen) ? chosen : undefined;
  const groups = useMemo(() => (property ? namedGroups(rows, property, values) : []), [rows, property, values]);
  const sensors = useCardSensors();
  const [dragging, setDragging] = useState<{ row: Page; from: string } | null>(null);
  const [target, setTarget] = useState<Target | null>(null);

  if (!property) {
    return <p className="py-10 text-center text-sm text-muted">{t("Choisissez dans la barre ci-dessus la propriété qui forme les colonnes : un statut ou une sélection, le plus souvent.")}</p>;
  }

  const hidden = new Set(view.config.hiddenGroups ?? []);
  const shown = shownGroups(view, property, groups);
  const cardProperties = columns.filter((column) => column.visible && column.property.type !== "title" && column.id !== property.id).map((column) => column.property);
  const sorted = (view.config.sorts ?? []).length > 0;

  const targetOf = ({ active, over, delta }: DragMoveEvent): Target | null => {
    if (!over) return null;
    const { kind, group, rowId } = parseId(over.id);
    if (kind === "col") return { group, before: null };
    // Over the lower half of a card means after it: before the next one.
    const start = active.rect.current.initial;
    const after = start !== null && start.top + delta.y + start.height / 2 > over.rect.top + over.rect.height / 2;
    const list = groups.find((item) => item.key === group)?.rows.filter((row) => row.id !== dragging?.row.id) ?? [];
    const index = list.findIndex((row) => row.id === rowId);
    return { group, before: (after ? list[index + 1]?.id : rowId) ?? null };
  };

  // On every move rather than on every card entered: the two halves of one card are two different places.
  const onDragMove = (event: DragMoveEvent) => {
    const next = targetOf(event);
    setTarget((current) => (current?.group === next?.group && current?.before === next?.before ? current : next));
  };

  const onDragEnd = (_event: DragEndEvent) => {
    const moved = dragging;
    const drop = target;
    setDragging(null);
    setTarget(null);
    const to = drop ? groups.find((group) => group.key === drop.group) : undefined;
    if (!moved || !drop || !to) return;
    const ops = dropOps({ databaseId: database.id, row: moved.row, siblings: to.rows, before: drop.before, ordered: !sorted, grouping: { property, from: moved.from, to } });
    if (ops === null) return notify(t("Cette colonne est calculée : une carte ne peut pas y être déposée."));
    if (ops.length) mutate(ops);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisions}
      onDragStart={({ active }) => {
        const { group: from, rowId } = parseId(active.id);
        const row = rows.find((item) => item.id === rowId);
        if (row) setDragging({ row, from });
      }}
      onDragMove={onDragMove}
      onDragEnd={onDragEnd}
      onDragCancel={() => (setDragging(null), setTarget(null))}
    >
      <div className={cx("flex items-start gap-3 overflow-x-auto pb-4 pt-3", !embedded && "-mx-6 px-6 md:-mx-16 md:px-16")}>
        {shown.map((group) => (
          <Column
            key={group.key}
            group={group}
            property={property}
            canEdit={canEdit}
            target={target?.group === group.key ? target : null}
            draggingId={dragging?.row.id ?? null}
            onHide={() => update({ hiddenGroups: [...hidden, group.key] })}
            onAdd={() => addRow(groupDefaults(property, group))}
          >
            {(row) => (
              <Card
                key={row.id}
                id={`card|${row.id}|${group.key}`}
                row={row}
                properties={cardProperties}
                titleProperty={db.properties.find((item) => item.type === "title")}
                values={values}
                canEdit={canEdit}
                naming={fresh === row.id}
                onNamed={onFreshHandled}
                onOpen={() => openRow(row.id)}
              />
            )}
          </Column>
        ))}
        {hidden.size > 0 && (
          <div className="w-56 flex-none">
            <div className="flex h-8 items-center px-1 text-xs font-medium text-faint">{t("Colonnes masquées")}</div>
            {groups
              .filter((group) => hidden.has(group.key))
              .map((group) => (
                <button key={group.key} type="button" title={t("Afficher la colonne")} className="flex h-8 w-full items-center gap-2 rounded-md px-1 text-left hover:bg-hover" onClick={() => update({ hiddenGroups: [...hidden].filter((key) => key !== group.key) })}>
                  <GroupLabel group={group} property={property} />
                  <span className="text-xs text-faint">{group.rows.length}</span>
                </button>
              ))}
          </div>
        )}
      </div>
      <DragOverlay dropAnimation={null}>
        {dragging && (
          <div className="rotate-2 cursor-grabbing">
            <CardFace row={dragging.row} properties={cardProperties} values={values} canEdit={false} />
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

function Column({
  group,
  property,
  canEdit,
  target,
  draggingId,
  onHide,
  onAdd,
  children,
}: {
  group: RowGroup;
  property: Property;
  canEdit: boolean;
  target: Target | null;
  draggingId: ID | null;
  onHide(): void;
  onAdd(): void;
  children(row: Page): React.ReactNode;
}) {
  const { setNodeRef } = useDroppable({ id: `col|${group.key}` });
  const [limit, setLimit] = useState(PAGE);
  const more = group.rows.length - limit;
  const line = <div className="h-0.5 rounded bg-accent" />;
  return (
    <div ref={setNodeRef} className={cx("flex w-[272px] flex-none flex-col rounded-lg p-1.5", target ? "bg-accent-soft" : "bg-side")}>
      <div className="group/head flex h-8 items-center gap-2 px-1">
        <GroupLabel group={group} property={property} />
        <span className="text-xs tabular-nums text-faint">{group.rows.length}</span>
        <span className="flex-1" />
        {canEdit && (
          <div className="flex items-center opacity-0 focus-within:opacity-100 group-hover/head:opacity-100 has-[[data-state=open]]:opacity-100 pointer-coarse:opacity-100">
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <IconButton label={t("Actions sur la colonne")}>
                  <MoreHorizontal className="size-4" />
                </IconButton>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content align="end" sideOffset={4} className={cx(panel, "w-52 p-1")}>
                  <DropdownMenu.Item className={menuItem} onSelect={onHide}>
                    <EyeOff className="size-4 text-muted" /> {t("Masquer la colonne")}
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <IconButton label={t("Ajouter une carte")} onClick={onAdd}>
              <Plus className="size-4" />
            </IconButton>
          </div>
        )}
      </div>
      <div className="flex min-h-2 flex-col gap-1.5">
        {group.rows.slice(0, limit).map((row) => (
          <div key={row.id} className={cx("flex flex-col gap-1.5", row.id === draggingId && "opacity-40")}>
            {target?.before === row.id && line}
            {children(row)}
          </div>
        ))}
        {target && target.before === null && line}
      </div>
      {more > 0 && (
        <button type="button" className="mt-1.5 h-8 rounded-md px-1.5 text-left text-sm text-muted hover:bg-hover hover:text-ink" onClick={() => setLimit(limit + PAGE)}>
          {t("Afficher {count} de plus", { count: Math.min(PAGE, more) })} <span className="text-faint">{t("sur {total}", { total: more })}</span>
        </button>
      )}
      {canEdit && (
        <button type="button" className="mt-1.5 flex h-8 items-center gap-1.5 rounded-md px-1.5 text-left text-sm text-faint hover:bg-hover hover:text-muted" onClick={onAdd}>
          <Plus className="size-4" /> {t("Nouveau")}
        </button>
      )}
    </div>
  );
}

function Card({
  id,
  row,
  properties,
  titleProperty,
  values,
  canEdit,
  naming,
  onNamed,
  onOpen,
}: {
  id: string;
  row: Page;
  properties: Property[];
  titleProperty: Property | undefined;
  values: ValueContext;
  canEdit: boolean;
  naming: boolean;
  onNamed(): void;
  onOpen(): void;
}) {
  const draggable = useDraggable({ id, disabled: !canEdit || naming });
  const droppable = useDroppable({ id });
  return (
    <div
      ref={(node) => {
        draggable.setNodeRef(node);
        droppable.setNodeRef(node);
      }}
      role="button"
      tabIndex={0}
      className="cursor-pointer touch-manipulation select-none rounded-lg outline-none [-webkit-touch-callout:none] focus-visible:ring-2 focus-visible:ring-accent/70"
      onClick={() => !naming && onOpen()}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target === event.currentTarget) onOpen();
      }}
      {...draggable.listeners}
    >
      <CardFace
        row={row}
        properties={properties}
        values={values}
        canEdit={canEdit}
        title={naming && titleProperty ? <NameInput onDone={(title) => (title && writeValue(row, titleProperty, title), onNamed())} /> : undefined}
      />
    </div>
  );
}

/** The title of a card, typed right after it is created. */
export function NameInput({ onDone, className }: { onDone(title: string): void; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useLayoutEffect(() => input.current?.focus(), []);
  const finish = (title: string) => {
    if (done.current) return;
    done.current = true;
    onDone(title.trim());
  };
  return (
    <input
      ref={input}
      aria-label={t("Titre")}
      placeholder={t("Sans titre")}
      className={cx("w-full min-w-0 bg-transparent font-medium placeholder:text-faint", className)}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onBlur={(event) => finish(event.target.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") finish(event.currentTarget.value);
        if (event.key === "Escape") finish("");
      }}
    />
  );
}

export function CardFace({ row, properties, values, canEdit, title }: { row: Page; properties: Property[]; values: ValueContext; canEdit: boolean; title?: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-line bg-raised px-2.5 py-2 text-sm shadow-[0_1px_2px_rgb(0_0_0/0.05)] hover:border-line-strong">
      <div className="flex min-w-0 items-start gap-1.5">
        {row.icon ? <span className="flex-none">{row.icon}</span> : <FileText className="mt-0.5 size-4 flex-none text-faint" strokeWidth={1.75} />}
        {title ?? <span className={cx("min-w-0 break-words font-medium", !row.title && "text-faint")}>{row.title || t("Sans titre")}</span>}
      </div>
      {properties.map((property) => {
        // An empty value takes no room on a card.
        const shown = ValueDisplay({ page: row, property, values, readOnly: !canEdit });
        if (shown === null || (property.type === "checkbox" && row.props[property.id] !== true)) return null;
        return (
          <div key={property.id} title={property.name} className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1 text-[13px] text-muted">
            {shown}
            {property.type === "checkbox" && <span className="truncate">{property.name}</span>}
          </div>
        );
      })}
    </div>
  );
}
