# syntax=docker/dockerfile:1
# Clinic OS API: multi-stage, multi-arch (linux/arm64 for Oracle A1, linux/amd64 for CI).
# Build from the repo root:  docker build -f apps/api/Dockerfile -t clinic-os-api .

FROM node:22.23.5-bookworm-slim AS build
WORKDIR /repo
RUN corepack enable
# Workspace manifests first so the install layer caches.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/config/package.json packages/config/
COPY packages/schemas/package.json packages/schemas/
COPY packages/db/package.json packages/db/
COPY packages/station/package.json packages/station/
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter @clinic-os/app-api...
COPY packages/config packages/config
COPY packages/schemas packages/schemas
COPY packages/db packages/db
COPY packages/station packages/station
COPY apps/api apps/api
# Bundles hono + @hono/node-server into one file, so the runtime needs no node_modules.
RUN pnpm --filter @clinic-os/app-api build

FROM node:22.23.5-bookworm-slim AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/api/dist/server.js ./server.js
USER node
EXPOSE 8787
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.js"]
