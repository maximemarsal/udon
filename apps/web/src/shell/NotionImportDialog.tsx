import type { ID } from "@app/shared";
import { FileArchive } from "lucide-react";
import { Dialog } from "radix-ui";
import { useRef, useState } from "react";
import { plural, t, translateRemote } from "../i18n";
import { notify, useStore } from "../lib/store";
import { router } from "../router";
import { Button, cx, panel } from "../ui";

interface Imported {
  pageId: ID;
  pages: number;
  databases: number;
  rows: number;
  files: number;
  /** Attachments left out: too large, or damaged in the archive. */
  skippedFiles: number;
}

/** The largest export the server takes, as it says in its own refusal. */
const MAX_BYTES = 1024 * 1024 * 1024;

type Progress = { phase: "sending"; done: number } | { phase: "converting" } | null;

/**
 * Sends a Notion export to the server, which brings it into the workspace in one go. The request
 * goes through XMLHttpRequest, the one way a browser reports how much of a large upload is sent.
 */
function send(workspaceId: ID, file: File, onProgress: (progress: Progress) => void): Promise<Imported> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", `/api/workspaces/${workspaceId}/import/notion?title=${encodeURIComponent(t("Import Notion"))}`);
    request.setRequestHeader("content-type", "application/zip");
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress({ phase: "sending", done: event.loaded / event.total });
    };
    request.upload.onload = () => onProgress({ phase: "converting" });
    request.onerror = () => reject(new Error(t("Serveur injoignable.")));
    request.onload = () => {
      let data: (Partial<Imported> & { error?: string }) | null = null;
      try {
        data = JSON.parse(request.responseText) as Partial<Imported> & { error?: string };
      } catch {
        // A proxy answered with something that is not ours: too large for it, most often.
      }
      if (request.status >= 200 && request.status < 300 && data?.pageId) resolve(data as Imported);
      else if (request.status === 413 && !data?.error) reject(new Error(t("Le serveur refuse un fichier aussi volumineux : voyez la limite de votre proxy.")));
      else if (request.status === 408 || request.status === 504) reject(new Error(t("L'envoi a pris trop de temps pour le serveur ou son proxy : réessayez avec une connexion plus rapide, ou exportez moins de pages à la fois.")));
      else reject(new Error(data?.error ? translateRemote(data.error) : t("Erreur {status}", { status: request.status })));
    };
    request.send(file);
  });
}

export function NotionImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const workspace = useStore((state) => state.workspace);
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<Progress>(null);
  const [error, setError] = useState<string | null>(null);
  const working = progress !== null;

  const start = async (file: File) => {
    if (!workspace) return;
    setError(null);
    if (file.size > MAX_BYTES) return setError(t("Cette archive dépasse la taille maximale de 1 Go."));
    setProgress({ phase: "sending", done: 0 });
    try {
      const imported = await send(workspace.id, file, setProgress);
      onOpenChange(false);
      notify(
        [
          plural(imported.pages, "{count} page importée", "{count} pages importées"),
          plural(imported.databases, "{count} base", "{count} bases"),
          plural(imported.rows, "{count} ligne", "{count} lignes"),
          plural(imported.files, "{count} fichier", "{count} fichiers"),
        ].join(", ") +
          "." +
          (imported.skippedFiles > 0
            ? ` ${plural(imported.skippedFiles, "{count} fichier laissé de côté (trop volumineux ou abîmé).", "{count} fichiers laissés de côté (trop volumineux ou abîmés).")}`
            : ""),
      );
      void router.navigate({ to: "/p/$pageId", params: { pageId: imported.pageId } });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("L'import a échoué."));
    } finally {
      setProgress(null);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !working && onOpenChange(next)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade-in fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content className={cx(panel, "fixed left-1/2 top-[15vh] w-[min(480px,calc(100vw-32px))] -translate-x-1/2 p-5")}>
          <Dialog.Title className="text-base font-semibold">{t("Importer depuis Notion")}</Dialog.Title>
          <Dialog.Description asChild>
            <div className="mt-2 space-y-2 text-muted">
              <p>{t("Dans Notion, ouvrez Paramètres, puis Exporter tout le contenu de l'espace (ou, sur une page, le menu ⋯ puis Exporter).")}</p>
              <p>{t("Choisissez le format « Markdown & CSV », avec les sous-pages et les fichiers, puis donnez ici le fichier ZIP reçu, tel quel.")}</p>
              <p>{t("Pages, bases avec leurs colonnes, images et fichiers arrivent dans une nouvelle page en haut de la barre latérale. Rien n'est modifié dans Notion.")}</p>
            </div>
          </Dialog.Description>

          {working ? (
            <div className="mt-4" role="status">
              <div className="text-sm">
                {progress.phase === "sending" ? t("Envoi de l'archive… {percent} %", { percent: Math.round(progress.done * 100) }) : t("Conversion des pages…")}
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-hover">
                <div
                  className={cx("h-full rounded-full bg-accent transition-[width]", progress.phase === "converting" && "animate-pulse")}
                  style={{ width: `${progress.phase === "sending" ? Math.round(progress.done * 100) : 100}%` }}
                />
              </div>
            </div>
          ) : null}
          {error ? (
            <p className="mt-3 text-sm text-danger" role="alert">
              {error}
            </p>
          ) : null}

          <div className="mt-5 flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button disabled={working}>{t("Annuler")}</Button>
            </Dialog.Close>
            <Button variant="primary" disabled={working} onClick={() => input.current?.click()}>
              <FileArchive className="size-4" /> {t("Choisir le fichier ZIP")}
            </Button>
          </div>
          <input
            ref={input}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void start(file);
            }}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
