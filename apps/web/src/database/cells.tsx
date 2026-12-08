import {
  dayString,
  formatNumber,
  formatUniqueId,
  formulaProblem,
  isDateValue,
  isDerived,
  isFileList,
  isIdList,
  isLiveRow,
  isMirror,
  optionsOf,
  readValue,
  type ID,
  type Page,
  type PropValue,
  type Property,
  type ValueContext,
} from "@app/shared";
import { Link } from "@tanstack/react-router";
import { AlarmClock, ArrowUpRight, FileText, Paperclip, TriangleAlert } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { locale, t, translateRemote } from "../i18n";
import { isImage } from "../lib/files";
import { colorOf } from "../lib/collab-state";
import { useCellEditors } from "../lib/presence";
import { reminderLabel } from "../lib/reminders";
import { announceEditing, mutate, notify, useStore } from "../lib/store";
import { Avatar, cx } from "../ui";
import { DateEditor, FilesEditor, PersonEditor, RelationEditor, SelectEditor, Tag } from "./editors";
import { editableNumber, formatDate, formatMoment, parseNumber, writeValue } from "./meta";
import { Floating } from "./pickers";

export interface ValueProps {
  page: Page;
  property: Property;
  values: ValueContext;
  editing: boolean;
  /** A character typed on the selected cell, which starts the edit and replaces the content. */
  seed?: string | null;
  onEditing(editing: boolean): void;
  /** Tab pressed while editing: the grid moves to the neighbouring cell. */
  onTab?(backwards: boolean): void;
  /** `cell` inside a table, `field` in the property list of a row page. */
  variant: "cell" | "field";
  readOnly?: boolean;
}

const textTypes = new Set(["title", "text", "url", "email", "phone", "number"]);

/** Whether typing on a selected cell should start editing it. */
export function startsOnTyping(property: Property): boolean {
  return textTypes.has(property.type);
}

/** Whether clicking the value opens an editor (a checkbox or a button act at once instead). */
export function opensEditor(property: Property): boolean {
  if (property.type === "checkbox") return false;
  return isMirror(property) || !isDerived(property);
}

function linkOf(property: Property, value: PropValue): string | null {
  if (typeof value !== "string" || !value) return null;
  if (property.type === "url") return /^[a-z][a-z0-9+.-]*:/i.test(value) ? (/^https?:/i.test(value) ? value : null) : `https://${value}`;
  if (property.type === "email") return `mailto:${value}`;
  if (property.type === "phone") return `tel:${value.replace(/[^\d+]/g, "")}`;
  return null;
}

/** Presses a button property: applies its actions to the row, all at once. */
export function pressButton(page: Page, property: Property): void {
  const { records, user } = useStore.getState();
  const props: Record<ID, PropValue> = {};
  for (const action of property.config.actions ?? []) {
    const target = records.properties[action.propertyId];
    if (!target || target.databaseId !== property.databaseId || target.type === "title" || isDerived(target)) continue;
    let value = action.value;
    if (target.type === "date" && value === "@today") value = { start: dayString(new Date()) };
    if (target.type === "person" && value === "@me") {
      const current = page.props[target.id];
      const people = isIdList(current) ? current : [];
      value = !user || people.includes(user.id) ? people : [...people, user.id];
    }
    props[target.id] = value;
  }
  if (Object.keys(props).length === 0) notify(t("Ce bouton ne fait encore rien : ajoutez-lui une action dans ses réglages."));
  else mutate([{ type: "page.setProps", id: page.id, props }]);
}

function PageChip({ id, values }: { id: ID; values: ValueContext }) {
  const page = values.records?.pages[id];
  if (!page || page.deletedAt) return null;
  return (
    <Link
      to="/p/$pageId"
      params={{ pageId: id }}
      className="inline-flex h-[22px] min-w-0 max-w-full flex-none items-center gap-1 rounded px-1 text-sm underline decoration-line-strong underline-offset-2 hover:bg-active"
      onClick={(event) => event.stopPropagation()}
    >
      {page.icon ? <span className="flex-none text-xs">{page.icon}</span> : <FileText className="size-3.5 flex-none text-faint" strokeWidth={1.75} />}
      <span className={cx("truncate", !page.title && "text-faint")}>{page.title || t("Sans titre")}</span>
    </Link>
  );
}

