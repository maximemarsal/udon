import type { ID } from "@app/shared";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { Baseline, Bold, ChevronDown, Code, Italic, Link2, MessageSquareText, Strikethrough, Underline } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { t } from "../../../i18n";
import { createThread } from "../../../lib/comments";
import { notify } from "../../../lib/store";
import { openComments } from "../../../lib/ui-state";
import { Spinner } from "../../../ui";
import { backgroundColor, colorIdOf, textColor } from "../colors";
import { follow } from "../anchor";
import { holdSelection } from "../held-selection";
import { BLOCK_KINDS, currentKind, turnInto } from "../turn-into";
import { normalizeUrl } from "../urls";
import { ColorRows, MenuRow, Separator, ToolButton, toolbar, ToolMenu } from "./toolbar";

const MARKS = [
  { name: "bold", label: t("Gras"), icon: Bold },
  { name: "italic", label: t("Italique"), icon: Italic },
  { name: "underline", label: t("Souligné"), icon: Underline },
  { name: "strike", label: t("Barré"), icon: Strikethrough },
  { name: "code", label: t("Code"), icon: Code },
] as const;

type Mode = "tools" | "link" | "comment";

/** The toolbar that appears over selected text: what the block is, how the text looks, links and comments. */
export function SelectionToolbar({ editor, pageId, commentable }: { editor: Editor; pageId: ID; commentable: boolean }) {
  const [mode, setMode] = useState<Mode>("tools");
  const [busy, setBusy] = useState(false);

  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current.isActive("bold"),
      italic: current.isActive("italic"),
      underline: current.isActive("underline"),
      strike: current.isActive("strike"),
      code: current.isActive("code"),
      link: current.isActive("link"),
      href: (current.getAttributes("link").href as string | undefined) ?? "",
      kind: currentKind(current).id,
      // The title of a toggle is plain text: it cannot become another kind of block.
      turnable: current.state.selection.$from.parent.type.name !== "detailsSummary",
      color: colorIdOf(current.getAttributes("textStyle").color),
      highlight: colorIdOf(current.getAttributes("highlight").color),
    }),
  });
  const kind = BLOCK_KINDS.find((item) => item.id === state.kind) ?? BLOCK_KINDS[0]!;

  const leave = useCallback(() => {
    setMode("tools");
    holdSelection(editor, null);
  }, [editor]);

  const enter = (next: Exclude<Mode, "tools">) => {
    const { from, to } = editor.state.selection;
    holdSelection(editor, { from, to });
    setMode(next);
  };

  const applyLink = (value: string) => {
    leave();
    if (!value.trim()) return editor.chain().focus().extendMarkRange("link").unsetLink().run();
    const href = normalizeUrl(value);
    if (!href) return notify(t("Ce lien n'est pas une adresse web valide."));
    editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
  };

  const comment = (body: string) => {
    const { from, to } = editor.state.selection;
    if (!body.trim() || from === to) return;
    setBusy(true);
    // Others may write while the thread is created: the passage is found again afterwards.
    const start = follow(editor, from);
    const finish = follow(editor, to);
    createThread(pageId, body.trim(), editor.state.doc.textBetween(from, to, " "))
      .then(
        (threadId) => {
          leave();
          if (editor.isDestroyed) return;
          // Read-only since: the thread stays in the panel, the text cannot carry its mark any more.
          if (!editor.isEditable) return openComments(threadId);
          const [now, end] = [start(), finish()];
          if (now === null || end === null || now >= end) return notify(t("Le passage commenté a été supprimé entre-temps : le commentaire reste dans le panneau."));
          editor
            .chain()
            .command(({ tr }) => {
              tr.addMark(now, end, editor.schema.marks.comment!.create({ threadId }));
              tr.setSelection(TextSelection.near(tr.doc.resolve(end)));
              return true;
            })
            .run();
          openComments(threadId);
        },
        (error: unknown) => notify(error instanceof Error ? error.message : t("Le commentaire n'a pas pu être enregistré.")),
      )
      .finally(() => setBusy(false));
  };

  const cancel = (refocus: boolean) => {
    leave();
    if (refocus) editor.commands.focus();
  };

  const options = useMemo(() => ({ placement: "top-start" as const, offset: 8, onHide: leave }), [leave]);

  return (
    <BubbleMenu
      editor={editor}
      pluginKey="selectionToolbar"
      options={options}
      shouldShow={shouldShow}
      className={toolbar}
    >
      {mode === "link" && <Field initial={state.href} placeholder={t("Collez un lien, puis Entrée")} label={t("Adresse du lien")} onSubmit={applyLink} onCancel={cancel} />}
      {mode === "comment" && (
        <>
          <Field initial="" placeholder={t("Votre commentaire, puis Entrée")} label={t("Commentaire")} busy={busy} onSubmit={comment} onCancel={cancel} />
          {busy && <Spinner className="mx-1.5" />}
        </>
      )}
      {mode === "tools" && (
        <>
          {state.turnable && (
            <>
              <ToolMenu
                label={t("Transformer en")}
                trigger={
                  <>
                    {kind.label}
                    <ChevronDown className="size-3 text-faint" />
                  </>
                }
              >
                {(close) =>
                  BLOCK_KINDS.map((item) => (
                    <MenuRow
                      key={item.id}
                      active={item.id === kind.id}
                      icon={<item.icon className="size-4 flex-none text-muted" strokeWidth={1.75} />}
                      onClick={() => {
                        close();
                        turnInto(editor, item);
                      }}
                    >
                      {item.label}
                    </MenuRow>
                  ))
                }
              </ToolMenu>
              <Separator />
            </>
          )}
          {MARKS.map((mark) => (
            <ToolButton key={mark.name} label={mark.label} active={state[mark.name]} onClick={() => editor.chain().focus().toggleMark(mark.name).run()}>
              <mark.icon className="size-4" />
            </ToolButton>
          ))}
          <ToolButton label={state.link ? t("Modifier le lien") : t("Ajouter un lien")} active={state.link} onClick={() => enter("link")}>
            <Link2 className="size-4" />
          </ToolButton>
          <ToolMenu
            label={t("Couleur")}
            width={190}
            trigger={
              <>
                <span
                  className="flex size-5 items-center justify-center rounded"
                  style={{ color: state.color ? textColor(state.color) : undefined, background: state.highlight ? backgroundColor(state.highlight) : undefined }}
                >
                  <Baseline className="size-4" />
                </span>
                <ChevronDown className="size-3 text-faint" />
              </>
            }
          >
            {(close) => (
              <ColorRows
                text={state.color}
                background={state.highlight}
                onText={(color) => {
                  close();
                  if (color) editor.chain().focus().setColor(textColor(color)).run();
                  else editor.chain().focus().unsetColor().run();
                }}
                onBackground={(color) => {
                  close();
                  if (color) editor.chain().focus().setHighlight({ color: backgroundColor(color) }).run();
                  else editor.chain().focus().unsetHighlight().run();
                }}
              />
            )}
          </ToolMenu>
          {commentable && (
            <>
              <Separator />
              <ToolButton label={t("Commenter")} onClick={() => enter("comment")}>
                <MessageSquareText className="size-4" />
                <span className="pr-0.5">{t("Commenter")}</span>
              </ToolButton>
            </>
          )}
        </>
      )}
    </BubbleMenu>
  );
}

