#!/usr/bin/env bash
# CI only: it edits /etc/hosts and uses ports 443 and 10000. A Compose trial
# becomes a shared hub (compose.hub.yaml) with its tasks, takes a second machine
# and an owner's answer, and survives restarts of both containers.
set -Eeuo pipefail
trap 'echo "compose-hub: failed at line $LINENO: $BASH_COMMAND" >&2' ERR
cd "$(dirname "$0")/../.."
: "${COMPOSE_PROJECT_NAME:?use a disposable CI project}"
work=$(mktemp -d)
export DIBS_HOST=hub.example.test
hub=(docker compose -f compose.hub.yaml -f scripts/contract/compose-hub-proxy.yaml)
finish() {
  local code=$?
  if ((code)); then
    "${hub[@]}" ps -a || true
    "${hub[@]}" logs --tail 60 || true
  fi
  "${hub[@]}" down --volumes || true
}
trap finish EXIT
grep -qF "$DIBS_HOST" /etc/hosts || echo "127.0.0.1 $DIBS_HOST" | sudo tee -a /etc/hosts >/dev/null

docker compose up --wait --wait-timeout 300
id=$(docker compose exec -T hub dibs create "Made in the trial" -d "Keep me" --silent)

"${hub[@]}" up -d door
"${hub[@]}" up --wait --wait-timeout 300 hub
"${hub[@]}" exec -T hub dibs show "$id" --json | jq -e '.[0].title == "Made in the trial"'
echo 'ok   the trial became a hub and kept its task'
if docker compose run --rm --no-deps hub > "$work/trial" 2>&1; then exit 1; fi
grep -q 'now a shared hub' "$work/trial"
echo 'ok   the trial will not start again on a hub'

"${hub[@]}" exec -T hub cat /data/state/config/owner-key > "$work/owner-key"
if "${hub[@]}" logs 2>&1 | grep -qF "$(< "$work/owner-key")"; then
  echo 'The owner key is in the log' >&2
  exit 1
fi
for _ in {1..30}; do
  "${hub[@]}" exec -T door cat /data/caddy/pki/authorities/local/root.crt > "$work/root.crt" 2>/dev/null && break
  sleep 1
done
bash scripts/contract/compose-hub-road.sh "$DIBS_HOST" "$work/root.crt" "$work/owner-key" "$work/client"
"${hub[@]}" exec -T hub bash -c 'for _ in {1..60}; do compgen -G "/data/state/home/.local/share/beads-hub/backups/*Z" && exit; sleep 1; done; exit 1'
echo 'ok   a backup exists'

# Docker replaces the door's network when it restarts. The hub must follow.
reachable() {
  for _ in {1..90}; do
    curl -fsS --cacert "$work/root.crt" -o /dev/null "https://$DIBS_HOST/install" 2>/dev/null && return
    sleep 1
  done
  return 1
}
"${hub[@]}" restart door
reachable
echo 'ok   the hub follows a restarted front door'
"${hub[@]}" restart hub
reachable
HOME=$work/client PATH=$work/client/.local/bin:$PATH dibs show "$id" --json | jq -e '.[0].title == "Made in the trial"'
echo 'ok   the second machine still has access after a restart'

# The real door, up to the point where a person must sign in.
if COMPOSE_PROJECT_NAME=$COMPOSE_PROJECT_NAME-login DIBS_LOGIN_TIMEOUT=60 \
  bash scripts/start-hub.sh > "$work/login" 2>&1; then exit 1; fi
COMPOSE_PROJECT_NAME=$COMPOSE_PROJECT_NAME-login docker compose -f compose.hub.yaml down --volumes
grep -E 'https://login\.tailscale\.com/a/[0-9a-z]+' "$work/login" >/dev/null || { cat "$work/login" >&2; exit 1; }
echo 'ok   start-hub.sh gives a Tailscale sign-in link'
