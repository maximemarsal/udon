import { createValueContext, trashedAbove, valueText, type Page } from "@app/shared";
import { blocksToHtml, blocksToMarkdown, docToBlocks, exportFileName, htmlDocument, htmlTable, markdownTable, type ExportContext } from "@app/shared/export";
import { language, locale, t } from "../i18n";
import { borrowPageDoc } from "../lib/collab";
import { propertiesByDatabase } from "../lib/hooks";
import { notify, useStore } from "../lib/store";

export type ExportFormat = "markdown" | "html";

/** How long the body of the page may take to arrive before the export gives up. */
const BODY_TIMEOUT_MS = 15_000;

const longDay = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" });

/** What the file needs from this workspace: titles of the pages the reader sees, names, full addresses. */
function exportContext(): ExportContext {
  const { records, members } = useStore.getState();
  return {
    pageTitle(id) {
      const page = records.pages[id];
      return page && !page.deletedAt && !trashedAbove(records.pages, id) ? page.title : null;
    },
    personName: (id) => members[id]?.name ?? null,
    href: (path) => `${window.location.origin}${path}`,
    day(value) {
      const [year, month, day] = value.split("-").map(Number);
      return year && month && day ? longDay.format(new Date(year, month - 1, day)) : value;
    },
    untitled: t("Sans titre"),
  };
}

/** Waits until the body is readable; fails when it is refused or does not come. */
function whenReady(borrowed: ReturnType<typeof borrowPageDoc>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let stop = () => {};
    const timer = setTimeout(() => finish(new Error("timeout")), BODY_TIMEOUT_MS);
    const finish = (error?: Error) => {
      stop();
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const check = () => {
      const status = borrowed.status();
      if (status === "ready") finish();
      else if (status === "denied") finish(new Error("denied"));
    };
    stop = borrowed.subscribe(check);
    check();
  });
}

/** The body of a page as it is now, read from its live document. */
async function readBody(pageId: string) {
  const borrowed = borrowPageDoc(pageId);
  try {
    await whenReady(borrowed);
    return docToBlocks(borrowed.doc.document);
  } finally {
    borrowed.release();
  }
}

/** The values of a row, as a two-column table: name of the property, value as it reads. */
function rowValues(page: Page): { header: string[]; rows: string[][] } | null {
  if (!page.databaseId) return null;
  const state = useStore.getState();
  const properties = (propertiesByDatabase(state.records.properties).get(page.databaseId) ?? []).filter(
    (property) => property.type !== "title" && property.type !== "button",
  );
  if (properties.length === 0) return null;
  const values = createValueContext(state.records, state.members, new Date(), locale);
  return { header: [t("Propriété"), t("Valeur")], rows: properties.map((property) => [property.name, valueText(page, property, values)]) };
}

function download(name: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/** Saves a page, its row values first when it is a row, as a Markdown file or a page of HTML. */
export async function exportPage(page: Page, format: ExportFormat): Promise<void> {
  let blocks;
  try {
    blocks = await readBody(page.id);
  } catch {
    notify(t("La page n'a pas pu être lue. Réessayez dans un instant."));
    return;
  }
  const context = exportContext();
  const title = page.title || context.untitled;
  const values = rowValues(page);
  if (format === "markdown") {
    const parts = [`# ${page.icon ? `${page.icon} ` : ""}${title}`];
    if (values) parts.push(markdownTable(values.header, values.rows));
    const body = blocksToMarkdown(blocks, context).trimEnd();
    if (body) parts.push(body);
    download(exportFileName(title, "md", context.untitled), `${parts.join("\n\n")}\n`, "text/markdown;charset=utf-8");
  } else {
    const content = (values ? htmlTable(values.header, values.rows) : "") + blocksToHtml(blocks, context);
    download(exportFileName(title, "html", context.untitled), htmlDocument({ title, icon: page.icon, content, lang: language }), "text/html;charset=utf-8");
  }
}

/**
 * Prints the page as it shows, without the sidebar and the buttons around it. The browser's print
 * window also saves it as a PDF.
 */
export function printPage(asPdf: boolean): void {
  if (asPdf) notify(t("Choisissez « Enregistrer au format PDF » comme imprimante."));
  // Once the message is on screen: printing stops the page until the window closes.
  setTimeout(() => window.print(), asPdf ? 300 : 0);
}