/** Shown for a selection of text, and kept while one of the toolbar's own fields has the keyboard. */
const shouldShow: NonNullable<React.ComponentProps<typeof BubbleMenu>["shouldShow"]> = ({ editor, element, view, state, from, to }) => {
  if (!editor.isEditable) return false;
  if (element.contains(document.activeElement)) return true;
  if (!view.hasFocus() || !(state.selection instanceof TextSelection) || state.selection.empty) return false;
  return !state.selection.$from.parent.type.spec.code && state.doc.textBetween(from, to, " ", " ").trim().length > 0;
};

function Field({
  initial,
  placeholder,
  label,
  busy,
  onSubmit,
  onCancel,
}: {
  initial: string;
  placeholder: string;
  label: string;
  /** What was typed is being saved: the field keeps the keyboard but takes no more input. */
  busy?: boolean;
  onSubmit(value: string): void;
  /** The field is abandoned, with Escape (the keyboard goes back to the text) or by leaving it. */
  onCancel(refocus: boolean): void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <input
      autoFocus
      value={value}
      readOnly={busy}
      placeholder={placeholder}
      aria-label={label}
      className="h-7 w-72 bg-transparent px-2 text-sm placeholder:text-faint"
      onChange={(event) => setValue(event.target.value)}
      onFocus={(event) => event.target.select()}
      onKeyDown={(event) => {
        if (busy) return;
        if (event.key === "Enter" && !event.nativeEvent.isComposing) onSubmit(value);
        if (event.key === "Escape") onCancel(true);
      }}
      onBlur={() => !busy && onCancel(false)}
    />
  );
}
