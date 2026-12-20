"""A Windows ARM64 PE (Discord.exe of the win arm64 Phoenix build) behind macho.MachOImage's
interface, so the mac arm64 finders (mac_symbols.py, mac_ui_symbols.py) run on it unchanged.

Addresses are RVAs (the image base is not added), as on the other platforms. What differs from
Mach-O, and how it is handled:
  - Function starts come from .pdata (the exception directory: 8-byte ARM64 RUNTIME_FUNCTIONs),
    except packed entries for prologue-less fragments (Flag 2), plus every BL target in .text (leaf
    functions need no .pdata entry), plus the first instruction after a .pdata function's range
    (its length from the packed record or the .xdata header) when that isn't alignment padding,
    plus every address in .text a base-relocated pointer holds (vtable slots: leaf functions only
    called through a pointer). A function ends where the next one starts, as with
    LC_FUNCTION_STARTS.
  - .text is larger than a BL's +-128 MB reach, so the linker puts range-extension thunks
    (`adrp x16, f; add x16, x16, :lo12:f; br x16`) between functions. call_index() and callers()
    see through them: a BL or B to a thunk counts as one to its target (and disasm() shows it
    so), and the thunk's own ADRP + ADD is left out of refs().
  - Pointers on disk are absolute (ImageBase + RVA); the base relocations (IMAGE_REL_BASED_DIR64)
    say where they are. qwords() gives .rdata and .data with each relocated slot turned into the
    RVA it points at, so plain integers (a str's length, a line number) are left alone.
  - Sections answer to the Mach-O names the finders use: .text as __TEXT,__text, .rdata as both
    __TEXT,__const (strings) and __DATA_CONST,__const (vtables, panic Locations), .data as
    __DATA,__data.
  - Rust source paths are Windows paths with mixed separators ("…/discord-desktop/src\\platform\\
    rpc_modals.rs"); strings() matches a "/"-separated .rs path against either separator.

The 515 MB executable is memory-mapped, not read, and .text/.rdata are numpy views of the mapping;
only qwords() copies .rdata (it has to rewrite the relocated slots).

The input is untrusted: every read is bounds-checked, and anything malformed raises PeError (a
MachOError and a ValueError) instead of reading past a buffer or blowing up memory.
"""
import mmap
import struct

import numpy as np

import macho as M

IMAGE_FILE_MACHINE_ARM64 = 0xAA64
PE32_PLUS = 0x20B
DIR_EXCEPTION, DIR_BASERELOC = 3, 5
REL_ABSOLUTE, REL_DIR64 = 0, 10
ALIASES = {".text": ("__TEXT,__text",), ".rdata": ("__TEXT,__const", "__DATA_CONST,__const"),
           ".data": ("__DATA,__data",)}
STRING_SECTIONS = (".rdata", ".rodata")
PADDING = (0x00000000, 0xD503201F, 0xD4200000)     # udf #0, nop, brk #0
MAX_SECTIONS = 96
MAX_PDATA = 16_000_000                             # RUNTIME_FUNCTIONs (2.0.101989: 1.94 M)
MAX_RELOCS = 32_000_000                            # base relocation entries (2.0.101989: ~0.7 M)


class PeError(M.MachOError, ValueError):
    pass


def _unpack(fmt, buf, i, end=None, what="read"):
    """struct.unpack_from, but only inside buf[:end]."""
    end = len(buf) if end is None else min(end, len(buf))
    size = struct.calcsize(fmt)
    if i < 0 or i + size > end:
        raise PeError(f"{what}: {size} bytes at {i:#x} run past {end:#x}")
    return struct.unpack_from(fmt, buf, i)


