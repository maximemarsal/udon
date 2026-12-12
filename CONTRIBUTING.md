# Contributing to Udon

Thank you for your interest. *(Version française : [CONTRIBUTING.fr.md](CONTRIBUTING.fr.md).)*

Udon is a free (AGPL-3.0) workspace, first designed for very small companies: whatever is added must stay usable by them, with no configuration and no paid service.

## Good ways to start

- Report a bug or an unclear message, with the steps to reproduce it.
- Improve or translate the documentation. Several documents exist only in French: [API](docs/API.md), [architecture](docs/ARCHITECTURE.md) and [roadmap](docs/ROADMAP.md).
- For a large change, open an issue first so we can agree on the approach.

You can write in English or in French.

## Set up

You need Node 22 or later and pnpm 9.

```bash
pnpm install
```

```bash
pnpm dev
```

The interface is on http://localhost:5173 and the server on port 3000. Without `DATABASE_URL`, an embedded Postgres database is created in `apps/server/data`: there is nothing else to install.

## Before you open a pull request

```bash
pnpm typecheck
```

```bash
pnpm test
```

```bash
pnpm test:e2e
```

- Server tests run on the embedded database. Set `TEST_DATABASE_URL` to run them on a real Postgres (one empty database per test file).
- End-to-end tests build the application and have two people work in two windows. The first time, run `pnpm --filter @app/e2e exec playwright install chromium`, or use the Chrome already on your machine: `E2E_CHANNEL=chrome pnpm test:e2e`.
- A fix comes with the test that would have caught it. For a security rule, check that the test fails when the rule is removed.

## How the code is organised

- `packages/shared`: the data model and its reducer. An operation is defined once, and run both by the browser (to show it at once) and by the server (which has the final say). Every new operation goes through here.
- `apps/server`: API, synchronisation, permissions, files, search. Permissions are decided only on the server, in `permissions.ts` and `store.ts`; the browser just adapts the interface.
- `apps/web`: the React interface.

## Conventions

- Strict TypeScript, without `any`. Follow the style of the neighbouring files; the project does not use a formatter.
- Comments are in English and say why, not what.
- Interface texts are written in French in the code, inside `t("…")`, and translated to English in `apps/web/src/i18n/en.ts`. A test checks that every text has a translation and that every translation is used.
- Schema changes go through a Drizzle migration (`pnpm --filter @app/server db:generate`). Never edit a published migration: existing instances must upgrade without losing anything.
- No new dependency for what a few dozen lines do well. Every dependency must have a license compatible with AGPL-3.0.

## Vulnerabilities

Do not open a public issue: see [SECURITY.md](SECURITY.md).

## License

By contributing, you agree that your contribution is published under AGPL-3.0, like the rest of the project. There is no contributor license agreement: you keep your copyright.
