import {
  byPosition,
  FORM_QUESTION_TYPES,
  canGroupBy,
  countConditions,
  isDerived,
  isFilterGroup,
  isIdList,
  newId,
  positionBetween,
  queryView,
  relationRoleOps,
  roleProperty,
  valueText,
  viewsOfLink,
  type FilterGroup,
  type ID,
  type Op,
  type Page,
  type PropValue,
  type Property,
  type RelationRole,
  type ValueContext,
  type View,
  type ViewConfig,
  type ViewPropertySetting,
  type ViewType,
} from "@app/shared";
import { useNavigate } from "@tanstack/react-router";
import { Check, Download, ListTree, MoreHorizontal, Plus, Search, Trash2, Upload, Workflow, X, Zap } from "lucide-react";
import { DropdownMenu, Popover } from "radix-ui";
import { useCallback, useDeferredValue, useMemo, useRef, useState, type ReactNode } from "react";
import { formatCount, t } from "../i18n";
import { useCanEdit, useDatabase, useLocalStorage, type LoadedDatabase } from "../lib/hooks";
import { isLocked } from "../page/format";
import { mutate, notify, useStore } from "../lib/store";
import { cx, IconButton, menuItem, menuLabel, panel, Spinner, TextInput } from "../ui";
import { AutomationsDialog } from "./AutomationsDialog";
import { BoardView } from "./BoardView";
import { CalendarView } from "./CalendarView";
import { GalleryView, ListView } from "./CardViews";
import { ChartView } from "./ChartView";
import { FormView } from "./FormView";
import { defaultCondition, FilterPanel, GroupPanel, PropertiesPanel, SortPanel, ToolButton, toolIcons, type UpdateView } from "./controls";
import { downloadCsv, importCsv, toCsv } from "./csv";
import { plain } from "./editors";
import { newPropertyOp, newRowOp, propertyMeta, shownColumns, uniqueName, useRelatedDatabases, useValues, viewMeta } from "./meta";
import { Picker } from "./pickers";
import { RowPeek } from "./RowPeek";
import { TableView } from "./TableView";
import { TimelineView } from "./TimelineView";
import { NewRowButton } from "./templates";

/** What every kind of view receives: the rows to show, already filtered and sorted, and how to act on them. */
export interface ViewProps {
  database: Page;
  view: View;
  db: LoadedDatabase;
  rows: Page[];
  columns: (ViewPropertySetting & { property: Property })[];
  values: ValueContext;
  canEdit: boolean;
  /** Whether the properties and views may change: not while the database is locked, though its rows may. */
  canShape: boolean;
  /** Shown inside a page rather than as a page of its own. */
  embedded: boolean;
  update: UpdateView;
  openRow(id: ID): void;
  addRow(props?: Record<ID, PropValue>): void;
  /** A row created a moment ago, waiting to be named where it appeared. */
  fresh: ID | null;
  onFreshHandled(): void;
  onFilter(property: Property): void;
}

/**
 * What a view needs before it can show anything: a board or a chart its groups, a calendar or a
 * timeline its date.
 * When the database has no suitable property yet, one is created along with the view.
 */
