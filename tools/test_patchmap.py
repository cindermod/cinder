"""Tests for tools/patchmap.py on small made-up files: python -m pytest tools/test_patchmap.py"""
import hashlib
import json
import os
import struct
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import patchmap as pm  # noqa: E402

HEAD = bytes.fromhex("4157415641554154565755534881ecc8")


def make_pe(text=b""):
    """A minimal PE: headers in the first 0x200 bytes, one .text section at RVA 0x1000, file 0x200."""
    raw = bytearray(0x200)
    raw[0:2] = b"MZ"
    struct.pack_into("<I", raw, 0x3C, 0x40)
    raw[0x40:0x44] = b"PE\0\0"
    struct.pack_into("<HHIIIHH", raw, 0x44, 0x8664, 1, 0, 0, 0, 0xF0, 0x22)   # SizeOfOptionalHeader 0xF0
    sec = 0x40 + 24 + 0xF0
    body = bytes(text).ljust(0x200, b"\xcc")
    struct.pack_into("<8sIIIIIIHHI", raw, sec, b".text", len(body), 0x1000, len(body), 0x200, 0, 0, 0, 0, 0)
    return bytes(raw) + body


def make_elf(text):
    """A minimal ELF64 with one PT_LOAD: vaddr 0x401000 at file offset 0x1000."""
    raw = bytearray(0x1000)
    raw[0:4] = b"\x7fELF"
    raw[4] = 2
    struct.pack_into("<Q", raw, 0x20, 0x40)            # e_phoff
    struct.pack_into("<HH", raw, 0x36, 56, 1)          # e_phentsize, e_phnum
    struct.pack_into("<IIQQQQQQ", raw, 0x40, 1, 5, 0x1000, 0x401000, 0x401000, len(text), len(text), 0x1000)
    return bytes(raw) + text


def sha(b):
    return hashlib.sha256(b).hexdigest()


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)


def patched_folder(d):
    """A patcher output folder: a patched Discord.exe and a DLL, build.json and vp-symbols.json."""
    stock = make_pe(b"\x90" * 0x40 + HEAD)
    patched = bytearray(stock)
    patched[0x200 + 0x10:0x200 + 0x13] = b"\xb0\x01\xc3"      # an edit at RVA 0x1010
    dll = b"dll bytes"
    write(os.path.join(d, "Discord.exe"), bytes(patched))
    write(os.path.join(d, "modules", "clips", "clips.exe"), dll)
    info = {
        "version": "phoenix-2.0.101989", "status": "ok",
        "sources": {"Discord.exe": sha(stock), "modules\\clips\\clips.exe": sha(dll)},
        "edits": [{"file": "Discord.exe", "patch": "gate", "rva": "0x1010", "old": "909090", "new": "b001c3", "why": "x"}],
        "symbols": {"gateway_peek": {"rva": "0x1040", "head": HEAD.hex()}},
        "warnings": [{"patch": "symbol:menu_user_kind_build", "error": "not found"},
                     {"patch": "app-access", "error": "soft"}],
        "errors": [],
    }
    write(os.path.join(d, "build.json"), json.dumps(info).encode())
    vp = {"version": "phoenix-2.0.101989", "symbols": {"gateway_peek": {"rva": 0x1040, "head": HEAD.hex()}},
          "fields": {"row_message_id": 2040}}
    write(os.path.join(d, "vp-symbols.json"), json.dumps(vp).encode())
    return stock, bytes(patched), dll


def test_canonical_json():
    assert pm.canonical_json({"b": 1, "a": [1, {"d": None, "c": "é"}]}) == '{"a":[1,{"c":"é","d":null}],"b":1}'.encode()
    m = {"format": 1, "signature": "ed25519:x", "status": "supported"}
    assert pm.signing_bytes(m) == b'{"format":1,"status":"supported"}'
    assert pm.signing_bytes(m) == pm.signing_bytes({**m, "signature": None})


def test_sections():
    pe = make_pe(HEAD)
    with tempfile.TemporaryDirectory() as d:
        write(os.path.join(d, "a.exe"), pe)
        write(os.path.join(d, "a.elf"), make_elf(HEAD))
        write(os.path.join(d, "a.txt"), b"hello")
        write(os.path.join(d, "cut.exe"), b"MZ cut")
        secs = pm.read_sections(os.path.join(d, "a.exe"))
        assert secs == [(0x1000, 0x200, 0x200, 0x200)]
        assert pm.rva_to_offset(secs, 0x1010) == 0x210
        assert pm.rva_to_offset(secs, 0x2000) is None and pm.rva_to_offset(secs, 0x10) is None
        elf = pm.read_sections(os.path.join(d, "a.elf"))
        assert pm.rva_to_offset(elf, 0x401000) == 0x1000
        for bad in ("a.txt", "cut.exe"):
            try:
                pm.read_sections(os.path.join(d, bad))
                assert False
            except ValueError:
                pass


