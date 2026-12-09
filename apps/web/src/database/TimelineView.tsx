import { dayString, isDateValue, isIdList, localDay, readValue, roleProperty, rowSpan, shiftDay, shiftDependents, toJsDate, type DateValue, type ID, type Op, type Page } from "@app/shared";
import { ChevronLeft, ChevronRight, FileText } from "lucide-react";
import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { locale, plural, t } from "../i18n";
import { mutate, notify } from "../lib/store";
import { Button, cx, IconButton } from "../ui";
import type { ViewProps } from "./DatabaseView";
import { writeValue } from "./meta";
import { Switch } from "./pickers";
import { useVisibleSpan } from "./window";

const SCALES = {
  week: { dayWidth: 64, days: 28, step: 7 },
  month: { dayWidth: 28, days: 70, step: 28 },
  quarter: { dayWidth: 9, days: 210, step: 91 },
} as const;
const ROW_HEIGHT = 34;
const LABEL_WIDTH = 220;
/** Under this width a bar has its title written after it. */
const TITLE_INSIDE = 80;
/** How far above and below the screen lines are drawn ahead of the scroll. */
const MARGIN = 600;

const addDays = (day: string, count: number): string => {
  const date = toJsDate(day)!;
  date.setDate(date.getDate() + count);
  return dayString(date);
};
const daysBetween = (from: string, to: string) => Math.round((toJsDate(to)!.getTime() - toJsDate(from)!.getTime()) / 86_400_000);

const monthName = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" });
const dayName = new Intl.DateTimeFormat(locale, { weekday: "narrow" });

type Drag = { row: Page; mode: "move" | "start" | "end"; x: number; days: number };

/** Where a row's bar is drawn, from the left of the time area, when it shows at all. */
interface Bar {
  row: Page;
  index: number;
  dated: boolean;
  visible: boolean;
  left: number;
  width: number;
}

/**
 * Rows as bars across time, from the start to the end of a date, the way a project is planned.
 * A bar moves by dragging it and stretches by its ends; a row without a date gets one by a click
 * on its line. With dependencies, an arrow goes from each task to those waiting on it, and a task
 * pushed past the start of one waiting on it pushes that one along.
 */
