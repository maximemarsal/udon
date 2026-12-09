import { isFileList, type Page, type Property, type View } from "@app/shared";
import { FileText, Plus } from "lucide-react";
import { t } from "../i18n";
import { isImage } from "../lib/files";
import { lookOf } from "../page/Cover";
import { cx } from "../ui";
import { NameInput } from "./BoardView";
import { ValueDisplay } from "./cells";
import type { ViewProps } from "./DatabaseView";
import { writeValue } from "./meta";

/** What the top of a gallery card shows, as an image address or a background, or nothing. */
function coverOf(row: Page, view: View, properties: Record<string, Property>): { image?: string; background?: string } | null {
  const choice = view.config.cardCover ?? "cover";
  if (choice === "none") return null;
  if (choice === "cover") {
    const look = lookOf(row.cover);
    if (!look) return null;
    return look.kind === "image" ? { image: look.url } : { background: look.css };
  }
  const property = properties[choice];
  const files = property?.type === "files" ? row.props[property.id] : undefined;
  const image = isFileList(files) ? files.find(isImage) : undefined;
  return image ? { image: image.url } : null;
}

const CARD_WIDTH = { small: 180, medium: 240, large: 320 } as const;

/** Rows as cards in a grid, each with its cover or first image above its title and properties. */
export function GalleryView({ view, db, rows, columns, values, canEdit, openRow, addRow, fresh, onFreshHandled }: ViewProps) {
  const shown = columns.filter((column) => column.visible && column.property.type !== "title").map((column) => column.property);
  const titleProperty = db.properties.find((property) => property.type === "title");
  const size = view.config.cardSize ?? "medium";
  const withCover = (view.config.cardCover ?? "cover") !== "none";
  return (
    <div className="grid gap-3 py-3" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${CARD_WIDTH[size]}px, 1fr))` }}>
      {rows.map((row) => {
        const cover = coverOf(row, view, db.propertiesById);
        const naming = fresh === row.id;
        return (
          <div
            key={row.id}
            role="button"
            tabIndex={0}
            className="group flex cursor-pointer flex-col overflow-hidden rounded-lg border border-line bg-raised text-sm shadow-[0_1px_2px_rgb(0_0_0/0.05)] outline-none hover:border-line-strong focus-visible:ring-2 focus-visible:ring-accent/70"
            onClick={() => !naming && openRow(row.id)}
            onKeyDown={(event) => event.key === "Enter" && event.target === event.currentTarget && openRow(row.id)}
          >
            {withCover && (
              <div className={cx("relative flex-none border-b border-line bg-hover", size === "small" ? "h-24" : size === "large" ? "h-48" : "h-36")} style={cover?.background ? { background: cover.background } : undefined}>
                {cover?.image ? (
                  <img src={cover.image} alt="" loading="lazy" draggable={false} className="absolute inset-0 size-full object-cover" />
                ) : (
                  !cover && <span className="absolute inset-0 flex items-center justify-center text-3xl opacity-60">{row.icon ?? <FileText className="size-8 text-faint" strokeWidth={1.25} />}</span>
                )}
              </div>
            )}
            <div className="min-w-0 px-2.5 py-2">
              <div className="flex min-w-0 items-start gap-1.5">
                {row.icon && <span className="flex-none">{row.icon}</span>}
                {naming && titleProperty ? (
                  <NameInput onDone={(title) => (title && writeValue(row, titleProperty, title), onFreshHandled())} />
                ) : (
                  <span className={cx("min-w-0 break-words font-medium", !row.title && "text-faint")}>{row.title || t("Sans titre")}</span>
                )}
              </div>
              {shown.map((property) => {
                const value = ValueDisplay({ page: row, property, values, readOnly: !canEdit });
                if (value === null || (property.type === "checkbox" && row.props[property.id] !== true)) return null;
                return (
                  <div key={property.id} title={property.name} className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1 text-[13px] text-muted">
                    {value}
                    {property.type === "checkbox" && <span className="truncate">{property.name}</span>}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
      {canEdit && (
        <button
          type="button"
          className={cx("flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-line text-sm text-muted hover:bg-hover hover:text-ink", withCover ? "min-h-40" : "min-h-16")}
          onClick={() => addRow()}
        >
          <Plus className="size-4" /> {t("Nouveau")}
        </button>
      )}
    </div>
  );
}

/** Rows one under the other, their title on the left and their properties to the right, as a plain list reads. */
export function ListView({ db, rows, columns, values, canEdit, openRow, addRow, fresh, onFreshHandled }: ViewProps) {
  const shown = columns.filter((column) => column.visible && column.property.type !== "title").map((column) => column.property);
  const titleProperty = db.properties.find((property) => property.type === "title");
  return (
    <div className="py-1">
      {rows.length === 0 && <p className="px-2 py-6 text-center text-sm text-muted">{t("Aucune ligne")}</p>}
      <div role="list">
        {rows.map((row) => {
          const naming = fresh === row.id;
          return (
            <div
              key={row.id}
              role="listitem"
              tabIndex={0}
              className="flex min-h-9 cursor-pointer items-center gap-3 rounded-md border-b border-line/60 px-2 text-sm outline-none hover:bg-hover focus-visible:bg-hover"
              onClick={() => !naming && openRow(row.id)}
              onKeyDown={(event) => event.key === "Enter" && event.target === event.currentTarget && openRow(row.id)}
            >
              <span className="flex w-5 flex-none justify-center">{row.icon ?? <FileText className="size-4 text-faint" strokeWidth={1.75} />}</span>
              <span className="min-w-0 flex-1 truncate">
                {naming && titleProperty ? (
                  <NameInput onDone={(title) => (title && writeValue(row, titleProperty, title), onFreshHandled())} />
                ) : (
                  <span className={cx("font-medium", !row.title && "text-faint")}>{row.title || t("Sans titre")}</span>
                )}
              </span>
              <span className="flex min-w-0 flex-none items-center justify-end gap-3 text-[13px] text-muted max-md:hidden">
                {shown.map((property) => {
                  const value = ValueDisplay({ page: row, property, values, readOnly: !canEdit });
                  if (value === null || (property.type === "checkbox" && row.props[property.id] !== true)) return null;
                  return (
                    <span key={property.id} title={property.name} className="flex max-w-48 items-center gap-1 overflow-hidden">
                      {value}
                      {property.type === "checkbox" && <span className="truncate">{property.name}</span>}
                    </span>
                  );
                })}
              </span>
            </div>
          );
        })}
      </div>
      {canEdit && (
        <button type="button" className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-sm text-muted hover:bg-hover" onClick={() => addRow()}>
          <Plus className="size-4" /> {t("Nouveau")}
        </button>
      )}
    </div>
  );
}
