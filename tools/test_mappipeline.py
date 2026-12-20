"""Tests for tools/mappipeline.py on small made-up files: python -m pytest tools/test_mappipeline.py"""
import base64
import hashlib
import io
import json
import os
import shutil
import struct
import sys
import tarfile
import tempfile

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mappipeline as mp  # noqa: E402
import ed25519  # noqa: E402
from test_patchmap import make_elf, make_pe, patched_folder, write, HEAD  # noqa: E402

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
        with pytest.raises(mp.NotScannable):
            mp.make_map(stock, "stable", "0.36.0", out, platform="osx", arch="x64", scan=fake_scan())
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
            return [build], [{"channel": "ptb", "platform": "win", "arch": "x64", "http": 404}]

        def download(b, folder):
            os.makedirs(folder, exist_ok=True)
            p = os.path.join(folder, "x.distro")
            write(p, packed)
            return p

        out, work = os.path.join(d, "out"), os.path.join(d, "work")
        import mapplatforms as mpl
        files = mpl.Win.FILES
        mpl.Win.FILES = files + ("clips.exe",)          # the fake build's clips file
        try:
            done = mp.fetch(out, work, ("stable", "ptb"), "0.36.0", poll, download, fake_scan())
        finally:
            mpl.Win.FILES = files
        assert (NAME, "verified-static") in done and any("skipped" in w for _, w in done)
        stock = os.path.join(work, "stock", "win-x64", "Discord", "phoenix-2.0.101989")
        assert sorted(os.listdir(stock)) == ["Discord.exe", "modules"]
        assert mp.fetch(out, work, ("stable",), "0.36.0", poll, download, fake_scan())[1] == (NAME, "has a map already")
        shutil.rmtree(work)


def test_adapter_registry():
    import mapplatforms as mpl
    assert set(mpl.PLATFORMS) == {"win", "linux", "osx", "android"}
    win = mpl.adapter("win", "x64")
    assert win.name == "win" and win.exe("x") == "Discord.exe"
    assert mpl.PLATFORMS["osx"].exe("x") == "Discord.app/Contents/MacOS/Discord"
    assert mpl.adapter("linux", "x64", need_scan=False).exe("x") == "bin/discord-phoenix"   # tools/test_maplinux.py
    for platform, arch, why in (("win", "arm64", "no ARM64 finders/runtime yet"),
                                ("osx", "arm64", "macOS scan"), ("osx", "x64", "arm64-only"),
                                ("linux", "arm64", "no arm64 finders or runtime"), ("beos", "x64", "no adapter")):
        with pytest.raises(mpl.NotScannable) as e:
            mpl.adapter(platform, arch)
        assert why in str(e.value), (platform, arch, str(e.value))
    with pytest.raises(mpl.NotScannable):
        mpl.Platform().scan("stock", "work")


def test_android_missing_library(tmp_path):
    import mapplatforms as mpl
    android = mpl.PLATFORMS["android"]
    path = tmp_path / "lib/arm64-v8a/libapp.so"
    path.parent.mkdir(parents=True)
    path.with_name("renamed.so").touch()
    for directory in (False, True):
        if directory:
            path.mkdir()
        with pytest.raises(FileNotFoundError, match=r"lib/arm64-v8a/libapp[.]so"):
            android.exe(tmp_path)


def test_android_sections(tmp_path):
    import mapplatforms as mpl
    android = mpl.PLATFORMS["android"]
    with pytest.raises(mpl.NotScannable, match="no arm64 finders yet"):
        mpl.adapter("android", "arm64")
    with pytest.raises(mpl.NotScannable, match="no arm64 finders yet"):
        android.scan("stock", "work")
    path = tmp_path / "lib/arm64-v8a/libapp.so"
    path.parent.mkdir(parents=True)
    data = bytearray(make_elf(HEAD))
    data[5:7] = b"\x01\x01"
    struct.pack_into("<HHI", data, 16, 3, 183, 1)
    struct.pack_into("<H", data, 52, 64)
    path.write_bytes(data)
    assert tmp_path / android.exe(tmp_path) == path
    assert android.read_sections(path) == [(0x401000, len(HEAD), 0x1000, len(HEAD))]
    for offset, value in [(0, 0), (4, 1), (5, 2), (16, 2), (18, 62), (54, 0), (64, 0)]:
        bad = data.copy()
        bad[offset] = value
        path.write_bytes(bad)
        with pytest.raises(ValueError):
            android.read_sections(path)
    for end in (12, 100, len(data) - 1):
        path.write_bytes(data[:end])
        with pytest.raises(ValueError):
            android.read_sections(path)


