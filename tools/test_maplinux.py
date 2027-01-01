"""Tests for the linux adapter of the patch map pipeline (tools/mapplatforms.py Linux) on small
made-up files, with a stand-in cinder-scan (a Python script):
python -m pytest tools/test_maplinux.py"""
import base64
import contextlib
import hashlib
import io
import json
import os
import platform
import struct
import sys
import tarfile
import tempfile

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import mappipeline as mp  # noqa: E402
import mapplatforms as mpl  # noqa: E402
import ed25519  # noqa: E402

NAME = "stable-linux-x64-2.0.101989.json"
CODE = bytes.fromhex("554157415641554154534883ec484989") + b"\x90" * 0xF0   # at 0x401000
GOT_VA, GOT_TARGET = 0x401100, 0x401234          # a pointer the loader relocates (R_X86_64_RELATIVE)
REQUIRED, OPTIONAL = "gateway_peek", "crash_reports_gate_branch_3"   # cinder_symbols: required / optional on Linux
NAMES = [REQUIRED, "gateway_utf8_got", OPTIONAL]


def make_elf(code=CODE, relocs=((GOT_VA, GOT_TARGET),)):
    """An x86-64 ELF64: one PT_LOAD (vaddr 0x401000 at file offset 0x1000: code, then 0x100 zero
    bytes of data at GOT_VA) and section headers naming a .rela.dyn with relocs."""
    seg = code + b"\0" * 0x100
    rela = b"".join(struct.pack("<QQQ", off, 8, add) for off, add in relocs)
    rela += struct.pack("<QQQ", GOT_VA + 8, 7, 0x999)          # not RELATIVE (a JUMP_SLOT): ignored
    shstr = b"\0.shstrtab\0.rela.dyn\0"
    rela_off = 0x1000 + len(seg)
    str_off = rela_off + len(rela)
    sh_off = (str_off + len(shstr) + 7) & ~7
    raw = bytearray(sh_off + 3 * 64)
    raw[0:6] = b"\x7fELF\x02\x01"                                          # ELFCLASS64, ELFDATA2LSB
    struct.pack_into("<H", raw, 18, 62)                                   # e_machine = EM_X86_64
    struct.pack_into("<QQ", raw, 0x20, 0x40, sh_off)                      # e_phoff, e_shoff
    struct.pack_into("<HHHHH", raw, 0x36, 56, 1, 64, 3, 1)               # phentsize, phnum, shentsize, shnum, shstrndx
    struct.pack_into("<IIQQQQQQ", raw, 0x40, 1, 5, 0x1000, 0x401000, 0x401000, len(seg), len(seg), 0x1000)
    raw[0x1000:0x1000 + len(seg)] = seg
    raw[rela_off:rela_off + len(rela)] = rela
    raw[str_off:str_off + len(shstr)] = shstr
    struct.pack_into("<IIQQQQIIQQ", raw, sh_off + 64, 1, 3, 0, 0, str_off, len(shstr), 0, 0, 1, 0)
    struct.pack_into("<IIQQQQIIQQ", raw, sh_off + 128, 11, 4, 2, 0, rela_off, len(rela), 0, 0, 8, 24)
    return bytes(raw)


def got_head():
    return (GOT_TARGET.to_bytes(8, "little") + b"\0" * 8).hex()


def found(heads=None):
    """What a scan of make_elf() finds: (symbols, fields)."""
    syms = {REQUIRED: {"rva": 0x401000, "head": CODE[:16].hex()},
            "gateway_utf8_got": {"rva": GOT_VA, "head": got_head()}}
    for n, h in (heads or {}).items():
        syms[n]["head"] = h
    return syms, {"row_message_id": 2040, "text_run_size": 48}


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)


def stock_folder(d, elf=None):
    stock = os.path.join(d, "stock", "phoenix-2.0.101989")
    write(os.path.join(stock, "bin", "discord-phoenix"), elf or make_elf())
    return stock


