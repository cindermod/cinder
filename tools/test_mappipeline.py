"""Tests for tools/mappipeline.py on small made-up files: python -m pytest tools/test_mappipeline.py"""
import base64
import gc
import hashlib
import io
import json
import os
import shutil
import struct
import sys
import tarfile
import tempfile
import weakref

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


def test_what_the_scan_leaves_is_gone_before_the_static_gate(monkeypatch, tmp_path):
    """pefile's PE objects are in a cycle and hold a copy of Discord's program: the gate, which needs a few copies
    itself, ran out of memory beside them."""
    class Program:
        def __init__(self):
            self.itself = self

    left, gate = [], mp.static_gate

    def scan(stock, work):
        p = Program()
        left.append(weakref.ref(p))
        return fake_scan()(stock, work)

    def static_gate(*a):
        assert left[0]() is None
        return gate(*a)
    monkeypatch.setattr(mp, "static_gate", static_gate)
    was = gc.isenabled()
    gc.disable()                # or it could be gone by chance
    try:
        _, m = mp.make_map(stock_folder(str(tmp_path)), "stable", "0.36.0", str(tmp_path / "out"), scan=scan)
    finally:
        if was:
            gc.enable()
    assert m["status"] == "verified-static"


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


def test_a_new_map_removes_what_the_last_one_did():
    """From map to map for the same Discord, in the same folder or another; --restore ends it."""
    with tempfile.TemporaryDirectory() as d:
        stock, out, other = stock_folder(d), os.path.join(d, "out"), os.path.join(d, "other")
        path, m = mp.make_map(stock, "stable", "0.36.0", out, scan=fake_scan())
        assert "removed" not in m and "gateway_peek" in m["symbols"]
        lost = {**m, "symbols": {}, "missing": sorted([*m["missing"], "gateway_peek"]), "removed": ["gateway_peek"]}
        write(path, json.dumps(lost).encode())
        write(os.path.join(out, "canary-win-x64-2.0.101989.json"), json.dumps(
            {**lost, "discord": {**m["discord"], "channel": "canary"}, "removed": ["row_message_id"], "made": m["made"] + 99}).encode())
        for _ in range(2):                              # the second one from the first
            _, m = mp.make_map(stock, "stable", "0.36.0", out, scan=fake_scan())
            assert m["removed"] == ["gateway_peek"] and "gateway_peek" in m["missing"] and not m["symbols"]
            assert m["fields"] and m["status"] == "verified-static"
        _, m = mp.make_map(stock, "stable", "0.36.0", other, scan=fake_scan(), before=[out, os.path.join(d, "none")])
        assert m["removed"] == ["gateway_peek"]
        _, m = mp.make_map(stock, "stable", "0.36.0", out, scan=fake_scan(), restore=["gateway_peek"])
        assert "removed" not in m and "gateway_peek" in m["symbols"] and "gateway_peek" not in m["missing"]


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
        encoded = base64.b64encode(bytes(range(32))).decode()   # never the real key
        pub = base64.b64encode(ed25519.public_key(bytes(range(32)))).decode()
        with pytest.raises(PermissionError):
            mp.sign_file(path, base64.b64encode(bytes(32)).decode(), pub)
        assert open(path, "rb").read() == before         # nothing written
        signed = mp.sign_file(path, encoded, pub, unchecked=True)
        assert mp.pm.check_signature(json.load(open(path)), pub) and signed["signature"]
        assert json.load(open(os.path.join(out, "index.json")))["maps"][0]["signed"] is True


def test_fetch_unpacks_and_builds():
    brotli = pytest.importorskip("brotli")
    with tempfile.TemporaryDirectory() as d:
        src = stock_folder(os.path.join(d, "src"))
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w", format=tarfile.GNU_FORMAT) as t:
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
        (run, _), = mp.ownfolder.runs(work, "run")
        stock = os.path.join(run, "stable-win-x64-2.0.101989", "stock", "Discord", "phoenix-2.0.101989")
        assert sorted(os.listdir(stock)) == ["Discord.exe", "modules"]
        assert os.path.getsize(os.path.join(stock, "Discord.exe")) == 0            # its space is given back
        assert mp.fetch(out, work, ("stable",), "0.36.0", poll, download, fake_scan())[1] == (NAME, "has a map already")
        shutil.rmtree(work)


