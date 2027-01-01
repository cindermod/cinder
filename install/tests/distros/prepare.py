"""Makes what run.sh gives a container: a stand-in for the internet, with releases made from a finished Linux bundle.

  python3 install/tests/distros/prepare.py --bundle dist/cinder-linux-x86_64.tar.gz --out OUT

The bundle is the one make_manifest.py --collect writes. Its libcinder.so and cinder-scan stay byte for byte as they are.
Changed are VERSION and the public release key in updater.py and the installers: the releases here are signed with a
made-up key, so that ssh-keygen, python3 and the launcher really check a signature. OUT must be new or empty:

  OUT/www/dl/<name>       releases, as the download server has them (server.py shows one at a time):
      one, two            2 starts the same Discord as 1
      broken              needs a glibc nobody has, so its install fails and the one before has to come back
      four                a good one again, tested with a newer Discord too
  OUT/www/api/<name>.json what Discord's update feed says while that release is the newest
  OUT/www/discord/<build>/full.distro    stand-ins for Discord's app (make_fixtures.py's, with standin.c as the program)
  OUT/ca.crt, OUT/server.pem             a certificate for the hosts below, made for this run

Needs a C compiler, openssl and what make_fixtures.py needs to compress with brotli. Nothing is downloaded or installed.
"""
import argparse
import base64
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import time

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
sys.path[:0] = [str(HERE.parent), str(REPO / "install")]
import make_fixtures  # noqa: E402
import make_manifest  # noqa: E402
import sign_release  # noqa: E402

HOSTS = ("cinder.inimi.dev", "discord.com", "stable.dl2.discordapp.net")   # server.py answers for these
OLD_DISCORD, NEW_DISCORD = make_fixtures.PINNED, make_fixtures.LATEST
# (name, build, Discord, broken)
RELEASES = (("one", "9.0.0+1111111", OLD_DISCORD, False), ("two", "9.1.0+2222222", OLD_DISCORD, False),
            ("broken", "9.2.0+3333333", OLD_DISCORD, True), ("four", "9.3.0+4444444", NEW_DISCORD, False))
SEED = bytes(range(32))   # the made-up release key
KEY = "ssh-ed25519 " + base64.b64encode(sign_release.updater._ssh_string(b"ssh-ed25519")
                                        + sign_release.updater._ssh_string(sign_release.ed25519.public_key(SEED))).decode()


def certificate(out):
    """A CA and a server certificate that it signed, with everything that strict clients (Python 3.13) look for."""
    names = ",".join("DNS:" + h for h in HOSTS)
    (out / "ca.cnf").write_text("[req]\ndistinguished_name=n\nx509_extensions=e\nprompt=no\n[n]\nCN=Cinder distro test\n[e]\n"
                                "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n")
    (out / "leaf.cnf").write_text(f"subjectAltName={names}\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\n"
                                  "extendedKeyUsage=serverAuth\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid\n")
    new = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"]
    for args in (["req", "-x509", *new, "-days", "30", "-config", "ca.cnf", "-keyout", "ca.key", "-out", "ca.crt"],
                 ["req", *new, "-config", "ca.cnf", "-subj", "/CN=" + HOSTS[0], "-keyout", "leaf.key", "-out", "leaf.csr"],
                 ["x509", "-req", "-in", "leaf.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-days", "30",
                  "-extfile", "leaf.cnf", "-out", "leaf.crt"]):
        subprocess.run(["openssl", *args], cwd=out, check=True, capture_output=True, timeout=60)
    (out / "server.pem").write_bytes((out / "leaf.key").read_bytes() + (out / "leaf.crt").read_bytes())
    for name in ("ca.cnf", "ca.key", "ca.srl", "leaf.cnf", "leaf.key", "leaf.csr", "leaf.crt"):
        (out / name).unlink(missing_ok=True)


