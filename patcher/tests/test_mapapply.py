"""patcher/mapapply.py: installing a signed patch map instead of scanning (docs/patch-maps.md), and
the installer's build step (update.build) taking a map. Made-up files and a made-up key; no
network, no real Discord."""
import base64
import contextlib
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import buildinfo  # noqa: E402
import cinder_symbols  # noqa: E402
import ed25519  # noqa: E402
import mapapply  # noqa: E402
import map_pubkey  # noqa: E402

SEED = hashlib.sha256(b"made-up test key, not Cinder's").digest()
PUB = base64.b64encode(ed25519.public_key(SEED)).decode()
STOCK = bytes(range(256)) * 4 + b"CERT" * 16          # a "certificate" in the last 64 bytes
DLL = b"media core" * 50
BUILD = "2.0.101989"
EXPECT = {"build": BUILD, "platform": "win", "arch": "x64", "channel": "stable"}


# Not in this build, says the made-up map: every other symbol the finders know (so it isn't stale).
MISSING = [n for n in cinder_symbols.declared("w") if n != "gateway_peek"]


def sha(b):
    return hashlib.sha256(b).hexdigest()


def sign(m, seed=SEED):
    m = {k: v for k, v in m.items() if k != "signature"}
    sig = ed25519.sign(seed, mapapply.signing_bytes(m))
    return {**m, "signature": "ed25519:" + base64.b64encode(sig).decode()}


def edits():
    cert = len(STOCK) - 64
    return [
        {"file": "Discord.exe", "patch": "entry-loader", "kind": "strip_cert", "offset": hex(cert), "size": 64,
         "file_size": len(STOCK), "blob_sha256": sha(STOCK[cert:])},
        {"file": "Discord.exe", "patch": "crash-reports-off", "rva": "0x1010", "offset": "0x10", "old": "101112",
         "new": "b001c3"},
        {"file": "Discord.exe", "patch": "entry-loader", "kind": "append_section", "name": ".vpload",
         "rva": "0x9000", "offset": hex(cert + 0x40), "raw_size": 0x20, "characteristics": "0x60000060",
         "body": "4883ec28c3"},
    ]


def make_map(**over):
    patched = mapapply.apply_file(STOCK, edits())
    m = {
        "format": 1, "status": "supported", "discord": dict(EXPECT), "cinder_min": "0.36.0",
        "files": {"Discord.exe": {"stock_sha256": sha(STOCK), "patched_sha256": sha(patched)},
                  "modules/clips/discord_clips.exe": {"stock_sha256": sha(DLL), "patched_sha256": sha(DLL)}},
        "edits": edits(),
        "symbols": {"gateway_peek": {"rva": "0x1040", "head": "41574156"}},
        "fields": {"row_message_id": 2040},
        "missing": MISSING,
        "checks": {"scans": "65/65"},
        "signature": None,
    }
    m.update(over)
    return sign(m), patched


def install(d):
    os.makedirs(os.path.join(d, "modules", "clips"), exist_ok=True)
    with open(os.path.join(d, "Discord.exe"), "wb") as f:
        f.write(STOCK)
    with open(os.path.join(d, "modules", "clips", "discord_clips.exe"), "wb") as f:
        f.write(DLL)


def read(path):
    with open(path, "rb") as f:
        return f.read()


def test_ed25519_rfc8032_vector():
    seed = bytes.fromhex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")
    pub = ed25519.public_key(seed)
    sig = ed25519.sign(seed, b"")
    assert pub.hex() == "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"
    assert sig.hex() == ("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46"
                         "bd25bf5f0595bbe24655141438e7a100b")
    assert ed25519.verify(pub, b"", sig)
    assert not ed25519.verify(pub, b"x", sig)
    assert not ed25519.verify(pub, b"", sig[:63] + bytes([sig[63] ^ 1]))
    assert not ed25519.verify(pub[:31], b"", sig)


def test_pure_and_nacl_agree():
    m, _ = make_map()
    assert mapapply.check_signature(m, PUB, backend="pure")
    assert not mapapply.check_signature({**m, "status": "experimental"}, PUB, backend="pure")
    assert not mapapply.check_signature(m, map_pubkey.PUBLIC_KEY, backend="pure")   # not signed with Cinder's key
    nacl_signing = pytest.importorskip("nacl.signing")
    sig = nacl_signing.SigningKey(SEED).sign(mapapply.signing_bytes(m)).signature
    assert "ed25519:" + base64.b64encode(sig).decode() == m["signature"]
    assert mapapply.check_signature(m, PUB, backend="nacl")


def test_check_plain():
    mapapply.check_plain({"a": [1, "x", None, {"b": 2}]})
    for bad in ({"a": 1.5}, {"a": True}, {"a": "\u00e9"}, {"\u00e9": 1}, {1: 2}):
        with pytest.raises(ValueError):
            mapapply.check_plain(bad)


def test_apply_map_in_place(tmp_path):
    d = str(tmp_path)
    install(d)
    m, patched = make_map()
    done = mapapply.apply_map(m, d, pubkey=PUB, expect=EXPECT, version="phoenix-" + BUILD)
    assert done == {"Discord.exe": "patched", "modules/clips/discord_clips.exe": "unchanged"}
    assert read(os.path.join(d, "Discord.exe")) == patched
    vp = json.loads(read(os.path.join(d, "vp-symbols.json")))
    assert vp == {"version": "phoenix-" + BUILD, "symbols": {"gateway_peek": {"rva": 0x1040, "head": "41574156"}},
                  "fields": {"row_message_id": 2040}}
    assert not [n for n in os.listdir(d) if n.endswith(".map-tmp")]
    # again: already patched, nothing written
    before = os.stat(os.path.join(d, "Discord.exe")).st_mtime_ns
    done = mapapply.apply_map(m, d, pubkey=PUB, expect=EXPECT)
    assert done["Discord.exe"] == "already patched"
    assert os.stat(os.path.join(d, "Discord.exe")).st_mtime_ns == before
    assert read(os.path.join(d, "Discord.exe")) == patched


def test_apply_map_to_another_folder(tmp_path):
    src, out = str(tmp_path / "src"), str(tmp_path / "out")
    install(src)
    m, patched = make_map()
    mapapply.apply_map(m, src, pubkey=PUB, expect=EXPECT, out_dir=out)
    assert read(os.path.join(out, "Discord.exe")) == patched
    assert read(os.path.join(out, "modules", "clips", "discord_clips.exe")) == DLL
    assert read(os.path.join(src, "Discord.exe")) == STOCK