def test_adapter_registry():
    for package in ("capstone", "pefile"):          # adapter("win", "x64") says no without them
        pytest.importorskip(package, reason=f"the Windows scan needs {package}; CI has it (patcher/requirements-test.txt)")
    import mapplatforms as mpl
    assert set(mpl.PLATFORMS) == {"win", "linux", "osx", "ios", "android"}
    win = mpl.adapter("win", "x64")
    assert win.name == "win" and win.exe("x") == "Discord.exe"
    assert mpl.PLATFORMS["osx"].exe("x") == "Discord.app/Contents/MacOS/Discord"
    assert mpl.adapter("linux", "x64", need_scan=False).exe("x") == "bin/discord-phoenix"   # tools/test_maplinux.py
    arm = mpl.adapter("win", "arm64", need_scan=False)
    assert arm is mpl.ARCH_PLATFORMS[("win", "arm64")] and arm.name == "win" and arm.exe("x") == "Discord.exe"
    for platform, arch, why in (("osx", "x64", "arm64-only"), ("ios", "x64", "no scan for this arch"),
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
        write(os.path.join(folder, "x.distro"), b"unused")
        return os.path.join(folder, "x.distro")

    class Unpacked(Exception):
        pass

    with tempfile.TemporaryDirectory() as d:
        import mapplatforms as mpl
        orig, avail, lavail = mpl.Win.unpack, mpl.Win.available, mpl.Linux.available
        oorig, oavail = mpl.Osx.unpack, mpl.Osx.available
        aorig, aavail = mpl.WinArm64.unpack, mpl.WinArm64.available
        mpl.Win.unpack = mpl.Osx.unpack = mpl.WinArm64.unpack = lambda self, distro, dest, keep=None: (_ for _ in ()).throw(Unpacked("stop here"))
        mpl.Win.available = mpl.Osx.available = mpl.WinArm64.available = lambda self: (True, "")
        mpl.Linux.available = lambda self: (False, "linux: needs cinder-scan (no cinder-scan here)")   # a host without it
        try:
            done = dict(mp.fetch(os.path.join(d, "out"), os.path.join(d, "work"), ("stable", "ptb"), "0.36.0",
                                 poll, download))
        finally:
            mpl.Win.unpack, mpl.Win.available, mpl.Linux.available = orig, avail, lavail
            mpl.Osx.unpack, mpl.Osx.available = oorig, oavail
            mpl.WinArm64.unpack, mpl.WinArm64.available = aorig, aavail
    assert seen["asked"][1:] == (("win", "linux", "osx"), ("x64", "arm64"))
    assert downloads == [("stable", "win", "x64"), ("stable", "win", "arm64"), ("stable", "osx", "arm64"),
                         ("ptb", "win", "x64")]                         # scannable only
    assert done["stable-win-arm64-2.0.101989.json"] == "failed: Unpacked: stop here"
    assert done["stable-linux-x64-2.0.101989.json"] == "not scannable: linux: needs cinder-scan (no cinder-scan here)"
    assert done["stable-osx-x64-2.0.101989.json"].startswith("not scannable: osx x64")
    assert done["stable-osx-arm64-2.0.101989.json"] == "failed: Unpacked: stop here"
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

    with tarfile.open(fileobj=buf, mode="w", format=tarfile.GNU_FORMAT) as t:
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
    encoded = base64.b64encode(bytes(range(32))).decode()
    pub = base64.b64encode(ed25519.public_key(bytes(range(32)))).decode()
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", pub)
    signed = mp.sign_file(path, encoded, pub, unchecked=True)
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


def make_macho(code):
    """A minimal thin arm64 Mach-O: the header, one LC_SEGMENT_64 __TEXT (vmaddr 0x100000000)
    covering the whole file, then `code` at 0x100."""
    raw = bytearray(0x100)
    struct.pack_into("<7I", raw, 0, 0xFEEDFACF, 0x0100000C, 0, 6, 1, 72, 0)
    size = 0x100 + len(code)
    struct.pack_into("<2I16s4Q4I", raw, 32, 0x19, 72, b"__TEXT", 0x100000000, size, 0, size, 5, 5, 0, 0)
    return bytes(raw) + code


class FakeImg:
    def __init__(self, path):
        self.data = open(path, "rb").read()

    def rva_to_off(self, rva):
        return rva


def test_macho_sections(tmp_path):
    import mapplatforms as mpl
    p = tmp_path / "bin"
    p.write_bytes(make_macho(HEAD))
    assert mpl.macho_sections(str(p)) == [(0, 0x110, 0, 0x110)]
    p.write_bytes(b"\x7fELF" + b"\0" * 60)
    with pytest.raises(ValueError, match="arm64 Mach-O"):
        mpl.macho_sections(str(p))


def test_the_log_says_where_the_two_mac_finders_disagree(monkeypatch, capsys):
    """Which one is taken doesn't change: mac_symbols' answer, as before."""
    import mac_symbols
    import mac_ui_symbols
    import mapplatforms as mpl
    first = {"same": 0x10, "other": 0x20, "refused": 0x30}
    monkeypatch.setattr(mac_symbols, "build_map_image", lambda img, version: (
        {"symbols": {n: {"rva": rva} for n, rva in first.items()}, "fields": {}}, ["gone: no unique match"]))

    def build(img, problems):
        problems += ["refused: expected 1, found 2", "gone: not here"]
        return {"same": 0x10, "other": 0x21, "own": 0x40}
    monkeypatch.setattr(mac_ui_symbols, "build", build)
    monkeypatch.setattr(mac_ui_symbols, "fields", lambda img: {})
    syms, _, problems, _ = mpl.PLATFORMS["osx"].find(None)
    assert syms == first | {"own": 0x40}
    assert problems == ["gone: no unique match", "refused: expected 1, found 2", "gone: not here"]
    assert capsys.readouterr().err.splitlines() == [
        "note: other: 0x20 is taken, its own Mac finder says 0x21",
        "note: refused: 0x30 is taken, its own Mac finder refuses: expected 1, found 2"]


@pytest.mark.parametrize("platform", ["ios", "osx"])
def test_macho_symbols_only_map(tmp_path, monkeypatch, platform):
    """ios and osx maps: the mac finders' symbols, no edits, the binary's patched hash its stock one,
    and the heads checked against the Mach-O's segments."""
    import mapplatforms as mpl
    plat = mpl.PLATFORMS[platform]
    stock = tmp_path / "phoenix-359.0"
    write(os.path.join(stock, *plat.EXE.split("/")), make_macho(b"\0" * 0x40 + HEAD))
    if platform == "ios":
        import plistlib
        write(os.path.join(stock, *plat.PLIST.split("/")), plistlib.dumps({"CFBundleVersion": "127764"}))
    monkeypatch.setattr(type(plat), "image", lambda self, path: FakeImg(path))
    import buildinfo
    ours = buildinfo.mac_finders_hash()

    def find(self, img):
        monkeypatch.setattr(buildinfo, "mac_finders_hash", lambda *a: "f" * 64)      # the files change during the scan
        return {"gateway_poll": 0x140}, {"rest_future_size": 8}, ["rest_request: not here"], ["gateway_poll", "rest_request"]
    monkeypatch.setattr(type(plat), "find", find)
    monkeypatch.setattr(type(plat), "REQUIRED_KEY", None)
    out = tmp_path / "out"
    path, m = mp.make_map(str(stock), "stable", "0.39.0", str(out), platform, "arm64", str(tmp_path / "work"),
                          scan=plat.scan)
    assert os.path.basename(path) == f"stable-{platform}-arm64-359.0.json"
    assert m["status"] == "verified-static" and m["edits"] == []
    assert m["symbols"] == {"gateway_poll": {"rva": "0x140", "head": HEAD.hex()}}
    assert m["fields"] == {"rest_future_size": 8} and m["missing"] == ["rest_request"]
    (h,) = m["files"].values()
    assert h["patched_sha256"] == h["stock_sha256"]
    assert m["discord"].get("app_build") == ("127764" if platform == "ios" else None)
    assert m["checks"]["scanner"].startswith("python mac finders")
    assert buildinfo.map_finders(m) == (ours if platform == "osx" else None)       # the ones from before the scan
    # a head that doesn't match fails the gate
    exe = os.path.join(stock, *plat.EXE.split("/"))
    b = bytearray(open(exe, "rb").read())
    b[0x140] ^= 1
    write(exe, bytes(b))
    ok, why = mp.static_gate(m, str(stock), plat)
    assert not ok and "gateway_poll" in why


@pytest.mark.parametrize("channel, app", [("stable", "Discord"), ("ptb", "Discord PTB"), ("canary", "Discord Canary")])
def test_osx_map_of_each_channel(tmp_path, monkeypatch, channel, app):
    """PTB and canary name the app and its executable after the channel."""
    import mapplatforms as mpl
    plat = mpl.PLATFORMS["osx"]
    exe = f"{app}.app/Contents/MacOS/{app}"
    assert plat.wants(exe) and plat.wants(f"{app}.app/Contents/Info.plist")
    assert not plat.wants(f"{app}.app/Contents/MacOS/Other")
    assert not plat.wants(f"{app}.app/Contents/Frameworks/{app} Helper.app/Contents/MacOS/{app} Helper")
    stock = tmp_path / "phoenix-2.0.1"
    write(os.path.join(stock, *exe.split("/")), make_macho(b"\0" * 0x40 + HEAD))
    monkeypatch.setattr(type(plat), "image", lambda self, path: FakeImg(path))
    monkeypatch.setattr(type(plat), "find", lambda self, img: ({"gateway_poll": 0x140}, {}, [], ["gateway_poll"]))
    monkeypatch.setattr(type(plat), "REQUIRED_KEY", None)
    def make(ch, out):
        return mp.make_map(str(stock), ch, "0.39.0", str(tmp_path / out), "osx", "arm64", str(tmp_path / "work"),
                           scan=plat.scan)
    path, m = make(channel, "out")
    assert m["status"] == "verified-static" and list(m["files"]) == [exe]
    assert m["discord"]["channel"] == channel
    assert os.path.basename(path) == f"{channel}-osx-arm64-2.0.1.json"
    for other in {"stable", "ptb", "canary"} - {channel}:      # a mislabelled build never gets a map
        with pytest.raises(ValueError, match=f"{channel} app, not {other}"):
            make(other, f"out-{other}")
        assert not (tmp_path / f"out-{other}").exists()
    second = "Discord PTB" if app == "Discord" else "Discord"
    write(os.path.join(stock, f"{second}.app", "Contents", "MacOS", second), b"x")
    with pytest.raises(ValueError, match="more than one"):
        plat.exe(str(stock))


def test_ios_unpack_zip(tmp_path):
    import zipfile
    import mapplatforms as mpl
    ios = mpl.PLATFORMS["ios"]
    ipa = tmp_path / "x.ipa"
    with zipfile.ZipFile(ipa, "w") as z:
        z.writestr(ios.EXE, b"macho")
        z.writestr(ios.PLIST, b"plist")
        z.writestr("Payload/Discord.app/Discord", b"not needed")
        z.writestr("Payload/../" + ios.EXE, b"escape")
        link = zipfile.ZipInfo("Payload/Discord.app/Info.plist2")
        link.external_attr = 0o120777 << 16
        z.writestr(link, "/etc/passwd")
    dest = ios.unpack(str(ipa), str(tmp_path / "phoenix-359.0"))
    got = sorted(os.path.relpath(os.path.join(r, f), dest).replace(os.sep, "/") for r, _, fs in os.walk(dest) for f in fs)
    assert got == sorted([ios.EXE, ios.PLIST])
    assert open(os.path.join(dest, *ios.EXE.split("/")), "rb").read() == b"macho"


def test_android_map_from_the_arm64_finders(tmp_path):
    """The real scan (mac finders through elf_arm64) on a made-up libapp.so: a symbols-only map
    with libapp.so's stock hash, and an APK unpack that keeps only libapp.so."""
    pytest.importorskip("numpy")
    pytest.importorskip("capstone")
    import zipfile
    import mapplatforms as mpl
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "patcher", "tests"))
    from test_elf_arm64 import make_lib
    android = mpl.PLATFORMS["android"]
    apk = tmp_path / "config.arm64_v8a.apk"
    with zipfile.ZipFile(apk, "w") as z:
        z.writestr("lib/arm64-v8a/libapp.so", make_lib())
        z.writestr("lib/arm64-v8a/libother.so", b"other")
    stock = android.unpack(str(apk), str(tmp_path / "phoenix-359020"))
    assert os.listdir(os.path.join(stock, "lib", "arm64-v8a")) == ["libapp.so"]
    path, m = mp.make_map(stock, "stable", "0.39.0", str(tmp_path / "out"), "android", "arm64", str(tmp_path / "work"))
    assert os.path.basename(path) == "stable-android-arm64-359020.json"
    assert m["status"] == "verified-static" and m["edits"] == []
    (h,) = m["files"].values()
    assert h["patched_sha256"] == h["stock_sha256"]
    assert "gateway_poll" in m["missing"]


