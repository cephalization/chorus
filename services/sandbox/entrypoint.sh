#!/bin/sh
# Runs as root just long enough to fence the network and prepare the workspace, then drops to
# an unprivileged user with no capabilities for everything the agents run.
set -eu

# The agents get the internet but nothing private: not the other containers, not the host's
# LAN, not a cloud metadata endpoint. Replies to connections made *to* the sandbox still flow,
# which is how the runtime reaches it.
fence() {
  tables=$1
  shift
  "$tables" -A OUTPUT -o lo -j ACCEPT
  "$tables" -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  for range in "$@"; do "$tables" -A OUTPUT -d "$range" -j REJECT; done
}

if [ "${SANDBOX_ALLOW_PRIVATE_NETWORK:-false}" = "true" ]; then
  echo "sandbox: WARNING private networks are reachable (SANDBOX_ALLOW_PRIVATE_NETWORK=true)"
else
  # Whatever address Docker gives the host machine on this platform is private too.
  host=$(getent ahostsv4 host.docker.internal gateway.docker.internal 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ')
  # shellcheck disable=SC2086
  if ! fence iptables 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 169.254.0.0/16 172.16.0.0/12 \
    192.168.0.0/16 198.18.0.0/15 224.0.0.0/4 240.0.0.0/4 $host; then
    echo "sandbox: could not fence the network (the container needs the NET_ADMIN capability)." >&2
    echo "sandbox: refusing to start; set SANDBOX_ALLOW_PRIVATE_NETWORK=true to run without it." >&2
    exit 1
  fi
  fence ip6tables fc00::/7 fe80::/10 2>/dev/null || echo "sandbox: no IPv6 rules (IPv6 unavailable)"
  echo "sandbox: private networks fenced off"
fi

mkdir -p /data/work/repos /data/work/scratch /data/.cache /data/notes /data/files /data/conversations
chown 65534:65534 /data /data/work /data/work/repos /data/work/scratch /data/.cache /data/notes /data/files 2>/dev/null || true

# tini reaps what the agents' commands leave behind.
exec tini -- setpriv --reuid=65534 --regid=65534 --clear-groups \
  --inh-caps=-all --bounding-set=-all --no-new-privs \
  node /opt/sandbox/server.mjs
