# syntax=docker/dockerfile:1
# No build step: Node 26 runs the TypeScript sources directly (type stripping).

# --- deps: vp provisions the exact Node from .node-version and installs prod deps ---
FROM ghcr.io/voidzero-dev/vite-plus:1.6.0 AS deps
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
RUN vp install --frozen-lockfile --prod --filter @chorus/app...
RUN cp "$(vp env which node | head -1)" /tmp/node

# --- runtime: slim glibc image with just node, prod deps, and sources ---
FROM debian:bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production CHORUS_HOME=/data
RUN apt-get update && apt-get install -y --no-install-recommends libatomic1 ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /data /secrets/codex && chown -R nobody /data /secrets
COPY --from=deps /tmp/node /usr/local/bin/node
COPY --from=deps /app ./
COPY apps/chorus/src apps/chorus/src
COPY packages/agent/src packages/agent/src
COPY packages/core/src packages/core/src
COPY packages/speech/src packages/speech/src
COPY packages/conversations/src packages/conversations/src
COPY packages/host-discord/src packages/host-discord/src
COPY packages/host-web/src packages/host-web/src
COPY packages/ops/src packages/ops/src
# Fail the image build if the DAVE native binding can't load on this platform.
RUN cd packages/host-discord && node -e "import('@discordjs/voice').then(v => { const r = v.generateDependencyReport(); console.log(r); if (/davey: not found/.test(r)) process.exit(1); })"
# `codex` by name, for signing in with a ChatGPT plan by hand. The sign-in is kept under
# CODEX_HOME, on a volume the sandbox does not have.
COPY apps/chorus/bin/codex /usr/local/bin/codex
RUN codex --version
# The key the secret store encrypts with is made in SECRETS_DIR, on the same volume.
ENV CODEX_HOME=/secrets/codex \
    SECRETS_DIR=/secrets
USER nobody
VOLUME /data
VOLUME /secrets
CMD ["node", "apps/chorus/src/index.ts"]
