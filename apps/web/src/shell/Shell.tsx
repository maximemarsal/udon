import {
  DndContext,
  DragOverlay,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
} from "@dnd-kit/core";
import { copyText } from "../lib/clipboard";
import { useUndoKeys } from "./undo-keys";
import { createDatabaseOps, newId, positionBetween, trashedAbove, type ID, type Op, type Page } from "@app/shared";
import { useNavigate, useParams, useRouterState } from "@tanstack/react-router";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  Copy,
  Compass,
  CornerUpRight,
  DoorOpen,
  FileInput,
  Languages,
  LayoutTemplate,
  Link2,
  LogOut,
  Mail,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Send,
  Settings,
  Star,
  StarOff,
  Table2,
  Trash2,
  UserPlus,
  UserRound,
  Webhook,
  X,
} from "lucide-react";
import { DropdownMenu, Popover } from "radix-ui";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { create } from "zustand";
import { duplicatePage, useCanDuplicate } from "../collab/duplicate";
import { MoveDialog } from "../collab/MoveDialog";
import { PageIcon } from "../collab/PageIcon";
import { dropOn, moveOp, placeIn, type Drop } from "../collab/treeMove";
import { language, languageNames, setLanguage, t, type Language } from "../i18n";
import { currentTree, ROOT, useCanEdit, useCanShare, useChildPages, usePage, useTrashed } from "../lib/hooks";
import { api } from "../lib/api";
import { setFavorite, trackVisit, useFavorites, useIsFavorite } from "../lib/navigation";
import { loadTrash, mutate, notify, openWorkspace, signOut, updateSettings, useStore } from "../lib/store";
import { isNarrowScreen, setSidebarOpen, useUi } from "../lib/ui-state";
import { router } from "../router";
import { Avatar, cx, IconButton, menuItem, menuLabel, panel } from "../ui";
import { AccountDialog, takeAccountReturn } from "./AccountDialog";
import { InboxButton } from "./Inbox";
import { IntegrationsDialog } from "./IntegrationsDialog";
import { MembersDialog } from "./MembersDialog";
import { NotionImportDialog } from "./NotionImportDialog";
import { SearchButton, SearchDialog } from "./SearchDialog";
import { openTemplateGallery, TemplateGallery } from "./TemplateGallery";
import { isMemberOf, leaveTeamspace, NewTeamspaceDialog, TeamspacesDialog } from "./Teamspaces";
import { NewWorkspaceDialog, WorkspaceSettingsDialog } from "./WorkspaceDialogs";

export { PageIcon };

/** Sends a mail to the administrator at once: what the mail server answers is shown as it is. */
async function sendTestMail(): Promise<void> {
  try {
    const result = await api<{ ok: boolean; to?: string; detail?: string }>("POST", "/api/mail/test", {});
    notify(result.ok ? t("E-mail d'essai envoyé à {email}.", { email: result.to ?? "" }) : t("L'envoi a échoué : {detail}", { detail: result.detail ?? "" }));
  } catch (error) {
    notify(error instanceof Error ? error.message : t("L'envoi a échoué."));
  }
}

/** Creates a page or a database at the end of its siblings and opens it. */
export function createPage(parentId: ID | null, kind: "page" | "database", siblings: Page[]): void {
  const position = positionBetween(siblings.at(-1)?.position, null);
  let id = newId();
  let ok: boolean;
  if (kind === "page") {
    ok = mutate([{ type: "page.create", id, parentId, kind: "page", position }]);
  } else {
    const created = createDatabaseOps({ parentId, position, titlePropertyName: t("Nom"), viewName: t("Table") });
    id = created.databaseId;
    ok = mutate(created.ops);
  }
  if (ok) void router.navigate({ to: "/p/$pageId", params: { pageId: id } });
}

