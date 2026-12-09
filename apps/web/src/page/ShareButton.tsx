import { canShare, resolveAccess, type AccessLevel, type ID, type Member, type MembersLevel, type Page, type PageAccess } from "@app/shared";
import { writeClipboard } from "../lib/clipboard";
import { Link } from "@tanstack/react-router";
import { Check, ChevronDown, Copy, Globe, Lock, ShieldCheck, UserPlus, Users } from "lucide-react";
import { DropdownMenu, Popover } from "radix-ui";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { plural, rich, t } from "../i18n";
import { api } from "../lib/api";
import { useCanShare } from "../lib/hooks";
import { mutate, notify, useStore } from "../lib/store";
import { Avatar, Button, cx, menuItem, menuItemTall, panel, TextInput } from "../ui";

const levelLabels: Record<AccessLevel, string> = {
  full: t("Accès complet"),
  write: t("Peut modifier"),
  comment: t("Peut commenter"),
  read: t("Peut lire"),
  none: t("Aucun accès"),
};
const levelHints: Partial<Record<AccessLevel, string>> = {
  full: t("Modifier et partager"),
  write: t("Modifier, sans partager"),
  comment: t("Lire et commenter"),
};
const MEMBER_LEVELS: AccessLevel[] = ["full", "write", "comment", "read", "none"];
/** A guest never decides who else reaches a page. */
const GUEST_LEVELS: AccessLevel[] = ["write", "comment", "read", "none"];
const NO_SHARING: PageAccess = { restricted: false, grants: {}, publicToken: null };
const MAX_SUGGESTIONS = 6;

const isAdmin = (role: Member["role"] | undefined) => role === "owner" || role === "admin";

/** A link secret nobody can guess: 256 random bits, safe in a URL. */
export function newPublicToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * What the pages above give: who is named there, what members get, and whether one of them is
 * restricted. The closest page wins, and nothing above a restricted page counts.
 */
function inheritedSharing(pages: Record<ID, Page>, page: Page) {
  const grants = new Map<ID, { level: AccessLevel; from: Page }>();
  let restrictedBy: Page | null = null;
  let members: { level: MembersLevel; from: Page } | null = null;
  let cursor = page.parentId ? pages[page.parentId] : undefined;
  for (let guard = 0; cursor && guard < 100; guard++) {
    for (const [userId, level] of Object.entries(cursor.access?.grants ?? {})) {
      if (!grants.has(userId)) grants.set(userId, { level, from: cursor });
    }
    if (cursor.access?.restricted) {
      restrictedBy = cursor;
      break;
    }
    if (!members && cursor.access?.members) members = { level: cursor.access.members, from: cursor };
    cursor = cursor.parentId ? pages[cursor.parentId] : undefined;
  }
  return { grants, restrictedBy, members };
}

