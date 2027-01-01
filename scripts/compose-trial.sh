#!/usr/bin/env bash
# Start the disposable Compose trial from this checkout.
set -euo pipefail
cd "$(dirname "$0")/.."
echo "Dibs local trial (separate from your shared tasks)" >&2
source scripts/compose-docker.sh
docker compose up --build --wait
docker compose exec -T hub dibs ready --limit 1
