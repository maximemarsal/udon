import type { Hono } from "hono";
import type { Deps } from "../app";
import { registerCommentRoutes } from "./comments";
import { registerDuplicateRoutes } from "./duplicate";
import { registerFileRoutes } from "./files";
import { registerHistoryRoutes } from "./history";
import { registerNotificationRoutes } from "./notifications";
import { registerPreviewRoutes } from "./preview";
import { registerSearchRoutes } from "./search";
import { registerSyncedRoutes } from "./synced";

/** Routes of the features built on top of the core: files, search, comments, notifications, history, copies, link previews, synced blocks. */
export function registerFeatures(app: Hono, deps: Deps): void {
  registerFileRoutes(app, deps);
  registerSearchRoutes(app, deps);
  registerCommentRoutes(app, deps);
  registerNotificationRoutes(app, deps);
  registerHistoryRoutes(app, deps);
  registerDuplicateRoutes(app, deps);
  registerPreviewRoutes(app, deps);
  registerSyncedRoutes(app, deps);
}
