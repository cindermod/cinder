"""patcher/elf_arm64.py on a made-up arm64 ELF (no Discord bytes): python -m pytest patcher/tests/test_elf_arm64.py"""
import os
import struct
import sys
import time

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
    assert not img.text.flags.writeable
    assert img.text.tobytes() == img.data[img.text_off:img.text_off + img.text.nbytes]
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
    head = b"APS2" + sleb(150) + sleb(0)
    with pytest.raises(E.ElfError, match="bytes left"):     # 150 relocations, each 2 bytes, 4 given
        E.unpack_aps2(head + sleb(150) + sleb(0) + b"\x01\x01\x01\x01")
    with pytest.raises(E.ElfError, match="denser"):         # fully grouped, but too many for its size
        E.unpack_aps2(b"APS2" + sleb(100000) + sleb(0) + sleb(100000) + sleb(1 | 2 | 4 | 8) + sleb(8) + sleb(1027) + sleb(0))
    with pytest.raises(E.ElfError, match="runs past"):      # the group header is missing
        E.unpack_aps2(b"APS2" + sleb(5) + sleb(0))
    with pytest.raises(E.ElfError, match="out of range"):
        E.unpack_aps2(b"APS2" + sleb(E.MAX_RELOCS + 1) + sleb(0) + sleb(1) + sleb(1 | 2 | 8 | 4))
    with pytest.raises(E.ElfError, match="out of range"):
        E.unpack_aps2(b"APS2" + sleb(-1) + sleb(0))
    with pytest.raises(E.ElfError, match="group size"):
        E.unpack_aps2(b"APS2" + sleb(5) + sleb(0) + sleb(0) + sleb(0))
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


# --- mutation fuzz: seeded byte flips, truncations and length-field bumps over the fixtures.
# Only ElfError (a ValueError) may come out, and every case must be quick.

def _mini_lib():
    import lzma
    return make_lib(extra=[(".gnu_debugdata", 0x5800, 1, lzma.compress(make_lib("none"), format=lzma.FORMAT_XZ)),
                           (".dynsym", 0x4400, 11, DYNSYM)])


EDGE = [0, 1, 3, 4, 7, 8, 0x40, 0x7F, 0x80, 0xFF, 0x7FFF, 0xFFFF, 0x7FFFFFFF, 0xFFFFFFFF, 2**32, 2**63 - 1, 2**63, 2**64 - 1]


def _mutate(rng, data):
    d = bytearray(data)
    for _ in range(rng.randint(1, 4)):
        kind = rng.random()
        if kind < 0.45:                                            # byte flips
            i = rng.randrange(len(d))
            d[i] ^= 1 << rng.randrange(8) if rng.random() < 0.5 else rng.randrange(1, 256)
        elif kind < 0.6:                                           # truncation
            d = d[:rng.randrange(len(d))]
            if not d:
                return d
        else:                                                      # a length/offset field bumped
            fmt = rng.choice(["<H", "<I", "<Q"])
            size = struct.calcsize(fmt)
            if len(d) < size:
                continue
            # header fields and section header entries most of the time, anywhere otherwise
            (shoff,) = struct.unpack_from("<Q", d, 0x28) if len(d) >= 0x30 else (0,)
            if rng.random() < 0.6 and 0 < shoff < len(d):
                i = shoff + rng.randrange(0, len(d) - shoff) // size * size
            elif rng.random() < 0.5:
                i = rng.randrange(0, min(64, len(d) - size + 1))
            else:
                i = rng.randrange(0, len(d) - size + 1)
            if i + size > len(d):
                continue
            v = rng.choice(EDGE + [len(d), len(d) + 1, rng.randrange(2**(8 * size))])
            struct.pack_into(fmt, d, i, v & (2**(8 * size) - 1))
    return d


def _exercise(data):
    img = E.ElfArm64Image("fuzz.so", bytes(data))
    img.relative_relocs()
    img.qwords()
    img._build_funcs()


def _quick(run, case):
    """No made-up file may keep the parser busy. Counted in this thread's own processor time, so other
    programs on the machine don't count."""
    t = time.thread_time()
    run()
    took = time.thread_time() - t
    assert took < 0.5, f"case {case} took {took:.2f} s"


@pytest.mark.parametrize("fixture", ["rela", "aps2", "relr", "mini"])
def test_mutation_fuzz(fixture):
    import random
    rng = random.Random({"rela": 1, "aps2": 2, "relr": 3, "mini": 4}[fixture])
    base = _mini_lib() if fixture == "mini" else make_lib(fixture)
    for case in range(500):
        data = _mutate(rng, base)

        def run():
            try:
                _exercise(data)
            except E.ElfError:
                pass
            except Exception as e:                                 # noqa: BLE001  (the point of the test)
                pytest.fail(f"case {case}: {type(e).__name__}: {e}")
        _quick(run, case)


