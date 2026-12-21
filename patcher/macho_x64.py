"""An x86-64 Mach-O build of Phoenix (Intel Mac: Discord.app/Contents/MacOS/Discord) behind
phxpatch.ElfImage's interface, so the Linux x64 finders (phxpatch.LINUX_SYMBOLS: same SysV ABI, same
Rust code) run on it unchanged.

As ElfImage does, `data` is the image as the loader maps it, with every chained rebase applied for a
load base of 0: an RVA (offset from the __TEXT segment's vmaddr) is an index into `data`, and a
pointer in __DATA_CONST / __DATA reads as the RVA it points at. `secs` names the parts the finders
use the PE way:
  - ".text" is __TEXT,__text;
  - ".rdata" spans __TEXT,__const / __cstring up to the end of __DATA_CONST (Rust's &str, panic
    Locations and vtables);
  - ".data" is __DATA,__data.
Functions come from LC_FUNCTION_STARTS (a function ends where the next one starts). macOS calls
Phoenix's own functions with call rel32 (no GOT calls as with Linux's -fno-plt), so got_calls() is
empty. A fat (universal) file is read from its x86_64 slice.

Every read of the file is bounded: a malformed header, load command, fixup chain or function-starts
stream raises MachOX64Error (a PatchError and a ValueError) rather than reading past the buffer.
Never written back: Mac builds are patched on the Mac itself.
"""

import struct

import numpy as np

import phxpatch
from phxpatch import PatchError, ElfImage, Image, _Sec

MH_MAGIC_64 = 0xFEEDFACF
FAT_MAGIC, FAT_MAGIC_64 = 0xCAFEBABE, 0xCAFEBABF       # stored big-endian
CPU_TYPE_X86_64 = 0x01000007
LC_SEGMENT_64 = 0x19
LC_FUNCTION_STARTS = 0x26
LC_DYLD_CHAINED_FIXUPS = 0x80000034
LC_DYLD_INFO, LC_DYLD_INFO_ONLY = 0x22, 0x80000022
PTR_64, PTR_64_OFFSET = 2, 6        # the 64-bit chained pointer formats (target: vmaddr, offset)
ZEROFILL = 64 << 20                 # how much bigger than the file the mapped image may be (zero-fill)


class MachOX64Error(PatchError, ValueError):
    pass


def _u(fmt, buf, at, what):
    """struct.unpack_from with the bounds checked; MachOX64Error names `what` otherwise."""
    n = struct.calcsize(fmt)
    if at < 0 or at + n > len(buf):
        raise MachOX64Error(f"{what}: {n} bytes at {at:#x} past the end ({len(buf):#x})")
    return struct.unpack_from(fmt, buf, at)


def x86_64_slice(raw):
    """(offset, size) of the x86-64 Mach-O in raw: the whole file, or a fat file's x86_64 slice."""
    if len(raw) < 8:
        raise MachOX64Error("file too short for a Mach-O header")
    (magic,) = struct.unpack_from(">I", raw, 0)
    if magic in (FAT_MAGIC, FAT_MAGIC_64):
        (n,) = _u(">I", raw, 4, "fat header")
        if n > 64:
            raise MachOX64Error(f"fat header: {n} architectures")
        wide = magic == FAT_MAGIC_64
        for i in range(n):
            if wide:
                cpu, _, off, size, _, _ = _u(">iiQQII", raw, 8 + 32 * i, "fat arch")
            else:
                cpu, _, off, size, _ = _u(">iiIII", raw, 8 + 20 * i, "fat arch")
            if cpu == CPU_TYPE_X86_64:
                if off + size > len(raw) or size < 32:
                    raise MachOX64Error(f"fat x86_64 slice {off:#x}+{size:#x} past the end of the file")
                return off, size
        raise MachOX64Error("fat binary without an x86_64 slice")
    return 0, len(raw)


