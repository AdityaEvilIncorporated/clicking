"""Static checks on the rendered compose config (docker compose config --format json).

Fails if any service publishes a port, if the backend network can reach the internet,
if Postgres/PgBouncer/Redis share a network with cloudflared, or if an image is unpinned.
Usage: python3 check-compose.py <config.json>
"""
import json
import re
import sys

cfg = json.load(open(sys.argv[1]))
services = cfg["services"]
networks = cfg.get("networks", {})
errors = []

for name, svc in services.items():
    if svc.get("ports"):
        errors.append(f"{name} publishes ports {svc['ports']}")
    if svc.get("network_mode") == "host":
        errors.append(f"{name} uses host networking")
    image = svc.get("image", "")
    tag = image.rsplit(":", 1)[-1] if ":" in image.split("/")[-1] else ""
    if not tag or tag == "latest":
        errors.append(f"{name} image is not pinned: {image!r}")
    elif "build" not in svc and not re.search(r"\d+\.\d+", tag):
        errors.append(f"{name} image tag is not an exact version: {image!r}")

if not networks.get("backend", {}).get("internal"):
    errors.append("network backend must be internal: true")

def nets(svc):
    n = svc.get("networks") or {}
    return set(n if isinstance(n, (list, dict)) else [])

private = {"postgres", "pgbouncer", "redis"}
for name in ("pgbouncer", "redis"):
    if name in services and nets(services[name]) != {"backend"}:
        errors.append(f"{name} must be on backend only, has {sorted(nets(services[name]))}")
if "cloudflared" in services:
    shared = {n for p in private if p in services for n in nets(services[p])} & nets(services["cloudflared"])
    if shared:
        errors.append(f"cloudflared shares {sorted(shared)} with the database tier")

if errors:
    print("check-compose: FAIL")
    for e in errors:
        print(" -", e)
    sys.exit(1)
print(f"check-compose: OK ({len(services)} services, no published ports, backend internal)")
