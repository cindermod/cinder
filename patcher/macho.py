"""A Mach-O arm64 build of Phoenix (Discord.app/Contents/MacOS/Discord) behind the same interface
as phxpatch.Image, so the platform-neutral finders (strings, panic Locations, anchor rules) run on
the mac build unchanged.

Addresses are "RVAs" as on Windows: the offset from the image base (the __TEXT segment's vmaddr,
0x100000000), so a symbol map looks the same on both platforms.

What differs from PE, and how it is handled:
  - Function bounds come from LC_FUNCTION_STARTS (there is no .pdata); a function ends where the
    next one starts.
  - References are ADRP + ADD (or ADRP + LDR) pairs instead of rip-relative lea/mov; refs() gives
    the ADRP site, as the PE one gives the lea.
  - Calls are BL / B imm26 instead of E8 / E9 rel32: call_index() is the rel32 index's analogue.
  - Pointers in __DATA_CONST / __DATA are chained fixups on disk (DYLD_CHAINED_PTR_64_OFFSET,
    pointer format 6): a rebase keeps its target RVA in its low 36 bits. qwords() decodes them, so
    a panic Location's file pointer compares equal to the string's RVA.
  - Panic Location paths use "/" (Windows builds have "src\\path\\file.rs").

Every scan works in chunks of the 237 MB __text section so it fits in a few hundred MB of RAM.
"""

import struct

import numpy as np

try:
    from capstone import Cs, CS_ARCH_ARM64, CS_MODE_ARM
except ImportError:   # disasm() needs it; the scans do not
    Cs = None

LC_SEGMENT_64 = 0x19
LC_FUNCTION_STARTS = 0x26
LC_DYLD_CHAINED_FIXUPS = 0x80000034
CPU_TYPE_ARM64 = 0x0100000C
CHUNK = 8 << 20   # words per scan chunk (32 MB of code)


class MachOError(Exception):
    pass


def is_macho(path):
    with open(path, "rb") as f:
        return f.read(4) == b"\xcf\xfa\xed\xfe"


