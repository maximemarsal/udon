import type { Page } from "@app/shared";
import { Link } from "@tanstack/react-router";
import { ChevronsRight, CloudOff, SmilePlus } from "lucide-react";
import { Popover } from "radix-ui";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DatabaseView } from "../database/DatabaseView";
import { RowProperties } from "../database/RowProperties";
import { useAncestors, usePage } from "../lib/hooks";
import { fetchPage, mutate, useStore } from "../lib/store";
import { setSidebarOpen, useUi } from "../lib/ui-state";
import { pageRoute } from "../router";
import { PageIcon } from "../shell/Shell";
import { Avatar, Button, cx, IconButton, panel, Spinner } from "../ui";
import { Editor } from "./Editor";

export function PageScreen() {
  const { pageId } = pageRoute.useParams();
  const page = usePage(pageId);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    setMissing(false);
    if (useStore.getState().records.pages[pageId]) return;
    let cancelled = false;
    void fetchPage(pageId).then((found) => {
      if (!cancelled && !found) setMissing(true);
    });
    return () => {
      cancelled = true;
    };
    // Also when a page known a moment ago is gone, for instance a creation the server refused.
  }, [pageId, page === undefined]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    document.title = page ? page.title || "Sans titre" : useStore.getState().instance.name;
    // Leaving the page (another screen, sign-out) must not keep its title on the tab.
    return () => {
      document.title = useStore.getState().instance.name;
    };
  }, [page?.title, page]);

  if (!page) {
    return (
      <>
        <Topbar />
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
          {missing ? (
            <>
              <p className="text-lg font-medium">Page introuvable</p>
              <p className="text-muted">Elle n'existe pas, ou vous n'y avez pas accès.</p>
            </>
          ) : (
            <Spinner />
          )}
        </div>
      </>
    );
  }
  return <PageView key={page.id} page={page} />;
}

function Topbar({ page }: { page?: Page }) {
  const sidebarOpen = useUi((state) => state.sidebarOpen);
  const peers = useUi((state) => state.peers);
  const online = useStore((state) => state.online);
  const unsent = useStore((state) => state.unsent);
  const ancestors = useAncestors(page);
  const trail = page ? [...ancestors, page] : [];

  return (
    <header className="flex h-11 flex-none items-center gap-1 px-3">
      {!sidebarOpen && (
        <IconButton label="Afficher la barre latérale" onClick={() => setSidebarOpen(true)}>
          <ChevronsRight className="size-4" />
        </IconButton>
      )}
      <nav aria-label="Fil d'Ariane" className="flex min-w-0 flex-1 items-center text-sm">
        {trail.map((item, index) => (
          <Fragment key={item.id}>
            {index > 0 && <span className="px-0.5 text-faint">/</span>}
            <Link
              to="/p/$pageId"
              params={{ pageId: item.id }}
              className="flex h-6 min-w-0 max-w-56 items-center gap-1.5 rounded px-1.5 hover:bg-hover"
            >
              <PageIcon page={item} className="text-sm" />
              <span className={cx("truncate", !item.title && "text-faint")}>{item.title || "Sans titre"}</span>
            </Link>
          </Fragment>
        ))}
      </nav>
      {(!online || unsent) && (
        <span className="flex items-center gap-1.5 rounded-md bg-hover px-2 py-1 text-xs text-muted" role="status">
          <CloudOff className="size-3.5" />
          {unsent ? "Hors ligne : vos modifications seront envoyées au retour du réseau" : "Hors ligne, reconnexion…"}
        </span>
      )}
      {peers.length > 0 && (
        <div className="flex items-center -space-x-1.5 pl-2" aria-label="Personnes sur cette page">
          {peers.slice(0, 5).map((peer) => (
            <span key={peer.id} className="rounded-full ring-2 ring-bg">
              <Avatar id={peer.id} name={peer.name} size={24} />
            </span>
          ))}
        </div>
      )}
    </header>
  );
}

