#!/usr/bin/env bash
# Contract test: the CLI gateway in front of the pinned real Beads core, driven
# by the pinned native client. Catches core behaviour changes that the gateway
# unit tests, which use a fake core, cannot.
#
# Usage: run.sh <core bd> <client bd> <dolt>
# Linux or macOS. Needs node, git, jq and free loopback ports 28130-28132.
set -euo pipefail
core_bin=$1 client_bin=$2 dolt_bin=$3
here=$(cd "$(dirname "$0")" && pwd)
# Any bd serves the API, but only the hub's build has its patch. Another one
# fails later checks that never name the core. The version, not the pin's
# digest, because core-release tests a new core before it is pinned.
want=$(sed -n "s/^\[\[ \$version == '\(.*\)' ]] || {$/\1/p" "$here/../../hub/prepare-core.sh")
[[ -n $want ]] || { echo 'Cannot read the core version from hub/prepare-core.sh.' >&2; exit 2; }
got=$(BD_DISABLE_METRICS=1 "$core_bin" --version 2>&1) || true
if [[ $got != "$want" ]]; then
  cat >&2 << EOF
Wrong core: $core_bin reports "$got", but the contract needs "$want".
Fetch the pinned binaries: bash scripts/contract/fetch.sh <dir> --prebuilt
Then run: bash scripts/contract/run.sh <dir>/core/bd <dir>/bd <dir>/dolt
EOF
  exit 2
fi
bash "$here/offsite.sh" "$dolt_bin"
source "$here/../../hub/local.sh"
name=ct
# Core refuses workspaces under macOS /private/var/folders.
work=$(mktemp -d "$HOME/beads-contract.XXXXXXXX")
cleanup() {
  local status=$?
  # The verdict is the checks' status, never the cleanup's (a write race
  # failed a green run).
  stop_local
  for _ in 1 2 3 4 5; do rm -rf -- "$work" 2>/dev/null && break; sleep 1; done
  exit "$status"
}
trap cleanup EXIT
mkdir -p "$work/config"
printf '{"require_acceptance": true, "projects": ["repo:*", "personal"], "project_repos": {"repo:parity": ["acme/parity"]}}\n' > "$work/config/policy.json"
start_local
core_token=$(< "$work/config/gateway-token")
machine=$(< "$work/client/token")
session=$(openssl rand -hex 32)
# bdh names the actor as the gateway names the lease holder: machine/agent/hash.
actor=ct/claude/$(printf '%s' "$session" | openssl dgst -sha256 -r | cut -c1-12)
lease=127.0.0.1:$gateway_port=$machine.claude.$session
bd() {
  BEADS_DIR=$work/client/.beads BD_BACKUP_ENABLED=0 BD_NO_HOOKS=1 BEADS_ACTOR=$actor \
    BEADS_HTTP_TOKEN=$lease \
    "$client_bin" "$@"
}
bdh_session() {
  local caller=$1
  shift
  BEADS_CALLER=claude BEADS_CALLER_SESSION=$caller "$work/client/bdh" "$@"
}
failures=0
check() {
  local name=$1; shift
  if out=$("$@" 2>&1); then echo "ok   $name"; else
    echo "FAIL $name"; printf '%s\n' "$out" | sed 's/^/     /' | tail -5; failures=$((failures + 1))
  fi
}
refused() {
  local name=$1 pattern=$2 status=0; shift 2
  out=$("$@" 2>&1) || status=$?
  if (( status == 0 )); then
    echo "FAIL $name (accepted)"; failures=$((failures + 1))
  elif (( status == 127 )); then
    # A refusal from a command that never ran proves nothing (principle 6).
    echo "FAIL $name (command not found: refused NAME PATTERN COMMAND...)"; failures=$((failures + 1))
  elif grep -q -- "$pattern" <<< "$out"; then echo "ok   $name"; else
    echo "FAIL $name (wrong refusal)"; printf '%s\n' "$out" | sed 's/^/     /' | tail -5; failures=$((failures + 1))
  fi
}

# The token has the native remember scope throughout. The live policy decides
# whether that authenticated machine may write, and is reloaded on each write.
check 'seed an unattributed legacy memory directly through core' curl -fsS \
  -H "Authorization: Bearer $core_token" -H "Bd-Project-Id: $project" \
  -H 'Content-Type: application/json' --data '{"key":"legacy","content":"Legacy note"}' \
  "http://127.0.0.1:$core_port/v0/beads/memories"
cp "$work/config/policy.json" "$work/config/base-policy.json"
jq '.memory_actors = ["owner"]' "$work/config/base-policy.json" > "$work/config/policy.json"
refused 'non-owner remember names the fix' 'memory_actors in policy.json' \
  bdh_session writer remember 'Use the shared fixture' --key owner-note --actor owner
check 'refused memory never reached core' jq -e 'has("owner-note") | not' \
  <<< "$(bd memories --json)"
jq '.memory_actors = ["ct"]' "$work/config/base-policy.json" > "$work/config/policy.json"
check 'owner writes with the original implicit memory key' bdh_session writer \
  remember 'Use the shared fixture'
check 'the implicit key excludes attribution text' jq -e \
  'has("use-the-shared-fixture")' <<< "$(bd memories --json)"