class MachOImage:
    def __init__(self, path):
        self.path = path
        self.data = bytearray(open(path, "rb").read())
        magic, cpu, _sub, ftype, ncmds = struct.unpack_from("<5I", self.data, 0)
        if magic != 0xFEEDFACF:
            raise MachOError(f"{path}: not a 64-bit Mach-O (fat binaries: extract the arm64 slice)")
        if cpu != CPU_TYPE_ARM64:
            raise MachOError(f"{path}: cpu type {cpu:#x}, only arm64 is supported")
        self.segs = {}    # name -> (vmaddr, vmsize, fileoff, filesize)
        self.secs = {}    # "__SEG,__sect" -> (rva, size, fileoff)
        self.fixups = None
        self.fstarts = None
        off = 32
        for _ in range(ncmds):
            cmd, size = struct.unpack_from("<2I", self.data, off)
            if cmd == LC_SEGMENT_64:
                name = bytes(self.data[off + 8:off + 24]).rstrip(b"\0").decode()
                va, vs, fo, fs = struct.unpack_from("<4Q", self.data, off + 24)
                self.segs[name] = (va, vs, fo, fs)
                nsects = struct.unpack_from("<I", self.data, off + 64)[0]
                for j in range(nsects):
                    so = off + 72 + 80 * j
                    sect = bytes(self.data[so:so + 16]).rstrip(b"\0").decode()
                    a, sz = struct.unpack_from("<2Q", self.data, so + 32)
                    fo2 = struct.unpack_from("<I", self.data, so + 48)[0]
                    self.secs[f"{name},{sect}"] = (a, sz, fo2)
            elif cmd == LC_FUNCTION_STARTS:
                self.fstarts = struct.unpack_from("<2I", self.data, off + 8)
            elif cmd == LC_DYLD_CHAINED_FIXUPS:
                self.fixups = struct.unpack_from("<2I", self.data, off + 8)
            off += size
        self.base = self.segs["__TEXT"][0]
        self.secs = {k: (a - self.base, sz, fo) for k, (a, sz, fo) in self.secs.items()}
        t_rva, t_size, t_off = self.secs["__TEXT,__text"]
        self.text_rva, self.text_off = t_rva, t_off
        self.text = np.frombuffer(bytes(self.data[t_off:t_off + t_size - t_size % 4]), dtype="<u4")
        self._refs = None
        self._funcs = None
        self._calls = None
        self._qwords = None
        self.cs = Cs(CS_ARCH_ARM64, CS_MODE_ARM) if Cs else None
        self._check_pointer_format()

    # --- address helpers
    def rva_to_off(self, rva):
        for va, vs, fo, fs in self.segs.values():
            r = va - self.base
            if r <= rva < r + fs:
                return fo + rva - r
        raise MachOError(f"rva {rva:#x} not in any segment")

    def _check_pointer_format(self):
        """Only DYLD_CHAINED_PTR_64_OFFSET (6) is decoded; refuse anything else rather than
        silently finding nothing."""
        if not self.fixups:
            return
        do, _ = self.fixups
        starts = struct.unpack_from("<I", self.data, do + 4)[0]
        so = do + starts
        for k in range(struct.unpack_from("<I", self.data, so)[0]):
            o = struct.unpack_from("<I", self.data, so + 4 + 4 * k)[0]
            if o:
                fmt = struct.unpack_from("<H", self.data, so + o + 6)[0]
                if fmt != 6:
                    raise MachOError(f"segment {k}: chained pointer format {fmt}, only 6 is decoded")

    # --- literals: Rust strs live in __TEXT,__const and __cstring (iOS: __RODATA), not NUL-terminated
    def strings(self, text):
        blob = self.__dict__.get("_str_blob")
        if blob is None:
            blob = []
            # iOS frameworks keep them in a __RODATA segment instead
            for name in ("__TEXT,__const", "__TEXT,__cstring", "__RODATA,__const", "__RODATA,__cstring"):
                if name in self.secs:
                    rva, size, fo = self.secs[name]
                    blob.append((rva, bytes(self.data[fo:fo + size])))
            self._str_blob = blob
        out, needle = [], text.encode()
        for rva, b in blob:
            i = -1
            while (i := b.find(needle, i + 1)) >= 0:
                out.append(rva + i)
        return out

    # --- ADRP + ADD / LDR reference index
    def _build_refs(self):
        tgts, sites = [], []
        w = self.text
        n = len(w)
        for c0 in range(0, n, CHUNK):
            c1 = min(n, c0 + CHUNK)
            seg = w[c0:min(n, c1 + 4)]
            ad = np.nonzero((seg[:c1 - c0] & 0x9F000000) == 0x90000000)[0]
            if not len(ad):
                continue
            insn = seg[ad].astype(np.int64)
            rd = insn & 0x1F
            immlo = (insn >> 29) & 3
            immhi = (insn >> 5) & 0x7FFFF
            imm = (immhi << 2) | immlo
            imm = np.where(imm >= 1 << 20, imm - (1 << 21), imm)
            pc = (c0 + ad).astype(np.int64) * 4 + self.text_rva + self.base
            page = (pc & ~0xFFF) + (imm << 12)
            # The low 12 bits come from an ADD/LDR using rd as its base within the next 4
            # instructions (the compiler often schedules others in between).
            found = np.zeros(len(ad), dtype=bool)
            for k in range(1, 5):
                j = ad + k
                ok = j < len(seg)
                nx = np.where(ok, seg[np.minimum(j, len(seg) - 1)], 0).astype(np.int64)
                rn = (nx >> 5) & 0x1F
                add = ((nx & 0xFFC00000) == 0x91000000) & (rn == rd)        # ADD Xd, Xn, #imm12
                ldr = ((nx & 0xFFC00000) == 0xF9400000) & (rn == rd)        # LDR Xt, [Xn, #imm*8]
                low = np.where(add, (nx >> 10) & 0xFFF, ((nx >> 10) & 0xFFF) * 8)
                hit = (add | ldr) & ~found & ok
                tgts.append(page[hit] + low[hit] - self.base)
                sites.append((c0 + ad[hit]).astype(np.int64) * 4 + self.text_rva)
                found |= hit
        t = np.concatenate(tgts) if tgts else np.zeros(0, np.int64)
        s = np.concatenate(sites) if sites else np.zeros(0, np.int64)
        order = np.argsort(t, kind="stable")
        self._refs = (t[order], s[order])

    def refs(self, rva):
        if self._refs is None:
            self._build_refs()
        t, s = self._refs
        lo, hi = np.searchsorted(t, rva, "left"), np.searchsorted(t, rva, "right")
        return [int(x) for x in s[lo:hi]]

    # --- BL / B imm26 index (the analogue of phxpatch._rel32_index)
    def call_index(self, kind="bl"):
        """(targets, sites) sorted by target, for BL (kind "bl") or B (kind "b")."""
        cache = self.__dict__.setdefault("_branch_cache", {})
        if kind in cache:
            return cache[kind]
        op = 0x94000000 if kind == "bl" else 0x14000000
        tgts, sites = [], []
        w = self.text
        for c0 in range(0, len(w), CHUNK):
            seg = w[c0:c0 + CHUNK]
            idx = np.nonzero((seg & 0xFC000000) == op)[0]
            imm = (seg[idx] & 0x3FFFFFF).astype(np.int64)
            imm = np.where(imm >= 1 << 25, imm - (1 << 26), imm)
            site = (c0 + idx).astype(np.int64) * 4 + self.text_rva
            tgts.append(site + imm * 4)
            sites.append(site)
        t, s = np.concatenate(tgts), np.concatenate(sites)
        order = np.argsort(t, kind="stable")
        cache[kind] = (t[order], s[order])
        return cache[kind]

    def callers(self, rva, kind="bl"):
        t, s = self.call_index(kind)
        lo, hi = np.searchsorted(t, rva, "left"), np.searchsorted(t, rva, "right")
        return [int(x) for x in s[lo:hi]]

    # --- functions from LC_FUNCTION_STARTS (ULEB128 deltas from __TEXT's start)
    def _build_funcs(self):
        if not self.fstarts:
            raise MachOError("no LC_FUNCTION_STARTS")
        do, ds = self.fstarts
        raw = bytes(self.data[do:do + ds])
        starts, addr, i, cur, shift = [], 0, 0, 0, 0
        for byte in raw:
            cur |= (byte & 0x7F) << shift
            if byte & 0x80:
                shift += 7
                continue
            if cur == 0:
                break
            addr += cur
            starts.append(addr)
            cur, shift = 0, 0
        b = np.array(starts, dtype=np.int64)
        t_end = self.text_rva + len(self.text) * 4
        e = np.append(b[1:], t_end)
        self._funcs = (b, e)

    def func_of(self, rva):
        if self._funcs is None:
            self._build_funcs()
        b, e = self._funcs
        i = int(np.searchsorted(b, rva, "right")) - 1
        if i < 0 or not (b[i] <= rva < e[i]):
            raise MachOError(f"no function covers {rva:#x}")
        return int(b[i]), int(e[i])

    # --- pointer-sized data with chained rebases decoded to RVAs
    def qwords(self):
        """[(section rva, uint64 array)] for __DATA_CONST,__const and __DATA,__data, where a
        chained rebase (bit 63 clear, with a `next` field or high bits) is replaced by its target
        RVA. Plain integers (a str's length, a line number) are left alone: a rebase's target is
        < 2**36 and plain values that small compare the same either way."""
        if self._qwords is not None:
            return self._qwords
        out = []
        for name in ("__DATA_CONST,__const", "__DATA,__data"):
            if name not in self.secs:
                continue
            rva, size, fo = self.secs[name]
            q = np.frombuffer(bytes(self.data[fo:fo + size - size % 8]), dtype="<u8").copy()
            rebase = (q >> np.uint64(63)) == 0
            q = np.where(rebase, q & np.uint64((1 << 36) - 1), q)
            out.append((rva, q))
        self._qwords = out
        return out

    def disasm(self, beg, end):
        if not self.cs:
            raise MachOError("capstone is not installed")
        off = self.rva_to_off(beg)
        return list(self.cs.disasm(bytes(self.data[off:off + end - beg]), beg))


