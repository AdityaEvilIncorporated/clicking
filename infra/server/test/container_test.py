#!/usr/bin/env python3
"""Runs the real start.sh, setup.sh, migrate.sh, first-admin.sh and backup against a throwaway container (T-063).

    infra/server/test/container_test.py        needs Docker, Python 3, gpg, pnpm install

Stand-ins: `gcloud` (fake_gcloud.py), and Cloudflare's API, Google Storage and Google's metadata
service (the class Fake). Everything else is real: systemd, apt packages, Postgres 16, TLS,
cloudflared (which can't connect with a made-up token, so its check stays "still connecting").
It does not prove: Google sign-in, IPv6, the tunnel, or that Cloudflare accepts these requests.
Made-up data only. Takes one to two minutes.
"""
import base64
import hashlib
import http.server
import json
import os
import pty
import re
import secrets
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
BOX, IMAGE = "soma-test", "soma-server-test"
ACCOUNT, TUNNEL = secrets.token_hex(16), str(uuid.uuid4())
TUNNEL_TOKEN = base64.b64encode(
    json.dumps({"a": ACCOUNT, "t": TUNNEL, "s": base64.b64encode(secrets.token_bytes(32)).decode()}).encode()
).decode()
API_TOKEN, GOOGLE_TOKEN = "cf-" + secrets.token_hex(20), "ya29." + secrets.token_hex(30)
work = Path(tempfile.mkdtemp())
transcript = ""


class Fake(http.server.BaseHTTPRequestHandler):
    certs, services, configs = {}, {}, {}
    objects: dict[str, bytes] = {}
    writes: list[tuple[str, str]] = []
    passwords: list[str] = []
    refuse_next_config = False

    def log_message(self, *_):
        pass

    def reply(self, body, status=200):
        data = json.dumps(body).encode() if not isinstance(body, bytes) else body
        self.send_response(status)
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def ok(self, result):
        self.reply({"success": True, "errors": [], "result": result})

    def do_GET(self):
        path = self.path.split("?")[0]
        if path.startswith("/computeMetadata/v1/"):
            assert self.headers["Metadata-Flavor"] == "Google"
            if path.endswith("/service-accounts/default/token"):
                return self.reply({"access_token": GOOGLE_TOKEN})
            return self.reply(b"", 404)
        if not self.cloudflare():
            return
        kind, _, ident = self.route()
        store = self.store(kind)
        self.ok(self.public(store[ident]) if ident else [self.public(v) for v in store.values()])

    def do_POST(self):
        body = self.rfile.read(int(self.headers["content-length"]))
        url = urllib.parse.urlparse(self.path)
        if url.path.startswith("/upload/storage/v1/b/"):
            q = urllib.parse.parse_qs(url.query)
            name = q["name"][0]
            if self.headers["Authorization"] != f"Bearer {GOOGLE_TOKEN}" or q["ifGenerationMatch"] != ["0"] or name in self.objects:
                return self.reply({"error": {"message": "refused"}}, 412)
            self.objects[name] = body
            return self.reply({"md5Hash": base64.b64encode(hashlib.md5(body).digest()).decode()})
        self.write(json.loads(body))

    do_PUT = do_PATCH = lambda self: self.write(json.loads(self.rfile.read(int(self.headers["content-length"]))))

    def write(self, body):
        if not self.cloudflare():
            return
        kind, base, ident = self.route()
        self.writes.append((self.command, base))
        if kind == "configs":
            if Fake.refuse_next_config:
                Fake.refuse_next_config = False
                return self.reply({"success": False, "errors": [{"code": 2012, "message": "made-up refusal"}]}, 400)
            if "origin" in body:
                self.passwords.append(body["origin"]["password"])
        store = self.store(kind)
        new = ident or str(uuid.uuid4())
        store[new] = {**store.get(new, {}), **body, "service_id" if kind == "services" else "id": new}
        self.ok(self.public(store[new]))

    def cloudflare(self):
        if self.headers["Authorization"] == f"Bearer {API_TOKEN}" and f"/accounts/{ACCOUNT}/" in self.path:
            return True
        self.reply({"success": False, "errors": [{"code": 10000, "message": "Authentication error"}]}, 403)
        return False

    def route(self):
        path = self.path.split("?")[0].split(f"/accounts/{ACCOUNT}/")[1]
        for base, kind in (("mtls_certificates", "certs"), ("connectivity/directory/services", "services"), ("hyperdrive/configs", "configs")):
            if path == base or path.startswith(base + "/"):
                return kind, base, path[len(base) + 1 :]
        raise ValueError(path)

    def store(self, kind):
        return getattr(self, kind)

    @staticmethod
    def public(item):  # Cloudflare never returns a password
        if "origin" not in item:
            return item
        return {**item, "origin": {k: v for k, v in item["origin"].items() if k != "password"}}


