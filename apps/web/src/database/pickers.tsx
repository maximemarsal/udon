import { dayString, toJsDate } from "@app/shared";
import { Check, ChevronDown, ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import { DropdownMenu, Popover } from "radix-ui";
import { useRef, useState, type ReactNode } from "react";
import { locale, t } from "../i18n";
import { cx, IconButton, menuItem, panel } from "../ui";

export interface Choice<T extends string> {
  value: T;
  label: string;
  icon?: LucideIcon;
  /** Something to show instead of the icon, a colour swatch for instance. */
  mark?: ReactNode;
}

/** A compact select: the current choice as a button, the others in a menu. */
export function Picker<T extends string>({
  value,
  choices,
  onChange,
  placeholder = t("Choisir…"),
  label,
  className,
  disabled,
}: {
  value: T | null | undefined;
  choices: Choice<T>[];
  onChange(value: T): void;
  placeholder?: string;
  label: string;
  className?: string;
  disabled?: boolean;
}) {
  const current = choices.find((choice) => choice.value === value);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild disabled={disabled}>
        <button
          type="button"
          aria-label={label}
          className={cx(
            "flex h-7 min-w-0 items-center gap-1.5 rounded-md border border-line-strong bg-bg px-2 text-left text-sm hover:bg-hover disabled:opacity-50 data-[state=open]:bg-hover",
            className,
          )}
        >
          {current?.mark}
          {current?.icon && <current.icon className="size-3.5 flex-none text-muted" strokeWidth={1.75} />}
          <span className={cx("min-w-0 flex-1 truncate", !current && "text-faint")}>{current?.label ?? placeholder}</span>
          <ChevronDown className="size-3 flex-none text-faint" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="start" sideOffset={4} collisionPadding={8} className={cx(panel, "max-h-80 min-w-44 overflow-y-auto p-1")} onKeyDown={(event) => event.stopPropagation()}>
          {choices.length === 0 && <div className="px-2 py-1.5 text-sm text-faint">{t("Rien à choisir")}</div>}
          {choices.map((choice) => (
            <DropdownMenu.Item key={choice.value} className={menuItem} onSelect={() => onChange(choice.value)}>
              {choice.mark}
              {choice.icon && <choice.icon className="size-4 flex-none text-muted" strokeWidth={1.75} />}
              <span className="min-w-0 flex-1 truncate">{choice.label}</span>
              {choice.value === value && <Check className="size-3.5 flex-none text-muted" />}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange(checked: boolean): void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={cx("relative h-[18px] w-8 flex-none rounded-full transition-colors disabled:opacity-50", checked ? "bg-accent" : "bg-line-strong")}
      onClick={() => onChange(!checked)}
    >
      <span className={cx("absolute top-0.5 size-3.5 rounded-full bg-white shadow transition-[left]", checked ? "left-4" : "left-0.5")} />
    </button>
  );
}

/** A row of a settings panel: a label on the left, a control on the right. */
export function SettingRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-8 items-center justify-between gap-3 px-2 text-sm">
      <span className="flex-none text-ink">{label}</span>
      <div className="flex min-w-0 items-center justify-end">{children}</div>
    </div>
  );
}

/** A panel that floats under whatever it is anchored to: the editor of a cell, typically. */
export function Floating({
  open,
  onOpenChange,
  anchor,
  width,
  children,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  anchor: ReactNode;
  width: number;
  children: ReactNode;
}) {
  const anchorRef = useRef<HTMLDivElement>(null);
  // A table draws hundreds of cells and opens one editor at most: the popover only exists while it is open.
  if (!open) return <div className="w-full min-w-0">{anchor}</div>;
  return (
    <Popover.Root open onOpenChange={onOpenChange}>
      <Popover.Anchor asChild>
        <div ref={anchorRef} className="w-full min-w-0">
          {anchor}
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={2}
          collisionPadding={8}
          className={cx(panel, "overflow-hidden")}
          style={{ width, maxWidth: "calc(100vw - 16px)" }}
          // A click on the cell that owns the editor must not close and immediately reopen it.
          onInteractOutside={(event) => {
            if (anchorRef.current?.contains(event.target as Node)) event.preventDefault();
          }}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const monthLabel = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" });
const weekdayLabel = new Intl.DateTimeFormat(locale, { weekday: "short" });
/** From Monday to Sunday, as the language shortens them: "lun.", "mar."… The first of January 2024 was a Monday. */
export const WEEKDAYS = Array.from({ length: 7 }, (_, index) => weekdayLabel.format(new Date(2024, 0, 1 + index)));

/** The six weeks a month is shown on, starting on a Monday. */
export function monthDays(month: Date): Date[] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const offset = (first.getDay() + 6) % 7;
  return Array.from({ length: 42 }, (_, index) => new Date(first.getFullYear(), first.getMonth(), 1 - offset + index));
}

export function formatMonth(month: Date): string {
  const text = monthLabel.format(month);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A month to pick a day in. `start` and `end` are the chosen day or range, as `YYYY-MM-DD`. */
export function MonthGrid({
  start,
  end,
  onPick,
}: {
  start?: string | null;
  end?: string | null;
  onPick(day: string): void;
}) {
  const [month, setMonth] = useState(() => {
    const shown = (start ? toJsDate(start) : null) ?? new Date();
    return new Date(shown.getFullYear(), shown.getMonth(), 1);
  });
  const today = dayString(new Date());
  const last = end && start && end > start ? end : start;
  return (
    <div className="select-none">
      <div className="flex h-8 items-center gap-1 px-1">
        <span className="flex-1 px-1 text-sm font-medium">{formatMonth(month)}</span>
        <button type="button" className="h-6 rounded px-1.5 text-xs text-muted hover:bg-hover" onClick={() => setMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1))}>
          {t("Aujourd'hui")}
        </button>
        <IconButton label={t("Mois précédent")} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>
          <ChevronLeft className="size-4" />
        </IconButton>
        <IconButton label={t("Mois suivant")} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>
          <ChevronRight className="size-4" />
        </IconButton>
      </div>
      <div className="grid grid-cols-7 px-1 text-center text-[11px] text-faint">
        {WEEKDAYS.map((name) => (
          <span key={name} className="py-1">
            {name.slice(0, 2)}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7 px-1 pb-1">
        {monthDays(month).map((date) => {
          const day = dayString(date);
          const isBound = day === start || day === last;
          const inRange = Boolean(start && last && day > start && day < last);
          return (
            <button
              key={day}
              type="button"
              aria-label={date.toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" })}
              aria-pressed={isBound}
              className={cx(
                "flex h-8 items-center justify-center text-sm tabular-nums",
                isBound ? "rounded-md bg-accent font-medium text-accent-ink" : inRange ? "bg-accent-soft" : "rounded-md hover:bg-hover",
                !isBound && date.getMonth() !== month.getMonth() && "text-faint",
                !isBound && day === today && "font-semibold text-accent",
              )}
              onClick={() => onPick(day)}
            >
              {date.getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}
