import {
  byPosition,
  isDerived,
  isMirror,
  newId,
  OPTION_COLORS,
  optionsOf,
  positionBetween,
  propertiesOf,
  ROLLUP_FUNCTIONS,
  type ButtonAction,
  type NumberFormat,
  type Op,
  type Page,
  type PropertyConfig,
  type PropValue,
  type Property,
  type PropertyType,
  type SortDirection,
} from "@app/shared";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Database, EyeOff, ListFilter, Plus, Sigma, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { useProperties } from "../lib/hooks";
import { mutate, useStore } from "../lib/store";
import { cx, IconButton, menuItem, menuLabel, TextInput } from "../ui";
import { OptionEditor, plain, Tag } from "./editors";
import { FormulaDialog } from "./FormulaDialog";
import { creatableTypes, editableNumber, propertyMeta, rollupLabels, startingConfig, uniqueName, withDecimalPoint } from "./meta";
import { Picker, SettingRow, Switch, type Choice } from "./pickers";

const numberFormats: Choice<NumberFormat>[] = [
  { value: "number", label: t("Nombre") },
  { value: "integer", label: t("Entier") },
  { value: "percent", label: t("Pourcentage") },
  { value: "euro", label: t("Euro") },
  { value: "dollar", label: t("Dollar") },
];

