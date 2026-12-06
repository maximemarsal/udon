import { createDatabaseOps, newId, positionBetween, type ID, type Member, type Page } from "@app/shared";
import { useNavigate, useParams, useRouterState } from "@tanstack/react-router";
import {
  Check,
  ChevronRight,
  ChevronsLeft,
  Copy,
  FileText,
  Link2,
  LogOut,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Table2,
  Trash2,
  UserPlus,
} from "lucide-react";
import { Dialog, DropdownMenu, Popover } from "radix-ui";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "../lib/api";
import { ROOT, useLocalStorage, useTree } from "../lib/hooks";
import { loadTrash, mutate, notify, signOut, useStore } from "../lib/store";
import { isNarrowScreen, setSidebarOpen, useUi } from "../lib/ui-state";
import { router } from "../router";
import { Avatar, Button, cx, IconButton, menuItem, menuLabel, panel, TextInput } from "../ui";

/** Creates a page or a database at the end of its siblings and opens it. */
export function createPage(parentId: ID | null, kind: "page" | "database", siblings: Page[]): void {
  const position = positionBetween(siblings.at(-1)?.position, null);
  let id = newId();
  let ok: boolean;
  if (kind === "page") {
    ok = mutate([{ type: "page.create", id, parentId, kind: "page", position }]);
  } else {
    const created = createDatabaseOps({ parentId, position, titlePropertyName: "Nom", viewName: "Table" });
    id = created.databaseId;
    ok = mutate(created.ops);
  }
  if (ok) void router.navigate({ to: "/p/$pageId", params: { pageId: id } });
}

export function PageIcon({ page, className }: { page: Pick<Page, "icon" | "kind">; className?: string }) {
  if (page.icon) return <span className={cx("flex-none text-center leading-none", className)}>{page.icon}</span>;
  const Icon = page.kind === "database" ? Table2 : FileText;
  return <Icon className={cx("size-4 flex-none text-muted", className)} strokeWidth={1.75} />;
}

export function Shell({ children }: { children: ReactNode }) {
  const open = useUi((state) => state.sidebarOpen);
  const path = useRouterState({ select: (state) => state.location.pathname });
  // On a phone, choosing a page puts the drawer away.
  useEffect(() => {
    if (isNarrowScreen()) setSidebarOpen(false);
  }, [path]);
  return (
    <div className="flex h-full">
      {open && (
        <>
          <div className="fixed inset-0 z-30 bg-black/30 md:hidden" aria-hidden onClick={() => setSidebarOpen(false)} />
          <Sidebar />
        </>
      )}
      <main className="flex min-w-0 flex-1 flex-col">{children}</main>
    </div>
  );
}

