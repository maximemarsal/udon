# syntax=docker/dockerfile:1
# One image, one process, one port. Runs alone (embedded database in /data)
# or next to Postgres when DATABASE_URL is set (see docker-compose.yml).

FROM node:22-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable

FROM base AS build
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY e2e/package.json e2e/
RUN pnpm install --frozen-lockfile --filter "!@app/e2e"
COPY packages packages
COPY apps apps
RUN pnpm build

FROM base AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY e2e/package.json e2e/
RUN pnpm install --frozen-lockfile --prod --filter @app/server... && pnpm store prune
COPY --from=build /repo/apps/server/dist apps/server/dist
COPY --from=build /repo/apps/server/drizzle apps/server/drizzle
COPY --from=build /repo/apps/web/dist apps/web/dist
COPY LICENSE ./
LABEL org.opencontainers.image.title="Udon" org.opencontainers.image.licenses="AGPL-3.0-only"
# `udon backup`, `udon restore`: the same program, from `docker exec` or `docker run`.
RUN printf '#!/bin/sh\nexec node /app/apps/server/dist/index.js "$@"\n' > /usr/local/bin/udon && chmod +x /usr/local/bin/udon \
  && mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "apps/server/dist/index.js"]