@pytest.mark.parametrize("case", ["bad signature", "unsigned", "wrong build", "wrong channel", "wrong stock",
                                  "patched mismatch", "missing file", "old bytes"])
def test_refused_changes_nothing(tmp_path, case):
    d = str(tmp_path)
    install(d)
    m, _ = make_map()
    expect = dict(EXPECT)
    if case == "bad signature":
        m = {**m, "fields": {"row_message_id": 1}}                 # changed after signing
    elif case == "unsigned":
        m = {**m, "signature": None}
    elif case == "wrong build":
        expect["build"] = "2.0.101652"
    elif case == "wrong channel":
        expect["channel"] = "canary"
    elif case == "wrong stock":
        with open(os.path.join(d, "Discord.exe"), "wb") as f:
            f.write(STOCK[:-1] + b"X")
    elif case == "patched mismatch":
        files = json.loads(json.dumps(m["files"]))
        files["Discord.exe"]["patched_sha256"] = "0" * 64
        m, _ = make_map(files=files)
    elif case == "missing file":
        os.remove(os.path.join(d, "modules", "clips", "discord_clips.exe"))
    elif case == "old bytes":
        e = edits()
        e[1]["old"] = "ffffff"
        m, _ = make_map(edits=e)
    before = {n: read(os.path.join(d, n)) for n in ("Discord.exe",)}
    with pytest.raises(mapapply.MapError):
        mapapply.apply_map(m, d, pubkey=PUB, expect=expect, version="phoenix-" + BUILD)
    assert {n: read(os.path.join(d, n)) for n in before} == before
    assert not os.path.exists(os.path.join(d, "vp-symbols.json"))


def test_real_key_refuses_test_maps(tmp_path):
    d = str(tmp_path)
    install(d)
    m, _ = make_map()
    with pytest.raises(mapapply.MapError, match="it isn.t signed with the key this Cinder trusts"):
        mapapply.apply_map(m, d, expect=EXPECT)              # default: map_pubkey.PUBLIC_KEY


def test_find_map(tmp_path):
    maps = tmp_path / "maps"
    maps.mkdir()
    m, _ = make_map()
    bad, _ = make_map()
    bad["status"] = "experimental"                            # breaks the signature
    (maps / mapapply.map_name(EXPECT)).write_text(json.dumps(m))
    (tmp_path / "bad.json").write_text(json.dumps(bad))
    found, where, why = mapapply.find_map(EXPECT, [str(maps)], pubkey=PUB, env={})
    assert found == m and where.endswith("stable-win-x64-2.0.101989.json") and why == []
    # $CINDER_MAP_URL first: a refused map there falls through to the folders, with the reason
    found, where, why = mapapply.find_map(EXPECT, [str(maps)], pubkey=PUB, env={"CINDER_MAP_URL": str(tmp_path / "bad.json")})
    assert found == m and len(why) == 1 and "signed with the key" in why[0]
    found, _, why = mapapply.find_map({**EXPECT, "build": "2.0.1"}, [str(maps)], pubkey=PUB, env={})
    assert found is None and why == []
    # unknown build and channel (Linux): every map in the folder, and accept() decides
    found, _, _ = mapapply.find_map({"build": None, "platform": "win", "arch": "x64", "channel": None}, [str(maps)],
                                    pubkey=PUB, env={})
    assert found == m

    def refuse(_):
        raise mapapply.MapError("not this binary")
    found, _, why = mapapply.find_map(EXPECT, [str(maps)], pubkey=PUB, env={}, accept=refuse)
    assert found is None and "not this binary" in why[0]


def test_installer_build_step_uses_the_map(tmp_path, monkeypatch, capsys):
    """update.build, as Cinder.exe --build-only runs it, builds from a map instead of scanning, and
    the launcher takes the result as a current build."""
    pytest.importorskip("pefile")
    import buildinfo
    import update
    source = tmp_path / "Discord"
    src = source / f"phoenix-{BUILD}"
    install(str(src))
    out = tmp_path / "builds"
    (out / "maps").mkdir(parents=True)
    m, patched = make_map()
    (out / "maps" / mapapply.map_name(EXPECT)).write_text(json.dumps(m))
    runtime = tmp_path / "cindercore.dll"
    runtime.write_bytes(b"runtime")
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    monkeypatch.delenv("CINDER_MAP_URL", raising=False)
    monkeypatch.setattr(update, "map_dirs", lambda o: [os.path.join(o, "maps")])
    rc = update.build(source=str(source), out=str(out), version=BUILD, force=True, runtime=str(runtime))
    assert rc == 0, capsys.readouterr().out
    dst = out / f"phoenix-{BUILD}"
    assert read(dst / "Discord.exe") == patched
    assert read(dst / "cindercore.dll") == b"runtime"
    info = json.loads((dst / "build.json").read_text())
    assert info["status"] == "ok" and info["patch_map"]["status"] == "supported"
    assert info["patch_map"]["files"]["Discord.exe"] == "patched"
    assert info["sources"]["Discord.exe"] == sha(STOCK)
    assert info["warnings"] == [{"patch": f"symbol:{n}", "error": "not in the patch map"} for n in MISSING]
    assert info["patch_map"]["not_looked_for"] == [] and info["patch_map"]["made"] == 0
    assert json.loads((dst / "vp-symbols.json").read_text())["symbols"]["gateway_peek"]["rva"] == 0x1040
    assert "using the signed patch map" in capsys.readouterr().out
    launcher = os.path.join(os.path.dirname(os.path.dirname(HERE)), "launcher")
    sys.path.insert(0, launcher)
    try:
        import cinder
    except Exception as e:   # the launcher's GUI parts may not import everywhere
        pytest.skip(f"launcher not importable here: {e}")
    assert cinder.check_build(str(dst), str(src), runtime=str(runtime), app_access=False,
                              patcher_hash=buildinfo.patcher_hash()) is None