function Person({ id, values }: { id: ID; values: ValueContext }) {
  const member = values.members?.[id];
  if (!member) return null;
  return (
    <span className="flex min-w-0 flex-none items-center gap-1.5">
      <Avatar id={member.userId} name={member.name} size={18} />
      <span className="truncate">{member.name}</span>
    </span>
  );
}

/** A value whose type is only known once computed: the result of a formula or a rollup. */
function Computed({ value, property }: { value: PropValue; property: Property }) {
  if (typeof value === "boolean") return <span role="img" aria-label={value ? t("Vrai") : t("Faux")} data-checked={value} className="check pointer-events-none" />;
  if (typeof value === "number") {
    const percent = property.type === "rollup" && (property.config.aggregate === "percent_checked" || property.config.aggregate === "percent_not_empty");
    return <span className="truncate tabular-nums">{formatNumber(value, percent ? { numberFormat: "percent" } : property.config, locale)}</span>;
  }
  if (isDateValue(value)) return <span className="truncate">{formatDate(value)}</span>;
  return typeof value === "string" ? <span className="truncate">{value}</span> : null;
}

/**
 * What a value looks like when nobody is editing it. Returns null for an empty value,
 * so that each place decides what emptiness looks like.
 */
export function ValueDisplay({ page, property, values, wrap, readOnly }: { page: Page; property: Property; values: ValueContext; wrap?: boolean; readOnly?: boolean }): ReactNode {
  const value = readValue(page, property, values);
  const line = wrap ? "whitespace-pre-wrap break-words" : "truncate";
  switch (property.type) {
    case "title":
    case "text":
    case "url":
    case "email":
    case "phone":
      if (typeof value !== "string" || !value) return null;
      return <span className={cx(line, property.type === "title" && "font-medium", linkOf(property, value) && "underline decoration-line-strong underline-offset-2")}>{value}</span>;
    case "number":
      return typeof value === "number" ? <span className="truncate tabular-nums">{formatNumber(value, property.config, locale)}</span> : null;
    case "checkbox":
      return (
        <span
          role="checkbox"
          aria-checked={value === true}
          aria-label={property.name}
          aria-disabled={readOnly}
          data-checked={value === true}
          className={cx("check", readOnly && "pointer-events-none")}
          onClick={(event) => {
            event.stopPropagation();
            writeValue(page, property, value !== true);
          }}
        />
      );
    case "select":
    case "status":
    case "multi_select": {
      const ids = isIdList(value) ? value : typeof value === "string" ? [value] : [];
      const options = optionsOf(property.config);
      const chosen = ids.map((id) => options.find((option) => option.id === id)).filter((option) => option !== undefined);
      return chosen.length ? chosen.map((option) => <Tag key={option.id} option={option} dot={property.type === "status"} />) : null;
    }
    case "date":
      return isDateValue(value) ? (
        <span className="flex min-w-0 items-center gap-1">
          <span className="truncate">{formatDate(value)}</span>
          {value.reminder && <AlarmClock className="size-3.5 flex-none text-faint" aria-label={reminderLabel(value.reminder.before, value.includeTime)} />}
        </span>
      ) : null;
    case "person": {
      const people = isIdList(value) ? value.filter((id) => values.members?.[id]) : [];
      return people.length ? people.map((id) => <Person key={id} id={id} values={values} />) : null;
    }
    case "relation": {
      const rows = isIdList(value) ? value.filter((id) => isLiveRow(values.records?.pages[id])) : [];
      return rows.length ? rows.map((id) => <PageChip key={id} id={id} values={values} />) : null;
    }
    case "files": {
      const files = isFileList(value) ? value : [];
      return files.length
        ? files.map((file) => (
            <a
              key={file.id}
              href={file.url}
              target="_blank"
              rel="noopener noreferrer"
              title={file.name}
              className="inline-flex h-[22px] min-w-0 max-w-40 flex-none items-center gap-1 rounded bg-hover px-1.5 text-xs hover:bg-active"
              onClick={(event) => event.stopPropagation()}
            >
              {isImage(file) ? <img src={file.url} alt="" className="size-4 flex-none rounded-sm object-cover" /> : <Paperclip className="size-3 flex-none text-muted" />}
              <span className="truncate">{file.name}</span>
            </a>
          ))
        : null;
    }
    case "created_time":
    case "last_edited_time":
      return <span className="truncate text-muted">{formatMoment(value)}</span>;
    case "created_by":
    case "last_edited_by":
      return typeof value === "string" ? <Person id={value} values={values} /> : null;
    case "unique_id":
      return typeof value === "number" ? <span className="truncate tabular-nums text-muted">{formatUniqueId(value, property.config)}</span> : null;
    case "formula": {
      const failure = formulaProblem(page, property, values);
      if (failure) {
        const problem = translateRemote(failure);
        return (
          <span className="flex min-w-0 items-center gap-1 text-danger" title={problem}>
            <TriangleAlert className="size-3.5 flex-none" />
            <span className="truncate text-xs">{problem}</span>
          </span>
        );
      }
      return <Computed value={value} property={property} />;
    }
    case "rollup":
      return <Computed value={value} property={property} />;
    case "button":
      return (
        <button
          type="button"
          disabled={readOnly}
          className="h-6 max-w-full flex-none truncate rounded-md border border-line-strong bg-bg px-2 text-xs font-medium hover:bg-hover disabled:opacity-50"
          onClick={(event) => {
            event.stopPropagation();
            pressButton(page, property);
          }}
        >
          {property.config.label || property.name}
        </button>
      );
  }
}

