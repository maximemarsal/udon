import { SYNCED_BLOCK, syncedFragment, type ID } from "@app/shared";
import { Extension, mergeAttributes, Node, type Editor } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { ArrowUpRight, Copy, GripVertical, MoreHorizontal, RefreshCw, Trash2, Unlink } from "lucide-react";
import { Popover } from "radix-ui";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { t } from "../../../i18n";
import { borrowPageDoc, type BorrowedDoc, type BorrowedStatus, type PageDoc } from "../../../lib/collab";
import { useCanEdit } from "../../../lib/hooks";
import { writeClipboard } from "../../../lib/clipboard";
import { notify } from "../../../lib/store";
import { cx, panel, Spinner } from "../../../ui";
import { useJustInserted } from "../blocks";
import { pageContextOf, useEditable } from "../context";
import { MenuRow } from "../menus/toolbar";
import { pageLinkProps, titleOf, useLinkedPage } from "../pages";
import { dataAttr, textOf } from "./attrs";
import { contained } from "./contained";

const HTML_TYPE = "synced-block";
/** Events of the body that still concern a synced block: a block being dragged over it, or dropped next to it. */
const BODY_EVENTS = ["dragenter", "dragover", "dragleave", "drop", "dragend"];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const isGrip = (target: EventTarget | null) => target instanceof Element && target.closest("[data-drag-handle]") !== null;
const inContent = (target: EventTarget | null) => target instanceof Element && target.closest(".synced-block-content") !== null;

/** The text shown by the synced block at a position of the body, once it is on screen. */
function contentAt(view: EditorView, pos: number): Editor | null {
  const block = view.nodeDOM(pos);
  const text = block instanceof HTMLElement ? block.querySelector<HTMLElement & { editor?: Editor }>(".ProseMirror") : null;
  return text?.editor ?? null;
}

/**
 * A block whose content is the same wherever it is pasted, and can be edited from any of those
 * places. The block only names where the content is kept: a fragment of the document of the page
 * it was created in (see `syncedFragment`). Reading or writing it is reading or writing that page.
 */
