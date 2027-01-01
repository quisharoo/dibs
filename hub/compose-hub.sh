#!/usr/bin/env bash
# Usage: DIBS_HOST=NAME bash hub/compose-hub.sh STATE CORE_BD CLIENT_BD DOLT
# The shared hub in one container (compose.hub.yaml). It starts from the same
# state directory as the trial (local.sh), so a trial keeps its tasks when it
# becomes a hub, and adds the owner page, enrollment, backups and claim
# recovery. A front door in the same network namespace serves it over HTTPS:
# 443 to 18135 and 10000 to 18133.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/local.sh"
# loadSpaces accepts only the fixed hub ports (ports.js).
dolt_port=18130 core_port=18131 gateway_port=18133
enrollment_port=18135

[[ $# == 4 ]] || { echo 'Usage: bash hub/compose-hub.sh STATE CORE_BD CLIENT_BD DOLT' >&2; exit 2; }
host=${DIBS_HOST:-}
[[ $host =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] ||
  { echo 'Set DIBS_HOST to the DNS name people use to reach this hub. scripts/start-hub.sh finds it for you.' >&2; exit 2; }
prepare_local "$@"
name=hub
export BEADS_CONFIG_DIR=$work/config

# A trial ran on other ports, and three files name the database's.
adopt_trial() {
  local metadata=$work/workspace/.beads/metadata.json stage
  local credentials=$work/home/.config/beads-hub/dolt-credentials
  local recorded=$work/workspace/.beads/dolt-server.port
  if [[ -f $recorded ]]; then printf '%s\n' "$dolt_port" > "$recorded"; fi
  if [[ -f $credentials ]] && grep -qx '\[127\.0\.0\.1:28130\]' "$credentials"; then
    stage=$(mktemp "$credentials.XXXXXXXX")
    sed "s/^\[127\.0\.0\.1:28130\]\$/[127.0.0.1:$dolt_port]/" "$credentials" > "$stage"
    mv "$stage" "$credentials"
  fi
  if [[ -f $metadata ]] && jq -e '.dolt_server_port == 28130' "$metadata" >/dev/null; then
    stage=$(mktemp "$metadata.XXXXXXXX")
    jq --argjson port "$dolt_port" '.dolt_server_port = $port' "$metadata" > "$stage"
    mv "$stage" "$metadata"
  fi
}

# The full gateway and the backup scripts look under HOME, as on a deployed hub.
link_layout() {
  local state=$work/home/.local/state/beads-hub services=$work/home/services/beads-hub
  mkdir -p "$state" "$services/bin" "$work/workspace" "$work/dolt"
  ln -sfn "$work/workspace" "$state/workspace"
  ln -sfn "$work/dolt" "$state/dolt"
  ln -sfn "$(dirname "$(dirname "$core_bin")")" "$services/current"
  ln -sfn "$client_bin" "$services/bin/bd"
  ln -sfn "$dolt_bin" "$services/bin/dolt"
}

# The owner key is made once. enroll.json keeps only its digest, and the key
# waits in a private file, never in the log, until the owner has saved it.
write_settings() {
  local config=$work/config stage key
  mkdir -p "$config"
  [[ -f $config/automation.json ]] || printf '{}\n' > "$config/automation.json"
  stage=$(mktemp "$config/.enroll.XXXXXXXX")
  if [[ -f $config/enroll.json ]]; then
    jq --arg host "$host" '.host = $host' "$config/enroll.json" > "$stage"
  else
    key=$(openssl rand -hex 32)
    printf '%s\n' "$key" > "$config/owner-key"
    jq -n --arg host "$host" --arg digest "$(printf %s "$key" | sha256sum | cut -d' ' -f1)" \
      '{host: $host, approval: "owner-key", owner_key_sha256: $digest}' > "$stage"
  fi
  mv "$stage" "$config/enroll.json"
}

start_gateway() {
  step 'starting the gateway'
  node --disable-warning=ExperimentalWarning "$hub/hub.js" automation > "$work/gateway.log" 2>&1 &
  wait_port gateway "$gateway_port" "$work/gateway.log"
  (echo > "/dev/tcp/127.0.0.1/$enrollment_port") 2>/dev/null ||
    fail_step "$work/gateway.log" 'The enrollment listener is not open.'
}

# What the deployed hub's reclaim and backup timers do. A failure is printed,
# so it shows in `docker compose logs`, and the next run tries again.
maintain() {
  local backups=$HOME/.local/share/beads-hub/backups today
  while true; do
    (cd "$work/workspace" && BEADS_ACTOR=hub-reaper BD_NO_HOOKS=1 "$client_bin" reclaim --older-than 10m &&
      node --disable-warning=ExperimentalWarning "$hub/release-stale.js") >> "$work/maintenance.log" 2>&1 ||
      echo "Dibs hub: returning stale claims failed. See $work/maintenance.log" >&2
    today=$(date -u +%Y%m%d)
    if ! compgen -G "$backups/${today}T*Z" >/dev/null; then
      (cd "$work/dolt/beads_$name" && bash "$hub/backup.sh") >> "$work/maintenance.log" 2>&1 ||
        echo "Dibs hub: the daily backup failed. See $work/maintenance.log" >&2
    fi
    sleep 120
  done
}

# When the front door's container restarts, this one keeps the old, empty
# network. Stop then, so Docker starts it again on the new one.
watch_network() {
  other() { awk 'NR > 2 && $1 != "lo:" { found = 1 } END { exit !found }' /proc/net/dev; }
  other || { sleep infinity; return; }
  while other; do sleep 2; done
  echo 'Dibs hub: the front door restarted. Restarting to rejoin it.' >&2
}

adopt_trial
link_layout
write_settings
trap stop_local EXIT
trap 'exit 1' INT TERM
start_local
: > "$work/maintenance.log"
maintain &
pids+=("$!")
watch_network &
pids+=("$!")
printf 'Dibs hub ready: https://%s:10000/admin\n' "$host"
watch_local
exit 1
