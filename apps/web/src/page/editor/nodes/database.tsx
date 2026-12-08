import { mergeAttributes, Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import type { Page } from "@app/shared";
import { ArrowUpRight, Link2, Table2 } from "lucide-react";
import { useState } from "react";
import { DatabaseView } from "../../../database/lazy";
import { linkDatabase } from "../../../database/meta";
import { t } from "../../../i18n";
import { mutate } from "../../../lib/store";
import { PageIcon } from "../../../shell/Shell";
import { Button } from "../../../ui";
import { isLocked } from "../../format";
import { fillBlock, useJustInserted } from "../blocks";
import { pageIdOf, useEditable } from "../context";
import { EmptyBlock, useDraft } from "../fields";
import { PagePicker, pageLinkProps, titleOf, useLinkedPage } from "../pages";
import { dataAttr, textOf } from "./attrs";
import { contained } from "./contained";

/**
 * A database shown inside a page. The block only holds the id of the database: its rows and
 * columns live with the database itself, so removing the block never deletes it.
 *
 * A database created in the page shows its own views. One that lives elsewhere is linked: the
 * block carries a `linkId`, and the views filed under it belong to this block alone. They stay
 * with the database when the block is removed, so that undoing the removal, restoring an earlier
 * version of the page or moving the block brings them back; they go when the database does.
 */
export const DatabaseBlock = Node.create({
  name: "databaseBlock",
  group: "block",
  atom: true,
  draggable: false,

  addAttributes() {
    return { databaseId: dataAttr("databaseId"), linkId: dataAttr("linkId") };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="database"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes({ "data-type": "database" }, HTMLAttributes)];
  },

  addNodeView() {
    return ReactNodeViewRenderer(contained(DatabaseBlockView), {
      // A table is an application of its own: what is typed, clicked or dragged inside is none of
      // the text editor's business. Only a block being dropped over it is.
      stopEvent: ({ event }) => !["dragenter", "dragover", "dragleave", "drop", "dragend"].includes(event.type),
    });
  },
});

const LINK_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function DatabaseBlockView({ node, editor, updateAttributes }: ReactNodeViewProps) {
  const databaseId = textOf(node.attrs.databaseId) || null;
  // The attribute may come from pasted HTML: anything that is not an id means "no link".
  const linkId = LINK_ID.test(textOf(node.attrs.linkId)) ? textOf(node.attrs.linkId) : null;
  const editable = useEditable(editor);
  const inserted = useJustInserted(node);
  const [open, setOpen] = useState(inserted);
  const { page, missing } = useLinkedPage(databaseId);

  if (!databaseId) {
    if (editable && open) {
      return (
        <NodeViewWrapper className="block-source">
          <PagePicker
            kind="database"
            autoFocus={inserted}
            placeholder={t("Rechercher une base de données")}
            empty={t("Aucune base de données ne correspond.")}
            onPick={(picked) => fillBlock(editor, updateAttributes, { databaseId: picked.id, linkId: linkDatabase(picked.id) })}
          />
        </NodeViewWrapper>
      );
    }
    return (
      <NodeViewWrapper>
        <EmptyBlock icon={<Table2 className="size-4" />} onClick={editable ? () => setOpen(true) : undefined}>
          {t("Choisir une base de données")}
        </EmptyBlock>
      </NodeViewWrapper>
    );
  }

  if (!page || page.kind !== "database") {
    return (
      <NodeViewWrapper>
        <div className="block-empty" role="status">
          <Table2 className="size-4" />
          {missing || page ? t("Base de données introuvable, ou à laquelle vous n'avez pas accès") : t("Chargement de la base de données…")}
        </div>
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper className="block-database">
      <div className="flex h-9 items-center gap-2">
        <PageIcon page={page} className="text-lg" />
        {editable && page.parentId === pageIdOf(editor) && !page.deletedAt && !isLocked(page) ? (
          <DatabaseTitle database={page} />
        ) : (
          <span className="min-w-0 flex-1 truncate text-lg font-semibold">{titleOf(page)}</span>
        )}
        {linkId && (
          <span className="flex-none text-faint" title={t("Vue liée : les lignes sont celles de la base d'origine, l'affichage est propre à cette page")}>
            <Link2 className="size-4" aria-label={t("Vue liée")} />
          </span>
        )}
        <a {...pageLinkProps(page.id)} className="block-database-open" title={t("Ouvrir en pleine page")} aria-label={t("Ouvrir en pleine page")}>
          <ArrowUpRight className="size-4" />
        </a>
      </div>
      {page.deletedAt ? (
        <div className="flex items-center gap-3 py-3 text-sm text-muted">
          {t("Cette base de données est dans la corbeille.")}
          {editable && (
            <Button variant="outline" className="h-7" onClick={() => mutate([{ type: "page.restore", id: page.id }])}>
              {t("Restaurer")}
            </Button>
          )}
        </div>
      ) : (
        <DatabaseView database={page} embedded linkId={linkId} />
      )}
    </NodeViewWrapper>
  );
}

function DatabaseTitle({ database }: { database: Page }) {
  const title = useDraft(database.title, (next) => mutate([{ type: "page.update", id: database.id, patch: { title: next } }]));
  return (
    <input
      value={title.draft}
      placeholder={t("Base de données sans titre")}
      aria-label={t("Titre de la base de données")}
      className="min-w-0 flex-1 truncate bg-transparent text-lg font-semibold placeholder:text-faint"
      onChange={(event) => title.change(event.target.value)}
      onBlur={title.flush}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
      }}
    />
  );
}
