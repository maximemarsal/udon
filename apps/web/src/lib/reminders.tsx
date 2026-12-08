import { remindersFor } from "@app/shared";
import { Picker } from "../database/pickers";
import { t } from "../i18n";

/** The time zone of this device: a day without a time is reminded at 9:00 there. */
export const localTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const dayLabels: Record<number, string> = {
  0: t("Le jour même, à 9 h"),
  1440: t("La veille, à 9 h"),
  2880: t("2 jours avant, à 9 h"),
  10080: t("1 semaine avant, à 9 h"),
};
const timeLabels: Record<number, string> = {
  0: t("À l'heure dite"),
  5: t("5 minutes avant"),
  10: t("10 minutes avant"),
  15: t("15 minutes avant"),
  30: t("30 minutes avant"),
  60: t("1 heure avant"),
  120: t("2 heures avant"),
  1440: t("1 jour avant"),
  2880: t("2 jours avant"),
};

/** How a reminder reads: when it comes, relative to the date. */
export function reminderLabel(before: number, includeTime: boolean | undefined): string {
  return (includeTime ? timeLabels : dayLabels)[before] ?? "";
}

/** A choice of reminder for a date: none, or one of those offered for a day or for a time. */
export function ReminderPicker({ before, includeTime, disabled, onChange }: { before: number | null; includeTime: boolean | undefined; disabled?: boolean; onChange(before: number | null): void }) {
  const choices = [{ value: "none", label: t("Aucun") }, ...remindersFor(includeTime).map((minutes) => ({ value: String(minutes), label: reminderLabel(minutes, includeTime) }))];
  return (
    <Picker
      label={t("Rappel")}
      className="max-w-44 border-transparent bg-transparent text-muted"
      value={before === null ? "none" : String(before)}
      disabled={disabled}
      choices={choices}
      onChange={(value) => onChange(value === "none" ? null : Number(value))}
    />
  );
}
