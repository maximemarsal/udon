import type { ID } from "@app/shared";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor, useEditorState, type Editor as TiptapEditor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import StarterKit from "@tiptap/starter-kit";
import { Bold, Code, Italic, Link2, Strikethrough, Underline } from "lucide-react";
import { useEffect, useState } from "react";
import { colorOf, openPageDoc, type PageDoc } from "../lib/collab";
import { useStore } from "../lib/store";
import { useUi, type Peer } from "../lib/ui-state";
import { cx, panel } from "../ui";
import { SlashCommand, SlashMenu } from "./slash";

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
  return <Body key={pageId} doc={doc} synced={synced} editable={editable} />;
}

function Body({ doc, synced, editable }: { doc: PageDoc; synced: boolean; editable: boolean }) {
  const user = useStore((state) => state.user)!;

  const editor = useEditor(
    {
      editable,
      extensions: [
        // Undo history comes from the collaboration extension, so each person undoes only their own edits.
        StarterKit.configure({
          undoRedo: false,
          link: { openOnClick: false, autolink: true, defaultProtocol: "https" },
          dropcursor: { color: "var(--accent)", width: 2 },
        }),
        TaskList,
        TaskItem.configure({
          nested: true,
          a11y: { checkboxLabel: (node) => `Tâche : ${node.textContent || "sans texte"}` },
        }),
        Placeholder.configure({
          placeholder: ({ node }) =>
            node.type.name === "heading" ? `Titre ${node.attrs.level}` : "Écrivez, ou tapez « / » pour insérer un bloc",
        }),
        Collaboration.configure({ document: doc.document }),
        CollaborationCaret.configure({
          provider: doc.provider,
          user: { id: user.id, name: user.name, color: colorOf(user.id) },
        }),
        SlashCommand,
      ],
      editorProps: {
        attributes: { class: "outline-none", "aria-label": "Contenu de la page" },
        handleClick(_view, _pos, event) {
          const anchor = (event.target as HTMLElement).closest("a");
          if (anchor?.href && (event.metaKey || event.ctrlKey)) {
            window.open(anchor.href, "_blank", "noopener,noreferrer");
            return true;
          }
          return false;
        },
      },
    },
    [doc],
  );

  // Who else has this page open.
  useEffect(() => {
    const awareness = doc.provider.awareness;
    if (!awareness) return;
    const update = () => {
      const peers = new Map<string, Peer>();
      for (const [clientId, state] of awareness.getStates()) {
        const peer = (state as { user?: Peer }).user;
        if (clientId !== awareness.clientID && peer?.id && peer.id !== user.id) peers.set(peer.id, peer);
      }
      useUi.setState({ peers: [...peers.values()] });
    };
    awareness.on("change", update);
    update();
    return () => awareness.off("change", update);
  }, [doc, user.id]);

  return (
    <div className={cx("editor", synced ? "fade-in" : "invisible")}>
      <EditorContent editor={editor} />
      {editor && editable && <FormatMenu editor={editor} />}
      <SlashMenu />
    </div>
  );
}

const marks = [
  { name: "bold", label: "Gras", icon: Bold },
  { name: "italic", label: "Italique", icon: Italic },
  { name: "underline", label: "Souligné", icon: Underline },
  { name: "strike", label: "Barré", icon: Strikethrough },
  { name: "code", label: "Code", icon: Code },
] as const;

function FormatMenu({ editor }: { editor: TiptapEditor }) {
  const [linking, setLinking] = useState(false);
  const [href, setHref] = useState("");
  const active = useEditorState({
    editor,
    selector: ({ editor }) => ({
      bold: editor.isActive("bold"),
      italic: editor.isActive("italic"),
      underline: editor.isActive("underline"),
      strike: editor.isActive("strike"),
      code: editor.isActive("code"),
      link: editor.isActive("link"),
    }),
  });

  const applyLink = () => {
    const value = href.trim();
    if (value) {
      const url = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
      editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
    }
    setLinking(false);
    setHref("");
  };

  return (
    <BubbleMenu
      editor={editor}
      shouldShow={({ editor, state }) => editor.isEditable && !state.selection.empty && !editor.isActive("codeBlock")}
      className={cx(panel, "flex items-center gap-0.5 p-1")}
    >
      {linking ? (
        <input
          autoFocus
          value={href}
          onChange={(event) => setHref(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") applyLink();
            if (event.key === "Escape") setLinking(false);
          }}
          onBlur={() => setLinking(false)}
          placeholder="Collez un lien puis Entrée"
          className="h-7 w-64 bg-transparent px-2 text-sm placeholder:text-faint"
        />
      ) : (
        <>
          {marks.map((mark) => (
            <button
              key={mark.name}
              type="button"
              title={mark.label}
              aria-label={mark.label}
              aria-pressed={active[mark.name]}
              className={cx("flex size-7 items-center justify-center rounded hover:bg-hover", active[mark.name] ? "text-accent" : "text-ink")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => editor.chain().focus().toggleMark(mark.name).run()}
            >
              <mark.icon className="size-4" />
            </button>
          ))}
          <span className="mx-0.5 h-4 w-px bg-line" />
          <button
            type="button"
            title="Lien"
            aria-label="Lien"
            aria-pressed={active.link}
            className={cx("flex size-7 items-center justify-center rounded hover:bg-hover", active.link ? "text-accent" : "text-ink")}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => (active.link ? editor.chain().focus().unsetLink().run() : setLinking(true))}
          >
            <Link2 className="size-4" />
          </button>
        </>
      )}
    </BubbleMenu>
  );
}