FAKE_SCAN = r'''
import json, os, sys
spec = json.load(open(os.environ["FAKE_SCAN_SPEC"]))
a = sys.argv[1:]
assert a[0] == "scan" and "--progress" in a, a
opt = {a[i]: a[i + 1] for i in range(2, len(a) - 1) if a[i].startswith("--") and a[i] != "--progress"}
if spec.get("fail"):
    sys.stderr.write("cinder-scan: " + spec["fail"] + "\n"); sys.exit(1)
print(json.dumps({"names": spec["names"]}))
for i, n in enumerate(spec["names"]):
    print(json.dumps({"look": [i, len(spec["names"]), n]}))
m = {"version": "linux-" + opt["--sha256"][:12], "symbols": spec["symbols"], "fields": spec["fields"]}
open(opt["--out"], "w").write(json.dumps(m, indent=2))
open(opt["--errors"], "w").write(json.dumps(spec["errors"]))
'''


@contextlib.contextmanager
def scanners(d, symbols=None, fields=None, errors=(), names=NAMES, native=True, fail=None):
    """The linux adapter with a stand-in cinder-scan ($CINDER_SCAN, run through this Python), or on a
    machine without one (native=False)."""
    syms, flds = found()
    symbols, fields = symbols or syms, fields or flds
    lin = mpl.PLATFORMS["linux"]
    saved_env = dict(os.environ)
    saved = mpl.Linux.scan_cmd, mpl.REPO
    try:
        os.environ.pop("CINDER_SCAN", None)
        os.environ["PATH"] = os.path.join(d, "empty-path")
        mpl.REPO = os.path.join(d, "no-checkout")
        if native:
            script = os.path.join(d, "fake-cinder-scan.py")
            write(script, FAKE_SCAN.encode())
            spec = os.path.join(d, "fake-scan-spec.json")
            write(spec, json.dumps({"names": names, "symbols": symbols, "fields": fields,
                                    "errors": [list(e) for e in errors], "fail": fail}).encode())
            os.environ["CINDER_SCAN"], os.environ["FAKE_SCAN_SPEC"] = script, spec
            mpl.Linux.scan_cmd = lambda self, helper: [sys.executable, helper]
        yield lin
    finally:
        mpl.Linux.scan_cmd, mpl.REPO = saved
        os.environ.clear()
        os.environ.update(saved_env)


# --- unpack

def tar_of(entries):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w", format=tarfile.GNU_FORMAT) as t:
        for name, data, kind, link in entries:
            info = tarfile.TarInfo(name)
            info.type, info.linkname = kind, link
            info.size = len(data) if kind == tarfile.REGTYPE else 0
            t.addfile(info, io.BytesIO(data) if kind == tarfile.REGTYPE else None)
    return buf.getvalue()


def unpacked(d, entries):
    brotli = pytest.importorskip("brotli")
    distro = os.path.join(d, "downloads", "x.distro")
    write(distro, brotli.compress(tar_of(entries)))
    root = os.path.join(d, "unpack")
    dest = mpl.PLATFORMS["linux"].unpack(distro, os.path.join(root, "stock", "phoenix-2.0.1"))
    assert os.listdir(os.path.dirname(distro)) == ["x.distro"]       # the .tar is gone
    files = sorted(os.path.relpath(os.path.join(r, f), root).replace(os.sep, "/")
                   for r, _, fs in os.walk(root) for f in fs)
    return dest, files


