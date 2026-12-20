"""An arm64 ELF shared object (Android's libapp.so) behind macho.MachOImage's interface, so the mac
arm64 finders (mac_symbols.py, mac_ui_symbols.py) run on it unchanged.

Addresses are virtual addresses (the library's load base is 0), like the RVAs on the other
platforms. What differs from Mach-O, and how it is handled:
  - Function starts come from .eh_frame_hdr's search table (plus the function symbols in .dynsym);
    a function ends where the next one starts, as with LC_FUNCTION_STARTS.
  - Pointers in .data.rel.ro and .data are 0 on disk: R_AARCH64_RELATIVE relocations hold their
    targets. They are read from .rela.dyn: plain RELA, or Android's packed "APS2" form
    (SHT_ANDROID_RELA), and from RELR sections. qwords() returns the data with them applied.
  - Sections are looked up under the Mach-O names the finders use: .text as __TEXT,__text,
    .rodata as __TEXT,__const, .data.rel.ro as __DATA_CONST,__const, .data as __DATA,__data.
"""
import struct

import numpy as np

import macho as M

ET_DYN, EM_AARCH64 = 3, 183
PT_LOAD = 1
SHT_RELA, SHT_RELR, SHT_ANDROID_RELA, SHT_ANDROID_RELR = 4, 19, 0x60000002, 0x6FFFFF00
R_AARCH64_RELATIVE = 1027
ALIASES = {".text": "__TEXT,__text", ".rodata": "__TEXT,__const",
           ".data.rel.ro": "__DATA_CONST,__const", ".data": "__DATA,__data"}


class ElfError(M.MachOError):
    pass


def _sleb(buf, i):
    out = shift = 0
    while True:
        b = buf[i]
        i += 1
        out |= (b & 0x7F) << shift
        shift += 7
        if not b & 0x80:
            if b & 0x40:
                out -= 1 << shift
            return out, i


def unpack_aps2(buf):
    """[(r_offset, r_info, r_addend)] from Android's packed relocation format ("APS2" + SLEB128s:
    count, first offset, then groups of {size, flags, [offset delta], [info], [addend]}; the
    offset and the addend are running sums)."""
    if bytes(buf[:4]) != b"APS2":
        raise ElfError("packed relocations: no APS2 magic")
    i = 4
    count, i = _sleb(buf, i)
    offset, i = _sleb(buf, i)
    addend, out = 0, []
    BY_INFO, BY_DELTA, BY_ADDEND, HAS_ADDEND = 1, 2, 4, 8
    while len(out) < count:
        size, i = _sleb(buf, i)
        flags, i = _sleb(buf, i)
        if size <= 0 or len(out) + size > count:
            raise ElfError("packed relocations: bad group size")
        if flags & BY_DELTA:
            delta, i = _sleb(buf, i)
        if flags & BY_INFO:
            info, i = _sleb(buf, i)
        if flags & HAS_ADDEND and flags & BY_ADDEND:
            d, i = _sleb(buf, i)
            addend += d
        elif not flags & HAS_ADDEND:
            addend = 0
        for _ in range(size):
            if flags & BY_DELTA:
                offset += delta
            else:
                d, i = _sleb(buf, i)
                offset += d
            if not flags & BY_INFO:
                info, i = _sleb(buf, i)
            if flags & HAS_ADDEND and not flags & BY_ADDEND:
                d, i = _sleb(buf, i)
                addend += d
            out.append((offset & (2**64 - 1), info, addend))
    return out


def unpack_relr(buf):
    """Addresses relocated by a RELR section (an address, then bitmaps of the next 63 words)."""
    out, base = [], 0
    for (w,) in struct.iter_unpack("<Q", bytes(buf[:len(buf) - len(buf) % 8])):
        if not w & 1:
            out.append(w)
            base = w + 8
        else:
            for k in range(63):
                if (w >> (k + 1)) & 1:
                    out.append(base + 8 * k)
            base += 63 * 8
    return out