function layoutFor(type: ViewType, databaseId: ID, properties: Property[], current: ViewConfig = {}): { config: ViewConfig; ops: Op[] } {
  if (type === "board" && !properties.some((property) => property.id === current.groupBy)) {
    const found = properties.find((property) => property.type === "status") ?? properties.find((property) => property.type === "select");
    if (found) return { config: { groupBy: found.id }, ops: [] };
    const created = newPropertyOp(databaseId, properties, "status");
    return { config: { groupBy: created.id }, ops: [created] };
  }
  if (type === "chart" && !properties.some((property) => property.id === current.groupBy && canGroupBy(property))) {
    const found = properties.find((property) => property.type === "status") ?? properties.find((property) => property.type === "select") ?? properties.find(canGroupBy);
    if (found) return { config: { groupBy: found.id }, ops: [] };
    const created = newPropertyOp(databaseId, properties, "status");
    return { config: { groupBy: created.id }, ops: [created] };
  }
  if ((type === "calendar" || type === "timeline") && !properties.some((property) => property.id === current.dateBy)) {
    const found = properties.find((property) => property.type === "date");
    if (found) return { config: { dateBy: found.id }, ops: [] };
    const created = newPropertyOp(databaseId, properties, "date");
    return { config: { dateBy: created.id }, ops: [created] };
  }
  // A form asks only what it lists: it starts with what can be asked now, and a property added later stays out of it until chosen.
  if (type === "form" && !current.properties) {
    const askable = [...properties].sort(byPosition).filter((property) => (FORM_QUESTION_TYPES as readonly string[]).includes(property.type));
    return { config: { properties: askable.map((property) => ({ id: property.id, visible: true })) }, ops: [] };
  }
  return { config: {}, ops: [] };
}

/** Values a new row needs to stay visible in a filtered view, when the filter says so plainly. */
function filterDefaults(filter: FilterGroup | null | undefined, properties: Record<ID, Property>): Record<ID, PropValue> {
  const props: Record<ID, PropValue> = {};
  if (!filter || (filter.combinator === "or" && filter.conditions.length > 1)) return props;
  for (const node of filter.conditions) {
    if (isFilterGroup(node)) continue;
    const property = properties[node.propertyId];
    const value = node.value;
    if (!property || isDerived(property) || property.type === "title") continue;
    if (property.type === "checkbox" && node.operator === "eq" && typeof value === "boolean") props[property.id] = value;
    else if (node.operator === "contains" && isIdList(value) && value.length > 0) {
      if (property.type === "select" || property.type === "status") props[property.id] = value[0]!;
      else if (property.type === "multi_select" || property.type === "person" || property.type === "relation") props[property.id] = [value[0]!];
    }
  }
  return props;
}

/**
 * A database: its views as tabs, the tools of the selected view, and the view itself.
 * With a `linkId`, the views are those of one linked block: the same rows, shown its own way.
 */
