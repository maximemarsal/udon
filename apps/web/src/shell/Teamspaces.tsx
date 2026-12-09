import { canRead, canShare, joinLevel, newId, positionBetween, resolveAccess, type ID, type Page, type PageAccess } from "@app/shared";
import { useNavigate } from "@tanstack/react-router";
import { Globe, Lock } from "lucide-react";
import { Dialog } from "radix-ui";
import { useState, type FormEvent } from "react";
import { PageIcon } from "../collab/PageIcon";
import { t } from "../i18n";
import { ROOT, useChildPages } from "../lib/hooks";
import { mutate, useStore } from "../lib/store";
import { Button, cx, panel, TextInput } from "../ui";

/*
 * A teamspace is a page of the top level marked as such (`Page.teamspace`). Its members are the
 * people its sharing names, and a closed teamspace is a restricted page: the rules of access, the
 * live updates, the trash and moves all apply to it as to any page. Joining or leaving one is
 * adding or removing one's own name.
 */

/** Whether the person is a member of the teamspace: named in its sharing. */
export function isMemberOf(page: Page, userId: ID | undefined): boolean {
  // Someone kept out (an entry of "none") is no member.
  return userId !== undefined && page.access?.grants[userId] !== undefined && page.access.grants[userId] !== "none";
}

/** How many people belong to it: those named, not those kept out. */
const memberCount = (page: Page): number => Object.values(page.access?.grants ?? {}).filter((level) => level !== "none").length;

/** Whether the teamspace is open: every member of the workspace sees it and may join it. */
export const isOpen = (page: Page): boolean => !page.access?.restricted;

function withMember(access: PageAccess | null, userId: ID): PageAccess {
  const current = access ?? { restricted: false, grants: {} };
  return { ...current, grants: { ...current.grants, [userId]: joinLevel(current) } };
}

function withoutMember(access: PageAccess | null, userId: ID): PageAccess | null {
  if (!access) return null;
  const { [userId]: _removed, ...grants } = access.grants;
  return { ...access, grants };
}

export function joinTeamspace(page: Page, userId: ID): boolean {
  return mutate([{ type: "page.setAccess", id: page.id, access: withMember(page.access, userId) }]);
}

export function leaveTeamspace(page: Page, userId: ID): boolean {
  return mutate([{ type: "page.setAccess", id: page.id, access: withoutMember(page.access, userId) }]);
}

/** The teamspaces the person sees, in the order of the top level. */
export function useTeamspaces(): Page[] {
  const roots = useChildPages(ROOT);
  return roots.filter((page) => page.teamspace);
}