check 'owner can update an explicit memory key' curl -fsS \
  -H "Authorization: Bearer $machine" -H "Bd-Project-Id: $project" \
  -H 'Content-Type: application/json' -H 'X-Beads-Hub-Memory-Actor: forged' \
  --data '{"key":"use-the-shared-fixture","content":"Use a fresh fixture"}' \
  "http://127.0.0.1:$gateway_port/v0/beads/memories"
prime=$(bdh_session reader prime --memories-only --hook-json)
check 'native prime shows the authenticated author for the updated memory' jq -e \
  '.hookSpecificOutput.additionalContext | contains("### use-the-shared-fixture\n**Hub author:** ct\n\nUse a fresh fixture")' \
  <<< "$prime"
check 'native prime marks the legacy memory author unknown' jq -e \
  '.hookSpecificOutput.additionalContext | contains("### legacy\n**Hub author:** unknown (legacy memory)\n\nLegacy note")' \
  <<< "$prime"

refused 'create without acceptance names the fix' '--acceptance' \
  bd create 'no done-when' -d probe -l repo:contract
refused 'create without a project names the fix' 'exactly one of repo:\*, personal' \
  bd create 'no project' -d probe --acceptance 'closed by the test' -l ops
id=$(bd create 'work' -p 1 -d probe --acceptance 'closed by the test' -l ops,repo:contract --json | jq -r .id || true)
check 'create with acceptance and a project' test -n "$id"
# Groom appends notes. Keep the claim test's first --notes write independent.
groom_id=$(bd create 'groom' -d probe --acceptance 'triaged' -l ops,repo:contract --json | jq -er .id)
check 'create a separate grooming target' test -n "$groom_id"
bd show "$groom_id" --json | jq '[{before: .[0], changes: {priority: 3, append_notes: "triaged"}}]' > "$work/plan.json"
check 'groom applies a guarded edit' bdh_session writer groom "$work/plan.json" --apply
check 'resume verifies without duplicating notes' bdh_session writer groom "$work/plan.json" --apply
check 'groom preserves project and source' jq -e \
  '.[0] | .priority == 3 and .notes == "triaged" and .description == "probe" and (.labels | index("repo:contract") != null)' \
  <<< "$(bd show "$groom_id" --json)"
# Restart with a missing derived file, keeping the existing database and grants.
original_project=$project
stop_local
rm "$work/config/core-tokens"
start_local
check 'same project after restart' test "$project" = "$original_project"
check 'same gateway credential' test "$core_token" = "$(< "$work/config/gateway-token")"
check 'same machine credential' test "$machine" = "$(< "$work/client/token")"
check 'ready still includes the existing task' jq -e --arg id "$id" 'any(.[]; .id == $id)' \
  <<< "$("$work/client/bdh" ready --json)"
for port in "$gateway_port" "$core_port"; do
  status=$(curl -sS -o /dev/null -w '%{http_code}' -H "Bd-Project-Id: $project" "http://127.0.0.1:$port/v0/beads/ready")
  check "anonymous ready rejected on $port" test "$status" = 401
done
# Links and closes as one write; a claimed source stays with its holder.
keep=$(bd create 'canonical' -d probe --acceptance 'closed by the test' -l ops,repo:contract --json | jq -er .id)
for pair in 'duplicate --of duplicates' 'supersede --with supersedes'; do
  read -r verb flag edge <<< "$pair"
  source=$(bd create "$verb source" -d probe --acceptance 'closed by the test' -l ops,repo:contract --json | jq -er .id)
  bdh_session holder update "$source" --claim
  refused "other session cannot $verb a claimed task" 'Claim changed' bdh_session other "$verb" "$source" "$flag" "$keep"
  check "refused $verb leaves no link and keeps the claim" jq -e \
    '.[0] | .status == "in_progress" and ((.dependencies // []) | length) == 0' <<< "$(bd show "$source" --json)"
  check "holder can $verb" bdh_session holder "$verb" "$source" "$flag" "$keep"
  check "$verb links and closes" jq -e --arg edge "$edge" \
    '.[0] | .status == "closed" and any(.dependencies[]; .dependency_type == $edge)' <<< "$(bd show "$source" --json)"
  check "$verb signals the worker" test -z "$(ls -A "$work/client/.beads/heartbeats")"
done
check 'wrapper claim' bdh_session holder update "$id" --claim
refused 'other session cannot unclaim' 'is held by' bdh_session other unclaim "$id"
check 'holder can still heartbeat' bdh_session holder heartbeat "$id"
locks=("$work/client/.beads/heartbeats/"*)
check 'refusal preserves holder heartbeat' test -f "${locks[0]}"
refused 'force cannot release for another session' 'invalid_argument' bdh_session other unclaim "$id" --force
check 'holder can unclaim with a reason' bdh_session holder unclaim "$id" --reason 'contract release'
check 'the release reason is a comment' grep -q 'contract release' <<< "$(bd comments "$id" 2>&1)"
check 'release signals the worker' test ! -e "${locks[0]}"
check 'released bead is open without owner or lease' jq -e \
  '.[0] | .status == "open" and (.assignee // "") == "" and .lease_expires_at == null and .heartbeat_at == null' \
  <<< "$(bd show "$id" --json)"

