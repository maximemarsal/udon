import { createElement, Fragment, type ReactNode } from "react";
import { en } from "./en";

export type Language = "fr" | "en";

const STORAGE_KEY = "language";

/** The choice made on this device, otherwise the language of the browser: French for French speakers, English for everyone else. */
function initialLanguage(): Language {
  // Storage can be refused (private browsing, blocked cookies): the browser language then decides.
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(STORAGE_KEY);
  } catch {}
  if (saved === "fr" || saved === "en") return saved;
  return navigator.language.toLowerCase().startsWith("fr") ? "fr" : "en";
}

/**
 * Decided once, when the page loads, and never changed afterwards: a text may be translated anywhere,
 * even in a constant built when a module is first read, and still be right.
 */
export const language: Language = initialLanguage();

/** Each language under its own name, in the order they are offered. */
export const languageNames: Record<Language, string> = { fr: "Français", en: "English" };

/** What every date and number is formatted with. */
export const locale = language === "fr" ? "fr-FR" : "en-US";

document.documentElement.lang = language;

type Values = Record<string, string | number>;

const fill = (text: string, values: Values) => text.replace(/\{(\w+)\}/g, (placeholder, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : placeholder));

/**
 * The text in the language of the person. The French sentence is the key: it is returned as written in French,
 * looked up in the dictionary in English, and kept in French when the dictionary does not have it.
 * `{name}` placeholders are then replaced by the values given.
 */
export function t(text: string, values?: Values): string {
  const translated = language === "en" && Object.hasOwn(en, text) ? en[text]! : text;
  return values ? fill(translated, values) : translated;
}

/**
 * `t` for the rare word that is one in French and two in English: "Tableau" is a board among the views and
 * a table among the blocks. The context says which is meant; the dictionary has it as `Tableau [vue]`.
 */
export function tContext(context: string, text: string): string {
  const key = `${text} [${context}]`;
  return language === "en" && Object.hasOwn(en, key) ? en[key]! : text;
}

/** `t` for a sentence that holds elements (a name in bold, a link): the pieces of the sentence, with each placeholder replaced by its element. */
export function rich(text: string, values: Record<string, ReactNode>): ReactNode {
  return t(text)
    .split(/(\{\w+\})/)
    .map((part, index) => {
      const name = part.slice(1, -1);
      return createElement(Fragment, { key: index }, part.startsWith("{") && Object.hasOwn(values, name) ? values[name] : part);
    });
}

const pluralRules = new Intl.PluralRules(locale);
const countFormat = new Intl.NumberFormat(locale);

/** A number of things, written as the language writes numbers. */
export const formatCount = (count: number): string => countFormat.format(count);

/**
 * The sentence for one thing or for several, chosen the way the language counts: zero is singular in French
 * and plural in English. `{count}` is the number itself, written as the language writes numbers.
 */
export function plural(count: number, one: string, other: string, values?: Values): string {
  return t(pluralRules.select(count) === "one" ? one : other, { ...values, count: formatCount(count) });
}

/**
 * Sentences of the server and of the shared package that carry a value. Both only write French: the web app
 * recognises these by their shape, the fixed ones are found in the dictionary as they are.
 */
export const remoteTemplates = [
  "Caractère inattendu : « {char} ».",
  "« {text} » n'est pas attendu ici.",
  "Il manque les parenthèses après « {name} ».",
  "{name}() attend une date.",
  "« {name} » n'existe qu'à l'intérieur de map(), filter(), find(), some() ou every().",
  "« {name} » est inconnu. Pour lire une propriété, écrivez prop(\"{name}\").",
  "{name}() attend une liste et une expression, par exemple liste.{name}(current > 0).",
  "La fonction « {name} » n'existe pas.",
  "Aucune propriété ne s'appelle « {name} ».",
  "Trop d'éléments à dupliquer d'un coup : la limite est de {count} pages et lignes.",
  "Cette base compte plus de {count} lignes : la modification ne peut pas s'appliquer à toutes.",
  "Une base de données ne peut pas dépasser {count} lignes, corbeille comprise.",
  "La page « {page} » est trop longue ou trop imbriquée pour être importée.",
];

/** A template as a pattern: each placeholder captures a value, and has to hold the same one wherever it comes back. */
function patternOf(template: string): RegExp {
  const seen = new Set<string>();
  const source = template
    .replace(/[.*+?^$()[\]\\|]/g, "\\$&")
    .replace(/\{(\w+)\}/g, (_placeholder, name: string) => {
      if (seen.has(name)) return `\\k<${name}>`;
      seen.add(name);
      return `(?<${name}>.+)`;
    });
  return new RegExp(`^${source}$`, "s");
}

const remotePatterns = remoteTemplates.map((template) => ({ template, pattern: patternOf(template) }));

/** A message written by the server or by the shared package (a refusal, a formula error), in the language of the person. */
export function translateRemote(message: string): string {
  if (language === "fr" || Object.hasOwn(en, message)) return t(message);
  for (const { template, pattern } of remotePatterns) {
    const values = pattern.exec(message)?.groups;
    if (values) return t(template, values);
  }
  return message;
}

/** The name of a person as the server gives it: it writes "Compte supprimé" for someone whose account no longer exists. */
export function personName(name: string): string {
  return name === "Compte supprimé" ? t("Compte supprimé") : name;
}

/** Saves the choice and loads the page again: everything already on screen was written in the other language. */
export function setLanguage(next: Language): void {
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    return;
  }
  window.location.reload();
}