def test_unpack_keeps_only_the_binary_and_never_leaves_the_folder():
    R, S, H = tarfile.REGTYPE, tarfile.SYMTYPE, tarfile.LNKTYPE
    with tempfile.TemporaryDirectory() as d:
        dest, files = unpacked(d, [
            ("files/bin/discord-phoenix", b"the binary", R, ""),
            ("./files/lib/discord-phoenix/libx.so", b"lib", R, ""),
            ("files/Discord", b"#!/bin/sh", R, ""),
            ("files/BIN/discord-phoenix", b"case variant", R, ""),       # never lands on it on a case-blind host
            ("files/bin/Discord-Phoenix", b"case variant", R, ""),
            ("files/../escape", b"x", R, ""),
            ("files/bin/../../escape", b"x", R, ""),
            ("/files/bin/discord-phoenix", b"absolute", R, ""),
            ("/etc/escape", b"absolute", R, ""),
            ("files//bin/discord-phoenix", b"empty part", R, ""),
            ("files/bin/link", b"", S, "/etc/passwd"),
            ("files/bin/hard", b"", H, "files/bin/discord-phoenix"),
            ("C:/files/bin/discord-phoenix", b"drive", R, ""),
        ])
        assert files == ["stock/phoenix-2.0.1/bin/discord-phoenix"]
        assert open(os.path.join(dest, "bin", "discord-phoenix"), "rb").read() == b"the binary"


def test_a_linked_binary_is_not_followed():
    """A binary that is a symlink (or hardlink) in the tar is skipped, so the scan finds no binary
    rather than reading through the link."""
    with tempfile.TemporaryDirectory() as d:
        dest, files = unpacked(d, [("files/bin/discord-phoenix", b"", tarfile.SYMTYPE, "/etc/passwd"),
                                   ("files/lib/x", b"lib", tarfile.REGTYPE, "")])
        assert files == []
        with scanners(d):
            with pytest.raises(ValueError, match="no bin/discord-phoenix"):
                mpl.PLATFORMS["linux"].scan(dest, os.path.join(d, "work"))


# --- which scanner

def test_scanner_order():
    lin = mpl.PLATFORMS["linux"]
    exe = "cinder-scan.exe" if os.name == "nt" else "cinder-scan"
    with tempfile.TemporaryDirectory() as d, scanners(d, native=False):
        ok, why = lin.available()                                   # nothing at all
        assert not ok and why.startswith(f"{mpl.NO_SCANNER} (no {exe} on PATH")
        release = os.path.join(mpl.REPO, "scanner", "out", exe)                # 4. the one of the release (scanner/build_release.sh)
        write(release, b"")
        assert lin.scanner() == release
        built = os.path.join(mpl.REPO, "scanner", "target", "release", exe)    # 3. this checkout's build
        write(built, b"")
        assert lin.scanner() == built and mpl.adapter("linux", "x64") is lin
        os.remove(release)
        on_path = os.path.join(d, "empty-path", exe)                           # 2. PATH
        write(on_path, b"")
        os.chmod(on_path, 0o755)
        assert os.path.samefile(lin.scanner(), on_path)
        given = os.path.join(d, "given-scan")                                  # 1. $CINDER_SCAN
        write(given, b"")
        os.environ["CINDER_SCAN"] = given
        assert lin.scanner() == given
        os.environ["CINDER_SCAN"] = os.path.join(d, "missing")                 # passed over, as linux.py does
        assert os.path.samefile(lin.scanner(), on_path)
        os.remove(on_path)
        os.remove(built)
        ok, why = lin.available()
        assert not ok and "CINDER_SCAN=" in why and "is not a file" in why


def test_without_cinder_scan_no_map_is_made(monkeypatch, capsys):
    """Also where Python has all that patcher/phxpatch.py needs. What it says is what to do."""
    import mapfix
    build = ["build", None, "--platform", "linux", "--channel", "stable", "--cinder-min", "0.36.0", "--out"]
    for cargo in ("/x/cargo", None):
        monkeypatch.setattr(mapfix, "cargo", lambda cargo=cargo: cargo)
        with tempfile.TemporaryDirectory() as d, scanners(d, native=False):
            out = os.path.join(d, "out")
            build[1] = stock_folder(d)
            with pytest.raises(mpl.NotScannable):
                mpl.adapter("linux", "x64")
            assert mp.main([*build, out]) == 1 and not os.path.exists(out)
            said = capsys.readouterr().err
            assert "allmaps.py doctor --install" in said and "cargo build --release --locked" in said and "Traceback" not in said
            assert ("https://rustup.rs" in said) == (cargo is None)