function useDatabases(): Page[] {
  const pages = useStore((state) => state.records.pages);
  return Object.values(pages)
    .filter((page) => page.kind === "database" && !page.deletedAt)
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** The list of property types. A relation also needs the database it points to, asked right after. */
export function TypeList({ current, onPick }: { current?: PropertyType; onPick(type: PropertyType, config?: PropertyConfig): void }) {
  const [choosingDatabase, setChoosingDatabase] = useState(false);
  const [query, setQuery] = useState("");
  const databases = useDatabases();

  if (choosingDatabase) {
    const matches = databases.filter((database) => plain(database.title).includes(plain(query)));
    return (
      <div>
        <div className="flex items-center gap-1 p-1">
          <IconButton label={t("Retour")} onClick={() => setChoosingDatabase(false)}>
            <ChevronLeft className="size-4" />
          </IconButton>
          <TextInput autoFocus value={query} placeholder={t("Lier à quelle base ?")} aria-label={t("Rechercher une base")} className="h-7" onChange={(event) => setQuery(event.target.value)} />
        </div>
        <div className="max-h-64 overflow-y-auto">
          {matches.length === 0 && <div className="px-2 py-1.5 text-sm text-faint">{t("Aucune base ne correspond.")}</div>}
          {matches.map((database) => (
            <button key={database.id} type="button" className={menuItem} onClick={() => onPick("relation", { databaseId: database.id })}>
              {database.icon ? <span className="w-4 text-center">{database.icon}</span> : <Database className="size-4 text-muted" strokeWidth={1.75} />}
              <span className={cx("min-w-0 flex-1 truncate", !database.title && "text-faint")}>{database.title || t("Sans titre")}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    // The popover that holds the list says how much room there is below its button.
    <div className="max-h-[min(calc(var(--radix-popover-content-available-height,70vh)-8px),520px)] overflow-y-auto">
      <div className={menuLabel}>{t("Type de propriété")}</div>
      {creatableTypes.map((type) => {
        const meta = propertyMeta[type];
        return (
          <button key={type} type="button" title={meta.hint} className={menuItem} onClick={() => (type === "relation" ? setChoosingDatabase(true) : onPick(type))}>
            <meta.icon className="size-4 flex-none text-muted" strokeWidth={1.75} />
            <span className="flex-1">{meta.label}</span>
            {type === current && <span className="text-xs text-faint">{t("actuel")}</span>}
            {type === "relation" && <ChevronRight className="size-3.5 text-faint" />}
          </button>
        );
      })}
    </div>
  );
}

export interface ViewActions {
  sort: SortDirection | null;
  onSort(direction: SortDirection | null): void;
  onFilter(): void;
  onHide(): void;
}

/** Everything about one property: its name, its type, the settings of that type, and what the view does with it. */
export function PropertyMenu({ property, properties, view, onClose }: { property: Property; properties: Property[]; view?: ViewActions; onClose(): void }) {
  const pairedId = property.type === "relation" ? property.config.pairedId : undefined;
  const paired = useStore((state) => (pairedId ? state.records.properties[pairedId] : undefined));
  const targetId = property.type === "relation" ? property.config.databaseId : undefined;
  const target = useStore((state) => (targetId ? state.records.pages[targetId] : undefined));
  const forwardId = isMirror(property) ? property.config.reverseOf : undefined;
  const forward = useStore((state) => (forwardId ? state.records.properties[forwardId] : undefined));
  const [name, setName] = useState(property.name);
  const [section, setSection] = useState<"main" | "type" | "options" | "actions">("main");
  const [optionId, setOptionId] = useState<string | null>(null);
  const [formulaOpen, setFormulaOpen] = useState(false);
  const isTitle = property.type === "title";
  const latestName = useRef(name);
  latestName.current = name;

  const rename = () => {
    const next = latestName.current.trim();
    if (next && next !== property.name) mutate([{ type: "property.update", id: property.id, patch: { name: next } }]);
  };
  // Closing the menu by clicking elsewhere keeps the typed name.
  useEffect(() => rename, []); // eslint-disable-line react-hooks/exhaustive-deps

  const configure = (config: PropertyConfig) => mutate([{ type: "property.update", id: property.id, patch: { config } }]);

  const changeType = (type: PropertyType, config?: PropertyConfig) => {
    if (type !== property.type || config?.databaseId !== property.config.databaseId) {
      const starting = type === "status" && optionsOf(property.config).length > 0 ? undefined : startingConfig(type);
      const firstRelation = type === "rollup" ? properties.find((item) => item.type === "relation") : undefined;
      const merged = { ...starting, ...(firstRelation ? { relationId: firstRelation.id } : {}), ...config };
      const ops: Op[] = [{ type: "property.update", id: property.id, patch: { propertyType: type, ...(Object.keys(merged).length ? { config: merged } : {}) } }];
      // The other side of a relation has nothing left to mirror.
      if (paired) ops.push({ type: "property.delete", id: paired.id });
      mutate(ops);
    }
    setSection("main");
  };

  const remove = () => {
    latestName.current = property.name;
    mutate([{ type: "property.delete", id: property.id }, ...(paired ? [{ type: "property.delete" as const, id: paired.id }] : [])]);
    onClose();
  };

  if (section === "type") return <TypeList current={property.type} onPick={changeType} />;

  if (section === "options") {
    const option = optionsOf(property.config).find((item) => item.id === optionId);
    if (option) return <OptionEditor property={property} option={option} onBack={() => setOptionId(null)} />;
    return <OptionList property={property} onBack={() => setSection("main")} onEdit={setOptionId} />;
  }

  if (section === "actions") return <ButtonActions property={property} properties={properties} onBack={() => setSection("main")} />;

  const toggleMirror = (on: boolean) => {
    if (!target) return;
    if (!on) return void (paired && mutate([{ type: "property.delete", id: paired.id }]));
    const records = useStore.getState().records;
    const others = propertiesOf(records, target.id);
    const owner = records.pages[property.databaseId];
    const mirrorId = newId();
    mutate([
      {
        type: "property.create",
        id: mirrorId,
        databaseId: target.id,
        name: uniqueName(owner?.title || t("Relation"), others.map((item) => item.name)),
        propertyType: "relation",
        position: positionBetween(others.at(-1)?.position, null),
        config: { databaseId: property.databaseId, reverseOf: property.id },
      },
      { type: "property.update", id: property.id, patch: { config: { pairedId: mirrorId } } },
    ]);
  };

  return (
    <div>
      <div className="p-1">
        <TextInput
          autoFocus
          value={name}
          aria-label={t("Nom de la propriété")}
          onFocus={(event) => event.target.select()}
          className="h-8"
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            // Without this, the same key press lands on the button the focus returns to, and reopens the menu.
            event.preventDefault();
            onClose();
          }}
        />
      </div>
      {!isTitle && (
        <button type="button" className={menuItem} onClick={() => setSection("type")}>
          <span className="flex-1">{t("Type")}</span>
          <span className="text-muted">{propertyMeta[property.type].label}</span>
          <ChevronRight className="size-3.5 text-faint" />
        </button>
      )}

      {(property.type === "number" || property.type === "formula" || (property.type === "rollup" && property.config.aggregate !== "show" && property.config.aggregate !== "show_unique")) && (
        <SettingRow label={t("Format")}>
          <Picker label={t("Format du nombre")} className="w-36" value={property.config.numberFormat ?? "number"} choices={numberFormats} onChange={(numberFormat) => configure({ numberFormat })} />
        </SettingRow>
      )}

      {(property.type === "select" || property.type === "multi_select" || property.type === "status") && (
        <button type="button" className={menuItem} onClick={() => setSection("options")}>
          <span className="flex-1">{t("Options")}</span>
          <span className="text-muted">{optionsOf(property.config).length}</span>
          <ChevronRight className="size-3.5 text-faint" />
        </button>
      )}

      {property.type === "relation" && (
        <>
          <SettingRow label={t("Base liée")}>
            <span className={cx("truncate text-muted", !target?.title && "text-faint")}>{target ? target.title || t("Sans titre") : t("Introuvable")}</span>
          </SettingRow>
          {forward ? (
            <p className="px-2 pb-1 text-xs text-faint">{t("Reflet de « {name} » : les deux côtés montrent le même lien.", { name: forward.name })}</p>
          ) : (
            target &&
            target.id !== property.databaseId && (
              <SettingRow label={t("Afficher dans « {database} »", { database: target.title || t("Sans titre") })}>
                <Switch label={t("Afficher la relation dans l'autre base")} checked={Boolean(paired)} onChange={toggleMirror} />
              </SettingRow>
            )
          )}
        </>
      )}

      {property.type === "rollup" && <RollupSettings property={property} properties={properties} onChange={configure} />}

      {property.type === "formula" && (
        <button type="button" className={menuItem} onClick={() => (rename(), setFormulaOpen(true))}>
          <Sigma className="size-4 text-muted" />
          <span className="min-w-0 flex-1 truncate">{property.config.expression ? t("Modifier la formule") : t("Écrire la formule")}</span>
        </button>
      )}
      {formulaOpen && <FormulaDialog property={property} properties={properties} onClose={() => setFormulaOpen(false)} />}

      {property.type === "unique_id" && (
        <SettingRow label={t("Préfixe")}>
          <CommitInput label={t("Préfixe")} value={property.config.prefix ?? ""} placeholder={t("FAC")} maxLength={20} onCommit={(prefix) => configure({ prefix })} />
        </SettingRow>
      )}

      {property.type === "button" && (
        <>
          <SettingRow label={t("Libellé")}>
            <CommitInput label={t("Libellé du bouton")} value={property.config.label ?? ""} placeholder={property.name} maxLength={100} onCommit={(label) => configure({ label })} />
          </SettingRow>
          <button type="button" className={menuItem} onClick={() => setSection("actions")}>
            <span className="flex-1">{t("Actions")}</span>
            <span className="text-muted">{property.config.actions?.length ?? 0}</span>
            <ChevronRight className="size-3.5 text-faint" />
          </button>
        </>
      )}

      {view && (
        <>
          <div className="my-1 h-px bg-line" />
          {property.type !== "button" && (
            <>
              <button type="button" className={menuItem} onClick={() => (view.onSort(view.sort === "asc" ? null : "asc"), onClose())}>
                <ArrowUp className="size-4 text-muted" /> <span className="flex-1">{t("Tri croissant")}</span>
                {view.sort === "asc" && <span className="text-xs text-faint">{t("actif")}</span>}
              </button>
              <button type="button" className={menuItem} onClick={() => (view.onSort(view.sort === "desc" ? null : "desc"), onClose())}>
                <ArrowDown className="size-4 text-muted" /> <span className="flex-1">{t("Tri décroissant")}</span>
                {view.sort === "desc" && <span className="text-xs text-faint">{t("actif")}</span>}
              </button>
              <button type="button" className={menuItem} onClick={() => (view.onFilter(), onClose())}>
                <ListFilter className="size-4 text-muted" /> {t("Filtrer")}
              </button>
            </>
          )}
          {!isTitle && (
            <button type="button" className={menuItem} onClick={() => (view.onHide(), onClose())}>
              <EyeOff className="size-4 text-muted" /> {t("Masquer dans cette vue")}
            </button>
          )}
        </>
      )}
      {!isTitle && (
        <>
          <div className="my-1 h-px bg-line" />
          <button type="button" className={menuItem} onClick={remove}>
            <Trash2 className="size-4 text-muted" /> {t("Supprimer la propriété")}
          </button>
        </>
      )}
    </div>
  );
}

/** A small text field that saves when left or on Enter, not on every key. */
function CommitInput({ value, onCommit, label, placeholder, maxLength }: { value: string; onCommit(value: string): void; label: string; placeholder?: string; maxLength?: number }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => text.trim() !== value && onCommit(text.trim());
  return (
    <TextInput
      value={text}
      aria-label={label}
      placeholder={placeholder}
      maxLength={maxLength}
      className="h-7 w-36"
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
      }}
    />
  );
}

function OptionList({ property, onBack, onEdit }: { property: Property; onBack(): void; onEdit(id: string): void }) {
  const options = optionsOf(property.config);
  const [name, setName] = useState("");
  const add = () => {
    const text = name.trim();
    if (!text) return;
    mutate([
      {
        type: "option.create",
        propertyId: property.id,
        option: { id: newId(), name: text, color: OPTION_COLORS[(options.length + 1) % OPTION_COLORS.length]!, ...(property.type === "status" ? { group: "todo" as const } : {}) },
      },
    ]);
    setName("");
  };
  return (
    <div>
      <div className="flex items-center gap-1 p-1">
        <IconButton label={t("Retour")} onClick={onBack}>
          <ChevronLeft className="size-4" />
        </IconButton>
        <TextInput
          autoFocus
          value={name}
          placeholder={t("Nouvelle option")}
          aria-label={t("Nouvelle option")}
          className="h-7"
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") add();
          }}
        />
        <IconButton label={t("Ajouter l'option")} onClick={add}>
          <Plus className="size-4" />
        </IconButton>
      </div>
      <div className="max-h-72 overflow-y-auto">
        {options.length === 0 && <div className="px-2 py-1.5 text-sm text-faint">{t("Aucune option pour l'instant.")}</div>}
        {options.map((option) => (
          <button key={option.id} type="button" className={menuItem} onClick={() => onEdit(option.id)}>
            <span className="min-w-0 flex-1">
              <Tag option={option} dot={property.type === "status"} />
            </span>
            <ChevronRight className="size-3.5 text-faint" />
          </button>
        ))}
      </div>
    </div>
  );
}

