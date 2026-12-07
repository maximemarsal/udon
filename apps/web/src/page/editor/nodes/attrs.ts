import type { Attribute } from "@tiptap/core";

/**
 * An attribute of a block kept as a `data-` attribute in HTML, so that it survives a copy and paste.
 * Values are plain strings or numbers: they are merged between people like the rest of the document.
 */
export function dataAttr(name: string, options: { numeric?: boolean; fallback?: string | number | null } = {}): Attribute {
  const fallback = options.fallback ?? null;
  const key = `data-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
  return {
    default: fallback,
    parseHTML: (element) => {
      const raw = element.getAttribute(key);
      if (raw === null) return fallback;
      if (!options.numeric) return raw;
      const value = Number(raw);
      return Number.isFinite(value) ? value : fallback;
    },
    renderHTML: (attributes) => {
      const value = attributes[name] as string | number | null;
      return value === null || value === fallback ? {} : { [key]: String(value) };
    },
  };
}

export const textOf = (value: unknown): string => (typeof value === "string" ? value : "");
