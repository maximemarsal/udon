import type { EditorState } from "@tiptap/pm/state";
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from "@tiptap/y-tiptap";

/**
 * Follows a place of the text while someone else writes: a position noted before a request, or
 * while a popover is open, would point elsewhere once others have written above it.
 * Returns where the place is now, or null when the text around it was removed.
 */
export function follow(editor: { state: EditorState; isDestroyed: boolean }, pos: number): () => number | null {
  const binding = ySyncPluginKey.getState(editor.state)?.binding;
  // Without a shared document (never the case in a page), only this editor changes the text.
  if (!binding) return () => (editor.isDestroyed || pos > editor.state.doc.content.size ? null : pos);
  const place = absolutePositionToRelativePosition(pos, binding.type, binding.mapping);
  return () => (editor.isDestroyed ? null : relativePositionToAbsolutePosition(binding.doc, binding.type, place, binding.mapping));
}
