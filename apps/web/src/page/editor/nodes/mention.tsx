import type { ID } from "@app/shared";
import { mergeAttributes, Node } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { PluginKey } from "@tiptap/pm/state";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import Suggestion from "@tiptap/suggestion";
import { AlarmClock, CalendarDays } from "lucide-react";
import { Popover } from "radix-ui";
import { useState } from "react";
import { t } from "../../../i18n";
import { notifyMention } from "../../../lib/notifications";
import { localTimeZone, reminderLabel, ReminderPicker } from "../../../lib/reminders";
import { useStore } from "../../../lib/store";
import { PageIcon } from "../../../shell/Shell";
import { Avatar, cx, panel } from "../../../ui";
import { markInserted, useJustInserted } from "../blocks";
import { pageIdOf, useEditable } from "../context";
import { DatePicker } from "../DatePicker";
import { addDays, formatDay, toIsoDay } from "../dates";
import { pageLinkProps, plain, searchPages, titleOf, useLinkedPage } from "../pages";
import { keepsMenu, menuRenderer, opensMenu, type MenuItem } from "../suggestion-menu";
import { dataAttr, textOf } from "./attrs";
import { contained } from "./contained";

type MentionKind = "user" | "page" | "date";

interface MentionItem extends MenuItem {
  attrs: { kind: MentionKind; ref: string; label: string };
  /** The day is still to be chosen: the mention opens its calendar once in the text. */
  pick?: boolean;
}

function textOfMention(node: ProseMirrorNode): string {
  const ref = textOf(node.attrs.ref);
  if (node.attrs.kind === "date") return formatDay(ref);
  return textOf(node.attrs.label) || ref;
}

/** A person, a page or a day in the middle of a sentence, inserted by typing "@". */
export const Mention = Node.create({
  name: "mention",
  group: "inline",
  inline: true,
  atom: true,
  draggable: false,

  addAttributes() {
    return {
      kind: dataAttr("kind", { fallback: "user" }),
      /** The id of the person or of the page, or the day as `YYYY-MM-DD`. */
      ref: dataAttr("ref"),
      /** The name at the time of writing, shown when the person or the page is not known here. */
      label: dataAttr("label", { fallback: "" }),
      /** A reminder on a day: minutes before 9:00 that day, in the time zone of the person it is for. */
      remind: dataAttr("remind", { numeric: true }),
      remindZone: dataAttr("remindZone"),
      remindBy: dataAttr("remindBy"),
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-type="mention"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return ["span", mergeAttributes({ "data-type": "mention" }, HTMLAttributes), `@${textOfMention(node)}`];
  },

  renderText({ node }) {
    return `@${textOfMention(node)}`;
  },

  addNodeView() {
    return ReactNodeViewRenderer(contained(MentionView), { as: "span" });
  },

  addProseMirrorPlugins() {
    const pluginKey = new PluginKey("mentionSuggestion");
    return [
      Suggestion<MentionItem, MentionItem>({
        editor: this.editor,
        pluginKey,
        char: "@",
        allowSpaces: true,
        shouldShow: ({ editor, transaction }) => opensMenu(pluginKey, editor, transaction),
        allow: ({ editor, state, range }) => {
          const $from = state.doc.resolve(range.from);
          if (!editor.isEditable || $from.parent.type.spec.code || !$from.parent.canReplaceWith($from.index(), $from.index(), this.type)) return false;
          return keepsMenu(state, range, (query) => mentionItems(query, pageIdOf(editor)).length > 0);
        },
        items: ({ query, editor }) => mentionItems(query, pageIdOf(editor)),
        command: ({ editor, range, props }) => {
          const node = this.type.create(props.attrs);
          if (props.pick) markInserted(node);
          editor
            .chain()
            .focus()
            .command(({ tr, state }) => {
              tr.replaceWith(range.from, range.to, [node, state.schema.text(" ")]);
              return true;
            })
            .run();
          if (props.attrs.kind === "user" && props.attrs.ref !== useStore.getState().user?.id) notifyMention(pageIdOf(editor), props.attrs.ref);
        },
        render: menuRenderer<MentionItem>({ label: t("Mentionner"), empty: t("Aucune personne, page ou date ne correspond") }),
      }),
    ];
  },
});

function mentionItems(query: string, currentPageId: ID): MentionItem[] {
  const { members, records } = useStore.getState();
  const needle = plain(query);
  const today = new Date();
  const calendar = <CalendarDays className="size-[18px]" strokeWidth={1.75} />;

  const dates: MentionItem[] = [
    { id: "today", group: t("Date"), label: t("Aujourd'hui"), icon: calendar, attrs: { kind: "date", ref: toIsoDay(today), label: "" } },
    { id: "tomorrow", group: t("Date"), label: t("Demain"), icon: calendar, attrs: { kind: "date", ref: toIsoDay(addDays(today, 1)), label: "" } },
    { id: "pick", group: t("Date"), label: t("Choisir une date…"), icon: calendar, attrs: { kind: "date", ref: toIsoDay(today), label: "" }, pick: true },
  ];
  const people: MentionItem[] = Object.values(members)
    .filter((member) => plain(member.name).includes(needle) || plain(member.email).includes(needle))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 6)
    .map((member) => ({
      id: `user:${member.userId}`,
      group: t("Personnes"),
      label: member.name,
      hint: member.email,
      icon: <Avatar id={member.userId} name={member.name} size={24} />,
      attrs: { kind: "user", ref: member.userId, label: member.name },
    }));
  const pages: MentionItem[] = searchPages(records.pages, query, { except: currentPageId, limit: 6 }).map((page) => ({
    id: `page:${page.id}`,
    group: t("Pages"),
    label: titleOf(page),
    icon: <PageIcon page={page} className="text-lg" />,
    attrs: { kind: "page", ref: page.id, label: titleOf(page) },
  }));

  return [...dates.filter((item) => plain(item.label).includes(needle) || "date".startsWith(needle)), ...people, ...pages];
}

