# syntax=docker/dockerfile:1
# The console: the built React app and a small Node server that signs people in, answers the
# sync server's query requests and passes /api and /zero through. Build from the repository
# root:  docker build -f apps/console/Dockerfile .

FROM ghcr.io/voidzero-dev/vite-plus:1.6.0 AS build
WORKDIR /app
COPY --chown=vp:vp package.json pnpm-lock.yaml pnpm-workspace.yaml .node-version ./
COPY --chown=vp:vp apps/chorus/package.json apps/chorus/
COPY --chown=vp:vp apps/console/package.json apps/console/
COPY --chown=vp:vp packages/agent/package.json packages/agent/
COPY --chown=vp:vp packages/core/package.json packages/core/
COPY --chown=vp:vp packages/speech/package.json packages/speech/
COPY --chown=vp:vp packages/conversations/package.json packages/conversations/
COPY --chown=vp:vp packages/host-discord/package.json packages/host-discord/
COPY --chown=vp:vp packages/host-web/package.json packages/host-web/
COPY --chown=vp:vp packages/ops/package.json packages/ops/
RUN vp install --frozen-lockfile --filter @chorus/console...
COPY --chown=vp:vp apps/console apps/console
# Row and protocol types shared with the runtime.
COPY --chown=vp:vp packages/ops/src packages/ops/src
COPY --chown=vp:vp packages/host-web/src packages/host-web/src
COPY --chown=vp:vp packages/core/src packages/core/src
# The app, then the server with its dependencies bundled in (no node_modules at run time).
RUN cd apps/console && vp build && vp build --ssr server/index.ts --outDir build/server
RUN cp "$(vp env which node | head -1)" /tmp/node

FROM debian:bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=3000 CONSOLE_DIST=/app/dist
RUN apt-get update && apt-get install -y --no-install-recommends libatomic1 \
  && rm -rf /var/lib/apt/lists/* && echo '{"type":"module"}' > package.json
COPY --from=build /tmp/node /usr/local/bin/node
COPY --from=build /app/apps/console/dist dist
# The server and the chunks it loads on demand.
COPY --from=build /app/apps/console/build/server server
USER nobody
EXPOSE 3000
CMD ["node", "server/index.js"]
