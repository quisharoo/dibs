# Sourced by compose-trial.sh and start-hub.sh: stop early, saying why, unless
# a local Docker with Compose v2 is ready.
command -v docker >/dev/null || { echo "Install Docker with Compose v2 first." >&2; exit 1; }
endpoint=${DOCKER_HOST:-}
if [[ -n ${DOCKER_CONTEXT:-} || -z $endpoint ]]; then
  endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
fi
case "$endpoint" in
  unix://*) ;;
  *) echo "Select a local Unix socket Docker context." >&2; exit 1 ;;
esac
if ! error=$(docker info 2>&1 >/dev/null); then
  echo "$error" >&2
  case "$error" in
    *"permission denied"*) echo "Docker socket access denied. Use an account with Docker access." >&2 ;;
    *) echo "Check that Docker is running and the local context is correct." >&2 ;;
  esac
  exit 1
fi
docker compose version >/dev/null || { echo "Install Docker Compose v2." >&2; exit 1; }