export function Shell({ children }: { children: ReactNode }) {
  const open = useUi((state) => state.sidebarOpen);
  const path = useRouterState({ select: (state) => state.location.pathname });
  const { pageId } = useParams({ strict: false }) as { pageId?: string };
  // On a phone, choosing a page puts the drawer away.
  useEffect(() => {
    if (isNarrowScreen()) setSidebarOpen(false);
  }, [path]);
  // Counted once the page is known to the server: one just created is not yet.
  const confirmed = useStore((state) => (pageId ? (state.records.pages[pageId]?.seq ?? 0) > 0 : false));
  useEffect(() => {
    if (pageId && confirmed) trackVisit(pageId);
  }, [pageId, confirmed]);
  useUndoKeys();
  return (
    <div className="flex h-full print:block print:h-auto">
      {open && (
        <>
          <div className="fixed inset-0 z-30 bg-black/30 md:hidden" aria-hidden onClick={() => setSidebarOpen(false)} />
          <Sidebar />
        </>
      )}
      <main className="flex min-w-0 flex-1 flex-col print:block">{children}</main>
      <SearchDialog />
      <TemplateGallery />
    </div>
  );
}

/** The strip under the last page: dropping there sends a page to the end of the top level. */
const ROOT_END = "root-end";
const rowIndent = (depth: number) => 4 + depth * 14;

const EXPANDED_KEY = "sidebar.expanded";

/**
 * What rows of the tree show besides their page: whether they are unfolded, and where a dragged
 * page would land. Each row reads its own share only: folding a row, or pointing at another one
 * during a drag, draws again the rows concerned rather than the whole tree.
 */
const useTreeView = create<{ expanded: string[]; marker: Drop["marker"] | null }>(() => {
  let expanded: string[] = [];
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? "[]");
    if (Array.isArray(saved)) expanded = saved.filter((id): id is string => typeof id === "string");
  } catch {
    // Private browsing, or a value from elsewhere: everything starts folded.
  }
  return { expanded, marker: null };
});

function setExpanded(expanded: string[]): void {
  useTreeView.setState({ expanded });
  try {
    localStorage.setItem(EXPANDED_KEY, JSON.stringify(expanded));
  } catch {
    // Private browsing: the tree simply does not stay unfolded.
  }
}

function showMarker(marker: Drop["marker"] | null): void {
  const shown = useTreeView.getState().marker;
  // The pointer moves far more often than the place it points at.
  const same = marker === null || shown === null ? marker === shown : marker.rowId === shown.rowId && marker.place === shown.place && marker.depth === shown.depth;
  if (!same) useTreeView.setState({ marker });
}

