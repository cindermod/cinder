"""An arm64 ELF shared object (Android's libapp.so) behind macho.MachOImage's interface, so the mac
arm64 finders (mac_symbols.py, mac_ui_symbols.py) run on it unchanged.

Addresses are virtual addresses (the library's load base is 0), like the RVAs on the other
platforms. What differs from Mach-O, and how it is handled:
  - Function starts come from the FDEs of .eh_frame and of .gnu_debugdata's .eh_frame (Android's
    MiniDebugInfo), plus the function symbols in .dynsym; a function ends where the next one
    starts, as with LC_FUNCTION_STARTS.
  - Pointers in .data.rel.ro and .data are 0 on disk: R_AARCH64_RELATIVE relocations hold their
    targets. They are read from .rela.dyn: plain RELA, or Android's packed "APS2" form
    (SHT_ANDROID_RELA), and from RELR sections. qwords() returns the data with them applied.
  - Sections are looked up under the Mach-O names the finders use: .text as __TEXT,__text,
    .rodata as __TEXT,__const, .data.rel.ro as __DATA_CONST,__const, .data as __DATA,__data.

The input is untrusted: every read is bounds-checked, LEB128s, relocation counts and the xz
decode are capped, and anything malformed raises ElfError (a ValueError) instead of reading past
a buffer, looping or blowing up memory.
"""
import struct

import numpy as np

import macho as M

ET_DYN, EM_AARCH64 = 3, 183
PT_LOAD = 1
SHT_NOBITS = 8
SHT_RELA, SHT_RELR, SHT_ANDROID_RELA, SHT_ANDROID_RELR = 4, 19, 0x60000002, 0x6FFFFF00
R_AARCH64_RELATIVE = 1027
ALIASES = {".text": "__TEXT,__text", ".rodata": "__TEXT,__const",
           ".data.rel.ro": "__DATA_CONST,__const", ".data": "__DATA,__data"}
# sections whose bytes are read: each must be file-backed (not SHT_NOBITS) and named only once
READ_SECTIONS = frozenset(ALIASES) | {".eh_frame", ".gnu_debugdata", ".dynsym"}

ADDR_LIMIT = 2**63                     # addresses (and address ranges) stay int64-safe
APS2_MAX_PER_BYTE = 8                  # decoded relocations per byte of APS2 data (libapp: ~0.3)
LEB_MAX_BYTES = 10                     # a 64-bit value needs at most 10 LEB128 bytes
MAX_RELOCS = 2_000_000                 # decoded relocations, all sections together (libapp 359020: ~220k)
MINI_MAX_INPUT = 64 << 20              # .gnu_debugdata, compressed (libapp 359020: 1.6 MB)
MINI_MAX_OUTPUT = 256 << 20            # and decompressed (libapp 359020: 11 MB)
MINI_MEMLIMIT = 128 << 20              # xz decoder memory


class ElfError(M.MachOError, ValueError):
    pass


def _unpack(fmt, buf, i, end=None, what="read"):
    """struct.unpack_from, but only inside buf[:end]."""
    end = len(buf) if end is None else end
    size = struct.calcsize(fmt)
    if i < 0 or i + size > end:
        raise ElfError(f"{what}: {size} bytes at {i:#x} run past {end:#x}")
    return struct.unpack_from(fmt, buf, i)


def _leb(buf, i, end, signed):
    out = shift = 0
    at = i
    for _ in range(LEB_MAX_BYTES):
        if i >= end:
            raise ElfError(f"LEB128 at {i:#x} runs past {end:#x}")
        b = buf[i]
        i += 1
        out |= (b & 0x7F) << shift
        shift += 7
        if not b & 0x80:
            if signed and b & 0x40:
                out -= 1 << shift
            if not (-2**63 <= out < 2**63 if signed else out < 2**64):
                raise ElfError(f"LEB128 at {at:#x}: {out:#x} is out of the 64-bit {'signed' if signed else 'unsigned'} range")
            return out, i
    raise ElfError(f"LEB128 at {i - LEB_MAX_BYTES:#x} is longer than {LEB_MAX_BYTES} bytes")