def test_one_finder_alone_is_tried_with_cinder_scan():
    """mapfix._try, for an AI's fix or a look at one symbol (docs/ai-maps.md)."""
    import mapfix
    with tempfile.TemporaryDirectory() as d, scanners(d, errors=[(OPTIONAL, "two candidates")]):
        spec = {"platform": "linux", "arch": "x64", "stock": stock_folder(d), "work": os.path.join(d, "work"), "names": [REQUIRED, OPTIONAL]}
        assert mapfix._try(spec) == {"found": {REQUIRED: 0x401000}, "errors": {OPTIONAL: "two candidates"}}
    with tempfile.TemporaryDirectory() as d, scanners(d, native=False):
        with pytest.raises(mpl.NotScannable):
            mapfix._try(spec | {"stock": stock_folder(d)})


def test_a_cinder_scan_from_other_source_is_passed_over():
    """It has other finders than the ones the map would be noted for (finders.txt). The checksum is read out of
    the file: nothing runs a program to ask it."""
    lin = mpl.PLATFORMS["linux"]
    with tempfile.TemporaryDirectory() as d, scanners(d, native=False):
        top = os.path.join(mpl.REPO, "scanner")
        write(os.path.join(top, "Cargo.lock"), b"lock\n")
        write(os.path.join(top, "src", "main.rs"), b"fn main() {}\n")
        write(os.path.join(top, "src", "finders", "a.rs"), b"// a\n")
        source = mpl.scanner_source(mpl.REPO)
        write(os.path.join(top, "src", "main.rs"), b"fn main() {}\r\n")         # a checkout on Windows
        assert mpl.scanner_source(mpl.REPO) == source
        given = os.path.join(d, "given-scan")
        built = os.path.join(top, "target", "release", "cinder-scan.exe" if os.name == "nt" else "cinder-scan")
        os.environ["CINDER_SCAN"] = given
        for content in (b"from before", mpl.SOURCE_MARK + b"0" * 64):
            write(given, content)
            assert not lin.available()[0] and f"given-scan {mpl.OTHER_SOURCE}" in lin.available()[1]
        write(built, b"\0" + mpl.SOURCE_MARK + source.encode() + b"text after it")
        assert lin.scanner() == built                                              # the next place has the right one
        write(given, mpl.SOURCE_MARK + source.encode())
        assert lin.scanner() == given
        write(os.path.join(top, "src", "finders", "a.rs"), b"// b\n")           # a finder changed: both are old now
        ok, why = lin.available()
        assert not ok and mpl.OTHER_SOURCE in why and "cargo" in why


def test_the_program_says_which_source_it_is_from():
    """The mark in main.rs is the one that is looked for, and build.rs takes the files that scanner_source does."""
    read = lambda *p: open(os.path.join(HERE, "..", "scanner", *p), encoding="utf-8").read()      # noqa: E731
    assert f'concat!("{mpl.SOURCE_MARK.decode()}", env!("CINDER_SCAN_SOURCE"))' in read("src", "main.rs")
    assert "cargo:rustc-env=CINDER_SCAN_SOURCE=" in read("build.rs")
    assert len(mpl.scanner_source(os.path.join(HERE, ".."))) == 64


def test_arm64_is_refused():
    for need_scan in (True, False):
        with pytest.raises(mpl.NotScannable, match="linux arm64: no arm64 finders or runtime"):
            mpl.adapter("linux", "arm64", need_scan=need_scan)
    with tempfile.TemporaryDirectory() as d, scanners(d):
        with pytest.raises(mpl.NotScannable, match="no arm64 finders"):
            mp.make_map(stock_folder(d), "stable", "0.36.0", os.path.join(d, "out"), "linux", "arm64")