/** Tells the others following the database, for as long as the value is open, that this person is editing it. */
function useAnnounceEditing(page: Page, propertyId: ID, open: boolean): void {
  const [owner] = useState(() => ({}));
  const { databaseId, id: rowId } = page;
  useEffect(() => {
    if (!open || !databaseId) return;
    announceEditing(databaseId, owner, { rowId, propId: propertyId });
    return () => announceEditing(databaseId, owner, null);
  }, [open, databaseId, rowId, propertyId, owner]);
}

/** Marks a field someone else is editing, from inside the positioned box that holds it. */
export function OthersEditing({ rowId, propertyId }: { rowId: ID; propertyId: ID }) {
  const editors = useCellEditors(rowId, propertyId);
  return editors.length > 0 ? <EditorsMark userIds={editors.map((editor) => editor.userId)} className="inset-0 rounded-md" tag="inside" /> : null;
}

/**
 * Marks a value someone else is editing: a frame of their colour, and their name. In a table the
 * name sits on the frame, above the cell, where it hides no value; in a field, in its corner.
 */
export function EditorsMark({ userIds, className, style, tag }: { userIds: ID[]; className?: string; style?: React.CSSProperties; tag: "above" | "inside" }) {
  const members = useStore((state) => state.members);
  // Shown under the name the workspace knows them by; someone it does not know is not shown.
  const known = userIds.flatMap((userId) => (members[userId] ? [members[userId]] : []));
  if (known.length === 0) return null;
  const color = colorOf(known[0]!.userId);
  const names = known.map((member) => member.name).join(", ");
  return (
    <span className={cx("pointer-events-none absolute z-20 border-2", className)} style={{ ...style, borderColor: color }}>
      <span
        className={cx("absolute right-[-2px] max-w-[calc(100%+4px)] truncate px-1 text-[10px] font-medium leading-[15px] text-white", tag === "above" ? "bottom-full rounded-t" : "top-[-2px] rounded-bl rounded-tr-md")}
        style={{ backgroundColor: color }}
      >
        <span aria-hidden>{names}</span>
        <span className="sr-only">{known.length === 1 ? t("{names} modifie cette valeur", { names }) : t("{names} modifient cette valeur", { names })}</span>
      </span>
    </span>
  );
}

