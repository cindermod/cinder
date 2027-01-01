"""Tests for tools/patchmap.py on small made-up files: python -m pytest tools/test_patchmap.py"""
import testguard
testguard.start_alone()   # before the code under test works out its paths
import hashlib
import json
import os
import struct
import sys
import tempfile
import time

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
        assert pm.rva_to_offset(secs, 0x2000) is None and pm.rva_to_offset(secs, 0x10) == 0x10   # headers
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
        assert abs(m["made"] - time.time()) < 60
        assert m["checks"] == {}
        m = pm.build_map(d, "win", "x64", "canary", "0.36.0", "supported", {"scans": "65/65"})
        assert m["status"] == "supported" and m["checks"] == {"scans": "65/65"}
        json.loads(pm.canonical_json(m))          # it is plain JSON
        assert "removed" not in m
        m = pm.build_map(d, "win", "x64", "stable", "0.36.0", removed=["gateway_peek", "row_message_id", "menu_user_kind_build"])
        assert m["symbols"] == {} and m["fields"] == {} and m["missing"] == ["gateway_peek", "menu_user_kind_build"]
        assert m["removed"] == ["gateway_peek", "menu_user_kind_build", "row_message_id"]
        try:
            pm.build_map(d, "win", "x64", "stable", "0.36.0", removed=["not_there"])
            assert False, "only what is there can be removed"
        except ValueError as e:
            assert "not_there" in str(e)
        # what the map before removed stays removed, also what this scan didn't find or report at all
        last = {"removed": ["gateway_peek", "old_field", "old_symbol"], "missing": ["gateway_peek", "old_symbol", "other"]}
        m = pm.build_map(d, "win", "x64", "stable", "0.36.0", removed=["row_message_id"], earlier=last)
        assert m["removed"] == ["gateway_peek", "old_field", "old_symbol", "row_message_id"] and m["symbols"] == m["fields"] == {}
        assert m["missing"] == ["gateway_peek", "menu_user_kind_build", "old_symbol"]
        assert "removed" not in pm.build_map(d, "win", "x64", "stable", "0.36.0", earlier={"missing": ["gateway_peek"]})
        # with a reason: a helper isn't missing; what was removed is, whatever could stand in for it
        info = json.load(open(os.path.join(d, "build.json")))
        write(os.path.join(d, "build.json"), json.dumps({**info, "warnings": [*info["warnings"], {"patch": "symbol:ui_aux_1f", "error": "x"}]}).encode())
        m = pm.build_map(d, "win", "x64", "stable", "0.36.0")
        assert m["missing"] == ["menu_user_kind_build"] and m["not_in_this_build"] == {"ui_aux_1f": pm.map_notes.HELPER}
        assert list(m)[list(m).index("missing") + 1] == "not_in_this_build"
        text = pm.debug_jsonc(m, "x.json", info)
        assert json.loads("\n".join(line.split("  // ")[0] for line in text.split("\n")[1:])) == m
        # a name that another one stands in for has no warning, only the scan's list has it: the map says so, too
        row = {"ui_switch_row": {"rva": "0x1040", "head": HEAD.hex()}}
        lacks = [{"id": n, "what": "x", "optional": True, "why": "not found"} for n in ("menu_user_kind_build", "ui_child_switch", "gateway_peek")]
        vp = json.load(open(os.path.join(d, "vp-symbols.json")))
        write(os.path.join(d, "vp-symbols.json"), json.dumps({**vp, "symbols": {**vp["symbols"], **row}}).encode())
        write(os.path.join(d, "build.json"), json.dumps({**info, "scan": {"missing": lacks}}).encode())
        m = pm.build_map(d, "win", "x64", "stable", "0.36.0")
        assert m["missing"] == ["menu_user_kind_build"] and m["not_in_this_build"] == {"ui_child_switch": "Cinder uses ui_switch_row instead"}
        assert "ui_child_switch" not in pm.mapapply.not_looked_for(m)
        write(os.path.join(d, "vp-symbols.json"), json.dumps(vp).encode())
        assert pm.build_map(d, "win", "x64", "stable", "0.36.0")["missing"] == ["menu_user_kind_build", "ui_child_switch"]
        write(os.path.join(d, "build.json"), json.dumps({**info, "warnings": [*info["warnings"], {"patch": "symbol:ui_aux_1f", "error": "x"}]}).encode())
        last = {"removed": ["ui_aux_1f"], "missing": [], "not_in_this_build": {"ui_aux_1f": "x"}}
        again = pm.build_map(d, "win", "x64", "stable", "0.36.0", earlier=last)
        assert again["missing"] == ["menu_user_kind_build", "ui_aux_1f"] and "not_in_this_build" not in again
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


def test_header_offsets():
    secs = [(0x1000, 0x200, 0x200, 0x200)]
    assert pm.rva_to_offset(secs, 0x80) == 0x80          # PE headers map 1:1
    assert pm.rva_to_offset(secs, 0x200) is None         # past the headers' file bytes


