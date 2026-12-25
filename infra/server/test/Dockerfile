# Stand-in for the real server: Ubuntu 24.04 with systemd, and the packages already downloaded so
# that setup.sh can install them without internet access. Used by container_test.py only.
FROM cloudflare/cloudflared:2026.12.2 AS cloudflared
FROM ubuntu:24.04
# Only for networks where downloads must go through a proxy.
ARG APT_PROXY=
COPY proxy-ca.cr[t] /tmp/
RUN if [ -n "$APT_PROXY" ]; then \
      printf 'Acquire::https::Proxy "%s";\nAcquire::https::CaInfo "/tmp/proxy-ca.crt";\n' "$APT_PROXY" > /etc/apt/apt.conf.d/99proxy; \
      sed -i 's,http://,https://,g' /etc/apt/sources.list.d/ubuntu.sources; \
    fi \
 && apt-get update -qq \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
      systemd systemd-sysv systemd-resolved dbus sudo procps ca-certificates >/dev/null \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends --download-only \
      curl gnupg jq openssl iproute2 unattended-upgrades postgresql-16 pgbouncer xz-utils >/dev/null \
 && rm -f /etc/apt/apt.conf.d/99proxy /etc/apt/apt.conf.d/docker-clean
COPY --from=cloudflared /usr/local/bin/cloudflared /usr/bin/cloudflared
CMD ["/sbin/init"]
