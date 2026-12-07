import type { ID } from "@app/shared";
import type { Extensions } from "@tiptap/core";
import type { ComponentType } from "react";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { Details, DetailsContent, DetailsSummary } from "@tiptap/extension-details";
import Highlight from "@tiptap/extension-highlight";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Color, TextStyle } from "@tiptap/extension-text-style";
import StarterKit from "@tiptap/starter-kit";
import { t } from "../../i18n";
import type { PageDoc } from "../../lib/collab";
import { colorOf } from "../../lib/collab-state";
import type { User } from "../../lib/store";
import { SlashCommand } from "../slash";
import { BlockColor } from "./block-color";
import { BlockSelect } from "./block-selection";
import { PageContext, type NestedTextProps } from "./context";
import { HeldSelection } from "./held-selection";
import { Hints } from "./hints";
import { TrailingParagraph } from "./trailing-paragraph";
import { MarkdownPaste } from "./markdown-paste";
import { Comment } from "./marks/comment";
import { Bookmark } from "./nodes/bookmark";
import { Callout } from "./nodes/callout";
import { CodeBlockPlus } from "./nodes/code-block";
import { Column, ColumnList } from "./nodes/columns";
import { DatabaseBlock } from "./nodes/database";
import { Embed } from "./nodes/embed";
import { Equation, InlineEquation } from "./nodes/equation";
import { Media } from "./nodes/media";
import { Mention } from "./nodes/mention";
import { PageLink } from "./nodes/page-link";
import { LeaveAtEdges, SyncedBlock } from "./nodes/synced-block";
import { TableOfContents } from "./nodes/toc";

const identity = (id: string, name: string) => ({ id, name, color: colorOf(id) });

interface TextOptions {
  pageId: ID;
  doc: PageDoc;
  /** Null for a visitor who is not signed in. */
  user: User | null;
  /** The fragment of the document the text is written in, when it is not the body. */
  field?: string;
  /** How a text inside this one is edited. Null where none can be: a synced block holds no other. */
  NestedText: ComponentType<NestedTextProps> | null;
  /** In a text inside another: called when the caret goes past its first or last line. */
  onLeave?(direction: -1 | 1): void;
}

/** Everything a text of a page can hold and do: its body, or the content of a synced block. */
export function pageExtensions({ pageId, doc, user, field, NestedText, onLeave }: TextOptions): Extensions {
  return [
    StarterKit.configure({
      // Undo history comes from the collaboration extension, so each person undoes only their own edits.
      undoRedo: false,
      codeBlock: false,
      link: { openOnClick: false, autolink: true, defaultProtocol: "https" },
      dropcursor: { color: "var(--accent)", width: 2 },
      trailingNode: false,
    }),
    TrailingParagraph,
    CodeBlockPlus,
    TaskList,
    TaskItem.configure({
      nested: true,
      a11y: { checkboxLabel: (node) => t("Tâche : {text}", { text: node.textContent || t("sans texte") }) },
    }),
    Hints,
    MarkdownPaste,
    TextStyle,
    Color,
    Highlight.configure({ multicolor: true }),
    BlockColor,
    Comment,
    HeldSelection,
    BlockSelect,
    Details.configure({
      HTMLAttributes: { class: "block-toggle" },
      renderToggleButton: ({ element, isOpen }) => element.setAttribute("aria-label", isOpen ? t("Replier") : t("Déplier")),
    }),
    DetailsSummary,
    DetailsContent,
    TableKit.configure({ table: { resizable: true } }),
    Callout,
    ColumnList,
    Column,
    Media,
    Embed,
    Bookmark,
    Equation,
    InlineEquation,
    TableOfContents,
    PageLink,
    DatabaseBlock,
    Mention,
    ...(NestedText ? [SyncedBlock] : []),
    ...(onLeave ? [LeaveAtEdges.configure({ leave: onLeave })] : []),
    PageContext.configure({ pageId, doc, NestedText }),
    SlashCommand,
    Collaboration.configure({ document: doc.document, ...(field ? { field } : {}) }),
    // A visitor who is not signed in gets an identity of the moment: the others see that someone reads, not who.
    CollaborationCaret.configure({ provider: doc.provider, user: user ? identity(user.id, user.name) : identity(`visitor-${doc.document.clientID}`, t("Visiteur")) }),
  ];
}
