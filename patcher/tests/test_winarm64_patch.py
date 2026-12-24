"""patcher/winarm64_patch.py (the win arm64 entry loader and crash-reports-off) on a made-up ARM64
PE (no Discord bytes): python -m pytest patcher/tests/test_winarm64_patch.py"""
import os
import re
import struct
import sys

import pytest

pytest.importorskip("numpy")
pytest.importorskip("capstone")
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import macho as M  # noqa: E402
import mapapply  # noqa: E402
import pe_arm64 as P  # noqa: E402
import winarm64_patch as W  # noqa: E402

BASE = 0x140000000
NOP, RET, PAC, AUT = 0xD503201F, 0xD65F03C0, 0xD503237F, 0xD50323FF
STP, MOV, LDP = 0xA9BF7BFD, 0x910003FD, 0xA8C17BFD
CMN_X8_1 = 0xB100051F
NODSN = b"no DSN in this build"
CERT = b"\x30\x82" + bytes(range(46))


def bl(pc, t):
    return 0x94000000 | (((t - pc) >> 2) & 0x3FFFFFF)


def beq(pc, t):
    return 0x54000000 | ((((t - pc) >> 2) & 0x7FFFF) << 5)


def entry_words(pac=True):
    at = 0x100C if pac else 0x1008
    body = [STP, MOV, bl(at, 0x1020), bl(at + 4, 0x1030), LDP]
    return [PAC] + body + [AUT, RET] if pac else body + [RET, NOP, NOP]


def text(pac=True):
    return (entry_words(pac)
            + [0x52800020, RET, NOP, NOP]                                    # 0x1020 cookie init
            + [RET, NOP, NOP, NOP]                                           # 0x1030 main
            + [CMN_X8_1, beq(0x1044, 0x1050), RET, NOP,                      # 0x1040 the crash gate
               W.adrp(0, 0x1050, 0x2000), W.add_lo12(0, 0, 0x2000), RET, NOP])


def rdata(load_ex=True):
    r = bytearray(0x400)
    r[0:len(NODSN)] = NODSN
    struct.pack_into("<IIIII", r, 0x100, 0x2180, 0, 0, 0x2200, 0x2300)    # one import descriptor
    names = [0x2210, 0x2230 if load_ex else 0x2250]
    struct.pack_into("<QQQ", r, 0x180, *names, 0)
    struct.pack_into("<QQQ", r, 0x300, *names, 0)                         # the IAT
    r[0x200:0x20D] = b"KERNEL32.dll\0"
    r[0x210:0x220] = b"\0\0LoadLibraryW\0"
    r[0x230:0x242] = b"\0\0LoadLibraryExW\0"
    r[0x250:0x25E] = b"\0\0GetVersion\0"
    return bytes(r)


