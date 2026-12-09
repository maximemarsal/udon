import type { Page } from "@app/shared";
import { ImagePlus, Upload } from "lucide-react";
import { Popover } from "radix-ui";
import { useRef, useState } from "react";
import { t } from "../i18n";
import { uploadFile } from "../lib/files";
import { mutate, notify } from "../lib/store";
import { Button, cx, menuLabel, panel } from "../ui";
import { isStoredFile } from "./editor/urls";

/** Built-in covers. A page stores `gradient:<name>`, so the colours can evolve without touching pages. */
const GRADIENTS: Record<string, { label: string; css: string }> = {
  aurore: { label: t("Aurore"), css: "linear-gradient(120deg, #f6d365, #fda085)" },
  lagon: { label: t("Lagon"), css: "linear-gradient(120deg, #84fab0, #8fd3f4)" },
  crepuscule: { label: t("Crépuscule"), css: "linear-gradient(120deg, #a18cd1, #fbc2eb)" },
  ocean: { label: t("Océan"), css: "linear-gradient(120deg, #4facfe, #00c6fb)" },
  foret: { label: t("Forêt"), css: "linear-gradient(120deg, #0ba360, #3cba92)" },
  braise: { label: t("Braise"), css: "linear-gradient(120deg, #f85032, #f9d423)" },
  ardoise: { label: t("Ardoise"), css: "linear-gradient(120deg, #434343, #7b8794)" },
  sable: { label: t("Sable"), css: "linear-gradient(120deg, #e6dada, #c9b8a0)" },
};
const GRADIENT_PREFIX = "gradient:";

export type CoverLook = { kind: "gradient"; css: string } | { kind: "image"; url: string };

/** What a stored cover value shows. Anything that is neither a known gradient nor an image address shows nothing. */
export function lookOf(cover: string | null): CoverLook | null {
  if (!cover) return null;
  if (cover.startsWith(GRADIENT_PREFIX)) {
    const gradient = GRADIENTS[cover.slice(GRADIENT_PREFIX.length)];
    return gradient ? { kind: "gradient", css: gradient.css } : null;
  }
  return isStoredFile(cover) || /^https:\/\//i.test(cover) ? { kind: "image", url: cover } : null;
}

const setCover = (page: Page, cover: string | null) => mutate([{ type: "page.update", id: page.id, patch: { cover } }]);

/** The cover image across the top of a page, with its controls. Renders nothing without a cover. */
export function Cover({ page, editable }: { page: Page; editable: boolean }) {
  const look = lookOf(page.cover);
  if (!page.cover) return null;
  return (
    <div className="group/cover relative h-[26vh] max-h-[280px] min-h-[140px] w-full flex-none bg-hover">
      {look?.kind === "gradient" && <div className="absolute inset-0" style={{ background: look.css }} />}
      {look?.kind === "image" && <img src={look.url} alt="" className="absolute inset-0 size-full object-cover" draggable={false} />}
      {editable && (
        <div className="absolute bottom-3 right-4 flex gap-1 opacity-0 focus-within:opacity-100 group-hover/cover:opacity-100 has-[[data-state=open]]:opacity-100 max-md:opacity-100 md:right-16">
          <CoverPicker page={page}>
            <button type="button" className="h-7 rounded-md bg-raised/90 px-2 text-xs font-medium text-ink shadow-pop hover:bg-raised">
              {t("Changer la couverture")}
            </button>
          </CoverPicker>
          <button
            type="button"
            className="h-7 rounded-md bg-raised/90 px-2 text-xs font-medium text-ink shadow-pop hover:bg-raised"
            onClick={() => setCover(page, null)}
          >
            {t("Retirer")}
          </button>
        </div>
      )}
    </div>
  );
}

/** The "Ajouter une couverture" action shown beside "Ajouter une icône" when the page has no cover. */
export function AddCoverButton({ page }: { page: Page }) {
  const names = Object.keys(GRADIENTS);
  return (
    <button
      type="button"
      className="flex h-7 items-center gap-1.5 rounded-md px-1.5 text-sm text-faint hover:bg-hover"
      // A cover appears at once, as in a blank document that gets its first colour; the picker is then on the cover itself.
      onClick={() => setCover(page, `${GRADIENT_PREFIX}${names[Math.floor(Math.random() * names.length)]!}`)}
    >
      <ImagePlus className="size-4" /> {t("Ajouter une couverture")}
    </button>
  );
}

function CoverPicker({ page, children }: { page: Page; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|gif|webp|avif)$/.test(file.type)) return notify(t("Choisissez une image PNG, JPEG, GIF, WebP ou AVIF."));
    setUploading(true);
    try {
      const stored = await uploadFile(file);
      setCover(page, stored.url);
      setOpen(false);
    } catch (error) {
      notify(error instanceof Error ? error.message : t("L'envoi de l'image a échoué."));
    } finally {
      setUploading(false);
    }
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} collisionPadding={8} className={cx(panel, "w-[296px] p-2")}>
          <div className={menuLabel}>{t("Couleurs")}</div>
          <div className="grid grid-cols-4 gap-1.5 px-1 pb-2">
            {Object.entries(GRADIENTS).map(([name, gradient]) => (
              <button
                key={name}
                type="button"
                aria-label={gradient.label}
                title={gradient.label}
                aria-pressed={page.cover === `${GRADIENT_PREFIX}${name}`}
                className="h-10 rounded-md ring-accent ring-offset-2 ring-offset-raised hover:brightness-105 aria-pressed:ring-2"
                style={{ background: gradient.css }}
                onClick={() => setCover(page, `${GRADIENT_PREFIX}${name}`)}
              />
            ))}
          </div>
          <input ref={input} type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" hidden onChange={(event) => void upload(event.target.files?.[0])} />
          <Button variant="outline" className="w-full" disabled={uploading} onClick={() => input.current?.click()}>
            <Upload className="size-4" /> {uploading ? t("Envoi en cours…") : t("Importer une image")}
          </Button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