export const SyncedBlock = Node.create({
  name: SYNCED_BLOCK,
  group: "block",
  atom: true,
  draggable: true,

  extendNodeSchema(extension) {
    // The body shows where a dragged block would land, except over the content: that text shows it itself.
    return extension.name === SYNCED_BLOCK ? { disableDropCursor: (_view: unknown, _pos: unknown, event: DragEvent) => inContent(event.target) } : {};
  },

  addAttributes() {
    return { pageId: dataAttr("pageId"), blockId: dataAttr("blockId") };
  },

  parseHTML() {
    return [{ tag: `div[data-type="${HTML_TYPE}"]` }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes({ "data-type": HTML_TYPE }, HTMLAttributes)];
  },

  addKeyboardShortcuts() {
    // With the block selected, the arrows go on into its content instead of jumping over it.
    const enter = (edge: "start" | "end") => () => {
      const { selection } = this.editor.state;
      if (!(selection instanceof NodeSelection) || selection.node.type !== this.type) return false;
      return contentAt(this.editor.view, selection.from)?.commands.focus(edge) ?? false;
    };
    return { ArrowDown: enter("start"), ArrowUp: enter("end"), Enter: enter("end") };
  },

  addProseMirrorPlugins() {
    const type = this.type;
    return [
      new Plugin({
        key: new PluginKey("syncedBlockTyping"),
        props: {
          // What is typed with the block selected is written in it. Left to the body, it would replace
          // the block: that is how it would vanish when typing right after inserting it, before its text is on screen.
          handleTextInput: (view, _from, _to, text) => {
            const { selection } = view.state;
            if (!(selection instanceof NodeSelection) || selection.node.type !== type) return false;
            // A copy that can only be read takes nothing: the server would refuse it after it showed.
            const content = contentAt(view, selection.from);
            if (!content?.isEditable) return true;
            content
              .chain()
              .focus("end")
              .command(({ tr }) => Boolean(tr.insertText(text)))
              .run();
            return true;
          },
        },
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(contained(SyncedBlockView), {
      // The content is a text of its own: what is typed or clicked in it is none of the body's business.
      // The body only moves the block (from its grip) and receives what is dropped around it.
      stopEvent: ({ event }) => (event.type === "dragstart" ? !isGrip(event.target) : !BODY_EVENTS.includes(event.type)),
    });
  },
});

/**
 * In the content of a synced block, the arrows leave by the first and the last line, as they
 * would between two blocks of the body.
 */
export const LeaveAtEdges = Extension.create<{ leave(direction: -1 | 1): void }>({
  name: "leaveAtEdges",
  // After the menus opened by typing, which use the same keys while they are open.
  priority: 50,
  addOptions: () => ({ leave: () => {} }),
  addKeyboardShortcuts() {
    const at = (direction: -1 | 1) => () => {
      const { state, view } = this.editor;
      if (!state.selection.empty) return false;
      const edge = direction < 0 ? Selection.atStart(state.doc) : Selection.atEnd(state.doc);
      if (!state.selection.$head.sameParent(edge.$head) || !view.endOfTextblock(direction < 0 ? "up" : "down")) return false;
      this.options.leave(direction);
      return true;
    };
    return { ArrowUp: at(-1), ArrowDown: at(1) };
  },
});


const noSubscription = () => () => {};

/**
 * The document of another page, opened for as long as a block shows a part of it. A page that was
 * refused is asked for again when it turns up among the pages this person can read.
 */
function useBorrowedDoc(pageId: ID | null, readable: boolean): { doc: PageDoc | null; status: BorrowedStatus } {
  const [borrowed, setBorrowed] = useState<BorrowedDoc | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!pageId) return;
    const next = borrowPageDoc(pageId);
    setBorrowed(next);
    return () => {
      next.release();
      setBorrowed(null);
    };
  }, [pageId, attempt]);
  const status = useSyncExternalStore(borrowed?.subscribe ?? noSubscription, () => borrowed?.status() ?? "loading");
  const refused = useRef(false);
  refused.current = status === "denied";
  useEffect(() => {
    if (readable && refused.current) setAttempt((count) => count + 1);
  }, [readable]);
  return { doc: borrowed?.doc ?? null, status };
}