function Sidebar() {
  const workspace = useStore((state) => state.workspace)!;
  const user = useStore((state) => state.user)!;
  const mail = useStore((state) => state.instance.mail);
  const settings = useStore((state) => state.settings);
  // The sidebar follows the tree, not every page: a row edited in a database must not draw it again.
  const tops = useChildPages(ROOT);
  // The teamspaces the person joined have a section of their own; the other pages of the top level are the workspace's.
  const roots = useMemo(() => tops.filter((page) => !page.teamspace), [tops]);
  const teamspaces = useMemo(() => tops.filter((page) => page.teamspace && isMemberOf(page, user.id)), [tops, user.id]);
  const anyTeamspace = tops.length !== roots.length;
  const [newTeamspaceOpen, setNewTeamspaceOpen] = useState(false);
  const [teamspacesOpen, setTeamspacesOpen] = useState(false);
  const { pageId: activeId } = useParams({ strict: false }) as { pageId?: string };
  // Opened by itself on the way back from linking Google.
  const [accountReturn] = useState(takeAccountReturn);
  const [accountOpen, setAccountOpen] = useState(accountReturn.open);
  const [membersOpen, setMembersOpen] = useState(false);
  const [integrationsOpen, setIntegrationsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [newWorkspaceOpen, setNewWorkspaceOpen] = useState(false);
  const [workspaceSettingsOpen, setWorkspaceSettingsOpen] = useState(false);
  const workspaces = useStore((state) => state.workspaces);
  // Opening another workspace is for those the instance trusts: a member somewhere, not only a guest.
  const canOpenWorkspace = workspaces.some((item) => item.role !== "guest");
  const [movingId, setMovingId] = useState<ID | null>(null);
  const [draggedId, setDraggedId] = useState<ID | null>(null);
  // Pages at the top level are the members' to create; what happens to a page depends on that page.
  const canCreate = workspace.role !== "guest";
  const moving = usePage(movingId);
  const dragged = usePage(draggedId);

  // A click still opens the page: a drag starts only once the pointer has travelled, or after a long press.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
  );
  // The pointer itself, not the dragged row, says where the page goes.
  const pointerY = useRef<number | null>(null);
  const collisions = useRef<CollisionDetection>((args) => {
    pointerY.current = args.pointerCoordinates?.y ?? null;
    return pointerWithin(args);
  }).current;

  // Reveal the open page in the tree.
  useEffect(() => {
    const pages = useStore.getState().records.pages;
    const { expanded } = useTreeView.getState();
    const missing: string[] = [];
    let cursor = activeId ? pages[activeId]?.parentId : null;
    for (let guard = 0; cursor && guard < 100; guard++) {
      if (!expanded.includes(cursor)) missing.push(cursor);
      cursor = pages[cursor]?.parentId;
    }
    if (missing.length > 0) setExpanded([...expanded, ...missing]);
  }, [activeId]);

  const toggle = useCallback((id: string, open?: boolean) => {
    const { expanded } = useTreeView.getState();
    const isOpen = expanded.includes(id);
    if (open ?? !isOpen) {
      if (!isOpen) setExpanded([...expanded, id]);
    } else setExpanded(expanded.filter((item) => item !== id));
  }, []);

  const move = (page: Page, parentId: ID | null, beforeId: ID | null) => {
    // A teamspace stays at the top level: dropped inside a page, it does not move.
    if (page.teamspace && parentId !== null) return;
    const op = moveOp(currentTree(), page, parentId, beforeId);
    if (op && mutate([op]) && parentId) toggle(parentId, true);
  };

  const dropAt = ({ active, over }: DragMoveEvent | DragEndEvent): Drop | null => {
    const pages = useStore.getState().records.pages;
    const page = pages[String(active.id)];
    if (!page || !over || pointerY.current === null) return null;
    if (over.id === ROOT_END) return { parentId: null, beforeId: null, marker: { rowId: ROOT_END, place: "before", depth: 0 } };
    const target = pages[String(over.id)];
    if (!target) return null;
    const ratio = (pointerY.current - over.rect.top) / over.rect.height;
    const depth = (over.data.current as { depth: number }).depth;
    return dropOn({ pages, tree: currentTree(), dragged: page, target, place: placeIn(target, ratio), depth, isOpen: useTreeView.getState().expanded.includes(target.id) });
  };

  // What a screen reader hears, in the words of the interface. Moving with the keyboard goes through "Déplacer vers…".
  const titleOf = (id: string | number) => useStore.getState().records.pages[String(id)]?.title || t("Sans titre");
  const announcements: Announcements = {
    onDragStart: ({ active }) => t("Page {title} saisie.", { title: titleOf(active.id) }),
    onDragOver: () => undefined,
    onDragEnd: ({ active }) => t("Page {title} déposée.", { title: titleOf(active.id) }),
    onDragCancel: ({ active }) => t("Déplacement de la page {title} annulé.", { title: titleOf(active.id) }),
  };

  // Followed on every move within a row, and again when the pointer enters another one.
  const track = (event: DragMoveEvent) => showMarker(dropAt(event)?.marker ?? null);
  const endDrag = () => {
    setDraggedId(null);
    showMarker(null);
  };

  // Rows are only drawn again when what they are given changes: what they call stays the same from one render to the next.
  const state = useMemo<TreeState>(() => ({ activeId, onToggle: toggle, onMoveRequest: setMovingId }), [activeId, toggle]);

  return (
    <aside className="group/side flex print:hidden w-[264px] flex-none flex-col border-r border-line bg-side max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-40 max-md:w-[min(300px,85vw)] max-md:shadow-xl">
      <div className="flex h-11 flex-none items-center gap-1 px-2">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 text-left font-medium hover:bg-hover">
              <WorkspaceMark name={workspace.name} />
              <span className="truncate">{workspace.name}</span>
              <ChevronDown className="size-3.5 flex-none text-faint" />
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
              <div className={menuLabel}>{t("Espaces de travail")}</div>
              {workspaces.map((item) => (
                <DropdownMenu.Item key={item.id} className={menuItem} onSelect={() => item.id !== workspace.id && void openWorkspace(item.id)}>
                  <WorkspaceMark name={item.name} />
                  <span className="min-w-0 flex-1 truncate">{item.name}</span>
                  {item.id === workspace.id && <Check className="size-4 text-muted" />}
                </DropdownMenu.Item>
              ))}
              {canOpenWorkspace && (
                <DropdownMenu.Item className={menuItem} onSelect={() => setNewWorkspaceOpen(true)}>
                  <Plus className="size-4 text-muted" /> {t("Nouvel espace de travail")}
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Separator className="my-1 h-px bg-line" />
              {(workspace.role === "owner" || workspace.role === "admin") && (
                <DropdownMenu.Item className={menuItem} onSelect={() => setWorkspaceSettingsOpen(true)}>
                  <Settings className="size-4 text-muted" /> {t("Paramètres de l'espace")}
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Item className={menuItem} onSelect={() => setAccountOpen(true)}>
                <UserRound className="size-4 text-muted" /> {t("Mon compte")}
              </DropdownMenu.Item>
              <DropdownMenu.Item className={menuItem} onSelect={() => setMembersOpen(true)}>
                <UserPlus className="size-4 text-muted" /> {t("Membres et invitations")}
              </DropdownMenu.Item>
              {(workspace.role === "owner" || workspace.role === "admin") && (
                <DropdownMenu.Item className={menuItem} onSelect={() => setIntegrationsOpen(true)}>
                  <Webhook className="size-4 text-muted" /> {t("API et webhooks")}
                </DropdownMenu.Item>
              )}
              {canCreate && (
                <DropdownMenu.Item className={menuItem} onSelect={() => setImportOpen(true)}>
                  <FileInput className="size-4 text-muted" /> {t("Importer depuis Notion")}
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Sub>
                <DropdownMenu.SubTrigger className={cx(menuItem, "data-[state=open]:bg-hover")}>
                  <Languages className="size-4 text-muted" /> <span className="flex-1">{t("Langue")}</span>
                  <ChevronRight className="size-4 text-faint" />
                </DropdownMenu.SubTrigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.SubContent sideOffset={6} collisionPadding={8} className={cx(panel, "w-44 p-1")}>
                    {(Object.keys(languageNames) as Language[]).map((code) => (
                      <DropdownMenu.Item key={code} className={menuItem} onSelect={() => code !== language && setLanguage(code)}>
                        <span className="flex-1">{languageNames[code]}</span>
                        {code === language && <Check className="size-4 text-muted" />}
                      </DropdownMenu.Item>
                    ))}
                  </DropdownMenu.SubContent>
                </DropdownMenu.Portal>
              </DropdownMenu.Sub>
              {mail && (
                <DropdownMenu.CheckboxItem
                  className={menuItem}
                  checked={settings.emailNotifications}
                  onCheckedChange={(checked) =>
                    updateSettings({ emailNotifications: checked }).catch(() => notify(t("Impossible d'enregistrer ce réglage.")))
                  }
                >
                  <Mail className="size-4 text-muted" /> <span className="flex-1">{t("Notifications par e-mail")}</span>
                  {settings.emailNotifications && <Check className="size-4 text-muted" />}
                </DropdownMenu.CheckboxItem>
              )}
              {mail && (workspace.role === "owner" || workspace.role === "admin") && (
                <DropdownMenu.Item className={menuItem} onSelect={() => void sendTestMail()}>
                  <Send className="size-4 text-muted" /> {t("Envoyer un e-mail d'essai")}
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Item className={menuItem} onSelect={() => void signOut()}>
                <LogOut className="size-4 text-muted" /> {t("Se déconnecter")}
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        <IconButton label={t("Masquer la barre latérale")} className="opacity-0 group-hover/side:opacity-100 max-md:opacity-100" onClick={() => setSidebarOpen(false)}>
          <ChevronsLeft className="size-4" />
        </IconButton>
      </div>

      <div className="flex-none space-y-px px-2 pb-1">
        <SearchButton />
        <InboxButton />
      </div>

      <nav aria-label={t("Pages")} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <Favorites activeId={activeId} />
        <DndContext
          sensors={sensors}
          collisionDetection={collisions}
          accessibility={{ announcements }}
          onDragStart={({ active }) => setDraggedId(String(active.id))}
          onDragMove={track}
          onDragOver={track}
          onDragEnd={(event) => {
            const page = useStore.getState().records.pages[String(event.active.id)];
            const drop = dropAt(event);
            if (page && drop) move(page, drop.parentId, drop.beforeId);
            endDrag();
          }}
          onDragCancel={endDrag}
        >
          {(canCreate || anyTeamspace) && (
            <section aria-label={t("Espaces d'équipe")} className="pb-2">
              <div className="group/head flex h-7 items-center justify-between pl-2 pr-0.5 pt-1">
                <span className="text-xs font-medium text-faint">{t("Espaces d'équipe")}</span>
                <span className="flex opacity-0 group-hover/head:opacity-100 has-[:focus-visible]:opacity-100">
                  {anyTeamspace && (
                    <IconButton label={t("Parcourir les espaces d'équipe")} onClick={() => setTeamspacesOpen(true)}>
                      <Compass className="size-4" />
                    </IconButton>
                  )}
                  {canCreate && (
                    <IconButton label={t("Nouvel espace d'équipe")} onClick={() => setNewTeamspaceOpen(true)}>
                      <Plus className="size-4" />
                    </IconButton>
                  )}
                </span>
              </div>
              <div role="tree" aria-label={t("Espaces d'équipe")}>
                {teamspaces.map((page) => (
                  <TreeNode key={page.id} page={page} depth={0} state={state} />
                ))}
              </div>
              {teamspaces.length === 0 &&
                (anyTeamspace ? (
                  <SideAction icon={<Compass className="size-4" strokeWidth={1.75} />} onClick={() => setTeamspacesOpen(true)}>
                    {t("Parcourir les espaces d'équipe")}
                  </SideAction>
                ) : (
                  <SideAction icon={<Plus className="size-4" />} onClick={() => setNewTeamspaceOpen(true)}>
                    {t("Nouvel espace d'équipe")}
                  </SideAction>
                ))}
            </section>
          )}
          <div className="group/head flex h-7 items-center justify-between pl-2 pr-0.5 pt-1">
            <span className="text-xs font-medium text-faint">{t("Pages")}</span>
            {canCreate && (
              <IconButton label={t("Nouvelle page")} className="opacity-0 group-hover/head:opacity-100" onClick={() => createPage(null, "page", roots)}>
                <Plus className="size-4" />
              </IconButton>
            )}
          </div>
          <div role="tree" aria-label={t("Pages")}>
            {roots.map((page) => (
              <TreeNode key={page.id} page={page} depth={0} state={state} />
            ))}
          </div>
          <RootEnd />
          <DragOverlay dropAnimation={null}>
            {dragged && (
              <div className="flex h-[30px] w-max max-w-[230px] cursor-grabbing items-center gap-1.5 rounded-md bg-raised px-2 text-ink shadow-pop">
                <PageIcon page={dragged} className="w-5 text-[15px]" />
                <span className={cx("truncate", !dragged.title && "text-faint")}>{dragged.title || t("Sans titre")}</span>
              </div>
            )}
          </DragOverlay>
        </DndContext>
        {/* A guest reads and comments: nothing here lets them create, move or delete. */}
        <div className="space-y-px">
          {canCreate && (
            <>
              <SideAction icon={<Plus className="size-4" />} onClick={() => createPage(null, "page", roots)}>
                {t("Nouvelle page")}
              </SideAction>
              <SideAction icon={<Table2 className="size-4" strokeWidth={1.75} />} onClick={() => createPage(null, "database", roots)}>
                {t("Nouvelle base de données")}
              </SideAction>
              <SideAction icon={<LayoutTemplate className="size-4" strokeWidth={1.75} />} onClick={openTemplateGallery}>
                {t("Modèles")}
              </SideAction>
            </>
          )}
          <Trash activeId={activeId} />
        </div>
      </nav>
      <AccountDialog open={accountOpen} onOpenChange={setAccountOpen} returnError={accountReturn.error} />
      <MembersDialog open={membersOpen} onOpenChange={setMembersOpen} />
      {canOpenWorkspace && <NewWorkspaceDialog open={newWorkspaceOpen} onOpenChange={setNewWorkspaceOpen} />}
      {workspaceSettingsOpen && <WorkspaceSettingsDialog open onOpenChange={setWorkspaceSettingsOpen} />}
      {(workspace.role === "owner" || workspace.role === "admin") && <IntegrationsDialog open={integrationsOpen} onOpenChange={setIntegrationsOpen} />}
      {canCreate && <NotionImportDialog open={importOpen} onOpenChange={setImportOpen} />}
      {canCreate && <NewTeamspaceDialog open={newTeamspaceOpen} onOpenChange={setNewTeamspaceOpen} />}
      {teamspacesOpen && <TeamspacesDialog open onOpenChange={setTeamspacesOpen} />}
      {moving && (
        <MoveDialog
          page={moving}
          onClose={() => setMovingId(null)}
          onMove={(parentId) => {
            move(moving, parentId, null);
            setMovingId(null);
          }}
        />
      )}
    </aside>
  );
}

/** The first letter of a workspace's name, as its mark. */
function WorkspaceMark({ name }: { name: string }) {
  return <span className="flex size-5 flex-none items-center justify-center rounded bg-accent text-xs font-bold text-accent-ink">{(name[0] ?? "A").toUpperCase()}</span>;
}

function RootEnd() {
  const { setNodeRef } = useDroppable({ id: ROOT_END });
  const active = useTreeView((view) => view.marker?.rowId === ROOT_END);
  return (
    <div ref={setNodeRef} className="relative h-3">
      {active && <span className="pointer-events-none absolute inset-x-1 top-0 h-0.5 rounded bg-accent" />}
    </div>
  );
}

export function SideAction({ icon, children, ...props }: { icon: ReactNode; children: ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className="flex h-[30px] w-full items-center gap-2 rounded-md px-2 text-left text-muted hover:bg-hover" {...props}>
      <span className="flex size-5 items-center justify-center">{icon}</span>
      {children}
    </button>
  );
}

interface TreeState {
  activeId: string | undefined;
  onToggle(id: string, open?: boolean): void;
  onMoveRequest(id: ID): void;
}

/** A row of the tree and what is under it. Each row follows its own children, so a change redraws its branch only. */
const TreeNode = memo(function TreeNode({ page, depth, state }: { page: Page; depth: number; state: TreeState }) {
  const { activeId, onToggle } = state;
  const canEdit = useCanEdit(page);
  const canDuplicate = useCanDuplicate(page) && !page.teamspace;
  // Removing a whole teamspace, or reordering it, is for those who decide who is in it.
  const canShape = useCanShare(page) || (!page.teamspace && canEdit);
  const me = useStore((store) => store.user?.id);
  const navigate = useNavigate();
  const children = useChildPages(page.id);
  const isOpen = useTreeView((view) => view.expanded.includes(page.id));
  // Where the page being dragged would land, when that is next to or inside this row.
  const marker = useTreeView((view) => (view.marker?.rowId === page.id ? view.marker : null));
  const isActive = page.id === activeId;
  const canNest = page.kind === "page";
  const draggable = useDraggable({ id: page.id, disabled: !canShape });
  const droppable = useDroppable({ id: page.id, data: { depth } });

  return (
    <div>
      <div
        ref={(node) => {
          draggable.setNodeRef(node);
          droppable.setNodeRef(node);
        }}
        {...draggable.listeners}
        role="treeitem"
        aria-selected={isActive}
        aria-expanded={canNest ? isOpen : undefined}
        tabIndex={0}
        className={cx(
          "group/item relative flex h-[30px] cursor-pointer touch-manipulation select-none items-center gap-1 rounded-md pr-1 text-muted [-webkit-touch-callout:none] hover:bg-hover",
          isActive && "bg-active/70 font-medium text-ink",
          draggable.isDragging && "opacity-40",
          marker?.place === "inside" && "bg-accent-soft ring-1 ring-inset ring-accent/40",
        )}
        style={{ paddingLeft: rowIndent(depth) }}
        onClick={() => void navigate({ to: "/p/$pageId", params: { pageId: page.id } })}
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.target === event.currentTarget) void navigate({ to: "/p/$pageId", params: { pageId: page.id } });
        }}
      >
        {marker && marker.place !== "inside" && (
          <span
            className={cx("pointer-events-none absolute right-1 h-0.5 rounded bg-accent", marker.place === "before" ? "-top-px" : "-bottom-px")}
            style={{ left: rowIndent(marker.depth) + 20 }}
          />
        )}
        {canNest ? (
          <IconButton
            label={isOpen ? t("Replier") : t("Déplier")}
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
        <span className={cx("min-w-0 flex-1 truncate pl-0.5", !page.title && "text-faint")}>{page.title || t("Sans titre")}</span>
        <span className="flex flex-none items-center opacity-0 group-hover/item:opacity-100 has-[[data-state=open]]:opacity-100" onClick={(event) => event.stopPropagation()}>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <IconButton label={t("Actions")}>
                <MoreHorizontal className="size-4" />
              </IconButton>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content align="start" sideOffset={4} className={cx(panel, "w-56 p-1")}>
                <DropdownMenu.Item
                  className={menuItem}
                  onSelect={() => {
                    copyText(`${window.location.origin}/p/${page.id}`, t("Lien copié."));
                  }}
                >
                  <Link2 className="size-4 text-muted" /> {t("Copier le lien")}
                </DropdownMenu.Item>
                <FavoriteItem pageId={page.id} />
                {canDuplicate && (
                  <DropdownMenu.Item className={menuItem} onSelect={() => void duplicatePage(page)}>
                    <Copy className="size-4 text-muted" /> {t("Dupliquer")}
                  </DropdownMenu.Item>
                )}
                {page.teamspace && isMemberOf(page, me) && (
                  <DropdownMenu.Item className={menuItem} onSelect={() => me && leaveTeamspace(page, me)}>
                    <DoorOpen className="size-4 text-muted" /> {t("Quitter l'espace d'équipe")}
                  </DropdownMenu.Item>
                )}
                {canShape && (
                  <>
                    {!page.teamspace && (
                      <DropdownMenu.Item className={menuItem} onSelect={() => state.onMoveRequest(page.id)}>
                        <CornerUpRight className="size-4 text-muted" /> {t("Déplacer vers…")}
                      </DropdownMenu.Item>
                    )}
                    <DropdownMenu.Item
                      className={menuItem}
                      onSelect={() => {
                        if (mutate([{ type: "page.trash", id: page.id }]) && isActive) void navigate({ to: "/" });
                      }}
                    >
                      <Trash2 className="size-4 text-muted" /> {t("Mettre à la corbeille")}
                    </DropdownMenu.Item>
                  </>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          {canNest && canEdit && (
            <IconButton
              label={t("Ajouter une sous-page")}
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
            <div className="flex h-7 items-center text-[13px] text-faint" style={{ paddingLeft: 26 + rowIndent(depth + 1) }}>
              {t("Aucune sous-page")}
            </div>
          ) : (
            children.map((child) => <TreeNode key={child.id} page={child} depth={depth + 1} state={state} />)
          )}
        </div>
      )}
    </div>
  );
});

/** Adds the page to the person's favourites, or takes it out. */
export function FavoriteItem({ pageId }: { pageId: ID }) {
  const favorite = useIsFavorite(pageId);
  return (
    <DropdownMenu.Item className={menuItem} onSelect={() => setFavorite(pageId, !favorite)}>
      {favorite ? <StarOff className="size-4 text-muted" /> : <Star className="size-4 text-muted" />}
      {favorite ? t("Retirer des favoris") : t("Ajouter aux favoris")}
    </DropdownMenu.Item>
  );
}

/** The person's favourite pages, above the tree; nothing while there are none. */
function Favorites({ activeId }: { activeId: string | undefined }) {
  const favorites = useFavorites();
  const navigate = useNavigate();
  if (favorites.length === 0) return null;
  return (
    <section aria-label={t("Favoris")} className="pb-2">
      <div className="flex h-7 items-center pl-2 pt-1">
        <span className="text-xs font-medium text-faint">{t("Favoris")}</span>
      </div>
      <ul>
        {favorites.map((page) => (
          <li
            key={page.id}
            className={cx(
              "group/item flex h-[30px] cursor-pointer items-center gap-1.5 rounded-md pl-2 pr-1 text-muted hover:bg-hover",
              page.id === activeId && "bg-active/70 font-medium text-ink",
            )}
            onClick={() => void navigate({ to: "/p/$pageId", params: { pageId: page.id } })}
          >
            <PageIcon page={page} className="w-5 text-[15px]" />
            <a
              href={`/p/${page.id}`}
              className={cx("min-w-0 flex-1 truncate", !page.title && "text-faint")}
              onClick={(event) => {
                // The row opens the page; the link is there for the keyboard and for "open in a new tab".
                if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey) event.preventDefault();
              }}
            >
              {page.title || t("Sans titre")}
            </a>
            <IconButton
              label={t("Retirer des favoris")}
              className="opacity-0 focus-visible:opacity-100 group-hover/item:opacity-100"
              onClick={(event) => {
                event.stopPropagation();
                setFavorite(page.id, false);
              }}
            >
              <StarOff className="size-3.5" />
            </IconButton>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Where a deleted row came from: the title of its database, when it is still there. */
function OriginLabel({ databaseId }: { databaseId: ID }) {
  const database = usePage(databaseId);
  if (!database) return null;
  return <span className="max-w-[40%] shrink-0 truncate text-xs text-faint">{database.title || t("Sans titre")}</span>;
}

/**
 * What brings a page back from the trash. Under a page still in the trash it would show nowhere,
 * so it comes back at the top of the tree, as in Notion; a row belongs to its database, and comes
 * back with it.
 */
function restoreOps(page: Page): Op[] {
  const pages = useStore.getState().records.pages;
  if (!trashedAbove(pages, page.id)) return [{ type: "page.restore", id: page.id }];
  if (page.databaseId) {
    const chain: Op[] = [];
    for (let cursor: Page | null = page; cursor; cursor = trashedAbove(pages, cursor.id)) chain.unshift({ type: "page.restore", id: cursor.id });
    return chain;
  }
  const roots = currentTree().get(ROOT) ?? [];
  return [
    { type: "page.move", id: page.id, parentId: null, position: positionBetween(roots.at(-1)?.position, null) },
    { type: "page.restore", id: page.id },
  ];
}

function Trash({ activeId }: { activeId: string | undefined }) {
  // Deleting for good takes a second, deliberate click.
  const [confirming, setConfirming] = useState<ID | null>(null);
  const trashed = useTrashed();
  return (
    <Popover.Root
      onOpenChange={(open) => {
        if (open) void loadTrash();
        else setConfirming(null);
      }}
    >
      <Popover.Trigger asChild>
        <SideAction icon={<Trash2 className="size-4" strokeWidth={1.75} />}>{t("Corbeille")}</SideAction>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="right" align="end" sideOffset={8} collisionPadding={8} className={cx(panel, "flex max-h-[60vh] w-[min(340px,calc(100vw-16px))] flex-col p-1")}>
          <div className={menuLabel}>{t("Corbeille")}</div>
          {trashed.length === 0 ? (
            <p className="px-2 pb-3 pt-1 text-muted">{t("La corbeille est vide.")}</p>
          ) : (
            <div className="min-h-0 overflow-y-auto">
              {trashed.map((page) => (
                <TrashRow
                  key={page.id}
                  page={page}
                  isActive={page.id === activeId}
                  confirming={confirming === page.id}
                  onConfirm={(asked) => setConfirming(asked ? page.id : null)}
                />
              ))}
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function TrashRow({ page, isActive, confirming, onConfirm }: { page: Page; isActive: boolean; confirming: boolean; onConfirm(asked: boolean): void }) {
  const navigate = useNavigate();
  const canEdit = useCanEdit(page);
  return (
    <div className={cx("rounded", confirming && "bg-hover")}>
      <div className="flex h-8 cursor-pointer items-center gap-2 rounded px-2 hover:bg-hover" onClick={() => void navigate({ to: "/p/$pageId", params: { pageId: page.id } })}>
        <PageIcon page={page} />
        <span className={cx("min-w-0 flex-1 truncate", !page.title && "text-faint")}>{page.title || t("Sans titre")}</span>
        {page.databaseId && <OriginLabel databaseId={page.databaseId} />}
        {canEdit && (
          <span className="flex flex-none items-center" onClick={(event) => event.stopPropagation()}>
            <IconButton label={t("Restaurer")} onClick={() => mutate(restoreOps(page))}>
              <RotateCcw className="size-3.5" />
            </IconButton>
            <IconButton label={t("Supprimer définitivement")} onClick={() => onConfirm(!confirming)}>
              <X className="size-4" />
            </IconButton>
          </span>
        )}
      </div>
      {confirming && (
        <div className="flex items-center gap-1.5 px-2 pb-1.5 pt-0.5">
          <span className="min-w-0 flex-1 text-xs text-muted">{t("Suppression définitive, avec toutes ses sous-pages.")}</span>
          <button type="button" className="h-6 flex-none rounded px-2 text-xs text-muted hover:bg-active" onClick={() => onConfirm(false)}>
            {t("Annuler")}
          </button>
          <button
            type="button"
            className="h-6 flex-none rounded bg-danger px-2 text-xs font-medium text-white hover:brightness-110"
            onClick={() => {
              onConfirm(false);
              if (mutate([{ type: "page.delete", id: page.id }]) && isActive) void navigate({ to: "/" });
            }}
          >
            {t("Supprimer")}
          </button>
        </div>
      )}
    </div>
  );
}