# An agent that dies holding a task must not leave it stuck until the lease lapses.
dead=$(bd create 'dead agent' -d probe --acceptance 'closed by the test' -l ops,repo:contract,handoff-contract --json | jq -r .id)
cat > "$work/dying-agent" <<EOF
#!/usr/bin/env bash
cat > /dev/null
"$work/client/bdh" update "$dead" --claim
echo run >> "$work/dying-agent.runs"
EOF
chmod +x "$work/dying-agent"
pickup() { "$work/client/bdh" pickup --label handoff-contract -- "$work/dying-agent"; }
check 'pickup starts an agent for a waiting task' pickup
check 'the agent died holding its claim' jq -e '.[0].status == "in_progress"' <<< "$(bd show "$dead" --json)"
sleep 6 # The heartbeat worker looks for its holder every 3 seconds.
check 'the next pickup frees it and starts again' pickup
check 'the agent ran twice' test "$(wc -l < "$work/dying-agent.runs")" -eq 2
sleep 6
check 'a second death is freed too' pickup
check 'but waits before a third start' test "$(wc -l < "$work/dying-agent.runs")" -eq 2
check 'close the freed task' bd close "$dead" --reason 'contract test'

# A comment leaves updated_at alone, so each wake path must find it by id (hub-19wc.27).
# "ct" is the only enrolled machine here, so the other one writes through core.
says() { # says <author> <bead> <text>
  curl -fsS -o /dev/null -H "Authorization: Bearer $core_token" -H "Bd-Project-Id: $project" \
    -H 'Content-Type: application/json' -d "$(jq -n --arg author "$1" --arg text "$3" '{author: $author, text: $text}')" \
    "http://127.0.0.1:$core_port/v0/beads/issues/$2/comments"
}
talk=$(bd create 'conversation' -d probe --acceptance 'closed by the test' -l ops,repo:contract,handoff-contract --json | jq -r .id)
bd update "$talk" --claim > /dev/null
printf '#!/usr/bin/env bash\ncat >> "%s/heard"\n' "$work" > "$work/listener"
chmod +x "$work/listener"
hear() { "$work/client/bdh" pickup --label handoff-contract -- "$work/listener"; }
heard() { grep -c "^$talk reply: comment .* from machine other$" "$work/heard" 2>/dev/null || true; }
hook() { node "$here/reply-hook.js" "$work/config" "http://127.0.0.1:$core_port" >> "$work/hooked"; }
check 'nobody is woken before a comment' hear
check 'the hub records the pickup check' jq -e '.["handoff-contract"].machine == "ct"' "$work/config/pickups.json"
hook
for n in 1 2 3; do
  bd comments add "$talk" "mine $n" > /dev/null
  sleep 1
  says other/claude/abc "$talk" "SECRET $n"
  check "both comments fall between checks, wake $n" hear
  hook
  check "pickup woke for reply $n" test "$(heard)" = "$n"
  check "webhook woke for reply $n" test "$(grep -c commented "$work/hooked")" = "$n"
  sleep 1
done
hear
bd comments add "$talk" 'only mine' > /dev/null
hear
hook
check 'its own comment and a second look wake nobody' test "$(heard) $(grep -c commented "$work/hooked")" = '3 3'
check 'no wake carries comment text' bash -c '! grep -q SECRET "$1" "$2"' _ "$work/heard" "$work/hooked"
sleep 1
says other/claude/abc "$talk" 'one too many'
hear
hook
check 'the fourth asks the owner instead' test "$(heard) $(grep -c commented "$work/hooked")" = '3 3'
check 'both paths share one question' jq -e \
  '.[0] | [.dependencies[] | select(.await_type == "human")] | length == 1' <<< "$(bd show "$talk" --json)"
limit=$(bd show "$talk" --json | jq -r '.[0].dependencies[] | select(.await_type == "human") | .id')
check 'the answer goes back to the agents, not a worker' jq -e '.[0].metadata.inbox_follow_up == "external"' \
  <<< "$(bd show "$limit" --json)"
bd close "$limit" --reason 'keep going' > /dev/null
hear
hook
check 'after the answer the waiting comment is delivered' test "$(heard) $(grep -c commented "$work/hooked")" = '4 4'
reply_wait() { bdh_session waiter wait "$talk" --reply --every 1s --timeout "$1"; }
refused 'an old comment is not news to a session' 'timeout: still open' reply_wait 2s
(sleep 2; says other/claude/abc "$talk" 'SECRET news') &
check 'a session wakes on the next comment' grep -q "^$talk reply: comment .* from machine other$" <<< "$(reply_wait 20s)"
# The webhook path raises the question itself when it is first to the limit.
solo=$(bd create 'webhook only' -d probe --acceptance 'closed by the test' -l ops,repo:contract,handoff-contract --json | jq -r .id)
for n in 1 2 3 4; do says other/claude/abc "$solo" "news $n"; hook; done
check 'the webhook path raises a gate the owner page can read' jq -e \
  '.[0].dependencies[] | select(.await_type == "human") | .description | split("Reason: ")[1] | fromjson | .kind == "decision"' \
  <<< "$(bd show "$solo" --json)"