def parse_headers(d, what="PE"):
    """(image_base, {name: (rva, vsize, fileoff, rawsize)}, [(dir rva, dir size)] * 16) of a PE32+
    ARM64 image, with the header and section tables, and each section's file range, checked."""
    n = len(d)
    if n < 0x40 or bytes(d[:2]) != b"MZ":
        raise PeError(f"{what}: not a PE file (no MZ header)")
    (pe,) = _unpack("<I", d, 0x3C, n, f"{what}: e_lfanew")
    if bytes(d[pe:pe + 4]) != b"PE\0\0" or pe + 24 > n:
        raise PeError(f"{what}: no PE signature at {pe:#x}")
    machine, nsec, _ts, _sym, _nsym, optsz, _chars = _unpack("<HHIIIHH", d, pe + 4, n, f"{what}: COFF header")
    if machine != IMAGE_FILE_MACHINE_ARM64:
        raise PeError(f"{what}: machine {machine:#x}, expected ARM64 ({IMAGE_FILE_MACHINE_ARM64:#x})")
    opt = pe + 24
    if optsz < 112 or opt + optsz > n:
        raise PeError(f"{what}: optional header ({optsz:#x} bytes at {opt:#x}) not inside the file")
    (magic,) = _unpack("<H", d, opt, n, f"{what}: optional header")
    if magic != PE32_PLUS:
        raise PeError(f"{what}: optional header magic {magic:#x}, expected PE32+ ({PE32_PLUS:#x})")
    (base,) = _unpack("<Q", d, opt + 24, n, f"{what}: ImageBase")
    if base % 0x1000:
        raise PeError(f"{what}: ImageBase {base:#x} is not page-aligned")
    (ndirs,) = _unpack("<I", d, opt + 108, n, f"{what}: NumberOfRvaAndSizes")
    ndirs = min(ndirs, 16)
    if 112 + 8 * ndirs > optsz:
        raise PeError(f"{what}: {ndirs} data directories don't fit the optional header")
    dirs = [_unpack("<II", d, opt + 112 + 8 * k, opt + optsz, f"{what}: data directory") for k in range(ndirs)]
    dirs += [(0, 0)] * (16 - ndirs)
    if not 0 < nsec <= MAX_SECTIONS:
        raise PeError(f"{what}: {nsec} sections")
    st = opt + optsz
    if st + 40 * nsec > n:
        raise PeError(f"{what}: section table ({nsec} x 40 at {st:#x}) runs past the end of the file ({n:#x})")
    secs = {}
    for k in range(nsec):
        name, vsize, rva, rawsize, rawoff = struct.unpack_from("<8sIIII", d, st + 40 * k)
        name = name.rstrip(b"\0").decode("ascii", "replace")
        if rawsize and rawoff + rawsize > n:
            raise PeError(f"{what}: section {name} ({rawsize:#x} bytes at {rawoff:#x}) runs past the end of the file ({n:#x})")
        if name in secs:
            raise PeError(f"{what}: two sections named {name}")
        secs[name] = (rva, vsize, rawoff, rawsize)
    return base, secs, dirs