def test_win_arm64_map_from_the_arm64_finders(tmp_path):
    """win arm64: the real scan (mac finders through pe_arm64) on a made-up ARM64 Discord.exe gives a
    map with the ARM64 edits (crash-reports-off, the .vpload entry loader), checked by the arm64
    adapter's gate (picked from the map's arch); an x64 exe is refused by its section reader, and
    a build without the crash gate fails."""
    pytest.importorskip("numpy")
    pytest.importorskip("capstone")
    import mapplatforms as mpl
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "patcher", "tests"))
    from test_winarm64_patch import make_pe
    arm = mpl.adapter("win", "arm64", need_scan=False)
    stock = tmp_path / "phoenix-2.0.101989"
    write(os.path.join(stock, "Discord.exe"), make_pe())
    assert arm.wants("Discord.exe") and arm.wants("DiscordCanary.exe") and not arm.wants("discord_media_core.dll")
    path, m = mp.make_map(str(stock), "stable", "0.39.0", str(tmp_path / "out"), "win", "arm64", str(tmp_path / "work"))
    assert os.path.basename(path) == "stable-win-arm64-2.0.101989.json"
    assert m["status"] == "verified-static" and list(m["files"]) == ["Discord.exe"]
    patches = [(e["patch"], e.get("kind")) for e in m["edits"]]
    assert patches[0] == ("crash-reports-off", None) and ("entry-loader", "strip_cert") in patches
    assert patches[-1] == ("entry-loader", "append_section")
    gate = next(e for e in m["edits"] if e["patch"] == "crash-reports-off")
    assert gate["rva"] == "0x1044" and gate["offset"] == "0x1044"
    assert not any(n.startswith("crash_reports_gate_branch") for n in list(m["symbols"]) + m["missing"])
    (h,) = m["files"].values()
    assert h["patched_sha256"] != h["stock_sha256"]
    assert "gateway_poll" in m["missing"] and m["checks"]["scanner"].startswith("python mac finders")
    with open(os.path.join(tmp_path, "work", "phoenix-2.0.101989", "vp-symbols.json"), encoding="utf-8") as f:
        assert json.load(f)["version"].startswith("win-arm64-")
    ok, why = mp.static_gate(m, str(stock))                             # the default adapter: arm64's
    assert ok, why
    x64 = bytearray(make_pe())
    struct.pack_into("<H", x64, 0x44, 0x8664)
    write(os.path.join(stock, "Discord.exe"), bytes(x64))
    with pytest.raises(ValueError, match="ARM64 PE"):
        arm.read_sections(os.path.join(stock, "Discord.exe"))
    from test_pe_arm64 import make_pe as make_pe_without_gate
    bare = tmp_path / "phoenix-2.0.101990"
    write(os.path.join(bare, "Discord.exe"), make_pe_without_gate())
    with pytest.raises(RuntimeError, match="crash gate not found"):
        arm.scan(str(bare), str(tmp_path / "work2"))
    canary = tmp_path / "phoenix-2.0.102033"
    write(os.path.join(canary, "DiscordCanary.exe"), make_pe())
    assert arm.exe(str(canary)) == "DiscordCanary.exe"


