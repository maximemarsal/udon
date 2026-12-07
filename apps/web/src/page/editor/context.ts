import type { ID } from "@app/shared";
import { Extension, type Editor } from "@tiptap/core";
import { useSyncExternalStore, type ComponentType } from "react";
import type { PageDoc } from "../../lib/collab";

/** What a synced block needs to show its content: a text of its own, written in a fragment of a page document. */
export interface NestedTextProps {
  /** The page whose document holds the content: sub-pages and files created in it belong there. */
  pageId: ID;
  doc: PageDoc;
  field: string;
  editable: boolean;
  /** Whether passages can be commented: only where the discussions of that page are on screen. */
  commentable: boolean;
  autoFocus: boolean;
  /** Hands over the editor of the content, and null when it goes away. */
  onEditor(editor: Editor | null): void;
  /** The caret goes past the first line (-1) or the last one (1): it continues in the text around. */
  onLeave(direction: -1 | 1): void;
}

interface PageContextStorage {
  pageId: ID;
  doc: PageDoc;
  /** The component that edits a text inside this one, or null in a text that is itself inside another. */
  NestedText: ComponentType<NestedTextProps> | null;
}

declare module "@tiptap/core" {
  interface Storage {
    pageContext: PageContextStorage;
  }
}

/**
 * Lets blocks know where they are: which page (a sub-page or a database is created inside that
 * page) and which document, whose connection a synced block of the same page reuses.
 */
export const PageContext = Extension.create<PageContextStorage, PageContextStorage>({
  name: "pageContext",
  addStorage() {
    return { ...this.options };
  },
});

export function pageIdOf(editor: Editor): ID {
  return editor.storage.pageContext.pageId;
}

export function pageContextOf(editor: Editor): PageContextStorage {
  return editor.storage.pageContext;
}

/**
 * Whether the page can be edited, followed live: the right to edit may be taken away, or given,
 * while the page is open, and every block must then show or hide its controls.
 */
export function useEditable(editor: Editor): boolean {
  return useSyncExternalStore(
    (notify) => {
      editor.on("update", notify);
      return () => void editor.off("update", notify);
    },
    () => editor.isEditable,
  );
}
