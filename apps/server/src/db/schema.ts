import { sql } from "drizzle-orm";
import type { Automation, CommentMention, Page, PageAccess, PageFormat, PropertyConfig, PropValue, ViewConfig } from "@app/shared";
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  integer,
  customType,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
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
  /** Whether signing in with a password also asks for a code from an authenticator app. */
  twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
});

/**
 * The authenticator app of an account (shape expected by Better Auth's two-factor plugin): its
 * secret and the backup codes, both encrypted with the secret of the instance.
 */
export const twoFactor = pgTable(
  "two_factor",
  {
    id: text("id").primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** False while the app is being set up: the account is protected once a first code is confirmed. */
    verified: boolean("verified").notNull().default(true),
    failedVerificationCount: integer("failed_verification_count").notNull().default(0),
    lockedUntil: timestamptz("locked_until"),
  },
  (table) => [index("two_factor_user_idx").on(table.userId)],
);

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

/** What someone chose for themselves: the language of the mails they receive, and whether they want notifications by mail. */
export const userSettings = pgTable("user_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  /** The language of the interface they last opened it in: `fr` or `en`. */
  language: text("language"),
  emailNotifications: boolean("email_notifications").notNull().default(true),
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
  /** The last journal entry removed by the purge: what came before it can no longer be caught up on. */
  journalFloor: bigint("journal_floor", { mode: "number" }).notNull().default(0),
  /**
   * A number of the journal's sequence taken when who sees what last changed (sharing, roles,
   * someone removed): a tab that comes back from before it loads its data again, since the journal
   * alone does not say what such a change opened or closed.
   */
  accessSeq: bigint("access_seq", { mode: "number" }).notNull().default(0),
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
  /** A guest invitation opens one page only. */
  pageId: uuid("page_id"),
  /** When set, the link works once. */
  singleUse: boolean("single_use").notNull().default(false),
  usedAt: timestamptz("used_at"),
  /** For a single-use invitation, the account created with it: nobody else may use it then. */
  claimedBy: text("claimed_by"),
  /** The address it was sent to, when it was sent by mail. */
  email: text("email"),
  revokedAt: timestamptz("revoked_at"),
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
    cover: text("cover"),
    /** Sharing settings; null inherits from the parent. */
    access: jsonb("access").$type<PageAccess>(),
    props: jsonb("props").$type<Record<string, PropValue>>().notNull().default({}),
    position: text("position").notNull(),
    createdAt: timestamptz("created_at").notNull(),
    createdBy: text("created_by").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
    updatedBy: text("updated_by").notNull(),
    deletedAt: timestamptz("deleted_at"),
    /** A template of its database: a row new rows are copied from, shown nowhere rows are. */
    template: boolean("template").notNull().default(false),
    /** A teamspace: a page of the top level that the sidebar shows as a team's section. */
    teamspace: boolean("teamspace").notNull().default(false),
    /** Layout and lock; null while everything is as by default. */
    format: jsonb("format").$type<PageFormat>(),
    /** On a database, its automations; null when it has none. */
    automations: jsonb("automations").$type<Automation[]>(),
    seq: bigint("seq", { mode: "number" }).notNull().default(0),
  },
  (table) => [
    index("pages_workspace_tree_idx").on(table.workspaceId, table.parentId),
    // The rows of a database in their order, as pages of rows are read: each page reads only its own rows.
    index("pages_database_position_idx").on(table.databaseId, sql`${table.position} collate "C"`, table.id),
    // Every anonymous visit of a public link looks its page up by token. A token names one page:
    // sharing settings refuse one already in use, and this makes it a guarantee.
    uniqueIndex("pages_public_token_idx")
      .on(sql`(${table.access}->>'publicToken')`)
      .where(sql`(${table.access}->>'publicToken') is not null`),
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
    /** The linked block the view belongs to, or null for a view of the database itself. */
    linkId: uuid("link_id"),
    name: text("name").notNull(),
    type: text("type").notNull(),
    config: jsonb("config").$type<ViewConfig>().notNull().default({}),
    position: text("position").notNull(),
    seq: bigint("seq", { mode: "number" }).notNull().default(0),
  },
  (table) => [
    index("views_database_idx").on(table.databaseId),
    // The public link of a form is looked up by its secret, which no two forms share.
    uniqueIndex("views_form_token_idx").on(sql`(${table.config}->>'formToken')`),
  ],
);

