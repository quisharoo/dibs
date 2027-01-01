#!/usr/bin/env bash
# A new owner's first minutes on a compose hub, over its HTTPS front door: sign
# in with the owner key, connect a second machine from the served installer,
# then answer that machine's question on the owner page.
#   compose-hub-road.sh HOST ROOT_CERTIFICATE OWNER_KEY_FILE CLIENT_HOME
# CLIENT_HOME must be a new directory. HOST must resolve to the front door.
set -Eeuo pipefail
trap 'echo "compose-hub-road: failed at line $LINENO: $BASH_COMMAND" >&2' ERR
host=$1 ca=$2 key=$(< "$3") home=$4
owner=https://$host:10000
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
pass() { printf 'ok   %s\n' "$*"; }
fail() { printf 'FAIL %s\n' "$*" >&2; exit 1; }
c=(curl -sS --cacert "$ca" --retry 5 --retry-connrefused --retry-delay 1 -b "$work/jar" -c "$work/jar")
status() { "${c[@]}" -o /dev/null -w '%{http_code}' "$@"; }

[[ $(status "$owner/admin") == 303 ]] || fail '/admin does not ask for sign-in'
[[ $(status -H "Origin: $owner" --data-urlencode "key=$(openssl rand -hex 32)" "$owner/admin/login") == 403 ]] ||
  fail 'a wrong key was accepted'
[[ $(status -H "Origin: $owner" --data-urlencode "key=$key" "$owner/admin/login") == 303 ]] ||
  fail 'the owner key did not sign in'
pass 'the owner key signs in, and a wrong one does not'

mkdir -m 700 "$home"
export HOME=$home PATH=$home/.local/bin:$PATH BEADS_CLIENT_NAME=second-machine
export BEADS_HUB_HOST=$host BEADS_HUB_CA=$ca BEADS_HUB_CA_SHA256
BEADS_HUB_CA_SHA256=$(sha256sum "$ca" | cut -d' ' -f1)
"${c[@]}" -f "https://$host/install" > "$work/install"
first=0
bash "$work/install" --no-wait > "$work/first" 2>&1 < /dev/null || first=$?
((first == 75)) || { cat "$work/first" >&2; fail "the install exited $first, not 75"; }
url=$(sed -nE 's/.*approval_url=([^ ]+).*/\1/p' "$work/first")
code=$(sed -nE 's/.*match_code=([0-9a-f]{12}).*/\1/p' "$work/first")
page=$("${c[@]}" -f "$url")
grep -qF "<strong>$code</strong>" <<< "$page" || fail 'the approval page does not show the match code'
form=()
while read -r tool; do form+=(--data-urlencode "work=$tool"); done < \
  <(grep -oE 'name="work" value="[^"]+"' <<< "$page" | sed -E 's/.*value="([^"]+)"/\1/')
((${#form[@]})) || fail 'the approval page offers no scopes'
"${c[@]}" -f -H "Origin: $owner" "${form[@]}" "$url" | grep -qF '<title>Approved ' || fail 'approval failed'
bash "$work/install" --no-wait > "$work/second" 2>&1 < /dev/null || { cat "$work/second" >&2; fail 'the approved install failed'; }
health=$(dibs health)
grep -q 'connected=true' <<< "$health" && grep -q 'read=ok' <<< "$health" || fail "dibs health: $health"
pass 'a second machine connects after the owner approves it'

id=$(dibs create --silent 'Sort the sample list' -d 'First question' --acceptance 'Sorted as the owner chose')
gate=$(dibs gate create --blocks "$id" --authority taste --question 'Sort the sample list by date or by name?' \
  --why 'Either works.' --option 'Date=Newest first.' --option 'Name=A to Z.' --json | jq -r '.id // .gate.id')
page=$("${c[@]}" -f "$owner/admin")
grep -qF "$gate" <<< "$page" || fail 'the owner page does not show the question'
row=$(grep -oE "name=\"id\" value=\"$gate\"><input type=\"hidden\" name=\"version\" value=\"[0-9a-f]{64}" <<< "$page") ||
  fail 'the question has no answer form'
[[ $(status -H "Origin: $owner" --data-urlencode action=answer --data-urlencode "id=$gate" \
  --data-urlencode "version=${row: -64}" --data-urlencode pick=0 "$owner/admin") =~ ^(200|303)$ ]] || fail 'the answer was refused'
dibs show "$gate" --json | jq -e '.[0] | .status == "closed" and (.close_reason | test("Date"))' >/dev/null ||
  { dibs show "$gate" >&2; fail 'the machine does not see the answer'; }
dibs ready --json | jq -e --arg id "$id" 'any(.[]; .id == $id)' >/dev/null || fail 'the answered task is not ready'
pass 'the owner answers a question and the machine sees it'
