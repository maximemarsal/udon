import {
  formatNumber,
  newId,
  OPTION_COLORS,
  isDateValue,
  readValue,
  type DateValue,
  type OptionColor,
  type Page,
  type PropValue,
  type Property,
  type SelectOption,
} from "@app/shared";
import { ArrowUpRight, Check, ChevronLeft, MoreHorizontal, Trash2, X } from "lucide-react";
import { Popover } from "radix-ui";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { mutate, notify, useStore } from "../lib/store";
import { Avatar, cx, IconButton, menuItem, menuLabel, panel, TextInput } from "../ui";
import { formatDate, formatMoment, isComputed, parseNumber, writeValue } from "./meta";

export interface ValueProps {
  page: Page;
  property: Property;
  editing: boolean;
  /** A character typed on the selected cell, which starts the edit and replaces the content. */
  seed?: string | null;
  onEditing(editing: boolean): void;
  /** Tab pressed while editing: the grid moves to the neighbouring cell. */
  onTab?(backwards: boolean): void;
  /** `cell` inside a table, `field` in the property list of a row page. */
  variant: "cell" | "field";
}

const colorNames: Record<OptionColor, string> = {
  gray: "Gris",
  brown: "Marron",
  orange: "Orange",
  yellow: "Jaune",
  green: "Vert",
  blue: "Bleu",
  purple: "Violet",
  pink: "Rose",
  red: "Rouge",
};

export function Tag({ option, onRemove }: { option: SelectOption; onRemove?: () => void }) {
  return (
    <span className="tag" style={{ background: `var(--tag-${option.color})` }}>
      <span className="truncate">{option.name}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Retirer ${option.name}`}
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

const textTypes = new Set(["title", "text", "url", "email", "phone", "number"]);

/** Whether typing on a selected cell should start editing it. */
export function startsOnTyping(property: Property): boolean {
  return textTypes.has(property.type);
}

/** Shows one value of a row and, when `editing`, the editor for its type. */
export function PropertyValue(props: ValueProps) {
  const { page, property, editing, onEditing, variant } = props;
  const value = readValue(page, property);
  const empty = variant === "field" ? <span className="text-faint">Vide</span> : null;
  const box = cx(
    "relative flex min-h-[33px] w-full min-w-0 items-center px-2 py-1 text-sm",
    variant === "field" && "rounded-md hover:bg-hover",
    variant === "field" && editing && "bg-hover",
  );

  switch (property.type) {
    case "title":
    case "text":
    case "url":
    case "email":
    case "phone":
    case "number": {
      if (editing) return <TextEditor {...props} box={box} />;
      const text =
        property.type === "number" ? formatNumber(value, property.config) : typeof value === "string" ? value : "";
      const href =
        typeof value !== "string" || !value
          ? null
          : property.type === "url"
            ? /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`
            : property.type === "email"
              ? `mailto:${value}`
              : property.type === "phone"
                ? `tel:${value.replace(/[^\d+]/g, "")}`
                : null;
      return (
        <div className={cx(box, "group/value", property.type === "number" && variant === "cell" && "justify-end tabular-nums")}>
          {text ? (
            <span className={cx("truncate", property.type === "title" && "font-medium", href && "underline decoration-line-strong underline-offset-2")}>
              {text}
            </span>
          ) : (
            empty
          )}
          {href && /^(https?|mailto|tel):/i.test(href) && (
            <a
              href={href}
              target={property.type === "url" ? "_blank" : undefined}
              rel="noopener noreferrer"
              aria-label="Ouvrir"
              title="Ouvrir"
              className="absolute right-1 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded bg-raised text-muted opacity-0 shadow-pop hover:text-ink group-hover/value:opacity-100"
              onClick={(event) => event.stopPropagation()}
            >
              <ArrowUpRight className="size-3.5" />
            </a>
          )}
        </div>
      );
    }

    case "checkbox":
      return (
        <div className={box}>
          <span
            role="checkbox"
            aria-checked={value === true}
            aria-label={property.name}
            data-checked={value === true}
            className="check"
            onClick={(event) => {
              event.stopPropagation();
              writeValue(page, property, value !== true);
            }}
          />
        </div>
      );

    case "select":
    case "multi_select": {
      const options = property.config.options ?? [];
      const ids = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
      const chosen = ids.map((id) => options.find((option) => option.id === id)).filter((option) => option !== undefined);
      return (
        <Floating open={editing} onOpenChange={onEditing} width={280} anchor={
          <div className={cx(box, "gap-1 overflow-hidden")}>{chosen.length > 0 ? chosen.map((option) => <Tag key={option.id} option={option} />) : empty}</div>
        }>
          <SelectEditor page={page} property={property} selected={chosen} multi={property.type === "multi_select"} onClose={() => onEditing(false)} />
        </Floating>
      );
    }

    case "date":
      return (
        <Floating open={editing} onOpenChange={onEditing} width={250} anchor={
          <div className={box}>{isDateValue(value) ? <span className="truncate">{formatDate(value)}</span> : empty}</div>
        }>
          <DateEditor page={page} property={property} value={isDateValue(value) ? value : null} onClose={() => onEditing(false)} />
        </Floating>
      );

    case "created_time":
    case "last_edited_time":
      return (
        <div className={box}>
          <span className="truncate text-muted">{formatMoment(value)}</span>
        </div>
      );

    case "created_by":
    case "last_edited_by":
      return (
        <div className={box}>
          <MemberName id={typeof value === "string" ? value : null} />
        </div>
      );

    default:
      return <div className={cx(box, "text-faint")}>Bientôt disponible</div>;
  }
}