def pdata_entries(d, off, size, what=".pdata"):
    """The (BeginAddress, UnwindData) pairs of an ARM64 exception directory, as a uint32 (n, 2) view."""
    if size % 8:
        raise PeError(f"{what}: size {size:#x} is not a whole number of 8-byte entries")
    if size // 8 > MAX_PDATA:
        raise PeError(f"{what}: {size // 8} entries, over the {MAX_PDATA} limit")
    if off < 0 or off + size > len(d):
        raise PeError(f"{what}: {size:#x} bytes at {off:#x} run past the end of the file")
    return np.frombuffer(d, dtype="<u4", count=size // 4, offset=off).reshape(-1, 2) if size else np.zeros((0, 2), "<u4")


def base_relocs(d, off, size, budget=None):
    """The RVAs of every IMAGE_REL_BASED_DIR64 in a base relocation directory at d[off:off+size]
    (blocks of {PageRVA, BlockSize, uint16 (type << 12 | offset) ...}). Other types are skipped."""
    budget = MAX_RELOCS if budget is None else budget
    end = off + size
    if off < 0 or end > len(d):
        raise PeError(f".reloc: {size:#x} bytes at {off:#x} run past the end of the file")
    out, i = [], off
    while i + 8 <= end:
        page, bsize = struct.unpack_from("<II", d, i)
        if bsize == 0 and page == 0:
            break                                            # zero padding after the last block
        if bsize < 8 or bsize % 2 or i + bsize > end:
            raise PeError(f".reloc: block at {i:#x} (size {bsize:#x}) runs past the directory or is malformed")
        count = (bsize - 8) // 2
        if len(out) + count > budget:
            raise PeError(f".reloc: more than the {budget} entries allowed")
        e = np.frombuffer(d, dtype="<u2", count=count, offset=i + 8)
        typ = e >> 12
        dir64 = e[typ == REL_DIR64] & 0xFFF
        out.extend((page + dir64.astype(np.int64)).tolist())
        i += bsize
    return out


def _is_thunk(w0, w1, w2):
    """adrp x16, P; add x16, x16, #lo; br x16 (vectorised over uint32 arrays)."""
    return (((w0 & 0x9F00001F) == 0x90000010) & ((w1 & 0xFFC003FF) == 0x91000210) & (w2 == 0xD61F0200))


class _Branch:
    """A capstone B/BL whose target was a range-extension thunk, retargeted at the thunk's target
    (address, mnemonic, op_str rewritten; anything else from the original instruction)."""
    __slots__ = ("_insn", "op_str")

    def __init__(self, insn, target):
        self._insn = insn
        self.op_str = f"#{target:#x}"

    def __getattr__(self, name):
        return getattr(self._insn, name)

    def __repr__(self):
        return f"<{self.mnemonic} {self.op_str} at {self.address:#x}>"


class PeArm64Image(M.MachOImage):
    def __init__(self, path, data=None):
        """path: the executable; data: its bytes, if already read (path then only names it).
        Without data, the file is memory-mapped read-only."""
        self.path = path
        if data is None:
            with open(path, "rb") as f:
                if not f.seek(0, 2):
                    raise PeError(f"{path}: empty file")
                data = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)
        self.data = data
        d = self.data
        self.image_base, self.pe_secs, self.dirs = parse_headers(d, path)
        (self.pe_off,) = struct.unpack_from("<I", d, 0x3C)      # checked by parse_headers
        self.opt_off = self.pe_off + 24
        self.base = 0
        self.segs, self.secs = {}, {}
        for name, (rva, vsize, rawoff, rawsize) in self.pe_secs.items():
            fs = min(vsize, rawsize)
            if rva + max(vsize, fs) > 2**32:
                raise PeError(f"{path}: section {name} ends past 4 GB")
            self.segs[name] = (rva, vsize, rawoff, fs)
            self.secs[name] = (rva, fs, rawoff)
            for alias in ALIASES.get(name, ()):
                self.secs[alias] = (rva, fs, rawoff)
        t = self.pe_secs.get(".text")
        if not t or min(t[1], t[3]) < 4:
            raise PeError(f"{path}: no .text")
        t_rva, t_size, t_off = self.secs[".text"]
        self.text_rva, self.text_off = t_rva, t_off
        self.text = np.frombuffer(d, dtype="<u4", count=t_size // 4, offset=t_off)
        self.fixups = None
        self.fstarts = None
        self._refs = self._funcs = self._calls = self._qwords = None
        self._thunk_map = None
        self.cs = M.Cs(M.CS_ARCH_ARM64, M.CS_MODE_ARM) if M.Cs else None

    def close(self):
        """Drop the caches and views and unmap the file (on Windows a mapped file can't be written
        or deleted). The image is unusable afterwards."""
        d = self.__dict__.get("data")
        self.__dict__.clear()
        if isinstance(d, mmap.mmap):
            try:
                d.close()
            except BufferError:                            # a view is still held elsewhere: GC unmaps it
                pass

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    # --- directories
    def _dir_off(self, k, what):
        """(file offset, size) of data directory k, which must lie in one section's file bytes."""
        rva, size = self.dirs[k]
        if not rva or not size:
            return None
        for srva, _vs, fo, fs in self.segs.values():
            if srva <= rva and rva + size <= srva + fs:
                return fo + rva - srva, size
        raise PeError(f"{what}: {size:#x} bytes at rva {rva:#x} are not inside one section's file bytes")

    # --- strings: Rust strs in .rdata, not NUL-terminated; .rs paths with either separator
    def strings(self, text):
        out, needle = [], text.encode()
        loose = "/" in text and text.endswith(".rs")
        norm = needle.replace(b"\\", b"/")
        if loose:                                         # find the file name, then check the rest
            tail = norm.rsplit(b"/", 1)[1]
        for name in STRING_SECTIONS:
            s = self.secs.get(name)
            if not s:
                continue
            rva, size, fo = s
            end = fo + size
            find = needle if not loose else tail
            i = fo - 1
            while (i := self.data.find(find, i + 1, end)) >= 0:
                if not loose:
                    out.append(rva + i - fo)
                    continue
                st = i + len(tail) - len(needle)
                if st >= fo and bytes(self.data[st:st + len(needle)]).replace(b"\\", b"/") == norm:
                    out.append(rva + st - fo)
        return out

    # --- functions
    def _words_at(self, rvas, what):
        """The uint32 at each RVA (int64 array), each 4 bytes inside one section's file bytes."""
        offs = np.full(len(rvas), -1, dtype=np.int64)
        for srva, _vs, fo, fs in self.segs.values():
            inside = (rvas >= srva) & (rvas + 4 <= srva + fs)
            offs = np.where(inside & (offs < 0), rvas - srva + fo, offs)
        if (offs < 0).any():
            bad = int(rvas[np.argmax(offs < 0)])
            raise PeError(f"{what}: rva {bad:#x} is not inside a section's file bytes")
        u8 = np.frombuffer(self.data, dtype=np.uint8)
        b = u8[offs[:, None] + np.arange(4)].astype(np.int64)
        return b[:, 0] | (b[:, 1] << 8) | (b[:, 2] << 16) | (b[:, 3] << 24)

    def pdata(self):
        """(begins, lengths) int64 arrays of the .pdata function entries, fragments (packed Flag 2)
        and reserved entries (Flag 3) left out. A length comes from the packed record (11 bits, in
        words) or from the .xdata header it points at (18 bits, in words)."""
        loc = self._dir_off(DIR_EXCEPTION, ".pdata")
        if not loc:
            return np.zeros(0, np.int64), np.zeros(0, np.int64)
        pd = pdata_entries(self.data, *loc).astype(np.int64)
        begin, unwind = pd[:, 0], pd[:, 1]
        flag = unwind & 3
        n = np.zeros(len(pd), dtype=np.int64)
        packed = flag == 1
        n[packed] = ((unwind[packed] >> 2) & 0x7FF) * 4
        xd = flag == 0
        n[xd] = (self._words_at(unwind[xd], ".pdata unwind data") & 0x3FFFF) * 4
        keep = flag <= 1
        return begin[keep], n[keep]

    def _build_funcs(self):
        t0, t1 = self.text_rva, self.text_rva + len(self.text) * 4
        begin, n = self.pdata()
        ok = (begin >= t0) & (begin < t1) & (begin % 4 == 0)
        parts = [begin[ok]]
        e = begin + n                                      # a pdata-less (leaf) function right after
        after = ok & (n > 0) & (e < t1) & (e % 4 == 0)
        e = e[after]
        parts.append(e[~np.isin(self.text[(e - t0) // 4], np.array(PADDING, dtype=np.uint32))])
        bl, _ = self.call_index("bl", resolve=False)
        parts.append(bl[(bl >= t0) & (bl < t1) & (bl % 4 == 0)])
        p = self.pointer_targets()                       # vtable slots and other code pointers
        parts.append(p[(p >= t0) & (p < t1) & (p % 4 == 0)])
        b = np.unique(np.concatenate(parts))
        if not len(b):
            raise PeError("no function starts (.pdata or BL targets)")
        self._funcs = (b, np.append(b[1:], t1))

    # --- range-extension thunks
    def thunks(self):
        """{thunk rva: target rva} for every BL/B target in .text that is an adrp/add/br x16 thunk."""
        if self._thunk_map is not None:
            return self._thunk_map
        t0, w = self.text_rva, self.text
        cand = set()
        for kind in ("bl", "b"):
            t, _ = self.call_index(kind, resolve=False)
            cand.update(np.unique(t[(t >= t0) & (t + 12 <= t0 + len(w) * 4)]).tolist())
        c = np.array(sorted(a for a in cand if not a % 4), dtype=np.int64)
        i = (c - t0) // 4
        ok = _is_thunk(w[i], w[i + 1], w[i + 2]) if len(c) else np.zeros(0, bool)
        c, i = c[ok], i[ok]
        w0, w1 = w[i].astype(np.int64), w[i + 1].astype(np.int64)
        imm = (((w0 >> 5) & 0x7FFFF) << 2) | ((w0 >> 29) & 3)
        imm = np.where(imm >= 1 << 20, imm - (1 << 21), imm)
        dest = (c & ~0xFFF) + (imm << 12) + ((w1 >> 10) & 0xFFF)
        self._thunk_map = dict(zip(c.tolist(), dest.tolist()))
        return self._thunk_map

    def call_index(self, kind="bl", resolve=True):
        """(targets, sites) sorted by target, for BL (kind "bl") or B (kind "b"). resolve: a branch
        to a range-extension thunk counts as one to the thunk's target."""
        cache = self.__dict__.setdefault("_branch_cache", {})
        key = (kind, resolve)
        if key in cache:
            return cache[key]
        if not resolve:
            t, s = M.MachOImage.call_index(self, kind)
            cache[key] = (t, s)
            return cache[key]
        t, s = self.call_index(kind, resolve=False)
        th = self.thunks()
        if th:
            keys = np.array(sorted(th), dtype=np.int64)
            vals = np.array([th[k] for k in keys.tolist()], dtype=np.int64)
            j = np.searchsorted(keys, t)
            j = np.minimum(j, len(keys) - 1)
            hit = keys[j] == t
            t = np.where(hit, vals[j], t)
            order = np.argsort(t, kind="stable")
            t, s = t[order], s[order]
        cache[key] = (t, s)
        return cache[key]

    def disasm(self, beg, end):
        """capstone's instructions for [beg, end), with a B or BL to a range-extension thunk
        reading as one to the thunk's target (as call_index counts it)."""
        th = self.thunks()
        out = M.MachOImage.disasm(self, beg, end)
        for k, x in enumerate(out):
            if x.mnemonic in ("b", "bl") and x.op_str.startswith("#"):
                try:
                    t = int(x.op_str[1:], 16)
                except ValueError:
                    continue
                if t in th:
                    out[k] = _Branch(x, th[t])
        return out

    def _build_refs(self):
        M.MachOImage._build_refs(self)
        th = self.thunks()
        if th:                                             # a thunk's own adrp isn't a reference
            t, s = self._refs
            keep = ~np.isin(s, np.array(sorted(th), dtype=np.int64))
            self._refs = (t[keep], s[keep])

    # --- pointer-sized data with the base relocations turned into RVAs
    def relocated(self):
        """Sorted int64 array of the RVAs holding a DIR64 pointer."""
        cache = self.__dict__.get("_reloc_rvas")
        if cache is not None:
            return cache
        loc = self._dir_off(DIR_BASERELOC, ".reloc")
        r = np.array(sorted(set(base_relocs(self.data, *loc))) if loc else [], dtype=np.int64)
        self._reloc_rvas = r
        return r

    def pointer_targets(self):
        """The RVA each DIR64 base relocation points at (its 8 bytes minus ImageBase), for the
        slots inside a section's file bytes; int64 array, duplicates kept."""
        cache = self.__dict__.get("_ptr_targets")
        if cache is not None:
            return cache
        ra = self.relocated()
        offs = np.full(len(ra), -1, dtype=np.int64)
        for srva, _vs, fo, fs in self.segs.values():
            inside = (ra >= srva) & (ra + 8 <= srva + fs)
            offs = np.where(inside & (offs < 0), ra - srva + fo, offs)
        offs = offs[offs >= 0]
        u8 = np.frombuffer(self.data, dtype=np.uint8)
        b = u8[offs[:, None] + np.arange(8)].astype(np.uint64)
        v = np.zeros(len(offs), dtype=np.uint64)
        for k in range(8):
            v |= b[:, k] << np.uint64(8 * k)
        base = np.uint64(self.image_base)
        v = v[(v >= base) & (v - base < np.uint64(2**32))]
        self._ptr_targets = (v - base).astype(np.int64)
        return self._ptr_targets

    def qwords(self):
        """[(section rva, uint64 array)] for .rdata and .data, where every 8-aligned slot a DIR64
        base relocation covers holds the RVA it points at (its value minus ImageBase)."""
        if self._qwords is not None:
            return self._qwords
        ra = self.relocated()
        base = np.uint64(self.image_base)
        out = []
        for name in (".rdata", ".data"):
            if name not in self.secs:
                continue
            rva, size, fo = self.secs[name]
            if size < 8:
                continue
            q = np.frombuffer(self.data, dtype="<u8", count=size // 8, offset=fo).copy()
            hit = ra[(ra >= rva) & (ra < rva + len(q) * 8) & ((ra - rva) % 8 == 0)]
            idx = (hit - rva) // 8
            v = q[idx]
            ok = v >= base
            q[idx[ok]] = v[ok] - base
            out.append((rva, q))
        self._qwords = out
        return out
