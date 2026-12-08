import type { Inverse, Op } from "@app/shared";

/** Which way a change goes: taken back, or done again after being taken back. */
export type Direction = "undo" | "redo";

interface Entry {
  /** The operations that take the change back, in the order they apply. */
  ops: Op[];
  /** The transactions the change was sent in: if the server refuses one, there is nothing to take back. */
  txIds: Set<string>;
  /** Names the value a run of edits writes, so that typing a title is undone as one change. */
  key: string | null;
  at: number;
}

/** How many changes can be undone in a row. */
const LIMIT = 100;
/** Edits of the same value closer than this to each other are one change. */
const RUN_MS = 1_000;

/**
 * What the person can undo and redo in this tab, most recent last. One action is one change, even
 * when it is sent in several transactions: everything recorded in the same moment of work (before
 * the browser gets back to the person) is taken back together.
 */
export function createHistory(now: () => number = () => Date.now()) {
  const stacks: Record<Direction, Entry[]> = { undo: [], redo: [] };
  /** The change still taking in what this moment of work does, and where it went. */
  let open: { entry: Entry; direction: Direction } | null = null;

  const close = () => void (open = null);

  return {
    /**
     * Records how to take back what a transaction just did on screen. `origin` says why it was made:
     * by the person, or by undoing or redoing, whose own taking back goes to the other side.
     */
    record(origin: "change" | Direction, txId: string | null, inverse: Inverse, key: string | null = null): void {
      const direction: Direction = origin === "undo" ? "redo" : "undo";
      // Something new was done: what was undone before it can no longer be done again on top of it.
      if (origin === "change") stacks.redo = [];
      if (!inverse.complete || inverse.ops.length === 0) return;
      const txIds = new Set(txId ? [txId] : []);
      if (open?.direction === direction) {
        // Later in the same action: taken back first.
        open.entry.ops = [...inverse.ops, ...open.entry.ops];
        for (const id of txIds) open.entry.txIds.add(id);
        open.entry.key = null;
        return;
      }
      const stack = stacks[direction];
      const top = stack.at(-1);
      if (origin === "change" && key !== null && top?.key === key && now() - top.at < RUN_MS) {
        // The same value, edited again: undoing goes back to before the first edit of the run.
        top.at = now();
        for (const id of txIds) top.txIds.add(id);
        return;
      }
      const entry: Entry = { ops: inverse.ops, txIds, key, at: now() };
      stack.push(entry);
      if (stack.length > LIMIT) stack.shift();
      open = { entry, direction };
      queueMicrotask(close);
    },

    /** Takes the most recent change that can go this way, and the operations that make it go. */
    take(direction: Direction): Op[] | null {
      close();
      return stacks[direction].pop()?.ops ?? null;
    },

    /** The server refused a transaction: what it did never happened, and there is nothing to take back. */
    forget(txId: string): void {
      for (const direction of ["undo", "redo"] as const) {
        stacks[direction] = stacks[direction].filter((entry) => !entry.txIds.has(txId));
      }
      if (open?.entry.txIds.has(txId)) close();
    },

    clear(): void {
      stacks.undo = [];
      stacks.redo = [];
      close();
    },

    size(direction: Direction): number {
      return stacks[direction].length;
    },
  };
}

/** What a single edit writes, when it writes one value that may be edited again right away. */
export function runKey(ops: Op[]): string | null {
  if (ops.length !== 1) return null;
  const op = ops[0]!;
  const keys = (value: object | undefined) => Object.keys(value ?? {}).sort().join(",");
  switch (op.type) {
    case "page.update":
      // Each setting of the format is undone on its own: two toggles in a row are two changes.
      return `page:${op.id}:${keys(op.patch)}:${keys(op.patch.format)}`;
    case "page.setProps":
      return `props:${op.id}:${keys(op.props)}`;
    case "view.update":
      return op.patch.viewType === undefined ? `view:${op.id}:${keys(op.patch)}:${keys(op.patch.config)}` : null;
    case "property.update":
      return op.patch.propertyType === undefined ? `property:${op.id}:${keys(op.patch)}:${keys(op.patch.config)}` : null;
    default:
      return null;
  }
}
