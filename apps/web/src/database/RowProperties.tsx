import type { ID, Page } from "@app/shared";
import { useState } from "react";
import { useDatabase } from "../lib/hooks";
import { PropertyValue } from "./cells";
import { isComputed, propertyMeta } from "./meta";

/** The properties of a database row, listed above the body of its page. */
export function RowProperties({ page }: { page: Page }) {
  const database = useDatabase(page.databaseId);
  const [editingId, setEditingId] = useState<ID | null>(null);
  const properties = database.properties.filter((property) => property.type !== "title");
  if (properties.length === 0) return <div className="mt-3 border-b border-line" />;

  return (
    <div className="mt-3 border-b border-line pb-3">
      {properties.map((property) => {
        const Icon = propertyMeta[property.type]?.icon;
        const computed = isComputed(property);
        return (
          <div key={property.id} className="flex items-start">
            <div className="flex h-[33px] w-44 flex-none items-center gap-2 pr-2 text-sm text-muted">
              {Icon && <Icon className="size-4 flex-none" strokeWidth={1.75} />}
              <span className="truncate">{property.name}</span>
            </div>
            <div
              className="min-w-0 flex-1 cursor-pointer"
              onClick={() => {
                if (!computed && property.type !== "checkbox" && editingId !== property.id) setEditingId(property.id);
              }}
            >
              <PropertyValue
                page={page}
                property={property}
                variant="field"
                editing={editingId === property.id}
                onEditing={(editing) => setEditingId(editing ? property.id : null)}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