function SyncedBlockView({ node, editor, getPos, selected }: ReactNodeViewProps) {
  const originId = textOf(node.attrs.pageId);
  const blockId = textOf(node.attrs.blockId);
  const valid = UUID.test(originId) && UUID.test(blockId);
  const host = pageContextOf(editor);
  const NestedText = host.NestedText;
  const local = originId === host.pageId;

  const hostEditable = useEditable(editor);
  const inserted = useJustInserted(node);
  const origin = useLinkedPage(valid && !local ? originId : null);
  const borrowed = useBorrowedDoc(valid && !local ? originId : null, origin.page !== undefined);
  const canEditOrigin = useCanEdit(origin.page);
  const content = useRef<Editor | null>(null);
  const onEditor = useCallback((next: Editor | null) => {
    content.current = next;
  }, []);
  const [menu, setMenu] = useState(false);

  const doc = local ? host.doc : borrowed.doc;
  const status: BorrowedStatus = !valid ? "denied" : local ? "ready" : borrowed.status;

  const position = () => {
    const pos = getPos();
    return pos === undefined ? null : pos;
  };

  const copy = async () => {
    const html = `<div data-type="${HTML_TYPE}" data-page-id="${originId}" data-block-id="${blockId}"></div>`;
    const copied = await writeClipboard(content.current?.getText() ?? "", html);
    notify(copied ? t("Bloc copié. Collez-le dans une autre page : il y restera synchronisé.") : t("Le navigateur a refusé l'accès au presse-papiers."));
  };

  /** Leaves here an ordinary copy of the content, which no longer follows the other places. */
  const unsync = () => {
    const pos = position();
    const blocks = content.current?.getJSON().content;
    if (pos === null || !blocks) return;
    editor.chain().focus().insertContentAt({ from: pos, to: pos + node.nodeSize }, blocks).run();
  };

  const remove = () => {
    const pos = position();
    if (pos !== null) editor.chain().focus().deleteRange({ from: pos, to: pos + node.nodeSize }).run();
  };

  /** The caret leaves the content by its first or last line and goes on in the body. */
  const leave = useCallback(
    (direction: -1 | 1) => {
      const pos = getPos();
      if (pos === undefined) return;
      const { doc: body } = editor.state;
      const next = Selection.findFrom(body.resolve(direction < 0 ? pos : pos + node.nodeSize), direction, true);
      if (next) editor.chain().focus().setTextSelection(next.from).run();
    },
    [editor, getPos, node.nodeSize],
  );

  return (
    <NodeViewWrapper
      className={cx("synced-block", selected && "is-selected", menu && "is-open")}
      data-status={status}
      // The handle of the body has nothing to hold here: the blocks of the content have their own.
      onMouseEnter={() => editor.commands.setMeta("hideDragHandle", true)}
    >
      {(hostEditable || !local) && (
        <div className="synced-block-bar" contentEditable={false}>
          {hostEditable && (
            <button type="button" draggable data-drag-handle aria-label={t("Déplacer le bloc synchronisé")} title={t("Glisser pour déplacer")} className="synced-block-tool cursor-grab">
              <GripVertical className="size-3.5" />
            </button>
          )}
          <span className="flex items-center gap-1 px-1">
            <RefreshCw className="size-3" />
            {local ? t("Bloc synchronisé") : t("Copie synchronisée")}
          </span>
          {!local && origin.page && (
            <a {...pageLinkProps(origin.page.id)} className="synced-block-tool max-w-40" title={t("Ouvrir la page d'origine : {title}", { title: titleOf(origin.page) })}>
              <span className="truncate">{titleOf(origin.page)}</span>
              <ArrowUpRight className="size-3 flex-none" />
            </a>
          )}
          {status === "ready" && (
            <button type="button" className="synced-block-tool" title={t("Copier pour coller ailleurs un bloc qui reste synchronisé")} onClick={() => void copy()}>
              <Copy className="size-3" />
              {t("Copier et synchroniser")}
            </button>
          )}
          {hostEditable && (
            <Popover.Root open={menu} onOpenChange={setMenu}>
              <Popover.Trigger asChild>
                <button type="button" className="synced-block-tool" aria-label={t("Menu du bloc synchronisé")} aria-haspopup="menu">
                  <MoreHorizontal className="size-3.5" />
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content side="bottom" align="end" sideOffset={4} className={cx(panel, "w-56 p-1")} role="menu" onClick={() => setMenu(false)}>
                  {status === "ready" && (
                    <MenuRow icon={<Unlink className="size-4 text-muted" />} onClick={unsync}>
                      {t("Désynchroniser")}
                    </MenuRow>
                  )}
                  <MenuRow danger icon={<Trash2 className="size-4" />} onClick={remove}>
                    {t("Supprimer")}
                  </MenuRow>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          )}
        </div>
      )}
      {status === "denied" ? (
        <div className="block-empty" role="status">
          <RefreshCw className="size-4" />
          {t("Ce bloc est synchronisé avec une page qui n'existe plus, ou à laquelle vous n'avez pas accès.")}
        </div>
      ) : status === "loading" || !doc || !NestedText ? (
        <div className="flex h-9 items-center gap-2 text-sm text-muted" role="status">
          <Spinner /> {t("Chargement du bloc synchronisé…")}
        </div>
      ) : (
        <div className="synced-block-content">
          <NestedText
            key={`${originId}:${blockId}`}
            pageId={originId}
            doc={doc}
            field={syncedFragment(blockId)}
            editable={local ? hostEditable : canEditOrigin}
            commentable={local}
            autoFocus={inserted}
            onEditor={onEditor}
            onLeave={leave}
          />
        </div>
      )}
    </NodeViewWrapper>
  );
}
