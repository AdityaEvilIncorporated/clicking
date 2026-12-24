#!/usr/bin/env python3
"""The load and isolation test on one computer, without Google or Cloudflare (T-063).

    infra/server/load/local.py               the API as a Cloudflare Worker (T-063)
    infra/server/load/local.py --on-server   the API on the database server itself (T-118)
Needs Docker, Python 3 and pnpm install.

What runs:
  - the database server: setup.sh in the container of ../test, 1 GB of memory and a quarter of a
    processor, like an e2-micro that has used up its short bursts;
  - PgBouncer in transaction mode in place of Hyperdrive, with the same four pools and sizes. It
    does not reset a connection between clinics, which is stricter than Hyperdrive;
  - the real Worker in `wrangler dev` with the four Hyperdrive bindings, and the three sites with
    their /api proxy in `wrangler pages dev`;
  - run.ts, while encrypted backups run one after another: first like a busy hour, then as fast as
    it goes. 12 clinics with 40 patients in 8 hours make 0.9 calls a second; a busy hour is three
    times that.
With --on-server the container also runs the real API service, installed by soma-api-release, and
PgBouncer from Ubuntu. The sites reach it through a small forwarder in place of the tunnel. It also
tests live updates, updates, a crash, a version that does not work and the clean-up of recordings.
Files then go to a stand-in for Google Storage on this computer.
It does not prove: the delay between Cloudflare and Mumbai, Hyperdrive itself, Cloudflare's own
processing times, Google Cloud Storage (files stay
in the Worker's memory here), or a real e2-micro. infra/server/README.md says how to repeat it for real.
"""
import argparse
import base64
import hashlib
import hmac
import http.server
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
API = ROOT / "apps/api"
BOX, POOL, IMAGE = "soma-load", "soma-load-pool", "soma-server-test"
options = argparse.ArgumentParser()
options.add_argument("--hold", action="store_true", help="only start everything, and keep it until Ctrl+C")
options.add_argument("--on-server", action="store_true", help="the API runs on the database server")
opt = options.parse_args()
work = Path(tempfile.mkdtemp())
processes = []
ROLES = {"CONTROL": ("clinic_app", "soma_control", 8), "PATIENT": ("clinic_app", "soma_patient", 8),
         "AUTH": ("clinic_auth", "soma_control", 5), "SWEEPER": ("clinic_storage_sweeper", "soma_patient", 5)}
key, secret, proxy_key = base64.b64encode(secrets.token_bytes(32)).decode(), secrets.token_hex(32), secrets.token_hex(32)
NODE_CACHE = Path("/tmp/nodedist")
api = None


class Google(http.server.BaseHTTPRequestHandler):
    """Google Storage: a token, and files kept in memory. Also serves the Node download."""

    files = {}

    def log_message(self, *_):
        pass

    def answer(self, body):
        self.send(200, json.dumps(body).encode())

    def send(self, status, data):
        self.send_response(status)
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def name(self):
        path, _, query = self.path.partition("?")
        return urllib.parse.unquote(path.partition("/o/")[2]), dict(urllib.parse.parse_qsl(query))

    def do_GET(self):
        name, query = self.name()
        if self.path.startswith("/v"):
            file = NODE_CACHE / self.path.split("/")[-1]
            if not file.exists():
                NODE_CACHE.mkdir(exist_ok=True)
                run("curl", "-fsS", "-o", str(file), f"https://nodejs.org/dist{self.path}")
            return self.send(200, file.read_bytes())
        if name:
            if name not in self.files:
                return self.send(404, b"{}")
            return self.send(200, self.files[name]) if query.get("alt") else self.answer({"name": name, "size": len(self.files[name])})
        if "/o?" in self.path:
            return self.answer({"items": [{"name": n} for n in sorted(self.files) if n.startswith(query.get("prefix", ""))]})
        self.answer({"access_token": "made-up", "expires_in": 3600, "location": "ASIA-SOUTH1"})

    def do_POST(self):
        body = self.rfile.read(int(self.headers["content-length"]))
        _, query = self.name()
        if "/b/load-files/" in self.path:
            self.files[query["name"]] = body
        self.answer({"name": query.get("name"), "access_token": "made-up", "expires_in": 3600, "size": len(body),
                     "md5Hash": base64.b64encode(hashlib.md5(body).digest()).decode()})

    def do_DELETE(self):
        self.send(204 if self.files.pop(self.name()[0], None) is not None else 404, b"")


