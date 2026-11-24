# The worker's sandbox: a real shell with the usual tools, the shared workspace, and the
# internet. It holds no secrets, and nothing in it is trusted by the runtime.
FROM node:26-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash build-essential ca-certificates curl file gh git iptables jq less openssh-client \
    procps python3 python3-pip python3-venv ripgrep tini unzip util-linux zip \
  && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/

# The same paths the speaker's in-process shell sees: /conversations, /notes and /files are the
# shared volume, and /work is where repositories and scratch files go.
RUN mkdir -p /data /home/agent /opt/sandbox \
  && ln -s /data/conversations /conversations \
  && ln -s /data/notes /notes \
  && ln -s /data/files /files \
  && ln -s /data/work /work \
  && chown 65534:65534 /home/agent
# Package caches and stores sit in one hidden directory of the volume: on the same filesystem
# as the checkouts (so pnpm can hard-link) and out of the way of what people browse.
ENV HOME=/home/agent \
    NPM_CONFIG_PREFIX=/home/agent/.npm-global \
    PATH=/home/agent/.npm-global/bin:/home/agent/.local/bin:$PATH \
    GIT_TERMINAL_PROMPT=0 \
    CI=1 \
    XDG_CACHE_HOME=/data/.cache \
    npm_config_cache=/data/.cache/npm \
    npm_config_store_dir=/data/.cache/pnpm-store

COPY server.mjs entrypoint.sh /opt/sandbox/
VOLUME /data
EXPOSE 8070
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:8070/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
ENTRYPOINT ["/opt/sandbox/entrypoint.sh"]
