import { chartSeries, formatNumber, type ChartMeasure, type ChartPoint, type ChartType, type OptionColor } from "@app/shared";
import { ChartBar, ChartColumn, ChartLine, ChartPie } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { locale, t } from "../i18n";
import { cx } from "../ui";
import type { ViewProps } from "./DatabaseView";
import { propertyMeta } from "./meta";
import { Picker } from "./pickers";

/** Colours of groups that have none of their own, in turn. */
const PALETTE: OptionColor[] = ["blue", "green", "orange", "purple", "pink", "yellow", "red", "brown", "gray"];
const colorOf = (point: ChartPoint, index: number) => `var(--text-${point.color ?? PALETTE[index % PALETTE.length]})`;

const CHART_KINDS: { type: ChartType; label: string; icon: ReactNode }[] = [
  { type: "bar", label: t("Colonnes"), icon: <ChartColumn className="size-4" /> },
  { type: "horizontal", label: t("Barres"), icon: <ChartBar className="size-4" /> },
  { type: "line", label: t("Courbe"), icon: <ChartLine className="size-4" /> },
  { type: "donut", label: t("Anneau"), icon: <ChartPie className="size-4" /> },
];

/**
 * Rows summed up in a chart: one bar, point or slice per group of the property chosen above, as
 * many rows as it holds or the sum or average of a number among them. Drawn by hand, nothing to load.
 */
export function ChartView({ view, db, rows, values, canShape, update }: ViewProps) {
  const groupBy = view.config.groupBy ? db.propertiesById[view.config.groupBy] : undefined;
  const kind = view.config.chartType ?? "bar";
  const measure: ChartMeasure = view.config.chartMeasure ?? "count";
  const numbers = db.properties.filter((property) => property.type === "number" || property.type === "formula" || property.type === "rollup");
  const of = view.config.chartMeasureBy ? db.propertiesById[view.config.chartMeasureBy] : undefined;
  const counting = measure === "count" || !of;

  const points = useMemo(
    () =>
      groupBy
        ? chartSeries(rows, groupBy, { measure: counting ? "count" : measure, of, hideEmpty: view.config.hideEmptyGroups ?? true, labels: { none: t("Vide"), yes: t("Coché"), no: t("Non coché") } }, values)
        : [],
    [rows, groupBy, measure, of, counting, values, view.config.hideEmptyGroups],
  );
  const format = (value: number) => (counting ? formatNumber(value, {}, locale) : formatNumber(Math.round(value * 100) / 100, of!.config, locale));
  // Averages do not add up: their ring has no total, and no shares.
  const total = !counting && measure === "average" ? null : points.reduce((sum, point) => sum + point.value, 0);

  return (
    <div className="py-3">
      {canShape && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <div className="flex rounded-md border border-line p-0.5" role="radiogroup" aria-label={t("Type de graphique")}>
            {CHART_KINDS.map((item) => (
              <button
                key={item.type}
                type="button"
                role="radio"
                aria-checked={kind === item.type}
                title={item.label}
                aria-label={item.label}
                className={cx("flex h-6 w-7 items-center justify-center rounded", kind === item.type ? "bg-active text-ink" : "text-muted hover:text-ink")}
                onClick={() => update({ chartType: item.type })}
              >
                {item.icon}
              </button>
            ))}
          </div>
          <Picker
            label={t("Mesure")}
            className="max-w-44"
            value={measure}
            choices={[
              { value: "count" as const, label: t("Nombre de lignes") },
              ...(numbers.length ? [{ value: "sum" as const, label: t("Somme") }, { value: "average" as const, label: t("Moyenne") }] : []),
            ]}
            onChange={(chartMeasure) => update({ chartMeasure, ...(chartMeasure !== "count" && !of && numbers[0] ? { chartMeasureBy: numbers[0].id } : {}) })}
          />
          {measure !== "count" && (
            <Picker
              label={t("Propriété mesurée")}
              className="max-w-44"
              value={of?.id}
              placeholder={t("Nombre…")}
              choices={numbers.map((property) => ({ value: property.id, label: property.name, icon: propertyMeta[property.type].icon }))}
              onChange={(chartMeasureBy) => update({ chartMeasureBy })}
            />
          )}
        </div>
      )}

      {!groupBy ? (
        <p className="py-10 text-center text-sm text-muted">{t("Choisissez dans la barre ci-dessus la propriété qui répartit les lignes du graphique.")}</p>
      ) : points.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted">{t("Aucune ligne")}</p>
      ) : kind === "donut" ? (
        <Donut points={points} total={total} format={format} />
      ) : kind === "horizontal" ? (
        <Horizontal points={points} format={format} />
      ) : kind === "line" ? (
        <Line points={points} format={format} />
      ) : (
        <Columns points={points} format={format} />
      )}
    </div>
  );
}

type ChartProps = { points: ChartPoint[]; format(value: number): string };

const tip = (point: ChartPoint, format: (value: number) => string) => `${point.label || t("Vide")} : ${format(point.value)}`;
const maxOf = (points: ChartPoint[]) => Math.max(...points.map((point) => point.value), 0) || 1;

