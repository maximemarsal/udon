import {
  AUTOMATION_PEOPLE_TYPES,
  AUTOMATION_SET_TYPES,
  AUTOMATION_TARGET_TYPES,
  byPosition,
  isDerived,
  MAX_AUTOMATION_ACTIONS,
  MAX_AUTOMATION_MESSAGE,
  MAX_AUTOMATION_NAME,
  MAX_AUTOMATIONS,
  newId,
  optionsOf,
  type Automation,
  type AutomationAction,
  type AutomationTrigger,
  type ID,
  type Page,
  type Property,
  type PropValue,
} from "@app/shared";
import { Bell, Check, ChevronDown, PencilLine, Plus, Trash2, Users, X, Zap } from "lucide-react";
import { Dialog, DropdownMenu } from "radix-ui";
import { useState } from "react";
import { personName, t } from "../i18n";
import { localTimeZone } from "../lib/reminders";
import { mutate, useStore } from "../lib/store";
import { Avatar, Button, cx, IconButton, menuItem, menuLabel, panel, TextInput } from "../ui";
import { propertyMeta } from "./meta";
import { Picker, Switch } from "./pickers";
import { ActionValue } from "./PropertyMenu";

const ANY = "__any";

/** What a "set" action writes by default: what a button would. */
function initialValue(target: Property): PropValue {
  if (target.type === "checkbox") return true;
  if (target.type === "date") return "@today";
  if (target.type === "person") return "@me";
  if (target.type === "select" || target.type === "status") return optionsOf(target.config).at(-1)?.id ?? null;
  return null;
}

/** The value a trigger awaits, in words. */
function awaited(property: Property, to: PropValue | undefined): string | null {
  if (to === undefined) return null;
  if (property.type === "checkbox") return to === true ? t("cochée") : t("décochée");
  return optionsOf(property.config).find((option) => option.id === to)?.name ?? t("une valeur supprimée");
}

/** One line saying when an automation acts. */
export function describeTrigger(trigger: AutomationTrigger, properties: Record<ID, Property>): string {
  if (trigger.type === "row_added") return t("Quand une ligne est ajoutée");
  const property = properties[trigger.propertyId];
  if (!property) return t("Quand une propriété supprimée change");
  const value = awaited(property, trigger.to);
  return value === null ? t("Quand « {name} » change", { name: property.name }) : t("Quand « {name} » passe à « {value} »", { name: property.name, value });
}

/** One line saying what an automation does. */
function describeActions(actions: AutomationAction[], properties: Record<ID, Property>): string {
  return actions
    .map((action) =>
      action.type === "set" ? t("modifier « {name} »", { name: properties[action.propertyId]?.name ?? t("propriété supprimée") }) : t("envoyer une notification"),
    )
    .join(", ");
}

/**
 * The automations of a database: what it does by itself when a row arrives or a value changes.
 * They run on the server, in the name of whoever made the change, and start no other automation.
 */
