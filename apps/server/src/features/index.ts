import type { Hono } from "hono";
import type { Deps } from "../app";
import { registerCommentRoutes } from "./comments";
import { registerDuplicateRoutes } from "./duplicate";
import { registerFileRoutes } from "./files";
import { registerHistoryRoutes } from "./history";
import { registerNotificationRoutes } from "./notifications";
import { registerSearchRoutes } from "./search";

/** Routes of the features built on top of the core: files, search, comments, notifications, history, copies. */
export function registerFeatures(app: Hono, deps: Deps): void {
  registerFileRoutes(app, deps);
  registerSearchRoutes(app, deps);
  registerCommentRoutes(app, deps);
  registerNotificationRoutes(app, deps);
  registerHistoryRoutes(app, deps);
  registerDuplicateRoutes(app, deps);
}
