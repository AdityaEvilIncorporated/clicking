#!/usr/bin/env python3
"""Stands in for `gcloud` in container_test.py: the "server" is the container
soma-test (or FAKE_BOX), and the backups bucket is the folder FAKE_BUCKET.

Only what the scripts use. Anything else fails, so a changed command is noticed.
"""
import os
import shutil
import socket
import subprocess
import sys
import threading

args = [a for a in sys.argv[1:] if a != "--quiet"]
if args[:1] == ["--project"]:
    args = args[2:]
line = " ".join(args)
box = os.environ.get("FAKE_BOX", "soma-test")
shell = ["runuser", "-u", "owner", "--", "bash", "-lc"]
state = os.environ["FAKE_GCLOUD_STATE"]

if line.startswith("auth list"):
    print("owner@example.test")
elif line.startswith("services list"):
    if os.environ.get("FAKE_IAP") != "off":
        print("iap.googleapis.com")
elif line.startswith("compute instances add-metadata"):
    assert "--metadata=block-project-ssh-keys=true" in args
    open(state, "w").write("block-project-ssh-keys,true\n")
elif line.startswith("compute instances describe"):
    print(open(state).read() if "--flatten=metadata.items[]" in args else "RUNNING", end="")
elif line.startswith("storage ls gs://"):
    folder = args[2].removeprefix("gs://soma-518619-backups/")
    names = sorted(os.listdir(os.path.join(os.environ["FAKE_BUCKET"], folder)))
    print("\n".join(args[2] + n for n in names))
elif line.startswith("storage cp gs://"):
    for source in args[2:-1]:
        shutil.copy(os.path.join(os.environ["FAKE_BUCKET"], source.removeprefix("gs://soma-518619-backups/")), args[-1])
elif line.startswith("compute ssh"):
    assert "--tunnel-through-iap" in args, "every sign-in must use IAP"
    command = next((a[10:] for a in args if a.startswith("--command=")), None)
    if command:
        sys.exit(subprocess.run(["docker", "exec", "-i", box, *shell, command]).returncode)
    rest = args[args.index("--") + 1 :]
    if rest[0] == "-t":
        os.execvp("docker", ["docker", "exec", "-it", box, *shell, rest[1]])
    _, port, host, target = rest[rest.index("-L") + 1].split(":")
    server = socket.create_server(("127.0.0.1", int(port)))
    pipe = f"exec 3<>/dev/tcp/{host}/{target}; cat <&3 & cat >&3; kill $!"

    def forward():
        while True:
            conn, _ = server.accept()
            proc = subprocess.Popen(
                ["docker", "exec", "-i", box, "bash", "-c", pipe],
                stdin=conn, stdout=conn, stderr=subprocess.DEVNULL,
            )
            conn.close()
            threading.Thread(target=proc.wait, daemon=True).start()

    threading.Thread(target=forward, daemon=True).start()
    sys.stdin.read()  # like ssh running `cat`: ends when the input closes
else:
    sys.exit(f"fake gcloud: unexpected command: {line}")