# Source folders Phoenix renamed between builds: (old, new), as in phxpatch.SRC_RENAMES (2.0.101989
# vendors gpui as vendor/gpui, vendor/gpui-pre before). Paths are looked up under every name.
SRC_RENAMES = (("/vendor/gpui-pre/src", "/vendor/gpui/src"),)


def src_path_variants(path):
    """`path` and the same file under each renamed folder."""
    out = [path]
    for old, new in SRC_RENAMES:
        for a, b in ((old, new), (new, old)):
            if a in path and path.replace(a, b) not in out:
                out.append(path.replace(a, b))
    return out


def location_funcs_any(img, path):
    """Functions referencing a Rust panic Location whose file is `path` (any line): the mac
    counterpart of phxpatch._location_funcs_any. A Location is {file ptr, file len, line, col};
    its ptr is a chained rebase to the path string."""
    out = set()
    for path, srva in [(p, s) for p in src_path_variants(path) for s in img.strings(p)]:
        for sec_rva, q in img.qwords():
            for i in np.nonzero(q == np.uint64(srva))[0]:
                if i + 1 >= len(q) or int(q[i + 1]) != len(path):
                    continue
                for site in img.refs(sec_rva + int(i) * 8):
                    try:
                        out.add(img.func_of(site)[0])
                    except MachOError:
                        pass
    return out