def run(*cmd, **kw):
    r = subprocess.run(cmd, capture_output=True, text=True, **kw)
    if r.returncode:
        raise SystemExit(f"command failed: {cmd[:8]}\n{r.stdout[-2000:]}\n{r.stderr[-2000:]}")
    return r.stdout


def box(command, **kw):
    return run("docker", "exec", "-i", BOX, "bash", "-c", command, **kw)


def background(cmd, log, **kw):
    p = subprocess.Popen(cmd, stdout=open(work / log, "w"), stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=True, **kw)
    processes.append(p)
    return p


def wait_http(url, log):
    for _ in range(120):
        try:
            with urllib.request.urlopen(url, timeout=5) as r:
                return r.read().decode()
        except OSError:
            time.sleep(0.5)
    raise SystemExit(f"{url} did not start:\n{(work / log).read_text()[-3000:]}")


def cpu_ms(group):
    """Processor time of the workerd processes in a process group."""
    total = 0
    for stat in Path("/proc").glob("[0-9]*/stat"):
        try:
            name, rest = re.match(r"\d+ \((.*)\) (.*)", stat.read_text()).groups()
        except (OSError, AttributeError):
            continue
        f = rest.split()
        if name.startswith("workerd") and int(f[2]) == group:
            total += int(f[11]) + int(f[12])
    return total * 1000 / os.sysconf("SC_CLK_TCK")


def statements():
    """SQL statements since the last call, and how many of them only start or end a transaction."""
    log = box("cat /var/log/postgresql/postgresql-16-main.log; truncate -c -s 0 /var/log/postgresql/postgresql-16-main.log")
    found = re.findall(r"clinic_\w+@\w+ LOG:  (?:statement|execute <\w+>): *(\w*)", log)
    (work / "statements.log").write_text(log)
    return len(found), sum(word.lower() in ("begin", "commit", "rollback") for word in found)


def api_cpu_ms():
    """Processor time of the API service in the container, and of its connection pool."""
    stats = [box(f"cat /proc/$(systemctl show -P MainPID {s})/stat").rpartition(") ")[2].split() for s in ("soma-api", "soma-pool")]
    return [(int(f[11]) + int(f[12])) * 1000 / os.sysconf("SC_CLK_TCK") for f in stats]


def resident(process):
    """MB of the container's memory that a program uses for itself."""
    out = box(f"for p in $(pgrep -f '{process}'); do grep -h RssAnon /proc/$p/status; done || true")
    return sum(int(n) for n in re.findall(r"\d+", out)) // 1024


def install_api(entry, note):
    """Builds and installs a version. Returns the server's last words."""
    package = work / "api.tgz"
    run("node", str(HERE.parent / "build-api.mjs"), str(package), str(entry), cwd=ROOT)
    run("docker", "cp", str(package), f"{BOX}:/setup/api.tgz")
    r = subprocess.run(["docker", "exec", BOX, "soma-api-release", "install", "/setup/api.tgz"], capture_output=True, text=True)
    last = (r.stdout + r.stderr).strip().splitlines()[-1]
    print(f"  {note}: {last}", flush=True)
    return r.returncode, last


def cookie(token):
    signature = base64.b64encode(hmac.new(secret.encode(), token.encode(), "sha256").digest()).decode()
    return "better-auth.session_token=" + urllib.parse.quote(f"{token}.{signature}", safe="")


