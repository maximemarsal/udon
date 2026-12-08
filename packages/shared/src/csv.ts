/** CSV as text, apart from any database: what the browser's import and export and the server's imports share. */

/**
 * A spreadsheet runs a cell that starts with one of these as a formula, which can fetch a URL
 * or run a command: an exported cell must never start with one.
 */
const RUNS = /^'*[=+\-@\t\r]/;

/**
 * Written before a cell a spreadsheet would run, the apostrophe makes it plain text there. A cell
 * that already starts with apostrophes before such a sign gets one more, so `unprotectCell` can
 * always take exactly one away and give back what was written.
 */
export function protectCell(text: string): string {
  return RUNS.test(text) ? `'${text}` : text;
}

/** What `protectCell` was given. A spreadsheet's own leading apostrophe means the same and goes too. */
export function unprotectCell(text: string): string {
  return text.startsWith("'") && RUNS.test(text) ? text.slice(1) : text;
}

/** One line of a CSV file, cells quoted when they need it. */
export function csvRow(cells: string[], separator: string): string {
  return cells.map((text) => (/["\n\r;,\t]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text)).join(separator);
}

/** The separator of a CSV text: whichever of `;`, `,` or tab its first line uses most. */
export function separatorOf(input: string): string {
  const text = input.replace(/^﻿/, "");
  const firstLine = text.slice(0, text.search(/\r?\n/) === -1 ? text.length : text.search(/\r?\n/));
  return [";", ",", "\t"].map((char) => ({ char, count: firstLine.split(char).length })).sort((a, b) => b.count - a.count)[0]!.char;
}

/**
 * Reads CSV text into lines of cells, quoted cells included; blank lines are left out. The separator
 * is guessed from the first line unless the writer is known to use one.
 */
export function parseCsv(input: string, knownSeparator?: string): string[][] {
  const text = input.replace(/^\ufeff/, "");
  const separator = knownSeparator ?? separatorOf(text);
  const lines: string[][] = [];
  let line: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[index + 1] === '"') (cell += '"'), index++;
      else quoted = false;
    } else if (char === '"' && cell === "") quoted = true;
    else if (char === separator) (line.push(cell), (cell = ""));
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index++;
      line.push(cell);
      lines.push(line);
      [line, cell] = [[], ""];
    } else cell += char;
  }
  if (cell !== "" || line.length > 0) lines.push([...line, cell]);
  return lines.filter((cells) => cells.some((value) => value.trim() !== ""));
}