/** The "Partager" button of the top bar: who reaches this page, and its public link. */
export function ShareButton({ page }: { page: Page }) {
  const canShareHere = useCanShare(page);
  // A row is shared through its database; sharing belongs to those with full access.
  if (page.databaseId || !canShareHere) return null;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button className="h-7 px-2">
          {page.access?.publicToken ? <Globe className="size-3.5" /> : page.access?.restricted ? <Lock className="size-3.5" /> : null}
          {t("Partager")}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className={cx(panel, "w-[min(440px,calc(100vw-24px))] p-0")}>
          <SharePanel page={page} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function SharePanel({ page }: { page: Page }) {
  const me = useStore((state) => state.user)!;
  const workspace = useStore((state) => state.workspace)!;
  const members = useStore((state) => state.members);
  const pages = useStore((state) => state.records.pages);
  const [query, setQuery] = useState("");
  const own = page.access ?? NO_SHARING;
  const inherited = useMemo(() => inheritedSharing(pages, page), [pages, page]);
  const admin = isAdmin(workspace.role);

  const update = (next: PageAccess) => {
    // Whoever narrows the page for the others keeps full access to it; administrators always have it.
    const after = { ...page, access: next };
    const mine = resolveAccess((id) => (id === page.id ? after : pages[id]), page.id, me.id, workspace.role);
    const kept = canShare(mine) ? next : { ...next, grants: { ...next.grants, [me.id]: "full" as const } };
    mutate([{ type: "page.setAccess", id: page.id, access: kept }]);
  };

  const setLevel = (userId: ID, level: AccessLevel | null) => {
    const grants = { ...own.grants };
    if (level === null) delete grants[userId];
    else grants[userId] = level;
    update({ ...own, grants });
  };

  const inheritedMembers = inherited.members?.level ?? "full";
  const setMembers = (level: AccessLevel) =>
    update(
      level === "none"
        ? { ...own, restricted: true, members: null }
        : { ...own, restricted: false, members: level === inheritedMembers ? null : level },
    );

  // People named on this page, then those it inherits from the pages above.
  const named = Object.entries(own.grants).map(([userId, level]) => ({ userId, level, from: null as Page | null }));
  const fromAbove = own.restricted
    ? []
    : [...inherited.grants].filter(([userId]) => !(userId in own.grants)).map(([userId, grant]) => ({ userId, ...grant }));
  const lockedAbove = !own.restricted && inherited.restrictedBy;
  const source = lockedAbove || fromAbove[0]?.from || (!own.members && inherited.members?.from);

  const search = query.trim().toLowerCase();
  const suggestions = search
    ? Object.values(members)
        .filter((member) => !isAdmin(member.role) && member.userId !== me.id && !(member.userId in own.grants))
        .filter((member) => member.name.toLowerCase().includes(search) || member.email.toLowerCase().includes(search))
        .slice(0, MAX_SUGGESTIONS)
    : [];

  return (
    <div className="text-sm">
      <div className="p-3 pb-2">
        <TextInput
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("Ajouter un membre ou un invité par son nom…")}
          aria-label={t("Ajouter une personne")}
        />
        {search && (
          <ul className="mt-1.5">
            {suggestions.length === 0 && <li className="px-1 py-1.5 text-muted">{t("Personne ne correspond dans cet espace.")}</li>}
            {suggestions.map((member) => (
              <li key={member.userId}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2.5 rounded px-1 py-1.5 text-left hover:bg-hover"
                  onClick={() => {
                    setLevel(member.userId, member.role === "guest" ? "read" : "full");
                    setQuery("");
                  }}
                >
                  <Person member={member} />
                  <span className="text-xs text-muted">{t("Ajouter")}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {source && (
        <p className="mx-3 mb-1 rounded-md bg-hover px-2.5 py-1.5 text-xs text-muted">
          {rich("Cette page reprend le partage de {page}. Ce que vous réglez ici ne vaut que pour cette page et ce qu'elle contient.", {
            page: (
              <Link to="/p/$pageId" params={{ pageId: source.id }} className="font-medium text-ink underline underline-offset-2">
                {source.title || t("Sans titre")}
              </Link>
            ),
          })}
        </p>
      )}

      <ul className="max-h-64 overflow-y-auto px-3 pb-2">
        <Row
          icon={<Users className="size-4" />}
          title={t("Tous les membres de {workspace}", { workspace: workspace.name })}
          detail={lockedAbove ? t("Fermé par une page parente") : undefined}
        >
          <LevelMenu
            label={t("Accès des membres")}
            value={own.restricted || lockedAbove ? "none" : (own.members ?? inheritedMembers)}
            options={MEMBER_LEVELS}
            disabled={Boolean(lockedAbove)}
            onChange={setMembers}
          />
        </Row>
        <Row icon={<ShieldCheck className="size-4" />} title={t("Propriétaires et administrateurs")}>
          <span className="px-2 text-muted">{t("Accès complet")}</span>
        </Row>
        {[...named, ...fromAbove].map(({ userId, level, from }) => {
          const member = members[userId];
          // Someone who could lock themselves out is not offered the choice; the server refuses it too.
          const self = userId === me.id && !admin;
          return (
            <li key={userId} className="flex items-center gap-2.5 py-1.5">
              {member ? <Person member={member} /> : <span className="min-w-0 flex-1 truncate text-muted">{t("Personne qui a quitté l'espace")}</span>}
              <LevelMenu
                label={t("Accès de {name}", { name: member?.name ?? t("cette personne") })}
                value={level}
                options={member?.role === "guest" ? GUEST_LEVELS : MEMBER_LEVELS}
                disabled={self}
                onChange={(next) => setLevel(userId, next)}
                onRemove={from ? undefined : () => setLevel(userId, null)}
                hint={from ? t("Hérité de {page}", { page: from.title || t("Sans titre") }) : undefined}
              />
            </li>
          );
        })}
      </ul>

      {admin && <GuestInvite page={page} />}

      {page.kind === "page" && !page.teamspace && <Publishing page={page} publicToken={own.publicToken ?? null} setPublicToken={(publicToken) => update({ ...own, publicToken })} />}
    </div>
  );
}

/**
 * The public link of a page. Its body may keep the text of synced blocks taken out of it, perhaps
 * moved to other pages: nobody sees it in the page, yet the link hands it out. That text is shown
 * before publishing, with the choice to publish anyway or to empty it.
 */
function Publishing({ page, publicToken, setPublicToken }: { page: Page; publicToken: string | null; setPublicToken(token: string | null): void }) {
  /** The hidden passages, once asked for; asked again each time it matters. */
  const [hidden, setHidden] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const published = Boolean(publicToken);

  // A page already published says what its link gives away.
  useEffect(() => {
    if (!published) return;
    let cancelled = false;
    readHiddenText(page.id)
      .then((passages) => !cancelled && setHidden(passages))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [page.id, published]);

  const publish = () => {
    setConfirming(false);
    setPublicToken(newPublicToken());
  };

  const toggle = async (checked: boolean) => {
    if (!checked) {
      setConfirming(false);
      setHidden([]);
      setPublicToken(null);
      return;
    }
    setBusy(true);
    try {
      const passages = await readHiddenText(page.id);
      setHidden(passages);
      if (passages.length > 0) setConfirming(true);
      else publish();
    } catch {
      // Better unpublished than published without knowing what goes with it.
      notify(t("Impossible de vérifier la page avant de la publier. Réessayez."));
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    setBusy(true);
    try {
      await api("POST", `/api/pages/${page.id}/hidden-text/clear`);
      setHidden([]);
      if (confirming) publish();
    } catch {
      notify(t("Le texte n'a pas pu être effacé. Réessayez."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border-t border-line p-3">
      <label className="flex cursor-pointer items-start gap-2.5">
        <Globe className="mt-0.5 size-4 flex-none text-muted" />
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{t("Publier sur le web")}</span>
          <span className="block text-xs text-muted">
            {t("Toute personne qui a le lien peut lire cette page, sans compte. Ses sous-pages et ses bases de données restent privées.")}
          </span>
        </span>
        <Switch checked={published || confirming} label={t("Publier sur le web")} disabled={busy} onChange={(checked) => void toggle(checked)} />
      </label>
      {(confirming || published) && hidden.length > 0 && (
        <HiddenText
          passages={hidden}
          confirming={confirming}
          busy={busy}
          onPublish={publish}
          onCancel={() => setConfirming(false)}
          onClear={() => void clear()}
        />
      )}
      {publicToken && <CopyField className="mt-2.5" label={t("Lien public")} value={`${window.location.origin}/public/${publicToken}`} />}
    </div>
  );
}

const readHiddenText = (pageId: ID) => api<{ passages: string[] }>("GET", `/api/pages/${pageId}/hidden-text`).then((result) => result.passages);

function HiddenText({
  passages,
  confirming,
  busy,
  onPublish,
  onCancel,
  onClear,
}: {
  passages: string[];
  confirming: boolean;
  busy: boolean;
  onPublish(): void;
  onCancel(): void;
  onClear(): void;
}) {
  // Emptying cannot be undone, and empties the blocks that show the text elsewhere: it is asked twice.
  const [armed, setArmed] = useState(false);
  return (
    <div role={confirming ? "alertdialog" : "note"} aria-label={t("Texte caché dans la page")} className="mt-2.5 rounded-md bg-hover p-2.5 text-xs">
      <p className="font-medium text-ink">
        {plural(
          passages.length,
          "Cette page garde le texte d'un bloc synchronisé qu'elle n'affiche plus",
          "Cette page garde le texte de {count} blocs synchronisés qu'elle n'affiche plus",
        )}
      </p>
      <p className="mt-1 text-muted">
        {t("Retiré de la page, ou déplacé dans une autre. Il ne se voit pas à la lecture, mais qui a le lien peut le retrouver.")}
      </p>
      <ul className="mt-1.5 space-y-0.5 text-ink">
        {passages.map((passage, index) => (
          <li key={index} className="truncate" title={passage}>
            {t("« {passage} »", { passage })}
          </li>
        ))}
      </ul>
      {armed && <p className="mt-2 text-danger">{t("Les blocs qui montrent ce texte ailleurs seront vidés aussi. C'est définitif.")}</p>}
      <div className="mt-2 flex flex-wrap justify-end gap-1.5">
        {armed ? (
          <>
            <Button className="h-7 px-2 text-xs" onClick={() => setArmed(false)} disabled={busy}>
              {t("Garder le texte")}
            </Button>
            <Button variant="outline" className="h-7 px-2 text-xs text-danger" onClick={onClear} disabled={busy}>
              {confirming ? t("Effacer et publier") : t("Effacer définitivement")}
            </Button>
          </>
        ) : (
          <>
            {confirming && (
              <Button className="h-7 px-2 text-xs" onClick={onCancel} disabled={busy}>
                {t("Annuler")}
              </Button>
            )}
            <Button variant="outline" className="h-7 px-2 text-xs" onClick={() => setArmed(true)} disabled={busy}>
              {t("Effacer ce texte")}
            </Button>
            {confirming && (
              <Button variant="primary" className="h-7 px-2 text-xs" onClick={onPublish} disabled={busy}>
                {t("Publier quand même")}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** Lets an administrator bring in someone from outside, who will see this page and nothing else. */
function GuestInvite({ page }: { page: Page }) {
  const workspaceId = useStore((state) => state.workspace!.id);
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    try {
      const { token } = await api<{ token: string }>("POST", `/api/workspaces/${workspaceId}/invites`, {
        role: "guest",
        pageId: page.id,
        singleUse: true,
      });
      setLink(`${window.location.origin}/invite/${token}`);
    } catch (error) {
      notify(error instanceof Error ? error.message : t("Impossible de créer l'invitation."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border-t border-line p-3">
      {link ? (
        <>
          <CopyField label={t("Lien d'invitation")} value={link} />
          <p className="mt-2 text-xs text-muted">
            {t("À envoyer à une seule personne : elle crée son compte et lit cette page, rien d'autre. Valable 7 jours, une seule fois.")}
          </p>
        </>
      ) : (
        <button type="button" disabled={busy} className="flex w-full items-start gap-2.5 text-left disabled:opacity-50" onClick={() => void create()}>
          <UserPlus className="mt-0.5 size-4 flex-none text-muted" />
          <span>
            <span className="block font-medium">{t("Inviter une personne extérieure")}</span>
            <span className="block text-xs text-muted">{t("Un invité ne voit que les pages partagées avec lui.")}</span>
          </span>
        </button>
      )}
    </div>
  );
}

function Row({ icon, title, detail, children }: { icon: ReactNode; title: string; detail?: string; children: ReactNode }) {
  return (
    <li className="flex items-center gap-2.5 py-1.5">
      <span className="flex size-[26px] flex-none items-center justify-center rounded-full bg-hover text-muted">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{title}</span>
        {detail && <span className="block truncate text-xs text-muted">{detail}</span>}
      </span>
      {children}
    </li>
  );
}

function Person({ member }: { member: Member }) {
  return (
    <>
      <Avatar id={member.userId} name={member.name} size={26} />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{member.name}</span>
        <span className="block truncate text-xs text-muted">{member.role === "guest" ? t("Invité") : member.email}</span>
      </span>
    </>
  );
}

function LevelMenu({
  label,
  value,
  options,
  disabled,
  hint,
  onChange,
  onRemove,
}: {
  label: string;
  value: AccessLevel;
  options: AccessLevel[];
  disabled?: boolean;
  hint?: string;
  onChange(level: AccessLevel): void;
  onRemove?: () => void;
}) {
  if (disabled) return <span className="flex-none px-2 text-muted">{levelLabels[value]}</span>;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" aria-label={label} className="flex h-7 flex-none items-center gap-1 rounded px-2 text-muted hover:bg-hover hover:text-ink">
          {levelLabels[value]}
          <ChevronDown className="size-3.5" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} className={cx(panel, "w-52 p-1")}>
          {hint && <div className="px-2 pb-1 pt-1.5 text-xs text-faint">{hint}</div>}
          {options.map((level) => (
            <DropdownMenu.Item key={level} className={levelHints[level] ? menuItemTall : menuItem} onSelect={() => onChange(level)}>
              <span className="flex-1">
                <span className="block">{levelLabels[level]}</span>
                {levelHints[level] && <span className="block text-xs text-faint">{levelHints[level]}</span>}
              </span>
              {level === value && <Check className="size-4 text-muted" />}
            </DropdownMenu.Item>
          ))}
          {onRemove && (
            <>
              <DropdownMenu.Separator className="my-1 h-px bg-line" />
              <DropdownMenu.Item className={cx(menuItem, "text-danger")} onSelect={onRemove}>
                {t("Retirer de cette page")}
              </DropdownMenu.Item>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function Switch({ checked, label, disabled, onChange }: { checked: boolean; label: string; disabled?: boolean; onChange(checked: boolean): void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={cx(
        "mt-0.5 flex h-[18px] w-8 flex-none items-center rounded-full p-0.5 transition-colors disabled:opacity-50",
        checked ? "bg-accent" : "bg-line-strong",
      )}
      onClick={() => onChange(!checked)}
    >
      <span className={cx("size-3.5 rounded-full bg-white shadow transition-transform", checked && "translate-x-3.5")} />
    </button>
  );
}

/** A link shown in full, with a button that copies it. */
export function CopyField({ value, label, className }: { value: string; label: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [value]);
  return (
    <div className={cx("flex gap-2", className)}>
      <TextInput readOnly value={value} onFocus={(event) => event.target.select()} aria-label={label} className="h-8" />
      <Button
        variant="primary"
        className="flex-none"
        onClick={() => {
          void writeClipboard(value).then((copied) => (copied ? setCopied(true) : notify(t("La copie a été refusée par le navigateur."))));
        }}
      >
        {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
        {copied ? t("Copié") : t("Copier")}
      </Button>
    </div>
  );
}
