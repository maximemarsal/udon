# Security

Please do not report a vulnerability in a public issue.

Use GitHub's private reporting instead: [**Report a vulnerability**](https://github.com/maximemarsal/udon/security/advisories/new). Say which version (commit) you run, how to reproduce the problem and what it allows. We will reply there before anything is published.

Fixes go to the `main` branch, the only supported version: update with `git pull && docker compose up -d --build`.

When you run an instance, serve it over HTTPS, set `TRUST_PROXY=true` only behind a reverse proxy, and keep backups somewhere else than on the same server. See the [deployment guide](docs/DEPLOYMENT.md).
