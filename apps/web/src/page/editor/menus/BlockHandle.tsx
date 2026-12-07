import type { Editor } from "@tiptap/core";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { ChevronLeft, ChevronRight, Columns2, CopyPlus, GripVertical, Palette, Plus, Repeat2, Trash2, Ungroup } from "lucide-react";
import { Popover } from "radix-ui";
import { useRef, useState } from "react";
import { t } from "../../../i18n";
import { cx, panel } from "../../../ui";
import { COLORABLE } from "../block-color";
import { BlockSelection, duplicateBlocks, selectBlocks, selectedBlocks, type BlockRange } from "../block-selection";
import { isColorId, type ColorId } from "../colors";
import { MAX_COLUMNS } from "../nodes/columns";
import { BLOCK_KINDS, turnInto, TURNABLE } from "../turn-into";
import { ColorRows, MenuRow } from "./toolbar";

interface Target {
  node: ProseMirrorNode;
  pos: number;
}

// Both must keep their identity: the handle is rebuilt whenever one of them changes.
const POSITION = { placement: "left-start", strategy: "absolute" } as const;
// Blocks inside lists, callouts, toggles and columns get their own handle. The parts that only
// give those containers their shape are never moved on their own.
const STRUCTURE = new Set(["detailsSummary", "detailsContent", "column"]);
const NESTED = { rules: [{ id: "structure", evaluate: ({ node }: { node: ProseMirrorNode }) => (STRUCTURE.has(node.type.name) ? 1000 : 0) }] };

/** How far down the handle sits to line up with the first line of each kind of block. */
const OFFSETS: Record<string, number> = { heading1: 8, heading2: 5, heading3: 3 };

type Panel = "main" | "turn" | "color";

/**
 * The handle shown beside the block under the pointer: drag it to move the block, click it for
 * the menu of the block, and use "+" to add a block below.
 */
