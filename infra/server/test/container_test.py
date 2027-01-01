#!/usr/bin/env python3
"""Runs the real start.sh, setup.sh, migrate.sh, first-admin.sh and backup against a throwaway container (T-063),
then puts that backup on a second, empty one with restore.sh (T-064), and turns that one from
made-up to real data with start-real.sh (T-139).

    infra/server/test/container_test.py        needs Docker, Python 3, gpg, pnpm install

Stand-ins: `gcloud` (fake_gcloud.py), and Cloudflare's API, Google Storage and Google's metadata
service (the class Fake). Everything else is real: systemd, apt packages, Postgres 16, TLS,
cloudflared (which can't connect with a made-up token, so its check stays "still connecting").
It does not prove: Google sign-in, IPv6, the tunnel, or that Cloudflare accepts these requests.
Made-up data only. Takes about six minutes.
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
BOX, NEW, IMAGE = "soma-test", "soma-test-new", "soma-server-test"
ACCOUNT, TUNNEL = secrets.token_hex(16), str(uuid.uuid4())
TUNNEL_TOKEN = base64.b64encode(
    json.dumps({"a": ACCOUNT, "t": TUNNEL, "s": base64.b64encode(secrets.token_bytes(32)).decode()}).encode()
).decode()
NODE_CACHE = Path("/tmp/nodedist")
API_TOKEN, GOOGLE_TOKEN = "cf-" + secrets.token_hex(20), "ya29." + secrets.token_hex(30)
work = Path(tempfile.mkdtemp())
transcript = ""


class Fake(http.server.BaseHTTPRequestHandler):
    certs, services, configs = {}, {}, {}
    objects: dict[str, bytes] = {}
    writes: list[tuple[str, str]] = []
    passwords: list[str] = []
    refuse_next_config = False
    recordings: list[dict] = []  # what the files bucket lists under scribe-audio/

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
        if path.startswith("/v"):  # the Node download
            file = NODE_CACHE / path.split("/")[-1]
            if not file.exists():
                NODE_CACHE.mkdir(exist_ok=True)
                run("curl", "-fsS", "-o", str(file), f"https://nodejs.org/dist{path}")
            return self.reply(file.read_bytes())
        if path == "/storage/v1/b/made-up-files/o":
            assert self.headers["Authorization"] == f"Bearer {GOOGLE_TOKEN}" and "prefix=scribe-audio/" in self.path
            second = "pageToken=2" in self.path  # one item a page
            return self.reply({"items": self.recordings[1:] if second else self.recordings[:1], **({} if second else {"nextPageToken": "2"})})
        if not self.cloudflare():
            return
        kind, _, ident = self.route()
        store = self.store(kind)
        self.ok(self.public(store[ident]) if ident else [self.public(v) for v in store.values()])

    def do_POST(self):
        body = self.rfile.read(int(self.headers["content-length"]))
        url = urllib.parse.urlparse(self.path)
        if url.path == "/token":
            assert urllib.parse.parse_qs(body.decode())["assertion"][0].count(".") == 2
            return self.reply({"access_token": GOOGLE_TOKEN})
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


def box(command, ok=True, name=BOX, **kw):
    return run("docker", "exec", "-i", name, "bash", "-c", command, ok=ok, **kw)


def typed(cmd, answers, env=None):
    """Runs cmd on a terminal, types each answer when its prompt shows, returns (code, screen)."""
    global transcript
    env = env or globals()["env"]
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


def new_server(name):
    run("docker", "rm", "-f", name, ok=False)
    run("docker", "run", "-d", "--name", name, "--privileged", "--cgroupns=private", "-m", "1g",
        "--tmpfs", "/run", "--tmpfs", "/tmp", IMAGE)
    box("until systemctl is-system-running 2>/dev/null | grep -qE 'running|degraded'; do sleep 0.3; done; "
        "mount --make-rshared /", name=name)  # as on a real machine: systemd hands over credentials through it
    box("useradd -m owner && echo 'owner ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/owner && chmod 440 /etc/sudoers.d/owner", name=name)
    box("mkdir -p /etc/soma && cat > /etc/soma/test.env && chmod 755 /etc/soma && chmod 644 /etc/soma/test.env", name=name, input=(
        f"TEST_CONTAINER=yes\nTUNNEL_WAIT_TRIES=3\nTUNNEL_IP_VERSION=4\nCF_API={fake}/client/v4\n"
        f"GCS_API={fake}\nNODE_DIST={fake}\nMETADATA={fake}/computeMetadata/v1\n"))


def query(db, text, name=BOX):
    return box(f"cd / && runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -qtA -d {db}", name=name, input=text).stdout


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
    gateway = run("docker", "network", "inspect", "-f", "{{range .IPAM.Config}}{{.Gateway}}{{end}}", "bridge").stdout.strip()
    server = http.server.ThreadingHTTPServer((gateway, 0), Fake)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    fake = f"http://{gateway}:{server.server_port}"
    new_server(BOX)

    # The owner's computer: a fake gcloud and a throwaway backup key
    (work / "bin").mkdir()
    shutil.copy(HERE / "fake_gcloud.py", work / "bin/gcloud")
    (work / "bin/gcloud").chmod(0o755)
    # A released version: git says what the test needs, and the truth about everything else.
    (work / "bin/git").write_text(f"""#!/bin/sh