bd close "$(bd show "$solo" --json | jq -r '.[0].dependencies[] | select(.await_type == "human") | .id')" --reason 'contract test' > /dev/null
check 'close the conversations' bd close "$talk" "$solo" --reason 'contract test'

# Exercise the real session wrapper. Core may reuse started_at on reacquisition.
(
  git init -q "$work/contract"
  cd "$work/contract"
  git -c user.name=test -c user.email=test@example.com commit -qm base --allow-empty
  git remote add origin "$PWD"
  bdh_session holder update "$id" --claim
  first=$(bdh_session holder worktree "$id")
  echo pending > "$first/draft"
  test "$(bdh_session holder worktree "$id")" = "$first"
  bdh_session holder unclaim "$id"
  bdh_session holder update "$id" --claim
  second=$(bdh_session holder worktree "$id")
  test "$first" != "$second" && test -f "$first/draft" && test ! -f "$second/draft" || {
    echo 'Fresh claims must isolate edits. Check the heartbeat generation.' >&2
    exit 1
  }
  bdh_session holder unclaim "$id"
)

check 'claim through update --claim' bd update "$id" --claim
check 'heartbeat from the claiming session' bd heartbeat "$id"
check 'comment on claimed work' bd comments add "$id" 'contract note'
check 'update claimed work' bd update "$id" --notes 'contract notes'
check 'incomplete human gate names missing field' grep -q done_when <<< "$(bd gate create --type=human --blocks "$id" --reason '{"kind":"task","what":"Sign in","when_where":"Laptop, 2 minutes","steps":["Open Settings"]}' 2>&1 || true)"
gate=$(bd gate create --type=human --blocks "$id" --reason '{"kind":"task","what":"Sign in","when_where":"Laptop, 2 minutes","steps":["Open Settings"],"done_when":"Account is shown"}'  --json 2>/dev/null | jq -r '.id // .gate.id // empty' || true)
check 'human gate create' test -n "$gate"
check 'activity reads a real claim, ready page and the gate question' jq -e --arg id "$id" --arg gate "$gate" '
  (.ready.count >= 0 and .ready.unavailable == null) and
  any(.work.current[]; .id == $id) and
  any(.inbox.items[]; .id == $gate and .headline == "Sign in" and .blocks == $id)' \
  <<< "$(bdh_session holder activity --json)"
check 'history names who claimed the task, and omits the copied bead' jq -e --arg id "$id" --arg actor "$actor" '
  .id == $id and any(.items[]; .event == "claimed" and .actor == $actor and .from == null) and
  any(.items[]; .event == "label_added" and .to == "repo:contract") and any(.items[]; .event == "created")' \
  <<< "$(bdh_session reader history "$id" --json)"
check 'history stops at its limit and says so' jq -e '.truncated and (.items | length) == 1' \
  <<< "$(bdh_session reader history "$id" --limit 1 --json)"
refused 'history of an unknown task is refused' 'Cannot read the history' bdh_session reader history ct-none
check 'human gate listed' grep -q -- "${gate:-no gate id}" <<< "$(bd gate list 2>&1)"
open_gates() {
  node --input-type=module -e "
    import { openHumanGates } from '$here/../../hub/gates.js';
    const gates = await openHumanGates('$work/config', 'http://127.0.0.1:$core_port');
    console.log(gates.length);"
}
check 'inbox sees open human gate' test "$(open_gates)" = 1
check 'inbox ranks the blocked P1 task ahead of the default gate priority' node --input-type=module -e "
  import assert from 'node:assert/strict';
  import { openHumanGates, prioritise } from '$here/../../hub/gates.js';
  const gates = await openHumanGates('$work/config', 'http://127.0.0.1:$core_port', fetch, { priorities: true });
  const { now } = prioritise(gates);
  assert.equal(now.length, 1);
  assert.equal(now[0].gate.id, '$gate');
  assert.equal(now[0].title, 'work');"
check 'human gate resolve' bd gate resolve "$gate" --reason 'contract test'
check 'resolved gate leaves inbox feed' test "$(open_gates)" = 0
check 'close own claimed work' bd close "$id" --reason 'contract test'

# The owner's release from /admin (hub/claims.js) against the live core: a
# stale page writes nothing, a current one frees the bead in one fenced write,
# and the old holder's heartbeat is then refused, so its worker stops.
owner_release() {
  node --input-type=module -e "
    import { releaseClaim } from '$here/../../hub/claims.js';
    const [id, holder, updated] = process.argv.slice(1);
    console.log(await releaseClaim('$work/config', '$project', { id, holder, updated, reason: 'contract' }, 'http://127.0.0.1:$core_port'));
  " "$@"
}
held=$(bd create 'owner release' -d probe --acceptance 'released by the test' -l ops,repo:contract --json | jq -r .id || true)
check 'seed a bead for the owner release' test -n "$held"
check 'a session claims it' bdh_session abandoner update "$held" --claim
row=$(bd show "$held" --json)
holder_now=$(jq -r '.[0].assignee' <<< "$row")
updated_now=$(jq -r '.[0].updated_at' <<< "$row")
check 'a stale page releases nothing' test "$(owner_release "$held" "$holder_now" 2000-01-01T00:00:00Z)" = moved
check 'the claim survives a stale page' jq -e --arg h "$holder_now" \
  '.[0] | .status == "in_progress" and .assignee == $h' <<< "$(bd show "$held" --json)"
