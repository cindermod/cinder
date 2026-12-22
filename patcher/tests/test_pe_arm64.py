"""patcher/pe_arm64.py on a made-up ARM64 PE (no Discord bytes): python -m pytest patcher/tests/test_pe_arm64.py"""
import os
import struct
import sys

import pytest

pytest.importorskip("numpy")
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import pe_arm64 as P  # noqa: E402
import macho as M  # noqa: E402

BASE = 0x140000000
PATH = "src/lib/thing.rs"
WIN_PATH = b"src\\lib\\thing.rs"
NOP, RET, MOV_W0_1 = 0xD503201F, 0xD65F03C0, 0x52800020


def adrp(rd, pc, target):
    imm = ((target & ~0xFFF) - (pc & ~0xFFF)) >> 12
    return 0x90000000 | ((imm & 3) << 29) | (((imm >> 2) & 0x7FFFF) << 5) | rd


def add(rd, rn, imm12):
    return 0x91000000 | (imm12 << 10) | (rn << 5) | rd


def bl(pc, target):
    return 0x94000000 | (((target - pc) >> 2) & 0x3FFFFFF)


def b(pc, target):
    return 0x14000000 | (((target - pc) >> 2) & 0x3FFFFFF)


def packed(words, flag=1):
    """A packed .pdata UnwindData: Flag, FunctionLength (in words); the rest left 0."""
    return flag | (words << 2)


def text_words():
    return [
        adrp(0, 0x1000, 0x2040), add(0, 0, 0x40), NOP, RET,          # f0 0x1000: refs "hello world"
        adrp(1, 0x1010, 0x2100), add(1, 1, 0x100), NOP, RET,         # f1 0x1010: refs the Location
        bl(0x1020, 0x1050), bl(0x1024, 0x1040), b(0x1028, 0x1040), RET,   # f2 0x1020 (.xdata)
        MOV_W0_1, RET, MOV_W0_1, RET,                                # 0x1030: no .pdata, not called;
                                                                     # 0x1038: only in a vtable (.rdata 0x120)
        adrp(16, 0x1040, 0x1000), add(16, 16, 0), 0xD61F0200, NOP,   # 0x1040: thunk to f0
        RET, NOP, NOP, NOP,                                          # 0x1050: a leaf, no .pdata
        NOP, RET, NOP, NOP,                                          # 0x1060: a fragment (Flag 2)
    ]


def make_pe(pdata=None, relocs=None, extra_secs=(), machine=P.IMAGE_FILE_MACHINE_ARM64, base=BASE):
    """Sections at their file offsets: .text 0x1000, .rdata 0x2000 (strings, a panic Location
    pointing at the Windows-style path, an .xdata record), .data 0x3000, .pdata 0x4000,
    .reloc 0x5000."""
    text = struct.pack(f"<{len(text_words())}I", *text_words())
    rdata = bytearray(0x300)
    rdata[0:len(WIN_PATH)] = WIN_PATH
    rdata[0x40:0x40 + 12] = b"hello world\0"
    struct.pack_into("<QQII", rdata, 0x100, base + 0x2000, len(WIN_PATH), 7, 9)
    struct.pack_into("<Q", rdata, 0x120, base + 0x1038)                # a vtable slot
    struct.pack_into("<II", rdata, 0x200, (1 << 27) | (1 << 21) | 4, 0xE4E4E4E4)   # 4 words, E, 1 code word
    data = struct.pack("<QQ", base + 0x1010, base + 0x1010)          # a pointer, then a plain integer
    if pdata is None:
        pdata = struct.pack("<8I", 0x1000, packed(4), 0x1010, packed(4), 0x1020, 0x2200, 0x1060, packed(2, 2))
    if relocs is None:
        relocs = (struct.pack("<II", 0x2000, 12) + struct.pack("<HH", (10 << 12) | 0x100, (10 << 12) | 0x120)
                  + struct.pack("<II", 0x3000, 12) + struct.pack("<HH", (10 << 12) | 0, 0))
    secs = [(".text", 0x1000, text, 0x60000020), (".rdata", 0x2000, bytes(rdata), 0x40000040),
            (".data", 0x3000, data, 0xC0000040), (".pdata", 0x4000, pdata, 0x40000040),
            (".reloc", 0x5000, relocs, 0x42000040)] + list(extra_secs)
    size = max(va + len(body) for _, va, body, _ in secs)
    raw = bytearray(size + (-size % 0x200))
    raw[0:2] = b"MZ"
    struct.pack_into("<I", raw, 0x3C, 0x40)
    raw[0x40:0x44] = b"PE\0\0"
    optsz = 240
    struct.pack_into("<HHIIIHH", raw, 0x44, machine, len(secs), 0, 0, 0, optsz, 0x22)
    opt = 0x58
    struct.pack_into("<H", raw, opt, P.PE32_PLUS)
    struct.pack_into("<I", raw, opt + 16, 0x1000)                    # AddressOfEntryPoint
    struct.pack_into("<Q", raw, opt + 24, base)
    struct.pack_into("<II", raw, opt + 32, 0x1000, 0x200)            # Section/FileAlignment
    struct.pack_into("<I", raw, opt + 108, 16)
    struct.pack_into("<II", raw, opt + 112 + 8 * P.DIR_EXCEPTION, 0x4000, len(pdata))
    struct.pack_into("<II", raw, opt + 112 + 8 * P.DIR_BASERELOC, 0x5000, len(relocs))
    st = opt + optsz
    for k, (name, va, body, chars) in enumerate(secs):
        struct.pack_into("<8sIIIIIIHHI", raw, st + 40 * k, name.encode(), len(body), va, len(body), va, 0, 0, 0, 0, chars)
        raw[va:va + len(body)] = body
    return bytes(raw)


