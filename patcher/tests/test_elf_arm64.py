"""patcher/elf_arm64.py on a made-up arm64 ELF (no Discord bytes): python -m pytest patcher/tests/test_elf_arm64.py"""
import os
import struct
import sys

import pytest

pytest.importorskip("numpy")
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import elf_arm64 as E  # noqa: E402
import macho as M  # noqa: E402

PATH = b"src/lib/thing.rs"
NOP, RET = 0xD503201F, 0xD65F03C0


def adrp(rd, pc, target):
    imm = ((target & ~0xFFF) - (pc & ~0xFFF)) >> 12
    return 0x90000000 | ((imm & 3) << 29) | (((imm >> 2) & 0x7FFFF) << 5) | rd


def add(rd, rn, imm12):
    return 0x91000000 | (imm12 << 10) | (rn << 5) | rd


def sleb(v):
    out = bytearray()
    while True:
        b = v & 0x7F
        v >>= 7
        if (v == 0 and not b & 0x40) or (v == -1 and b & 0x40):
            return bytes(out + bytes([b]))
        out.append(b | 0x80)


def eh_frame(va, funcs):
    """A CIE ("zR", pcrel sdata4) and one FDE per (start, size)."""
    cie = struct.pack("<IB", 0, 1) + b"zR\0" + bytes([4, 0x78, 30, 1, 0x1B])
    cie += b"\0" * (-(len(cie) + 4) % 8)
    out = struct.pack("<I", len(cie)) + cie
    for start, size in funcs:
        pos = len(out)
        body = struct.pack("<I", pos + 4)            # back to the CIE at 0
        body += struct.pack("<ii", start - (va + pos + 8), size) + b"\0"
        body += b"\0" * (-(len(body) + 4) % 8)
        out += struct.pack("<I", len(body)) + body
    return out + b"\0" * 4


def make_lib(reloc="rela"):
    """.text: f0 at 0x1000 references "hello" (ADRP+ADD), f1 at 0x1010 the panic Location at
    0x3000, whose file pointer (0 on disk) a relative relocation sets to PATH."""
    secs = {}
    text = struct.pack("<4I", adrp(0, 0x1000, 0x2010), add(0, 0, 0x10), NOP, RET)
    text += struct.pack("<4I", adrp(1, 0x1010, 0x3000), add(1, 1, 0), NOP, RET)
    secs[".text"] = (0x1000, 1, text)
    secs[".rodata"] = (0x2000, 1, PATH + b"hello world\0")
    secs[".data.rel.ro"] = (0x3000, 1, struct.pack("<QQII", 0, len(PATH), 7, 9))
    if reloc == "rela":
        secs[".rela.dyn"] = (0x4000, E.SHT_RELA, struct.pack("<QQq", 0x3000, E.R_AARCH64_RELATIVE, 0x2000))
    elif reloc == "aps2":
        stream = b"APS2" + sleb(1) + sleb(0x2FF8) + sleb(1) + sleb(1 | 2 | 8) + sleb(8) + sleb(E.R_AARCH64_RELATIVE) + sleb(0x2000)
        secs[".rela.dyn"] = (0x4000, E.SHT_ANDROID_RELA, stream)
    secs[".eh_frame"] = (0x5000, 1, eh_frame(0x5000, [(0x1000, 0x10), (0x1010, 0x10)]))
    names = b"\0" + b"\0".join(n.encode() for n in secs) + b"\0.shstrtab\0"
    size = 0x7000
    raw = bytearray(size)
    for _, (va, _t, data) in secs.items():
        if reloc == "relr" and va == 0x3000:
            data = struct.pack("<QQII", 0x2000, len(PATH), 7, 9)   # RELR: the addend is in place
        raw[va:va + len(data)] = data
    if reloc == "relr":
        secs[".relr.dyn"] = (0x4800, E.SHT_RELR, struct.pack("<Q", 0x3000))
        raw[0x4800:0x4808] = secs[".relr.dyn"][2]
        names = b"\0" + b"\0".join(n.encode() for n in secs) + b"\0.shstrtab\0"
    raw[0x6000:0x6000 + len(names)] = names
    shoff = len(raw)
    headers = [bytes(64)]
    for n, (va, t, data) in secs.items():
        headers.append(struct.pack("<IIQQQQIIQQ", names.index(b"\0" + n.encode() + b"\0") + 1, t, 2, va, va, len(data), 0, 0, 8, 0))
    headers.append(struct.pack("<IIQQQQIIQQ", names.index(b"\0.shstrtab\0") + 1, 3, 0, 0, 0x6000, len(names), 0, 0, 1, 0))
    raw += b"".join(headers)
    raw[0:16] = b"\x7fELF\x02\x01\x01" + bytes(9)
    struct.pack_into("<HHIQQQIHHHHHH", raw, 16, 3, 183, 1, 0, 0x40, shoff, 0, 64, 56, 1, 64, len(headers), len(headers) - 1)
    struct.pack_into("<IIQQQQQQ", raw, 0x40, 1, 5, 0, 0, 0, size, size, 0x1000)
    return bytes(raw)


@pytest.mark.parametrize("reloc", ["rela", "aps2", "relr"])
def test_image(tmp_path, reloc):
    p = tmp_path / "libapp.so"
    p.write_bytes(make_lib(reloc))
    img = E.ElfArm64Image(str(p))
    assert img.func_of(0x1004) == (0x1000, 0x1010) and img.func_of(0x1018) == (0x1010, 0x1020)
    (hello,) = img.strings("hello")
    assert hello == 0x2010 and img.refs(hello) == [0x1000]
    assert img.relative_relocs() == {0x3000: 0x2000}
    assert M.location_funcs_any(img, PATH.decode()) == {0x1010}
    assert img.rva_to_off(0x1010) == 0x1010
    with pytest.raises(M.MachOError):
        img.func_of(0x10)


def test_aps2_groups():
    stream = (b"APS2" + sleb(3) + sleb(0x100) + sleb(2) + sleb(1 | 2 | 8) + sleb(8) + sleb(1027) + sleb(5) + sleb(-2)
              + sleb(1) + sleb(0) + sleb(0x40) + sleb(257))
    assert E.unpack_aps2(stream) == [(0x108, 1027, 5), (0x110, 1027, 3), (0x150, 257, 0)]
    with pytest.raises(E.ElfError):
        E.unpack_aps2(b"APS1")


def test_relr():
    assert E.unpack_relr(struct.pack("<QQ", 0x1000, 0b1011)) == [0x1000, 0x1008, 0x1018]


def test_not_arm64(tmp_path):
    p = tmp_path / "x.so"
    data = bytearray(make_lib())
    struct.pack_into("<H", data, 18, 62)          # EM_X86_64
    p.write_bytes(data)
    with pytest.raises(E.ElfError):
        E.ElfArm64Image(str(p))
