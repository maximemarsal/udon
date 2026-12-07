import { Extension } from "@tiptap/core";
import { isColorId } from "./colors";

/** Blocks whose text or background can be coloured as a whole. */
export const COLORABLE = ["paragraph", "heading", "blockquote", "bulletList", "orderedList", "taskList", "listItem", "taskItem", "callout"];

const colorAttr = (name: string) => ({
  default: null,
  parseHTML: (element: HTMLElement) => {
    const value = element.getAttribute(`data-${name}`);
    return isColorId(value) ? value : null;
  },
  renderHTML: (attributes: Record<string, unknown>) => (isColorId(attributes[name]) ? { [`data-${name}`]: attributes[name] } : {}),
});

/** Colour of a whole block. The value is the name of a theme colour, so it suits light and dark screens. */
export const BlockColor = Extension.create({
  name: "blockColor",
  addGlobalAttributes() {
    return [{ types: COLORABLE, attributes: { color: colorAttr("color"), background: colorAttr("background") } }];
  },
});
