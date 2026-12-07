import type { FileRef } from "@app/shared";
import { locale, t, translateRemote } from "../i18n";
import { api, ApiError, NetworkError } from "./api";
import { useStore } from "./store";

export const MAX_FILE_BYTES = 50 * 1024 * 1024;

/** Sends a file to the server and returns where it now lives. Throws with a message fit to show. */
export async function uploadFile(file: File): Promise<FileRef> {
  const workspace = useStore.getState().workspace;
  if (!workspace) throw new ApiError(401, t("Connexion requise."));
  if (file.size > MAX_FILE_BYTES) throw new ApiError(413, t("Ce fichier dépasse la taille maximale de 50 Mo."));
  const form = new FormData();
  form.append("file", file);
  let response: Response;
  try {
    response = await fetch(`/api/workspaces/${workspace.id}/files`, { method: "POST", credentials: "same-origin", body: form });
  } catch {
    throw new NetworkError();
  }
  const data = (await response.json().catch(() => null)) as { file?: FileRef; error?: string } | null;
  if (!response.ok || !data?.file) throw new ApiError(response.status, data?.error === undefined ? t("L'envoi du fichier a échoué.") : translateRemote(data.error));
  return data.file;
}

/** Brings the PDF found at an address onto the server, where a page can show it. */
export async function importPdf(url: string): Promise<FileRef> {
  const workspace = useStore.getState().workspace;
  if (!workspace) throw new ApiError(401, t("Connexion requise."));
  const { file } = await api<{ file: FileRef }>("POST", `/api/workspaces/${workspace.id}/files/import`, { url });
  return file;
}

export function formatBytes(size: number): string {
  if (size < 1024) return t("{size} o", { size });
  if (size < 1024 * 1024) return t("{size} Ko", { size: Math.round(size / 1024) });
  return t("{size} Mo", { size: (size / (1024 * 1024)).toLocaleString(locale, { maximumFractionDigits: 1 }) });
}

export function isImage(file: Pick<FileRef, "mime">): boolean {
  return /^image\/(png|jpeg|gif|webp|avif)$/.test(file.mime);
}