def _sleb(buf, i, end=None):
    return _leb(buf, i, len(buf) if end is None else end, True)


def _uleb(buf, i, end=None):
    return _leb(buf, i, len(buf) if end is None else end, False)


APS2_BY_INFO, APS2_BY_DELTA, APS2_BY_ADDEND, APS2_HAS_ADDEND = 1, 2, 4, 8


def unpack_aps2(buf, budget=None):
    """[(r_offset, r_info, r_addend)] from Android's packed relocation format ("APS2" + SLEB128s:
    count, first offset, then groups of {size, flags, [offset delta], [info], [addend]}; the
    offset and the addend are running sums). budget: the most relocations it may decode."""
    budget = MAX_RELOCS if budget is None else budget
    n = len(buf)
    if bytes(buf[:4]) != b"APS2":
        raise ElfError("packed relocations: no APS2 magic")
    i = 4
    count, i = _sleb(buf, i, n)
    offset, i = _sleb(buf, i, n)
    if not 0 <= count <= budget:
        raise ElfError(f"packed relocations: count {count} out of range (budget {budget})")
    if count > APS2_MAX_PER_BYTE * n + 64:
        raise ElfError(f"packed relocations: {count} relocations in {n} bytes is denser than {APS2_MAX_PER_BYTE} a byte")
    addend, out = 0, []
    BY_INFO, BY_DELTA, BY_ADDEND, HAS_ADDEND = APS2_BY_INFO, APS2_BY_DELTA, APS2_BY_ADDEND, APS2_HAS_ADDEND
    while len(out) < count:
        size, i = _sleb(buf, i, n)
        flags, i = _sleb(buf, i, n)
        if size <= 0 or len(out) + size > count:
            raise ElfError("packed relocations: bad group size")
        if flags < 0 or flags & ~0xF:
            raise ElfError(f"packed relocations: unknown group flags {flags:#x}")
        if flags & BY_ADDEND and not flags & HAS_ADDEND:
            raise ElfError("packed relocations: a group grouped by addend without an addend")
        if flags & BY_DELTA:
            delta, i = _sleb(buf, i, n)
        if flags & BY_INFO:
            info, i = _sleb(buf, i, n)
        if flags & HAS_ADDEND and flags & BY_ADDEND:
            d, i = _sleb(buf, i, n)
            addend += d
        elif not flags & HAS_ADDEND:
            addend = 0
        # every relocation of the group reads at least one byte per field it doesn't share
        per = (not flags & BY_DELTA) + (not flags & BY_INFO) + bool(flags & HAS_ADDEND and not flags & BY_ADDEND)
        if per * size > n - i:
            raise ElfError(f"packed relocations: a group of {size} needs more than the {n - i} bytes left")
        for _ in range(size):
            if flags & BY_DELTA:
                offset += delta
            else:
                d, i = _sleb(buf, i, n)
                offset += d
            if not flags & BY_INFO:
                info, i = _sleb(buf, i, n)
            if flags & HAS_ADDEND and not flags & BY_ADDEND:
                d, i = _sleb(buf, i, n)
                addend += d
            if not 0 <= offset < 2**64:
                raise ElfError(f"packed relocations: offset {offset:#x} is outside 0..2**64")
            if not -2**63 <= addend < 2**63:
                raise ElfError(f"packed relocations: addend {addend:#x} is outside the int64 range")
            out.append((offset, info & (2**64 - 1), addend))
    return out


def unpack_relr(buf, budget=None):
    """Addresses relocated by a RELR section (an address, then bitmaps of the next 63 words).
    budget: the most relocations it may decode."""
    budget = MAX_RELOCS if budget is None else budget
    if len(buf) % 8:
        raise ElfError(f"RELR: size {len(buf)} is not a multiple of 8")
    out, base = [], None
    for (w,) in struct.iter_unpack("<Q", buf):
        if not w & 1:
            out.append(w)
            base = w + 8
        else:
            if base is None:
                raise ElfError("RELR: a bitmap before the first address")
            for k in range(63):
                if (w >> (k + 1)) & 1:
                    out.append(base + 8 * k)
            base += 63 * 8
        if len(out) > budget:
            raise ElfError(f"RELR: more than the {budget} relocations left in the budget")
    return out


