import { positionBetween, newId, type Page, type View } from "@app/shared";
import { Plus, Table2, Trash2 } from "lucide-react";
import { Popover } from "radix-ui";
import { useState } from "react";
import { useDatabase, useLocalStorage } from "../lib/hooks";
import { mutate } from "../lib/store";
import { cx, IconButton, menuItem, panel, Spinner, TextInput } from "../ui";
import { uniqueName } from "./meta";
import { TableView } from "./TableView";

/** A database page: its views as tabs, and the selected view below. */
export function DatabaseView({ database }: { database: Page }) {
  const db = useDatabase(database.id);
  const [storedViewId, setStoredViewId] = useLocalStorage<string | null>(`view.${database.id}`, null);
  const view = db.views.find((item) => item.id === storedViewId) ?? db.views[0];

  if (db.status === "missing") return <p className="py-8 text-muted">Cette base de données est introuvable.</p>;
  // A database created a moment ago already has its first view here: no need to wait for the server.
  if (!view) {
    return (
      <div className="flex h-32 items-center justify-center">
        <Spinner />
      </div>
    );
  }

  const addView = () => {
    const id = newId();
    const created = mutate([
      {
        type: "view.create",
        id,
        databaseId: database.id,
        name: uniqueName("Table", db.views.map((item) => item.name)),
        viewType: "table",
        position: positionBetween(db.views.at(-1)?.position, null),
      },
    ]);
    if (created) setStoredViewId(id);
  };

  return (
    <div className="pb-24">
      <div className="flex h-9 items-center gap-0.5 border-b border-line" role="tablist" aria-label="Vues">
        {db.views.map((item) => (
          <ViewTab key={item.id} view={item} active={item.id === view.id} canDelete={db.views.length > 1} onSelect={() => setStoredViewId(item.id)} />
        ))}
        <IconButton label="Ajouter une vue" className="ml-1" onClick={addView}>
          <Plus className="size-4" />
        </IconButton>
      </div>
      {view.type === "table" ? (
        <TableView key={view.id} database={database} view={view} db={db} />
      ) : (
        <p className="py-8 text-muted">Ce type de vue arrive bientôt.</p>
      )}
    </div>
  );
}

function ViewTab({ view, active, canDelete, onSelect }: { view: View; active: boolean; canDelete: boolean; onSelect(): void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(view.name);
  const rename = () => {
    const next = name.trim();
    if (next && next !== view.name) mutate([{ type: "view.update", id: view.id, patch: { name: next } }]);
    else setName(view.name);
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
            "relative flex h-9 items-center gap-1.5 px-2 text-sm",
            active ? "font-medium text-ink after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:bg-ink" : "text-muted hover:text-ink",
          )}
          // Clicking the tab that is already selected opens its settings.
          onClick={() => (active ? setOpen(true) : onSelect())}
        >
          <Table2 className="size-4" strokeWidth={1.75} />
          {view.name}
        </button>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className={cx(panel, "w-60 p-1")}>
          <div className="p-1">
            <TextInput
              autoFocus
              value={name}
              aria-label="Nom de la vue"
          onFocus={(event) => event.target.select()}
              className="h-8"
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") setOpen(false), rename();
              }}
            />
          </div>
          <button
            type="button"
            className={menuItem}
            disabled={!canDelete}
            data-disabled={canDelete ? undefined : ""}
            onClick={() => {
              setOpen(false);
              mutate([{ type: "view.delete", id: view.id }]);
            }}
          >
            <Trash2 className="size-4 text-muted" /> Supprimer la vue
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