export function BlockHandle({ editor }: { editor: Editor }) {
  const [target, setTarget] = useState<Target | null>(null);
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<Panel>("main");
  const isOpen = useRef(false);

  /**
   * The blocks the handle acts on: every selected block when its own is one of them, otherwise its
   * own, found again in case the page changed since the pointer came over it.
   */
  const scope = (): BlockRange | null => {
    const pos = locate(editor, target);
    if (pos === null || !target) return null;
    const own = { from: pos, to: pos + target.node.nodeSize };
    const { selection } = editor.state;
    return selection instanceof BlockSelection && selection.from <= own.from && own.to <= selection.to ? { from: selection.from, to: selection.to } : own;
  };

  const toggle = (next: boolean) => {
    isOpen.current = next;
    setOpen(next);
    setShown("main");
    // While its menu is open the handle stays on its block, whatever the pointer does.
    editor.commands.setMeta("lockDragHandle", next);
    const range = next ? scope() : null;
    if (range) selectBlocks(editor, range);
  };

  /** Shift and a click: everything from what is selected to this block becomes selected. */
  const extendTo = () => {
    const own = scope();
    const current = selectedBlocks(editor.state);
    if (own) selectBlocks(editor, current ? { from: Math.min(current.from, own.from), to: Math.max(current.to, own.to) } : own);
    editor.view.focus();
  };

  /** Runs an action of the menu on the blocks it stands for. */
  const act = (action: (range: BlockRange) => void) => () => {
    const range = scope();
    toggle(false);
    if (range) action(range);
  };

  const addBelow = () => {
    const pos = locate(editor, target);
    if (pos === null || !target) return;
    const { node } = target;
    const empty = node.type.name === "paragraph" && node.content.size === 0;
    editor
      .chain()
      .command(({ tr, state }) => {
        if (empty) {
          tr.setSelection(TextSelection.create(tr.doc, pos + 1));
          return true;
        }
        const $pos = tr.doc.resolve(pos);
        const paragraph = state.schema.nodes.paragraph!;
        // Next to a list item, the new block is another item.
        const added = $pos.parent.canReplaceWith($pos.index() + 1, $pos.index() + 1, paragraph) ? paragraph.create() : node.type.createAndFill();
        if (!added) return false;
        tr.insert(pos + node.nodeSize, added);
        tr.setSelection(TextSelection.near(tr.doc.resolve(pos + node.nodeSize + 1)));
        return true;
      })
      .focus()
      .insertContent("/")
      .run();
  };

  const type = target?.node.type.name ?? "";
  // What the menu offers depends on every block it acts on, read when it opens.
  const range = open ? scope() : null;
  const blocks = (range && BlockSelection.of(editor.state.doc, range)?.blocks) || [];
  const single = blocks.length === 1 ? blocks[0]! : null;
  const colorable = blocks.filter(({ node }) => COLORABLE.includes(node.type.name));
  const shared = (name: "color" | "background") => {
    const values = new Set(colorable.map(({ node }) => (isColorId(node.attrs[name]) ? (node.attrs[name] as ColorId) : null)));
    return values.size === 1 ? [...values][0]! : null;
  };
  const setColor = (name: "color" | "background") => (value: ColorId | null) =>
    act((scoped) =>
      editor
        .chain()
        .command(({ tr }) => {
          for (const { node, pos } of BlockSelection.of(tr.doc, scoped)?.blocks ?? []) {
            if (COLORABLE.includes(node.type.name)) tr.setNodeMarkup(pos, undefined, { ...node.attrs, [name]: value });
          }
          return true;
        })
        .run(),
    )();

  return (
    <DragHandle
      editor={editor}
      nested={NESTED}
      computePositionConfig={POSITION}
      className="block-handle"
      onNodeChange={({ node, pos }) => {
        if (!isOpen.current) setTarget(node ? { node, pos } : null);
      }}
    >
      <div className="flex items-center" style={{ marginTop: OFFSETS[type === "heading" ? `heading${target?.node.attrs.level}` : type] ?? 3 }}>
        <button type="button" aria-label={t("Ajouter un bloc en dessous")} title={t("Ajouter un bloc en dessous")} className="block-handle-button" onClick={addBelow}>
          <Plus className="size-4" />
        </button>
        <Popover.Root open={open} onOpenChange={toggle}>
          <Popover.Anchor asChild>
            <button
              type="button"
              aria-label={t("Déplacer le bloc, ou ouvrir son menu")}
              title={t("Glisser pour déplacer, cliquer pour le menu")}
              aria-haspopup="menu"
              aria-expanded={open}
              className="block-handle-button cursor-grab"
              onClick={(event) => (event.shiftKey ? extendTo() : toggle(!open))}
            >
              <GripVertical className="size-4" />
            </button>
          </Popover.Anchor>
          <Popover.Portal>
            <Popover.Content
              side="bottom"
              align="start"
              sideOffset={4}
              className={cx(panel, "max-h-[70vh] w-56 overflow-y-auto p-1")}
              role="menu"
              // The keyboard goes back to the text, where the blocks are still selected: Delete or Mod-D act on them.
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                editor.view.focus();
              }}
            >
              {shown === "main" && (
                <>
                  {blocks.some(({ node }) => TURNABLE.has(node.type.name)) && (
                    <MenuRow icon={<Repeat2 className="size-4 text-muted" />} trailing={<ChevronRight className="size-4 text-faint" />} onClick={() => setShown("turn")}>
                      {t("Transformer en")}
                    </MenuRow>
                  )}
                  {colorable.length > 0 && (
                    <MenuRow icon={<Palette className="size-4 text-muted" />} trailing={<ChevronRight className="size-4 text-faint" />} onClick={() => setShown("color")}>
                      {t("Couleur")}
                    </MenuRow>
                  )}
                  {single?.node.type.name === "columnList" && (
                    <>
                      <MenuRow icon={<Columns2 className="size-4 text-muted" />} disabled={single.node.childCount >= MAX_COLUMNS} onClick={act(({ from }) => addColumn(editor, from))}>
                        {t("Ajouter une colonne")}
                      </MenuRow>
                      <MenuRow icon={<Ungroup className="size-4 text-muted" />} onClick={act(({ from }) => dissolveColumns(editor, from))}>
                        {t("Défaire les colonnes")}
                      </MenuRow>
                    </>
                  )}
                  <MenuRow icon={<CopyPlus className="size-4 text-muted" />} onClick={act((scoped) => duplicateBlocks(editor, scoped))}>
                    {t("Dupliquer")}
                  </MenuRow>
                  <MenuRow danger icon={<Trash2 className="size-4" />} onClick={act((scoped) => editor.chain().focus().deleteRange(scoped).run())}>
                    {t("Supprimer")}
                  </MenuRow>
                </>
              )}
              {shown !== "main" && (
                <MenuRow icon={<ChevronLeft className="size-4 text-muted" />} onClick={() => setShown("main")}>
                  {t("Retour")}
                </MenuRow>
              )}
              {shown === "turn" &&
                BLOCK_KINDS.map((kind) => (
                  <MenuRow key={kind.id} icon={<kind.icon className="size-4 text-muted" strokeWidth={1.75} />} onClick={act((scoped) => turnInto(editor, kind, scoped))}>
                    {kind.label}
                  </MenuRow>
                ))}
              {shown === "color" && <ColorRows text={shared("color")} background={shared("background")} onText={setColor("color")} onBackground={setColor("background")} />}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
    </DragHandle>
  );
}

/**
 * Where the block is now. Positions go stale as soon as someone else edits the page, but a block
 * that did not change keeps its identity: it is looked for where it was, then anywhere.
 */
function locate(editor: Editor, target: Target | null): number | null {
  if (!target) return null;
  const { doc } = editor.state;
  if (target.pos >= 0 && target.pos < doc.content.size && doc.nodeAt(target.pos) === target.node) return target.pos;
  let found: number | null = null;
  doc.descendants((node, pos) => {
    if (node === target.node) found = pos;
    return found === null;
  });
  return found;
}

function addColumn(editor: Editor, pos: number): void {
  const columns = editor.state.doc.nodeAt(pos);
  const column = editor.schema.nodes.column!.createAndFill();
  if (columns && column) editor.chain().command(({ tr }) => Boolean(tr.insert(pos + columns.nodeSize - 1, column))).run();
}

/** Replaces the columns by their content, one column after the other. */
function dissolveColumns(editor: Editor, pos: number): void {
  const columns = editor.state.doc.nodeAt(pos);
  if (!columns) return;
  let content = Fragment.empty;
  columns.forEach((column) => {
    content = content.append(column.content);
  });
  editor.chain().focus().command(({ tr }) => Boolean(tr.replaceWith(pos, pos + columns.nodeSize, content))).run();
}
