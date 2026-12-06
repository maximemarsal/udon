# Deployment UX, licensing, sustainability and market viability of a 100% open-source, self-hostable Notion alternative (state as of 6 December 2026)

Provenance tags used on every finding:
- **[V]** verified in this session against the primary source (page fetched, raw file parsed, or GitHub API read on 2026-12-06).
- **[S]** taken from a search-result summary of the linked page; the page itself was not opened. Treat as probable, re-check before publishing.
- **[R]** recalled from prior knowledge (training data up to mid-2026); the URL is where the claim should be checked, it was NOT opened in this session.

No direct quotations are used; all source wording is paraphrased.

---

## 1. Deployment UX benchmarks: what "extremely easy to deploy" looks like, and the one-click channels

### Takeaway
The easiest self-hosted apps ship as one process with an embedded database and a first-run web setup (Memos: 1 container; PocketBase/Gitea/Vaultwarden: one binary or one image), while every existing Notion-class alternative needs at least 3 containers (app + Postgres + Redis) and the hardest ones need 11+ services and ~100 env vars. A Notion-class app that starts with `docker run` and zero mandatory configuration would be an outlier in its category, and that single-image shape is also what most one-click catalogues want.

### Cited Findings

**Measured container/env-var counts (compose and env files parsed on 2026-12-06):**
- Memos: 1 service in the official compose file. [V] — [usememos/memos compose.yaml](https://raw.githubusercontent.com/usememos/memos/main/scripts/compose.yaml)
- Umami: 2 services (app + database). [V] — [umami docker-compose.yml](https://raw.githubusercontent.com/umami-software/umami/master/docker-compose.yml)
- Plausible Community Edition: 3 services (app, Postgres, ClickHouse events DB). [V] — [plausible/community-edition compose.yml](https://raw.githubusercontent.com/plausible/community-edition/HEAD/compose.yml)
- Docmost: 3 services (docmost, postgres:18, redis:8); 37 variables in `.env.example`. [V] — [docmost docker-compose.yml](https://raw.githubusercontent.com/docmost/docmost/main/docker-compose.yml), [docmost .env.example](https://raw.githubusercontent.com/docmost/docmost/main/.env.example)
- Teable (standalone example): 3 services (app, db, cache). [V] — [teable standalone compose](https://raw.githubusercontent.com/teableio/teable/develop/dockers/examples/standalone/docker-compose.yaml)
- Immich: 4 services (server, machine-learning, redis, database). [V] — [immich docker-compose.yml](https://raw.githubusercontent.com/immich-app/immich/main/docker/docker-compose.yml)
- AFFiNE self-host: 4 services (affine, a separate migration job, redis, postgres). [V] — [AFFiNE selfhost compose.yml](https://raw.githubusercontent.com/toeverything/AFFiNE/canary/.docker/selfhost/compose.yml)
- Twenty CRM: 4 services (server, worker, db, redis). [V] — [twenty docker-compose.yml](https://raw.githubusercontent.com/twentyhq/twenty/main/packages/twenty-docker/docker-compose.yml)
- Supabase self-host: 11 services (studio, API gateway, auth, rest, realtime, storage, imgproxy, meta, functions, db, pooler); 72 active variables in `.env.example`. [V] — [supabase docker-compose.yml](https://raw.githubusercontent.com/supabase/supabase/master/docker/docker-compose.yml), [supabase .env.example](https://raw.githubusercontent.com/supabase/supabase/master/docker/.env.example)
- AppFlowy Cloud (legacy AGPL repo, now archived): 11 services (nginx, minio, postgres, redis, gotrue, appflowy_cloud, admin_frontend, ai, worker, search, web); 102 active variables in `deploy.env`. [V] — [AppFlowy-Cloud docker-compose.yml](https://raw.githubusercontent.com/AppFlowy-IO/AppFlowy-Cloud/main/docker-compose.yml), [AppFlowy-Cloud deploy.env](https://raw.githubusercontent.com/AppFlowy-IO/AppFlowy-Cloud/main/deploy.env)
- Plane (community compose): 13 services (web, space, admin, live, api, worker, beat-worker, migrator, db, redis, mq, minio, proxy). [V] — [plane community docker-compose.yml](https://raw.githubusercontent.com/makeplane/plane/preview/deployments/cli/community/docker-compose.yml)
- Outline: `.env.sample` contains 87 active variables. [V] — [outline .env.sample](https://raw.githubusercontent.com/outline/outline/main/.env.sample)

**Docmost install flow (the current "easy" reference in the category):**
- Three steps: download the compose file, replace `APP_URL`, `APP_SECRET` (≥32 chars; the app refuses to start with the default) and the Postgres password, then `docker compose up -d`; the workspace and first account are created on a web setup page. Default file storage is local disk (`/app/data/storage`); S3/Azure Blob are optional; SMTP is not stated as mandatory. Upgrade = pull new image + recreate container, after a manual database backup. [V] — [Docmost installation docs](https://docmost.com/docs/installation)

**Outline (the "hard" reference):**
- Requires Node, Postgres 14+, Redis 6+ and a 64-hex-char `SECRET_KEY`; local file storage on a volume is possible, so S3 is no longer strictly required; invitations/notifications fail without SMTP. [S] — [ossalt self-hosting guide Outline 2026](https://ossalt.com/guides/self-hosting-guide-outline-2026), [Railway Outline template](https://railway.com/deploy/outline-team-wiki.md)
- Outline has no built-in password login; self-hosters plug in an OIDC/SSO provider, which in practice means running Keycloak/Authentik as a second service to patch and back up. [S] — [livemy.app: self-host Outline 2026](https://livemy.app/blog/self-host-outline), [Elest.io Docmost vs Outline](https://blog.elest.io/docmost-vs-outline-which-self-hosted-notion-alternative-in-2026/)

**AppFlowy / AFFiNE self-host experience:**
- Third-party comparisons describe AppFlowy Cloud as complex to deploy and still maturing, and AFFiNE's self-hosted version as pre-1.0 and prone to breaking changes. [S] — [dev.to selfhostingsh AppFlowy vs AFFiNE](https://dev.to/selfhostingsh/appflowy-vs-affine-which-to-self-host-439k), [dev.to selfhostingsh Outline vs other Notion alternatives](https://dev.to/selfhostingsh/outline-vs-other-notion-alternatives-compared-4jgb)

**One-click channels and what they require:**
- Coolify: a one-click service is a normal Docker Compose file plus Coolify metadata and "magic" variables, an SVG logo, a PR to the Coolify repo and a matching docs PR; newer docs say the upstream project needs at least 1,000 GitHub stars to be accepted into the catalogue. [S] — [Coolify: adding a new service template](https://coolify.io/docs/get-started/contribute/service)
- Cloudron: apps are Docker images with a manifest (metadata, ports, addons) that must work with a read-only filesystem, platform-provided addons (database, mail, auth) and the platform backup/restore lifecycle. [S] — [Cloudron packaging docs](https://docs.cloudron.io/packaging/)
- YunoHost: packaging means a manifest plus install/upgrade/backup/restore scripts, and integration with the platform's NGINX, SSO/LDAP and Fail2Ban; packaging format v2 has been current since YunoHost 11.1 (2023). [S] — [YunoHost packaging docs](https://doc.yunohost.org/dev/packaging/)
- Umbrel: store rule is that the app must be fully operable from a browser, with no SSH, CLI, log scraping or manual file edits. [S] — [Umbrel app store packages (umbrel-apps)](https://docsearch.algolia.com/mcp/docs/repo/getumbrel/umbrel-apps)
- Railway: template authors receive 25% of the usage cost generated by deployments of their template, provided it is published, runs cleanly and is kept updated. [S] — [Railway open-source kickback](https://railway.com/open-source-kickback.md), [Railway templates kickback program](https://blog.railway.com/p/incentivized-templates)
- PikaPods: advertises a 20% revenue share with the upstream open-source developers "where possible" (older FAQ copies say 10–15%). [S] — [PikaPods homepage](https://www.pikapods.com/), [Vikunja forum thread on PikaPods revenue share](https://community.vikunja.io/t/consider-pikapods-revenue-sharing/4629)
- AI is now used to generate Cloudron packages, per an active Cloudron forum thread (title only seen). [S] — [Cloudron forum: packaging applications using AI](https://forum.cloudron.io/topic/14939/packaging-applications-for-cloudron-using-ai/15)

### Inferences
- Concrete "easy" techniques that recur in the best projects: (a) one image/binary, (b) embedded DB by default, (c) secrets auto-generated on first boot instead of mandatory env vars (Docmost still fails without a hand-made `APP_SECRET`), (d) first-run web wizard that creates the admin, (e) built-in email+password auth so no external IdP or SMTP is needed to start, (f) local-disk storage by default with S3 optional, (g) migrations run automatically at start-up inside the main process (AFFiNE needs a separate migration job container), (h) one data directory to back up.
- A bar the category has not met: every Notion-class competitor measured above needs ≥3 containers. "One container, zero required env vars, admin created in the browser" is a real and checkable differentiator.
- One artefact can feed most channels: a single image that writes only to one data directory satisfies Umbrel/CasaOS/Unraid-style catalogues and Cloudron's read-only-filesystem model; a compose file wrapping it satisfies Coolify/Dokploy; Railway/PikaPods add small revenue streams (25% / ~20%) that matter for a project with no paid edition.
- Coolify's 1,000-star threshold means the one-click catalogue is a consequence of traction, not a launch channel; day-one distribution has to be `docker run`, a compose snippet and a Railway/Render-style template the project publishes itself.
- YunoHost integrates apps with its own NGINX and LDAP/SSO, so an app that supports reverse-proxy sub-paths and LDAP/OIDC out of the box (i.e. SSO not paywalled) is easier to get packaged there than the open-core competitors.

### Gaps
- Not opened this session (recalled only, need verification): PocketBase as a single Go binary with embedded SQLite ([pocketbase.io/docs](https://pocketbase.io/docs/)); Vaultwarden as one container with SQLite default and optional MySQL/Postgres ([vaultwarden wiki](https://github.com/dani-garcia/vaultwarden/wiki)); Gitea/Forgejo as a single binary supporting SQLite/MySQL/Postgres ([Gitea database prep](https://docs.gitea.com/installation/database-prep)).
- Template requirements for Dokploy, CapRover one-click apps, Render blueprints (`render.yaml`), Fly.io, CasaOS, Unraid Community Apps, TrueNAS apps, Elestio and Helm were not researched; no sourced facts available.
- La Suite Docs' official compose example was not found at the guessed path, so its service count is unverified (recalled: Django backend, Next.js frontend, y-provider, Postgres, Redis, object storage and an OIDC provider are all required, i.e. a heavy deployment).
- No measurement of actual time-to-first-page or upgrade failure rates for any project; the counts above are proxies.

---

## 2. Can a Notion-class app run as ONE container (embedded SQLite/PGlite + local disk) and scale up to Postgres + S3 + Redis?

### Takeaway
Dual-mode (embedded DB by default, external services optional) is proven in adjacent categories but nobody in the Notion category does it; the documented cost is maintaining two SQL dialects (separate migrations, type differences, parity tests), which an embedded-Postgres approach (PGlite) can avoid at the price of a less battle-tested engine.

### Cited Findings
- All Notion-class projects measured require an external Postgres and Redis even for a single-user install (Docmost, AFFiNE, Teable; AppFlowy legacy adds MinIO, GoTrue, nginx). [V] — [docmost compose](https://raw.githubusercontent.com/docmost/docmost/main/docker-compose.yml), [AFFiNE compose](https://raw.githubusercontent.com/toeverything/AFFiNE/canary/.docker/selfhost/compose.yml), [AppFlowy-Cloud compose](https://raw.githubusercontent.com/AppFlowy-IO/AppFlowy-Cloud/main/docker-compose.yml)
- Memos proves the one-container pattern for a notes app (1 service in compose). [V] — [memos compose.yaml](https://raw.githubusercontent.com/usememos/memos/main/scripts/compose.yaml)
- Dialect pitfall: Atuin's maintainers note their Postgres migrations rely on Postgres data types that SQLite lacks, so one migration set cannot cover both engines. [S] — [atuin discussion #1161](https://fr.github.com/atuinsh/atuin/discussions/1161)
- Supabase's guidance when moving from SQLite to Postgres is to write fresh migrations because types behave differently (integer booleans, text dates). [S] — [Supabase KB: move from SQLite](https://supabase.com/kb/faqs/database/move-from-sqlite)
- A working mitigation pattern: one project keeps separate schema/migration folders per engine and runs the same behavioural test suite against both, using in-process PGlite so CI needs no database container. [S] — [QuestarrNG DATABASE.md](https://raw.githubusercontent.com/snapetech/QuestarrNG/main/docs/DATABASE.md)
- SigNoz published an account of adding Postgres because SQLite had become limiting for its self-hosted metadata store (title/summary only). [S] — [SigNoz: Breaking free from SQLite](https://signoz.io/blog/oss-improvements)
- Gitea is commonly run on SQLite for small/test setups and moved to Postgres beyond that. [S] — [botmonster: self-hosted databases 2026](https://botmonster.com/self-hosting/self-hosted-databases-postgres-sqlite-mariadb/)
- SQLite on network shares is a known hazard (WAL mode should be avoided there). [S] — [grimmory discussion #1499](https://github.forks.workers.dev/grimmory-tools/grimmory/discussions/1499)
- NocoDB publishes a dedicated migration guide for moving a self-hosted instance between database back-ends, evidence that the SQLite→Postgres path needs first-class tooling. [S] — [NocoDB migration guide](https://nocodb.com/docs/self-hosting/migration-guide)

### Inferences
- Technically feasible: nothing in a Notion-class feature set (block tree, typed database rows, full-text search, CRDT documents, attachments) requires a client-server database at small scale. In-process WebSocket collaboration (Yjs-style) needs Redis only when more than one app node must share document state; a single node can keep it in memory.
- The four pitfalls to design for from day one: (1) two dialects double migration and query-builder testing; user-defined database features (formulas, filters, JSON properties, full-text search) are exactly where SQLite and Postgres diverge most; (2) SQLite's single writer makes large imports and bulk edits block other writes; (3) backups of a live SQLite file must use the engine's online backup, not a file copy, and attachments must be captured consistently with the DB; (4) scale-up requires a tested, built-in "export from embedded → import into Postgres" command or users get stranded.
- Embedded Postgres (PGlite or a bundled Postgres process inside the image) is the alternative that keeps one dialect; the trade-off is that the default path then depends on a younger component, while "one image that contains Postgres" keeps a single dialect with boring technology at the cost of image size and RAM.
- Honest positioning: "one container" should be promised for small teams (tens of users); the docs should state a threshold at which Postgres + S3 + Redis is recommended.

### Gaps
- No source found on PGlite production readiness or its concurrency limits; the single search returned only compatibility descriptions.
- Unverified recollections that would be relevant: n8n defaulting to SQLite with Postgres for scale and having deprecated MySQL/MariaDB; Ghost supporting only MySQL 8 in production since v5 after dropping multi-DB support; Grist storing each document as its own SQLite file. None were checked this session.
- No data on how many concurrent editors a single-node SQLite-backed collaborative editor sustains.

---

## 3. Licensing: options, consequences and lessons from recent relicensing events

### Takeaway
AGPL-3.0 is the only mainstream OSI licence that both keeps every feature free and obliges a cloud vendor to publish its modifications; but the licence alone does not guarantee "free forever", because every recent rug-pull (AppFlowy, NocoDB, MinIO, HashiCorp, Redis, Elastic) was possible only because one company held all the copyright. The guarantee comes from AGPL plus distributed copyright (DCO, no CLA) and/or a foundation, plus a separately held trademark.

### Cited Findings

**What competitors in the category use today:**
- Docmost: core under AGPL-3.0; enterprise directories (`apps/server/src/ee`, `packages/ee`) under a separate Docmost Enterprise licence; a licence key unlocks paid features. [S/V] — [Docmost editions](https://docmost.com/docs/editions), [docmost repo](https://github.com/docmost/docmost)
- Outline: Business Source License 1.1; the additional use grant forbids using it for a competing document service; version 1.13.0 converts to Apache-2.0 on 2030-11-15. [V] — [outline LICENSE](https://raw.githubusercontent.com/outline/outline/main/LICENSE)
- AFFiNE: GitHub reports no standard licence; AFFiNE's own pages say the backend is under an Enterprise Edition licence (source readable, commercial agreement needed to modify/redistribute) while the editor is MIT. [V for API, S for licence description] — [GitHub API toeverything/AFFiNE](https://api.github.com/repos/toeverything/AFFiNE), [affine.pro/enterprise](https://affine.pro/enterprise)
- AppFlowy: the AGPL server repo (AppFlowy-Cloud) is archived and no longer used for self-host releases; self-hosters are directed to a commercial distribution built from a closed-source fork of the open core plus proprietary features, under a commercial licence agreement. The client repo is still AGPL-3.0. [V] — [AppFlowy-Cloud README](https://raw.githubusercontent.com/AppFlowy-IO/AppFlowy-Cloud/main/README.md), [GitHub API AppFlowy-IO/AppFlowy](https://api.github.com/repos/AppFlowy-IO/AppFlowy)
- NocoDB: moved from AGPL-3.0 to a "Sustainable Use License" on 9 January 2026 (from v0.301.0); internal use allowed for any organisation size, offering it as a hosted service to third parties requires a commercial licence; NocoDB itself states the licence is not OSI-approved. [S] — [NocoDB licence docs](https://nocodb.com/docs/self-hosting/license)
- La Suite Docs (French/German governments): MIT. [V] — [GitHub API suitenumerique/docs](https://api.github.com/repos/suitenumerique/docs)
- La Suite Docs' PDF/Docx export depends on BlockNote "XL" packages that are AGPL-3.0, an example of copyleft arriving through editor dependencies in an MIT project. [S] — [suitenumerique/docs README](https://raw.githubusercontent.com/suitenumerique/docs/HEAD/README.md)

**Relicensing events and what they show:**
- HashiCorp moved Terraform from MPL-2.0 to BSL in August 2023; the community forked the last MPL version as OpenTofu. [S] — [TechCrunch timeline of open-source companies going proprietary](https://techcrunch.com/2024/12/15/open-source-companies-that-go-proprietary-a-timeline/)
- Elastic added AGPL as an option in August 2024 next to ELv2/SSPL; Redis added AGPLv3 for Redis 8 on 1 May 2025 next to its source-available terms. Both are "added option" moves, not full returns. [S] — [The Register: Redis returns to open source with AGPL](https://www.theregister.com/2025/05/01/redis_returns_to_open_source/), [InfoWorld: Redis bets big on an open source return](https://infoworld.com/article/3975620/redis-bets-big-on-an-open-source-return.html)
- CHAOSS-based research found relicensing barely changed contributor numbers at Elasticsearch and Terraform because most contributions were already internal, whereas Valkey attracted many former Redis contributors and OpenTofu's contributors were all new. [S] — [The New Stack: what happens to relicensed projects and their forks](https://thenewstack.io/what-happens-to-relicensed-open-source-projects-and-their-forks/)
- MinIO: Apache → AGPL, then in 2025 removed the admin console and external IdP login (LDAP/OIDC) from the community edition, stopped publishing community Docker images/binaries in October 2025, and put the repo in maintenance mode on 3 December 2025; a community fork (OpenMaxIO) appeared. [S] — [Blocks & Files: MinIO removes management features](https://blocksandfiles.com/2025/06/19/minio-removes-management-features-from-basic-community-edition-object-storage-code/), [It's FOSS: MinIO moves away from open source](https://itsfoss.com/news/minio-moves-away-from-open-source/)
- Plausible moved from MIT to AGPL in October 2020 to stop companies reusing the code without contributing back; its self-hosted "Community Edition" now omits funnels, e-commerce revenue goals, SSO and the sites API, which a commentator described as open core. [S] — [Plausible: open source licenses](https://ingest.plausible.io/blog/open-source-licenses), [Plausible: community edition](https://ingest.plausible.io/blog/community-edition), [werd.io commentary](https://werd.io/introducing-plausible-community-edition/)
- Bitwarden (Oct–Nov 2024): a new internal SDK dependency carried a clause restricting use to Bitwarden-compatible applications; after community backlash the SDK was moved to plain GPLv3 so clients build from OSI-licensed code only. [S] — [The Register: Bitwarden switches SDK to GPL3](https://www.theregister.com/2024/11/04/bitwarden_gpls_password_manager/)
- Immich (FUTO-funded) stated in a June 2026 two-year review that it is still AGPL and still has no paid-only features. [S] — [Immich: FUTO two years later](https://immich.app/blog/futo-two-years-later)
- Commentary on re-relicensing (Riehle) and on licence-vs-project health (2026) exists but was not read. [S] — [Dirk Riehle: re-relicensing to open source explained](https://dirkriehle.com/2025/05/03/re-relicensing-to-open-source-explained/), [dev.to/osalt: when the OSS is alive but the licence isn't](https://dev.to/osalt/when-the-oss-is-alive-but-the-license-isnt-sentry-mongodb-elasticsearch-redis-may-2026-3ec6)

### Inferences
- Licence comparison for the stated goal ("every feature free forever, nobody can close it"):
  - MIT/Apache-2.0: maximum adoption (La Suite Docs' choice), but anyone, including a cloud vendor or a competitor, may ship a closed fork with extra features. Fails the "nobody can close it" goal; fine if public-sector adoption and embedding matter more.
  - MPL-2.0: file-level copyleft; closed additions in new files are allowed, so a proprietary "enterprise layer" by a third party is legal. Weak protection.
  - AGPL-3.0: modifications offered over a network must be published. Best fit. Costs: some corporate legal departments ban AGPL, and embedding the editor in proprietary products is blocked (which is also a potential dual-licensing revenue lever, but dual licensing needs a CLA and so reintroduces the trust problem).
  - BSL / FSL / ELv2 / SUL: not open source by OSI definition; they restrict hosting or competing use and would contradict the "100% open source" claim. These are what Outline and NocoDB use and what the project would be positioning against.
- The decisive lesson of 2023–2026 is structural, not textual: a single copyright holder can always relicense future versions. AppFlowy, NocoDB and MinIO all did so while under AGPL. A project that accepts outside contributions under DCO with no copyright assignment makes relicensing practically impossible once contributor count grows; a CLA keeps the door open and is read by the community as a warning sign.
- Credible commitments, in increasing strength: (1) written "no paid features, ever" pledge (Immich-style; only as good as the team); (2) AGPL + DCO, no CLA; (3) trademark and domain held by a neutral body (association, foundation, fiscal host) so that a fork cannot be starved and the maintainer cannot sell the brand with a licence change; (4) a foundation owning the company, as Zulip reports doing in 2026 (see section 4).
- Dependency audit matters: Notion-like editors are usually built on BlockNote/Tiptap/ProseMirror/Yjs; some advanced packages are AGPL or commercially licensed (as La Suite Docs found), which is compatible with an AGPL project but not with an MIT one.

### Gaps
- n8n's "fair-code"/Sustainable Use License history and Mattermost's 2025–2026 user-limit changes were not verified this session; only a forum thread title about a 250-user limit in Mattermost v11 was seen ([Mattermost forum](https://forum.mattermost.com/t/clarification-request-on-user-limits-max-250-user-server-v-11/25309)).
- Whether Docmost, AFFiNE or AppFlowy require a CLA from contributors was not checked.
- No OSI/FSF primary commentary was opened; the licence comparison above is analysis, not sourced legal opinion.
- Exact date of AppFlowy's switch to the closed commercial self-host distribution is not stated in its README.

---

## 4. Sustainability without open-core: how fully-FOSS projects fund themselves

### Takeaway
There are working precedents for "all features free" (Zulip, Immich, Mastodon, La Suite Docs), but each relies on something other than product revenue from self-hosters: a managed cloud plus support contracts (Zulip), a patron (Immich/FUTO), donations at large scale (Mastodon, ~€2.2M in 2024) or the state (DINUM/ZenDiS). Grants exist but are small (NLnet: typically up to €50k for a first proposal), and in this exact category the two VC-funded projects both ended up restricting self-hosting.

### Cited Findings
- Zulip: states that self-hosters get all features of the cloud product, including SAML, LDAP sync and advanced roles, with no open-core edition; it is funded through a company (Kandra Labs) selling cloud hosting and paid self-hosted plans whose additions are support/SLAs and services such as mobile push; a Zulip page reports that since May 2026 a Zulip Foundation fully owns Kandra Labs. [S] — [Zulip self-hosting](https://zulip.com/self-hosting/), [Zulip plans](https://zulip.com/plans/), [Zulip values](https://chat.zulip.com/values)
- Immich: joined FUTO in May 2024, team went full-time; stopped donations and introduced an optional paid "supporter" purchase that unlocks nothing; reported prices are about $99.99 per server and $24.99 per individual; in June 2026 the team said there are still no paid-only features and the licence is still AGPL. [S] — [Immich joins FUTO](https://immich.app/blog/immich-joins-futo), [Linuxiac: Immich introduces licensing](https://linuxiac.com/immich-introduces-licensing-in-the-latest-update/), [FUTO two years later](https://immich.app/blog/futo-two-years-later)
- Mastodon gGmbH: 2024 total revenue about €2.2M, of which €2.11M donations/contributions, up from €545K in 2023 (report published December 2025). [S] — [Mastodon annual report 2024](https://blog.joinmastodon.org/2025/12/annual-report-2024/)
- Plausible: bootstrapped, passed $1M ARR in 2022 from its hosted service; donations from self-hosters were only about $300/month before the Community Edition change (figure reported by a commentator). Older data, 2022–2024. [S] — [Plausible: open source SaaS](https://ingest.plausible.io/blog/open-source-saas), [werd.io](https://werd.io/introducing-plausible-community-edition/)
- Ghost: third-party trackers put ARR around $7–10M (one logs $9M in November 2025); not company-audited figures in these sources. [S] — [arr.club Ghost](https://www.arr.club/ghost/ghost-arr-surpass-7m), [Latka Ghost](https://getlatka.com/companies/ghost)
- NLnet / NGI Zero Commons Fund: 60 projects funded in one 2026 round; first proposals can request up to €50,000, larger amounts need prior completed NGI Zero work (aggregator-reported caps); calls recur roughly every two months (deadlines seen: 1 April, 1 June, 1 August, 3 November 2026). [S] — [NLnet: 60 new projects](https://nlnet.nl/news/2026/20260808-60-new-projects.html), [NLnet funding](https://nlnet.nl/funding.html), [NLnet call, deadline 3 Nov 2026](https://nlnet.nl/news/2026/20260903-call.html)
- Sovereign Tech Agency/Fund: targets open digital base technologies (infrastructure rather than end-user apps), excludes activities already publicly funded, and warns its decision timelines may slip by several months. [S] — [Sovereign Tech Fund](https://sovereign.tech/programs/fund)
- La Suite Docs: built jointly by France's DINUM and Germany's ZenDiS, MIT-licensed, self-hostable, with a free government-run instance; its own README positions it against Notion "without the databases". 17,023 GitHub stars on 2026-12-06. [S/V] — [suitenumerique/docs README](https://raw.githubusercontent.com/suitenumerique/docs/HEAD/README.md), [heise: government project develops free Notion alternative](https://heise.de/-10326755), [GitHub API](https://api.github.com/repos/suitenumerique/docs)
- openDesk (ZenDiS): roughly 100,000 public-administration workplaces equipped; Bundeswehr IT provider BWI signed a framework contract; since May 2026 private providers can sell it (B1 Systems maintenance, StackIT hosting); yet German open-source bodies say ZenDiS/openDesk receive only minimal federal funding and the 2027 budget draft shows no clear open-source push. [S] — [borncity: openDesk](https://borncity.com/news/opendesk-deutsche-antwort-auf-microsoft-erreicht-neue-stufe/), [OSOR: BWI adopts openDesk](https://interoperable-europe.ec.europa.eu/collection/open-source-observatory-osor/news/bwibundeswehr-chooses-open-source-adopting-opendesk), [heise: OSBA warning](https://heise.de/-10518946), [netzpolitik: Bundeshaushalt, kein Moos für Open Source](https://netzpolitik.org/2026/bundeshaushalt-kein-moos-fuer-open-source/)
- Hosting-partner revenue for upstreams: Railway 25% template kickback, PikaPods ~20% revenue share. [S] — [Railway kickback](https://railway.com/open-source-kickback.md), [PikaPods](https://www.pikapods.com/)
- VC-funded comparables in this category: AppFlowy raised a $6.4M seed led by OSS Capital (Nov 2023); AFFiNE raised about $8–10M (Oct 2023 round). Both now restrict self-hosting (1 seat / 10 seats, see section 6). [S] — [TechCrunch: AppFlowy](https://techcrunch.com/2023/11/20/appflowy-open-source-notion-alternative/), [FinSMEs: AFFiNE raises $8M](https://finsmes.com/2023/10/affine-raises-8m-in-pre-series-a-funding.html)
- Docmost's founder has said he intended from the start to build a business around the product, i.e. open-core was a deliberate design, not a later pivot. [S] — [Condia profile of Philip Okugbe](https://thecondia.com/philip-okugbe-docmost-founder-journey/)

### Inferences
- The realistic revenue stack for a no-paywall project, ordered by evidence: (1) official managed hosting (the Plausible/Zulip/Ghost engine; requires operating a SaaS, which is a second job); (2) paid support/SLA/migration contracts for organisations (Zulip's self-hosted plans); (3) optional supporter purchase à la Immich (works when the user base is large and emotionally invested; Immich has ~121k stars and a patron behind it); (4) hosting-partner revenue shares (small but passive); (5) grants (NLnet-size, tens of thousands of euros, one-off, suited to specific deliverables such as an importer, accessibility or E2EE); (6) donations (Plausible's ~$300/month from self-hosters shows these are negligible until the project is very large).
- AGPL makes model (1) defensible: a competitor hosting the software must publish its changes, so the official host competes on trust and operations rather than on withheld features.
- The public-sector sovereignty wave is real in adoption (openDesk ~100k seats) but thin in cash (ZenDiS funding complaints), and the governments already have their own MIT-licensed product (Docs) that deliberately lacks databases. This is both a threat (a free, state-backed competitor for the docs half) and the clearest gap (databases) and potential partnership/grant angle.
- Being candid: no fully-FOSS, all-features-free project in the docs+databases category has reached sustainability yet. The category's funded players chose or drifted to open-core. The plan must assume one to two years with little or no income.

### Gaps
- No sourced figures found for Penpot's funding, Codeberg e.V./Forgejo budgets, Open Collective or GitHub Sponsors income of comparable projects, Prototype Fund or EU NGI amounts beyond NLnet, or Sovereign Tech Agency grant sizes in 2026.
- Zulip's actual revenue and the terms of its 2026 foundation structure were not verified from a primary announcement.
- Ghost Foundation's own published revenue page was not opened; figures above are third-party trackers.
- No evidence found of a Notion-class tool receiving NLnet or Sovereign Tech funding.

---

## 5. Demand signals: Notion's scale, 2025–2026 friction, and interest in open-source alternatives

### Takeaway
Demand is large and visible (Notion: 100M+ users, >$500M revenue; four open-source alternatives above 40k stars; a state-built alternative at 17k stars in under three years), and Notion's 2025–2026 AI bundling and credit pricing created fresh cost friction. The unmet need most consistently visible in the sources is "real Notion-style databases + docs, self-hosted, without seat caps or an SSO paywall" — but direct community-thread evidence was not retrieved, so the strength of that need rests on product gaps and blog comparisons rather than counted user demand.

### Cited Findings
- Notion: over 100 million users (company figure, August 2024); annual revenue passed $500M in September 2025 (company-reported); $11B valuation in a $270M employee tender closed January 2026; Sacra estimates $865M ARR in July 2026 (unconfirmed estimate; Sacra pages are internally inconsistent on growth rate). [S] — [Sacra: Notion](https://sacra.com/c/notion/), [Sacra: Notion at $865M](https://sacra.com/research/notion-at-865m-year-growing-82-yoy/), [AI Magazine](https://aimagazine.com/news/notion-ai-agents-for-a-workspace-used-by-100-million-people)
- Notion says more than half of its ARR at end-2025 came from AI-enabled customers. [S] — [Sacra: Notion](https://sacra.com/c/notion/)
- May 2025: Notion removed the separate $10/month AI add-on for new customers and bundled full AI into the Business plan, raising Business from $15 to $20 per member per month; Free and Plus keep only trial-level AI. [S] — [Engadget](https://www.engadget.com/ai/notion-ai-can-transcribe-conversations-and-write-reports-but-itll-cost-you-130018464.html)
- 2026: Notion introduced usage-based AI credits ($10 per 1,000 credits, May 2026); after user complaints about agent/token consumption it said it would make token usage more efficient; in late November 2026 a pricing tracker recorded custom-agent pricing being replaced by 2,000 bundled credits per Business seat. [S] — [Tom's Guide](https://www.tomsguide.com/ai/notion-confirms-itll-make-ai-token-usage-more-efficient-following-community-feedback), [PricingSaaS diff 2026-W49](https://pricingsaas.com/companies/notion/diffs/2026W49), [Sacra: Notion](https://sacra.com/c/notion/)
- Access risk precedent: Notion cut off users in Russia on 9 September 2024 citing US sanctions; workspaces with Russia-linked billing were terminated, and API access from Russia was blocked. (2024 event; still documented on Notion's help site.) [S] — [Notion help: restrictions for customers based in Russia](https://www.notion.com/help/restrictions-for-customers-based-in-russia)
- GitHub stars on 2026-12-06 (API): AFFiNE 82,520; AppFlowy 80,055; NocoDB 65,696; Outline 41,493; Focalboard 26,578; Docmost 22,555; La Suite Docs 17,023; Anytype (TS client) 9,187; Colanode 5,245. [V] — [GitHub API AFFiNE](https://api.github.com/repos/toeverything/AFFiNE), [AppFlowy](https://api.github.com/repos/AppFlowy-IO/AppFlowy), [NocoDB](https://api.github.com/repos/nocodb/nocodb), [Outline](https://api.github.com/repos/outline/outline), [Docmost](https://api.github.com/repos/docmost/docmost), [La Suite Docs](https://api.github.com/repos/suitenumerique/docs), [Colanode](https://api.github.com/repos/colanode/colanode)
- Rounded star badges on the same day: n8n 213k, Immich 121k, Vaultwarden 72k, Coolify 68k, Memos 65k, Penpot 63k, PocketBase 62k, SiYuan 48k, Logseq 46k, Teable 22k, APITable 16k, Grist 12k. [V] — [shields.io badge, e.g. Immich](https://img.shields.io/github/stars/immich-app/immich.json)
- Docmost reached 16K stars and 1M Docker pulls within a year of launch, per a solo-founders newsletter. [S] — [Solo Founders newsletter](https://solofounders.beehiiv.com/p/solo-founders-5-docmost-turns-one-magicschool-makes-waves-at-iste-and-how-top-vcs-evaluate-solos)
- Product-gap evidence: comparisons call AppFlowy the closest to Notion's databases but hard to self-host; Docmost is described as a Confluence-style wiki rather than a Notion clone; Outline as a stable wiki without databases; La Suite Docs explicitly has no databases. [S] — [dev.to selfhostingsh comparison](https://dev.to/selfhostingsh/outline-vs-other-notion-alternatives-compared-4jgb), [suitenumerique/docs README](https://raw.githubusercontent.com/suitenumerique/docs/HEAD/README.md)
- Docmost's 2026 pricing page lists "Bases" (kanban, calendar, timeline) among paid Business-tier items, indicating database features are arriving in the category but possibly behind a paywall (the free-tier column could not be read). [V, partial] — [Docmost pricing](https://docmost.com/pricing)
- Small new entrants market themselves specifically on "no licence key, no seat limit" (Notara) and "no seat-based billing when self-hosted" (Alexandrie, MIT), showing the positioning is already being tried by micro-projects. [S] — [Notara](https://github.com/DnzzL/notara), [Alexandrie listing](https://www.opensourcealternatives.to/item/alexandrie)
- AlternativeTo ran a February 2026 news item about leaving Notion for open-source note-taking alternatives (title only). [S] — [AlternativeTo news](https://alternativeto.net/news/2026/2/ready-to-make-the-jump-from-notion-check-these-solid-open-source-note-taking-alternatives)

### Inferences
- Star counts show curiosity, not paying demand: ~80k stars each did not give AppFlowy or AFFiNE a business model that survives free self-hosting. The same audience is price-sensitive and hostile to paywalls, which is why they are attractive for adoption and poor for revenue.
- The feature combination nobody ships freely in late 2026: relational databases with multiple views + block docs + real-time collaboration + SSO + granular permissions, self-hosted, with no seat cap. AppFlowy had the closest feature set and withdrew it from open-source self-hosting; that leaves a vacancy rather than a crowded field.
- Notion's shift to AI credits makes "bring your own API key / local model" a concrete cost argument for teams, not just a privacy one.
- Sanctions-driven termination (Russia 2024) is a durable argument for self-hosting in jurisdictions worried about US export-control exposure; it fits the European sovereignty narrative.

### Gaps
- No r/selfhosted or Hacker News threads from 2025–2026 were retrieved; thread frequency and verbatim user complaints (import fidelity, offline, performance, API compatibility) are NOT evidenced here. Web search returned mostly SEO comparison blogs.
- No sourced information on Notion outages, account lockouts or data-residency complaints in 2025–2026 (recalled but unverified: Notion offers EU data residency only on higher tiers).
- Notion's current list prices were not checked on notion.com; several secondary sources conflict on dates and amounts.
- No market sizing for self-hosted knowledge tools; no survey data.

---

## 6. Complaints about open-core in this category (concrete examples)

### Takeaway
By late 2026 every prominent "open-source Notion alternative" restricts free self-hosting in some way: AppFlowy (closed-source server, 1 seat), AFFiNE (10 seats, non-OSS backend licence), Docmost (SSO, MFA, page permissions, AI/MCP, API keys paid at $6/seat with a 10-seat minimum), Outline (BSL), NocoDB (left AGPL in January 2026). This is the strongest factual support for the project's premise.

### Cited Findings
- AppFlowy: free self-hosted tier is one user seat per instance plus up to three guest editors; the open AGPL server repo is archived and unsupported; the supported self-host build is closed-source under a commercial licence. [V] — [AppFlowy-Cloud README](https://raw.githubusercontent.com/AppFlowy-IO/AppFlowy-Cloud/main/README.md)
- AppFlowy: a blog reports that connecting desktop/mobile apps to a self-hosted workspace requires a paid tier (about $6/month) even for one user; a forum user objected to self-hosters being charged for app access. [S] — [sumguy.com AppFlowy vs Notion](https://sumguy.com/appflowy-vs-notion/), [Cloudron forum AppFlowy thread](https://forum.cloudron.io/topic/6088/appflowy/59)
- AppFlowy's own forum hosts a critical thread about a transparency gap between its open-source promise and pricing/stability; an earlier official forum post had said self-hosting was free "as of now" with a possible future enterprise edition. [S] — [AppFlowy forum: transparency gap](https://forum.appflowy.com/t/from-open-source-promise-to-pricey-unstable-ambition-the-appflowy-transparency-gap/5018), [AppFlowy forum: self-hosting free as of now](https://forum.appflowy.com/t/self-hosting-is-completely-free-as-of-now-although-we-may-package-a-few-premium-features-into-a-self-hosting-enterprise-edition-in-the-future-if-you-dont-find-value-in-it-you-can-keep-using-the-community-edtion-for-free/2077)
- A dedicated page tracks whether AppFlowy is "really FOSS". [S] — [isitreallyfoss.com/projects/appflowy](https://isitreallyfoss.com/projects/appflowy)
- AFFiNE: each self-hosted workspace gets at most 10 seats without a licence; more requires a Team licence; blob-storage limits are said to still apply pending a promised change. [V] — [AFFiNE docs: basic user quota](https://docs.affine.pro/self-host-affine/features/basic-user-quota)
- AFFiNE: a GitHub issue discusses self-hosters editing the database to lift member limits. [S] — [AFFiNE issue #6641](https://github.com/toeverything/AFFiNE/issues/6641)
- Docmost: Business tier ($6 per seat/month billed annually, minimum 10 seats) lists SSO (SAML/OIDC/LDAP), MFA, page-level permissions, AI search/assistant and MCP, API keys, version history, Confluence importer, Bases and diagrams; Enterprise adds audit logs, SIEM, SCIM, air-gapped deployment. When a licence expires the instance falls back to the open-source feature set. [V; free-tier column unreadable] — [Docmost pricing](https://docmost.com/pricing), [Docmost editions](https://docmost.com/docs/editions)
- Third parties state Docmost's free edition has email/password login only. [S] — [Contabo: what is Docmost](https://contabo.com/blog/what-is-docmost/), [WZ-IT: Docmost community vs enterprise](https://wz-it.com/en/blog/docmost-community-vs-enterprise-edition/)
- Outline: BSL 1.1 with a no-competing-document-service clause (not OSI open source). [V] — [outline LICENSE](https://raw.githubusercontent.com/outline/outline/main/LICENSE)
- NocoDB: AGPL → Sustainable Use License on 9 January 2026; articles list alternatives for teams "rethinking the licence". [S] — [NocoDB licence](https://nocodb.com/docs/self-hosting/license), [Rework: NocoDB alternatives](https://resources.rework.com/tools/project-management/best-nocodb-alternatives)
- Plausible CE withholds SSO, funnels and the sites API from self-hosters. [S] — [Plausible: community edition](https://ingest.plausible.io/blog/community-edition)
- Adjacent categories show the same pattern in discussion titles: Plane users asking about future self-hosted restrictions; n8n self-hosted pricing feedback; Mattermost 250-user limit in v11. (Titles only.) [S] — [Plane discussion #1266](https://github.com/orgs/makeplane/discussions/1266), [n8n community: self-hosted pricing](https://community.n8n.io/t/feedback-self-hosted-pricing/22727), [Mattermost forum](https://forum.mattermost.com/t/clarification-request-on-user-limits-max-250-user-server-v-11/25309)
- MinIO removing OIDC/LDAP login and the admin UI from its community edition (2025) is the most-cited recent "features moved from OSS to enterprise" case. [S] — [Blocks & Files](https://blocksandfiles.com/2025/06/19/minio-removes-management-features-from-basic-community-edition-object-storage-code/)

### Inferences
- The recurring paywalled set is: SSO/OIDC/LDAP, MFA, page-level permissions, audit logs, API keys, AI, version history, importers, seat count, native-app access. A project that ships all of these free can express its differentiation as a single comparison table.
- The pattern also explains itself: these are the features organisations pay for. Giving them away removes the standard monetisation lever, which is why the sustainability plan in section 4 has to be decided before launch, not after.
- Counter-view to keep in mind: reactions on the Cloudron forum to AppFlowy's one-seat limit were mixed (solo users unaffected). Open-core frustration is concentrated in teams and organisations, i.e. those who need SSO and permissions.

### Gaps
- Which Docmost features are in the free edition could not be read from the pricing table (checkmarks lost); in particular whether Bases/diagrams/version history are free is unresolved.
- No verbatim Reddit/HN complaints retrieved; the evidence here is vendor documentation plus forum titles.
- AFFiNE Team licence price and AppFlowy's official current price table were not fetched.

---

## 7. Legal and brand risk: name, trade dress, API compatibility, importer

### Takeaway
Using "Notion" in the product name (e.g. "open-notion" / "OpenNotion") conflicts with Notion's published brand rules and a registered NOTION software trademark and is the one clearly avoidable legal risk; describing the product as a "Notion alternative" and importing users' own Notion exports is ordinary practice, while building on Notion's API is constrained by Developer Terms that reportedly forbid integrations that compete with or replicate Notion.

### Cited Findings
- Notion's brand guidance asks third parties not to put "Notion" in a company name, product name, domain name or social handle, and to lead with their own name plus a less prominent "works with Notion"-style phrase. Source is a search-engine reading of Notion's brand-usage pages and a third-party mirror; the official pages are JavaScript-rendered and returned no text when fetched. [S] — [Notion brand usage guidelines](https://notion.notion.site/Notion-s-brand-usage-guidelines-How-to-use-Notion-s-brand-in-your-marketing-689045e1761348f887a3c5c80295e00f), [mirror](https://notion-proxy.senuto.com/30a5510bc5644475a28844e427008bee)
- Notion's Trademark Usage Guidelines say its marks may be used only as approved in the brand guidelines or a written agreement, and that Notion can modify or revoke permission at its discretion. [S] — [Notion Trademark Usage Guidelines](https://notion.notion.site/Notion-Trademark-Usage-Guidelines-9826313c686a4f6e9d8a48347162714b)
- Notion Labs, Inc. holds a registered standard-character NOTION mark for software (filed 2018, registered 2020, reg. no. 5964558 per Justia) and multiple other filings. [S] — [Justia: NOTION 87923697](https://trademarks.justia.com/879/23/notion-87923697.html), [Justia: Notion Labs trademarks](https://trademarks.justia.com/owners/notion-labs-inc-3840058)
- A company named OpenNotion announced a name change on its blog; the reason is not visible in the snippet and no link to Notion Labs is established. [S] — [Owler: OpenNotion blog, name change](https://www.owler.com/reports/opennotion/opennotion-blog-we-ve-had-a-name-change-/1468008158727)
- Precedent for feature-name enforcement: in April 2025 Figma sent Lovable a cease-and-desist over the term "Dev Mode", which Figma had registered; it asked for the feature to be renamed and the term removed from UI and marketing; Lovable publicly refused, arguing the term is generic. [S] — [TechCrunch](https://techcrunch.com/2025/04/15/figma-sent-a-cease-and-desist-letter-to-lovable-over-the-term-dev-mode)
- Precedent for name enforcement against a compatible re-implementation: a macOS port using the Notepad++ name was to be renamed after the original author raised trademark concerns (2026). [S] — [Tom's Hardware](https://www.tomshardware.com/tech-industry/notepad-plus-plus-creator-threatens-legal-action-over-macos-port)
- Notion Developer Terms: copies found state that developers may not use the API to build an integration that competes with or substantially replicates Notion's services, and include a reverse-engineering restriction; two copies differ in wording, and Notion's changelog shows the terms were updated on 1 March 2022. [S] — [Notion Developer Terms](https://notion.notion.site/Developer-Terms-ba4131408d0844e08330da2cbb225c20), [ConductAtlas provision record](https://conductatlas.com/platform/notion/notion-terms-of-service/developer-terms/), [Notion developers changelog](https://developers.notion.com/changelog/updated-developers-terms)
- No documented takedown, DMCA notice or lawsuit by Notion against an open-source clone was found. AppFlowy, AFFiNE, Docmost and others have marketed themselves as Notion alternatives for years. [S] — [search result set incl. Korben on AppFlowy](https://korben.info/en/appflowy-free-open-source-notion-clone.html)

### Inferences (not legal advice)
- Name: "open-notion" as a working directory is harmless; as a public project name, repo name, domain or Docker image name it contradicts Notion's stated rules and uses a registered mark for identical goods, so a rename request would be hard to resist. Pick an unrelated name before the first public commit; renaming later breaks image names, URLs and SEO.
- Descriptive references ("open-source alternative to Notion", "imports Notion exports", "Notion-API-compatible") are the kind of referential use competitors make routinely; keep them in plain text, less prominent than the product's own name, with no Notion logo and no implication of endorsement.
- Trade dress: a block editor with slash commands, a sidebar tree and database views is now a common pattern across many products; the risk rises with pixel-level imitation (icon set, illustration style, typography, exact layout, marketing-site look). A distinct visual identity is cheap insurance.
- Importer: parsing the export archive a user downloads from their own Notion workspace touches no Notion API terms and is the low-risk path. An importer that calls the Notion API puts the calling integration under the Developer Terms; a public OAuth integration operated by a competing product is the exposed variant, because Notion can revoke it. Safer design: the user creates their own internal integration token and the import runs from the user's own server.
- Notion-API compatibility (re-implementing the same REST shapes on a different server): this does not use Notion's API at all, so the Developer Terms' API restrictions are not obviously triggered, but copying Notion's documentation text or SDK code would raise copyright issues. Write original docs and specs.
- The realistic enforcement risk is a cease-and-desist over naming or marketing, not litigation over functionality; no precedent of the latter was found in this category.

### Gaps
- Notion's official brand and trademark pages could not be read directly (client-rendered); the key rule is confirmed only through search snippets and a mirror. Must be re-read in a browser before relying on it.
- No source checked on API-copyright case law (Google v. Oracle in the US; SAS Institute v. World Programming in the EU) — recalled as relevant but not verified this session; a lawyer should confirm for the target jurisdictions.
- No information found on any Figma lookalike litigation (e.g. Motiff) or on how the Figma/Lovable dispute ended.
- Notion's general Terms of Service (reverse-engineering and scraping clauses) were not reviewed.

---

## 8. Reality check: comparable attempts, timelines, failure modes, and the effect of AI-assisted coding

### Takeaway
History says docs-only parity takes a strong solo developer about one to two years (Docmost) and docs + databases + collaboration takes funded teams three to five years and is still not done well in open source; projects die from maintainer withdrawal or business-model pivots rather than technical impossibility. AI coding tools clearly raise output for greenfield work, but the best controlled evidence (METR) is mixed for experienced developers on mature codebases, so they shorten the build more than they reduce the long-run maintenance burden.

### Cited Findings
- Outline: repo created May 2016; 41.5k stars; still a wiki without databases after ten years, under BSL. [V] — [GitHub API outline/outline](https://api.github.com/repos/outline/outline)
- AppFlowy: repo created June 2021; $6.4M seed (Nov 2023); by 2026 the self-host server is closed-source with a one-seat free tier. [V/S] — [GitHub API](https://api.github.com/repos/AppFlowy-IO/AppFlowy), [TechCrunch](https://techcrunch.com/2023/11/20/appflowy-open-source-notion-alternative/), [AppFlowy-Cloud README](https://raw.githubusercontent.com/AppFlowy-IO/AppFlowy-Cloud/main/README.md)
- AFFiNE: repo created July 2022; ~$8–10M raised; self-host still described as pre-1.0 in 2026 comparisons; 10-seat cap. [V/S] — [GitHub API](https://api.github.com/repos/toeverything/AFFiNE), [FinSMEs](https://finsmes.com/2023/10/affine-raises-8m-in-pre-series-a-funding.html), [dev.to comparison](https://dev.to/selfhostingsh/appflowy-vs-affine-which-to-self-host-439k)
- Docmost: repo created August 2023 by a solo founder without a traditional software-engineering background; public launch in 2024; 16K stars and 1M Docker pulls at its first anniversary; 22.5k stars in December 2026; database-like "Bases" appear on its 2026 pricing page, i.e. roughly three years after the first commit. [V/S] — [GitHub API](https://api.github.com/repos/docmost/docmost), [Condia profile](https://thecondia.com/philip-okugbe-docmost-founder-journey/), [Docmost pricing](https://docmost.com/pricing)
- La Suite Docs: repo created January 2024, state-funded team, 17k stars, still without databases by its own description. [V/S] — [GitHub API](https://api.github.com/repos/suitenumerique/docs), [README](https://raw.githubusercontent.com/suitenumerique/docs/HEAD/README.md)
- Colanode (local-first Slack + Notion alternative, Apache-2.0): repo created July 2024, Show HN in April 2025, 5.2k stars; last push to the repository was 3 April 2026, i.e. about eight months of inactivity as of 6 December 2026. [V] — [GitHub API colanode/colanode](https://api.github.com/repos/colanode/colanode), [Show HN](https://hn.svelte.dev/item/43780176)
- Focalboard (Mattermost Boards): Mattermost stopped staff review of pull requests on 15 September 2023 and removed Boards from its cloud on 28 September 2023; the standalone repo's README says it is unmaintained and asks for new maintainers; 26.6k stars did not prevent this. [S/V] — [Mattermost forum announcement](https://forum.mattermost.com/t/upcoming-product-changes-to-boards-and-various-plugins/16669), [focalboard README](https://cdn.jsdelivr.net/gh/mattermost-community/focalboard@main/README.md), [GitHub API](https://api.github.com/repos/mattermost-community/focalboard)
- A third party published a post about reviving Focalboard as a fork (title only). [S] — [fossys-boards blog](https://fossys-boards.pages.dev/blog/why-we-revived-focalboard)
- Notabase has 915 stars; APITable 16k (activity status not checked). [V] — [shields.io Notabase](https://img.shields.io/github/stars/churichard/notabase.json), [shields.io APITable](https://img.shields.io/github/stars/apitable/apitable.json)
- METR randomized trial (July 2025): 16 experienced open-source developers, 246 tasks on their own mature repos; with early-2025 AI tools they took 19% longer while believing they were ~20% faster. [S] — [METR study](https://metr.org/blog/2025-07-10-early-2025-ai-experienced-os-dev-study/), [arXiv 2507.09089](https://arxiv.org/pdf/2507.09089)
- METR follow-up (February 2026): for newly recruited developers the estimated effect was a 4% slowdown with a confidence interval from −15% to +9%; METR considers this a lower bound distorted by selection effects (developers unwilling to work without AI, and selective task submission) and says late-2025 AI likely did speed developers up. [S] — [METR uplift update](https://metr.org/blog/2026-02-24-uplift-update/)
- Self-reported 2026 solo builds with Claude Code: a ~20-feature AGPL monitoring tool in about two months; an ~80,000-line self-hosted open-source app in six weeks; about 107,000 lines across three SaaS products. Anecdotal, unaudited. [S] — [dev.to: 20-feature DevOps tool in 60 days](https://dev.to/benjy33000/i-shipped-a-20-feature-devops-tool-solo-in-60-days-using-claude-code-the-unfiltered-breakdown-3mb3), [dev.to: 80,000-line wine cellar app](https://dev.to/jagduvi1/how-i-built-an-80000-line-open-source-wine-cellar-app-in-6-weeks-with-claude-3fd), [dev.to: three live SaaS](https://dev.to/rikuq/claude-code-review-2026-from-zero-code-to-3-live-saas-203k)
- One practitioner account describes the human role in such builds as product owner and technical lead who defines scope, reviews output, runs tests and decides what ships. [S] — [dev.to: what "built it solo" means with AI](https://dev.to/ehermance/what-built-it-solo-actually-means-when-you-work-with-ai-52ih)

### Inferences
- Failure modes observed, in order of frequency: (1) sponsor loses interest (Focalboard); (2) business-model pivot closes the open version (AppFlowy, NocoDB, MinIO); (3) solo/small-team stall (Colanode's eight-month silence is consistent with this, though no announcement was checked); (4) perpetual pre-1.0 instability on the self-host path (AFFiNE). None failed because the features were impossible.
- The hard parts are not the first demo: they are real-time collaboration correctness, the database engine (formulas, relations, rollups, filtered views, performance on large tables), permissions that compose across pages/databases/rows, import fidelity, mobile/offline, and years of upgrades without data loss. These are review- and test-heavy, which is where AI assistance helps least and where METR-type evidence is weakest.
- AI changes feasibility mainly on breadth: a small team can now cover importers, integrations, packaging for many platforms, i18n and documentation that previously required headcount. It does not remove the need for an owner with strong architecture judgement, and it raises the risk of a large codebase few humans fully understand — a governance issue for an open-source project that wants outside contributors.
- A defensible scope estimate from the comparables: usable docs + basic databases + single-container deploy within 6–12 months for a small AI-assisted team is plausible; "Notion-class" (relations/rollups/formulas, granular permissions, robust import, mobile) is a multi-year commitment.

### Gaps
- No primary statement from Colanode about its status; inactivity inferred from repository push date only.
- APITable and Notabase histories (why they slowed) were not found; Baserow's star count is not meaningful because its main development moved between hosts.
- No controlled study of AI-assisted greenfield development by small teams was found; all positive accounts are self-reported.
- Team sizes at Outline, Docmost (current), AFFiNE and AppFlowy were not verified.

---

## 9. What positioning would be genuinely differentiated in 2026–2027?

### Takeaway
The evidence supports one clear, checkable position: "the Notion-class workspace where nothing is paywalled and nothing can be taken back" — AGPL with no CLA, SSO/permissions/audit/AI hooks free, docs + real databases, one container to run. It is differentiated today because every funded competitor has moved the other way; it makes sense only if the team accepts that income will come from hosting, support and grants rather than from the software, and treats deployment simplicity and governance as product features.

### Cited Findings
- Every major competitor restricts free self-hosting: AppFlowy 1 seat and closed server; AFFiNE 10 seats; Docmost paid SSO/MFA/permissions/AI/API keys; Outline BSL; NocoDB SUL. [V/S] — [AppFlowy-Cloud README](https://raw.githubusercontent.com/AppFlowy-IO/AppFlowy-Cloud/main/README.md), [AFFiNE quota docs](https://docs.affine.pro/self-host-affine/features/basic-user-quota), [Docmost pricing](https://docmost.com/pricing), [outline LICENSE](https://raw.githubusercontent.com/outline/outline/main/LICENSE), [NocoDB licence](https://nocodb.com/docs/self-hosting/license)
- The only fully permissive, all-free competitor (La Suite Docs, MIT, state-backed) has no databases and a heavier deployment. [S] — [suitenumerique/docs README](https://raw.githubusercontent.com/suitenumerique/docs/HEAD/README.md)
- No Notion-class project ships as a single container; minimum measured is three. [V] — [docmost compose](https://raw.githubusercontent.com/docmost/docmost/main/docker-compose.yml)
- Docmost sells AI search/assistant and MCP as paid Business features. [V] — [Docmost pricing](https://docmost.com/pricing)
- Notion has moved AI to bundled plans and metered credits. [S] — [Engadget](https://www.engadget.com/ai/notion-ai-can-transcribe-conversations-and-write-reports-but-itll-cost-you-130018464.html), [Sacra](https://sacra.com/c/notion/)
- Zulip and Immich demonstrate that an explicit "no open-core catch" promise can be a public brand asset. [S] — [Zulip self-hosting](https://zulip.com/self-hosting/), [Immich: FUTO two years later](https://immich.app/blog/futo-two-years-later)

### Inferences
- Differentiators ranked by how well the evidence supports them:
  1. **No paywall, structurally guaranteed** (AGPL-3.0, DCO not CLA, trademark held by a neutral entity, public "no enterprise edition" pledge). Strongest: directly answers the AppFlowy/NocoDB/MinIO pattern, and is verifiable by anyone.
  2. **SSO (OIDC/SAML/LDAP), MFA, page/row permissions, audit log, API keys all free.** This is precisely the list competitors charge for.
  3. **One-container deploy with zero required configuration**, optional Postgres/S3/Redis. Unique in the category on measured data.
  4. **Docs + real databases in one self-hosted tool.** The vacancy left by AppFlowy; the gap La Suite Docs admits.
  5. **AI as bring-your-own-key / local model, and an MCP server included free.** Counter-positions against Notion's credits and Docmost's paid AI/MCP tier; cheap to build relative to its marketing value.
  6. **Notion import from the user's export, plus a Notion-shaped API** for existing scripts. Valuable for switching costs; keep it technically independent of Notion's API to stay clear of the Developer Terms.
- What is NOT differentiated: being "an open-source Notion alternative" as such (at least eight exist), a block editor, real-time collaboration, or a canvas/whiteboard (AFFiNE's niche).
- Does it make sense? Candid assessment:
  - As a product gap: yes. The free, self-hostable, no-limits docs+databases slot is empty in December 2026 and the incumbents' moves have created visible resentment.
  - As a business: unproven. No all-features-free project in this category has reached sustainability; funded teams with ~80k stars pivoted to restrictions. A plan needs a named funding path (managed hosting and support contracts first; NLnet-scale grants for specific deliverables; hosting-partner revenue shares), or acceptance that it is a community/public-good project.
  - As an engineering bet: feasible for a focused small team for the first usable version; the database engine, permissions and long-term upgrade safety are the multi-year risks.
  - Main avoidable risk: the name. Do not ship with "Notion" in it.
  - Main strategic risk: Docmost (already popular, easy to deploy, adding Bases) or La Suite Docs (state-funded, MIT) adding the missing piece — free databases in the former's case would require a business-model change, which is unlikely; databases in the latter are a roadmap question not answered by the sources.
- A low-regret sequencing implied by the evidence: (1) choose a non-infringing name and AGPL + DCO before the first public commit; (2) ship single-container docs + basic databases + built-in auth with OIDC; (3) publish the "nothing paywalled" comparison table; (4) Notion export importer; (5) apply to NLnet for a scoped deliverable; (6) open managed hosting only once upgrades and backups are boring.

### Gaps
- No evidence gathered on willingness to pay for managed hosting or support of such a tool, nor on public-sector procurement interest beyond openDesk/La Suite.
- La Suite Docs' roadmap regarding databases is unknown.
- Whether an MCP server and BYO-key AI are already free in AFFiNE or others was not checked; only Docmost's paid placement is verified.
- This section is analysis built on sections 1–8; it has not been validated with users.