def test_a_mapped_exe_gives_the_same_references():
    pytest.importorskip("pefile")
    pytest.importorskip("numpy")
    import struct
    import phxpatch

    class T:   # .text alone, without a PE around it
        VirtualAddress, PointerToRawData, SizeOfRawData = 0x1000, 0x200, 0x400
    code = bytearray(b"\xcc" * 0x400)
    want = {0x9000: [], 0x9010: []}
    # at the start, before and across the end of a piece, at the end; and one to elsewhere
    for at, op, tgt in ((0, b"\x48\x8d\x05", 0x9000), (0xf9, b"\x4c\x8b\x0d", 0x9000), (0x1fd, b"\x48\x8d\x15", 0x9010),
                        (0x300, b"\x48\x8b\x05", 0x9000), (0x320, b"\x48\x8d\x05", 0x9020), (0x3f8, b"\x48\x8d\x05", 0x9010)):
        code[at:at + 7] = op + struct.pack("<i", tgt - (0x1000 + at + 7))
        if tgt in want:
            want[tgt].append(0x1000 + at)
    img = object.__new__(phxpatch.MappedImage)
    img.data, img.secs, img._found_refs = bytes(0x200) + bytes(code), {".text": T}, {}
    img.find_refs(want, piece=0x100)
    assert {r: img.refs(r) for r in want} == want and img.refs(0x9030) == []

    class R:   # a name right at the start of .rdata, one inside, and one after its end
        VirtualAddress, PointerToRawData, SizeOfRawData = 0x5000, 0x10, 0x20
    img.data, img.secs = b"x" * 12 + b"name" + b"name" + b"\0" * 8 + b"name" + b"\0" * 16 + b"name", {".rdata": R}
    assert img.strings("name") == phxpatch.Image.strings(img, "name") == [0x5000, 0x500c]


@pytest.fixture
def access_build(tmp_path, monkeypatch):
    """(go, dst, patched): go(app_access, ported=...) builds from a map with the "No Access" switch so;
    a scan raises Scanned. The patch itself is made up: 3 bytes at 0x20 (rva 0x1020)."""
    pytest.importorskip("pefile")
    import buildinfo
    import update
    source = tmp_path / "Discord"
    src = source / f"phoenix-{BUILD}"
    install(str(src))
    out = tmp_path / "builds"
    (out / "maps").mkdir(parents=True)
    m, patched = make_map()
    the_map = out / "maps" / mapapply.map_name(EXPECT)
    the_map.write_text(json.dumps(m))
    runtime = tmp_path / "cindercore.dll"
    runtime.write_bytes(b"runtime")
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    monkeypatch.delenv("CINDER_MAP_URL", raising=False)
    monkeypatch.setattr(update, "map_dirs", lambda o: [os.path.join(o, "maps")])
    monkeypatch.setattr(mapapply, "hosted_maps", lambda *a, **k: [])
    monkeypatch.syspath_prepend(os.path.join(os.path.dirname(os.path.dirname(HERE)), "launcher"))
    import cinder

    class Img:
        def __init__(self, path):
            assert path == os.path.join(str(src), "Discord.exe")   # Discord's own file, not the patched one

        rva_to_off = staticmethod(lambda rva: rva - 0x1000)
        close = staticmethod(lambda: None)
    monkeypatch.setattr(update.phxpatch, "MappedImage", Img)

    class Scanned(Exception):
        pass

    def scan(path):
        raise Scanned
    monkeypatch.setattr(update.phxpatch, "Image", scan)

    def go(app_access, ported=True, old=STOCK[0x20:0x23], error=None):
        def patch(img):
            if error:
                raise error
            if not ported:
                raise update.phxpatch.PatchError("read inline on this build; not ported")
            return [(0x1020, old, b"\xb0\x01\xc3", "made up")]
        monkeypatch.setattr(update.phxpatch, "patch_app_access", patch)
        return update.build(source=str(source), out=str(out), version=BUILD, force=True, runtime=str(runtime),
                            app_access=app_access)
    go.Scanned, go.map = Scanned, the_map
    go.check = lambda setting: cinder.check_build(str(out / f"phoenix-{BUILD}"), str(src), runtime=str(runtime),
                                                  app_access=setting, patcher_hash=buildinfo.patcher_hash())
    return go, out / f"phoenix-{BUILD}", patched


@pytest.mark.parametrize("setting", ["auto", True])
def test_a_map_and_the_access_switch(access_build, setting):
    go, dst, patched = access_build
    assert go(setting) == 0
    info = json.loads((dst / "build.json").read_text())
    assert read(dst / "Discord.exe") == patched[:0x20] + b"\xb0\x01\xc3" + patched[0x23:]
    assert info["app_access"] == setting and info["gate_open"] is True and info["patch_map"]["files"]["Discord.exe"] == "patched"
    assert info["edits"] == edits() + [
        {"file": "Discord.exe", "patch": "app-access", "rva": "0x1020", "offset": "0x20", "old": STOCK[0x20:0x23].hex(),
         "new": "b001c3", "why": "made up"}]
    assert go.check(setting) is None
    # turned off later: the launcher wants a new build, and that one is the map's alone
    assert "must be removed" in go.check(False)
    assert go(False) == 0
    info = json.loads((dst / "build.json").read_text())
    assert read(dst / "Discord.exe") == patched
    assert info["app_access"] is False and info["gate_open"] is False and info["edits"] == edits()
    assert go.check(False) is None and "requested" in go.check(setting)


@pytest.mark.parametrize("setting", ["auto", True, False])
def test_allowed_by_a_map_means_never_a_scan(access_build, monkeypatch, setting):
    """What the default install ("auto") and the others do with a map, and what happens once none applies any more."""
    import cinder
    import update
    go, dst, patched = access_build
    monkeypatch.setattr(cinder, "DETAIL_PATH", None)
    source, runtime = str(dst.parent.parent / "Discord"), str(dst.parent.parent / "cindercore.dll")
    build = lambda **k: cinder.run_patcher(source, str(dst.parent), dst.name, runtime, setting, **k)   # noqa: E731
    go(setting)                                                        # (and the made-up access patch is in place)
    assert build(maps_only=True) == (True, "")
    assert json.loads((dst / "build.json").read_text())["patch_map"]
    whole, before = go.map.read_text(), read(dst / "build.json")
    broken = json.loads(whole)
    broken["fields"] = {"row_message_id": 1}                           # not what was signed
    for left in (json.dumps(broken), None):
        go.map.write_text(left) if left else go.map.unlink()
        assert build(maps_only=True) == (False, cinder.NO_MAP) and read(dst / "build.json") == before
        ok, why = build()                                              # any other permission: a scan
        assert not ok and why.startswith("Scanned")
    go.map.write_text(whole)
    exe = os.path.join(source, dst.name, "Discord.exe")
    with open(exe, "ab") as f:
        f.write(b"x")                                                  # Discord changed after the check
    assert build(maps_only=True) == (False, cinder.NO_MAP) and read(dst / "build.json") == before
    monkeypatch.setattr(update, "try_map", lambda *a: 1 / 0)
    assert not build(maps_only=True)[0]


