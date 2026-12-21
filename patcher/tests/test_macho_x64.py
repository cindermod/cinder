"""patcher/macho_x64.py: an x86-64 Mach-O (thin and fat) read with ElfImage's interface, on a
made-up image: segments mapped at their RVAs, chained rebases (both 64-bit formats) applied, function
starts, strings, call sites, and malformed input refused with MachOX64Error.

Run with `python -m pytest patcher/tests/test_macho_x64.py`.
"""
import os
import random
import struct
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
pytest.importorskip("numpy")
pytest.importorskip("capstone")
import macho_x64 as X  # noqa: E402

BASE = 0x100000000
TEXT_OFF, CONST_OFF, DATA_OFF = 0x1000, 0x2000, 0x3000      # file offsets = RVAs here


def uleb(v):
    out = bytearray()
    while True:
        b = v & 0x7F
        v >>= 7
        out.append(b | (0x80 if v else 0))
        if not v:
            return bytes(out)


def seg(name, va, vs, fo, fs, sects):
    cmd = struct.pack("<II16sQQQQiiII", 0x19, 72 + 80 * len(sects), name.encode(), va, vs, fo, fs, 7, 7, len(sects), 0)
    for sname, a, sz, off in sects:
        cmd += struct.pack("<16s16sQQIIIIIIII", sname.encode(), name.encode(), a, sz, off, 4, 0, 0, 0, 0, 0, 0)
    return cmd


def make_macho(fmt=6, chain=True):
    """A thin x86-64 Mach-O: __TEXT (header, __text with two functions, __cstring), __DATA_CONST
    (__const with a two-link rebase chain and a bind), __LINKEDIT (function starts, fixups)."""
    text = bytearray(0x100)
    # f1 at 0x1000: call f2 (rel32); ret.   f2 at 0x1010: lea rax, [rip+str]; ret
    text[0:5] = b"\xe8" + struct.pack("<i", 0x1010 - 0x1005)
    text[5] = 0xC3
    text[0x10:0x17] = b"\x48\x8d\x05" + struct.pack("<i", 0x1100 - 0x1017)
    text[0x17] = 0xC3
    cstr = b"src/gateway.rs\0hello\0"
    const = bytearray(0x40)
    tgt = lambda r: r if fmt == 6 else BASE + r
    struct.pack_into("<Q", const, 0, tgt(0x1100) | (2 << 51))          # rebase -> "src/gateway.rs", next +8
    struct.pack_into("<Q", const, 8, tgt(0x1010) | (2 << 51))          # rebase -> f2, next +8
    struct.pack_into("<Q", const, 16, (1 << 63) | 3)                   # bind (an import), last
    struct.pack_into("<Q", const, 24, 0x1234)                          # plain data, not in a chain
    fstarts = uleb(0x1000) + uleb(0x10) + b"\0"
    # chained fixups: header, starts_in_image (3 segs: __TEXT none, __DATA_CONST, __LINKEDIT none)
    seg_starts = struct.pack("<IHHQIH", 24, 0x1000, fmt, CONST_OFF, 0, 1) + struct.pack("<H", 0 if chain else 0xFFFF)
    starts = struct.pack("<I", 4) + struct.pack("<4I", 0, 0, 4 + 16, 0)
    fixups = struct.pack("<7I", 0, 28, 28 + len(starts) + len(seg_starts), 0, 0, 1, 0) + starts + seg_starts
    link_off = DATA_OFF
    link = fstarts.ljust(16, b"\0") + fixups
    cmds = (seg("__PAGEZERO", 0, BASE, 0, 0, []) +
            seg("__TEXT", BASE, 0x2000, 0, 0x2000, [("__text", BASE + TEXT_OFF, 0x100, TEXT_OFF),
                                                    ("__cstring", BASE + 0x1100, len(cstr), 0x1100)]) +
            seg("__DATA_CONST", BASE + CONST_OFF, 0x1000, CONST_OFF, 0x1000, [("__const", BASE + CONST_OFF, 0x40, CONST_OFF)]) +
            seg("__LINKEDIT", BASE + 0x3000, 0x1000, link_off, len(link), []) +
            struct.pack("<IIII", 0x26, 16, link_off, len(fstarts)) +
            struct.pack("<IIII", 0x80000034, 16, link_off + 16, len(fixups)))
    hdr = struct.pack("<8I", X.MH_MAGIC_64, X.CPU_TYPE_X86_64, 3, 2, 6, len(cmds), 0, 0)
    f = bytearray(link_off + len(link))
    f[0:len(hdr) + len(cmds)] = hdr + cmds
    f[TEXT_OFF:TEXT_OFF + 0x100] = text
    f[0x1100:0x1100 + len(cstr)] = cstr
    f[CONST_OFF:CONST_OFF + 0x40] = const
    f[link_off:] = link
    return bytes(f)


