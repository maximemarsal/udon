import type { Change, ID, PageSummary } from "@app/shared";
import { useEffect } from "react";
import { create } from "zustand";
import { t } from "../i18n";
import { api, ApiError } from "./api";
import { onServerEvent } from "./events";
import { sharedRead } from "./reads";
import { applyChanges, madePage, notify, useStore } from "./store";

interface TemplatesState {
  /** The pages of the workspace offered as templates, those the person may read; oldest first. */
  pages: PageSummary[];
  /** The workspace they were read for; `null` until read, and when they went out of date. */
  current: ID | null;
}

const useTemplateStore = create<TemplatesState>(() => ({ pages: [], current: null }));

const load = sharedRead(async (workspaceId: ID) => {
  try {
    const result = await api<{ templates: PageSummary[] }>("GET", `/api/workspaces/${workspaceId}/templates`);
    if (useStore.getState().workspace?.id === workspaceId) useTemplateStore.setState({ pages: result.templates, current: workspaceId });
  } catch {
    // What was known stays on screen.
  }
});

function reload(): void {
  const workspaceId = useStore.getState().workspace?.id;
  if (workspaceId && useTemplateStore.getState().current === workspaceId) void load(workspaceId, true);
}

onServerEvent("templates", reload);

useStore.subscribe((state, previous) => {
  if (state.user?.id !== previous.user?.id || state.workspace?.id !== previous.workspace?.id) useTemplateStore.setState({ pages: [], current: null });
  else if (state.online && !previous.online) reload();
});

/** The templates of the workspace, read on first use and followed since. */
export function useWorkspaceTemplates(): PageSummary[] {
  const workspaceId = useStore((state) => state.workspace?.id);
  useEffect(() => {
    if (workspaceId && useTemplateStore.getState().current !== workspaceId) void load(workspaceId);
  }, [workspaceId]);
  return useTemplateStore((state) => state.pages);
}

export function useIsTemplate(pageId: ID): boolean {
  useWorkspaceTemplates();
  return useTemplateStore((state) => state.pages.some((page) => page.id === pageId));
}

export async function setTemplate(pageId: ID, offered: boolean): Promise<void> {
  const workspaceId = useStore.getState().workspace?.id;
  if (!workspaceId) return;
  try {
    await api(offered ? "PUT" : "DELETE", `/api/workspaces/${workspaceId}/templates/${pageId}`);
    notify(offered ? t("La page est proposée comme modèle.") : t("La page n'est plus proposée comme modèle."));
  } catch (error) {
    notify(error instanceof ApiError ? error.message : t("Le modèle n'a pas pu être enregistré."));
  } finally {
    void load(workspaceId, true);
  }
}

/** A page described in full: what the templates offered by the application are. */
export interface DescribedPage {
  title: string;
  icon: string | null;
  markdown: string;
  database?: {
    title: string;
    titleName: string;
    viewName: string;
    properties: { name: string; type: string; options?: { name: string; color: string; group?: string }[] }[];
  };
}

/** Makes a new page at the end of the top level from a template. Returns it, or null when it could not be made. */
export async function createFromTemplate(source: { pageId: ID } | { page: DescribedPage }): Promise<ID | null> {
  const workspaceId = useStore.getState().workspace?.id;
  if (!workspaceId) return null;
  try {
    const made = await api<{ pageId: ID; changes: Change[] }>("POST", `/api/workspaces/${workspaceId}/templates/use`, source);
    applyChanges(made.changes);
    madePage(made.pageId);
    return made.pageId;
  } catch (error) {
    notify(error instanceof ApiError ? error.message : t("La page n'a pas pu être créée depuis ce modèle."));
    return null;
  }
}