export function DatabaseView({ database, embedded = false, linkId = null }: { database: Page; embedded?: boolean; linkId?: ID | null }) {
  const db = useDatabase(database.id);
  // Rows of a large database still arriving: the view shows those that are here, and says so.
  const progress = useStore((state) => state.databaseProgress[database.id]);
  const complete = useRelatedDatabases(database.id);
  const values = useValues(database.id);
  const canEdit = useCanEdit(database);
  const canShape = canEdit && !isLocked(database);
  const navigate = useNavigate();
  const views = useMemo(() => {
    const own = viewsOfLink(db.views, linkId);
    // A linked block whose views are gone shows those of the database rather than nothing.
    return own.length > 0 || linkId === null ? own : viewsOfLink(db.views, null);
  }, [db.views, linkId]);
  const [storedViewId, setStoredViewId] = useLocalStorage<string | null>(`view.${linkId ?? database.id}`, null);
  const view = views.find((item) => item.id === storedViewId) ?? views[0];
  const [search, setSearch] = useState<string | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [fresh, setFresh] = useState<ID | null>(null);
  const [peek, setPeek] = useState<ID | null>(null);
  const [automating, setAutomating] = useState(false);
  const closePeek = useCallback(() => setPeek(null), []);
  const fileInput = useRef<HTMLInputElement>(null);

  const columns = useMemo(() => (view ? shownColumns(view, db.properties) : []), [view, db.properties]);
  const queried = useMemo(() => (view ? queryView(db.rows, view, db.propertiesById, values) : []), [db.rows, db.propertiesById, view, values]);
  // Searching reads every value of every row: typing stays fluid while a large database catches up.
  const needle = useDeferredValue(plain(search ?? ""));
  const rows = useMemo(() => {
    if (!needle) return queried;
    const searched = columns.filter((column) => column.visible).map((column) => column.property);
    return queried.filter((row) => searched.some((property) => plain(valueText(row, property, values)).includes(needle)));
  }, [queried, needle, columns, values]);
  const onFreshHandled = useCallback(() => setFresh(null), []);

  if (db.status === "missing") return <p className="py-8 text-muted">{t("Cette base de données est introuvable, ou vous n'y avez pas accès.")}</p>;
  // A database created a moment ago already has its first view here: no need to wait for the server.
  if (!view) {
    return (
      <div className="flex h-32 items-center justify-center">
        <Spinner />
      </div>
    );
  }

  // Only the keys that change are sent: the server merges them, so a resize does not undo someone's sort.
  const update: UpdateView = (config) => mutate([{ type: "view.update", id: view.id, patch: { config } }]);

  const addView = (type: ViewType) => {
    const id = newId();
    const layout = layoutFor(type, database.id, db.properties);
    const created = mutate([
      ...layout.ops,
      {
        type: "view.create",
        id,
        databaseId: database.id,
        ...(linkId ? { linkId } : {}),
        name: uniqueName(viewMeta[type].label, views.map((item) => item.name)),
        viewType: type,
        position: positionBetween(views.at(-1)?.position, null),
        ...(Object.keys(layout.config).length ? { config: layout.config } : {}),
      },
    ]);
    if (created) setStoredViewId(id);
  };

  const addRow = (props: Record<ID, PropValue> = {}) => {
    // After the templates as well: they share the positions of the rows.
    const op = newRowOp(database.id, [...db.rows, ...db.templates], { ...filterDefaults(view.config.filter, db.propertiesById), ...props });
    if (mutate([op])) setFresh(op.id);
  };

  const onFilter = (property: Property) => {
    const condition = defaultCondition(property);
    if (!condition) return;
    const filter = view.config.filter ?? { combinator: "and" as const, conditions: [] };
    update({ filter: { ...filter, conditions: [...filter.conditions, condition] } });
    setFilterOpen(true);
  };

  const props: ViewProps = {
    database,
    view,
    db,
    rows,
    columns,
    values,
    canEdit,
    canShape,
    embedded,
    update,
    // Beside the database when there is room for both, as a page of its own on a narrow screen.
    openRow: (id) => (window.matchMedia("(min-width: 900px)").matches ? setPeek(id) : void navigate({ to: "/p/$pageId", params: { pageId: id } })),
    addRow,
    fresh,
    onFreshHandled,
    onFilter,
  };
  const filters = countConditions(view.config.filter);
  const sorts = (view.config.sorts ?? []).filter((sort) => db.propertiesById[sort.propertyId]).length;
  const groupable = db.properties.filter(canGroupBy);
  const dates = db.properties.filter((property) => property.type === "date" || property.type === "created_time" || property.type === "last_edited_time");

  return (
    <div className={embedded ? undefined : "pb-24"}>
      <div className="flex min-h-9 flex-wrap items-center gap-x-1 border-b border-line">
        <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto" role="tablist" aria-label={t("Vues")}>
          {views.map((item) => (
            <ViewTab key={item.id} view={item} properties={db.properties} last={views.length <= 1} active={item.id === view.id} canEdit={canShape} onSelect={() => setStoredViewId(item.id)} />
          ))}
          {canShape && (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <IconButton label={t("Ajouter une vue")} className="ml-1">
                  <Plus className="size-4" />
                </IconButton>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content align="start" sideOffset={4} className={cx(panel, "w-56 p-1")}>
                  <div className={menuLabel}>{t("Nouvelle vue")}</div>
                  {(Object.keys(viewMeta) as ViewType[]).map((type) => {
                    const Icon = viewMeta[type].icon;
                    return (
                      <DropdownMenu.Item key={type} className={menuItem} onSelect={() => addView(type)}>
                        <Icon className="size-4 text-muted" strokeWidth={1.75} /> {viewMeta[type].label}
                      </DropdownMenu.Item>
                    );
                  })}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          )}
        </div>

        {/* On a phone the tools of a board or a calendar are wider than the screen: they wrap rather than run off it. */}
        <div className="ml-auto flex min-h-9 max-w-full flex-wrap items-center justify-end gap-0.5">
          {progress && (
            <span role="status" className="flex items-center gap-1.5 px-1.5 text-xs text-faint">
              <Spinner className="size-3 border" />
              {t("{loaded} lignes sur {total}", { loaded: formatCount(progress.loaded), total: formatCount(progress.total) })}
            </span>
          )}
          {search === null ? (
            <IconButton label={t("Rechercher dans la vue")} className="size-7" onClick={() => setSearch("")}>
              <Search className="size-4" />
            </IconButton>
          ) : (
            <div className="relative">
              <TextInput
                autoFocus
                value={search}
                placeholder={t("Rechercher…")}
                aria-label={t("Rechercher dans la vue")}
                className="h-7 w-40 pl-2 pr-6"
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => event.key === "Escape" && setSearch(null)}
                onBlur={() => search === "" && setSearch(null)}
              />
              <IconButton label={t("Fermer la recherche")} className="absolute right-0.5 top-0.5" onClick={() => setSearch(null)}>
                <X className="size-3.5" />
              </IconButton>
            </div>
          )}
          {canShape && (view.type === "board" || view.type === "chart") && (
            <Picker
              label={view.type === "chart" ? t("Répartir le graphique par") : t("Colonnes du tableau")}
              className="max-w-40 border-transparent bg-transparent text-muted"
              value={view.config.groupBy}
              placeholder={t("Grouper par…")}
              choices={groupable.map((property) => ({ value: property.id, label: property.name, icon: propertyMeta[property.type].icon }))}
              onChange={(groupBy) => update({ groupBy, hiddenGroups: [] })}
            />
          )}
          {canShape && (view.type === "calendar" || view.type === "timeline") && (
            <Picker
              label={view.type === "timeline" ? t("Date de la chronologie") : t("Date du calendrier")}
              className="max-w-40 border-transparent bg-transparent text-muted"
              value={view.config.dateBy}
              placeholder={t("Date…")}
              choices={dates.map((property) => ({ value: property.id, label: property.name, icon: propertyMeta[property.type].icon }))}
              onChange={(dateBy) => update({ dateBy })}
            />
          )}
          {canShape && view.type === "table" && (
            <ToolButton icon={toolIcons.group} label={t("Grouper")} active={groupable.some((property) => property.id === view.config.groupBy)} width={300}>
              <GroupPanel view={view} properties={groupable} rows={rows} values={values} update={update} />
            </ToolButton>
          )}
          {canShape && view.type !== "form" && (
            <>
              <ToolButton icon={toolIcons.filter} label={t("Filtrer")} active={filters > 0} count={filters} open={filterOpen} onOpenChange={setFilterOpen} width={600}>
                <FilterPanel view={view} properties={db.properties} values={values} update={update} />
              </ToolButton>
              <ToolButton icon={toolIcons.sort} label={t("Trier")} active={sorts > 0} count={sorts} width={400}>
                <SortPanel view={view} properties={db.properties} update={update} />
              </ToolButton>
            </>
          )}
          {canShape && view.type !== "chart" && view.type !== "timeline" && (
            <ToolButton icon={toolIcons.properties} label={view.type === "form" ? t("Questions") : t("Propriétés")} width={300}>
              <PropertiesPanel columns={columns} update={update} heading={PROPERTIES_HEADINGS[view.type]} />
            </ToolButton>
          )}
          {canShape && database.automations?.some((automation) => !automation.paused) && (
            <IconButton label={t("Automatisations")} className="size-7 text-accent" onClick={() => setAutomating(true)}>
              <Zap className="size-4" />
            </IconButton>
          )}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <IconButton label={t("Autres actions")} className="size-7">
                <MoreHorizontal className="size-4" />
              </IconButton>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content align="end" sideOffset={4} className={cx(panel, "w-60 p-1")}>
                <DropdownMenu.Item
                  className={menuItem}
                  // A file holding part of the rows, or values computed from part of a related database, would pass for the whole.
                  disabled={!complete}
                  onSelect={() =>
                    downloadCsv(
                      database.title || t("Base"),
                      toCsv(rows, columns.filter((column) => column.visible && column.property.type !== "button").map((column) => column.property), values),
                    )
                  }
                >
                  <Download className="size-4 text-muted" /> {t("Exporter la vue en CSV")}
                </DropdownMenu.Item>
                {canEdit && (
                  <DropdownMenu.Item className={menuItem} onSelect={() => fileInput.current?.click()}>
                    <Upload className="size-4 text-muted" /> {t("Importer un fichier CSV")}
                  </DropdownMenu.Item>
                )}
                {canShape && (
                  <>
                    <DropdownMenu.Separator className="my-1 h-px bg-line" />
                    <RoleToggle databaseId={database.id} properties={db.properties} role="parent" />
                    <RoleToggle databaseId={database.id} properties={db.properties} role="blocked_by" />
                    <DropdownMenu.Separator className="my-1 h-px bg-line" />
                    <DropdownMenu.Item className={menuItem} onSelect={() => setAutomating(true)}>
                      <Zap className="size-4 text-muted" />
                      <span className="flex-1">{t("Automatisations")}</span>
                      {database.automations && <span className="text-xs text-faint">{database.automations.length}</span>}
                    </DropdownMenu.Item>
                  </>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <input
            ref={fileInput}
            type="file"
            accept=".csv,text/csv,text/plain"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              if (file.size > 20 * 1024 * 1024) return notify(t("Ce fichier est trop volumineux pour être importé d'un coup."));
              void file.text().then((text) => importCsv(text, database.id, db.properties, [...db.rows, ...db.templates]));
            }}
          />
          {canEdit && (
            <NewRowButton
              database={database}
              view={view}
              rows={db.rows}
              templates={db.templates}
              defaults={filterDefaults(view.config.filter, db.propertiesById)}
              addBlank={() => addRow()}
              openRow={props.openRow}
              setDefault={(defaultTemplate) => update({ defaultTemplate })}
            />
          )}
        </div>
      </div>

      <Layout key={view.id} {...props} />
      {peek && <RowPeek key={peek} rowId={peek} onClose={closePeek} />}
      {automating && <AutomationsDialog database={database} properties={db.properties} onClose={() => setAutomating(false)} />}
    </div>
  );
}

