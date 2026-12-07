import type { ID } from "@app/shared";
import type { EditorView } from "@tiptap/pm/view";
import { EditorContent, useEditor } from "@tiptap/react";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { t } from "../i18n";
import { openPageDoc, type PageDoc } from "../lib/collab";
import { colorOf } from "../lib/collab-state";
import { useResolvedThreads } from "../lib/comments";
import { useStore, VISITOR_ID } from "../lib/store";
import { openComments, useUi, type Peer } from "../lib/ui-state";
import { cx } from "../ui";
import type { NestedTextProps } from "./editor/context";
import { pageExtensions } from "./editor/extensions";
import { commentAt } from "./editor/marks/comment";
import { BlockHandle } from "./editor/menus/BlockHandle";
import { LinkPopover, type LinkTarget } from "./editor/menus/LinkPopover";
import { SelectionToolbar } from "./editor/menus/SelectionToolbar";
import { TableToolbar } from "./editor/menus/TableToolbar";
import { SuggestionMenu } from "./editor/suggestion-menu";
import { normalizeUrl } from "./editor/urls";

/** The body of a page: a collaborative document, merged live between everyone who has it open. */
export function Editor({ pageId, editable }: { pageId: ID; editable: boolean }) {
  const [doc, setDoc] = useState<PageDoc | null>(null);
  const [synced, setSynced] = useState(false);

  useEffect(() => {
    const opened = openPageDoc(pageId);
    const onSynced = () => setSynced(true);
    opened.provider.on("synced", onSynced);
    setDoc(opened);
    setSynced(opened.provider.isSynced);
    return () => {
      opened.provider.off("synced", onSynced);
      opened.destroy();
      setDoc(null);
      setSynced(false);
      useUi.setState({ peers: [] });
    };
  }, [pageId]);

  if (!doc) return <div className="h-40" />;
  return <Text key={pageId} pageId={pageId} doc={doc} synced={synced} editable={editable} />;
}

/** The content of a synced block: a text of its own inside the body, kept in the document of the page it was created in. */
function NestedText({ pageId, doc, editable, ...nested }: NestedTextProps) {
  return <Text pageId={pageId} doc={doc} synced editable={editable} nested={nested} />;
}

interface TextProps {
  pageId: ID;
  doc: PageDoc;
  synced: boolean;
  editable: boolean;
  /** Set for a text shown inside another one. */
  nested?: Omit<NestedTextProps, "pageId" | "doc" | "editable">;
}

/** Discussions of the page that are resolved, shared by the body with the texts nested in it. */
const ResolvedThreads = createContext<RefObject<ReadonlySet<ID>> | null>(null);

