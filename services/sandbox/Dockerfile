# The worker's sandbox: a general development machine with the shared workspace and the
# internet. It holds no secrets of its own (a command gets the ones it named, in its
# environment), and nothing in it is trusted by the runtime. Commands run as
# the `agent` user, which has sudo; what the container can reach is limited from outside it
# (see entrypoint.sh), not by what the user inside may do.
FROM node:26-bookworm-slim

# What most projects need before their own toolchain: compilers and headers, version control,
# the usual command-line tools, database clients, and fonts for a headless browser.
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash build-essential ca-certificates cmake curl dnsutils fd-find file fontconfig \
    fonts-dejavu-core fonts-liberation fonts-noto-color-emoji gh git git-lfs gnupg iproute2 \
    iptables jq less libbz2-dev libffi-dev liblzma-dev libreadline-dev libsqlite3-dev libssl-dev \
    lsof netcat-openbsd openssh-client patch pkg-config postgresql-client procps psmisc python3 \
    python3-dev python3-pip python3-venv ripgrep rsync sqlite3 sudo tini tree unzip util-linux \
    vim-tiny wget xz-utils zip zlib1g-dev zstd \
  && ln -s /usr/bin/fdfind /usr/local/bin/fd \
  # The system libraries a headless Chromium needs. The browser itself is downloaded by
  # whichever Playwright version a project uses, into the cache on the volume.
  && npx -y playwright@latest install-deps chromium \
  && npm install -g pnpm yarn \
  && npm cache clean --force \
  && rm -rf /var/lib/apt/lists/* /root/.npm

COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/
# mise installs whatever version of a language or tool a project asks for (node, python, go,
# rust, java, …), into the volume, so an install outlives the container.
RUN curl -fsSL https://mise.run | MISE_INSTALL_PATH=/usr/local/bin/mise sh

# The same paths the speaker's in-process shell sees: /conversations, /notes and /files are the
# shared volume, and /work is where repositories and scratch files go. Commands run as uid
# 65534, the owner of the shared volume, here named `agent` and allowed to become root.
RUN mkdir -p /data /opt/sandbox \
  && ln -s /data/conversations /conversations \
  && ln -s /data/notes /notes \
  && ln -s /data/files /files \
  && ln -s /data/work /work \
  && usermod -l agent -d /data/.home -s /bin/bash nobody \
  && echo 'agent ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/agent \
  && chmod 0440 /etc/sudoers.d/agent

# The home directory, caches, package stores and mise's installs sit in hidden directories of
# the volume: they outlive the container, are on the same filesystem as the checkouts (so pnpm
# can hard-link), and are out of the way of what people browse.
ENV HOME=/data/.home \
    XDG_CACHE_HOME=/data/.cache \
    NPM_CONFIG_PREFIX=/data/.home/.npm-global \
    npm_config_cache=/data/.cache/npm \
    npm_config_store_dir=/data/.cache/pnpm-store \
    PLAYWRIGHT_BROWSERS_PATH=/data/.cache/ms-playwright \
    MISE_DATA_DIR=/data/.home/.local/share/mise \
    MISE_CONFIG_DIR=/data/.home/.config/mise \
    MISE_CACHE_DIR=/data/.cache/mise \
    MISE_YES=1 \
    MISE_TRUSTED_CONFIG_PATHS=/data/work:/work \
    PATH=/data/.home/.local/share/mise/shims:/data/.home/.npm-global/bin:/data/.home/.local/bin:$PATH \
    GIT_TERMINAL_PROMPT=0 \
    DEBIAN_FRONTEND=noninteractive \
    CI=1

# git asks gh for GitHub credentials, and gh answers from GH_TOKEN in the command's
# environment (a secret the worker named for that command): nothing is stored. SSH addresses
# of github.com are fetched over HTTPS, because the sandbox has no SSH key.
RUN git config --system credential.https://github.com.helper '!gh auth git-credential' \
  && git config --system credential.https://gist.github.com.helper '!gh auth git-credential' \
  && git config --system url.https://github.com/.insteadOf git@github.com: \
  && git config --system --add url.https://github.com/.insteadOf ssh://git@github.com/

COPY server.mjs entrypoint.sh pty-bridge.py /opt/sandbox/
# The daemon's one dependency: WebSockets for the terminals people open from the console.
RUN cd /opt/sandbox && NPM_CONFIG_PREFIX= npm_config_cache=/tmp/npm npm install --no-save --omit=dev ws@8 \
  && rm -rf /tmp/npm
COPY bin/ /usr/local/bin/
VOLUME /data
EXPOSE 8070 8071
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:8070/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
ENTRYPOINT ["/opt/sandbox/entrypoint.sh"]
