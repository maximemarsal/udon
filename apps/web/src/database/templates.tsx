import type { ID, Page, PropValue, View } from "@app/shared";
import { Check, ChevronDown, Copy, FileText, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useRef } from "react";
import { duplicatePage, rowFromTemplate } from "../collab/duplicate";
import { rich, t } from "../i18n";
import { mutate } from "../lib/store";
import { cx, menuItem, menuLabel, panel } from "../ui";
import { newRowOp } from "./meta";

interface NewRowProps {
  database: Page;
  view: View;
  rows: Page[];
  templates: Page[];
  /** What rows made in this view start with, so that they show in it. */
  defaults: Record<ID, PropValue>;
  /** Adds an empty row, the way the view does. */
  addBlank(): void;
  openRow(id: ID): void;
  setDefault(templateId: ID | null): void;
}

const button = "flex h-7 flex-none items-center bg-accent text-sm font-medium text-accent-ink hover:brightness-110";

function TemplateIcon({ page }: { page: Page }) {
  return page.icon ? <span className="w-4 text-center">{page.icon}</span> : <FileText className="size-4 text-muted" strokeWidth={1.75} />;
}

/**
 * "New", and beside it the templates of the database: a click on one makes a row from it, its
 * own menu edits it, copies it, removes it, or makes it what "New" uses in this view.
 */
export function NewRowButton({ database, view, rows, templates, defaults, addBlank, openRow, setDefault }: NewRowProps) {
  // A default template that was removed since leaves "New" making empty rows again.
  const chosen = templates.find((template) => template.id === view.config.defaultTemplate) ?? null;
  // A page opened from the menu keeps the focus: the menu must not hand it back to its button as it closes.
  const opened = useRef(false);
  const open = (id: ID) => {
    opened.current = true;
    openRow(id);
  };

  const fromTemplate = async (template: Page) => {
    const id = await rowFromTemplate(template, defaults);
    if (id) openRow(id);
  };

  const newTemplate = () => {
    // Positions are shared with the rows: a template is a row, only kept out of sight.
    const op = { ...newRowOp(database.id, [...rows, ...templates], defaults), template: true as const };
    if (mutate([op])) open(op.id);
  };

  return (
    <div className="ml-1 flex flex-none">
      <button type="button" className={cx(button, "gap-1 rounded-l-md pl-2.5 pr-2")} onClick={() => (chosen ? void fromTemplate(chosen) : addBlank())}>
        <Plus className="size-4" /> {t("Nouveau")}
      </button>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button type="button" aria-label={t("Modèles")} className={cx(button, "rounded-r-md border-l border-accent-ink/25 px-1.5 data-[state=open]:brightness-110")}>
            <ChevronDown className="size-3.5" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            sideOffset={4}
            collisionPadding={8}
            className={cx(panel, "w-72 p-1")}
            onCloseAutoFocus={(event) => {
              if (opened.current) event.preventDefault();
              opened.current = false;
            }}
          >
            <div className={menuLabel}>{rich("Modèles de {database}", { database: <span className="text-muted">{database.title || t("Sans titre")}</span> })}</div>
            {templates.map((template) => (
              <div key={template.id} className="group/template flex items-center">
                <DropdownMenu.Item className={cx(menuItem, "min-w-0 flex-1")} onSelect={() => void fromTemplate(template)}>
                  <TemplateIcon page={template} />
                  <span className={cx("truncate", !template.title && "text-faint")}>{template.title || t("Sans titre")}</span>
                  {template.id === chosen?.id && <span className="ml-auto flex-none rounded bg-accent-soft px-1.5 text-xs text-accent">{t("Par défaut")}</span>}
                </DropdownMenu.Item>
                <DropdownMenu.Sub>
                  <DropdownMenu.SubTrigger
                    aria-label={t("Actions sur le modèle")}
                    className="flex size-7 flex-none cursor-default items-center justify-center rounded text-muted outline-none hover:bg-hover data-[highlighted]:bg-hover data-[state=open]:bg-hover"
                  >
                    <MoreHorizontal className="size-4" />
                  </DropdownMenu.SubTrigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.SubContent sideOffset={4} collisionPadding={8} className={cx(panel, "w-56 p-1")}>
                      <DropdownMenu.Item className={menuItem} onSelect={() => setDefault(template.id === chosen?.id ? null : template.id)}>
                        <Check className={cx("size-4 text-muted", template.id !== chosen?.id && "invisible")} />
                        {t("Par défaut dans cette vue")}
                      </DropdownMenu.Item>
                      <DropdownMenu.Item className={menuItem} onSelect={() => open(template.id)}>
                        <Pencil className="size-4 text-muted" /> {t("Modifier")}
                      </DropdownMenu.Item>
                      <DropdownMenu.Item className={menuItem} onSelect={() => void duplicatePage(template)}>
                        <Copy className="size-4 text-muted" /> {t("Dupliquer")}
                      </DropdownMenu.Item>
                      <DropdownMenu.Item className={menuItem} onSelect={() => void mutate([{ type: "page.trash", id: template.id }])}>
                        <Trash2 className="size-4 text-muted" /> {t("Supprimer")}
                      </DropdownMenu.Item>
                    </DropdownMenu.SubContent>
                  </DropdownMenu.Portal>
                </DropdownMenu.Sub>
              </div>
            ))}
            <DropdownMenu.Item className={menuItem} onSelect={addBlank}>
              <FileText className="size-4 text-faint" strokeWidth={1.75} />
              <span className="text-muted">{t("Ligne vide")}</span>
              {!chosen && templates.length > 0 && <span className="ml-auto rounded bg-accent-soft px-1.5 text-xs text-accent">{t("Par défaut")}</span>}
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="my-1 h-px bg-line" />
            <DropdownMenu.Item className={menuItem} onSelect={newTemplate}>
              <Plus className="size-4 text-muted" /> {t("Nouveau modèle")}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
}