@pytest.mark.parametrize("target", ["eh_frame", "aps2", "relr", "xz"])
def test_parser_fuzz(target):
    """The standalone parsers on mutated inputs."""
    import lzma
    import random
    rng = random.Random({"eh_frame": 11, "aps2": 12, "relr": 13, "xz": 14}[target])
    base, call = {
        "eh_frame": (eh_frame(0x5000, [(0x1000, 0x10), (0x1010, 0x20), (0x1030, 0x8)]),
                     lambda b: E.eh_frame_starts(bytes(b), 0x5000)),
        "aps2": (b"APS2" + sleb(3) + sleb(0x100) + sleb(2) + sleb(1 | 2 | 8) + sleb(8) + sleb(1027) + sleb(5)
                 + sleb(-2) + sleb(1) + sleb(0) + sleb(0x40) + sleb(257), E.unpack_aps2),
        "relr": (struct.pack("<QQQ", 0x1000, 0b1011, 0x2000), E.unpack_relr),
        "xz": (lzma.compress(make_lib(), format=lzma.FORMAT_XZ), lambda b: E._mini_eh_frame(E.decompress_mini(bytes(b)))),
    }[target]
    for case in range(300):
        data = bytearray(base)
        for _ in range(rng.randint(1, 3)):
            if rng.random() < 0.8 and data:
                data[rng.randrange(len(data))] = rng.randrange(256)
            elif data:
                data = data[:rng.randrange(len(data))]

        def run():
            try:
                call(data)
            except E.ElfError:
                pass
            except Exception as e:                                 # noqa: BLE001
                pytest.fail(f"case {case}: {type(e).__name__}: {e}")
        _quick(run, case)


def test_addresses_stay_int64(tmp_path):
    """Section and segment address ranges over 2**63 are refused."""
    data = bytearray(make_lib())
    struct.pack_into("<Q", data, _shdr(data, _sec_index(data, b".rodata")) + 16, 2**63)
    with pytest.raises(E.ElfError, match="address range"):
        _open(tmp_path, data)
    data = bytearray(make_lib())
    struct.pack_into("<Q", data, 0x40 + 16, 2**64 - 0x1000)          # PT_LOAD p_vaddr
    with pytest.raises(E.ElfError, match="address range"):
        _open(tmp_path, data)


def test_high_bit_relocations(tmp_path):
    """Offsets and targets use the whole uint64 range without a cast to int64: offsets 2**63 and
    2**64 - 8, the largest addend, and a RELR word of 2**64 - 1 in place."""
    far = (struct.pack("<QQq", 2**64 - 8, E.R_AARCH64_RELATIVE, 2**63 - 1)
           + struct.pack("<QQq", 2**63, E.R_AARCH64_RELATIVE, 1)
           + struct.pack("<QQq", 0x3008, E.R_AARCH64_RELATIVE, 2**63 - 1))
    img = _open(tmp_path, make_lib(extra=[(".rela.plt", 0x4400, E.SHT_RELA, far)]))
    assert img.relative_relocs() == {0x3000: 0x2000, 2**64 - 8: 2**63 - 1, 2**63: 1, 0x3008: 2**63 - 1}
    ((rva, q),) = img.qwords()
    assert rva == 0x3000 and int(q[0]) == 0x2000 and int(q[1]) == 2**63 - 1
    img = _open(tmp_path, make_lib("relr", extra=[(".relr.plt", 0x4400, E.SHT_RELR, struct.pack("<Q", 0x3008))]))
    img.data[0x3008:0x3010] = struct.pack("<Q", 2**64 - 1)          # RELR: the value is in place
    assert img.relative_relocs()[0x3008] == 2**64 - 1
    ((_, q),) = img.qwords()
    assert int(q[1]) == 2**64 - 1


def test_out_of_range_relocations_refused(tmp_path):
    neg = struct.pack("<QQq", 0x3008, E.R_AARCH64_RELATIVE, -16)
    with pytest.raises(E.ElfError, match="negative addend"):
        _open(tmp_path, make_lib(extra=[(".rela.plt", 0x4400, E.SHT_RELA, neg)])).relative_relocs()
    with pytest.raises(E.ElfError, match="offset"):               # running offset past 2**64
        E.unpack_aps2(b"APS2" + sleb(2) + sleb(2**63 - 1) + sleb(2) + sleb(2 | 1) + sleb(2**63 - 1) + sleb(1027) + sleb(0) * 2)
    with pytest.raises(E.ElfError, match="offset"):               # and below 0
        E.unpack_aps2(b"APS2" + sleb(1) + sleb(0) + sleb(1) + sleb(2 | 1) + sleb(-8) + sleb(1027))
    with pytest.raises(E.ElfError, match="addend"):               # running addend past int64
        E.unpack_aps2(b"APS2" + sleb(2) + sleb(0) + sleb(2) + sleb(1 | 2 | 8) + sleb(8) + sleb(1027)
                      + sleb(2**63 - 1) + sleb(2**63 - 1))
    with pytest.raises(E.ElfError, match="negative addend"):
        aps2 = b"APS2" + sleb(1) + sleb(0x2FF8) + sleb(1) + sleb(1 | 2 | 8) + sleb(8) + sleb(1027) + sleb(-1)
        _open(tmp_path, make_lib("none", extra=[(".rela.dyn", 0x4000, E.SHT_ANDROID_RELA, aps2)])).relative_relocs()


