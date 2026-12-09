import {
  dayString,
  newId,
  OPTION_COLORS,
  optionsOf,
  remindersFor,
  STATUS_GROUPS,
  toJsDate,
  type DateValue,
  type FileRef,
  type ID,
  type OptionColor,
  type Page,
  type Property,
  type SelectOption,
  type StatusGroup,
  type ValueContext,
  isLiveRow,
} from "@app/shared";
import { ArrowDown, ArrowUp, Check, ChevronLeft, FileText, MoreHorizontal, Paperclip, Plus, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { locale, t } from "../i18n";
import { formatBytes, isImage, uploadFile } from "../lib/files";
import { localTimeZone, ReminderPicker } from "../lib/reminders";
import { mutate, notify, useStore } from "../lib/store";
import { Avatar, cx, IconButton, menuItem, menuLabel, Spinner, TextInput } from "../ui";
import { newRowOp, parseTypedDay, statusGroupLabels, writeValue } from "./meta";
import { MonthGrid, Switch } from "./pickers";

export const colorNames: Record<OptionColor, string> = {
  gray: t("Gris"),
  brown: t("Marron"),
  orange: t("Orange"),
  yellow: t("Jaune"),
  green: t("Vert"),
  blue: t("Bleu"),
  purple: t("Violet"),
  pink: t("Rose"),
  red: t("Rouge"),
};

export function Tag({ option, dot, onRemove }: { option: Pick<SelectOption, "name" | "color">; dot?: boolean; onRemove?: () => void }) {
  return (
    <span className={cx("tag", dot && "rounded-full pl-1.5")} style={{ background: `var(--tag-${option.color})` }}>
      {dot && <span className="mr-1.5 size-2 flex-none rounded-full bg-current opacity-50" />}
      <span className="truncate">{option.name}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={t("Retirer {name}", { name: option.name })}
          className="-mr-1 ml-0.5 flex size-4 items-center justify-center rounded-sm opacity-60 hover:opacity-100"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onRemove}
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

export const plain = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();

/** The search field on top of a picker, with what is already chosen shown as removable chips. */
function SearchHead({
  query,
  onQuery,
  placeholder,
  onKeyDown,
  children,
}: {
  query: string;
  onQuery(query: string): void;
  placeholder: string;
  onKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex max-h-28 flex-wrap items-center gap-1 overflow-y-auto border-b border-line bg-side px-2 py-1.5">
      {children}
      <input
        autoFocus
        value={query}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-6 min-w-16 flex-1 bg-transparent text-sm placeholder:text-faint"
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}

/** Moves a highlighted line through a list with the arrow keys; Enter is left to the caller. */
function useListKeys(count: number, query: string) {
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [query]);
  const size = Math.max(1, count);
  const onArrow = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown") setIndex((index + 1) % size);
    else if (event.key === "ArrowUp") setIndex((index - 1 + size) % size);
    else return false;
    event.preventDefault();
    return true;
  };
  return { index: Math.min(index, size - 1), setIndex, onArrow };
}

// ------------------------------------------------------------------ options

export function SelectEditor({ page, property, selected, onClose }: { page: Page; property: Property; selected: SelectOption[]; onClose(): void }) {
  const options = optionsOf(property.config);
  const multi = property.type === "multi_select";
  const status = property.type === "status";
  const [query, setQuery] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const selectedIds = selected.map((option) => option.id);
  const needle = plain(query);
  const matches = options.filter((option) => plain(option.name).includes(needle));
  // Status options are listed stage by stage, the way they read on a board.
  const ordered = status ? STATUS_GROUPS.flatMap((group) => matches.filter((option) => (option.group ?? "todo") === group)) : matches;
  const canCreate = needle !== "" && !options.some((option) => plain(option.name) === needle);
  const nextColor = OPTION_COLORS[(options.length + 1) % OPTION_COLORS.length]!;
  const keys = useListKeys(ordered.length + (canCreate ? 1 : 0), query);

  const write = (ids: string[]) => writeValue(page, property, multi ? (ids.length ? ids : null) : (ids[0] ?? null));

  const pick = (id: string) => {
    if (multi) write(selectedIds.includes(id) ? selectedIds.filter((item) => item !== id) : [...selectedIds, id]);
    else {
      // A status always has a value: picking the current one again changes nothing.
      write(selectedIds[0] === id && !status ? [] : [id]);
      onClose();
    }
    setQuery("");
  };

  const create = () => {
    const option: SelectOption = { id: newId(), name: query.trim(), color: nextColor, ...(status ? { group: "todo" as const } : {}) };
    // The new option and its use on this row travel together: both happen or neither.
    mutate([
      { type: "option.create", propertyId: property.id, option },
      { type: "page.setProps", id: page.id, props: { [property.id]: multi ? [...selectedIds, option.id] : option.id } },
    ]);
    setQuery("");
    if (!multi) onClose();
  };

  const editingOption = options.find((option) => option.id === editingId);
  if (editingOption) return <OptionEditor property={property} option={editingOption} onBack={() => setEditingId(null)} />;

  return (
    <div>
      <SearchHead
        query={query}
        onQuery={setQuery}
        placeholder={selected.length === 0 || !multi ? t("Rechercher ou créer une option") : ""}
        onKeyDown={(event) => {
          if (keys.onArrow(event)) return;
          if (event.key === "Enter") {
            const match = ordered[keys.index];
            if (match) pick(match.id);
            else if (canCreate) create();
          } else if (event.key === "Backspace" && query === "" && multi && selectedIds.length > 0) write(selectedIds.slice(0, -1));
          else return;
          event.preventDefault();
        }}
      >
        {multi && selected.map((option) => <Tag key={option.id} option={option} onRemove={() => write(selectedIds.filter((id) => id !== option.id))} />)}
      </SearchHead>
      <div className="max-h-72 overflow-y-auto p-1">
        {!status && <div className={menuLabel}>{options.length === 0 ? t("Tapez un nom pour créer une option") : t("Choisissez une option ou créez-en une")}</div>}
        {ordered.map((option, position) => (
          <div key={option.id}>
            {status && (option.group ?? "todo") !== (ordered[position - 1]?.group ?? (position === 0 ? null : "todo")) && (
              <div className={menuLabel}>{statusGroupLabels[option.group ?? "todo"]}</div>
            )}
            <div
              role="option"
              aria-selected={selectedIds.includes(option.id)}
              className={cx("group/option flex h-7 cursor-pointer items-center gap-2 rounded px-2", position === keys.index && "bg-hover")}
              onMouseEnter={() => keys.setIndex(position)}
              onClick={() => pick(option.id)}
            >
              <span className="min-w-0 flex-1">
                <Tag option={option} dot={status} />
              </span>
              {selectedIds.includes(option.id) && <Check className="size-3.5 text-muted" />}
              <IconButton
                label={t("Modifier l'option")}
                className="size-5 opacity-0 group-hover/option:opacity-100"
                onClick={(event) => {
                  event.stopPropagation();
                  setEditingId(option.id);
                }}
              >
                <MoreHorizontal className="size-3.5" />
              </IconButton>
            </div>
          </div>
        ))}
        {canCreate && (
          <div
            role="option"
            aria-selected={false}
            className={cx("flex h-7 cursor-pointer items-center gap-2 rounded px-2", keys.index === ordered.length && "bg-hover")}
            onMouseEnter={() => keys.setIndex(ordered.length)}
            onClick={create}
          >
            <span className="text-muted">{t("Créer")}</span>
            <Tag option={{ name: query.trim(), color: nextColor }} dot={status} />
          </div>
        )}
      </div>
    </div>
  );
}

/** Name, colour, stage and place of one option. Also used from the settings of the property. */
export function OptionEditor({ property, option, onBack }: { property: Property; option: SelectOption; onBack(): void }) {
  const options = optionsOf(property.config);
  const [name, setName] = useState(option.name);
  const change = (patch: { name?: string; color?: OptionColor; group?: StatusGroup; before?: string | null }) =>
    mutate([{ type: "option.update", propertyId: property.id, optionId: option.id, patch }]);
  const rename = () => {
    const next = name.trim();
    if (next && next !== option.name) change({ name: next });
    else setName(option.name);
  };
  const index = options.findIndex((item) => item.id === option.id);
  return (
    <div className="max-h-96 overflow-y-auto p-1">
      <div className="flex items-center gap-1 p-1">
        <IconButton label={t("Retour")} onClick={onBack}>
          <ChevronLeft className="size-4" />
        </IconButton>
        <TextInput
          autoFocus
          value={name}
          aria-label={t("Nom de l'option")}
          className="h-7"
          onChange={(event) => setName(event.target.value)}
          onBlur={rename}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              rename();
              onBack();
            }
          }}
        />
      </div>
      <button type="button" className={menuItem} disabled={index <= 0} data-disabled={index <= 0 ? "" : undefined} onClick={() => change({ before: options[index - 1]!.id })}>
        <ArrowUp className="size-4 text-muted" /> {t("Monter")}
      </button>
      <button
        type="button"
        className={menuItem}
        disabled={index === options.length - 1}
        data-disabled={index === options.length - 1 ? "" : undefined}
        onClick={() => change({ before: options[index + 2]?.id ?? null })}
      >
        <ArrowDown className="size-4 text-muted" /> {t("Descendre")}
      </button>
      <button
        type="button"
        className={menuItem}
        // A status needs at least one option for rows to be in.
        disabled={property.type === "status" && options.length <= 1}
        data-disabled={property.type === "status" && options.length <= 1 ? "" : undefined}
        onClick={() => {
          mutate([{ type: "option.delete", propertyId: property.id, optionId: option.id }]);
          onBack();
        }}
      >
        <Trash2 className="size-4 text-muted" /> {t("Supprimer l'option")}
      </button>
      {property.type === "status" && (
        <>
          <div className={menuLabel}>{t("Étape")}</div>
          {STATUS_GROUPS.map((group) => (
            <button key={group} type="button" className={menuItem} onClick={() => change({ group })}>
              <span className="flex-1">{statusGroupLabels[group]}</span>
              {(option.group ?? "todo") === group && <Check className="size-3.5 text-muted" />}
            </button>
          ))}
        </>
      )}
      <div className={menuLabel}>{t("Couleur")}</div>
      {OPTION_COLORS.map((color) => (
        <button key={color} type="button" className={menuItem} onClick={() => change({ color })}>
          <span className="size-4 rounded" style={{ background: `var(--tag-${color})` }} />
          <span className="flex-1">{colorNames[color]}</span>
          {option.color === color && <Check className="size-3.5 text-muted" />}
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ dates

const dayPart = (value: string | null | undefined): string => {
  if (!value) return "";
  if (value.length <= 10) return value;
  const date = toJsDate(value);
  return date ? dayString(date) : "";
};

const timePart = (value: string | null | undefined): string => {
  const date = value && value.length > 10 ? toJsDate(value) : null;
  return date ? `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}` : "";
};

/** A day and an optional time of day, as stored: `YYYY-MM-DD`, or the full moment. */
function compose(day: string, time: string | null): string {
  if (time === null) return day;
  const [hours, minutes] = (time || "09:00").split(":").map(Number);
  const date = toJsDate(day)!;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hours ?? 9, minutes ?? 0).toISOString();
}

const typedDay = (value: string) => {
  const date = value ? toJsDate(value) : null;
  return date ? date.toLocaleDateString(locale) : "";
};

/** Picks a date, a range, and optionally a time. Calls `onChange` on every change. */
export function DateEditor({ value, onChange, onClose }: { value: DateValue | null; onChange(value: DateValue | null): void; onClose(): void }) {
  const [withEnd, setWithEnd] = useState(Boolean(value?.end));
  const [nextBound, setNextBound] = useState<"start" | "end">("start");
  const withTime = value?.includeTime === true;
  const start = dayPart(value?.start);
  const end = dayPart(value?.end);

  const save = (next: { start: string; end: string; startTime?: string; endTime?: string; time?: boolean }) => {
    if (!next.start) return;
    const time = next.time ?? withTime;
    let [from, to] = [next.start, next.end];
    let [fromTime, toTime] = [next.startTime ?? timePart(value?.start), next.endTime ?? timePart(value?.end)];
    if (to && to < from) [from, to, fromTime, toTime] = [to, from, toTime, fromTime];
    const result: DateValue = { start: compose(from, time ? fromTime : null) };
    if (to) result.end = compose(to, time ? toTime || fromTime : null);
    if (time) result.includeTime = true;
    // The reminder stays with the date, if it is still one offered once the time is added or taken away.
    const reminder = value?.reminder;
    if (reminder && remindersFor(result.includeTime).includes(reminder.before)) result.reminder = { before: reminder.before, timeZone: reminder.timeZone };
    onChange(result);
  };

  const remind = (before: number | null) => {
    if (!value) return;
    const { reminder: _previous, ...date } = value;
    onChange(before === null ? date : { ...date, reminder: { before, timeZone: localTimeZone() } });
  };

  const pick = (day: string) => {
    if (!withEnd) return save({ start: day, end: "" });
    if (nextBound === "start" || !start) {
      save({ start: day, end: end && end >= day ? end : "" });
      setNextBound("end");
    } else {
      save({ start, end: day });
      setNextBound("start");
    }
  };

  return (
    <div>
      <div className="space-y-1.5 border-b border-line p-2">
        <DayField label={withEnd ? t("Début") : t("Date")} day={start} time={withTime ? timePart(value?.start) : null} autoFocus onDay={(day) => save({ start: day, end })} onTime={(time) => save({ start, end, startTime: time })} onEnter={onClose} />
        {withEnd && <DayField label={t("Fin")} day={end} time={withTime ? timePart(value?.end) : null} onDay={(day) => start && save({ start, end: day })} onTime={(time) => save({ start, end, endTime: time })} onEnter={onClose} />}
      </div>
      <MonthGrid key={start.slice(0, 7)} start={start || null} end={withEnd ? end || null : null} onPick={pick} />
      <div className="border-t border-line p-1">
        <label className="flex h-7 cursor-pointer items-center justify-between gap-2 px-2 text-sm">
          {t("Date de fin")}
          <Switch
            label={t("Date de fin")}
            checked={withEnd}
            onChange={(checked) => {
              setWithEnd(checked);
              setNextBound(checked ? "end" : "start");
              if (!checked && start) save({ start, end: "" });
            }}
          />
        </label>
        <label className="flex h-7 cursor-pointer items-center justify-between gap-2 px-2 text-sm">
          {t("Inclure l'heure")}
          <Switch label={t("Inclure l'heure")} checked={withTime} disabled={!start} onChange={(checked) => save({ start, end, time: checked })} />
        </label>
        <div className="flex h-7 items-center justify-between gap-2 pl-2 text-sm">
          {t("Rappel")}
          <ReminderPicker before={value?.reminder?.before ?? null} includeTime={withTime} disabled={!start} onChange={remind} />
        </div>
        <button
          type="button"
          className={cx(menuItem, "text-muted")}
          onClick={() => {
            onChange(null);
            onClose();
          }}
        >
          {t("Effacer")}
        </button>
      </div>
    </div>
  );
}

function DayField({
  label,
  day,
  time,
  autoFocus,
  onDay,
  onTime,
  onEnter,
}: {
  label: string;
  day: string;
  time: string | null;
  autoFocus?: boolean;
  onDay(day: string): void;
  onTime(time: string): void;
  onEnter(): void;
}) {
  const [text, setText] = useState(typedDay(day));
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    setText(typedDay(day));
    setInvalid(false);
  }, [day]);
  const commit = () => {
    if (text.trim() === typedDay(day)) return true;
    const parsed = parseTypedDay(text);
    setInvalid(parsed === null && text.trim() !== "");
    if (parsed) onDay(parsed);
    return parsed !== null;
  };
  const field = "h-7 rounded-md border bg-bg px-2 text-sm placeholder:text-faint focus:border-accent";
  return (
    <div className="flex items-center gap-1.5">
      <input
        autoFocus={autoFocus}
        value={text}
        aria-label={label}
        aria-invalid={invalid}
        placeholder={t("{label} (jj/mm/aaaa)", { label })}
        className={cx(field, "min-w-0 flex-1", invalid ? "border-danger" : "border-line-strong")}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter" && commit()) onEnter();
        }}
      />
      {time !== null && (
        <input type="time" value={time} aria-label={t("Heure, {label}", { label: label.toLowerCase() })} className={cx(field, "w-[92px] border-line-strong")} onChange={(event) => event.target.value && onTime(event.target.value)} />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ people

export function PersonEditor({ page, property, selected }: { page: Page; property: Property; selected: ID[] }) {
  const members = useStore((state) => state.members);
  const [query, setQuery] = useState("");
  const people = Object.values(members)
    .filter((member) => plain(member.name).includes(plain(query)) || plain(member.email).includes(plain(query)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const keys = useListKeys(people.length, query);
  const toggle = (id: ID) => {
    // A relation of one row (a parent item) changes row rather than adding one.
    const next = selected.includes(id) ? selected.filter((item) => item !== id) : property.config.limit === 1 ? [id] : [...selected, id];
    writeValue(page, property, next.length ? next : null);
    setQuery("");
  };
  return (
    <div>
      <SearchHead
        query={query}
        onQuery={setQuery}
        placeholder={selected.length === 0 ? t("Rechercher une personne") : ""}
        onKeyDown={(event) => {
          if (keys.onArrow(event)) return;
          if (event.key === "Enter" && people[keys.index]) toggle(people[keys.index]!.userId);
          else if (event.key === "Backspace" && query === "" && selected.length > 0) writeValue(page, property, selected.length > 1 ? selected.slice(0, -1) : null);
          else return;
          event.preventDefault();
        }}
      >
        {selected.map((id) => (
          <span key={id} className="tag bg-active">
            <span className="truncate">{members[id]?.name ?? t("Ancien membre")}</span>
            <button type="button" aria-label={t("Retirer")} className="-mr-1 ml-0.5 flex size-4 items-center justify-center opacity-60 hover:opacity-100" onClick={() => toggle(id)}>
              <X className="size-3" />
            </button>
          </span>
        ))}
      </SearchHead>
      <div className="max-h-64 overflow-y-auto p-1">
        {people.length === 0 && <div className="px-2 py-1.5 text-sm text-faint">{t("Personne ne correspond.")}</div>}
        {people.map((member, position) => (
          <div
            key={member.userId}
            role="option"
            aria-selected={selected.includes(member.userId)}
            className={cx("flex h-8 cursor-pointer items-center gap-2 rounded px-2", position === keys.index && "bg-hover")}
            onMouseEnter={() => keys.setIndex(position)}
            onClick={() => toggle(member.userId)}
          >
            <Avatar id={member.userId} name={member.name} size={20} />
            <span className="min-w-0 flex-1 truncate text-sm">{member.name}</span>
            {selected.includes(member.userId) && <Check className="size-3.5 text-muted" />}
          </div>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ relations

export function RelationEditor({ page, property, selected, values }: { page: Page; property: Property; selected: ID[]; values: ValueContext }) {
  const targetId = property.config.databaseId;
  const status = useStore((state) => (targetId ? state.databases[targetId] : undefined));
  const pages = values.records?.pages ?? {};
  const target = targetId ? pages[targetId] : undefined;
  const [query, setQuery] = useState("");
  const needle = plain(query);
  const rows = Object.values(pages)
    .filter((row) => row.databaseId === targetId && isLiveRow(row) && row.id !== page.id && plain(row.title).includes(needle))
    .sort((a, b) => Number(selected.includes(b.id)) - Number(selected.includes(a.id)) || (a.position < b.position ? -1 : 1))
    .slice(0, 60);
  const canCreate = query.trim() !== "" && Boolean(target);
  const keys = useListKeys(rows.length + (canCreate ? 1 : 0), query);

  const toggle = (id: ID) => {
    const next = selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id];
    writeValue(page, property, next.length ? next : null);
  };

  const create = () => {
    if (!targetId) return;
    const others = Object.values(pages).filter((row) => row.databaseId === targetId);
    // On the mirror side the link is kept by the new row; otherwise by this one.
    const mirrorOf = property.config.reverseOf;
    const row = { ...newRowOp(targetId, others, mirrorOf ? { [mirrorOf]: [page.id] } : {}), title: query.trim() };
    mutate(mirrorOf ? [row] : [row, { type: "page.setProps", id: page.id, props: { [property.id]: property.config.limit === 1 ? [row.id] : [...selected, row.id] } }]);
    setQuery("");
  };

  if (!targetId) return <p className="p-3 text-sm text-muted">{t("Choisissez d'abord la base liée dans les réglages de la propriété.")}</p>;
  return (
    <div>
      <SearchHead
        query={query}
        onQuery={setQuery}
        placeholder={t("Lier une ligne de « {database} »", { database: target?.title || t("Sans titre") })}
        onKeyDown={(event) => {
          if (keys.onArrow(event)) return;
          if (event.key !== "Enter") return;
          const match = rows[keys.index];
          if (match) toggle(match.id);
          else if (canCreate) create();
          event.preventDefault();
        }}
      />
      <div className="max-h-72 overflow-y-auto p-1">
        {status !== "ready" && rows.length === 0 && (
          <div className="flex h-10 items-center justify-center">{status === "missing" ? <span className="text-sm text-faint">{t("Cette base n'est pas accessible.")}</span> : <Spinner />}</div>
        )}
        {rows.map((row, position) => (
          <div
            key={row.id}
            role="option"
            aria-selected={selected.includes(row.id)}
            className={cx("flex h-8 cursor-pointer items-center gap-2 rounded px-2 text-sm", position === keys.index && "bg-hover")}
            onMouseEnter={() => keys.setIndex(position)}
            onClick={() => toggle(row.id)}
          >
            {row.icon ? <span className="w-4 flex-none text-center">{row.icon}</span> : <FileText className="size-4 flex-none text-faint" strokeWidth={1.75} />}
            <span className={cx("min-w-0 flex-1 truncate", !row.title && "text-faint")}>{row.title || t("Sans titre")}</span>
            {selected.includes(row.id) && <Check className="size-3.5 text-muted" />}
          </div>
        ))}
        {canCreate && (
          <div
            role="option"
            aria-selected={false}
            className={cx("flex h-8 cursor-pointer items-center gap-2 rounded px-2 text-sm", keys.index === rows.length && "bg-hover")}
            onMouseEnter={() => keys.setIndex(rows.length)}
            onClick={create}
          >
            <Plus className="size-4 flex-none text-muted" />
            <span className="min-w-0 flex-1 truncate">
              {t("Créer « {name} » dans {database}", { name: query.trim(), database: target?.title || t("la base liée") })}
            </span>
          </div>
        )}
        {status === "ready" && rows.length === 0 && !canCreate && <div className="px-2 py-1.5 text-sm text-faint">{t("Aucune ligne dans cette base pour l'instant.")}</div>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ files

export function FilesEditor({ page, property, files }: { page: Page; property: Property; files: FileRef[] }) {
  const input = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(0);

  const add = async (list: FileList | null) => {
    const picked = [...(list ?? [])];
    if (picked.length === 0) return;
    setSending((count) => count + picked.length);
    for (const file of picked) {
      try {
        const stored = await uploadFile(file);
        // Other uploads may have landed meanwhile: always append to what is there now.
        const current = useStore.getState().records.pages[page.id] ?? page;
        const existing = current.props[property.id];
        writeValue(current, property, [...(Array.isArray(existing) ? (existing as FileRef[]) : []), stored]);
      } catch (error) {
        notify(error instanceof Error ? error.message : t("L'envoi du fichier a échoué."));
      } finally {
        setSending((count) => count - 1);
      }
    }
  };

  return (
    <div
      className="p-1"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        void add(event.dataTransfer.files);
      }}
    >
      {files.map((file) => (
        <div key={file.id} className="group/file flex h-8 items-center gap-2 rounded px-2 hover:bg-hover">
          {isImage(file) ? <img src={file.url} alt="" className="size-5 flex-none rounded object-cover" /> : <Paperclip className="size-4 flex-none text-muted" />}
          <a href={file.url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate text-sm hover:underline">
            {file.name}
          </a>
          <span className="flex-none text-xs text-faint">{formatBytes(file.size)}</span>
          <IconButton label={t("Retirer {name}", { name: file.name })} className="size-5 opacity-0 group-hover/file:opacity-100" onClick={() => writeValue(page, property, files.length > 1 ? files.filter((item) => item.id !== file.id) : null)}>
            <X className="size-3.5" />
          </IconButton>
        </div>
      ))}
      <button type="button" className={cx(menuItem, "text-muted")} disabled={sending > 0} onClick={() => input.current?.click()}>
        {sending > 0 ? <Spinner className="size-3.5" /> : <Plus className="size-4" />}
        {sending > 0 ? t("Envoi en cours…") : t("Ajouter un fichier")}
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          void add(event.target.files);
          event.target.value = "";
        }}
      />
      <p className="px-2 pb-1 pt-0.5 text-xs text-faint">{t("Ou glissez un fichier ici. 50 Mo au maximum.")}</p>
    </div>
  );
}