def run(*cmd, ok=True, **kw):
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=120, **kw)
    if ok and r.returncode:
        sys.exit(f"command failed: {cmd}\n{r.stdout}\n{r.stderr}")
    return r


def box(command, ok=True, **kw):
    return run("docker", "exec", "-i", BOX, "bash", "-c", command, ok=ok, **kw)


def typed(cmd, answers):
    """Runs cmd on a terminal, types each answer when its prompt shows, returns (code, screen)."""
    global transcript
    pid, fd = pty.fork()
    if pid == 0:
        os.execvpe(cmd[0], cmd, env)
    screen, left, until = "", list(answers), time.time() + 90  # seconds
    while True:
        if not select.select([fd], [], [], max(0, until - time.time()))[0]:
            os.kill(pid, signal.SIGKILL)
            sys.exit(f"nothing more happened for too long:\n{screen}")
        try:
            chunk = os.read(fd, 4096)
        except OSError:
            break
        if not chunk:
            break
        screen += chunk.decode(errors="replace")
        if left and re.search(left[0][0], screen):
            time.sleep(0.5)  # the prompt text comes just before echo is switched off
            os.write(fd, (left.pop(0)[1] + "\n").encode())
    transcript += screen
    code = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
    assert not left, f"never asked for {left[0][0]!r}:\n{screen}"
    return code, screen


count = 0


def expect(text, condition, detail=""):
    global count
    if not condition:
        print(f"FAIL  {text}\n{detail}")
        sys.exit(1)
    count += 1
    print(f"ok    {text}", flush=True)


def failed_checks(screen):
    return re.findall(r"FAIL  (.*?)\r?\n", screen)


def login(user, db, password, mode="verify-full"):
    dsn = f"host=db.soma.internal user={user} dbname={db} sslmode={mode} sslrootcert=/etc/soma/ca/ca.crt"
    r = box(f"PGPASSWORD={password} psql -X -qtAc 'SELECT current_user' '{dsn}'", ok=False)
    return r.stdout.strip() == user


START = str(HERE.parent / "start.sh")
TUNNEL_PROMPT, API_PROMPT = r"tunnel token for", r"Cloudflare API token, then"
EXPECTED = {"this is a test machine, not a real server"}