function MemberName({ id }: { id: string | null }) {
  const member = useStore((state) => (id ? state.members[id] : undefined));
  if (!member) return null;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Avatar id={member.userId} name={member.name} size={18} />
      <span className="truncate">{member.name}</span>
    </span>
  );
}

function Floating({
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
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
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
          style={{ width }}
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

function TextEditor({ page, property, seed, onEditing, onTab, variant, box }: ValueProps & { box: string }) {
  const stored = readValue(page, property);
  // Numbers are edited the way they are displayed here: with a decimal comma.
  const initial = stored === null ? "" : property.type === "number" ? String(stored).replace(".", ",") : String(stored);
  const [text, setText] = useState(seed ?? initial);
  const done = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, []);

  const commit = () => {
    if (done.current) return;
    done.current = true;
    if (property.type === "number") {
      const number = parseNumber(text, property.config.numberFormat === "percent");
      if (number === undefined) notify("Ce n'est pas un nombre valide.");
      else writeValue(page, property, number);
    } else {
      writeValue(page, property, text.trim() === "" ? null : text);
    }
    onEditing(false);
  };

  return (
    <div className={cx(box, "p-0")}>
      <input
        ref={input}
        value={text}
        aria-label={property.name}
        inputMode={property.type === "number" ? "decimal" : property.type === "email" ? "email" : property.type === "phone" ? "tel" : undefined}
        className={cx(
          "absolute inset-0 w-full bg-bg px-2 text-sm ring-2 ring-inset ring-accent/70",
          variant === "field" && "rounded-md",
          property.type === "title" && "font-medium",
          property.type === "number" && variant === "cell" && "text-right tabular-nums",
        )}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") commit();
          else if (event.key === "Escape") {
            done.current = true;
            onEditing(false);
          } else if (event.key === "Tab" && onTab) {
            event.preventDefault();
            commit();
            onTab(event.shiftKey);
          }
        }}
      />
    </div>
  );
}

const plain = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();

function SelectEditor({
  page,
  property,
  selected,
  multi,
  onClose,
}: {
  page: Page;
  property: Property;
  selected: SelectOption[];
  multi: boolean;
  onClose(): void;
}) {
  const options = property.config.options ?? [];
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const selectedIds = selected.map((option) => option.id);
  const needle = plain(query);
  const matches = options.filter((option) => plain(option.name).includes(needle));
  const canCreate = needle !== "" && !options.some((option) => plain(option.name) === needle);
  const count = matches.length + (canCreate ? 1 : 0);

  useEffect(() => setIndex(0), [query]);

  const write = (ids: string[]) => writeValue(page, property, multi ? (ids.length ? ids : null) : (ids[0] ?? null));

  const pick = (id: string) => {
    if (multi) write(selectedIds.includes(id) ? selectedIds.filter((item) => item !== id) : [...selectedIds, id]);
    else {
      write(selectedIds[0] === id ? [] : [id]);
      onClose();
    }
    setQuery("");
  };

  const create = () => {
    const option: SelectOption = {
      id: newId(),
      name: query.trim(),
      color: OPTION_COLORS[(options.length + 1) % OPTION_COLORS.length]!,
    };
    // The new option and its use on this row travel together: both happen or neither.
    mutate([
      { type: "option.create", propertyId: property.id, option },
      { type: "page.setProps", id: page.id, props: { [property.id]: multi ? [...selectedIds, option.id] : option.id } },
    ]);
    setQuery("");
    if (!multi) onClose();
  };

  const editingOption = options.find((option) => option.id === editingId);
  if (editingOption) {
    return (
      <OptionEditor
        option={editingOption}
        onBack={() => setEditingId(null)}
        onChange={(patch) => mutate([{ type: "option.update", propertyId: property.id, optionId: editingOption.id, patch }])}
        onDelete={() => {
          mutate([{ type: "option.delete", propertyId: property.id, optionId: editingOption.id }]);
          setEditingId(null);
        }}
      />
    );
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1 border-b border-line bg-side px-2 py-1.5">
        {selected.map((option) => (
          <Tag key={option.id} option={option} onRemove={() => write(selectedIds.filter((id) => id !== option.id))} />
        ))}
        <input
          autoFocus
          value={query}
          placeholder={selected.length === 0 ? "Rechercher ou créer une option" : ""}
          aria-label="Rechercher ou créer une option"
          className="h-6 min-w-16 flex-1 bg-transparent text-sm placeholder:text-faint"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") setIndex((index + 1) % Math.max(1, count));
            else if (event.key === "ArrowUp") setIndex((index - 1 + Math.max(1, count)) % Math.max(1, count));
            else if (event.key === "Enter") {
              const match = matches[index];
              if (match) pick(match.id);
              else if (canCreate) create();
            } else if (event.key === "Backspace" && query === "" && selectedIds.length > 0) write(selectedIds.slice(0, -1));
            else return;
            event.preventDefault();
          }}
        />
      </div>
      <div className="max-h-64 overflow-y-auto p-1">
        <div className={menuLabel}>{options.length === 0 ? "Tapez un nom pour créer une option" : "Choisissez une option ou créez-en une"}</div>
        {matches.map((option, position) => (
          <div
            key={option.id}
            role="option"
            aria-selected={selectedIds.includes(option.id)}
            className={cx("group/option flex h-7 cursor-pointer items-center gap-2 rounded px-2", position === index && "bg-hover")}
            onMouseEnter={() => setIndex(position)}
            onClick={() => pick(option.id)}
          >
            <span className="min-w-0 flex-1">
              <Tag option={option} />
            </span>
            {selectedIds.includes(option.id) && <Check className="size-3.5 text-muted" />}
            <IconButton
              label="Modifier l'option"
              className="size-5 opacity-0 group-hover/option:opacity-100"
              onClick={(event) => {
                event.stopPropagation();
                setEditingId(option.id);
              }}
            >
              <MoreHorizontal className="size-3.5" />
            </IconButton>
          </div>
        ))}
        {canCreate && (
          <div
            role="option"
            aria-selected={false}
            className={cx("flex h-7 cursor-pointer items-center gap-2 rounded px-2", index === matches.length && "bg-hover")}
            onMouseEnter={() => setIndex(matches.length)}
            onClick={create}
          >
            <span className="text-muted">Créer</span>
            <Tag option={{ id: "new", name: query.trim(), color: OPTION_COLORS[(options.length + 1) % OPTION_COLORS.length]! }} />
          </div>
        )}
      </div>
    </div>
  );
}