const ROLES: Record<RelationRole, { label: string; icon: ReactNode; forward: string; mirror: string }> = {
  parent: { label: t("Sous-éléments"), icon: <ListTree className="size-4 text-muted" />, forward: t("Élément parent"), mirror: t("Sous-éléments") },
  blocked_by: { label: t("Dépendances"), icon: <Workflow className="size-4 text-muted" />, forward: t("Bloqué par"), mirror: t("Bloque") },
};

/**
 * Turns sub-items or dependencies on or off for a database: a relation of the database to itself
 * and its other side, which the table nests and the timeline links. Off, both go, with their values.
 */
function RoleToggle({ databaseId, properties, role }: { databaseId: ID; properties: Property[]; role: RelationRole }) {
  const found = roleProperty(properties, role);
  const meta = ROLES[role];
  return (
    <DropdownMenu.CheckboxItem
      className={menuItem}
      checked={found !== undefined}
      onSelect={(event) => event.preventDefault()}
      onCheckedChange={(on) => {
        if (on) mutate(relationRoleOps(databaseId, properties, role, { forward: uniqueName(meta.forward, properties.map((item) => item.name)), mirror: uniqueName(meta.mirror, properties.map((item) => item.name)) }));
        else if (found) mutate([{ type: "property.delete", id: found.id }, ...(found.config.pairedId ? [{ type: "property.delete" as const, id: found.config.pairedId }] : [])]);
      }}
    >
      {meta.icon}
      <span className="flex-1">{meta.label}</span>
      <DropdownMenu.ItemIndicator>
        <Check className="size-3.5 text-muted" />
      </DropdownMenu.ItemIndicator>
    </DropdownMenu.CheckboxItem>
  );
}

