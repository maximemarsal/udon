import { notify } from "./store";
import { t } from "../i18n";

/**
 * Puts a text on the clipboard, and a piece of HTML with it when there is one, for the applications
 * that take it. Says whether it worked. The copy command comes first: unlike the clipboard API, it
 * also works over plain HTTP, which is how a self-hosted instance is often reached on a local network.
 */
export async function writeClipboard(text: string, html?: string): Promise<boolean> {
  let written = false;
  const write = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    if (html !== undefined) event.clipboardData.setData("text/html", html);
    event.clipboardData.setData("text/plain", text);
    // Before the text under the caret, which would otherwise put its own selection there.
    event.preventDefault();
    event.stopImmediatePropagation();
    written = true;
  };
  document.addEventListener("copy", write, true);
  try {
    document.execCommand("copy");
  } catch {
    // Refused by the browser: the clipboard API below gets its chance.
  } finally {
    document.removeEventListener("copy", write, true);
  }
  if (written) return true;
  try {
    if (html === undefined) await navigator.clipboard.writeText(text);
    else {
      await navigator.clipboard.write([
        new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([text], { type: "text/plain" }) }),
      ]);
    }
    return true;
  } catch {
    return false;
  }
}

/** Copies a text and says so, or says that the browser refused. */
export function copyText(text: string, done: string): void {
  void writeClipboard(text).then((copied) => notify(copied ? done : t("La copie a été refusée par le navigateur.")));
}
