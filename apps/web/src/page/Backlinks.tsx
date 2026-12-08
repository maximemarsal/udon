import type { Page } from "@app/shared";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";
import { Popover } from "radix-ui";
import { useState } from "react";
import { PageIcon } from "../collab/PageIcon";
import { plural, t } from "../i18n";
import { useBacklinks } from "../lib/navigation";
import { useStore } from "../lib/store";
import { cx, panel } from "../ui";

/** Under the title: how many pages link to this one, and which, in a list that opens on a click. */
export function Backlinks({ page }: { page: Page }) {
  const { pages, refresh } = useBacklinks(page.id);
  const [open, setOpen] = useState(false);
  // Titles as they are now, for the pages loaded here; the server's answer otherwise.
  const known = useStore((state) => state.records.pages);
  if (!pages || pages.length === 0) return null;
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) refresh();
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          className="-ml-1.5 mt-1 flex h-7 print:hidden items-center gap-1.5 rounded-md px-1.5 text-sm text-muted hover:bg-hover data-[state=open]:bg-hover"
        >
          <ArrowUpRight className="size-4" strokeWidth={1.75} />
          {plural(pages.length, "{count} rétrolien", "{count} rétroliens")}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} className={cx(panel, "max-h-80 w-72 overflow-y-auto p-1")}>
          <div className="px-2 pb-1 pt-1.5 text-xs font-medium text-faint">{t("Pages qui mènent ici")}</div>
          {pages.map((summary) => {
            const shown = known[summary.id] ?? summary;
            return (
              <Link
                key={summary.id}
                to="/p/$pageId"
                params={{ pageId: summary.id }}
                className="flex h-8 items-center gap-2 rounded-md px-2 hover:bg-hover"
                onClick={() => setOpen(false)}
              >
                <PageIcon page={shown} className="w-5 text-[15px]" />
                <span className={cx("min-w-0 flex-1 truncate", !shown.title && "text-faint")}>{shown.title || t("Sans titre")}</span>
              </Link>
            );
          })}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
