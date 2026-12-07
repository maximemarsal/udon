import type { ID, Page, PageVersion } from "@app/shared";
import { History, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useState } from "react";
import { personName, plural, t } from "../i18n";
import { api } from "../lib/api";
import { useCanEdit } from "../lib/hooks";
import { notify } from "../lib/store";
import { Button, cx, IconButton, panel, Spinner } from "../ui";
import { exactTime, timeAgo } from "./time";

/** "Alice", "Alice et Bruno", "Alice, Bruno et 2 autres": who wrote a version, in a line. */
function authorsLabel(version: PageVersion): string {
  const names = version.authors.map((author) => personName(author.name));
  if (names.length < 2) return names[0] ?? "";
  if (names.length === 2) return t("{first} et {second}", { first: names[0]!, second: names[1]! });
  return plural(names.length - 2, "{names} et {count} autre", "{names} et {count} autres", { names: names.slice(0, 2).join(", ") });
}

/** The saved versions of a page body: read one, bring the page back to it. */
export function HistoryDialog({ page, open, onOpenChange }: { page: Page; open: boolean; onOpenChange(open: boolean): void }) {
  const canEdit = useCanEdit(page);
  const [versions, setVersions] = useState<PageVersion[] | null>(null);
  const [selectedId, setSelectedId] = useState<ID | null>(null);
  const [preview, setPreview] = useState<{ id: ID; text: string } | null>(null);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setVersions(null);
    setSelectedId(null);
    setPreview(null);
    api<{ versions: PageVersion[] }>("GET", `/api/pages/${page.id}/versions`)
      .then((result) => {
        if (cancelled) return;
        setVersions(result.versions);
        setSelectedId(result.versions[0]?.id ?? null);
      })
      .catch(() => !cancelled && setVersions([]));
    return () => {
      cancelled = true;
    };
  }, [open, page.id]);

  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    api<{ text: string }>("GET", `/api/pages/${page.id}/versions/${selectedId}`)
      .then((result) => !cancelled && setPreview({ id: selectedId, text: result.text }))
      .catch(() => !cancelled && setPreview({ id: selectedId, text: "" }));
    return () => {
      cancelled = true;
    };
  }, [selectedId, page.id]);

  const restore = async () => {
    if (!selectedId) return;
    setRestoring(true);
    try {
      await api("POST", `/api/pages/${page.id}/versions/${selectedId}/restore`, {});
      notify(t("Version restaurée. L'état précédent reste disponible dans l'historique."));
      onOpenChange(false);
    } catch (error) {
      notify(error instanceof Error ? error.message : t("La restauration a échoué."));
    } finally {
      setRestoring(false);
    }
  };

  const shown = preview && preview.id === selectedId ? preview : null;
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade-in fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content
          className={cx(panel, "fixed left-1/2 top-[8vh] flex h-[min(640px,84vh)] w-[min(880px,calc(100vw-32px))] -translate-x-1/2 flex-col overflow-hidden")}
        >
          <div className="flex h-12 flex-none items-center gap-2 border-b border-line pl-4 pr-2">
            <History className="size-4 text-muted" />
            <Dialog.Title className="flex-1 truncate font-medium">{t("Historique de {title}", { title: page.title || t("Sans titre") })}</Dialog.Title>
            <Dialog.Close asChild>
              <IconButton label={t("Fermer")}>
                <X className="size-4" />
              </IconButton>
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">{t("Versions enregistrées du contenu de la page.")}</Dialog.Description>
          {versions === null ? (
            <div className="flex flex-1 items-center justify-center">
              <Spinner />
            </div>
          ) : versions.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-1 px-8 text-center">
              <p className="font-medium">{t("Aucune version pour l'instant")}</p>
              <p className="text-muted">{t("Une version est enregistrée toutes les dix minutes pendant que la page est modifiée.")}</p>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 max-md:flex-col">
              <ul className="w-64 flex-none overflow-y-auto border-r border-line p-1 max-md:max-h-40 max-md:w-full max-md:border-b max-md:border-r-0" aria-label={t("Versions")}>
                {versions.map((version) => (
                  <li key={version.id}>
                    <button
                      type="button"
                      aria-current={version.id === selectedId}
                      className={cx("block w-full rounded-md px-2.5 py-1.5 text-left hover:bg-hover", version.id === selectedId && "bg-hover")}
                      onClick={() => setSelectedId(version.id)}
                    >
                      <span className="block text-sm">{exactTime(version.createdAt)}</span>
                      <span className="block truncate text-xs text-muted">
                        {timeAgo(version.createdAt)}
                        {version.authors.length > 0 && ` · ${authorsLabel(version)}`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="flex min-w-0 flex-1 flex-col">
                <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
                  {!shown ? (
                    <Spinner />
                  ) : shown.text.trim() === "" ? (
                    <p className="text-muted">{t("Cette version ne contient pas de texte.")}</p>
                  ) : (
                    <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed">{shown.text}</p>
                  )}
                </div>
                <div className="flex flex-none items-center gap-3 border-t border-line px-4 py-3">
                  <p className="min-w-0 flex-1 text-xs text-muted">
                    {t("Aperçu du texte seul. La restauration rétablit tout le contenu, mise en forme comprise, pour toutes les personnes présentes.")}
                  </p>
                  {canEdit && (
                    <Button variant="primary" disabled={!selectedId || restoring} onClick={() => void restore()}>
                      {t("Restaurer cette version")}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
