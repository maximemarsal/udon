import type { Page } from "@app/shared";
import { FileText, Table2 } from "lucide-react";
import { cx } from "../ui";

export function PageIcon({ page, className }: { page: Pick<Page, "icon" | "kind">; className?: string }) {
  if (page.icon) return <span className={cx("flex-none text-center leading-none", className)}>{page.icon}</span>;
  const Icon = page.kind === "database" ? Table2 : FileText;
  return <Icon className={cx("size-4 flex-none text-muted", className)} strokeWidth={1.75} />;
}