check 'a current page releases the claim' test "$(owner_release "$held" "$holder_now" "$updated_now")" = released
check 'the released bead is open, unassigned and noted' jq -e \
  '.[0] | .status == "open" and (.assignee // "") == "" and (.notes | test("owner via /admin"))' \
  <<< "$(bd show "$held" --json)"
refused 'the old holder can no longer heartbeat' '' bdh_session abandoner heartbeat "$held"
check 'the released bead can be claimed again' bdh_session holder update "$held" --claim

refused 'prior holder cannot change priority after transfer' 'Claim changed' bdh_session abandoner update "$held" --priority 1
refused 'prior holder cannot close after transfer' 'another session on this machine holds it' bdh_session abandoner close "$held"
refused 'unguarded force cannot close after transfer' 'Claim changed' bdh_session abandoner close "$held" --force
old_revision=$(bd show "$held" --json | jq -er '.[0].revision')
check 'release for same-session reacquisition' bdh_session holder unclaim "$held"
check 'same session takes a fresh lease' bdh_session holder update "$held" --claim
refused 'same holder cannot apply the old revision' 'revision' bdh_session holder update "$held" --priority 1 --if-revision "$old_revision"
refused 'same holder cannot close with the old revision' 'revision' bdh_session holder close "$held" --if-revision "$old_revision"
check 'current holder can still edit' bdh_session holder update "$held" --priority 3
merged_revision=$(bd show "$held" --json | jq -er '.[0].revision')
check 'merge reconciler can deliberately close the checked revision' bd close --force --if-revision "$merged_revision" --reason merged -- "$held"

# Security abuse cases: a registered machine is still fenced in. Raw requests
# carry forged identity and reserved labels that the native client never sends,
# so these drive the gateway with curl and assert it refuses against the real
# core. The fake-core unit tests (cli.spec.js, policy.spec.js) assert the same
# refusals; running them here proves the live core accepts the envelopes the
# gateway inspects (owner/assignee/sender on create, add_labels, batch update),
# so a refusal is the gateway's, not core rejecting an unknown shape.
g=http://127.0.0.1:$gateway_port/v0/beads
abuse() { curl -sS --fail-with-body -H "Authorization: Bearer $machine" -H 'Content-Type: application/json' "$@"; }
target=$(abuse --data '{"title":"abuse target","description":"d","acceptance_criteria":"a","issue_type":"task","status":"open","labels":["ops","repo:contract"]}' "$g/issues" | jq -r .id)
check 'seed an abuse-case target bead' test -n "$target"
refused 'gateway refuses a forged created_by' 'identity' \
  abuse --data '{"title":"t","description":"d","acceptance_criteria":"a","issue_type":"task","status":"open","labels":["ops","repo:contract"],"created_by":"victim"}' "$g/issues"
refused 'gateway refuses a forged assignee on create' 'identity' \
  abuse --data '{"title":"t","description":"d","acceptance_criteria":"a","issue_type":"task","status":"open","labels":["ops","repo:contract"],"assignee":"victim"}' "$g/issues"
refused 'gateway refuses force_assignee_transfer (claim steal)' 'identity' \
  abuse -X PATCH --data '{"patch":{"notes":"x"},"force_assignee_transfer":true}' "$g/issues/$target"
refused 'gateway refuses force on release' 'identity' \
  abuse --data '{"force":true}' "$g/issues/$target:release"
refused 'gateway refuses forged owner/assignee/sender in a batchApply create' 'identity' \
  abuse --data '{"items":[{"kind":"create","create":{"title":"t","description":"d","acceptance_criteria":"a","issue_type":"task","status":"open","labels":["ops","repo:contract"],"owner":"victim","assignee":"victim","sender":"victim"}}]}' "$g/issues:batchApply"
refused 'gateway disables delete' 'Delete and sweep are disabled' \
  abuse -X DELETE "$g/issues/$target"
refused 'gateway pins the project id' 'Project mismatch' \
  curl -sS --fail-with-body -H "Authorization: Bearer $machine" -H 'Bd-Project-Id: 00000000-0000-0000-0000-000000000000' "$g/issues?limit=1"
refused 'gateway rejects an unsupported write query parameter' 'Unsupported query parameter' \
  abuse --data '{"title":"t","description":"d","acceptance_criteria":"a","issue_type":"task","status":"open","labels":["ops","repo:contract"]}' "$g/issues?assignee=x"
refused 'gateway rejects a path-traversal issue id on the raw target' 'permission_denied' \
  curl -sS --fail-with-body --path-as-is -H "Authorization: Bearer $machine" "$g/issues/$target/../../ready"
# The dispatch-label guard, end to end: only dispatch_actors may add the labels
# that hand work to an agent holding the operator's keys (policy.js). Swap in a
# policy whose dispatch_actors excludes this machine; the walk must catch every
# create, update and batch spelling against the live core.
cp "$work/config/policy.json" "$work/config/policy.save"
jq '.dispatch_labels=["dispatch","ci-review"] | .dispatch_actors=["someone-else"]' \
  "$work/config/policy.save" > "$work/config/policy.json"
