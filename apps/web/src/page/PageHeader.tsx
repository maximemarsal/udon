import type { Page } from "@app/shared";
import { SmilePlus } from "lucide-react";
import { Popover } from "radix-ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { mutate } from "../lib/store";
import { Button, cx, panel } from "../ui";
import { AddCoverButton } from "./Cover";
import { titleSize } from "./format";

const EMOJIS =
  "📄 📝 📌 📎 📚 📖 🗂️ 🗒️ 📅 📊 📈 💡 ✅ ⭐ 🔥 🎯 🚀 🧭 🏠 🏢 🛠️ ⚙️ 🔒 🔑 💼 💰 🧾 🛒 📦 🚚 ☎️ ✉️ 💬 👋 👥 🤝 🧑‍💻 🎨 🖼️ 🎬 🎵 📷 🍽️ ☕ 🌱 🌍 ☀️ 🌙 ❤️ 💙 💚 💛 🧡 💜 ⚠️ ❓ 🔍 🧪 🩺 🎓 ✈️ 🏖️ 🏆 🎉".split(
    " ",
  );

/** The icon and the title of a page, both editable in place. `compact` is for a page shown in a side panel. */
export function PageHeader({ page, editable, compact, onEnter }: { page: Page; editable: boolean; compact?: boolean; onEnter(): void }) {
  const [draft, setDraft] = useState(page.title);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef({ draft, title: page.title });
  latest.current = { draft, title: page.title };
  const area = useRef<HTMLTextAreaElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  // Someone else renamed the page: follow, unless a local edit is about to be sent.
  useEffect(() => {
    if (!dirty.current) setDraft(page.title);
  }, [page.title]);

  const commit = () => {
    clearTimeout(timer.current);
    if (!dirty.current) return;
    dirty.current = false;
    if (latest.current.draft !== latest.current.title) {
      mutate([{ type: "page.update", id: page.id, patch: { title: latest.current.draft } }]);
    }
  };
  useEffect(() => commit, []); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const element = area.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [draft]);

  useEffect(() => {
    if (!page.title && editable) area.current?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const setIcon = (icon: string | null) => {
    mutate([{ type: "page.update", id: page.id, patch: { icon } }]);
    setPickerOpen(false);
  };

  return (
    <div className="group/header">
      <Popover.Root open={pickerOpen} onOpenChange={setPickerOpen}>
        <div className={cx("flex items-end gap-1 pb-2", compact ? "h-14" : "h-[76px]", !editable && "pointer-events-none")}>
          <Popover.Trigger asChild>
            {page.icon ? (
              <button type="button" aria-label={t("Changer l'icône")} className={cx("-ml-1 rounded-lg px-1 leading-none hover:bg-hover", compact ? "text-[40px]" : "text-[58px]")}>
                {page.icon}
              </button>
            ) : (
              <button
                type="button"
                className={cx(
                  "-ml-1.5 flex h-7 items-center gap-1.5 rounded-md px-1.5 text-sm text-faint opacity-0 hover:bg-hover focus-visible:opacity-100 group-hover/header:opacity-100 data-[state=open]:opacity-100",
                  !editable && "invisible",
                )}
              >
                <SmilePlus className="size-4" /> {t("Ajouter une icône")}
              </button>
            )}
          </Popover.Trigger>
          {editable && !page.cover && (
            <span className="opacity-0 focus-within:opacity-100 group-hover/header:opacity-100">
              <AddCoverButton page={page} />
            </span>
          )}
        </div>
        <Popover.Portal>
          <Popover.Content align="start" sideOffset={4} className={cx(panel, "w-[304px] p-2")}>
            <div className="grid grid-cols-8 gap-0.5">
              {EMOJIS.map((emoji) => (
                <button key={emoji} type="button" className="flex size-8 items-center justify-center rounded text-xl hover:bg-hover" onClick={() => setIcon(emoji)}>
                  {emoji}
                </button>
              ))}
            </div>
            {page.icon && (
              <Button className="mt-2 w-full" onClick={() => setIcon(null)}>
                {t("Retirer l'icône")}
              </Button>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <textarea
        ref={area}
        rows={1}
        value={draft}
        placeholder={t("Sans titre")}
        aria-label={t("Titre de la page")}
        data-page-title
        readOnly={!editable}
        className={cx("page-title block w-full resize-none overflow-hidden bg-transparent font-bold leading-[1.2] tracking-tight placeholder:text-faint/70", titleSize(compact, page.format?.smallText))}
        onChange={(event) => {
          setDraft(event.target.value.replace(/\n/g, " "));
          dirty.current = true;
          clearTimeout(timer.current);
          timer.current = setTimeout(commit, 400);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            commit();
            onEnter();
          }
        }}
      />
    </div>
  );
}
