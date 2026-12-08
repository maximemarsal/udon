import type { ID, PageSummary } from "@app/shared";
import { blocksToHtml } from "@app/shared/export";
import { markdownToBlocks } from "@app/shared/markdown";
import { useNavigate } from "@tanstack/react-router";
import { ExternalLink, LayoutTemplate, Table2, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useMemo, useState } from "react";
import { create } from "zustand";
import { PageIcon } from "../collab/PageIcon";
import { language, t } from "../i18n";
import { createFromTemplate, useWorkspaceTemplates } from "../lib/templates";
import { useStore } from "../lib/store";
import { Button, cx, IconButton, panel } from "../ui";
import { builtinTemplates, type BuiltinTemplate } from "./builtin-templates";

const useGallery = create<{ open: boolean }>(() => ({ open: false }));
export const openTemplateGallery = () => useGallery.setState({ open: true });

type Choice = { kind: "builtin"; template: BuiltinTemplate } | { kind: "workspace"; page: PageSummary };

const keyOf = (choice: Choice) => (choice.kind === "builtin" ? `builtin:${choice.template.id}` : `page:${choice.page.id}`);

/** What a template offered by the application looks like, drawn from its Markdown. */
function Preview({ template }: { template: BuiltinTemplate }) {
  const html = useMemo(
    () =>
      blocksToHtml(markdownToBlocks(template.page.markdown), {
        pageTitle: () => null,
        personName: () => null,
        href: (path) => path,
        day: (value) => value,
        untitled: t("Sans titre"),
      }),
    [template],
  );
  const database = template.page.database;
  return (
    <div className="min-w-0">
      <div className="text-[40px] leading-none">{template.icon}</div>
      <h2 className="mt-3 text-2xl font-bold">{template.title}</h2>
      <p className="mt-1 text-muted">{template.description}</p>
      {/* Written by the application from its own text, every character escaped. */}
      <div className="template-preview mt-4 border-t border-line pt-3" dangerouslySetInnerHTML={{ __html: html }} />
      {database && (
        <div className="mt-3 rounded-md border border-line">
          <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-sm font-medium">
            <Table2 className="size-4 text-muted" strokeWidth={1.75} /> {database.title}
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 px-3 py-2 text-[13px] text-muted">
            {[database.titleName, ...database.properties.map((property) => property.name)].map((name) => (
              <span key={name}>{name}</span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** The templates the application offers and those of the workspace; using one makes a new page from it. */
export function TemplateGallery() {
  const open = useGallery((state) => state.open);
  const close = () => useGallery.setState({ open: false });
  return (
    <Dialog.Root open={open} onOpenChange={(next) => useGallery.setState({ open: next })}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade-in fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content
          aria-describedby={undefined}
          className={cx(panel, "fixed left-1/2 top-[8vh] z-50 flex h-[min(640px,84vh)] w-[min(900px,calc(100vw-24px))] -translate-x-1/2 flex-col overflow-hidden")}
        >
          {open && <Gallery onDone={close} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Gallery({ onDone }: { onDone(): void }) {
  const builtins = useMemo(() => builtinTemplates(language), []);
  const workspace = useWorkspaceTemplates();
  const canCreate = useStore((state) => state.workspace?.role !== "guest");
  const navigate = useNavigate();
  const [chosen, setChosen] = useState<Choice>({ kind: "builtin", template: builtins[0]! });
  const [busy, setBusy] = useState(false);

  const use = async () => {
    setBusy(true);
    const made = await createFromTemplate(chosen.kind === "builtin" ? { page: chosen.template.page } : { pageId: chosen.page.id });
    setBusy(false);
    if (!made) return;
    onDone();
    void navigate({ to: "/p/$pageId", params: { pageId: made } });
  };
  const openTemplate = (pageId: ID) => {
    onDone();
    void navigate({ to: "/p/$pageId", params: { pageId } });
  };

  const item = (choice: Choice, icon: React.ReactNode, title: string) => (
    <button
      key={keyOf(choice)}
      type="button"
      aria-pressed={keyOf(choice) === keyOf(chosen)}
      className={cx("flex h-8 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-hover", keyOf(choice) === keyOf(chosen) && "bg-active/70 font-medium")}
      onClick={() => setChosen(choice)}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{title || t("Sans titre")}</span>
    </button>
  );

  return (
    <>
      <div className="flex h-12 flex-none items-center gap-2 border-b border-line pl-4 pr-2">
        <LayoutTemplate className="size-[18px] text-muted" strokeWidth={1.75} />
        <Dialog.Title className="flex-1 font-medium">{t("Modèles")}</Dialog.Title>
        <Dialog.Close asChild>
          <IconButton label={t("Fermer")}>
            <X className="size-4" />
          </IconButton>
        </Dialog.Close>
      </div>
      <div className="flex min-h-0 flex-1">
        <nav aria-label={t("Modèles")} className="w-60 flex-none overflow-y-auto border-r border-line p-2 max-sm:w-44">
          <div className="px-2 pb-1 pt-1 text-xs font-medium text-faint">{t("Proposés")}</div>
          {builtins.map((template) => item({ kind: "builtin", template }, <span className="w-5 text-center">{template.icon}</span>, template.title))}
          <div className="px-2 pb-1 pt-3 text-xs font-medium text-faint">{t("Modèles de l'espace")}</div>
          {workspace.length === 0 && <p className="px-2 text-[13px] text-faint">{t("Ouvrez une page et choisissez « Proposer comme modèle » dans son menu.")}</p>}
          {workspace.map((page) => item({ kind: "workspace", page }, <PageIcon page={page} className="w-5 text-[15px]" />, page.title))}
        </nav>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
            {chosen.kind === "builtin" ? (
              <Preview template={chosen.template} />
            ) : (
              <div>
                <PageIcon page={chosen.page} className="text-[40px]" />
                <h2 className="mt-3 text-2xl font-bold">{chosen.page.title || t("Sans titre")}</h2>
                <p className="mt-1 text-muted">{t("Une page de l'espace : la nouvelle page en sera une copie, avec ses sous-pages et ses bases.")}</p>
                <Button variant="outline" className="mt-4" onClick={() => openTemplate(chosen.page.id)}>
                  <ExternalLink className="size-4" /> {t("Ouvrir le modèle")}
                </Button>
              </div>
            )}
          </div>
          <div className="flex flex-none items-center justify-end gap-3 border-t border-line px-4 py-3">
            {!canCreate && <span className="text-[13px] text-muted">{t("Les invités ne peuvent pas créer de page.")}</span>}
            <Button variant="primary" disabled={!canCreate || busy} onClick={() => void use()}>
              {t("Utiliser ce modèle")}
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}