function RollupSettings({ property, properties, onChange }: { property: Property; properties: Property[]; onChange(config: PropertyConfig): void }) {
  const relations = properties.filter((item) => item.type === "relation");
  const relation = relations.find((item) => item.id === property.config.relationId);
  const targets = useProperties(relation?.config.databaseId).filter((item) => item.type !== "button");
  if (relations.length === 0) return <p className="px-2 py-1.5 text-xs text-muted">{t("Ajoutez d'abord une relation vers une autre base : l'agrégation calcule à partir des lignes liées.")}</p>;
  return (
    <>
      <SettingRow label={t("Relation")}>
        <Picker
          label={t("Relation à suivre")}
          className="w-36"
          value={relation?.id}
          choices={relations.map((item) => ({ value: item.id, label: item.name, icon: propertyMeta.relation.icon }))}
          onChange={(relationId) => onChange({ relationId })}
        />
      </SettingRow>
      <SettingRow label={t("Propriété")}>
        <Picker
          label={t("Propriété à lire")}
          className="w-36"
          disabled={!relation}
          value={(targets.find((item) => item.id === property.config.targetId) ?? targets.find((item) => item.type === "title"))?.id}
          choices={targets.map((item) => ({ value: item.id, label: item.name, icon: propertyMeta[item.type].icon }))}
          onChange={(targetId) => onChange({ targetId })}
        />
      </SettingRow>
      <SettingRow label={t("Calcul")}>
        <Picker label={t("Calcul")} className="w-36" value={property.config.aggregate ?? "show"} choices={ROLLUP_FUNCTIONS.map((fn) => ({ value: fn, label: rollupLabels[fn] }))} onChange={(aggregate) => onChange({ aggregate })} />
      </SettingRow>
    </>
  );
}