EH_ENC = {0x00: "<Q", 0x02: "<H", 0x03: "<I", 0x04: "<Q", 0x0A: "<h", 0x0B: "<i", 0x0C: "<q"}


def _read_enc(buf, i, enc, va, end=None):
    """A DW_EH_PE-encoded value at buf[i] (va: the address of buf[0]): (value, next i)."""
    code = EH_ENC.get(enc & 0x0F)
    if code is None:
        raise ElfError(f".eh_frame: pointer encoding {enc:#x} not handled")
    (v,) = _unpack(code, buf, i, end, ".eh_frame pointer")
    if enc & 0x70 == 0x10:                                   # pcrel
        v += va + i
    elif enc & 0x70:
        raise ElfError(f".eh_frame: pointer application {enc:#x} not handled")
    return v & (2**64 - 1), i + struct.calcsize(code)


def _cie_fde_encoding(buf, j, end, va):
    """The FDE pointer encoding of the CIE whose body (after the CIE id) starts at buf[j]."""
    if j >= end:
        raise ElfError(".eh_frame: CIE too short")
    version = buf[j]
    j += 1
    aug_end = buf.find(b"\0", j, end)
    if aug_end < 0:
        raise ElfError(".eh_frame: CIE augmentation string runs past the CIE")
    aug = bytes(buf[j:aug_end]).decode("ascii", "replace")
    j = aug_end + 1
    _, j = _uleb(buf, j, end)
    _, j = _sleb(buf, j, end)
    if version == 1:
        j += 1
    else:
        _, j = _uleb(buf, j, end)
    enc = 0x00
    if aug.startswith("z"):
        _, j = _uleb(buf, j, end)
        for c in aug[1:]:
            if j >= end:
                raise ElfError(".eh_frame: CIE augmentation data runs past the CIE")
            if c == "R":
                enc = buf[j]
                j += 1
            elif c == "L":
                j += 1
            elif c == "P":
                _, j = _read_enc(buf, j + 1, buf[j] & 0x7F, va, end)
            else:
                break                                        # unknown: the rest can't be read
    return enc


def eh_frame_starts(buf, va):
    """[(pc_begin, pc_range)] of every FDE in an .eh_frame section (va: its address)."""
    out, cies, i, n = [], {}, 0, len(buf)
    while i + 4 <= n:
        (length,) = _unpack("<I", buf, i, n, ".eh_frame length")
        if length == 0:
            break
        start = i + 4
        if length == 0xFFFFFFFF:
            (length,) = _unpack("<Q", buf, start, n, ".eh_frame extended length")
            start += 8
        end = start + length
        if length < 4 or end > n:
            raise ElfError(f".eh_frame: entry at {i:#x} (length {length:#x}) runs past the section ({n:#x})")
        (cid,) = _unpack("<I", buf, start, end, ".eh_frame CIE id")
        if cid == 0:                                         # a CIE: its FDE pointer encoding
            cies[i] = _cie_fde_encoding(buf, start + 4, end, va)
        else:                                                # an FDE
            enc = cies.get(start - cid)
            if enc is None:
                raise ElfError(f".eh_frame: FDE at {i:#x} points at {start - cid:#x}, which is no CIE")
            pc, j = _read_enc(buf, start + 4, enc, va, end)
            rng, _ = _read_enc(buf, j, enc & 0x0F, va, end)
            out.append((pc, rng))
        i = end
    return out