def test_fetch_skips_unscannable_and_survives_failures():
    """Every target the feed has is tried; the ones no adapter scans are skipped with the reason,
    and one that fails doesn't stop the others."""
    targets = [("stable", "win", "x64"), ("stable", "win", "arm64"), ("stable", "linux", "x64"),
               ("stable", "osx", "x64"), ("stable", "osx", "arm64"), ("ptb", "win", "x64")]
    builds = [{"channel": c, "platform": p, "arch": a, "build": "2.0.101989", "package_sha256": "0",
               "url": "x", "deltas": []} for c, p, a in targets]
    seen = {}

    def poll(channels, platforms, arches):
        seen["asked"] = (channels, platforms, arches)
        return builds, []

    downloads = []

    def download(b, folder):
        downloads.append((b["channel"], b["platform"], b["arch"]))
        if b["channel"] == "ptb":
            raise OSError("connection reset")
        return "unused"

    class Unpacked(Exception):
        pass

    with tempfile.TemporaryDirectory() as d:
        import mapplatforms as mpl
        orig, avail, lavail = mpl.Win.unpack, mpl.Win.available, mpl.Linux.available
        mpl.Win.unpack = lambda self, distro, dest: (_ for _ in ()).throw(Unpacked("stop here"))
        mpl.Win.available = lambda self: (True, "")
        mpl.Linux.available = lambda self: (False, "linux: needs cinder-scan (no cinder-scan here)")   # a host without it
        try:
            done = dict(mp.fetch(os.path.join(d, "out"), os.path.join(d, "work"), ("stable", "ptb"), "0.36.0",
                                 poll, download))
        finally:
            mpl.Win.unpack, mpl.Win.available, mpl.Linux.available = orig, avail, lavail
    assert seen["asked"][1:] == (("win", "linux", "osx"), ("x64", "arm64"))
    assert downloads == [("stable", "win", "x64"), ("ptb", "win", "x64")]     # only scannable targets
    assert done["stable-win-arm64-2.0.101989.json"].startswith("not scannable: win arm64")
    assert done["stable-linux-x64-2.0.101989.json"] == "not scannable: linux: needs cinder-scan (no cinder-scan here)"
    assert done["stable-osx-x64-2.0.101989.json"].startswith("not scannable: osx x64")
    assert done["stable-osx-arm64-2.0.101989.json"].startswith("not scannable: osx arm64")
    assert done["stable-win-x64-2.0.101989.json"] == "failed: Unpacked: stop here"
    assert done["ptb-win-x64-2.0.101989.json"] == "failed: OSError: connection reset"


def test_symbols_only_files_keep_the_stock_hash():
    def no_patch(folder):                # as a symbols-only platform: no edits, no patched files
        info = json.load(open(os.path.join(folder, "build.json")))
        write(os.path.join(folder, "build.json"), json.dumps({**info, "edits": []}).encode())
        os.remove(os.path.join(folder, "Discord.exe"))
    with tempfile.TemporaryDirectory() as d:
        stock, out = stock_folder(d), os.path.join(d, "out")
        _, m = mp.make_map(stock, "stable", "0.36.0", out, scan=fake_scan(no_patch))
        assert m["edits"] == [] and m["status"] == "verified-static"
        assert all(h["patched_sha256"] == h["stock_sha256"] for h in m["files"].values())


def test_win_unpack_in_python_only():
    """The win adapter unpacks a .distro with tarfile and brotli only: just the files the scan
    patches, no links, nothing outside the folder."""
    brotli = pytest.importorskip("brotli")
    import mapplatforms as mpl
    buf = io.BytesIO()

    def add(t, name, data=b"x", kind=tarfile.REGTYPE, link=""):
        info = tarfile.TarInfo(name)
        info.type, info.linkname, info.size = kind, link, (len(data) if kind == tarfile.REGTYPE else 0)
        t.addfile(info, io.BytesIO(data) if kind == tarfile.REGTYPE else None)

    with tarfile.open(fileobj=buf, mode="w") as t:
        add(t, "files/Discord.exe", b"exe")
        add(t, "./files/modules/discord_clips-0/discord_clips/discord_clips.exe", b"clips")
        add(t, "files/resources/app.pak", b"not needed")
        add(t, "files/discord_media_core.dll", kind=tarfile.SYMTYPE, link="/etc/passwd")
        add(t, "files/../discord_media_core.dll", b"escape")
        add(t, "other/Discord.exe", b"not the app")
    with tempfile.TemporaryDirectory() as d:
        distro = os.path.join(d, "x.distro")
        write(distro, brotli.compress(buf.getvalue()))
        dest = mpl.PLATFORMS["win"].unpack(distro, os.path.join(d, "stock", "phoenix-2.0.1"))
        got = sorted(os.path.relpath(os.path.join(r, f), dest).replace(os.sep, "/")
                     for r, _, fs in os.walk(dest) for f in fs)
        assert got == ["Discord.exe", "modules/discord_clips-0/discord_clips/discord_clips.exe"]
        assert open(os.path.join(dest, "Discord.exe"), "rb").read() == b"exe"
        assert sorted(os.listdir(d)) == ["stock", "x.distro"]           # no .tar or .partial left


def test_status_local_map(tmp_path, monkeypatch):
    import map_pubkey
    root = str(tmp_path)
    path, m = mp.make_map(stock_folder(root), "stable", "0.36.0", root, scan=fake_scan())
    target = m["discord"]
    assert mp.local_status(root, target) == "unsigned"
    password = "test only"
    pub = base64.b64encode(ed25519.public_key(hashlib.sha256(password.encode()).digest())).decode()
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", pub)
    signed = mp.sign_file(path, password, pub)
    assert mp.local_status(root, target) == "signed"
    write(path, json.dumps({**signed, "status": "changed"}).encode())
    assert mp.local_status(root, target) == "invalid-signature"
    write(path, json.dumps({**m, "discord": {**target, "channel": "ptb"}}).encode())
    assert mp.local_status(root, target) == "invalid-map"
    write(path, b"{")
    assert mp.local_status(root, target) == "invalid-map"


def test_status_partial_feeds(tmp_path, monkeypatch, capsys):
    def poll(channels, platforms, arches):
        assert channels == ("stable",)
        if platforms == ("win",):
            raise TimeoutError("offline")
        if platforms == ("linux",):
            return [], [{"http": 404}]
        return [{"build": "2.0.1" if arches == ("arm64",) else "../bad"}], []

    monkeypatch.setattr(mp.dm, "poll", poll)
    out = tmp_path / "missing"
    assert mp.main(["status", "--out", str(out), "--channels", "stable", "--json"]) == 0
    rows = json.loads(capsys.readouterr().out)
    assert len(rows) == 6
    assert {r.get("error") for r in rows} == {None, "offline", "HTTP 404", "invalid build number"}
    assert [r["map"] for r in rows if "map" in r] == ["missing"]
    assert not out.exists()
