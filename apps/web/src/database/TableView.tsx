import {
  newId,
  positionBetween,
  queryView,
  viewColumns,
  type ID,
  type NumberFormat,
  type Page,
  type Property,
  type PropertyType,
  type SortDirection,
  type View,
} from "@app/shared";
import { useNavigate } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, ChevronRight, Maximize2, MoreHorizontal, Plus, Trash2, X } from "lucide-react";
import { DropdownMenu, Popover } from "radix-ui";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { LoadedDatabase } from "../lib/hooks";
import { mutate, useStore } from "../lib/store";
import { cx, IconButton, menuItem, menuLabel, panel, TextInput } from "../ui";
import { PropertyValue, startsOnTyping } from "./cells";
import { creatableTypes, isComputed, propertyMeta, uniqueName, writeValue } from "./meta";

const GUTTER = 32;
const MIN_WIDTH = 80;
const defaultWidth = (property: Property) => (property.type === "title" ? 300 : property.type === "checkbox" ? 120 : 190);

interface CellRef {
  row: ID;
  prop: ID;
}

export function TableView({ database, view, db }: { database: Page; view: View; db: LoadedDatabase }) {
  const navigate = useNavigate();
  const members = useStore((state) => state.members);
  const allColumns = useMemo(() => viewColumns(view, db.properties), [view, db.properties]);
  const columns = useMemo(() => allColumns.filter((column) => column.visible), [allColumns]);
  const rows = useMemo(() => queryView(db.rows, view, db.propertiesById, { members }), [db.rows, view, db.propertiesById, members]);

  const [active, setActive] = useState<CellRef | null>(null);
  const [editing, setEditing] = useState<{ seed: string | null } | null>(null);
  const [dragWidth, setDragWidth] = useState<{ id: ID; width: number } | null>(null);
  const grid = useRef<HTMLDivElement>(null);

  const widthOf = (column: (typeof columns)[number]) =>
    dragWidth?.id === column.id ? dragWidth.width : (column.width ?? defaultWidth(column.property));
  const totalWidth = GUTTER + columns.reduce((sum, column) => sum + widthOf(column), 0) + 44;

  // Keyboard focus follows the selected cell whenever no editor has it.
  useEffect(() => {
    if (!active || editing) return;
    grid.current?.querySelector<HTMLElement>(`[data-cell="${active.row}:${active.prop}"]`)?.focus({ preventScroll: false });
  }, [active, editing]);

  // Only the keys that change are sent: the server merges them, so a resize does not undo someone's sort.
  const updateView = (config: Partial<View["config"]>) => mutate([{ type: "view.update", id: view.id, patch: { config } }]);

  const setSort = (propertyId: ID, direction: SortDirection | null) =>
    updateView({ sorts: direction ? [{ propertyId, direction }] : [] });

  const saveWidth = (id: ID, width: number) =>
    updateView({
      properties: allColumns.map((column) => {
        const next = column.id === id ? width : column.width;
        return next === undefined ? { id: column.id, visible: column.visible } : { id: column.id, visible: column.visible, width: next };
      }),
    });

  const addRow = () => {
    const title = db.properties.find((property) => property.type === "title");
    const last = db.rows.reduce<string | null>((max, row) => (max === null || row.position > max ? row.position : max), null);
    const id = newId();
    if (!mutate([{ type: "page.create", id, parentId: database.id, kind: "page", position: positionBetween(last, null) }])) return;
    if (title) {
      setActive({ row: id, prop: title.id });
      setEditing({ seed: null });
    }
  };

  // A new property opens its menu right away, so it can be named without another click.
  const [justAdded, setJustAdded] = useState<ID | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!justAdded || !db.propertiesById[justAdded]) return;
    // New properties are appended: bring the end of the table into view.
    if (scroller.current) scroller.current.scrollLeft = scroller.current.scrollWidth;
    setJustAdded(null);
  }, [justAdded, db.propertiesById]);

  const addProperty = (type: PropertyType) => {
    const id = newId();
    setJustAdded(id);
    mutate([
      {
        type: "property.create",
        id,
        databaseId: database.id,
        name: uniqueName(propertyMeta[type]?.label ?? "Propriété", db.properties.map((property) => property.name)),
        propertyType: type,
        position: positionBetween(db.properties.at(-1)?.position, null),
      },
    ]);
  };

  const move = (from: CellRef, dRow: number, dCol: number, wrap = false) => {
    let rowIndex = rows.findIndex((row) => row.id === from.row);
    let colIndex = columns.findIndex((column) => column.id === from.prop);
    if (rowIndex === -1 || colIndex === -1) return;
    colIndex += dCol;
    if (wrap && colIndex >= columns.length) (colIndex = 0), (rowIndex += 1);
    if (wrap && colIndex < 0) (colIndex = columns.length - 1), (rowIndex -= 1);
    rowIndex += dRow;
    const row = rows[Math.max(0, Math.min(rows.length - 1, rowIndex))];
    const column = columns[Math.max(0, Math.min(columns.length - 1, colIndex))];
    if (row && column) setActive({ row: row.id, prop: column.id });
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!active || editing || event.metaKey || event.ctrlKey || event.altKey) return;
    const row = rows.find((item) => item.id === active.row);
    const property = db.propertiesById[active.prop];
    if (!row || !property) return;
    const editable = !isComputed(property);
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

  const sort = view.config.sorts?.[0];
  const sortProperty = sort ? db.propertiesById[sort.propertyId] : undefined;

  return (
    <div>
      <div className="flex h-10 items-center gap-2">
        {sort && sortProperty && (
          <span className="flex h-6 items-center gap-1 rounded-full bg-accent-soft pl-2 pr-1 text-xs font-medium text-accent">
            {sort.direction === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />}
            {sortProperty.name}
            <button type="button" aria-label="Retirer le tri" className="flex size-4 items-center justify-center rounded-full hover:bg-accent/15" onClick={() => setSort(sort.propertyId, null)}>
              <X className="size-3" />
            </button>
          </span>
        )}
        <span className="flex-1" />
        <button type="button" className="flex h-7 items-center gap-1 rounded-md bg-accent px-2.5 text-sm font-medium text-accent-ink hover:brightness-110" onClick={addRow}>
          <Plus className="size-4" /> Nouveau
        </button>
      </div>

      <div ref={scroller} className="-mx-6 overflow-x-auto px-6 md:-mx-16 md:px-16">
        <div
          ref={grid}
          role="grid"
          aria-label={database.title || "Base de données"}
          aria-rowcount={rows.length + 1}
          style={{ width: totalWidth, minWidth: "100%" }}
          onKeyDown={onKeyDown}
          onBlur={(event) => {
            if (!editing && !event.currentTarget.contains(event.relatedTarget as Node | null)) setActive(null);
          }}
        >
          <div role="row" className="flex border-y border-line text-muted">
            <div style={{ width: GUTTER }} className="flex-none" />
            {columns.map((column) => (
              <HeaderCell
                key={column.id}
                property={column.property}
                initiallyOpen={column.id === justAdded}
                width={widthOf(column)}
                sort={sort?.propertyId === column.id ? sort.direction : null}
                onSort={(direction) => setSort(column.id, direction)}
                onResize={(width) => setDragWidth({ id: column.id, width })}
                onResizeEnd={(width) => {
                  saveWidth(column.id, width);
                  setDragWidth(null);
                }}
              />
            ))}
            <AddProperty onAdd={addProperty} />
          </div>

          {rows.map((row, rowIndex) => (
            <div key={row.id} role="row" aria-rowindex={rowIndex + 2} className="group/row flex border-b border-line">
              <div style={{ width: GUTTER }} className="flex flex-none items-center justify-center opacity-0 focus-within:opacity-100 group-hover/row:opacity-100 has-[[data-state=open]]:opacity-100">
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <IconButton label="Actions sur la ligne">
                      <MoreHorizontal className="size-4" />
                    </IconButton>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content align="start" sideOffset={4} className={cx(panel, "w-52 p-1")}>
                      <DropdownMenu.Item className={menuItem} onSelect={() => void navigate({ to: "/p/$pageId", params: { pageId: row.id } })}>
                        <Maximize2 className="size-4 text-muted" /> Ouvrir la page
                      </DropdownMenu.Item>
                      <DropdownMenu.Item className={menuItem} onSelect={() => mutate([{ type: "page.trash", id: row.id }])}>
                        <Trash2 className="size-4 text-muted" /> Supprimer
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              </div>
              {columns.map((column) => {
                const property = column.property;
                const isActive = active?.row === row.id && active.prop === column.id;
                const isEditing = isActive && editing !== null;
                const computed = isComputed(property);
                return (
                  <div
                    key={column.id}
                    role="gridcell"
                    tabIndex={-1}
                    data-cell={`${row.id}:${column.id}`}
                    aria-selected={isActive}
                    style={{ width: widthOf(column) }}
                    className={cx(
                      "relative flex-none cursor-default border-r border-line outline-none",
                      isActive && !isEditing && "z-10 ring-2 ring-inset ring-accent/70",
                    )}
                    onClick={() => {
                      if (isEditing) return;
                      setActive({ row: row.id, prop: column.id });
                      setEditing(computed || property.type === "checkbox" ? null : { seed: null });
                    }}
                  >
                    <PropertyValue
                      page={row}
                      property={property}
                      variant="cell"
                      editing={isEditing}
                      seed={isEditing ? editing.seed : null}
                      onEditing={(next) => {
                        setActive({ row: row.id, prop: column.id });
                        setEditing(next ? { seed: null } : null);
                      }}
                      onTab={(backwards) => move({ row: row.id, prop: column.id }, 0, backwards ? -1 : 1, true)}
                    />
                    {property.type === "title" && !isEditing && (
                      <button
                        type="button"
                        tabIndex={-1}
                        className="absolute right-1.5 top-1/2 flex h-6 -translate-y-1/2 items-center gap-1 rounded bg-raised px-1.5 text-xs font-medium text-muted opacity-0 shadow-pop hover:text-ink group-hover/row:opacity-100"
                        onClick={(event) => {
                          event.stopPropagation();
                          void navigate({ to: "/p/$pageId", params: { pageId: row.id } });
                        }}
                      >
                        <Maximize2 className="size-3" /> Ouvrir
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ))}

          <button type="button" className="flex h-[34px] w-full items-center gap-1.5 border-b border-line text-left text-faint hover:bg-hover hover:text-muted" style={{ paddingLeft: GUTTER + 8 }} onClick={addRow}>
            <Plus className="size-4" /> Nouvelle ligne
          </button>
          <div className="h-9 pt-2 text-xs text-faint" style={{ paddingLeft: GUTTER + 8 }}>
            {rows.length} {rows.length > 1 ? "lignes" : "ligne"}
          </div>
        </div>
      </div>
    </div>
  );
}

function HeaderCell({
  property,
  initiallyOpen,
  width,
  sort,
  onSort,
  onResize,
  onResizeEnd,
}: {
  property: Property;
  initiallyOpen: boolean;
  width: number;
  sort: SortDirection | null;
  onSort(direction: SortDirection | null): void;
  onResize(width: number): void;
  onResizeEnd(width: number): void;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const Icon = propertyMeta[property.type]?.icon;
  const drag = useRef<{ startX: number; startWidth: number; width: number } | null>(null);

  return (
    <div role="columnheader" style={{ width }} className="relative flex-none border-r border-line">
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button type="button" className="flex h-[34px] w-full items-center gap-1.5 px-2 text-left text-sm hover:bg-hover data-[state=open]:bg-hover">
            {Icon && <Icon className="size-4 flex-none" strokeWidth={1.75} />}
            <span className="min-w-0 flex-1 truncate">{property.name}</span>
            {sort && (sort === "asc" ? <ArrowUp className="size-3.5 flex-none" /> : <ArrowDown className="size-3.5 flex-none" />)}
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="start" sideOffset={2} collisionPadding={8} className={cx(panel, "w-64 p-1")}>
            <PropertyMenu property={property} sort={sort} onSort={onSort} onClose={() => setOpen(false)} />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={`Redimensionner ${property.name}`}
        className="absolute -right-[3px] top-0 z-20 h-full w-[5px] cursor-col-resize hover:bg-accent/50 active:bg-accent"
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
        onPointerUp={() => {
          if (!drag.current) return;
          const { width: final, startWidth } = drag.current;
          drag.current = null;
          if (final !== startWidth) onResizeEnd(final);
        }}
      />
    </div>
  );
}

const numberFormats: { id: NumberFormat; label: string }[] = [
  { id: "number", label: "Nombre" },
  { id: "integer", label: "Entier" },
  { id: "percent", label: "Pourcentage" },
  { id: "euro", label: "Euro" },
  { id: "dollar", label: "Dollar" },
];

function PropertyMenu({
  property,
  sort,
  onSort,
  onClose,
}: {
  property: Property;
  sort: SortDirection | null;
  onSort(direction: SortDirection | null): void;
  onClose(): void;
}) {
  const [name, setName] = useState(property.name);
  const [section, setSection] = useState<"main" | "type" | "format">("main");
  const isTitle = property.type === "title";
  const latestName = useRef(name);
  latestName.current = name;

  const rename = () => {
    const next = latestName.current.trim();
    if (next && next !== property.name) mutate([{ type: "property.update", id: property.id, patch: { name: next } }]);
  };
  // Closing the menu by clicking elsewhere keeps the typed name.
  useEffect(() => rename, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (section === "type") {
    return (
      <div>
        <div className={menuLabel}>Type de propriété</div>
        {creatableTypes.map((type) => {
          const meta = propertyMeta[type]!;
          return (
            <button
              key={type}
              type="button"
              className={menuItem}
              onClick={() => {
                if (type !== property.type) mutate([{ type: "property.update", id: property.id, patch: { propertyType: type } }]);
                onClose();
              }}
            >
              <meta.icon className="size-4 text-muted" strokeWidth={1.75} />
              <span className="flex-1">{meta.label}</span>
              {type === property.type && <span className="text-xs text-faint">actuel</span>}
            </button>
          );
        })}
      </div>
    );
  }

  if (section === "format") {
    return (
      <div>
        <div className={menuLabel}>Format du nombre</div>
        {numberFormats.map((format) => (
          <button
            key={format.id}
            type="button"
            className={menuItem}
            onClick={() => {
              mutate([{ type: "property.update", id: property.id, patch: { config: { numberFormat: format.id } } }]);
              onClose();
            }}
          >
            <span className="flex-1">{format.label}</span>
            {(property.config.numberFormat ?? "number") === format.id && <span className="text-xs text-faint">actuel</span>}
          </button>
        ))}
      </div>
    );
  }

  return (
    <div>
      <div className="p-1">
        <TextInput
          autoFocus
          value={name}
          aria-label="Nom de la propriété"
          onFocus={(event) => event.target.select()}
          className="h-8"
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") onClose();
          }}
        />
      </div>
      {!isTitle && (
        <button type="button" className={menuItem} onClick={() => setSection("type")}>
          <span className="flex-1">Type</span>
          <span className="text-muted">{propertyMeta[property.type]?.label}</span>
          <ChevronRight className="size-3.5 text-faint" />
        </button>
      )}
      {property.type === "number" && (
        <button type="button" className={menuItem} onClick={() => setSection("format")}>
          <span className="flex-1">Format</span>
          <span className="text-muted">{numberFormats.find((format) => format.id === (property.config.numberFormat ?? "number"))?.label}</span>
          <ChevronRight className="size-3.5 text-faint" />
        </button>
      )}
      <div className="my-1 h-px bg-line" />
      <button type="button" className={menuItem} onClick={() => (onSort(sort === "asc" ? null : "asc"), onClose())}>
        <ArrowUp className="size-4 text-muted" /> <span className="flex-1">Tri croissant</span>
        {sort === "asc" && <span className="text-xs text-faint">actif</span>}
      </button>
      <button type="button" className={menuItem} onClick={() => (onSort(sort === "desc" ? null : "desc"), onClose())}>
        <ArrowDown className="size-4 text-muted" /> <span className="flex-1">Tri décroissant</span>
        {sort === "desc" && <span className="text-xs text-faint">actif</span>}
      </button>
      {!isTitle && (
        <>
          <div className="my-1 h-px bg-line" />
          <button
            type="button"
            className={menuItem}
            onClick={() => {
              latestName.current = property.name;
              mutate([{ type: "property.delete", id: property.id }]);
              onClose();
            }}
          >
            <Trash2 className="size-4 text-muted" /> Supprimer la propriété
          </button>
        </>
      )}
    </div>
  );
}

function AddProperty({ onAdd }: { onAdd(type: PropertyType): void }) {
  const [open, setOpen] = useState(false);
  const added = useRef(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" aria-label="Ajouter une propriété" title="Ajouter une propriété" className="flex h-[34px] w-11 flex-none items-center justify-center hover:bg-hover data-[state=open]:bg-hover">
          <Plus className="size-4" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={2}
          collisionPadding={8}
          className={cx(panel, "w-60 p-1")}
          // After a creation, focus goes to the menu of the new property, not back to this button.
          onCloseAutoFocus={(event) => {
            if (added.current) event.preventDefault();
            added.current = false;
          }}
        >
          <div className={menuLabel}>Nouvelle propriété</div>
          {creatableTypes.map((type) => {
            const meta = propertyMeta[type]!;
            return (
              <button
                key={type}
                type="button"
                className={menuItem}
                onClick={() => {
                  added.current = true;
                  onAdd(type);
                  setOpen(false);
                }}
              >
                <meta.icon className="size-4 text-muted" strokeWidth={1.75} />
                {meta.label}
              </button>
            );
          })}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
