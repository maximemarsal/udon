import {
  canGroupBy,
  DATE_TOKENS,
  isFilterGroup,
  isIdList,
  optionsOf,
  type FilterCondition,
  type FilterGroup,
  type FilterOperator,
  type ID,
  type Page,
  type PropValue,
  type Property,
  type ValueContext,
  type View,
  type ViewPropertySetting,
  type ViewSort,
  isLiveRow,
} from "@app/shared";
import { closestCenter, DndContext, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowUpDown, Check, ChevronDown, Eye, EyeOff, GripVertical, LayoutList, ListFilter, Plus, Settings2, Trash2, X } from "lucide-react";
import { Popover } from "radix-ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "../i18n";
import { cx, IconButton, menuItem, menuLabel, panel, TextInput } from "../ui";
import { useHandleSensors } from "./drag";
import { plain } from "./editors";
import { GroupLabel, namedGroups } from "./grouping";
import { dateOperatorLabels, dateTokenLabels, editableNumber, formatDay, operatorLabels, propertyMeta, withDecimalPoint } from "./meta";
import { MonthGrid, Picker, SettingRow, Switch, type Choice } from "./pickers";

export type UpdateView = (config: Partial<View["config"]>) => void;

/** A toolbar button that opens a panel; highlighted when what it controls is in effect. */
export function ToolButton({
  icon,
  label,
  active,
  count,
  open,
  onOpenChange,
  width,
  children,
}: {
  icon: ReactNode;
  label: string;
  active?: boolean;
  count?: number;
  open?: boolean;
  onOpenChange?(open: boolean): void;
  width: number;
  children: ReactNode;
}) {
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={cx(
            "flex h-7 flex-none items-center gap-1.5 rounded-md px-2 text-sm hover:bg-hover data-[state=open]:bg-hover",
            active ? "font-medium text-accent" : "text-muted",
          )}
        >
          {icon}
          <span className="max-md:sr-only">{label}</span>
          {count ? <span className="rounded bg-accent-soft px-1 text-xs tabular-nums">{count}</span> : null}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={4} collisionPadding={8} className={cx(panel, "max-h-[min(75vh,560px)] overflow-y-auto")} style={{ width, maxWidth: "calc(100vw - 16px)" }}>
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// ------------------------------------------------------------------ filters

type FilterKind = "text" | "number" | "option" | "options" | "people" | "rows" | "checkbox" | "date" | "any" | "presence";

function filterKind(property: Property): FilterKind | null {
  switch (property.type) {
    case "number":
    case "unique_id":
      return "number";
    case "select":
    case "status":
      return "option";
    case "multi_select":
      return "options";
    case "person":
    case "created_by":
    case "last_edited_by":
      return "people";
    case "relation":
      return "rows";
    case "checkbox":
      return "checkbox";
    case "date":
    case "created_time":
    case "last_edited_time":
      return "date";
    case "formula":
    case "rollup":
      return "any";
    case "files":
      return "presence";
    case "button":
      return null;
    default:
      return "text";
  }
}

const presence: FilterOperator[] = ["is_empty", "is_not_empty"];
const operators: Record<FilterKind, FilterOperator[]> = {
  text: ["contains", "not_contains", "eq", "neq", ...presence],
  number: ["eq", "neq", "gt", "lt", "gte", "lte", ...presence],
  option: ["contains", "not_contains", ...presence],
  options: ["contains", "not_contains", ...presence],
  people: ["contains", "not_contains", ...presence],
  rows: ["contains", "not_contains", ...presence],
  checkbox: ["eq"],
  date: ["eq", "lt", "gt", "lte", "gte", ...presence],
  any: ["contains", "not_contains", "eq", "neq", "gt", "lt", ...presence],
  presence,
};

function operatorLabel(kind: FilterKind, operator: FilterOperator): string {
  if (kind === "date") return dateOperatorLabels[operator] ?? operatorLabels[operator];
  if (kind === "number" && operator === "eq") return "=";
  if (kind === "number" && operator === "neq") return "≠";
  // One option out of several: "is" reads better than "contains".
  if (kind === "option" && operator === "contains") return t("est");
  if (kind === "option" && operator === "not_contains") return t("n'est pas");
  return operatorLabels[operator];
}

/** The condition a property starts with when it is added to a filter. */
export function defaultCondition(property: Property): FilterCondition | null {
  const kind = filterKind(property);
  if (!kind) return null;
  return { propertyId: property.id, operator: operators[kind][0]!, ...(kind === "checkbox" ? { value: true } : {}) };
}

export function FilterPanel({ view, properties, values, update }: { view: View; properties: Property[]; values: ValueContext; update: UpdateView }) {
  const filter = view.config.filter ?? { combinator: "and", conditions: [] };
  return (
    <div className="p-2">
      {filter.conditions.length === 0 && <p className="px-1 pb-2 text-sm text-muted">{t("Affichez seulement les lignes qui vous intéressent : celles d'un client, d'un statut, de cette semaine…")}</p>}
      <FilterEditor group={filter} properties={properties} values={values} depth={0} onChange={(next) => update({ filter: next.conditions.length ? next : null })} />
    </div>
  );
}

function FilterEditor({ group, properties, values, depth, onChange }: { group: FilterGroup; properties: Property[]; values: ValueContext; depth: number; onChange(group: FilterGroup): void }) {
  const filterable = properties.filter((property) => filterKind(property));
  const replace = (index: number, node: FilterCondition | FilterGroup | null) =>
    onChange({ ...group, conditions: node ? group.conditions.map((item, position) => (position === index ? node : item)) : group.conditions.filter((_, position) => position !== index) });
  const first = filterable[0];

  return (
    <div className="space-y-1.5">
      {group.conditions.map((node, index) => (
        <div key={index} className="flex items-start gap-1.5">
          <div className="flex h-7 w-16 flex-none items-center text-sm text-muted">
            {index === 0 ? (
              <span className="px-1">{t("Où")}</span>
            ) : index === 1 ? (
              <Picker label={t("Lien entre les conditions")} className="w-16 px-1.5" value={group.combinator} choices={[{ value: "and", label: t("Et") }, { value: "or", label: t("Ou") }]} onChange={(combinator) => onChange({ ...group, combinator })} />
            ) : (
              <span className="px-1">{group.combinator === "and" ? t("Et") : t("Ou")}</span>
            )}
          </div>
          {isFilterGroup(node) ? (
            <div className="min-w-0 flex-1 rounded-md border border-line bg-side p-1.5">
              <FilterEditor group={node} properties={properties} values={values} depth={depth + 1} onChange={(next) => replace(index, next.conditions.length ? next : null)} />
            </div>
          ) : (
            <ConditionRow condition={node} properties={filterable} values={values} onChange={(next) => replace(index, next)} />
          )}
          <IconButton label={t("Retirer")} className="mt-0.5" onClick={() => replace(index, null)}>
            <X className="size-3.5" />
          </IconButton>
        </div>
      ))}
      <div className="flex items-center gap-1 pt-0.5">
        <button type="button" className="flex h-7 items-center gap-1 rounded px-1.5 text-sm text-muted hover:bg-hover hover:text-ink disabled:opacity-50" disabled={!first} onClick={() => first && onChange({ ...group, conditions: [...group.conditions, defaultCondition(first)!] })}>
          <Plus className="size-3.5" /> {t("Ajouter un filtre")}
        </button>
        {depth < 2 && (
          <button
            type="button"
            className="flex h-7 items-center gap-1 rounded px-1.5 text-sm text-muted hover:bg-hover hover:text-ink disabled:opacity-50"
            disabled={!first}
            onClick={() => first && onChange({ ...group, conditions: [...group.conditions, { combinator: group.combinator === "and" ? "or" : "and", conditions: [defaultCondition(first)!] }] })}
          >
            <Plus className="size-3.5" /> {t("Ajouter un groupe")}
          </button>
        )}
        {depth === 0 && group.conditions.length > 0 && (
          <button type="button" className="ml-auto flex h-7 items-center gap-1 rounded px-1.5 text-sm text-muted hover:bg-hover hover:text-ink" onClick={() => onChange({ ...group, conditions: [] })}>
            <Trash2 className="size-3.5" /> {t("Tout effacer")}
          </button>
        )}
      </div>
    </div>
  );
}

function ConditionRow({ condition, properties, values, onChange }: { condition: FilterCondition; properties: Property[]; values: ValueContext; onChange(condition: FilterCondition): void }) {
  const property = properties.find((item) => item.id === condition.propertyId);
  const kind = property ? filterKind(property) : null;
  const needsValue = condition.operator !== "is_empty" && condition.operator !== "is_not_empty";
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
      <Picker
        label={t("Propriété")}
        className="w-36"
        value={condition.propertyId}
        placeholder={t("Propriété supprimée")}
        choices={properties.map((item) => ({ value: item.id, label: item.name, icon: propertyMeta[item.type].icon }))}
        onChange={(id) => {
          const next = properties.find((item) => item.id === id);
          if (next && id !== condition.propertyId) onChange(defaultCondition(next)!);
        }}
      />
      {property && kind && (
        <>
          {operators[kind].length > 1 && (
            <Picker
              label={t("Condition")}
              className="w-32"
              value={condition.operator}
              choices={operators[kind].map((operator) => ({ value: operator, label: operatorLabel(kind, operator) }))}
              onChange={(operator) => onChange({ propertyId: condition.propertyId, operator, ...(condition.value !== undefined ? { value: condition.value } : {}) })}
            />
          )}
          {needsValue && (
            <div className="min-w-32 flex-1">
              <ConditionValue kind={kind} property={property} value={condition.value ?? null} values={values} onChange={(value) => onChange({ propertyId: condition.propertyId, operator: condition.operator, value })} />
            </div>
          )}
        </>
      )}
    </div>
  );
}