export function TimelineView({ view, db, rows, values, canEdit, openRow, update }: ViewProps) {
  const property = view.config.dateBy ? db.propertiesById[view.config.dateBy] : undefined;
  const blockedBy = roleProperty(db.properties, "blocked_by");
  const scale = SCALES[view.config.timelineScale ?? "month"];
  const today = dayString(new Date());
  const [anchor, setAnchor] = useState(() => addDays(today, -Math.round(scale.days / 5)));
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);

  const days = useMemo(() => Array.from({ length: scale.days }, (_unused, index) => addDays(anchor, index)), [anchor, scale.days]);
  const spans = useMemo(() => new Map(rows.map((row) => [row.id, property ? rowSpan(row, property, values) : null])), [rows, property, values]);
  // Only the lines near the screen are drawn: a database of thousands of rows stays quick to scroll.
  const body = useRef<HTMLDivElement>(null);
  const span = useVisibleSpan(body, MARGIN);

  if (!property) return <p className="py-10 text-center text-sm text-muted">{t("Choisissez dans la barre ci-dessus la date qui place les lignes sur la chronologie.")}</p>;
  const writable = canEdit && property.type === "date";
  const shifting = blockedBy !== undefined && view.config.shiftDependents !== false;
  const width = scale.days * scale.dayWidth;
  const last = days.at(-1)!;

  const write = (row: Page, mode: Drag["mode"], count: number) => {
    const value = readValue(row, property, values);
    if (!isDateValue(value) || count === 0) return;
    const finish = value.end ?? value.start;
    let start = mode === "end" ? value.start : shiftDay(value.start, count);
    let end = mode === "start" ? finish : shiftDay(finish, count);
    // Stretched past its other end, a bar shrinks to a single day there.
    if (localDay(end) < localDay(start)) {
      if (mode === "start") start = end;
      else end = start;
    }
    const { end: _previous, ...rest } = value;
    const next: DateValue = { ...rest, start, ...(end !== start ? { end } : {}) };
    if (!shifting) return writeValue(row, property, next);
    // Every row of the database, not only those this view shows: a hidden task waits all the same.
    const pushed = shiftDependents(db.rows, property, blockedBy!, new Map([[row.id, next]]), values);
    const ops: Op[] = [{ type: "page.setProps", id: row.id, props: { [property.id]: next } }];
    for (const [id, value] of pushed) ops.push({ type: "page.setProps", id, props: { [property.id]: value } });
    if (mutate(ops) && pushed.size > 0) notify(plural(pushed.size, "{count} tâche dépendante décalée", "{count} tâches dépendantes décalées"));
  };

  const startDrag = (event: ReactPointerEvent, row: Page, mode: Drag["mode"]) => {
    if (!writable) return;
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    const state = { row, mode, x: event.clientX, days: 0 };
    dragRef.current = state;
    setDrag(state);
  };
  const moveDrag = (event: ReactPointerEvent) => {
    const current = dragRef.current;
    if (!current) return;
    const days = Math.round((event.clientX - current.x) / scale.dayWidth);
    if (days !== current.days) setDrag((dragRef.current = { ...current, days }));
  };
  const endDrag = () => {
    const current = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    // A click without a move opens the row.
    if (current && current.days === 0 && current.mode === "move") openRow(current.row.id);
    else if (current) write(current.row, current.mode, current.days);
  };

  const months: { label: string; count: number }[] = [];
  for (const day of days) {
    const label = monthName.format(toJsDate(day)!);
    const previous = months.at(-1);
    if (previous?.label === label) previous.count++;
    else months.push({ label, count: 1 });
  }

  // Where each bar is, the one being dragged where it is going.
  const bars = new Map<ID, Bar>();
  rows.forEach((row, index) => {
    const span = spans.get(row.id);
    let start = span?.start;
    let end = span?.end;
    if (span && drag?.row.id === row.id) {
      if (drag.mode !== "end") start = addDays(span.start, drag.days);
      if (drag.mode !== "start") end = addDays(span.end, drag.days);
      if (end! < start!) {
        if (drag.mode === "start") start = end;
        else end = start;
      }
    }
    const visible = start !== undefined && end !== undefined && end >= anchor && start <= last;
    const left = visible ? Math.max(0, daysBetween(anchor, start!)) * scale.dayWidth : 0;
    const right = visible ? (Math.min(scale.days - 1, daysBetween(anchor, end!)) + 1) * scale.dayWidth : 0;
    bars.set(row.id, { row, index, dated: span !== null && span !== undefined, visible, left, width: Math.max(right - left, scale.dayWidth) });
  });

  const near = (index: number) => (index + 1) * ROW_HEIGHT > span.top && index * ROW_HEIGHT < span.bottom;
  const drawn = rows.filter((row, index) => near(index) || drag?.row.id === row.id);

  // From the end of each task to the start of each one waiting on it, both in the time shown, and
  // one of them near the screen.
  const arrows: { key: string; path: string; late: boolean }[] = [];
  if (blockedBy) {
    for (const bar of bars.values()) {
      const blockers = readValue(bar.row, blockedBy, values);
      if (!bar.visible || !isIdList(blockers)) continue;
      for (const id of blockers) {
        const from = bars.get(id);
        if (!from?.visible || id === bar.row.id) continue;
        const [high, low] = from.index < bar.index ? [from.index, bar.index] : [bar.index, from.index];
        if ((low + 1) * ROW_HEIGHT <= span.top || high * ROW_HEIGHT >= span.bottom) continue;
        const x1 = from.left + from.width;
        const y1 = from.index * ROW_HEIGHT + ROW_HEIGHT / 2;
        const x2 = bar.left;
        const y2 = bar.index * ROW_HEIGHT + ROW_HEIGHT / 2;
        const down = y2 > y1 ? 1 : -1;
        // Straight across when there is room, around when the task starts before the other ends.
        const path =
          x2 - x1 >= 16
            ? `M${x1},${y1} H${x1 + 8} V${y2} H${x2 - 1}`
            : `M${x1},${y1} H${x1 + 8} V${y2 - (down * ROW_HEIGHT) / 2} H${x2 - 10} V${y2} H${x2 - 1}`;
        arrows.push({ key: `${id}>${bar.row.id}`, path, late: spans.get(bar.row.id)!.start <= spans.get(id)!.end });
      }
    }
  }

  return (
    <div className="py-2">
      <div className="flex items-center gap-1 pb-2">
        <IconButton label={t("Plus tôt")} onClick={() => setAnchor(addDays(anchor, -scale.step))}>
          <ChevronLeft className="size-4" />
        </IconButton>
        <Button className="h-7 px-2" onClick={() => setAnchor(addDays(today, -Math.round(scale.days / 5)))}>
          {t("Aujourd'hui")}
        </Button>
        <IconButton label={t("Plus tard")} onClick={() => setAnchor(addDays(anchor, scale.step))}>
          <ChevronRight className="size-4" />
        </IconButton>
        {blockedBy && canEdit && (
          <label className="ml-3 flex items-center gap-2 text-xs text-muted">
            <Switch label={t("Décaler les tâches dépendantes")} checked={shifting} onChange={(on) => update({ shiftDependents: on })} />
            {t("Décaler les tâches dépendantes")}
          </label>
        )}
        <div className="ml-auto flex rounded-md border border-line p-0.5 text-xs" role="radiogroup" aria-label={t("Échelle")}>
          {(["week", "month", "quarter"] as const).map((key) => (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={(view.config.timelineScale ?? "month") === key}
              className={cx("h-6 rounded px-2", (view.config.timelineScale ?? "month") === key ? "bg-active font-medium text-ink" : "text-muted hover:text-ink")}
              onClick={() => update({ timelineScale: key })}
            >
              {key === "week" ? t("Semaine") : key === "month" ? t("Mois") : t("Trimestre")}
            </button>
          ))}
        </div>
      </div>
      <div className="overflow-x-auto rounded-md border border-line" onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}>
        <div className="relative" style={{ width: LABEL_WIDTH + width }}>
          {/* The scale: months, then days. */}
          <div className="sticky top-0 z-10 flex border-b border-line bg-bg">
            <div className="sticky left-0 z-10 flex-none border-r border-line bg-bg" style={{ width: LABEL_WIDTH }} />
            <div className="relative" style={{ width }}>
              <div className="flex h-6 text-xs font-medium capitalize text-muted">
                {months.map((month) => (
                  <div key={month.label} className="truncate border-l border-line px-1.5 leading-6 first:border-l-0" style={{ width: month.count * scale.dayWidth }}>
                    {month.label}
                  </div>
                ))}
              </div>
              {scale.dayWidth >= 20 && (
                <div className="flex h-6 text-[11px] text-faint">
                  {days.map((day) => (
                    <div key={day} className={cx("flex flex-none items-center justify-center gap-0.5", day === today && "font-semibold text-accent")} style={{ width: scale.dayWidth }}>
                      {scale.dayWidth >= 48 && <span>{dayName.format(toJsDate(day)!)}</span>}
                      {Number(day.slice(8))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {today >= anchor && today <= last && (
            <div className="pointer-events-none absolute bottom-0 top-0 z-[5] w-px bg-accent" style={{ left: LABEL_WIDTH + daysBetween(anchor, today) * scale.dayWidth + scale.dayWidth / 2 }} />
          )}

          {rows.length === 0 && <p className="px-3 py-6 text-sm text-muted">{t("Aucune ligne")}</p>}
          <div ref={body} className="relative" style={{ height: rows.length * ROW_HEIGHT }}>
            {arrows.length > 0 && (
              <svg className="pointer-events-none absolute top-0 z-[4] overflow-visible" style={{ left: LABEL_WIDTH, width, height: rows.length * ROW_HEIGHT }} aria-hidden>
                <defs>
                  <marker id={`arrow-${view.id}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                    <path d="M0,0 L8,4 L0,8 z" fill="var(--muted)" />
                  </marker>
                  <marker id={`late-${view.id}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                    <path d="M0,0 L8,4 L0,8 z" fill="var(--danger)" />
                  </marker>
                </defs>
                {arrows.map((arrow) => (
                  <path
                    key={arrow.key}
                    d={arrow.path}
                    fill="none"
                    stroke={arrow.late ? "var(--danger)" : "var(--muted)"}
                    strokeWidth="1.25"
                    markerEnd={`url(#${arrow.late ? "late" : "arrow"}-${view.id})`}
                  />
                ))}
              </svg>
            )}
            {drawn.map((row) => {
              const bar = bars.get(row.id)!;
              const moving = drag?.row.id === row.id;
              const outside = bar.width < TITLE_INSIDE;
              const title = row.title || t("Sans titre");
              return (
                <div key={row.id} className={cx("absolute inset-x-0 flex", bar.index < rows.length - 1 && "border-b border-line/60")} style={{ top: bar.index * ROW_HEIGHT, height: ROW_HEIGHT }}>
                  <button
                    type="button"
                    className="sticky left-0 z-[6] flex flex-none items-center gap-1.5 border-r border-line bg-bg px-2 text-left text-sm hover:bg-hover"
                    style={{ width: LABEL_WIDTH }}
                    onClick={() => openRow(row.id)}
                  >
                    <span className="flex w-4 flex-none justify-center">{row.icon ?? <FileText className="size-3.5 text-faint" strokeWidth={1.75} />}</span>
                    <span className={cx("truncate", !row.title && "text-faint")}>{title}</span>
                  </button>
                  <div
                    className={cx("relative", !bar.dated && writable && "cursor-copy")}
                    style={{ width }}
                    onClick={(event) => {
                      if (bar.dated || !writable) return;
                      const box = event.currentTarget.getBoundingClientRect();
                      writeValue(row, property, { start: days[Math.floor((event.clientX - box.left) / scale.dayWidth)]! });
                    }}
                    title={!bar.dated && writable ? t("Cliquez pour placer cette ligne à ce jour") : undefined}
                  >
                    {bar.visible && (
                      <div
                        role="button"
                        tabIndex={0}
                        aria-label={title}
                        className={cx(
                          "absolute top-1 flex h-[26px] touch-none select-none items-center overflow-hidden rounded-md border border-accent/40 bg-accent-soft px-2 text-xs font-medium text-ink shadow-[0_1px_2px_rgb(0_0_0/0.06)]",
                          writable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
                          moving && "ring-2 ring-accent/50",
                        )}
                        style={{ left: bar.left, width: bar.width }}
                        onPointerDown={(event) => (writable ? startDrag(event, row, "move") : undefined)}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (!writable) openRow(row.id);
                        }}
                        onKeyDown={(event) => event.key === "Enter" && openRow(row.id)}
                      >
                        {writable && <span className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize" onPointerDown={(event) => startDrag(event, row, "start")} />}
                        {!outside && <span className="truncate">{title}</span>}
                        {writable && <span className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize" onPointerDown={(event) => startDrag(event, row, "end")} />}
                      </div>
                    )}
                    {bar.visible && outside && (
                      <span className="pointer-events-none absolute top-1 flex h-[26px] max-w-60 items-center truncate whitespace-nowrap text-xs text-muted" style={{ left: bar.left + bar.width + 6 }}>
                        {title}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