def section_headers(d, what, read=READ_SECTIONS):
    """{name: (sh_name, sh_type, flags, addr, offset, size, link, info, align, entsize)} of an
    ELF64 little-endian file, with the header table, the names and every section's file range
    (except SHT_NOBITS) checked to lie inside the file. The name table and every section named in
    `read` (the ones whose bytes get read) must be file-backed, and those names unique."""
    n = len(d)
    if n < 64 or bytes(d[:6]) != b"\x7fELF\x02\x01":
        raise ElfError(f"{what}: not a little-endian ELF64 file")
    (shoff,) = _unpack("<Q", d, 0x28, n, f"{what}: header")
    shentsize, shnum, shstrndx = _unpack("<HHH", d, 0x3A, n, f"{what}: header")
    if not shnum or shentsize != 64 or shoff + shnum * 64 > n:
        raise ElfError(f"{what}: section header table ({shnum} x {shentsize} at {shoff:#x}) not inside the file ({n:#x})")
    if shstrndx >= shnum:
        raise ElfError(f"{what}: section name table index {shstrndx} out of range")
    raw = [struct.unpack_from("<IIQQQQIIQQ", d, shoff + 64 * k) for k in range(shnum)]
    for k, s in enumerate(raw):
        if s[1] != SHT_NOBITS and s[4] + s[5] > n:
            raise ElfError(f"{what}: section {k} ({s[5]:#x} bytes at {s[4]:#x}) runs past the end of the file ({n:#x})")
        if s[3] + s[5] > ADDR_LIMIT:
            raise ElfError(f"{what}: section {k} address range ({s[5]:#x} bytes at {s[3]:#x}) is over {ADDR_LIMIT:#x}")
    if raw[shstrndx][1] == SHT_NOBITS:
        raise ElfError(f"{what}: the section name table has no file bytes (SHT_NOBITS)")
    so, ssize = raw[shstrndx][4], raw[shstrndx][5]
    out = {}
    for s in raw:
        if s[0] >= ssize:
            raise ElfError(f"{what}: section name offset {s[0]:#x} outside the name table")
        e = d.find(b"\0", so + s[0], so + ssize)
        if e < 0:
            raise ElfError(f"{what}: section name at {s[0]:#x} not terminated")
        name = bytes(d[so + s[0]:e]).decode("ascii", "replace")
        if name in read:
            if name in out:
                raise ElfError(f"{what}: more than one {name} section")
            if s[1] == SHT_NOBITS:
                raise ElfError(f"{what}: {name} has no file bytes (SHT_NOBITS)")
        out.setdefault(name, s)
    return out


def _mini_eh_frame(elf):
    """The FDEs of the .eh_frame inside an uncompressed MiniDebugInfo ELF."""
    sec = section_headers(elf, ".gnu_debugdata", read={".eh_frame"}).get(".eh_frame")
    if not sec:
        return []
    return eh_frame_starts(elf[sec[4]:sec[4] + sec[5]], sec[3])


def decompress_mini(raw):
    """.gnu_debugdata's xz stream (any bytes-like object), with its input, output and decoder
    memory capped. Exactly one stream: anything after it is refused."""
    import lzma
    if len(raw) > MINI_MAX_INPUT:
        raise ElfError(f".gnu_debugdata: {len(raw)} bytes compressed, over the {MINI_MAX_INPUT} limit")
    dec = lzma.LZMADecompressor(format=lzma.FORMAT_XZ, memlimit=MINI_MEMLIMIT)
    try:
        out = dec.decompress(raw, max_length=MINI_MAX_OUTPUT)
    except lzma.LZMAError as e:
        raise ElfError(f".gnu_debugdata: {e}")
    if not dec.eof:
        if len(out) >= MINI_MAX_OUTPUT:
            raise ElfError(f".gnu_debugdata: decompresses to more than {MINI_MAX_OUTPUT} bytes")
        raise ElfError(".gnu_debugdata: truncated xz stream")
    if dec.unused_data:
        raise ElfError(f".gnu_debugdata: {len(dec.unused_data)} bytes after the xz stream")
    return out


def _relative_target(r_off, addend):
    """R_AARCH64_RELATIVE: load base (0) + addend, which must be a real address."""
    if addend < 0:
        raise ElfError(f"relocation at {r_off:#x}: negative addend {addend} points below the load base")
    return addend


