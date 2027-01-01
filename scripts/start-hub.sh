#!/usr/bin/env bash
# Start, resume or update a shared hub in Docker, reachable only on your
# Tailscale network. Run it again after `git pull` to update. A trial started
# from this checkout becomes the hub and keeps its tasks.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/compose-docker.sh
compose=(docker compose -f compose.hub.yaml)
wait=${DIBS_LOGIN_TIMEOUT:-600}

status() { "${compose[@]}" exec -T door tailscale status --json 2>/dev/null || true; }
# The first match is this hub: Self comes before its peers.
field() { sed -nE "s/^ *\"$1\": \"([^\"]+)\",?\$/\1/p" <<< "$state" | head -n 1; }

echo 'Starting Tailscale...' >&2
"${compose[@]}" up -d door
shown=
deadline=$((SECONDS + wait))
while true; do
  state=$(status)
  [[ $(field BackendState) != Running ]] || break
  link=$(field AuthURL)
  if [[ -n $link && $link != "$shown" ]]; then
    printf '\nOpen this link and sign in to Tailscale to add your hub:\n\n  %s\n\n' "$link"
    shown=$link
  fi
  if ((SECONDS >= deadline)); then
    echo 'Tailscale is not signed in yet. Run this again when you are ready.' >&2
    exit 1
  fi
  sleep 2
done

host=$(field DNSName)
host=${host%.}
if [[ -z $host ]] || ! sed -n '/"CertDomains": \[/,/\]/p' <<< "$state" | grep -qF "\"$host\""; then
  echo 'Turn on MagicDNS and HTTPS Certificates at https://login.tailscale.com/admin/dns, then run this again.' >&2
  exit 1
fi
echo "Starting the hub at $host. The first build can take several minutes..." >&2
DIBS_HOST=$host "${compose[@]}" up --build --wait hub

printf '\nYour hub is ready.\n\n'
printf 'Owner page, on any device signed in to your Tailscale:\n  https://%s:10000/admin\n\n' "$host"
if "${compose[@]}" exec -T hub test -f /data/state/config/owner-key; then
  cat <<'NEXT'
Sign in with your owner key. Show it in your own terminal, not through an agent:
  docker compose -f compose.hub.yaml exec hub cat /data/state/config/owner-key
Save it in a password manager, then delete the file:
  docker compose -f compose.hub.yaml exec hub rm /data/state/config/owner-key

NEXT
fi
echo 'Then choose Manage, and Copy invite for an agent, to connect your first machine.'