/** Shows one value of a row and, when `editing`, the editor for its type. */
export function PropertyValue(props: ValueProps) {
  const { page, property, values, editing, onEditing, variant, readOnly } = props;
  const value = readValue(page, property, values);
  const wrap = variant === "field";
  // A formula or a rollup that gives a number lines up with the number columns.
  const numeric = variant === "cell" && (property.type === "number" || ((property.type === "formula" || property.type === "rollup") && typeof value === "number"));
  const box = cx(
    "relative flex min-h-[33px] w-full min-w-0 items-center gap-1 px-2 py-1 text-sm",
    wrap ? "flex-wrap rounded-md" : "overflow-hidden",
    wrap && !readOnly && opensEditor(property) && "hover:bg-hover",
    wrap && editing && "bg-hover",
    numeric && "justify-end",
  );
  // Called, not rendered: an empty value has to be known here to show the placeholder instead.
  const shown = ValueDisplay({ page, property, values, wrap, readOnly });
  const content = shown ?? (wrap ? <span className="text-faint">{t("Vide")}</span> : null);
  const display = <div className={box}>{content}</div>;
  const open = editing && !readOnly;
  const close = () => onEditing(false);
  // A value without an editor of its own (a formula, a date of creation) is never being edited.
  useAnnounceEditing(page, property.id, open && opensEditor(property));

  switch (property.type) {
    case "title":
    case "text":
    case "url":
    case "email":
    case "phone":
    case "number": {
      if (open) return <TextEditor {...props} box={box} />;
      const href = linkOf(property, value);
      return (
        <div className={cx(box, "group/value")}>
          {content}
          {href && (
            <a
              href={href}
              target={property.type === "url" ? "_blank" : undefined}
              rel="noopener noreferrer"
              aria-label={t("Ouvrir")}
              title={t("Ouvrir")}
              className="absolute right-1 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded bg-raised text-muted opacity-0 shadow-pop hover:text-ink group-hover/value:opacity-100"
              onClick={(event) => event.stopPropagation()}
            >
              <ArrowUpRight className="size-3.5" />
            </a>
          )}
        </div>
      );
    }
    case "select":
    case "status":
    case "multi_select": {
      const ids = isIdList(value) ? value : typeof value === "string" ? [value] : [];
      const options = optionsOf(property.config);
      const chosen = ids.map((id) => options.find((option) => option.id === id)).filter((option) => option !== undefined);
      return (
        <Floating open={open} onOpenChange={onEditing} width={280} anchor={display}>
          <SelectEditor page={page} property={property} selected={chosen} onClose={close} />
        </Floating>
      );
    }
    case "date":
      return (
        <Floating open={open} onOpenChange={onEditing} width={264} anchor={display}>
          <DateEditor value={isDateValue(value) ? value : null} onChange={(next) => writeValue(page, property, next)} onClose={close} />
        </Floating>
      );
    case "person":
      return (
        <Floating open={open} onOpenChange={onEditing} width={280} anchor={display}>
          <PersonEditor page={page} property={property} selected={isIdList(value) ? value : []} />
        </Floating>
      );
    case "relation":
      return (
        <Floating open={open} onOpenChange={onEditing} width={320} anchor={display}>
          <RelationEditor page={page} property={property} selected={isIdList(value) ? value : []} values={values} />
        </Floating>
      );
    case "files":
      return (
        <Floating open={open} onOpenChange={onEditing} width={320} anchor={display}>
          <FilesEditor page={page} property={property} files={isFileList(value) ? value : []} />
        </Floating>
      );
    default:
      return display;
  }
}

function TextEditor({ page, property, values, seed, onEditing, onTab, variant, box }: ValueProps & { box: string }) {
  const stored = readValue(page, property, values);
  const percent = property.config.numberFormat === "percent";
  // Numbers are edited the way the language writes them: "1,5" in French, "1.5" in English.
  const initial = stored === null ? "" : typeof stored === "number" ? editableNumber(stored, percent) : String(stored);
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
    // Opened and left as it was: nothing is written, not even the value rounded the way it was shown.
    if (text === initial) return onEditing(false);
    if (property.type === "number") {
      // In a percentage column, "12" means 12 %, as it reads.
      const number = parseNumber(percent && !text.includes("%") ? `${text}%` : text, percent);
      if (number === undefined) notify(t("Ce n'est pas un nombre valide."));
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
