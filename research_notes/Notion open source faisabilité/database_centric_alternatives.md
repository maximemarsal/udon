# Database-centric and work-management open-source projects overlapping Notion "databases" (state as of 2026-12-06)

Method note: unless stated otherwise, repo facts below were read on 2026-12-06 directly from the public GitHub repositories (raw files, the unauthenticated GitHub REST API and recursive git trees of the default branch). "Verified" = read in a primary file/page during this session. "From memory / not re-verified" is flagged explicitly. Star/contributor counts are GitHub API values on 2026-12-06 (contributors = `contributors?anon=true` page count).

Quick health snapshot (GitHub API, 2026-12-06):

| Repo | Stars | Forks | Contributors (API) | Last push | Latest release | Default branch | Tree entries |
|---|---|---|---|---|---|---|---|
| nocodb/nocodb | 65,696 | 5,156 | 366 | 2026-12-05 | 2026.11.0 (2026-11-26) | develop | 5,906 |
| baserow/baserow | 6,447 | 803 | 80 | 2026-12-06 | 3.0.0 (2026-12-02) | develop | 14,735 |
| teableio/teable | 22,066 | 1,372 | 43 | 2026-12-06 | release.2026-12-03 (2026-12-05) | develop | 11,616 |
| gristlabs/grist-core | 12,172 | 700 | 214 | 2026-12-05 | v1.7.23 (2026-11-28) | main | 2,840 |
| apitable/apitable | 15,688 | 1,421 | 87 | 2026-09-06 | v1.14.0-beta (2026-09-06) | develop | 10,990 |
| undb-io/undb | 2,974 | 159 | n/a | 2026-09-22 (archived) | n/a | develop | n/a |
| makeplane/plane | 63,815 | 6,635 | 190 | 2026-12-03 | v1.5.1 (2026-11-25) | preview | n/a |
| twentyhq/twenty | 61,945 | 10,325 | n/a | 2026-12-06 | n/a | main | n/a |
| hcengineering/platform (Huly) | 28,270 | 2,206 | n/a | 2026-11-09 | n/a | develop | n/a |