def stream(clinic, last_id=None):
    """Opens a live-update connection as a browser does. Lines arrive in the returned list."""
    headers = {"cookie": cookie(clinic["receptionToken"]), "x-clinic-id": clinic["id"], "accept": "text/event-stream"}
    if last_id:
        headers["last-event-id"] = last_id
    lines = []

    def read():
        try:
            with urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:8788/api/realtime/stream", headers=headers), timeout=60) as r:
                for line in r:
                    lines.append(line.decode().strip())
        except OSError:
            pass
        lines.append("END")

    threading.Thread(target=read, daemon=True).start()
    return lines


def until(seconds, ready, what):
    end = time.time() + seconds
    while time.time() < end:
        if ready():
            return
        time.sleep(0.2)
    raise SystemExit(f"not seen within {seconds} seconds: {what}")


def cgroup(kind):
    pid = run("docker", "inspect", "-f", "{{.State.Pid}}", BOX).strip()
    path = re.search(rf"^\d+:(?:{kind})?:(.*)$", Path(f"/proc/{pid}/cgroup").read_text(), re.M).group(1).removesuffix("/init.scope")
    old = Path(f"/sys/fs/cgroup/{kind}{path}")
    return (old, True) if old.exists() else (Path(f"/sys/fs/cgroup{path}"), False)


def server_cpu_ms():
    """Processor time the server container has used so far."""
    group, old = cgroup("cpuacct")
    if old:
        return int((group / "cpuacct.usage").read_text()) / 1e6
    return int(re.search(r"usage_usec (\d+)", (group / "cpu.stat").read_text()).group(1)) / 1e3


def memory():
    """MB in use by the container that can't simply be dropped (programs, shared memory, kernel), and swap."""
    group, old = cgroup("memory")
    m = {k: int(v) for k, v in (line.split() for line in (group / "memory.stat").read_text().splitlines())}
    if old:
        used = m["total_rss"] + m.get("total_shmem", 0) + int((group / "memory.kmem.usage_in_bytes").read_text())
        swap = m.get("total_swap", 0)
    else:
        used, swap = m["anon"] + m["shmem"] + m["kernel"], int((group / "memory.swap.current").read_text())
    return used // 2**20, swap // 2**20


def start_worker(settings):
    print("Starting the Worker with the four Hyperdrive bindings, and the three sites", flush=True)
    # The real Worker, with a files bucket that lives in its memory.
    (work / "worker.ts").write_text(
        f"import {{ createFakeGcs }} from '{ROOT}/packages/station/src/storage/fake-gcs';\n"
        "const bucket = createFakeGcs('load-files');\nconst real = globalThis.fetch;\n"
        "globalThis.fetch = (input, init) => {\n"
        "  const url = input instanceof Request ? input.url : String(input);\n"
        "  if (url === 'https://token.example.test/') return Promise.resolve(Response.json({ access_token: 'test-token', expires_in: 3600 }));\n"
        "  return url.startsWith('https://storage.googleapis.com/') ? bucket.fetch(url, init) : real(input, init);\n};\n"
        f"export * from '{API}/src/worker';\nexport {{ default }} from '{API}/src/worker';\n")
    config = work / "bindings.mjs"
    config.write_text(
        "import { writeFileSync } from 'node:fs';\n"
        f"const m = await import('{ROOT}/infra/deploy/api-config.mjs');\n"
        "const b = m.HYPERDRIVES.map((h) => ({ binding: h.binding, id: '0'.repeat(32) }));\n"
        f"writeFileSync('{API}/wrangler.load.json', JSON.stringify({{ ...m.withBindings(m.readApiConfig(), 'preview', b), main: '{work}/worker.ts' }}));\n")
    run("node", str(config))
    (work / "vars").write_text("".join(f"{k}='{v}'\n" for k, v in settings.items()))
    global api
    api = background([wrangler, "dev", "-c", "wrangler.load.json", "--env", "preview", "--port", "8787", "--inspector-port", "9230", "--env-file", str(work / "vars")], "api.log", cwd=API,
                     env={**quiet, **{f"CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HD_{n}": f"postgres://{role}:{passwords[role]}@{ip}:6432/{n.lower()}?sslmode=disable" for n, (role, _, _) in ROLES.items()}})
    wait_http("http://127.0.0.1:8787/health", "api.log")


