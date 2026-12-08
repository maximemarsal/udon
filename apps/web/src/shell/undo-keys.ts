import { useEffect } from "react";
import { step } from "../lib/store";

/** Inputs nothing is typed into. */
const NOT_TYPED = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"]);

/** Whether the keys go to text being typed, which keeps its own history: the page body, a title, a cell being edited. */
function hasOwnHistory(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && !NOT_TYPED.has(target.type);
}

/**
 * ⌘Z / Ctrl+Z undoes the latest change to the workspace made in this tab, and ⌘⇧Z / Ctrl+Shift+Z or
 * Ctrl+Y does it again: values, rows, pages, properties and views. Where text is being typed, the
 * keys belong to that text.
 */
export function useUndoKeys(): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.isComposing || !(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      const direction = key === "z" ? (event.shiftKey ? "redo" : "undo") : key === "y" && event.ctrlKey && !event.shiftKey ? "redo" : null;
      if (!direction || hasOwnHistory(event.target)) return;
      event.preventDefault();
      step(direction);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
