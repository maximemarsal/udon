import type { Editor, Range } from "@tiptap/core";
import { isChangeOrigin } from "@tiptap/extension-collaboration";
import type { EditorState, PluginKey, Transaction } from "@tiptap/pm/state";
import type { SuggestionOptions } from "@tiptap/suggestion";
import { Fragment, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cx, menuLabel, panel } from "../../ui";

/** One line of a menu opened by typing a trigger character ("/" for blocks, "@" for mentions). */
export interface MenuItem {
  id: string;
  /** Items that follow each other with the same group are shown under one heading. */
  group: string;
  label: string;
  hint?: string;
  icon: ReactNode;
}

interface MenuState {
  open: boolean;
  /** The editor being typed in: several can be on screen (a page and a row opened beside it), each draws only its own menu. */
  owner: Editor | null;
  label: string;
  empty: string;
  items: MenuItem[];
  index: number;
  /** Where the trigger text is on screen, asked again on every layout so the menu follows scrolling. */
  anchor: (() => DOMRect | null) | null;
  select(item: MenuItem): void;
}

// The suggestion plugins live outside React; this tiny store is the bridge to the menu component.
let menu: MenuState = { open: false, owner: null, label: "", empty: "", items: [], index: 0, anchor: null, select: () => {} };
const listeners = new Set<() => void>();
function setMenu(patch: Partial<MenuState>): void {
  menu = { ...menu, ...patch };
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The `render` option of a suggestion plugin, showing its items in the shared menu. */
export function menuRenderer<T extends MenuItem>(texts: { label: string; empty: string }): NonNullable<SuggestionOptions<T, T>["render"]> {
  return () => ({
    onStart: (props) =>
      setMenu({
        open: true,
        owner: props.editor,
        ...texts,
        items: props.items,
        index: 0,
        anchor: props.clientRect ?? null,
        select: (item) => props.command(item as T),
      }),
    onUpdate: (props) =>
      setMenu({
        items: props.items,
        index: Math.min(menu.index, Math.max(0, props.items.length - 1)),
        anchor: props.clientRect ?? menu.anchor,
        select: (item) => props.command(item as T),
      }),
    onExit: (props) => {
      // Leaving one editor for another closes here after the other has opened its own menu: that one stays.
      if (menu.owner === props.editor) setMenu({ open: false, owner: null, anchor: null });
    },
    onKeyDown: ({ event }) => {
      if (!menu.open || menu.items.length === 0) return false;
      if (event.key === "ArrowDown") setMenu({ index: (menu.index + 1) % menu.items.length });
      else if (event.key === "ArrowUp") setMenu({ index: (menu.index - 1 + menu.items.length) % menu.items.length });
      else if (event.key === "Enter" || event.key === "Tab") menu.select(menu.items[menu.index]!);
      else return false;
      return true;
    },
  });
}

const GAP = 6;
const MARGIN = 8;
const MAX_HEIGHT = 360;
const WIDTH = 300;

interface Placement {
  left: number;
  top: number;
  maxHeight: number;
}

/** What an editor shows while the menu belongs to another one, or to none. */
const closed: MenuState = menu;

export function SuggestionMenu({ editor }: { editor: Editor | null }) {
  const shared = useSyncExternalStore(subscribe, () => menu);
  const state = shared.owner === editor ? shared : closed;
  const ref = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<Placement | null>(null);

  useLayoutEffect(() => {
    if (!state.open) return setPlacement(null);
    const place = () => {
      const rect = state.anchor?.();
      const element = ref.current;
      if (!rect || !element) return;
      // The menu takes the side with the most room and never grows over the line being typed.
      const below = window.innerHeight - rect.bottom - GAP - MARGIN;
      const above = rect.top - GAP - MARGIN;
      const wanted = Math.min(element.scrollHeight + 2, MAX_HEIGHT);
      const goesBelow = below >= wanted || below >= above;
      const maxHeight = Math.max(120, Math.min(MAX_HEIGHT, goesBelow ? below : above));
      const height = Math.min(wanted, maxHeight);
      setPlacement({
        left: Math.max(MARGIN, Math.min(rect.left, window.innerWidth - WIDTH - MARGIN)),
        top: goesBelow ? rect.bottom + GAP : Math.max(MARGIN, rect.top - GAP - height),
        maxHeight,
      });
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [state.open, state.anchor, state.items]);

  useLayoutEffect(() => {
    ref.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [state.index, placement]);

  if (!state.open) return null;
  return createPortal(
    <div
      ref={ref}
      role="listbox"
      aria-label={state.label}
      className={cx(panel, "fixed overflow-y-auto p-1")}
      style={{
        width: WIDTH,
        left: placement?.left ?? 0,
        top: placement?.top ?? 0,
        maxHeight: placement?.maxHeight ?? MAX_HEIGHT,
        visibility: placement ? "visible" : "hidden",
      }}
      // Keeps the caret in the text while the menu is used with the mouse.
      onMouseDown={(event) => event.preventDefault()}
    >
      {state.items.length === 0 ? (
        <div className="px-2 py-1.5 text-muted">{state.empty}</div>
      ) : (
        state.items.map((item, index) => (
          <Fragment key={item.id}>
            {item.group !== state.items[index - 1]?.group && <div className={menuLabel}>{item.group}</div>}
            <button
              type="button"
              role="option"
              aria-selected={index === state.index}
              className={cx("flex w-full items-center gap-2.5 rounded px-1.5 py-1 text-left", index === state.index && "bg-hover")}
              onMouseMove={() => index !== menu.index && setMenu({ index })}
              onClick={() => state.select(item)}
            >
              <span className="flex size-9 flex-none items-center justify-center rounded-md border border-line bg-bg text-muted">{item.icon}</span>
              <span className="min-w-0">
                <span className="block truncate">{item.label}</span>
                {item.hint && <span className="block truncate text-xs text-muted">{item.hint}</span>}
              </span>
            </button>
          </Fragment>
        ))
      )}
    </div>,
    document.body,
  );
}

/**
 * Queries may contain spaces ("base de données", a full name), so a trigger typed in a sentence would keep
 * its menu open for the rest of the line: past the first space, the menu stays only while something matches.
 */
export function keepsMenu(state: EditorState, range: Range, matches: (query: string) => boolean): boolean {
  const query = state.doc.textBetween(range.from + 1, range.to);
  if (!/\s/.test(query)) return true;
  return !/^\s/.test(query) && matches(query);
}

/**
 * A menu opens when its trigger is typed on this screen. Without this, putting the caret next to
 * a "/" written long ago, or an edit by someone else while the caret is there, would open it too.
 * Called while a transaction is applied: `editor.state` is still the state before it.
 */
export function opensMenu(key: PluginKey, editor: Editor, transaction: Transaction): boolean {
  const wasOpen = Boolean((key.getState(editor.state) as { active?: boolean } | undefined)?.active);
  return wasOpen || (transaction.docChanged && !isChangeOrigin(transaction));
}