function ConditionValue({ kind, property, value, values, onChange }: { kind: FilterKind; property: Property; value: PropValue; values: ValueContext; onChange(value: PropValue): void }) {
  switch (kind) {
    case "checkbox":
      return <Picker label={t("Valeur")} className="w-full" value={value === true ? "yes" : "no"} choices={[{ value: "yes", label: t("Cochée") }, { value: "no", label: t("Non cochée") }]} onChange={(next) => onChange(next === "yes")} />;
    case "date":
      return <DateCondition value={value} onChange={onChange} />;
    case "option":
    case "options":
      return (
        <ManyPicker
          label={t("Options")}
          value={isIdList(value) ? value : typeof value === "string" ? [value] : []}
          choices={optionsOf(property.config).map((option) => ({ id: option.id, label: option.name, mark: <span className="size-3 flex-none rounded-sm" style={{ background: `var(--tag-${option.color})` }} /> }))}
          onChange={(ids) => onChange(ids.length ? ids : null)}
        />
      );
    case "people":
      return (
        <ManyPicker
          label={t("Personnes")}
          value={isIdList(value) ? value : typeof value === "string" ? [value] : []}
          choices={Object.values(values.members ?? {}).map((member) => ({ id: member.userId, label: member.name }))}
          onChange={(ids) => onChange(ids.length ? ids : null)}
        />
      );
    case "rows":
      return (
        <ManyPicker
          label={t("Lignes")}
          value={isIdList(value) ? value : []}
          choices={Object.values(values.records?.pages ?? {})
            .filter((page) => page.databaseId === property.config.databaseId && isLiveRow(page))
            .map((page) => ({ id: page.id, label: page.title || t("Sans titre") }))}
          onChange={(ids) => onChange(ids.length ? ids : null)}
        />
      );
    case "number":
      return <TypedValue value={typeof value === "number" ? editableNumber(value) : ""} placeholder={t("Nombre")} onCommit={(text) => onChange(toNumber(text))} />;
    case "any":
      return <TypedValue value={value === null ? "" : typeof value === "number" ? editableNumber(value) : String(value)} placeholder={t("Valeur")} onCommit={(text) => onChange(toNumber(text) ?? (text === "" ? null : text))} />;
    default:
      return <TypedValue value={typeof value === "string" ? value : ""} placeholder={t("Valeur")} onCommit={(text) => onChange(text === "" ? null : text)} />;
  }
}

