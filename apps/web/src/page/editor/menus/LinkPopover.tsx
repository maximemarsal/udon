import type { Editor } from "@tiptap/core";
import { ExternalLink, Pencil, Unlink } from "lucide-react";
import { Popover } from "radix-ui";
import { useState } from "react";
import { t } from "../../../i18n";
import { notify } from "../../../lib/store";
import { cx, panel } from "../../../ui";
import { follow } from "../anchor";
import { normalizeUrl } from "../urls";
import { ToolButton } from "./toolbar";

export interface LinkTarget {
  href: string;
  /** A position inside the link, to find it again in the text. */
  pos: number;
  rect: DOMRect;
}

/** What a click on a link offers while editing: open it, change it, remove it. */
export function LinkPopover({ editor, target, onClose }: { editor: Editor; target: LinkTarget | null; onClose(): void }) {
  if (!target) return null;
  return <LinkCard key={`${target.pos}:${target.href}`} editor={editor} target={target} onClose={onClose} />;
}

function LinkCard({ editor, target, onClose }: { editor: Editor; target: LinkTarget; onClose(): void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(target.href);
  // Others may write above the link while this card is open.
  const [place] = useState(() => follow(editor, target.pos));
  const link = () => {
    const pos = place();
    if (pos === null) {
      onClose();
      notify(t("Ce lien a été supprimé entre-temps."));
      return null;
    }
    return editor.chain().focus().setTextSelection(pos).extendMarkRange("link");
  };

  const save = () => {
    const href = normalizeUrl(value);
    if (!href) return notify(t("Ce lien n'est pas une adresse web valide."));
    link()?.setLink({ href }).run();
    onClose();
  };

  return (
    <Popover.Root open onOpenChange={(open) => !open && onClose()}>
      <Popover.Anchor virtualRef={{ current: { getBoundingClientRect: () => target.rect } }} />
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="start"
          sideOffset={6}
          className={cx(panel, "flex max-w-[420px] items-center gap-0.5 p-1")}
          // The caret stays where the click put it.
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          {editing ? (
            <input
              autoFocus
              value={value}
              aria-label={t("Adresse du lien")}
              placeholder={t("Collez un lien, puis Entrée")}
              className="h-7 w-72 bg-transparent px-2 text-sm placeholder:text-faint"
              onChange={(event) => setValue(event.target.value)}
              onFocus={(event) => event.target.select()}
              onKeyDown={(event) => {
                if (event.key === "Enter") save();
              }}
            />
          ) : (
            <>
              <a href={target.href} target="_blank" rel="noopener noreferrer" className="flex h-7 min-w-0 items-center gap-1.5 rounded px-2 text-sm text-muted hover:bg-hover hover:text-ink">
                <ExternalLink className="size-3.5 flex-none" />
                <span className="truncate">{target.href}</span>
              </a>
              <ToolButton label={t("Modifier le lien")} onClick={() => setEditing(true)}>
                <Pencil className="size-3.5" />
              </ToolButton>
              <ToolButton
                label={t("Retirer le lien")}
                onClick={() => {
                  link()?.unsetLink().run();
                  onClose();
                }}
              >
                <Unlink className="size-3.5" />
              </ToolButton>
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