/** One editable text of a page document, with its menus: the body of the page, or the content of a synced block. */
function Text({ pageId, doc, synced, editable, nested }: TextProps) {
  // Null for a visitor reading a page published on the web: the stand-in the public page uses is not an account.
  const user = useStore((state) => (state.user?.id === VISITOR_ID ? null : state.user));
  const own = useRef<ReadonlySet<ID>>(NO_THREADS);
  const resolved = useContext(ResolvedThreads) ?? own;
  // Discussions belong to people with an account, and show where the page they are about is on screen.
  const discussed = Boolean(user) && (nested?.commentable ?? true);
  const [link, setLink] = useState<LinkTarget | null>(null);
  const field = nested?.field;
  // The editor is built once: it reaches what the block around it wants now through this.
  const latest = useRef(nested);
  latest.current = nested;

  const editor = useEditor(
    {
      editable,
      autofocus: nested?.autoFocus ?? false,
      extensions: pageExtensions({
        pageId,
        doc,
        user,
        field,
        NestedText: nested ? null : NestedText,
        onLeave: nested ? (direction) => latest.current?.onLeave(direction) : undefined,
      }),
      editorProps: {
        attributes: { class: "outline-none", "aria-label": nested ? t("Contenu du bloc synchronisé") : t("Contenu de la page") },
        handleClick(view, pos, event) {
          const target = event.target as HTMLElement;
          const threadId = discussed ? commentAt(target) : null;
          if (threadId && !resolved.current.has(threadId)) openComments(threadId);

          // Links drawn by a block (a bookmark, a file) open by themselves; while reading, so do links of the text.
          const anchor = target.closest("a");
          const href = anchor && writtenLink(view, anchor);
          if (!href || !view.editable) return false;
          if (event.metaKey || event.ctrlKey) {
            window.open(href, "_blank", "noopener,noreferrer");
            return true;
          }
          setLink({ href, pos, rect: anchor!.getBoundingClientRect() });
          return false;
        },
      },
    },
    [doc, user?.id, field],
  );

  // Access to a page can change while it is open: the editor follows without being rebuilt.
  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable);
  }, [editor, editable]);

  const onEditor = nested?.onEditor;
  useEffect(() => {
    if (!onEditor) return;
    onEditor(editor);
    return () => onEditor(null);
  }, [editor, onEditor]);

  // Who else has this page open.
  useEffect(() => {
    const awareness = doc.provider.awareness;
    if (!awareness || field) return;
    const update = () => {
      const peers = new Map<string, Peer>();
      // The server stamps each presence with who the connection is; only members are listed, under
      // the name the workspace knows them by.
      const { members } = useStore.getState();
      for (const [clientId, state] of awareness.getStates()) {
        const id = (state as { user?: Partial<Peer> }).user?.id;
        const member = typeof id === "string" ? members[id] : undefined;
        if (clientId !== awareness.clientID && member && member.userId !== user?.id) peers.set(member.userId, { id: member.userId, name: member.name, color: colorOf(member.userId) });
      }
      // Carets move at every keystroke: the list is only replaced when someone comes, goes or changes name.
      const next = [...peers.values()];
      const shown = useUi.getState().peers;
      const same = next.length === shown.length && next.every((peer, index) => peer.id === shown[index]!.id && peer.name === shown[index]!.name);
      if (!same) useUi.setState({ peers: next });
    };
    awareness.on("change", update);
    update();
    return () => awareness.off("change", update);
  }, [doc, user?.id, field]);

  return (
    <div className={cx("editor", !discussed && "is-visitor", synced ? "fade-in" : "invisible")}>
      <ResolvedThreads value={resolved}>
        <EditorContent editor={editor} />
      </ResolvedThreads>
      {editor && editable && (
        <>
          <SelectionToolbar editor={editor} pageId={pageId} commentable={discussed} />
          <TableToolbar editor={editor} />
          <BlockHandle editor={editor} />
          <LinkPopover editor={editor} target={link} onClose={() => setLink(null)} />
        </>
      )}
      <SuggestionMenu editor={editor} />
      {user && !nested && <ResolvedComments pageId={pageId} known={own} />}
    </div>
  );
}

/** The address of a link of the text, or null for a link drawn by a block such as a bookmark or a file. */
function writtenLink(view: EditorView, anchor: HTMLAnchorElement): string | null {
  const mark = view.state.doc.nodeAt(view.posAtDOM(anchor, 0))?.marks.find((candidate) => candidate.type.name === "link");
  return mark ? normalizeUrl(String(mark.attrs.href ?? "")) : null;
}

const NO_THREADS: ReadonlySet<ID> = new Set();

/**
 * Text whose discussion is resolved stops being highlighted, without touching the document.
 * `known` lets the click handler of the editor tell a live discussion from a resolved one.
 */
function ResolvedComments({ pageId, known }: { pageId: ID; known: RefObject<ReadonlySet<ID>> }) {
  const ids = useResolvedThreads(pageId);
  known.current = ids;
  const css = useMemo(
    () =>
      [...ids]
        .filter((id) => /^[\w-]+$/.test(id))
        .map((id) => `.editor [data-comment="${id}"]{background:none;border-bottom:0;cursor:inherit}`)
        .join(""),
    [ids],
  );
  return css ? <style>{css}</style> : null;
}
