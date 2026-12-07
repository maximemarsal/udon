import { mergeAttributes, Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { Bookmark as BookmarkIcon, Globe } from "lucide-react";
import { useState } from "react";
import { t } from "../../../i18n";
import { fillBlock, useJustInserted } from "../blocks";
import { useEditable } from "../context";
import { EmptyBlock, UrlForm, useDraft } from "../fields";
import { hostOf, normalizeUrl } from "../urls";
import { dataAttr, textOf } from "./attrs";
import { contained } from "./contained";

/** A link shown as a card, with a title of your choice. */
export const Bookmark = Node.create({
  name: "bookmark",
  group: "block",
  atom: true,
  draggable: false,

  addAttributes() {
    return { url: dataAttr("url"), title: dataAttr("title", { fallback: "" }) };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="bookmark"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes({ "data-type": "bookmark" }, HTMLAttributes)];
  },

  addNodeView() {
    return ReactNodeViewRenderer(contained(BookmarkView));
  },
});

function BookmarkView({ node, editor, updateAttributes }: ReactNodeViewProps) {
  const url = normalizeUrl(textOf(node.attrs.url));
  const inserted = useJustInserted(node);
  const [open, setOpen] = useState(inserted);
  const editable = useEditable(editor);
  const title = useDraft(textOf(node.attrs.title), (next) => updateAttributes({ title: next }));

  if (!url) {
    if (editable && open) {
      return (
        <NodeViewWrapper className="block-source">
          <div className="flex items-center gap-2 text-muted">
            <BookmarkIcon className="size-4 flex-none" /> {t("Ajouter un signet")}
          </div>
          <UrlForm autoFocus={inserted} placeholder={t("Collez un lien")} submitLabel={t("Créer le signet")} onSubmit={(next) => fillBlock(editor, updateAttributes, { url: next })} />
        </NodeViewWrapper>
      );
    }
    return (
      <NodeViewWrapper>
        <EmptyBlock icon={<BookmarkIcon className="size-4" />} onClick={editable ? () => setOpen(true) : undefined}>
          {t("Ajouter un signet")}
        </EmptyBlock>
      </NodeViewWrapper>
    );
  }

  const host = hostOf(url);
  return (
    <NodeViewWrapper className="block-bookmark">
      <div className="min-w-0 flex-1">
        {editable ? (
          <input
            value={title.draft}
            placeholder={host}
            aria-label={t("Titre du signet")}
            className="block w-full truncate bg-transparent font-medium placeholder:text-ink"
            onChange={(event) => title.change(event.target.value)}
            onBlur={title.flush}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
            }}
          />
        ) : (
          <div className="truncate font-medium">{title.draft || host}</div>
        )}
        <a href={url} target="_blank" rel="noopener noreferrer" className="block-bookmark-link" onClick={(event) => event.stopPropagation()}>
          <Globe className="size-3.5 flex-none" />
          <span className="truncate">{url}</span>
        </a>
      </div>
      <BookmarkIcon className="size-5 flex-none text-faint" strokeWidth={1.5} />
    </NodeViewWrapper>
  );
}
