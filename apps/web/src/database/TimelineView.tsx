import { dayString, isDateValue, readValue, rowSpan, toJsDate, type DateValue, type Page } from "@app/shared";
import { ChevronLeft, ChevronRight, FileText } from "lucide-react";
import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { locale, t } from "../i18n";
import { Button, cx, IconButton } from "../ui";
import type { ViewProps } from "./DatabaseView";
import { writeValue } from "./meta";

const SCALES = {
  week: { dayWidth: 64, days: 28, step: 7 },
  month: { dayWidth: 28, days: 70, step: 28 },
  quarter: { dayWidth: 9, days: 210, step: 91 },
} as const;
const ROW_HEIGHT = 34;
const LABEL_WIDTH = 220;

const addDays = (day: string, count: number): string => {
  const date = toJsDate(day)!;
  date.setDate(date.getDate() + count);
  return dayString(date);
};
const daysBetween = (from: string, to: string) => Math.round((toJsDate(to)!.getTime() - toJsDate(from)!.getTime()) / 86_400_000);

/** Moves a stored date by whole days, keeping its time of day. */
function shifted(value: string, days: number): string {
  const date = toJsDate(value);
  if (!date) return value;
  date.setDate(date.getDate() + days);
  return value.length > 10 ? date.toISOString() : dayString(date);
}

const monthName = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" });
const dayName = new Intl.DateTimeFormat(locale, { weekday: "narrow" });

type Drag = { row: Page; mode: "move" | "start" | "end"; x: number; days: number };

/**
 * Rows as bars across time, from the start to the end of a date, the way a project is planned.
 * A bar moves by dragging it and stretches by its ends; a row without a date gets one by a click
 * on its line.
 */
export function TimelineView({ view, db, rows, values, canEdit, openRow, update }: ViewProps) {
  const property = view.config.dateBy ? db.propertiesById[view.config.dateBy] : undefined;
  const scale = SCALES[view.config.timelineScale ?? "month"];
  const today = dayString(new Date());
  const [anchor, setAnchor] = useState(() => addDays(today, -Math.round(scale.days / 5)));
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);

  const days = useMemo(() => Array.from({ length: scale.days }, (_unused, index) => addDays(anchor, index)), [anchor, scale.days]);
  const spans = useMemo(() => new Map(rows.map((row) => [row.id, property ? rowSpan(row, property, values) : null])), [rows, property, values]);

  if (!property) return <p className="py-10 text-center text-sm text-muted">{t("Choisissez dans la barre ci-dessus la date qui place les lignes sur la chronologie.")}</p>;
  const writable = canEdit && property.type === "date";
  const width = scale.days * scale.dayWidth;
  const last = days.at(-1)!;

  const write = (row: Page, mode: Drag["mode"], count: number) => {
    const value = readValue(row, property, values);
    if (!isDateValue(value) || count === 0) return;
    const finish = value.end ?? value.start;
    let start = mode === "end" ? value.start : shifted(value.start, count);
    let end = mode === "start" ? finish : shifted(finish, count);
    // Stretched past its other end, a bar shrinks to a single day there.
    if (end.slice(0, 10) < start.slice(0, 10)) {
      if (mode === "start") start = end;
      else end = start;
    }
    const { end: _previous, ...rest } = value;
    const next: DateValue = { ...rest, start, ...(end !== start ? { end } : {}) };
    writeValue(row, property, next);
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

  const months: { label: string; from: number; count: number }[] = [];
  days.forEach((day, index) => {
    const label = monthName.format(toJsDate(day)!);
    const previous = months.at(-1);
    if (previous?.label === label) previous.count++;
    else months.push({ label, from: index, count: 1 });
  });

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
          {rows.map((row) => {
            const span = spans.get(row.id);
            const moving = drag?.row.id === row.id ? drag : null;
            let start = span?.start;
            let end = span?.end;
            if (span && moving) {
              if (moving.mode !== "end") start = addDays(span.start, moving.days);
              if (moving.mode !== "start") end = addDays(span.end, moving.days);
              if (end! < start!) {
                if (moving.mode === "start") start = end;
                else end = start;
              }
            }
            const visible = start !== undefined && end !== undefined && end >= anchor && start <= last;
            const left = visible ? Math.max(0, daysBetween(anchor, start!)) * scale.dayWidth : 0;
            const right = visible ? (Math.min(scale.days - 1, daysBetween(anchor, end!)) + 1) * scale.dayWidth : 0;
            const barWidth = Math.max(right - left, scale.dayWidth);
            // A bar too short for its title has it written after it.
            const outside = barWidth < 80;
            return (
              <div key={row.id} className="flex border-b border-line/60 last:border-b-0" style={{ height: ROW_HEIGHT }}>
                <button
                  type="button"
                  className="sticky left-0 z-[6] flex flex-none items-center gap-1.5 border-r border-line bg-bg px-2 text-left text-sm hover:bg-hover"
                  style={{ width: LABEL_WIDTH }}
                  onClick={() => openRow(row.id)}
                >
                  <span className="flex w-4 flex-none justify-center">{row.icon ?? <FileText className="size-3.5 text-faint" strokeWidth={1.75} />}</span>
                  <span className={cx("truncate", !row.title && "text-faint")}>{row.title || t("Sans titre")}</span>
                </button>
                <div
                  className={cx("relative", !span && writable && "cursor-copy")}
                  style={{ width }}
                  onClick={(event) => {
                    if (span || !writable) return;
                    const box = event.currentTarget.getBoundingClientRect();
                    writeValue(row, property, { start: days[Math.floor((event.clientX - box.left) / scale.dayWidth)]! });
                  }}
                  title={!span && writable ? t("Cliquez pour placer cette ligne à ce jour") : undefined}
                >
                  {visible && (
                    <div
                      role="button"
                      tabIndex={0}
                      aria-label={row.title || t("Sans titre")}
                      className={cx(
                        "absolute top-1 flex h-[26px] touch-none select-none items-center overflow-hidden rounded-md border border-accent/40 bg-accent-soft px-2 text-xs font-medium text-ink shadow-[0_1px_2px_rgb(0_0_0/0.06)]",
                        writable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
                        moving && "ring-2 ring-accent/50",
                      )}
                      style={{ left, width: barWidth }}
                      onPointerDown={(event) => (writable ? startDrag(event, row, "move") : undefined)}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (!writable) openRow(row.id);
                      }}
                      onKeyDown={(event) => event.key === "Enter" && openRow(row.id)}
                    >
                      {writable && <span className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize" onPointerDown={(event) => startDrag(event, row, "start")} />}
                      {!outside && <span className="truncate">{row.title || t("Sans titre")}</span>}
                      {writable && <span className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize" onPointerDown={(event) => startDrag(event, row, "end")} />}
                    </div>
                  )}
                  {visible && outside && (
                    <span className="pointer-events-none absolute top-1 flex h-[26px] max-w-60 items-center truncate whitespace-nowrap text-xs text-muted" style={{ left: left + barWidth + 6 }}>
                      {row.title || t("Sans titre")}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
