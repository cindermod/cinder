"""Tests for tools/mappipeline.py on small made-up files: python -m pytest tools/test_mappipeline.py"""
import base64
import hashlib
import io
import json
import os
import shutil
import sys
import tarfile
import tempfile

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mappipeline as mp  # noqa: E402
import ed25519  # noqa: E402
from test_patchmap import make_pe, patched_folder, write, HEAD  # noqa: E402

NAME = "stable-win-x64-2.0.101989.json"


def stock_folder(d):
    """A stock phoenix-2.0.101989 folder matching test_patchmap.patched_folder's sources."""
    stock = os.path.join(d, "Discord", "phoenix-2.0.101989")
    write(os.path.join(stock, "Discord.exe"), make_pe(b"\x90" * 0x40 + HEAD))
    write(os.path.join(stock, "modules", "clips", "clips.exe"), b"dll bytes")
    return stock


def fake_scan(tweak=None):
    def scan(stock, work):
        folder = os.path.join(work, os.path.basename(stock))
        patched_folder(folder)
        if tweak:
            tweak(folder)
        return folder
    return scan


def test_verified_static():
    with tempfile.TemporaryDirectory() as d:
        stock, out = stock_folder(d), os.path.join(d, "out")
        path, m = mp.make_map(stock, "stable", "0.36.0", out, scan=fake_scan())
        assert os.path.basename(path) == NAME
        assert m["status"] == "verified-static" and m["signature"] is None
        assert "static gate passed" in m["checks"]["static"]
        assert json.load(open(path)) == m
        assert os.path.isfile(os.path.join(out, "stable-win-x64-2.0.101989.debug.jsonc"))
        index = json.load(open(os.path.join(out, "index.json")))
        assert [(x["name"], x["status"], x["signed"]) for x in index["maps"]] == [(NAME, "verified-static", False)]


def test_gate_failures_make_experimental():
    def extra_byte(folder):            # the patched exe differs from what the edits give
        p = os.path.join(folder, "Discord.exe")
        b = bytearray(open(p, "rb").read())
        b[0x220] ^= 1
        write(p, bytes(b))
    with tempfile.TemporaryDirectory() as d:
        stock, out = stock_folder(d), os.path.join(d, "out")
        _, m = mp.make_map(stock, "stable", "0.36.0", out, scan=fake_scan(extra_byte))
        assert m["status"] == "experimental" and "Discord.exe: applying the map gives" in m["checks"]["static"]
    with tempfile.TemporaryDirectory() as d:          # a stock file that isn't the scanned one
        stock, out = stock_folder(d), os.path.join(d, "out")
        write(os.path.join(stock, "modules", "clips", "clips.exe"), b"other bytes")
        _, m = mp.make_map(stock, "stable", "0.36.0", out, scan=fake_scan())
        assert m["status"] == "experimental" and "clips.exe" in m["checks"]["static"]


def test_platform_and_signed_maps_are_refused():
    with tempfile.TemporaryDirectory() as d:
        stock, out = stock_folder(d), os.path.join(d, "out")
        with pytest.raises(ValueError):
            mp.make_map(stock, "stable", "0.36.0", out, platform="linux", scan=fake_scan())
        path, m = mp.make_map(stock, "stable", "0.36.0", out, scan=fake_scan())
        write(path, json.dumps({**m, "signature": "ed25519:AAAA"}).encode())
        with pytest.raises(FileExistsError):
            mp.make_map(stock, "stable", "0.36.0", out, scan=fake_scan())


def test_sign():
    with tempfile.TemporaryDirectory() as d:
        stock, out = stock_folder(d), os.path.join(d, "out")
        path, _ = mp.make_map(stock, "stable", "0.36.0", out, scan=fake_scan())
        before = open(path, "rb").read()
        password = "throwaway test password"            # never the real key
        pub = base64.b64encode(ed25519.public_key(hashlib.sha256(password.encode()).digest())).decode()
        with pytest.raises(PermissionError):
            mp.sign_file(path, "wrong", pub)
        assert open(path, "rb").read() == before         # nothing written
        signed = mp.sign_file(path, password, pub)
        assert mp.pm.check_signature(json.load(open(path)), pub) and signed["signature"]
        assert json.load(open(os.path.join(out, "index.json")))["maps"][0]["signed"] is True


def test_fetch_unpacks_and_builds():
    brotli = pytest.importorskip("brotli")
    with tempfile.TemporaryDirectory() as d:
        src = stock_folder(os.path.join(d, "src"))
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w") as t:
            for rel in ("Discord.exe", "modules/clips/clips.exe"):
                t.add(os.path.join(src, rel), arcname="files/" + rel)
            t.add(os.path.join(src, "Discord.exe"), arcname="not-the-app.bin")
        packed = brotli.compress(buf.getvalue())
        build = {"channel": "stable", "platform": "win", "arch": "x64", "build": "2.0.101989",
                 "package_sha256": hashlib.sha256(packed).hexdigest(), "url": "x", "deltas": []}

        def poll(channels, platforms, arches):
            assert platforms == ("win",) and arches == ("x64",)
            return [build], [{"channel": "ptb", "platform": "win", "arch": "x64", "http": 404}]

        def download(b, folder):
            os.makedirs(folder, exist_ok=True)
            p = os.path.join(folder, "x.distro")
            write(p, packed)
            return p

        out, work = os.path.join(d, "out"), os.path.join(d, "work")
        done = mp.fetch(out, work, ("stable", "ptb"), "0.36.0", poll, download, fake_scan())
        assert (NAME, "verified-static") in done and any("skipped" in w for _, w in done)
        stock = os.path.join(work, "stock", "Discord", "phoenix-2.0.101989")
        assert sorted(os.listdir(stock)) == ["Discord.exe", "modules"]
        assert mp.fetch(out, work, ("stable",), "0.36.0", poll, download, fake_scan())[1] == (NAME, "has a map already")
        shutil.rmtree(work)
