"""What the distribution tests (distros/run.sh) put into a container: releases that are really signed, one that can't run anywhere,
and a server that answers for Cinder's and Discord's. The containers themselves need docker and time: docs/building.md.
Needs openssl and a C compiler.  python3 -m pytest install/tests/test_distros.py
"""
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import shutil
import socket
import ssl
import subprocess
import sys
import tarfile

import pytest

HERE = Path(__file__).resolve().parent
DISTROS = HERE / "distros"
sys.path.insert(0, str(HERE.parents[1] / "launcher"))
import updater  # noqa: E402

LIBRARY = b"\x7fELF" + b"\0GLIBC_2.35\0GLIBC_2.4\0"


@pytest.fixture(scope="module")
def made(tmp_path_factory):
    if sys.platform != "linux" or not (shutil.which("openssl") and shutil.which("cc")):
        pytest.skip("needs Linux with openssl and cc")
    d = tmp_path_factory.mktemp("distros")
    with tarfile.open(d / "bundle.tar.gz", "w:gz") as t:
        for name, data in (("libcinder.so", LIBRARY), ("cinder-scan", b"\x7fELF scan"), ("patcher/updater.py", b"# the real key"),
                           ("patcher/linux.py", b"# linux.py"), ("VERSION", b"1.0.0+real\n")):
            member = tarfile.TarInfo(name)
            member.size, member.mode = len(data), 0o755
            t.addfile(member, io.BytesIO(data))
    subprocess.run([sys.executable, str(DISTROS / "prepare.py"), "--bundle", str(d / "bundle.tar.gz"), "--out", str(d / "t")], check=True, timeout=120)
    return d / "t"


def files_in(release):
    version = json.loads((release / "manifest.json").read_text())["version"]
    with tarfile.open(release / version / "cinder-linux-x86_64.tar.gz") as t:
        return {m.name: file.read() for m in t.getmembers() if (file := t.extractfile(m))}


def test_the_releases_are_signed_with_the_made_up_key_only(made):
    for release in sorted((made / "www" / "dl").iterdir()):
        script = (release / "install.sh").read_text(encoding="utf-8")
        key = next(line for line in script.splitlines() if line.startswith("release_key="))[len("release_key='"):-1]
        assert key != updater.RELEASE_KEY and key.encode() in files_in(release)["patcher/updater.py"]
        for name, purpose in (("manifest.json", b"cinder-release-json"), ("manifest.txt", b"cinder-release-text")):
            data, signature = (release / name).read_bytes(), (release / (name + ".sig")).read_bytes()
            updater.verify_manifest(data, signature, purpose, key=key)
            with pytest.raises(ValueError):
                updater.verify_manifest(data, signature, purpose)      # Cinder's own key didn't make it


def test_only_the_broken_release_has_another_library(made):
    dl = made / "www" / "dl"
    libraries = {r.name: files_in(r)["libcinder.so"] for r in dl.iterdir()}
    broken = libraries.pop("broken")
    assert set(libraries.values()) == {LIBRARY} and broken == LIBRARY.replace(b"GLIBC_2.35", b"GLIBC_9.99")
    assert {files_in(r)["VERSION"] for r in dl.iterdir()} == {b"9.0.0+1111111\n", b"9.1.0+2222222\n", b"9.2.0+3333333\n", b"9.3.0+4444444\n"}