def test_win_unpack_keeps_the_ptb_and_canary_exe():
    """PTB and canary builds name the app exe after the channel: fetch must unpack it (and the
    packaging file that names it), or update.build finds no install to scan."""
    brotli = pytest.importorskip("brotli")
    import mapplatforms as mpl
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w", format=tarfile.GNU_FORMAT) as t:
        for name, data in (("files/DiscordCanary.exe", b"exe"), ("files/discord-packaging.json",
                           b'{"runtime_executable": "DiscordCanary.exe"}'), ("files/DiscordHookHelper.exe", b"no")):
            info = tarfile.TarInfo(name)
            info.size = len(data)
            t.addfile(info, io.BytesIO(data))
    with tempfile.TemporaryDirectory() as d:
        distro = os.path.join(d, "x.distro")
        write(distro, brotli.compress(buf.getvalue()))
        win = mpl.PLATFORMS["win"]
        dest = win.unpack(distro, os.path.join(d, "stock", "DiscordCanary", "phoenix-2.0.102033"))
        assert sorted(os.listdir(dest)) == ["DiscordCanary.exe", "discord-packaging.json"]
        assert win.exe(dest) == "DiscordCanary.exe"
        import buildinfo
        assert buildinfo.installed_versions(os.path.dirname(dest)) == [((2, 0, 102033), "phoenix-2.0.102033")]