function MentionView(props: ReactNodeViewProps) {
  const kind = props.node.attrs.kind as MentionKind;
  return (
    <NodeViewWrapper as="span" className="mention" data-kind={kind}>
      {kind === "page" ? <PageMention {...props} /> : kind === "date" ? <DateMention {...props} /> : <PersonMention {...props} />}
    </NodeViewWrapper>
  );
}

function PersonMention({ node }: ReactNodeViewProps) {
  const member = useStore((state) => state.members[textOf(node.attrs.ref)]);
  return (
    <>
      <span className="mention-at">@</span>
      {member?.name ?? (textOf(node.attrs.label) || t("Personne inconnue"))}
    </>
  );
}

function PageMention({ node }: ReactNodeViewProps) {
  const pageId = textOf(node.attrs.ref);
  const { page } = useLinkedPage(pageId || null);
  // Without access to the page, its name as it was written is all there is to show.
  if (!page) return <span className="text-muted">{textOf(node.attrs.label) || t("Page inaccessible")}</span>;
  return (
    <a {...pageLinkProps(page.id)} draggable={false} className={cx("mention-page", page.deletedAt && "line-through")}>
      <PageIcon page={page} className="mr-1 inline-block align-[-2px] text-[0.95em]" />
      {titleOf(page)}
    </a>
  );
}

function DateMention({ node, editor, updateAttributes }: ReactNodeViewProps) {
  const day = textOf(node.attrs.ref);
  const [open, setOpen] = useState(useJustInserted(node));
  const editable = useEditable(editor);
  const me = useStore((state) => state.user?.id);
  const before = typeof node.attrs.remind === "number" ? node.attrs.remind : null;
  // A reminder is for the person who set it: someone else sees that there is one, not when it comes.
  const mine = before !== null && node.attrs.remindBy === me;
  const label = (
    <>
      <span className="mention-at">@</span>
      {formatDay(day)}
      {before !== null && <AlarmClock className="ml-1 inline-block size-[0.85em] align-[-1px] text-muted" aria-label={mine ? reminderLabel(before, false) : t("Rappel")} />}
    </>
  );
  if (!editable) return label;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={t("Changer la date : {date}", { date: formatDay(day) })}>
          {label}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className={cx(panel, "p-1")}>
          <DatePicker
            value={day}
            onPick={(picked) => {
              updateAttributes({ ref: picked });
              setOpen(false);
              editor.commands.focus();
            }}
          />
          <div className="flex h-8 items-center justify-between gap-2 border-t border-line pl-2 text-sm">
            {t("Rappel")}
            <ReminderPicker
              before={before}
              includeTime={false}
              onChange={(next) =>
                updateAttributes(next === null ? { remind: null, remindZone: null, remindBy: null } : { remind: next, remindZone: localTimeZone(), remindBy: me ?? null })
              }
            />
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