def discords(out):
    """The stand-ins for Discord's packages. Returns {build: {url, sha256, size}} for compat.json."""
    program = out / "standin"
    subprocess.run([os.environ.get("CC", "cc"), "-O1", "-Wall", "-o", str(program), str(HERE / "standin.c")], check=True)
    elf, found = program.read_bytes(), {}
    if any(int(minor) > 35 for minor in re.findall(rb"\0GLIBC_2\.(\d+)(?=[\0.])", elf)):
        raise SystemExit("the stand-in for Discord needs a newer glibc than Ubuntu 22.04 has: use an older compiler")
    program.unlink()
    for build in (OLD_DISCORD, NEW_DISCORD):
        files = make_fixtures.phoenix_files("linux-x86_64", build)
        name = "bin/discord-phoenix"
        about, mode = files[name]                     # its release id and build, behind a program that starts
        files[name] = (elf + about[len(make_fixtures.ELF_X64):], mode)
        package = out / "www" / "discord" / build / "full.distro"
        package.parent.mkdir(parents=True)
        package.write_bytes(make_fixtures.brotli(make_fixtures.tar_bytes(files)))
        found[build] = {"url": f"https://{HOSTS[2]}/distro/phoenix/stable/linux/x64/{build}/full.distro",
                        "sha256": make_manifest.sha256_file(str(package)), "size": package.stat().st_size, "built": int(time.time()) - 86400}
    return found


def needs_future_glibc(so):
    """libcinder.so as a build for a newer system would be: this one's loader refuses it."""
    changed = re.sub(rb"\0GLIBC_2\.\d\d\0", b"\0GLIBC_9.99\0", so, count=1)
    if changed == so:
        raise SystemExit("libcinder.so names no GLIBC_2.xx: not a Linux build?")
    return changed


def bundle(source, target, build, key_source, broken):
    """The bundle with this build's VERSION, the made-up key and a file of its own: Cinder doesn't offer a release that differs
    from the installed one in VERSION alone."""
    replaced = {"VERSION": (build + "\n").encode(), "patcher/updater.py": key_source + f"\n# {build}\n".encode()}
    with tarfile.open(source, "r:gz") as old, tarfile.open(target, "w:gz", compresslevel=1) as new:
        for member in old.getmembers():
            file = old.extractfile(member) if member.isfile() else None
            data = file.read() if file else None
            if data is not None:
                data = replaced.pop(member.name, data)
                if broken and member.name == "libcinder.so":
                    data = needs_future_glibc(data)
                member.size = len(data)
            new.addfile(member, io.BytesIO(data) if data is not None else None)
    if replaced:
        raise SystemExit(f"{source} has no {', '.join(sorted(replaced))}: not a Cinder bundle")


def prepare(source, out):
    out = Path(make_fixtures.new_folder(str(out)))
    certificate(out)
    packages = discords(out)
    # The installers and the launcher with the made-up key, in a copy: make_manifest.py takes the scripts from there.
    tree = out / "tree"
    shutil.copytree(REPO / "install", tree / "install", ignore=shutil.ignore_patterns("tests", "__pycache__"))
    (tree / "launcher").mkdir()
    shutil.copy2(REPO / "launcher" / "updater.py", tree / "launcher")
    sign_release.pins(tree, KEY)
    make_manifest.HERE = str(tree / "install")
    (out / "www" / "api").mkdir(parents=True)
    for name, build, discord, broken in RELEASES:
        dist, version = tree / ("dist-" + name), build.split("+")[0]
        dist.mkdir()
        bundle(source, dist / "cinder-linux-x86_64.tar.gz", build, (tree / "launcher" / "updater.py").read_bytes(), broken)
        compat = tree / "compat.json"
        compat.write_text(json.dumps({"linux-x86_64": {"pin": discord, "builds": {
            d: {"status": "ok", "cinder": "9.0.0", "gate": False, **packages[d]} for d in {OLD_DISCORD, discord}}}}))
        folder = out / "www" / "dl" / name
        make_manifest.make(str(dist), str(folder), str(compat), version=version, build=build)
        sign_release.write_signatures(folder, SEED, KEY)
        shutil.rmtree(dist)
        (out / "www" / "api" / (name + ".json")).write_text(json.dumps({"modules": {}, "deltas": [], "full": {
            "host_version": [int(x) for x in discord.split(".")], "package_sha256": packages[discord]["sha256"], "url": packages[discord]["url"]}}))
    shutil.rmtree(tree)
    for path in [out, *out.rglob("*")]:       # another user reads it in the container
        path.chmod(0o755 if path.is_dir() else 0o644)
    return out


def main():
    ap = argparse.ArgumentParser(description=(__doc__ or "").split("\n")[0])
    ap.add_argument("--bundle", required=True, help="cinder-linux-x86_64.tar.gz of make_manifest.py --collect")
    ap.add_argument("--out", required=True, help="a new or empty folder")
    a = ap.parse_args()
    print(f"releases for the distributions in {prepare(a.bundle, a.out)}")


if __name__ == "__main__":
    main()