DYNSYM = struct.pack("<IBBHQQ", 0, 0, 0, 0, 0, 0) + struct.pack("<IBBHQQ", 1, 0x12, 0, 1, 0x1008, 8)


def test_dynsym_starts_and_records(tmp_path):
    img = _open(tmp_path, make_lib(extra=[(".dynsym", 0x4400, 11, DYNSYM)]))
    assert img.func_of(0x100C) == (0x1008, 0x1010)
    with pytest.raises(E.ElfError, match="24-byte symbols"):
        _open(tmp_path, make_lib(extra=[(".dynsym", 0x4400, 11, DYNSYM + b"\0" * 8)])).func_of(0x1004)
    data = bytearray(make_lib(extra=[(".dynsym", 0x4400, 11, DYNSYM)]))
    struct.pack_into("<Q", data, _shdr(data, _sec_index(data, b".dynsym")) + 56, 16)   # sh_entsize
    with pytest.raises(E.ElfError, match="24-byte symbols"):
        _open(tmp_path, data).func_of(0x1004)


@pytest.mark.parametrize("name", [".text", ".rodata", ".data.rel.ro", ".eh_frame", ".dynsym", ".gnu_debugdata"])
def test_read_sections_must_be_file_backed(tmp_path, name):
    import lzma
    body = {".dynsym": DYNSYM, ".gnu_debugdata": lzma.compress(b"x", format=lzma.FORMAT_XZ)}.get(name, b"\0" * 16)
    extra = [] if name in (".text", ".rodata", ".data.rel.ro", ".eh_frame") else [(name, 0x5800, 1, body)]
    data = bytearray(make_lib(extra=extra))
    struct.pack_into("<I", data, _shdr(data, _sec_index(data, name.encode())) + 4, E.SHT_NOBITS)
    with pytest.raises(E.ElfError, match="SHT_NOBITS"):
        _open(tmp_path, data)


def test_nobits_name_table(tmp_path):
    data = bytearray(make_lib())
    (shstrndx,) = struct.unpack_from("<H", data, 62)
    struct.pack_into("<I", data, _shdr(data, shstrndx) + 4, E.SHT_NOBITS)
    with pytest.raises(E.ElfError, match="name table"):
        _open(tmp_path, data)


def test_mini_debuginfo_nobits_eh_frame():
    mini = bytearray(make_lib())
    struct.pack_into("<I", mini, _shdr(mini, _sec_index(mini, b".eh_frame")) + 4, E.SHT_NOBITS)
    with pytest.raises(E.ElfError, match="SHT_NOBITS"):
        E._mini_eh_frame(bytes(mini))


def test_text_by_its_elf_name(tmp_path):
    """.text is found by its own name: a section called "__TEXT,__text" doesn't stand in for it or
    override it, and a second .text is refused."""
    decoy = [("__TEXT,__text", 0x4400, 1, struct.pack("<I", RET) * 4)]
    img = _open(tmp_path, make_lib(extra=decoy))
    assert img.text_rva == 0x1000 and img.secs["__TEXT,__text"][0] == 0x1000
    data = bytearray(make_lib(extra=decoy))
    struct.pack_into("<I", data, _shdr(data, _sec_index(data, b".text")), _sec_name_off(data, b"__TEXT,__text"))
    with pytest.raises(E.ElfError, match="no .text"):
        _open(tmp_path, data)
    data = bytearray(make_lib(extra=[(".text2", 0x4400, 1, b"\0" * 16)]))
    struct.pack_into("<I", data, _shdr(data, _sec_index(data, b".text2")), _sec_name_off(data, b".text"))
    with pytest.raises(E.ElfError, match="more than one .text"):
        _open(tmp_path, data)


def _sec_name_off(data, name):
    (shstrndx,) = struct.unpack_from("<H", data, 62)
    so, size = struct.unpack_from("<QQ", data, _shdr(data, shstrndx) + 24)
    return bytes(data[so:so + size]).index(b"\0" + name + b"\0") + 1


def test_image_from_bytes():
    img = E.ElfArm64Image("libapp.so", make_lib())
    assert img.func_of(0x1004) == (0x1000, 0x1010)
