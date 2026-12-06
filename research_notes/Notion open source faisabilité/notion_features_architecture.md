# Notion: complete feature surface and internal architecture (state as of December 2026)

Research date: 2026-12-06. Legend used throughout: **[NEW 25]** / **[NEW 26]** = feature first shipped in 2025 / 2026 according to Notion's release notes. "Background knowledge" = known to the researcher from pre-2026 material but NOT re-verified against a URL in this session (these items are confined to the Gaps sub-sections). Notion's release notes were read page by page from https://www.notion.com/releases (page 1, Dec 2026) back to https://www.notion.com/releases/page/9 (Feb 2023).

---

## A1. Editor: block types, inline elements, editing mechanics

### Takeaway
The public API block reference enumerates ~36 block types and is the best canonical inventory; the editor surface kept growing in 2026 (H4, tabs block, merged table cells, interactive HTML blocks, presentation mode). A clone needs roughly 35–40 block renderers plus a rich-text layer with overlapping annotations, mentions and inline comments.

### Cited Findings
**Block types (canonical list from the API)**
- The API `type` enum lists: `bookmark`, `breadcrumb`, `bulleted_list_item`, `callout`, `child_database`, `child_page`, `column`, `column_list`, `divider`, `embed`, `equation`, `file`, `heading_1`, `heading_2`, `heading_3`, `heading_4`, `image`, `link_preview`, `numbered_list_item`, `paragraph`, `pdf`, `quote`, `synced_block`, `table`, `table_row`, `table_of_contents`, `template`, `to_do`, `toggle`, `transcription`, `unsupported`, `video`; plus documented block objects `audio`, `code`, `meeting_notes` (the 2026-03-11 rename of `transcription`) and `tab` — [Notion API block reference](https://developers.notion.com/reference/block)
- Blocks the API cannot represent return `type: "unsupported"` with an informational `block_type` string; examples given are `form`, `button`, `drive` — i.e. these blocks exist in the product but not in the API — [Notion API block reference](https://developers.notion.com/reference/block)
- API restrictions that reveal internal complexity: `link_preview` is read-only; `synced_block` content cannot be updated through the API; `table_width` is fixed at creation; `template` block creation deprecated since 27 March 2023; `meeting_notes` needs dedicated endpoints — [Notion API block reference](https://developers.notion.com/reference/block)
- `mention` is a rich-text child object, not a block — [Notion API block reference](https://developers.notion.com/reference/block)

**Blocks/features added recently**
- **[NEW 26]** H4 headings, Tabs block (`/tabs`, split a page into tabbed sections), Presentation mode (any page becomes a fullscreen deck using dividers as slide separators; ⌘⌥P), AI image/chart/slide/diagram generation in-page — [Notion 3.4 part 1, 26 Mar 2026 and entries of 2, 9, 30 Mar 2026](https://www.notion.com/releases/page/4), [page 5](https://www.notion.com/releases/page/5)
- **[NEW 26]** Merge cells in simple tables (26 May 2026) — [Releases page 2](https://www.notion.com/releases/page/2)
- **[NEW 26]** Interactive HTML blocks built by agents (ROI calculators, quizzes, org charts) in Notion 3.6 (1 Jul 2026) — [Releases page 2](https://www.notion.com/releases/page/2)
- **[NEW 26]** High-contrast mode (30 Jul 2026) — [Releases page 2](https://www.notion.com/releases/page/2)
- **[NEW 25]** AI Meeting Notes block (captures and summarises conversations), Notion 2.51, 13 May 2025 — [Releases page 7](https://www.notion.com/releases/page/7)
- Charts as a block on any page via `/chart` (Aug 2024); custom emoji (Oct 2024); image cropping (Apr 2024); image links to pages/URLs (Aug 2024); floating table of contents and URL-paste-as-mention previews with favicon/author/title (Jun 2024) — [Releases page 7](https://www.notion.com/releases/page/7), [Releases page 8](https://www.notion.com/releases/page/8)
- Buttons (`/button`) shipped 23 Mar 2023; embeds from ~2,000 apps at the same time; "Format code" in code blocks (Sep 2023); Enter in a code block keeps indentation (Apr 2024) — [Releases page 9](https://www.notion.com/releases/page/9), [Releases page 8](https://www.notion.com/releases/page/8)

**Editing mechanics that follow from the data model**
- "Turn into" only changes the block's `type` attribute; properties and content are kept — [The data model behind Notion's flexibility](https://www.notion.com/blog/data-model-behind-notion)
- Indentation is structural, not presentational: indenting moves the block into the `content` array of the preceding sibling — [The data model behind Notion's flexibility](https://www.notion.com/blog/data-model-behind-notion)
- A page is itself a block; page blocks show their children on a new page instead of inline; toggles show children only when expanded — [The data model behind Notion's flexibility](https://www.notion.com/blog/data-model-behind-notion)
- A slash menu exists and is state-aware (it marks block options unavailable offline) — [Use pages offline](https://www.notion.com/help/use-pages-offline)
- Rich-text annotations are overlapping spans with per-type boundary behaviour: bold is "extendable" (typing at its end stays bold) while a hyperlink is not — [How Notion handles concurrent editing with CRDTs](https://www.notion.com/blog/how-notion-handles-concurrent-editing-with-crdts)
- Formula `style()` exposes the annotation vocabulary: bold, underline, italics, code, strikethrough, text colours and background colours — [Formula syntax help](https://www.notion.com/help/formula-syntax)
- @mentions cover people, dates, pages, and groups (group mentions with member list on hover added Apr 2023) — [Releases page 9](https://www.notion.com/releases/page/9)

### Inferences
- A parity editor needs ≈40 block types. About 25 are simple (text-like or media), but `synced_block`, `column_list`, `table`, `tab`, `child_database`, `button`, `meeting_notes`, HTML blocks and embeds each carry their own sub-system.
- Because the API itself cannot write synced blocks, buttons or forms, an importer built on Notion's API can never reach 100 % fidelity; a clone's "import from Notion" will be lossy for those blocks.

### Gaps
- Not re-verified by URL in this session (background knowledge, believed still accurate): toggle headings, "link to page" block, inline equations (KaTeX), Mermaid in code blocks, markdown-style typing shortcuts (`#`, `-`, `[]`, `>`, ``` ` ```), drag-and-drop handles, multi-block marquee selection, block colour/background, column resize, web bookmarks, file size limits per plan.
- The exact current slash-menu contents (several dozen entries including AI entries) were not captured.

---

## A2. Pages and workspace

### Takeaway
Workspace features are broad but individually conventional (nested pages, sidebar sections, teamspaces, history, trash/archive, templates, analytics, search, import/export, publishing). The expensive parts are import fidelity, public Sites with custom domains, and search that respects permissions.

### Cited Findings
**Navigation and organisation**
- Sidebar sections Favorites / Private / Shared / Teamspaces are reorderable (Apr 2024); a full-page **Library** with tabs for Teamspaces, Recents, Favorites, Private and Shared **[NEW 26]** (18 Feb 2026); redesigned opt-in sidebar with four tabs (pages, agent chats, meetings, notifications) **[NEW 26]** (Mar 2026) — [Releases page 8](https://www.notion.com/releases/page/8), [Releases page 5](https://www.notion.com/releases/page/5), [Releases page 4](https://www.notion.com/releases/page/4)
- Home (recent pages, tasks, trending) Feb 2024; Home with calendar Jun 2024; My Tasks view — [Releases page 8](https://www.notion.com/releases/page/8)
- Breadcrumb hover shows sibling pages incl. database pages **[NEW 26]** (24 Apr 2026); page hover previews (Nov 2023); side peek for page links (Apr 2023); desktop tab reordering and session restore (Apr 2024) — [Releases page 3](https://www.notion.com/releases/page/3), [Releases page 9](https://www.notion.com/releases/page/9), [Releases page 8](https://www.notion.com/releases/page/8)
- **[NEW 26]** Archive pages (27 Mar 2026): banner with who/when, hidden from search, sidebar and database views by default; archiving a parent archives sub-pages — [Releases page 4](https://www.notion.com/releases/page/4)
- Teamspaces have their own members and permission levels; default teamspaces are open to everyone except restricted members; a sub-page can be converted into a teamspace (Feb 2023) — [Sharing and permissions help](https://www.notion.com/help/sharing-and-permissions), [Releases page 9](https://www.notion.com/releases/page/9)
- Customisable page layouts for database pages (Oct 2024) — [Releases page 7](https://www.notion.com/releases/page/7)

**History, trash, verification, analytics**
- After every saved transaction the server schedules version-history snapshots — [The data model behind Notion's flexibility](https://www.notion.com/blog/data-model-behind-notion)
- 30-day page history is a Plus-plan feature (Jun 2024 pricing note) — [Releases page 8](https://www.notion.com/releases/page/8)
- **[NEW 26]** Upgraded version history for pages and databases with highlighted edits and attribution (Notion 3.8, 13 Oct 2026) — [Releases page 1](https://www.notion.com/releases)
- Databases carry an `in_trash` attribute (trash is a first-class state) — [API upgrade guide 2025-09-03](https://developers.notion.com/docs/upgrade-guide-2025-09-03)
- Wiki pages with "verified" status (Apr 2023); **[NEW 25]** page verification generalised, verified pages rank higher in search and get re-verification reminders (Mar 2025); a `verification` property type exists for wiki pages — [Releases page 9](https://www.notion.com/releases/page/9), [Releases page 7](https://www.notion.com/releases/page/7), [API property reference](https://developers.notion.com/reference/property-object)
- Page analytics (views, viewers, editors) and Enterprise workspace analytics since Feb 2023 — [Releases page 9](https://www.notion.com/releases/page/9)

**Search**
- "Quick Find" indexing is triggered after each saved transaction — [The data model behind Notion's flexibility](https://www.notion.com/blog/data-model-behind-notion)
- Search surfaces popular and verified pages with previews (Dec 2023); "Find in" scoping to an app or teamspace (Jun 2024); keyword shortcuts to jump to features (Oct 2024); in-page find handles hidden toggle/database content (Jun 2024) and accented characters (Jan 2026) — [Releases page 8](https://www.notion.com/releases/page/8), [Releases page 7](https://www.notion.com/releases/page/7), [Releases page 6](https://www.notion.com/releases/page/6)
- **[NEW 25]** All uploaded PDFs automatically searchable (May 2025) — [Releases page 7](https://www.notion.com/releases/page/7)
- "Hide in search" toggle for workspace-shared pages — [Sharing and permissions help](https://www.notion.com/help/sharing-and-permissions)

**Import / export**
- Importers: Evernote, Trello, Quip, Dropbox Paper, Hackpad, WorkFlowy, Confluence, Asana, Monday.com, Granola; files: Google Docs, Word, Excel-via-CSV, CSV, ZIP (up to 5 GB; DOCX, CSV, text, Markdown, HTML, XLSX/XLS, TSV/DSV, ODS, EPUB, OPML), HTML, Text & Markdown, PDF — [Import data into Notion](https://www.notion.com/help/import-data-into-notion)
- Documented fidelity losses: HTML H4+ become H3; PDF tables become simple tables and toggles/to-dos/code/callouts may be lost; Word comments/tracked changes/text boxes dropped; CSV import cannot create relations, rollups or formulas and never updates existing rows; Evernote unreliable past ~5,000 notes; ZIP with ~10,000+ files likely fails — [Import data into Notion](https://www.notion.com/help/import-data-into-notion)
- Option to include page comments in exports (Dec 2023); Enterprise "Disable Export" setting — [Releases page 8](https://www.notion.com/releases/page/8), [Sharing and permissions help](https://www.notion.com/help/sharing-and-permissions)
- **[NEW 26]** Markdown Content API to read and write pages as Markdown (Mar/May 2026) — [Releases page 4](https://www.notion.com/releases/page/4), [Releases page 2](https://www.notion.com/releases/page/2)

**Publishing**
- Notion Sites (Jun 2024): custom domains or notion.site URL, header, light/dark theme, favicon, SEO metadata, Google Analytics; personalised URLs (Oct 2024); Sites settings tab and SEO indexing on all plans (Dec 2023) — [Releases page 8](https://www.notion.com/releases/page/8), [Releases page 7](https://www.notion.com/releases/page/7)
- Share modes: only invited / everyone at workspace / anyone on the web with link (with link expiry); Enterprise can disable public links, sites and forms — [Sharing and permissions help](https://www.notion.com/help/sharing-and-permissions)
- **[NEW 26]** Share AI chats as read-only links (Apr 2026) — [Releases page 4](https://www.notion.com/releases/page/4)

**Templates / marketplace**
- Template gallery with 20k+ templates in-app (Jul 2024); Marketplace with native payments, analytics and reviews (Oct 2024); "Build with AI" one-click setups **[NEW 25]** (Feb 2025) — [Releases page 8](https://www.notion.com/releases/page/8), [Releases page 7](https://www.notion.com/releases/page/7)

### Inferences
- A self-hosted clone can skip Marketplace, Academy and seasonal cosmetics; Sites (custom domains + TLS + SEO) is a real hosting sub-product on its own.
- Notion's own importers are lossy and rate-limited, which signals that import fidelity is a long-tail problem even for Notion.

### Gaps
- Not re-verified by URL (background knowledge): backlinks panel, web clipper browser extension and mobile share sheet, export formats (PDF, HTML, Markdown & CSV, with sub-pages on higher plans), trash retention period (historically 30 days), page lock, page font/width/small-text options, page icons and covers (cover collections were confirmed: [Releases page 4](https://www.notion.com/releases/page/4)).
- The dedicated Confluence importer's capabilities were not opened (it has a separate help article).

---

## A3. Databases

### Takeaway
Databases are the largest and most intricate part of Notion: 24 property types, 11 view types (4 added in 2024–2026), nested filters, grouping/sub-grouping, sub-items, dependencies, automations, a typed formula language with lists and lambdas, three layers of permissions (page-level rules, "can create pages", column permissions), and since 2025 a database/data-source split allowing several schemas in one database.

### Cited Findings
**Property types (24)**
- Button, Checkbox, Created by, Created time, Date, Email, Files & media, Formula, Last edited by, Last edited time, Multi-select, Number, People, Phone number, Place, Relation, Rich text, Rollup, Select, Status, Title, Unique ID, URL, Verification — [API property reference](https://developers.notion.com/reference/property-object)
- Constraints: exactly one Title per data source; Unique ID prefix settable but numbers not writable; Status groups managed in-app; select/status option names unique case-insensitively and without commas; button actions are not exposed or triggerable by API — [API property reference](https://developers.notion.com/reference/property-object)
- **[NEW 25]** Place property and Map view (Notion 3.1, 17 Nov 2025) — [Releases page 6](https://www.notion.com/releases/page/6)
- Unique IDs (May 2023), database buttons (Feb 2024), comments on properties (Aug 2024), AI Autofill (May 2023; **[NEW 26]** continuous enrichment via Custom Agents, Apr 2026), rollup number formats **[NEW 26]** (27 Apr 2026) — [Releases page 9](https://www.notion.com/releases/page/9), [Releases page 8](https://www.notion.com/releases/page/8), [Releases page 7](https://www.notion.com/releases/page/7), [Releases page 3](https://www.notion.com/releases/page/3)

**Views**
- Table, Board, Timeline, Calendar, List, Gallery, Chart; forms connect to databases; linked views of another database — [Views, filters and sorts help](https://www.notion.com/help/views-filters-and-sorts)
- Charts (bar, line, pie/donut; Aug 2024); Forms (Oct 2024; conditional logic **[NEW 25]** Mar 2025; respondents restricted to own submissions Feb 2025); **[NEW 25]** Feed view (Jul 2025); **[NEW 25]** Map view (Nov 2025); **[NEW 26]** Dashboard view combining charts, KPIs and views (10 Mar 2026, Business/Enterprise) — [Releases page 7](https://www.notion.com/releases/page/7), [Releases page 6](https://www.notion.com/releases/page/6), [Releases page 5](https://www.notion.com/releases/page/5)
- **[NEW 25]** Tabbed layout putting multiple databases on one page (Mar 2025); **[NEW 26]** per-user tab display customisation (10 Apr 2026); weekly calendar view (Apr 2023); hide weekends (Feb 2024); freeze columns (Sep 2023); bulk row editing (Feb 2023); chart drill-down (Mar 2025) — [Releases page 7](https://www.notion.com/releases/page/7), [Releases page 3](https://www.notion.com/releases/page/3), [Releases page 9](https://www.notion.com/releases/page/9), [Releases page 8](https://www.notion.com/releases/page/8)

**Filters, sorts, grouping**
- Simple filters per property with "Save for everyone" vs personal; advanced filters with AND/OR groups nested up to three layers; multiple ordered sorts; group by any property with show/hide/sort/hide-empty; sub-grouping as a second layer; per-view property visibility; open-as side peek / centre peek / full page; in-database search — [Views, filters and sorts help](https://www.notion.com/help/views-filters-and-sorts)
- **[NEW 25]** Conditional colouring supports formulas, relations and rollups; filtering includes sub-items (Nov 2025) — [Releases page 6](https://www.notion.com/releases/page/6)

**Structure features**
- Task dependencies that shift dates automatically (Aug 2023); sprints (May 2023); sub-items with matching-filter display (Apr 2023) — [Releases page 9](https://www.notion.com/releases/page/9)
- Database templates with dynamic references `@me`, `@today`, `@now` (Sep 2023); recurring templates exist and do not trigger automations — [Releases page 9](https://www.notion.com/releases/page/9), [Database automations help](https://www.notion.com/help/database-automations)
- Database locking exists ("advanced filters available on locked databases for viewers", Jun 2024) — [Releases page 8](https://www.notion.com/releases/page/8)
- **[NEW 25]** "Databases makeover" (2.52, Jul 2025): property grouping, new property flow; CSV import with per-column type selection — [Releases page 7](https://www.notion.com/releases/page/7)
- **[NEW 26]** People Directory: pre-built database of workspace members, importable from HR systems (Jan 2026) — [Releases page 6](https://www.notion.com/releases/page/6)

**Automations**
- Triggers: page added; property edited (with edit-kind conditions); every {frequency}; combinable with any/all (all-of edits must land within ~3 s). Actions: edit property, add page to, edit pages in, send notification (≤20 people), send mail (Gmail), send webhook (HTTP POST), send Slack notification, define variables. Automations cannot trigger other automations and skip restricted pages; paid plans only — [Database automations help](https://www.notion.com/help/database-automations)
- Timeline: database automations Sep 2023; formula steps and email actions Oct 2024; webhook actions Dec 2024; **[NEW 25]** recurring automations Feb 2025 — [Releases page 9](https://www.notion.com/releases/page/9), [Releases page 7](https://www.notion.com/releases/page/7)

**Formulas 2.0 (shipped Sep 2023)**
- Types: text, text list, boolean, number, date, person, person list, page list (relations); rollup-dependent types — [Formula syntax help](https://www.notion.com/help/formula-syntax)
- ~95 built-ins: logic/text (`if`, `ifs`, `empty`, `length`, `substring`, `contains`, `test`, `match`, `replace`, `replaceAll`, `lower`, `upper`, `repeat`, `link`, `style`, `unstyle`, `format`, `trim`), math (`add` … `toNumber`), dates (`now`, `today`, `dateAdd`, `dateSubtract`, `dateBetween`, `dateRange`, `formatDate`, `parseDate`, …), people (`name`, `email`), lists (`at`, `first`, `last`, `slice`, `concat`, `sort`, `reverse`, `join`, `split`, `unique`, `includes`, `find`, `findIndex`, `filter`, `some`, `every`, `map`, `flat`), plus `id`, `let`, `lets` — [Formula syntax help](https://www.notion.com/help/formula-syntax)
- Lambdas use implicit `current` and `index`; relations are traversed inline, e.g. `prop("Tasks").filter(current.prop("Status") !== "Done")` — [Formula syntax help](https://www.notion.com/help/formula-syntax)
- **[NEW 25]** AI-written formulas (Sep 2025) — [Releases page 6](https://www.notion.com/releases/page/6)

**Permissions on databases**
- "Can edit content" (database pages only): edit pages/values but not structure, views, sorts or filters — [Sharing and permissions help](https://www.notion.com/help/sharing-and-permissions)
- **[NEW 25]** Database row (page-level) permissions shipped with Notion 3.0 on 18 Sep 2025 (announced "coming soon" Jul 2025), Business/Enterprise; rules are keyed on a Person or Created-by property, set on the source database only, and apply across all views including linked views; each data source can have its own rules — [Releases page 6](https://www.notion.com/releases/page/6), [Sharing and permissions help](https://www.notion.com/help/sharing-and-permissions)
- **[NEW 26]** "Can create pages" permission (5 Mar 2026): create rows without seeing existing ones — [Releases page 5](https://www.notion.com/releases/page/5)
- **[NEW 26]** Column permissions in databases (Notion 3.8, 13 Oct 2026) — [Releases page 1](https://www.notion.com/releases)

**Data sources / multi-source databases [NEW 25]**
- From API version 2025-09-03 a database is a container (`parent`, `title`, `is_inline`, `icon`, `cover`, `in_trash`) holding one or more **data sources**, each with its own schema; queries moved to `/v1/data_sources/:id/query`; relations reference `data_source_id`; databases can be parented by another database (wikis); new webhook events `data_source.*` — [API upgrade guide 2025-09-03](https://developers.notion.com/docs/upgrade-guide-2025-09-03)

**Synced databases**
- Synced databases were a Plus-plan feature in Jun 2024; Jira Sync upgraded Jul 2024; **[NEW 26]** Jira two-way edit on Enterprise (Jan 2026); **[NEW 26]** "sync any data source" through Workers (May 2026); **[NEW 26]** synced databases "reintroduced" starting with GitHub, Jira and Salesforce (13 Oct 2026) — [Releases page 8](https://www.notion.com/releases/page/8), [Releases page 6](https://www.notion.com/releases/page/6), [Releases page 2](https://www.notion.com/releases/page/2), [Releases page 1](https://www.notion.com/releases)

**Hard limits and performance cliffs**
- 250,000 rows per database (error at the limit); 500 properties per database; 2.5 MB of property data per page; 1.5 MB for the whole schema including select options and formula text; two-way relation back-references stop appearing after 10,000 references to the same page — [Optimize database load times and performance](https://www.notion.com/help/optimize-database-load-times-and-performance)
- Documented slow paths: sorting/filtering on title, text, formula or rollup properties; formulas that depend on other formulas or rollups; many inline databases on one page (each view "listens for updates") — [Optimize database load times and performance](https://www.notion.com/help/optimize-database-load-times-and-performance)

### Inferences
- "Parity" on databases means implementing a small relational engine with a typed expression language, incremental recomputation across relations, and per-row/per-column access control — closer to building Airtable than building a document editor.
- The 250k-row cap and the documented formula/rollup slow paths indicate that Notion itself has not solved large-table performance generally; a clone can adopt similar caps rather than aim higher.

### Gaps
- Footer calculations (sum/average/percent etc.), board column WIP, timeline table split, gallery card preview options, "load limit" per view, and relation "limit to 1 page" were not re-verified by URL (background knowledge).
- The exact semantics of column permissions (hide vs read-only) were not documented in the release note read.

---

## A4. Collaboration

### Takeaway
Collaboration covers real-time co-editing, comments/discussions, suggested edits, mentions, an inbox, six permission levels, groups, teamspaces, guests and enterprise controls. Importantly, Notion's own engineers state it "wasn't really collaborative" at the character level until its 2025 CRDT rollout.

### Cited Findings
- "Until 2025, Notion wasn't _really_ collaborative": each block was a record and the server applied last-write-wins, so concurrent edits to the same block could be "_completely lost_" — [How Notion handles concurrent editing with CRDTs](https://www.notion.com/blog/how-notion-handles-concurrent-editing-with-crdts)
- Presence is shown as avatars at the top of the page (faded when not currently viewing) — [Sharing and permissions help](https://www.notion.com/help/sharing-and-permissions)
- Suggested edits (accept/reject) shipped 29 Jul 2024 with a threaded Inbox; **[NEW 26]** agents can propose suggested edits (28 Aug 2026) — [Releases page 8](https://www.notion.com/releases/page/8), [Releases page 1](https://www.notion.com/releases)
- Comments: threads filterable by person/status (Apr 2024); comments on database entries without opening and on properties (2024); **[NEW 25]** page discussions consolidated view with bookmarks and grouped inbox notifications (14 Nov 2025) and emoji-reaction notifications; **[NEW 26]** mute discussion replies (8 Apr 2026) — [Releases page 8](https://www.notion.com/releases/page/8), [Releases page 6](https://www.notion.com/releases/page/6), [Releases page 4](https://www.notion.com/releases/page/4)
- Notifications: limited to @mentions and replies (Feb 2023); mobile notification actions (Feb 2024); Slack integration 2.0 (Apr 2023); **[NEW 26]** Notion notifications in Microsoft Teams (Oct 2026); **[NEW 26]** inbox catch-up by agent (Sep 2026) — [Releases page 9](https://www.notion.com/releases/page/9), [Releases page 1](https://www.notion.com/releases)
- Permission levels: Full access, Can edit, Can edit content (databases), Can create (databases, Business/Enterprise), Can comment, Can view; the broadest applicable grant wins — [Sharing and permissions help](https://www.notion.com/help/sharing-and-permissions)
- Guests need their own account and are limited per plan (up to 100 on Plus per the 2024 pricing note); "Can view" users can request edit access (Apr 2024); Share menu shows who has access (Feb 2025) — [Sharing and permissions help](https://www.notion.com/help/sharing-and-permissions), [Releases page 8](https://www.notion.com/releases/page/8), [Releases page 7](https://www.notion.com/releases/page/7)
- Enterprise/admin: audit log (incl. Custom Agent and MCP activity in 2026), SIEM and DLP integrations (Nov 2023), domain-user management, two-step verification (Apr 2023), passkeys **[NEW 25]** (Mar 2025), IP-address login restrictions **[NEW 25]** (Nov 2025), legal hold **[NEW 25]** (Jul 2025), unified admin console across workspaces **[NEW 25]** (Mar 2025), EU data residency **[NEW 25]** — [Releases page 2](https://www.notion.com/releases/page/2), [Releases page 9](https://www.notion.com/releases/page/9), [Releases page 7](https://www.notion.com/releases/page/7), [Releases page 6](https://www.notion.com/releases/page/6), [Enabling multi-region data systems at Notion](https://www.notion.com/blog/enabling-multi-region-data-systems-at-notion)

### Inferences
- Since the CRDT article lists presence and batched suggestions as future work for the CRDT layer, suggested edits and live cursors are evidently implemented outside the CRDT model today; a clone built on an off-the-shelf CRDT (e.g. Yjs awareness) would get cursor presence more cheaply than Notion did.

### Gaps
- SSO (SAML) and SCIM provisioning, reminders (`@remind`), and page-lock were not re-verified by URL in this session (background knowledge; long-standing Business/Enterprise features).
- Whether live in-block cursors of other users are shown in 2026 was not confirmed.

---

## A5. Platform: API, integrations, satellite apps, AI, clients, offline

### Takeaway
Around the core editor Notion now ships a developer platform (REST API, webhooks, Workers runtime, CLI, Agent SDK, MCP), three satellite apps (Calendar, Mail, Agents iOS), Forms, Sites, and a very large AI surface (agents, custom agents, skills, connectors, meeting notes/Notetaker). Since September 2025 most release notes are about AI agents.

### Cited Findings
**API and developer platform**
- REST API with blocks, pages, databases, data sources, search; **[NEW 25]** webhooks for integrations (Mar 2025) and public API endpoints 2× faster; **[NEW 25]** create pages from database templates via API (Nov 2025); **[NEW 26]** Markdown API, Meeting Notes API — [Releases page 7](https://www.notion.com/releases/page/7), [Releases page 6](https://www.notion.com/releases/page/6), [Releases page 3](https://www.notion.com/releases/page/3)
- **[NEW 26]** Notion Developer Platform (3.5, 13 May 2026): **Workers** (hosted runtime for custom code: sync data sources, agent tools, webhook triggers; billed in credits from 11 Aug 2026), **Notion CLI**, **Agent SDK**, **External Agents API**, workspace-scoped OAuth, personal access tokens, Developer Portal (moved into the app sidebar Aug 2026) — [Releases page 2](https://www.notion.com/releases/page/2), [Releases page 1](https://www.notion.com/releases)
- **[NEW 25]** Hosted Notion MCP server (Aug 2025, connect ChatGPT/Claude/Cursor); **[NEW 26]** MCP admin controls, memory sync, 150+ tools reachable by Notion Agents via MCP, Skills API (Oct 2026) — [Releases page 6](https://www.notion.com/releases/page/6), [Releases page 1](https://www.notion.com/releases)

**Satellite products**
- Notion Calendar (Jan 2024; Android Jul 2024; iCloud **[NEW 25]** Mar 2025; scheduling links; database-backed tasks **[NEW 25]** Aug 2025; two-way sync Nov 2025) — [Releases page 8](https://www.notion.com/releases/page/8), [Releases page 7](https://www.notion.com/releases/page/7), [Releases page 6](https://www.notion.com/releases/page/6)
- **[NEW 25]** Notion Mail (15 Apr 2025): AI auto-labelling, custom views, snippets, scheduling; iOS app Aug 2025; multi-account **[NEW 26]** Jan 2026 — [Releases page 7](https://www.notion.com/releases/page/7), [Releases page 6](https://www.notion.com/releases/page/6)
- Notion Forms (Oct 2024) — [Releases page 7](https://www.notion.com/releases/page/7)

**Notion AI**
- GA Feb 2023; Q&A Nov 2023; AI connectors from Sep 2024 (Slack, Google Drive, GitHub, Jira; later Teams, SharePoint, OneDrive, Gmail, Linear, Asana, Salesforce, Box, Outlook) — [Releases page 9](https://www.notion.com/releases/page/9), [Releases page 7](https://www.notion.com/releases/page/7), [Releases page 5](https://www.notion.com/releases/page/5)
- **[NEW 25]** AI Meeting Notes, Enterprise Search, Research mode, model chat (May 2025); **[NEW 25]** Notion 3.0 Agents (18 Sep 2025): multi-step work >20 min, memory, instructions page — [Releases page 7](https://www.notion.com/releases/page/7), [Releases page 6](https://www.notion.com/releases/page/6)
- **[NEW 26]** Custom Agents (3.3, 24 Feb 2026; trigger/schedule-driven, credit-billed from 4 May 2026; >21,000 created by early testers); Skills (Mar and Sep 2026); Plan Mode (May 2026); External Agents (Jul 2026); agents with their own computer and browser, 24-hour tasks, "Auto" model router, BYOK alpha (19 Oct 2026); Notion Notetaker (1 Dec 2026) — [Releases page 5](https://www.notion.com/releases/page/5), [Releases page 2](https://www.notion.com/releases/page/2), [Releases page 1](https://www.notion.com/releases)
- AI Q&A vector search has run since Nov 2023 and was migrated to turbopuffer from late 2024 — [Two years of vector search at Notion](https://www.notion.com/blog/two-years-of-vector-search-at-notion)

**Clients**
- Desktop (Mac/Windows), web, iOS, Android; **[NEW 26]** separate Notion Agents iOS app (8 Jul 2026); **[NEW 26]** new mobile home tab (May 2026); iOS Shortcuts (Dec 2024); Android Quick Note widget (Feb 2023) — [Releases page 2](https://www.notion.com/releases/page/2), [Releases page 3](https://www.notion.com/releases/page/3), [Releases page 7](https://www.notion.com/releases/page/7), [Releases page 9](https://www.notion.com/releases/page/9)

**Offline mode [NEW 25]**
- Shipped in Notion 2.53 on 19 Aug 2025: use and create pages offline on desktop and mobile with "the most essential blocks supported"; offline dashboard in Settings → Offline — [Releases page 6](https://www.notion.com/releases/page/6)
- Available on all plans but only in desktop and mobile apps (not in the browser); paid plans auto-download recents and favourites; sub-pages are not auto-downloaded; downloads are per device — [Use pages offline](https://www.notion.com/help/use-pages-offline)
- Databases offline: only the first 50 rows of the first view are downloaded automatically — [Use pages offline](https://www.notion.com/help/use-pages-offline)
- Not available offline: embeds, AI blocks, forms, buttons, sharing and permission changes — [Use pages offline](https://www.notion.com/help/use-pages-offline)

### Inferences
- More than half of Notion's 2026 release entries concern AI agents, credits and model selection. An open-source clone can treat AI as an optional, pluggable layer; it is not required for core parity but it is where Notion's investment now goes.
- Notion Calendar and Notion Mail are separate products (calendar client, email client) and each is comparable in size to an independent open-source project.

### Gaps
- Current plan pricing and AI credit prices were not collected.
- The current list of embed providers and link-preview integrations was not captured.

---

## A6. What appeared in 2025–2026 (consolidated)

### Takeaway
The two-year period added offline mode, a CRDT text layer, data sources, row/column permissions, four new database views, a tabs block and H4, plus a large agent/developer platform. The non-AI additions are the ones that matter for a clone's core scope.

### Cited Findings
- **2025** — Feb: Build with AI, recurring automations, share-menu access visibility. Mar: page verification, integration webhooks, forms conditional logic, tabbed multi-database layout, passkeys, admin console. Apr: Notion Mail. May: AI Meeting Notes, Enterprise Search, Research mode, PDF search. Jul: databases makeover, Feed view, CRDT text model deployed to production. Aug: Offline mode, hosted MCP, Mail on iOS. Sep: Notion 3.0 Agents, database row permissions, data-source API (2025-09-03), AI formulas. Nov: Notion 3.1 — Meetings tab, Map view + Place property, conditional colour on formulas/relations/rollups, IP restrictions, discussions view. Dec: agent builds forms — [Releases page 7](https://www.notion.com/releases/page/7), [Releases page 6](https://www.notion.com/releases/page/6), [How Notion handles concurrent editing with CRDTs](https://www.notion.com/blog/how-notion-handles-concurrent-editing-with-crdts), [API upgrade guide 2025-09-03](https://developers.notion.com/docs/upgrade-guide-2025-09-03)
- **2026** — Jan: 3.2 mobile AI, People Directory, Jira two-way sync. Feb: Library, 3.3 Custom Agents. Mar: presentation mode, "can create pages" permission, AI image generation, Dashboard view, custom AI skills, 3.4 (new sidebar, tabs block, H4, Markdown API), archive pages. Apr: mute discussions, shareable AI chats, desktop voice input, database tab customisation, rollup number formats, breadcrumb siblings, 28 % faster initial render. May: mobile home, Custom Agent admin controls, Plan Mode, 3.5 Developer Platform (Workers, CLI, Agent SDK, PATs), merged table cells. Jul: 3.6 External Agents, HTML blocks, Outlook; Agents iOS app; high-contrast mode. Aug: Developer Portal in sidebar, agent-suggested edits. Sep: 3.7 team Skills, model controls. Oct: 3.8 (MCP admin, Skills API, upgraded version history, column permissions, synced databases reintroduced), rebuilt Agents with own computer/browser. Dec: Notion Notetaker — [Releases page 6](https://www.notion.com/releases/page/6), [Releases page 5](https://www.notion.com/releases/page/5), [Releases page 4](https://www.notion.com/releases/page/4), [Releases page 3](https://www.notion.com/releases/page/3), [Releases page 2](https://www.notion.com/releases/page/2), [Releases page 1](https://www.notion.com/releases)

### Inferences
- Notion's surface is a moving target: roughly 60 dated release entries in the 12 months to December 2026. "Feature parity" must be defined against a frozen snapshot, otherwise a small team falls further behind every month.

### Gaps
- The Agents iOS app appears both as a 8 Jul 2026 entry and inside the 3.7 notes of 15 Sep 2026; the notes do not explain the duplication.

---

## B1. Data model: "everything is a block", transactions, permission inheritance

### Takeaway
Notion's core is a single generic record type (block) with `id`, `type`, `properties`, `content` (ordered child ids) and `parent` (upward pointer used for permissions), mutated through client-generated operations batched into atomic transactions. This is simple to copy; the difficulty lies in everything layered on top.

### Cited Findings
- Block fields: UUID v4 `id`; `properties` (e.g. `title`, `checked: [["No"]]`); `type`; `content` = ordered array of child block ids ("downward pointers"); `parent` = containing block id, "only used for permissions" — [The data model behind Notion's flexibility](https://www.notion.com/blog/data-model-behind-notion)
- `content` and `parent` "mirror each other (outside of a few edge cases we're working to clean up)" — [The data model behind Notion's flexibility](https://www.notion.com/blog/data-model-behind-notion)
- Permissions are inherited from ancestors up to the workspace root via `parent`; the upward pointer exists because blocks could historically appear in several content arrays (ambiguous inheritance) and because finding ancestors by scanning content arrays is inefficient — [The data model behind Notion's flexibility](https://www.notion.com/blog/data-model-behind-notion)
- Operations create or update one record (blocks, users, workspaces …); transactions batch operations that the server commits or rejects as a unit. Pressing Enter = create block op + insert-id-into-parent-content op in one transaction, applied locally first so the UI re-renders within milliseconds — [The data model behind Notion's flexibility](https://www.notion.com/blog/data-model-behind-notion)
- Server path: client POSTs JSON to `/saveTransactions`; server loads affected blocks and parents ("before"), applies operations ("after"), validates both for permissions and coherency, commits, then asynchronously schedules version-history snapshots, search indexing and MessageStore notifications — [The data model behind Notion's flexibility](https://www.notion.com/blog/data-model-behind-notion)
- Read path: `loadPageChunk` walks down the content tree from a page block and returns the records needed to render; worst case requires many database round-trips despite caching layers — [The data model behind Notion's flexibility](https://www.notion.com/blog/data-model-behind-notion)
- Since 2025 a database is a container over data sources that hold the schema; rows are pages whose parent is a data source — [API upgrade guide 2025-09-03](https://developers.notion.com/docs/upgrade-guide-2025-09-03)

### Inferences
- The model is a tree stored as an adjacency list with ordered child arrays; every structural edit touches two records (child and parent), which is why atomic multi-operation transactions are mandatory.
- Validating "before" and "after" permission states server-side for every transaction is the enforcement point a clone must replicate; client-side checks alone are insufficient.

### Gaps
- The article (2021) does not describe the internal schema of collections/views; no newer official description of the collection data model was found beyond the public API.

---

## B2. Storage and scaling

### Takeaway
Notion runs on application-sharded Postgres (480 logical shards by workspace id; 32 physical databases in 2021, 96 since 2023), a CDC data lake (Debezium → Kafka → Hudi/Spark → S3), Elasticsearch for lexical search and turbopuffer for vectors. None of this scale machinery is needed by a self-hosted clone; a single Postgres instance suffices for one organisation.

### Cited Findings
- Original sharding: 480 logical shards evenly distributed across 32 physical databases, partitioned by workspace id; 480 chosen for its many divisors — [Herding elephants: sharding Postgres at Notion](https://www.notion.com/blog/sharding-postgres-at-notion)
- 2023 re-shard: 32 → 96 machines, 15 → 5 logical schemas per machine, via Postgres logical replication, ~100 PgBouncer instances, dark-read verification, about one second of loading spinner at worst; shards had exceeded 90 % CPU at peak before and ran ~20 % after. The space shards hold blocks, comments and collections — [The Great Re-shard](https://www.notion.com/blog/the-great-re-shard)
- Data lake: Postgres → Debezium CDC → Kafka → Apache Hudi → S3, processed with Spark; replaced a setup of 480 Fivetran connectors — [Building and scaling Notion's data lake](https://www.notion.com/blog/building-and-scaling-notions-data-lake)
- Multi-region (US + EU since 2025; Japan and South Korea planned): workspace id is the routing key; regional Kafka, Spark/EMR, Elasticsearch and vector DB; central Airflow and Snowflake; Cloudflare Workers route client traffic by workspace — [Enabling multi-region data systems at Notion](https://www.notion.com/blog/enabling-multi-region-data-systems-at-notion)
- Lexical search still runs on Elasticsearch in August 2026; the offline reindexer was rebuilt on Spark writing Elasticsearch-native snapshots; full reindex dropped from "2+ weeks" to under 2 days, consistency from ~90 % to 100 %; direct API writes had plateaued around ~200K documents per second — [Rebuilding Notion's lexical search reindexer](https://www.notion.com/blog/rebuilding-notions-lexical-search-reindexer)
- Search documents are generated per block with "per-document permission resolution" at indexing time — [Rebuilding Notion's lexical search reindexer](https://www.notion.com/blog/rebuilding-notions-lexical-search-reindexer)
- Vector search: launched Nov 2023 on dedicated pod clusters, moved to a serverless offering in May 2024 (50 % cost cut), then to turbopuffer from late 2024 (60 % search cost cut; "multi billion object workload"); pages are chunked into "spans"; a DynamoDB "Page State" table stores per-span 64-bit xxHash values so only changed spans are re-embedded (70 % data-volume reduction); permissions are stored as metadata on every span and patched without re-embedding; embeddings now served on Ray/Anyscale; p50 query latency 50–70 ms — [Two years of vector search at Notion](https://www.notion.com/blog/two-years-of-vector-search-at-notion)

### Inferences
- For a self-hosted single-tenant deployment, Postgres (+ `pg_trgm`/full-text or a small Meilisearch/OpenSearch) and `pgvector` cover storage and search; Notion's sharding and data-lake work is a cost of multi-tenant SaaS scale, not of the product's features.
- The pattern "denormalise permissions onto each search document and patch on permission change" is the practical approach for permission-aware search, and it implies a fan-out job whenever a high-level page's sharing changes.

### Gaps
- No current public figure for total block count or database size was found (older posts cited tens of billions of blocks; not re-verified).
- Caching layers (Redis/memcached usage) were not described in the posts read; a post on "Observability for Notion's Redis queue" exists but was not opened.
- How search applies permissions at query time is not described in any post read.

---

## B3. Real-time sync and concurrent editing

### Takeaway
Historically Notion did **not** use OT or CRDTs: it used last-write-wins on whole block records, with a websocket fan-out of record versions. In July 2025 it deployed a custom rich-text CRDT (RGA sequence CRDT plus Peritext-style formatting) so that offline mode would not lose edits; non-text data still appears to be last-write-wins.

### Cited Findings
- Clients keep a long-lived WebSocket to **MessageStore** and subscribe to the records they render; after a save, the API notifies MessageStore, which pushes new record versions; clients whose cached version differs call `syncRecordValues` to fetch current data — [The data model behind Notion's flexibility](https://www.notion.com/blog/data-model-behind-notion)
- Pending transactions wait in a **TransactionQueue** persisted in IndexedDB or SQLite until the server accepts or rejects them; **RecordCache** is an LRU cache on SQLite/IndexedDB — [The data model behind Notion's flexibility](https://www.notion.com/blog/data-model-behind-notion)
- Before 2025: per-block last write wins; concurrent edits to the same block could be entirely lost; edits to different blocks did not conflict — [How Notion handles concurrent editing with CRDTs](https://www.notion.com/blog/how-notion-handles-concurrent-editing-with-crdts)
- New text model: "a classic sequence CRDT called Replicated Growable Array"; ids = session id + Lamport clock; tombstones for deletions; run-length encoding of character runs; rich-text operations "based on the Peritext algorithm" with anchors before/after item boundaries and overlapping annotations — [How Notion handles concurrent editing with CRDTs](https://www.notion.com/blog/how-notion-handles-concurrent-editing-with-crdts)
- Block split/merge is the Notion-specific hard part: each block holds a "text slice tree"; a stable "text instance" id survives splits; "search labels" (append `L`/`R` per split, prefix-matched) locate which blocks hold slices of an instance; the server must load "_all_ blocks that have _any_ slice from the relevant text instance"; compact label encoding improved storage efficiency fivefold — [How Notion handles concurrent editing with CRDTs](https://www.notion.com/blog/how-notion-handles-concurrent-editing-with-crdts)
- Deployed to production in July 2025; "we process millions of CRDT operations every minute"; described as "one of the largest CRDT deployments in the world"; 16 contributors acknowledged; presence and batched suggestions are future work — [How Notion handles concurrent editing with CRDTs](https://www.notion.com/blog/how-notion-handles-concurrent-editing-with-crdts)
- Pages marked available offline are "dynamically migrated to our new CRDT data model for conflict-resolution" — [How we made Notion available offline](https://www.notion.com/blog/how-we-made-notion-available-offline)
- Non-text conflicts remain single-winner: if two people change the same select property offline, only one change is saved — [Use pages offline](https://www.notion.com/help/use-pages-offline)

### Inferences
- The CRDT post covers only text inside blocks; block ordering, moves between parents and property values are not described as CRDTs, and the help text confirms single-winner semantics for properties. Notion is therefore a hybrid: CRDT for text, operation log with last-write-wins for structure and properties.
- No library is named and the design is tied to Notion's block-split semantics, so the implementation is very probably in-house. A clone starting today could use Yjs/Automerge/Loro for both text and tree, avoiding the multi-year retrofit Notion needed, but must still solve cross-block split/merge and tree-move cycles within the chosen library.
- Notion ran for roughly seven years (2018–2025) with last-write-wins per block and was commercially successful; character-level merging is not a prerequisite for an initial release.

### Gaps
- How concurrent block moves and potential cycles in the tree are resolved is not documented.
- The migration mechanics from legacy text to CRDT text ("dynamic migration") are not detailed; whether all pages or only offline-enabled pages are migrated as of late 2026 is unclear.
- No Hacker News thread with first-hand engineer comments on offline mode could be located in this session.

---

## B4. Offline mode

### Takeaway
Offline mode was Notion's most-requested feature "for many years" and shipped in August 2025 after the SQLite cache was turned from a best-effort cache into a guaranteed store, a per-page push channel was added and a CRDT text model was introduced. It remains limited: apps only (no browser), opt-in per page, first 50 rows of the first database view, several block types unavailable.

### Cited Findings
- "Offline Mode" was the #1 requested feature for many years; the block architecture forced solutions for reference tracking, background syncing and rich-text conflict resolution — [How we made Notion available offline](https://www.notion.com/blog/how-we-made-notion-available-offline)
- The previous SQLite cache was best-effort with no guarantee of which records were present; offline requires that "a page had to be fully usable without a network connection"; Notion refuses to open pages with missing data — [How we made Notion available offline](https://www.notion.com/blog/how-we-made-notion-available-offline)
- Tracking tables: `offline_page` (one row per offline page/database) and `offline_action` (one row per reason: `origin_page_id`, `from_page_id`, `impacted_page_id`, `type` such as `toggled` or `favorite`); a page is evicted only when its last reason disappears (reference counting) — [How we made Notion available offline](https://www.notion.com/blog/how-we-made-notion-available-offline)
- Sync: polling was rejected as unscalable; the server emits a message on a per-page channel whenever a batch of updates is applied; on reconnect the client compares `lastDownloadedTimestamp` with the server's `lastUpdatedTime` and refetches only newer pages — [How we made Notion available offline](https://www.notion.com/blog/how-we-made-notion-available-offline)
- Marking a database offline downloads up to 50 pages of the current view — [How we made Notion available offline](https://www.notion.com/blog/how-we-made-notion-available-offline)
- CEO Ivan Zhao attributed the delay to Notion's complex block database and the need for a conflict-resolution mechanism; the team tested thousands of features individually for offline behaviour — [Neowin, Aug 2025](https://www.neowin.net/amp/here-is-why-notion-took-so-long-to-implement-an-offline-mode-now-available/), [TechCrunch, 20 Aug 2025](https://techcrunch.com/2025/08/20/finally-notion-now-works-without-an-internet-connection/)
- Limits at end of 2026 per help centre: desktop and mobile apps only; sub-pages not auto-downloaded; per-device; embeds, AI blocks, forms, buttons, sharing unavailable; non-text conflicts keep only one change — [Use pages offline](https://www.notion.com/help/use-pages-offline)

### Inferences
- The hard part of offline in a block graph is completeness: a page references other records (child blocks, mentioned pages, users, collection schemas, relation targets) and all must be present. Notion solved this with explicit reference tracking rather than full-workspace replication.
- A clone designed local-first from day one (full local replica per workspace + CRDT) avoids the retrofit but takes on larger client storage, initial sync time and permission-revocation problems (data already on the device).
- Offline databases are effectively read/edit of a small cached slice; full offline query/filter/formula evaluation over large databases is still unsolved in Notion itself.

### Gaps
- Project duration and team size for offline mode are not stated by Notion. A third-party reviewer reports offline database behaviour does not always match the documentation ([Thomas Frank guide](https://thomasjfrank.com/notion-offline-mode-the-ultimate-guide/), not opened in detail).

---

## B5. Client stack

### Takeaway
One web codebase (React/TypeScript) drives browser, desktop and the mobile editor; SQLite is the client cache everywhere (WASM SQLite on OPFS in browsers since 2024). Mobile has been migrated screen by screen to native since 2019, and as of October 2026 the editor is only "reaching the end" of going native — about seven years in.

### Cited Findings
- Desktop and native mobile apps cache records in SQLite with a single-writer process; browsers use the WebAssembly build of SQLite persisted in OPFS (SyncAccessHandle Pool VFS) inside a Web Worker, coordinated by a SharedWorker that elects one active tab, with Comlink messaging and Web Locks — [How we sped up Notion in the browser with WASM SQLite](https://www.notion.com/blog/how-we-sped-up-notion-in-the-browser-with-wasm-sqlite)
- Result: page navigation 20 % faster in all modern browsers (33 % in India); problems on the way included cross-origin isolation requirements, data corruption from multi-tab writes ("multiple rows with the same ID but different content") and slower p95 on weak devices, fixed by racing SQLite against the network — [How we sped up Notion in the browser with WASM SQLite](https://www.notion.com/blog/how-we-sped-up-notion-in-the-browser-with-wasm-sqlite)
- Mobile began as Cordova/WebView wrappers; the native rewrite started in 2019 and proceeded incrementally; in December 2024 most screens were native but the editor was not; mobile team of 11 across iOS and Android; weekly releases with heavy feature-flag use — [The Pragmatic Engineer: Notion going native on iOS and Android](https://newsletter.pragmaticengineer.com/p/notion-going-native-on-ios-and-android)
- October 2026: Home then Search migrated to SwiftUI; "the migration has taken a few years"; app launch went from about 5 s to at least twice as fast; "I feel like we're reaching the end of it, where the editor ships natively" (Austin Louden) — [Apple Developer: Why Notion switched to SwiftUI](https://developer.apple.com/news/?id=tejokjnx)
- Android uses WebView Message Ports as the web↔native bridge — [Notion on Android is now more than twice as fast to launch](https://www.notion.com/blog/notion-on-android-is-now-more-than-twice-as-fast-to-launch)
- Recent performance releases: initial page render 28 % faster (Apr 2026); Windows pages open 27 % faster and Mac 11 % (Jan 2026); pages load 15 % faster (Nov 2025) — [Releases page 3](https://www.notion.com/releases/page/3), [Releases page 6](https://www.notion.com/releases/page/6)
- Code-quality tooling: custom ESLint "ratcheting" system — [How we evolve code: Notion's ratcheting system](https://www.notion.com/blog/how-we-evolved-our-code-notions-ratcheting-system-using-custom-eslint-rules)

### Inferences
- A clone that ships a web app plus Electron/Tauri wrappers and Capacitor/WebView mobile shells reproduces Notion's 2018–2020 architecture; that is viable but Notion's own experience (5-second mobile launch, years of native migration) shows mobile quality is where this shortcut hurts.
- Rich-text editing inside mobile WebViews (IME, selection handles, keyboard avoidance) is a known long tail; Notion has not finished escaping it after seven years.

### Gaps
- No official Notion source was found stating that the editor is a custom `contenteditable` implementation rather than ProseMirror/Slate; this is asserted only by third-party analyses ([TechAhead](https://techaheadcorp.com/blog/tech-stack-powering-notion-block-based-editor/), [techinterview.org](https://www.techinterview.org/post/3233474953/frontend-system-design-notion-block-editor/)) and should be treated as unverified. The CRDT post mentions Yjs only in a comparison with ProseMirror-based editors, which is consistent with Notion not using ProseMirror.
- Electron for the desktop app and React for the web app are widely reported but were not re-verified against a Notion URL in this session.

---

## B6. Formula engine and database query execution

### Takeaway
Publicly documented facts are limited to the language surface and hard limits; Notion has not published how or where views are computed. The documented cliffs (text/formula/rollup filters and sorts, chained formulas, 250k rows, 10k back-references) show the engine is sensitive to computed properties.

### Cited Findings
- Language surface: typed values including lists, people and pages; lambdas over lists; inline relation traversal with `current.prop(...)`; `let`/`lets` bindings; styled text output via `style()`/`link()` — [Formula syntax help](https://www.notion.com/help/formula-syntax)
- Formulas can be used as automation and button steps (Oct 2024) and for conditional colouring (Nov 2025) — [Releases page 7](https://www.notion.com/releases/page/7), [Releases page 6](https://www.notion.com/releases/page/6)
- The API validates formula expressions and returns `validation_error` for unparsable ones or references to missing properties; formula and rollup values are read-only and computed by Notion; some rollup functions cannot be computed through property-item retrieval — [API property reference](https://developers.notion.com/reference/property-object)
- Performance guidance and limits: filter on simple property types to "reduce the pages processed"; formulas depending on formulas/rollups are slower; each visible view "listens for updates"; 250,000 rows; 500 properties; 10,000 back-references — [Optimize database load times and performance](https://www.notion.com/help/optimize-database-load-times-and-performance)
- "Database info loads 15 % faster" (Oct 2024) and "faster loading for certain grouped database views" (Jun 2024) appear as discrete engineering releases — [Releases page 7](https://www.notion.com/releases/page/7), [Releases page 8](https://www.notion.com/releases/page/8)
- Relation and rollup values returned by the API may be empty or incomplete when the related database is not shared with the caller — [API property reference](https://developers.notion.com/reference/property-object)

### Inferences
- Since the public API computes formulas, rollups and filtered queries server-side, a server-side evaluator certainly exists; since offline pages render formulas and the client holds records in SQLite, a client-side evaluator very probably exists too. A clone needs the same engine in both places (shared TypeScript, or Rust→WASM) with identical semantics.
- Formulas that traverse relations make a row's value depend on other rows in other databases; correct live updates require dependency tracking and invalidation across databases, combined with per-viewer permissions (a rollup must not leak rows the viewer cannot see).

### Gaps
- Where filters, sorts and aggregations execute (client vs server), pagination strategy and any server-side materialisation of formula values are **not publicly documented**; no engineering post on the collection query engine was found.
- No published limit on formula nesting depth or relation hops was found.

---

## B7. Permissions

### Takeaway
Permissions inherit down the block tree through the parent pointer, can be overridden at any page, combine by "broadest access wins", and since 2025–2026 are extended with property-driven row rules, a create-only level and column permissions. They must be enforced consistently in transactions, search, vector search, relations, rollups, linked views, automations, the API and agents.

### Cited Findings
- Inheritance follows the `parent` pointer up to the workspace; each transaction is validated for permissions against before and after states — [The data model behind Notion's flexibility](https://www.notion.com/blog/data-model-behind-notion)
- Sub-pages inherit and can be changed individually; Notion applies the broadest access a user has through any grant (user, group, teamspace, workspace, link) — [Sharing and permissions help](https://www.notion.com/help/sharing-and-permissions)
- Moving a shared page to Private removes others' access to that page only; sub-page permissions remain unchanged — [Sharing and permissions help](https://www.notion.com/help/sharing-and-permissions)
- Leak paths acknowledged by Notion: an "anyone with link" page may become reachable when mentioned/linked from a more widely shared page, connected by a two-way relation, or nested inside one — [Sharing and permissions help](https://www.notion.com/help/sharing-and-permissions)
- Row-level rules: keyed on Person/Created-by properties; defined on the source database only; apply across linked views; do not by themselves let a user open the database (they need a linked view or form); per data source — [Sharing and permissions help](https://www.notion.com/help/sharing-and-permissions)
- Automations skip pages with restricted access — [Database automations help](https://www.notion.com/help/database-automations)
- Search: permissions resolved per document at indexing; vectors carry permission metadata per span, patched on change — [Rebuilding Notion's lexical search reindexer](https://www.notion.com/blog/rebuilding-notions-lexical-search-reindexer), [Two years of vector search at Notion](https://www.notion.com/blog/two-years-of-vector-search-at-notion)
- Row permissions took from "coming soon" (10 Jul 2025) to release (18 Sep 2025); column permissions arrived 13 Oct 2026 — [Releases page 7](https://www.notion.com/releases/page/7), [Releases page 6](https://www.notion.com/releases/page/6), [Releases page 1](https://www.notion.com/releases)

### Inferences
- Effective permission for (user, block) = union over all grants on the nearest ancestor that defines permissions, plus property-driven row rules, minus column restrictions. Computing this per record on every read, subscription push and search hit is the central performance problem; it needs caching keyed by "permission-defining ancestor" and invalidation on moves and share changes.
- Notion needed about eight years after launching databases to ship row-level and then column-level permissions, which indicates how invasive they are once views, rollups and search exist. A clone should design row/column access into the query engine from the start.

### Gaps
- Notion has not published how effective permissions are cached or materialised.
- How rollups and relations display values from rows the viewer cannot access (hidden, counted, or redacted) is not specified in the pages read.

---

## B8. Difficulty per feature area and the hardest problems

### Takeaway
About two-thirds of Notion's surface is moderate, well-trodden engineering; the remaining third (collaborative block editor with offline, database engine with formulas/rollups and fine-grained permissions, permission-aware search, mobile editing, import fidelity) is where Notion itself spent years. Ratings below are the researcher's assessment for a small open-source team, each tied to evidence above.

### Cited Findings
- Evidence anchors used for the ratings: last-write-wins until 2025 and a custom RGA+Peritext CRDT with block-split tracking ([CRDT post](https://www.notion.com/blog/how-notion-handles-concurrent-editing-with-crdts)); offline shipped Aug 2025 with 50-row and block-type limits ([offline help](https://www.notion.com/help/use-pages-offline)); mobile editor still not fully native in Oct 2026 after a 2019 start ([Apple Developer](https://developer.apple.com/news/?id=tejokjnx), [Pragmatic Engineer](https://newsletter.pragmaticengineer.com/p/notion-going-native-on-ios-and-android)); database limits and slow paths ([performance help](https://www.notion.com/help/optimize-database-load-times-and-performance)); lossy importers ([import help](https://www.notion.com/help/import-data-into-notion)); row permissions 2025 and column permissions 2026 ([releases](https://www.notion.com/releases)); WASM SQLite multi-tab corruption ([WASM SQLite post](https://www.notion.com/blog/how-we-sped-up-notion-in-the-browser-with-wasm-sqlite)); reindex formerly 2+ weeks ([reindexer post](https://www.notion.com/blog/rebuilding-notions-lexical-search-reindexer)).

### Inferences
**Difficulty ratings (trivial / moderate / hard / very hard) — researcher assessment**

| Area | Rating | One-line justification |
|---|---|---|
| Block data model, transactions, tree storage | Moderate | Fully documented design (id/type/properties/content/parent, atomic transactions); straightforward on one Postgres. |
| Basic text blocks, headings, lists, to-dos, quotes, callouts, dividers, code, equations | Moderate | Many block types but each is simple; open-source editor frameworks cover most. |
| Editor interaction quality (selection across blocks, drag-and-drop, slash menu, markdown shortcuts, turn-into, nesting, undo/redo) | Hard | Cross-block selection and structural indentation in `contenteditable` are a browser-quirk long tail; this is what users compare to Notion first. |
| Columns, simple tables (with merged cells), tabs block, toggles | Moderate–Hard | Nested containers interact with selection, drag-and-drop and CRDT tree moves. |
| Synced blocks | Hard | One subtree rendered in many pages with different permission contexts; even Notion's API cannot write them. |
| Media, files, PDFs, bookmarks, embeds, link previews | Moderate | Mostly storage and unfurling; breadth of providers is the cost. |
| Real-time co-editing (text + block tree) | Hard (with Yjs/Automerge) / Very hard (custom) | Notion needed a custom CRDT for cross-block splits; libraries reduce but do not remove tree-move and split/merge problems. |
| Offline mode | Very hard as a retrofit / Hard if local-first from day one | Requires guaranteed completeness of referenced records, background sync, conflict resolution; Notion still limits databases to 50 rows. |
| Comments, discussions, mentions, inbox, notifications | Moderate | Conventional, but anchoring comments to moving text ranges needs CRDT-relative positions. |
| Suggested edits | Hard | Track-changes over a block tree plus rich text; Notion shipped it in 2024 and lists batched suggestions as CRDT future work. |
| Page history / version restore | Moderate–Hard | Snapshots are easy; highlighted diffs with attribution across a tree (2026 upgrade) are harder. |
| Sidebar, nested pages, teamspaces, favourites, trash, archive, templates | Moderate | Standard CRUD and tree UI. |
| Permissions (inheritance, overrides, groups, guests, teamspaces, link sharing) | Hard | Union-of-grants along ancestor path must be enforced on every read, push, search hit and API call, with invalidation on moves. |
| Row-level and column-level database permissions | Very hard | Interacts with rollups, relations, linked views, formulas, search and automations; Notion shipped these only in 2025–2026. |
| Database properties and basic views (table, board, list, gallery, calendar) | Moderate–Hard | Large UI surface; virtualised tables and inline editing at scale. |
| Timeline with dependencies, charts, dashboards, feed, map, forms | Hard (breadth) | Each view is a mini-product; 11 view types in total. |
| Filters (nested groups), sorts, grouping/sub-grouping, calculations | Moderate–Hard | Needs a query planner that runs identically on client and server. |
| Relations, rollups, formulas 2.0 | Very hard | Typed language with lists, lambdas and cross-relation access, plus incremental recomputation and permission-aware evaluation. |
| Database automations, buttons, webhooks out | Moderate–Hard | Trigger/action engine with loop prevention, schedules and permissions. |
| Data sources / multi-source databases, linked databases | Hard | Schema-container split touches every database code path. |
| Search (full-text, filters, permission-aware) | Hard | Per-document permission denormalisation and re-fan-out on share changes; trivial only for single-user. |
| Import (Notion export, Confluence, Evernote, Markdown, HTML, CSV…) and export (Markdown, HTML, PDF, CSV) | Hard (long tail) | Notion's own importers document many fidelity losses and size limits. |
| Public sharing / Sites with custom domains, SEO | Moderate–Hard | Server-side rendering of block trees, TLS/domain automation, caching; operationally heavy for self-hosters. |
| Public API, webhooks, OAuth integrations | Moderate | Mechanical once the internal model is stable; large surface to keep compatible. |
| Synced databases (Jira/GitHub/Salesforce) | Hard | Two-way sync with external systems; Notion itself "reintroduced" them in Oct 2026. |
| Desktop apps | Moderate | Wrapper around the web app plus local SQLite. |
| Mobile apps with a good editor | Very hard | Notion started native work in 2019; editor still web-based or only just shipping natively in late 2026. |
| AI (writing, Q&A/RAG with permissions, autofill, meeting notes, agents, MCP) | Hard, open-ended | RAG must filter by permissions; agents and meeting transcription are separate products; can be made optional/pluggable. |
| Notion Calendar, Notion Mail | Very hard (separate products) | Full calendar and email clients; out of scope for core parity. |
| SSO/SCIM, audit log, admin console, legal hold, data residency | Moderate each, Hard in aggregate | Enterprise checklist items; each is known technology. |

**The ten hardest problems overall (researcher ranking)**
1. **Relations + rollups + formulas with live, permission-aware recomputation** — a database engine with cross-table dependencies, evaluated on both client and server.
2. **Collaborative rich text across a mutable block tree** — split/merge of blocks, moves, and cycles under concurrency; Notion built a custom RGA + Peritext system for this.
3. **Offline / local-first sync** — completeness of the referenced record graph, background refresh, permission revocation for data already on devices; still partial in Notion.
4. **Permission inheritance with overrides, row rules and column rules** — and enforcing it uniformly in subscriptions, search, linked views, rollups, automations and API.
5. **Database views at scale** — filter/sort/group over up to 250k rows with computed properties, virtualised rendering, incremental updates.
6. **Editor interaction fidelity** — cross-block selection, drag-and-drop, IME, undo/redo coherent with collaboration.
7. **Mobile editing** — WebView editors are slow and brittle; native editors are a multi-year effort.
8. **Permission-aware search (lexical and vector)** — index-time permission resolution and re-indexing on sharing changes.
9. **Import/export fidelity** — especially "import from Notion" given API gaps (synced blocks, buttons, forms unsupported) and export-format loss.
10. **Breadth and velocity** — ~40 block types, 24 property types, 11 views, automations, forms, sites, API, plus ~60 release entries per year; maintaining parity is a continuing cost, not a one-off build.

### Gaps
- Ratings are judgments, not measurements; no public data exists on engineer-months per Notion feature except the indirect calendar evidence in B9.

---

## B9. Size of Notion's engineering organisation and feature timelines (calibration)

### Takeaway
Reliable headcount data is thin: about 600 staff in December 2024 and about 1,000 in late 2025, with engineering plausibly 350–650 people. Calendar evidence is clearer: offline mode about seven years after it was first requested, native mobile editor seven years and counting, CRDT text in 2025, row permissions 2025, column permissions 2026.

### Cited Findings
- About 600 staff and a mobile team of 11 (iOS + Android) in December 2024 — [The Pragmatic Engineer](https://newsletter.pragmaticengineer.com/p/notion-going-native-on-ios-and-android)
- Third-party trackers disagree widely for 2026: Revelio Labs ≈3,160 (Jun 2026), Unify 1,920 total with a claimed 650 in engineering (internally inconsistent), Built In 389 "product + tech", Happierleads ≈600 — [Revelio Labs](https://www.reveliolabs.com/companies/notion-labs/employees/), [Unify](https://www.unifygtm.com/insights-headcount/notion), [Built In](https://www.builtinsf.com/company/notion/faq/stability-growth), [Happierleads](https://happierleads.com/companies/notion)
- Search-result summaries attribute "about 1,000 employees" to Forbes (Dec 2025) and CNBC (Sep 2025), alongside an $11B valuation (Dec 2025) and ARR above $500M (Sep 2025) / $600M (Dec 2025); Sacra estimates $865M ARR in Jul 2026. The primary articles were not opened — [Sacra](https://sacra.com/c/notion/), [Latka](https://getlatka.com/companies/notion), [Crypto Briefing](https://cryptobriefing.com/notion-30-percent-headcount-increase-ai-development/)
- More than 100 million users — [Apple Developer, 28 Oct 2026](https://developer.apple.com/news/?id=tejokjnx), [Notion: 100 million of you](https://www.notion.com/blog/100-million-of-you)
- Feature calendar: Formulas 2.0 and database automations Sep 2023; Notion Calendar Jan 2024; Sites Jun 2024; suggested edits Jul 2024; charts Aug 2024; forms Oct 2024; Mail Apr 2025; CRDT text Jul 2025; offline Aug 2025; row permissions Sep 2025; map view Nov 2025; dashboards Mar 2026; column permissions Oct 2026 — [Releases pages 1–9](https://www.notion.com/releases)
- Mobile native migration: begun 2019, editor still pending/just arriving Oct 2026 — [The Pragmatic Engineer](https://newsletter.pragmaticengineer.com/p/notion-going-native-on-ios-and-android), [Apple Developer](https://developer.apple.com/news/?id=tejokjnx)
- Infrastructure projects: lexical reindex previously needed 1–2 engineers for 2 weeks per run; CRDT project acknowledges 16 contributors — [Rebuilding Notion's lexical search reindexer](https://www.notion.com/blog/rebuilding-notions-lexical-search-reindexer), [CRDT post](https://www.notion.com/blog/how-notion-handles-concurrent-editing-with-crdts)
- A user-community post complains of a seven-year wait for offline — [Latenode community](https://community.latenode.com/t/its-been-7-years-since-notion-promised-offline-functionality-still-waiting/30000) (low-authority source)

### Inferences
- Order of magnitude: a company of several hundred engineers over roughly eight years (2018–2026) produced the current surface. Even discounting SaaS-scale infrastructure, AI and satellite apps, the core editor + databases + collaboration + permissions represents on the order of hundreds of engineer-years.
- Features Notion deferred longest (offline, character-level merge, row/column permissions, native mobile editor) are the ones that cut across the whole data model; these are the items a clone should decide on architecturally before writing feature code.
- A clone has advantages Notion lacked: mature CRDT libraries, block-editor frameworks, `pgvector`, and no multi-tenant scale requirement. These reduce infrastructure work substantially but not the product-surface work (views, formulas, permissions, mobile).

### Gaps
- No official Notion statement of engineering headcount for 2026 was found; all figures are third-party estimates of low to medium reliability.
- Notion does not publish project durations or team sizes for offline mode, formulas 2.0, or permissions.