def fat(thin, other_cpu=0x0100000C):
    """A fat file: an arm64 slice (junk) first, then the x86_64 one."""
    arm = b"\xcf\xfa\xed\xfe" + bytes(0x100)
    off1, off2 = 0x1000, 0x2000
    hdr = struct.pack(">II", X.FAT_MAGIC, 2) + struct.pack(">iiIII", other_cpu, 0, off1, len(arm), 12) + \
        struct.pack(">iiIII", X.CPU_TYPE_X86_64, 3, off2, len(thin), 12)
    f = bytearray(off2 + len(thin))
    f[:len(hdr)] = hdr
    f[off1:off1 + len(arm)] = arm
    f[off2:] = thin
    return bytes(f)


@pytest.mark.parametrize("fmt", [6, 2])
def test_thin_image(fmt):
    img = X.MachOX64Image("x", raw=make_macho(fmt))
    assert img.is_elf and img.base == BASE
    assert struct.unpack_from("<4Q", img.data, CONST_OFF) == (0x1100, 0x1010, 0, 0x1234)   # rebases are RVAs
    assert img.strings("src/gateway.rs") == [0x1100]
    assert img.func_of(0x1005) == (0x1000, 0x1010) and img.func_of(0x1017) == (0x1010, 0x1100)
    assert img.secs[".text"].VirtualAddress == 0x1000 and img.secs[".rdata"].VirtualAddress == 0x1100
    ins = img.disasm(0x1000, 0x1006)
    assert ins[0].mnemonic == "call" and int(ins[0].op_str, 16) == 0x1010
    import phxpatch
    assert phxpatch.call_target(img, 0x1000) == 0x1010
    assert img.got_calls()[0].size == 0 and img.got_target(0x1000) is None


def test_fat_and_wrong_cpu():
    thin = make_macho()
    img = X.MachOX64Image("x", raw=fat(thin))
    assert img.strings("hello") == [0x110f]
    with pytest.raises(X.MachOX64Error, match="without an x86_64 slice"):
        X.x86_64_slice(fat(thin)[:8] + struct.pack(">iiIII", 0x0100000C, 0, 0x1000, 0x104, 12) * 2)
    arm = bytearray(thin)
    struct.pack_into("<I", arm, 4, 0x0100000C)
    with pytest.raises(X.MachOX64Error, match="not an x86-64 Mach-O"):
        X.MachOX64Image("x", raw=bytes(arm))


def test_refusals():
    d = make_macho()
    bad_fmt = bytearray(d)
    i = bad_fmt.index(struct.pack("<IHHQ", 24, 0x1000, 6, CONST_OFF))
    struct.pack_into("<H", bad_fmt, i + 6, 1)                     # DYLD_CHAINED_PTR_ARM64E
    with pytest.raises(X.MachOX64Error, match="pointer format 1"):
        X.MachOX64Image("x", raw=bytes(bad_fmt))
    loop = bytearray(d)
    struct.pack_into("<Q", loop, CONST_OFF + 16, (1 << 63) | (0xFFF << 51))   # runs off the image
    with pytest.raises(X.MachOX64Error, match="past the image"):
        X.MachOX64Image("x", raw=bytes(loop))
    with pytest.raises(X.MachOX64Error):
        X.MachOX64Image("x", raw=d[:40])
    nofs = X.MachOX64Image("x", raw=d)
    nofs.fstarts = None
    with pytest.raises(X.MachOX64Error, match="LC_FUNCTION_STARTS"):
        nofs.func_of(0x1000)


def test_fuzz_only_refuses_cleanly():
    """Seeded mutations of the header, load commands and fixups: each one reads or raises
    MachOX64Error (never IndexError, struct.error, MemoryError...)."""
    d = make_macho()
    rnd = random.Random(1234)
    hot = list(range(0, 0x200)) + list(range(DATA_OFF, len(d)))
    for _ in range(400):
        m = bytearray(d)
        for _ in range(rnd.randint(1, 6)):
            m[rnd.choice(hot)] = rnd.randrange(256)
        try:
            img = X.MachOX64Image("x", raw=bytes(m))
            try:
                img.func_of(0x1000)
            except X.PatchError:
                pass
        except X.MachOX64Error:
            pass