def start_on_server(fake, settings):
    print("Installing the API on the server, and starting the three sites", flush=True)
    settings["API_PROXY_KEY"] = proxy_key
    for name, value in settings.items():
        box(f"soma-api-settings {name}", input=value)
    # The real program. Only Google's addresses lead to the stand-in.
    (work / "node.ts").write_text(
        "const real = globalThis.fetch;\nglobalThis.fetch = (input, init) => {\n"
        "  const url = input instanceof Request ? input.url : String(input);\n"
        f"  if (url === 'https://token.example.test/') return real('{fake}/token', init);\n"
        f"  return real(url.startsWith('https://storage.googleapis.com/') ? url.replace('https://storage.googleapis.com', '{fake}') : input, init);\n}};\n"
        f"await import('{API}/src/node');\n")
    code, _ = install_api(work / "node.ts", "first version")
    if code:
        raise SystemExit(box("journalctl -u soma-api-trial -u soma-api -u soma-pool -n 40 --no-pager") + (signal.pause() or "" if opt.hold else ""))
    # In place of the tunnel: from the sites on this computer to the API's private port.
    box("cat > /etc/systemd/system/test-tunnel.socket", input="[Socket]\nListenStream=0.0.0.0:8080\n")
    box("cat > /etc/systemd/system/test-tunnel.service", input="[Service]\nExecStart=/usr/lib/systemd/systemd-socket-proxyd 127.0.0.1:8787\n")
    box("systemctl daemon-reload && systemctl start test-tunnel.socket")


def server_checks(env):
    """Live updates, the sign-in cookie, and soma-check's view of the sandbox."""
    print("\nOn the server", flush=True)
    clinics = json.loads((HERE / "clinics.json").read_text())
    lines, other = stream(clinics[0]), stream(clinics[1])
    until(10, lambda: ": connected" in lines and ": connected" in other, "live-update connections")
    run("pnpm", "exec", "tsx", str(HERE / "run.ts"), "http://127.0.0.1:8788", "--visits", cwd=ROOT, env=env)
    until(5, lambda: any(line.startswith("event:") for line in lines), f"a live update (got {lines})")
    assert not any(line.startswith("event:") for line in other), other
    print(f"  live updates arrive ({sum(line.startswith('event:') for line in lines)} in one visit, {', '.join(sorted({line[7:] for line in lines if line.startswith('event:')}))}), and not at another clinic")
    last = [line[4:] for line in lines if line.startswith("id: ")][-1]
    started = time.time()
    box("systemctl restart soma-api")
    until(20, lambda: lines[-1] == "END", "the old connection to end")
    again = stream(clinics[0], last)
    until(20, lambda: "event: realtime.resync" in again, "the reload message after a restart")
    print(f"  after a restart the browser reconnects and is told to reload ({time.time() - started:.1f} s in all)")
    report = subprocess.run(["docker", "exec", BOX, "soma-check"], capture_output=True, text=True).stdout
    print("  soma-check:\n" + "\n".join("  " + line for line in report[report.index("API\n"):report.index("Backup\n")].splitlines()))
    assert "FAIL" not in report[report.index("API\n"):report.index("Backup\n")]