def test_a_map_and_the_access_switch_where_the_patch_is_not_ported(access_build, capsys):
    go, dst, patched = access_build
    assert go("auto", ported=False) == 0
    info = json.loads((dst / "build.json").read_text())
    assert read(dst / "Discord.exe") == patched
    assert info["app_access"] == "auto" and info["gate_open"] is False and info["edits"] == edits()
    assert go.check("auto") is None and "stays as it is" in capsys.readouterr().out
    # asked for by name it has to work; the good build stays
    assert go(True, ported=False) == 1
    failed = json.loads((dst / "build.failed.json").read_text())
    assert failed["status"] == "failed" and failed["app_access"] is True and "not ported" in failed["errors"][0]["error"]
    assert go.check("auto") is None


def test_the_access_switch_scans_when_no_map_fits(access_build, capsys):
    go, dst, _ = access_build
    with pytest.raises(go.Scanned):          # the bytes aren't the expected ones: nothing half done stays
        go("auto", old=b"\0\0\0")
    assert not dst.exists() and not os.path.exists(str(dst) + ".partial")
    assert "expected bytes" in capsys.readouterr().out
    m, _ = make_map()
    m["fields"] = {"row_message_id": 1}      # changed after signing
    go.map.write_text(json.dumps(m))
    with pytest.raises(go.Scanned):
        go("auto")
    assert "refused" in capsys.readouterr().out


def test_any_other_error_while_looking_leaves_the_access_page_alone(access_build, capsys):
    go, dst, patched = access_build
    assert go("auto", error=IndexError("made up")) == 0
    assert "IndexError: made up" in capsys.readouterr().out
    info = json.loads((dst / "build.json").read_text())
    assert read(dst / "Discord.exe") == patched and info["gate_open"] is False and info["edits"] == edits()
    assert go(True, error=IndexError("made up")) == 1      # asked for by name it has to work
    assert "IndexError: made up" in json.loads((dst / "build.failed.json").read_text())["errors"][0]["error"]


@pytest.mark.parametrize("name", ["app-access", "app-access-off", "App-Access", "APP-ACCESS-OFF", "app-access ", "gate",
                                  "Entry-Loader", "", None, 5, ["entry-loader"]])
def test_a_map_brings_only_the_patches_cinder_knows(name):
    m, _ = make_map(edits=edits() + [{"file": "Discord.exe", "patch": name, "rva": "0x1020", "offset": "0x20", "old": "00", "new": "01"}])
    with pytest.raises(mapapply.MapError, match="can't bring the patch"):
        mapapply.check_map(m, EXPECT, PUB)
    m, _ = make_map(edits=edits() + [{"file": "Discord.exe", "rva": "0x1020", "offset": "0x20", "old": "00", "new": "01"}])
    with pytest.raises(mapapply.MapError, match="can't bring the patch"):
        mapapply.check_map(m, EXPECT, PUB)


def test_a_map_cannot_open_the_access_page_under_another_name():
    pytest.importorskip("pefile")
    import phxpatch
    assert mapapply.ACCESS_BYTES == (phxpatch.ACCESS_STOCK, phxpatch.ACCESS_OPEN)
    mapapply.check_map(make_map()[0], EXPECT, PUB)
    for old, new in (("0f94c0", "b00190"), ("0F 94 C0", "B0 01 90"), ("3c010f94c048", "3c01b0019048")):
        for name in mapapply.MAP_PATCHES:
            m, _ = make_map(edits=edits() + [{"file": "Discord.exe", "patch": name, "rva": "0x1020", "offset": "0x20", "old": old, "new": new}])
            with pytest.raises(mapapply.MapError, match="can't change who Discord lets in"):
                mapapply.check_map(m, EXPECT, PUB)
    # split up, in any order, and by way of other bytes
    for parts in ([(0x20, "0f", "b0"), (0x21, "94c0", "0190")], [(0x22, "c0", "90"), (0x20, "0f94", "b001")],
                  [(0x20, "0f94c0", "112233"), (0x20, "112233", "b00190")]):
        def split(files):
            return [{"file": f, "patch": "entry-loader", "rva": hex(0x1000 + at), "offset": hex(at), "old": old, "new": new}
                    for f, (at, old, new) in zip(files, parts)]
        with pytest.raises(mapapply.MapError, match="can't change who Discord lets in"):
            mapapply.check_map(make_map(edits=edits() + split(["Discord.exe"] * 2))[0], EXPECT, PUB)
        mapapply.check_map(make_map(edits=edits() + split(["Discord.exe", "discord_media_core.dll"]))[0], EXPECT, PUB)   # two files
    # one half named from the end of the file: apply_file would write b0 01 90 all the same
    end = len(STOCK) - 64    # (without the certificate, which is cut off first)
    halves = [{"file": "Discord.exe", "patch": "entry-loader", "offset": at, "old": old, "new": new}
              for at, old, new in ((0x20, "0f", "b0"), (0x21 - end, "94c0", "0190"))]
    code = STOCK[:0x20] + mapapply.ACCESS_BYTES[0] + STOCK[0x23:end]
    assert mapapply.apply_file(code, halves)[0x20:0x23] == mapapply.ACCESS_BYTES[1]
    for edit in (halves[1], {**halves[1], "offset": "-0x3df"}, {**halves[0], "rva": "-1"}, {**halves[0], "rva": -1}):
        with pytest.raises(mapapply.MapError, match="negative"):
            mapapply.check_map(make_map(edits=edits() + [edit])[0], EXPECT, PUB)
    for bad in ("here", None, []):
        with pytest.raises(mapapply.MapError, match="no number"):
            mapapply.check_map(make_map(edits=edits() + [{**halves[0], "offset": bad}])[0], EXPECT, PUB)
    longer = {"file": "Discord.exe", "patch": "entry-loader", "rva": "0x1020", "offset": "0x20", "old": "0f", "new": "b001"}
    with pytest.raises(mapapply.MapError, match="changes the length"):
        mapapply.check_map(make_map(edits=edits() + [longer])[0], EXPECT, PUB)