Sources: [nocodb API](https://api.github.com/repos/nocodb/nocodb), [baserow API](https://api.github.com/repos/baserow/baserow), [teable API](https://api.github.com/repos/teableio/teable), [grist-core API](https://api.github.com/repos/gristlabs/grist-core), [apitable API](https://api.github.com/repos/apitable/apitable), [undb API](https://api.github.com/repos/undb-io/undb), [plane API](https://api.github.com/repos/makeplane/plane), [twenty API](https://api.github.com/repos/twentyhq/twenty), [huly API](https://api.github.com/repos/hcengineering/platform).

---

## 1. NocoDB (nocodb/nocodb) — licence, open-core boundary, architecture

### Takeaway
NocoDB is no longer open source: on 2026-01-08/09 the whole repo (backend, GUI and SDK) moved from AGPL-3.0 to a non-OSI "Sustainable Use License" (fair-code, n8n-style), and the public repo is a Community Edition with stubs where Enterprise code (real-time sync, AI, timeline/gantt/list views, dashboards, scripts, extensions, personal views, row colouring, field/table permissions, SSO, audit) lives in a private repo. Technically it is a NestJS + knex backend over real SQL tables, a jsep-based formula language compiled to SQL per dialect, and a Nuxt 4 / Vue 3 front end with a custom canvas grid.

### Cited Findings
**Licence and history**
- `LICENSE.md` (header "Updated on: January 29, 2026") says content in `master` and `develop` is under the "Sustainable Use License" v1.0; other branches "are not licensed". The limitation clause restricts use/modification to "your own internal business purposes or for non-commercial or personal use" and distribution only "free of charge for non-commercial purposes" — [LICENSE.md](https://github.com/nocodb/nocodb/blob/develop/LICENSE.md)
- Git history of the licence file: 2017-10-29 "MIT license"; 2021-05-27 "Xmysql is now NocoDB" (licence file replaced); 2026-01-08 commit `d98ad39c` "chore: change to sustainable use license"; 2026-01-29 commit `8264821b` adds branch wording — [commits on LICENSE.md](https://github.com/nocodb/nocodb/commits/develop/LICENSE.md), [commit d98ad39c](https://github.com/nocodb/nocodb/commit/d98ad39c)
- Official docs: from January 09, 2026 NocoDB changed from AGPL-3.0 to SUL "based on Fair-Code principles"; internal self-hosting by any organisation is allowed; a commercial licence is required to offer NocoDB as a hosted/managed service, give external customers direct access, or resell/embed it; docs acknowledge SUL is not OSI-approved and describe NocoDB as "source-available" — [NocoDB docs: License](https://nocodb.com/docs/self-hosting/license)
- `packages/nocodb/package.json` (v0.301.3), `packages/nc-gui/package.json` and `packages/nocodb-sdk/package.json` all declare `"license": "Sustainable Use License"` (a web summary states the SDK was MIT before the switch — not re-verified) — [nocodb package.json](https://github.com/nocodb/nocodb/blob/develop/packages/nocodb/package.json), [nocodb-sdk package.json](https://github.com/nocodb/nocodb/blob/develop/packages/nocodb-sdk/package.json)
- Founder's stated rationale on the Cloudron forum (2026-02-09): 25,000+ organisations use it for free; forks/reuse without AGPL compliance and LLM-assisted copying; comparison with n8n's fair-code model; he also says v0.301 moved some enterprise features (webhook customisation, group-by aggregations) into the community edition — [Cloudron forum thread](https://forum.cloudron.io/topic/14918/heads-up-nocodb-is-no-longer-open-source./4)

**Open-core boundary (Community Edition vs paid), per official docs**
- CE limits: one workspace; workflows 2 per base with core nodes only (unlimited runs); execution logs 7 days; "classic apps"/interfaces 2 per workspace; MCP server record tools only — [Community vs paid editions](https://nocodb.com/docs/product-docs/cloud-enterprise-edition/community-vs-paid-editions)
- Views in CE: Grid, Gallery, Form, Calendar, Kanban, Map. Enterprise-only: Timeline, Gantt, List — [same page](https://nocodb.com/docs/product-docs/cloud-enterprise-edition/community-vs-paid-editions)
- Enterprise-only features listed: personal views, dashboards, row and cell colouring, extensions (all), scripts and button-triggered scripts, conditional lookups/rollups, unique fields, record templates, date dependencies, pinned/toggle/AI filters, AI fields, auto-number/UUID/colour fields, table and field permissions, record-level security, realtime collaboration, @mentions and comment resolution, teams, SSO, audit logs, 2FA, SCIM, admin panel, NocoDB Sync, advanced form features (validation, conditional display, redirects, custom branding), webhook logs and field-specific triggers, scheduled/form/comment workflow triggers, email/delay/integration workflow nodes — [same page](https://nocodb.com/docs/product-docs/cloud-enterprise-edition/community-vs-paid-editions)
- In CE and free: filters/filter groups, sort, group-by, aggregations, undo/redo, ERD, locked views, formula/lookup/rollup/links/button/QR/barcode fields, CSV/XLS/JSON import-export, Airtable import, REST API + Swagger, API tokens, public view sharing with password, basic/conditional/custom-payload webhooks, row comments, role-based permissions — [same page](https://nocodb.com/docs/product-docs/cloud-enterprise-edition/community-vs-paid-editions)
- Pricing page: self-hosted "Community" is $0 with unlimited records/storage/seats; self-hosted Business $24/seat/mo and Scale $45/seat/mo (annual); the pricing FAQ says premium features are available only in cloud and enterprise self-hosted — [nocodb.com/pricing](https://nocodb.com/pricing)
- Repo evidence that EE code is absent rather than licence-gated in-tree: no `ee/` directories exist in the tree; `packages/nocodb/src/socket/NocoSocket.ts` is a class of empty stub methods (`broadcastDataEvent`, `broadcastTableRowsChanged`, …); `packages/nc-gui/composables/useNocoEe.ts` is a set of no-op functions; the socket gateway comment states the CE socket "exposes only telemetry beacons" with no data subscriptions — [NocoSocket.ts](https://github.com/nocodb/nocodb/blob/develop/packages/nocodb/src/socket/NocoSocket.ts), [useNocoEe.ts](https://github.com/nocodb/nocodb/blob/develop/packages/nc-gui/composables/useNocoEe.ts), [socket.gateway.ts](https://github.com/nocodb/nocodb/blob/develop/packages/nocodb/src/gateways/socket.gateway.ts)
- A GitHub workflow `dispatch-oss.yml` forwards every push on `develop` to a separate repo `nocodb/nocohub` (the private upstream) — [dispatch-oss.yml](https://github.com/nocodb/nocodb/blob/develop/.github/workflows/dispatch-oss.yml)

**Architecture / stack**
- Monorepo packages: `nocodb` (backend, 1,800 files), `nc-gui` (3,286), `nocodb-sdk` (424), `nocodb-sdk-v2`, `noco-integrations`, `nc-secret-mgr`, `nc-mail-assets` — [repo tree](https://github.com/nocodb/nocodb/tree/develop/packages)
- Backend deps: NestJS ^10.4, knex 3.1.0, pg, mysql2, sqlite3, socket.io ^4.8, bull ^4.16 + ioredis. Front end: Nuxt ^4.6, ant-design-vue ^3.2, pinia, monaco-editor, tiptap, yjs, socket.io-client — [nocodb package.json](https://github.com/nocodb/nocodb/blob/develop/packages/nocodb/package.json), [nc-gui package.json](https://github.com/nocodb/nocodb/blob/develop/packages/nc-gui/package.json)
- Data layer directory `packages/nocodb/src/db/` contains `BaseModelSqlv2.ts`, `conditionV2.ts`, `sortV2.ts`, `genRollupSelectv2.ts`, `generateLookupSelectQuery.ts`, `formulav2/`, `functionMappings/` (per-dialect), `sql-client/`, `sql-migrator/`, `cte-generator/`, `relation-manager.ts` — i.e. filters, sorts, lookups, rollups and formulas are generated as SQL through knex — [db directory](https://github.com/nocodb/nocodb/tree/develop/packages/nocodb/src/db)
- Tables are physical SQL tables: `tables.service.ts` builds a physical `table_name` (prefixed with the base prefix on the built-in "meta" source) and resolves a free physical table name; external sources can be schema-read-only — [tables.service.ts](https://github.com/nocodb/nocodb/blob/develop/packages/nocodb/src/services/tables.service.ts)
- Meta models include `Model`, `Column`, `View`, `Filter`, `Sort`, per-view-type tables (`GridView`, `KanbanView`, `CalendarView`, `GalleryView`, `FormView`, `MapView`, `TimelineView`, `GanttView`, `ListView`) and per-view column tables, plus `LinkToAnotherRecordColumn`, `LookupColumn`, `RollupColumn`, `FormulaColumn`, `Hook`, `Workflow`, `Script`, `Dashboard`, `Widget`, `Document` — [models directory](https://github.com/nocodb/nocodb/tree/develop/packages/nocodb/src/models)
- Formula: parsing uses a fork of jsep (`nc-jsep`) with template, object, ternary and arrow-function plugins in `nocodb-sdk/src/lib/formula/jsepInstances.ts`; the SDK also has `dot-path`, `member-path`, `method-scope`, `rollupFormula`, `arraycount` modules; the server compiles the parsed tree to SQL in `db/formulav2/formulaQueryBuilderv2.ts` (imports knex, `genRollupSelectv2`, `lookupOrLtarBuilder`, `dotPathBuilder`) — [jsepInstances.ts](https://github.com/nocodb/nocodb/blob/develop/packages/nocodb-sdk/src/lib/formula/jsepInstances.ts), [formulaQueryBuilderv2.ts](https://github.com/nocodb/nocodb/blob/develop/packages/nocodb/src/db/formulav2/formulaQueryBuilderv2.ts)
- Grid UI: a custom canvas renderer under `nc-gui/components/smartsheet/grid/canvas/` (`index.vue` ≈177 KB with a `<canvas>` element, 44 cell renderers, loaders, composables) — [grid/canvas](https://github.com/nocodb/nocodb/tree/develop/packages/nc-gui/components/smartsheet/grid/canvas)
- Self-hosting: single container with SQLite (`docker run nocodb/nocodb`), or with external Postgres via `NC_DB`; "auto-upstall" script generates a compose with PostgreSQL, Redis and Traefik; README states prebuilt binaries are no longer published — [README](https://github.com/nocodb/nocodb/blob/develop/README.md)
- README feature list for the repo: Grid, Gallery, Form, Kanban, Calendar views; Links/Lookup/Rollup/Formula; REST APIs and SDK; app-store integrations (Slack, Discord, SMTP, S3…) — [README](https://github.com/nocodb/nocodb/blob/develop/README.md)

### Inferences
- "What moved to enterprise" is better described as "what was never released in CE": the CE repo is a downstream of a private monorepo, and real-time data sync has no implementation in CE (stubbed), so a fork cannot simply flip a flag.
- The presence of arrow-function and dot-path/method-scope parsing in the SDK suggests NocoDB is moving its formula language toward Notion-2.0-style expressions (lambdas, property paths across links) while still compiling to SQL; semantics were not tested here.
- Formulas, lookups and rollups appear to be computed at query time as SQL sub-selects (virtual columns) rather than stored, which keeps writes cheap but makes sort/filter on deep rollups expensive at 100k–1M rows (from code layout and prior knowledge; not benchmarked).
- For a "fully open" Notion clone the NocoDB code base is not reusable: SUL forbids commercial redistribution and is not OSI-compatible; only pre-2026-01-08 AGPL commits could be forked, and then under AGPL.

### Gaps
- Exact last AGPL tag/version was not pinned (docs give the date and v0.301.0 as first SUL version via a secondary source; not confirmed from release notes).
- No r/selfhosted or Hacker News thread on the change was retrieved; only the Cloudron forum thread and vendor-comparison blogs.
- Performance numbers at 100k–1M rows: no first-party benchmark found.
- How NocoDB lays out metadata vs data schemas in Postgres (schema per base) was not read from code in this session.

---

## 2. Baserow (baserow/baserow) — licence, open-core boundary, architecture

### Takeaway
Baserow is the cleanest example of directory-level open core: everything outside `premium/` and `enterprise/` is MIT, while those two directories ship in the same repo and image under proprietary licences that require a paid subscription for production use. The paywall cuts straight through "Notion database" basics: Kanban, Calendar, Timeline, survey forms, personal views, row comments, row colouring, chart widgets, AI field and JSON/XML/Excel export are Premium; RBAC, SSO, audit log, data sync and field-level permissions are Advanced/Enterprise. Architecturally it is Django 5.2 + Nuxt 4/Vue 3 on PostgreSQL, one real Postgres table per user table, an ANTLR4 formula language compiled to SQL and stored in columns.

### Cited Findings
**Licence**
- Root `LICENSE`: `docs/` is CC BY-SA 4.0; `premium/` is under `premium/LICENSE`; `enterprise/` under `enterprise/LICENSE`; all client-side JavaScript is MIT; everything else ("Baserow OSE") is MIT Expat — [LICENSE](https://github.com/baserow/baserow/blob/develop/LICENSE)
- `premium/LICENSE` ("PE License"): the software "may only be used in production" with a valid Premium subscription for the correct number of users; copying/modifying for development and testing is allowed; Baserow retains rights to modifications; redistribution/sublicensing is forbidden — [premium/LICENSE](https://github.com/baserow/baserow/blob/develop/premium/LICENSE)
- `enterprise/LICENSE` ("EE License") has the same structure for an Enterprise subscription — [enterprise/LICENSE](https://github.com/baserow/baserow/blob/develop/enterprise/LICENSE)
- README describes Baserow as "Open-core" with non-premium/non-enterprise features under MIT, version 3.0.0, and names github.com/baserow/baserow as the official repository — [README](https://github.com/baserow/baserow/blob/develop/README.md)

**What is registered by the proprietary `premium` app (verified in code)**
- `premium/backend/src/baserow_premium/apps.py` registers: `KanbanViewType`, `CalendarViewType`, `TimelineViewType`; `FormViewModeTypeSurvey`; left-border and background colour decorators (row colouring); `PersonalViewOwnershipType`; row-comment actions, operations, notifications and mentions; `AIFieldType` and AI formula generation; JSON, XML, Excel and File table exporters; `ChartWidgetType` and `PieChartWidgetType` for dashboards; grouped aggregation types; premium licence type — [premium apps.py](https://github.com/baserow/baserow/blob/develop/premium/backend/src/baserow_premium/apps.py)
- The three view classes are defined in `premium/backend/src/baserow_premium/views/view_types.py` (types `kanban`, `calendar`, `timeline`) — [view_types.py](https://github.com/baserow/baserow/blob/develop/premium/backend/src/baserow_premium/views/view_types.py)
- Core (MIT) dashboard widget types are only `summary`, `date_filter`, `text_filter`; chart and pie chart are premium — [core widget_types.py](https://github.com/baserow/baserow/blob/develop/backend/src/baserow/contrib/dashboard/widgets/widget_types.py), [premium widget_types.py](https://github.com/baserow/baserow/blob/develop/premium/backend/src/baserow_premium/dashboard/widgets/widget_types.py)
- Enterprise feature flags in `enterprise/backend/src/baserow_enterprise/features.py`: teams, RBAC, SSO, support, audit log, metrics, secure file serve, enterprise settings, data sync, advanced webhooks, field-level permissions, date dependency, data scanner, semantic search, automatic snapshots, plus application-builder items (SSO for app users, no-branding, file input, custom code, graph element, code runner, XLS reader) — [features.py](https://github.com/baserow/baserow/blob/develop/enterprise/backend/src/baserow_enterprise/features.py)
- Licence tiers in code: `premium`, `advanced` (seat-enforced, self-serve), `enterprise_without_support`, `enterprise`; SSO is commented "only self-hosted" within the advanced feature set — [license_types.py](https://github.com/baserow/baserow/blob/develop/enterprise/backend/src/baserow_enterprise/license_types.py)
- Enterprise-only automation nodes: code action, XLS file reader, semantic search, row-comment-posted trigger — [enterprise node_types.py](https://github.com/baserow/baserow/blob/develop/enterprise/backend/src/baserow_enterprise/automation/nodes/node_types.py)
- Enterprise directory modules also include `audit_log`, `sso`, `role`, `teams`, `field_permissions`, `data_sync`, `date_dependency`, `assistant` (133 files), `agent`, `semantic_search`, `secure_file_serve` — [enterprise backend tree](https://github.com/baserow/baserow/tree/develop/enterprise/backend/src/baserow_enterprise)
- User docs: the free plan has "Grid, Gallery, and Form views only", no row comments, CSV-only export; Premium adds Kanban, Calendar, Timeline, survey form mode, personal views, row comments, row colouring, AI field, JSON/Excel/XML export, graph widget; Advanced adds role-based permissions, SSO, audit logging, data sync, field-level permissions; self-hosted limits are listed as unlimited on every plan — [Baserow pricing plans docs](https://baserow.io/user-docs/pricing-plans)
- Pricing: Premium $10/user/month and Advanced $18/user/month billed yearly; Enterprise on request; cloud Free is capped at 3,000 rows per workspace — [baserow.io/pricing](https://baserow.io/pricing)

**What is in the MIT core (verified by directory)**
- `backend/src/baserow/contrib/` contains `database`, `automation` (workflows, nodes, history), `builder` (application builder), `dashboard`, `integrations`, and `agent` — all outside `premium/` and `enterprise/`, hence MIT — [contrib tree](https://github.com/baserow/baserow/tree/develop/backend/src/baserow/contrib)
- Core database module includes views (grid, gallery, form), filters and filter groups, view aggregations, webhooks, API tokens, Airtable import, data_sync base, search, field rules, undo/redo actions, trash — [database tree](https://github.com/baserow/baserow/tree/develop/backend/src/baserow/contrib/database)

**Data model**
- Technical docs: "Every table has its own schema representation in the PostgreSQL database"; a new field is added as a column named `field_{id}`; a Django model is generated dynamically per table — [database-plugin.md](https://github.com/baserow/baserow/blob/develop/docs/technical/database-plugin.md)
- `Table.get_database_table_name()` returns a fixed prefix + table id, and `get_model()` builds a Django model class at runtime with `type(...)` and `db_table` set to that name; trashed fields are kept as columns — [table/models.py](https://github.com/baserow/baserow/blob/develop/backend/src/baserow/contrib/database/table/models.py)

**Formula engine**
- Grammar in `formula/BaserowFormula.g4` + `BaserowFormulaLexer.g4` (ANTLR4): literals, binary operators, `field('name')`, `lookup('link','field')`, function calls — no lambdas, variables or list literals in the grammar — [BaserowFormula.g4](https://github.com/baserow/baserow/blob/develop/formula/BaserowFormula.g4)
- Pipeline documented in code and docs: parser → internal AST → typing (decides the Postgres column type) → generator producing a Django Expression; formulas "compile down to a prepared SQL statement" used to calculate and store results in a PostgreSQL column; a field-dependency tree triggers recalculation; functions/types are extensible via a registry — [formula/__init__.py](https://github.com/baserow/baserow/blob/develop/backend/src/baserow/contrib/database/formula/__init__.py), [formula-technical-guide.md](https://github.com/baserow/baserow/blob/develop/docs/technical/formula-technical-guide.md)
- Same grammar is used on both sides: `antlr4` 4.9.3 in the web front end and `antlr4-python3-runtime` 4.9.3 in the backend — [web-frontend package.json](https://github.com/baserow/baserow/blob/develop/web-frontend/package.json), [backend pyproject.toml](https://github.com/baserow/baserow/blob/develop/backend/pyproject.toml)

**Stack, realtime, self-hosting**
- Backend: Python 3.14, Django 5.2.20, DRF 3.18, Channels 4.3 (Daphne) + channels-redis, Celery 5.6, psycopg2, django-cte, OpenTelemetry. Front end: Nuxt ^4.6, Vue 3.5, Vuex 4, tiptap 3, chart.js 4 — [pyproject.toml](https://github.com/baserow/baserow/blob/develop/backend/pyproject.toml), [web-frontend package.json](https://github.com/baserow/baserow/blob/develop/web-frontend/package.json)
- Real-time uses Django Channels JSON websocket consumers at `ws/core/` with channel-layer groups; the `ws` package has `presence.py`, `realtime_events.py`, `replay.py`, `history.py`, and there is a `realtime-presence.md` design doc — [websockets.md](https://github.com/baserow/baserow/blob/develop/docs/technical/websockets.md), [ws tree](https://github.com/baserow/baserow/tree/develop/backend/src/baserow/ws)
- Grid UI is built from Vue components (`GridView.vue`, `GridViewRows.vue`, `GridViewSection.vue`, `GridViewCell.vue`, 57 field components); no canvas renderer in the tree — [grid components](https://github.com/baserow/baserow/tree/develop/web-frontend/modules/database/components/view/grid)
- Self-hosting: all-in-one image `docker run -v baserow_data:/baserow/data -p 80:80 -p 443:443 baserow/baserow:3.0.0`; the multi-service compose defines caddy, backend, web-frontend, celery, celery-export-worker, celery-beat-worker, email-receiver, db (`pgvector/pgvector:pg15`), redis; Helm, Cloudron, Heroku, Render, Railway guides exist — [README](https://github.com/baserow/baserow/blob/develop/README.md), [docker-compose.yml](https://github.com/baserow/baserow/blob/develop/docker-compose.yml)
- Repo also carries an MCP server, "Kuma" AI assistant and agent builder as of 3.0.0 — [README](https://github.com/baserow/baserow/blob/develop/README.md)

### Inferences
- The proprietary code is physically present and loaded in the default image; the gate is a licence check, so a fork can legally keep only the MIT tree but must re-implement Kanban/Calendar/Timeline/comments/row colours/charts itself (the premium files cannot be copied).
- Because the MIT core includes the full table engine, formula compiler, automation builder, application builder and dashboards framework, Baserow OSE is the most permissively licensed "Airtable engine" available, but in Python/Django, which constrains reuse for a TypeScript project to design ideas and the grammar.
- Real-time is event broadcasting (server applies a REST mutation, then pushes row/field events to subscribed pages); there is no OT/CRDT, so concurrent edits to the same cell are effectively last-write-wins (inferred from the consumer/event design, not from an explicit statement).
- Stored formula columns make filter/sort/group on formulas as fast as on plain columns and indexable, at the cost of write amplification when dependencies change.
- Grid is DOM-virtualised rather than canvas (inferred from component structure).

### Gaps
- Baserow's self-hosted pricing table did not render per-feature check marks in the fetched page; the per-plan mapping above combines user docs and source code.
- No first-party benchmark for 100k–1M rows was retrieved.
- Community complaints found date mostly from 2023 (Baserow forum "Open-core concerns") — older source; no 2025–2026 r/selfhosted thread retrieved.

---

## 3. Teable (teableio/teable) — licence, open-core boundary, architecture

### Takeaway
Teable's public repo is a Community Edition: the two apps are AGPL-3.0 with an added no-rebranding term, while everything under `packages/` (core, SDK with the canvas grid, formula parser, OpenAPI, and the entire new "v2" engine) is MIT. There is no `ee/` directory any more; the official Docker image ships closed enterprise code unlocked by a licence key (AI, app builder, SSO, authority matrix, admin panel), and the automation engine's backend is not in the public tree. Architecturally it is NestJS + Next.js + Prisma/knex/kysely on PostgreSQL with one real table per user table, ShareDB (OT) for real-time, and an ANTLR formula language (grammar derived from Baserow's MIT grammar) compiled to PostgreSQL SQL.

### Cited Findings
**Licence**
- `LICENSE` (Copyright 2023–2025 Teable, Inc.): `apps/nestjs-backend` and `apps/nextjs-app` are AGPL-3.0; all packages under `packages/` are MIT; an "additional term" under AGPL §7(e) prohibits modifying, replacing or removing Teable brand assets — [LICENSE](https://github.com/teableio/teable/blob/develop/LICENSE)
- README: the repository "is the Teable Community Edition"; the official image `ghcr.io/teableio/teable` ships the complete product, free to run, with paid plans unlocking AI features and "advanced enterprise capabilities" in place via a licence key — [README](https://github.com/teableio/teable/blob/develop/README.md)
- MIT confirmed per package: `packages/sdk/LICENSE` is MIT; `@teable/v2-core`, `@teable/v2-formula-sql-pg`, `@teable/v2-headless-runtime` declare `"license": "MIT"` — [sdk LICENSE](https://github.com/teableio/teable/blob/develop/packages/sdk/LICENSE), [v2 core package.json](https://github.com/teableio/teable/blob/develop/packages/v2/core/package.json), [formula-sql-pg package.json](https://github.com/teableio/teable/blob/develop/packages/v2/formula-sql-pg/package.json), [headless-runtime package.json](https://github.com/teableio/teable/blob/develop/packages/v2/headless-runtime/package.json)

**Open-core boundary**
- README deployment table: "Tables, collaboration, API, automation" available in Cloud, full-featured self-host and standalone self-host; "AI features (chat, agents)" and "App Builder" are not available in standalone self-host and need the separate `teableio/teable-deployment` stack — [README](https://github.com/teableio/teable/blob/develop/README.md)
- Pricing page: cloud Free / Pro ($13/seat/mo yearly) / Business ($20/seat/mo yearly); "Authority matrix", "Domain verification" and "SSO" are Business; "Admin panel" is "Available in self-hosted Business"; automation runs are metered (100 / 25,000 / 100,000 per month) and cloud Free is capped at 1,000 rows per space — [teable.ai/pricing](https://teable.ai/pricing)
- Activation doc: a licence key is pasted in System Admin → Self-hosted license; on expiry the instance reverts to a "basic version"; billable seats are Editor-or-higher roles — [Subscribe & activate](https://help.teable.ai/en/deploy/activate)
- Repo evidence: no `ee`/`enterprise` source directories exist; only an OpenAPI stub `packages/openapi/src/admin/enterprise-license` and billing/usage-limit UI components; backend `features/` has no automation module, while the front end has only a 4-file `automation/workflow-panel` shell and `packages/openapi/src/automation` — [backend features tree](https://github.com/teableio/teable/tree/develop/apps/nestjs-backend/src/features), [openapi enterprise-license](https://github.com/teableio/teable/tree/develop/packages/openapi/src/admin/enterprise-license)
- The v2 headless README refers to a build path starting with `./community/packages/v2/…`, i.e. the public repo is a `community/` subtree of a larger private monorepo — [headless-runtime README](https://github.com/teableio/teable/blob/develop/packages/v2/headless-runtime/README.md)
- Views present in the public front end: grid, form, kanban, gallery, calendar, list and a plugin view; chart (63 files), dashboard, ERD and plugin panels are also present — [view blocks](https://github.com/teableio/teable/tree/develop/apps/nextjs-app/src/features/app/blocks/view), [app blocks](https://github.com/teableio/teable/tree/develop/apps/nextjs-app/src/features/app/blocks)

**Data model**
- Prisma meta schema: `TableMeta` has `dbTableName` and `dbViewName`; `Field` has `dbFieldName`; there are `View`, `Reference` (dependency edges) and `Ops` (operation log) models — user tables are physical Postgres tables/columns referenced by name from metadata — [schema.prisma](https://github.com/teableio/teable/blob/develop/packages/db-main-prisma/prisma/postgres/schema.prisma)
- The same schema has a family of computed-field pipeline tables (`ComputedUpdateOutbox`, `ComputedUpdateChangeFrontier`, `ComputedUpdateStageLedger`, `ComputedUpdateDeadLetter`, `ComputedUpdateRunHistory`, `FieldPeriodicRefreshState`) and `DataDbConnection`/`SpaceDataDbBinding` (separate data databases per space) — [schema.prisma](https://github.com/teableio/teable/blob/develop/packages/db-main-prisma/prisma/postgres/schema.prisma)
- Backend `db-provider/` has dedicated SQL builders: `filter-query`, `sort-query`, `group-query`, `aggregation-query`, `search-query`, `select-query`, `create-database-column-query`, and only `postgres.provider.ts` — [db-provider tree](https://github.com/teableio/teable/tree/develop/apps/nestjs-backend/src/db-provider)
- README positions it as "real PostgreSQL underneath" and claims "millions of rows" — [README](https://github.com/teableio/teable/blob/develop/README.md)

**Formula engine**
- `packages/formula/src/parser/Formula.g4` carries a header stating portions are based on Baserow software (MIT); it adds unary minus, `%`, `&` and `{field}` curly references, and comments out Baserow's `lookup()` — [Formula.g4](https://github.com/teableio/teable/blob/develop/packages/formula/src/parser/Formula.g4)
- v1: `packages/core/src/formula/` has `evaluate.ts`, `visitor.ts`, `functions/` (JS evaluation and typing, shared by client and server) — [core/formula](https://github.com/teableio/teable/tree/develop/packages/core/src/formula)
- v2: `packages/v2/formula-sql-pg` converts formula ASTs into PostgreSQL expressions with lenient type coercion, structured error strings instead of runtime errors, JSON/array normalisation for multi-value fields, an expression graph with common-subexpression sharing and formula-local MATERIALIZED CTEs, and batch compilation of same-level formulas — [formula-sql-pg ARCHITECTURE.md](https://github.com/teableio/teable/blob/develop/packages/v2/formula-sql-pg/ARCHITECTURE.md)

**Real-time**
- Backend depends on `sharedb` 5.2.2; `apps/nestjs-backend/src/share-db/` extends the ShareDB class with a custom adapter, Redis pub/sub, auth middleware and view-share filters; `packages/core/src/op-builder` builds ops; v2 has `adapter-realtime-sharedb` and `adapter-realtime-broadcastchannel` — [share-db.service.ts](https://github.com/teableio/teable/blob/develop/apps/nestjs-backend/src/share-db/share-db.service.ts), [nestjs-backend package.json](https://github.com/teableio/teable/blob/develop/apps/nestjs-backend/package.json)

**Stack, UI, self-hosting**
- Backend deps: NestJS 12.0.3, Prisma client 6.2.1, knex 3.1.0, kysely 0.28, bullmq 5.76, ioredis, ws 8, Next 16.4.5 (the backend starts the Next server); SDK: React 19.2, antlr4ts, zustand, @tanstack/react-virtual — [nestjs-backend package.json](https://github.com/teableio/teable/blob/develop/apps/nestjs-backend/package.json), [sdk package.json](https://github.com/teableio/teable/blob/develop/packages/sdk/package.json)
- Grid is a custom canvas grid inside the MIT SDK: `packages/sdk/src/components/grid/` with `RenderLayer.tsx` (draws to `<canvas>`), `InteractionLayer.tsx`, `TouchLayer.tsx`, `InfiniteScroller.tsx`, 27 renderers, 20 managers — [sdk grid](https://github.com/teableio/teable/tree/develop/packages/sdk/src/components/grid)
- Standalone compose: three containers — `ghcr.io/teableio/teable`, `postgres:15.4`, `redis:7.2.4` — [docker-compose.yaml](https://github.com/teableio/teable/blob/develop/dockers/examples/standalone/docker-compose.yaml)
- Full-featured self-host (AI sandboxes, app deployments) runs on one machine via Docker or on Kubernetes through a separate deployment repo — [Deployment guide](https://help.teable.ai/en/deploy/choose)
- v2 packages (4,254 files) follow a ports-and-adapters layout: `core` (1,497 files), `domain`, `adapter-table-repository-postgres` (566), `adapter-db-postgres-pg` / `-postgresjs` / `-pglite`, `contract-http-*` (express, fastify, hono), `table-query-ops`, `field-dependency-core`, `vcs`, `import`, `benchmark-node` — [packages/v2](https://github.com/teableio/teable/tree/develop/packages/v2)
- `@teable/v2-headless-runtime` is described as an experimental headless facade where the host application owns UI, identity and authorisation and the package exposes the table engine and persistence; back ends are PGlite (in-process, directory/memory/IndexedDB) or external Postgres; documented caveats: no auth/users/permissions/UI/multi-user collaboration, PGlite binary ≈116 MB and ≈548 MB RSS on an empty database; the package is marked `"private": true` (not published to npm) — [headless-runtime README](https://github.com/teableio/teable/blob/develop/packages/v2/headless-runtime/README.md), [package.json](https://github.com/teableio/teable/blob/develop/packages/v2/headless-runtime/package.json)

### Inferences
- The past in-repo "ee" plugin mechanism has been replaced by an out-of-tree model: the public repo is CE, enterprise code is injected at image build time. A fork built from source therefore lacks automation execution, AI, SSO, authority matrix and admin panel unless re-implemented.
- Teable is the only project in this set whose table engine (schema management, record repository, formula→SQL compiler, dependency graph, realtime adapter, canvas grid) is MIT-licensed TypeScript. It is the strongest reuse candidate for a permissively licensed Notion-database clone, with the caveats that v2 packages are unpublished (`private`), versioned 0.0.0 and explicitly experimental.
- ShareDB gives per-record JSON OT with a durable op log (`Ops` table), so concurrent cell edits are ordered and conflicts resolved server-side per field op; computed fields are propagated asynchronously through the outbox pipeline (inferred from schema names).
- The AGPL brand-protection term makes white-label forks of the two apps legally awkward even though the code is AGPL.

### Gaps
- No authoritative list of features locked behind the self-hosted licence key was found (the pricing page's self-hosted tab did not render; `help.teable.ai/en/basic/admin-panel/self-hosted-license` returned 404). Whether automations run for free in a from-source CE build is unconfirmed.
- No Teable-specific community complaint threads (GitHub Discussions, r/selfhosted, HN) were retrieved; one AppSumo review notes AI features need a subscription on self-hosted.
- Whether user tables live in one Postgres schema per base was not re-verified in code this session.
- "Millions of rows" is a README claim; the `benchmark-node` package exists but its results were not read.

---

## 4. Grist (gristlabs/grist-core) — licence, open-core boundary, architecture

### Takeaway
grist-core is fully Apache-2.0 and unusually complete (all views/widgets, forms, charts, access rules, webhooks, Python formulas), with proprietary extensions kept in a separate "full edition" bundled in the default Docker image; in 2026 the boundary moved in a way self-hosters noticed: Automations (new), OAuth apps, the built-in MCP server and, notably, direct OIDC/SAML SSO are now listed as full-edition features requiring an activation key. Architecturally Grist is the outlier: one SQLite file per document, the whole document loaded into a sandboxed Python data engine in memory, and every client holding the data in memory too — the richest formula model, the weakest fit for 100k–1M-row tables.

### Cited Findings
**Licence and boundary**
- `LICENSE.txt` is Apache License 2.0; README states `grist-core`, `grist-desktop` and `grist-static` are all Apache-2.0 and that Grist Labs is an open-core company selling proprietary features for large self-managed installs — [LICENSE.txt](https://github.com/gristlabs/grist-core/blob/main/LICENSE.txt), [README](https://github.com/gristlabs/grist-core/blob/main/README.md)
- README section "Features not in grist-core" (chronological): GristConnect (2022), Azure storage back end (2022), audit log streaming (2024), Advanced Admin Controls (2025), Grist Assistant (2025; a formula-only AI assistant stays in core), invite notifications (2025), document change and comment notifications (2025), Automations (2026), OAuth apps (2026), built-in MCP server (2026), SSO via OIDC or SAML (2026) — [README](https://github.com/gristlabs/grist-core/blob/main/README.md#features-not-in-grist-core)
- README: the full edition is free for individuals and small organisations with less than US $1 million in total annual funding; self-hosters can trial it from the Admin Panel — [README](https://github.com/gristlabs/grist-core/blob/main/README.md#features-not-in-grist-core)
- Docker images: `gristlabs/grist` contains Community code plus full-edition extensions that are "not under a free or open-source license" and inert until the edition is switched; `gristlabs/grist-oss` contains only open-source code — [README](https://github.com/gristlabs/grist-core/blob/main/README.md#available-docker-images)
- Login section: "Sign in with getgrist.com" and forwarded-header auth are available in all editions; direct OIDC/SAML is supported with an activation key — [README](https://github.com/gristlabs/grist-core/blob/main/README.md)
- Self-managed docs: enabling the full edition starts a 30-day trial, after which an activation key is needed; downgrade to Community is possible at any time — [Self-managed Grist](https://support.getgrist.com/self-managed/)
- Cloudron forum (2026-08-31): release notes quoted as saying Grist Labs will no longer officially support OIDC/SAML SSO outside the full edition, existing setups "should continue to work"; users discuss migrating SSO users or leaving — [Cloudron forum](https://forum.cloudron.io/post/128722)

**Architecture and data model**
- Two server roles from one code base: Home Servers (users, orgs, sharing; HomeDB) and Doc Workers; each open document is assigned to one Doc Worker that holds a local SQLite file and spawns a sandboxed Python interpreter (the "data engine") — [overview.md](https://github.com/gristlabs/grist-core/blob/main/documentation/overview.md)
- On open, all document data is read from SQLite and loaded into the Python engine; browsers fetch full tables and keep them in memory, updated by websocket; the doc itself says loading fully into memory "is limiting"; "on-demand" tables are the exception — [overview.md](https://github.com/gristlabs/grist-core/blob/main/documentation/overview.md)
- Change flow: client sends a User Action over websocket → Node forwards to Python → engine returns Doc Actions (including recalculated formula results) → Node writes them to SQLite and broadcasts them to all connected clients — [overview.md](https://github.com/gristlabs/grist-core/blob/main/documentation/overview.md)
- Doc Actions are a small closed set (Add/Update/Remove/Bulk* records, Add/Remove/Rename/Modify column, Add/Remove/Rename table), column-oriented for bulk actions — [overview.md](https://github.com/gristlabs/grist-core/blob/main/documentation/overview.md)
- Column types: Text, Numeric, Int, Bool, Date, DateTime, Choice, ChoiceList, Ref, RefList, Attachments, Any; references are row ids, lists are encoded `["L", …]` — [grist-data-format.md](https://github.com/gristlabs/grist-core/blob/main/documentation/grist-data-format.md)
- Storage per self-managed docs: documents are `.grist` SQLite files; home DB is SQLite by default or PostgreSQL; Redis optional (needed for webhooks/notifications, multi-worker); snapshots to any S3-compatible store — [Self-managed Grist](https://support.getgrist.com/self-managed/)
- Hosted limits illustrate the model's ceiling: rows per document 5,000 (Free) / 100,000 (Pro) / 150,000 (Business); a recommended data size of 20 MB "for memory and performance reasons", e.g. 100,000 rows × 24 numeric columns — [Grist limits](https://support.getgrist.com/limits/)

**Formula engine and sandbox**
- `sandbox/grist/` is the Python data engine: `engine.py`, `depend.py` (dependency graph), `lookup.py`, `relation.py`, `summary.py`, `acl.py`, `gencode.py`/`codebuilder.py` (turns formulas into Python code), `functions/` — [sandbox/grist](https://github.com/gristlabs/grist-core/tree/main/sandbox/grist)
- Sandboxing flavours: gVisor on Linux/Docker, native `sandbox-exec` on macOS, Pyodide (Wasm) on any OS; set via `GRIST_SANDBOX_FLAVOR` — [README](https://github.com/gristlabs/grist-core/blob/main/README.md)

**Stack, UI, free features, self-hosting**
- Deps: express 4, typeorm 0.3 (home DB), a Grist fork of sqlite3, ws, redis, knockout 3.5, grainjs 1.1, backbone, ace-builds, plotly.js-basic; version 1.7.23 — [package.json](https://github.com/gristlabs/grist-core/blob/main/package.json)
- Client is DOM-based with Grist's own GrainJS library and legacy Knockout (`GridView.ts`, `DetailView.ts`, `ChartView.ts`, `CalendarView.ts`, `CustomView.ts`, `Forms/`) — [app/client/components](https://github.com/gristlabs/grist-core/tree/main/app/client/components), [overview.md](https://github.com/gristlabs/grist-core/blob/main/documentation/overview.md)
- In core: native forms, outgoing webhooks with column triggers and formula conditions, charts, custom widgets, access rules, REST API, AI Formula Assistant — [README](https://github.com/gristlabs/grist-core/blob/main/README.md)
- Single container is sufficient (`docker run -p 8484:8484 gristlabs/grist` with a `/persist` volume); suggested 8 GB RAM / 2 CPUs for moderate workloads — [README](https://github.com/gristlabs/grist-core/blob/main/README.md), [Self-managed Grist](https://support.getgrist.com/self-managed/)

### Inferences
- Concurrency control is trivial by construction: one Doc Worker serialises all actions for a document and rebroadcasts them, so there is no OT/CRDT; this also means a document is a single-writer shard and cannot scale horizontally within itself.
- The Python engine is the closest existing match to Notion formulas 2.0 in expressiveness (typed records, lists, comprehensions/lambdas, attribute traversal across references such as `$Ref.Field`, user-defined helper code), but it requires a full in-memory model per document and a heavyweight sandbox (gVisor) to be safe.
- Filters, sorts and grouping are done client-side over in-memory tables (and summary tables in the engine), not pushed to SQL — which is why practical limits sit around 100k rows.
- The 2026 gating of OIDC/SAML shows that even an Apache-2.0 core with a very generous history can move table-stakes self-hosting features behind a key; the code already released stays Apache-2.0, but support and future versions are at the vendor's discretion.

### Gaps
- Whether OIDC/SAML code was removed from `grist-core` or remains but is unsupported/gated was not determined from the source tree. The Cloudron thread title mentions "Grist 1.2.6", which does not match grist-core numbering (1.7.x) and is probably a package version.
- No official Grist Labs blog post explaining the SSO change was retrieved.

---

## 5. APITable / AITable (apitable/apitable)

### Takeaway
APITable remains AGPL-3.0 on GitHub but is in low-cadence maintenance: 2026 activity is a handful of commits and periodic "sync from hosted" merges, the last on 2026-09-06 (v1.14.0-beta). It is architecturally interesting (OT-based collaboration, canvas grid via Konva, changeset/operation/snapshot model) but heavy to operate (TypeScript + Java back ends, several data stores).

### Cited Findings
- Licence: AGPL-3.0 (`LICENSE`); `LICENSING.md` adds that removing the "Powered by APITable" logo on embedded pages requires releasing the embedding application under AGPL or buying an Advanced Embedding License; a CLA is required for contributions — [LICENSE](https://github.com/apitable/apitable/blob/develop/LICENSE), [LICENSING.md](https://github.com/apitable/apitable/blob/develop/LICENSING.md)
- Activity: last commits 2026-09-06 ("Sync/hosted"), 2026-09-02 (bump to 1.14.0), two feature commits on 2026-07-29, then 2026-01-19 and 2025-12-23; latest release tag v1.14.0-beta on 2026-09-06; repo not archived — [commits](https://github.com/apitable/apitable/commits/develop), [API](https://api.github.com/repos/apitable/apitable)
- README: real-time collaboration with an Operational Transformation algorithm; "<canvas> Rendering Engine"; "Changeset / Operation / Action / Snapshot" architecture; TypeScript (Next.js + NestJS) and Java (Spring Boot); automation robots; 4 CPUs / 8 GB RAM recommended; docker-compose install plus a pm2-based all-in-one image "not recommended" for production; enterprise self-hosted licence sold separately — [README](https://github.com/apitable/apitable/blob/develop/README.md)
- Repo layout: `packages/datasheet` (4,283 files, Next ^12.3, React 18.2, konva ^8.3 / react-konva), `packages/core` (810), `packages/room-server` (NestJS, 820), `backend-server` (Java/Gradle, 2,339), `packages/widget-sdk`, `databus-wasm*` — [packages tree](https://github.com/apitable/apitable/tree/develop/packages), [datasheet package.json](https://github.com/apitable/apitable/blob/develop/packages/datasheet/package.json)

### Inferences
- With Next 12 / React 18.2 pinned and sparse commits, the OSS repo looks like a periodically synced mirror of the hosted AITable product rather than an actively developed community project; adopting it as a base carries high maintenance risk.
- From memory (not re-verified): records are stored as JSON documents in MySQL rather than as real columns, formulas are evaluated in TypeScript in `packages/core` on client and room-server, and the stack needs MySQL, Redis, RabbitMQ and MinIO. This JSON-document + OT design is the closest analogue to how Notion itself treats rows as blocks, but it pushes filter/sort/group work out of SQL.

### Gaps
- Storage schema, formula engine location and the container list were not re-read from the repo in this session.
- Which features are enterprise-only in self-hosted APITable was not established.

---

## 6. Rowy and Undb (brief)

### Takeaway
Neither is a viable base: Undb was archived on 2026-09-22 with its README redirecting to Teable, and Rowy is an Apache-2.0 spreadsheet UI tied to Firebase/Firestore rather than a general database engine.

### Cited Findings
- Undb: repo is archived (API `archived: true`), AGPL-3.0, 2,974 stars; final commit 2026-09-22 "docs: point archived repository to Teable"; README says the project "has moved to Teable"; previous code commit 2025-07-13 — [undb README](https://github.com/undb-io/undb/blob/develop/README.md), [undb API](https://api.github.com/repos/undb-io/undb)
- Rowy: `LICENSE` is Apache-2.0 (Copyright 2022 Rowy Inc.); README describes it as low-code for Firebase and Google Cloud, a spreadsheet interface/CMS for Firestore with data staying in the user's own Firestore/GCP project — [Rowy LICENSE](https://github.com/rowyio/rowy/blob/main/LICENSE), [Rowy README](https://github.com/rowyio/rowy/blob/main/README.md)

### Inferences
- Undb's consolidation into Teable removes one of the few TypeScript, SQLite-capable, local-first Airtable clones; Teable's PGlite-backed v2 headless runtime appears to be its successor in spirit.

### Gaps
- Rowy's current stars/activity were not retrieved (the GitHub API returned a redirect for `rowyio/rowy`).
- Undb's final architecture (SQLite/Turso, Bun/Elysia, Svelte) is from memory, not re-verified.

---

## 7. Plane, Twenty, Huly (work-management / adjacent data models)

### Takeaway
Plane's repo is plain AGPL-3.0 but the Notion-like parts are exactly what its commercial editions hold back: wiki, real-time page collaboration and publishing are Pro, nested pages are Business, and "Databases" are Enterprise only. Twenty is relevant mainly as a licensing pattern (AGPL with per-file enterprise markers and MIT UI/SDK packages) and for its metadata-driven custom objects; Huly is EPL-2.0 and not database-centric.

### Cited Findings
- Plane: `LICENSE.txt` is AGPL-3.0; README lists Views and Pages (rich text editor with AI) and Docker / Kubernetes / all-in-one community deployments; 63,815 stars; v1.5.1 on 2026-11-25 — [LICENSE.txt](https://github.com/makeplane/plane/blob/preview/LICENSE.txt), [README](https://github.com/makeplane/plane/blob/preview/README.md)
- Plane pricing: Free capped at 12 users on cloud; wiki, real-time collaboration and publish start at Pro; nested pages, shared pages and page comments at Business; "Databases" listed only for Enterprise; custom work item types/properties, time tracking, dashboards and timeline dependencies at Pro; workflows, automations and intake forms at Business; self-hosted SAML/OIDC on Pro — [plane.so/pricing](https://plane.so/pricing)
- Plane community reaction: long-running GitHub discussion (2023–2026) with users calling the model "open-source abuse" and citing OIDC and Gantt dependencies as paid; maintainer reply on 2026-08-04 says Community Edition is AGPL-3.0, is "not a time-limited trial", has no user/project/work-item limits, and that commercial and air-gapped editions are separately licensed — [Plane discussion #1266](https://github.com/orgs/makeplane/discussions/1266)
- Twenty: `LICENSE` says the project is mostly AGPL-3.0, except files marked `/* @license Enterprise */` (commercial licence) and MIT packages (CLI, `twenty-sdk`, `twenty-client-sdk`, `create-twenty-app`, `twenty-shared`, the `twenty-ui` component library and `packages/twenty-apps`), plus an AGPL §7 "Twenty Application Exception" for apps built on its interfaces — [Twenty LICENSE](https://github.com/twentyhq/twenty/blob/main/LICENSE), [twenty-ui package.json](https://github.com/twentyhq/twenty/blob/main/packages/twenty-ui/package.json)
- Huly platform: EPL-2.0, 28,270 stars, last push 2026-11-09 — [Huly API](https://api.github.com/repos/hcengineering/platform)

### Inferences
- Plane confirms the market pattern: page collaboration and databases are the monetised layer even in a popular AGPL work-management tool, so a clone that ships them free would be differentiated.
- Twenty's approach to user-defined schemas (custom objects/fields described in metadata tables and materialised as real Postgres tables per workspace schema, with GraphQL generated at runtime) is the same "real tables" family as Baserow/Teable/NocoDB (from memory; not re-verified this session).

### Gaps
- Twenty's and Huly's data models were not inspected in code; Huly was judged not directly relevant.
- Plane's Community Edition feature set was taken from the pricing page and a discussion thread, not from an edition-comparison doc.

---

## 8. Cross-cutting: storage models and trade-offs for filters, sorts, grouping, relations, rollups, formulas at 100k–1M rows

### Takeaway
Three of the four deep-dive projects converge on "metadata tables + one real SQL table per user table" and push filter/sort/group/aggregate into the database; Grist (SQLite file + full in-memory engine) and APITable (JSON documents + OT) trade scale for a richer, document-like model. For a Notion clone, where a database row is also a page, the real-tables approach is the proven route to 100k–1M rows but needs a bridge to the block/page store.

### Cited Findings
- Baserow: physical table per user table, column `field_{id}` per field, dynamic Django model; formulas stored in real columns — [database-plugin.md](https://github.com/baserow/baserow/blob/develop/docs/technical/database-plugin.md), [formula-technical-guide.md](https://github.com/baserow/baserow/blob/develop/docs/technical/formula-technical-guide.md)
- Teable: `TableMeta.dbTableName` / `Field.dbFieldName` point at physical Postgres objects; dedicated SQL builders for filter/sort/group/aggregation/search; an outbox-based computed-update pipeline — [schema.prisma](https://github.com/teableio/teable/blob/develop/packages/db-main-prisma/prisma/postgres/schema.prisma), [db-provider](https://github.com/teableio/teable/tree/develop/apps/nestjs-backend/src/db-provider)
- NocoDB: physical tables via knex across Postgres/MySQL/SQLite; SQL generation for conditions, sorts, lookups, rollups, formulas; can also attach to existing external databases — [db directory](https://github.com/nocodb/nocodb/tree/develop/packages/nocodb/src/db), [tables.service.ts](https://github.com/nocodb/nocodb/blob/develop/packages/nocodb/src/services/tables.service.ts)
- Grist: SQLite file per document, all data in memory in the Python engine and in each browser; recommended ≈20 MB of data per document — [overview.md](https://github.com/gristlabs/grist-core/blob/main/documentation/overview.md), [Grist limits](https://support.getgrist.com/limits/)
- APITable: OT changesets/snapshots with a canvas grid — [APITable README](https://github.com/apitable/apitable/blob/develop/README.md)

### Inferences
- Real tables/columns: native indexes, typed sort/filter, SQL aggregates and window functions for grouping, joins/junction tables for relations, and rollups as sub-selects or materialised columns. Costs: DDL on every schema change (locks, migrations, type-conversion code per field pair), harder multi-tenant isolation (thousands of tables), and no SQLite-only single-binary story unless a second dialect is maintained (NocoDB does; Baserow and Teable are Postgres-only, with Teable adding PGlite in v2).
- Stored computed columns (Baserow, Teable) vs query-time computed (NocoDB): stored makes reads, sorting and filtering on formulas/rollups cheap and indexable but requires a dependency graph and asynchronous cascade (Teable's outbox/"frontier" tables show how much machinery this needs at scale); query-time is simpler and always consistent but degrades on nested lookups over large tables.
- EAV/JSONB per row (the natural fit if rows are Notion pages): schema changes are free and rows are uniform with blocks, but sorting/filtering 1M rows on JSONB keys needs expression indexes per property and loses type safety; a hybrid (JSONB as source of truth + generated/typed columns or per-database projection tables for filtered/sorted properties) is a plausible middle path, though none of the surveyed projects implements it.
- In-memory document engines (Grist) give instant recalculation and arbitrary formulas but cap out around 100k rows per document and need one process per open document.

### Gaps
- No like-for-like public benchmark across these projects at 100k–1M rows was found.

---

## 9. Cross-cutting: formula engines and fit with Notion formulas 2.0

### Takeaway
SQL-compiling formula languages (Baserow, Teable, NocoDB) scale and make formulas filterable/sortable, but their grammars are spreadsheet-style scalar expressions; Notion formulas 2.0 (typed values, lists, `map`/`filter` with lambdas, `let` bindings, property access across relations) is semantically closer to Grist's general-purpose-language approach. No surveyed project offers a Notion-2.0-equivalent language under a permissive licence.

### Cited Findings
- Baserow: ANTLR4 grammar; expression forms limited to literals, operators, `field()`, `lookup()` and function calls; typed AST compiled to Django expressions → SQL, results stored in a column; functions extensible via registry — [BaserowFormula.g4](https://github.com/baserow/baserow/blob/develop/formula/BaserowFormula.g4), [formula-technical-guide.md](https://github.com/baserow/baserow/blob/develop/docs/technical/formula-technical-guide.md)
- Teable: ANTLR grammar derived from Baserow's with `{field}` references; v2 compiler emits PostgreSQL with array/JSON normalisation for multi-value fields, error values as data, CSE and materialised CTEs — [Formula.g4](https://github.com/teableio/teable/blob/develop/packages/formula/src/parser/Formula.g4), [formula-sql-pg ARCHITECTURE.md](https://github.com/teableio/teable/blob/develop/packages/v2/formula-sql-pg/ARCHITECTURE.md)
- NocoDB: jsep fork with arrow-function, object, template and ternary plugins plus dot-path and method-scope handling in the SDK; server-side knex SQL builder with per-dialect function mappings — [jsepInstances.ts](https://github.com/nocodb/nocodb/blob/develop/packages/nocodb-sdk/src/lib/formula/jsepInstances.ts), [formulav2](https://github.com/nocodb/nocodb/tree/develop/packages/nocodb/src/db/formulav2)
- Grist: formulas are Python, executed in a sandboxed per-document engine with dependency tracking and lookups; sandbox via gVisor, macOS sandbox-exec or Pyodide — [overview.md](https://github.com/gristlabs/grist-core/blob/main/documentation/overview.md), [README](https://github.com/gristlabs/grist-core/blob/main/README.md)

### Inferences
- Best match by expressiveness: Grist (lists, lambdas/comprehensions, nested attribute access across references are native Python). Best match by scalability and "formula as a sortable/filterable property": Teable v2 and Baserow. NocoDB's 2026 parser work (arrow functions, dot paths) is the nearest attempt at Notion-2.0 syntax on top of SQL, but it is under a non-open licence.
- A Notion-2.0-compatible engine likely needs both: a typed expression language with lambdas evaluated by an interpreter (TypeScript, runnable in browser and server for instant preview), plus a compiler for the SQL-expressible subset so that filters/sorts on formula properties can be pushed down or results materialised into columns. Lambdas over relations map to lateral joins / JSON aggregation in Postgres, which Teable's array "fusion" code already approaches for multi-value fields.
- Baserow's grammar (MIT) and Teable's parser + SQL compiler (MIT) are legally reusable starting points; the grammar would need extension for lists, lambdas, `let`, method-call chaining and rich-text values.

### Gaps
- Notion's own formula 2.0 specification was not re-read in this session; the feature list in the brief was taken as given.
- NocoDB's arrow/dot-path semantics were inferred from file names, not exercised.

---

## 10. Cross-cutting: real-time collaboration and conflict handling

### Takeaway
Only Teable (ShareDB/OT) and APITable (custom OT) implement operation-based concurrency for cells; Baserow broadcasts server-applied changes over Django Channels; Grist serialises actions through a single per-document worker; NocoDB's Community Edition has no data real-time at all (enterprise-only).

### Cited Findings
- Teable: `sharedb` 5.2.2 with Redis pub/sub, op log table `Ops`, op builders in `@teable/core` — [share-db.service.ts](https://github.com/teableio/teable/blob/develop/apps/nestjs-backend/src/share-db/share-db.service.ts), [schema.prisma](https://github.com/teableio/teable/blob/develop/packages/db-main-prisma/prisma/postgres/schema.prisma)
- Baserow: Django Channels consumers, channel-layer groups, presence and replay modules — [websockets.md](https://github.com/baserow/baserow/blob/develop/docs/technical/websockets.md)
- Grist: User Action → Doc Actions → broadcast to all clients by the single Doc Worker that owns the document — [overview.md](https://github.com/gristlabs/grist-core/blob/main/documentation/overview.md)
- NocoDB CE: `NocoSocket` is a stub and the socket gateway carries telemetry only; docs list realtime collaboration as Enterprise-only (grid presence markers are listed as available on all cloud tiers) — [NocoSocket.ts](https://github.com/nocodb/nocodb/blob/develop/packages/nocodb/src/socket/NocoSocket.ts), [Community vs paid editions](https://nocodb.com/docs/product-docs/cloud-enterprise-edition/community-vs-paid-editions)
- APITable: OT algorithm for simultaneous editing — [APITable README](https://github.com/apitable/apitable/blob/develop/README.md)

### Inferences
- Cell-level granularity makes heavy CRDTs unnecessary for database grids: per-field last-writer-wins with server ordering (Baserow, Grist) is what most users experience as "real-time"; OT (Teable) adds offline tolerance, undo/redo correctness and an audit/op log. A Notion clone already needs a CRDT/OT layer for page content, so reusing it for row properties (as Teable does with ShareDB JSON ops) is coherent.

### Gaps
- No documentation was found describing conflict semantics for long-text cells in Baserow or NocoDB EE.

---

## 11. Cross-cutting: user complaints about open-core limits and licence changes (2025–2026)

### Takeaway
The recurring grievance is not licences per se but boundary drift: features self-hosters consider table stakes (SSO/OIDC, Kanban/Calendar, real-time, dashboards) sitting or moving behind keys, and licence changes after adoption (NocoDB, January 2026). Evidence retrieved is mostly from vendor forums, GitHub discussions and the Cloudron forum; no r/selfhosted or Hacker News threads were captured.

### Cited Findings
- NocoDB: Cloudron thread opened 2026-01-20 titled "Heads up: Nocodb is no longer open source"; a user notes offering NocoDB to paying users via Cloudron would not be allowed; another asks for 2FA in the community edition and a "Community Plus" tier for small businesses — [Cloudron forum](https://forum.cloudron.io/topic/14918/heads-up-nocodb-is-no-longer-open-source./4)
- Grist: Cloudron thread (2026-08-31 → 2026-09-17) on OIDC/SAML leaving the community edition; Cloudron staff advise disabling auto-updates and migrating SSO users; a user considers moving away — [Cloudron forum](https://forum.cloudron.io/post/128722)
- Baserow: forum thread "Open-core concerns" (September 2023 — older source) objecting to unqualified "open source" marketing with Kanban and survey views proprietary; staff reply promises a page explaining the business model — [Baserow community](https://community.baserow.io/t/open-core-concerns/1467?page=2)
- Baserow: a selfh.st guide and third-party forum posts single out missing Kanban, survey and calendar views in the free self-hosted build (secondary sources) — [selfh.st Airtable alternatives](https://selfh.st/alternatives/airtable/)
- Plane: discussion #1266 (2023–2026) with repeated "not open source" complaints; maintainers concede on 2026-08-04 that edition boundaries were not communicated clearly — [Plane discussion #1266](https://github.com/orgs/makeplane/discussions/1266)
- Teable: one AppSumo review notes AI features require a subscription on self-hosted — [AppSumo review](https://appsumo.com/products/teable/reviews/updated-high-potential-375046/)

### Inferences
- There is a clear unmet demand a fully open project could address: SSO/OIDC, Kanban/Calendar/Timeline views, real-time collaboration, row comments, charts/dashboards and automations all free in self-hosted mode, under an OSI licence with a credible commitment not to relicense (e.g. no CLA, or a foundation/DCO model).

### Gaps
- r/selfhosted and Hacker News threads for 2025–2026 were not found by the searches run; sentiment evidence is therefore thin and forum-specific.

---

## 12. Cross-cutting: reusable open-source components with permissive licences

### Takeaway
The most valuable reusable assets are Teable's MIT packages (canvas grid in `@teable/sdk`, formula parser, v2 formula→PostgreSQL compiler, v2 table engine with PGlite/Postgres adapters), Baserow's MIT formula grammar and core design, and Grist's Apache-2.0 engine; generic building blocks (Glide Data Grid, RevoGrid, TanStack Table, ShareDB, Univer, Formula.js) are permissive, whereas HyperFormula's current licence file is proprietary and NocoDB's SDK is no longer open.

### Cited Findings
- Teable `packages/*` are MIT, including the SDK grid, `@teable/v2-core`, `@teable/v2-formula-sql-pg`, `@teable/v2-headless-runtime` (unpublished, `private: true`, experimental) — [Teable LICENSE](https://github.com/teableio/teable/blob/develop/LICENSE), [headless-runtime README](https://github.com/teableio/teable/blob/develop/packages/v2/headless-runtime/README.md)
- Baserow OSE (everything outside `premium/`, `enterprise/`, `docs/`) is MIT, including the ANTLR grammar in `formula/` — [Baserow LICENSE](https://github.com/baserow/baserow/blob/develop/LICENSE)
- Teable's grammar file itself demonstrates lawful reuse of Baserow's MIT grammar with attribution — [Formula.g4](https://github.com/teableio/teable/blob/develop/packages/formula/src/parser/Formula.g4)
- Grist core (Python data engine, access rules, GrainJS UI) is Apache-2.0; GrainJS is Apache-2.0 — [grist LICENSE.txt](https://github.com/gristlabs/grist-core/blob/main/LICENSE.txt), [grainjs LICENSE](https://github.com/gristlabs/grainjs/blob/master/LICENSE)
- Twenty's `twenty-ui` component library and SDK packages are MIT — [Twenty LICENSE](https://github.com/twentyhq/twenty/blob/main/LICENSE)
- Generic components, licence files read 2026-12-06: Glide Data Grid (canvas React grid) MIT — [LICENSE](https://github.com/glideapps/glide-data-grid/blob/main/LICENSE); RevoGrid MIT — [LICENSE](https://github.com/revolist/revogrid/blob/main/LICENSE); TanStack Table MIT — [LICENSE](https://github.com/TanStack/table/blob/main/LICENSE); ShareDB MIT — [LICENSE](https://github.com/share/sharedb/blob/master/LICENSE); Univer Apache-2.0 — [LICENSE](https://github.com/dream-num/univer/blob/dev/LICENSE); Formula.js MIT — [LICENSE](https://github.com/formulajs/formulajs/blob/master/LICENSE)
- HyperFormula's `LICENSE.txt` on `master` now states the software is proprietary and usable only under a licence agreement with Handsoncode — [LICENSE.txt](https://github.com/handsontable/hyperformula/blob/master/LICENSE.txt)
- NocoDB SDK (`nocodb-sdk`, containing the jsep formula parser/validator) is under the Sustainable Use License — [nocodb-sdk package.json](https://github.com/nocodb/nocodb/blob/develop/packages/nocodb-sdk/package.json)
- APITable's widget SDK, core and datasheet packages are AGPL-3.0 — [datasheet package.json](https://github.com/apitable/apitable/blob/develop/packages/datasheet/package.json)

### Inferences
- If the new project's licence is permissive (MIT/Apache), only MIT/Apache inputs are usable: Teable `packages/*`, Baserow OSE (as design/grammar reference; code is Python), Grist core, Glide/RevoGrid/TanStack, ShareDB, Univer. AGPL sources (Teable apps, APITable, Plane, Twenty core) are usable only if the project itself is AGPL.
- Depending on Teable's v2 packages carries governance risk: they are unpublished, versioned 0.0.0, vendor-controlled, and Teable has already moved enterprise code out of tree; vendoring a pinned MIT snapshot is safer than tracking upstream.
- Earlier HyperFormula releases were GPLv3 (from memory); the current proprietary file means it should not be assumed open any more.

### Gaps
- API stability, documentation and test coverage of Teable v2 packages were not evaluated.
- Whether Teable's canvas grid has external dependencies that complicate extraction from `@teable/sdk` was not checked.

---

## 13. Comparison table

### Takeaway
No surveyed project is both fully open source and feature-complete for Notion-style databases in self-hosted mode; Grist core comes closest on licence breadth, Teable on reusable permissive TypeScript engine code, Baserow on a clean MIT core with the most views paywalled, and NocoDB has left open source.

### Cited Findings
Each cell summarises findings cited in sections 1–7; primary sources: [NocoDB LICENSE.md](https://github.com/nocodb/nocodb/blob/develop/LICENSE.md), [NocoDB editions](https://nocodb.com/docs/product-docs/cloud-enterprise-edition/community-vs-paid-editions), [Baserow LICENSE](https://github.com/baserow/baserow/blob/develop/LICENSE), [Baserow premium apps.py](https://github.com/baserow/baserow/blob/develop/premium/backend/src/baserow_premium/apps.py), [Teable LICENSE](https://github.com/teableio/teable/blob/develop/LICENSE), [Teable README](https://github.com/teableio/teable/blob/develop/README.md), [Grist README](https://github.com/gristlabs/grist-core/blob/main/README.md), [APITable LICENSING.md](https://github.com/apitable/apitable/blob/develop/LICENSING.md), [Plane pricing](https://plane.so/pricing), [Twenty LICENSE](https://github.com/twentyhq/twenty/blob/main/LICENSE).

| Project | Licence (Dec 2026) | Open-core boundary | Storage model | Formula approach | Real-time | Paywalled views/features when self-hosting | Self-host complexity |
|---|---|---|---|---|---|---|---|
| NocoDB | Sustainable Use License v1.0 (source-available, not OSI) since 2026-01-08/09; previously AGPL-3.0 | CE repo is downstream of a private repo; EE code absent (stubs) | Real SQL tables via knex (Postgres/MySQL/SQLite) + meta tables; can attach external DBs | jsep-based parser (with arrow/dot-path plugins) compiled to SQL per dialect | Enterprise only (CE socket is telemetry-only) | Timeline, Gantt, List views; personal views; dashboards; scripts; extensions; row/cell colouring; table/field permissions; realtime; SSO; audit; AI; sync; advanced forms; workflows limited to 2 per base | Low: one container with SQLite, or + Postgres/Redis |
| Baserow | MIT core; `premium/` and `enterprise/` proprietary (subscription needed in production) | In-repo directories, licence-key gated | One Postgres table per user table, `field_{id}` columns, dynamic Django models | ANTLR4 grammar → typed AST → Django expression → SQL; results stored in columns | Django Channels websockets, event broadcast + presence | Premium: Kanban, Calendar, Timeline, survey form, personal views, row comments, row colouring, AI field, JSON/XML/Excel export, chart widgets. Advanced/Enterprise: RBAC, teams, SSO, audit log, data sync, field permissions, advanced webhooks | Low–medium: all-in-one image, or ~9 services (Caddy, backend, frontend, 3 Celery, Postgres, Redis); Postgres only |
| Teable | Apps AGPL-3.0 + brand-protection term; `packages/*` MIT | Public repo = CE; official image carries closed EE unlocked by key | One Postgres table per user table (`dbTableName`/`dbFieldName`) + Prisma meta DB; PGlite option in v2 | ANTLR grammar (derived from Baserow) → PostgreSQL SQL; stored computed fields via outbox pipeline | ShareDB (OT) over websockets with Redis pub/sub | AI chat/fields/agents, app builder, SSO, authority matrix, admin panel; automation backend not in public source (exact list unconfirmed) | Low for standalone (app + Postgres + Redis); high for full AI platform (separate deployment stack / Kubernetes) |
| Grist | Apache-2.0 core; proprietary "full edition" extensions in default image | Separate closed extensions toggled in Admin Panel; free under US$1M funding | One SQLite file per document; whole doc in memory in Python engine and clients | Python formulas in sandbox (gVisor / Pyodide / macOS sandbox) with dependency graph | Single doc worker serialises actions and broadcasts over websocket | Automations, OIDC/SAML SSO (2026), OAuth apps, built-in MCP, new AI assistant, audit log streaming, admin controls, email notifications, Azure storage | Very low: single container, SQLite; optional Postgres/Redis/S3 |
| APITable | AGPL-3.0 (+ embedding licence for logo removal) | Enterprise self-hosted licence sold separately; low OSS activity | Changeset/snapshot documents (JSON in MySQL — from memory) | TypeScript evaluation in core package (from memory) | Custom OT | Not established | High: Next.js + NestJS + Java + several stores; 4 CPU / 8 GB recommended |
| Undb | AGPL-3.0, archived 2026-09-22 (moved to Teable) | n/a | n/a | n/a | n/a | n/a | n/a |
| Rowy | Apache-2.0 | n/a | Firestore (user's own GCP project) | Cloud-function code columns | Firestore listeners | n/a | Tied to Firebase/GCP |
| Plane | AGPL-3.0 CE; separately licensed commercial editions | Separate commercial edition | Django/Postgres work items (not user-defined tables) | n/a | Page real-time collaboration is paid | Wiki, realtime pages, publish (Pro); nested pages, automations, intake forms (Business); Databases (Enterprise); OIDC/SAML (Pro self-hosted) | Medium: multi-service compose or AIO image |
| Twenty | AGPL-3.0 with `@license Enterprise` files; MIT UI/SDK packages | Per-file enterprise markers in same repo | Metadata-driven custom objects as real Postgres tables (from memory) | n/a (CRM) | n/a | Enterprise-marked files (SSO etc.; not enumerated) | Medium |

### Inferences
- A fully open (not open-core) Notion clone would be differentiated mainly by offering, without keys: Kanban/Calendar/Timeline/List/Gallery views, row comments, personal views, row colouring, charts/dashboards, automations, forms with logic, real-time collaboration, OIDC/SAML and granular permissions — precisely the union of what the projects above hold back.
- Lowest-risk technical path suggested by this survey: real Postgres tables per database (Baserow/Teable pattern) with stored computed columns, a typed formula language with an interpreter plus SQL compilation for the pushdown subset, OT/CRDT ops shared with the page editor, and a canvas grid; candidate permissive inputs are Teable's MIT packages and Baserow's MIT grammar.

### Gaps
- Table cells marked "from memory" or "not established" need verification before being quoted in a final report.
- Self-hosted price points for Teable and Baserow per feature were only partially retrievable from the pricing pages.