function OptionEditor({
  option,
  onBack,
  onChange,
  onDelete,
}: {
  option: SelectOption;
  onBack(): void;
  onChange(patch: { name?: string; color?: SelectOption["color"] }): void;
  onDelete(): void;
}) {
  const [name, setName] = useState(option.name);
  const rename = () => {
    const next = name.trim();
    if (next && next !== option.name) onChange({ name: next });
    else setName(option.name);
  };
  return (
    <div className="p-1">
      <div className="flex items-center gap-1 p-1">
        <IconButton label="Retour" onClick={onBack}>
          <ChevronLeft className="size-4" />
        </IconButton>
        <TextInput
          autoFocus
          value={name}
          aria-label="Nom de l'option"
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
      <button type="button" className={menuItem} onClick={onDelete}>
        <Trash2 className="size-4 text-muted" /> Supprimer l'option
      </button>
      <div className={menuLabel}>Couleur</div>
      {OPTION_COLORS.map((color) => (
        <button key={color} type="button" className={menuItem} onClick={() => onChange({ color })}>
          <span className="size-4 rounded" style={{ background: `var(--tag-${color})` }} />
          <span className="flex-1">{colorNames[color]}</span>
          {option.color === color && <Check className="size-3.5 text-muted" />}
        </button>
      ))}
    </div>
  );
}

function DateEditor({ page, property, value, onClose }: { page: Page; property: Property; value: DateValue | null; onClose(): void }) {
  const [withEnd, setWithEnd] = useState(Boolean(value?.end));
  const day = (text: string | null | undefined) => (text ? text.slice(0, 10) : "");
  const save = (next: { start?: string; end?: string | null }) => {
    const start = next.start ?? day(value?.start);
    if (!start) return;
    const end = next.end === undefined ? (withEnd ? day(value?.end) : "") : next.end;
    const result: PropValue = end && end >= start ? { start, end } : { start };
    writeValue(page, property, result);
  };
  const field = "h-8 w-full rounded-md border border-line-strong bg-bg px-2 text-sm focus:border-accent";
  return (
    <div className="space-y-2 p-2.5">
      <label className="block">
        <span className="mb-1 block text-xs text-muted">{withEnd ? "Début" : "Date"}</span>
        <input type="date" autoFocus className={field} value={day(value?.start)} onChange={(event) => save({ start: event.target.value })} />
      </label>
      {withEnd && (
        <label className="block">
          <span className="mb-1 block text-xs text-muted">Fin</span>
          <input type="date" className={field} min={day(value?.start)} value={day(value?.end)} onChange={(event) => save({ end: event.target.value || null })} />
        </label>
      )}
      <label className="flex h-7 cursor-pointer items-center justify-between gap-2 text-sm">
        Date de fin
        <input
          type="checkbox"
          className="check"
          checked={withEnd}
          onChange={(event) => {
            setWithEnd(event.target.checked);
            if (!event.target.checked) save({ end: null });
          }}
        />
      </label>
      <button
        type="button"
        className={cx(menuItem, "-mx-1 w-[calc(100%+8px)] text-muted")}
        onClick={() => {
          writeValue(page, property, null);
          onClose();
        }}
      >
        Effacer
      </button>
    </div>
  );
}