/** What the properties panel of each kind of view chooses. */
const PROPERTIES_HEADINGS: Record<ViewType, string> = {
  table: t("Colonnes de cette vue"),
  board: t("Propriétés affichées sur les cartes"),
  calendar: t("Propriétés affichées sur les cartes"),
  gallery: t("Propriétés affichées sur les cartes"),
  list: t("Propriétés affichées sur chaque ligne"),
  timeline: "",
  chart: "",
  form: t("Questions du formulaire"),
};

const LAYOUTS: Record<ViewType, (props: ViewProps) => ReactNode> = {
  table: TableView,
  board: BoardView,
  calendar: CalendarView,
  gallery: GalleryView,
  list: ListView,
  timeline: TimelineView,
  chart: ChartView,
  form: FormView,
};

/** The view itself, by its type. */
function Layout(props: ViewProps) {
  const Shown = LAYOUTS[props.view.type] ?? TableView;
  return <Shown {...props} />;
}

function ViewTab({ view, properties, last, active, canEdit, onSelect }: { view: View; properties: Property[]; last: boolean; active: boolean; canEdit: boolean; onSelect(): void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(view.name);
  const Icon = viewMeta[view.type].icon;
  const rename = () => {
    const next = name.trim();
    if (next && next !== view.name) mutate([{ type: "view.update", id: view.id, patch: { name: next } }]);
    else setName(view.name);
  };
  const changeType = (type: ViewType) => {
    if (type === view.type) return;
    const layout = layoutFor(type, view.databaseId, properties, view.config);
    mutate([...layout.ops, { type: "view.update", id: view.id, patch: { viewType: type, ...(Object.keys(layout.config).length ? { config: layout.config } : {}) } }]);
  };
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setName(view.name);
        else rename();
      }}
    >
      <Popover.Anchor asChild>
        <button
          type="button"
          role="tab"
          aria-selected={active}
          className={cx(
            "relative flex h-9 flex-none items-center gap-1.5 px-2 text-sm",
            active ? "font-medium text-ink after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:bg-ink" : "text-muted hover:text-ink",
          )}
          // Clicking the tab that is already selected opens its settings.
          onClick={() => (active && canEdit ? setOpen(true) : onSelect())}
        >
          <Icon className="size-4" strokeWidth={1.75} />
          {view.name}
        </button>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className={cx(panel, "w-60 p-1")}>
          <div className="p-1">
            <TextInput
              autoFocus
              value={name}
              aria-label={t("Nom de la vue")}
              onFocus={(event) => event.target.select()}
              className="h-8"
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") setOpen(false), rename();
              }}
            />
          </div>
          <div className={menuLabel}>{t("Affichage")}</div>
          {(Object.keys(viewMeta) as ViewType[]).map((type) => {
            const TypeIcon = viewMeta[type].icon;
            return (
              <button key={type} type="button" className={menuItem} onClick={() => changeType(type)}>
                <TypeIcon className="size-4 text-muted" strokeWidth={1.75} />
                <span className="flex-1">{viewMeta[type].label}</span>
                {type === view.type && <span className="text-xs text-faint">{t("actuel")}</span>}
              </button>
            );
          })}
          <div className="my-1 h-px bg-line" />
          <button
            type="button"
            className={menuItem}
            disabled={last}
            data-disabled={last ? "" : undefined}
            onClick={() => {
              setOpen(false);
              mutate([{ type: "view.delete", id: view.id }]);
            }}
          >
            <Trash2 className="size-4 text-muted" /> {t("Supprimer la vue")}
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