class MachOX64Image(ElfImage):
    """Intel-Mac Phoenix with phxpatch.ElfImage's interface (is_elf: the Linux finders and their
    SysV-ABI patterns apply)."""
    is_elf = True

    def __init__(self, path, raw=None):
        self.path = path
        raw = open(path, "rb").read() if raw is None else raw
        start, size = x86_64_slice(raw)
        m = memoryview(raw)[start:start + size]
        magic, cpu, _, _, ncmds, sizeofcmds = _u("<6I", m, 0, "mach header")
        if magic != MH_MAGIC_64 or cpu != CPU_TYPE_X86_64:
            raise MachOX64Error(f"{path}: not an x86-64 Mach-O (magic {magic:#x}, cpu {cpu:#x})")
        if 32 + sizeofcmds > len(m) or ncmds > 4096:
            raise MachOX64Error(f"load commands ({ncmds}, {sizeofcmds:#x} bytes) past the header")
        segs, secs, self.fstarts, fixups, off = [], {}, None, None, 32
        for _ in range(ncmds):
            cmd, csize = _u("<2I", m, off, "load command")
            if csize < 8 or off + csize > 32 + sizeofcmds:
                raise MachOX64Error(f"load command {cmd:#x} at {off:#x}: size {csize:#x}")
            if cmd == LC_SEGMENT_64:
                name = bytes(m[off + 8:off + 24]).rstrip(b"\0").decode("ascii", "replace")
                va, vs, fo, fs = _u("<4Q", m, off + 24, "segment")
                (nsects,) = _u("<I", m, off + 64, "segment")
                if 72 + 80 * nsects > csize:
                    raise MachOX64Error(f"segment {name}: {nsects} sections past its command")
                if fo + fs > len(m):
                    raise MachOX64Error(f"segment {name}: file range {fo:#x}+{fs:#x} past the end")
                segs.append((name, va, vs, fo, fs))
                for j in range(nsects):
                    so = off + 72 + 80 * j
                    sect = bytes(m[so:so + 16]).rstrip(b"\0").decode("ascii", "replace")
                    a, sz = _u("<2Q", m, so + 32, "section")
                    secs[f"{name},{sect}"] = (a, sz)
            elif cmd == LC_FUNCTION_STARTS:
                self.fstarts = _u("<2I", m, off + 8, "function starts")
            elif cmd == LC_DYLD_CHAINED_FIXUPS:
                fixups = _u("<2I", m, off + 8, "chained fixups")
            elif cmd in (LC_DYLD_INFO, LC_DYLD_INFO_ONLY):
                rebase_size = _u("<2I", m, off + 8, "dyld info")[1]
                if rebase_size:
                    raise MachOX64Error("LC_DYLD_INFO rebase opcodes: only chained fixups are decoded")
            off += csize
        text = next((s for s in segs if s[0] == "__TEXT"), None)
        if text is None:
            raise MachOX64Error("no __TEXT segment")
        self.base = text[1]
        top = max(va + vs for _, va, vs, _, _ in segs if vs) - self.base
        if not 0 < top <= len(m) + ZEROFILL or any(va < self.base for n, va, vs, _, _ in segs if vs and n != "__PAGEZERO"):
            raise MachOX64Error(f"segments span {top:#x} bytes from __TEXT")
        self.data = bytearray(top)
        self.segs = {}
        for name, va, vs, fo, fs in segs:
            if not vs or name == "__PAGEZERO":
                continue
            r = va - self.base
            n = min(fs, vs)
            self.data[r:r + n] = m[fo:fo + n]
            self.segs[name] = (r, vs, fo, n)
        self._raw = m
        self.mach_secs = {k: (a - self.base, sz) for k, (a, sz) in secs.items() if a >= self.base}
        for k, (a, sz) in self.mach_secs.items():
            if a + sz > top:
                raise MachOX64Error(f"section {k} past the image")
        if fixups:
            self._apply_chained(m, *fixups)
        need = ("__TEXT,__text",)
        for k in need:
            if k not in self.mach_secs:
                raise MachOX64Error(f"no {k}")
        t = self.mach_secs["__TEXT,__text"]
        ro_parts = [self.mach_secs[k] for k in ("__TEXT,__const", "__TEXT,__cstring", "__DATA_CONST,__const")
                    if k in self.mach_secs]
        if not ro_parts:
            raise MachOX64Error("no __TEXT,__const, __cstring or __DATA_CONST,__const")
        ro_lo, ro_hi = min(a for a, _ in ro_parts), max(a + n for a, n in ro_parts)
        dat = self.mach_secs.get("__DATA,__data", (top, 0))
        self.secs = {".text": _Sec(".text", *t), ".rdata": _Sec(".rdata", ro_lo, ro_hi - ro_lo),
                     ".data": _Sec(".data", *dat)}
        self.elf_secs = {".text": t, ".rodata": (ro_lo, ro_hi - ro_lo), ".data": dat}
        self.str_sec = (ro_lo, ro_hi - ro_lo)
        self.got = (0, 0)
        self.text_rva = self.text_off = t[0]
        self.text = np.frombuffer(bytes(self.data[t[0]:t[0] + t[1]]), dtype=np.uint8)
        self.size_of_image = top
        self._rip_index = None
        self._funcs = None
        self.cs = phxpatch.Cs(phxpatch.CS_ARCH_X86, phxpatch.CS_MODE_64)

    def _apply_chained(self, m, do, ds):
        """Walk every chain of LC_DYLD_CHAINED_FIXUPS and write each rebase's target RVA into data
        (binds, pointers to other images, are left 0). Formats DYLD_CHAINED_PTR_64 (target is a
        vmaddr) and DYLD_CHAINED_PTR_64_OFFSET (an offset from the image base)."""
        if do + ds > len(m) or ds < 28:
            raise MachOX64Error("chained fixups past the end of the file")
        fx = m[do:do + ds]
        (starts_off,) = _u("<I", fx, 4, "chained fixups header")
        (seg_count,) = _u("<I", fx, starts_off, "chained starts")
        if seg_count > 64:
            raise MachOX64Error(f"chained starts: {seg_count} segments")
        segs = [s for s in sorted(self.segs.values())]
        budget = len(self.data) // 4 + 16          # a chain never has more links than the image has words
        for k in range(seg_count):
            (so,) = _u("<I", fx, starts_off + 4 + 4 * k, "chained starts")
            if not so:
                continue
            at = starts_off + so
            _, page_size, fmt, seg_off, _, page_count = _u("<IHHQIH", fx, at, "segment starts")
            if fmt not in (PTR_64, PTR_64_OFFSET):
                raise MachOX64Error(f"segment {k}: chained pointer format {fmt}, only 2 and 6 are decoded")
            if page_size not in (0x1000, 0x4000):
                raise MachOX64Error(f"segment {k}: page size {page_size:#x}")
            seg_rva = next((r for r, vs, fo, n in segs if fo == seg_off), None)
            if seg_rva is None:
                raise MachOX64Error(f"segment {k}: no segment at file offset {seg_off:#x}")
            for p in range(page_count):
                (start,) = _u("<H", fx, at + 22 + 2 * p, "page starts")
                if start == 0xFFFF:
                    continue
                if start & 0x8000:
                    raise MachOX64Error(f"segment {k}: multi-start pages (32-bit formats) not supported")
                pos = seg_rva + p * page_size + start
                while True:
                    budget -= 1
                    if budget < 0:
                        raise MachOX64Error("chained fixups: a chain loops")
                    if pos < 0 or pos + 8 > len(self.data):
                        raise MachOX64Error(f"chained fixup at {pos:#x} past the image")
                    (v,) = struct.unpack_from("<Q", self.data, pos)
                    nxt = (v >> 51) & 0xFFF
                    if v >> 63:                               # bind: an import, not ours
                        t = 0
                    else:
                        t = v & ((1 << 36) - 1)
                        if fmt == PTR_64:
                            t -= self.base
                        if not 0 <= t < len(self.data):
                            t = 0
                    struct.pack_into("<Q", self.data, pos, t)
                    if not nxt:
                        break
                    pos += 4 * nxt

    def _build_funcs(self):
        if not self.fstarts:
            raise MachOX64Error("no LC_FUNCTION_STARTS")
        do, ds = self.fstarts
        if do + ds > len(self._raw):
            raise MachOX64Error("function starts past the end of the file")
        raw = bytes(self._raw[do:do + ds])
        starts, addr, cur, shift = [], 0, 0, 0
        for byte in raw:
            cur |= (byte & 0x7F) << shift
            if byte & 0x80:
                shift += 7
                if shift > 63:
                    raise MachOX64Error("function starts: ULEB128 too long")
                continue
            if cur == 0:
                break
            addr += cur
            starts.append(addr)
            cur, shift = 0, 0
        t0, t1 = self.text_rva, self.text_rva + len(self.text)
        b = np.array([s for s in starts if t0 <= s < t1], dtype=np.int64)
        if not len(b):
            raise MachOX64Error("no function starts in __text")
        self._funcs = (b, np.append(b[1:], t1))

    def got_calls(self):
        empty = np.zeros(0, dtype=np.int64)
        self._got_by_site = {}
        return empty, empty, np.zeros(0, dtype=np.uint8)

    def got_target(self, site):
        return None

    def disasm(self, beg, end):
        return Image.disasm(self, beg, end)


for _n in ("func_of", "refs", "_build_rip"):
    setattr(MachOX64Image, _n, getattr(Image, _n))
