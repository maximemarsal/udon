import type { ID, Member, Role } from "@app/shared";
import { copyText } from "../lib/clipboard";
import { Check, ChevronDown, Copy, Mail, Trash2, UserPlus } from "lucide-react";
import { Dialog, DropdownMenu } from "radix-ui";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { locale, t } from "../i18n";
import { api } from "../lib/api";
import { notify, useStore } from "../lib/store";
import { CopyField } from "../page/ShareButton";
import { Avatar, Button, cx, IconButton, menuItem, panel, TextInput } from "../ui";

const roleLabels: Record<Role, string> = {
  owner: t("Propriétaire"),
  admin: t("Administrateur"),
  member: t("Membre"),
  guest: t("Invité"),
};

const roleHints: Record<Role, string> = {
  owner: t("Gère tout, y compris les autres propriétaires"),
  admin: t("Accède à toutes les pages et gère les membres"),
  member: t("Crée et modifie les pages de l'espace"),
  guest: t("Ne voit que les pages partagées avec lui"),
};

interface PendingInvite {
  token: string;
  role: Role;
  pageId: ID | null;
  pageTitle: string | null;
  singleUse: boolean;
  /** The address it was sent to, for one sent by mail. */
  email: string | null;
  expiresAt: string;
}

const failure = (error: unknown, fallback: string) => notify(error instanceof Error ? error.message : fallback);
const inviteUrl = (token: string) => `${window.location.origin}/invite/${token}`;

