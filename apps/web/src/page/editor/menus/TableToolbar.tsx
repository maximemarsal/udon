import { findParentNode, type Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { BubbleMenu } from "@tiptap/react/menus";
import { MoreHorizontal } from "lucide-react";
import { useCallback } from "react";
import { t } from "../../../i18n";
import { cx, panel } from "../../../ui";
import { MenuHeading, MenuRow, ToolMenu } from "./toolbar";

// Tucked in the corner of the cell: nothing around the table is covered.
const OPTIONS = { placement: "right-start" as const, offset: { mainAxis: -28, crossAxis: 3 }, flip: false, shift: false };

const isCell = (name: string) => name === "tableCell" || name === "tableHeader";

/** A small button in the cell the caret is in: rows, columns and headers of its table. */
export function TableToolbar({ editor }: { editor: Editor }) {
  const anchor = useCallback(() => {
    const cell = findParentNode((node) => isCell(node.type.name))(editor.state.selection);
    const element = cell ? editor.view.nodeDOM(cell.pos) : null;
    return element instanceof HTMLElement ? { getBoundingClientRect: () => element.getBoundingClientRect() } : null;
  }, [editor]);

  const run = (close: () => void, command: (chain: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>) => () => {
    close();
    command(editor.chain().focus()).run();
  };

  return (
    <BubbleMenu editor={editor} pluginKey="tableToolbar" options={OPTIONS} getReferencedVirtualElement={anchor} shouldShow={shouldShow} className={cx(panel, "rounded-md")}>
      <ToolMenu label={t("Lignes, colonnes et en-têtes du tableau")} align="end" width={210} trigger={<MoreHorizontal className="size-4" />}>
        {(close) => (
          <>
            <MenuHeading>{t("Colonne")}</MenuHeading>
            <MenuRow onClick={run(close, (chain) => chain.addColumnBefore())}>{t("Insérer à gauche")}</MenuRow>
            <MenuRow onClick={run(close, (chain) => chain.addColumnAfter())}>{t("Insérer à droite")}</MenuRow>
            <MenuRow onClick={run(close, (chain) => chain.deleteColumn())}>{t("Supprimer la colonne")}</MenuRow>
            <MenuHeading>{t("Ligne")}</MenuHeading>
            <MenuRow onClick={run(close, (chain) => chain.addRowBefore())}>{t("Insérer au-dessus")}</MenuRow>
            <MenuRow onClick={run(close, (chain) => chain.addRowAfter())}>{t("Insérer en dessous")}</MenuRow>
            <MenuRow onClick={run(close, (chain) => chain.deleteRow())}>{t("Supprimer la ligne")}</MenuRow>
            <MenuHeading>{t("En-têtes")}</MenuHeading>
            <MenuRow onClick={run(close, (chain) => chain.toggleHeaderRow())}>{t("Première ligne en en-tête")}</MenuRow>
            <MenuRow onClick={run(close, (chain) => chain.toggleHeaderColumn())}>{t("Première colonne en en-tête")}</MenuRow>
            <MenuHeading>{t("Tableau")}</MenuHeading>
            <MenuRow danger onClick={run(close, (chain) => chain.deleteTable())}>
              {t("Supprimer le tableau")}
            </MenuRow>
          </>
        )}
      </ToolMenu>
    </BubbleMenu>
  );
}

/** Shown while the caret is in a table. A selection of text gets the text toolbar instead. */
const shouldShow: NonNullable<React.ComponentProps<typeof BubbleMenu>["shouldShow"]> = ({ editor, view, state }) =>
  editor.isEditable && view.hasFocus() && editor.isActive("table") && (state.selection.empty || !(state.selection instanceof TextSelection));
