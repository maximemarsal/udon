import type { Hono } from "hono";
import type { Deps } from "../app";
import { registerApiRoutes } from "./api";
import { registerCommentRoutes } from "./comments";
import { registerDuplicateRoutes } from "./duplicate";
import { registerFileRoutes } from "./files";
import { registerFormRoutes } from "./forms";
import { registerHistoryRoutes } from "./history";
import { registerImportRoutes } from "./imports";
import { registerIntegrationRoutes } from "./integrations";
import { registerNavigationRoutes } from "./navigation";
import { registerTemplateRoutes } from "./templates";
import { registerNotificationRoutes } from "./notifications";
import { registerPreviewRoutes } from "./preview";
import { registerSearchRoutes } from "./search";
import { registerSyncedRoutes } from "./synced";
import { registerWorkspaceRoutes } from "./workspaces";

/**
 * Routes of the features built on top of the core: more workspaces, files, search, favourites and backlinks, comments, notifications, history,
 * copies, link previews, synced blocks, imports from Notion, and for other programs the REST API, its
 * keys and webhooks.
 */
export function registerFeatures(app: Hono, deps: Deps): void {
  registerWorkspaceRoutes(app, deps);
  registerFileRoutes(app, deps);
  registerFormRoutes(app, deps);
  registerSearchRoutes(app, deps);
  registerNavigationRoutes(app, deps);
  registerTemplateRoutes(app, deps);
  registerCommentRoutes(app, deps);
  registerNotificationRoutes(app, deps);
  registerHistoryRoutes(app, deps);
  registerDuplicateRoutes(app, deps);
  registerPreviewRoutes(app, deps);
  registerSyncedRoutes(app, deps);
  registerImportRoutes(app, deps);
  registerIntegrationRoutes(app, deps);
  registerApiRoutes(app, deps);
}