env = dict(os.environ)
try:
    # The stand-in server
    context = work / "image"
    shutil.copytree(HERE, context)
    build = ["docker", "build", "-q", "--network", "host", "-t", IMAGE, str(context)]
    if os.environ.get("HTTPS_PROXY") and os.environ.get("SSL_CERT_FILE"):
        shutil.copy(os.environ["SSL_CERT_FILE"], context / "proxy-ca.crt")
        build[3:3] = ["--build-arg", f"APT_PROXY={os.environ['HTTPS_PROXY']}"]
    run(*build)
    run("docker", "rm", "-f", BOX, ok=False)
    run("docker", "run", "-d", "--name", BOX, "--privileged", "--cgroupns=private", "-m", "1g",
        "--tmpfs", "/run", "--tmpfs", "/tmp", IMAGE)
    gateway = run("docker", "inspect", "-f", "{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}", BOX).stdout.strip()
    server = http.server.ThreadingHTTPServer((gateway, 0), Fake)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    fake = f"http://{gateway}:{server.server_port}"
    box("until systemctl is-system-running 2>/dev/null | grep -qE 'running|degraded'; do sleep 0.3; done")
    box("useradd -m owner && echo 'owner ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/owner && chmod 440 /etc/sudoers.d/owner")
    box("mkdir -p /etc/soma && cat > /etc/soma/test.env && chmod 755 /etc/soma && chmod 644 /etc/soma/test.env", input=(
        f"TEST_CONTAINER=yes\nTUNNEL_WAIT_TRIES=3\nTUNNEL_IP_VERSION=4\nCF_API={fake}/client/v4\n"
        f"GCS_API={fake}\nMETADATA={fake}/computeMetadata/v1\n"))

    # The owner's computer: a fake gcloud and a throwaway backup key
    (work / "bin").mkdir()
    shutil.copy(HERE / "fake_gcloud.py", work / "bin/gcloud")
    (work / "bin/gcloud").chmod(0o755)
    gpg_home = work / "gpg"
    gpg_home.mkdir(mode=0o700)
    gpg_env = {**os.environ, "GNUPGHOME": str(gpg_home)}
    run("gpg", "--batch", "--quiet", "--passphrase", "", "--quick-gen-key", "test@example.test", "default", "default", "never", env=gpg_env)
    run("gpg", "--batch", "--armor", "--export", "--output", str(work / "public.asc"), env=gpg_env)
    run("gpg", "--batch", "--armor", "--export-secret-keys", "--output", str(work / "private.asc"), env=gpg_env)
    env.update(PATH=f"{work}/bin:{env['PATH']}", FAKE_GCLOUD_STATE=str(work / "metadata"), TERM="dumb",
               CLINIC_DB_ENCRYPTION_KEY=base64.b64encode(secrets.token_bytes(32)).decode())

    # Mistakes are caught before anything reaches the server
    r = run(START, "--backup-key", str(work / "private.asc"), ok=False, env=env)
    expect("start.sh refuses a private backup key", r.returncode and "PRIVATE" in r.stderr)
    r = run(START, ok=False, env={**env, "FAKE_IAP": "off"})
    expect("start.sh says when Google's sign-in proxy is off", r.returncode and "click Enable" in r.stderr)

    # First run on a fresh server, with a bad token first
    code, screen = typed([START, "--backup-key", str(work / "public.asc")], [(TUNNEL_PROMPT, "eyJ" + "x" * 80)])
    expect("a damaged tunnel token is refused and not kept",
           code and "incomplete" in screen and box("test -e /etc/soma/tunnel-token", ok=False).returncode, screen)
    pasted = f"sudo cloudflared service install {TUNNEL_TOKEN}"
    code, screen = typed([START, "--backup-key", str(work / "public.asc")], [(TUNNEL_PROMPT, pasted), (API_PROMPT, API_TOKEN)])
    expect("first run reaches the final check; only the expected checks fail",
           "Final check" in screen and set(failed_checks(screen)) == EXPECTED, screen)
    expect("the run reports failure while a check fails", code != 0)

    # What Cloudflare received
    service = next(iter(Fake.services.values()))
    expect("the private route checks the certificate fully and uses our authority",
           service["tls_settings"] == {"cert_verification_mode": "verify_full", "certificate_authority": next(iter(Fake.certs))}
           and service["host"] == {"hostname": "db.soma.internal", "resolver_network": {"tunnel_id": TUNNEL}}
           and service["tcp_port"] == 5432, service)
    expect("only the public certificate was uploaded", all("PRIVATE" not in c["certificates"] for c in Fake.certs.values()))
    configs = {c["name"]: c for c in Fake.configs.values()}
    expect("four Hyperdrive configurations, all with caching off, 5 to 8 connections",
           sorted(configs) == ["soma-auth", "soma-control", "soma-patient", "soma-sweeper"]
           and all(c["caching"] == {"disabled": True} and 5 <= c["origin_connection_limit"] <= 8 for c in configs.values()))
    expect("no configuration for the migration owner or the backup role",
           {c["origin"]["user"] for c in configs.values()} == {"clinic_app", "clinic_auth", "clinic_storage_sweeper"})

    # Sign-ins with exactly what Cloudflare received
    def logins():
        o = {n: c["origin"] for n, c in configs.items()}
        return {(x["user"], db): login(x["user"], db, x["password"]) for x in o.values() for db in ("soma_control", "soma_patient", "postgres")}

    allowed = {("clinic_app", "soma_control"), ("clinic_app", "soma_patient"), ("clinic_auth", "soma_control"), ("clinic_storage_sweeper", "soma_patient")}
    got = logins()
    expect("each role signs in to the databases it needs and to no other", {k for k, v in got.items() if v} == allowed, got)
    app = configs["soma-control"]["origin"]["password"]
    expect("a connection without encryption is refused", not login("clinic_app", "soma_control", app, "disable"))

    # Second run: nothing changes
    snapshot = "sha256sum /etc/soma/ca/* /etc/soma/tunnel-token /etc/soma/hyperdrive-ids /etc/postgresql/16/main/*.conf /etc/postgresql/16/main/conf.d/* /etc/postgresql/16/main/soma-server.* /etc/hosts /etc/systemd/system/soma-*; systemctl show -p ActiveEnterTimestamp postgresql@16-main"
    before, n = box(snapshot).stdout, len(Fake.passwords)
    code, screen = typed([START, "--backup-key", str(work / "public.asc")], [(API_PROMPT, API_TOKEN)])
    expect("a second run asks for no tunnel token and changes no file, password or service",
           set(failed_checks(screen)) == EXPECTED and box(snapshot).stdout == before and len(Fake.passwords) == n, screen)

    # Cloudflare refuses in the middle of a password change: the next run repairs it
    Fake.refuse_next_config = True
    code, screen = typed([START, "--rotate-passwords"], [(API_PROMPT, API_TOKEN)])
    expect("Cloudflare's refusal is shown in plain words", code and "made-up refusal" in screen, screen)
    code, screen = typed([START], [(API_PROMPT, API_TOKEN)])
    configs = {c["name"]: c for c in Fake.configs.values()}
    got = logins()
    expect("the next run repairs it, with new passwords everywhere they changed",
           {k for k, v in got.items() if v} == allowed and configs["soma-control"]["origin"]["password"] != app, got)

    # Tables, through migrate.sh and its private tunnel
    MIGRATE = str(HERE.parent / "migrate.sh")
    dev_key = base64.b64encode(b"\x01" * 32).decode()
    r = run(MIGRATE, ok=False, env={**env, "CLINIC_DB_ENCRYPTION_KEY": dev_key})
    expect("migrate.sh refuses the public development key", r.returncode and "development key" in r.stderr)
    r = run(MIGRATE, "--seed", env=env)
    transcript += r.stdout + r.stderr
    expect("migrations and made-up clinics go in as the non-administrator owner", "synthetic seed done" in r.stdout, r.stdout + r.stderr)
    owner = box("runuser -u postgres -- psql -X -qtAc \"SELECT rolcanlogin, rolpassword IS NULL FROM pg_authid WHERE rolname = 'soma_owner'\"").stdout.strip()
    expect("the migration role is closed again", owner == "f|t", owner)
    r = run(MIGRATE, env=env)
    expect("migrating again does nothing", r.stdout.count("applied: none") == 2, r.stdout)
    count_all = "SELECT count(*) FROM patients"
    r = box(f"PGPASSWORD={configs['soma-patient']['origin']['password']} psql -X -qtAc '{count_all}' 'host=db.soma.internal user=clinic_app dbname=soma_patient sslmode=verify-full sslrootcert=/etc/soma/ca/ca.crt'")
    expect("the app role sees no patient without a clinic (row security)", r.stdout.strip() == "0", r.stdout)

    # The first Super Admin
    ADMIN = str(HERE.parent / "first-admin.sh")
    def control(q):
        return box("runuser -u postgres -- psql -X -qtA -d soma_control", input=q).stdout.split()
    supers = "SELECT email FROM users WHERE is_super_admin ORDER BY 1"
    ASK, SURE = "Email address", "Type yes"
    seeded = control(supers)
    for bad in ["x'; DROP TABLE users; --@soma-test.in", "$(id)@soma-test.in", "someone@example.test", "nobody"]:
        code, screen = typed([ADMIN], [(ASK, bad)])
        expect(f"first-admin.sh refuses {bad}", code == 1 and "STOPPED" in screen and control(supers) == seeded, screen)
    code, screen = typed([ADMIN], [(ASK, "wrong@soma-test.in"), (SURE, "no")])
    expect("it changes nothing without a yes", code == 1 and control(supers) == seeded, screen)
    code, screen = typed([ADMIN], [(ASK, "wrong@soma-test.in"), (SURE, "yes")])
    expect("it replaces the made-up Super Admin", code == 0 and len(seeded) == 1 and control(supers) == ["wrong@soma-test.in"], screen)
    code, screen = typed([ADMIN], [(ASK, "Right@Soma-Test.in "), (SURE, "yes")])
    expect("before the first sign-in, a mistyped address can be replaced", code == 0 and control(supers) == ["right@soma-test.in"], screen)
    control("UPDATE users SET email_verified = true WHERE email = 'right@soma-test.in'")
    code, screen = typed([ADMIN], [(ASK, "other@soma-test.in"), (SURE, "yes")])
    expect("it stops once a real Super Admin has signed in",
           code == 1 and "Super Admin already" in screen and control(supers) == ["right@soma-test.in"], screen)
    rows = control("SELECT u.email || ':' || (e.metadata->>'removed') FROM platform_audit_events e JOIN users u ON u.id = e.actor_user_id WHERE e.action = 'admin.first_super_admin' ORDER BY e.created_at")
    expect("each change is in the admin's History", rows == ["wrong@soma-test.in:1", "right@soma-test.in:1"], rows)

    # Backup
    box("systemctl start soma-backup")
    names = sorted(Fake.objects)
    expect("a backup of each database and its checksum are uploaded", len(names) == 4 and all(
        re.fullmatch(r"backups/(control|patient)/clinic-os-\1-\d{8}T\d{6}Z\.dump\.gpg(\.sha256)?", x) for x in names), names)
    for name in names[::2]:
        (work / "b.gpg").write_bytes(Fake.objects[name])
        dump = subprocess.run(["gpg", "--batch", "--quiet", "--decrypt", str(work / "b.gpg")], env=gpg_env, capture_output=True, check=True).stdout
        db = "soma_" + name.split("/")[1]
        subprocess.run(["docker", "exec", "-i", BOX, "bash", "-c",
                        "runuser -u postgres -- psql -X -qc 'CREATE DATABASE restored' && runuser -u postgres -- psql -X -q -d restored -c 'DROP SCHEMA public' && runuser -u postgres -- pg_restore --exit-on-error -d restored"],
                       input=dump, check=True)
        rows = "runuser -u postgres -- psql -X -qtA -d {} -c \"SELECT string_agg(format('SELECT %L, count(*) FROM %I.%I', c.oid::regclass, n.nspname, c.relname), ' UNION ALL ' ) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'r' AND n.nspname IN ('public', 'app')\" | runuser -u postgres -- psql -X -qtA -d {} | sort"
        a, b = box(rows.format(db, db)).stdout, box(rows.format("restored", "restored")).stdout
        expect(f"{db}: the backup decrypts, restores and has the same rows in {len(a.splitlines())} tables", a == b and len(a.splitlines()) > 5, a + b)
        box("runuser -u postgres -- psql -X -qc 'DROP DATABASE restored'")
    screen = box("soma-check", ok=False).stdout
    expect("soma-check now waits only for the tunnel, which cannot connect here",
           set(failed_checks(screen)) == EXPECTED and "1 still to do" in screen and "still connecting" in screen, screen)

    # Something breaks: the check must say so
    box("touch -d '11 minutes ago' /etc/soma/tunnel-token")
    expect("a tunnel that has not connected after ten minutes is a failure",
           "the tunnel is connected (0 connections)" in failed_checks(box("soma-check", ok=False).stdout))
    box("runuser -u postgres -- psql -X -qc 'GRANT CONNECT ON DATABASE soma_patient TO clinic_auth'")
    expect("soma-check notices a role with too much access",
           "each role can open only the database it needs" in failed_checks(box("soma-check", ok=False).stdout))

    # No secret on screen, in a log, in shell history or in a file others can read
    values = [TUNNEL_TOKEN, API_TOKEN, GOOGLE_TOKEN, env["CLINIC_DB_ENCRYPTION_KEY"], *Fake.passwords]
    expect("no secret was shown on screen", not any(v in transcript for v in values))
    logs = box("journalctl --no-pager -o cat; cat /var/log/postgresql/*").stdout
    expect("no secret is in a log", not any(v in logs for v in values))
    hits = box("grep -rlFf - /etc /var /home /root /usr/local /tmp /run 2>/dev/null | grep -v '^/run/credentials/' | sort", ok=False, input="\n".join(values) + "\n").stdout.split()
    expect("the only secret kept on the server is the tunnel token, readable by root only",
           hits == ["/etc/soma/tunnel-token"] and box("stat -c '%a %U' /etc/soma/tunnel-token").stdout.strip() == "600 root", hits)
    print(f"\nall {count} container checks passed")
finally:
    if os.environ.get("KEEP") != "1":
        run("docker", "rm", "-f", BOX, ok=False)
    shutil.rmtree(work, ignore_errors=True)
