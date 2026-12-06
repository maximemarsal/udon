import { Extension, type Editor, type Range } from "@tiptap/core";
import Suggestion from "@tiptap/suggestion";
import {
  Code2,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Pilcrow,
  TextQuote,
  type LucideIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { cx, menuLabel, panel } from "../ui";

interface SlashItem {
  id: string;
  label: string;
  hint: string;
  keywords: string;
  icon: LucideIcon;
  run(editor: Editor, range: Range): void;
}

const block = (editor: Editor, range: Range) => editor.chain().focus().deleteRange(range);

/** The blocks offered by the "/" menu. A new block type is one more entry here. */
const ITEMS: SlashItem[] = [
  { id: "text", label: "Texte", hint: "Paragraphe simple", keywords: "texte paragraphe text", icon: Pilcrow, run: (e, r) => block(e, r).setParagraph().run() },
  { id: "h1", label: "Titre 1", hint: "Grand titre de section", keywords: "titre1 h1 heading", icon: Heading1, run: (e, r) => block(e, r).setNode("heading", { level: 1 }).run() },
  { id: "h2", label: "Titre 2", hint: "Titre de sous-section", keywords: "titre2 h2 heading", icon: Heading2, run: (e, r) => block(e, r).setNode("heading", { level: 2 }).run() },
  { id: "h3", label: "Titre 3", hint: "Petit titre", keywords: "titre3 h3 heading", icon: Heading3, run: (e, r) => block(e, r).setNode("heading", { level: 3 }).run() },
  { id: "todo", label: "Liste de tâches", hint: "Cases à cocher", keywords: "taches todo checkbox case", icon: ListChecks, run: (e, r) => block(e, r).toggleTaskList().run() },
  { id: "bullets", label: "Liste à puces", hint: "Liste simple", keywords: "puces liste bullet", icon: List, run: (e, r) => block(e, r).toggleBulletList().run() },
  { id: "numbers", label: "Liste numérotée", hint: "Liste ordonnée", keywords: "numerotee liste ordered", icon: ListOrdered, run: (e, r) => block(e, r).toggleOrderedList().run() },
  { id: "quote", label: "Citation", hint: "Mettre un passage en avant", keywords: "citation quote", icon: TextQuote, run: (e, r) => block(e, r).toggleBlockquote().run() },
  { id: "code", label: "Code", hint: "Bloc de code", keywords: "code bloc", icon: Code2, run: (e, r) => block(e, r).toggleCodeBlock().run() },
  { id: "divider", label: "Séparateur", hint: "Ligne horizontale", keywords: "separateur ligne divider hr", icon: Minus, run: (e, r) => block(e, r).setHorizontalRule().run() },
];

const plain = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/\s+/g, "");

interface MenuState {
  open: boolean;
  items: SlashItem[];
  index: number;
  rect: DOMRect | null;
  select(item: SlashItem): void;
}

// The suggestion plugin lives outside React; this tiny store is the bridge to the menu component.
let menu: MenuState = { open: false, items: [], index: 0, rect: null, select: () => {} };
const listeners = new Set<() => void>();
function setMenu(patch: Partial<MenuState>): void {
  menu = { ...menu, ...patch };
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const SlashCommand = Extension.create({
  name: "slashCommand",
  addProseMirrorPlugins() {
    return [
      Suggestion<SlashItem, SlashItem>({
        editor: this.editor,
        char: "/",
        allow: ({ state, range }) => !state.doc.resolve(range.from).parent.type.spec.code,
        items: ({ query }) => {
          const needle = plain(query);
          return ITEMS.filter((item) => plain(item.label).includes(needle) || item.keywords.includes(needle));
        },
        command: ({ editor, range, props }) => props.run(editor, range),
        render: () => ({
          onStart: (props) =>
            setMenu({ open: true, items: props.items, index: 0, rect: props.clientRect?.() ?? null, select: props.command }),
          onUpdate: (props) =>
            setMenu({
              items: props.items,
              index: Math.min(menu.index, Math.max(0, props.items.length - 1)),
              rect: props.clientRect?.() ?? menu.rect,
              select: props.command,
            }),
          onExit: () => setMenu({ open: false }),
          onKeyDown: ({ event }) => {
            if (!menu.open || menu.items.length === 0) return false;
            if (event.key === "ArrowDown") setMenu({ index: (menu.index + 1) % menu.items.length });
            else if (event.key === "ArrowUp") setMenu({ index: (menu.index - 1 + menu.items.length) % menu.items.length });
            else if (event.key === "Enter" || event.key === "Tab") menu.select(menu.items[menu.index]!);
            else return false;
            return true;
          },
        }),
      }),
    ];
  },
});

export function SlashMenu() {
  const state = useSyncExternalStore(subscribe, () => menu);
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!state.open || !state.rect || !ref.current) return setPosition(null);
    const height = ref.current.offsetHeight;
    const below = state.rect.bottom + 6;
    const top = below + height > window.innerHeight - 8 ? Math.max(8, state.rect.top - height - 6) : below;
    setPosition({ left: Math.min(state.rect.left, window.innerWidth - 300), top });
  }, [state.open, state.rect, state.items.length]);

  useLayoutEffect(() => {
    ref.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [state.index]);

  if (!state.open || !state.rect) return null;
  return createPortal(
    <div
      ref={ref}
      role="listbox"
      aria-label="Insérer un bloc"
      className={cx(panel, "fixed max-h-[330px] w-[280px] overflow-y-auto p-1")}
      style={{ left: position?.left ?? 0, top: position?.top ?? 0, visibility: position ? "visible" : "hidden" }}
    >
      {state.items.length === 0 ? (
        <div className="px-2 py-1.5 text-muted">Aucun bloc ne correspond</div>
      ) : (
        <>
          <div className={menuLabel}>Blocs de base</div>
          {state.items.map((item, index) => (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={index === state.index}
              className={cx("flex w-full items-center gap-2.5 rounded px-1.5 py-1 text-left", index === state.index && "bg-hover")}
              onMouseEnter={() => setMenu({ index })}
              onMouseDown={(event) => {
                event.preventDefault();
                state.select(item);
              }}
            >
              <span className="flex size-9 flex-none items-center justify-center rounded-md border border-line bg-bg">
                <item.icon className="size-[18px] text-muted" strokeWidth={1.75} />
              </span>
              <span className="min-w-0">
                <span className="block truncate">{item.label}</span>
                <span className="block truncate text-xs text-muted">{item.hint}</span>
              </span>
            </button>
          ))}
        </>
      )}
    </div>,
    document.body,
  );
}