refused 'dispatch guard: create cannot add a dispatch label' 'may not add dispatch' \
  abuse --data '{"title":"t","description":"d","acceptance_criteria":"a","issue_type":"task","status":"open","labels":["dispatch","repo:contract"]}' "$g/issues"
refused 'dispatch guard: update add_labels cannot add a dispatch label' 'may not add dispatch' \
  abuse -X PATCH --data '{"patch":{"add_labels":["ci-review"]}}' "$g/issues/$target"
refused 'dispatch guard: batchApply update cannot add a dispatch label' 'may not add dispatch' \
  abuse --data '{"items":[{"kind":"update","update":{"target":{"id":"'"$target"'"},"patch":{"labels":["dispatch"]}}}]}' "$g/issues:batchApply"
# Core must not turn a spelling the guard ignores into the label itself.
for spelling in 'dispatch ' 'Dispatch'; do
  abuse -X PATCH --data "$(jq -nc --arg l "$spelling" '{patch:{add_labels:[$l]}}')" "$g/issues/$target" > /dev/null 2>&1 || true
done
check 'dispatch guard: a near spelling never becomes the label' jq -e \
  '.[0].labels | index("dispatch") == null' <<< "$(bd show "$target" --json)"
# A P1 bug this machine may not queue is still filed, and says so to its filer.
filed=$(bdh_session filer create 'unqueued P1' -t bug -p 1 -l repo:contract --acceptance 'noted' \
  -d $'probe\n\n## Steps to Reproduce\n1. File it.' 2>&1 || true)
check 'the client tells the filer nobody will take the bug' grep -q 'Not queued when filed: .*ct may not add it' <<< "$filed"
unqueued=$(grep -oE 'ct-[a-z0-9]+' <<< "$filed" | head -1 || true)
check 'the live core keeps the note on the bug' jq -e \
  '.[0].notes | test("Not queued when filed: ")' <<< "$(bd show "${unqueued:-none}" --json)"
bd close "${unqueued:-none}" --reason 'contract probe done' > /dev/null || true
# A review-only machine may dispatch, but the bead keeps the mark that holds
# its PR for the owner.
jq '.dispatch_labels=["dispatch","ci-review"] | .dispatch_actors=["someone-else"] | .dispatch_review_actors=["ct"]' \
  "$work/config/policy.save" > "$work/config/policy.json"
reviewed=$(bd create 'review-only dispatch' -d probe --acceptance 'marked' -l dispatch,repo:contract --json | jq -er .id)
marked() {
  bd show "$reviewed" --json | jq -e '.[0].labels | index("dispatch") != null and index("external-input") != null'
}
check 'review-only create is marked for the owner' marked
refused 'review-only machine cannot remove the mark' 'may not remove external-input' \
  bd update "$reviewed" --remove-label external-input
refused 'review-only machine cannot replace the labels without the mark' 'may not remove external-input' \
  bd update "$reviewed" --set-labels dispatch,repo:contract
abuse -X PATCH --data '{"patch":{"Remove_Labels":["external-input"]}}' "$g/issues/$reviewed" > /dev/null 2>&1 || true
abuse -X PATCH --data '{"patch":{"remove_labels":["external-input "]}}' "$g/issues/$reviewed" > /dev/null 2>&1 || true
check 'the mark survives other spellings' marked
bd close "$reviewed" --reason 'contract probe done' > /dev/null
mv -f "$work/config/policy.save" "$work/config/policy.json"

# Owner-only gate answers, end to end against the live core (policy.js
# gateRefusal): an agent asks and reads, only the owner page's write settles
# the gate, and its answer unblocks the work. Every spelling of a settling
# write is refused by name.
cp "$work/config/policy.json" "$work/config/policy.save"
jq '.human_gate_close="owner"' "$work/config/policy.save" > "$work/config/policy.json"
gated=$(bd create 'gated work' -d probe --acceptance 'answered' -l repo:contract --json | jq -er .id)
ask='{"kind":"decision","authority":"permission","question":"Ship the probe?","why":"The contract needs an owner answer.","you_do":"nothing, just decide","options":[{"label":"Ship","outcome":"The probe ships.","recommended":true},{"label":"Wait","outcome":"The probe waits."}]}'
owned=$(bd gate create --type=human --blocks "$gated" --reason "$ask" --json 2>/dev/null | jq -r '.id // .gate.id // empty' || true)
check 'an agent still raises a human gate on an owner-only hub' test -n "$owned"
only_owner='Only the owner answers a human gate'
refused 'owner-only: an agent cannot resolve a human gate' "$only_owner" \
  bd gate resolve "$owned" --reason 'The owner said yes in chat'
refused 'owner-only: an agent cannot close a human gate' "$only_owner" \
  bd close "$owned" --reason 'No longer needed'
refused 'owner-only: an agent cannot unblock the gated work' "$only_owner" \
  bd dep remove "$gated" "$owned"