def test_the_server_answers_for_the_newest_release(made, tmp_path):
    """The same server.py as in a container, but on another port."""
    source = (DISTROS / "server.py").read_text()
    assert source.count('("127.0.0.1", 443)') == 1
    script = tmp_path / "server.py"
    script.write_text(source.replace('("127.0.0.1", 443)', '("127.0.0.1", 0)').replace("server.serve_forever()", "print(server.server_port, flush=True)\nserver.serve_forever()"))
    state = tmp_path / "state"
    state.mkdir()
    trust = ssl.create_default_context(cafile=str(made / "ca.crt"))
    server = subprocess.Popen([sys.executable, str(script), str(made / "www"), str(made / "server.pem"), str(state)], stdout=subprocess.PIPE, text=True)
    try:
        assert server.stdout
        port = int(server.stdout.readline())

        def get(host, path):
            c = http.client.HTTPSConnection(host, port, timeout=20)
            c.sock = trust.wrap_socket(socket.create_connection(("127.0.0.1", port), 20), server_hostname=host)
            c.request("GET", path, headers={"Host": host})
            r = c.getresponse()
            return r.status, r.read()

        api = "/api/updates/distributions/phoenix/manifests/latest?platform=linux&arch=x64&channel="
        for online, version, discord in (("one", "9.0.0", [2, 0, 101652]), ("four", "9.3.0", [2, 0, 101700])):
            (state / "online").write_text(online + "\n")
            manifest = json.loads(get("cinder.inimi.dev", "/dl/linux/manifest.json")[1])
            assert manifest["version"] == version
            feed = json.loads(get("discord.com", api + "stable")[1])["full"]
            assert feed["host_version"] == discord
            package = get("stable.dl2.discordapp.net", feed["url"].split("discordapp.net", 1)[1])
            assert package[0] == 200 and hashlib.sha256(package[1]).hexdigest() == feed["package_sha256"]
        assert get("cinder.inimi.dev", "/dl/manifest.json")[0] == get("discord.com", api + "ptb")[0] == get("cinder.inimi.dev", "/maps/index.json")[0] == get("cinder.inimi.dev", "/../../ca.crt")[0] == 404
        assert "404 discord.com" + api + "ptb" in (state / "asked").read_text()
    finally:
        server.kill()
        server.wait()


DOCKER = """#!/bin/sh
# In docker's place: it has one image, and starts no container.
echo "$*" >>"$ASKED"
case "$*" in
   version) ;;
   "image inspect "*RepoDigests*) echo "$DIGESTS" ;;
   "image inspect "*.Id*) echo sha256:1d ;;
   "image inspect "*.Created*) echo 2026-01-02T03:04:05.678Z ;;
   "image inspect "*) exit 1 ;;
   pull*) echo pulled ;;
   *) exit 1 ;;
esac
"""


@pytest.mark.skipif((os.uname().sysname, os.uname().machine) != ("Linux", "x86_64") if hasattr(os, "uname") else True, reason="run.sh is for Linux on x86_64")
@pytest.mark.parametrize("digests, named", [("docker.io/library/fedora@sha256:ab12 other/name@sha256:ab12", "docker.io/library/fedora@sha256:ab12"),
                                            ("", "docker.io/library/fedora:latest@sha256:1d")])
def test_the_log_names_the_image_that_was_used(tmp_path, digests, named):
    """At its start and in the sum at the end, also when nothing worked in it."""
    docker = tmp_path / "docker"
    docker.write_text(DOCKER)
    docker.chmod(0o755)
    r = subprocess.run(["sh", str(DISTROS / "run.sh"), "--prepared", str(tmp_path), "fedora"], capture_output=True, text=True, timeout=60,
                       env={**os.environ, "DOCKER": str(docker), "ASKED": str(tmp_path / "asked"), "DIGESTS": digests, "TMPDIR": str(tmp_path)})
    assert r.returncode == 1 and "FAIL  no container" in r.stdout, r.stdout + r.stderr
    assert f"image {named}, made 2026-01-02\n" in r.stdout, r.stdout
    assert r.stdout.rstrip().endswith(f"fedora: 0 ok, 1 failed ({named}, made 2026-01-02)"), r.stdout
    asked = (tmp_path / "asked").read_text().splitlines()
    assert not [a for a in asked if a.split()[0] == "exec"] and "rmi docker.io/library/fedora:latest" in asked


def test_what_runs_in_a_container_runs_nowhere_else():
    """root.sh and steps.sh install and remove for real: on a computer of somebody's own they do nothing."""
    if os.path.exists("/cinder-distro-test"):
        pytest.skip("this is such a container")
    for script, step in (("root.sh", "user"), ("steps.sh", "purge")):
        r = subprocess.run(["sh", str(DISTROS / script), step], capture_output=True, text=True, timeout=20)
        assert r.returncode == 2 and "only for the containers" in r.stderr
