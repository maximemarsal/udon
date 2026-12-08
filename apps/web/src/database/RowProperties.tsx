import type { ID, Page } from "@app/shared";
import { Plus } from "lucide-react";
import { Popover } from "radix-ui";
import { useState } from "react";
import { t } from "../i18n";
import { useCanEdit, useDatabase, usePage } from "../lib/hooks";
import { mutate } from "../lib/store";
import { cx, panel } from "../ui";
import { opensEditor, OthersEditing, PropertyValue } from "./cells";
import { newPropertyOp, propertyMeta, useRelatedDatabases, useValues } from "./meta";
import { PropertyMenu } from "./PropertyMenu";
import { isLocked } from "../page/format";
import { AddProperty } from "./TableView";

/** The properties of a database row, listed above the body of its page. */
export function RowProperties({ page }: { page: Page }) {
  const database = useDatabase(page.databaseId);
  useRelatedDatabases(page.databaseId);
  const values = useValues(page.databaseId);
  const canEdit = useCanEdit(page);
  // Changing the schema is a change to the database, which may be shared more narrowly than the row,
  // and which may be locked.
  const parent = usePage(page.databaseId);
  const canEditSchema = useCanEdit(parent) && canEdit && !isLocked(parent);
  const [editingId, setEditingId] = useState<ID | null>(null);
  const [menuId, setMenuId] = useState<ID | null>(null);
  const properties = database.properties.filter((property) => property.type !== "title");

  return (
    <div className="mt-3 border-b border-line pb-3">
      {properties.map((property) => {
        const Icon = propertyMeta[property.type].icon;
        return (
          <div key={property.id} className="flex items-start">
            <Popover.Root open={menuId === property.id} onOpenChange={(open) => setMenuId(open ? property.id : null)}>
              <Popover.Trigger asChild disabled={!canEditSchema}>
                <button type="button" className={cx("flex h-[33px] w-44 flex-none items-center gap-2 rounded-md px-1.5 text-left text-sm text-muted data-[state=open]:bg-hover", canEditSchema && "hover:bg-hover")}>
                  <Icon className="size-4 flex-none" strokeWidth={1.75} />
                  <span className="truncate">{property.name}</span>
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content align="start" sideOffset={2} collisionPadding={8} className={cx(panel, "w-72 p-1")}>
                  <PropertyMenu property={property} properties={database.properties} onClose={() => setMenuId(null)} />
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
            <div
              className={cx("relative min-w-0 flex-1", canEdit && opensEditor(property) && "cursor-pointer")}
              onClick={() => {
                if (canEdit && opensEditor(property) && editingId !== property.id) setEditingId(property.id);
              }}
            >
              <PropertyValue
                page={page}
                property={property}
                values={values}
                variant="field"
                readOnly={!canEdit}
                editing={editingId === property.id}
                onEditing={(editing) => setEditingId(editing ? property.id : null)}
              />
              <OthersEditing rowId={page.id} propertyId={property.id} />
            </div>
          </div>
        );
      })}
      {canEditSchema && page.databaseId && (
        <AddProperty
          onAdd={(type, config) => {
            const op = newPropertyOp(page.databaseId!, database.properties, type, config);
            if (mutate([op])) setMenuId(op.id);
          }}
        >
          <button type="button" className="mt-0.5 flex h-[33px] items-center gap-2 rounded-md px-1.5 text-sm text-faint hover:bg-hover hover:text-muted data-[state=open]:bg-hover">
            <Plus className="size-4" /> {t("Ajouter une propriété")}
          </button>
        </AddProperty>
      )}
    </div>
  );
}
