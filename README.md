<div align="center">

# Udon

**The fully open-source, self-hosted alternative to Notion.**
Docs, wikis and real databases, edited together in real time, on your own server.

No paid edition. No seat limit. No locked features. No license key.

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)
[![CI](https://github.com/maximemarsal/udon/actions/workflows/ci.yml/badge.svg)](https://github.com/maximemarsal/udon/actions/workflows/ci.yml)
[![GitHub stars](https://img.shields.io/github/stars/maximemarsal/udon?style=flat)](https://github.com/maximemarsal/udon/stargazers)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

[Quick start](#quick-start) · [Features](#features) · [Deploy](#deploy) · [Comparison](#how-udon-compares) · [Roadmap](#roadmap) · [Français](README.fr.md)

<img src="docs/images/page.png" alt="A Udon page with a callout, to-dos, an embedded database and a teammate's live cursor" width="900">

</div>

## Why Udon

Many "open-source" workspaces are open core: the code is on GitHub, and the parts a team needs (databases, permissions, two-factor sign-in, an API, more seats) sit behind a license key.

Udon is not open core. **Everything in this repository is AGPL-3.0, and everything we have built is in this repository.**

- **Free, whatever your team size.** There is no seat counter in the code.
- **One edition.** No `ee/` folder, no "Business" tier, no feature that asks for a key.
- **Easy to run.** One program, one port. Postgres is recommended for a team, and optional to get started: without it, Udon embeds its own database.
- **Your data stays yours.** It lives on your server, and one command backs up all of it to one file.
- **No lock-in.** Export pages to Markdown, HTML or PDF, and databases to CSV.

Udon was first designed for very small companies, which need a tool like this and rarely have someone to look after it.

> [!NOTE]
> Udon is young. The features below work and are covered by more than 400 automated tests, but the project has not yet had years of production use. Keep backups (it is [one command](docs/DEPLOYMENT.md#back-up)) and [tell us](https://github.com/maximemarsal/udon/issues) what breaks.

## Quick start

With Docker, Postgres included:

```bash
git clone https://github.com/maximemarsal/udon.git && cd udon && docker compose up -d
```

Open <http://localhost:3000>. The first person to sign up creates the workspace and becomes its owner. There is nothing to configure.

<details>
<summary><b>Without Docker</b> (Node 22+ and pnpm 9)</summary>

```bash
git clone https://github.com/maximemarsal/udon.git && cd udon
```

```bash
pnpm install && pnpm build && pnpm start
```

No database to install: Udon creates an embedded one.

</details>

## Features

### Databases

<table>
<tr>
<td width="50%"><img src="docs/images/board.png" alt="Kanban board view of a project database"></td>
<td width="50%"><img src="docs/images/timeline.png" alt="Timeline (Gantt) view of the same database"></td>
</tr>
</table>

- **8 views**: table, kanban board, calendar, timeline, gallery, list, chart and form. Forms can have a public link, so people can answer without an account.
- **22 property types**, including relations, rollups, formulas, status, people, files and buttons
- Nested filters, multiple sorts, grouping, column totals, linked views, row templates
- Sub-items, and dependencies that shift the tasks waiting on one that moved
- Automations: when a row is added or a value changes, fill in a property or notify people
- CSV import and export

### Pages and editor

- Block editor with a `/` menu, drag handles, Markdown shortcuts and Markdown paste
- Callouts, toggles, columns, tables, highlighted code, equations, files, bookmarks, embeds, table of contents
- **Synced blocks**: the same content in several pages, editable from any of them
- Nested pages, icons and covers, templates, favourites, backlinks, full-text search, trash, date reminders

### Working together

- Live collaboration with named cursors, in page text and in database cells
- Comments on a page or a passage, mentions, inbox
- Page history with authors, preview and restore
- **Five permission levels per page**, inherited by sub-pages, plus guests and read-only public links
- Several workspaces per instance, and open or closed teamspaces

### Running it

- Email and password or Google sign-in, with **two-factor authentication**
- [REST API](docs/API.md) with keys, and signed webhooks that are retried and delivered in order
- **Import from Notion**: pages, databases with their column types, relations, files and links
- One-command backup and restore, and an automatic copy before every upgrade that changes the database
- Files on disk or in any S3-compatible bucket; email through your own SMTP server
- Interface in English and French

## Deploy

| Where | How | Guide |
| --- | --- | --- |
| **Any VPS** | `docker compose up -d` behind Caddy or Nginx | [VPS guide](docs/DEPLOYMENT.md#on-a-vps-with-docker-compose) |
| **Railway** | Deploy from GitHub, then add Postgres and a volume | [Railway guide](docs/DEPLOYMENT.md#railway) |
| **Coolify** | Docker Compose resource from this repository | [Coolify guide](docs/DEPLOYMENT.md#coolify) |
| **One container** | Embedded database, for a trial or a very small team | [Single container](docs/DEPLOYMENT.md#a-single-container) |
| **No Docker** | Node 22 and pnpm | [Without Docker](docs/DEPLOYMENT.md#without-docker) |

### Railway in five steps

1. [New project](https://railway.com/new) → **Deploy from GitHub repo** → your fork of this repository. The included `railway.json` takes care of the build and the health check.
2. **+ New** → **Database** → **PostgreSQL**.
3. On the Udon service, add these **Variables**:
   ```
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   APP_URL=https://${{RAILWAY_PUBLIC_DOMAIN}}
   TRUST_PROXY=true
   RAILWAY_RUN_UID=0
   ```
4. Attach a **volume** to the service, mounted on `/data`.
5. **Settings** → **Networking** → **Generate Domain**, then open it.

Udon is free; Railway bills you for the resources it uses.

Every setting is optional and listed in the [deployment guide](docs/DEPLOYMENT.md#settings).

## How Udon compares

Self-hosting, as published by each project on **12 December 2026**:

| | Udon | Notion | AFFiNE | AppFlowy | Docmost |
| --- | --- | --- | --- | --- | --- |
| **Source code** | AGPL-3.0, all of it | Proprietary | MIT editor; source-available server | AGPL-3.0 apps; current server under a commercial license | AGPL-3.0 core; Enterprise folders |
| **Self-hosting** | ✅ | ❌ | ✅ | ✅ | ✅ |
| **Free self-hosted seats** | **Unlimited** | – | 10 per workspace | 1, plus 3 guest editors | No limit stated |
| **Paid edition** | **None** | Yes | Yes | Yes | Yes |
| **Offline, desktop and mobile apps** | ❌ Not yet | ✅ | ✅ | ✅ | See their site |
| **SAML / OIDC single sign-on** | ❌ Not yet | Paid plan | See their site | See their site | Paid plan |

The others are good products, several of them far more mature than Udon. **If you need offline work, native apps, a whiteboard or built-in AI today, pick one of them.** Pick Udon if you want documents and relational databases on your own server with nothing held back.

Sources, more detail, and Outline, Anytype and NocoDB: **[full comparison](docs/COMPARISON.md)**. Spotted a mistake? Open an issue and we will fix it.

## FAQ

**Is it really free?**
Yes, for any number of people, including at work. You pay only for the server you run it on.

**What does AGPL-3.0 mean for my company?**
Using Udon internally, even commercially, asks nothing of you. If you modify it and offer that modified version to others over a network, you must offer them your modified source code too. That keeps Udon, and its forks, open.

**Can I move my Notion workspace?**
Yes. Export it from Notion as "Markdown & CSV", then import the ZIP. A Notion export does not contain everything, so views, formulas and permissions need to be set up again.

**Is there a hosted version?**
No. Udon is made to be self-hosted.

## Roadmap

Planned: offline support, single sign-on, desktop and mobile apps, custom domains for published pages. The [detailed roadmap](docs/ROADMAP.md) (in French) lists what is done and how it was checked.

## Built with

TypeScript everywhere: React, [Tiptap](https://tiptap.dev) and [Yjs](https://yjs.dev) in the browser; Node, Hono, Drizzle and Postgres on the server. [Architecture notes](docs/ARCHITECTURE.md) (in French).

```bash
pnpm install && pnpm dev
```

starts everything on <http://localhost:5173>, with no database to set up.

## Contributing

Bug reports, translations, documentation and code are all welcome: start with the [contributing guide](CONTRIBUTING.md). There is no contributor license agreement: you keep the copyright on what you write. To report a vulnerability, see [SECURITY.md](SECURITY.md).

**If you think a workspace like this should exist without a paid edition, a ⭐ helps other people find it.**

## License

[AGPL-3.0](LICENSE), for all of the code.

<sub>Udon is an independent project. It is not affiliated with, endorsed by or sponsored by Notion Labs, Inc. or any other company named here. Notion, AFFiNE, AppFlowy, Docmost and the other names are trademarks of their respective owners, used only to identify and compare their products.</sub>
