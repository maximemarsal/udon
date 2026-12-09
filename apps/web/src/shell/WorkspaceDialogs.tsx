import { Dialog } from "radix-ui";
import { useState, type FormEvent, type ReactNode } from "react";
import { t } from "../i18n";
import { api } from "../lib/api";
import { createWorkspace, openWorkspace, useStore } from "../lib/store";
import { Button, cx, panel, TextInput } from "../ui";

const MAX_NAME = 100;

function SmallDialog({ open, onOpenChange, title, description, children }: { open: boolean; onOpenChange(open: boolean): void; title: string; description: string; children: ReactNode }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade-in fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content className={cx(panel, "fixed left-1/2 top-[15vh] w-[min(440px,calc(100vw-32px))] -translate-x-1/2 p-5")}>
          <Dialog.Title className="text-base font-semibold">{title}</Dialog.Title>
          <Dialog.Description className="mt-1 text-muted">{description}</Dialog.Description>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Runs a form's action once at a time, and keeps what went wrong to show it. */
function useAction(action: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

export function NewWorkspaceDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const [name, setName] = useState("");
  const create = useAction(() => createWorkspace(name.trim()));
  return (
    <SmallDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("Nouvel espace de travail")}
      description={t("Un espace à part, avec ses propres pages et ses propres membres : pour une autre entreprise, une association ou un projet. Vous en êtes le propriétaire.")}
    >
      <form className="mt-4 space-y-3" onSubmit={(event) => void create.run(event)}>
        <TextInput aria-label={t("Nom de l'espace de travail")} placeholder={t("Nom de l'espace de travail")} value={name} maxLength={MAX_NAME} autoFocus onChange={(event) => setName(event.target.value)} />
        {create.error && <p className="text-sm text-danger">{create.error}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={() => onOpenChange(false)}>{t("Annuler")}</Button>
          <Button type="submit" variant="primary" disabled={!name.trim() || create.busy}>
            {t("Créer l'espace")}
          </Button>
        </div>
      </form>
    </SmallDialog>
  );
}

/** Renaming the workspace, for its administrators, and deleting it, for its owners. */
export function WorkspaceSettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const workspace = useStore((state) => state.workspace)!;
  const workspaces = useStore((state) => state.workspaces);
  const [name, setName] = useState(workspace.name);
  const [confirm, setConfirm] = useState("");
  const rename = useAction(async () => {
    await api("PATCH", `/api/workspaces/${workspace.id}`, { name: name.trim() });
    useStore.setState((state) => ({
      workspace: state.workspace && { ...state.workspace, name: name.trim() },
      workspaces: state.workspaces.map((item) => (item.id === workspace.id ? { ...item, name: name.trim() } : item)),
    }));
    onOpenChange(false);
  });
  const remove = useAction(async () => {
    await api("DELETE", `/api/workspaces/${workspace.id}`, { name: confirm });
    // The next one opens; with none left, the screen says so.
    await openWorkspace(workspaces.find((item) => item.id !== workspace.id)?.id ?? "");
  });
  return (
    <SmallDialog open={open} onOpenChange={onOpenChange} title={t("Paramètres de l'espace")} description={t("Le nom de l'espace est celui que voient tous ses membres.")}>
      <form className="mt-4 space-y-3" onSubmit={(event) => void rename.run(event)}>
        <TextInput aria-label={t("Nom de l'espace de travail")} value={name} maxLength={MAX_NAME} onChange={(event) => setName(event.target.value)} />
        {rename.error && <p className="text-sm text-danger">{rename.error}</p>}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={!name.trim() || name.trim() === workspace.name || rename.busy}>
            {t("Renommer")}
          </Button>
        </div>
      </form>
      {workspace.role === "owner" && (
        <form className="mt-5 space-y-3 border-t border-line pt-4" onSubmit={(event) => void remove.run(event)}>
          <div>
            <p className="font-medium text-danger">{t("Supprimer l'espace")}</p>
            <p className="mt-1 text-sm text-muted">
              {t("Toutes ses pages, ses bases de données et ses fichiers sont supprimés pour tout le monde, sans corbeille. Tapez « {name} » pour confirmer.", { name: workspace.name })}
            </p>
          </div>
          <TextInput aria-label={t("Nom de l'espace à supprimer")} value={confirm} onChange={(event) => setConfirm(event.target.value)} />
          {remove.error && <p className="text-sm text-danger">{remove.error}</p>}
          <div className="flex justify-end">
            <Button type="submit" variant="outline" className="border-danger/40 !text-danger" disabled={confirm.trim() !== workspace.name || remove.busy}>
              {t("Supprimer définitivement")}
            </Button>
          </div>
        </form>
      )}
    </SmallDialog>
  );
}