def crash_checks(run_ts, env):
    """An update, a crash and a hang under load, a broken version, and recordings after a crash."""
    run("docker", "update", "--cpus", "0.25", BOX)
    print("\nUpdate, crash and hang, each during 20 seconds at five times the average load", flush=True)
    failed = False
    for title, action in (
        ("update", lambda: install_api(work / "node.ts", "new version")),
        ("crash", lambda: box("systemctl kill -s KILL soma-api")),
    ):
        load = subprocess.Popen([*run_ts, "--seconds", "20", "--pause", "3300", "--json", str(work / "load.json")], cwd=ROOT, env=env, stdout=subprocess.PIPE, text=True)
        time.sleep(6)
        started = time.time()
        action()
        while "true" not in box("curl -sS --max-time 30 http://127.0.0.1:8787/health || true"):
            time.sleep(0.2)
        back = time.time() - started
        load.communicate()
        result = json.loads((work / "load.json").read_text())
        print(f"  {title}: answering again after {back:.1f} s; {result['calls']} calls, failed: {result['failures'] or 'none'}", flush=True)
        failed |= title == "update" and bool(result["failures"])
    audio = lambda: [n for n in Google.files if n.startswith("scribe-audio/")]  # noqa: E731
    ended, left = time.time(), len(audio())
    assert left, "no recordings to clean up"
    started = time.time()
    box("systemctl kill -s STOP soma-api")
    until(150, lambda: "true" in box("curl -sS --max-time 3 http://127.0.0.1:8787/health 2>/dev/null || true"), "the watch to restart a hung API")
    print(f"  hang: the watch restarted it after {time.time() - started:.0f} s")
    (work / "broken.ts").write_text(f"setTimeout(() => process.exit(1), 2000);\nawait import('{API}/src/node');\n")
    code, last = install_api(work / "broken.ts", "a version that stops after 2 seconds")
    (work / "broken2.ts").write_text(f"if (!process.env.SOMA_PORT) process.exit(1);\nawait import('{work}/node.ts');\n")
    code2, last2 = install_api(work / "broken2.ts", "a version that only fails after it took over")
    alive = "true" in box("curl -sS --max-time 30 http://127.0.0.1:8787/health")
    failed |= not (code and code2 and "is running again" in last2 and alive)

    # Sign out at the end: the reply must delete the cookie on the site's own address.
    request = urllib.request.Request("http://127.0.0.1:8788/api/auth/sign-out", data=b"{}", method="POST", headers={
        "cookie": cookie(json.loads((HERE / "clinics.json").read_text())[11]["receptionToken"]), "content-type": "application/json", "origin": "http://127.0.0.1:8788"})
    with urllib.request.urlopen(request, timeout=20) as r:
        cookies = r.headers.get_all("set-cookie") or []
    assert any("session_token=;" in c and "Domain" not in c for c in cookies), cookies
    print(f"  sign-in cookies pass through the site's own address ({len(cookies)} in the sign-out reply)")
    print(f"  recordings that the crash left behind: {left} files", flush=True)
    until(330 - (time.time() - ended), lambda: not audio(), "all recordings deleted")
    print(f"  all deleted at most {time.time() - ended:.0f} s after the last browser went silent (limit 300)")
    return failed or time.time() - ended > 300


signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
try:
    for name in (BOX, POOL):
        subprocess.run(["docker", "rm", "-f", name], capture_output=True)
    if subprocess.run(["docker", "image", "inspect", IMAGE], capture_output=True).returncode:
        raise SystemExit("run infra/server/test/container_test.py first: it builds the server image")
    print("Setting up the database server (1 GB, a quarter of a processor under load)", flush=True)
    run("docker", "run", "-d", "--name", BOX, "--privileged", "--cgroupns=private", "-m", "1g", "--memory-swap", "3g",
        "-p", "127.0.0.1:18080:8080",
        "--tmpfs", "/run", "--tmpfs", "/tmp", IMAGE)
    ip, gateway = run("docker", "inspect", "-f", "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.Gateway}}{{end}}", BOX).split()
    google = http.server.ThreadingHTTPServer((gateway, 0), Google)
    threading.Thread(target=google.serve_forever, daemon=True).start()
    fake = f"http://{gateway}:{google.server_port}"
    box("until systemctl is-system-running 2>/dev/null | grep -qE 'running|degraded'; do sleep 0.3; done; "
        "mount --make-rshared /; "  # as on a real machine. Docker's root is private, and systemd then can't hand over credentials
        "mkdir -p -m 755 /etc/soma /setup")
    box("cat > /etc/soma/test.env && chmod 644 /etc/soma/test.env", input=f"TEST_CONTAINER=yes\nNODE_DIST={fake}\nTUNNEL_WAIT_TRIES=1\nTUNNEL_IP_VERSION=4\nGCS_API={fake}\nMETADATA={fake}\n")
    box("cat > /etc/soma/tunnel-token && chmod 600 /etc/soma/tunnel-token",
        input=base64.b64encode(json.dumps({"a": "0" * 32, "t": str(uuid.uuid4()), "s": "AAAA"}).encode()).decode())
    gpg = {**os.environ, "GNUPGHOME": str(work / "gpg")}
    (work / "gpg").mkdir(mode=0o700)
    run("gpg", "--batch", "--quiet", "--passphrase", "", "--quick-gen-key", "load@example.test", "default", "default", "never", env=gpg)
    (work / "backup-public-key.asc").write_text(run("gpg", "--batch", "--armor", "--export", env=gpg))
    for f in [*HERE.parent.glob("*.sh"), ROOT / "infra/backup/lib.sh", ROOT / "infra/backup/verify-backup.sh", work / "backup-public-key.asc"]:
        run("docker", "cp", str(f), f"{BOX}:/setup/{f.name}")
    # soma-check at the end fails on purpose here: test machine, no tunnel.
    setup = subprocess.run(["docker", "exec", BOX, "bash", "/setup/setup.sh", "--no-cloudflare", *(["--with-api"] if opt.on_server else [])], capture_output=True, text=True)
    if "Final check" not in setup.stdout:
        raise SystemExit(setup.stdout + setup.stderr)

    passwords = {role: secrets.token_hex(16) for role in ("clinic_app", "clinic_auth", "clinic_storage_sweeper")}
    if not opt.on_server:
        box("cd / && runuser -u postgres -- psql -X -q", input="".join(f"ALTER ROLE {r} LOGIN PASSWORD '{p}';" for r, p in passwords.items()))
    passwords["soma_owner"] = box("soma-migration-login open").strip()
    pool = work / "pool"
    pool.mkdir(mode=0o755)
    (pool / "ca.crt").write_text(box("cat /etc/soma/ca/ca.crt"))
    (pool / "users.txt").write_text("".join(f'"{r}" "{p}"\n' for r, p in passwords.items()))
    origin = "host=127.0.0.1 port=5432"
    (pool / "pgbouncer.ini").write_text(
        "[databases]\n"
        + "".join(f"{n.lower()} = {origin} dbname={db} pool_size={size}\n" for n, (_, db, size) in ROLES.items())
        + "".join(f"{db} = {origin} dbname={db} pool_mode=session\n" for db in ("soma_control", "soma_patient"))
        + "[pgbouncer]\nlisten_addr = 0.0.0.0\nlisten_port = 6432\nauth_type = plain\nauth_file = /pool/users.txt\n"
        "pool_mode = transaction\nmax_client_conn = 1000\nserver_tls_sslmode = verify-ca\nserver_tls_ca_file = /pool/ca.crt\n"
        "ignore_startup_parameters = extra_float_digits\n")
    run("docker", "run", "-d", "--name", POOL, "--network", f"container:{BOX}", "-v", f"{pool}:/pool:ro",
        "--entrypoint", "pgbouncer", "edoburu/pgbouncer:latest", "/pool/pgbouncer.ini")
    time.sleep(1)

    print("Creating the tables and 12 made-up clinics", flush=True)
    owner = {**os.environ, "CLINIC_DB_ENCRYPTION_KEY": key,
             **{f"{n}_OWNER_DATABASE_URL": f"postgres://soma_owner:{passwords['soma_owner']}@{ip}:6432/soma_{n.lower()}" for n in ("CONTROL", "PATIENT")}}
    for command in ("migrate", "seed"):
        run("pnpm", "--filter", "@clinic-os/db", "run", command, cwd=ROOT, env=owner)
    (HERE / "clinics.json").unlink(missing_ok=True)
    print(run("pnpm", "exec", "tsx", str(HERE / "data.ts"), cwd=ROOT, env=owner), end="")
    box("soma-migration-login close")

    google_key = run("openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048")
    account = json.dumps({"type": "service_account", "client_email": "load@example.test", "private_key": google_key, "token_uri": "https://token.example.test/"})
    settings = {"GCS_BUCKET": "load-files", "GCP_SA_KEY_JSON": account, "APP_ENV": "preview", "AI_MODE": "mock",
                "CLINIC_DB_ENCRYPTION_KEY": key, "BETTER_AUTH_SECRET": secret, "BETTER_AUTH_URL": "http://127.0.0.1:8788",
                "WEB_ORIGIN": "http://127.0.0.1:8788,http://127.0.0.1:8789", "PUBLIC_ORIGIN": "http://127.0.0.1:8790"}
    wrangler = str(API / "node_modules/.bin/wrangler")
    quiet = {**os.environ, "WRANGLER_SEND_METRICS": "false", "CI": "1", "WRANGLER_REGISTRY_PATH": str(work / "registry")}
    if opt.on_server:
        start_on_server(fake, settings)
    else:
        start_worker(settings)
    for i, app in enumerate(("web", "admin", "public")):
        if not (ROOT / f"apps/{app}/dist/index.html").exists():
            run("pnpm", "--filter", f"@clinic-os/app-{app}", "build", cwd=ROOT)
        site = work / f"site-{app}"
        run("node", str(ROOT / "infra/deploy/pages-site.mjs"), app, f"clinic-os-{app}", "http://127.0.0.1:18080" if opt.on_server else "clinic-os-api-preview", str(site))
        if opt.on_server:
            (site / ".dev.vars").write_text(f"API_PROXY_KEY={proxy_key}\n")
        port = 8788 + i
        background([wrangler, "pages", "dev", "--port", str(port), "--inspector-port", str(9231 + i), *([] if opt.on_server else ["--service", "API=clinic-os-api-preview"])], f"{app}.log", cwd=site, env=quiet)
        page = wait_http(f"http://127.0.0.1:{port}/", f"{app}.log")
        health = wait_http(f"http://127.0.0.1:{port}/api/health", f"{app}.log")
        assert "<html" in page and json.loads(health) == {"ok": True}, (app, health[:200])
        print(f"  {app}: the site loads and /api/health answers {health}")

    if opt.hold:
        print(f"Ready. BETTER_AUTH_SECRET={secret} (made up). API log: {work}/api.log. Ctrl+C removes it all.", flush=True)
        signal.pause()
    try:
        with urllib.request.urlopen("http://127.0.0.1:8790/api/public/checkin/test-clinic-alpha/info", timeout=20) as r:
            answer = r.read().decode()
    except urllib.error.HTTPError as err:
        answer = err.read().decode()
    # DOCK_DISABLED: the clinic was found, and doesn't use QR check-in.
    assert "Alpha" in answer or "DOCK_DISABLED" in answer, answer[:300]
    print("  public: the check-in form reaches the clinic on the same address")

    run_ts = ["pnpm", "exec", "tsx", str(HERE / "run.ts"), "http://127.0.0.1:8788"]
    env = {**os.environ, "BETTER_AUTH_SECRET": secret}

    print("\nOne visit, counting SQL statements", flush=True)
    box("cd / && runuser -u postgres -- psql -X -q", input="ALTER SYSTEM SET log_statement = 'all'; SELECT pg_reload_conf();")
    run(*run_ts, "--visits", "--json", str(work / "warm.json"), cwd=ROOT, env=env)  # the first calls also load the Worker
    time.sleep(1)
    statements()
    print(run(*run_ts, "--visits", "--json", str(work / "one.json"), cwd=ROOT, env=env))
    time.sleep(1)
    (n, edges), one = statements(), json.loads((work / "one.json").read_text())
    print(f"{n} statements in {one['calls']} calls: {n / one['calls']:.1f} per call, {n * 40} per clinic day of 40 visits "
          f"({edges} of {n} only start or end a transaction)")
    box("cd / && runuser -u postgres -- psql -X -q", input="ALTER SYSTEM RESET log_statement; SELECT pg_reload_conf();")

    failed = False
    # Processors, title, seconds, pause between calls, backups. An e2-micro may use a quarter of a
    # processor all day, and up to two for short periods.
    phases = ((0.25, "a busy hour", 40, 4500, False), (0.25, "a busy hour, one backup after another", 40, 4500, True),
              (0.25, "as fast as it goes", 20, 0, False))
    if opt.on_server:
        server_checks(env)
        # With its made-up token cloudflared can only start and fail, again and again.
        box("systemctl stop soma-tunnel")
        idle = server_cpu_ms()
        time.sleep(20)
        idle = (server_cpu_ms() - idle) / 20
        print(f"server processing without any calls: {idle:.0f} ms a second")
        phases = ((0.25, "twice the average", 60, 9000, False), (0.25, "a busy hour", 40, 4500, False),
                  (0.25, "as fast as it goes", 25, 0, False),
                  (2, "five times the average, one backup after another", 40, 3300, True),
                  (2, "ten times the average", 30, 1000, False))
    for cpus, title, seconds, pause, with_backups in phases:
        run("docker", "update", "--cpus", str(cpus), BOX)
        title = f"{title}, {cpus} processors"
        print(f"\n12 clinics at once, {title}, {seconds} seconds", flush=True)
        before = api_cpu_ms() if opt.on_server else [cpu_ms(api.pid)]
        server, started, backups, peak = server_cpu_ms(), time.time(), [], (0, 0)
        load = subprocess.Popen([*run_ts, "--seconds", str(seconds), "--pause", str(pause), "--json", str(work / "load.json")],
                                cwd=ROOT, env=env, stdout=subprocess.PIPE, text=True)

        def backup():
            while with_backups and load.poll() is None:
                begin = time.time()
                box("systemctl start soma-backup")
                backups.append(time.time() - begin)

        thread = threading.Thread(target=backup)
        thread.start()
        while load.poll() is None:
            peak = tuple(map(max, peak, memory()))
            time.sleep(2)
        after = api_cpu_ms() if opt.on_server else [cpu_ms(api.pid)]
        spent, server, took = [b - a for a, b in zip(before, after)], server_cpu_ms() - server, time.time() - started
        print(load.stdout.read())
        thread.join()
        failed |= load.returncode != 0
        result = json.loads((work / "load.json").read_text())
        n = result["calls"]
        where = f"API {spent[0] / n:.1f} ms, connection pool {spent[1] / n:.1f} ms, whole server" if opt.on_server else f"Worker {spent[0] / n:.1f} ms (local workerd, whole process), server"
        print(f"{n / took:.1f} calls a second; processing per call: {where} {server / n:.1f} ms{' with the backups' if with_backups else ''}")
        if opt.on_server:
            print(f"memory of the programs now: API {resident('server.mjs')} MB, pool {resident('pgbouncer')} MB")
        print(f"server memory in use at most {peak[0]} MB of 1024, swap {peak[1]} MB")
        if backups:
            print(f"{len(backups)} backups of both databases finished, {max(backups):.0f} seconds at most")
    if opt.on_server:
        failed |= crash_checks(run_ts, env)
    # soma-check tries sign-ins that must be refused.
    errors = box("grep -hE 'FATAL|PANIC|out of memory' /var/log/postgresql/*.log | grep -vE 'no pg_hba.conf entry|Peer authentication failed' || true").strip()
    print(f"database errors: {errors[:1000] or 'none'}")
    sys.exit(failed or bool(errors))
finally:
    for p in processes:
        try:
            os.killpg(p.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    for name in (POOL, BOX):
        subprocess.run(["docker", "rm", "-f", name], capture_output=True)
    (API / "wrangler.load.json").unlink(missing_ok=True)
    (HERE / "clinics.json").unlink(missing_ok=True)
    if os.environ.get("KEEP"):
        print(f"kept the logs in {work}")
    else:
        shutil.rmtree(work, ignore_errors=True)
