import { byPosition, createDatabaseOps, newId, positionBetween, SYNCED_BLOCK } from "@app/shared";
import { Extension, type Editor, type JSONContent, type Range } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion from "@tiptap/suggestion";
import {
  AppWindow,
  AtSign,
  AudioLines,
  Bookmark,
  ChevronRight,
  Code2,
  Columns2,
  Columns3,
  FilePlus,
  FileSymlink,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Image,
  Lightbulb,
  List,
  ListChecks,
  ListOrdered,
  ListTree,
  Minus,
  Paperclip,
  Pilcrow,
  RefreshCw,
  Sigma,
  SquareSigma,
  Table,
  Table2,
  TableProperties,
  TextQuote,
  Video,
  type LucideIcon,
} from "lucide-react";
import { t } from "../i18n";
import { mutate, useStore } from "../lib/store";
import { router } from "../router";
import { canInsertBlock, insertBlock, markInserted } from "./editor/blocks";
import { pageIdOf } from "./editor/context";
import { columnsContent } from "./editor/nodes/columns";
import type { MediaKind } from "./editor/nodes/media";
import { plain } from "./editor/pages";
import { keepsMenu, menuRenderer, opensMenu, type MenuItem } from "./editor/suggestion-menu";

interface SlashItem extends MenuItem {
  /** Other words people may type to find the block, without accents. */
  keywords: string;
  /** The kind of block inserted, when not every text can hold it. */
  needs?: string;
  run(editor: Editor, range: Range): void;
}

type Entry = [id: string, label: string, hint: string, keywords: string, icon: LucideIcon, run: SlashItem["run"], needs?: string];

const typed = (editor: Editor, range: Range) => editor.chain().focus().deleteRange(range);
const block = (content: JSONContent, then?: "after") => (editor: Editor, range: Range) => void insertBlock(editor, content, { range, then });
const media = (kind: MediaKind) => block({ type: "media", attrs: { kind } });

const paragraph: JSONContent = { type: "paragraph" };

function tableContent(rows: number, columns: number): JSONContent {
  return {
    type: "table",
    content: Array.from({ length: rows }, (_row, row) => ({
      type: "tableRow",
      content: Array.from({ length: columns }, () => ({ type: row === 0 ? "tableHeader" : "tableCell", content: [paragraph] })),
    })),
  };
}

/** Position of a new child at the end of the pages a page already contains. */
function lastChildPosition(parentId: string): string {
  const children = Object.values(useStore.getState().records.pages)
    .filter((page) => page.parentId === parentId && !page.databaseId)
    .sort(byPosition);
  return positionBetween(children.at(-1)?.position, null);
}

/** Creates a page inside the current one, leaves a link to it in the text and opens it. */
function subPage(editor: Editor, range: Range): void {
  const parentId = pageIdOf(editor);
  const id = newId();
  const link = { type: "pageLink", attrs: { pageId: id } };
  // The page is only created where its link can go: otherwise it would sit in the sidebar, linked from nowhere.
  if (!canInsertBlock(editor, link, { range })) return;
  if (!mutate([{ type: "page.create", id, parentId, kind: "page", position: lastChildPosition(parentId) }])) return;
  if (insertBlock(editor, link, { range, then: "after" })) {
    void router.navigate({ to: "/p/$pageId", params: { pageId: id } });
  }
}

/** Creates a database inside the current page and shows it in the text. */
function newDatabase(editor: Editor, range: Range): void {
  const parentId = pageIdOf(editor);
  const created = createDatabaseOps({ parentId, position: lastChildPosition(parentId), titlePropertyName: t("Nom"), viewName: t("Table") });
  const embed = { type: "databaseBlock", attrs: { databaseId: created.databaseId } };
  if (canInsertBlock(editor, embed, { range }) && mutate(created.ops)) insertBlock(editor, embed, { range, then: "after" });
}

/** A block whose content lives in this page and stays the same wherever the block is pasted. */
function syncedBlock(editor: Editor, range: Range): void {
  insertBlock(editor, { type: SYNCED_BLOCK, attrs: { pageId: pageIdOf(editor), blockId: newId() } }, { range });
}