def loader_edits(stock):
    """Edits like add_entry_loader records: a certificate at the end, header and tail jmp byte edits, a
    new section."""
    cert_off = len(stock) - 0x40
    return [
        {"file": "Discord.exe", "patch": "entry-loader", "kind": "strip_cert", "offset": hex(cert_off), "size": 0x40,
         "file_size": len(stock), "blob_sha256": sha(stock[cert_off:])},
        {"file": "Discord.exe", "patch": "entry-loader", "rva": "0x46", "offset": "0x46", "old": "0100", "new": "0200"},
        {"file": "Discord.exe", "patch": "entry-loader", "rva": "0x1000", "offset": "0x200", "old": "9090909090",
         "new": "e9fb0f0000"},
        {"file": "Discord.exe", "patch": "entry-loader", "kind": "append_section", "name": ".vpload", "rva": "0x2000",
         "offset": hex(cert_off + 0x10), "raw_size": 0x20, "characteristics": "0x60000060", "body": "4883ec28c3"},
    ]


def test_apply_file():
    stock = make_pe(b"\x90" * 0x40) + b"C" * 0x40            # a 0x40-byte "certificate" at the end
    edits = loader_edits(stock)
    out = pm.apply_file(stock, edits)
    cert_off = len(stock) - 0x40
    assert len(out) == cert_off + 0x10 + 0x20
    assert out[0x46:0x48] == b"\x02\x00" and out[0x200:0x205] == bytes.fromhex("e9fb0f0000")
    assert out[cert_off:cert_off + 0x10] == bytes(0x10)
    assert out[cert_off + 0x10:] == bytes.fromhex("4883ec28c3") + bytes(0x20 - 5)
    assert out[0x205:cert_off] == stock[0x205:cert_off]
    for bad in ({**edits[0], "blob_sha256": "0" * 64}, {**edits[1], "old": "ffff"}):
        try:
            pm.apply_file(stock, [bad] + edits[2:])
            assert False, bad
        except ValueError:
            pass
    try:
        pm.apply_file(stock, [{"kind": "mystery"}])
        assert False
    except ValueError:
        pass


def test_build_keeps_non_byte_edits():
    with tempfile.TemporaryDirectory() as d:
        patched_folder(d)
        info = json.load(open(os.path.join(d, "build.json")))
        extra = [{**e, "why": "x"} for e in loader_edits(b"\0" * 0x400) if "kind" in e]
        info["edits"] += extra
        write(os.path.join(d, "build.json"), json.dumps(info).encode())
        m = pm.build_map(d, "win", "x64", "stable", "0.36.0")
        kinds = [e for e in m["edits"] if "kind" in e]
        assert kinds == [{k: v for k, v in e.items() if k != "why"} for e in extra]


def test_sign_and_verify_signature():
    import pytest
    nacl_signing = pytest.importorskip("nacl.signing")
    seed = bytes(nacl_signing.SigningKey.generate())         # a made-up key, never the real one
    pub = pm.public_key_of(seed)
    with tempfile.TemporaryDirectory() as d:
        patched_folder(d)
        m = pm.build_map(d, "win", "x64", "stable", "0.36.0")
        signed = pm.sign_map(m, seed)
        assert signed["signature"].startswith("ed25519:") and pm.check_signature(signed, pub)
        assert pm.signing_bytes(signed) == pm.signing_bytes(m)
        assert not pm.check_signature({**signed, "status": "supported"}, pub)         # changed after signing
        assert not pm.check_signature(m, pub)                                         # unsigned
        other = pm.public_key_of(bytes(nacl_signing.SigningKey.generate()))
        assert not pm.check_signature(signed, other)
        assert not pm.check_signature(signed, "")
        # the CLI: key from a file and from the environment
        key = os.path.join(d, "key.b64")
        write(key, __import__("base64").b64encode(seed))
        path = os.path.join(d, "map.json")
        write(path, json.dumps(m).encode())
        assert pm.main(["sign", path, "--key", key, "-o", path + ".signed"]) == 1      # not a map Cinder's tools make
        assert not os.path.exists(path + ".signed")
        assert pm.main(["sign", path, "--key", key, "-o", path + ".signed", "--unchecked"]) == 0
        assert pm.main(["verify-signature", path + ".signed", "--pubkey", pub]) == 0
        assert pm.main(["verify-signature", path, "--pubkey", pub]) == 1
        old = os.environ.get(pm.KEY_ENV)
        os.environ[pm.KEY_ENV] = open(key).read()
        try:
            assert pm.main(["sign", path, "--unchecked"]) == 0
        finally:
            if old is None:
                del os.environ[pm.KEY_ENV]
            else:
                os.environ[pm.KEY_ENV] = old
        assert pm.check_signature(json.load(open(path)), pub)
        assert pm.main(["verify-signature", path]) == 1       # patcher/map_pubkey.py's key didn't sign it
        write(os.path.join(d, "short.b64"), __import__("base64").b64encode(b"short"))
        for bad in (os.path.join(d, "short.b64"), os.path.join(d, "empty")):
            write(os.path.join(d, "empty"), b"")
            try:
                pm.load_signing_key(bad)
                assert False, bad
            except ValueError:
                pass


