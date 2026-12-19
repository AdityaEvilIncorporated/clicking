# syntax=docker/dockerfile:1.7
# Postgres 16 + WAL-G for the Oracle A1 VM (linux/arm64). Also builds on linux/amd64 for CI.
# Build context: infra/oracle-docker/postgres. No apt: BuildKit downloads WAL-G and checks it.

# WAL-G release binary, pinned by version and sha256 per architecture.
# Bump: change the version in both URLs and both checksums (from the release's .sha256 files),
# and the image tag in docker-compose.yml.
FROM scratch AS walg-arm64
ADD --checksum=sha256:6879f30f65147455cadffb04f4612fc6acde617abeb006b0f8ace14a95be505e \
    https://github.com/wal-g/wal-g/releases/download/v3.0.11/wal-g-pg-22.04-aarch64.tar.gz /walg.tar.gz

FROM scratch AS walg-amd64
ADD --checksum=sha256:c321fd71a43553331a69dae5e96954fd3ccdb4978ff92da2365fa7109e6ef462 \
    https://github.com/wal-g/wal-g/releases/download/v3.0.11/wal-g-pg-22.04-amd64.tar.gz /walg.tar.gz

ARG TARGETARCH
FROM walg-${TARGETARCH} AS walg

FROM postgres:16.16-bookworm
RUN --mount=type=bind,from=walg,source=/walg.tar.gz,target=/tmp/walg.tar.gz \
    set -eux; \
    mkdir /tmp/walg; tar -xzf /tmp/walg.tar.gz -C /tmp/walg; \
    install -m 0755 /tmp/walg/wal-g-pg-* /usr/local/bin/wal-g; \
    rm -rf /tmp/walg; \
    wal-g --version

COPY --chmod=0755 walg-archive.sh backup-loop.sh restore-drill-inner.sh sync-roles.sh /usr/local/bin/
COPY --chmod=0755 initdb/ /docker-entrypoint-initdb.d/
