# syntax=docker/dockerfile:1
# Clinic OS API: multi-stage, multi-arch (linux/arm64 for Oracle A1, linux/amd64 for CI).
# Build from the repo root:  docker build -f apps/api/Dockerfile -t clinic-os-api .

FROM node:22.23.5-bookworm-slim AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# The API bundles the station, dock-sdk, db and every dock (T-006: docks/*, loaded through the
# generated registry apps/api/src/docks.gen.ts), so the whole packages/ and docks/ trees are copied.
COPY packages packages
COPY docks docks
COPY apps/api apps/api
RUN pnpm install --frozen-lockfile --filter @clinic-os/app-api...
# Bundles hono, @hono/node-server, postgres.js and the docks into one file: no runtime node_modules.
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