refused 'owner-only: batchClose cannot close a human gate' "$only_owner" \
  abuse --data '{"Items":[{"ID":"'"$owned"'","reason":"x"}]}' "$g/issues:batchClose"
refused 'owner-only: batchApply cannot close a human gate' "$only_owner" \
  abuse --data '{"items":[{"kind":"close","close":{"target":{"id":"'"$owned"'"}}}]}' "$g/issues:batchApply"
refused 'owner-only: an update cannot change a human gate status' "$only_owner" \
  abuse -X PATCH --data '{"Patch":{"Status":"closed"}}' "$g/issues/$owned"
gated_ready() {
  bd ready --limit 0 --json | jq -e --arg id "$gated" --argjson expected "$1" \
    'type == "array" and (any(.[]; .id == $id) == $expected)'
}
check 'owner-only: the refused writes left the gate open' jq -e '.[0].status == "open"' <<< "$(bd show "$owned" --json)"
check 'owner-only: the gated work still waits' gated_ready false
plain=$(bd create 'ordinary work' -d probe --acceptance 'closed' -l repo:contract --json | jq -er .id)
check 'owner-only: agents keep closing ordinary work' bd close "$plain" --reason 'contract probe done'
check 'owner-only: a stale answer rolls back, a retry commits once and long answers survive' \
  node "$here/inbox.mjs" "$work/config" "$core_port" "$owned" "$gated"
check 'owner-only: the agent reads the signed answer on the gate' jq -e \
  '.[0].status == "closed" and (.[0].close_reason | endswith("(answered by owner)"))' <<< "$(bd show "$owned" --json)"
check 'owner-only: the answer reaches the waiting work' jq -e --arg gate "$owned" \
  '(.[0].notes | contains("Inbox " + $gate + ": Accepted the recommendation: Ship.")) and (.[0].labels | index("dispatch") != null)' \
  <<< "$(bd show "$gated" --json)"
check 'owner-only: the answer unblocks the work' gated_ready true
bd close "$gated" --reason 'contract probe done' > /dev/null || true
mv -f "$work/config/policy.save" "$work/config/policy.json"

# Query core through the gateway without the wrapper's parked-label exclusion.
# A label alone would still leak open waits to the compact ready view.
target_ready() {
  bd ready --limit 0 --json | jq -e --arg id "$target" --argjson expected "$1" \
    'type == "array" and (any(.[]; .id == $id) == $expected)'
}
check 'target is ready before dispatch' target_ready true
# Exercise the supervisor's actual held update and release through the gateway.
observed=$(bd create 'exhausted CI' -d probe --acceptance 'awaits host' -l github-actions,repo:contract \
  --external-ref github:org/contract:nightly:job --metadata '{"dispatch_cycles":6,"dispatch_owner":"supervisor"}' --json | jq -er .id)
check 'dispatch recovers exhausted observation' env PATH="$work/client:$PATH" python3 -IB - "$here/../../ops" "$observed" <<'PYTHON'
import sys
sys.path.insert(0, sys.argv[1])
import dispatch
dispatch.dispatch(dispatch.board("show", sys.argv[2])[0], "org/contract")
PYTHON
check 'exhausted observation awaits host unclaimed' jq -e \
  '.[0] | .status == "open" and (.assignee // "") == "" and .metadata.dispatch_owner == null and (.labels | index("needs:host") != null) and (.notes | contains("Dispatch exhausted"))' \
  <<< "$(bd show "$observed" --json)"
check 'claim before parking' bdh_session holder update "$target" --claim
refused 'batch edits cannot alter another claim' 'Claim changed' \
  abuse --data '{"items":[{"kind":"update","update":{"target":{"id":"'"$target"'"},"patch":{"priority":1}}}]}' "$g/issues:batchApply"
refused 'metadata CAS cannot alter another claim' 'Claim changed' \
  abuse --data '{"key":"mark","value":"stale"}' "$g/issues/$target:casMetadata"
claimant=$(bd show "$target" --json | jq -er '.[0].assignee')
refused 'holder cannot reopen and clear the claim in one update' 'Invalid arguments or identity fields' \
  bdh_session holder update "$target" --if-status in_progress --if-assignee "$claimant" \
  --status open --assignee "" --add-label needs:host --unset-metadata dispatch_owner --append-notes exhausted
check 'holder atomically parks a wait through the gateway' bdh_session holder update "$target" \
  --if-status in_progress --if-assignee "$claimant" --status blocked --add-label parked \
  --assignee "" --metadata '{"verify_pr":"7"}' --append-notes 'waiting for PR'
check 'parked wait is blocked and unassigned' jq -e \
  '.[0] | .status == "blocked" and (.assignee // "") == "" and .metadata.verify_pr == "7" and (.labels | index("parked") != null)' \
  <<< "$(bd show "$target" --json)"
check 'parked wait is absent from ready' target_ready false
check 'resume after parking' bd update "$target" --status open --remove-label parked --unset-metadata verify_pr
check 'resumed work returns to ready' target_ready true