def test_a_map_cannot_bring_the_access_change(access_build, capsys):
    go, dst, _ = access_build
    more = edits() + [{"file": "Discord.exe", "patch": "app-access", "rva": "0x1020", "offset": "0x20",
                       "old": STOCK[0x20:0x23].hex(), "new": "b001c3"}]
    files = {"Discord.exe": {"stock_sha256": sha(STOCK), "patched_sha256": sha(mapapply.apply_file(STOCK, more))}}
    go.map.write_text(json.dumps(make_map(edits=more, files=files)[0]))   # signed, all hashes right
    for setting in (False, "auto"):
        with pytest.raises(go.Scanned):
            go(setting)
        assert "can't bring the patch 'app-access'" in capsys.readouterr().out and not dst.exists()


def test_a_map_build_that_cannot_swap_in_stops_without_a_scan(tmp_path, monkeypatch, capsys):
    """Discord still open with the current build: the map applies, the swap fails ("in use"). The
    build stops there and says to close Discord; no "no signed patch map applies", no local scan
    (it would end at the same swap)."""
    pytest.importorskip("pefile")
    import update
    source = tmp_path / "Discord"
    src = source / f"phoenix-{BUILD}"
    install(str(src))
    out = tmp_path / "builds"
    (out / "maps").mkdir(parents=True)
    m, _ = make_map()
    (out / "maps" / mapapply.map_name(EXPECT)).write_text(json.dumps(m))
    runtime = tmp_path / "cindercore.dll"
    runtime.write_bytes(b"runtime")
    dst = out / f"phoenix-{BUILD}"
    dst.mkdir()
    (dst / "Discord.exe").write_bytes(b"the build Discord runs")
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    monkeypatch.delenv("CINDER_MAP_URL", raising=False)
    monkeypatch.setattr(update, "map_dirs", lambda o: [os.path.join(o, "maps")])
    real = os.replace

    def busy(a, b):
        if os.path.normpath(str(a)) == os.path.normpath(str(dst)):
            raise PermissionError(32, "The process cannot access the file because it is being used by another process")
        return real(a, b)
    monkeypatch.setattr(os, "replace", busy)

    def no_scan(*a, **k):
        raise AssertionError("scanned after a failed swap")
    monkeypatch.setattr(update.phxpatch, "Image", no_scan)
    rc = update.build(source=str(source), out=str(out), version=BUILD, force=True, runtime=str(runtime))
    said = capsys.readouterr().out
    assert rc == 1, said
    assert "[swap] FAILED" in said and "could not be moved aside" in said and "close" in said
    assert "no signed patch map applies" not in said and "scanning" not in said
    assert read(dst / "Discord.exe") == b"the build Discord runs"       # the running build untouched
    assert sorted(p.name for p in out.iterdir()) == ["maps", f"phoenix-{BUILD}"]   # no .partial left


def test_a_swap_whose_second_rename_fails_puts_the_old_build_back(tmp_path, monkeypatch, capsys):
    """The old build moved aside, then the new one can't take its place (a scanner holds it): the old
    build goes back, nothing is scanned, and it says so."""
    pytest.importorskip("pefile")
    import update
    source = tmp_path / "Discord"
    src = source / f"phoenix-{BUILD}"
    install(str(src))
    out = tmp_path / "builds"
    (out / "maps").mkdir(parents=True)
    m, _ = make_map()
    (out / "maps" / mapapply.map_name(EXPECT)).write_text(json.dumps(m))
    runtime = tmp_path / "cindercore.dll"
    runtime.write_bytes(b"runtime")
    dst = out / f"phoenix-{BUILD}"
    dst.mkdir()
    (dst / "Discord.exe").write_bytes(b"the previous build")
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    monkeypatch.delenv("CINDER_MAP_URL", raising=False)
    monkeypatch.setattr(update, "map_dirs", lambda o: [os.path.join(o, "maps")])
    real = os.replace

    def held(a, b):
        if os.path.normpath(str(a)) == os.path.normpath(str(dst) + ".partial"):
            raise PermissionError(32, "being used by another process")
        return real(a, b)
    monkeypatch.setattr(os, "replace", held)

    def no_scan(*a, **k):
        raise AssertionError("scanned after a failed swap")
    monkeypatch.setattr(update.phxpatch, "Image", no_scan)
    rc = update.build(source=str(source), out=str(out), version=BUILD, force=True, runtime=str(runtime))
    said = capsys.readouterr().out
    assert rc == 1, said
    assert "the previous build is back" in said and "scanning" not in said
    assert read(dst / "Discord.exe") == b"the previous build"
    assert sorted(p.name for p in out.iterdir()) == ["maps", f"phoenix-{BUILD}"]   # no .partial, no .old-*


def _map_build(tmp_path, monkeypatch):
    """A map build of BUILD ready to go, a previous build in dst. (source, out, runtime, dst)."""
    import update
    source = tmp_path / "Discord"
    install(str(source / f"phoenix-{BUILD}"))
    out = tmp_path / "builds"
    (out / "maps").mkdir(parents=True)
    m, _ = make_map()
    (out / "maps" / mapapply.map_name(EXPECT)).write_text(json.dumps(m))
    runtime = tmp_path / "cindercore.dll"
    runtime.write_bytes(b"runtime")
    dst = out / f"phoenix-{BUILD}"
    dst.mkdir()
    (dst / "Discord.exe").write_bytes(b"the previous build")
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    monkeypatch.delenv("CINDER_MAP_URL", raising=False)
    monkeypatch.setattr(update, "map_dirs", lambda o: [os.path.join(o, "maps")])

    def no_scan(*a, **k):
        raise AssertionError("scanned after a failed swap")
    monkeypatch.setattr(update.phxpatch, "Image", no_scan)
    return source, out, runtime, dst