case "$1" in status) exit 0 ;; tag) echo "$FAKE_TAG"; exit 0 ;; esac
exec {shutil.which("git")} "$@"
""")
    (work / "bin/pbcopy").write_text(f"#!/bin/sh\ncat > {work}/clipboard\n")
    for name in ("git", "pbcopy"):
        (work / "bin" / name).chmod(0o755)
    gpg_home = work / "gpg"
    gpg_home.mkdir(mode=0o700)
    gpg_env = {**os.environ, "GNUPGHOME": str(gpg_home)}
    run("gpg", "--batch", "--quiet", "--passphrase", "", "--quick-gen-key", "test@example.test", "default", "default", "never", env=gpg_env)
    run("gpg", "--batch", "--armor", "--export", "--output", str(work / "public.asc"), env=gpg_env)
    run("gpg", "--batch", "--armor", "--export-secret-keys", "--output", str(work / "private.asc"), env=gpg_env)
    env.update(PATH=f"{work}/bin:{env['PATH']}", FAKE_TAG="v1.1.0", FAKE_GCLOUD_STATE=str(work / "metadata"), TERM="dumb",
               CLINIC_DB_ENCRYPTION_KEY=base64.b64encode(secrets.token_bytes(32)).decode())

    # The new server of the restore test is set up meanwhile. It also runs the API.
    new_env = {**env, "FAKE_BOX": NEW, "FAKE_GCLOUD_STATE": str(work / "metadata-new")}
    second = {}

    def set_up_second():
        new_server(NEW)
        second["screen"] = typed([START, "--with-api", "--backup-key", str(work / "public.asc")], [(TUNNEL_PROMPT, TUNNEL_TOKEN)], new_env)[1]

    second_thread = threading.Thread(target=set_up_second, daemon=True)
    second_thread.start()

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
    medicines = "SELECT count(*) || ' ' || coalesce(string_agg(concat_ws(' ', brand_name, strength), ',' ORDER BY id), '') FROM drugs_master"
    sample = query("soma_patient", medicines)
    expect("with made-up medicines to prescribe", "the made-up sample is in" in r.stdout and int(sample.split()[0]) > 5, r.stdout + sample)
    LIST = "INSERT INTO drug_lists (id, kind, release, status, brand_count) VALUES (gen_random_uuid(), 'cdci', 'made up', 'active', 1)"
    query("soma_patient", f"{LIST}; UPDATE drugs_master SET strength = 'from the list'")
    uploaded = query("soma_patient", medicines)
    r = run(MIGRATE, "--seed", env=env)
    expect("but not into a list that was uploaded in the admin",
           "a list from the admin is live here" in r.stdout and query("soma_patient", medicines) == uploaded, r.stdout + r.stderr)
    query("soma_patient", "DELETE FROM drug_lists")
    run(MIGRATE, "--seed", env=env)
    # The voice test's score, through the same tunnel (T-141)
    RECORD = str(HERE.parent / "record-eval.sh")
    REPORT = work / "voice report.json"
    counts = {"tp": 9, "fp": 0, "fn": 1, "predictedRows": 9, "hallucinatedRows": 0}
    REPORT.write_text(json.dumps({"adapter": "mock", "aiMode": "mock", "dataset": "owner_clips", "summary": {"cases": 1, **counts}, "gate": {"pass": False, "failures": ["made up"]}, "cases": [{"caseId": "made-up", **counts}]}))
    TEST_CLINIC = "00000000-0000-4000-8000-0000000000a1"
    scores = "SELECT count(*) || ' ' || coalesce(string_agg(concat_ws(' ', clinic_id, dataset, hallucinated_rows, length(report_sha256)), ','), '') FROM scribe_eval_runs"
    before_score = query("soma_control", scores)
    for what, args in (("no clinic", [str(REPORT)]), ("a clinic id that is none", [str(REPORT), "x'; DROP TABLE users"]), ("a missing report", [str(work / "none.json"), TEST_CLINIC])):
        r = run(RECORD, *args, ok=False, env=env)
        expect(f"record-eval.sh refuses {what}", r.returncode and "STOPPED" in r.stderr and "Opening" not in r.stdout, r.stdout + r.stderr)
    r = run(RECORD, REPORT.name, TEST_CLINIC, env=env, cwd=work)
    transcript += r.stdout + r.stderr
    expect("record-eval.sh puts the voice test's score into the live database",
           "recorded eval run" in r.stdout and query("soma_control", scores) != before_score and f"{TEST_CLINIC} owner_clips 0 64" in query("soma_control", scores), r.stdout + r.stderr)
    expect("and opens no scribe by itself", query("soma_control", "SELECT count(*) FROM clinic_scribe_settings WHERE live").strip() == "0")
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
    refused = box("runuser -u postgres -- psql -X -qtA -d soma_control", input="UPDATE users SET is_super_admin = false WHERE email = 'right@soma-test.in'")
    expect("nobody can take the level from the first Super Admin", "first super admin cannot be removed" in refused.stderr + refused.stdout and control(supers) == ["right@soma-test.in"], refused.stderr)
    code, screen = typed([ADMIN], [(ASK, "other@soma-test.in"), (SURE, "yes")])
    expect("it stops once a real Super Admin has signed in",
           code == 1 and "Super Admin already" in screen and control(supers) == ["right@soma-test.in"], screen)
    rows = control("SELECT u.email || ':' || (e.metadata->>'removed') FROM platform_audit_events e JOIN users u ON u.id = e.actor_user_id WHERE e.action = 'admin.first_super_admin' ORDER BY e.created_at")
    expect("each change is in the admin's History", rows == ["wrong@soma-test.in:1", "right@soma-test.in:1"], rows)

    # A stored prescription, encrypted as the app does it, and recordings of different ages
    CLINIC, DOCTOR, RX = "00000000-0000-4000-8000-0000000000a1", "00000000-0000-4000-8000-0000000001a2", str(uuid.uuid4())
    pdf, pdf_key = b"%PDF-1.4\nmade-up prescription " + secrets.token_hex(8).encode() + b"\n%%EOF", f"clinics/{CLINIC}/rx/{RX}/v1.pdf"
    (work / "encrypt.mts").write_text(
        f"import {{ deriveStorageKey, encryptObject }} from '{ROOT}/packages/station/src/storage/postgres-crypto';\n"
        "const [key, body] = process.argv.slice(2);\n"
        "const out = await encryptObject(await deriveStorageKey(process.env.CLINIC_DB_ENCRYPTION_KEY), key!, 'application/pdf', new Uint8Array(Buffer.from(body!, 'hex')));\n"
        "process.stdout.write(Buffer.from(out).toString('hex'));\n")
    stored = run("pnpm", "exec", "tsx", str(work / "encrypt.mts"), pdf_key, pdf.hex(), cwd=ROOT, env=env).stdout
    query("soma_patient", f"""
      WITH e AS (INSERT INTO encounters (clinic_id, patient_id, doctor_id, token_number, status)
                 SELECT clinic_id, id, '{DOCTOR}', 1, 'in_consult' FROM patients WHERE clinic_id = '{CLINIC}' LIMIT 1 RETURNING id)
      INSERT INTO prescriptions (id, clinic_id, encounter_id, version, status, structured_rx) SELECT '{RX}', '{CLINIC}', id, 1, 'draft', '{{}}' FROM e;
      INSERT INTO storage_objects (clinic_id, key, content_type, size, ciphertext) VALUES ('{CLINIC}', '{pdf_key}', 'application/pdf', {len(pdf)}, '\\x{stored}');""")

    def record(session, minutes_ago, name):
        query("soma_patient", f"""INSERT INTO storage_transient (clinic_id, key, content_type, size, ciphertext, created_at, updated_at)
          SELECT '{CLINIC}', 'scribe-audio/{CLINIC}/{session}/{name}', 'audio/webm', 1, decode('01' || repeat('00', 29), 'hex'), t, t
            FROM (SELECT now() - interval '1 minute' * {minutes_ago} AS t) x;""")

    def late(where="the database", name=BOX):
        found = re.search(rf"(PASS|FAIL)  recordings in {where}: (\S+) pieces", box("soma-check", ok=False, name=name).stdout)
        return found and found.groups()

    expect("soma-check: no recordings, so none is late", late() == ("PASS", "0"), late())
    ms = "1700000000000"
    running, silent, swept = (str(uuid.uuid4()) for _ in range(3))
    record(running, 9, f"a-{ms}.bin")
    record(running, 1, f"m-alive-{ms}")
    record(silent, 4, f"a-{ms}.bin")
    expect("a recording with a sign of life a minute ago, and one silent for 4 minutes, are in time", late() == ("PASS", "0"), late())
    record(silent, 6, "unknown-name")
    record(swept, 6, f"a-{ms}.bin")
    record(swept, 0, f"m-swept-{ms}")
    expect("one silent for 6 minutes fails the check, whatever the clean-up's own marker says", late() == ("FAIL", "1"), late())

    # Backup
    box("systemctl start soma-backup")
    names = sorted(Fake.objects)
    expect("a backup of each database, its checksum and its row counts are uploaded", len(names) == 6 and all(
        re.fullmatch(r"backups/(control|patient)/clinic-os-\1-\d{8}T\d{6}Z\.dump\.gpg(\.sha256|\.rows)?", x) for x in names), names)
    screen = box("soma-check", ok=False).stdout
    expect("soma-check: the newest patient backup holds no recordings", "PASS  the newest patient backup holds no recordings" in screen, screen)
    contents = "/var/lib/soma-backup/contents-patient"
    box(f"cp -p {contents} /tmp/contents && echo '1; 0 1 TABLE DATA public storage_transient soma_owner' >> {contents}")
    expect("and it fails if one does", "the newest patient backup may hold recordings" in failed_checks(box("soma-check", ok=False).stdout))
    box(f"cp -p /tmp/contents {contents}")
    for name in names[::3]:
        (work / "b.gpg").write_bytes(Fake.objects[name])
        dump = subprocess.run(["gpg", "--batch", "--quiet", "--decrypt", str(work / "b.gpg")], env=gpg_env, capture_output=True, check=True).stdout
        db = "soma_" + name.split("/")[1]
        subprocess.run(["docker", "exec", "-i", BOX, "bash", "-c",
                        "runuser -u postgres -- psql -X -qc 'CREATE DATABASE restored' && runuser -u postgres -- psql -X -q -d restored -c 'DROP SCHEMA public' && runuser -u postgres -- pg_restore --exit-on-error -d restored"],
                       input=dump, check=True)
        rows = "runuser -u postgres -- psql -X -qtA -d {} -c \"SELECT string_agg(format('SELECT %L, count(*) FROM %I.%I', c.oid::regclass, n.nspname, c.relname), ' UNION ALL ' ) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'r' AND n.nspname IN ('public', 'app')\" | runuser -u postgres -- psql -X -qtA -d {} | sort"
        if db == "soma_patient":
            query(db, "DELETE FROM storage_transient")  # its rows are never in a backup
        a, b = box(rows.format(db, db)).stdout, box(rows.format("restored", "restored")).stdout
        expect(f"{db}: the backup decrypts, restores and has the same rows in {len(a.splitlines())} tables", a == b and len(a.splitlines()) > 5, a + b)
        box("runuser -u postgres -- psql -X -qc 'DROP DATABASE restored'")
    screen = box("soma-check", ok=False).stdout
    expect("soma-check now waits only for the tunnel, which cannot connect here",
           set(failed_checks(screen)) == EXPECTED and "1 still to do" in screen and "still connecting" in screen, screen)

    # A connected tunnel holds UDP ports open on every address. A stand-in with its name does that here.
    ALONE = "only SSH listens beyond this machine"
    drop_in = "/etc/systemd/system/soma-tunnel.service.d/test.conf"
    box("mkdir -p /opt/stand-in /etc/systemd/system/soma-tunnel.service.d && cp -L /usr/bin/python3 /opt/stand-in/cloudflared")
    listen = "import socket, time; s = socket.socket(type=socket.SOCK_{}); s.bind(('', {})); {}time.sleep(600)"
    udp, tcp = (lambda port: listen.format("DGRAM", port, "")), (lambda port: listen.format("STREAM", port, "s.listen(); "))
    def tunnel_is(code):
        box(f"cat > {drop_in} && systemctl daemon-reload && systemctl restart soma-tunnel && sleep 2",
            input=f'[Service]\nExecStart=\nExecStart=/opt/stand-in/cloudflared -c "{code}"\n')
    def alone(port):
        if f":{port} " not in box("ss -H -tuln").stdout:
            sys.exit(f"nothing listens on {port}: {box('journalctl -n 20 --no-pager').stdout}")
        return ALONE not in failed_checks(box("soma-check", ok=False).stdout)
    tunnel_is(udp(48693))
    expect("soma-check accepts the UDP port of the connected tunnel", alone(48693))
    for name, program in ("another program", "/usr/bin/python3"), ("another program that calls itself cloudflared", "/opt/stand-in/cloudflared"):
        box(f'systemd-run -q --unit=stranger {program} -c "{udp(57231)}" && sleep 1')
        expect(f"but not a UDP port of {name}", not alone(57231))
        box("systemctl stop stranger")
    tunnel_is(tcp(48694))
    expect("and not a TCP port of the tunnel", not alone(48694))
    box(f"rm -r {drop_in} /opt/stand-in && systemctl daemon-reload && systemctl restart soma-tunnel")

    # The daily check of the bucket, as GitHub runs it
    bucket = work / "bucket"
    for name in names:
        (bucket / name).parent.mkdir(parents=True, exist_ok=True)
        (bucket / name).write_bytes(Fake.objects[name])
    env["FAKE_BUCKET"] = new_env["FAKE_BUCKET"] = str(bucket)
    CHECK = str(ROOT / "infra/backup/check-newest.sh")
    check_env = {**env, "BACKUP_GPG_PUBLIC_KEY": (work / "public.asc").read_text()}
    r = run(CHECK, ok=False, env=check_env)
    expect("the daily check passes for a new backup", r.returncode == 0 and r.stdout.count("verify ok") == 2, r.stdout + r.stderr)
    control, patient = (bucket / n for n in names[::3])

    def shifted(hours):
        """The bucket with the control backup's time moved."""
        moved = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime(time.time() + hours * 3600))
        copy = Path(tempfile.mkdtemp(dir=work))
        shutil.copytree(bucket, copy, dirs_exist_ok=True)
        for f in (copy / "backups/control").iterdir():
            f.rename(f.with_name(re.sub(r"\d{8}T\d{6}Z", moved, f.name)))
        return copy

    for hours, good in ((-12.9, True), (-13.1, False), (2, False)):
        r = run(CHECK, ok=False, env={**check_env, "FAKE_BUCKET": str(shifted(hours))})
        expect(f"a newest backup {hours} hours from now is {'accepted' if good else 'refused'}", (r.returncode == 0) == good, r.stdout + r.stderr)
    broken = shifted(0)
    next((broken / "backups/control").glob("*.gpg")).write_bytes(b"damaged")
    r = run(CHECK, ok=False, env={**check_env, "FAKE_BUCKET": str(broken)})
    expect("a damaged backup is refused", r.returncode and "sha256 mismatch" in r.stderr, r.stdout + r.stderr)
    for f in (broken / "backups/patient").iterdir():
        f.unlink()
    r = run(CHECK, ok=False, env={**check_env, "FAKE_BUCKET": str(broken)})
    expect("so is an empty folder", r.returncode and "patient: no backup could be read" in r.stdout, r.stdout + r.stderr)
    run("gpg", "--batch", "--quiet", "--passphrase", "", "--quick-gen-key", "other@example.test", "default", "default", "never", env={**gpg_env, "GNUPGHOME": str(broken)})
    other = run("gpg", "--batch", "--armor", "--export", env={**gpg_env, "GNUPGHOME": str(broken)}).stdout
    r = run(CHECK, ok=False, env={**check_env, "BACKUP_GPG_PUBLIC_KEY": other})
    expect("and a backup locked with another key", r.returncode and "not to BACKUP_GPG_PUBLIC_KEY" in r.stderr, r.stdout + r.stderr)

    # The owner's look at a backup on their own computer
    newest = run(str(ROOT / "infra/backup/fetch-newest.sh"), "patient", str(work), env=env).stdout.strip()
    r = run(str(ROOT / "infra/backup/owner-restore.sh"), newest, ok=False, env={**gpg_env, "RESTORE_PORT": "5439"})
    run("docker", "rm", "-f", "clinic-os-restore", ok=False)
    expect("owner-restore.sh compares the row counts that were stored with the backup",
           r.returncode == 0 and "row counts match the source" in r.stdout, r.stdout + r.stderr)

    # The server is gone: the same data on a new one
    second_thread.join(120)
    expect("the second server is set up", set(failed_checks(second.get("screen", ""))) == EXPECTED and "Final check" in second["screen"], second.get("screen"))
    RESTORE = str(HERE.parent / "restore.sh")
    new_env["GNUPGHOME"] = str(gpg_home)
    r = run(RESTORE, str(control), str(patient), ok=False, env={**new_env, "FAKE_BOX": BOX})
    expect("restore.sh refuses a server that holds clinics", r.returncode and "already hold clinics" in r.stderr, r.stdout + r.stderr)
    r = run(RESTORE, str(patient), str(control), ok=False, env=new_env)
    expect("it refuses files in the wrong order", r.returncode and "must be a control backup" in r.stderr, r.stderr)
    old = next((shifted(-6) / "backups/control").glob("*.gpg"))
    r = run(RESTORE, str(old), str(patient), ok=False, env=new_env)
    expect("it refuses files of two different backups", r.returncode and "not from the same backup run" in r.stderr, r.stderr)
    r = run(RESTORE, str(control), str(patient), ok=False, env={**new_env, "GNUPGHOME": str(broken)})
    expect("it says when the private key is not on this computer", r.returncode and "cannot be opened with the private keys" in r.stderr, r.stderr)
    databases = "SELECT string_agg(datname, ' ' ORDER BY datname) FROM pg_database WHERE datname LIKE 'soma%'"
    r = run(RESTORE, str(control), str(patient), ok=False, env={**new_env, "CLINIC_DB_ENCRYPTION_KEY": base64.b64encode(secrets.token_bytes(32)).decode()})
    expect("a wrong CLINIC_DB_ENCRYPTION_KEY is reported in plain words, and nothing is kept",
           r.returncode and "does not belong to this backup" in r.stderr and query("postgres", databases, NEW).strip() == "soma_control soma_patient"
           and query("soma_control", "SELECT to_regclass('clinics') IS NULL", NEW).strip() == "t", r.stdout + r.stderr)
    r = run(RESTORE, str(control), str(patient), ok=False, env=new_env)
    transcript += r.stdout + r.stderr
    expect("restore.sh restores both databases with the row counts of the backup",
           r.returncode == 0 and r.stdout.count("ok: the same number of rows") == 2 and "ok: the key belongs" in r.stdout, r.stdout + r.stderr)
    expect("then soma-check passes, but for what a test machine cannot have", set(failed_checks(r.stdout)) == EXPECTED, r.stdout)
    for db in ("soma_control", "soma_patient"):
        counting = "SELECT string_agg(format('SELECT %L, count(*) FROM %I.%I', c.oid::regclass, n.nspname, c.relname), ' UNION ALL ') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'r' AND n.nspname IN ('public', 'app')"
        a, b = (sorted(query(db, query(db, counting, n), n).splitlines()) for n in (BOX, NEW))
        expect(f"{db}: the old and the new server have the same rows in {len(a)} tables", a == b and len(a) > 5, (a, b))
        dump = "cd / && runuser -u postgres -- pg_dump --schema-only {} | grep -v '^.\\(un\\)\\?restrict '".format(db)
        # Reading a rule back in drops brackets that change nothing: "(a AND b) AND c".
        a, b = (re.sub(r"(?m)^ *CONSTRAINT .* CHECK .*$", lambda m: re.sub("[()]", "", m[0]), box(dump, name=n).stdout) for n in (BOX, NEW))
        (work / "a.sql").write_text(a), (work / "b.sql").write_text(b)
        expect(f"{db}: tables, owners, rights and row security are the same",
               a == b and a.count("FORCE ROW LEVEL SECURITY") > 5 and "OWNER TO clinic_security" in a, run("diff", str(work / "a.sql"), str(work / "b.sql"), ok=False).stdout[:3000])
    rights = """SELECT rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin, rolreplication, rolbypassrls, rolconfig FROM pg_roles WHERE rolname !~ '^pg_' ORDER BY 1;
      SELECT roleid::regrole, member::regrole, bool_or(admin_option), bool_or(inherit_option), bool_or(set_option) FROM pg_auth_members GROUP BY 1, 2 ORDER BY 1::text, 2::text;
      SELECT datname, datdba::regrole, (SELECT string_agg(x::text, ' ' ORDER BY x::text) FROM unnest(datacl) x), datallowconn FROM pg_database ORDER BY 1;"""
    a, b = query("postgres", rights, BOX), query("postgres", rights, NEW)
    expect("roles, their rights over each other and who may open which database are the same", a == b, a + "\n" + b)
    r = run(MIGRATE, env=new_env)
    expect("the restored tables need no migration", r.stdout.count("applied: none") == 2, r.stdout)
    r = run(RESTORE, str(control), str(patient), ok=False, env=new_env)
    expect("a second restore is refused", r.returncode and "already hold clinics" in r.stderr, r.stderr)
    hits = box("grep -rlF --exclude=common.sh -e 'Test Patient' -e PGDMP /etc /home /root /tmp /var/tmp /var/log /var/lib/soma-backup /run 2>/dev/null", ok=False, name=NEW).stdout
    expect("no decrypted copy is left in a file on the new server", not hits, hits)

    # Somebody signs in on the new server and opens the prescription
    proxy_key, new_key = secrets.token_hex(32), env["CLINIC_DB_ENCRYPTION_KEY"]
    settings = {"API_PROXY_KEY": proxy_key, "CLINIC_DB_ENCRYPTION_KEY": base64.b64encode(secrets.token_bytes(32)).decode(), "BETTER_AUTH_SECRET": secrets.token_hex(32),
                "BETTER_AUTH_URL": "http://127.0.0.1:8787", "WEB_ORIGIN": "http://127.0.0.1:8787", "PUBLIC_ORIGIN": "http://127.0.0.1:8787",
                "APP_ENV": "development", "AI_MODE": "mock", "AUTH_OTP_PROVIDER": "test"}
    for name, value in settings.items():
        box(f"soma-api-settings {name}", name=NEW, input=value)
    package = work / "api.tgz"
    run("node", str(HERE.parent / "build-api.mjs"), str(package), cwd=ROOT, env=env)
    run("docker", "cp", str(package), f"{NEW}:/root/api.tgz")
    box("soma-api-settings --remove API_PROXY_KEY", name=NEW)
    r = box("soma-api-release install /root/api.tgz", ok=False, name=NEW)
    expect("a missing setting is named with its command, and no value is printed (T-143)",
           r.returncode and "sudo soma-api-settings API_PROXY_KEY" in r.stderr and not any(v in r.stdout + r.stderr for n, v in settings.items() if n.endswith(("KEY", "SECRET"))), r.stdout + r.stderr)
    box("soma-api-settings API_PROXY_KEY", name=NEW, input=proxy_key)
    r = box("soma-api-release install /root/api.tgz", ok=False, name=NEW)
    expect("the API starts on the restored server", r.returncode == 0, r.stdout + r.stderr + box("journalctl -u soma-api-trial -n 20 --no-pager", name=NEW).stdout)
    asked = box("curl -sS --max-time 15 'http://127.0.0.1:8787/health?disk'; df --output=pcent / | tail -1", name=NEW).stdout.split()
    expect("and says for the daily check whether the disk fills up, as df counts it (T-141)",
           asked[0] == '{"ok":true,"disk":"%s"}' % ("ok" if int(asked[1].strip("%")) < 80 else "filling"), asked)

    def api(path, body=None, cookie=""):
        """Returns (status, headers, body) of a call from the site."""
        data = ["--data-binary", json.dumps(body), "-H", "content-type: application/json"] if body is not None else []
        out = subprocess.run(["docker", "exec", NEW, "curl", "-sS", "-i", "--max-time", "30", "-H", f"x-soma-proxy-key: {proxy_key}", "-H", "origin: http://127.0.0.1:8787",
                              "-H", f"cookie: {cookie}", "-H", f"x-clinic-id: {CLINIC}", *data, f"http://127.0.0.1:8787{path}"], capture_output=True, check=True).stdout
        head, _, rest = out.partition(b"\r\n\r\n")
        return int(head.split()[1]), head.decode(), rest

    email = "doctor.a@example.test"
    api("/api/auth/email-otp/send-verification-otp", {"email": email, "type": "sign-in"})
    code = json.loads(api(f"/api/auth/test-otp?recipient={email}")[2]).get("otp")
    status, head, _ = api("/api/auth/sign-in/email-otp", {"email": email, "otp": code})
    cookie = "; ".join(re.findall(r"(?im)^set-cookie: ([^;]+)", head))
    expect("a doctor signs in on the restored server", status == 200 and "session_token" in cookie, head)
    status, _, body = api(f"/api/rx/{RX}/pdf", cookie=cookie)
    screen = box("soma-check", ok=False, name=NEW).stdout
    expect("with a wrong key the stored prescription does not open, and soma-check says why",
           status >= 500 and body != pdf and any("stored files cannot be opened" in x for x in failed_checks(screen)), (status, screen))
    box("soma-api-settings CLINIC_DB_ENCRYPTION_KEY && systemctl restart soma-api", name=NEW, input=new_key)
    status, _, body = api(f"/api/rx/{RX}/pdf", cookie=cookie)
    expect("with the right key it opens, byte for byte", status == 200 and body == pdf, (status, body[:200]))

    # A recording, made and deleted through the real API: what the disk keeps of it can't be opened (T-136)
    notice = re.search(r"CONSENT_NOTICE_VERSION = '([^']+)'", (ROOT / "packages/schemas/src/consent.ts").read_text())[1]
    VISIT = query("soma_patient", f"SELECT encounter_id FROM prescriptions WHERE id = '{RX}'", NEW).strip()
    query("soma_patient", f"""INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by)
      SELECT '{CLINIC}', patient_id, 'ambient_recording', true, '{notice}', 'en', '{DOCTOR}' FROM encounters WHERE id = '{VISIT}'""", NEW)
    query("soma_control", f"""WITH run AS (INSERT INTO scribe_eval_runs (clinic_id, dataset, provider, ai_mode, cases, tp, fp, fn, predicted_rows, hallucinated_rows, pipeline_version, report_sha256)
        VALUES ('{CLINIC}', 'owner_clips', 'vertex', 'vertex_mumbai', 1, 1, 0, 0, 1, 0, 'local-test', '{"f" * 64}') RETURNING id)
      INSERT INTO clinic_scribe_settings (clinic_id, live, eval_run_id) SELECT '{CLINIC}', true, id FROM run""", NEW)
    sound = (ROOT / "packages/scribe/test/fixtures/piece-0.webm").read_bytes()

    def voice(method, path, session, body=b"", kind="audio/webm", seq=0):
        """Sends one request of the recorder; returns (status, answer)."""
        out = subprocess.run(["docker", "exec", "-i", NEW, "curl", "-sS", "-X", method, "--max-time", "60", "-w", "\n%{http_code}", "--data-binary", "@-",
                              "-H", f"x-soma-proxy-key: {proxy_key}", "-H", "origin: http://127.0.0.1:8787", "-H", f"cookie: {cookie}", "-H", f"x-clinic-id: {CLINIC}",
                              "-H", f"content-type: {kind}", "-H", f"x-scribe-session: {session}", "-H", f"x-scribe-seq: {seq}",
                              f"http://127.0.0.1:8787/api/d/ambient-scribe/encounters/{VISIT}/{path}"], input=body, capture_output=True, check=True).stdout.decode()
        answer, _, status = out.rpartition("\n")
        return int(status), json.loads(answer)

    def stored(session):
        """The recording as Postgres holds it: (storage key, locked bytes)."""
        key, _, data = query("soma_patient", f"SELECT key || ' ' || encode(ciphertext, 'hex') FROM storage_transient WHERE key LIKE '%/{session}/a-%'", NEW).strip().partition(" ")
        return key, bytes.fromhex(data)

    def on_disk(data):
        """Every file of the server that holds 24 bytes in a row of `data`."""
        needle = next(data[i : i + 24] for i in range(100, 1900) if b"\n" not in data[i : i + 24])
        query("postgres", "CHECKPOINT", NEW)
        pattern = "".join(f"\\x{b:02x}" for b in needle)
        return box(f"LC_ALL=C grep -rlaP --exclude-dir=proc --exclude-dir=sys '{pattern}' / 2>/dev/null", ok=False, name=NEW).stdout.split()

    finished, dropped, cut = (str(uuid.uuid4()) for _ in range(3))
    left = []
    for session in (finished, dropped, cut):
        status, answer = voice("POST", "chunks", session, sound)
        expect("a doctor records a piece", status == 201, (status, answer))
        left.append(stored(session))
    status, answer = voice("POST", "finish", finished, json.dumps({"sessionId": finished, "seqs": [0]}).encode(), "application/json")
    expect("Finish gives a draft and deletes the recording", status == 200 and answer["wiped"] is True, (status, answer))
    status, answer = voice("DELETE", f"sessions/{dropped}", dropped)
    expect("Discard deletes it too", (status, answer) == (200, {"wiped": True}), (status, answer))
    box("systemctl restart soma-api", name=NEW)
    status, answer = voice("POST", "chunks", cut, sound, seq=1)
    expect("after a restart, the next piece is told that the recording is gone",
           (status, answer) == (409, {"error": "session_closed", "wiped": True}), (status, answer))
    expect("no recording is stored any more", query("soma_patient", "SELECT count(*) FROM storage_transient", NEW).strip() == "0")
    (work / "planted").write_bytes(sound)
    run("docker", "cp", str(work / "planted"), f"{NEW}:/var/tmp/planted")
    found = on_disk(sound)
    expect("a search of the whole disk finds a planted recording and no other", found == ["/var/tmp/planted"], found)
    remains = [on_disk(data) for _, data in left]
    expect("Postgres' own files do keep the locked bytes of the deleted ones", all(any("/pg_wal/" in x for x in r) for r in remains), remains)
    # Everything on the server that could be a key: the values in its settings, as they are and as the app uses them
    (work / "open.mts").write_text(
        f"import {{ decryptObject, deriveStorageKey, type StorageKey }} from '{ROOT}/packages/station/src/storage/postgres-crypto';\n"
        "import { readFileSync } from 'node:fs';\n"
        "const { items, settings, main } = JSON.parse(readFileSync(0, 'utf8')) as { items: [string, string][]; settings: string[]; main: string };\n"
        "const keys: StorageKey[] = [];\n"
        "for (const v of settings) for (const raw of [Buffer.from(v, 'base64'), Buffer.from(v, 'hex')]) {\n"
        "  if (raw.length !== 32) continue;\n"
        "  keys.push(await deriveStorageKey(raw.toString('base64')));\n"
        "  keys.push({ kind: 'clinic-os/storage/v1', aes: await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']) });\n"
        "}\n"
        "const type = 'application/octet-stream';\n"
        "const server = await deriveStorageKey(main);\n"
        "for (const [key, hex] of items) {\n"
        "  const inner = await decryptObject(server, key, type, new Uint8Array(Buffer.from(hex, 'hex')));\n"
        "  let opened = Buffer.from(inner).includes('CSB1');\n"
        "  for (const k of keys) opened ||= await decryptObject(k, key, type, inner).then(() => true, () => false);\n"
        "  console.log(opened ? 'opened' : `locked, ${keys.length} keys tried`);\n"
        "}\n")
    on_server = json.loads(box("cat /etc/soma/api-settings.json", name=NEW).stdout)
    tried = run("pnpm", "exec", "tsx", str(work / "open.mts"), cwd=ROOT, input=json.dumps(
        {"items": [(k, d.hex()) for k, d in left], "settings": [v for v in on_server.values() if isinstance(v, str)], "main": new_key})).stdout.splitlines()
    expect("with every key on the server they stay locked", tried == ["locked, 6 keys tried"] * 3, tried)

    # Recordings in the files bucket
    google_key = run("openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048").stdout
    box("systemctl stop soma-api-watch.timer soma-api.socket soma-api", name=NEW)  # its clean-up would talk to the real Google
    box("soma-api-settings GCP_SA_KEY_JSON", name=NEW, input=json.dumps({"client_email": "files@example.test", "private_key": google_key, "token_uri": f"{fake}/token"}))
    box("soma-api-settings GCS_BUCKET", name=NEW, input="made-up-files")
    ago = lambda m: time.strftime("%Y-%m-%dT%H:%M:%S.123Z", time.gmtime(time.time() - m * 60))  # noqa: E731
    folder = f"scribe-audio/{CLINIC}/{silent}"
    Fake.recordings = [{"name": f"{folder}/a-{ms}.bin", "timeCreated": ago(9)}, {"name": f"{folder}/m-alive-{ms}", "timeCreated": ago(1)}]
    expect("soma-check reads the files bucket too: a live recording is in time", late("the files bucket", NEW) == ("PASS", "0"), late("the files bucket", NEW))
    Fake.recordings[1]["timeCreated"] = ago(6)
    expect("a silent one there fails the check", late("the files bucket", NEW) == ("FAIL", "1"), late("the files bucket", NEW))
    box("soma-api-settings GCP_SA_KEY_JSON", name=NEW, input="{}")
    expect("and so does a bucket that cannot be read", late("the files bucket", NEW) == ("FAIL", "?"), late("the files bucket", NEW))

    # From made-up to real data, once
    REAL, DEPLOY = str(HERE.parent / "start-real.sh"), str(HERE.parent / "deploy-api.sh")
    SENTENCE = (r"type this sentence", "The clinic agreement and patient consent are in use. Start with real data.")
    in_new = {**new_env, "HOME": str(work / "home"), "COREPACK_HOME": os.environ.get("COREPACK_HOME", str(Path.home() / ".cache/node/corepack"))}
    (work / "home").mkdir()

    def server_settings():
        return json.loads(box("cat /etc/soma/api-settings.json", name=NEW).stdout)

    def holds():
        return query("soma_control", "SELECT count(*) FROM clinics", NEW).strip(), query("soma_patient", "SELECT count(*) FROM patients", NEW).strip()

    for name in ("GCP_SA_KEY_JSON", "GCS_BUCKET"):
        box(f"soma-api-settings --remove {name}", name=NEW)
    box("systemctl start soma-api.socket soma-api soma-api-watch.timer", name=NEW)
    query("soma_control", "INSERT INTO clinics (name, slug, data_region) VALUES ('Sunrise Clinic', 'sunrise', 'ap-mumbai-1')", NEW)
    start = holds()
    before_start = query("soma_patient", "SELECT count(*) FROM drugs_master", NEW).strip()
    expect("the server has made-up medicines before the start with real data", int(before_start) > 5, before_start)
    r = run(REAL, ok=False, env={**in_new, "FAKE_TAG": ""})
    expect("start-real.sh wants a released version", r.returncode and "released version" in r.stderr, r.stderr)
    code, screen = typed([REAL], [], in_new)
    expect("it wants email to work first", code and "BREVO_API_KEY" in screen and holds() == start, screen)
    for name, value in (("BREVO_API_KEY", "xkeysib-made-up"), ("BREVO_FROM_EMAIL", "noreply@soma-test.in"), ("GOOGLE_SCRIBE_PROJECT_ID", "made-up-project"), ("GEMINI_DEV_SYNTHETIC_API_KEY", "made-up-free-key")):
        box(f"soma-api-settings {name}", name=NEW, input=value)
    code, screen = typed([REAL, "--web", "https://dev.clinic-os-web.pages.dev"], [], in_new)
    expect("it refuses a test site's address", code and "not a live site" in screen and holds() == start, screen)
    code, screen = typed([REAL], [], in_new)
    expect("it refuses when a clinic could be real, names it, and prints no command that would delete it",
           code and "NOT known as made-up: Sunrise Clinic" in screen and "--made-up" not in screen and holds() == start, screen)
    lost = str(uuid.uuid4())
    query("soma_patient", f"INSERT INTO clinic_mirror (clinic_id, version, snapshot_at) VALUES ('{lost}', 1, now())", NEW)
    code, screen = typed([REAL, "--made-up", "sunrise"], [], in_new)
    expect("it refuses patient data of a clinic that is not in the list", code and "1 clinics have patient data" in screen and holds() == start, screen)
    query("soma_patient", f"DELETE FROM clinic_mirror WHERE clinic_id = '{lost}'", NEW)
    stored_before = len(Fake.objects)
    code, screen = typed([REAL, "--made-up", "sunrise"], [(SENTENCE[0], "yes")], in_new)
    expect("it shows what is there and makes a backup, then changes nothing without the sentence",
           code and "clinics: 3" in screen and "not the sentence" in screen and len(Fake.objects) == stored_before + 6 and holds() == start, screen)
    before_real = server_settings()
    # The connection breaks after the made-up data is gone
    broken_bin = work / "broken"
    broken_bin.mkdir()
    (broken_bin / "pnpm").write_text("#!/bin/sh\nexit 1\n")
    (broken_bin / "pnpm").chmod(0o755)
    code, screen = typed([REAL, "--made-up", "sunrise"], [SENTENCE], {**in_new, "PATH": f"{broken_bin}:{in_new['PATH']}"})
    checks = box("soma-check", ok=False, name=NEW).stdout
    expect("stopped halfway, the API stays off and soma-check says so",
           code and "Run this command again" in screen and box("systemctl is-active soma-api.socket soma-api", ok=False, name=NEW).stdout.split() == ["inactive"] * 2, screen + checks)
    run(MIGRATE, env=in_new)
    query("soma_control", "INSERT INTO clinics (name, slug, data_region) VALUES ('New Clinic', 'new-clinic', 'ap-mumbai-1')", NEW)
    code, screen = typed([REAL], [], in_new)
    expect("it does not delete a clinic that came in after the stop",
           code and "1 clinics came in after" in screen and query("soma_control", "SELECT slug FROM clinics", NEW).strip() == "new-clinic", screen)
    query("soma_control", "DELETE FROM clinic_sync_state; DELETE FROM clinics", NEW)
    code, screen = typed([REAL], [], in_new)
    transcript_real = screen
    expect("run again, it finishes without asking", code == 0 and "stopped halfway" in screen and "holds REAL data" in screen, screen)
    expect("then soma-check passes, but for what a test machine cannot have", set(failed_checks(screen)) == EXPECTED, screen)
    empty = query("soma_control", "SELECT concat_ws(' ', (SELECT count(*) FROM clinics), (SELECT count(*) FROM users), (SELECT count(*) FROM sessions), (SELECT data_mode FROM system_settings), (SELECT count(*) FROM platform_audit_events WHERE action = 'system.data_mode_changed'))", NEW).strip()
    medicines = query("soma_patient", "SELECT concat_ws(' ', (SELECT count(*) FROM patients), (SELECT count(*) FROM drugs_master), (SELECT count(*) FROM storage_objects), (SELECT count(*) FROM storage_transient))", NEW).strip()
    expect("no made-up clinic, login, patient, medicine or file is left, and the data is real", (empty, medicines) == ("0 0 0 real 1", "0 0 0 0"), (empty, medicines))
    # What a new clinic can be given comes from the migrations alone here, without the test data.
    print("      features in the new list:", query("soma_control", "SELECT string_agg(id, ' ' ORDER BY id) FROM docks", NEW).strip())
    live = server_settings()
    expect("the settings are the live ones, with new keys and nothing for tests",
           (live["APP_ENV"], live["AI_MODE"], live["WEB_ORIGIN"], live["PUBLIC_ORIGIN"]) ==
           ("production", "vertex_mumbai", "https://app.soma.anatomlabs.in,https://admin.soma.anatomlabs.in", "https://soma.anatomlabs.in")
           and not {"AUTH_OTP_PROVIDER", "GEMINI_DEV_SYNTHETIC_API_KEY"} & set(live) and live["BREVO_API_KEY"] == "xkeysib-made-up" and live["GOOGLE_SCRIBE_PROJECT_ID"] == "made-up-project"
           and all(live[k] != before_real[k] for k in ("CLINIC_DB_ENCRYPTION_KEY", "BETTER_AUTH_SECRET", "API_PROXY_KEY")), sorted(live))
    new_keys = [live[k] for k in ("CLINIC_DB_ENCRYPTION_KEY", "BETTER_AUTH_SECRET", "API_PROXY_KEY")]

    old_proxy_key, proxy_key = proxy_key, live["API_PROXY_KEY"]
    SITE = "https://app.soma.anatomlabs.in"

    def ask(path, body=None, key=None, more=()):
        """A call as the live clinic site sends it. Returns (status, body)."""
        data = ["--data-binary", json.dumps(body), "-H", "content-type: application/json"] if body is not None else []
        headers = [x for h in (f"x-soma-proxy-key: {key or proxy_key}", f"x-soma-site: {SITE}", "x-soma-visitor-ip: 192.0.2.7", f"origin: {SITE}", *more) for x in ("-H", h)]
        out = run("docker", "exec", NEW, "curl", "-sS", "--max-time", "30", "-w", "\n%{http_code}", *headers, *data, f"http://127.0.0.1:8787{path}").stdout
        text, _, status = out.rpartition("\n")
        return int(status), text

    commit = run("git", "rev-parse", "HEAD", cwd=ROOT).stdout.strip()
    version = json.loads(ask("/api/version", more=[f"x-soma-release-key: {proxy_key}"])[1])
    expect("the release can read the version, the data and the sites with the key",
           version == {"ok": True, "commit": commit, "tag": "v1.1.0", "data": "real", "sites": [SITE, "https://admin.soma.anatomlabs.in", "https://soma.anatomlabs.in"]}, version)
    expect("a visitor of the site cannot", ask("/api/version")[0] == 404 and ask("/api/version", more=["x-soma-release-key: x"])[0] == 404)
    expect("the test site's old key is refused", ask("/api/version", key=old_proxy_key, more=[f"x-soma-release-key: {old_proxy_key}"])[0] == 403)
    signed_in = cookie.replace("better-auth", "__Secure-better-auth")
    expect("a made-up person who was signed in is out",
           all(ask("/api/me", more=[f"cookie: {c}"])[0] == 401 for c in (cookie, signed_in)), ask("/api/me", more=[f"cookie: {cookie}"]))
    answer = ask("/api/auth/sign-in/email-otp", {"email": email, "otp": "000000"})
    expect("no made-up account can sign in, and codes are shown nowhere",
           answer[0] in (400, 401, 403) and ask(f"/api/auth/test-otp?recipient={email}")[0] == 404, answer)
    many = [ask("/api/auth/sign-in/email-otp", {"email": f"nobody{n}@soma-test.in", "otp": "000000"})[0] for n in range(62)]
    kept = query("soma_control", "SELECT count(*) > 0 FROM app.rate_limits", NEW).strip()
    expect("too many tries are stopped, counted in the database", many[0] == 400 and many[-1] == 429 and kept == "t", (many, kept))

    code, screen = typed([REAL], [], in_new)
    expect("it cannot be run a second time", code and "already holds real data" in screen and holds() == ("0", "0") and server_settings() == live, screen)
    # The start with real data was interrupted, patients came in, and somebody runs it again
    patient = str(uuid.uuid4())
    query("soma_control", f"INSERT INTO clinics (id, name, slug, data_region) VALUES ('{patient}', 'A real clinic', 'a-real-clinic', 'ap-mumbai-1')", NEW)
    origins = f"--web {SITE} --admin https://admin.soma.anatomlabs.in --public https://soma.anatomlabs.in"
    same = "SELECT string_agg(datname || oid, ' ' ORDER BY datname) FROM pg_database"
    databases_before = query("postgres", same, NEW)

    def nothing_dropped():
        return query("postgres", same, NEW) == databases_before and query("soma_control", "SELECT slug FROM clinics", NEW).strip() == "a-real-clinic" and server_settings() == live

    def refused(command, words, value=None):
        r = box(command, ok=False, name=NEW, input=value)
        return r.returncode != 0 and re.search(words, r.stderr) is not None

    NO_ANSWER = "did not say"
    refusals = [(f"soma-start-real prepare {origins}", None), ("soma-start-real finish", None), ("soma-migration-login no-real-data", None),
                ("soma-api-settings APP_ENV", "preview"), ("soma-restore-db start", None)]
    box("touch /etc/soma/real-start", name=NEW)
    expect("with the first marker left behind, real data is still not deleted",
           refused(f"soma-start-real prepare {origins}", "already holds real data") and nothing_dropped())
    # What an answer from the database decides is tested without the server's own mark
    MARK = "/etc/soma/holds-real-data"
    box(f"mv {MARK} /root/", name=NEW)
    box("systemctl stop soma-api-watch.timer postgresql@16-main", name=NEW)
    stopped = [c for c, v in refusals if not refused(c, NO_ANSWER + "|there is no database", v)]
    said = box("soma-check", ok=False, name=NEW).stdout
    box("systemctl start postgresql@16-main soma-api-watch.timer", name=NEW)
    expect("while Postgres is stopped, everything that depends on the answer refuses", not stopped and nothing_dropped(), stopped)
    expect("and soma-check says that it could not ask", "the database says whether its data is real" in failed_checks(said), said)
    for what, broken_by, repaired_by in (
            ("a database that lets nobody in", "ALTER DATABASE soma_control ALLOW_CONNECTIONS false", "ALTER DATABASE soma_control ALLOW_CONNECTIONS true"),
            ("a table that cannot be read", "\\c soma_control\nALTER TABLE system_settings RENAME COLUMN data_mode TO gone", "\\c soma_control\nALTER TABLE system_settings RENAME COLUMN gone TO data_mode")):
        query("postgres", broken_by, NEW)
        # The restore asks other tables, so the second fault does not concern it.
        answered = [c for c, v in refusals if not refused(c, NO_ANSWER + "|already hold clinics", v)]
        query("postgres", repaired_by, NEW)
        expect(f"so does each of them for {what}", not answered and nothing_dropped(), answered)
    box(f"mv /root/holds-real-data {MARK}", name=NEW)
    # Somebody turns the mark in the database back (T-077, fault 1). The server's own mark decides.
    query("soma_control", "UPDATE system_settings SET data_mode = 'synthetic', real_mode_confirmed_at = NULL", NEW)
    said = box("soma-check", ok=False, name=NEW).stdout
    kept = [c for c, v in refusals[:4] if not refused(c, "holds real data", v)]
    code, screen = typed([REAL], [], in_new)
    r = run(MIGRATE, "--seed", ok=False, env=new_env)
    expect("with the database back on test data, nothing is deleted, seeded or loosened",
           not kept and code and "already holds real data" in screen and r.returncode and "holds real data" in r.stderr and nothing_dropped(), (kept, screen, r.stderr))
    expect("and soma-check says that the database differs", "the database says so too" in failed_checks(said), said)
    query("soma_control", "UPDATE system_settings SET data_mode = 'synthetic', real_mode_confirmed_at = now()", NEW)
    box(f"mv {MARK} /root/", name=NEW)
    kept = [c for c, v in refusals[:4] if not refused(c, "holds real data", v)]
    expect("a server without that mark goes by whether the data was ever real", not kept and nothing_dropped(), kept)
    query("soma_control", "UPDATE system_settings SET data_mode = 'real'", NEW)
    r = box("psql -X -v ON_ERROR_STOP=1 -h /run/soma-pool -p 6432 control -c \"UPDATE system_settings SET data_mode = 'synthetic'\"", ok=False, name=NEW)
    expect("no app role can turn it back", query("soma_control", "SELECT data_mode FROM system_settings", NEW).strip() == "real", r.stdout + r.stderr)
    # The second marker: only the end is missing
    box("mv /etc/soma/real-start /etc/soma/real-finish", name=NEW)
    code, screen = typed([REAL], [], in_new)
    expect("if only the end was missing, running it again finishes it and changes no data or key",
           code == 0 and "Nothing is deleted any more" in screen and nothing_dropped() and box("ls /etc/soma/real-*", ok=False, name=NEW).returncode, screen)
    query("soma_control", "DELETE FROM clinic_sync_state; DELETE FROM clinics", NEW)
    r = run(MIGRATE, "--seed", ok=False, env=new_env)
    expect("made-up clinics cannot go in any more", r.returncode and "holds real data" in r.stderr and holds() == ("0", "0"), r.stdout + r.stderr)
    for name, value in (("APP_ENV", "preview"), ("AI_MODE", "dev_synthetic"), ("AUTH_OTP_PROVIDER", "test"), ("GEMINI_DEV_SYNTHETIC_API_KEY", "x")):
        r = box(f"soma-api-settings {name}", ok=False, name=NEW, input=value)
        expect(f"{name} can no longer be {value}", r.returncode and "holds real data" in r.stderr and server_settings() == live, r.stdout + r.stderr)

    # Somebody changes the settings file itself, or puts made-up things back
    def check_with(change):
        box("cat > /etc/soma/api-settings.json", name=NEW, input=json.dumps({**live, **change}))
        return failed_checks(box("soma-check", ok=False, name=NEW).stdout)

    expect("soma-check fails for a wrong site address", "it serves the three live sites only" in check_with({"WEB_ORIGIN": f"{SITE},https://dev.clinic-os-admin.pages.dev"}))
    expect("and for test settings", "the API has no test settings" in check_with({"APP_ENV": "development", "AUTH_OTP_PROVIDER": "test"}))
    box("systemctl restart soma-api", name=NEW)
    time.sleep(6)
    said = box("journalctl -u soma-api -o cat --no-pager | tail -20", name=NEW).stdout
    expect("the API itself refuses to run a test setup on real data", "refused to start: the database holds real data" in said, said)
    check_with({})
    box("systemctl restart soma-api", name=NEW)
    query("soma_control", "INSERT INTO clinics (id, name, slug, data_region) VALUES ('00000000-0000-4000-8000-0000000000a1', 'x', 'x', 'ap-mumbai-1'); INSERT INTO provider_configs (kind, provider_id) VALUES ('ai', 'mock')", NEW)
    LEFT = "nothing made-up is left, and no test service is on"
    screen = box("soma-check", ok=False, name=NEW).stdout
    expect("soma-check fails for a made-up clinic and a test service", LEFT in failed_checks(screen) and "1 made-up clinics;1 test services (ai mock)" in screen, screen)
    query("soma_control", "DELETE FROM provider_configs; DELETE FROM clinic_sync_state; DELETE FROM clinics", NEW)

    # A new version, and back
    def version_of(change):
        made = work / "next"
        shutil.rmtree(made, ignore_errors=True)
        made.mkdir()
        run("tar", "-xzf", str(package), "-C", str(made))
        note = json.loads((made / "release.json").read_text())
        (made / "release.json").write_text(json.dumps({**note, **change}))
        run("tar", "-czf", str(work / "next.tgz"), "-C", str(made), "server.mjs", "release.json")
        run("docker", "cp", str(work / "next.tgz"), f"{NEW}:/root/next.tgz")
        return box("soma-api-release install /root/next.tgz", ok=False, name=NEW)

    def running_tag():
        return json.loads(ask("/api/version", more=[f"x-soma-release-key: {proxy_key}"])[1])["tag"]

    r = run(DEPLOY, "--rollback", ok=False, env=new_env)
    expect("there is no way back to a version from before the real data", r.returncode and "no earlier version" in r.stderr, r.stdout + r.stderr)
    r = version_of({"name": "20990101-untagged", "commit": "c" * 40, "tag": ""})
    expect("the server takes released versions only", r.returncode and "released versions only" in r.stderr, r.stdout + r.stderr)
    needs = {"control": ["9999_next.sql"], "patient": []}
    r = version_of({"name": "20990102-next", "commit": "d" * 40, "tag": "v1.2.0", "migrations": needs})
    expect("and none whose table changes are missing", r.returncode and "Run migrate.sh first" in r.stderr and running_tag() == "v1.1.0", r.stdout + r.stderr)
    r = version_of({"name": "20990103-next", "commit": "d" * 40, "tag": "v1.2.0"})
    expect("the next version goes in", r.returncode == 0 and running_tag() == "v1.2.0", r.stdout + r.stderr)
    r = run(DEPLOY, "--rollback", env=new_env)
    expect("one command goes back to the version before", running_tag() == "v1.1.0", r.stdout + r.stderr)

    # The keys that leave the server
    code, screen = typed([str(HERE.parent / "proxy-key.sh")], [("press Enter here", "")], in_new)
    transcript_real += screen
    expect("proxy-key.sh puts the sites' key on the clipboard only, and empties it", code == 0 and (work / "clipboard").read_text() == "", screen)
    copied = box("soma-api-settings --proxy-key", name=NEW).stdout
    expect("it is the key the server wants", copied == proxy_key)
    keys_file = next((work / "home").glob("soma-keys-*.gpg"))
    expect("the keys file is locked", not any(k in keys_file.read_text() for k in new_keys) and keys_file.stat().st_mode & 0o77 == 0)
    folder = work / "real-backup"
    folder.mkdir()
    for name in sorted(Fake.objects)[-3:] + sorted(n for n in Fake.objects if "/control/" in n)[-3:]:
        (folder / name.split("/")[-1]).write_bytes(Fake.objects[name])
    r = run(RESTORE, "--keys", str(keys_file), str(next(folder.glob("*control*.gpg"))), str(next(folder.glob("*patient*.gpg"))), ok=False,
            env={k: v for k, v in new_env.items() if k != "CLINIC_DB_ENCRYPTION_KEY"})
    transcript_real += r.stdout + r.stderr
    expect("with the keys file, the first real backup can be restored, and the server still knows that it is real",
           r.returncode == 0 and "ok: the key belongs" in r.stdout and "holds REAL data" in r.stdout, r.stdout + r.stderr)
    expect("none of the new keys was shown", not any(k in transcript_real for k in new_keys))
    logs = box("journalctl --no-pager -o cat; cat /var/log/postgresql/*", name=NEW).stdout
    expect("or written to a log", not any(k in logs for k in new_keys))
    hits = box("grep -rlFf - /etc /var /home /root /usr/local /tmp /opt 2>/dev/null | sort", ok=False, name=NEW, input="\n".join(new_keys) + "\n").stdout.split()
    expect("they are only in the API's protected settings", hits == ["/etc/soma/api-settings.json"], hits)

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
        for name in (BOX, NEW):
            run("docker", "rm", "-f", name, ok=False)
    shutil.rmtree(work, ignore_errors=True)
