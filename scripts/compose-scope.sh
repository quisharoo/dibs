#!/usr/bin/env bash
# Compare the checked-out merge result with its exact base. Unknown paths,
# renames out of scope and main pushes must exercise both architectures.
set -euo pipefail
base=${1:-}
if [[ -z "$base" ]]; then
  echo full
  exit 0
fi
# Only exclude inputs outside the Docker build context and Compose tests. The
# image serves docs/client.md, so that one counts.
if git diff --quiet --no-renames "$base" HEAD -- . ':(exclude)ops/**' ':(exclude,glob)docs/**/*.md' ':(exclude)README.md' &&
  git diff --quiet --no-renames "$base" HEAD -- docs/client.md; then
  echo unrelated
elif [[ $? != 1 ]]; then
  exit 1
elif git diff --quiet --no-renames "$base" HEAD -- compose.yaml compose.hub.yaml Dockerfile .dockerignore \
    hub/local.sh hub/compose-hub.sh hub/door scripts/start-hub.sh scripts/compose-docker.sh 'scripts/contract/compose-*' .github/workflows/ci.yml scripts/compose-scope.sh; then
  echo quickstart
elif [[ $? == 1 ]]; then
  echo full
else
  exit 1
fi
