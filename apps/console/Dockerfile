# syntax=docker/dockerfile:1
# The operations console: a static React app behind nginx, which also proxies /api to teno's
# operations API. Build from the repository root:  docker build -f apps/console/Dockerfile .

FROM ghcr.io/voidzero-dev/vite-plus:1.6.0 AS build
WORKDIR /app
COPY --chown=vp:vp package.json pnpm-lock.yaml pnpm-workspace.yaml .node-version ./
COPY --chown=vp:vp apps/teno/package.json apps/teno/
COPY --chown=vp:vp apps/console/package.json apps/console/
COPY --chown=vp:vp packages/agent/package.json packages/agent/
COPY --chown=vp:vp packages/core/package.json packages/core/
COPY --chown=vp:vp packages/speech/package.json packages/speech/
COPY --chown=vp:vp packages/conversations/package.json packages/conversations/
COPY --chown=vp:vp packages/host-discord/package.json packages/host-discord/
COPY --chown=vp:vp packages/ops/package.json packages/ops/
RUN vp install --frozen-lockfile --filter @teno/console...
COPY --chown=vp:vp apps/console apps/console
# The console folds events with the same reducer as the server.
COPY --chown=vp:vp packages/ops/src packages/ops/src
RUN cd apps/console && vp build

FROM nginx:1.29-alpine AS runtime
ENV OPS_URL=http://teno:8090
COPY apps/console/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/console/dist /usr/share/nginx/html
EXPOSE 80
