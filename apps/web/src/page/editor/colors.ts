import { t } from "../../i18n";
/** The nine colours of the interface, shared by text, highlights, callouts and block backgrounds. */
export const COLORS = [
  { id: "gray", label: t("Gris") },
  { id: "brown", label: t("Marron") },
  { id: "orange", label: t("Orange") },
  { id: "yellow", label: t("Jaune") },
  { id: "green", label: t("Vert") },
  { id: "blue", label: t("Bleu") },
  { id: "purple", label: t("Violet") },
  { id: "pink", label: t("Rose") },
  { id: "red", label: t("Rouge") },
] as const;

export type ColorId = (typeof COLORS)[number]["id"];

// Colours are stored as references to theme variables, so a document reads well in light and dark.
export const textColor = (id: ColorId) => `var(--text-${id})`;
export const backgroundColor = (id: ColorId) => `var(--tag-${id})`;

export function isColorId(value: unknown): value is ColorId {
  return COLORS.some((color) => color.id === value);
}

/** The colour a stored value refers to, or null when it is not one of the theme. */
export function colorIdOf(value: unknown): ColorId | null {
  const id = typeof value === "string" ? /^var\(--(?:text|tag)-([a-z]+)\)$/.exec(value)?.[1] : undefined;
  return isColorId(id) ? id : null;
}