def image(data=None):
    return P.PeArm64Image("Discord.exe", make_pe() if data is None else data)


def test_image():
    img = image()
    assert img.image_base == BASE and img.text_rva == 0x1000 and img.rva_to_off(0x1010) == 0x1010
    (hello,) = img.strings("hello world")
    assert hello == 0x2040 and img.refs(hello) == [0x1000]
    assert img.strings(PATH) == [0x2000]                              # "/" matches "\\" in .rs paths
    assert img.strings("src/lib") == []                               # exact elsewhere
    assert M.location_funcs_any(img, PATH) == {0x1010}


def test_functions():
    img = image()
    assert img.func_of(0x1004) == (0x1000, 0x1010) and img.func_of(0x1018) == (0x1010, 0x1020)
    assert img.func_of(0x1020) == (0x1020, 0x1030)                    # .xdata length
    assert img.func_of(0x1034) == (0x1030, 0x1038)                    # after a .pdata range, not padding
    assert img.func_of(0x103C) == (0x1038, 0x1040)                    # a vtable slot's target
    assert img.func_of(0x1048) == (0x1040, 0x1050)                    # the thunk: a BL target
    assert img.func_of(0x1064) == (0x1050, 0x1070)                    # the Flag 2 fragment is no start
    with pytest.raises(M.MachOError):
        img.func_of(0x10)
    begins, lengths = img.pdata()
    assert begins.tolist() == [0x1000, 0x1010, 0x1020] and lengths.tolist() == [16, 16, 16]


def test_padding_is_no_start():
    words = text_words()
    words[12:14] = [NOP, NOP]                                          # 0x1030 is padding now
    pe = bytearray(make_pe())
    pe[0x1000:0x1000 + 4 * len(words)] = struct.pack(f"<{len(words)}I", *words)
    img = image(bytes(pe))
    assert img.func_of(0x1034) == (0x1020, 0x1038)


def test_thunks():
    img = image()
    assert img.thunks() == {0x1040: 0x1000}
    assert img.callers(0x1000, "bl") == [0x1024] and img.callers(0x1040, "bl") == []
    assert img.callers(0x1000, "b") == [0x1028]
    assert img.callers(0x1050, "bl") == [0x1020]
    t, _ = img.call_index("bl", resolve=False)
    assert 0x1040 in t.tolist()
    assert img.refs(0x1000) == []                                     # the thunk's adrp isn't a ref
    if M.Cs:
        ops = [(x.address, x.mnemonic, x.op_str) for x in img.disasm(0x1020, 0x1030)]
        assert ops[:3] == [(0x1020, "bl", "#0x1050"), (0x1024, "bl", "#0x1000"), (0x1028, "b", "#0x1000")]


