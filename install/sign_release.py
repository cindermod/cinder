"""Offline release ceremony. Only public keys are written to the source tree."""
import argparse
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
PINS = {"launcher/updater.py": "RELEASE_KEY", "install/install.ps1": "$ReleaseKey",
        "install/install.sh": "release_key"}


def pins(root, replacement=None):
    keys = set()
    for name, var in PINS.items():
        path = root / name
        source = path.read_bytes().decode("utf-8")
        match = re.search(r"^" + re.escape(var) + r" *= *'([^']+)'", source, re.M)
        if not match:
            raise ValueError(f"{name}: missing release key")
        keys.add(match[1])
        if replacement:
            path.write_bytes((source[:match.start(1)] + replacement + source[match.end(1):]).encode())
    if len(keys) != 1:
        raise ValueError("the launcher and installer release keys differ")
    return keys.pop()


def pin(root, public):
    fields = public.read_text().split()
    if len(fields) < 2 or fields[0] != "ssh-ed25519" or not re.fullmatch(r"[a-zA-Z0-9+/]+=*", fields[1]):
        raise ValueError("expected an Ed25519 OpenSSH public key")
    subprocess.run(["ssh-keygen", "-lf", str(public)], check=True)
    pins(root)
    pins(root, " ".join(fields[:2]))


def sign(root, folder, key):
    pub = pins(root)
    if pub == "UNCONFIGURED":
        raise ValueError("pin a public key before building the release")
    with tempfile.TemporaryDirectory() as tmp:
        allowed = Path(tmp) / "allowed"
        allowed.write_text("cinder " + pub + "\n", encoding="ascii")
        signatures = {}
        for ext, namespace in [("json", "cinder-release-json"), ("txt", "cinder-release-text")]:
            name = "manifest." + ext
            data = (folder / name).read_bytes()
            sig = Path(tmp) / (name + ".sig")
            with sig.open("wb") as out:
                subprocess.run(["ssh-keygen", "-Y", "sign", "-f", str(key), "-n", namespace],
                               input=data, stdout=out, check=True)
            subprocess.run(["ssh-keygen", "-Y", "verify", "-I", "cinder", "-f", str(allowed),
                            "-n", namespace, "-s", str(sig)], input=data, check=True)
            signatures[sig.name] = sig.read_bytes()
        for name, data in signatures.items():
            (folder / name).write_bytes(data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    cmd = parser.add_subparsers(dest="action", required=True)
    cmd.add_parser("pin").add_argument("public", type=Path)
    release = cmd.add_parser("sign")
    release.add_argument("folder", type=Path)
    release.add_argument("key", type=Path)
    args = parser.parse_args()
    if args.action == "pin":
        pin(ROOT, args.public)
    else:
        sign(ROOT, args.folder, args.key)
