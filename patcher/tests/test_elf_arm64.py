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


def make_lib(reloc="rela", extra=()):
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
    for name, va, sh_type, data in extra:                     # (name, address, type, bytes)
        secs[name] = (va, sh_type, data)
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


# --- malformed input: every case fails with ElfError (a ValueError), fast

def _shdr(data, k):
    """File offset of section header k."""
    (shoff,) = struct.unpack_from("<Q", data, 0x28)
    return shoff + 64 * k


def _sec_index(data, name):
    (shoff,) = struct.unpack_from("<Q", data, 0x28)
    shnum, shstrndx = struct.unpack_from("<HH", data, 0x3C)
    so = struct.unpack_from("<Q", data, _shdr(data, shstrndx) + 24)[0]
    for k in range(shnum):
        (n,) = struct.unpack_from("<I", data, _shdr(data, k))
        if data[so + n:data.index(b"\0", so + n)] == name:
            return k
    raise KeyError(name)


def _open(tmp_path, data):
    p = tmp_path / "bad.so"
    p.write_bytes(bytes(data))
    return E.ElfArm64Image(str(p))


def test_truncated_elf(tmp_path):
    data = make_lib()
    for end in (10, 63, 0x40 + 20, 0x6000, len(data) - 1):
        with pytest.raises(ValueError):
            _open(tmp_path, data[:end])


@pytest.mark.parametrize("field,value", [("phentsize", 32), ("phnum", 0xFFFF), ("shentsize", 40),
                                         ("shstrndx", 200), ("shoff", 2**64 - 1)])
def test_bad_header_tables(tmp_path, field, value):
    data = bytearray(make_lib())
    at, fmt = {"phentsize": (54, "<H"), "phnum": (56, "<H"), "shentsize": (58, "<H"),
               "shstrndx": (62, "<H"), "shoff": (0x28, "<Q")}[field]
    struct.pack_into(fmt, data, at, value)
    with pytest.raises(E.ElfError):
        _open(tmp_path, data)


@pytest.mark.parametrize("name", [b".rodata", b".text", b".eh_frame"])
def test_section_past_eof(tmp_path, name):
    for off, size in [(None, 2**64 - 1), (2**63, 16)]:
        data = bytearray(make_lib())
        h = _shdr(data, _sec_index(data, name))
        if off is not None:
            struct.pack_into("<Q", data, h + 24, off)
        struct.pack_into("<Q", data, h + 32, size)
        with pytest.raises(E.ElfError, match="past the end"):
            _open(tmp_path, data)


def test_relr_past_end(tmp_path):
    data = bytearray(make_lib("relr"))
    h = _shdr(data, _sec_index(data, b".relr.dyn"))
    struct.pack_into("<Q", data, h + 32, len(data))
    with pytest.raises(E.ElfError, match="past the end"):
        _open(tmp_path, data)
    with pytest.raises(E.ElfError, match="multiple of 8"):
        E.unpack_relr(b"\0" * 12)
    with pytest.raises(E.ElfError, match="before the first address"):
        E.unpack_relr(struct.pack("<Q", 0b11))


def test_relr_target_past_eof(tmp_path):
    """A RELR address inside a segment's file range but whose 8 bytes run off the file is dropped."""
    data = bytearray(make_lib("relr"))
    raw = struct.pack("<Q", 0x6FFC)                           # 4 bytes before the end of the segment
    data[0x4800:0x4808] = raw
    img = _open(tmp_path, data)
    assert 0x6FFC not in img.relative_relocs()


def test_huge_fde_length():
    frame = eh_frame(0x5000, [(0x1000, 0x10)])
    bad = bytearray(frame)
    struct.pack_into("<I", bad, 0, 0xFFFFFFF0)
    with pytest.raises(E.ElfError, match="runs past"):
        E.eh_frame_starts(bytes(bad), 0x5000)
    ext = struct.pack("<IQ", 0xFFFFFFFF, 2**64 - 1) + frame
    with pytest.raises(E.ElfError, match="runs past"):
        E.eh_frame_starts(ext, 0x5000)
    with pytest.raises(E.ElfError):
        E.eh_frame_starts(struct.pack("<I", 0xFFFFFFFF) + b"\0\0", 0)
    short = bytearray(frame)
    struct.pack_into("<I", short, 0, 2)                       # shorter than its CIE id
    with pytest.raises(E.ElfError):
        E.eh_frame_starts(bytes(short), 0x5000)