# --- the map and the static gate

def test_map_shape_with_cinder_scan():
    with tempfile.TemporaryDirectory() as d, scanners(d):
        stock = stock_folder(d)
        path, m = mp.make_map(stock, "stable", "0.36.0", os.path.join(d, "out"), "linux", "x64")
        assert os.path.basename(path) == NAME
        sha = hashlib.sha256(make_elf()).hexdigest()
        assert m["discord"] == {"build": "2.0.101989", "platform": "linux", "arch": "x64", "channel": "stable"}
        assert m["files"] == {"bin/discord-phoenix": {"stock_sha256": sha, "patched_sha256": sha}}
        assert m["edits"] == [] and m["signature"] is None
        assert m["symbols"] == {REQUIRED: {"rva": "0x401000", "head": CODE[:16].hex()},
                                "gateway_utf8_got": {"rva": hex(GOT_VA), "head": got_head()}}
        assert m["fields"] == {"row_message_id": 2040, "text_run_size": 48}
        assert m["missing"] == [OPTIONAL]
        assert m["status"] == "verified-static", m["checks"]
        assert "2 symbol heads match" in m["checks"]["static"]
        helper = hashlib.sha256(FAKE_SCAN.encode()).hexdigest()
        assert m["checks"]["scanner"] == f"cinder-scan sha256:{helper}"
        assert json.load(open(path)) == m
        assert os.path.isfile(os.path.join(d, "out", "stable-linux-x64-2.0.101989.debug.jsonc"))


def test_gate_catches_a_wrong_head_and_a_wrong_sha():
    syms, _ = found({REQUIRED: "55" + CODE[1:16].hex().replace("41", "42", 1)})
    with tempfile.TemporaryDirectory() as d, scanners(d, symbols=syms):
        _, m = mp.make_map(stock_folder(d), "stable", "0.36.0", os.path.join(d, "out"), "linux", "x64")
        assert m["status"] == "experimental"
        assert f"symbol {REQUIRED}: bytes at 0x401000 are {CODE[:16].hex()}" in m["checks"]["static"]
    with tempfile.TemporaryDirectory() as d, scanners(d):
        stock = stock_folder(d)
        _, m = mp.make_map(stock, "stable", "0.36.0", os.path.join(d, "out"), "linux", "x64")
        assert mp.static_gate(m, stock)[0]
        other = stock_folder(os.path.join(d, "other"), make_elf(code=CODE[:-1] + b"\xcc"))
        ok, why = mp.static_gate(m, other)
        assert not ok and "bin/discord-phoenix: sha256" in why and "neither the stock nor the patched" in why


def test_gate_reads_heads_as_relocated():
    """A head in relocated data (the GOT) matches only with .rela.dyn's RELATIVE relocations
    applied, as the scanners read it; raw file bytes there are zero."""
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(stock_folder(d), "bin", "discord-phoenix")
        img = mpl.LoadedElf(path)
        got = img.read_many([(GOT_VA, 16), (GOT_VA - 4, 8), (0x401000, 4), (0x900000, 4), (GOT_VA + 0xF8, 16)])
        assert got[0].hex() == got_head()
        assert got[1] == CODE[-4:] + GOT_TARGET.to_bytes(8, "little")[:4]
        assert got[2] == CODE[:4] and got[3] is None
        assert got[4] == b"\0" * 16                                 # past the file bytes: zero, as mapped
        write(os.path.join(d, "not-elf"), b"MZ" + b"\0" * 100)
        with pytest.raises(ValueError, match="not an x86-64 ELF64"):
            mpl.LoadedElf(os.path.join(d, "not-elf"))
        good = open(path, "rb").read()
        for name, at, byte in (("big-endian", 5, 2),          # EI_DATA = ELFDATA2MSB
                               ("machine-0x13e", 19, 1)):     # e_machine 0x013e: low byte still 0x3e
            bad = bytearray(good)
            bad[at] = byte
            write(os.path.join(d, name), bytes(bad))
            with pytest.raises(ValueError, match="not an x86-64 ELF64"):
                mpl.LoadedElf(os.path.join(d, name))