function Sidebar() {
  const workspace = useStore((state) => state.workspace)!;
  const user = useStore((state) => state.user)!;
  const tree = useTree();
  const roots = tree.get(ROOT) ?? [];
  const { pageId: activeId } = useParams({ strict: false }) as { pageId?: string };
  const pages = useStore((state) => state.records.pages);
  const [expanded, setExpanded] = useLocalStorage<string[]>("sidebar.expanded", []);
  const [membersOpen, setMembersOpen] = useState(false);

  // Reveal the open page in the tree.
  useEffect(() => {
    const missing: string[] = [];
    let cursor = activeId ? pages[activeId]?.parentId : null;
    for (let guard = 0; cursor && guard < 100; guard++) {
      if (!expanded.includes(cursor)) missing.push(cursor);
      cursor = pages[cursor]?.parentId;
    }
    if (missing.length > 0) setExpanded([...expanded, ...missing]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  const toggle = (id: string, open?: boolean) => {
    const isOpen = expanded.includes(id);
    if (open ?? !isOpen) {
      if (!isOpen) setExpanded([...expanded, id]);
    } else setExpanded(expanded.filter((item) => item !== id));
  };

  return (
    <aside className="group/side flex w-[264px] flex-none flex-col border-r border-line bg-side max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-40 max-md:w-[min(300px,85vw)] max-md:shadow-xl">
      <div className="flex h-11 flex-none items-center gap-1 px-2">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 text-left font-medium hover:bg-hover">
              <span className="flex size-5 flex-none items-center justify-center rounded bg-accent text-xs font-bold text-accent-ink">
                {(workspace.name[0] ?? "A").toUpperCase()}
              </span>
              <span className="truncate">{workspace.name}</span>
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="start" sideOffset={4} className={cx(panel, "w-64 p-1")}>
              <div className="flex items-center gap-2.5 px-2 py-2">
                <Avatar id={user.id} name={user.name} size={28} />
                <div className="min-w-0">
                  <div className="truncate font-medium">{user.name}</div>
                  <div className="truncate text-xs text-muted">{user.email}</div>
                </div>
              </div>
              <DropdownMenu.Separator className="my-1 h-px bg-line" />
              <DropdownMenu.Item className={menuItem} onSelect={() => setMembersOpen(true)}>
                <UserPlus className="size-4 text-muted" /> Membres et invitations
              </DropdownMenu.Item>
              <DropdownMenu.Item className={menuItem} onSelect={() => void signOut()}>
                <LogOut className="size-4 text-muted" /> Se déconnecter
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        <IconButton label="Masquer la barre latérale" className="opacity-0 group-hover/side:opacity-100 max-md:opacity-100" onClick={() => setSidebarOpen(false)}>
          <ChevronsLeft className="size-4" />
        </IconButton>
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <div className="group/head flex h-7 items-center justify-between pl-2 pr-0.5 pt-1">
          <span className="text-xs font-medium text-faint">Pages</span>
          <IconButton label="Nouvelle page" className="opacity-0 group-hover/head:opacity-100" onClick={() => createPage(null, "page", roots)}>
            <Plus className="size-4" />
          </IconButton>
        </div>
        {roots.map((page) => (
          <TreeNode key={page.id} page={page} depth={0} tree={tree} activeId={activeId} expanded={expanded} onToggle={toggle} />
        ))}
        <div className="mt-2 space-y-px">
          <SideAction icon={<Plus className="size-4" />} onClick={() => createPage(null, "page", roots)}>
            Nouvelle page
          </SideAction>
          <SideAction icon={<Table2 className="size-4" strokeWidth={1.75} />} onClick={() => createPage(null, "database", roots)}>
            Nouvelle base de données
          </SideAction>
          <Trash />
        </div>
      </nav>
      <MembersDialog open={membersOpen} onOpenChange={setMembersOpen} />
    </aside>
  );
}

function SideAction({ icon, children, ...props }: { icon: ReactNode; children: ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className="flex h-[30px] w-full items-center gap-2 rounded-md px-2 text-left text-muted hover:bg-hover" {...props}>
      <span className="flex size-5 items-center justify-center">{icon}</span>
      {children}
    </button>
  );
}

interface TreeProps {
  page: Page;
  depth: number;
  tree: Map<string, Page[]>;
  activeId: string | undefined;
  expanded: string[];
  onToggle(id: string, open?: boolean): void;
}

function TreeNode({ page, depth, tree, activeId, expanded, onToggle }: TreeProps) {
  const navigate = useNavigate();
  const children = tree.get(page.id) ?? [];
  const isOpen = expanded.includes(page.id);
  const isActive = page.id === activeId;
  const canNest = page.kind === "page";

  return (
    <div>
      <div
        role="treeitem"
        aria-selected={isActive}
        aria-expanded={canNest ? isOpen : undefined}
        tabIndex={0}
        className={cx(
          "group/item flex h-[30px] cursor-pointer select-none items-center gap-1 rounded-md pr-1 text-muted hover:bg-hover",
          isActive && "bg-active/70 font-medium text-ink",
        )}
        style={{ paddingLeft: 4 + depth * 14 }}
        onClick={() => void navigate({ to: "/p/$pageId", params: { pageId: page.id } })}
        onKeyDown={(event) => {
          if (event.key === "Enter") void navigate({ to: "/p/$pageId", params: { pageId: page.id } });
        }}
      >
        {canNest ? (
          <IconButton
            label={isOpen ? "Replier" : "Déplier"}
            className="size-5"
            onClick={(event) => {
              event.stopPropagation();
              onToggle(page.id);
            }}
          >
            <ChevronRight className={cx("size-3.5 transition-transform", isOpen && "rotate-90")} />
          </IconButton>
        ) : (
          <span className="size-5 flex-none" />
        )}
        <PageIcon page={page} className="w-5 text-[15px]" />
        <span className={cx("min-w-0 flex-1 truncate pl-0.5", !page.title && "text-faint")}>{page.title || "Sans titre"}</span>
        <span className="flex flex-none items-center opacity-0 group-hover/item:opacity-100 has-[[data-state=open]]:opacity-100" onClick={(event) => event.stopPropagation()}>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <IconButton label="Actions">
                <MoreHorizontal className="size-4" />
              </IconButton>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content align="start" sideOffset={4} className={cx(panel, "w-56 p-1")}>
                <DropdownMenu.Item
                  className={menuItem}
                  onSelect={() => {
                    void navigator.clipboard?.writeText(`${window.location.origin}/p/${page.id}`);
                    notify("Lien copié.");
                  }}
                >
                  <Link2 className="size-4 text-muted" /> Copier le lien
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className={menuItem}
                  onSelect={() => {
                    if (mutate([{ type: "page.trash", id: page.id }]) && isActive) void navigate({ to: "/" });
                  }}
                >
                  <Trash2 className="size-4 text-muted" /> Mettre à la corbeille
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          {canNest && (
            <IconButton
              label="Ajouter une sous-page"
              onClick={() => {
                onToggle(page.id, true);
                createPage(page.id, "page", children);
              }}
            >
              <Plus className="size-4" />
            </IconButton>
          )}
        </span>
      </div>
      {canNest && isOpen && (
        <div role="group">
          {children.length === 0 ? (
            <div className="flex h-7 items-center text-[13px] text-faint" style={{ paddingLeft: 30 + (depth + 1) * 14 }}>
              Aucune sous-page
            </div>
          ) : (
            children.map((child) => (
              <TreeNode key={child.id} page={child} depth={depth + 1} tree={tree} activeId={activeId} expanded={expanded} onToggle={onToggle} />
            ))
          )}
        </div>
      )}
    </div>
  );
}

function Trash() {
  const pages = useStore((state) => state.records.pages);
  const navigate = useNavigate();
  const trashed = useMemo(
    () =>
      Object.values(pages)
        .filter((page) => page.deletedAt)
        .sort((a, b) => (a.deletedAt! < b.deletedAt! ? 1 : -1)),
    [pages],
  );
  return (
    <Popover.Root onOpenChange={(open) => open && void loadTrash()}>
      <Popover.Trigger asChild>
        <SideAction icon={<Trash2 className="size-4" strokeWidth={1.75} />}>Corbeille</SideAction>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="right" align="end" sideOffset={8} className={cx(panel, "flex max-h-[60vh] w-80 flex-col p-1")}>
          <div className={menuLabel}>Corbeille</div>
          {trashed.length === 0 ? (
            <p className="px-2 pb-3 pt-1 text-muted">La corbeille est vide.</p>
          ) : (
            <div className="min-h-0 overflow-y-auto">
              {trashed.map((page) => (
                <div
                  key={page.id}
                  className="flex h-8 cursor-pointer items-center gap-2 rounded px-2 hover:bg-hover"
                  onClick={() => void navigate({ to: "/p/$pageId", params: { pageId: page.id } })}
                >
                  <PageIcon page={page} />
                  <span className={cx("min-w-0 flex-1 truncate", !page.title && "text-faint")}>{page.title || "Sans titre"}</span>
                  {page.databaseId && pages[page.databaseId] && (
                    <span className="max-w-[40%] shrink-0 truncate text-xs text-faint">
                      {pages[page.databaseId]!.title || "Sans titre"}
                    </span>
                  )}
                  <IconButton
                    label="Restaurer"
                    onClick={(event) => {
                      event.stopPropagation();
                      mutate([{ type: "page.restore", id: page.id }]);
                    }}
                  >
                    <RotateCcw className="size-3.5" />
                  </IconButton>
                </div>
              ))}
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const roleLabels: Record<Member["role"], string> = {
  owner: "Propriétaire",
  admin: "Administrateur",
  member: "Membre",
  guest: "Invité",
};

function MembersDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const workspace = useStore((state) => state.workspace)!;
  const members = useStore((state) => state.members);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const canInvite = workspace.role === "owner" || workspace.role === "admin";

  useEffect(() => {
    if (!open) {
      setLink(null);
      setCopied(false);
    }
  }, [open]);

  const createLink = async () => {
    try {
      const { token } = await api<{ token: string }>("POST", `/api/workspaces/${workspace.id}/invites`, {});
      setLink(`${window.location.origin}/invite/${token}`);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Impossible de créer l'invitation.");
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade-in fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content className={cx(panel, "fixed left-1/2 top-[18vh] w-[min(460px,calc(100vw-32px))] -translate-x-1/2 p-5")}>
          <Dialog.Title className="text-base font-semibold">Membres de {workspace.name}</Dialog.Title>
          <Dialog.Description className="mt-1 text-muted">
            Toute personne disposant d'un lien d'invitation peut créer son compte et rejoindre l'espace.
          </Dialog.Description>
          <ul className="mt-4 max-h-56 space-y-1 overflow-y-auto">
            {Object.values(members).map((member) => (
              <li key={member.userId} className="flex items-center gap-2.5 py-1">
                <Avatar id={member.userId} name={member.name} size={26} />
                <div className="min-w-0 flex-1">
                  <div className="truncate">{member.name}</div>
                  <div className="truncate text-xs text-muted">{member.email}</div>
                </div>
                <span className="text-xs text-muted">{roleLabels[member.role]}</span>
              </li>
            ))}
          </ul>
          {canInvite && (
            <div className="mt-4 border-t border-line pt-4">
              {link ? (
                <div className="flex gap-2">
                  <TextInput readOnly value={link} onFocus={(event) => event.target.select()} aria-label="Lien d'invitation" />
                  <Button
                    variant="primary"
                    className="h-9 flex-none"
                    onClick={() => {
                      void navigator.clipboard?.writeText(link);
                      setCopied(true);
                    }}
                  >
                    {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                    {copied ? "Copié" : "Copier"}
                  </Button>
                </div>
              ) : (
                <Button variant="outline" className="w-full" onClick={() => void createLink()}>
                  <UserPlus className="size-4" /> Créer un lien d'invitation
                </Button>
              )}
              {link && <p className="mt-2 text-xs text-muted">Ce lien est valable 7 jours.</p>}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