def test_bad_cie_pointer():
    frame = bytearray(eh_frame(0x5000, [(0x1000, 0x10)]))
    (cie_len,) = struct.unpack_from("<I", frame, 0)
    fde = cie_len + 4
    for cid in (4, 0x10000, 0xFFFFFFFF):
        bad = bytearray(frame)
        struct.pack_into("<I", bad, fde + 4, cid)
        with pytest.raises(E.ElfError, match="no CIE"):
            E.eh_frame_starts(bytes(bad), 0x5000)


def test_bad_cie_body():
    frame = bytearray(eh_frame(0x5000, [(0x1000, 0x10)]))
    no_nul = bytearray(frame)
    (cie_len,) = struct.unpack_from("<I", no_nul, 0)
    no_nul[9:4 + cie_len] = b"z" * (cie_len - 5)              # augmentation string never ends
    with pytest.raises(E.ElfError, match="augmentation"):
        E.eh_frame_starts(bytes(no_nul), 0x5000)
    bad_enc = bytearray(frame)
    bad_enc[bad_enc.index(b"zR\0") + 7] = 0x0F                # FDE pointer encoding: unknown format
    with pytest.raises(E.ElfError, match="encoding"):
        E.eh_frame_starts(bytes(bad_enc), 0x5000)


def test_fde_pointer_past_entry():
    """An FDE too short for its pc_begin and pc_range."""
    frame = bytearray(eh_frame(0x5000, [(0x1000, 0x10)]))
    (cie_len,) = struct.unpack_from("<I", frame, 0)
    struct.pack_into("<I", frame, cie_len + 4, 6)             # FDE: CIE pointer + 2 bytes
    with pytest.raises(E.ElfError):
        E.eh_frame_starts(bytes(frame), 0x5000)


def test_endless_leb():
    with pytest.raises(E.ElfError, match="longer than"):
        E._uleb(b"\x80" * 100, 0)
    with pytest.raises(E.ElfError, match="longer than"):
        E._sleb(b"\xff" * 100, 0)
    with pytest.raises(E.ElfError, match="runs past"):
        E._sleb(b"\xff\xff", 0)
    assert E._uleb(b"\xff" * 9 + b"\x01", 0) == (2**64 - 1, 10)


def test_aps2_bad_counts():
    head = b"APS2" + sleb(1000) + sleb(0)
    with pytest.raises(E.ElfError, match="bytes left"):     # 1000 relocations, each 2 bytes, 4 given
        E.unpack_aps2(head + sleb(1000) + sleb(0) + b"\x01\x01\x01\x01")
    with pytest.raises(E.ElfError, match="runs past"):      # the group header is missing
        E.unpack_aps2(b"APS2" + sleb(5) + sleb(0))
    with pytest.raises(E.ElfError, match="out of range"):
        E.unpack_aps2(b"APS2" + sleb(E.MAX_RELOCS + 1) + sleb(0) + sleb(1) + sleb(1 | 2 | 8 | 4))
    with pytest.raises(E.ElfError, match="out of range"):
        E.unpack_aps2(b"APS2" + sleb(-1) + sleb(0))
    with pytest.raises(E.ElfError, match="group size"):
        E.unpack_aps2(head + sleb(0) + sleb(0))
    with pytest.raises(E.ElfError, match="group size"):
        E.unpack_aps2(b"APS2" + sleb(2) + sleb(0) + sleb(3) + sleb(1 | 2) + sleb(8) + sleb(1027))


