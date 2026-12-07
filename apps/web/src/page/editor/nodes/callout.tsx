import { mergeAttributes, Node } from "@tiptap/core";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { Popover } from "radix-ui";
import { useState } from "react";
import { t } from "../../../i18n";
import { cx, panel } from "../../../ui";
import { isColorId } from "../colors";
import { useEditable } from "../context";
import { dataAttr, textOf } from "./attrs";
import { contained } from "./contained";

const DEFAULT_ICON = "💡";

const ICONS = "💡 ℹ️ ⚠️ ❗ ✅ ❌ ❓ 📌 📎 📝 🔥 ⭐ 🎯 🚀 💬 👉 🔒 🔑 📅 ⏰ 💰 📦 🛠️ ⚙️ 🧪 🎉 ❤️ 👀 🧭 📣 🌱 🏆".split(" ");

/** A framed passage with an icon, to make it stand out. Its colour is the background colour of the block. */
export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return { icon: dataAttr("icon", { fallback: DEFAULT_ICON }) };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="callout"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes({ "data-type": "callout" }, HTMLAttributes), 0];
  },

  addNodeView() {
    return ReactNodeViewRenderer(contained(CalloutView));
  },
});

function CalloutView({ node, editor, updateAttributes }: ReactNodeViewProps) {
  const [open, setOpen] = useState(false);
  const editable = useEditable(editor);
  const icon = textOf(node.attrs.icon) || DEFAULT_ICON;
  const background = isColorId(node.attrs.background) ? node.attrs.background : "gray";
  const color = isColorId(node.attrs.color) ? node.attrs.color : undefined;

  return (
    <NodeViewWrapper className="block-callout" data-background={background} data-color={color}>
      {editable ? (
        <Popover.Root open={open} onOpenChange={setOpen}>
          <Popover.Trigger asChild>
            <button type="button" contentEditable={false} aria-label={t("Changer l'icône")} className="block-callout-icon">
              {icon}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content align="start" sideOffset={4} className={cx(panel, "grid w-[304px] grid-cols-8 gap-0.5 p-2")}>
              {ICONS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  className="flex size-8 items-center justify-center rounded text-xl hover:bg-hover"
                  onClick={() => {
                    updateAttributes({ icon: emoji });
                    setOpen(false);
                  }}
                >
                  {emoji}
                </button>
              ))}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      ) : (
        <span contentEditable={false} className="block-callout-icon">
          {icon}
        </span>
      )}
      <NodeViewContent className="min-w-0 flex-1" />
    </NodeViewWrapper>
  );
}
