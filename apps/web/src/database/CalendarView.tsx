import { dayOf, dayString, isDateValue, readValue, toJsDate, valueText, type DateValue, type Page, type Property } from "@app/shared";
import { DndContext, DragOverlay, pointerWithin, useDraggable, useDroppable } from "@dnd-kit/core";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { Popover } from "radix-ui";
import { useMemo, useState } from "react";
import { locale, t } from "../i18n";
import { cx, IconButton, menuItem, panel } from "../ui";
import { NameInput } from "./BoardView";
import { useCardSensors } from "./drag";
import { formatTime, writeValue } from "./meta";
import { formatMonth, monthDays, WEEKDAYS } from "./pickers";
import type { ViewProps } from "./DatabaseView";

/** Moves a stored date by whole days, keeping its time of day. */
function shift(value: string, days: number): string {
  const date = toJsDate(value);
  if (!date) return value;
  date.setDate(date.getDate() + days);
  return value.length > 10 ? date.toISOString() : dayString(date);
}

/** The time of day a row starts at, shown on the day it starts. */
function startTime(row: Page, property: Property, day: string): string {
  const value = row.props[property.id];
  return property.type === "date" && isDateValue(value) && value.includeTime && dayOf(value, property) === day ? formatTime(value.start) : "";
}

/** Entries a day lists before the rest folds behind a button: a busy day stays readable and a month of thousands of rows stays light. */
const DAY_LIMIT = 6;

const daysBetween = (from: string, to: string) => Math.round((toJsDate(to)!.getTime() - toJsDate(from)!.getTime()) / 86_400_000);

export function CalendarView({ view, db, rows, columns, values, canEdit, embedded, openRow, addRow, fresh, onFreshHandled }: ViewProps) {
  const property = view.config.dateBy ? db.propertiesById[view.config.dateBy] : undefined;
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const sensors = useCardSensors();
  const [dragging, setDragging] = useState<{ row: Page; from: string } | null>(null);
  const [unfolded, setUnfolded] = useState<string | null>(null);
  const titleProperty = db.properties.find((item) => item.type === "title");

  const days = useMemo(() => {
    const all = monthDays(month);
    // The sixth week is dropped when it belongs entirely to the next month.
    return all[35]!.getMonth() === month.getMonth() ? all : all.slice(0, 35);
  }, [month]);

  const { byDay, undated } = useMemo(() => {
    const byDay = new Map<string, Page[]>();
    const undated: Page[] = [];
    if (!property) return { byDay, undated };
    const first = dayString(days[0]!);
    const last = dayString(days.at(-1)!);
    for (const row of rows) {
      const value = readValue(row, property, values);
      const start = dayOf(value, property);
      if (!start) {
        undated.push(row);
        continue;
      }
      const end = isDateValue(value) && value.end ? (dayOf({ start: value.end }, property) ?? start) : start;
      // A range shows on each of its days that the month displays.
      for (let day = start < first ? first : start, guard = 0; day <= end && day <= last && guard < 42; day = shift(day, 1), guard++) {
        const list = byDay.get(day);
        if (list) list.push(row);
        else byDay.set(day, [row]);
      }
    }
    return { byDay, undated };
  }, [rows, property, values, days]);

  if (!property) {
    return <p className="py-10 text-center text-sm text-muted">{t("Choisissez dans la barre ci-dessus la date qui place les lignes dans le calendrier.")}</p>;
  }

  const writable = canEdit && property.type === "date";
  const today = dayString(new Date());
  const details = columns.filter((column) => column.visible && column.property.type !== "title" && column.id !== property.id).map((column) => column.property);

  const moveTo = (row: Page, from: string, to: string) => {
    const value = readValue(row, property, values);
    const delta = daysBetween(from, to);
    if (!isDateValue(value) || delta === 0) return;
    const next: DateValue = { ...value, start: shift(value.start, delta) };
    if (value.end) next.end = shift(value.end, delta);
    writeValue(row, property, next);
  };

  return (
    <div className="pt-2">
      <div className="flex h-9 items-center gap-1">
        <span className="px-1 text-sm font-semibold">{formatMonth(month)}</span>
        <span className="flex-1" />
        {undated.length > 0 && (
          <Popover.Root>
            <Popover.Trigger asChild>
              <button type="button" className="h-7 rounded-md px-2 text-sm text-muted hover:bg-hover data-[state=open]:bg-hover">
                {t("Sans date ({count})", { count: undated.length })}
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content align="end" sideOffset={4} collisionPadding={8} className={cx(panel, "max-h-80 w-72 overflow-y-auto p-1")}>
                {undated.map((row) => (
                  <button key={row.id} type="button" className={menuItem} onClick={() => openRow(row.id)}>
                    {row.icon && <span>{row.icon}</span>}
                    <span className={cx("min-w-0 flex-1 truncate", !row.title && "text-faint")}>{row.title || t("Sans titre")}</span>
                  </button>
                ))}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        )}
        <button type="button" className="h-7 rounded-md px-2 text-sm text-muted hover:bg-hover" onClick={() => setMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1))}>
          {t("Aujourd'hui")}
        </button>
        <IconButton label={t("Mois précédent")} className="size-7" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>
          <ChevronLeft className="size-4" />
        </IconButton>
        <IconButton label={t("Mois suivant")} className="size-7" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>
          <ChevronRight className="size-4" />
        </IconButton>
      </div>

      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragStart={({ active }) => {
          const [from, rowId] = String(active.id).split("|");
          const row = rows.find((item) => item.id === rowId);
          if (row && from) setDragging({ row, from });
        }}
        onDragEnd={({ over }) => {
          if (dragging && over) moveTo(dragging.row, dragging.from, String(over.id));
          setDragging(null);
        }}
        onDragCancel={() => setDragging(null)}
      >
        <div className={cx("overflow-x-auto", !embedded && "-mx-6 px-6 md:-mx-16 md:px-16")}>
          <div className="min-w-[720px]">
            <div className="grid grid-cols-7 border-b border-line text-xs text-faint">
              {WEEKDAYS.map((name) => (
                <div key={name} className="px-2 py-1.5 text-right">
                  {name}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7 border-l border-line">
              {days.map((date) => {
                const day = dayString(date);
                const entries = byDay.get(day) ?? [];
                // One hidden entry would take the room of the button that reveals it. The row being named always shows.
                const folded = unfolded !== day && entries.length > DAY_LIMIT + 1;
                const shown = folded ? entries.filter((row, index) => index < DAY_LIMIT || row.id === fresh) : entries;
                return (
                  <Day
                    key={day}
                    day={day}
                    label={date.getDate() === 1 ? date.toLocaleDateString(locale, { day: "numeric", month: "short" }) : String(date.getDate())}
                    outside={date.getMonth() !== month.getMonth()}
                    weekend={date.getDay() === 0 || date.getDay() === 6}
                    today={day === today}
                    onAdd={writable ? () => addRow({ [property.id]: { start: day } }) : undefined}
                  >
                    {shown.map((row) => (
                      <Entry
                        key={row.id}
                        id={`${day}|${row.id}`}
                        row={row}
                        time={startTime(row, property, day)}
                        details={details.map((item) => valueText(row, item, values)).filter(Boolean).join(" · ")}
                        draggable={writable && fresh !== row.id}
                        faded={dragging?.row.id === row.id}
                        naming={fresh === row.id && titleProperty ? (title) => (title && writeValue(row, titleProperty, title), onFreshHandled()) : undefined}
                        onOpen={() => openRow(row.id)}
                      />
                    ))}
                    {entries.length > DAY_LIMIT + 1 && (
                      <button type="button" className="rounded-md px-1.5 py-0.5 text-left text-xs text-muted hover:bg-hover" onClick={() => setUnfolded(folded ? day : null)}>
                        {folded ? t("{count} de plus", { count: entries.length - shown.length }) : t("Réduire")}
                      </button>
                    )}
                  </Day>
                );
              })}
            </div>
          </div>
        </div>
        <DragOverlay dropAnimation={null}>{dragging && <EntryFace row={dragging.row} time="" details="" className="cursor-grabbing shadow-pop" />}</DragOverlay>
      </DndContext>
    </div>
  );
}

function Day({ day, label, outside, weekend, today, onAdd, children }: { day: string; label: string; outside: boolean; weekend: boolean; today: boolean; onAdd?: () => void; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: day });
  return (
    <div ref={setNodeRef} className={cx("group/day min-h-28 border-b border-r border-line p-1", isOver ? "bg-accent-soft" : weekend && "bg-side")}>
      <div className="mb-1 flex h-6 items-center justify-end gap-1">
        {onAdd && (
          <IconButton label={t("Ajouter ce jour-là")} className="mr-auto size-5 opacity-0 focus-visible:opacity-100 group-hover/day:opacity-100 pointer-coarse:opacity-100" onClick={onAdd}>
            <Plus className="size-3.5" />
          </IconButton>
        )}
        <span className={cx("flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 text-xs tabular-nums", today ? "bg-accent font-semibold text-accent-ink" : outside ? "text-faint" : "text-muted")}>{label}</span>
      </div>
      <div className="flex flex-col gap-1">{children}</div>
    </div>
  );
}