@pytest.mark.skipif(os.name != "nt", reason="a real Windows sharing violation")
def test_a_real_sharing_violation_is_in_use(tmp_path, monkeypatch, capsys):
    """A file of the previous build held open with Windows' default sharing, not an exe (that one is
    seen before any work): the folder can't move, and the log says to close Discord."""
    pytest.importorskip("pefile")
    import msvcrt, ctypes
    from ctypes import wintypes
    import update
    source, out, runtime, dst = _map_build(tmp_path, monkeypatch)
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.CreateFileW.restype = wintypes.HANDLE
    (dst / "data.bin").write_bytes(b"x")
    h = k32.CreateFileW(str(dst / "data.bin"), 0x80000000, 0x1, None, 3, 0x80, None)   # read, share read only
    assert h not in (None, wintypes.HANDLE(-1).value)
    try:
        rc = update.build(source=str(source), out=str(out), version=BUILD, force=True, runtime=str(runtime))
    finally:
        k32.CloseHandle(h)
    said = capsys.readouterr().out
    assert rc == 1 and "could not be moved aside" in said and "close" in said and "scanning" not in said, said
    assert read(dst / "Discord.exe") == b"the previous build"


@contextlib.contextmanager
def program(folder):
    """A real program that runs from folder and has nothing open in it: started somewhere else."""
    if sys.platform != "win32":
        pytest.skip("Windows moves and deletes files under a running program")
    exe = os.path.join(folder, "Helper.exe")
    shutil.copyfile(os.path.join(os.environ["SystemRoot"], "System32", "cmd.exe"), exe)
    p = subprocess.Popen([exe, "/q", "/k", "echo here"], cwd=os.environ["SystemRoot"], stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, creationflags=0x08000000)
    try:
        assert b"here" in p.stdout.readline()
        yield p
    finally:
        p.kill()
        p.communicate()


def test_a_build_a_program_runs_from_stays_where_it_is(tmp_path, monkeypatch, capsys):
    """Windows would move its folder: nothing in it is open, and it isn't the program's directory."""
    pytest.importorskip("pefile")
    import update
    source, out, runtime, dst = _map_build(tmp_path, monkeypatch)
    build = lambda: update.build(source=str(source), out=str(out), version=BUILD, force=True, runtime=str(runtime))
    with program(dst):
        assert build() == buildinfo.IN_USE
        said = capsys.readouterr().out
        assert "Helper.exe runs from it: close Discord first" in said and "scanning" not in said, said
        assert read(dst / "Discord.exe") == b"the previous build"
        assert sorted(p.name for p in out.iterdir() if p.name != "maps") == [f"phoenix-{BUILD}"]
    assert build() == 0
    assert read(dst / "cindercore.dll") == b"runtime" and not (dst / "Helper.exe").exists()


def test_a_running_build_is_refused_before_any_work(tmp_path, monkeypatch, capsys):
    """No map is looked for, nothing is scanned or copied, with a map and without one."""
    pytest.importorskip("pefile")
    import update
    source, out, runtime, dst = _map_build(tmp_path, monkeypatch)
    steps = []

    def no_work(*a, **k):
        raise AssertionError("worked although Discord runs")
    monkeypatch.setattr(update, "try_map", no_work)
    monkeypatch.setattr(update.shutil, "copytree", no_work)
    monkeypatch.setattr(update.buildinfo, "running_from", lambda d, unsure=False: "Discord.exe" if d == str(dst) else None)
    for use_maps in (True, False):
        assert update.build(source=str(source), out=str(out), version=BUILD, force=True, runtime=str(runtime), use_maps=use_maps,
                            progress=lambda *a: steps.append(a)) == buildinfo.IN_USE
        said = capsys.readouterr().out.splitlines()
        assert len(said) == 1 and said[0].startswith("[swap] FAILED: ") and said[0].endswith("Discord.exe runs from it: close Discord first"), said
    assert steps == [] and [p.name for p in dst.iterdir()] == ["Discord.exe"]


def test_discord_started_during_the_work_still_stops_the_swap(tmp_path, monkeypatch, capsys):
    pytest.importorskip("pefile")
    import update
    source, out, runtime, dst = _map_build(tmp_path, monkeypatch)
    answers = [None, "Discord.exe"]
    monkeypatch.setattr(update.buildinfo, "running_from", lambda d, unsure=False: answers.pop(0))
    assert update.build(source=str(source), out=str(out), version=BUILD, force=True, runtime=str(runtime)) == buildinfo.IN_USE
    said = capsys.readouterr().out
    assert answers == [] and "could not be moved aside, Discord.exe runs from it: close Discord first" in said, said
    assert read(dst / "Discord.exe") == b"the previous build" and not (out / f"phoenix-{BUILD}.partial").exists()


@pytest.mark.parametrize("runs", ["Discord.exe", None])
def test_a_refused_move_asks_again_whether_discord_runs(tmp_path, monkeypatch, capsys, runs):
    """Discord starts after the look right before the move, and Windows refuses the move. Asked before the new build is
    cleared away: Discord may be closed again after that. A move refused for another reason stays a plain failure."""
    pytest.importorskip("pefile")
    import update
    source, out, runtime, dst = _map_build(tmp_path, monkeypatch)
    monkeypatch.setattr(update, "RENAME_PAUSE", 0)
    partial, looks, real = out / f"phoenix-{BUILD}.partial", [], os.replace

    def running_from(folder, unsure=False):
        looks.append((folder, partial.exists()))
        return runs if len(looks) == 3 else None

    def refused(a, b):
        if str(a) == str(dst):
            raise PermissionError(13, "Access is denied")
        return real(a, b)
    monkeypatch.setattr(update.buildinfo, "running_from", running_from)
    monkeypatch.setattr(os, "replace", refused)
    rc = update.build(source=str(source), out=str(out), version=BUILD, force=True, runtime=str(runtime))
    said = capsys.readouterr().out
    assert rc == (buildinfo.IN_USE if runs else 1), said
    assert looks == [(str(dst), False), (str(dst), True), (str(dst), True)]
    assert ("Discord.exe runs from it: close Discord first" in said) == bool(runs) and "could not be moved aside" in said, said
    assert read(dst / "Discord.exe") == b"the previous build" and not partial.exists()