export function NewTeamspaceDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const roots = useChildPages(ROOT);
  const user = useStore((state) => state.user)!;
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [closed, setClosed] = useState(false);

  const create = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    const id = newId();
    // Made with its author as first member, both together: the author never loses sight of it.
    const ok = mutate([
      { type: "page.create", id, parentId: null, kind: "page", teamspace: true, title: name.trim(), icon: "👥", position: positionBetween(roots.at(-1)?.position ?? null, null) },
      // Open, every member reads it, and writes in it once they join; its author decides who else does more.
      { type: "page.setAccess", id, access: closed ? { restricted: true, grants: { [user.id]: "full" } } : { restricted: false, members: "read", grants: { [user.id]: "full" } } },
    ]);
    if (!ok) return;
    onOpenChange(false);
    setName("");
    void navigate({ to: "/p/$pageId", params: { pageId: id } });
  };

  const choice = (value: boolean, icon: typeof Globe, title: string, text: string) => {
    const Icon = icon;
    return (
      <label className={cx("flex cursor-pointer gap-2.5 rounded-md border p-2.5", closed === value ? "border-accent bg-accent-soft" : "border-line hover:bg-hover")}>
        <input type="radio" name="teamspace-access" className="sr-only" checked={closed === value} onChange={() => setClosed(value)} />
        <Icon className="mt-0.5 size-4 flex-none text-muted" />
        <span>
          <span className="block font-medium">{title}</span>
          <span className="block text-sm text-muted">{text}</span>
        </span>
      </label>
    );
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade-in fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content className={cx(panel, "fixed left-1/2 top-[15vh] w-[min(460px,calc(100vw-32px))] -translate-x-1/2 p-5")}>
          <Dialog.Title className="text-base font-semibold">{t("Nouvel espace d'équipe")}</Dialog.Title>
          <Dialog.Description className="mt-1 text-muted">{t("Les pages d'une équipe, à part dans la barre latérale : la compta, l'atelier, les ventes…")}</Dialog.Description>
          <form className="mt-4 space-y-3" onSubmit={create}>
            <TextInput aria-label={t("Nom de l'espace d'équipe")} placeholder={t("Nom de l'espace d'équipe")} value={name} maxLength={200} autoFocus onChange={(event) => setName(event.target.value)} />
            <fieldset className="space-y-2">
              <legend className="sr-only">{t("Qui le voit")}</legend>
              {choice(false, Globe, t("Ouvert"), t("Tous les membres de l'espace de travail le voient et peuvent le rejoindre."))}
              {choice(true, Lock, t("Fermé"), t("Seuls ses membres le voient. Ajoutez-les avec le bouton « Partager » de sa page."))}
            </fieldset>
            <div className="flex justify-end gap-2">
              <Button onClick={() => onOpenChange(false)}>{t("Annuler")}</Button>
              <Button type="submit" variant="primary" disabled={!name.trim()}>
                {t("Créer")}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Every teamspace the person sees, to join one or leave it. */
export function TeamspacesDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const teamspaces = useTeamspaces();
  const user = useStore((state) => state.user)!;
  const role = useStore((state) => state.workspace?.role ?? "guest");
  const pages = useStore((state) => state.records.pages);
  const navigate = useNavigate();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade-in fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content className={cx(panel, "fixed left-1/2 top-[12vh] flex max-h-[76vh] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 flex-col p-5")}>
          <Dialog.Title className="text-base font-semibold">{t("Espaces d'équipe")}</Dialog.Title>
          <Dialog.Description className="mt-1 text-muted">{t("Ceux que vous rejoignez s'affichent dans la barre latérale.")}</Dialog.Description>
          <ul className="mt-4 min-h-0 flex-1 divide-y divide-line overflow-y-auto">
            {teamspaces.length === 0 && <li className="py-3 text-muted">{t("Aucun espace d'équipe pour l'instant.")}</li>}
            {teamspaces.map((page) => {
              const member = isMemberOf(page, user.id);
              const count = memberCount(page);
              // Any member who sees an open teamspace joins it; a closed one, only those who decide who is in it.
              const access = resolveAccess((id) => pages[id], page.id, user.id, role);
              const mayJoin = page.access?.grants[user.id] === undefined && ((isOpen(page) && role !== "guest" && canRead(access)) || canShare(access));
              return (
                <li key={page.id} className="flex items-center gap-2.5 py-2">
                  <PageIcon page={page} className="w-6 text-lg" />
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left"
                    onClick={() => {
                      onOpenChange(false);
                      void navigate({ to: "/p/$pageId", params: { pageId: page.id } });
                    }}
                  >
                    <span className="block truncate font-medium">{page.title || t("Sans titre")}</span>
                    <span className="flex items-center gap-1 text-xs text-muted">
                      {isOpen(page) ? <Globe className="size-3" /> : <Lock className="size-3" />}
                      {isOpen(page) ? t("Ouvert") : t("Fermé")} · {count === 1 ? t("1 membre") : t("{count} membres", { count })}
                    </span>
                  </button>
                  {member ? (
                    <Button variant="outline" onClick={() => leaveTeamspace(page, user.id)}>
                      {t("Quitter")}
                    </Button>
                  ) : (
                    mayJoin && (
                      <Button variant="primary" onClick={() => joinTeamspace(page, user.id)}>
                        {t("Rejoindre")}
                      </Button>
                    )
                  )}
                </li>
              );
            })}
          </ul>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