function Entry({
  id,
  row,
  time,
  details,
  draggable,
  faded,
  naming,
  onOpen,
}: {
  id: string;
  row: Page;
  time: string;
  details: string;
  draggable: boolean;
  faded: boolean;
  naming?: (title: string) => void;
  onOpen(): void;
}) {
  const { setNodeRef, listeners } = useDraggable({ id, disabled: !draggable });
  return (
    <div
      ref={setNodeRef}
      role="button"
      tabIndex={0}
      className={cx("cursor-pointer touch-manipulation select-none rounded-md outline-none [-webkit-touch-callout:none] focus-visible:ring-2 focus-visible:ring-accent/70", faded && "opacity-40")}
      onClick={() => !naming && onOpen()}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target === event.currentTarget) onOpen();
      }}
      {...listeners}
    >
      <EntryFace row={row} time={time} details={details} title={naming ? <NameInput className="text-[13px]" onDone={naming} /> : undefined} />
    </div>
  );
}

function EntryFace({ row, time, details, title, className }: { row: Page; time: string; details: string; title?: React.ReactNode; className?: string }) {
  return (
    <div className={cx("rounded-md border border-line bg-raised px-1.5 py-1 text-[13px] leading-snug hover:border-line-strong", className)}>
      <div className="flex min-w-0 items-baseline gap-1">
        {time && <span className="flex-none text-xs tabular-nums text-muted">{time}</span>}
        {row.icon && <span className="flex-none text-xs">{row.icon}</span>}
        {title ?? <span className={cx("min-w-0 truncate font-medium", !row.title && "text-faint")}>{row.title || t("Sans titre")}</span>}
      </div>
      {details && <div className="truncate text-xs text-muted">{details}</div>}
    </div>
  );
}
