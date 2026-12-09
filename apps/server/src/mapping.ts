import type { Page, Property, PropertyType, View, ViewType } from "@app/shared";
import type { pages, properties, views } from "./db/schema";

export function toPage(row: typeof pages.$inferSelect): Page {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    parentId: row.parentId,
    databaseId: row.databaseId,
    kind: row.kind,
    title: row.title,
    icon: row.icon,
    cover: row.cover ?? null,
    access: row.access ?? null,
    props: row.props ?? {},
    position: row.position,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: row.updatedBy,
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    ...(row.template ? { template: true as const } : {}),
    ...(row.teamspace ? { teamspace: true as const } : {}),
    ...(row.format ? { format: row.format } : {}),
    ...(row.automations?.length ? { automations: row.automations } : {}),
    seq: row.seq,
  };
}

export function fromPage(page: Page, seq: number): typeof pages.$inferInsert {
  return {
    id: page.id,
    workspaceId: page.workspaceId,
    parentId: page.parentId,
    databaseId: page.databaseId,
    kind: page.kind,
    title: page.title,
    icon: page.icon,
    cover: page.cover,
    access: page.access,
    props: page.props,
    position: page.position,
    createdAt: new Date(page.createdAt),
    createdBy: page.createdBy,
    updatedAt: new Date(page.updatedAt),
    updatedBy: page.updatedBy,
    deletedAt: page.deletedAt ? new Date(page.deletedAt) : null,
    template: page.template === true,
    teamspace: page.teamspace === true,
    format: page.format ?? null,
    automations: page.automations ?? null,
    seq,
  };
}

export function toProperty(row: typeof properties.$inferSelect): Property {
  return { ...row, type: row.type as PropertyType, config: row.config ?? {} };
}

export function toView(row: typeof views.$inferSelect): View {
  return { ...row, type: row.type as ViewType, config: row.config ?? {} };
}