function PageView({ page }: { page: Page }) {
  const role = useStore((state) => state.workspace?.role);
  const pages = useStore((state) => state.records.pages);
  const isDatabase = page.kind === "database";
  const bodyRef = useRef<HTMLDivElement>(null);

  // The page itself, or the closest parent, may be in the trash.
  let trashed: Page | undefined;
  for (let cursor: Page | undefined = page, guard = 0; cursor && guard < 100; guard++) {
    if (cursor.deletedAt) trashed = cursor;
    cursor = cursor.parentId ? pages[cursor.parentId] : undefined;
  }

  return (
    <>
      <Topbar page={page} />
      {trashed && (
        <div className="flex flex-none items-center justify-center gap-3 bg-danger/10 px-4 py-2 text-sm text-danger">
          {trashed.id === page.id ? "Cette page est dans la corbeille." : "Cette page se trouve dans une page mise à la corbeille."}
          <Button variant="outline" className="h-7 border-danger/40 text-danger" onClick={() => mutate([{ type: "page.restore", id: trashed.id }])}>
            Restaurer
          </Button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={cx("mx-auto w-full pt-14", isDatabase ? "px-6 md:px-16" : "max-w-[788px] px-6 md:px-10")}>
          <PageHeader page={page} onEnter={() => bodyRef.current?.querySelector<HTMLElement>(".ProseMirror")?.focus()} />
          {page.databaseId && <RowProperties page={page} />}
          <div ref={bodyRef} className="mt-3">
            {isDatabase ? (
              <DatabaseView database={page} />
            ) : (
              // The body lives on the server: it opens once the page itself is confirmed there.
              page.seq > 0 && <Editor key={page.id} pageId={page.id} editable={role !== "guest"} />
            )}
          </div>
        </div>
      </div>
    </>
  );
}

const EMOJIS =
  "📄 📝 📌 📎 📚 📖 🗂️ 🗒️ 📅 📊 📈 💡 ✅ ⭐ 🔥 🎯 🚀 🧭 🏠 🏢 🛠️ ⚙️ 🔒 🔑 💼 💰 🧾 🛒 📦 🚚 ☎️ ✉️ 💬 👋 👥 🤝 🧑‍💻 🎨 🖼️ 🎬 🎵 📷 🍽️ ☕ 🌱 🌍 ☀️ 🌙 ❤️ 💙 💚 💛 🧡 💜 ⚠️ ❓ 🔍 🧪 🩺 🎓 ✈️ 🏖️ 🏆 🎉".split(
    " ",
  );

function PageHeader({ page, onEnter }: { page: Page; onEnter(): void }) {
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
    if (!page.title) area.current?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const setIcon = (icon: string | null) => {
    mutate([{ type: "page.update", id: page.id, patch: { icon } }]);
    setPickerOpen(false);
  };

  return (
    <div className="group/header">
      <Popover.Root open={pickerOpen} onOpenChange={setPickerOpen}>
        <div className="flex h-[76px] items-end pb-2">
          <Popover.Trigger asChild>
            {page.icon ? (
              <button type="button" aria-label="Changer l'icône" className="-ml-1 rounded-lg px-1 text-[58px] leading-none hover:bg-hover">
                {page.icon}
              </button>
            ) : (
              <button
                type="button"
                className="-ml-1.5 flex h-7 items-center gap-1.5 rounded-md px-1.5 text-sm text-faint opacity-0 hover:bg-hover focus-visible:opacity-100 group-hover/header:opacity-100 data-[state=open]:opacity-100"
              >
                <SmilePlus className="size-4" /> Ajouter une icône
              </button>
            )}
          </Popover.Trigger>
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
                Retirer l'icône
              </Button>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <textarea
        ref={area}
        rows={1}
        value={draft}
        placeholder="Sans titre"
        aria-label="Titre de la page"
        className="block w-full resize-none overflow-hidden bg-transparent text-[40px] font-bold leading-[1.2] tracking-tight placeholder:text-faint/70"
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
