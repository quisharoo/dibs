# Binaries for the build platform (amd64 or arm64). With a reviewed core pin
# for this arch the core is downloaded; without one it builds here from source,
# so the host never needs Go.
FROM debian:trixie-slim AS binaries
WORKDIR /app
# core-* always matches the patch, plus core-linux-<arch>.pin files when present.
COPY hub/prepare-core.sh hub/core-* hub/deploy.sh hub/
COPY scripts/install-binary.sh scripts/
COPY scripts/contract/fetch.sh scripts/contract/
# Only an unpinned architecture needs a Go bootstrap toolchain. prepare-core.sh
# selects the exact Go version and verifies the source or release digest.
RUN set -eu; \
    set -- ca-certificates curl; \
    if [ ! -f "hub/core-linux-$(dpkg --print-architecture).pin" ]; then \
      set -- "$@" git golang-go; \
    fi; \
    apt-get update && apt-get install -y --no-install-recommends "$@" && \
    bash scripts/contract/fetch.sh /opt/dibs --auto

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl git jq openssl procps python3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=binaries /opt/dibs /opt/dibs

COPY hub/package.json hub/package-lock.json hub/
RUN npm ci --prefix hub --omit=dev --ignore-scripts
COPY hub/*.js hub/local.sh hub/dolt-root.sh hub/work-prefix hub/
COPY scripts/beads-attribution.py scripts/beads-read.py scripts/beads-ready.json scripts/
# Only the shared hub (compose.hub.yaml) uses these: the client installer and
# guide it serves, and its enrollment and backup scripts.
COPY hub/compose-hub.sh hub/register.sh hub/revoke.sh hub/backup.sh hub/snapshot.sh \
    hub/prune-backups.sh hub/conventions.md.example hub/
COPY scripts/install.sh scripts/install-binary.sh scripts/install-wrapper.sh \
    scripts/beads-agent-setup.js scripts/beads-task-hook scripts/
COPY docs/client.md docs/

# Docker seeds the named volume with this private directory on first use.
RUN install -d -o node -g node -m 700 /data/state \
    && ln -s /data/state/client/bdh /usr/local/bin/dibs
USER node
# Upstream bd sends anonymous usage metrics by default; this image keeps them off.
ENV HOME=/data/state/home BD_DISABLE_METRICS=1
CMD ["bash", "hub/local.sh", "/data/state", "/opt/dibs/core/bd", "/opt/dibs/bd", "/opt/dibs/dolt"]
