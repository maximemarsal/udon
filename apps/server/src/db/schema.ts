import type { Page, PropertyConfig, PropValue, ViewConfig } from "@app/shared";
import {
  bigint,
  bigserial,
  boolean,
  customType,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
});

// --- Accounts (shape expected by Better Auth) --------------------------------

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamptz("expires_at").notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamptz("access_token_expires_at"),
  refreshTokenExpiresAt: timestamptz("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamptz("expires_at").notNull(),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
});

// --- Workspaces ---------------------------------------------------------------

export const workspaces = pgTable("workspaces", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
});

export const members = pgTable(
  "members",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.userId] }), index("members_user_idx").on(table.userId)],
);

export const invites = pgTable("invites", {
  token: text("token").primaryKey(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  role: text("role").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  expiresAt: timestamptz("expires_at").notNull(),
});

// --- Content ------------------------------------------------------------------

export const pages = pgTable(
  "pages",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id"),
    /** Set when the page is a row of a database. */
    databaseId: uuid("database_id"),
    kind: text("kind").$type<Page["kind"]>().notNull(),
    title: text("title").notNull().default(""),
    icon: text("icon"),
    props: jsonb("props").$type<Record<string, PropValue>>().notNull().default({}),
    position: text("position").notNull(),
    createdAt: timestamptz("created_at").notNull(),
    createdBy: text("created_by").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
    updatedBy: text("updated_by").notNull(),
    deletedAt: timestamptz("deleted_at"),
    seq: bigint("seq", { mode: "number" }).notNull().default(0),
  },
  (table) => [
    index("pages_workspace_tree_idx").on(table.workspaceId, table.parentId),
    index("pages_database_idx").on(table.databaseId),
  ],
);

export const properties = pgTable(
  "properties",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    databaseId: uuid("database_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").notNull(),
    config: jsonb("config").$type<PropertyConfig>().notNull().default({}),
    position: text("position").notNull(),
    seq: bigint("seq", { mode: "number" }).notNull().default(0),
  },
  (table) => [index("properties_database_idx").on(table.databaseId)],
);

export const views = pgTable(
  "views",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    databaseId: uuid("database_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").notNull(),
    config: jsonb("config").$type<ViewConfig>().notNull().default({}),
    position: text("position").notNull(),
    seq: bigint("seq", { mode: "number" }).notNull().default(0),
  },
  (table) => [index("views_database_idx").on(table.databaseId)],
);

/** Collaborative body of a page: the encoded Yjs document. */
export const pageDocs = pgTable("page_docs", {
  pageId: uuid("page_id")
    .primaryKey()
    .references(() => pages.id, { onDelete: "cascade" }),
  state: bytea("state").notNull(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
});

/**
 * Append-only journal of every record change, in commit order per workspace.
 * It feeds live updates and reconnection catch-up, and will feed history and webhooks.
 */
export const changes = pgTable(
  "changes",
  {
    seq: bigserial("seq", { mode: "number" }).primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    entity: text("entity").notNull(),
    entityId: uuid("entity_id").notNull(),
    op: text("op").notNull(),
    record: jsonb("record"),
    txId: text("tx_id"),
    actorId: text("actor_id").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("changes_workspace_seq_idx").on(table.workspaceId, table.seq),
    index("changes_channel_seq_idx").on(table.channel, table.seq),
    index("changes_tx_idx").on(table.txId),
  ],
);