def test_xz_limits(monkeypatch):
    import lzma
    payload = bytes(4 << 20)
    bomb = lzma.compress(payload, format=lzma.FORMAT_XZ)
    assert len(bomb) < 4096
    monkeypatch.setattr(E, "MINI_MAX_OUTPUT", 1 << 20)
    with pytest.raises(E.ElfError, match="more than"):
        E.decompress_mini(bomb)
    monkeypatch.setattr(E, "MINI_MAX_INPUT", 16)
    with pytest.raises(E.ElfError, match="over the"):
        E.decompress_mini(bomb)
    monkeypatch.undo()
    assert E.decompress_mini(lzma.compress(b"abc", format=lzma.FORMAT_XZ)) == b"abc"
    with pytest.raises(E.ElfError, match="truncated"):
        E.decompress_mini(bomb[:len(bomb) // 2])
    with pytest.raises(E.ElfError):
        E.decompress_mini(b"not xz at all")


def test_mini_debuginfo_not_elf():
    with pytest.raises(E.ElfError):
        E._mini_eh_frame(b"\x7fELF" + b"\0" * 20)
    with pytest.raises(E.ElfError):
        E._mini_eh_frame(make_lib()[:0x100])


def test_xz_trailing_data():
    import lzma
    good = lzma.compress(b"abc", format=lzma.FORMAT_XZ)
    for tail in (b"trailing text", b"\0" * 4, good):
        with pytest.raises(E.ElfError, match="after the xz stream"):
            E.decompress_mini(good + tail)
    assert E.decompress_mini(memoryview(good)) == b"abc"


def test_debugdata_size_checked_before_reading(tmp_path, monkeypatch):
    import lzma
    mini = lzma.compress(b"x" * 64, format=lzma.FORMAT_XZ)
    data = make_lib(extra=[(".gnu_debugdata", 0x5800, 1, mini)])
    monkeypatch.setattr(E, "MINI_MAX_INPUT", len(mini) - 1)
    monkeypatch.setattr(E, "decompress_mini", lambda raw: pytest.fail("decompressed an oversize section"))
    with pytest.raises(E.ElfError, match="over the"):
        _open(tmp_path, data).func_of(0x1004)
    trailing = make_lib(extra=[(".gnu_debugdata", 0x5800, 1, mini + b"junk")])
    monkeypatch.undo()
    with pytest.raises(E.ElfError, match="after the xz stream"):
        _open(tmp_path, trailing).func_of(0x1004)


def test_reloc_budget_is_shared(tmp_path, monkeypatch):
    """Two small sections, each under the budget, trip it together; skipped (non-RELATIVE) entries
    count too."""
    other = struct.pack("<QQq", 0x3008, 257, 0)               # R_AARCH64_ABS64: not applied, still counted
    relr = struct.pack("<Q", 0x3010)
    for extra in ([(".rela.plt", 0x4400, E.SHT_RELA, other)], [(".relr.dyn", 0x4400, E.SHT_RELR, relr)]):
        lib = make_lib(extra=extra)
        assert len(_open(tmp_path, lib).relative_relocs()) >= 1
        monkeypatch.setattr(E, "MAX_RELOCS", 1)
        with pytest.raises(E.ElfError, match="budget"):
            _open(tmp_path, lib).relative_relocs()
        monkeypatch.undo()
    lib = make_lib("aps2", extra=[(".rela.plt", 0x4400, E.SHT_RELA, other)])
    monkeypatch.setattr(E, "MAX_RELOCS", 1)
    with pytest.raises(E.ElfError, match="budget"):
        _open(tmp_path, lib).relative_relocs()


def test_partial_rela_record(tmp_path):
    rec = struct.pack("<QQq", 0x3000, E.R_AARCH64_RELATIVE, 0x2000)
    lib = make_lib("none", extra=[(".rela.dyn", 0x4000, E.SHT_RELA, rec + b"\0" * 8)])
    with pytest.raises(E.ElfError, match="24-byte records"):
        _open(tmp_path, lib).relative_relocs()


def test_unrelated_sections_not_read_as_relocs(tmp_path):
    """A section of another type is skipped before its bytes are looked at."""
    lib = make_lib(extra=[(".note.junk", 0x4400, 7, b"APS2\xff\xff\xff")])
    assert _open(tmp_path, lib).relative_relocs() == {0x3000: 0x2000}


def test_leb_64_bit_bounds():
    with pytest.raises(E.ElfError, match="unsigned range"):
        E._uleb(b"\xff" * 9 + b"\x03", 0)                     # 2**65 - 1
    with pytest.raises(E.ElfError, match="unsigned range"):
        E._uleb(b"\x80" * 9 + b"\x02", 0)                     # 2**64
    assert E._sleb(b"\x80" * 9 + b"\x7f", 0) == (-2**63, 10)
    assert E._sleb(b"\xff" * 9 + b"\x00", 0) == (2**63 - 1, 10)
    with pytest.raises(E.ElfError, match="signed range"):
        E._sleb(b"\x80" * 9 + b"\x01", 0)                     # 2**63
    with pytest.raises(E.ElfError, match="signed range"):
        E._sleb(b"\xff" * 9 + b"\x7e", 0)                     # -2**63 - 1


@pytest.mark.parametrize("flags,match", [(0x10, "unknown group flags"), (1 | 2 | 0x20, "unknown group flags"),
                                         (-1, "unknown group flags"), (1 | 2 | 4, "without an addend")])
def test_aps2_bad_flags(flags, match):
    stream = b"APS2" + sleb(1) + sleb(0) + sleb(1) + sleb(flags) + sleb(8) + sleb(1027) + sleb(0) + sleb(0)
    with pytest.raises(E.ElfError, match=match):
        E.unpack_aps2(stream)