/** The people of the workspace. Administrators change roles, remove people, and manage invitations. */
export function MembersDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const workspace = useStore((state) => state.workspace)!;
  const me = useStore((state) => state.user)!;
  const members = useStore((state) => state.members);
  const [link, setLink] = useState<string | null>(null);
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const mail = useStore((state) => state.instance.mail);
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const admin = workspace.role === "owner" || workspace.role === "admin";
  const base = `/api/workspaces/${workspace.id}`;

  const loadInvites = useCallback(async () => {
    try {
      setInvites((await api<{ invites: PendingInvite[] }>("GET", `${base}/invites`)).invites);
    } catch {
      // The list simply stays as it was; creating or revoking reports its own errors.
    }
  }, [base]);

  useEffect(() => {
    if (open && admin) void loadInvites();
    if (!open) setLink(null);
  }, [open, admin, loadInvites]);

  const createLink = async () => {
    try {
      const { token } = await api<{ token: string }>("POST", `${base}/invites`, { role: "member" });
      setLink(inviteUrl(token));
      void loadInvites();
    } catch (error) {
      failure(error, t("Impossible de créer l'invitation."));
    }
  };

  const sendInvite = async (event: FormEvent) => {
    event.preventDefault();
    if (sending) return;
    setSending(true);
    try {
      await api("POST", `${base}/invites`, { role: "member", email });
      notify(t("Invitation envoyée à {email}.", { email }));
      setEmail("");
      void loadInvites();
    } catch (error) {
      failure(error, t("Impossible d'envoyer l'invitation."));
    } finally {
      setSending(false);
    }
  };

  const revoke = async (token: string) => {
    try {
      await api("DELETE", `${base}/invites/${encodeURIComponent(token)}`);
      if (link === inviteUrl(token)) setLink(null);
      await loadInvites();
    } catch (error) {
      failure(error, t("Impossible de révoquer l'invitation."));
    }
  };

  // The server tells every open session when people change; the list follows by itself.
  const setRole = (member: Member, role: Role) =>
    api("POST", `${base}/members/${encodeURIComponent(member.userId)}`, { role }).catch((error) => failure(error, t("Impossible de changer ce rôle.")));
  const remove = (member: Member) =>
    api("DELETE", `${base}/members/${encodeURIComponent(member.userId)}`).catch((error) => failure(error, t("Impossible de retirer cette personne.")));

  /** Roles the current person may give to someone: owners are decided by owners only. */
  const assignable = (member: Member): Role[] => {
    if (!admin || (member.role === "owner" && workspace.role !== "owner")) return [];
    return workspace.role === "owner" ? ["owner", "admin", "member", "guest"] : ["admin", "member", "guest"];
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade-in fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content className={cx(panel, "fixed left-1/2 top-[12vh] flex max-h-[76vh] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 flex-col p-5")}>
          <Dialog.Title className="text-base font-semibold">{t("Membres de {workspace}", { workspace: workspace.name })}</Dialog.Title>
          <Dialog.Description className="mt-1 text-muted">
            {t("Les membres travaillent dans tout l'espace. Les invités ne voient que les pages partagées avec eux, depuis le bouton « Partager » d'une page.")}
          </Dialog.Description>
          <ul className="mt-4 min-h-0 flex-1 space-y-0.5 overflow-y-auto">
            {Object.values(members).map((member) => {
              const roles = assignable(member);
              const self = member.userId === me.id;
              return (
                <li key={member.userId} className="flex items-center gap-2.5 py-1">
                  <Avatar id={member.userId} name={member.name} size={26} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate">
                      {member.name}
                      {self && <span className="text-muted"> {t("(vous)")}</span>}
                    </div>
                    {member.email && <div className="truncate text-xs text-muted">{member.email}</div>}
                  </div>
                  {roles.length === 0 && !self ? (
                    <span className="px-2 text-xs text-muted">{roleLabels[member.role]}</span>
                  ) : (
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger asChild>
                        <button type="button" aria-label={t("Rôle de {name}", { name: member.name })} className="flex h-7 flex-none items-center gap-1 rounded px-2 text-sm text-muted hover:bg-hover hover:text-ink">
                          {roleLabels[member.role]}
                          <ChevronDown className="size-3.5" />
                        </button>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content align="end" sideOffset={4} className={cx(panel, "w-72 p-1")}>
                          {roles.map((role) => (
                            <DropdownMenu.Item key={role} className={cx(menuItem, "h-auto items-start py-1.5")} onSelect={() => role !== member.role && void setRole(member, role)}>
                              <span className="min-w-0 flex-1">
                                <span className="block">{roleLabels[role]}</span>
                                <span className="block text-xs text-muted">{roleHints[role]}</span>
                              </span>
                              {role === member.role && <Check className="mt-0.5 size-4 text-muted" />}
                            </DropdownMenu.Item>
                          ))}
                          {roles.length > 0 && <DropdownMenu.Separator className="my-1 h-px bg-line" />}
                          <DropdownMenu.Item className={cx(menuItem, "text-danger")} onSelect={() => void remove(member)}>
                            {self ? t("Quitter l'espace") : t("Retirer de l'espace")}
                          </DropdownMenu.Item>
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                  )}
                </li>
              );
            })}
          </ul>
          {admin && (
            <div className="mt-4 flex-none border-t border-line pt-4">
              {mail && (
                <form onSubmit={(event) => void sendInvite(event)} className="mb-3 flex gap-2">
                  <TextInput
                    type="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder={t("Adresse e-mail de la personne à inviter")}
                    aria-label={t("Adresse e-mail de la personne à inviter")}
                    required
                    className="min-w-0 flex-1"
                  />
                  <Button type="submit" variant="primary" disabled={sending}>
                    <Mail className="size-4" /> {t("Inviter")}
                  </Button>
                </form>
              )}
              {link ? (
                <>
                  <CopyField label={t("Lien d'invitation")} value={link} />
                  <p className="mt-2 text-xs text-muted">
                    {t("Toute personne qui a ce lien peut créer son compte et rejoindre l'espace comme membre, pendant 7 jours. Révoquez-le ci-dessous pour l'arrêter plus tôt.")}
                  </p>
                </>
              ) : (
                <Button variant="outline" className="w-full" onClick={() => void createLink()}>
                  <UserPlus className="size-4" /> {t("Créer un lien d'invitation pour des membres")}
                </Button>
              )}
              {invites.length > 0 && (
                <>
                  <h3 className="mt-4 text-xs font-medium text-faint">{t("Invitations en attente")}</h3>
                  <ul className="mt-1 max-h-32 overflow-y-auto">
                    {invites.map((invite) => (
                      <li key={invite.token} className="flex items-center gap-1 py-1">
                        <div className="min-w-0 flex-1">
                          <div className="truncate">
                            {invite.email ?? roleLabels[invite.role]}
                            {invite.pageId && <span className="text-muted"> · {invite.pageTitle || t("Sans titre")}</span>}
                          </div>
                          <div className="truncate text-xs text-muted">
                            {invite.singleUse ? t("Usage unique") : t("Réutilisable")} ·{" "}
                            {t("expire le {date}", { date: new Date(invite.expiresAt).toLocaleDateString(locale, { day: "numeric", month: "long" }) })}
                          </div>
                        </div>
                        <IconButton
                          label={t("Copier le lien")}
                          onClick={() => {
                            copyText(inviteUrl(invite.token), t("Lien copié."));
                          }}
                        >
                          <Copy className="size-4" />
                        </IconButton>
                        <IconButton label={t("Révoquer l'invitation")} onClick={() => void revoke(invite.token)}>
                          <Trash2 className="size-4" />
                        </IconButton>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
