import {
  isDerived,
  newId,
  OPTION_COLORS,
  optionsOf,
  positionBetween,
  positionsAfter,
  readValue,
  valueText,
  type ID,
  type Op,
  type Page,
  type PropValue,
  type Property,
  type SelectOption,
  type ValueContext,
} from "@app/shared";
import { locale, plural, t } from "../i18n";
import { mutate, notify } from "../lib/store";
import { csvRow, parseCsv, protectCell, separatorOf, unprotectCell } from "./csv-text";
import { plain } from "./editors";
import { parseNumber, parseTypedDay, uniqueName } from "./meta";

/**
 * Spreadsheets set to a decimal comma (French ones among them) expect semicolons between columns. The
 * file follows the spreadsheet of this computer, not the language of the application; the import reads
 * the decimal separator from the column separator, so a file always comes back as it left.
 */
const decimalComma = (1.5).toLocaleString().includes(",");

function cellText(row: Page, property: Property, values: ValueContext): string {
  const value = readValue(row, property, values);
  if (property.type === "checkbox") return value === true ? t("Oui") : t("Non");
  // Written as a number: a spreadsheet reads "-12" as minus twelve and runs nothing.
  if (typeof value === "number" && property.type !== "unique_id") return value.toLocaleString(undefined, { useGrouping: false, maximumFractionDigits: 10 });
  if (typeof value === "boolean") return value ? t("Oui") : t("Non");
  return protectCell(valueText(row, property, values));
}

export function toCsv(rows: Page[], properties: Property[], values: ValueContext): string {
  const separator = decimalComma ? ";" : ",";
  const lines = [csvRow(properties.map((property) => protectCell(property.name)), separator)];
  for (const row of rows) lines.push(csvRow(properties.map((property) => cellText(row, property, values)), separator));
  return lines.join("\r\n");
}