def test_required_symbol_or_field_failure_fails_the_scan():
    syms, _ = found()
    del syms[REQUIRED]
    with tempfile.TemporaryDirectory() as d, scanners(d, symbols=syms, errors=[(REQUIRED, "two candidates")]):
        with pytest.raises(RuntimeError, match=f"symbol:{REQUIRED}: two candidates"):
            mp.make_map(stock_folder(d), "stable", "0.36.0", os.path.join(d, "out"), "linux", "x64")
        assert not os.path.exists(os.path.join(d, "out", NAME))
    with tempfile.TemporaryDirectory() as d, scanners(d, errors=[("fields", "no settings table")]):
        with pytest.raises(RuntimeError, match="fields: no settings table"):
            mp.make_map(stock_folder(d), "stable", "0.36.0", os.path.join(d, "out"), "linux", "x64")
    with tempfile.TemporaryDirectory() as d, scanners(d, fail="boom"):
        with pytest.raises(RuntimeError, match="cinder-scan exited with 1: cinder-scan: boom"):
            mp.make_map(stock_folder(d), "stable", "0.36.0", os.path.join(d, "out"), "linux", "x64")


@pytest.mark.parametrize("extra", ["render_image_shift", "voice_sound_bytes"])
def test_a_field_cinder_can_do_without_costs_only_itself(extra):
    """RenderImage in another shape (cinder_symbols.LINUX_EXTRA_FIELDS), or the sounds: the map is made without them, says so, and
    isn't stale. Beside it, a must-have still stops the map."""
    import allmaps
    import map_notes
    import mapapply
    fields = {k: v for k, v in found()[1].items() if k != extra}
    with tempfile.TemporaryDirectory() as d, scanners(d, fields=fields, errors=[(n, "gone") for n in map_notes.EXTRAS]):
        assert mp.make_map(stock_folder(d), "stable", "0.36.0", os.path.join(d, "out"), "linux", "x64")[1]["not_in_this_build"] == map_notes.EXTRAS
    with tempfile.TemporaryDirectory() as d, scanners(d, fields=fields, errors=[(extra, "the constructors' layout: 0 places")]):
        path, m = mp.make_map(stock_folder(d), "stable", "0.36.0", os.path.join(d, "out"), "linux", "x64", os.path.join(d, "scratch"))
        assert extra not in m["fields"] and extra not in m["missing"] and m["not_in_this_build"][extra] == map_notes.EXTRAS[extra]
        assert extra not in mapapply.not_looked_for({**m, "symbols": {**m["symbols"], "paint_image": {}}})
        assert map_notes.extras_off(m) == [f"{extra} was not found: {map_notes.EXTRAS[extra]}. The map is made without it."]
        assert ("field:" + extra, "the constructors' layout: 0 places") in allmaps._errors_in(os.path.join(d, "scratch"), "warnings")
    for bad in [("fields", "no settings table"), ("rail_list", "two places")]:
        with tempfile.TemporaryDirectory() as d, scanners(d, fields=fields, errors=[(extra, "gone"), bad]):
            with pytest.raises(RuntimeError, match=f"{bad[0]}: {bad[1]}"):
                mp.make_map(stock_folder(d), "stable", "0.36.0", os.path.join(d, "out"), "linux", "x64")


def test_stock_folder_must_name_the_build():
    with tempfile.TemporaryDirectory() as d, scanners(d):
        stock = os.path.join(d, "discord-phoenix")
        write(os.path.join(stock, "bin", "discord-phoenix"), make_elf())
        with pytest.raises(ValueError, match="phoenix-<build>"):
            mp.make_map(stock, "stable", "0.36.0", os.path.join(d, "out"), "linux", "x64")


# --- the map in linux.py