function toNumber(text: string): number | null {
  const cleaned = withDecimalPoint(text.replace(/[\s  ]/g, ""));
  return cleaned !== "" && Number.isFinite(Number(cleaned)) ? Number(cleaned) : null;
}

/** A text value that reaches the view a moment after typing stops, so each key is not a change sent to everyone. */
function TypedValue({ value, placeholder, onCommit }: { value: string; placeholder: string; onCommit(text: string): void }) {
  const [text, setText] = useState(value);
  const sent = useRef(value);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  useEffect(() => {
    // Someone else changed the filter: show theirs, unless this field is ahead of it.
    if (value !== sent.current) (setText(value), (sent.current = value));
  }, [value]);
  useEffect(() => {
    if (text === sent.current) return;
    const timer = setTimeout(() => ((sent.current = text), commit.current(text.trim())), 350);
    return () => clearTimeout(timer);
  }, [text]);
  return <TextInput value={text} placeholder={placeholder} aria-label={placeholder} className="h-7 px-2" onChange={(event) => setText(event.target.value)} />;
}

function DateCondition({ value, onChange }: { value: PropValue; onChange(value: PropValue): void }) {
  const exact = typeof value === "string" && !value.startsWith("@") ? value : null;
  const [picking, setPicking] = useState(false);
  const choices: Choice<string>[] = [...DATE_TOKENS.map((token) => ({ value: token as string, label: dateTokenLabels[token] })), { value: "exact", label: t("Une date précise…") }];
  return (
    <div className="flex items-center gap-1.5">
      <Picker
        label={t("Date")}
        className="min-w-0 flex-1"
        value={exact !== null || picking ? "exact" : typeof value === "string" ? value : null}
        placeholder={t("Quand ?")}
        choices={choices}
        onChange={(next) => {
          setPicking(next === "exact");
          if (next !== "exact") onChange(next);
        }}
      />
      {(exact !== null || picking) && (
        <Popover.Root open={picking} onOpenChange={setPicking}>
          <Popover.Trigger asChild>
            <button type="button" className="h-7 flex-none rounded-md border border-line-strong bg-bg px-2 text-sm hover:bg-hover">
              {exact ? formatDay(exact) : t("Choisir")}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content align="end" sideOffset={4} collisionPadding={8} className={cx(panel, "w-64")}>
              <MonthGrid
                start={exact}
                onPick={(day) => {
                  onChange(day);
                  setPicking(false);
                }}
              />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
    </div>
  );
}

/** Picks several things out of a list that can be long: options, people, rows. */
function ManyPicker({ label, value, choices, onChange }: { label: string; value: ID[]; choices: { id: ID; label: string; mark?: ReactNode }[]; onChange(ids: ID[]): void }) {
  const [query, setQuery] = useState("");
  const chosen = choices.filter((choice) => value.includes(choice.id));
  const matches = choices.filter((choice) => plain(choice.label).includes(plain(query))).slice(0, 80);
  return (
    <Popover.Root onOpenChange={() => setQuery("")}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={label} className="flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md border border-line-strong bg-bg px-2 text-left text-sm hover:bg-hover">
          <span className={cx("min-w-0 flex-1 truncate", chosen.length === 0 && "text-faint")}>{chosen.length ? chosen.map((choice) => choice.label).join(", ") : t("Choisir…")}</span>
          <ChevronDown className="size-3 flex-none text-faint" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} collisionPadding={8} className={cx(panel, "w-64 p-1")}>
          {choices.length > 8 && <TextInput autoFocus value={query} placeholder={t("Rechercher")} aria-label={t("Rechercher")} className="mb-1 h-7 px-2" onChange={(event) => setQuery(event.target.value)} />}
          <div className="max-h-64 overflow-y-auto">
            {matches.length === 0 && <div className="px-2 py-1.5 text-sm text-faint">{t("Rien à choisir.")}</div>}
            {matches.map((choice) => (
              <button key={choice.id} type="button" className={menuItem} onClick={() => onChange(value.includes(choice.id) ? value.filter((id) => id !== choice.id) : [...value, choice.id])}>
                {choice.mark}
                <span className="min-w-0 flex-1 truncate">{choice.label}</span>
                {value.includes(choice.id) && <Check className="size-3.5 flex-none text-muted" />}
              </button>
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// ------------------------------------------------------------------ sorts

export function SortPanel({ view, properties, update }: { view: View; properties: Property[]; update: UpdateView }) {
  const sortable = properties.filter((property) => property.type !== "button");
  const sorts = (view.config.sorts ?? []).filter((sort) => sortable.some((property) => property.id === sort.propertyId));
  const unused = sortable.filter((property) => !sorts.some((sort) => sort.propertyId === property.id));
  const set = (index: number, sort: ViewSort | null) => update({ sorts: sort ? sorts.map((item, position) => (position === index ? sort : item)) : sorts.filter((_, position) => position !== index) });
  return (
    <div className="space-y-1.5 p-2">
      {sorts.length === 0 && <p className="px-1 pb-1 text-sm text-muted">{t("Sans tri, les lignes gardent l'ordre dans lequel vous les rangez.")}</p>}
      {sorts.map((sort, index) => (
        <div key={sort.propertyId} className="flex items-center gap-1.5">
          <Picker
            label={t("Trier par")}
            className="min-w-0 flex-1"
            value={sort.propertyId}
            choices={[sortable.find((property) => property.id === sort.propertyId)!, ...unused].map((property) => ({ value: property.id, label: property.name, icon: propertyMeta[property.type].icon }))}
            onChange={(propertyId) => set(index, { propertyId, direction: sort.direction })}
          />
          <Picker label={t("Sens")} className="w-32" value={sort.direction} choices={[{ value: "asc", label: t("Croissant") }, { value: "desc", label: t("Décroissant") }]} onChange={(direction) => set(index, { propertyId: sort.propertyId, direction })} />
          <IconButton label={t("Retirer le tri")} onClick={() => set(index, null)}>
            <X className="size-3.5" />
          </IconButton>
        </div>
      ))}
      <div className="flex items-center gap-1">
        <button
          type="button"
          className="flex h-7 items-center gap-1 rounded px-1.5 text-sm text-muted hover:bg-hover hover:text-ink disabled:opacity-50"
          disabled={unused.length === 0 || sorts.length >= 20}
          onClick={() => update({ sorts: [...sorts, { propertyId: unused[0]!.id, direction: "asc" }] })}
        >
          <Plus className="size-3.5" /> {t("Ajouter un tri")}
        </button>
        {sorts.length > 0 && (
          <button type="button" className="ml-auto flex h-7 items-center gap-1 rounded px-1.5 text-sm text-muted hover:bg-hover hover:text-ink" onClick={() => update({ sorts: [] })}>
            <Trash2 className="size-3.5" /> {t("Tout effacer")}
          </button>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ groups

/** How a table is grouped: by which property, and which of its groups show. */
export function GroupPanel({ view, properties, rows, values, update }: { view: View; properties: Property[]; rows: Page[]; values: ValueContext; update: UpdateView }) {
  const found = properties.find((item) => item.id === view.config.groupBy);
  const property = found && canGroupBy(found) ? found : undefined;
  const hidden = new Set(view.config.hiddenGroups ?? []);
  const hideEmpty = view.config.hideEmptyGroups === true;
  return (
    <div className="space-y-1 p-1">
      <SettingRow label={t("Grouper par")}>
        <Picker
          label={t("Grouper par")}
          className="max-w-44"
          value={property?.id}
          placeholder={t("Aucun groupe")}
          choices={properties.map((item) => ({ value: item.id, label: item.name, icon: propertyMeta[item.type].icon }))}
          // The groups of another property have other keys: none of the hidden ones would mean anything.
          onChange={(groupBy) => update({ groupBy, hiddenGroups: [] })}
        />
      </SettingRow>
      {!property && <p className="px-2 pb-1 text-sm text-muted">{t("Les lignes sont rangées sous chaque valeur de la propriété choisie : un statut, une sélection, une personne…")}</p>}
      {property && (
        <>
          <SettingRow label={t("Masquer les groupes vides")}>
            <Switch label={t("Masquer les groupes vides")} checked={hideEmpty} onChange={(hideEmptyGroups) => update({ hideEmptyGroups })} />
          </SettingRow>
          <div className={menuLabel}>{t("Groupes")}</div>
          {namedGroups(rows, property, values).map((group) => {
            const shown = !hidden.has(group.key);
            return (
              <div key={group.key} className={cx("flex h-7 items-center gap-2 rounded px-2 text-sm hover:bg-hover", !shown && "opacity-60")}>
                <GroupLabel group={group} property={property} />
                <span className="flex-1 text-xs tabular-nums text-faint">{group.rows.length}</span>
                <IconButton
                  label={shown ? t("Masquer {name}", { name: group.label }) : t("Afficher {name}", { name: group.label })}
                  onClick={() => update({ hiddenGroups: shown ? [...hidden, group.key] : [...hidden].filter((key) => key !== group.key) })}
                >
                  {shown ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5 text-faint" />}
                </IconButton>
              </div>
            );
          })}
          <div className="my-1 h-px bg-line" />
          <button type="button" className={menuItem} onClick={() => update({ groupBy: null, hiddenGroups: [] })}>
            <Trash2 className="size-4 text-muted" /> {t("Retirer le groupement")}
          </button>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ properties shown

type Column = ViewPropertySetting & { property: Property };

const setting = (column: Column, visible = column.visible): ViewPropertySetting => (column.width === undefined ? { id: column.id, visible } : { id: column.id, visible, width: column.width });

export function PropertiesPanel({ columns, update, cards }: { columns: Column[]; update: UpdateView; cards: boolean }) {
  const sensors = useHandleSensors(4);
  const movable = columns.filter((column) => column.property.type !== "title");
  const pinned = columns.filter((column) => column.property.type === "title");
  const save = (next: Column[], visible?: (column: Column) => boolean) => update({ properties: [...pinned, ...next].map((column) => setting(column, visible ? visible(column) : column.visible)) });

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = movable.findIndex((column) => column.id === active.id);
    const to = movable.findIndex((column) => column.id === over.id);
    if (from !== -1 && to !== -1) save(arrayMove(movable, from, to));
  };

  return (
    <div className="p-1">
      <div className="flex items-center">
        <span className={cx(menuLabel, "flex-1")}>{cards ? t("Propriétés affichées sur les cartes") : t("Colonnes de cette vue")}</span>
        <button type="button" className="h-6 rounded px-1.5 text-xs text-muted hover:bg-hover hover:text-ink" onClick={() => save(movable, (column) => column.property.type === "title" || !movable.every((item) => item.visible))}>
          {movable.every((column) => column.visible) ? t("Tout masquer") : t("Tout afficher")}
        </button>
      </div>
      {pinned.map((column) => (
        <div key={column.id} className="flex h-7 items-center gap-2 px-2 text-sm text-muted">
          <span className="w-4" />
          <PropertyLabel property={column.property} />
          <span className="text-xs text-faint">{t("toujours visible")}</span>
        </div>
      ))}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={movable.map((column) => column.id)} strategy={verticalListSortingStrategy}>
          {movable.map((column) => (
            <SortableProperty key={column.id} column={column} onToggle={() => save(movable.map((item) => (item.id === column.id ? { ...item, visible: !item.visible } : item)))} />
          ))}
        </SortableContext>
      </DndContext>
    </div>
  );
}

function PropertyLabel({ property }: { property: Property }) {
  const Icon = propertyMeta[property.type].icon;
  return (
    <>
      <Icon className="size-4 flex-none text-muted" strokeWidth={1.75} />
      <span className="min-w-0 flex-1 truncate">{property.name}</span>
    </>
  );
}

function SortableProperty({ column, onToggle }: { column: Column; onToggle(): void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: column.id });
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={cx("flex h-7 items-center gap-2 rounded px-2 text-sm", isDragging ? "relative z-10 bg-hover shadow-pop" : "hover:bg-hover", !column.visible && "text-muted")}>
      <button type="button" aria-label={t("Déplacer {name}", { name: column.property.name })} className="flex w-4 flex-none cursor-grab touch-none justify-center text-faint active:cursor-grabbing" {...attributes} {...listeners}>
        <GripVertical className="size-3.5" />
      </button>
      <PropertyLabel property={column.property} />
      <IconButton label={column.visible ? t("Masquer {name}", { name: column.property.name }) : t("Afficher {name}", { name: column.property.name })} onClick={onToggle}>
        {column.visible ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5 text-faint" />}
      </IconButton>
    </div>
  );
}

export const toolIcons = { group: <LayoutList className="size-4" />, filter: <ListFilter className="size-4" />, sort: <ArrowUpDown className="size-4" />, properties: <Settings2 className="size-4" /> };