def make_pe(words=None, rd=None, cert=CERT, nsec_extra=0):
    words = text() if words is None else words
    t = struct.pack(f"<{len(words)}I", *words)
    rd = rdata() if rd is None else rd
    pdata = struct.pack("<8I", 0x1000, 1 | (8 << 2), 0x1020, 1 | (4 << 2), 0x1030, 1 | (4 << 2), 0x1040, 1 | (8 << 2))
    secs = [(".text", 0x1000, t, 0x60000020), (".rdata", 0x2000, rd, 0x40000040), (".pdata", 0x3000, pdata, 0x40000040)]
    secs += [(f".x{k}", 0x4000 + 0x1000 * k, b"\0" * 0x10, 0x40000040) for k in range(nsec_extra)]
    size = max(va + len(body) for _, va, body, _ in secs)
    raw = bytearray(size + (-size % 0x200))
    raw[0:2] = b"MZ"
    struct.pack_into("<I", raw, 0x3C, 0x40)
    raw[0x40:0x44] = b"PE\0\0"
    optsz = 240
    struct.pack_into("<HHIIIHH", raw, 0x44, P.IMAGE_FILE_MACHINE_ARM64, len(secs), 0, 0, 0, optsz, 0x22)
    opt = 0x58
    struct.pack_into("<H", raw, opt, P.PE32_PLUS)
    struct.pack_into("<I", raw, opt + 16, 0x1000)
    struct.pack_into("<Q", raw, opt + 24, BASE)
    struct.pack_into("<II", raw, opt + 32, 0x1000, 0x200)
    struct.pack_into("<II", raw, opt + 56, size + (-size % 0x1000), 0x400)  # SizeOfImage, SizeOfHeaders
    struct.pack_into("<I", raw, opt + 64, 0x1234)                           # CheckSum
    struct.pack_into("<I", raw, opt + 108, 16)
    struct.pack_into("<II", raw, opt + 112 + 8 * 1, 0x2100, 40)
    struct.pack_into("<II", raw, opt + 112 + 8 * P.DIR_EXCEPTION, 0x3000, len(pdata))
    st = opt + optsz
    for k, (name, va, body, chars) in enumerate(secs):
        struct.pack_into("<8sIIIIIIHHI", raw, st + 40 * k, name.encode(), len(body), va, len(body), va, 0, 0, 0, 0, chars)
        raw[va:va + len(body)] = body
    if cert:
        struct.pack_into("<II", raw, opt + 112 + 8 * 4, len(raw), len(cert))
        raw += cert
    return bytes(raw)


def image(data=None):
    return P.PeArm64Image("Discord.exe", make_pe() if data is None else data)


def resolve(ins):
    """{index of each blr/br/ldr: the address x16 (or x0) holds}: adrp + add/ldr pairs."""
    out, page = {}, {}
    for k, x in enumerate(ins):
        m = re.match(r"^(x\d+), #(0x[0-9a-f]+)$", x.op_str)
        if x.mnemonic == "adrp" and m:
            page[m.group(1)] = int(m.group(2), 16)
        elif x.mnemonic == "add" and (m := re.match(r"^(x\d+), (x\d+), #(0x[0-9a-f]+)$", x.op_str)):
            out[k] = page[m.group(2)] + int(m.group(3), 16)
        elif x.mnemonic == "ldr" and (m := re.match(r"^(x\d+), \[(x\d+), #(0x[0-9a-f]+)\]$", x.op_str)):
            out[k] = ("slot", page[m.group(2)] + int(m.group(3), 16))
    return out


def test_imports():
    img = image()
    assert W.import_slots(img, "kernel32.dll") == {"LoadLibraryW": 0x2300, "LoadLibraryExW": 0x2308}
    assert W.import_slots(img, "user32.dll") == {}


def test_crash_reports_off():
    img = image()
    (e,) = W.crash_reports_off(img)
    assert e[0] == 0x1044 and e[1] == struct.pack("<I", beq(0x1044, 0x1050))
    ins = list(img.cs.disasm(e[2], 0x1044))
    assert (ins[0].mnemonic, ins[0].op_str) == ("b", "#0x1050")
    with pytest.raises(W.PatchError):
        W.crash_reports_off(img, [0x1040])                          # a cmn, not a b.eq