def _uleb(buf, i):
    out = shift = 0
    while True:
        b = buf[i]
        i += 1
        out |= (b & 0x7F) << shift
        shift += 7
        if not b & 0x80:
            return out, i


def _read_enc(buf, i, enc, va):
    """A DW_EH_PE-encoded value at buf[i] (va: the address of buf[0]): (value, next i)."""
    fmt = enc & 0x0F
    size, code = {0x00: (8, "<Q"), 0x02: (2, "<H"), 0x03: (4, "<I"), 0x04: (8, "<Q"),
                  0x0A: (2, "<h"), 0x0B: (4, "<i"), 0x0C: (8, "<q")}.get(fmt, (None, None))
    if size is None:
        raise ElfError(f".eh_frame: pointer encoding {enc:#x} not handled")
    (v,) = struct.unpack_from(code, buf, i)
    if enc & 0x70 == 0x10:                                   # pcrel
        v += va + i
    elif enc & 0x70:
        raise ElfError(f".eh_frame: pointer application {enc:#x} not handled")
    return v & (2**64 - 1), i + size


def eh_frame_starts(buf, va):
    """[(pc_begin, pc_range)] of every FDE in an .eh_frame section (va: its address)."""
    out, cies, i, n = [], {}, 0, len(buf)
    while i + 4 <= n:
        (length,) = struct.unpack_from("<I", buf, i)
        if length == 0:
            break
        start = i + 4
        if length == 0xFFFFFFFF:
            (length,) = struct.unpack_from("<Q", buf, start)
            start += 8
        end = start + length
        (cid,) = struct.unpack_from("<I", buf, start)
        if cid == 0:                                         # a CIE: its FDE pointer encoding
            j = start + 4
            version = buf[j]
            j += 1
            aug_end = buf.index(b"\0", j)
            aug = bytes(buf[j:aug_end]).decode("ascii", "replace")
            j = aug_end + 1
            _, j = _uleb(buf, j)
            _, j = _sleb(buf, j)
            if version == 1:
                j += 1
            else:
                _, j = _uleb(buf, j)
            enc = 0x00
            if aug.startswith("z"):
                _, j = _uleb(buf, j)
                for c in aug[1:]:
                    if c == "R":
                        enc = buf[j]
                        j += 1
                    elif c == "L":
                        j += 1
                    elif c == "P":
                        penc = buf[j]
                        _, j = _read_enc(buf, j + 1, penc & 0x7F, va)
            cies[i] = enc
        else:                                                # an FDE
            cie = start - cid
            enc = cies.get(cie)
            if enc is None:
                raise ElfError(f".eh_frame: FDE at {i:#x} has no CIE")
            pc, j = _read_enc(buf, start + 4, enc, va)
            rng, _ = _read_enc(buf, j, enc & 0x0F, va)
            out.append((pc, rng))
        i = end
    return out


def _mini_eh_frame(elf):
    """The FDEs of the .eh_frame inside an uncompressed MiniDebugInfo ELF."""
    if elf[:4] != b"\x7fELF":
        raise ElfError(".gnu_debugdata: not an ELF")
    (shoff,) = struct.unpack_from("<Q", elf, 0x28)
    shentsize, shnum, shstrndx = struct.unpack_from("<HHH", elf, 0x3A)
    secs = [struct.unpack_from("<IIQQQQIIQQ", elf, shoff + k * shentsize) for k in range(shnum)]
    so = secs[shstrndx][4]
    for sec in secs:
        if elf[so + sec[0]:elf.index(b"\0", so + sec[0])] == b".eh_frame":
            return eh_frame_starts(elf[sec[4]:sec[4] + sec[5]], sec[3])
    return []