const actionTypes = new Set<PropertyType>(["checkbox", "select", "status", "date", "person", "text", "number", "url", "email", "phone"]);

function ButtonActions({ property, properties, onBack }: { property: Property; properties: Property[]; onBack(): void }) {
  const actions = property.config.actions ?? [];
  const targets = [...properties].sort(byPosition).filter((item) => actionTypes.has(item.type) && !isDerived(item));
  const save = (next: ButtonAction[]) => mutate([{ type: "property.update", id: property.id, patch: { config: { actions: next } } }]);
  const set = (index: number, action: ButtonAction) => save(actions.map((item, position) => (position === index ? action : item)));
  const initial = (target: Property): PropValue =>
    target.type === "checkbox" ? true : target.type === "date" ? "@today" : target.type === "person" ? "@me" : target.type === "select" || target.type === "status" ? (optionsOf(target.config).at(-1)?.id ?? null) : null;

  return (
    <div>
      <div className="flex h-9 items-center gap-1 px-1">
        <IconButton label={t("Retour")} onClick={onBack}>
          <ChevronLeft className="size-4" />
        </IconButton>
        <span className="text-sm font-medium">{t("Quand on clique sur le bouton")}</span>
      </div>
      <div className="space-y-1.5 px-2 pb-1">
        {actions.length === 0 && <p className="text-xs text-muted">{t("Un bouton modifie la ligne en un clic : cocher une case, passer un statut à « Terminé », noter la date du jour…")}</p>}
        {actions.map((action, index) => {
          const target = properties.find((item) => item.id === action.propertyId);
          return (
            <div key={index} className="flex items-center gap-1">
              <Picker
                label={t("Propriété à modifier")}
                className="w-28 flex-none"
                value={action.propertyId}
                choices={targets.map((item) => ({ value: item.id, label: item.name, icon: propertyMeta[item.type].icon }))}
                onChange={(propertyId) => set(index, { propertyId, value: initial(properties.find((item) => item.id === propertyId)!) })}
              />
              <div className="min-w-0 flex-1">{target && <ActionValue target={target} value={action.value} onChange={(value) => set(index, { propertyId: action.propertyId, value })} />}</div>
              <IconButton label={t("Retirer l'action")} onClick={() => save(actions.filter((_, position) => position !== index))}>
                <X className="size-3.5" />
              </IconButton>
            </div>
          );
        })}
      </div>
      <button type="button" className={menuItem} disabled={targets.length === 0 || actions.length >= 20} onClick={() => save([...actions, { propertyId: targets[0]!.id, value: initial(targets[0]!) }])}>
        <Plus className="size-4 text-muted" /> {t("Ajouter une action")}
      </button>
    </div>
  );
}