@pytest.mark.parametrize("pac", [True, False])
def test_entry_loader(pac):
    stock = make_pe(text(pac))
    img = image(stock)
    at, cookie, main = W.entry_shape(img)
    assert (at, cookie, main) == (0x100C if pac else 0x1008, 0x1020, 0x1030)
    es = W.edits(img)
    kinds = [e.get("kind") for e in es]
    assert kinds[0] is None and es[0]["patch"] == "crash-reports-off"
    assert "strip_cert" in kinds and kinds[-1] == "append_section"
    sec = es[-1]
    va, raw_off = int(sec["rva"], 16), int(sec["offset"], 16)
    assert va == 0x4000 and va % 0x1000 == 0 and raw_off == 0x3200
    patched = mapapply.apply_file(stock, es)
    assert len(patched) == raw_off + sec["raw_size"]
    out = image(patched)
    assert list(out.pe_secs)[-1] == ".vpload" and out.pe_secs[".vpload"][:3] == (0x4000, len(bytes.fromhex(sec["body"])), raw_off)
    assert out.dirs[4] == (0, 0)
    opt = out.opt_off
    assert struct.unpack_from("<I", patched, opt + 64)[0] == 0                          # CheckSum
    assert struct.unpack_from("<I", patched, opt + 56)[0] == 0x5000                     # SizeOfImage
    assert struct.unpack_from("<I", patched, opt + 16)[0] == 0x1000                     # entry unchanged
    # the entry: adrp x16, .vpload; blr x16
    ent = list(out.cs.disasm(patched[at:at + 8], at))
    assert [(x.mnemonic, x.op_str) for x in ent] == [("adrp", "x16, #0x4000"), ("blr", "x16")]
    # the stub: cookie, LoadLibraryExW(L"cindercore.dll", 0, 0x200), then a tail branch to main
    body = bytes.fromhex(sec["body"])
    ins = list(out.cs.disasm(body[:0x40], va))
    ops = [(x.mnemonic, x.op_str) for x in ins]
    assert ops[:2] == [("stp", "x29, x30, [sp, #-0x10]!"), ("mov", "x29, sp")]
    r = resolve(ins)
    calls = [k for k, (m, _) in enumerate(ops) if m in ("blr", "br")]
    assert [m for m, _ in (ops[k] for k in calls)] == ["blr", "blr", "br"]
    assert r[calls[0] - 1] == cookie and r[calls[1] - 1] == ("slot", 0x2308) and r[calls[2] - 1] == main
    name = r[ops.index(("mov", "x1, xzr")) - 1]
    assert body[name - va:name - va + 30] == "cindercore.dll".encode("utf-16-le") + b"\0\0"
    assert ("mov", "w2, #0x200") in ops and ops[calls[1] + 1] == ("ldp", "x29, x30, [sp], #0x10")


def test_write_patched(tmp_path):
    stock = make_pe()
    src, dst = tmp_path / "Discord.exe", tmp_path / "out.exe"
    src.write_bytes(stock)
    es = W.edits(image(stock))
    W.write_patched(str(src), str(dst), es, chunk=0x300)
    assert dst.read_bytes() == mapapply.apply_file(stock, es)


def test_unsigned_file():
    stock = make_pe(cert=b"")
    es = W.edits(image(stock))
    assert "strip_cert" not in [e.get("kind") for e in es]
    assert int(es[-1]["offset"], 16) == len(stock)
    assert image(mapapply.apply_file(stock, es)).pe_secs[".vpload"][0] == 0x4000


def test_refusals():
    words = text()
    words[4] = bl(0x1010, 0x1030) & ~0x80000000                      # bl main -> b main
    with pytest.raises(W.PatchError, match="entry shape"):
        W.entry_loader(image(make_pe(words)))
    with pytest.raises(W.PatchError, match="LoadLibraryExW"):
        W.entry_loader(image(make_pe(rd=rdata(load_ex=False))))
    with pytest.raises(W.PatchError, match="no room"):
        W.entry_loader(image(make_pe(nsec_extra=17)))                # 20 headers fill 0x148..0x3e8
    with pytest.raises(W.PatchError, match="out of reach"):
        W.b(0, 1 << 28)
    with pytest.raises(W.PatchError, match="aligned"):
        W.ldr_lo12(16, 16, 0x2304)


def test_fuzzed_headers_fail_cleanly():
    import random
    rnd = random.Random(7)
    stock = make_pe()
    for _ in range(300):
        d = bytearray(stock)
        for _ in range(rnd.randint(1, 6)):
            k = rnd.randrange(0, 0x400) if rnd.random() < 0.6 else rnd.randrange(0x2000, 0x2400)
            d[k] = rnd.randrange(256)
        try:
            W.edits(image(bytes(d)))
        except M.MachOError:                                          # PeError and the finders' errors
            pass