export function downloadCsv(name: string, csv: string): void {
  // The byte-order mark makes spreadsheets read accents correctly.
  const url = URL.createObjectURL(new Blob(["﻿", csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name.replace(/[\\/:*?"<>|]/g, " ").trim() || t("base")}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

const MAX_ROWS = 10_000;
const importable = new Set(["text", "number", "select", "multi_select", "status", "date", "checkbox", "url", "email", "phone"]);

/**
 * Adds the lines of a CSV file to a database. Columns are matched to properties by name;
 * the others become text properties, and options that do not exist yet are created.
 */
export async function importCsv(input: string, databaseId: ID, properties: Property[], rows: Page[]): Promise<void> {
  // What `toCsv` protected from spreadsheets is read back as it was written.
  const [header, ...lines] = parseCsv(input).map((cells) => cells.map(unprotectCell));
  // A file separated by semicolons writes decimals with a comma: that is how it was exported, by this
  // application or by a spreadsheet, whatever the language of the person importing it.
  const fileComma = separatorOf(input) === ";";
  if (!header || lines.length === 0) return notify(t("Ce fichier ne contient aucune ligne à importer."));
  if (lines.length > MAX_ROWS) return notify(t("Ce fichier dépasse {count} lignes : importez-le en plusieurs fois.", { count: MAX_ROWS.toLocaleString(locale) }));

  const setup: Op[] = [];
  const names = properties.map((property) => property.name);
  const titleProperty = properties.find((property) => property.type === "title");
  let lastPosition = properties.reduce<string | null>((max, property) => (max === null || property.position > max ? property.position : max), null);
  let titleColumn = header.findIndex((name) => titleProperty && plain(name) === plain(titleProperty.name));
  if (titleColumn === -1) titleColumn = 0;

  // What each column of the file fills: nothing, the title, or a property (with the options known so far).
  const columns = header.map((raw, index): { property: Property; options: SelectOption[] } | null => {
    if (index === titleColumn) return null;
    const name = raw.trim() || t("Colonne {index}", { index: index + 1 });
    const existing = properties.find((property) => plain(property.name) === plain(name));
    if (existing) return importable.has(existing.type) && !isDerived(existing) ? { property: existing, options: [...optionsOf(existing.config)] } : null;
    const created: Extract<Op, { type: "property.create" }> = {
      type: "property.create",
      id: newId(),
      databaseId,
      name: uniqueName(name.slice(0, 200), names),
      propertyType: "text",
      position: (lastPosition = positionBetween(lastPosition, null)),
    };
    names.push(created.name);
    setup.push(created);
    return { property: { id: created.id, workspaceId: "", databaseId, name: created.name, type: "text", config: {}, position: created.position, seq: 0 }, options: [] };
  });

  const optionFor = (column: { property: Property; options: SelectOption[] }, name: string): string => {
    const found = column.options.find((option) => plain(option.name) === plain(name));
    if (found) return found.id;
    const option: SelectOption = {
      id: newId(),
      name: name.slice(0, 100),
      color: OPTION_COLORS[(column.options.length + 1) % OPTION_COLORS.length]!,
      ...(column.property.type === "status" ? { group: "todo" as const } : {}),
    };
    column.options.push(option);
    setup.push({ type: "option.create", propertyId: column.property.id, option });
    return option.id;
  };

  const read = (column: { property: Property; options: SelectOption[] }, raw: string): PropValue | undefined => {
    const text = raw.trim();
    if (text === "") return undefined;
    switch (column.property.type) {
      case "number":
        return parseNumber(text, column.property.config.numberFormat === "percent", fileComma) ?? undefined;
      case "checkbox":
        return /^(oui|yes|true|vrai|1|x|✓)$/i.test(text);
      case "select":
      case "status":
        return optionFor(column, text);
      case "multi_select":
        return [...new Set(text.split(",").map((part) => part.trim()).filter(Boolean).map((part) => optionFor(column, part)))];
      case "date": {
        const [from, to] = text.split(/\s*(?:→|->)\s*/);
        // A moment, as the export writes one when the date has its time: kept whole, in its own time zone.
        const moment = (part: string | undefined) => (part && /^\d{4}-\d{2}-\d{2}T/.test(part) && !Number.isNaN(Date.parse(part)) ? new Date(part).toISOString() : null);
        const startMoment = moment(from);
        if (startMoment) {
          const endMoment = moment(to);
          return { start: startMoment, ...(endMoment && endMoment >= startMoment ? { end: endMoment } : {}), includeTime: true };
        }
        const start = parseTypedDay(from!.slice(0, 10)) ?? parseTypedDay(from!);
        const end = to ? (parseTypedDay(to.slice(0, 10)) ?? parseTypedDay(to)) : null;
        return start ? (end && end >= start ? { start, end } : { start }) : undefined;
      }
      default:
        return text.slice(0, 20_000);
    }
  };

  const last = rows.reduce<string | null>((max, row) => (max === null || row.position > max ? row.position : max), null);
  const positions = positionsAfter(last, lines.length);
  const creations = lines.map((cells, index): Op => {
    const props: Record<ID, PropValue> = {};
    columns.forEach((column, position) => {
      const value = column ? read(column, cells[position] ?? "") : undefined;
      if (column && value !== undefined) props[column.property.id] = value;
    });
    return { type: "page.create", id: newId(), parentId: databaseId, kind: "page", title: (cells[titleColumn] ?? "").trim().slice(0, 500), position: positions[index]!, props };
  });

  // The schema goes first, then the rows in batches the server accepts. Each batch counts the
  // lines it adds once the server accepted it: the rows on screen are only a promise until then.
  const all = [...setup, ...creations];
  const imported: Promise<number>[] = [];
  for (let start = 0; start < all.length; start += 400) {
    const batch = all.slice(start, start + 400);
    const added = batch.filter((op) => op.type === "page.create").length;
    let queued = false;
    const accepted = new Promise<boolean>((resolve) => (queued = mutate(batch, resolve)));
    if (!queued) break;
    imported.push(accepted.then((ok) => (ok ? added : 0)));
  }
  const counts = await Promise.all(imported);
  const done = counts.reduce((total, count) => total + count, 0);
  notify(
    done === lines.length
      ? plural(done, "{count} ligne importée.", "{count} lignes importées.")
      : plural(done, "Import incomplet : {count} ligne importée sur {total}. Vérifiez le fichier et réessayez.", "Import incomplet : {count} lignes importées sur {total}. Vérifiez le fichier et réessayez.", {
          total: lines.length.toLocaleString(locale),
        }),
  );
}
