import type { Page } from "@app/shared";
import { LayoutTemplate } from "lucide-react";
import { rich, t } from "../i18n";
import { usePage } from "../lib/hooks";

/** Said above a template, so that nobody takes it for a row: what is written in it goes into every row made from it. */
export function TemplateBanner({ page }: { page: Page }) {
  const database = usePage(page.databaseId);
  if (!page.template) return null;
  return (
    <div className="flex flex-none items-center justify-center gap-2 bg-accent-soft px-4 py-2 text-sm text-ink">
      <LayoutTemplate className="size-4 flex-none text-accent" />
      <span>{rich("Vous modifiez un modèle de {database}.", { database: <strong className="font-medium">{database?.title || t("Sans titre")}</strong> })}</span>
    </div>
  );
}
