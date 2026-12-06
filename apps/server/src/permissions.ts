import type { ID, Page, Role } from "@app/shared";
import { and, eq } from "drizzle-orm";
import type { Db, DbTx } from "./db";
import { members, pages } from "./db/schema";
import { toPage } from "./mapping";

/**
 * Every read and write decision goes through this module.
 * Today access derives from the workspace role. Page-level permissions with inheritance
 * will be resolved here, so no caller has to change when they arrive.
 */
export type Access = "none" | "read" | "write" | "admin";

const roleAccess: Record<Role, Access> = { owner: "admin", admin: "admin", member: "write", guest: "read" };

export function canRead(access: Access): boolean {
  return access !== "none";
}

export function canWrite(access: Access): boolean {
  return access === "write" || access === "admin";
}

export async function workspaceAccess(db: Db | DbTx, userId: ID, workspaceId: ID): Promise<Access> {
  const [row] = await db
    .select({ role: members.role })
    .from(members)
    .where(and(eq(members.workspaceId, workspaceId), eq(members.userId, userId)))
    .limit(1);
  return row ? (roleAccess[row.role as Role] ?? "none") : "none";
}

export async function pageAccess(db: Db | DbTx, userId: ID, pageId: ID): Promise<{ access: Access; page: Page } | null> {
  const [row] = await db.select().from(pages).where(eq(pages.id, pageId)).limit(1);
  if (!row) return null;
  const access = await workspaceAccess(db, userId, row.workspaceId);
  return { access, page: toPage(row) };
}
