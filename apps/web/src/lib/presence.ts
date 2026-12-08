import type { CellEditor, ID } from "@app/shared";
import { useMemo } from "react";
import { create } from "zustand";

interface Presence {
  /** Per database channel, the others editing one of its values, as the server last listed them. */
  byChannel: Record<string, CellEditor[]>;
  /** The same, by row, for the lines and the fields that ask. Someone in two tabs on one value counts once. */
  byRow: Map<ID, CellEditor[]>;
}

/**
 * Who else is editing which value of a database. Kept apart from the records: it changes on its
 * own rhythm, and each line of a table listens to it.
 */
export const usePresence = create<Presence>(() => ({ byChannel: {}, byRow: new Map() }));

function indexed(byChannel: Record<string, CellEditor[]>): Map<ID, CellEditor[]> {
  const byRow = new Map<ID, CellEditor[]>();
  for (const editors of Object.values(byChannel)) {
    for (const editor of editors) {
      const list = byRow.get(editor.rowId);
      if (!list) byRow.set(editor.rowId, [editor]);
      else if (!list.some((known) => known.userId === editor.userId && known.propId === editor.propId)) list.push(editor);
    }
  }
  return byRow;
}

/** Takes the list the server sent for a channel. The person's own edits, from any of their tabs, are left out. */
export function setEditors(channel: string, editors: CellEditor[], self: ID | undefined): void {
  const others = editors.filter((editor) => editor.userId !== self);
  const { byChannel } = usePresence.getState();
  if (others.length === 0 && !byChannel[channel]) return;
  const { [channel]: _replaced, ...rest } = byChannel;
  const next = others.length > 0 ? { ...rest, [channel]: others } : rest;
  usePresence.setState({ byChannel: next, byRow: indexed(next) });
}

/** Forgets what was known of one channel, or of all of them: no longer followed, or the connection is down. */
export function clearEditors(channel?: string): void {
  if (channel !== undefined) return setEditors(channel, [], undefined);
  if (Object.keys(usePresence.getState().byChannel).length > 0) usePresence.setState({ byChannel: {}, byRow: new Map() });
}

const NOBODY: CellEditor[] = [];

/** The others editing a value of one row right now. */
export function useRowEditors(rowId: ID): CellEditor[] {
  return usePresence((state) => state.byRow.get(rowId) ?? NOBODY);
}

/** The others editing one value right now. */
export function useCellEditors(rowId: ID, propId: ID): CellEditor[] {
  const editors = useRowEditors(rowId);
  return useMemo(() => (editors === NOBODY ? NOBODY : editors.filter((editor) => editor.propId === propId)), [editors, propId]);
}
