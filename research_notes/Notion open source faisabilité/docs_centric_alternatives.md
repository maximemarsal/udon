# Docs / wiki / knowledge-base-centric open-source Notion alternatives (excluding AppFlowy and AFFiNE) — state as of 2026-12-06

Method note: unless stated otherwise, every repo fact below was read directly on 2026-12-06 from the GitHub REST API (unauthenticated), `raw.githubusercontent.com` files, or the project's own docs. Star / fork / contributor numbers are the API values on that date ("contributors" = GitHub contributors endpoint including anonymous). Where a number came from a secondary page or an automated page summary, it is flagged.

---

## 1. Outline (outline/outline)

### Takeaway
Outline is not open source: the whole repo is under BSL 1.1 (no competing "Document Service"; each version converts to Apache 2.0 after four years), and on top of that an "Enterprise" plugin whose code is absent from the public repo holds SAML, guests, audit log, AI answers, Confluence import and "data attributes". It is a polished documents-only wiki (ProseMirror + Yjs/Hocuspocus, Postgres + Redis) with no Notion-style databases at all.

### Cited Findings
**License**
- `LICENSE` is "Business Source License 1.1"; Licensor "General Outline, Inc."; Licensed Work "Outline 1.13.0"; Additional Use Grant: "You may make use of the Licensed Work, provided that you may not use the Licensed Work for a Document Service. A 'Document Service' is a commercial offering that allows third parties (other than your employees and contractors) to access the functionality of the Licensed Work by creating teams and documents controlled by such third parties."; "Change Date: 2030-11-15"; "Change License: Apache License, Version 2.0". The file itself states "The Business Source License ... is not an Open Source license." — [LICENSE](https://github.com/outline/outline/blob/main/LICENSE)
- `package.json` declares `"license": "Business Source License 1.1"`, version 1.13.0 — [package.json](https://github.com/outline/outline/blob/main/package.json)
- GitHub API reports the license as `NOASSERTION` (not a recognised OSS license) — [repo](https://github.com/outline/outline)

**What is withheld / paywalled**
- The public repo has a `plugins/enterprise` folder that contains only `client/translations.tsx` (no server or client logic), and a `plugins/upsell` plugin described in its `plugin.json` as "Adds placeholder settings pages that highlight features available in the Enterprise edition." — [plugins/upsell/plugin.json](https://github.com/outline/outline/blob/main/plugins/upsell/plugin.json), [plugins/enterprise/client/translations.tsx](https://github.com/outline/outline/blob/main/plugins/enterprise/client/translations.tsx)
- The upsell plugin registers four placeholder settings pages gated by `PlanFeature` entitlements: "Audit log", "Content" (admin management of all collections including private ones), "Data attributes" ("Define custom properties and metadata for documents"), and "Glean" integration — [plugins/upsell/client/index.tsx](https://github.com/outline/outline/blob/main/plugins/upsell/client/index.tsx)
- The enterprise translation strings reveal the closed feature set: data attributes with types Boolean / Number / Text / List, AI answers ("Use AI to directly answer searched questions using content in your workspace"), SAML, Guests ("Can view only what is explicitly shared"), Confluence import, audit log, custom domain, paper-size export options — [translations.tsx](https://github.com/outline/outline/blob/main/plugins/enterprise/client/translations.tsx)
- Pricing page, self-hosted: "Community Edition: $0 limited features, no support"; "Business: $4/user/mo billed annually, 10 user min"; "Enterprise: $5/user/mo billed annually, 100 user min". Not in Community: AI question answering, guest users, additional security controls, SAML 2.0, data attributes, Confluence importer, security audit log, Glean integration; Enterprise-only: remove Outline branding, support contract. In Community: realtime editing, comments + mentions, SSO authentication, 20+ integrations, templates, groups + permissions, API + webhooks — [getoutline.com/pricing](https://www.getoutline.com/pricing) (feature matrix extracted by an automated page reader; cloud prices it returned — Standard $3/user/mo, Business $4/user/mo — should be re-checked by hand)
- A separate Docker image `outlinewiki/outline-enterprise` exists for the paid edition — [Docker Hub](https://hub.docker.com/r/outlinewiki/outline-enterprise) (seen in search results, page not opened)

**Architecture**
- Frontend: React 19, MobX, styled-components, Vite. Backend: Koa, Sequelize ORM, Postgres (`pg`), Redis (`ioredis`) with Bull queues; authorization via cancan policies — [docs/ARCHITECTURE.md](https://github.com/outline/outline/blob/main/docs/ARCHITECTURE.md), [package.json](https://github.com/outline/outline/blob/main/package.json)
- Editor: built directly on ProseMirror (`shared/editor`, "The text editor, based on Prosemirror"), not Tiptap — [docs/ARCHITECTURE.md](https://github.com/outline/outline/blob/main/docs/ARCHITECTURE.md)
- Realtime: `yjs` ^13.6, `y-prosemirror`, `@hocuspocus/server` / `provider` / `extension-redis` pinned at 1.1.3 — [package.json](https://github.com/outline/outline/blob/main/package.json)
- Storage: `FILE_STORAGE` = "s3" or "local"; search is Postgres full-text (`plugins/search-postgres`, `pg-tsquery`) — [.env.sample](https://github.com/outline/outline/blob/main/.env.sample), [plugins](https://github.com/outline/outline/tree/main/plugins)
- Top-level layout: `app/` (frontend), `server/`, `shared/`, `plugins/`, `docs/`, `public/`, `patches/`; plugins present: azure, diagrams, discord, email, enterprise, figma, gitea, github, gitlab, google, googleanalytics, granola, iframely, linear, matomo, notion, oidc, passkeys, search-postgres, slab, slack, storage, umami, upsell, webhooks, zapier — [repo root](https://github.com/outline/outline), [plugins](https://github.com/outline/outline/tree/main/plugins)

**Data model / databases**
- Server models are: AccessRequest, ApiKey, Attachment, AuthenticationProvider, Collection, Comment, Document, DocumentInsight, Emoji, Event, ExternalGroup, FileOperation, Group, Import, Integration, Notification, Pin, Reaction, Relationship, Revision, SearchQuery, Share, Star, Subscription, Team, Template, User, UserPasskey, View, WebhookSubscription (etc.). There is no database / table / row / field model — [server/models](https://github.com/outline/outline/tree/main/server/models)
- The only structured-data feature, "data attributes" (custom typed properties on documents), is paid-only — [plugins/upsell/client/DataAttributes.tsx](https://github.com/outline/outline/blob/main/plugins/upsell/client/DataAttributes.tsx)

**Self-hosting**
- The repo's `docker-compose.yml` only defines `redis` and `postgres` (development helpers); production uses the `outlinewiki/outline` image plus your own Postgres, Redis and storage — [docker-compose.yml](https://github.com/outline/outline/blob/main/docker-compose.yml), [README](https://github.com/outline/outline/blob/main/README.md)
- `.env.sample`: "Third party signin credentials, at least ONE OF these is required for a working installation or you'll have no sign-in options." Providers in the public repo: Slack, Google, Azure, Discord, generic OIDC, plus email and passkeys plugins — [.env.sample](https://github.com/outline/outline/blob/main/.env.sample)
- Hosting docs: "Outline does not support email + password authentication natively." — [Outline hosting docs: Authentication](https://docs.getoutline.com/s/hosting/doc/authentication-7ViKRmRY5o)

**Health**
- 41,493 stars, 3,704 forks, 55 open issues, 265 contributors, created 2016-05-22, last push 2026-12-06, repo size ~354 MB — [repo](https://github.com/outline/outline)
- Releases: v1.13.0 (2026-11-15), v1.12.0 (2026-10-23), v1.11.0 (2026-10-12), v1.10.1 (2026-09-09), v1.10.0 (2026-09-02), v1.9.2 (2026-07-21) — roughly monthly — [releases](https://github.com/outline/outline/releases)

**User complaints**
- In the 2024 Docmost Show HN thread a commenter noted that Outline only offers SSO in the per-user paid version and asked Docmost not to adopt per-user-month pricing for on-prem — [HN comment 40836659](https://news.ycombinator.com/item?id=40836659) (2024-06-30; pricing page today lists "SSO authentication" in Community but SAML as paid)
- Third-party comparisons repeatedly cite the mandatory external identity provider and the non-OSI license as the main self-hosting objections — [Elestio: Docmost vs Outline 2026](https://blog.elest.io/docmost-vs-outline-which-self-hosted-notion-alternative-in-2026/), [Contabo comparison](https://contabo.com/blog/docmost-vs-outline-vs-notion/) (secondary sources, surfaced by search, not opened in full)

### Inferences
- The Change Date (2030-11-15) is exactly four years after the v1.13.0 release date (2026-11-15), so each release appears to get its own rolling four-year conversion date; code older than four years is Apache 2.0, but that code lacks everything shipped since.
- Feature coverage vs Notion, from the model list and plugin list: nested documents in collections, comments, reactions, mentions, revisions (history), templates, public shares, groups, API keys, webhooks, Notion import (via Notion OAuth API), passkeys are present in the public code. No databases, no synced blocks model, no offline mode, no native mobile app are visible in the repo (PWA plugin is in dependencies).
- For someone building a fully open clone, Outline's code cannot be reused in a hosted multi-tenant product until the per-version change date, and the paid plugin is not available at all.

### Gaps
- Could not read the `PlanFeature` enum or confirm whether email magic-link sign-in works without any SSO provider in 1.13.
- No Reddit threads were retrievable through search; complaint evidence is HN plus secondary blogs.
- Whether columns / synced blocks exist in the editor was not checked file-by-file.

---

## 2. Docmost (docmost/docmost)

### Takeaway
Docmost is open-core: an AGPL-3.0 core plus an Enterprise Edition whose client code sits in the public repo under a proprietary license and whose server code is a private git submodule. Its Notion-style databases ("Bases": table, kanban, calendar, timeline, relations, formulas) shipped in 2026 but are paid-only, as are SSO, MFA, page-level permissions, AI, API keys and templates.

### Cited Findings
**License**
- Root `LICENSE` is GNU AGPL v3 — [LICENSE](https://github.com/docmost/docmost/blob/main/LICENSE)
- README: "Docmost core is licensed under the open-source AGPL 3.0 license. Enterprise features are available under an enterprise license (Enterprise Edition). All files in the following directories are licensed under the Docmost Enterprise license defined in `packages/ee/License`: apps/server/src/ee, apps/client/src/ee, packages/ee" — [README](https://github.com/docmost/docmost/blob/main/README.md)
- `apps/client/src/ee/LICENSE` ("The Docmost Enterprise License", Copyright 2023-present Docmost, Inc): the software "may only be used in production, if you ... have a valid Docmost Enterprise Edition subscription for the correct number of user seats"; copying/modifying is allowed "for development and testing purposes"; "it is forbidden to copy, merge, publish, distribute, sublicense, and/or sell the Software." — [apps/client/src/ee/LICENSE](https://github.com/docmost/docmost/blob/main/apps/client/src/ee/LICENSE)
- `apps/server/src/ee` is a git submodule (tree mode 160000) pointing at `https://github.com/docmost/ee`, and that URL returns HTTP 404 to anonymous users, i.e. the server-side enterprise code is not public — [.gitmodules](https://github.com/docmost/docmost/blob/main/.gitmodules), [docmost/ee](https://github.com/docmost/ee)
- The path named in the README, `packages/ee/License`, returned 404 on the main branch (2026-12-06) — [packages/ee/License](https://github.com/docmost/docmost/blob/main/packages/ee/License)

**What is gated**
- README "Paid editions" list: Bases (table, kanban, calendar and timeline views); integrations (GitHub, GitLab, Jira, Azure DevOps, Linear, Figma, Microsoft 365); SSO (SAML 2.0 and OIDC); LDAP; SCIM; MFA (TOTP); AI (chat, writing assistant, AI answers, MCP); REST API; full-text search in PDF/DOCX attachments; Confluence, DOCX and PDF import; templates; page-level permissions; page verification and approval; public sharing and export controls — [README](https://github.com/docmost/docmost/blob/main/README.md)
- The client feature-flag file enumerates 33 entitlements, including `sso:custom`, `sso:google`, `mfa`, `api:keys`, `page:permissions`, `ai`, `mcp`, `scim`, `audit:logs`, `retention`, `templates`, `comment:viewer`, `spaces:personal`, `export:docx`, `bases`, `bases:timeline`, `integrations`, `oauth`, `siem`, `announcements`, `access:overview` — [apps/client/src/ee/features.ts](https://github.com/docmost/docmost/blob/main/apps/client/src/ee/features.ts)
- Bases docs: "Bases is a commercial feature available on all self-hosted paid plans. An active Business or Enterprise license is required." Views: table, kanban, calendar, timeline; property types named: text, long text, number, date, select, status, multi-select, person, file, relation, formula; per-view filters/sorts/grouping; inline via `/base`; public sharing of bases "not yet supported"; recommended under 5,000 rows — [Docmost docs: Bases](https://docmost.com/docs/user-guide/bases)
- Pricing: Community free; Business "$6/seat/month, billed annually", minimum 10 seats (Bases, SSO SAML/OIDC/LDAP, MFA, page-level permissions, AI & MCP, API keys); Enterprise custom (adds audit logs, SCIM) — [docmost.com/pricing](https://docmost.com/pricing)
- Editions docs: "License keys are validated offline and do not require an internet connection"; on expiry paid features go read-only after a 30-day grace period and the workspace reverts to open source — [Docmost docs: License & Editions](https://docmost.com/docs/editions)

**What is free (AGPL core), per README**
- Real-time collaboration, spaces, permissions and groups, nested pages with drag-and-drop, tables, diagrams (Draw.io, Excalidraw, Mermaid), KaTeX, callouts/toggles, synced blocks, page labels, comments with resolvable threads, page history, public sharing, search, attachments, embeds, import/export (Markdown, HTML, ZIP and Notion import), mentions, 12+ languages — [README](https://github.com/docmost/docmost/blob/main/README.md)

**Architecture**
- pnpm + Nx monorepo: `apps/client` (~2,038 files), `apps/server` (~898 files), `packages/editor-ext` (Tiptap extensions), `packages/base-formula` (formula engine), `packages/ee` — [repo tree](https://github.com/docmost/docmost)
- Server: NestJS 11 on Fastify, Kysely on Postgres, Redis (ioredis) + BullMQ, socket.io, pgvector, Vercel AI SDK, Typesense client, S3 SDK — [apps/server/package.json](https://github.com/docmost/docmost/blob/main/apps/server/package.json)
- Editor/collab: Tiptap 3.35, Hocuspocus 4.9 (server, provider, transformer), Yjs 13.6, `y-indexeddb` — [package.json](https://github.com/docmost/docmost/blob/main/package.json)
- Client: React, Mantine 9, Jotai, CASL — [apps/client/package.json](https://github.com/docmost/docmost/blob/main/apps/client/package.json)
- `docker-compose.yml`: three services — `docmost/docmost:latest`, `postgres:18`, `redis:8`; local volume for storage — [docker-compose.yml](https://github.com/docmost/docmost/blob/main/docker-compose.yml)
- Public (AGPL-tree) migrations include `20260529T125146-bases.ts`, `20261118T230128-base-forms-calendar.ts`, `20261126T135045-base-row-links.ts`, `20260224T233803-page-permissions.ts` — the schema for paid features lives in the open tree while the service code is in the private submodule — [apps/server/src/database/migrations](https://github.com/docmost/docmost/tree/main/apps/server/src/database/migrations)

**Health**
- 22,555 stars, 1,728 forks, 229 open issues, 55 contributors, created 2023-08-03, last push 2026-12-04, version 0.98.1 — [repo](https://github.com/docmost/docmost)
- Releases: v0.98.1 (2026-12-02), v0.98.0 (2026-11-20), v0.97.0 (2026-10-25), v0.96.0 (2026-09-08), v0.95.0 (2026-07-03) — [releases](https://github.com/docmost/docmost/releases)

**User complaints**
- "Is it really FOSS?" rates Docmost "Issues exist" (reviewed 2026-08-02): custom non-FOSS EE license, root LICENSE shows only AGPLv3, AGPL code appears to depend on EE code, and "open source" marketing lists non-FOSS features without qualification — [isitreallyfoss.com/projects/docmost](https://isitreallyfoss.com/projects/docmost/)
- GitHub discussion #1206 "License Setup Considerations" (opened 2025-05-23 by the BookStack maintainer) raised the same points; a follow-up on 2026-08-02 says none were addressed; no maintainer reply is visible — [discussion #1206](https://github.com/docmost/docmost/discussions/1206)
- Original Show HN (2024-06-29) reached 551 points / 217 comments — [HN 40832146](https://news.ycombinator.com/item?id=40832146)

### Inferences
- Docmost is the clearest example of the gap the requester wants to fill: the Notion-defining feature (databases) and the team-defining features (page-level permissions, SSO, API, templates) are exactly the ones behind the license key.
- Because the server EE code is a private submodule, a community fork cannot simply "unlock" Bases; it would have to re-implement the server side. The client EE code is readable but its license forbids redistribution and production use without a subscription.
- `packages/base-formula` has no license field of its own (`"private": true`) and is not in the README's list of EE directories, so it appears to fall under the root AGPL — unverified, and the README's reference to a non-existent `packages/ee/License` shows the licensing boundaries are loosely documented.
- No native mobile/desktop apps or offline mode are advertised in the README.

### Gaps
- Could not confirm whether rollups, checkbox, URL, gallery or form views exist in Bases (a migration is named "base-forms-calendar", suggesting forms).
- No direct Reddit threads retrieved about the Bases paywall.

---

## 3. Anytype (anyproto/anytype-ts, anytype-heart, any-sync)

### Takeaway
Anytype has real databases (typed properties, relations between objects, grid/kanban/calendar/gallery/list/graph views) and is local-first, E2E-encrypted and offline-capable, but its clients and core engine are source-available, not open source: the Any Source Available License 1.0 permits only non-commercial use, or commercial use on networks approved by Any Association. Only the sync protocol is MIT.

### Cited Findings
**License**
- `anytype-ts/LICENSE.md` — "Any Source Available License 1.0": Any Association grants "a license to use, modify, and redistribute the Software, but only (a) for Non-Commercial Use, or (b) for Commercial Use in Allowed Networks." "Non-Commercial Use" means "personal, academic, scientific, or research and development use, or evaluating the Software, but does not include uses where the Software facilitates any transaction of economic value other than on Allowed Networks." "Allowed Networks" are those "expressly authorized by Any Association"; the Association "may add networks to this list, and, upon reasonable notice, remove networks from it." — [anytype-ts LICENSE.md](https://github.com/anyproto/anytype-ts/blob/develop/LICENSE.md)
- `anytype-heart/LICENSE.md` is byte-identical to the client license — [anytype-heart LICENSE.md](https://github.com/anyproto/anytype-heart/blob/develop/LICENSE.md)
- `any-sync/LICENSE.md` is MIT ("Copyright (c) 2023 Any Association") — [any-sync LICENSE.md](https://github.com/anyproto/any-sync/blob/main/LICENSE.md)
- The client README itself says "Open code under the Any Source Available License 1.0" — [anytype-ts README](https://github.com/anyproto/anytype-ts/blob/develop/README.md)

**Architecture**
- Desktop client: Electron + TypeScript, built with Bun and Vite; talks over gRPC/protobuf to a prebuilt Go "middleware" (`anytype-heart`, "Shared library for Anytype clients"); a browser dev mode exists (`bun run start:web`) — [anytype-ts README](https://github.com/anyproto/anytype-ts/blob/develop/README.md), [anytype-heart](https://github.com/anyproto/anytype-heart)
- any-sync: "an open-source protocol ... enabling high-speed, peer-to-peer synchronization of encrypted communication channels (spaces)"; data is "stored as encrypted Directed Acyclic Graphs (DAGs)"; uses a "CRDT-based ... mechanism cryptographically signing every change"; files stored externally "e.g., via IPFS"; node types: sync node, file node, consensus node, coordinator — [any-sync README](https://github.com/anyproto/any-sync/blob/main/README.md)
- It is a custom CRDT/DAG stack, not Yjs; local store is `any-store` — [any-sync README](https://github.com/anyproto/any-sync/blob/main/README.md)

**Databases and features**
- Properties formats: text, number, date, select, multi-select, email/phone/URL, checkbox, file & media, plus object links that connect Objects (e.g. "Assigned To → Alex (a Person Object)") — [Anytype docs: Properties](https://doc.anytype.io/anytype/organize/properties.md)
- Views apply to Types, Queries and Collections; layouts: List, Grid, Calendar, Kanban, Gallery, Graph; filters (AND; OR/grouping via Advanced Filters) and multi-sorts; "Not all views are available on mobile." — [Anytype docs: Views](https://doc.anytype.io/anytype/organize/views.md)
- "Formulas" in Anytype are column aggregations (count, sum, average, min, max) "at the bottom of each column in Grid view", not per-row computed fields — [Anytype docs: Formulas](https://doc.anytype.io/anytype/features/formulas.md)
- Collaboration: shared spaces are encrypted on device; "Real-Time Sync: Changes appear instantly when members are online, or on the same local network"; "Offline-First" — [Anytype docs: Collaboration](https://doc.anytype.io/anytype/collaborate/collaboration.md)
- Web publishing turns an Object into a static page on a personal `any.org` subdomain — [Anytype docs: Publish](https://doc.anytype.io/anytype/collaborate/publish.md)
- Local API (since release 0.46.x) runs on localhost inside the desktop app, with OpenAPI spec, API keys, and community MCP server / Python / Go clients — [Anytype docs: Local API](https://doc.anytype.io/anytype/features/integrations/local-api.md)
- Docs index lists chats, discussions, templates, inline views, Notion / Obsidian / Evernote migration guides — [Anytype docs index](https://doc.anytype.io/anytype/llms.txt)

**Paid / gated**
- "Anytype offers a Free tier plus several paid plans. Paid plans: extend storage limits; unlock unlimited shared Channels; include a custom ANY ID ... used for web publishing URLs." If storage limits are exceeded, spaces "stop syncing ... through the backup node and use local sync/storage only." — [Anytype docs: Memberships](https://doc.anytype.io/anytype/resources/memberships.md)
- "Self-hosters can manage the limits of Viewers/Editors they invite to their Channels themselves." — [Anytype docs: Memberships](https://doc.anytype.io/anytype/resources/memberships.md)
- Anytype for Business is "a separate Anytype app for teams" (work-account sign-in via Google/OIDC/email code, admin console). "€20 per editor per month, or 20% less with annual billing." In the Anytype-hosted variant "we run the auth node, so we're technically able to access your content"; "Self-hosted (coming soon)". — [Anytype docs: Anytype for Business](https://doc.anytype.io/anytype/anytype-for-business/business.md)

**Self-hosting**
- Only the sync network is self-hosted; clients are pointed at it by uploading a `client.yml` network config, and "all your devices should be manually switched to the same self-hosted network"; a dedicated identity per network is recommended — [Anytype docs: Self-host](https://doc.anytype.io/anytype/data/sync-and-backup/self-host.md)
- `any-sync-dockercompose` is "designed for personal use, review, or testing purposes"; services: coordinator, three sync nodes, filenode, consensus node, netcheck, MongoDB, Redis, Garage (S3; replaced MinIO, with a mandatory one-off migration); ~1 GB RAM; Puppet/Ansible modules recommended for production — [any-sync-dockercompose README](https://github.com/anyproto/any-sync-dockercompose/blob/main/README.md)

**Health**
- anytype-ts: 9,187 stars, 615 forks, 241 open issues, 91 contributors, last push 2026-12-06; releases v0.57.7 (2026-11-03), v0.57.4 (2026-10-03), alphas every few days — [anytype-ts](https://github.com/anyproto/anytype-ts)
- any-sync: 1,778 stars, last push 2026-12-02; anytype-heart: 431 stars, last push 2026-12-05 — [any-sync](https://github.com/anyproto/any-sync), [anytype-heart](https://github.com/anyproto/anytype-heart)

**User complaints**
- HN (Dec 2023): a commenter listed "It's a source-available license" as the first thing that bothered them; another objected to the open-source-community framing combined with a CLA — [HN 38796507](https://news.ycombinator.com/item?id=38796507), [HN 38800916](https://news.ycombinator.com/item?id=38800916) (2023; older source)
- HN launch thread (July 2023, 414 points) had an extended argument that the license is source-available rather than open source — [HN 36799548](https://news.ycombinator.com/item?id=36799548) (2023; older source)

### Inferences
- A company cannot legally run Anytype clients for commercial purposes on its own self-hosted network unless Any Association lists that network as "Allowed" — the license makes commercial self-hosting permissioned, which is the opposite of "anyone can self-host for free with every feature".
- Anytype's object/type model is closer to Notion databases than any other project in this set, but lacks rollups and per-row formulas, has no server-rendered web app for end users, and self-hosting means running ~9 containers of sync infrastructure rather than "an app".
- There is no server-side permission model comparable to Notion page-level sharing; access is per space/channel with Reader/Writer/Admin roles.

### Gaps
- anytype.io/pricing is JavaScript-rendered and could not be read; aggregator figures conflict (free tier variously described as 100 MB–1 GB), so no tier prices are reported here.
- The list of "Allowed Networks" at networks.any.coop was not opened.
- Timeline view, rollups and synced blocks: no evidence found either way beyond the six layouts listed.

---

## 4. SiYuan (siyuan-note/siyuan)

### Takeaway
SiYuan is genuinely AGPL-3.0 for client and kernel, with databases (table, card/gallery, kanban views; relation and rollup fields) included for free; what is paid is sync (third-party S3/WebDAV sync is a one-time purchase; official cloud is a subscription). It is a single-user, local-first PKM rather than a multi-user collaborative workspace, and its Docker mode is browser-only with reduced features.

### Cited Findings
- `LICENSE` is GNU AGPL v3; README FAQ: "SiYuan is completely open source" (UI and kernel, Android, iOS, HarmonyOS, Chrome extension repos) — [LICENSE](https://github.com/siyuan-note/siyuan/blob/master/LICENSE), [README](https://github.com/siyuan-note/siyuan/blob/master/README.md)
- README: "Most features are free, even for commercial use." "Some features are only available to paid members." — [README](https://github.com/siyuan-note/siyuan/blob/master/README.md)
- Pricing page: Free $0 (local storage); "PRO Features" $64 one-time (third-party S3 and WebDAV data sync and backup, no storage included); "Subscription" $148 with 8 GB official cloud storage, official sync/backup, cloud assets hosting, cloud inbox — [b3log.org/siyuan/en/pricing.html](https://b3log.org/siyuan/en/pricing.html) (page labels are inconsistent about whether the subscription is annual or lifetime)
- README FAQ: "Data synchronization through third-party synchronization disks is not supported, otherwise data may be corrupted. Although it does not support third-party sync disks, it supports connecting with third-party cloud storage (Members' privileges)." — [README](https://github.com/siyuan-note/siyuan/blob/master/README.md)
- Stack: `kernel/` in Go (gin, gorilla/websocket, melody, go-sqlite3), own Markdown/editor engine Lute (`88250/lute`), `dejavu` data-repo library for snapshots/sync, `riff` for spaced repetition; `app/` in TypeScript on Electron 44 with webpack; app version 3.8.12 — [kernel/go.mod](https://github.com/siyuan-note/siyuan/blob/master/kernel/go.mod), [app/package.json](https://github.com/siyuan-note/siyuan/blob/master/app/package.json)
- Data lives in a workspace folder (assets, emojis, snippets, storage, templates, notebooks) with a SQLite index ("A copy of the live SQLite index alone is insufficient" for backup) — [README](https://github.com/siyuan-note/siyuan/blob/master/README.md)
- README feature list: block-level references, SQL query embeds, block-style Markdown WYSIWYG, "Database – Table view", flashcards, AI via OpenAI API, OCR, templates, Android/iOS/HarmonyOS apps, Docker deployment, HTTP API, community marketplace; a CLI includes a `database` command for "attribute view management" — [README](https://github.com/siyuan-note/siyuan/blob/master/README.md)
- 2026 release notes mention database card and kanban views (card width, cover position, drag-reordering kanban columns), gallery view, relation and rollup fields with filtering, and template fields — [v3.8.0-beta.1 notes](https://newreleases.io/project/github/siyuan-note/siyuan/release/v3.8.0-beta.1), [v3.7.4-alpha.5 notes](https://newreleases.io/project/github/siyuan-note/siyuan/release/v3.7.4-alpha.5) (mirror of GitHub release notes, via search)
- Docker hosting is a single container (`b3log/siyuan`, `serve` subcommand since v3.7.0); limitations: "Does not support desktop and mobile application connections, only supports use on browsers"; "Export to PDF, HTML and Word formats is not supported"; "Import Markdown file is not supported"; OIDC can replace the access-code lock — [README](https://github.com/siyuan-note/siyuan/blob/master/README.md)
- 47,565 stars, 3,152 forks, 14 open issues, 140 contributors, last push 2026-12-06; pre-releases v3.9.0-beta.5 to beta.10 published 2026-12-04 to 12-06 — [repo](https://github.com/siyuan-note/siyuan), [releases](https://github.com/siyuan-note/siyuan/releases)
- HN thread (Dec 2024, 308 points / 156 comments) — [HN 42512713](https://news.ycombinator.com/item?id=42512713) (2024; older source)

### Inferences
- SiYuan's paywall is on a convenience layer (sync), not on source code, so a fork could legally re-enable or replace it; this makes it "truly OSS with a paid service", unlike Outline/Docmost/Anytype.
- It does not compete with Notion on team use: no multi-user accounts, page permissions, comments or real-time co-editing are advertised in the README; the Docker mode is one shared workspace behind an access code or OIDC.
- Very low open-issue count (14) with daily betas suggests aggressive issue triage by a small core team (140 contributors overall).

### Gaps
- Absence of real-time multi-user collaboration is inferred from the README feature list, not confirmed from a statement by the maintainers.
- Did not verify the on-disk `.sy` JSON format or the Protyle editor name from files read in this session.
- No specific r/selfhosted complaints retrieved; the common objection (paying for self-hosted S3/WebDAV sync) is inferred from the pricing structure.

---

## 5. Logseq (logseq/logseq, incl. DB version)

### Takeaway
Logseq is AGPL-3.0 and in 2026 shipped its long-awaited DB version as "Logseq 2.0 Beta" (typed properties, tags as classes, table views, SQLite storage), but it remains an outliner PKM in beta with sync/RTC in alpha and sync positioned as a paid service; it is not a team wiki with permissions.

### Cited Findings
- `LICENSE.md` is GNU AGPL v3 — [LICENSE.md](https://github.com/logseq/logseq/blob/master/LICENSE.md)
- README: "The DB version is in beta status while the new mobile app and RTC is in alpha. This means that data loss is possible"; DB version has "its own new mobile app (on iOS, with Android coming soon)"; web version at app.logseq.com — [README](https://github.com/logseq/logseq/blob/master/README.md)
- Releases: 2.0.1 (2026-07-13, "Logseq 2.0 Beta (DB version) is here!"), 2.0.2 (2026-10-07), 2.0.3 (2026-12-03), 2.0.4 (2026-12-04); last file-based-line release 0.10.15 (2025-12-01) — [releases](https://github.com/logseq/logseq/releases), [2.0.1 release](https://github.com/logseq/logseq/releases/tag/2.0.1)
- DB-version docs (dated April 28, 2026) cover: nodes (pages and blocks unified), typed properties, tags, tasks, journals, queries, cards, assets, templates, bulk actions, views → tables, library, MCP server, sync, publish, plugins, DB graph importer, automated backup, iOS/Android apps, CLI — [logseq/docs db-version.md](https://github.com/logseq/docs/blob/master/db-version.md)
- Stack: ClojureScript, DataScript (in-memory Datalog DB), Rum/React, shadow-cljs, Electron (`src/electron`), Capacitor config and `ios/` / `android/` directories — [CODEBASE_OVERVIEW.md](https://github.com/logseq/logseq/blob/master/CODEBASE_OVERVIEW.md), [repo root](https://github.com/logseq/logseq)
- Sync: forum posts say Logseq Sync will be part of a subscription with no fixed price yet, and that 2026 changelogs added support for custom sync server URLs for self-hosted sync infrastructure — [Logseq forum: Will logseq sync be open source?](https://discuss.logseq.com/t/will-logseq-sync-be-open-source/31903), [Logseq DB changelog](https://discuss.logseq.com/t/logseq-db-changelog/30013/36) (from search summaries; pages not opened)
- 45,809 stars, 2,897 forks, 947 open issues, 374 contributors, last push 2026-12-06 — [repo](https://github.com/logseq/logseq)
- HN thread on 2.0 Beta (2026-07-13, 101 points / 85 comments): main objections were abandoning plain Markdown/Org files for a database, years of perceived stagnation, sync left in beta for a long time, and the split into two versions; one commenter called it "probably too little, too late"; praise for the outliner model, speed of the DB version, and the CLI — [HN 48896229](https://news.ycombinator.com/item?id=48896229), [HN comment 48896645](https://news.ycombinator.com/item?id=48896645)

### Inferences
- Logseq DB gives "databases" in the Tana sense (tagged nodes with typed properties shown in table views), not Notion's multi-view databases with board/calendar/timeline, relations and rollups as first-class UI; only table views are listed in the docs' Views section.
- The codebase (ClojureScript + DataScript) is a hard base for outside contributors compared with the TypeScript projects in this set.
- Self-hostable sync is moving in the right direction (custom server URL) but whether the server itself is open source is unresolved from sources read here.

### Gaps
- Could not confirm from a primary source whether the Logseq sync/RTC server code is open source or what the final price is.
- The "Logseq is splitting into two versions" post was not opened.

---

## 6. Colanode (colanode/colanode)

### Takeaway
Colanode is the cleanest license in the set (Apache-2.0, no enterprise folder) and ships real databases with relations and rollups (table, board, calendar views) on a local-first SQLite + Yjs design, but the repository has been silent since 2026-04-03 and an unanswered "State of the project?" issue suggests it is stalled.

### Cited Findings
- `LICENSE` is Apache License 2.0; README: "Colanode is released under the Apache 2.0 License." No `ee`, enterprise or billing paths exist in the tree — [LICENSE](https://github.com/colanode/colanode/blob/main/LICENSE), [README](https://github.com/colanode/colanode/blob/main/README.md)
- Features per README: real-time chat, rich-text pages, "Customizable Databases ... custom fields and dynamic views (table, kanban, calendar)", file management — [README](https://github.com/colanode/colanode/blob/main/README.md)
- Local-first: "All changes you make are saved to a local SQLite database first and then synced to the server"; CRDTs "powered by Yjs" for pages and database records; "Messages and file operations don't support concurrent edits" — [README](https://github.com/colanode/colanode/blob/main/README.md)
- Monorepo (npm workspaces + Turbo): `apps/desktop`, `apps/mobile`, `apps/server`, `apps/web`; `packages/client`, `packages/core`, `packages/crdt`, `packages/ui`; `hosting/docker`, `hosting/kubernetes` (Helm chart); 1,462 tree entries — [repo](https://github.com/colanode/colanode)
- Server: Fastify 5, Kysely + `pg`, Redis client, BullMQ, tus S3 store; UI: Tiptap 3.22, TanStack DB/Router/Query/Virtual; CRDT package: yjs; mobile: Expo 54 / React Native 0.83 with `expo-sqlite` and `react-native-webview` — [apps/server/package.json](https://github.com/colanode/colanode/blob/main/apps/server/package.json), [packages/ui/package.json](https://github.com/colanode/colanode/blob/main/packages/ui/package.json), [apps/mobile/package.json](https://github.com/colanode/colanode/blob/main/apps/mobile/package.json)
- Database field types in the schema (17): boolean, collaborator, created_at, created_by, date, email, file, multi_select, number, phone, relation, rollup, select, text, url, updated_at, updated_by. There is no formula type — [packages/core/src/registry/nodes/field.ts](https://github.com/colanode/colanode/blob/main/packages/core/src/registry/nodes/field.ts)
- View schema: `layout: z.enum(['table', 'board', 'calendar'])`, with filters (including filter groups), sorts and `groupBy` — [packages/core/src/registry/nodes/database-view.ts](https://github.com/colanode/colanode/blob/main/packages/core/src/registry/nodes/database-view.ts)
- Node types: space, page, database, database-view, record, field, folder, file, channel, chat, message — [packages/core/src/registry/nodes](https://github.com/colanode/colanode/tree/main/packages/core/src/registry/nodes)
- Self-hosting needs Postgres with pgvector, Redis/Valkey, a storage backend (filesystem default; S3, GCS, Azure Blob optional) and the server image; compose file has `postgres` (pgvector pg17), `valkey` 8.1, optional `minio` profile, `server`, `web`; only `POSTGRES_URL` and `REDIS_URL` are required — [README](https://github.com/colanode/colanode/blob/main/README.md), [hosting/docker/docker-compose.yaml](https://github.com/colanode/colanode/blob/main/hosting/docker/docker-compose.yaml)
- README: cloud servers "currently available in beta and free to use; pricing details will be announced soon"; web app "in early preview" — [README](https://github.com/colanode/colanode/blob/main/README.md)
- Health: 5,245 stars, 333 forks, 48 open issues (API) / 41 open (issues page), 6 contributors, created 2024-07-29; last commit and last release (v0.4.7) both 2026-04-03; previous releases v0.4.6 (2026-02-09), v0.4.5 (2026-02-02) — [repo](https://github.com/colanode/colanode), [commits](https://github.com/colanode/colanode/commits/main), [releases](https://github.com/colanode/colanode/releases)
- Issue #381 "State of the project?" (2026-09-17) asks whether the project is still developed; replies through 2026-11-26 are from non-maintainers pointing to forks (e.g. `hogawish/tsuzunowa`); no maintainer response is visible — [issue #381](https://github.com/colanode/colanode/issues/381)
- Other open issues: undo can produce an empty document / data loss (#379), public access with restricted permissions (#256), export/import of databases (#255), DateTime field (#301), toggle list (#306), kanban column reordering (#304), groundwork for future E2EE (#303), unpatched Node CVE in Docker image (#382) — [issues](https://github.com/colanode/colanode/issues)
- Show HN (2025-04-24): 147 points / 49 comments; the maintainer said the hosted offering was still being worked on — [HN 43780176](https://news.ycombinator.com/item?id=43780176), [HN comment 43783498](https://news.ycombinator.com/item?id=43783498)

### Inferences
- Architecturally Colanode is the closest existing permissive-licensed starting point for a fully open Notion clone (Tiptap + Yjs + Postgres + local SQLite, databases with relation/rollup), and Apache-2.0 allows forking without copyleft obligations.
- It is effectively a two-person-scale project (6 contributors) with eight months of inactivity; anyone building on it should assume they are adopting the code, not a community.
- Missing versus Notion, judging by schema and open issues: formulas, timeline/gallery views, public sharing, database import/export, E2EE, toggle blocks; no Notion importer or public API docs were seen in the tree.

### Gaps
- No statement from the maintainers about the project's status was found.
- Did not verify comments, page history, or granular page-level permissions in the code.
- Desktop framework (Electron assumed from `apps/desktop`) was not confirmed from its package.json.

---

## 7. Huly (hcengineering/platform)

### Takeaway
Huly is EPL-2.0 and fully open, but as of late 2026 its README states the repository is frozen and the hosted service has shut down; it was also always a project-management/chat suite with documents rather than a Notion-style database tool, and its self-hosted stack is heavy.

### Cited Findings
- GitHub reports license EPL-2.0 — [repo](https://github.com/hcengineering/platform)
- README (fetched 2026-12-06): "This repository is frozen and is no longer actively maintained." and "Hosted Huly has shut down. The hosted platform is no longer available. You can continue using Huly with a self-hosted setup or another hosted option." — [README](https://github.com/hcengineering/platform/blob/develop/README.md)
- Latest commit on `develop` is "Update README.md (#11165)" on 2026-11-09; bug-fix commits continued up to 2026-11-06; last production release v0.7.426 on 2026-07-05 — [commits](https://github.com/hcengineering/platform/commits/develop), [releases](https://github.com/hcengineering/platform/releases)
- README describes the platform as "a robust framework designed to accelerate the development of business applications, such as CRM systems", including Chat, Project Management, CRM, HRM and ATS — [README](https://github.com/hcengineering/platform/blob/develop/README.md)
- Repo is a Rush monorepo (`rush.json`) with `desktop/`, `models/`, `plugins/`, `server/`, `server-plugins/`, `services/`, `pods/`, `qms-*` — [repo root](https://github.com/hcengineering/platform)
- Self-hosting (`huly-selfhost`): "Huly is resource-heavy"; minimum 2 vCPUs and 8 GB RAM, recommended 4 vCPUs and 16 GB; compose images include CockroachDB, Redpanda, Elasticsearch 7.14.2, nginx, an S3 store (`pgsty/silo`), and Huly services account, collaborator, front, fulltext, hulykvs, rekoni, stats, transactor, workspace — [huly-selfhost README](https://github.com/hcengineering/huly-selfhost/blob/main/README.md), [compose.yml](https://github.com/hcengineering/huly-selfhost/blob/main/compose.yml)
- 28,270 stars, 2,206 forks, 666 open issues, 131 contributors — [repo](https://github.com/hcengineering/platform)
- HN (Oct 2024, 466 points): commenters objected to the Docker-only, multi-database self-hosting footprint — [HN 41833902](https://news.ycombinator.com/item?id=41833902), [HN comment 41840112](https://news.ycombinator.com/item?id=41840112) (2024; older source)

### Inferences
- The freeze notice was most likely added in the 2026-11-09 README commit (the last commit on the branch).
- Huly is a cautionary data point: a fully open (EPL) all-in-one workspace with 28k stars still lost its hosted funding; open licensing alone did not make it sustainable.
- Not a candidate base for a Notion clone: different product shape (issues, chat, HR), heavy infrastructure, and now unmaintained upstream.

### Gaps
- The reason for the shutdown and the exact shutdown date were not confirmed from a primary source (a search summary of an earlier README version attributed it to hosting no longer being funded and an aggregator cited a July 20 deadline).
- Did not verify whether Huly documents support any database-like views.

---

## 8. La Suite Docs (suitenumerique/docs)

### Takeaway
Docs is a government-backed (France, DINUM), MIT-licensed collaborative document editor with no paid tier and no enterprise folder — the most "truly open" docs tool here — but it is documents and sub-documents only (no databases), needs an external OIDC provider and S3, and is officially supported in production only on Kubernetes.

### Cited Findings
- `LICENSE` is MIT, "Copyright (c) 2023 Direction Interministérielle du Numérique - Gouvernement Français" — [LICENSE](https://github.com/suitenumerique/docs/blob/main/LICENSE)
- License caveat in README: "Some advanced features (for example: Export as PDF) rely on XL packages from Blocknote. These packages are licensed under GPL and are not MIT-compatible"; building with `PUBLISH_AS_MIT=true` produces an image "without non-MIT features" — [README](https://github.com/suitenumerique/docs/blob/main/README.md)
- The frontend depends on `@blocknote/xl-ai`, `xl-docx-exporter`, `xl-odt-exporter`, `xl-pdf-exporter`, `xl-multi-column` (v0.57.0) — [src/frontend/apps/impress/package.json](https://github.com/suitenumerique/docs/blob/main/src/frontend/apps/impress/package.json)
- Positioning: "an open-source alternative to tools like Notion or Google Docs"; features listed: rich-text & Markdown, slash commands & block system, offline editing, optional AI helpers, live cursors & presence, comments & sharing, granular access control, subpages & hierarchy, search, presentation mode, import `.docx`/`.md`, export `.docx`/`.odt`/`.pdf`, resource-server and server-to-server APIs. No database/table-view feature is listed — [README](https://github.com/suitenumerique/docs/blob/main/README.md)
- Architecture: Django + DRF backend ("Django owns who may do what, and the collaboration server owns what a document says"), Celery worker, PostgreSQL, Redis, S3; frontend is Next.js exported to static files served by Nginx with BlockNote; collaboration server "yhub" (`@y/hub`, Node) holds live Yjs state with its own PostgreSQL and Valkey; `y-provider` (Express + BlockNote server-util) and Docspec are stateless converters; services authenticate with short-lived RS256 JWTs — [documentation/architecture.md](https://github.com/suitenumerique/docs/blob/main/documentation/architecture.md)
- Versions: Next 16.4, BlockNote 0.57, yjs, y-indexeddb, `idb`; backend Django < 6, `pycrdt`, `mozilla-django-oidc`, `openai`, `pydantic-ai-slim` — [frontend package.json](https://github.com/suitenumerique/docs/blob/main/src/frontend/apps/impress/package.json), [src/backend/pyproject.toml](https://github.com/suitenumerique/docs/blob/main/src/backend/pyproject.toml)
- Self-hosting: "We (Docs maintainers) are only using the Kubernetes deployment method in production"; Docker Compose "configuration is experimental"; other community methods: Coop-Cloud, Nix, Podman, YunoHost; Clever Cloud marketplace — [documentation/installation/README.md](https://github.com/suitenumerique/docs/blob/main/documentation/installation/README.md)
- Compose requirements: domain + DNS, an OpenID Connect identity provider (Keycloak example), S3-compatible object storage (MinIO example), PostgreSQL with two databases (backend and collaboration server), Redis, plus a separate Valkey/Redis for the collaboration server; four app services (frontend, backend, yhub, y-provider) — [documentation/installation/compose.md](https://github.com/suitenumerique/docs/blob/main/documentation/installation/compose.md)
- "The content of a document is not in the object storage: it is in the collaboration server, in its own PostgreSQL database." The y-provider "served the collaboration in the previous releases, it does not anymore" — [compose.md](https://github.com/suitenumerique/docs/blob/main/documentation/installation/compose.md)
- 17,023 stars, 718 forks, 333 open issues, 115 contributors, created 2024-01-09, last push 2026-12-04; releases v6.1.1 (2026-11-26), v6.1.0 (2026-11-13), v6.0.x (October 2026); v5.0.0 announced May 2026 — [repo](https://github.com/suitenumerique/docs), [releases](https://github.com/suitenumerique/docs/releases), [HN 48072833](https://news.ycombinator.com/item?id=48072833)

### Inferences
- Docs shows that a fully open, no-paywall collaborative editor is sustainable when publicly funded; its scope is deliberately narrow (Google-Docs-like pages with hierarchy), so it does not cover the database half of Notion.
- The editor is BlockNote (itself on Tiptap/ProseMirror); BlockNote's "XL" packages being copyleft/commercial is a licensing trap for any MIT/Apache Notion clone that wants multi-column layout, PDF/DOCX export or AI through BlockNote.
- Minimum realistic self-hosted footprint is about 8–9 containers (frontend, backend, celery, yhub, y-provider, 2× Postgres or one with two DBs, Redis, Valkey, S3, IdP) — the heaviest of the document-only tools.
- No native mobile/desktop apps; "offline editing" is via service worker / IndexedDB in the browser.

### Gaps
- Page history, mentions, templates, public link sharing and Notion import were not individually verified in the code.
- No community complaint threads were retrieved; the mandatory OIDC/S3/Kubernetes setup is the pain point implied by the project's own install docs.

---

## 9. Contrast projects and 2025–2026 newcomers (Trilium, BookStack, Wiki.js, Notara)

### Takeaway
The long-standing FOSS wikis are truly open but have no Notion-style databases (BookStack, Wiki.js) or are single-user (Trilium, which now has table/kanban/calendar "collections"); no well-established 2025–2026 newcomer combining a fully open license, real databases and multi-user collaboration was found — only small projects such as Notara.

### Cited Findings
- Trilium (TriliumNext/Trilium): AGPL-3.0; 39,330 stars, 535 contributors, v0.108.0 on 2026-11-29; README lists "Collections" that show a group of notes as a calendar, table, Kanban board, geo map or presentation, note attributes for querying/scripting, CKEditor 5 editor, self-hosted sync server, OpenID and TOTP login, optional AI assistant and MCP server — [repo](https://github.com/TriliumNext/Trilium), [README](https://github.com/TriliumNext/Trilium/blob/main/README.md)
- BookStack: MIT; GitHub repo description now reads "NOW MANAGED ON CODEBERG" (19,161 stars on the GitHub mirror); README badges point to codeberg.org/bookstack/bookstack — [GitHub mirror](https://github.com/BookStackApp/BookStack), [readme](https://github.com/BookStackApp/BookStack/blob/development/readme.md)
- Wiki.js (requarks/wiki): AGPL-3.0, 29,449 stars, default branch now `scarlett`, last push 2026-12-06 — [repo](https://github.com/requarks/wiki)
- Notara (DnzzL/notara): README badge "AGPL-3.0-or-later"; "a Notion you own: block editor, inline databases, real-time collaboration"; single SQLite file; one-command Docker Compose; CLI, REST API (OpenAPI) and MCP server — [README](https://github.com/DnzzL/notara/blob/main/README.md); a search summary described it as "fair-source", which contradicts the README badge — [repo](https://github.com/DnzzL/notara)
- A search for 2026 "open-source Notion alternative" launches returned mostly roundup articles; none identified a new, widely adopted project — [openalternative.co/tags/notion](https://openalternative.co/tags/notion), [AlternativeTo news, Feb 2026](https://alternativeto.net/news/2026/2/ready-to-make-the-jump-from-notion-check-these-solid-open-source-note-taking-alternatives)

### Inferences
- Trilium's collections are attribute-driven views over notes for one user, not shared multi-user databases with permissions.
- BookStack's move off GitHub means GitHub stars/issues understate its activity.
- The niche "fully open + databases + team collaboration + easy self-host" remains unoccupied by any healthy project in this docs/wiki-centric set (Colanode came closest and has stalled).

### Gaps
- Notara's stars, age and maturity were not fetched (GitHub API rate limit reached); treat it as unvetted.
- BookStack and Wiki.js 3.x feature status were not examined in depth (brief contrast only, as scoped).
- SnapDocs (Product Hunt, Aug 2025) surfaced in search but was not examined.

---

## 10. Recurring user complaints across these projects

### Takeaway
The repeated themes are (1) "open source" marketing over non-OSS or open-core licensing, (2) the most Notion-like features being the paid ones, (3) heavy or awkward self-hosting (mandatory SSO, many services), and (4) stagnation or abandonment risk in small or venture-funded projects.

### Cited Findings
- Licensing honesty: Docmost flagged for non-FOSS EE code and unqualified "open source" claims, with a licensing discussion unanswered from May 2025 to at least August 2026 — [isitreallyfoss](https://isitreallyfoss.com/projects/docmost/), [discussion #1206](https://github.com/docmost/docmost/discussions/1206)
- Anytype criticised on HN for a source-available license presented alongside open-source community language and a CLA — [HN 38796507](https://news.ycombinator.com/item?id=38796507), [HN 38800916](https://news.ycombinator.com/item?id=38800916) (2023)
- Per-seat pricing for self-hosted software: an HN commenter asked Docmost not to use a per-user-month model on-prem and cited Outline's paid SSO — [HN 40836659](https://news.ycombinator.com/item?id=40836659) (2024); Docmost later priced Business at $6/seat/month with a 10-seat minimum — [docmost.com/pricing](https://docmost.com/pricing)
- Databases behind the paywall: Docmost Bases "not available in the free, open source edition" — [Docmost docs: Bases](https://docmost.com/docs/user-guide/bases); Outline's only structured-data feature (data attributes) is Business/Enterprise — [getoutline.com/pricing](https://www.getoutline.com/pricing)
- Self-hosting weight: Huly "resource-heavy" (8 GB RAM minimum) — [huly-selfhost README](https://github.com/hcengineering/huly-selfhost/blob/main/README.md); La Suite Docs supported only on Kubernetes in production — [installation README](https://github.com/suitenumerique/docs/blob/main/documentation/installation/README.md); Outline needs an external sign-in provider — [.env.sample](https://github.com/outline/outline/blob/main/.env.sample)
- Abandonment: Huly repo frozen and hosted service shut down — [Huly README](https://github.com/hcengineering/platform/blob/develop/README.md); Colanode users asking whether to fork after six months without commits — [issue #381](https://github.com/colanode/colanode/issues/381)
- Format/lock-in and stagnation: Logseq users unhappy about leaving Markdown files and about slow progress — [HN 48896229](https://news.ycombinator.com/item?id=48896229)
- Paid sync on an otherwise open app: SiYuan charges for third-party S3/WebDAV sync — [SiYuan pricing](https://b3log.org/siyuan/en/pricing.html)

### Inferences
- A fully open project that includes databases, page-level permissions, SSO/OIDC and an API in the free self-hosted build would directly answer the most common objections to Docmost and Outline.
- Sustainability is the unanswered question: the two projects here with no paywall and broad scope (Huly, Colanode) are frozen or stalled, while the healthy no-paywall one (La Suite Docs) is state-funded and narrow.
- Simple self-hosting (app + Postgres + optional Redis, built-in email/password login) is a recurring differentiator users reward (Docmost's main advantage over Outline in comparisons).

### Gaps
- No r/selfhosted threads could be retrieved (search returned only blogs and vendor pages); Reddit sentiment here is second-hand.
- No quantitative data on how many self-hosters hit the paywalls.

---

## 11. Comparison table

### Takeaway
Of the projects examined, only Colanode, SiYuan, Logseq, Trilium and (paid) Docmost and (source-available) Anytype have database features; none combines an OSI license, multi-user real-time collaboration, Notion-grade databases, and an actively maintained codebase with no gated features.

### Cited Findings

| Project | License | Truly OSS? | Has databases? | Realtime collab | Offline | Gated features | Self-host complexity |
|---|---|---|---|---|---|---|---|
| Outline | BSL 1.1 → Apache 2.0 after 4 yrs (change date 2030-11-15 for v1.13.0) | No (source-available; closed Enterprise plugin) | No (paid "data attributes" only) | Yes — Yjs + Hocuspocus | No | SAML, guests, audit log, AI answers, data attributes, Confluence import, Glean, branding removal | Medium: app + Postgres + Redis + storage, external sign-in provider required |
| Docmost | AGPL-3.0 core + proprietary Enterprise license (server EE is a private submodule) | Open-core | Yes, paid only ("Bases": table, kanban, calendar, timeline; relation, formula) | Yes — Tiptap + Yjs + Hocuspocus | Not advertised | Bases, SSO/LDAP/SCIM, MFA, page-level permissions, AI/MCP, REST API keys, templates, audit logs, Confluence/DOCX/PDF import | Low: 3 containers (app, Postgres, Redis) |
| Anytype | Any Source Available License 1.0 (clients, heart); MIT (any-sync) | No (non-commercial or approved networks only) | Yes (types, properties, object relations; grid, kanban, calendar, gallery, list, graph; column aggregations; no rollups/row formulas found) | Yes — custom CRDT DAG over any-sync, E2EE | Yes (local-first) | Storage, unlimited shared channels, ANY ID / publishing name; separate Business app €20/editor/month | High: ~9 containers of sync infra (3 nodes, coordinator, consensus, filenode, MongoDB, Redis, Garage); clients are desktop/mobile apps |
| SiYuan | AGPL-3.0 | Yes (paid sync service) | Yes (table, card/gallery, kanban; relation, rollup, template fields) | No multi-user collab advertised | Yes (local-first) | S3/WebDAV sync ($64 one-time), official cloud sync/inbox ($148) | Very low: single container, but browser-only with reduced features |
| Logseq | AGPL-3.0 | Yes (sync service paid; server openness unconfirmed) | Partial (DB version: typed properties, tags, table views; beta) | RTC in alpha | Yes (local-first) | Sync subscription (price not set) | N/A — desktop/mobile/web app; self-hosted sync emerging |
| Colanode | Apache-2.0 | Yes | Yes (17 field types incl. relation, rollup; table, board, calendar; no formulas) | Yes — Yjs CRDT, local SQLite first | Yes | None (cloud pricing never announced) | Low–medium: server, web, Postgres+pgvector, Valkey, optional S3. Stalled since 2026-04 |
| Huly | EPL-2.0 | Yes | Not verified (PM/CRM/chat suite with documents) | Yes (collaborator service) | No | None | Very high: CockroachDB, Redpanda, Elasticsearch, ~9 Huly services; 8–16 GB RAM. Repo frozen Nov 2026 |
| La Suite Docs | MIT (optional GPL BlockNote XL features) | Yes | No | Yes — BlockNote + Yjs + yhub | Yes (browser) | None | High: 4 app services + 2 Postgres DBs + Redis + Valkey + S3 + OIDC IdP; Kubernetes is the supported path |
| Trilium | AGPL-3.0 | Yes | Partial (collections: table, kanban, calendar over note attributes) | No (single-user sync) | Yes | None | Very low: single server/app |
| BookStack | MIT | Yes | No | No | No | None | Low (PHP + MySQL) |
| Wiki.js | AGPL-3.0 | Yes | No | No | No | None | Low |

Sources for the table rows are the per-project sections above: [Outline LICENSE](https://github.com/outline/outline/blob/main/LICENSE), [Docmost README](https://github.com/docmost/docmost/blob/main/README.md), [Anytype LICENSE](https://github.com/anyproto/anytype-ts/blob/develop/LICENSE.md), [SiYuan README](https://github.com/siyuan-note/siyuan/blob/master/README.md), [Logseq README](https://github.com/logseq/logseq/blob/master/README.md), [Colanode field.ts](https://github.com/colanode/colanode/blob/main/packages/core/src/registry/nodes/field.ts), [Huly README](https://github.com/hcengineering/platform/blob/develop/README.md), [La Suite Docs architecture](https://github.com/suitenumerique/docs/blob/main/documentation/architecture.md), [Trilium README](https://github.com/TriliumNext/Trilium/blob/main/README.md).

### Inferences
- "Low" BookStack/Wiki.js self-host complexity and their lack of realtime collaboration/offline are from general knowledge of these projects, not from files read in this session; treat those two rows as lower-confidence.
- The white space for a fully open project is: Docmost's feature set and deployment simplicity, with Bases-equivalent databases, page-level permissions, SSO and API in the open build, under an OSI license with no private submodule.
- Reusable permissively licensed building blocks seen across these stacks: Tiptap/ProseMirror, Yjs, Hocuspocus (MIT), Postgres + Redis. BlockNote XL packages and all Outline/Docmost-EE/Anytype code are not reusable for an unrestricted open project.

### Gaps
- Cells marked "not advertised", "not verified" or "unconfirmed" were not established from primary sources.
- GitHub's unauthenticated API limit was reached mid-research, so issue counts by label, commit frequency statistics and some sub-directory listings (Huly, Logseq, SiYuan internals) were not collected.
