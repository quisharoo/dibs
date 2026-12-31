#!/usr/bin/env bash
# backup.sh calls this only after publishing a complete snapshot.
set -euo pipefail
base=${1:?usage: prune-backups.sh <backups dir>}
keep=7

# UTC names sort oldest first. Ignore pending stages, links and unrelated files.
export LC_ALL=C
shopt -s nullglob
snapshots=()
for dir in "$base"/????????T??????Z; do
  [[ -d $dir && ! -L $dir && ${dir##*/} =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || continue
  snapshots+=("$dir")
done

count=${#snapshots[@]}
for ((i = 0; i < count - keep; i++)); do
  rm -rf -- "${snapshots[i]}"
done
echo "Kept $((count - i)) Beads snapshots, pruned $i."
