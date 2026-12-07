import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { locale, t } from "../../i18n";
import { cx, IconButton } from "../../ui";
import { addDays, fromIsoDay, toIsoDay } from "./dates";

const monthName = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" });
const dayName = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" });
const weekdayName = new Intl.DateTimeFormat(locale, { weekday: "narrow" });
/** From Monday to Sunday, by their initial: "L", "M"… The first of January 2024 was a Monday. */
const WEEKDAYS = Array.from({ length: 7 }, (_, index) => weekdayName.format(new Date(2024, 0, 1 + index)));

/** A month to pick a day from. Weeks start on Monday. */
export function DatePicker({ value, onPick }: { value: string | null; onPick(day: string): void }) {
  const selected = value ? fromIsoDay(value) : null;
  const [month, setMonth] = useState(() => {
    const base = selected ?? new Date();
    return new Date(base.getFullYear(), base.getMonth(), 1);
  });
  const today = toIsoDay(new Date());
  // The grid starts on the Monday on or before the first of the month and always shows six weeks.
  const first = addDays(month, -((month.getDay() + 6) % 7));
  const days = Array.from({ length: 42 }, (_unused, index) => addDays(first, index));
  const shift = (months: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + months, 1));

  return (
    <div className="w-[236px] select-none p-1">
      <div className="flex items-center gap-1 pb-1">
        <span className="flex-1 px-1 text-sm font-medium capitalize">{monthName.format(month)}</span>
        <IconButton label={t("Mois précédent")} onClick={() => shift(-1)}>
          <ChevronLeft className="size-4" />
        </IconButton>
        <IconButton label={t("Mois suivant")} onClick={() => shift(1)}>
          <ChevronRight className="size-4" />
        </IconButton>
      </div>
      <div className="grid grid-cols-7 text-center text-xs text-faint" aria-hidden>
        {WEEKDAYS.map((day, index) => (
          <span key={index} className="py-1">
            {day}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {days.map((day) => {
          const iso = toIsoDay(day);
          return (
            <button
              key={iso}
              type="button"
              aria-label={dayName.format(day)}
              aria-pressed={iso === value}
              className={cx(
                "flex size-8 items-center justify-center rounded-full text-sm hover:bg-hover",
                day.getMonth() !== month.getMonth() && "text-faint",
                iso === today && "font-semibold text-accent",
                iso === value && "bg-accent text-accent-ink hover:bg-accent",
              )}
              onClick={() => onPick(iso)}
            >
              {day.getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}