function Columns({ points, format }: ChartProps) {
  const max = maxOf(points);
  return (
    <div className="overflow-x-auto" role="img" aria-label={points.map((point) => tip(point, format)).join(", ")}>
      <div className="flex h-64 min-w-full items-end gap-3 border-b border-line px-2" style={{ width: Math.max(points.length * 64, 0) }}>
        {points.map((point, index) => (
          <div key={point.key} className="flex h-full min-w-10 flex-1 flex-col items-center justify-end gap-1" title={tip(point, format)}>
            <span className="text-xs tabular-nums text-muted">{format(point.value)}</span>
            <div className="w-full max-w-16 rounded-t-md transition-[height]" style={{ height: `${(Math.max(point.value, 0) / max) * 85}%`, background: colorOf(point, index) }} />
          </div>
        ))}
      </div>
      <div className="flex min-w-full gap-3 px-2 pt-1.5" style={{ width: Math.max(points.length * 64, 0) }}>
        {points.map((point) => (
          <span key={point.key} className={cx("min-w-10 flex-1 truncate text-center text-xs", point.label ? "text-muted" : "text-faint")}>
            {point.label || t("Vide")}
          </span>
        ))}
      </div>
    </div>
  );
}

function Horizontal({ points, format }: ChartProps) {
  const max = maxOf(points);
  return (
    <div className="flex flex-col gap-1.5" role="img" aria-label={points.map((point) => tip(point, format)).join(", ")}>
      {points.map((point, index) => (
        <div key={point.key} className="flex items-center gap-3 text-sm" title={tip(point, format)}>
          <span className={cx("w-36 flex-none truncate text-right text-xs", point.label ? "text-muted" : "text-faint")}>{point.label || t("Vide")}</span>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div className="h-6 rounded-r-md" style={{ width: `${(Math.max(point.value, 0) / max) * 90}%`, minWidth: point.value > 0 ? 2 : 0, background: colorOf(point, index) }} />
            <span className="flex-none text-xs tabular-nums text-muted">{format(point.value)}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

function Line({ points, format }: ChartProps) {
  const max = maxOf(points);
  const min = Math.min(0, ...points.map((point) => point.value));
  const x = (index: number) => (points.length === 1 ? 50 : (index / (points.length - 1)) * 100);
  const y = (value: number) => 100 - ((value - min) / (max - min || 1)) * 90;
  return (
    <div className="px-4" role="img" aria-label={points.map((point) => tip(point, format)).join(", ")}>
      <div className="relative h-64 border-b border-line">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
          <polyline
            points={points.map((point, index) => `${x(index)},${y(point.value)}`).join(" ")}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="2"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {points.map((point, index) => (
          <div key={point.key} className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${x(index)}%`, top: `${y(point.value)}%` }} title={tip(point, format)}>
            <span className="block size-2.5 rounded-full border-2 border-bg bg-accent" />
            <span className="absolute bottom-3 left-1/2 -translate-x-1/2 whitespace-nowrap text-xs tabular-nums text-muted">{format(point.value)}</span>
          </div>
        ))}
      </div>
      <div className="relative h-6">
        {points.map((point, index) => (
          <span
            key={point.key}
            className={cx("absolute top-1.5 max-w-28 -translate-x-1/2 truncate text-xs", point.label ? "text-muted" : "text-faint")}
            style={{ left: `${x(index)}%` }}
          >
            {point.label || t("Vide")}
          </span>
        ))}
      </div>
    </div>
  );
}

function Donut({ points, total, format }: ChartProps & { total: number | null }) {
  const radius = 15.9155; // A circle of circumference 100: each slice is its percentage.
  let offset = 25;
  // A ring shows parts of a whole: only what is above zero has a slice, sized against those alone.
  const shown = points.filter((point) => point.value > 0);
  const whole = shown.reduce((sum, point) => sum + point.value, 0);
  const shareOf = (value: number) => (whole > 0 && value > 0 ? (value / whole) * 100 : null);
  return (
    <div className="flex flex-wrap items-center gap-8 px-2">
      <div className="relative size-56 flex-none" role="img" aria-label={points.map((point) => tip(point, format)).join(", ")}>
        <svg viewBox="0 0 42 42" className="size-full">
          <circle cx="21" cy="21" r={radius} fill="none" stroke="var(--hover)" strokeWidth="6" />
          {whole > 0 &&
            shown.map((point) => {
              const share = shareOf(point.value)!;
              const slice = (
                <circle
                  key={point.key}
                  cx="21"
                  cy="21"
                  r={radius}
                  fill="none"
                  stroke={colorOf(point, points.indexOf(point))}
                  strokeWidth="6"
                  strokeDasharray={`${share} ${100 - share}`}
                  strokeDashoffset={offset}
                >
                  <title>{tip(point, format)}</title>
                </circle>
              );
              offset -= share;
              return slice;
            })}
        </svg>
        {total !== null && (
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className="text-xl font-semibold tabular-nums">{format(total)}</span>
            <span className="text-xs text-muted">{t("au total")}</span>
          </div>
        )}
      </div>
      <ul className="flex min-w-40 flex-col gap-1.5 text-sm">
        {points.map((point, index) => (
          <li key={point.key} className="flex items-center gap-2">
            <span className="size-2.5 flex-none rounded-full" style={{ background: colorOf(point, index) }} />
            <span className={cx("min-w-0 flex-1 truncate", !point.label && "text-faint")}>{point.label || t("Vide")}</span>
            <span className="tabular-nums text-muted">{format(point.value)}</span>
            <span className="w-10 text-right text-xs tabular-nums text-faint">{total !== null && shareOf(point.value) !== null ? `${Math.round(shareOf(point.value)!)} %` : ""}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