def test_real_public_key():
    """map_pubkey.PUBLIC_KEY is a 32-byte key, and verify-signature uses it by default: a map signed with
    any other key is refused."""
    import base64
    import pytest
    nacl_signing = pytest.importorskip("nacl.signing")
    import map_pubkey
    assert len(base64.b64decode(map_pubkey.PUBLIC_KEY, validate=True)) == 32
    seed = bytes(nacl_signing.SigningKey.generate())
    assert pm.public_key_of(seed) != map_pubkey.PUBLIC_KEY
    with tempfile.TemporaryDirectory() as d:
        patched_folder(d)
        signed = pm.sign_map(pm.build_map(d, "win", "x64", "stable", "0.36.0"), seed)
        path = os.path.join(d, "map.json")
        write(path, json.dumps(signed).encode())
        assert pm.main(["verify-signature", path, "--pubkey", pm.public_key_of(seed)]) == 0
        assert pm.main(["verify-signature", path]) == 1
        assert not pm.check_signature(signed, map_pubkey.PUBLIC_KEY)


def test_debug_copy():
    """build -o also writes <name>.debug.jsonc: the same data with a comment on every entry."""
    with tempfile.TemporaryDirectory() as d:
        patched_folder(d)
        info = json.load(open(os.path.join(d, "build.json")))
        info["edits"] += [{**e, "why": "x"} for e in loader_edits(b"\0" * 0x400) if "kind" in e]
        write(os.path.join(d, "build.json"), json.dumps(info).encode())
        out = os.path.join(d, "stable-win-x64-2.0.101989.json")
        assert pm.main(["build", d, "--platform", "win", "--arch", "x64", "--channel", "stable",
                        "--cinder-min", "0.36.0", "--checks", '{"by": "a // b \\"q\\""}', "-o", out]) == 0
        dbg = os.path.join(d, "stable-win-x64-2.0.101989.debug.jsonc")
        text = open(dbg, encoding="utf-8").read()
        m = json.load(open(out, encoding="utf-8"))
        assert text.splitlines()[0] == "// Debug copy, not signed: Cinder only uses stable-win-x64-2.0.101989.json"
        assert json.loads(pm.strip_comments(text)) == m        # same data once the comments are gone
        assert m["checks"] == {"by": 'a // b "q"'}               # // inside a string is not a comment
        # every entry line carries a comment
        body = [ln for ln in text.splitlines()[2:-1] if ln.strip() not in ("}", "},", "]", "],")]
        assert body and all("  // " in ln for ln in body), [ln for ln in body if "  // " not in ln]
        assert "row_message_id" in text and "message row render" in text
        assert "[x]" in text                                   # build.json's why per edit
        # signing writes only the .json, never the debug copy
        import pytest
        pytest.importorskip("nacl.signing")
        before = open(dbg, "rb").read()
        key = os.path.join(d, "key")
        with open(key, "w") as f:
            f.write(__import__("base64").b64encode(b"\1" * 32).decode())
        assert pm.main(["sign", out, "--key", key, "--unchecked"]) == 0
        assert open(dbg, "rb").read() == before


def test_debug_cli_and_notes():
    with tempfile.TemporaryDirectory() as d:
        patched_folder(d)
        m = pm.build_map(d, "win", "x64", "stable", "0.36.0")
        src = os.path.join(d, "some.unsigned.json")
        with open(src, "w") as f:
            json.dump(m, f)
        assert pm.main(["debug", src, "--folder", d]) == 0
        text = open(os.path.join(d, "stable-win-x64-2.0.101989.debug.jsonc"), encoding="utf-8").read()
        assert "Cinder only uses stable-win-x64-2.0.101989.json" in text.splitlines()[0]
        assert json.loads(pm.strip_comments(text)) == m
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "patcher"))
    import map_notes
    assert map_notes.field_note("nope", ["a.cpp"]) == "used by: a.cpp"
    assert map_notes.symbol_note("zz_unknown_thing") == "not named in runtime/"
    assert map_notes.symbol_note("menu_role_open", ["ui/x.cpp"]) == "the role menu opener; used by: ui/x.cpp"
    assert "Krisp" in map_notes.edit_note({"patch": "krisp-host-check"})
    assert map_notes.edit_note({"kind": "append_section", "name": ".vpload"}).startswith(".vpload: ")
    uses = map_notes.runtime_uses(pm.RUNTIME_DIR, ["menu_ctx_message"])
    assert "core/context_menu.cpp" in uses["menu_ctx_message"]


if __name__ == "__main__":
    import mapneeds
    mapneeds.NEEDS = {}                     # as conftest.py has it: these maps are made up
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