def test_fetch_times_each_phase_and_reuses_kept_downloads():
    brotli = pytest.importorskip("brotli")
    with tempfile.TemporaryDirectory() as d:
        src = stock_folder(os.path.join(d, "src"))
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w", format=tarfile.GNU_FORMAT) as t:
            t.add(os.path.join(src, "Discord.exe"), arcname="files/Discord.exe")
        packed = brotli.compress(buf.getvalue())
        build = {"channel": "stable", "platform": "win", "arch": "x64", "build": "2.0.101989",
                 "package_sha256": hashlib.sha256(packed).hexdigest(), "url": "x", "deltas": []}
        fetched = []

        def download(b, folder):
            fetched.append(b["build"])
            os.makedirs(folder, exist_ok=True)
            p = os.path.join(folder, "stable-win-x64-2.0.101989.distro")
            write(p, packed)
            return p

        def scan(stock, work):
            folder = os.path.join(work, os.path.basename(stock))
            patched_folder(folder)
            write(os.path.join(folder, "modules", "clips", "clips.exe"), b"dll bytes")
            return folder

        work, lines = os.path.join(d, "work"), io.StringIO()
        for run in (1, 2):
            out = os.path.join(d, f"out{run}")
            t = mp.Timer(lines)
            mp.fetch(out, work, ("stable",), "0.36.0", lambda *a: ([build], []), download, scan,
                     timer=t)
            phases = [p for _, p, _, _ in t.rows]
            assert phases == ["poll", "download", "unpack", "scan", "map + static gate", "total"]
            notes = {p: n for _, p, _, n in t.rows}
            assert notes["download"].endswith("MB" if run == 1 else "MB, cached")
            assert "symbols" in notes["map + static gate"]
        assert fetched == ["2.0.101989"]                  # the second run reused the kept .distro
        text = lines.getvalue()
        assert "time: stable-win-x64-2.0.101989 scan " in text and "time: feed poll " in text
        assert mp.peak_ram_mb() is None or mp.peak_ram_mb() > 0


