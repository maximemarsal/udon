import { mergeAttributes, Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { FileSymlink } from "lucide-react";
import { useState } from "react";
import { t } from "../../../i18n";
import { PageIcon } from "../../../shell/Shell";
import { fillBlock, useJustInserted } from "../blocks";
import { pageIdOf, useEditable } from "../context";
import { EmptyBlock } from "../fields";
import { PagePicker, pageLinkProps, titleOf, useLinkedPage } from "../pages";
import { dataAttr, textOf } from "./attrs";
import { contained } from "./contained";

/** A page shown as a line of its own: a sub-page created here, or a link to a page that lives elsewhere. */
export const PageLink = Node.create({
  name: "pageLink",
  group: "block",
  atom: true,
  draggable: false,

  addAttributes() {
    return { pageId: dataAttr("pageId") };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="page-link"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes({ "data-type": "page-link" }, HTMLAttributes)];
  },

  addNodeView() {
    return ReactNodeViewRenderer(contained(PageLinkView));
  },
});

function PageLinkView({ node, editor, updateAttributes }: ReactNodeViewProps) {
  const pageId = textOf(node.attrs.pageId) || null;
  const inserted = useJustInserted(node);
  const editable = useEditable(editor);
  const [open, setOpen] = useState(inserted);
  const { page, missing } = useLinkedPage(pageId);

  if (!pageId) {
    if (editable && open) {
      return (
        <NodeViewWrapper className="block-source">
          <PagePicker
            autoFocus={inserted}
            except={pageIdOf(editor)}
            placeholder={t("Rechercher une page à lier")}
            empty={t("Aucune page ne correspond.")}
            onPick={(picked) => fillBlock(editor, updateAttributes, { pageId: picked.id })}
          />
        </NodeViewWrapper>
      );
    }
    return (
      <NodeViewWrapper>
        <EmptyBlock icon={<FileSymlink className="size-4" />} onClick={editable ? () => setOpen(true) : undefined}>
          {t("Lien vers une page")}
        </EmptyBlock>
      </NodeViewWrapper>
    );
  }

  if (!page) {
    return (
      <NodeViewWrapper>
        <div className="block-page text-faint">
          <FileSymlink className="size-4 flex-none" />
          {missing ? t("Page introuvable, ou à laquelle vous n'avez pas accès") : t("Chargement…")}
        </div>
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper>
      <a {...pageLinkProps(page.id)} className="block-page" draggable={false}>
        <PageIcon page={page} className="text-base" />
        <span className={page.deletedAt ? "truncate text-faint line-through" : "truncate"}>{titleOf(page)}</span>
        {page.deletedAt && <span className="flex-none text-xs text-faint">{t("dans la corbeille")}</span>}
      </a>
    </NodeViewWrapper>
  );
}