function inlineEquation(editor: Editor, range: Range): void {
  const node = editor.schema.nodes.inlineEquation!.create();
  markInserted(node);
  typed(editor, range)
    .command(({ tr }) => Boolean(tr.replaceSelectionWith(node)))
    .run();
}

/** The blocks offered by the "/" menu, section by section. A new kind of block is one more line here. */
const CATALOGUE: Record<string, Entry[]> = {
  [t("Blocs de base")]: [
    ["text", t("Texte"), t("Paragraphe simple"), t("paragraphe text"), Pilcrow, (e, r) => typed(e, r).setParagraph().run()],
    ["h1", t("Titre 1"), t("Grand titre de section"), t("titre1 h1 heading"), Heading1, (e, r) => typed(e, r).setNode("heading", { level: 1 }).run()],
    ["h2", t("Titre 2"), t("Titre de sous-section"), t("titre2 h2 heading"), Heading2, (e, r) => typed(e, r).setNode("heading", { level: 2 }).run()],
    ["h3", t("Titre 3"), t("Petit titre"), t("titre3 h3 heading"), Heading3, (e, r) => typed(e, r).setNode("heading", { level: 3 }).run()],
    ["todo", t("Liste de tâches"), t("Cases à cocher"), t("taches todo checkbox case"), ListChecks, (e, r) => typed(e, r).toggleTaskList().run()],
    ["bullets", t("Liste à puces"), t("Liste simple"), t("puces bullet"), List, (e, r) => typed(e, r).toggleBulletList().run()],
    ["numbers", t("Liste numérotée"), t("Liste ordonnée"), t("numerotee ordered"), ListOrdered, (e, r) => typed(e, r).toggleOrderedList().run()],
    [
      "toggle",
      t("Bloc dépliant"),
      t("Contenu que l'on déplie d'un clic"),
      t("toggle depliant details replier accordeon"),
      ChevronRight,
      block({ type: "details", content: [{ type: "detailsSummary" }, { type: "detailsContent", content: [paragraph] }] }),
    ],
    ["quote", t("Citation"), t("Mettre un passage en avant"), t("quote"), TextQuote, (e, r) => typed(e, r).toggleBlockquote().run()],
    ["callout", t("Encadré"), t("Passage mis en valeur, avec une icône"), t("callout encart note info astuce"), Lightbulb, block({ type: "callout", content: [paragraph] })],
    ["divider", t("Séparateur"), t("Ligne horizontale"), t("ligne divider hr"), Minus, (e, r) => typed(e, r).setHorizontalRule().run()],
    ["page", t("Page"), t("Nouvelle page à l'intérieur de celle-ci"), t("sous-page souspage subpage"), FilePlus, subPage],
    ["page-link", t("Lien vers une page"), t("Renvoi vers une page existante"), t("lier link renvoi"), FileSymlink, block({ type: "pageLink" })],
    ["mention", t("Mention"), t("Une personne, une page ou une date"), t("mentionner personne date @"), AtSign, (e, r) => typed(e, r).insertContent("@").run()],
  ],
  [t("Bases de données")]: [
    ["database", t("Base de données"), t("Nouveau tableau de données dans la page"), t("database table tableau bdd base donnees"), Table2, newDatabase],
    [
      "database-link",
      t("Base de données existante"),
      t("Afficher ici une base déjà créée"),
      t("database liee linked vue bdd base donnees"),
      TableProperties,
      block({ type: "databaseBlock" }),
    ],
  ],
  [t("Médias")]: [
    ["image", t("Image"), t("Importer une image ou coller un lien"), t("photo picture img"), Image, media("image")],
    ["video", t("Vidéo"), t("Fichier vidéo, YouTube, Vimeo, Loom"), t("film youtube vimeo loom"), Video, media("video")],
    ["audio", t("Audio"), t("Fichier son à écouter dans la page"), t("son musique podcast mp3"), AudioLines, media("audio")],
    ["file", t("Fichier"), t("Pièce jointe à télécharger"), t("piece jointe attachment upload"), Paperclip, media("file")],
    ["pdf", t("PDF"), t("Document PDF lisible dans la page"), t("document"), FileText, media("pdf")],
    ["bookmark", t("Signet"), t("Lien affiché comme une carte"), t("bookmark lien url favori"), Bookmark, block({ type: "bookmark" })],
    ["embed", t("Intégration"), t("YouTube, Vimeo, Loom, Figma, Google Maps…"), t("embed iframe integrer youtube vimeo loom figma maps carte"), AppWindow, block({ type: "embed" })],
  ],
  [t("Avancé")]: [
    ["table", t("Tableau"), t("Tableau simple de lignes et de colonnes"), t("table grille"), Table, block(tableContent(3, 3))],
    ["columns-2", t("2 colonnes"), t("Deux blocs côte à côte"), t("colonnes columns"), Columns2, block(columnsContent(2))],
    ["columns-3", t("3 colonnes"), t("Trois blocs côte à côte"), t("colonnes columns"), Columns3, block(columnsContent(3))],
    ["code", t("Code"), t("Bloc de code avec coloration"), t("bloc snippet"), Code2, (e, r) => typed(e, r).toggleCodeBlock().run()],
    ["equation", t("Équation"), t("Formule mathématique sur sa ligne"), t("equation math latex katex formule"), SquareSigma, block({ type: "equation" })],
    ["inline-equation", t("Équation en ligne"), t("Formule dans la phrase"), t("equation math latex katex formule"), Sigma, inlineEquation],
    ["toc", t("Sommaire"), t("Liste des titres de la page"), t("table des matieres toc plan"), ListTree, block({ type: "tableOfContents" }, "after")],
    ["synced", t("Bloc synchronisé"), t("Contenu identique partout où il est collé"), t("synced sync synchronise miroir copie"), RefreshCw, syncedBlock, SYNCED_BLOCK],
  ],
};

