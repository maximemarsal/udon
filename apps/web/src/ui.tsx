import clsx, { type ClassValue } from "clsx";
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from "react";
import { t } from "./i18n";
import { colorOf } from "./lib/collab-state";
import { useStore } from "./lib/store";

export const cx = (...values: ClassValue[]) => clsx(values);

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "outline" };

export function Button({ variant = "ghost", className, type = "button", ...props }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        "inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-3 text-sm font-medium transition-colors disabled:opacity-50",
        variant === "primary" && "bg-accent text-accent-ink hover:brightness-110",
        variant === "ghost" && "text-muted hover:bg-hover hover:text-ink",
        variant === "outline" && "border border-line-strong text-ink hover:bg-hover",
        className,
      )}
      {...props}
    />
  );
}

export function IconButton({
  label,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx(
        "inline-flex size-6 flex-none items-center justify-center rounded text-muted transition-colors hover:bg-active hover:text-ink",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export function TextInput({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cx(
        "h-9 w-full rounded-md border border-line-strong bg-bg px-3 text-sm text-ink placeholder:text-faint focus:border-accent focus:ring-2 focus:ring-accent/20",
        className,
      )}
      {...props}
    />
  );
}

/** Shared look of every floating panel: menus, popovers, pickers. */
export const panel = "pop z-50 rounded-lg bg-raised text-ink shadow-pop";
const menuEntry =
  "flex w-full cursor-default select-none items-center gap-2 rounded px-2 text-left text-sm text-ink outline-none data-[highlighted]:bg-hover data-[disabled]:opacity-40 hover:bg-hover";
export const menuItem = `h-7 ${menuEntry}`;
/** A menu entry with a second line under its name. */
export const menuItemTall = `min-h-7 py-1 ${menuEntry}`;
export const menuLabel = "px-2 pb-1 pt-1.5 text-xs font-medium text-faint";

export function Avatar({ id, name, size = 22 }: { id: string; name: string; size?: number }) {
  return (
    <span
      title={name}
      className="inline-flex flex-none select-none items-center justify-center rounded-full font-semibold text-white"
      style={{ width: size, height: size, fontSize: size * 0.46, background: colorOf(id) }}
    >
      {(name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
}

export function Toasts() {
  const toasts = useStore((state) => state.toasts);
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-[100] flex flex-col items-center gap-2">
      {toasts.map((toast) => (
        <div key={toast.id} role="status" className="pop max-w-md rounded-lg bg-ink px-3.5 py-2 text-sm text-bg shadow-pop">
          {toast.message}
        </div>
      ))}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cx("inline-block size-4 animate-spin rounded-full border-2 border-line-strong border-t-muted", className)}
      aria-label={t("Chargement")}
    />
  );
}