def test_linux_py_accepts_the_signed_map():
    """A map the adapter made, signed with a made-up key, is the one linux.py's map path takes
    for that binary (and only that binary)."""
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "patcher"))
    import linux
    import map_pubkey
    seed = bytes(range(32))
    pub = base64.b64encode(ed25519.public_key(seed)).decode()
    saved = (map_pubkey.PUBLIC_KEY, platform.machine, os.environ.get("CINDER_MAP_URL"))
    with tempfile.TemporaryDirectory() as d, scanners(d):
        stock = stock_folder(d)
        path, _ = mp.make_map(stock, "stable", "0.36.0", os.path.join(d, "out"), "linux", "x64")
        signed = mp.sign_file(path, base64.b64encode(seed).decode(), pub, unchecked=True)
        root = os.path.join(d, "data")
        write(os.path.join(root, "maps", NAME), open(path, "rb").read())
        binary = os.path.join(stock, "bin", "discord-phoenix")
        try:
            map_pubkey.PUBLIC_KEY = pub
            platform.machine = lambda: "x86_64"
            os.environ.pop("CINDER_MAP_URL", None)
            got = linux.map_symbols(binary, linux.sha256_file(binary), root)
            assert got == {"version": "linux-" + linux.sha256_file(binary)[:12],
                           "symbols": {n: {"rva": int(s["rva"], 16), "head": s["head"]}
                                       for n, s in signed["symbols"].items()},
                           "fields": signed["fields"]}
            assert linux.PATCH_SOURCE[0].startswith("Cinder used the signed patch map")
            other = stock_folder(os.path.join(d, "other"), make_elf(code=CODE[:-1] + b"\xcc"))
            other_bin = os.path.join(other, "bin", "discord-phoenix")
            assert linux.map_symbols(other_bin, linux.sha256_file(other_bin), root) is None
            map_pubkey.PUBLIC_KEY = base64.b64encode(ed25519.public_key(b"\1" * 32)).decode()
            assert linux.map_symbols(binary, linux.sha256_file(binary), root) is None   # not our key
        finally:
            map_pubkey.PUBLIC_KEY, platform.machine = saved[:2]
            if saved[2] is not None:
                os.environ["CINDER_MAP_URL"] = saved[2]


# --- fetch

def test_fetch_makes_the_linux_map():
    brotli = pytest.importorskip("brotli")
    packed = brotli.compress(tar_of([("files/bin/discord-phoenix", make_elf(), tarfile.REGTYPE, ""),
                                     ("files/lib/discord-phoenix/libx.so", b"lib", tarfile.REGTYPE, "")]))
    builds = [{"channel": "stable", "platform": "linux", "arch": a, "build": "2.0.101989",
               "package_sha256": hashlib.sha256(packed).hexdigest(), "url": "x", "deltas": []}
              for a in ("x64", "arm64")]

    def download(b, folder):
        p = os.path.join(folder, "x.distro")
        write(p, packed)
        return p

    with tempfile.TemporaryDirectory() as d, scanners(d):
        out, work = os.path.join(d, "out"), os.path.join(d, "work")
        done = dict(mp.fetch(out, work, ("stable",), "0.36.0", lambda c, p, a: (builds, []), download,
                             platforms=("linux",), arches=("x64", "arm64")))
        assert done[NAME] == "verified-static"
        assert done["stable-linux-arm64-2.0.101989.json"].startswith("not scannable: linux arm64")
        (run, _), = mp.ownfolder.runs(work, "run")
        stock = os.path.join(run, NAME[:-len(".json")], "stock", "Discord", "phoenix-2.0.101989")
        assert os.listdir(stock) == ["bin"] and os.listdir(os.path.join(stock, "bin")) == ["discord-phoenix"]
        index = json.load(open(os.path.join(out, "index.json")))
        assert [(x["name"], x["status"]) for x in index["maps"]] == [(NAME, "verified-static")]