const ITEMS: SlashItem[] = Object.entries(CATALOGUE).flatMap(([group, entries]) =>
  entries.map(([id, label, hint, keywords, Icon, run, needs]) => ({ id, group, label, hint, keywords, needs, icon: <Icon className="size-[18px]" strokeWidth={1.75} />, run })),
);

const compact = (text: string) => plain(text).replace(/\s+/g, "");

/** The blocks this text can hold that match what is typed after the slash, best match first. */
function search(editor: Editor, query: string): SlashItem[] {
  const needle = compact(query);
  const offered = ITEMS.filter((item) => !item.needs || editor.schema.nodes[item.needs]);
  if (!needle) return offered;
  // A block whose name starts with what is typed comes first, then names that contain it, then other words.
  const rank = (item: SlashItem) => {
    const at = compact(item.label).indexOf(needle);
    return at === 0 ? 0 : at > 0 ? 1 : item.keywords.replace(/\s+/g, "").includes(needle) ? 2 : -1;
  };
  return offered
    .map((item) => ({ item, rank: rank(item) }))
    .filter((entry) => entry.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.item);
}

export const SlashCommand = Extension.create({
  name: "slashCommand",
  addProseMirrorPlugins() {
    const pluginKey = new PluginKey("slashCommand");
    return [
      Suggestion<SlashItem, SlashItem>({
        editor: this.editor,
        pluginKey,
        char: "/",
        allowSpaces: true,
        shouldShow: ({ editor, transaction }) => opensMenu(pluginKey, editor, transaction),
        allow: ({ editor, state, range }) =>
          editor.isEditable && !state.doc.resolve(range.from).parent.type.spec.code && keepsMenu(state, range, (query) => search(editor, query).length > 0),
        items: ({ editor, query }) => search(editor, query),
        command: ({ editor, range, props }) => props.run(editor, range),
        render: menuRenderer<SlashItem>({ label: t("Insérer un bloc"), empty: t("Aucun bloc ne correspond") }),
      }),
    ];
  },
});