/** The value an action writes into a property. `me` names what `@me` stands for where the action runs. */
export function ActionValue({ target, value, onChange, me = t("M'ajouter") }: { target: Property; value: PropValue; onChange(value: PropValue): void; me?: string }) {
  const wide = "w-full";
  switch (target.type) {
    case "checkbox":
      return <Picker label={t("Valeur")} className={wide} value={value === true ? "yes" : "no"} choices={[{ value: "yes", label: t("Cocher") }, { value: "no", label: t("Décocher") }]} onChange={(next) => onChange(next === "yes")} />;
    case "date":
      return <Picker label={t("Valeur")} className={wide} value={value === null ? "clear" : "today"} choices={[{ value: "today", label: t("Date du jour") }, { value: "clear", label: t("Vider") }]} onChange={(next) => onChange(next === "today" ? "@today" : null)} />;
    case "person":
      return <Picker label={t("Valeur")} className={wide} value={value === null ? "clear" : "me"} choices={[{ value: "me", label: me }, { value: "clear", label: t("Vider") }]} onChange={(next) => onChange(next === "me" ? "@me" : null)} />;
    case "select":
    case "status":
      return (
        <Picker
          label={t("Valeur")}
          className={wide}
          value={typeof value === "string" ? value : null}
          choices={optionsOf(target.config).map((option) => ({ value: option.id, label: option.name, mark: <span className="size-3 flex-none rounded-sm" style={{ background: `var(--tag-${option.color})` }} /> }))}
          onChange={onChange}
        />
      );
    case "number":
      return <ActionText value={typeof value === "number" ? editableNumber(value) : ""} onCommit={(text) => onChange(text === "" || Number.isNaN(Number(withDecimalPoint(text))) ? null : Number(withDecimalPoint(text)))} />;
    default:
      return <ActionText value={typeof value === "string" ? value : ""} onCommit={(text) => onChange(text === "" ? null : text)} />;
  }
}

function ActionText({ value, onCommit }: { value: string; onCommit(text: string): void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return <TextInput value={text} aria-label={t("Valeur")} placeholder={t("Valeur")} className="h-7" onChange={(event) => setText(event.target.value)} onBlur={() => text.trim() !== value && onCommit(text.trim())} />;
}