def test_build_map():
    with tempfile.TemporaryDirectory() as d:
        stock, patched, dll = patched_folder(d)
        m = pm.build_map(d, "win", "x64", "stable", "0.36.0")
        assert m["format"] == 1 and m["status"] == "experimental" and m["signature"] is None
        assert m["discord"] == {"build": "2.0.101989", "platform": "win", "arch": "x64", "channel": "stable"}
        assert m["cinder_min"] == "0.36.0"
        assert m["files"] == {"Discord.exe": {"stock_sha256": sha(stock), "patched_sha256": sha(patched)},
                              "modules/clips/clips.exe": {"stock_sha256": sha(dll), "patched_sha256": sha(dll)}}
        assert m["edits"] == [{"file": "Discord.exe", "patch": "gate", "rva": "0x1010", "offset": "0x210",
                               "old": "909090", "new": "b001c3"}]
        assert m["symbols"] == {"gateway_peek": {"rva": "0x1040", "head": HEAD.hex()}}
        assert m["fields"] == {"row_message_id": 2040}
        assert m["missing"] == ["menu_user_kind_build"]
        assert m["checks"] == {}
        m = pm.build_map(d, "win", "x64", "canary", "0.36.0", "supported", {"scans": "65/65"})
        assert m["status"] == "supported" and m["checks"] == {"scans": "65/65"}
        json.loads(pm.canonical_json(m))          # it is plain JSON
        info = json.load(open(os.path.join(d, "build.json")))
        write(os.path.join(d, "build.json"), json.dumps({**info, "status": "failed"}).encode())
        try:
            pm.build_map(d, "win", "x64", "stable", "0.36.0")
            assert False, "a failed build makes no map"
        except ValueError as e:
            assert "failed" in str(e)


def test_verify():
    with tempfile.TemporaryDirectory() as d:
        stock, patched, dll = patched_folder(d)
        m = pm.build_map(d, "win", "x64", "stable", "0.36.0")
        inst = os.path.join(d, "install")
        write(os.path.join(inst, "Discord.exe"), patched)
        write(os.path.join(inst, "modules", "clips", "clips.exe"), dll)
        assert pm.verify(m, inst) == ([], {"Discord.exe": "patched", "modules/clips/clips.exe": "stock"})
        write(os.path.join(inst, "Discord.exe"), stock)           # a stock install matches too
        assert pm.verify(m, inst)[0] == []
        assert pm.verify(m, inst)[1]["Discord.exe"] == "stock"
        other = bytearray(stock)
        other[0x200 + 0x40] = 0x55                                  # another build: hash and head differ
        write(os.path.join(inst, "Discord.exe"), bytes(other))
        problems, _ = pm.verify(m, inst)
        assert any("neither the stock nor the patched" in p for p in problems)
        assert any(p.startswith("symbol gateway_peek: bytes at 0x1040") for p in problems)
        bad = {**m, "symbols": {"x": {"rva": "0x9000", "head": "90"}}}
        write(os.path.join(inst, "Discord.exe"), stock)
        assert pm.verify(bad, inst)[0] == ["symbol x: rva 0x9000 is not in Discord.exe"]
        os.remove(os.path.join(inst, "modules", "clips", "clips.exe"))
        assert pm.verify(m, inst)[0] == ["modules/clips/clips.exe: missing"]
        assert pm.verify({**m, "format": 2}, inst)[0] == ["unknown map format 2"]


def test_cli():
    with tempfile.TemporaryDirectory() as d:
        _, patched, dll = patched_folder(d)
        out = os.path.join(d, "map.json")
        assert pm.main(["build", d, "--platform", "win", "--arch", "x64", "--channel", "stable",
                        "--cinder-min", "0.36.0", "-o", out]) == 0
        assert pm.main(["verify", out, d]) == 0
        write(os.path.join(d, "Discord.exe"), b"MZ broken")
        assert pm.main(["verify", out, d]) == 1


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