def test_a_program_started_right_before_the_move_keeps_its_files(tmp_path, monkeypatch, capsys):
    pytest.importorskip("pefile")
    import update
    source, out, runtime, dst = _map_build(tmp_path, monkeypatch)
    real = update.buildinfo.running_from
    monkeypatch.setattr(update.buildinfo, "running_from", lambda d, unsure=False: real(d, unsure) if ".old-" in d else None)
    with program(dst):
        assert update.build(source=str(source), out=str(out), version=BUILD, force=True, runtime=str(runtime)) == 0
    old = [p for p in out.iterdir() if ".old-" in p.name]
    assert read(dst / "cindercore.dll") == b"runtime" and "is deleted another time" in capsys.readouterr().out
    assert len(old) == 1 and read(old[0] / "Discord.exe") == b"the previous build"


def test_a_read_only_exe_is_only_taken_for_running_before_a_delete(tmp_path):
    if sys.platform != "win32":
        pytest.skip("Windows")
    exe = tmp_path / "modules" / "Helper.EXE"
    exe.parent.mkdir()
    exe.write_bytes(b"x")
    assert buildinfo.running_from(str(tmp_path)) is None and buildinfo.running_from(str(tmp_path), unsure=True) is None
    exe.chmod(0o444)
    try:
        assert buildinfo.running_from(str(tmp_path)) is None and buildinfo.running_from(str(tmp_path), unsure=True) == "Helper.EXE"
    finally:
        exe.chmod(0o666)
    for unsure in (False, True):
        assert buildinfo.running_from(str(tmp_path / "gone"), unsure=unsure) is None


def test_a_folder_that_cannot_be_read_is_only_taken_for_running_before_a_delete(tmp_path):
    """A program may run in there, nobody can say."""
    if sys.platform != "win32":
        pytest.skip("Windows")
    closed = tmp_path / "build" / "modules"
    closed.mkdir(parents=True)
    (closed / "Helper.exe").write_bytes(b"x")
    everyone = "*S-1-1-0"
    subprocess.run(["icacls", str(closed), "/deny", everyone + ":(RD)"], check=True, capture_output=True)
    try:
        with pytest.raises(PermissionError):
            os.listdir(closed)
        assert buildinfo.running_from(str(tmp_path / "build")) is None
        assert "modules" in (buildinfo.running_from(str(tmp_path / "build"), unsure=True) or "")
    finally:
        subprocess.run(["icacls", str(closed), "/remove:d", everyone], check=True, capture_output=True)
    assert buildinfo.running_from(str(tmp_path / "build"), unsure=True) is None


def test_a_backup_name_taken_in_the_same_second_is_not_in_use(tmp_path, monkeypatch, capsys):
    pytest.importorskip("pefile")
    import update
    source, out, runtime, dst = _map_build(tmp_path, monkeypatch)
    monkeypatch.setattr(update.time, "time", lambda: 1700000000.0)
    (out / f"phoenix-{BUILD}.old-1700000000").mkdir()      # left by an earlier swap this second
    rc = update.build(source=str(source), out=str(out), version=BUILD, force=True, runtime=str(runtime))
    said = capsys.readouterr().out
    assert rc == 0 and "in use" not in said, said
    assert read(dst / "cindercore.dll") == b"runtime"


def test_a_leftover_partial_that_cannot_go_stops_with_why(tmp_path, monkeypatch, capsys):
    pytest.importorskip("pefile")
    import update
    source, out, runtime, dst = _map_build(tmp_path, monkeypatch)
    partial = out / f"phoenix-{BUILD}.partial"
    partial.mkdir()
    (partial / "Discord.exe").write_bytes(b"held")
    real = shutil.rmtree

    def held(path, ignore_errors=False, onerror=None, **k):
        if os.path.normpath(str(path)) == os.path.normpath(str(partial)):
            if onerror:
                onerror(os.remove, str(partial / "Discord.exe"), (PermissionError, PermissionError(32, "in use"), None))
            return
        return real(path, ignore_errors=ignore_errors, onerror=onerror, **k)
    monkeypatch.setattr(update.shutil, "rmtree", held)
    rc = update.build(source=str(source), out=str(out), version=BUILD, force=True, runtime=str(runtime))
    said = capsys.readouterr().out
    assert rc == 1, said
    assert "unfinished earlier build" in said and "could not be removed" in said and "scanning" not in said, said
    assert read(dst / "Discord.exe") == b"the previous build"


def test_what_a_held_folder_says_is_what_is_known():
    import types
    import update
    held = update.why_held(types.SimpleNamespace(winerror=32, errno=13))
    assert "a program has a file in it open" in held and "close Discord first" in held
    assert "a program has a file in it open" in update.why_held(types.SimpleNamespace(winerror=33, errno=13))
    assert "a program has a file in it open" in update.why_held(types.SimpleNamespace(winerror=None, errno=16))
    denied = update.why_held(types.SimpleNamespace(winerror=5, errno=13))   # also a read-only file, nothing open
    assert "access denied" in denied and "read-only" in denied and "if Discord is open" in denied


def test_a_rename_refused_for_a_moment_is_tried_again(tmp_path, monkeypatch, capsys):
    """A virus scanner holds the new build for a moment: the swap waits for it instead of throwing
    the build away."""
    pytest.importorskip("pefile")
    import update
    source, out, runtime, dst = _map_build(tmp_path, monkeypatch)
    monkeypatch.setattr(update, "RENAME_PAUSE", 0)
    real, refused = os.replace, []

    def scanner(a, b):
        if str(a).endswith(".partial") and len(refused) < 3:
            refused.append(a)
            raise PermissionError(13, "Access is denied")
        return real(a, b)
    monkeypatch.setattr(os, "replace", scanner)
    rc = update.build(source=str(source), out=str(out), version=BUILD, force=True, runtime=str(runtime))
    said = capsys.readouterr().out
    assert rc == 0 and len(refused) == 3 and "[swap] FAILED" not in said, said
    assert read(dst / "cindercore.dll") == b"runtime"
    assert not [p.name for p in out.iterdir() if ".old-" in p.name or p.name.endswith(".partial")]


