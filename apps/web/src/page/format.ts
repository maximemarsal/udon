import type { Page, PageFormat, PageFormatPatch } from "@app/shared";
import { mutate } from "../lib/store";
import { cx } from "../ui";

/** The classes that set a page in its font and size of text: its title and body, wherever it is shown. */
export function formatClass(format: PageFormat | undefined): string {
  return cx(format?.font && `page-font-${format.font}`, format?.smallText && "page-small");
}

/** The width of the column a page is written in: as wide as the window for a database or when asked. */
export function widthClass(page: Pick<Page, "kind" | "format">): string {
  return page.kind === "database" || page.format?.fullWidth ? "px-6 md:px-16" : "max-w-[788px] px-6 md:px-10";
}

/** Changes some settings of a page, leaving the others as they are, even if someone changes them at the same time. */
export function setFormat(page: Page, patch: PageFormatPatch): boolean {
  return mutate([{ type: "page.update", id: page.id, patch: { format: patch } }]);
}

/** Whether the page is locked against changes made by accident. */
export const isLocked = (page: Page | undefined): boolean => page?.format?.locked === true;

/** The size of a title: smaller in a side panel, and on a page set in small text. */
export function titleSize(compact: boolean | undefined, small: boolean | undefined): string {
  if (compact) return small ? "text-[26px]" : "text-[30px]";
  return small ? "text-[32px]" : "text-[40px]";
}