def test_fetch_leaves_everything_in_its_work_folder(tmp_path):
    """A failed unpack, a download with our old name, folders of the old layout, another run at work."""
    brotli = pytest.importorskip("brotli")
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w", format=tarfile.GNU_FORMAT) as t:
        t.add(os.path.join(stock_folder(str(tmp_path / "src")), "Discord.exe"), arcname="files/Discord.exe")
    good = brotli.compress(buf.getvalue())
    work, out = tmp_path / "work", str(tmp_path / "out")
    theirs = [work / "downloads" / "stable-win-x64-2.0.101989.distro.part", work / "notes" / "sample.txt", work / "notes" / "made.jsonl",
              work / "stock" / "win-x64" / "Discord" / "phoenix-2.0.101989" / "Discord.exe"]
    for p in theirs:
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("somebody's")

    def fetch(packed):
        build = {"channel": "stable", "platform": "win", "arch": "x64", "build": "2.0.101989",
                 "package_sha256": hashlib.sha256(packed).hexdigest(), "url": "x", "deltas": []}

        def download(b, folder):
            path = os.path.join(folder, "stable-win-x64-2.0.101989.distro")
            write(path, packed)
            return path
        return mp.fetch(out, str(work), ("stable",), "0.36.0", lambda *a: ([build], []), download, fake_scan(), timer=mp.Timer(io.StringIO()))[0][1]
    assert fetch(good[:len(good) // 2]).startswith("failed")
    with mp.ownfolder.Lock(str(work / "work.lock")), pytest.raises(mp.ownfolder.Locked):
        fetch(good)
    assert fetch(good) == "experimental"                                  # the made-up scan patches a file that isn't in the package
    assert len(mp.ownfolder.runs(str(work), "run")) == len(mp.ownfolder.runs(str(work), "package")) == 2
    assert all(p.read_text() == "somebody's" for p in theirs)