def test_a_rename_refused_for_good_still_fails(tmp_path, monkeypatch, capsys):
    pytest.importorskip("pefile")
    import update
    source, out, runtime, dst = _map_build(tmp_path, monkeypatch)
    monkeypatch.setattr(update, "RENAME_PAUSE", 0)
    real, tries = os.replace, []

    def held(a, b):
        if str(a).endswith(".partial"):
            tries.append(a)
            raise PermissionError(13, "Access is denied")
        return real(a, b)
    monkeypatch.setattr(os, "replace", held)
    rc = update.build(source=str(source), out=str(out), version=BUILD, force=True, runtime=str(runtime))
    said = capsys.readouterr().out
    assert rc == 1 and len(tries) == update.RENAME_TRIES and "the previous build is back" in said, said
    assert read(dst / "Discord.exe") == b"the previous build"


def test_installer_build_step_refuses_a_bad_map(tmp_path, monkeypatch):
    """A map that doesn't verify is never applied: try_map finds nothing and says why, so the build
    goes on to the local scan."""
    import update
    source = tmp_path / "Discord"
    src = source / f"phoenix-{BUILD}"
    install(str(src))
    m, _ = make_map()
    path = tmp_path / "map.json"
    path.write_text(json.dumps(m))
    monkeypatch.setenv("CINDER_MAP_URL", str(path))
    monkeypatch.setattr(update, "map_dirs", lambda o: [])
    found, where = update.try_map(str(source), str(tmp_path / "out"), f"phoenix-{BUILD}", str(src))
    assert found is None and where is None        # signed with the test key, not map_pubkey's
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    found, where = update.try_map(str(source), str(tmp_path / "out"), f"phoenix-{BUILD}", str(src))
    assert found == m and where == str(path)
    found, _ = update.try_map(str(tmp_path / "DiscordCanary"), str(tmp_path / "out"), f"phoenix-{BUILD}", str(src))
    assert found is None                           # a stable map for a canary install


def test_linux_symbols_from_a_map(tmp_path, monkeypatch):
    """linux.py takes a map's symbols for a binary whose sha256 is the map's stock_sha256 (Linux
    maps have no edits: the binary isn't patched), and refuses maps for other binaries."""
    import linux
    phoenix = tmp_path / "Discord"
    phoenix.write_bytes(STOCK)
    m = {"format": 1, "status": "verified-static", "discord": {"build": BUILD, "platform": "linux", "arch": "x64",
                                                            "channel": "stable"},
         "cinder_min": "0.36.0", "files": {"Discord": {"stock_sha256": sha(STOCK), "patched_sha256": sha(STOCK)}},
         "edits": [], "symbols": {"gateway_peek": {"rva": "0x1040", "head": "4157"}}, "fields": {"x": 1},
         "missing": [], "checks": {}, "signature": None}
    path = tmp_path / "map.json"
    path.write_text(json.dumps(sign(m)))
    monkeypatch.setenv("CINDER_MAP_URL", str(path))
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    import platform
    monkeypatch.setattr(platform, "machine", lambda: "x86_64")
    got = linux.map_symbols(str(phoenix), sha(STOCK), str(tmp_path))
    assert got == {"version": f"linux-{sha(STOCK)[:12]}", "symbols": {"gateway_peek": {"rva": 0x1040, "head": "4157"}},
                   "fields": {"x": 1}}
    assert "signed patch map" in linux.PATCH_SOURCE[0]
    assert linux.map_symbols(str(phoenix), "0" * 64, str(tmp_path)) is None          # another binary
    assert linux.PATCH_SOURCE[0].startswith(linux.FROM_SCAN) and linux.NO_MAP in linux.PATCH_SOURCE[0]
    path.write_text(json.dumps(sign({**m, "edits": [{"file": "Discord", "patch": "x", "offset": "0x0", "old": "00",
                                                       "new": "01"}]})))
    assert linux.map_symbols(str(phoenix), sha(STOCK), str(tmp_path)) is None        # a Linux map never patches


@pytest.mark.parametrize("path", ["../x", "/x", "C:/file", "x\\..\\y", "x//file", "./file", "CON", "a:stream"])
def test_signed_paths_must_be_relative(path):
    m, _ = make_map(files={path: {}})
    with pytest.raises(mapapply.MapError, match="path"):
        mapapply.check_map(m, EXPECT, PUB)


@pytest.mark.parametrize("change", [{"status": "experimental"}, {"status": "unknown"},
                                    {"cinder_min": "9999.1.1"}, {"cinder_min": "0.1"}])
def test_signed_policy(change):
    with pytest.raises(mapapply.MapError):
        mapapply.check_map(make_map(**change)[0], EXPECT, PUB)


def test_revocation(monkeypatch):
    m, _ = make_map()
    monkeypatch.setattr(mapapply, "REVOKED_MAPS", {sha(mapapply.signing_bytes(m))})
    with pytest.raises(mapapply.MapError, match="revoked"):
        mapapply.check_map(m, EXPECT, PUB)


def test_the_revoked_maps_are_named_whole():
    """A checksum with a missing or a capital letter would never match, and nothing would say so."""
    assert len(mapapply.REVOKED_MAPS) == 2
    assert all(re.fullmatch("[0-9a-f]{64}", h) for h in mapapply.REVOKED_MAPS)


def test_destination_escape_is_refused_before_any_writes(tmp_path):
    src, dst = tmp_path / "source", tmp_path / "dest"
    install(src)
    dst.mkdir()
    link = dst / "modules"
    before = {p.relative_to(src): p.read_bytes() for p in src.rglob("*") if p.is_file()}
    try:
        link.symlink_to(src, target_is_directory=True)
    except OSError:
        if os.name != "nt":
            pytest.skip("directory links unavailable")
        import _winapi
        _winapi.CreateJunction(str(src), str(link))      # needs no rights, unlike a symbolic link
    try:
        assert os.path.samefile(link, src)
        with pytest.raises(mapapply.MapError, match="outside"):
            mapapply.apply_map(make_map()[0], src, pubkey=PUB, out_dir=dst)
        assert os.listdir(dst) == ["modules"]
        assert {p.relative_to(src): p.read_bytes() for p in src.rglob("*") if p.is_file()} == before
    finally:
        (os.rmdir if os.name == "nt" else os.unlink)(link)      # the link alone, never what it leads to
    assert src.is_dir()


def test_deep_map_falls_back(tmp_path):
    path = tmp_path / "map.json"
    path.write_text("[" * 4000 + "]" * 4000)
    found, _, why = mapapply.find_map(EXPECT, [], env={"CINDER_MAP_URL": str(path)})
    assert found is None and why  # recursion limit and decoder vary by Python version
