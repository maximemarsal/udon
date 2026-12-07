import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { t } from "../../../i18n";
import { cx, panel } from "../../../ui";
import { backgroundColor, COLORS, textColor, type ColorId } from "../colors";

/** Shared look of the toolbars that float over the text. */
export const toolbar = cx(panel, "flex items-center gap-0.5 p-1");

export function ToolButton({ label, active, className, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={cx("flex h-7 min-w-7 flex-none items-center justify-center gap-1 rounded px-1.5 text-sm hover:bg-hover", active ? "text-accent" : "text-ink", className)}
      // The toolbar never takes the keyboard away from the text.
      onMouseDown={(event) => event.preventDefault()}
      {...props}
    >
      {children}
    </button>
  );
}

export const Separator = () => <span className="mx-0.5 h-4 w-px flex-none bg-line" />;

/** A button of a toolbar that unfolds a list under it. The list closes when a choice is made, or on a click elsewhere. */
export function ToolMenu({
  label,
  trigger,
  width = 220,
  align = "start",
  children,
}: {
  label: string;
  trigger: ReactNode;
  width?: number;
  /** Which edge of the button the list lines up with. */
  align?: "start" | "end";
  children(close: () => void): ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    // Under a button near the bottom of the window, the list would unfold out of sight.
    list.current?.scrollIntoView({ block: "nearest" });
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative flex-none">
      <ToolButton label={label} aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen(!open)}>
        {trigger}
      </ToolButton>
      {open && (
        <div
          ref={list}
          role="menu"
          className={cx(panel, "absolute top-full mt-1.5 max-h-80 scroll-mb-3 overflow-y-auto p-1", align === "end" ? "right-0" : "left-0")}
          style={{ width }}
          onMouseDown={(event) => event.preventDefault()}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function MenuRow({
  icon,
  trailing,
  active,
  danger,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon?: ReactNode; trailing?: ReactNode; active?: boolean; danger?: boolean }) {
  return (
    <button
      type="button"
      role="menuitem"
      className={cx("flex h-7 w-full items-center gap-2 rounded px-2 text-left text-sm hover:bg-hover disabled:opacity-40", danger ? "text-danger" : active ? "text-accent" : "text-ink")}
      {...props}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {trailing}
    </button>
  );
}

export const MenuHeading = ({ children }: { children: ReactNode }) => <div className="px-2 pb-1 pt-2 text-xs font-medium text-faint first:pt-1.5">{children}</div>;

/** The two palettes offered for a passage or for a block: colour of the text, colour behind it. */
export function ColorRows({
  text,
  background,
  onText,
  onBackground,
}: {
  text: ColorId | null;
  background: ColorId | null;
  onText(color: ColorId | null): void;
  onBackground(color: ColorId | null): void;
}) {
  const letter = "flex size-5 flex-none items-center justify-center rounded border border-line text-xs font-semibold";
  return (
    <>
      <MenuHeading>{t("Couleur du texte")}</MenuHeading>
      <MenuRow active={text === null} icon={<span className={letter}>A</span>} onClick={() => onText(null)}>
        {t("Par défaut")}
      </MenuRow>
      {COLORS.map((color) => (
        <MenuRow
          key={color.id}
          active={text === color.id}
          icon={
            <span className={letter} style={{ color: textColor(color.id) }}>
              A
            </span>
          }
          onClick={() => onText(color.id)}
        >
          {color.label}
        </MenuRow>
      ))}
      <MenuHeading>{t("Arrière-plan")}</MenuHeading>
      <MenuRow active={background === null} icon={<span className={letter}>A</span>} onClick={() => onBackground(null)}>
        {t("Par défaut")}
      </MenuRow>
      {COLORS.map((color) => (
        <MenuRow
          key={color.id}
          active={background === color.id}
          icon={
            <span className={letter} style={{ background: backgroundColor(color.id) }}>
              A
            </span>
          }
          onClick={() => onBackground(color.id)}
        >
          {color.label}
        </MenuRow>
      ))}
    </>
  );
}