export function AutomationsDialog({ database, properties, onClose }: { database: Page; properties: Property[]; onClose(): void }) {
  const automations = database.automations ?? [];
  const [draft, setDraft] = useState<Automation | null>(null);
  const byId = Object.fromEntries(properties.map((property) => [property.id, property]));
  const save = (next: Automation[]) => mutate([{ type: "page.update", id: database.id, patch: { automations: next.length > 0 ? next : null } }]);

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade-in fixed inset-0 z-50 bg-black/30" />
        <Dialog.Content
          aria-describedby={undefined}
          className="pop fixed left-1/2 top-[12vh] z-50 flex max-h-[76vh] w-[min(600px,calc(100vw-24px))] -translate-x-1/2 flex-col rounded-xl bg-raised shadow-pop"
          onKeyDown={(event) => event.stopPropagation()}
        >
          <div className="flex h-12 flex-none items-center gap-2 border-b border-line pl-4 pr-2">
            <Zap className="size-4 text-muted" />
            <Dialog.Title className="flex-1 text-sm font-medium">{draft ? (automations.some((item) => item.id === draft.id) ? t("Modifier l'automatisation") : t("Nouvelle automatisation")) : t("Automatisations")}</Dialog.Title>
            <Dialog.Close asChild>
              <IconButton label={t("Fermer")}>
                <X className="size-4" />
              </IconButton>
            </Dialog.Close>
          </div>
          {draft ? (
            <Editor
              draft={draft}
              properties={properties}
              onChange={setDraft}
              onCancel={() => setDraft(null)}
              onSave={() => {
                const kept = { ...draft, name: draft.name.trim() || describeTrigger(draft.trigger, byId), timeZone: localTimeZone() };
                save(automations.some((item) => item.id === kept.id) ? automations.map((item) => (item.id === kept.id ? kept : item)) : [...automations, kept]);
                setDraft(null);
              }}
            />
          ) : (
            <>
              <div className="min-h-0 flex-1 overflow-y-auto p-2">
                {automations.length === 0 && (
                  <p className="px-3 py-6 text-center text-sm text-muted">
                    {t("Une automatisation agit seule quand une ligne est ajoutée ou qu'une valeur change : noter une date, attribuer la ligne, prévenir quelqu'un.")}
                  </p>
                )}
                <ul>
                  {automations.map((automation) => (
                    <li key={automation.id} className="group flex items-center gap-3 rounded-md px-2 py-2 hover:bg-hover">
                      <span className={cx("flex size-7 flex-none items-center justify-center rounded-md", automation.paused ? "bg-hover text-faint" : "bg-accent-soft text-accent")}>
                        <Zap className="size-3.5" />
                      </span>
                      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setDraft(automation)}>
                        <span className={cx("block truncate text-sm font-medium", automation.paused && "text-muted")}>{automation.name}</span>
                        <span className="block truncate text-xs text-muted">
                          {describeTrigger(automation.trigger, byId)} → {describeActions(automation.actions, byId)}
                        </span>
                      </button>
                      <Switch
                        label={t("Activer « {name} »", { name: automation.name })}
                        checked={!automation.paused}
                        onChange={(on) => save(automations.map((item) => (item.id === automation.id ? withPause(item, !on) : item)))}
                      />
                      <IconButton label={t("Modifier « {name} »", { name: automation.name })} onClick={() => setDraft(automation)}>
                        <PencilLine className="size-3.5" />
                      </IconButton>
                      <IconButton label={t("Supprimer « {name} »", { name: automation.name })} onClick={() => save(automations.filter((item) => item.id !== automation.id))}>
                        <Trash2 className="size-3.5" />
                      </IconButton>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="flex flex-none items-center gap-2 border-t border-line px-4 py-3">
                <p className="flex-1 text-xs text-faint">{t("Elles agissent au nom de la personne qui fait le changement et ne déclenchent pas d'autres automatisations.")}</p>
                <Button
                  variant="primary"
                  disabled={automations.length >= MAX_AUTOMATIONS}
                  onClick={() => setDraft({ id: newId(), name: "", trigger: { type: "row_added" }, actions: [] })}
                >
                  <Plus className="size-4" /> {t("Nouvelle automatisation")}
                </Button>
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function withPause(automation: Automation, paused: boolean): Automation {
  const { paused: _previous, ...rest } = automation;
  return paused ? { ...rest, paused: true } : rest;
}

function Editor({ draft, properties, onChange, onCancel, onSave }: { draft: Automation; properties: Property[]; onChange(draft: Automation): void; onCancel(): void; onSave(): void }) {
  const sorted = [...properties].sort(byPosition);
  const watched = sorted.filter((property) => property.type === "title" || (!isDerived(property) && property.type !== "button"));
  const settable = sorted.filter((property) => AUTOMATION_SET_TYPES.includes(property.type) && !isDerived(property));
  const trigger = draft.trigger;
  const target = trigger.type === "property_changed" ? properties.find((property) => property.id === trigger.propertyId) : undefined;
  const setAction = (index: number, action: AutomationAction) => onChange({ ...draft, actions: draft.actions.map((item, position) => (position === index ? action : item)) });
  // A notification with nobody to tell would do nothing.
  const valid =
    draft.actions.length > 0 &&
    draft.actions.every((action) => action.type !== "notify" || action.people.length > 0 || action.propertyIds.length > 0) &&
    (trigger.type === "row_added" || target !== undefined);

  const values =
    target?.type === "checkbox"
      ? [
          { value: "yes", label: t("Cochée") },
          { value: "no", label: t("Décochée") },
        ]
      : target && AUTOMATION_TARGET_TYPES.includes(target.type)
        ? optionsOf(target.config).map((option) => ({ value: option.id, label: option.name, mark: <span className="size-3 flex-none rounded-sm" style={{ background: `var(--tag-${option.color})` }} /> }))
        : null;
  const awaitedValue = trigger.type !== "property_changed" || trigger.to === undefined ? ANY : trigger.to === true ? "yes" : trigger.to === false ? "no" : String(trigger.to);

  return (
    <>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted">{t("Nom")}</span>
          <TextInput
            value={draft.name}
            maxLength={MAX_AUTOMATION_NAME}
            placeholder={t("Par exemple : Devis signé")}
            className="h-8"
            onChange={(event) => onChange({ ...draft, name: event.target.value })}
          />
        </label>

        <section>
          <h3 className="mb-1.5 text-xs font-medium text-muted">{t("Quand")}</h3>
          <div className="flex flex-wrap items-center gap-1.5">
            <Picker
              label={t("Déclencheur")}
              className="w-60"
              value={trigger.type === "row_added" ? "row_added" : trigger.propertyId}
              choices={[
                { value: "row_added", label: t("Une ligne est ajoutée"), icon: Plus },
                ...watched.map((property) => ({ value: property.id, label: t("« {name} » change", { name: property.name }), icon: propertyMeta[property.type].icon })),
              ]}
              onChange={(value) => onChange({ ...draft, trigger: value === "row_added" ? { type: "row_added" } : { type: "property_changed", propertyId: value } })}
            />
            {values && trigger.type === "property_changed" && (
              <>
                <span className="text-sm text-muted">{t("vers")}</span>
                <Picker
                  label={t("Valeur attendue")}
                  className="w-44"
                  value={awaitedValue}
                  choices={[{ value: ANY, label: t("N'importe quelle valeur") }, ...values]}
                  onChange={(value) =>
                    onChange({
                      ...draft,
                      trigger: { type: "property_changed", propertyId: trigger.propertyId, ...(value === ANY ? {} : { to: value === "yes" ? true : value === "no" ? false : value }) },
                    })
                  }
                />
              </>
            )}
          </div>
        </section>

        <section>
          <h3 className="mb-1.5 text-xs font-medium text-muted">{t("Alors")}</h3>
          <div className="space-y-2">
            {draft.actions.map((action, index) => (
              <div key={index} className="flex items-start gap-1.5 rounded-md border border-line p-2">
                <div className="min-w-0 flex-1">
                  {action.type === "set" ? (
                    <SetAction action={action} properties={properties} settable={settable} onChange={(next) => setAction(index, next)} />
                  ) : (
                    <NotifyAction action={action} properties={sorted} onChange={(next) => setAction(index, next)} />
                  )}
                </div>
                <IconButton label={t("Retirer l'action")} onClick={() => onChange({ ...draft, actions: draft.actions.filter((_, position) => position !== index) })}>
                  <X className="size-3.5" />
                </IconButton>
              </div>
            ))}
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild disabled={draft.actions.length >= MAX_AUTOMATION_ACTIONS}>
                <Button className="h-7 px-2 text-muted">
                  <Plus className="size-4" /> {t("Ajouter une action")}
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content align="start" sideOffset={4} className={cx(panel, "w-60 p-1")}>
                  <DropdownMenu.Item
                    className={menuItem}
                    disabled={settable.length === 0}
                    onSelect={() => onChange({ ...draft, actions: [...draft.actions, { type: "set", propertyId: settable[0]!.id, value: initialValue(settable[0]!) }] })}
                  >
                    <PencilLine className="size-4 text-muted" /> {t("Modifier une propriété")}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className={menuItem} onSelect={() => onChange({ ...draft, actions: [...draft.actions, { type: "notify", people: [], propertyIds: [], message: "" }] })}>
                    <Bell className="size-4 text-muted" /> {t("Envoyer une notification")}
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </section>
      </div>
      <div className="flex flex-none justify-end gap-2 border-t border-line px-4 py-3">
        <Button onClick={onCancel}>{t("Annuler")}</Button>
        <Button variant="primary" disabled={!valid} onClick={onSave}>
          {t("Enregistrer")}
        </Button>
      </div>
    </>
  );
}

function SetAction({
  action,
  properties,
  settable,
  onChange,
}: {
  action: Extract<AutomationAction, { type: "set" }>;
  properties: Property[];
  settable: Property[];
  onChange(action: AutomationAction): void;
}) {
  const target = properties.find((property) => property.id === action.propertyId);
  return (
    <div className="flex items-center gap-1.5">
      <span className="flex-none text-sm text-muted">{t("Mettre")}</span>
      <Picker
        label={t("Propriété à modifier")}
        className="w-40 flex-none"
        value={action.propertyId}
        placeholder={t("Propriété supprimée")}
        choices={settable.map((property) => ({ value: property.id, label: property.name, icon: propertyMeta[property.type].icon }))}
        onChange={(propertyId) => onChange({ type: "set", propertyId, value: initialValue(settable.find((property) => property.id === propertyId)!) })}
      />
      <span className="flex-none text-sm text-muted">{t("à")}</span>
      <div className="min-w-0 flex-1">
        {target && <ActionValue target={target} value={action.value} me={t("La personne qui a fait le changement")} onChange={(value) => onChange({ ...action, value })} />}
      </div>
    </div>
  );
}

function NotifyAction({ action, properties, onChange }: { action: Extract<AutomationAction, { type: "notify" }>; properties: Property[]; onChange(action: AutomationAction): void }) {
  const members = useStore((state) => state.members);
  const people = properties.filter((property) => AUTOMATION_PEOPLE_TYPES.includes(property.type));
  const chosen = [
    ...action.propertyIds.flatMap((id) => properties.filter((property) => property.id === id).map((property) => t("« {name} »", { name: property.name }))),
    ...action.people.map((id) => personName(members[id]?.name ?? "")),
  ];
  const toggle = <K extends "people" | "propertyIds">(key: K, id: ID) =>
    onChange({ ...action, [key]: action[key].includes(id) ? action[key].filter((item) => item !== id) : [...action[key], id] });

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5">
        <span className="flex-none text-sm text-muted">{t("Prévenir")}</span>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              aria-label={t("Destinataires")}
              className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-line-strong bg-bg px-2 text-left text-sm hover:bg-hover data-[state=open]:bg-hover"
            >
              <Users className="size-3.5 flex-none text-muted" />
              <span className={cx("min-w-0 flex-1 truncate", chosen.length === 0 && "text-faint")}>{chosen.length > 0 ? chosen.join(", ") : t("Choisir les destinataires…")}</span>
              <ChevronDown className="size-3 flex-none text-faint" />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="start" sideOffset={4} collisionPadding={8} className={cx(panel, "max-h-80 w-64 overflow-y-auto p-1")} onKeyDown={(event) => event.stopPropagation()}>
              {people.length > 0 && <DropdownMenu.Label className={menuLabel}>{t("Les personnes de la ligne")}</DropdownMenu.Label>}
              {people.map((property) => {
                const Icon = propertyMeta[property.type].icon;
                return (
                  <DropdownMenu.CheckboxItem
                    key={property.id}
                    className={menuItem}
                    checked={action.propertyIds.includes(property.id)}
                    onSelect={(event) => event.preventDefault()}
                    onCheckedChange={() => toggle("propertyIds", property.id)}
                  >
                    <Icon className="size-4 text-muted" strokeWidth={1.75} />
                    <span className="min-w-0 flex-1 truncate">{property.name}</span>
                    <DropdownMenu.ItemIndicator>
                      <Check className="size-3.5 text-muted" />
                    </DropdownMenu.ItemIndicator>
                  </DropdownMenu.CheckboxItem>
                );
              })}
              <DropdownMenu.Label className={menuLabel}>{t("Membres de l'espace")}</DropdownMenu.Label>
              {Object.values(members)
                .filter((member) => member.role !== "guest")
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((member) => (
                  <DropdownMenu.CheckboxItem
                    key={member.userId}
                    className={menuItem}
                    checked={action.people.includes(member.userId)}
                    onSelect={(event) => event.preventDefault()}
                    onCheckedChange={() => toggle("people", member.userId)}
                  >
                    <Avatar id={member.userId} name={personName(member.name)} size={18} />
                    <span className="min-w-0 flex-1 truncate">{personName(member.name)}</span>
                    <DropdownMenu.ItemIndicator>
                      <Check className="size-3.5 text-muted" />
                    </DropdownMenu.ItemIndicator>
                  </DropdownMenu.CheckboxItem>
                ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
      <TextInput
        value={action.message}
        maxLength={MAX_AUTOMATION_MESSAGE}
        aria-label={t("Message")}
        placeholder={t("Message (facultatif)")}
        className="h-7"
        onChange={(event) => onChange({ ...action, message: event.target.value })}
      />
    </div>
  );
}