def test_qwords():
    img = image()
    (r, rdata), (d, data) = img.qwords()
    assert (r, d) == (0x2000, 0x3000)
    assert int(rdata[0x100 // 8]) == 0x2000 and int(rdata[0x108 // 8]) == len(WIN_PATH)
    assert int(data[0]) == 0x1010 and int(data[1]) == BASE + 0x1010   # only relocated slots change
    assert img.relocated().tolist() == [0x2100, 0x2120, 0x3000]
    assert sorted(img.pointer_targets().tolist()) == [0x1010, 0x1038, 0x2000]
    assert img.secs["__DATA_CONST,__const"] == img.secs["__TEXT,__const"] == img.secs[".rdata"]


def test_file(tmp_path):
    p = tmp_path / "Discord.exe"
    p.write_bytes(make_pe())
    img = P.PeArm64Image(str(p))
    assert img.strings("hello world") == [0x2040] and img.func_of(0x1004) == (0x1000, 0x1010)
    assert bytes(img.data[0x1000:0x1004]) == make_pe()[0x1000:0x1004]


# --- malformed input: every case fails with PeError (a MachOError and a ValueError)

def _patch(fmt, off, value, data=None):
    d = bytearray(make_pe() if data is None else data)
    struct.pack_into(fmt, d, off, value)
    return bytes(d)


@pytest.mark.parametrize("data", [
    b"", b"MZ", make_pe()[:0x50], make_pe()[:0x1F0], make_pe()[:0x1800],
    _patch("<H", 0x44, 0x8664),                  # x64
    _patch("<I", 0x3C, 0xFFFFFFF0),              # e_lfanew past the end
    _patch("<H", 0x58, 0x10B),                   # PE32
    _patch("<H", 0x54, 0xFFFF),                  # SizeOfOptionalHeader
    _patch("<H", 0x54, 16),
    _patch("<H", 0x46, 0),                       # no sections
    _patch("<H", 0x46, 200),
    _patch("<Q", 0x58 + 24, BASE + 0x10),        # ImageBase not page-aligned
    _patch("<I", 0x58 + 240 + 16, 0x100000),     # .text SizeOfRawData past the end
    _patch("<I", 0x58 + 240 + 20, 0xFFFFFF00),   # .text PointerToRawData past the end
    _patch("<I", 0x58 + 240 + 12, 0xFFFFFFC0),   # .text VirtualAddress near 4 GB
])
def test_bad_headers(data):
    with pytest.raises(P.PeError):
        image(data)


@pytest.mark.parametrize("pdata", [
    struct.pack("<3I", 0x1000, packed(4), 0x1010),                 # not whole entries
    struct.pack("<2I", 0x1000, 0x9000),                            # .xdata outside the file
    struct.pack("<2I", 0x1000, 0x2FFC),                            # .xdata between two sections
])
def test_bad_pdata(pdata):
    img = image(make_pe(pdata=pdata))
    with pytest.raises(P.PeError):
        img._build_funcs()


def test_pdata_directory_outside_sections():
    img = image(_patch("<I", 0x58 + 112 + 8 * P.DIR_EXCEPTION + 4, 0x100000))
    with pytest.raises(P.PeError):
        img._build_funcs()


@pytest.mark.parametrize("relocs", [
    struct.pack("<II", 0x2000, 4),                                 # block shorter than its header
    struct.pack("<II", 0x2000, 0x1000),                            # block past the directory
    struct.pack("<II", 0x2000, 11) + b"\0" * 4,                    # odd size
])
def test_bad_relocs(relocs):
    img = image(make_pe(relocs=relocs))
    with pytest.raises(P.PeError):
        img.qwords()


def test_reloc_budget():
    relocs = struct.pack("<II", 0x2000, 8 + 2 * 50) + struct.pack("<50H", *([(10 << 12) | 8] * 50))
    with pytest.raises(P.PeError):
        P.base_relocs(relocs, 0, len(relocs), budget=10)
    assert len(P.base_relocs(relocs, 0, len(relocs))) == 50


def test_duplicate_section():
    with pytest.raises(P.PeError):
        image(make_pe(extra_secs=[(".text", 0x6000, b"\0" * 16, 0x60000020)]))


# --- mutation fuzz: seeded byte flips, truncations and field bumps over the fixture. Only PeError
# may come out, and every case must be quick.

EDGE = [0, 1, 3, 4, 7, 8, 0x40, 0x7F, 0x80, 0xFF, 0x7FFF, 0xFFFF, 0x7FFFFFFF, 0xFFFFFFFF, 2**32, 2**63 - 1, 2**63, 2**64 - 1]
HOT = (0x3C, 0x44, 0x58, 0x58 + 24, 0x58 + 108, 0x58 + 112 + 8 * P.DIR_EXCEPTION, 0x58 + 112 + 8 * P.DIR_BASERELOC,
       0x58 + 240, 0x4000, 0x5000)


def _mutate(rng, data):
    d = bytearray(data)
    for _ in range(rng.randint(1, 4)):
        kind = rng.random()
        if kind < 0.4:                                                 # byte flips
            i = rng.randrange(len(d))
            d[i] ^= 1 << rng.randrange(8) if rng.random() < 0.5 else rng.randrange(1, 256)
        elif kind < 0.55:                                              # truncation
            d = d[:rng.randrange(len(d))]
            if not d:
                return d
        else:                                                          # a header, table or entry field
            fmt = rng.choice(["<H", "<I", "<Q"])
            size = struct.calcsize(fmt)
            r = rng.random()
            if r < 0.5:
                i = rng.choice(HOT) + rng.randrange(0, 0x30) // size * size
            elif r < 0.75:
                i = 0x58 + 240 + 40 * rng.randrange(5) + rng.choice([8, 12, 16, 20])
            else:
                i = rng.randrange(0, max(1, len(d) - size + 1))
            if i + size > len(d):
                continue
            v = rng.choice(EDGE + [len(d), len(d) + 1, rng.randrange(2**(8 * size))])
            struct.pack_into(fmt, d, i, v & (2**(8 * size) - 1))
    return d


def _exercise(data):
    img = P.PeArm64Image("fuzz.exe", bytes(data))
    img._build_funcs()
    img.qwords()
    img.refs(0x2040)
    img.callers(0x1000, "bl")
    img.callers(0x1000, "b")
    img.strings(PATH)
    img.strings("hello world")
    try:
        img.func_of(0x1004)
        img.rva_to_off(0x1004)
    except M.MachOError as e:
        if type(e) not in (M.MachOError, P.PeError):
            raise


def test_mutation_fuzz():
    import random
    import time
    rng = random.Random(1)
    base = make_pe()
    worst = 0.0
    for case in range(800):
        data = _mutate(rng, base)
        t = time.perf_counter()
        try:
            _exercise(data)
        except P.PeError:
            pass
        except Exception as e:                                         # noqa: BLE001  (the point of the test)
            pytest.fail(f"case {case}: {type(e).__name__}: {e}")
        worst = max(worst, time.perf_counter() - t)
        assert worst < 0.5, f"case {case} took {worst:.2f} s"


def test_reloc_parser_fuzz():
    import random
    rng = random.Random(7)
    base = (struct.pack("<II", 0x2000, 12) + struct.pack("<HH", (10 << 12) | 0x100, 0)
            + struct.pack("<II", 0x3000, 16) + struct.pack("<4H", (10 << 12), (3 << 12) | 4, 0, 0))
    for case in range(400):
        d = bytearray(base)
        for _ in range(rng.randint(1, 3)):
            if rng.random() < 0.7 and d:
                d[rng.randrange(len(d))] = rng.randrange(256)
            else:
                d = d[:rng.randrange(len(d) + 1)]
        try:
            P.base_relocs(bytes(d), 0, len(d))
        except P.PeError:
            pass
        except Exception as e:                                         # noqa: BLE001
            pytest.fail(f"case {case}: {type(e).__name__}: {e}")