cat > "$work/graph.json" <<'JSON'
{"nodes":[{"key":"a","id":"ct-plan42","title":"Prepare","labels":["repo:demo"],"acceptance_criteria":"Prepared"},{"key":"b","title":"Ship","labels":["repo:demo"],"acceptance_criteria":"Shipped","deps":[{"target":"a","type":"blocks"}]}]}
JSON
jq 'del(.nodes[0].id)' "$work/graph.json" > "$work/unkeyed.json"
refused 'graph needs a retry identifier' 'stable first node id' bdh_session writer create --graph "$work/unkeyed.json"
graph=$(bdh_session writer create --graph "$work/graph.json" --json)
ship=$(jq -er '.ids.b' <<< "$graph")
refused 'repeat graph cannot duplicate tasks' 'already exists' bdh_session writer create --graph="$work/graph.json" --json
check 'graph preserves attribution and required fields' jq -e \
  '.[0] | (.created_by | startswith("ct/claude/")) and .metadata.created_via.machine=="ct" and .labels==["repo:demo"] and .acceptance_criteria=="Shipped"' \
  <<< "$(bd show "$ship" --json)"
check 'only unblocked graph tasks are ready' jq -e --arg ship "$ship" \
  'any(.[]; .id=="ct-plan42") and all(.[]; .id!=$ship)' <<< "$(bd ready --limit 100 --json)"
check 'atomic graph retries and readiness' node "$here/road.mjs" "$work/config/gateway-token" "$project" "$core_port"

# Native graph validation skips bug templates. Reject the entire plan, then
# prove a retry, an ordinary follow-up and a blocked sibling keep the same IDs.
cat > "$work/numbered.json" <<'JSON'
{"labels":["repo:demo","ci"],"nodes":[
  {"id":"ct-feedback","key":"p","type":"epic","title":"Faster lint","acceptance_criteria":"Ten cases pass"},
  {"key":"a","title":"Cache results","acceptance_criteria":"Under 300ms"},
  {"key":"b","type":"bug","title":"Reject stale results","acceptance_criteria":"Detect changes","deps":[{"type":"blocks","target":"a"}]}
]}
JSON
refused 'check every template before filing a plan' 'Steps to Reproduce' bdh_session writer create --numbered --graph "$work/numbered.json"
jq '.nodes[2].description="## Steps to Reproduce\nChange the inputs."' "$work/numbered.json" > "$work/fixed.json"
numbered=$(bdh_session writer create --graph - --numbered --json < "$work/fixed.json")
check 'one write after refusal creates the entire numbered plan' jq -e \
  '.ids == {"p":"ct-feedback","a":"ct-feedback.1","b":"ct-feedback.2"}' <<< "$numbered"
refused 'numbered plan retries cannot duplicate work' 'already exists' bdh_session writer create --graph "$work/fixed.json" --numbered
check 'grouped show verifies parentage, labels, attribution and the blocker' jq -e \
  'length == 3 and all(.[]; .metadata.created_via.machine == "ct" and (.labels | sort) == ["ci","repo:demo"])
  and all(.[] | select(.id != "ct-feedback"); .parent == "ct-feedback")
  and any(.[]; .id == "ct-feedback.2" and any(.dependencies[]; .id == "ct-feedback.1" and .dependency_type == "blocks"))' \
  <<< "$(bdh_session writer show ct-feedback ct-feedback.1 ct-feedback.2 --json)"
check 'ordinary children continue after planned children' jq -e '.id=="ct-feedback.3"' \
  <<< "$(bdh_session writer create 'Next task' --parent ct-feedback -l repo:demo --acceptance 'Checked' --json)"
check 'two MCP sessions cannot hold or renew the same task' node "$here/workspace.mjs" "$work/config/gateway-token" "$project" "$core_port"
check "cloud reader authenticates, refuses redirects and honors withdrawal" bash "$here/cloud-read.sh" "$work" "$project" "$core_port"

# Apply the ready exclusions before the server selects the first result.
queue_item() {
  bd create "$1" -d probe --acceptance 'selected by readiness' -l repo:queue -p "$2" --json "${@:3}" | jq -er .id
}
queue_item 'Epic' 0 -t epic >/dev/null
queue_item 'Parked' 0 -l parked >/dev/null
next=$(queue_item 'Actionable' 1)
queue_item 'Blocked' 0 --deps "$next" >/dev/null
check_next() {
  bdh_session reader "$@" -l repo:queue --sort priority --limit 1 --json |
    jq -e --arg id "$next" 'map(.id) == [$id]'
}
check 'ready returns actionable work first' check_next ready
check 'list --ready returns actionable work first' check_next list --ready
activity_matches_ready() {
  local ready snapshot
  ready=$(bdh_session reader ready --limit 100 --json) || return 1
  snapshot=$(bdh_session reader activity --json) || return 1
  jq -e --argjson expected "$(jq -c 'map(.id)' <<< "$ready")" '
    (.ready.items | map(.id)) == $expected' <<< "$snapshot"
}
check 'activity uses the same actionable page as dibs ready' activity_matches_ready

node "$here/parity.mjs" "$client_bin"
node "$here/shared-work.mjs" "$work" "$project" "$core_port"

if ((failures)); then
  echo "$failures contract check(s) failed. Logs:" >&2
  tail -n 15 "$work/gateway.log" "$work/core.log" >&2
  exit 1
fi
echo 'contract: all checks passed'
