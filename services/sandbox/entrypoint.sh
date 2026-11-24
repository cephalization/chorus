#!/bin/sh
# Runs as root just long enough to fence the network and prepare the workspace, then becomes
# the `agent` user for everything the agents run. That user has sudo, so the agents can install
# packages and change the system. What they cannot do, even as root, is change the firewall
# rules set here: the capability for that is removed from everything started below.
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

mkdir -p /data/work/repos /data/work/scratch /data/.cache /data/.home /data/notes /data/files /data/conversations
chown 65534:65534 /data /data/work /data/work/repos /data/work/scratch /data/.cache /data/.home /data/notes /data/files 2>/dev/null || true

# System packages installed with apt are gone when the container is replaced. The names listed
# in this file (one per line) are installed again at each start, after the daemon is up.
packages=/data/.home/apt-packages.txt
if [ -s "$packages" ]; then
  (
    list=$(grep -E '^[a-z0-9][a-z0-9+.:-]*$' "$packages" | sort -u | tr '\n' ' ')
    if [ -n "$list" ]; then
      # shellcheck disable=SC2086
      if apt-get update -qq && apt-get install -y -qq --no-install-recommends $list; then
        echo "sandbox: installed $list"
      else
        echo "sandbox: could not install some of: $list" >&2
      fi
    fi
  ) &
fi

# tini reaps what the agents' commands leave behind. NET_ADMIN leaves the bounding set, so no
# process started from here, root included, can alter the rules above.
exec tini -- setpriv --reuid=65534 --regid=65534 --init-groups \
  --inh-caps=-all --bounding-set=-net_admin \
  node /opt/sandbox/server.mjs