class ElfArm64Image(M.MachOImage):
    def __init__(self, path):   # noqa: C901  (parsing, top to bottom)
        self.path = path
        self.data = bytearray(open(path, "rb").read())
        d = self.data
        if len(d) < 64 or d[:7] != b"\x7fELF\x02\x01\x01" or struct.unpack_from("<HH", d, 16) != (ET_DYN, EM_AARCH64):
            raise ElfError(f"{path}: not a little-endian ELF64 AArch64 shared object")
        phoff, shoff = struct.unpack_from("<QQ", d, 32)
        phentsize, phnum, shentsize, shnum, shstrndx = struct.unpack_from("<HHHHH", d, 54)
        self.segs = {}
        for k in range(phnum):
            p_type, _flags, off, va, _pa, fs, ms = struct.unpack_from("<IIQQQQQ", d, phoff + k * phentsize)
            if p_type == PT_LOAD:
                self.segs[f"LOAD{k}"] = (va, ms, off, fs)
        if not self.segs:
            raise ElfError(f"{path}: no PT_LOAD segments")
        if not shnum or shoff + shnum * shentsize > len(d):
            raise ElfError(f"{path}: no section headers")
        raw = [struct.unpack_from("<IIQQQQIIQQ", d, shoff + k * shentsize) for k in range(shnum)]
        so = raw[shstrndx][4]

        def name(n):
            end = d.index(b"\0", so + n)
            return bytes(d[so + n:end]).decode("ascii", "replace")
        self.elf_secs = {name(s[0]): s for s in raw}
        self.base = 0
        self.secs = {}
        for n, s in self.elf_secs.items():
            self.secs[ALIASES.get(n, n)] = (s[3], s[5], s[4])     # (rva, size, fileoff)
        if "__TEXT,__text" not in self.secs:
            raise ElfError(f"{path}: no .text")
        t_rva, t_size, t_off = self.secs["__TEXT,__text"]
        self.text_rva, self.text_off = t_rva, t_off
        self.text = np.frombuffer(bytes(d[t_off:t_off + t_size - t_size % 4]), dtype="<u4")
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
            import lzma
            try:
                mini = lzma.decompress(bytes(self.data[s[4]:s[4] + s[5]]))
            except lzma.LZMAError as e:
                raise ElfError(f".gnu_debugdata: {e}")
            starts += [pc for pc, _ in _mini_eh_frame(mini)]
        return starts

    def _sym_starts(self):
        s = self.elf_secs.get(".dynsym")
        if not s:
            return []
        off, size = s[4], s[5]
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
        for s in self.elf_secs.values():
            sh_type, off, size = s[1], s[4], s[5]
            buf = self.data[off:off + size]
            if sh_type == SHT_RELA:
                for r_off, r_info, r_add in struct.iter_unpack("<QQq", bytes(buf[:size - size % 24])):
                    if r_info & 0xFFFFFFFF == R_AARCH64_RELATIVE:
                        out[r_off] = r_add
            elif sh_type == SHT_ANDROID_RELA:
                for r_off, r_info, r_add in unpack_aps2(buf):
                    if r_info & 0xFFFFFFFF == R_AARCH64_RELATIVE:
                        out[r_off] = r_add
            elif sh_type in (SHT_RELR, SHT_ANDROID_RELR):
                for a in unpack_relr(buf):
                    try:
                        o = self.rva_to_off(a)
                    except M.MachOError:
                        continue
                    out[a] = struct.unpack_from("<Q", self.data, o)[0]
        self._relocs = out
        return out

    def qwords(self):
        """[(section rva, uint64 array)] for .data.rel.ro and .data with the relative relocations
        applied (a pointer reads as its target's address)."""
        if self._qwords is not None:
            return self._qwords
        relocs = self.relative_relocs()
        if relocs:
            ra = np.fromiter(relocs.keys(), dtype=np.int64, count=len(relocs))
            rv = np.fromiter(relocs.values(), dtype=np.int64, count=len(relocs)).astype(np.uint64)
        out = []
        for name in ("__DATA_CONST,__const", "__DATA,__data"):
            if name not in self.secs:
                continue
            rva, size, fo = self.secs[name]
            q = np.frombuffer(bytes(self.data[fo:fo + size - size % 8]), dtype="<u8").copy()
            if relocs:
                hit = (ra >= rva) & (ra < rva + len(q) * 8) & ((ra - rva) % 8 == 0)
                q[(ra[hit] - rva) // 8] = rv[hit]
            out.append((rva, q))
        self._qwords = out
        return out