class ElfArm64Image(M.MachOImage):
    def __init__(self, path, data=None):   # noqa: C901  (parsing, top to bottom)
        """path: the library; data: its bytes, if already read (path then only names it)."""
        self.path = path
        if data is None:
            with open(path, "rb") as f:
                data = f.read()
        self.data = bytearray(data)
        d = self.data
        n = len(d)
        if n < 64 or d[:7] != b"\x7fELF\x02\x01\x01" or struct.unpack_from("<HH", d, 16) != (ET_DYN, EM_AARCH64):
            raise ElfError(f"{path}: not a little-endian ELF64 AArch64 shared object")
        phoff, shoff = struct.unpack_from("<QQ", d, 32)
        phentsize, phnum = struct.unpack_from("<HH", d, 54)
        if not phnum or phentsize != 56 or phoff + phnum * 56 > n:
            raise ElfError(f"{path}: program header table ({phnum} x {phentsize} at {phoff:#x}) not inside the file")
        self.segs = {}
        for k in range(phnum):
            p_type, _flags, off, va, _pa, fs, ms = struct.unpack_from("<IIQQQQQ", d, phoff + k * 56)
            if p_type == PT_LOAD:
                if fs > ms or off + fs > n:
                    raise ElfError(f"{path}: PT_LOAD {k} ({fs:#x} bytes at {off:#x}) not inside the file")
                if va + ms > ADDR_LIMIT:
                    raise ElfError(f"{path}: PT_LOAD {k} address range ({ms:#x} bytes at {va:#x}) is over {ADDR_LIMIT:#x}")
                self.segs[f"LOAD{k}"] = (va, ms, off, fs)
        if not self.segs:
            raise ElfError(f"{path}: no PT_LOAD segments")
        self.elf_secs = section_headers(d, path)
        self.base = 0
        if ".text" not in self.elf_secs:
            raise ElfError(f"{path}: no .text")
        # (rva, size, fileoff) of the file-backed sections, under their ELF names; the ones the
        # finders read also under the Mach-O name, from the exact ELF name only (an ELF section
        # that is itself called "__TEXT,__text" etc. is left out)
        self.secs = {n: (s[3], s[5], s[4]) for n, s in self.elf_secs.items()
                     if s[1] != SHT_NOBITS and n not in ALIASES.values()}
        for n, alias in ALIASES.items():
            if n in self.elf_secs:
                self.secs[alias] = self.secs[n]
        t_rva, t_size, t_off = self.secs["__TEXT,__text"]
        self.text_rva, self.text_off = t_rva, t_off
        self.text = np.frombuffer(bytes(memoryview(d)[t_off:t_off + t_size - t_size % 4]), dtype="<u4")
        self.fixups = None
        self.fstarts = None
        self._refs = self._funcs = self._calls = self._qwords = None
        self.cs = M.Cs(M.CS_ARCH_ARM64, M.CS_MODE_ARM) if M.Cs else None

    # --- functions: the FDEs of .eh_frame and of .gnu_debugdata's (Android's MiniDebugInfo: an
    # xz-compressed ELF whose .eh_frame covers the functions the shipped one leaves out), and
    # .dynsym's FUNC symbols
    def _eh_starts(self):
        starts = []
        s = self.elf_secs.get(".eh_frame")
        if s:
            starts += [pc for pc, _ in eh_frame_starts(bytes(self.data[s[4]:s[4] + s[5]]), s[3])]
        s = self.elf_secs.get(".gnu_debugdata")
        if s:
            if s[5] > MINI_MAX_INPUT:                      # before touching its bytes
                raise ElfError(f".gnu_debugdata: {s[5]} bytes compressed, over the {MINI_MAX_INPUT} limit")
            with memoryview(self.data) as mv:
                mini = decompress_mini(mv[s[4]:s[4] + s[5]])
            starts += [pc for pc, _ in _mini_eh_frame(mini)]
        return starts

    def _sym_starts(self):
        s = self.elf_secs.get(".dynsym")
        if not s:
            return []
        off, size, entsize = s[4], s[5], s[9]
        if size % 24 or entsize not in (0, 24):
            raise ElfError(f".dynsym: size {size} / entsize {entsize} is not whole 24-byte symbols")
        out = []
        for k in range(size // 24):
            _name, info, _other, shndx, value, _sz = struct.unpack_from("<IBBHQQ", self.data, off + 24 * k)
            if info & 0xF == 2 and shndx and value:          # STT_FUNC, defined
                out.append(value)
        return out

    def _build_funcs(self):
        t0, t1 = self.text_rva, self.text_rva + len(self.text) * 4
        starts = sorted({a for a in self._eh_starts() + self._sym_starts() if t0 <= a < t1})
        if not starts:
            raise ElfError("no function starts (.eh_frame_hdr or .dynsym)")
        b = np.array(starts, dtype=np.int64)
        self._funcs = (b, np.append(b[1:], t1))

    # --- R_AARCH64_RELATIVE relocations: {address: target}
    def relative_relocs(self):
        cache = self.__dict__.get("_relocs")
        if cache is not None:
            return cache
        out = {}
        budget = MAX_RELOCS                              # decoded entries, every section together
        with memoryview(self.data) as mv:
            for s in self.elf_secs.values():
                sh_type, off, size = s[1], s[4], s[5]
                if sh_type not in (SHT_RELA, SHT_ANDROID_RELA, SHT_RELR, SHT_ANDROID_RELR):
                    continue
                buf = mv[off:off + size]
                if sh_type == SHT_RELA:
                    if size % 24:
                        raise ElfError(f"RELA: size {size} is not a whole number of 24-byte records")
                    if size // 24 > budget:
                        raise ElfError(f"RELA: {size // 24} relocations, over the {budget} left in the budget")
                    budget -= size // 24
                    for r_off, r_info, r_add in struct.iter_unpack("<QQq", buf):
                        if r_info & 0xFFFFFFFF == R_AARCH64_RELATIVE:
                            out[r_off] = _relative_target(r_off, r_add)
                elif sh_type == SHT_ANDROID_RELA:
                    relocs = unpack_aps2(buf, budget)
                    budget -= len(relocs)
                    for r_off, r_info, r_add in relocs:
                        if r_info & 0xFFFFFFFF == R_AARCH64_RELATIVE:
                            out[r_off] = _relative_target(r_off, r_add)
                else:
                    addrs = unpack_relr(buf, budget)
                    budget -= len(addrs)
                    for a in addrs:
                        try:                             # all 8 bytes in one segment's file range
                            o = self.rva_to_off(a)
                            if self.rva_to_off(a + 7) != o + 7:
                                continue
                        except M.MachOError:
                            continue                     # in .bss or outside every segment
                        out[a] = struct.unpack_from("<Q", self.data, o)[0]
        self._relocs = out
        return out

    def qwords(self):
        """[(section rva, uint64 array)] for .data.rel.ro and .data with the relative relocations
        applied (a pointer reads as its target's address)."""
        if self._qwords is not None:
            return self._qwords
        relocs = self.relative_relocs()
        # addresses and targets are uint64 (Python ints in relocs), kept uint64 here: no int64 cast
        ra = np.fromiter(relocs.keys(), dtype=np.uint64, count=len(relocs))
        rv = np.fromiter(relocs.values(), dtype=np.uint64, count=len(relocs))
        out = []
        for name in ("__DATA_CONST,__const", "__DATA,__data"):
            if name not in self.secs:
                continue
            rva, size, fo = self.secs[name]
            q = np.frombuffer(memoryview(self.data)[fo:fo + size - size % 8], dtype="<u8").copy()
            lo, hi = np.uint64(rva), np.uint64(rva + len(q) * 8)   # both <= ADDR_LIMIT
            inside = (ra >= lo) & (ra < hi)
            rel = ra[inside] - lo
            aligned = rel % np.uint64(8) == 0
            q[(rel[aligned] // np.uint64(8)).astype(np.intp)] = rv[inside][aligned]
            out.append((rva, q))
        self._qwords = out
        return out