/** Collaborative body of a page: the encoded Yjs document. */
export const pageDocs = pgTable(
  "page_docs",
  {
    pageId: uuid("page_id")
      .primaryKey()
      .references(() => pages.id, { onDelete: "cascade" }),
    state: bytea("state").notNull(),
    /** Plain text of the body, kept for search. */
    text: text("text").notNull().default(""),
    /**
     * The pages the body links to, for backlinks. Null until read: bodies stored before it existed are
     * read in the background when the server starts.
     */
    links: uuid("links").array(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (table) => [index("page_docs_links_idx").using("gin", table.links)],
);

/** Saved states of a page body, for history and restoration. */
export const pageVersions = pgTable(
  "page_versions",
  {
    id: uuid("id").primaryKey(),
    pageId: uuid("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    state: bytea("state").notNull(),
    title: text("title").notNull().default(""),
    createdBy: text("created_by"),
    /** Ids of everyone who wrote in the page since the version before. */
    contributors: jsonb("contributors").$type<string[]>().notNull().default([]),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [index("page_versions_page_idx").on(table.pageId, table.createdAt)],
);

/**
 * Uploaded files. The bytes live on disk under the data folder or in a bucket, named by id. A file
 * nothing refers to any more is removed by `purgeFiles` (features/files.ts).
 */
export const files = pgTable(
  "files",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    /** When the purge first found nothing referring to the file; cleared when it finds something again. */
    unusedSince: timestamptz("unused_since"),
  },
  (table) => [index("files_workspace_idx").on(table.workspaceId)],
);

export const comments = pgTable(
  "comments",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    pageId: uuid("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    /** Id of the first comment of the discussion (its own id for that first comment): deleting it deletes the replies. */
    threadId: uuid("thread_id")
      .notNull()
      .references((): AnyPgColumn => comments.id, { onDelete: "cascade" }),
    authorId: text("author_id").notNull(),
    body: text("body").notNull(),
    /** People named in the body: which part of it stands for whom. */
    mentions: jsonb("mentions").$type<CommentMention[]>().notNull().default([]),
    quote: text("quote"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    editedAt: timestamptz("edited_at"),
    resolvedAt: timestamptz("resolved_at"),
  },
  (table) => [index("comments_page_idx").on(table.pageId, table.createdAt), index("comments_thread_idx").on(table.threadId)],
);

// --- Templates ------------------------------------------------------------------

/**
 * Pages of a workspace offered as templates: using one copies it, with what it contains, as a new
 * page. The page itself stays where it is, and is read with its own permissions.
 */
export const pageTemplates = pgTable(
  "page_templates",
  {
    pageId: uuid("page_id")
      .primaryKey()
      .references(() => pages.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    addedBy: text("added_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [index("page_templates_workspace_idx").on(table.workspaceId, table.createdAt)],
);

// --- Reminders ------------------------------------------------------------------

/**
 * The reminders set on dates, read from where they are written: the date values of rows, and the
 * dates mentioned in bodies. Kept in step with them as they are saved, so that what is due is found
 * without reading every page. One per date: `key` names it in its page.
 */
export const reminders = pgTable(
  "reminders",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    pageId: uuid("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    /** `prop:<property id>` for the value of a row, `body:<day>:<moment>:<person>` for a mention in the body. */
    key: text("key").notNull(),
    /** Who is reminded: whoever set it. */
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    remindAt: timestamptz("remind_at").notNull(),
    /** The date reminded of, without its reminder, and the time zone it is told in. */
    date: jsonb("date").$type<{ start: string; includeTime?: boolean }>().notNull(),
    timeZone: text("time_zone").notNull(),
    /** When the notification went, or the reminder was found past or no longer valid: it is never looked at again. */
    sentAt: timestamptz("sent_at"),
  },
  (table) => [
    uniqueIndex("reminders_page_key_idx").on(table.pageId, table.key),
    // What is due: few rows, whatever the number of reminders already sent.
    index("reminders_due_idx").on(table.remindAt).where(sql`${table.sentAt} is null`),
  ],
);

// --- Navigation -----------------------------------------------------------------

/** The pages someone keeps at hand at the top of the sidebar, in the order they were added. */
export const favorites = pgTable(
  "favorites",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    pageId: uuid("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.pageId] }), index("favorites_user_idx").on(table.userId, table.workspaceId, table.createdAt)],
);

/** When someone last opened each page: their recent pages, on every device. Only the latest are kept. */
export const pageVisits = pgTable(
  "page_visits",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    pageId: uuid("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    visitedAt: timestamptz("visited_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.pageId] }), index("page_visits_user_idx").on(table.userId, table.workspaceId, table.visitedAt)],
);


export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** Who receives it. */
    userId: text("user_id").notNull(),
    actorId: text("actor_id").notNull(),
    kind: text("kind").notNull(),
    pageId: uuid("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    /** The comment it is about, if any: what was said about a comment goes with it. */
    commentId: uuid("comment_id").references(() => comments.id, { onDelete: "cascade" }),
    excerpt: text("excerpt").notNull().default(""),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    readAt: timestamptz("read_at"),
    /** When it was sent by mail, or found not to be sent (read meanwhile, mails turned off): it is never looked at again. */
    emailedAt: timestamptz("emailed_at"),
  },
  (table) => [
    index("notifications_user_idx").on(table.userId, table.createdAt),
    // The notifications not yet considered for a mail: few, whatever the size of the inboxes.
    index("notifications_unmailed_idx").on(table.createdAt).where(sql`${table.emailedAt} is null`),
    index("notifications_comment_idx").on(table.commentId),
    index("notifications_page_idx").on(table.pageId),
  ],
);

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

// --- Integrations -------------------------------------------------------------

/**
 * Keys of the REST API (`/api/v1`). A key acts as the person who created it, in one workspace, with
 * the access that person has there at the time of each request. Only its hash is kept: the key
 * itself is shown once, when it is created.
 */
export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** The start of the key, to recognise it in a list. */
    prefix: text("prefix").notNull(),
    /** SHA-256 of the key, in hexadecimal. */
    hash: text("hash").notNull().unique(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    lastUsedAt: timestamptz("last_used_at"),
  },
  (table) => [index("api_keys_workspace_idx").on(table.workspaceId)],
);

/**
 * Addresses told of every change of a workspace that their creator may see. Each follows the
 * journal with its own cursor (`deliveredSeq`): what was not delivered is sent again, in order,
 * after a failure or a restart.
 */
export const webhooks = pgTable(
  "webhooks",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    /** Signs each delivery (HMAC-SHA256), so the receiver knows it comes from here. */
    secret: text("secret").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    /** The last journal entry delivered, or skipped as not visible to the creator. */
    deliveredSeq: bigint("delivered_seq", { mode: "number" }).notNull(),
    /** Failed attempts in a row since the last success. */
    failures: integer("failures").notNull().default(0),
    nextAttemptAt: timestamptz("next_attempt_at"),
    lastAttemptAt: timestamptz("last_attempt_at"),
    lastStatus: integer("last_status"),
    lastError: text("last_error"),
    /** Set after too many failures, or by hand: nothing is sent until it is enabled again. */
    disabledAt: timestamptz("disabled_at"),
  },
  (table) => [index("webhooks_workspace_idx").on(table.workspaceId)],
);

// --- Mail -----------------------------------------------------------------------

/**
 * Mails waiting to be sent. Each is written here first, then sent by `mail/outbox.ts`, again later
 * when the server refuses it for a while: a mail server down for an hour loses nothing, a request
 * never waits for one. A mail sent is deleted, with the link it may carry. Left out of backups.
 */
export const outbox = pgTable(
  "outbox",
  {
    id: uuid("id").primaryKey(),
    recipient: text("recipient").notNull(),
    subject: text("subject").notNull(),
    text: text("text").notNull(),
    html: text("html").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    /** Past this, it is not sent: a link to reset a password works one hour. */
    expiresAt: timestamptz("expires_at").notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamptz("next_attempt_at").notNull().defaultNow(),
    lastError: text("last_error"),
  },
  (table) => [index("outbox_next_attempt_idx").on(table.nextAttemptAt)],
);
