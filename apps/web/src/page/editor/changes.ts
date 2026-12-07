import { isChangeOrigin } from "@tiptap/extension-collaboration";
import type { Transaction } from "@tiptap/pm/state";
import { AttrStep } from "@tiptap/pm/transform";

/** Past this many steps (a whole page turned into something else), the whole page counts as changed. */
const MANY_STEPS = 64;

/**
 * Where a transaction changed the document, as ranges of the document it leaves. What a plugin
 * derives from the blocks is then redone for those ranges only, not for the whole page.
 * A change of attributes alone (a heading's level, a code block's language) moves nothing, yet
 * counts: its block is among the ranges.
 */
export function changedRanges(tr: Transaction): [number, number][] {
  const size = tr.doc.content.size;
  if (tr.steps.length > MANY_STEPS) return [[0, size]];
  const ranges: [number, number][] = [];
  tr.steps.forEach((step, index) => {
    const after = tr.mapping.slice(index + 1);
    const add = (from: number, to: number) => ranges.push([Math.min(after.map(from, -1), size), Math.min(after.map(to, 1), size)]);
    if (step instanceof AttrStep) {
      const node = tr.docs[index]?.nodeAt(step.pos);
      add(step.pos, step.pos + (node?.nodeSize ?? 1));
    } else tr.mapping.maps[index]?.forEach((_oldStart, _oldEnd, newStart, newEnd) => add(newStart, newEnd));
  });
  return ranges;
}

/**
 * Whether a transaction comes from someone else, through the shared document. A transaction a
 * plugin adds in answer to such a change (a selection put back, a table fixed) counts as theirs too.
 */
export function fromElsewhere(tr: Transaction): boolean {
  const root = (tr.getMeta("appendedTransaction") as Transaction | undefined) ?? tr;
  return isChangeOrigin(root);
}
