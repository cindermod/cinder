"""Vencord Phoenix binary patcher (Windows x64).

Every patch locates its target by anchors that survive rebuilds: string
literals the code references, plus the shape of the surrounding instructions.
No hardcoded addresses. A patch that cannot find exactly what it expects
refuses, so a changed build fails loudly instead of being corrupted.

Usage:
  python phxpatch.py check  <Discord.exe>              # locate only, print plan
  python phxpatch.py patch  <Discord.exe> <out.exe>    # write patched copy
  python phxpatch.py access-check <Discord.exe>        # can the app-access patch open the gate here? (x64 or ARM64)
"""
import sys, bisect, functools, hashlib, mmap, re, struct
import numpy as np
import pefile
from capstone import Cs, CS_ARCH_X86, CS_MODE_64
import cinder_symbols   # the symbol declarations (patcher/cinder_symbols.py)
import look_elements


class PatchError(Exception):
    pass


class FieldDefault(PatchError):
    """A derived field that is not worked out on this build, where the runtime's own default is
    right (fields.fields() leaves it out of the map without reporting it)."""


class Refused(PatchError):
    """The function is there but changed in a way the runtime cannot use yet: no fallback (anchor
    rules would find the same function) may stand in for it."""


class _Sec:
    """The parts of pefile's section object the finders use, for an ELF section."""
    def __init__(self, name, vaddr, size):
        self.Name = name.encode()
        self.VirtualAddress = self.PointerToRawData = vaddr
        self.Misc_VirtualSize = self.SizeOfRawData = size


class ElfImage:
    """Linux Phoenix (x86-64 PIE ELF) with the same interface as Image.

    `data` is the image as the loader maps it (each PT_LOAD at its virtual address, with the
    R_X86_64_RELATIVE relocations applied for a load base of 0), so an RVA is a file offset into
    `data` and pointers in .data.rel.ro read as RVAs, like PE pointers minus ImageBase. `base` is 0.
    `secs` names the sections like PE does: ".rdata" spans .rodata up to the end of .data.rel.ro
    (Rust puts its &str/Location/vtable tables there on Linux), ".data" is .data, ".text" is .text.
    Functions come from .eh_frame_hdr (on Linux every function, leaf ones too, has an FDE).
    Never written back: on Linux the runtime is preloaded, the binary is not patched."""
    is_elf = True

    def __init__(self, path):
        self.path = path
        raw = open(path, "rb").read()
        if raw[:4] != b"\x7fELF" or raw[4] != 2 or raw[18] != 0x3E:
            raise PatchError(f"{path}: not an x86-64 ELF64")
        phoff, shoff = struct.unpack_from("<QQ", raw, 0x20)
        phentsize, phnum, shentsize, shnum, shstrndx = struct.unpack_from("<HHHHH", raw, 0x36)
        loads, top = [], 0
        for i in range(phnum):
            p_type, _, p_off, p_vaddr, _, p_filesz, p_memsz, _ = struct.unpack_from("<IIQQQQQQ", raw, phoff + i * phentsize)
            if p_type == 1:
                loads.append((p_off, p_vaddr, p_filesz))
                top = max(top, p_vaddr + p_memsz)
        self.data = bytearray(top)
        for off, va, n in loads:
            self.data[va:va + n] = raw[off:off + n]
        shdrs = [struct.unpack_from("<IIQQQQIIQQ", raw, shoff + i * shentsize) for i in range(shnum)]
        so = shdrs[shstrndx][4]
        def nm(h):
            e = raw.index(b"\0", so + h[0])
            return raw[so + h[0]:e].decode()
        el = {nm(h): h for h in shdrs}
        self.elf_secs = {n: (h[3], h[5]) for n, h in el.items() if h[3]}   # name -> (vaddr, size)
        self._apply_relative(raw, el.get(".rela.dyn"))
        self.base = 0
        ro = self.elf_secs[".rodata"]
        ro_end = max(a + n for k, (a, n) in self.elf_secs.items() if k in (".rodata", ".data.rel.ro", ".got"))
        self.got = self.elf_secs.get(".got", (0, 0))
        self.secs = {
            ".text": _Sec(".text", *self.elf_secs[".text"]),
            ".rdata": _Sec(".rdata", ro[0], ro_end - ro[0]),
            ".data": _Sec(".data", *self.elf_secs[".data"]),
        }
        self.str_sec = ro
        t = self.secs[".text"]
        self.text_rva = self.text_off = t.VirtualAddress
        self._text_bytes = bytes(memoryview(self.data)[t.VirtualAddress:t.VirtualAddress + t.SizeOfRawData])
        self.text = np.frombuffer(self._text_bytes, dtype=np.uint8)
        self.size_of_image = top
        self._rip_index = None
        self._funcs = None
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)

    def _apply_relative(self, raw, h):
        if h is None:
            return
        a = np.frombuffer(raw[h[4]:h[4] + h[5]], dtype=np.uint64).reshape(-1, 3)
        rel = a[(a[:, 1] & np.uint64(0xFFFFFFFF)) == np.uint64(8)]    # R_X86_64_RELATIVE
        view = np.frombuffer(self.data, dtype=np.uint8)
        offs, vals = rel[:, 0].astype(np.int64), rel[:, 2]
        for k in range(8):
            view[offs + k] = ((vals >> np.uint64(8 * k)) & np.uint64(0xFF)).astype(np.uint8)

    def rva_to_off(self, rva):
        if 0 <= rva < len(self.data):
            return rva
        raise PatchError(f"rva {rva:#x} not in the image")

    def strings(self, text):
        """RVAs of every occurrence of a literal in .rodata. Source paths are written the Windows way
        ("<crate>/src\\dir\\file.rs"); Linux builds have "/" throughout."""
        if text.endswith(".rs"):
            text = text.replace("\\", "/")
        lo, n = self.str_sec
        blob = getattr(self, "_rodata", None)
        if blob is None:
            blob = self._rodata = bytes(self.data[lo:lo + n])
        out, i, needle = [], -1, text.encode()
        while (i := blob.find(needle, i + 1)) >= 0:
            out.append(lo + i)
        return out

    def _build_funcs(self):
        hdr = self.elf_secs[".eh_frame_hdr"][0]
        d = self.data
        if d[hdr] != 1 or d[hdr + 1] != 0x1B or d[hdr + 2] != 0x03 or d[hdr + 3] != 0x3B:
            raise PatchError(f".eh_frame_hdr encoding {bytes(d[hdr:hdr + 4]).hex()} not supported")
        count = struct.unpack_from("<I", d, hdr + 8)[0]
        tab = np.frombuffer(bytes(d[hdr + 12:hdr + 12 + count * 8]), dtype=np.int32).reshape(-1, 2).astype(np.int64)
        starts, fdes = tab[:, 0] + hdr, tab[:, 1] + hdr
        # FDE: length u32, CIE pointer u32, pc_begin sdata4 pcrel, pc_range udata4 (encoding 0x1b,
        # checked against the table's own start below).
        v = np.frombuffer(self.data, dtype=np.uint8)
        def i32(at):
            x = v[at].astype(np.int64) | (v[at + 1].astype(np.int64) << 8) | (v[at + 2].astype(np.int64) << 16) | (v[at + 3].astype(np.int64) << 24)
            return np.where(x >= 1 << 31, x - (1 << 32), x)
        begin = fdes + 8 + i32(fdes + 8)
        ok = begin == starts
        if not ok.all():
            raise PatchError(f"{int((~ok).sum())} FDEs do not use the pcrel sdata4 encoding")
        ends = starts + (i32(fdes + 12) & 0xFFFFFFFF)
        order = np.argsort(starts, kind="stable")
        self._funcs = (starts[order], ends[order])

    def got_calls(self):
        """(sites, targets, opcodes) of every `call/jmp qword ptr [rip + slot]` (ff 15 / ff 25) whose slot
        is in .got and holds a function of this image: Phoenix's Linux build calls most functions
        that way instead of with call rel32."""
        if getattr(self, "_got_calls", None) is None:
            b = self.text
            n = len(b) - 6
            idx = np.nonzero((b[:n] == 0xFF) & ((b[1:n + 1] == 0x15) | (b[1:n + 1] == 0x25)))[0]
            disp = (b[idx + 2].astype(np.int64) | (b[idx + 3].astype(np.int64) << 8) |
                    (b[idx + 4].astype(np.int64) << 16) | (b[idx + 5].astype(np.int64) << 24))
            disp = np.where(disp >= 1 << 31, disp - (1 << 32), disp)
            site = idx.astype(np.int64) + self.text_rva
            slot = site + 6 + disp
            g0, gn = self.got
            keep = (slot >= g0) & (slot + 8 <= g0 + gn)
            site, slot, op = site[keep], slot[keep], b[idx + 1][keep]
            q = np.frombuffer(self.data, dtype=np.uint8)
            tgt = np.zeros(len(slot), dtype=np.int64)
            for k in range(8):
                tgt |= q[slot + k].astype(np.int64) << (8 * k)
            t0, tn = self.text_rva, len(self.text)
            keep = (tgt >= t0) & (tgt < t0 + tn)
            self._got_calls = (site[keep], tgt[keep], op[keep])
            self._got_by_site = dict(zip(site[keep].tolist(), tgt[keep].tolist()))
        return self._got_calls

    def got_target(self, site):
        """Target of the GOT call/jmp at site, or None."""
        self.got_calls()
        return self._got_by_site.get(site)

    def disasm(self, beg, end):
        """Like Image.disasm, with GOT calls and jumps shown as direct ones ("call 0x...")."""
        out = Image.disasm(self, beg, end)
        self.got_calls()
        g = self._got_by_site
        return [_DirectIns(x, g[x.address]) if x.address in g else x for x in out]

    func_of = None      # filled below from Image
    refs = None
    _build_rip = None

    def write(self, rva, raw):
        raise PatchError("Linux builds are not patched in place (the runtime is preloaded)")


class _DirectIns:
    """A capstone instruction `call/jmp qword ptr [rip + got]` shown as `call/jmp 0x<target>`."""
    __slots__ = ("address", "size", "mnemonic", "op_str", "bytes", "id", "_x")

    def __init__(self, x, target):
        self._x = x
        self.address, self.size, self.mnemonic, self.bytes, self.id = x.address, x.size, x.mnemonic, x.bytes, x.id
        self.op_str = hex(target)

    def __getattr__(self, name):
        return getattr(self._x, name)


def win_src_path(path):
    """A Linux build's source path the way Windows builds write it: "/" up to the crate's "/src",
    "\\" after it, so finders and pattern refs keyed on Windows paths compare equal."""
    i = path.find("/src/")
    return path if i < 0 else path[:i + 4] + path[i + 4:].replace("/", "\\")


def open_image(path):
    """Image for a PE (Windows Discord.exe) or an ELF (Linux Phoenix) by its magic."""
    with open(path, "rb") as f:
        magic = f.read(4)
    return ElfImage(path) if magic == b"\x7fELF" else Image(path)


class Image:
    is_elf = False

    def __init__(self, path):
        self.path = path
        with open(path, "rb") as f:
            original = f.read()
        self.data = bytearray(original)
        self.pe = pefile.PE(data=original, fast_load=True)
        self.size_of_image = self.pe.OPTIONAL_HEADER.SizeOfImage
        self.base = self.pe.OPTIONAL_HEADER.ImageBase
        self.secs = {s.Name.rstrip(b"\0").decode(): s for s in self.pe.sections}
        t = self.secs[".text"]
        self.text_rva = t.VirtualAddress
        self.text_off = t.PointerToRawData
        # Both readers need the same immutable snapshot, separate from the editable data.
        self._text_bytes = original[self.text_off:self.text_off + t.SizeOfRawData]
        self.text = np.frombuffer(self._text_bytes, dtype=np.uint8)
        self._rip_index = None
        self._funcs = None
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)

    # --- address helpers
    def rva_to_off(self, rva):
        for s in self.pe.sections:
            if s.VirtualAddress <= rva < s.VirtualAddress + max(s.Misc_VirtualSize, s.SizeOfRawData):
                return s.PointerToRawData + rva - s.VirtualAddress
        raise PatchError(f"rva {rva:#x} not in any section")

    def strings(self, text):
        """RVAs of every occurrence of a literal in .rdata (Rust strs are not NUL-terminated)."""
        s = self.secs[".rdata"]
        blob = self.__dict__.get("_rdata_blob")
        if blob is None:   # copied once: finders look up hundreds of strings
            blob = self._rdata_blob = bytes(memoryview(self.data)[s.PointerToRawData:s.PointerToRawData + s.SizeOfRawData])
        out, i, needle = [], -1, text.encode()
        while (i := blob.find(needle, i + 1)) >= 0:
            out.append(s.VirtualAddress + i)
        return out

    # --- RIP-relative reference index (lea/mov r64, [rip+disp32])
    def _build_rip(self):
        b = self.text
        n = len(b) - 7
        rex = b[:n]
        op = b[1:n + 1]
        modrm = b[2:n + 2]
        m = ((rex & 0xF0) == 0x40) & ((rex & 0x08) != 0) & ((op == 0x8D) | (op == 0x8B)) & ((modrm & 0xC7) == 0x05)
        idx = np.nonzero(m)[0]
        disp = (b[idx + 3].astype(np.int64) | (b[idx + 4].astype(np.int64) << 8) |
                (b[idx + 5].astype(np.int64) << 16) | (b[idx + 6].astype(np.int64) << 24))
        disp = np.where(disp >= 1 << 31, disp - (1 << 32), disp)
        site = idx.astype(np.int64) + self.text_rva
        tgt = site + 7 + disp
        order = np.argsort(tgt, kind="stable")
        self._rip_index = (tgt[order], site[order])

    def refs(self, rva):
        if self._rip_index is None:
            self._build_rip()
        t, s = self._rip_index
        lo, hi = np.searchsorted(t, rva, "left"), np.searchsorted(t, rva, "right")
        return [int(x) for x in s[lo:hi]]

    # --- functions from .pdata
    def _build_funcs(self):
        d = self.pe.OPTIONAL_HEADER.DATA_DIRECTORY[3]
        raw = bytes(self.data[self.rva_to_off(d.VirtualAddress):self.rva_to_off(d.VirtualAddress) + d.Size])
        a = np.frombuffer(raw, dtype=np.uint32).reshape(-1, 3)
        order = np.argsort(a[:, 0])
        self._funcs = (a[order, 0].astype(np.int64), a[order, 1].astype(np.int64))

    def func_of(self, rva):
        if self._funcs is None:
            self._build_funcs()
        b, e = self._funcs
        i = int(np.searchsorted(b, rva, "right")) - 1
        if i < 0 or not (b[i] <= rva < e[i]):
            raise PatchError(f"no function covers {rva:#x}")
        return int(b[i]), int(e[i])

    def disasm(self, beg, end):
        off = self.rva_to_off(beg)
        return list(self.cs.disasm(bytes(self.data[off:off + end - beg]), beg))

    def write(self, rva, raw):
        off = self.rva_to_off(rva)
        self.data[off:off + len(raw)] = raw
        for k in ("_rel32_cache", "_rdata_blob", "_qwords_cache", "_rest_future_cache", "_lx_text_align_cache"):   # scans see the patched bytes
            self.__dict__.pop(k, None)


class MappedImage(Image):
    """The same file mapped instead of read, for one small look (patch_app_access on a build made from a
    patch map) without the memory a scan takes. Read only; the code is searched in pieces, for the
    addresses asked for alone. Close it: Windows keeps a mapped file from being replaced."""

    def __init__(self, path):
        self.path = path
        with open(path, "rb") as f:
            self.data = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)
        try:
            self.pe = pefile.PE(data=self.data, fast_load=True)
        except BaseException:
            self.data.close()
            raise
        self.base = self.pe.OPTIONAL_HEADER.ImageBase
        self.secs = {s.Name.rstrip(b"\0").decode(): s for s in self.pe.sections}
        self.size_of_image = self.pe.OPTIONAL_HEADER.SizeOfImage
        self.text_rva, self.text_off = self.secs[".text"].VirtualAddress, self.secs[".text"].PointerToRawData
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)
        self._funcs = None
        self._found_refs = {}

    @functools.cached_property
    def text(self):   # all of the code at once: hundreds of MB, so only for who really needs it
        return np.frombuffer(self.data[self.text_off:self.text_off + self.secs[".text"].SizeOfRawData], dtype=np.uint8)

    def strings(self, text):
        s = self.secs[".rdata"]
        lo, hi = s.PointerToRawData, s.PointerToRawData + s.SizeOfRawData
        out, i, needle = [], lo - 1, text.encode()
        while (i := self.data.find(needle, i + 1, hi)) >= 0:
            out.append(s.VirtualAddress + i - lo)
        return out

    def find_refs(self, rvas, piece=1 << 22):
        """refs() of all these addresses in one pass over .text."""
        want = np.array(sorted(set(rvas) - set(self._found_refs)), dtype=np.int64)
        if not len(want):
            return
        found = {int(v): [] for v in want}
        t = self.secs[".text"]
        for at in range(0, t.SizeOfRawData - 7, piece):
            off = t.PointerToRawData + at
            b = np.frombuffer(self.data[off:off + min(piece + 7, t.SizeOfRawData - at)], dtype=np.uint8)
            n = len(b) - 7
            idx = np.nonzero(((b[:n] & 0xF8) == 0x48) & ((b[1:n + 1] == 0x8D) | (b[1:n + 1] == 0x8B)) &
                             ((b[2:n + 2] & 0xC7) == 0x05))[0]
            disp = np.zeros(len(idx), dtype=np.uint32)
            for k in range(4):
                disp |= b[idx + 3 + k].astype(np.uint32) << np.uint32(8 * k)
            site = idx.astype(np.int64) + t.VirtualAddress + at
            tgt = site + 7 + disp.view(np.int32)
            for i in np.nonzero(np.isin(tgt, want))[0]:
                found[int(tgt[i])].append(int(site[i]))
        self._found_refs.update(found)

    def refs(self, rva):
        self.find_refs([rva])
        return self._found_refs[rva]

    def close(self):
        self.pe.close()
        self.data.close()


for _n in ("func_of", "refs", "_build_rip"):
    setattr(ElfImage, _n, getattr(Image, _n))


def rip_target(insn):
    if "rip + " not in insn.op_str and "rip - " not in insn.op_str:
        return None
    sign = 1 if "rip + " in insn.op_str else -1
    disp = int(insn.op_str.split("rip " + ("+ " if sign > 0 else "- "))[1].split("]")[0], 16)
    return insn.address + insn.size + sign * disp


def jmp_rel32(src, dst):
    rel = dst - (src + 5)
    return b"\xE9" + (rel & 0xFFFFFFFF).to_bytes(4, "little")


def funcs_referencing(img, text):
    hits = set()
    for s in img.strings(text):
        for site in img.refs(s):
            hits.add(img.func_of(site))
    return hits


# ---------------------------------------------------------------- patches

def patch_crash_reports_off(img):
    """Force the crash-report gate down its own 'no DSN in this build' branch.

    The gate function references "no DSN in this build", "debug build" and
    "local stack (LIBDISCORD_ENV=local)". It returns an enabled tag via
    `movabs rax, 0x8000000000000000` (on) or `0x8000000000000001` (forced on).
    Each of those is redirected to the 'no DSN' branch, so the app reports
    crash reports off and never uploads (panic, WER and game-hook minidumps
    all honour this switch).
    """
    nodsn = [s for s in img.strings("no DSN in this build")]
    enable_ops = ("0x8000000000000000", "0x8000000000000001")
    cands = (funcs_referencing(img, "no DSN in this build")
             & funcs_referencing(img, "debug build")
             & funcs_referencing(img, "local stack (LIBDISCORD_ENV=local)"))
    if len(cands) == 1:
        beg, end = cands.pop()
        ins = img.disasm(beg, end)
        lea = [x for x in ins if x.mnemonic == "lea" and rip_target(x) in nodsn]
        if len(lea) != 1:
            raise PatchError(f"crash gate: expected 1 'no DSN' lea, found {len(lea)}")
        target = lea[0].address
    else:
        # 2.0.101652 builds the reason strings inline: "debug build" is an immediate and "no DSN in
        # this build" is copied with movups. The gate still references the strings stored next to
        # it (the env switch's "turned off (" message); its no-DSN branch is the block that copies
        # the string, entered by a jump: the target is the last branch target before the copy.
        near = set()
        for at in nodsn:
            for a in range(at - 0x60, at + 0x20):   # the strings around it, referenced by lea
                for r in img.refs(a):
                    try:
                        near.add(img.func_of(r))
                    except PatchError:
                        pass
        found = []
        for beg, end in near:
            ins = img.disasm(beg, end)
            if len([x for x in ins if x.mnemonic == "movabs" and x.op_str.endswith(enable_ops)]) != 2:
                continue
            loads = [x for x in ins if rip_target(x) in nodsn]
            if len(loads) != 1:
                continue
            targets = {int(x.op_str, 16) for x in ins if x.mnemonic.startswith("j") and x.op_str.startswith("0x")}
            before = [t for t in targets if beg <= t <= loads[0].address]
            if before:
                found.append((beg, end, max(before)))
        if len(found) != 1:
            raise PatchError(f"crash gate: expected 1 function, found {len(cands)} (by strings) / {len(found)} (by shape)")
        beg, end, target = found[0]
        ins = img.disasm(beg, end)
    enables = [x for x in ins if x.mnemonic == "movabs" and x.op_str.endswith(enable_ops)]
    if len(enables) != 2:
        raise PatchError(f"crash gate: expected 2 enable returns, found {len(enables)}")
    edits = []
    for x in enables:
        raw = jmp_rel32(x.address, target) + b"\x90" * (x.size - 5)
        edits.append((x.address, bytes(x.bytes), raw, f"{x.mnemonic} {x.op_str} -> jmp no-DSN branch {target:#x}"))
    return edits


def patch_krisp_host_check(img):
    """Treat the host exe as signed by Discord so Krisp loads.

    discord_media_core.dll checks the host's Authenticode signature (pinned
    "Discord Inc." key). Our patched Discord.exe fails that, so Krisp noise
    suppression is disabled. The decision function takes the check's
    Result: `cmp qword ptr [rcx], -1 ; je <ok>`; the Err path logs
    "krisp: host not verified ..." and returns status 4, the Ok path logs
    "krisp: host is signed by Discord" and returns 2. The je becomes jmp.
    """
    bad = [r for s in img.strings("krisp: host not verified as signed by Discord") for r in img.refs(s)]
    good = [r for s in img.strings("krisp: host is signed by Discord") for r in img.refs(s)]
    if len(bad) != 1 or len(good) != 1:
        raise PatchError(f"krisp: expected 1 ref to each log string, found {len(bad)}/{len(good)}")
    lo = bad[0] - 0x100
    code = bytes(img.data[img.rva_to_off(lo):img.rva_to_off(bad[0])])
    at = code.rfind(b"\x48\x83\x39\xFF\x0F\x84")
    if at < 0:
        raise PatchError("krisp: no `cmp qword [rcx], -1 ; je` before the Err log")
    je = lo + at + 4
    rel = int.from_bytes(code[at + 6:at + 10], "little", signed=True)
    ok = je + 6 + rel
    if not (ok < good[0] < ok + 0x80):
        raise PatchError(f"krisp: je target {ok:#x} is not the 'signed' branch ({good[0]:#x})")
    old = code[at + 4:at + 10]
    new = jmp_rel32(je, ok) + b"\x90"
    return [(je, old, new, f"je {ok:#x} -> jmp (host always 'signed by Discord')")]


# ---------------------------------------------------------------- symbols
# Functions the runtime DLL hooks. Resolved here, at build time, by anchors;
# written to vp-symbols.json next to the DLL. Each entry carries the first
# bytes of the function so the DLL can refuse a map from another build.

def sym_gateway_peek(img):
    """Raw-JSON peek over every inbound gateway message.

    In gateway/src/compression.rs: fn(out, ptr: *const u8, len: usize) that
    checks the text starts with '{' then '"', then scans keys up to '":', and
    references the literal "\"READY\"". Called on each inflated text frame
    before the real parse, so hooking it sees every event as plain JSON.
    """
    exact = set()
    for s in img.strings('"READY"'):
        for site in img.refs(s):
            exact.add(img.func_of(site))
    if len(exact) != 1:
        raise PatchError(f"gateway_peek: expected 1 function referencing '\"READY\"', found {len(exact)}")
    beg, end = exact.pop()
    head = img.disasm(beg, min(end, beg + 0x60))
    if not any(x.mnemonic == "mov" and x.op_str.endswith(", 0x7b") for x in head):
        raise PatchError("gateway_peek: no '{' check at function start")
    return beg


def _rel32_index(img, opcode):
    """Every `opcode rel32` in .text (E8 call, E9 jmp) as (targets, sites), sorted by target and
    built once per image: finders ask for the callers of hundreds of functions, and scanning all
    of .text for each of them made a full symbol run on a new build take half an hour."""
    cache = img.__dict__.setdefault("_rel32_cache", {})
    if opcode in cache:
        return cache[opcode]
    b = img.text
    n = len(b) - 5
    idx = np.nonzero(b[:n] == opcode)[0]
    rel = (b[idx + 1].astype(np.int64) | (b[idx + 2].astype(np.int64) << 8) |
           (b[idx + 3].astype(np.int64) << 16) | (b[idx + 4].astype(np.int64) << 24))
    rel = np.where(rel >= 1 << 31, rel - (1 << 32), rel)
    site = idx.astype(np.int64) + img.text_rva
    target = site + 5 + rel
    del idx, rel
    order = np.argsort(target, kind="stable")
    cache[opcode] = (target[order], site[order])
    return cache[opcode]


def _rel32_sites(img, opcode, target):
    t, s = _rel32_index(img, opcode)
    lo, hi = np.searchsorted(t, target, "left"), np.searchsorted(t, target, "right")
    out = [int(x) for x in s[lo:hi]]
    if img.is_elf:
        # ELF: calls and jumps through the GOT (`call/jmp [rip + slot]`, FF 15 / FF 25) as well
        gs, gt, op = img.got_calls()
        out += [int(x) for x in gs[(gt == target) & (op == (0x15 if opcode == 0xE8 else 0x25))]]
    return sorted(out)


def _call_sites(img, target):
    """RVAs of every `call rel32` (E8) in .text that lands on target."""
    return _rel32_sites(img, 0xE8, target)


def _jmp_sites(img, target):
    """RVAs of every `jmp rel32` (E9) in .text that lands on target."""
    return _rel32_sites(img, 0xE9, target)


def _gateway_parsers(img):
    """Functions fn(out, ptr, len) that deserialize one inbound gateway text frame.

    They are the callers of gateway_peek: utf8-check the slice, peek it (fast path
    for READY), else serde_json-parse it. Swapping ptr/len here replaces the frame
    Phoenix sees. Sorted by address; expect two (one per transport path).
    """
    peek = sym_gateway_peek(img)
    fns = sorted({img.func_of(c)[0] for c in _call_sites(img, peek)})
    if len(fns) != 2:
        raise PatchError(f"gateway_parse: expected 2 callers of gateway_peek, found {len(fns)}")
    for f in fns:
        head = img.disasm(f, f + 0x40)
        if not any(x.mnemonic == "call" for x in head):
            raise PatchError(f"gateway_parse: {f:#x} does not look like a parser")
    return fns


def sym_gateway_decode(img):
    """fn(out, transport, frame: &{ptr, len}, ctx) in gateway/src/transport.rs.

    Decodes one inflated text frame and pushes the resulting event onto the
    transport's event Vec (at transport+0). The only function that calls both
    gateway parsers. Calling it on the transport task with our own JSON hands
    Phoenix a frame the server never sent.
    """
    a, b = _gateway_parsers(img)
    both = ({img.func_of(c)[0] for c in _call_sites(img, a)} &
            {img.func_of(c)[0] for c in _call_sites(img, b)})
    if len(both) != 1:
        raise PatchError(f"gateway_decode: expected 1 function calling both parsers, found {len(both)}")
    return both.pop()


def sym_gateway_on_message(img):
    """fn(out, transport, _, nbytes, a5, a6): pulls one frame out of the inflater inside the
    transport (`lea reg, [rdx + 0x3xx]`: +0x338 on 2.0.101321, +0x348 on 2.0.101652) and runs
    gateway_decode on it. Of gateway_decode's callers, the one taking that field's address; runs on
    the transport task once per inbound websocket message."""
    import re
    dec = sym_gateway_decode(img)
    field = re.compile(r"^r\w+, \[rdx \+ 0x[0-9a-f]{3}\]$")
    fns = [f for f in {img.func_of(c)[0] for c in _call_sites(img, dec)}
           if any(x.mnemonic == "lea" and field.match(x.op_str) for x in img.disasm(f, f + 0x60))]
    if len(fns) != 1:
        raise PatchError(f"gateway_on_message: expected 1 caller of gateway_decode using the inflater, found {len(fns)}")
    return fns[0]


def sym_gateway_poll(img):
    """fn(out, self, cx: &mut Context): the gateway task's Future::poll, the one caller of gateway_on_message."""
    sites = _call_sites(img, sym_gateway_on_message(img))
    funcs = {img.func_of(c)[0] for c in sites}
    if len(funcs) != 1:
        raise PatchError(f"gateway_poll: expected 1 caller of gateway_on_message, found {len(funcs)}")
    return funcs.pop()


def _gateway_ws(img):
    """gateway_ws_next and the tag of its Ready(Message) result.

    gateway_ws_next(out, stream, cx) is the gateway websocket's Stream::poll_next, called from
    gateway_poll: the one call there whose result tag is compared with -2 (Poll::Pending) and then
    dispatched through a jump table on tag - N (`mov rax, <tag>; sub rax, N; mov ecx, K`: K stream
    item kinds, anything else is the default case). N is 0x17 with 7 kinds on 2.0.101321 and
    2.0.101652, 0x18 with 8 on 2.0.101989 (the stream item enum grew). The Message kind is the case
    whose code goes on to gateway_decode_text (tag 26 on 2.0.101321 and 2.0.101652, 27 on
    2.0.101989); the runtime makes that result when it injects (field ws_message_tag)."""
    import re
    cache = img.__dict__.setdefault("_gateway_ws", {})
    if cache:
        return cache
    poll = sym_gateway_poll(img)
    decode_text = sym_gateway_decode_text(img)
    b, e = img.func_of(poll)
    ins = list(img.disasm(b, e))
    out = {}
    for k, i in enumerate(ins):
        if i.mnemonic != "call" or not i.op_str.startswith("0x"):
            continue
        tail = ins[k + 1:k + 5]
        reg = next((x.op_str.split(",")[0] for x in tail if x.mnemonic == "cmp" and x.op_str.endswith(", -2")), None)
        if reg is None or " " in reg:
            continue
        body = ins[k + 1:k + 60]
        for j in range(len(body) - 3):
            if not (body[j].mnemonic == "mov" and body[j].op_str == f"rax, {reg}" and body[j + 1].mnemonic == "sub"
                    and body[j + 2].mnemonic == "mov"):
                continue
            m1 = re.fullmatch(r"rax, (0x[0-9a-f]+)", body[j + 1].op_str)
            m2 = re.fullmatch(r"ecx, (0x[0-9a-f]+|\d+)", body[j + 2].op_str)   # capstone: 9, then 0xa
            if not m1 or not m2 or not 0x10 <= int(m1.group(1), 16) <= 0x40 or not 5 <= int(m2.group(1), 0) <= 12:
                continue
            base, kinds = int(m1.group(1), 16), int(m2.group(1), 0)
            lea = next((x for x in body[j + 3:j + 8] if x.mnemonic == "lea" and "rip" in x.op_str), None)
            if lea is None:
                continue
            table = rip_target(lea)
            off = img.rva_to_off(table)
            msg = []
            for case in range(kinds):
                at = table + int.from_bytes(img.data[off + 4 * case:off + 4 * case + 4], "little", signed=True)
                # the case's own code: up to its first direct jmp or ret (a case that only jumps
                # elsewhere is a shared tail, not the Message case)
                calls = set()
                for x in img.disasm(at, min(e, at + 0x400)):
                    if x.mnemonic == "ret" or (x.mnemonic == "jmp" and x.op_str.startswith("0x")):
                        break
                    if x.mnemonic == "call" and x.op_str.startswith("0x"):
                        calls.add(int(x.op_str, 16))
                if decode_text in calls:
                    msg.append(case)
            out[int(i.op_str, 16)] = (base, kinds, msg)
            break
    if len(out) != 1:
        raise PatchError(f"gateway_ws_next: expected 1 websocket poll_next in gateway_poll, found {len(out)}")
    (fn, (base, kinds, msg)), = out.items()
    if len(msg) != 1:
        raise PatchError(f"gateway_ws_next: expected 1 Message case (code reaching gateway_decode_text) of the "
                         f"{kinds} at tag - {base:#x}, found {msg}")
    cache.update({"next": fn, "message_tag": base + msg[0]})
    return cache


def sym_gateway_ws_next(img):
    """fn(out, stream, cx): the gateway websocket's Stream::poll_next, called from gateway_poll
    (see _gateway_ws)."""
    return _gateway_ws(img)["next"]


def _rest_opts_size(img):
    """sizeof(RequestOpts), the struct Cinder's own REST requests build (core/rest.cpp): routes copy
    theirs into their future just before calling rest_request (`mov r8d, size; mov rcx, rbx; call
    memcpy; mov [rsp+0x28], rbx` = arg 6). Read at every caller that does, and they must agree:
    0x2a0 on 2.0.101321/2.0.101652, 0x2b8 on 2.0.101989 (a new field at +0x210),
    0x2e0 on Canary 2.0.102155."""
    sizes = set()
    for site in _call_sites(img, sym_rest_request(img)):
        ins = img.disasm(max(site - 0x60, 0), site + 5)
        ins = [i for i in ins if i.address <= site]
        if not ins or ins[-1].address != site:
            continue
        arg6 = next((i.op_str.split(", ")[1] for i in reversed(ins)
                     if i.mnemonic == "mov" and i.op_str.startswith("qword ptr [rsp + 0x28], ")), None)
        for k in range(len(ins) - 2):
            a, b, c = ins[k], ins[k + 1], ins[k + 2]
            if (arg6 and a.mnemonic == "mov" and a.op_str.startswith("r8d, 0x") and b.mnemonic == "mov"
                    and b.op_str == f"rcx, {arg6}" and c.mnemonic == "call"
                    and 0x100 <= int(a.op_str.split(", ")[1], 16) < 0x1000):   # not a 50001-byte buffer
                sizes.add(int(a.op_str.split(", ")[1], 16))
    if len(sizes) != 1:
        raise PatchError(f"rest_opts_size: callers of rest_request copy RequestOpts of sizes {sorted(map(hex, sizes))}")
    return sizes.pop()


# Fields (vp-symbols.json "fields") worked out from code by a finder; fields.fields() adds them.
# ws_message_tag: the gateway stream's Ready(Message) tag, which the runtime writes when it injects.
# rest_opts_size: sizeof(RequestOpts); core/rest.cpp knows the 0x2a0, 0x2b8 and 0x2e0 layouts.
DERIVED_FIELDS = {"ws_message_tag": lambda img: _gateway_ws(img)["message_tag"],
                  "rest_opts_size": _rest_opts_size}


def sym_gateway_decode_text(img):
    """fn(out, transport, ptr, len, a5, a6): gateway_decode on an uncompressed text frame.
    A small caller of gateway_decode that stores ptr (r8) and len (r9) as the frame slice;
    same trailing arguments as gateway_on_message, so its a5/a6 can be passed through."""
    dec = sym_gateway_decode(img)
    out = []
    for f in {img.func_of(c)[0] for c in _call_sites(img, dec)}:
        b, e = img.func_of(f)
        if e - b > 0x60:
            continue
        ops = [x.op_str for x in img.disasm(b, e)]
        if "qword ptr [rsp + 0x38], r8" in ops and "qword ptr [rsp + 0x40], r9" in ops:
            out.append(b)
    if len(out) != 1:
        raise PatchError(f"gateway_decode_text: expected 1 text-frame wrapper of gateway_decode, found {len(out)}")
    return out[0]


# Source folders Phoenix renamed between builds: (old, new). 2.0.101989 vendors gpui as
# vendor/gpui (vendor/gpui-pre before; Linux builds already said vendor/gpui). A path is looked up
# under every name, and references are compared under the old one (canon_src_path), so patterns
# and anchor rules made on older builds keep matching.
SRC_RENAMES = (("/vendor/gpui-pre/src", "/vendor/gpui/src"),)


def src_path_variants(path):
    """`path` and the same file under each renamed folder."""
    out = [path]
    for old, new in SRC_RENAMES:
        for a, b in ((old, new), (new, old)):
            if a in path and path.replace(a, b) not in out:
                out.append(path.replace(a, b))
    return out


def canon_src_path(path):
    """`path` with every renamed folder under its old name (how refs are compared)."""
    for old, new in SRC_RENAMES:
        path = path.replace(new, old)
    return path


GPUI_TEXT_RS = ("external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/"
                "vendor/gpui-pre/src\\elements\\text.rs")


def sym_text_paint(img):
    """gpui TextLayout paint: walks the hard lines of a laid-out text block and paints each.

    Anchors: the one function with panic Locations in elements/text.rs (lines 857, 878 and 889 on
    2.0.101321 and 2.0.101652; 947, 968 and 979 on 2.0.101989, whose gpui moved them) that
    iterates 0x38-byte line entries (imul 0x38) holding 0x5c-byte decoration runs (imul 0x5c).
    Cinder recolors those runs on entry (deleted / edited message lines).
    """
    hits = []
    for beg in sorted(_location_funcs_any(img, GPUI_TEXT_RS)):
        body = img.disasm(beg, img.func_of(beg)[1])
        if any(x.mnemonic == "imul" and x.op_str.endswith("0x38") for x in body) and \
           any(x.mnemonic == "imul" and x.op_str.endswith("0x5c") for x in body):
            hits.append(beg)
    if len(hits) != 1:
        raise PatchError(f"text_paint: expected 1 text.rs function with the line/run strides (0x38/0x5c), "
                         f"found {[hex(h) for h in hits]}")
    return hits[0]


def _small_caller_caps(img, func, limit=0x400):
    """The `cmp rcx, N` operands N in the small functions (at most `limit` bytes) calling func."""
    caps = set()
    for c in _call_sites(img, func):
        try:
            beg, end = img.func_of(c)
        except PatchError:
            continue
        if end - beg <= limit:
            caps |= {x.op_str[5:] for x in img.disasm(beg, end) if x.mnemonic == "cmp" and x.op_str.startswith("rcx, ")}
    return caps


def _paint_line(img):
    """gpui paint_line: draws one laid-out line from its decoration runs. text_paint calls it, and
    so do the small WrappedLine::paint (its runs a SmallVec<[_; 1]>: `cmp rcx, 2`) and
    ShapedLine::paint (SmallVec<[_; 32]>: `cmp rcx, 0x21`). It had text_system/line.rs:834+835
    Locations until 2.0.101652; 2.0.101989 moved it to Discord's line_layout/discord_bidi.rs."""
    tp = sym_text_paint(img)
    hits = []
    for f in dict.fromkeys(_calls_in(img, *img.func_of(tp))):
        try:
            if img.func_of(f)[0] != f:
                continue
        except PatchError:
            continue
        if len(_call_sites(img, f)) <= 16 and {"2", "0x21"} <= _small_caller_caps(img, f):
            hits.append(f)   # (4 callers on 2.0.101652 and 2.0.101989; memcpy-like helpers have thousands)
    if len(hits) != 1:
        raise PatchError(f"paint_line: expected 1 callee of text_paint that the line wrappers (cmp rcx, 2 / 0x21) "
                         f"call, found {[hex(h) for h in hits]}")
    return hits[0]


def _text_run_size(img):
    """sizeof(ShapedRun) in a LineLayout's runs (Vec at +8/+0x10; glyphs {ptr +8, len +0x10}, 0x18
    bytes each), which core/inline_icons.cpp walks: paint_line's first `mov r, [L + 8];
    mov n, [L + 0x10]; shl n, K` (the runs' end). 0x20 on 2.0.101321 and 2.0.101652; 0x40 on
    2.0.101989 (its font id moved from +0x18 to +0x38, the glyphs stayed)."""
    import re
    ins = img.disasm(*img.func_of(_paint_line(img)))
    for k in range(2, len(ins)):
        a, b, c = ins[k - 2], ins[k - 1], ins[k]
        ma = re.match(r"^(r\w+), qword ptr \[(r\w+) \+ 8\]$", a.op_str)
        mb = re.match(r"^(r\w+), qword ptr \[(r\w+) \+ 0x10\]$", b.op_str)
        if a.mnemonic == b.mnemonic == "mov" and ma and mb and ma.group(2) == mb.group(2) \
                and c.mnemonic == "shl" and c.op_str.startswith(mb.group(1) + ", "):
            size = 1 << int(c.op_str.split(", ")[1], 0)
            if 0x20 <= size <= 0x80:
                return size
    raise PatchError("text_run_size: paint_line's runs loop not found")


def _text_paint_app(img):
    """1 if TextLayout::paint(state, pass, window, app) still takes the App (r9, kept before its
    first call), 0 if not: 2.0.101989 dropped it (paint(state, pass, window)), and its r9 is
    whatever the caller left there. core/inline_icons.cpp then uses the App it captured itself."""
    for x in img.disasm(*img.func_of(sym_text_paint(img)))[:48]:
        if x.mnemonic == "call":
            break
        if x.mnemonic == "mov" and x.op_str.endswith(", r9"):
            return 1
    return 0


def _line_paint_wrapper(img, inline_cap_cmp):
    """Callers of paint_line that read a line's SmallVec by its capacity field (cmp rcx, N)."""
    pl = _paint_line(img)
    hits = set()
    for c in _call_sites(img, pl):
        beg, end = img.func_of(c)
        if end - beg > 0x400:
            continue
        if any(x.mnemonic == "cmp" and x.op_str == f"rcx, {inline_cap_cmp}" for x in img.disasm(beg, end)):
            hits.add(beg)
    if len(hits) != 1:
        raise PatchError(f"line paint wrapper (cmp rcx, {inline_cap_cmp}): expected 1, found {len(hits)}")
    return hits.pop()


def sym_wrapped_line_paint(img):
    """gpui WrappedLine::paint(&self, ...): self = {runs cap, runs ptr, runs len, text, layout},
    the same 0x38-byte shape as text_paint's line entries. Message bodies (mana rich_text) paint here."""
    return _line_paint_wrapper(img, "2")


def sym_shaped_line_paint(img):
    """gpui ShapedLine::paint(&self, ...): decoration runs in a SmallVec<[_; 32]> (capacity at +0xba0)."""
    return _line_paint_wrapper(img, "0x21")


def sym_shaped_line_paint_runs(img):
    """ShapedLine paint with caller-supplied decoration runs: the small paint_line caller that does not
    read a SmallVec capacity. self = ShapedLine (text at +0); the runs slice {ptr, len} is a stack
    argument at entry rsp+0x40/+0x48. mana rich_text paints plain spans of mixed-style lines here."""
    pl = _paint_line(img)
    hits = set()
    for c in _call_sites(img, pl):
        beg, end = img.func_of(c)
        if end - beg > 0x200:
            continue
        body = img.disasm(beg, end)
        if any(x.mnemonic == "cmp" and x.op_str.startswith("rcx, ") for x in body):
            continue
        if not any(x.mnemonic == "movups" and x.op_str == "xmm0, xmmword ptr [rsp + 0xe8]" for x in body):
            continue
        hits.add(beg)
    if len(hits) != 1:
        raise PatchError(f"shaped_line_paint_runs: expected 1, found {len(hits)}")
    return hits.pop()



def _span_painter_over_helper(img, runs):
    """The rich_text span painter since Canary 2.0.102350 (Linux and Windows): one line is drawn by a helper, which calls
    the runs paint and takes the text's length from the layout, so the painter reads no text. The only function that
    calls such a helper more than once (for a plain span with and without a layer, and for each part of a span laid out
    in parts) and reads the span's kind (dword at +8), its second index (+0x68) and its Arc<LineLayout> (+0x20) from one
    register, and its first index (+0x60), on Linux before it copies the span to that register. Returns every match."""
    import collections
    hits = set()
    for helper in {img.func_of(c)[0] for c in _call_sites(img, runs)}:
        callers = collections.Counter(img.func_of(c)[0] for c in _call_sites(img, helper))
        for f, n in callers.items():
            if n < 2:
                continue
            reads = collections.defaultdict(set)
            for x in img.disasm(*img.func_of(f)):
                m = re.search(r"(dword|qword) ptr \[(r(?!sp)\w+) \+ (8|0x20|0x60|0x68)\]$", x.op_str) if x.mnemonic == "mov" else None
                if m:
                    reads[m[2]].add((m[1], m[3]))
            if any(("dword", "0x60") in r for r in reads.values()) and \
                    any({("dword", "8"), ("dword", "0x68"), ("qword", "0x20")} <= r for r in reads.values()):
                hits.add(f)
    return hits


def sym_rich_text_glyph_runs(img):
    """mana rich_text span painter: the caller of shaped_line_paint_runs that reads self+0x28. self holds the span's
    Arc<LineLayout> at +0x20 and its text (SmolStr) at +0x28; Cinder stashes the text here so the
    runs paint hook can classify marked spans."""
    target = sym_shaped_line_paint_runs(img)
    funcs = set()
    for c in _call_sites(img, target):
        beg, end = img.func_of(c)
        # the span painter reads the span text (its SmolStr): add rcx, 0x28, or since canary 2.0.102307
        # lea rcx, [r12 + 0x28] with r12 = the span
        if any((x.mnemonic == "add" and x.op_str == "rcx, 0x28")
               or (x.mnemonic == "lea" and re.fullmatch(r"rcx, \[r(?!sp|bp)\w+ \+ 0x28\]", x.op_str))
               for x in img.disasm(beg, end)):
            funcs.add(beg)
    funcs = funcs or _span_painter_over_helper(img, target)
    if len(funcs) != 1:
        raise PatchError(f"rich_text_glyph_runs: expected 1 span painter calling shaped_line_paint_runs, found {len(funcs)}")
    return funcs.pop()

def sym_message_menu_item(img):
    """fn(out, ctx, kind: u8, flag) -> out: builds one message context menu item (out tag -1 = none).
    The only function referencing the concatenated item-id blob "add-reactionreactions..." (followed
    by "reply" on 2.0.101321, "editreply" on 2.0.101652: the runtime learns the kinds from built items).

    2.0.101989 moved the id lookup into a leaf (kind -> &str) and changed the builder: it takes its
    menu entry by reference, (out, &ctx, &entry) with 16-byte entries (kind at +0, flag at +1;
    `movzx eax, byte ptr [r8]` before its jump table), and builds 0x220-byte items. That builder is
    refused here (this name means the by-value one) and found as message_menu_entry_item."""
    sites = [r for s in img.strings("add-reactionreactions") for r in img.refs(s)]
    funcs = set()
    for r in sites:
        try:
            funcs.add(img.func_of(r)[0])
        except PatchError:
            funcs.add(None)   # in a leaf function without unwind info (2.0.101989)
    if len(funcs) != 1:
        raise PatchError(f"message_menu_item: expected 1 function using the menu item ids, found {len(funcs)}")
    f = funcs.pop()
    if f is None:
        raise Refused("message_menu_item: the item ids are in a leaf (kind -> id) and the builder takes its "
                         "16-byte menu entry by reference (2.0.101989): see message_menu_entry_item")
    for x in img.disasm(f, min(img.func_of(f)[1], f + 0x80)):
        if x.mnemonic == "jmp":
            break
        if x.mnemonic == "movzx" and x.op_str.endswith("byte ptr [r8]"):
            raise Refused("message_menu_item: the builder takes its menu entry by reference: see "
                             "message_menu_entry_item")
    return f


def _menu_ctx_direct(img, f):
    """The register in which a message menu builder (out, ctx, &entry) keeps ctx, or None. Canary 2.0.102307
    passes ctx itself where it was &ctx: the code before the jump table keeps rdx and reads nothing through it,
    and the cases read many fields of what it kept, among them the message, whose first 8 bytes (its id)
    they read. &ctx was read once at the start, and only at +0."""
    import re
    ins = list(img.disasm(*img.func_of(f)))
    jump = next((k for k, x in enumerate(ins[:40]) if x.mnemonic == "jmp"), None)
    if jump is None or not re.fullmatch(r"r\w+", ins[jump].op_str):
        return None
    head = ins[:jump]
    if not any(x.mnemonic == "movzx" and x.op_str.endswith("byte ptr [r8]") for x in head) or any("[rdx" in x.op_str for x in head):
        return None
    kept = [m[1] for x in head if x.mnemonic == "mov" and (m := re.fullmatch(r"(r(?:bx|si|di|1[2-5])), rdx", x.op_str))]
    if len(kept) != 1:
        return None
    fields = {m[1] for x in ins[jump:] for m in [re.search(r"\[" + kept[0] + r" \+ (0x[0-9a-f]+|\d+)\]", x.op_str)] if m}
    return kept[0] if len(fields) >= 4 else None


def sym_message_menu_entry_item(img):
    """fn(out, &ctx, &entry) -> out: 2.0.101989's message menu item builder. The menu is a list of
    16-byte entries (kind at +0, flag at +1, a payload at +8 for some kinds), and the builder gets a
    pointer to one (`movzx eax, byte ptr [r8]` before its jump table) and &ctx (`mov r, [rdx]`). The
    item ids are in a leaf `id(&entry) -> &str` (`movzx eax, byte ptr [rcx]; lea rdx, [rip + table]`
    just before the "add-reactionreactions..." blob it uses); the builder is the one function calling
    that leaf that takes an entry (2.0.102180 has a part of it in a function of its own). Builds that
    pass (kind, flag) by value have message_menu_item instead."""
    import re
    if "_msg_entry_item" in img.__dict__:
        if isinstance(img._msg_entry_item, PatchError):
            raise img._msg_entry_item
        return img._msg_entry_item
    try:
        leaves = set()
        for st in img.strings("add-reactionreactions"):
            for r in img.refs(st):
                lo = img.rva_to_off(r - 0x80)
                chunk = bytes(img.data[lo:lo + 0x80])
                i = chunk.rfind(b"\x0f\xb6\x01\x48\x8d\x15")
                if i >= 0:
                    leaves.add(r - 0x80 + i)
        if len(leaves) != 1:
            raise PatchError(f"message_menu_entry_item: expected 1 kind -> id leaf, found {len(leaves)}")
        leaf = leaves.pop()
        funcs = set()
        for c in _call_sites(img, leaf):
            try:
                funcs.add(img.func_of(c)[0])
            except PatchError:
                pass
        if not funcs:
            raise PatchError(f"message_menu_entry_item: nothing calls the id leaf {leaf:#x}")

        def takes_entry(f):
            if _menu_ctx_direct(img, f):
                return True
            ctx = kind = False
            for x in img.disasm(f, min(img.func_of(f)[1], f + 0x80)):
                if x.mnemonic == "jmp":
                    break
                ctx |= x.mnemonic == "mov" and bool(re.match(r"^r\w+, qword ptr \[rdx\]$", x.op_str))
                kind |= x.mnemonic == "movzx" and x.op_str.endswith("byte ptr [r8]")
            return ctx and kind

        # 2.0.102180: a second caller, a part of the builder that builds one item (only the builder calls it)
        good = [f for f in funcs if takes_entry(f)]
        if len(good) != 1:
            raise PatchError(f"message_menu_entry_item: expected 1 of the {len(funcs)} functions calling the id leaf to "
                             f"take (&ctx, &entry), found {len(good)}")
        f = good[0]
        for other in funcs - {f}:
            if {img.func_of(c)[0] for c in _call_sites(img, other)} != {f}:
                raise PatchError(f"message_menu_entry_item: {other:#x} uses the item ids too and is not a part of {f:#x}")
    except PatchError as e:
        img._msg_entry_item = e
        raise
    img._msg_entry_item = f
    return f


def _message_menu_collect_entries(img, direct=False):
    """2.0.101989's message_menu_collect: Vec::from_iter over the 16-byte entries, calling
    message_menu_entry_item directly. Checked as on 2.0.101652: the entries are at [iter + 8] up to
    [iter + 0x18] (`add r, 0x10` per entry), &ctx is iter + 0x20 (`direct`: ctx is [iter + 0x20], read for each
    entry or, on canary 2.0.102344, once before the first), and the empty case writes Vec { 0, dangling 8, 0 } (Vec::extend, the other caller, has no such store)."""
    import re
    item = sym_message_menu_entry_item(img)
    out = set()

    def passes_ctx(ops):
        """[iter + 0x20] goes to the builder as its second argument, straight or through a register."""
        read = {m[1] for name, o in ops if name == "mov" and (m := re.match(r"^(r\w+), qword ptr \[rdx \+ 0x20\]$", o))}
        return "rdx" in read or any(name == "mov" and o == f"rdx, {r}" for name, o in ops for r in read)

    for c in _call_sites(img, item):
        try:
            b, e = img.func_of(c)
        except PatchError:
            continue
        if e - b > 0x200:
            continue
        ops = [(x.mnemonic, x.op_str) for x in img.disasm(b, e)]
        has = lambda m_, pat: any(m == m_ and re.match(pat, o) for m, o in ops)
        if (has("mov", r"^r\w+, qword ptr \[rdx \+ 8\]$") and has("mov", r"^r\w+, qword ptr \[rdx \+ 0x18\]$")
                and (passes_ctx(ops) if direct else has("lea", r"^r\w+, \[rdx \+ 0x20\]$"))
                and has("add", r"^r\w+, 0x10$")
                and has("mov", r"^qword ptr \[r\w+ \+ 8\], 8$")):
            out.add(b)
    if len(out) != 1:
        raise PatchError(f"message_menu_collect: expected 1 Vec::from_iter over message_menu_entry_item, found {len(out)}")
    return out.pop()


def _message_menu_loops(img):
    """Functions that walk the menu's (kind, flag) byte pairs and build an item for each: they read
    [r] and [r + 1] and pass iter + 0x20 (a &ctx) on, to a thunk `mov rdx, [rdx]; jmp
    message_menu_item` (2.0.101321) or to message_menu_item itself (2.0.101652).
    Returns {function: (instructions as (mnemonic, operands), calls the item builder directly)}."""
    import re
    item = sym_message_menu_item(img)
    thunks = []
    for j in _jmp_sites(img, item):
        off = img.rva_to_off(j - 3)
        if bytes(img.data[off:off + 3]) == bytes.fromhex("488b12"):   # mov rdx, qword ptr [rdx]
            thunks.append(j - 3)
    pair = re.compile(r"^r9b, byte ptr \[r\w+ \+ 1\]$")
    out = {}
    for c, direct in [(c, False) for t in thunks for c in _call_sites(img, t)] + [(c, True) for c in _call_sites(img, item)]:
        try:
            b, e = img.func_of(c)
        except PatchError:
            continue
        if e - b > 0x200:
            continue
        ops = [(x.mnemonic, x.op_str) for x in img.disasm(b, e)]
        if any(m == "mov" and pair.match(o) for m, o in ops) and ("lea", "rdi, [rdx + 0x20]") in ops:
            out[b] = (ops, direct)
    return out


def sym_message_menu_next(img):
    """fn(out, iter) -> out: Iterator::next over the menu's (kind, flag) pairs. Only the shape that
    returns one item through the thunk: 2.0.101652 has no such function (the loop is inlined into
    Vec::from_iter and Vec::extend, whose first argument is a Vec; see message_menu_collect), and
    a next() hook on one of those would write over the Vec."""
    out = [f for f, (ops, direct) in _message_menu_loops(img).items() if not direct]
    if len(out) != 1:
        raise PatchError(f"message_menu_next: expected 1 (kind, flag) iterator over message_menu_item, found {len(out)}")
    return out[0]


def sym_message_menu_collect(img):
    """See _message_menu_collect_pairs; on 2.0.101989 (the builder takes its entry by reference)
    _message_menu_collect_entries."""
    try:
        return _message_menu_collect_pairs(img)
    except Refused:
        if _menu_ctx_direct(img, sym_message_menu_entry_item(img)):
            raise Absent("message_menu_collect: the builder gets the context itself: see message_menu_collect_direct") from None
        return _message_menu_collect_entries(img)


def sym_message_menu_collect_direct(img):
    """message_menu_collect where the builder gets the menu's context itself (canary 2.0.102307). A name of its own:
    a Cinder that takes it for the older one would read every message id from the wrong place."""
    if not _menu_ctx_direct(img, sym_message_menu_entry_item(img)):
        raise Absent("message_menu_collect_direct: the builder gets a pointer to the context: see message_menu_collect")
    return _message_menu_collect_entries(img, True)


def _message_menu_collect_pairs(img):
    """fn(out: *mut Vec<Item>, iter) -> out: collects one menu group (2.0.101652). Checked here, so
    the runtime can rely on it: the pairs are at [iter + 8] up to [iter + 0x18], &ctx is iter + 0x20,
    the empty case writes Vec { 0, dangling 8, 0 }, and message_menu_item takes a pointer to the ctx
    pointer (`mov r, [rdx]` before its jump table)."""
    import re
    out = []
    for f, (ops, direct) in _message_menu_loops(img).items():
        has = lambda pat: any(m == "mov" and re.match(pat, o) for m, o in ops)
        if (direct and has(r"^r\w+, qword ptr \[rdx \+ 8\]$") and has(r"^r\w+, qword ptr \[rdx \+ 0x18\]$")
                and has(r"^qword ptr \[r\w+ \+ 8\], 8$")):
            out.append(f)
    if len(out) != 1:
        raise PatchError(f"message_menu_collect: expected 1 Vec::from_iter over message_menu_item, found {len(out)}")
    b, e = img.func_of(sym_message_menu_item(img))
    for x in img.disasm(b, min(e, b + 0x80)):
        if x.mnemonic == "jmp":
            break
        if x.mnemonic == "mov" and re.match(r"^r\w+, qword ptr \[rdx\]$", x.op_str):
            return out[0]
    raise PatchError("message_menu_collect: message_menu_item does not take a pointer to the ctx pointer")


def _switch_sizes(img):
    """(inner, whole): the sizes of Switch's inner part and of the Switch, from Switch::new; the
    2.0.101321/2.0.101652 ones (0x1e8, 0x258) where it is not found."""
    try:
        sw = _win_switch(img)
        return sw["inner"], sw["size"]
    except PatchError:
        return 0x1e8, 0x258


def _switch_inner_setter(img, cands, what):
    """Of candidate setters on Switch's inner part (0x1e8 bytes at offset 0; 0x1f0 on 2.0.101989),
    the one whose call sites most often move a whole Switch (0x258 bytes; 0x260) right after:
    Switch::label/description copy the inner part out, call the setter, put it back and move the
    Switch to their result (2.0.101321 keeps that wrapper as a function; 2.0.101652 inlines it into
    each caller)."""
    d = _text_bytes(img)
    whole = _switch_sizes(img)[1].to_bytes(4, "little")
    def score(f):
        n = 0
        for site in _call_sites(img, f):
            o = site - img.text_rva
            if whole in d[o:o + 0xa0]:
                n += 1
        return n
    scored = sorted(((score(f), f) for f in set(cands)), reverse=True)
    if not scored or scored[0][0] == 0:
        raise PatchError(f"{what}: no setter on Switch's inner part ({len(scored)} candidates)")
    if len(scored) > 1 and scored[1][0] == scored[0][0] and not same_code(img, [scored[0][1], scored[1][1]]):
        raise PatchError(f"{what}: {scored[0][1]:#x} and {scored[1][1]:#x} tie")
    return scored[0][1]


def sym_ui_switch_inner_label(img):
    """fn(out: *mut Inner, self: *mut Inner, label: *const SharedString) -> out: sets Option<
    SharedString> at +0x98 of Switch's inner part. Starts by testing the old value's tag
    (`movzx eax, byte ptr [rdx + 0x98]; cmp al, 0xff`: None) before dropping it."""
    import re
    d = _text_bytes(img)
    cands = []
    for m in re.finditer(re.escape(b"\x0f\xb6\x82\x98\x00\x00\x00\x3c\xff"), d):
        rva = img.text_rva + m.start()
        try:
            f = img.func_of(rva)[0]
        except PatchError:
            continue
        if rva - f < 0x40:
            cands.append(f)
    return _switch_inner_setter(img, cands, "ui_switch_inner_label")


def sym_ui_switch_inner_description(img):
    """fn(out: *mut Inner, self: *mut Inner, text: *const SharedString) -> out: sets the
    SharedString at +0xb0 of Switch's inner part (`lea rcx, [rdx + 0xb0]` near the start), resets
    +0x30 to -1 and moves the 0x1e8-byte inner part to out (rep movsb or a memcpy call; 0x1f0
    bytes on 2.0.101989)."""
    import re
    d = _text_bytes(img)
    le = _switch_sizes(img)[0].to_bytes(4, "little")
    cands = []
    for m in re.finditer(re.escape(b"\x48\x8d\x8a\xb0\x00\x00\x00"), d):
        rva = img.text_rva + m.start()
        try:
            f = img.func_of(rva)[0]
        except PatchError:
            continue
        if rva - f > 0x40:
            continue
        body = d[f - img.text_rva:f - img.text_rva + 0xa0]
        reset = b"\x48\x83\x48\x30\xff" in body or b"\x48\xc7\x40\x30\xff\xff\xff\xff" in body
        size = b"\xb9" + le in body or b"\x41\xb8" + le in body
        if reset and size:
            cands.append(f)
    return _switch_inner_setter(img, cands, "ui_switch_inner_description")


def _text_bytes(img):
    if "_text_bytes" not in img.__dict__:
        img._text_bytes = img.text.tobytes()
    return img._text_bytes


def _calls_in(img, beg, end):
    return [int(x.op_str, 16) for x in img.disasm(beg, end) if x.mnemonic == "call" and x.op_str.startswith("0x")]


def _moves_size(img, f, size, span=0x80):
    """True if f copies `size` bytes near its start: `mov r8d, size` before a call (memcpy) or
    `mov ecx, size` before rep movsb."""
    d = _text_bytes(img)
    o = f - img.text_rva
    w = d[o:o + span]
    le = size.to_bytes(4, "little")
    return b"\x41\xb8" + le in w or b"\xb9" + le in w


def _div_children(img):
    """Div::child::<T>(out, parent, child) -> out for each T: `call into_any::<T>; call push;
    memcpy(out, parent, 0x88)`. Keyed by into_any. Found from child_str (by pattern), which has
    the same shape: every caller of its push with that shape is a sibling."""
    if "_div_children" in img.__dict__:
        return img._div_children
    child_str = pattern_copies(img, "ui_child_str")[0]
    calls = _calls_in(img, child_str, child_str + 0x80)
    if len(calls) != 3:
        raise PatchError(f"child_str: expected 3 calls, found {len(calls)}")
    push = calls[1]
    out = {}
    for site in _call_sites(img, push):
        try:
            f, e = img.func_of(site)
        except PatchError:
            continue
        c = _calls_in(img, f, min(e, f + 0x80))
        if len(c) == 3 and c[1] == push and _moves_size(img, f, 0x88, 0x80):
            out[c[0]] = f
    img._div_children = out
    return out


def sym_ui_deferred_into_any(img):
    """gpui's AnyElement::new::<Deferred>(out, deferred: {child AnyElement 0x20, priority usize}):
    the arena into_any whose element vtable is Deferred's (0xaa7bc40 on 2.0.101652; its pattern
    no longer fits on 2.0.101989). Anchor: Deferred's Element methods are the callers of the
    functions with a gpui-pre/src/elements/deferred.rs panic Location; its vtable holds them (or
    the one-jmp thunks to them) from slot 3 on, after drop, size and align; the into_any is the small
    function that copies the 0x28-byte element (its last qword at +0x20), stores that vtable at
    out+0x10, and calls the boxed fallback that stores it too."""
    D = _location_funcs_any(img, _DESKTOP + "vendor/gpui-pre/src\\elements\\deferred.rs")
    if not D:
        raise PatchError("ui_deferred_into_any: no deferred.rs Locations")
    methods = set()
    for d in D:
        for c in _call_sites(img, d):
            try:
                methods.add(img.func_of(c)[0])
            except PatchError:
                pass
    entries = set(methods)
    for m in methods:
        entries |= {j for j in _jmp_sites(img, m) if img.data[img.rva_to_off(j) - 1] == 0xCC}   # thunks
    want = np.array(sorted(img.base + e for e in entries), dtype=np.uint64)
    starts = set()
    for sec_rva, q in _qwords(img):
        for i in np.nonzero(np.isin(q, want))[0]:
            for k in range(3, 10):
                if i >= k and int(q[i - k + 1]) <= 0x400 and int(q[i - k + 2]) in (8, 16):   # size, align
                    starts.add(sec_rva + int(i - k) * 8)
    hits = set()
    for v in starts:
        for site in img.refs(v):
            try:
                b, e = img.func_of(site)
            except PatchError:
                continue
            if e - b > 0x300:
                continue
            ins = img.disasm(b, e)
            k = next((n for n, x in enumerate(ins) if x.address == site), None)
            if k is None or ins[k].mnemonic != "lea":
                continue
            reg = ins[k].op_str.split(",")[0]
            stores = any(x.mnemonic == "mov" and x.op_str.endswith(f"+ 0x10], {reg}") for x in ins[k + 1:k + 3])
            copies = any(x.mnemonic == "mov" and x.op_str.endswith("+ 0x20]") and x.op_str.startswith("r")
                         for x in ins)
            if stores and copies:
                hits.add(b)
    # Two store it: the arena path, and the one it falls back to off the arena (a boxed element,
    # also used elsewhere). The arena path is the one that calls the other.
    if len(hits) == 2:
        a, b = sorted(hits)
        calls = lambda f, g: any(x.mnemonic == "call" and x.op_str == hex(g) for x in img.disasm(*img.func_of(f)))
        ab, ba = calls(a, b), calls(b, a)
        if ab != ba:
            hits = {a if ab else b}
    if len(hits) != 1:
        raise PatchError(f"ui_deferred_into_any: {len(hits)} into_any functions store Deferred's vtable: "
                         f"{[hex(h) for h in sorted(hits)]}")
    return hits.pop()


def sym_ui_div_into_any(img):
    """fn(out: *mut AnyElement, div: *mut Div) -> out: boxes a 0x88-byte Div. Of the into_any
    functions Div::child calls, the one that moves 0x88 bytes."""
    found = [a for a in _div_children(img) if _moves_size(img, a, 0x88, 0x70)]
    if len(found) != 1:
        raise PatchError(f"ui_div_into_any: expected 1 into_any moving a Div, found {len(found)}")
    return found[0]


def sym_ui_child_div(img):
    """fn(out: *mut Div, parent: *mut Div, child: *mut Div) -> out (Div::child::<Div>)."""
    return _div_children(img)[sym_ui_div_into_any(img)]


def sym_icon_names(img):
    """Data: the icon enum's variant names, space separated, starting at variant 1 ("Accessibility";
    variant 0 is "A"). Icon u16 n is the n-th name. The runtime checks this against built menu items."""
    hits = img.strings("A Accessibility Achievements Activities ")
    if not hits:
        raise PatchError("icon_names: icon name list not found")
    return hits[0] + 2


def _ws_buffer_frames(img):
    """tungstenite WebSocketContext::buffer_frame(out, &mut self, stream, Frame), both copies.
    FrameCodec::buffer_frame is the only function that references "Bug: can't write to vector";
    each copy has exactly one caller, the WebSocketContext method (the frame is still unmasked there)."""
    codecs = sorted(funcs_referencing(img, "Bug: can't write to vector"))
    if len(codecs) != 2:
        raise PatchError(f"ws_buffer_frame: expected 2 FrameCodec::buffer_frame copies, found {len(codecs)}")
    out = []
    for beg, _ in codecs:
        callers = {img.func_of(x)[0] for x in _call_sites(img, beg) + _jmp_sites(img, beg)}
        if len(callers) != 1:
            raise PatchError(f"ws_buffer_frame: expected 1 caller of {beg:#x}, found {len(callers)}")
        out.append(callers.pop())
    return sorted(out)


def sym_bytes_static_clone(img):
    """bytes::Bytes STATIC_VTABLE.clone (static_clone). The runtime reads STATIC_VTABLE from its
    `lea rcx, [rip+STATIC_VTABLE]` (a data symbol would not survive relocation checks). The zeroing of
    the fourth field is `and qword [rcx+0x18], 0` on 2.0.101321, `mov qword [rcx+0x18], 0` on 2.0.101652.
    Linux (SysV: out in rdi, ptr in rdx, len in rcx) has the same shape and lengths, so the lea is at
    the same offset: `mov rax, rdi; mov [rdi+8], rdx; mov [rdi+0x10], rcx; mov qword [rdi+0x18], 0`
    on 2.0.101686."""
    if img.is_elf:
        head, zeros = bytes.fromhex("4889f84889570848894f10"), ("4883671800", "48c7471800000000")
    else:
        head, zeros = bytes.fromhex("4889c84c8941084c894910"), ("4883611800", "48c7411800000000")
    t = bytes(img.text)
    hits = []
    for zero in map(bytes.fromhex, zeros):
        pat, i = head + zero + bytes.fromhex("488d0d"), -1
        while (i := t.find(pat, i + 1)) >= 0:
            hits.append(img.text_rva + i)
    if len(hits) != 1:
        raise PatchError(f"bytes_static_clone: expected 1 static_clone, found {len(hits)}")
    return hits[0]


def _one(hits, what):
    hits = set(hits)
    if len(hits) != 1:
        raise PatchError(f"{what}: expected 1, found {len(hits)}")
    return hits.pop()


def _callers(img, target):
    out = set()
    for x in _call_sites(img, target):
        try:
            out.add(img.func_of(x)[0])
        except PatchError:
            pass
    return out


def _callers_upto(img, func, goal, depth):
    """The functions of `goal` that reach `func` through at most `depth` levels of direct calls.
    Chains like poll -> instrumented poll -> exec gain or lose a level when the compiler inlines
    differently between builds, so finders walk up a few levels instead of a fixed number."""
    frontier, seen = {func}, {func}
    for _ in range(depth):
        frontier = set().union(*(set(_callers(img, f)) for f in frontier)) - seen
        hit = frontier & goal
        if hit:
            return hit
        seen |= frontier
    return set()


def _rest_future(img):
    """libdiscord http client.rs: the boxed request future's vtable {drop, size, align, poll}.
    exec (the REST executor, "rest gate: waiting out the route's pause") has one caller, the tracing
    Instrumented poll; of that poll's callers the request future's poll handles "captcha: retry answered".
    Cached on img: three symbols and a field ask for it."""
    if "_rest_future_cache" in img.__dict__:
        return img.__dict__["_rest_future_cache"]
    exe = _one((f for f, _ in funcs_referencing(img, "rest gate: waiting out the route's pause")), "rest executor")
    captcha = {f for f, _ in funcs_referencing(img, "captcha: retry answered")}
    poll = _one(_callers_upto(img, exe, captcha, 3), "rest future poll")
    want = np.uint64(img.base + poll)
    hits = []
    for sec_rva, q in _qwords(img):
        for i in np.nonzero(q == want)[0]:
            if i >= 3 and 0x1000 <= int(q[i - 2]) <= 0x10000 and int(q[i - 1]) in (8, 16):
                hits.append((sec_rva + (int(i) - 3) * 8, int(q[i - 3]) - img.base, int(q[i - 2])))
    vt, drop, size = _one(hits, "rest future vtable")
    img.__dict__["_rest_future_cache"] = r = {"poll": poll, "drop": drop, "vtable": vt, "size": size}
    return r


def sym_rest_future_drop(img):
    """The drop function in the request future's vtable. Rust leaves that entry 0 for a type with
    nothing to drop: 0 - ImageBase is no address of the image, and would stop the whole scan where
    symbols() reads the function's first bytes."""
    drop = _rest_future(img)["drop"]
    if not img.text_rva <= drop < img.text_rva + len(img.text):
        raise PatchError("rest_future_drop: the request future's vtable has no drop function")
    return drop


def sym_rest_request(img):
    """rest_request(&Client, *Method, path ptr, path len, Option<&Value>, &RequestOpts) -> Pin<Box<dyn Future>>:
    the one caller of the function that boxes the future (the only code referencing its vtable)."""
    fut = _rest_future(img)
    state = (fut["size"] - 8).to_bytes(4, "little")   # generator state byte: last field of the future
    hits = set()
    for boxer in {img.func_of(x)[0] for x in img.refs(fut["vtable"])}:
        for req in _callers(img, boxer):
            beg, end = img.func_of(req)
            code = bytes(img.data[img.rva_to_off(beg):img.rva_to_off(end)])
            # mov eax, imm32; call __chkstk ... mov byte [rax+state], 0 ... (a tiny stack-pinning shim)
            if code[0] == 0xB8 and code[5] == 0xE8 and end - beg < 0x80 and b"\xC6\x80" + state + b"\x00" in code:
                hits.add(req)
    return _one(hits, "rest_request")


def sym_loading_tip_text(img):
    """loading_tip_text(out, idx) -> out: the connecting screen's tip ("Did you know" ...) for tip
    number idx. The one function referencing LOADING_LINE_1 (its jump table holds every
    LOADING_LINE_* / LOADING_TIP_* case), called only from the connecting screen's render (the one
    function referencing LOADING_DID_YOU_KNOW). Checked here, since core/loading_quotes.cpp writes
    its result itself: the index is bounds-checked in rdx first (cmp rdx, imm8), and every case
    stores the text as `out = {u64 tag, SmolStr text}` (tag 0 = plain text) through the register
    that kept rcx."""
    tip = _one(_string_funcs(img, "LOADING_LINE_1"), "loading_tip_text")
    render = _one(_string_funcs(img, "LOADING_DID_YOU_KNOW"), "loading_tip_text: connecting screen")
    if _callers(img, tip) != {render}:
        raise PatchError("loading_tip_text: not called only from the connecting screen")
    beg, end = img.func_of(tip)
    if beg != tip:
        raise PatchError("loading_tip_text: string is not in a function start")
    out = cmp = None
    for i in img.disasm(beg, beg + 0x40):
        if i.mnemonic == "mov" and i.op_str.endswith(", rcx") and out is None:
            out = i.op_str.split(",")[0]
        if i.mnemonic == "cmp" and i.op_str.startswith("rdx, "):
            cmp = int(i.op_str.split(", ")[1], 0)
            break
    if out is None or cmp is None or not 8 <= cmp < 0x100:
        raise PatchError("loading_tip_text: no `mov reg, rcx` / `cmp rdx, imm8` at its start")
    ins = img.disasm(beg, end)
    stores = 0
    for k, i in enumerate(ins):
        if i.mnemonic == "movups" and i.op_str == f"xmmword ptr [{out} + 8], xmm0":
            nxt = ins[k + 1] if k + 1 < len(ins) else None
            # tag 0: `mov qword ptr [out], 0` (2.0.101989) or `and qword ptr [out], 0` (2.0.101321)
            if nxt is None or nxt.mnemonic not in ("mov", "and") or nxt.op_str != f"qword ptr [{out}], 0":
                continue
            # The text is a whole 24-byte SmolStr, copied from a call's result: `call f` (Phoenix's
            # intl formatter; the function never calls SmolStr::new itself), then
            # `mov rax, [buf + 0x10]; mov [out + 0x18], rax; movups xmm0, [buf]` before the store.
            # core/loading_quotes.cpp writes the same 24 bytes, from SmolStr::new.
            before = ins[max(0, k - 6):k]
            ok_hi = any(j.mnemonic == "mov" and j.op_str == f"qword ptr [{out} + 0x18], rax" for j in before)
            ok_lo = k > 0 and ins[k - 1].mnemonic == "movups" and ins[k - 1].op_str.startswith("xmm0, xmmword ptr [")
            ok_call = any(j.mnemonic == "call" for j in before)
            if ok_hi and ok_lo and ok_call:
                stores += 1
    if stores < 2:
        raise PatchError(f"loading_tip_text: {stores} `out = {{0, SmolStr}}` stores, expected the shared ones")
    return tip


def sym_rest_encode_body(img):
    """encode_body(out, Option<&Value>, &RequestOpts): the function with both "invalid Content-Type" refs."""
    return _one((f for f, _ in funcs_referencing(img, "invalid Content-Type")), "encode_body")


# ---------------------------------------------------------------- user settings sidebar
# Cinder borrows the Developer Options page id (24, hidden from non-staff) for a "Cinder" row in
# Phoenix's User Settings sidebar. See docs/settings-injection-research.md.

SETTINGS_BORROWED_PAGE = 24
SETTINGS_SECTION_RS = ("external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/"
                       "discord-desktop-user-settings/src\\nav\\settings\\user\\host\\section.rs")
_settings_cache = {}


def _settings(img):
    """Sidebar function, category table, page-vec builder and icon table (cached per image)."""
    if img.path in _settings_cache:
        return _settings_cache[img.path]
    key = "USER_SETTINGS_USER_SECTION"
    # The sidebar: of the functions using the category table, the one that references the Nitro
    # offer badge (2.0.101321, 2.0.101652) or calls the page title function (all three; 2.0.101989
    # has no "sidebar.nitro.offer-badge").
    title = _settings_title_fn(img)
    tables = []
    for srva in img.strings(key):
        for sec_rva, q in _qwords(img):
            for i in np.nonzero(q[:-1] == np.uint64(img.base + srva))[0]:
                if int(q[i + 1]) == len(key) and i + 6 < len(q) and int(q[i + 3]) == 7 and int(q[i + 6]) < 32:
                    tables.append(sec_rva + int(i) * 8 - 8)
    used = []
    for t in tables:
        users = set()
        for r in img.refs(t):
            try:
                users.add(img.func_of(r)[0])
            except PatchError:
                pass
        sidebars = {u for u in users if title in _calls_in(img, *img.func_of(u))}
        if sidebars:
            used.append((t, sidebars))
    if len(used) != 1 or len(used[0][1]) != 1:
        raise PatchError(f"settings sidebar: expected 1 category table used by the sidebar, found {len(used)}")
    table, sidebar = used[0][0], next(iter(used[0][1]))
    ins = img.disasm(*img.func_of(sidebar))
    vec = icons = None
    import re
    for k, x in enumerate(ins):
        # the page list's (start, len) read from the category table, then the call that builds the
        # vec: `mov rax, [rsi + rcx + 0x30]; mov rcx, [rsi + rcx + 0x38]` (2.0.101989; the table in
        # r14 on 2.0.102033, so any base register)
        pair = re.match(r"^\w+, qword ptr \[(\w+) \+ (\w+) \+ 0x30\]$", x.op_str) if x.mnemonic == "mov" else None
        if vec is None and k + 1 < len(ins) and (
                (pair and ins[k + 1].op_str.endswith(f"[{pair[1]} + {pair[2]} + 0x38]"))
                or (x.mnemonic == "mov" and x.op_str.endswith("+ 0x30]") and "rcx" in x.op_str
                    and ins[k + 1].op_str.endswith("+ 0x38]"))):
            for y in ins[k:k + 20]:
                if y.mnemonic == "call" and y.op_str.startswith("0x"):
                    vec = int(y.op_str, 16)
                    break
        if icons is None and x.mnemonic == "lea" and k + 1 < len(ins) and ins[k + 1].mnemonic == "mov" \
                and ins[k + 1].op_str.endswith("word ptr [rcx + rax*2]"):
            icons = rip_target(x)
    if vec is None or icons is None:
        raise PatchError("settings sidebar: page-vec builder or icon table not found")
    calls = {int(x.op_str, 16) for x in ins if x.mnemonic == "call" and x.op_str.startswith("0x")}
    _settings_cache[img.path] = {"table": table, "sidebar": sidebar, "vec": vec, "icons": icons, "calls": calls}
    return _settings_cache[img.path]


def _settings_title_fn(img):
    return _one({f for f, _ in funcs_referencing(img, "DESKTOP_PHOENIX_DEV")}
                & {f for f, _ in funcs_referencing(img, "USER_SETTINGS_PROFILES")}, "settings page title")


def sym_settings_page_title(img):
    """title(out: *SmolStr, page: u8): 31-case jump table. Also checks that the Developer Options
    case is the page id Cinder borrows."""
    title = _settings_title_fn(img)
    if title not in _settings(img)["calls"]:
        raise PatchError("settings page title: not called by the sidebar")
    ins = img.disasm(*img.func_of(title))
    jt = None
    for k, x in enumerate(ins[:12]):
        if x.mnemonic == "lea" and k + 1 < len(ins) and ins[k + 1].mnemonic == "movsxd":
            jt = rip_target(x)
            break
    if jt is None:
        raise PatchError("settings page title: no jump table")
    dev = set(img.strings("Developer Options"))
    off = img.rva_to_off(jt)
    pages = []
    for page in range(31):
        case = (jt + struct.unpack_from("<i", img.data, off + 4 * page)[0]) & 0xFFFFFFFF
        for x in img.disasm(case, case + 0x60)[:16]:
            t = rip_target(x)
            if t is not None and any(t == d for d in dev):
                pages.append(page)
                break
            if x.mnemonic in ("jmp", "ret"):
                break
    if pages != [SETTINGS_BORROWED_PAGE]:
        # Found, but not usable: the anchor rules would only find the same function again.
        raise Refused(f"settings page title: Developer Options is page {pages}, Cinder borrows {SETTINGS_BORROWED_PAGE}")
    return title


def _page_offset_from_changed(img):
    """The same offset without host/section.rs, which canary 2.0.102307 no longer has. on_page_changed, one of the
    functions naming the settings panels, compares the page with the previous one and then keeps it there:
    `mov cl, [r + page]; cmp cl, [r + prev]; ...; mov [r + prev], cl`."""
    import re
    offs = set()
    for f, e in funcs_referencing(img, "account_paneldata_and_privacy_panel"):
        ins = img.disasm(f, min(e, f + 0x600))
        for k, x in enumerate(ins):
            m = re.fullmatch(r"cl, byte ptr \[(r\w+) \+ (0x[0-9a-f]+)\]", x.op_str)
            if x.mnemonic != "mov" or not m:
                continue
            near = [(y.mnemonic, y.op_str) for y in ins[k + 1:k + 8]]
            for mnemonic, ops in near[:3]:
                prev = re.fullmatch(rf"cl, (byte ptr \[{m[1]} \+ 0x[0-9a-f]+\])", ops)
                if mnemonic == "cmp" and prev and ("mov", f"{prev[1]}, cl") in near:
                    offs.add(int(m[2], 16))
    return _one(offs, "settings page offset (on_page_changed)")


def _dispatch_by_table(img, off):
    """The body dispatcher without host/section.rs: the one function with a jump table on the page byte that has a
    case for each of the 31 pages, where many pages share page 1's empty case (16 on 2.0.102170, 24 on canary
    2.0.102307). on_page_changed has such a table too, but there page 1 has a case of its own."""
    import re
    t, hits = bytes(img.text), set()
    for m in re.finditer(rb"\x0f\xb6[\x80-\xbf]\x24?" + re.escape(struct.pack("<I", off)), t, re.S):
        try:
            b, e = img.func_of(img.text_rva + m.start())
        except PatchError:
            continue
        ins = list(img.disasm(img.text_rva + m.start(), min(e, img.text_rva + m.start() + 0x20)))
        if len(ins) < 3 or ins[1].mnemonic != "lea" or ins[2].mnemonic != "movsxd" or (table := rip_target(ins[1])) is None:
            continue
        cases = [table + c for c in struct.unpack_from("<31i", img.data, img.rva_to_off(table))]
        if all(b <= c < e for c in cases) and cases.count(cases[1]) >= 8:
            hits.add(b)
    return _one(hits, "settings body dispatcher (by its jump table)")


def _section_page_offset(img):
    """Offset of the selected page in HostState, from the body dispatcher in host/section.rs."""
    funcs = set()
    for srva in img.strings(SETTINGS_SECTION_RS):
        want = np.uint64(img.base + srva)
        for sec_rva, q in _qwords(img):
            for i in np.nonzero(q == want)[0]:
                if i + 1 < len(q) and int(q[i + 1]) == len(SETTINGS_SECTION_RS):
                    for site in img.refs(sec_rva + int(i) * 8):
                        try:
                            funcs.add(img.func_of(site))
                        except PatchError:
                            pass
    if not funcs:
        return _page_offset_from_changed(img)
    offs = set()
    for b, e in funcs:
        ins = img.disasm(b, e)
        for k, x in enumerate(ins[:-2]):
            if x.mnemonic == "movzx" and "byte ptr [r" in x.op_str and "+ 0x" in x.op_str \
                    and ins[k + 1].mnemonic == "lea" and ins[k + 2].mnemonic == "movsxd":
                offs.add(int(x.op_str.split("+ ")[1].rstrip("]"), 16))
    return _one(offs, "settings page offset (section.rs dispatcher)")


def sym_settings_set_page(img):
    """set_page(state, page: dl): small fn doing `mov byte ptr [rcx + PAGE_OFF], dl` (88 91 disp32)."""
    pat = b"\x88\x91" + _section_page_offset(img).to_bytes(4, "little")
    t = bytes(img.text)
    hits, i = set(), -1
    while (i := t.find(pat, i + 1)) >= 0:
        try:
            b, e = img.func_of(img.text_rva + i)
        except PatchError:
            continue
        if e - b < 0x80:
            hits.add(b)
    return _one(hits, "settings set_page")


def _settings_prev_off(img):
    """The previous page in HostState, which on_page_changed compares the selected page against:
    `mov cl, byte ptr [r + page]; cmp cl, byte ptr [r + prev]` (rbx on 2.0.101321/2.0.101652, r14
    on 2.0.101989) in the functions that name the settings panels."""
    import re
    page = _section_page_offset(img)
    found = set()
    for f, e in funcs_referencing(img, "account_paneldata_and_privacy_panel"):
        ins = img.disasm(f, min(e, f + 0x600))
        for k, x in enumerate(ins):
            m = re.match(r"^cl, byte ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$", x.op_str)
            if x.mnemonic != "mov" or not m or int(m.group(2), 16) != page:
                continue
            for y in ins[k + 1:k + 4]:
                m2 = re.match(r"^cl, byte ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$", y.op_str)
                if y.mnemonic == "cmp" and m2 and m2.group(1) == m.group(1):
                    found.add(int(m2.group(2), 16))
    return _one(found, "settings previous page (on_page_changed)")


DERIVED_FIELDS.update({
    # Read by the runtime where set_page no longer stores the page itself (2.0.101989: it stores
    # a navigation id at +0x3e0 and the page at +0x3e8 through a conversion call).
    "settings_page_off": _section_page_offset,
    "settings_prev_off": _settings_prev_off,
})


def sym_settings_page_changed(img):
    """on_page_changed(state, cx): what set_page calls right after storing the page."""
    sp = sym_settings_set_page(img)
    ins = img.disasm(*img.func_of(sp))
    calls = [int(x.op_str, 16) for x in ins if x.mnemonic in ("call", "jmp") and x.op_str.startswith("0x")]
    keyed = {f for f, _ in funcs_referencing(img, "account_paneldata_and_privacy_panel")}
    return _one([c for c in calls if c in keyed], "settings on_page_changed")


def _small_callees(img, func, limit):
    out = []
    for x in img.disasm(*img.func_of(func)):
        if x.mnemonic == "call" and x.op_str.startswith("0x"):
            t = int(x.op_str, 16)
            try:
                b, e = img.func_of(t)
            except PatchError:
                continue
            if b == t and e - b < limit and t not in out:
                out.append(t)
    return out


def sym_settings_page_visible(img):
    """page_visible(page: u8, gates: u64) -> bool: the sidebar's visibility filter (a leaf with no
    unwind info). Compares the page with 0x19 (Phoenix Dev) and reads a gate byte with
    `shr rdx, 0x30` (0x38 on 2.0.101652), all within its first 0x90 bytes. The page is in ecx, or in the
    register `movzx <register>, cl` moved it to (r9d on Canary 2.0.102347)."""
    hits = set()
    for x in img.disasm(*img.func_of(_settings(img)["sidebar"])):
        if x.mnemonic != "call" or not x.op_str.startswith("0x"):
            continue
        t = int(x.op_str, 16)
        try:
            ops = [(y.mnemonic, y.op_str) for y in img.disasm(t, t + 0x90)]
        except Exception:
            continue
        page = {"ecx"} | {o.removesuffix(", cl") for m, o in ops if m == "movzx" and o.endswith(", cl")}
        if any(("cmp", f"{r}, 0x19") in ops for r in page) and ops[0][0] == "movabs" \
                and (("shr", "rdx, 0x30") in ops or ("shr", "rdx, 0x38") in ops):
            hits.add(t)
    return _one(hits, "settings page_visible")


SETTINGS_SUBNAV_LIST = "us-developer-options-subnav"


def sym_settings_page_subnav(img):
    """page_subnav(out: rcx, state: rdx, page: r8b, window: r9, cx: stack) -> out: the entries under a page in the
    sidebar, an Option. The one function that names Developer Options' own list, called by the sidebar. Cinder asks it
    for page 0, so it has to begin with `movzx eax, r8b; dec eax; cmp eax, <last page - 1>; ja <none>`, and <none> may
    only write the empty Option's -1 and return `out`."""
    if not img.strings(SETTINGS_SUBNAV_LIST):
        raise PatchError("settings sub-entries: this build has none")
    f = _one((b for b, _ in funcs_referencing(img, SETTINGS_SUBNAV_LIST)), "settings sub-entries")
    if f not in _calls_in(img, *img.func_of(_settings(img)["sidebar"])):
        raise PatchError("settings sub-entries: the sidebar does not ask for them there")
    ops = [(x.mnemonic, x.op_str) for x in img.disasm(f, f + 0x80)[:24]]
    ja = next((k for k, (m, _) in enumerate(ops) if m in ("call", "ret") or m.startswith("j")), 0)
    head = ops[:ja]
    try:
        page, dec = head.index(("movzx", "eax, r8b")), head.index(("dec", "eax"))
        last = int(head[-1][1].removeprefix("eax, "), 0) if head[-1][0] == "cmp" else 0
    except ValueError:
        page = dec = last = 0
    if ops[ja][0] != "ja" or not page < dec < ja - 1 or not SETTINGS_BORROWED_PAGE - 1 <= last < 32:
        raise PatchError("settings sub-entries: the page's bound check is not recognised")
    empty = {o.partition(", ")[0] for m, o in head if m == "mov" and o.endswith(", 0xffffffffffffffff")}
    out = {o.partition(", ")[0] for m, o in head if m == "mov" and o.endswith(", rcx")}
    none = int(ops[ja][1], 0)
    way = [(x.mnemonic, x.op_str) for x in img.disasm(none, none + 0x30)]
    way = way[:way.index(("ret", "")) + 1] if ("ret", "") in way else []
    store = re.match(r"qword ptr \[(\w+) \+ \w+\], (\w+)$", way[0][1]) if way and way[0][0] == "mov" else None
    if not store or store[1] not in out or store[2] not in empty or way[1] != ("mov", f"rax, {store[1]}") \
            or any(m not in ("add", "pop", "ret") or m == "add" and not o.startswith("rsp, ") for m, o in way[2:]):
        raise PatchError("settings sub-entries: page 0 is not known to have none")
    return f


def sym_settings_category_header(img):
    """header(out, &Category) -> out: the sidebar's category title. Tests the entry's flag
    (`cmp dword ptr [rdx], 1`), calls one intl wrapper on both paths and stores tag 3 or 2."""
    hits = []
    for t in _small_callees(img, _settings(img)["sidebar"], 0x80):
        ins = img.disasm(*img.func_of(t))
        ops = [(x.mnemonic, x.op_str) for x in ins]
        calls = {x.op_str for x in ins if x.mnemonic == "call"}
        if ("cmp", "dword ptr [rdx], 1") in ops and ("mov", "eax, 3") in ops and ("mov", "eax, 2") in ops \
                and len(calls) == 1:
            hits.append(t)
    return _one(hits, "settings category header")


def sym_settings_page_dispatch(img):
    """The settings body dispatcher (host/section.rs): `movzx eax, byte ptr [r + PAGE_OFF]` into a
    31-case jump table. The runtime redirects borrowed pages to the Empty case (page 1)."""
    off = _section_page_offset(img)
    hits = set()
    for srva in img.strings(SETTINGS_SECTION_RS):
        want = np.uint64(img.base + srva)
        for sec_rva, q in _qwords(img):
            for i in np.nonzero(q == want)[0]:
                if i + 1 < len(q) and int(q[i + 1]) == len(SETTINGS_SECTION_RS):
                    for site in img.refs(sec_rva + int(i) * 8):
                        try:
                            b, e = img.func_of(site)
                        except PatchError:
                            continue
                        ins = img.disasm(b, e)
                        for k, x in enumerate(ins[:-2]):
                            if x.mnemonic == "movzx" and x.op_str.endswith(f"+ {off:#x}]") \
                                    and ins[k + 1].mnemonic == "lea" and ins[k + 2].mnemonic == "movsxd":
                                hits.add(b)
    if not hits and not img.is_elf:
        return _dispatch_by_table(img, off)
    return _one(hits, "settings body dispatcher")


# ---------------------------------------------------------------- REST requests of our own
# Cinder sends REST requests through Phoenix's own client (rest_request), polled on a Cinder
# thread that has entered Phoenix's tokio runtime. See docs/rest-client-research.md.

def _tokio(img):
    """tokio's set_current ("reached max `enter` depth"), try_set_current (its only caller under
    0x60 bytes, whose first call is the CONTEXT TLS getter) and Handle::enter (the caller of
    try_set_current under 0x40 bytes)."""
    sc = _one((f for f, _ in funcs_referencing(img, "reached max `enter` depth")), "tokio set_current")
    # try_set_current is the one small caller (0x52 bytes on 2.0.101321, 0x8b on 2.0.101652); the
    # others inline set_current into bigger bodies (0xe5 and up on both).
    sizes = sorted((e - b, b) for b, e in (img.func_of(c) for c in _callers(img, sc)))
    if not sizes or sizes[0][0] >= 0xa0 or (len(sizes) > 1 and sizes[1][0] < 0xc0):
        raise PatchError(f"tokio try_set_current: no clear small caller {[hex(n) for n, _ in sizes[:3]]}")
    tsc = sizes[0][1]
    # The CONTEXT TLS getter: try_set_current's first call other than set_current (2.0.101652
    # inlines the getter there, so this may be some other function; try_current checks for that).
    getter = next((int(x.op_str, 16) for x in img.disasm(*img.func_of(tsc))
                   if x.mnemonic == "call" and x.op_str.startswith("0x") and int(x.op_str, 16) != sc), None)
    enter = []
    for c in _callers(img, tsc):
        b, e = img.func_of(c)
        if e - b < 0x40:
            enter.append(b)
    return {"getter": getter, "try_set_current": tsc, "enter": _one(enter, "tokio Handle::enter")}


def sym_tokio_try_current(img):
    """Handle::try_current(out): reads tokio's CONTEXT (through the getter on 2.0.101321, inline
    from the TLS block `gs:[0x58]` on 2.0.101652) and writes Err as tag 2 with its kind byte 1
    (`mov qword ptr [rsi], 2` ... `mov byte ptr [rsi + 8], 1`)."""
    import re
    getter = _tokio(img)["getter"]
    cands = set()
    for c in (_call_sites(img, getter) if getter else []):
        try:
            cands.add(img.func_of(c))
        except PatchError:
            pass
    tls = re.compile(rb"\x65[\x48\x4c]\x8b[\x04\x0c\x14\x1c\x24\x2c\x34\x3c]\x25\x58\x00\x00\x00")
    for m in tls.finditer(bytes(img.text)):
        try:
            b, e = img.func_of(img.text_rva + m.start())
        except PatchError:
            continue
        if e - b < 0x180:
            cands.add((b, e))
    hits = set()
    for b, e in cands:
        ops = [(x.mnemonic, x.op_str) for x in img.disasm(b, e)]
        if ("mov", "qword ptr [rsi], 2") in ops and ("mov", "byte ptr [rsi + 8], 1") in ops \
                and any(m == "cmp" and o.endswith(", 2") for m, o in ops):
            hits.add(b)
    return _one(hits, "tokio Handle::try_current")


def sym_rust_dealloc(img):
    """__rust_dealloc(ptr, size, align): the callee of the Box<dyn> drop idiom
    `mov rdx, [r+8]; test rdx, rdx; je; mov r8, [r+0x10]; call X` in rest_request's callers."""
    from collections import Counter
    seen = Counter()
    for f in _callers(img, sym_rest_request(img)):
        ins = img.disasm(*img.func_of(f))
        for k in range(len(ins) - 4):
            a = ins[k:k + 5]
            if a[0].mnemonic == "mov" and a[0].op_str.startswith("rdx, qword ptr [r") and a[0].op_str.endswith("+ 8]") \
                    and a[1].op_str == "rdx, rdx" and a[2].mnemonic == "je" \
                    and a[3].op_str.startswith("r8, qword ptr [r") and a[3].op_str.endswith("+ 0x10]") \
                    and a[4].mnemonic == "call" and a[4].op_str.startswith("0x"):
                seen[int(a[4].op_str, 16)] += 1
    if not seen:
        raise PatchError("__rust_dealloc: drop idiom not found")
    (top, n), *rest = seen.most_common(2) + [(None, 0)]
    if n < 3 or (rest and rest[0][1] * 2 >= n):
        raise PatchError(f"__rust_dealloc: no clear winner {seen.most_common(3)}")
    return top


SYMBOLS = [
    ("gateway_peek", sym_gateway_peek, "discord.exe"),
    ("gateway_parse_a", lambda img: _gateway_parsers(img)[0], "discord.exe"),
    ("gateway_parse_b", lambda img: _gateway_parsers(img)[1], "discord.exe"),
    ("text_paint", sym_text_paint, "discord.exe"),
    ("wrapped_line_paint", sym_wrapped_line_paint, "discord.exe"),
    ("shaped_line_paint", sym_shaped_line_paint, "discord.exe"),
    ("shaped_line_paint_runs", sym_shaped_line_paint_runs, "discord.exe"),
    ("rich_text_glyph_runs", sym_rich_text_glyph_runs, "discord.exe"),
    ("gateway_decode", sym_gateway_decode, "discord.exe"),
    ("gateway_on_message", sym_gateway_on_message, "discord.exe"),
    ("gateway_decode_text", sym_gateway_decode_text, "discord.exe"),
    ("gateway_poll", sym_gateway_poll, "discord.exe"),
    ("gateway_ws_next", sym_gateway_ws_next, "discord.exe"),
    ("message_menu_item", sym_message_menu_item, "discord.exe"),
    ("message_menu_entry_item", sym_message_menu_entry_item, "discord.exe"),
    ("message_menu_next", sym_message_menu_next, "discord.exe"),
    ("message_menu_collect", sym_message_menu_collect, "discord.exe"),
    ("message_menu_collect_direct", sym_message_menu_collect_direct, "discord.exe"),
    ("ui_switch_inner_label", sym_ui_switch_inner_label, "discord.exe"),
    ("ui_switch_inner_description", sym_ui_switch_inner_description, "discord.exe"),
    ("icon_names", sym_icon_names, "discord.exe"),
    ("ws_buffer_frame_a", lambda img: _ws_buffer_frames(img)[0], "discord.exe"),
    ("ws_buffer_frame_b", lambda img: _ws_buffer_frames(img)[1], "discord.exe"),
    ("bytes_static_clone", sym_bytes_static_clone, "discord.exe"),
    ("rest_request", sym_rest_request, "discord.exe"),
    ("loading_tip_text", sym_loading_tip_text, "discord.exe"),
    ("rest_encode_body", sym_rest_encode_body, "discord.exe"),
    ("rest_future_poll", lambda img: _rest_future(img)["poll"], "discord.exe"),
    ("rest_future_drop", sym_rest_future_drop, "discord.exe"),
    ("settings_sidebar", lambda img: _settings(img)["sidebar"], "discord.exe"),
    ("settings_page_vec", lambda img: _settings(img)["vec"], "discord.exe"),
    ("settings_page_icons", lambda img: _settings(img)["icons"], "discord.exe"),
    ("settings_page_title", sym_settings_page_title, "discord.exe"),
    ("settings_set_page", sym_settings_set_page, "discord.exe"),
    ("settings_page_changed", sym_settings_page_changed, "discord.exe"),
    ("settings_page_visible", sym_settings_page_visible, "discord.exe"),
    ("settings_category_header", sym_settings_category_header, "discord.exe"),
    ("settings_page_dispatch", sym_settings_page_dispatch, "discord.exe"),
    ("settings_page_dispatch_closure", sym_settings_page_dispatch, "discord.exe"),   # the check knows which of the two it is
    ("settings_page_has_view", lambda img: sym_settings_page_has_view(img), "discord.exe"),   # defined further down
    ("settings_page_subnav", sym_settings_page_subnav, "discord.exe"),
    ("tokio_try_current", sym_tokio_try_current, "discord.exe"),
    ("tokio_enter", lambda img: _tokio(img)["enter"], "discord.exe"),
    ("rust_dealloc", sym_rust_dealloc, "discord.exe"),
    ("global_banner_new", lambda img: sym_global_banner_new(img), "discord.exe"),
]



def func_refs(img, func):
    """What a function references in .rdata that stays put between builds: the source file of each
    panic Location in Discord's own code ("L:path", without line and column) and the start of each string literal
    ("S:" + up to 24 characters, 8 at least). Empty for a function without unwind info."""
    import re
    cache = img.__dict__.setdefault("_refs_cache", {})
    if func in cache:
        return cache[func]
    out = set()
    try:
        b, e = img.func_of(func)
    except PatchError:
        cache[func] = out
        return out
    rd = img.secs[".rdata"]
    lo, hi = rd.VirtualAddress, rd.VirtualAddress + rd.Misc_VirtualSize
    for x in img.disasm(b, e):
        t = rip_target(x)
        if t is None or not lo <= t < hi:
            continue
        off = img.rva_to_off(t)
        raw = bytes(img.data[off:off + 24])
        m = re.match(rb"[\x20-\x7e]{8,24}", raw)
        if m:
            out.add("S:" + m.group(0).decode())
            continue
        if len(raw) < 24:
            continue
        p, n = int.from_bytes(raw[0:8], "little") - img.base, int.from_bytes(raw[8:16], "little")
        if 4 < n < 300 and lo <= p < hi:
            path = bytes(img.data[img.rva_to_off(p):img.rva_to_off(p) + n])
            # Discord's own source files only: the standard library's and third-party crates'
            # are shared by thousands of functions.
            if path.endswith(b".rs") and all(32 <= c < 127 for c in path) and b"desktop" in path \
                    and not path.startswith(b"/rustc/") and b"crates.io" not in path:
                out.add("L:" + canon_src_path(win_src_path(path.decode()) if img.is_elf else path.decode()))
    cache[func] = out
    return out


def find_pattern(img, pattern, limit=None, leaf=False):
    """RVAs of function starts (.pdata) whose bytes match `pattern` ("55 48 ?? ..", ?? = any byte).
    leaf: any position in .text (leaf functions have no .pdata entry)."""
    pat = [None if t == "??" else int(t, 16) for t in pattern.split()]
    best, run, start = (0, 0), 0, 0   # longest run of fixed bytes: (length, offset)
    for i, b in enumerate(pat + [None]):
        if b is None:
            if run > best[0]:
                best = (run, start)
            run = 0
        else:
            if run == 0:
                start = i
            run += 1
    if best[0] < 4:
        raise PatchError("pattern has no fixed run of 4 bytes")
    if getattr(img, "_text_bytes", None) is None:
        img._text_bytes = img.text.tobytes()
    if img._funcs is None:
        img._build_funcs()
    starts = img._funcs[0]
    text, anchor = img._text_bytes, bytes(pat[best[1]:best[1] + best[0]])
    out, i = [], -1
    while (i := text.find(anchor, i + 1)) >= 0:
        s0 = i - best[1]
        if s0 < 0 or s0 + len(pat) > len(text):
            continue
        if any(b is not None and text[s0 + k] != b for k, b in enumerate(pat)):
            continue
        rva = s0 + img.text_rva
        j = int(np.searchsorted(starts, rva))
        if leaf or (j < len(starts) and starts[j] == rva):
            out.append(rva)
            if limit and len(out) >= limit:
                break
    return out


def _norm_code(img, rva):
    """A function's instructions with position-dependent parts made comparable: rel32 targets
    inside the function become offsets, RIP-relative data becomes its content (past a leading
    pointer), and other targets stay absolute (compared by _same_target)."""
    cache = img.__dict__.setdefault("_norm_cache", {})
    if rva in cache:
        return cache[rva]
    from capstone.x86 import X86_OP_MEM, X86_REG_RIP
    cs = Cs(CS_ARCH_X86, CS_MODE_64)
    cs.detail = True
    try:
        b, e = img.func_of(rva)
    except PatchError:   # leaf function (no .pdata): its body runs to the first ret
        b = rva
        o = img.rva_to_off(rva)
        e = next((i.address + i.size for i in cs.disasm(bytes(img.data[o:o + 256]), rva) if i.mnemonic == "ret"), None)
        if e is None:
            raise
    off = img.rva_to_off(b)
    out = []
    for ins in cs.disasm(bytes(img.data[off:off + e - b]), b):
        raw = bytearray(ins.bytes)
        tgt = None
        if ins.size >= 5 and raw[0] in (0xE8, 0xE9) or (raw[0] == 0x0F and 0x80 <= raw[1] <= 0x8F):
            tgt = int.from_bytes(raw[-4:], "little", signed=True) + ins.address + ins.size
            raw[-4:] = b"\0\0\0\0"
        for op in ins.operands:
            if op.type == X86_OP_MEM and op.mem.base == X86_REG_RIP and ins.disp_size:
                tgt = op.mem.disp + ins.address + ins.size
                raw[ins.disp_offset:ins.disp_offset + ins.disp_size] = bytes(ins.disp_size)
                # Copies of one generic function can each point at their own copy of the
                # same constant (e.g. a track_caller Location): compare what is there.
                try:
                    o = img.rva_to_off(tgt)
                    if o >= img.text_off + len(img.text) or o < img.text_off:
                        tgt = ("data", bytes(img.data[o + 8:o + 24]))
                except PatchError:
                    pass
        if isinstance(tgt, int) and b <= tgt < e:
            tgt = ("local", tgt - b)   # a jump inside the function itself
        out.append((bytes(raw), tgt))
    cache[rva] = (e - b, out)
    return cache[rva]


def _same_pair(img, x, y, depth):
    if x == y:
        return True
    try:
        nx, ny = _norm_code(img, x), _norm_code(img, y)
    except PatchError:
        return False
    if nx[0] != ny[0] or len(nx[1]) != len(ny[1]):
        return False
    for (rx, tx), (ry, ty) in zip(nx[1], ny[1]):
        if rx != ry:
            return False
        if tx == ty:
            continue
        # Different absolute targets: equal if they are themselves the same code.
        if depth > 0 and isinstance(tx, int) and isinstance(ty, int) and _same_pair(img, tx, ty, depth - 1):
            continue
        return False
    return True


def same_code(img, rvas, depth=3):
    """True if the functions at rvas are the same code: the compiler emits identical copies of
    some generic functions, which then differ only in where they sit and in which (identical)
    copies of other functions and constants they refer to."""
    return all(_same_pair(img, rvas[0], r, depth) for r in rvas[1:])


def call_target(img, rva):
    """Target of the rel32 call/jmp at rva, or None."""
    off = img.rva_to_off(rva)
    if img.is_elf and img.data[off] == 0xFF:
        return img.got_target(rva)
    if img.data[off] not in (0xE8, 0xE9):
        return None
    return rva + 5 + int.from_bytes(bytes(img.data[off + 1:off + 5]), "little", signed=True)


def rip_target_at(img, rva):
    """Address a RIP-relative instruction at rva refers to, or None."""
    from capstone.x86 import X86_OP_MEM, X86_REG_RIP
    cs = Cs(CS_ARCH_X86, CS_MODE_64)
    cs.detail = True
    off = img.rva_to_off(rva)
    for ins in cs.disasm(bytes(img.data[off:off + 16]), rva, 1):
        for op in ins.operands:
            if op.type == X86_OP_MEM and op.mem.base == X86_REG_RIP:
                return ins.address + ins.size + op.mem.disp
    return None


def rip_data(img, rva, n=16):
    """n bytes at (RIP target of the instruction at rva) + 8, hex; None if not RIP-relative."""
    t = rip_target_at(img, rva)
    if t is None:
        return None
    try:
        off = img.rva_to_off(t + 8)
    except PatchError:
        return None
    return bytes(img.data[off:off + n]).hex()


def _load_patterns():
    try:
        import native_patterns as m
    except ImportError:
        return {}, set(), None
    return m.PATTERNS, set(getattr(m, "FAST", ())), getattr(m, "GENERATED_FOR", None)


PATTERNS, FAST_PATTERNS, PATTERNS_EXE_SHA = _load_patterns()


def image_sha256(img):
    if "_sha256" not in img.__dict__:
        import hashlib
        img._sha256 = hashlib.sha256(img.data).hexdigest()
    return img._sha256


def pattern_copies(img, name):
    """Every address the pattern of `name` (native_patterns.py) resolves to; identical copies
    count as one function. An entry is a pattern, or {"pattern": ..., "calls": {offset: other
    symbol}, "data": {offset: hex}, "refs": [...]} when the pattern alone also fits other functions: the call at
    that offset must land on the other symbol, and the RIP-relative operand of the instruction at
    that offset must point at data holding those bytes (from +8, past a relocated pointer: e.g. a
    Location's len/line/col). "near": {"symbol", "delta"} pins it at that distance from another
    symbol (sibling methods whose copies cannot be told apart otherwise); the pattern must still
    match there."""
    cache = img.__dict__.setdefault("_native_cache", {})
    if name in cache:
        if isinstance(cache[name], PatchError):
            raise cache[name]
        return cache[name]
    try:
        spec = PATTERNS[name]
        if isinstance(spec, str):
            spec = {"pattern": spec}
        hits = find_pattern(img, spec["pattern"], limit=4096, leaf=spec.get("leaf", False))
        for off, other in spec.get("calls", {}).items():
            want = set(pattern_copies(img, other))
            hits = [h for h in hits if call_target(img, h + int(off)) in want]
        for off, data in spec.get("data", {}).items():
            hits = [h for h in hits if rip_data(img, h + int(off)) == data]
        if "near" in spec:
            anchors = set(pattern_copies(img, spec["near"]["symbol"]))
            hits = [h for h in hits if h - spec["near"]["delta"] in anchors]
        if spec.get("refs"):
            # A prologue can fit an unrelated function on a new build: the hit must still
            # reference one of the source files or strings the function referenced when the
            # pattern was made.
            # gpui's own source files name thousands of functions: when the function referenced
            # anything of Discord's, a hit must share that (on 2.0.101989 a message row pattern
            # also fits an unrelated function that shares only gpui's app.rs).
            want = set(spec["refs"])
            want = {r for r in want if "/vendor/gpui-pre/src" not in r} or want
            hits = [h for h in hits if func_refs(img, h) & want]
        if not hits or (len(hits) > 1 and (spec.get("leaf") or not same_code(img, hits))):
            raise PatchError(f"pattern matched {len(hits)} functions")
    except PatchError as e:
        cache[name] = e
        raise
    cache[name] = hits
    return hits


def sym_ui_gpui_wndproc(img):
    """GPUI's window procedure: the one function pointer the window-class registration (it
    reports "Unable to get module handle") loads with a RIP-relative lea, as lpfnWndProc."""
    found = set()
    for s in img.strings("Unable to get module handle"):
        for r in img.refs(s):
            f, e = img.func_of(r)
            for x in img.disasm(f, e):
                if x.mnemonic == "lea" and "rip" in x.op_str:
                    t = rip_target_at(img, x.address)
                    try:
                        if t is not None and img.func_of(t)[0] == t:
                            found.add(t)
                    except PatchError:
                        pass
    if len(found) != 1:
        raise PatchError(f"ui_gpui_wndproc: expected 1 function pointer in the window class registration, found {len(found)}")
    return found.pop()


def _field_setters(img, field, size, must=(), span=0xc0):
    """Builder setters `fn(out, self, value) -> out` that store into self + field and move the
    `size`-byte builder to out: `lea rcx, [reg + field]` within 0x80 bytes of the start, then a
    move of `size` bytes (rep movsb or memcpy), and every byte string in `must` (each a tuple of
    alternatives) within `span`."""
    import re
    d = _text_bytes(img)
    lea = re.compile(b"[\\x48\\x49]\\x8d[\\x88-\\x8b\\x8d-\\x8f]" + re.escape(field.to_bytes(4, "little")))
    out = set()
    for m in lea.finditer(d):
        rva = img.text_rva + m.start()
        try:
            f = img.func_of(rva)[0]
        except PatchError:
            continue
        if rva - f > 0x80 or not _moves_size(img, f, size, span):
            continue
        body = d[f - img.text_rva:f - img.text_rva + span]
        if all(any(a in body for a in alts) for alts in must):
            out.add(f)
    return sorted(out)


def _takes_value_ptr(img, f, field):
    """A setter taking its value by pointer (r8) rather than as a &str (pointer and length in r8,
    r9, converted first): no r9 before the field is addressed."""
    for x in img.disasm(f, f + 0x60):
        if hex(field) in x.op_str:
            return True
        if "r9" in x.op_str:
            return False
    return True


def _select_setters(img):
    """Select's label / value / options setters. Each shape has a copy for more than one builder
    on some builds; Select's are the ones that sit together: label, then value, then options,
    within 0x1000 bytes (on 2.0.101321 and 2.0.101652 alike)."""
    if "_select_setters" in img.__dict__:
        return img._select_setters
    size = 0x470
    labels = [f for f in _field_setters(img, 0x2f8, size) if _takes_value_ptr(img, f, 0x2f8)]
    values = _field_setters(img, 0x298, size, must=((b"\x3c\xff",),))
    options = _field_setters(img, 0x1f8, size, must=((b"\x38\x01\x00\x00",),))
    found = []
    for lab in labels:
        v = [x for x in values if lab < x < lab + 0x1000]
        o = [x for x in options if lab < x < lab + 0x1000]
        if v and o and min(v) < min(o):
            found.append({"label": lab, "value": min(v), "options": min(o)})
    if len(found) != 1:
        raise PatchError(f"select setters: expected 1 label/value/options group, found {len(found)} "
                         f"({len(labels)} label, {len(values)} value, {len(options)} options setters)")
    img._select_setters = found[0]
    return found[0]


# TextInput sizes whose layout is proven (runtime/ui/native_page.cpp accepts these as the field
# ui_text_input_size): 0x310 up to 2.0.102154; 0x328 on canary 2.0.102155, grown at the end (+0x2c8
# on), with the entity at +0x298 and the placeholder at +0x1d8 where they were.
TEXT_INPUT_SIZES = (0x310, 0x328)
TEXT_INPUT_ENTITY, TEXT_INPUT_PLACEHOLDER = 0x298, 0x1d8


def _win_text_input(img):
    """Leyline's TextInput on Windows: {"into_any", "size"}. The size is the one AnyElement::new::<
    TextInput> moves; it must be one of TEXT_INPUT_SIZES, and TextInput::new (ui_text_input_new)
    must still set up the entity and the placeholder where the runtime and the finders expect
    them: `add rcx, 0x298` (the entity handle, cloned first) and `mov byte [self + 0x1d8], 0xff`
    (placeholder None) in its straight-line body."""
    if "_win_text_input" not in img.__dict__:
        try:
            img._win_text_input = _win_text_input_find(img)
        except PatchError as e:
            img._win_text_input = e
    if isinstance(img._win_text_input, PatchError):
        raise img._win_text_input
    return img._win_text_input


def _win_text_input_find(img):
    import re
    into_any, size = _win_type_into_any(img, "leyline::hosted::text_input::TextInput", "ui_text_input")
    if size not in TEXT_INPUT_SIZES:
        raise PatchError(f"ui_text_input: TextInput is {size:#x} bytes, proven are {[hex(n) for n in TEXT_INPUT_SIZES]}")
    new = pattern_copies(img, "ui_text_input_new")[0]
    ins = img.disasm(new, img.func_of(new)[1])
    self_reg = next((x.op_str.split(", ")[0] for x in ins[:4] if x.mnemonic == "mov" and x.op_str.endswith(", rcx")), None)
    entity = any(x.mnemonic == "add" and x.op_str == f"rcx, {TEXT_INPUT_ENTITY:#x}" for x in ins[:6])
    none = self_reg and any(x.mnemonic == "mov" and re.match(
        rf"^byte ptr \[{self_reg} \+ {TEXT_INPUT_PLACEHOLDER:#x}\], 0xff$", x.op_str) for x in ins)
    if not (entity and none):
        raise PatchError(f"ui_text_input: TextInput::new {new:#x} does not set the entity at +{TEXT_INPUT_ENTITY:#x} "
                         f"and the placeholder at +{TEXT_INPUT_PLACEHOLDER:#x}")
    return {"into_any": into_any, "size": size}


def sym_ui_text_input_placeholder(img):
    """fn(out, self: *mut TextInput, placeholder: *const SharedString) -> out: stores at +0x1d8 and
    moves the TextInput (_win_text_input's size: 0x310, 0x328 on canary 2.0.102155)."""
    size = _win_text_input(img)["size"]
    found = [f for f in _field_setters(img, TEXT_INPUT_PLACEHOLDER, size) if _takes_value_ptr(img, f, TEXT_INPUT_PLACEHOLDER)]
    if len(found) != 1:
        raise PatchError(f"ui_text_input_placeholder: expected 1 setter, found {len(found)}")
    return found[0]


def _win_switch(img):
    """Switch::new(out: *mut Switch, id: *const u8, id_len: usize, checked: bool) -> out, with the
    layout it writes: {"fn", "checked", "inner", "size", "slot"}. Switch::new has a copy per id type,
    all at the same line of leyline's hosted.rs; this is the &'static str one: the id is stored as a
    static SharedString (tag 0x18) straight from rdx and r8, `checked` (r9b) lands at +C, +C+3 is
    set to 2, the on_change slot (C - 0x10) is cleared and the inner part is moved in (`mov r8d,
    inner` before the move). 2.0.101321/2.0.101652: C 0x250, inner 0x1e8, a 0x258-byte Switch;
    2.0.101989: C 0x258, inner 0x1f0, 0x260 bytes."""
    import re
    if "_win_switch" in img.__dict__:
        if isinstance(img._win_switch, PatchError):
            raise img._win_switch
        return img._win_switch
    d = _text_bytes(img)
    found = {}
    for m in re.finditer(b"\xc6[\x80-\x87](..)\x00\x00\x02", d, re.S):
        two = int.from_bytes(m.group(1), "little")
        if not 0x200 <= two < 0x400:
            continue
        rva = img.text_rva + m.start()
        try:
            f, e = img.func_of(rva)
        except PatchError:
            continue
        if rva - f > 0x180 or e - f > 0x200 or f in found:
            continue
        head = list(img.disasm(f, f + 0x60))
        ops = [(x.mnemonic, x.op_str) for x in head]
        tag = any(m_ == "mov" and re.match(r"^byte ptr \[rbp \+ 0x[0-9a-f]+\], 0x18$", o) for m_, o in ops)
        idp = any(m_ == "mov" and re.match(r"^qword ptr \[rbp \+ 0x[0-9a-f]+\], rdx$", o) for m_, o in ops)
        idl = any(m_ == "mov" and re.match(r"^qword ptr \[rbp \+ 0x[0-9a-f]+\], r8$", o) for m_, o in ops)
        chk = any(m_ == "mov" and o.endswith(", r9b") for m_, o in ops)
        if not (tag and idp and idl and chk):
            continue
        body = img.disasm(f, e)
        checked, slot = two - 3, two - 3 - 0x10
        stores = any(x.mnemonic == "mov" and re.match(rf"^byte ptr \[r\w+ \+ {checked:#x}\], \w+$", x.op_str) for x in body)
        clears = any(x.mnemonic == "mov" and re.match(rf"^qword ptr \[r\w+ \+ {slot:#x}\], (0|r\w+)$", x.op_str) for x in body)
        inner = [int(x.op_str.split(", ")[1], 16) for x in body
                 if x.mnemonic == "mov" and re.match(r"^r8d, 0x1[0-9a-f]{2}$", x.op_str)]
        if stores and clears and inner and inner[-1] <= slot:
            found[f] = {"fn": f, "checked": checked, "inner": inner[-1], "size": (checked + 4 + 7) & ~7, "slot": slot}
    try:
        # Copies: the most called. They are usually the same code; 2.0.102033 (canary) also has a copy
        # that gets its default style from a helper (86 calls, against 6 for the inline-style copy
        # 2.0.101989 has alone). Different code is taken only when every copy writes the same layout
        # and builds the inner part with the same function (their second call).
        def inner_builder(f):
            c = _calls_in(img, f, img.func_of(f)[1])
            return c[1] if len(c) > 1 else None
        inners = {inner_builder(f) for f in found}
        if len(found) > 1 and len({(v["checked"], v["inner"]) for v in found.values()}) == 1 and (
                same_code(img, sorted(found)) or (len(inners) == 1 and None not in inners)):
            f = max(found, key=lambda f: len(_call_sites(img, f)))
        elif len(found) != 1:
            raise PatchError(f"ui_switch_new: expected 1 Switch::new(&str, bool), found {len(found)}")
        else:
            f = next(iter(found))
    except PatchError as e:
        img._win_switch = e
        raise
    img._win_switch = found[f]
    return found[f]


def sym_ui_switch_new(img):
    """See _win_switch; the 2.0.101321 finder (a 0x258-byte Switch) where that finds none."""
    try:
        return _win_switch(img)["fn"]
    except PatchError as e:
        try:
            return _switch_new_0x258(img)
        except PatchError as e2:
            raise PatchError(f"{e}; {e2}")


def _switch_new_0x258(img):
    """fn(out: *mut Switch, id: *const u8, id_len: usize, checked: bool) -> out. Switch::new has a
    copy per id type, all at the same line of leyline's hosted.rs; this is the &'static str one:
    the id is stored as a static SharedString (tag 0x18) straight from rdx and r8, `checked` (r9b)
    lands at +0x250, +0x253 is set to 2, and the 0x1e8-byte inner part is moved in."""
    import re
    d = _text_bytes(img)
    found = set()
    for m in re.finditer(b"\xc6[\x80-\x87]\x53\x02\x00\x00\x02", d):
        rva = img.text_rva + m.start()
        try:
            f, e = img.func_of(rva)
        except PatchError:
            continue
        if rva - f > 0xc0 or e - f > 0x180 or not _moves_size(img, f, 0x1e8, e - f):
            continue
        head = list(img.disasm(f, f + 0x60))
        ops = [(x.mnemonic, x.op_str) for x in head]
        tag = any(m_ == "mov" and re.match(r"^byte ptr \[rbp \+ 0x[0-9a-f]+\], 0x18$", o) for m_, o in ops)
        idp = any(m_ == "mov" and re.match(r"^qword ptr \[rbp \+ 0x[0-9a-f]+\], rdx$", o) for m_, o in ops)
        idl = any(m_ == "mov" and re.match(r"^qword ptr \[rbp \+ 0x[0-9a-f]+\], r8$", o) for m_, o in ops)
        chk = any(m_ == "mov" and o.endswith(", r9b") for m_, o in ops)
        if tag and idp and idl and chk:
            found.add(f)
    if len(found) > 1 and same_code(img, sorted(found)):
        return max(found, key=lambda f: len(_call_sites(img, f)))
    if len(found) != 1:
        raise PatchError(f"ui_switch_new: expected 1 Switch::new(&str, bool), found {len(found)}")
    return found.pop()


def _win_type_into_any(img, type_name, what):
    """(into_any, size): AnyElement::new::<T>, the short function that names T (its type_name) and
    moves the T in (`mov r8d, size` before the move). Canary 2.0.102307 also has the half of it that
    only fills in the element where it is told to: that one calls nothing but the move, and into_any
    hands the filled element on."""
    import re
    found = set()
    for f, e in funcs_referencing(img, type_name):
        if e - f > 0xa0:
            continue
        sizes = [int(x.op_str.split(", ")[1], 16) for x in img.disasm(f, e)
                 if x.mnemonic == "mov" and re.match(r"^r8d, 0x[0-9a-f]+$", x.op_str)]
        if sizes:
            found.add((f, sizes[0]))
    if len(found) > 1 and len({size for _, size in found}) == 1:
        found = {(f, size) for f, size in found if len(_calls_in(img, *img.func_of(f))) > 1}
    if len(found) != 1:
        raise PatchError(f"{what}: expected 1 short into_any naming {type_name}, found {len(found)}")
    return found.pop()


def _win_rc_slot(img, size, what):
    """Offset of the Rc<dyn Fn> callback slot Phoenix's setters fill most often on a value of `size`
    bytes: `mov [r + X], r; ... lea r, [rip + vtable]; ... mov [r + X + 8], r` shortly before the
    value (`size` bytes) is moved on. 2.0.101652: Button 0x2c0 (1898 setters, the next 18), Select
    0x398 (163 vs 15); 2.0.101989: 0x2e8 and 0x3a0."""
    import re, collections
    if "_rc_slots" not in img.__dict__:
        img._rc_slots = {}
    if size in img._rc_slots:
        return img._rc_slots[size]
    d = _text_bytes(img)
    c = collections.Counter()
    le = size.to_bytes(4, "little")
    pat = (rb"[\x48\x49\x4c\x4d]\x89[\x80-\xbf](....)(?:.{0,24}?)\x48\x8d[\x05\x0d\x15\x1d\x35\x3d]...."
           rb"(?:.{0,16}?)[\x48\x4c]\x89[\x80-\xbf](....)")
    for m in re.finditer(pat, d, re.S):
        a, b = (int.from_bytes(m.group(k), "little") for k in (1, 2))
        if b == a + 8 and a < size and le in d[m.end():m.end() + 0x30]:
            c[a] += 1
    if not c:
        raise PatchError(f"{what}: no Rc setter on a {size:#x}-byte value")
    (slot, n), *rest = c.most_common(2)
    if n < 20 or (rest and rest[0][1] * 4 > n):
        raise PatchError(f"{what}: slot {slot:#x} ({n} setters) is not clear" + (f" ({rest[0][0]:#x}: {rest[0][1]})" if rest else ""))
    img._rc_slots[size] = slot
    return slot


def _win_button(img):
    """Mana's Button on Windows: {"new", "into_any", "size", "slot", "icon", "scale", "variant"}.
    Button::new(out, id, id_len, label: r9) is a leaf that starts by moving the label (`mov rax,
    rcx; mov rcx, [r9 + 0x10]; mov [rax + L + 0x10], rcx; movups xmm0, [r9]; movups [rax + L],
    xmm0`); of its copies the most called. Its style fields are the ones it writes first after the
    icon (`mov word [rax + icon], 0xffff`): scale = the first byte set to 2 (cl), variant = the
    second byte set to 0 (r8b). 2.0.101652: icon 0x312, scale 0x325, variant 0x32c in a 0x330-byte
    Button; 2.0.101989: 0x33a, 0x350, 0x357 in 0x360 bytes."""
    if "_win_button" not in img.__dict__:
        try:
            img._win_button = _win_button_find(img)
        except PatchError as e:
            img._win_button = e
    if isinstance(img._win_button, PatchError):
        raise img._win_button
    return img._win_button


def _last_filled(img, f):
    """The highest offset a constructor writes from rax, where it keeps its out, up to its ret."""
    import re
    last = -1
    for x in img.disasm(f, f + 0x200):
        if x.mnemonic == "ret":
            break
        m = re.match(r"^\w+ ptr \[rax \+ (0x[0-9a-f]+|\d+)\], ", x.op_str)
        if x.mnemonic.startswith("mov") and m:
            last = max(last, int(m.group(1), 0))
    return last


def _win_button_find(img):
    import re
    into_any, size = _win_type_into_any(img, "mana_gpui::components::button::Button", "ui_button")
    d = _text_bytes(img)
    news = {}
    for m in re.finditer(rb"\x48\x89\xc8\x49\x8b\x49\x10\x48\x89\x88(..)\x00\x00\x41\x0f\x10\x01\x0f\x11\x80", d, re.S):
        news[img.text_rva + m.start()] = int.from_bytes(m.group(1), "little") - 0x10
    if not news:
        raise PatchError("ui_button_new: no Button::new")
    # Canary 2.0.102307: two more constructors start the same way, of values a third of the size. Button::new
    # fills in a Button up to its last bytes (+0x371 of 0x378 there).
    if len(news) > 1:
        news = {f: label for f, label in news.items() if size - 0x10 <= _last_filled(img, f) < size} or news
    # One Button::new, or identical copies (then the most called); its label inside the Button.
    if len(news) > 1 and not same_code(img, sorted(news)):
        raise PatchError(f"ui_button_new: {len(news)} different label-moving leaves: {[hex(a) for a in sorted(news)]}")
    new = max(news, key=lambda a: (len(_call_sites(img, a)), a))
    if news[new] + 0x18 > size:
        raise PatchError(f"ui_button_new: label +{news[new]:#x} does not fit a {size:#x}-byte Button")
    icon = scale = variant = None
    zeros = 0
    for x in img.disasm(new, new + 0x140):
        if x.mnemonic == "ret":
            break
        m = re.match(r"^(byte|word) ptr \[rax \+ (0x[0-9a-f]+)\], (\w+)$", x.op_str)
        if x.mnemonic != "mov" or not m:
            continue
        off = int(m.group(2), 16)
        if icon is None:
            if m.group(1) == "word" and m.group(3) == "dx":
                icon = off
            continue
        if m.group(1) == "byte" and m.group(3) == "cl" and scale is None:
            scale = off
        elif m.group(1) == "byte" and m.group(3) == "r8b":
            zeros += 1
            if zeros == 2:
                variant = off
    out = {"new": new, "into_any": into_any, "size": size, "slot": _win_rc_slot(img, size, "ui_button on_click")}
    if icon is not None and scale is not None and variant is not None and icon < scale < size and icon < variant < size:
        out.update({"icon": icon, "scale": scale, "variant": variant})
    return out


def sym_ui_button_new(img):
    """See _win_button (2.0.101989, where the label moved and the pattern no longer fits)."""
    return _win_button(img)["new"]


def sym_ui_child_button(img):
    """Div::child::<Button>(out, parent, button) -> out: a short caller of Button's into_any that
    pushes with Div::child::<AnyElement>'s own push (its second call) and moves the 0x88-byte Div;
    of those copies the most called."""
    into_any = _win_button(img)["into_any"]
    push = _calls_in(img, *img.func_of(pattern_copies(img, "ui_child_any")[0]))
    if len(push) < 2:
        raise PatchError("ui_child_button: Div::child::<AnyElement> has no push")
    push = push[1]
    found = set()
    for site in _call_sites(img, into_any):
        try:
            f, e = img.func_of(site)
        except PatchError:
            continue
        c = _calls_in(img, f, e)
        if e - f < 0x100 and len(c) >= 2 and c[0] == into_any and c[1] == push and _moves_size(img, f, 0x88, e - f):
            found.add(f)
    if not found:
        raise PatchError("ui_child_button: no Div::child::<Button>")
    return max(found, key=lambda f: len(_call_sites(img, f)))


def _win_select(img):
    """Leyline's Select on Windows: {"new", "label", "value", "options", "option_new", "into_any",
    "size", "slot", "option_size"}. Select::new is the most called &str constructor (see
    _str_id_ctors) that refers to hosted/select.rs; its setters follow it within 0x2000 bytes, each
    moving the whole Select: value (`mov al, byte ptr [r8]; ...; cmp al, 0xff`: an Option by
    pointer), options (`imul rcx, qword ptr [r8 + 0x10], option size`) and label (`lea rcx, [rdx +
    X]` before any r9). SelectOption::new(out, value, len, label: r9) ends the option with `mov word
    [rsi + option size - 8], 0xffff`; several constructors do, _select_option_takes_label tells which
    it is. 2.0.101652: 0x470 bytes, label/value/options +0x2f8/0x298/0x1f8; 2.0.101989: 0x478 bytes,
    +0x300/0x2a0/0x1f8; options 0x138 bytes on both."""
    if "_win_select" not in img.__dict__:
        try:
            img._win_select = _win_select_find(img)
        except PatchError as e:
            img._win_select = e
    if isinstance(img._win_select, PatchError):
        raise img._win_select
    return img._win_select


def _select_option_takes_label(ins):
    """Whether a constructor of Select's options is the one Cinder calls, new(out, value: *const u8,
    len, label: &SharedString): its one call makes the value (rdx and r8 as they came in), and the
    label's 24 bytes go from [r9] to [out + 0x40] unchanged. Discord has several more that end the
    same way (8 on 2.0.101989): with the label as (ptr, len), the most called of all, or as an owned
    String it converts, or with the value as an owned one. The label's pointer and out are followed
    through registers and stack slots, so it does not matter where the compiler keeps them."""
    import re
    volatile = {"rax", "rcx", "rdx", "r8", "r9", "r10", "r11"}
    operand = re.compile(r"(xmm|q)word ptr \[(\w+)(?: \+ (0x[0-9a-f]+))?\]$")
    # Where each is; lo, hi: the label's halves
    label: set[str] = {"r9"}
    out: set[str] = {"rcx"}
    lo: set[str] = set()
    hi: set[str] = set()
    calls, stored = 0, set()
    for x in ins:
        dst, _, src = x.op_str.partition(", ")
        if x.mnemonic == "call":
            calls += 1
            label, out, lo, hi = label - volatile, out - volatile, set(), hi - volatile
            continue
        if x.mnemonic in ("cmp", "test", "push"):
            continue
        reg: str = _X86_REG64.get(dst) or dst
        if calls == 0 and reg in ("rdx", "r8"):
            return False    # the value is not handed on as it came in
        to, of = operand.match(dst), operand.match(src)
        if to and to[2] in out:
            if (to[1], to[3]) == ("xmm", "0x40") and src in lo:
                stored.add("lo")
            if (to[1], to[3]) == ("q", "0x50") and src in hi:
                stored.add("hi")
        found = [held for held in (label, out) if x.mnemonic == "mov" and src in held]
        if of and of[2] in label and (of[1], of[3]) == ("xmm", None):
            found.append(lo)
        if of and of[2] in label and (of[1], of[3]) == ("q", "0x10"):
            found.append(hi)
        for held in (label, out, lo, hi):
            held.discard(reg)
        for held in found:
            held.add(reg)
    return calls == 1 and stored == {"lo", "hi"}


def _win_select_find(img):
    into_any, size = _win_type_into_any(img, "leyline::hosted::select::Select", "ui_select")
    ctors = [f for f in _str_id_ctors(img) if any(r.endswith("hosted\\select.rs") for r in func_refs(img, f))]
    if not ctors:
        raise PatchError("ui_select_new: no &str constructor in hosted/select.rs")
    # The most called; a tie leaves Select::new unknown (100 calls against 25 on 2.0.101989).
    calls = sorted(((len(_call_sites(img, f)), f) for f in ctors), reverse=True)
    if len(calls) > 1 and calls[0][0] == calls[1][0]:
        raise PatchError(f"ui_select_new: {calls[0][1]:#x} and {calls[1][1]:#x} are called equally often")
    new = calls[0][1]
    if img._funcs is None:
        img._build_funcs()
    starts = img._funcs[0]
    i = bisect.bisect_right(starts, new)
    label = value = options = None
    opt_size = 0
    while i < len(starts) and starts[i] < new + 0x2000:
        f = int(starts[i])
        i += 1
        e = img.func_of(f)[1]
        if e - f > 0x200 or not _moves_size(img, f, size, e - f):
            continue
        ins = img.disasm(f, min(e, f + 0x80))
        ops = [(x.mnemonic, x.op_str) for x in ins]
        if value is None and ("mov", "al, byte ptr [r8]") in ops and ("cmp", "al, 0xff") in ops:
            value = f
        elif options is None and any(m == "imul" and re.match(r"^rcx, qword ptr \[r8 \+ 0x10\], 0x[0-9a-f]+$", o) for m, o in ops):
            options = f
            opt_size = int(next(o for m, o in ops if m == "imul").split(", ")[-1], 16)
        elif label is None:
            for m, o in ops[:12]:
                if "r9" in o:
                    break
                if m == "lea" and re.match(r"^rcx, \[rdx \+ 0x[0-9a-f]+\]$", o):
                    label = f
                    break
    if not (label and value and options) or not label < value < options:
        raise PatchError(f"ui_select setters after {new:#x}: label {label}, value {value}, options {options}")
    tail = (opt_size - 8).to_bytes(4, "little")
    so = set()
    for m in re.finditer(b"\x66\xc7[\x80-\x87]" + re.escape(tail) + b"\xff\xff", _text_bytes(img)):
        rva = img.text_rva + m.start()
        try:
            f, e = img.func_of(rva)
        except PatchError:
            continue
        if e - f < 0x100 and _select_option_takes_label(img.disasm(f, e)):
            so.add(f)
    # Copies of one function are fine; two that differ are not told apart by who is called more.
    if not so or (len(so) > 1 and not same_code(img, sorted(so))):
        raise PatchError(f"ui_select_option_new: expected 1 constructor that takes the label as it is, found {len(so)}")
    out = {"new": new, "label": label, "value": value, "options": options, "into_any": into_any, "size": size,
           "option_new": max(so, key=lambda f: len(_call_sites(img, f))), "option_size": opt_size,
           "slot": _win_rc_slot(img, size, "ui_select on_change")}
    return out


def _key(get, key):
    def f(img):
        v = get(img).get(key)
        if v is None:
            raise PatchError(f"{key} not found")
        return v
    return f


def _either(*finders):
    """The first finder that succeeds (errors joined when none does)."""
    def f(img):
        errs = []
        for g in finders:
            try:
                return g(img)
            except PatchError as e:
                errs.append(str(e))
        raise PatchError("; ".join(errs))
    return f


def _win_widget_fields():
    """Sizes and slots of the widgets (fields ui_*, as on Linux), read off the code on every
    build; the runtime bounds them by its buffers. Where a widget's finder finds nothing
    (2.0.101321's Switch and Select, its Button's style stores) the field is left out: the runtime
    keeps its 2.0.101321 defaults only on 2.0.101321 and 2.0.101652, and turns the widgets off on
    any other build."""
    def quiet(fn):
        def f(img):
            try:
                return fn(img)
            except PatchError as e:
                raise FieldDefault(str(e))
        return f
    return {k: quiet(v) for k, v in {
        "ui_switch_size": lambda img: _win_switch(img)["size"],
        "ui_switch_inner": lambda img: _win_switch(img)["inner"],
        "ui_switch_slot": lambda img: _win_switch(img)["slot"],
        "ui_button_size": lambda img: _win_button(img)["size"],
        "ui_button_slot": lambda img: _win_button(img)["slot"],
        "ui_button_icon": _key(_win_button, "icon"),
        "ui_button_scale": _key(_win_button, "scale"),
        "ui_button_variant": _key(_win_button, "variant"),
        "ui_select_size": lambda img: _win_select(img)["size"],
        "ui_select_slot": lambda img: _win_select(img)["slot"],
        "ui_select_option_size": lambda img: _win_select(img)["option_size"],
    }.items()} | {"ui_text_input_size": _win_text_input_size}


def _win_text_input_size(img):
    """Field ui_text_input_size: _win_text_input's size, or 0 when it is not proven on this build. Never
    left out: a map without the field is one made before this finder, which the runtime reads as 0x310;
    0 turns the text fields off (and tools/mapneeds.py names it missing)."""
    try:
        return _win_text_input(img)["size"]
    except PatchError:
        return 0


def _str_id_ctors(img):
    """Leyline builders' new(out, id: &'static str, ...) -> out: they store the id as a static
    SharedString (tag 0x18) straight from rdx and r8, then call the builder that makes the
    0x1e8-byte inner part (the second call of Switch::new) with it."""
    if "_str_id_ctors" in img.__dict__:
        return img._str_id_ctors
    sw = sym_ui_switch_new(img)
    calls = _calls_in(img, sw, img.func_of(sw)[1])
    if len(calls) < 2:
        raise PatchError("Switch::new: expected the inner part's builder as its second call")
    inner = calls[1]
    out = set()
    for site in _call_sites(img, inner):
        try:
            f, e = img.func_of(site)
        except PatchError:
            continue
        if e - f > 0x300 or f in out:
            continue
        ops = [x.op_str for x in img.disasm(f, f + 0x60)]
        if any("byte ptr [rbp" in o and o.endswith(", 0x18") for o in ops) and any(o.endswith("], rdx") for o in ops) \
                and any(o.endswith("], r8") for o in ops):
            out.add(f)
    img._str_id_ctors = out
    return out


def sym_ui_select_new(img):
    """fn(out: *mut Select, id: *const u8, id_len: usize) -> out: of the &str constructors that
    refer to leyline's hosted/select.rs, the one in front of Select's setters (within 0x1000)."""
    label = _select_setters(img)["label"]
    found = [f for f in _str_id_ctors(img) if label - 0x1000 < f < label
             and any(r.endswith("hosted\\select.rs") for r in func_refs(img, f))]
    if len(found) != 1:
        raise PatchError(f"ui_select_new: expected 1 Select::new before the setters, found {len(found)}")
    return found[0]


# movzx eax, cl; cvtsi2ss xmm0, eax; mov eax, [tls index]; mov rcx, gs:[0x58]; mov rax, [rcx + rax*8];
# mulss xmm0, [rax + scale]; ret
_SPACING = re.compile(rb"\x0f\xb6\xc1\xf3\x0f\x2a\xc0\x8b\x05....\x65\x48\x8b\x0c\x25\x58\x00\x00\x00"
                      rb"\x48\x8b\x04\xc1\xf3\x0f\x59\x80....\xc3", re.S)


def _is_spacing(img, f):
    off = img.rva_to_off(f)
    return bytes(img.data[off:off + 7]) == b"\x0f\xb6\xc1\xf3\x0f\x2a\xc0"   # movzx eax, cl; cvtsi2ss xmm0, eax


def sym_ui_switch_row(img):
    """fn(out: *mut AnyElement, sw: *mut Switch) -> out: leyline's forms.rs row around a Switch.
    A short caller of Div::new (first call, by pattern) that refers to forms.rs, sets a gap from
    the spacing scale (fourth call) and moves a 0x258-byte Switch (0x260 on 2.0.101989). Identical
    copies: the most called."""
    div = pattern_copies(img, "ui_div")[0]
    whole = _switch_sizes(img)[1]
    found = set()
    for site in _call_sites(img, div):
        try:
            f, e = img.func_of(site)
        except PatchError:
            continue
        if e - f > 0x200 or f in found:
            continue
        c = _calls_in(img, f, e)
        if len(c) >= 4 and c[0] == div and _is_spacing(img, c[3]) and _moves_size(img, f, whole, e - f) \
                and any(r.endswith("forms.rs") for r in func_refs(img, f)):
            found.add(f)
    if len(found) > 1 and same_code(img, sorted(found)):
        return max(found, key=lambda f: len(_call_sites(img, f)))
    if len(found) != 1:
        raise PatchError(f"ui_switch_row: expected 1 forms.rs row around a Switch, found {len(found)}")
    return found.pop()


def sym_ui_spacing(img):
    """fn(token: u8) -> f32: the spacing scale. The fourth call of the Switch row (its gap), checked
    by its start: `movzx eax, cl; cvtsi2ss xmm0, eax`. Where that row is gone (canary 2.0.102219): the one
    function that is exactly the token times the UI scale of this thread, up to its ret."""
    try:
        row = sym_ui_switch_row(img)
    except PatchError as e:
        found = [img.text_rva + m.start() for m in _SPACING.finditer(_text_bytes(img))]
        called = [f for f in found if _call_sites(img, f)]
        if len(called) != 1:
            raise PatchError(f"{e}; ui_spacing: {len(called)} functions scale a token") from None
        return called[0]
    c = _calls_in(img, row, img.func_of(row)[1])
    if len(c) < 4:
        raise PatchError("ui_spacing: the Switch row has fewer than 4 calls")
    if not _is_spacing(img, c[3]):
        raise PatchError(f"ui_spacing: {c[3]:#x} does not start with movzx eax, cl; cvtsi2ss")
    return c[3]


def _win_div_child(img, into_any, name):
    """Div::child::<T>(out: *mut Div, parent: *mut Div, child: *mut T) -> out: `call into_any::<T>`
    (it moves the T), push, move the 0x88-byte Div. Div::child has a copy per codegen unit, with the
    push of that unit's Div copy; the Div the runtime builds is the one Div::child::<AnyElement>
    pushes onto (its second call). So: the small callers of into_any::<T> that move the Div and call
    that push second. They are the same code, and the most called is taken."""
    push = _calls_in(img, *img.func_of(pattern_copies(img, "ui_child_any")[0]))
    if len(push) < 2:
        raise PatchError(f"{name}: Div::child::<AnyElement> has no push")
    found = set()
    for site in _call_sites(img, into_any):
        try:
            f, e = img.func_of(site)
        except PatchError:
            continue
        if e - f > 0x100 or not _moves_size(img, f, 0x88, e - f):
            continue
        c = _calls_in(img, f, e)
        if len(c) >= 2 and c[0] == into_any and c[1] == push[1]:
            found.add(f)
    if not found:
        raise PatchError(f"{name}: no such Div::child with Div::child::<AnyElement>'s push")
    found = sorted(found)
    if len(found) > 1 and not same_code(img, found):
        raise PatchError(f"{name}: {len(found)} different Div::child: {[hex(f) for f in found]}")
    return max(found, key=lambda f: (len(_call_sites(img, f)), f))


def sym_ui_child_text_input(img):
    """Div::child::<TextInput>, see _win_div_child (82 callers on 2.0.102154, 69 on canary 2.0.102155).
    Up to 2.0.102154 it sat within 0x1000 bytes of the Switch row's child; on canary 2.0.102155 it no
    longer does, so nearness is not asked for."""
    return _win_div_child(img, _win_text_input(img)["into_any"], "ui_child_text_input")


def sym_ui_child_switch(img):
    """Div::child::<Switch>, see _win_div_child: the runtime builds the row around a Switch with it
    (native_page.cpp, sw_row_built) where a build has no ui_switch_row. On canary 2.0.102219 the row of
    forms.rs takes a finished element. Only there: a build with that row keeps it."""
    try:
        sym_ui_switch_row(img)
    except PatchError:
        pass
    else:
        raise Absent("ui_child_switch: not needed, ui_switch_row is here")
    into_any, size = _win_type_into_any(img, "leyline::hosted::Switch", "ui_child_switch")
    if size != _win_switch(img)["size"]:
        raise PatchError(f"ui_child_switch: into_any moves {size:#x} bytes, a Switch has {_win_switch(img)['size']:#x}")
    return _win_div_child(img, into_any, "ui_child_switch")


# Code scans for native symbols, used when the pattern (generated on the baseline build) no longer
# fits: the scan finds the function by what it does, so it survives codegen changes.
def _stack_args(img, f):
    """Highest argument number a function reads from its caller's frame (5 and up; 4 when it
    reads none), from its `push`/`sub rsp`/`lea rbp, [rsp + X]` prologue. None if the prologue
    has another shape. Without rbp only a function of up to 16 instructions is counted."""
    import re
    b, e = img.func_of(f)
    pushes, sub, big, rbp, top, on_rsp, n = 0, None, None, None, 4, 4, 0
    for ins in img.disasm(b, e):
        n += 1
        if n <= 16:
            if ins.mnemonic == "push":
                pushes += 1
            elif ins.mnemonic == "sub" and ins.op_str.startswith("rsp, 0x"):
                sub = int(ins.op_str[5:], 16)
            elif ins.mnemonic == "mov" and ins.op_str.startswith("eax, 0x") and sub is None:
                big = int(ins.op_str[5:], 16)   # large frames: mov eax, size; call __chkstk; sub rsp, rax
            elif ins.mnemonic == "sub" and ins.op_str == "rsp, rax":
                sub = big
            elif ins.mnemonic == "lea" and ins.op_str.startswith("rbp, [rsp + 0x"):
                rbp = int(ins.op_str[14:-1], 16)
        elif sub is None or rbp is None:
            return None
        # From the first instruction on: many load their 5th argument right after the prologue.
        for reg, d in re.findall(r"\[(rbp|rsp) \+ 0x([0-9a-f]+)\]", ins.op_str):
            if reg == "rbp" and (sub is None or rbp is None):
                continue
            d = int(d, 16) - (sub or 0) - 8 * pushes + (rbp if reg == "rbp" else 0)
            if 0x28 <= d <= 8 * 32 and d % 8 == 0:
                if reg == "rbp":
                    top = max(top, d // 8)
                else:
                    on_rsp = max(on_rsp, d // 8)
    return top if rbp is not None else on_rsp


def _time_text_funcs(img):
    """The two message header builders that style the time ("message-time-text")."""
    fs = sorted({b for b, _ in funcs_referencing(img, "message-time-text")})
    if len(fs) != 2:
        raise PatchError(f"expected 2 functions using message-time-text, found {len(fs)}")
    return fs


def sym_header_time_build(img):
    """The header builder taking the visible time as argument 10: of the two message-time-text
    builders, the one with more arguments (18 against 16 on 2.0.101321, 19 against 16 on
    2.0.101652)."""
    fs = _time_text_funcs(img)
    n = [(_stack_args(img, f) or 0, f) for f in fs]
    n.sort()
    if n[0][0] == n[1][0]:
        raise PatchError(f"message-time-text builders take as many arguments: {n}")
    return n[1][1]


def sym_header_time_build_21(img):
    """header_time_build where it takes 21 arguments and the date for the tooltip is argument 18 instead of 17 (canary
    2.0.102307). A name of its own: the hook for the older one passes on 20."""
    f = sym_header_time_build(img)
    if (n := _stack_args(img, f)) != 21:
        raise Absent(f"header_time_build_21: it takes {n} arguments: see header_time_build")
    if missing := {10, 18} - _text_args(img, f):
        raise PatchError(f"header_time_build_21: {f:#x} doesn't take a text as its argument {sorted(missing)}")
    return f


def _text_args(img, f):
    """Which of the arguments on the stack are pointers to 24 bytes that the function copies: a String or a SmolStr."""
    import re
    ins, below, out = list(img.disasm(*img.func_of(f))), 0, set()
    for x in ins[:20]:       # rbp is this far below the return address
        if x.mnemonic == "push":
            below += 8
        elif x.mnemonic == "sub" and x.op_str.startswith("rsp, 0x"):
            below += int(x.op_str[5:], 16)
        elif x.mnemonic == "lea" and (m := re.fullmatch(r"rbp, \[rsp \+ (0x[0-9a-f]+)\]", x.op_str)):
            below -= int(m[1], 16)
            break
    for x, y, *more in zip(ins, ins[1:], ins[2:], ins[3:]):
        m = re.fullmatch(r"(r\w+), qword ptr \[rbp \+ (0x[0-9a-f]+)\]", x.op_str) if x.mnemonic == "mov" else None
        if m and y.mnemonic == "movups" and y.op_str.endswith(f", xmmword ptr [{m[1]}]") and \
                any(z.mnemonic == "mov" and z.op_str.endswith(f", qword ptr [{m[1]} + 0x10]") for z in more):
            out.add((int(m[2], 16) - below) // 8)
    return out


def sym_header_author_name(img):
    """The author name producer (message id, author name as Arc<str>, ...): of the functions both
    message-time-text builders call and nothing else calls, the one without string or source
    references that takes the most arguments (8 on 2.0.101321, 10 on 2.0.101652; the next has 5)."""
    fs = _time_text_funcs(img)
    common = set(_calls_in(img, *img.func_of(fs[0]))) & set(_calls_in(img, *img.func_of(fs[1])))
    scored = []
    for t in common:
        try:
            if img.func_of(t)[0] != t or func_refs(img, t):
                continue
        except PatchError:
            continue
        if {img.func_of(c)[0] for c in _call_sites(img, t)} != set(fs):
            continue
        scored.append((_stack_args(img, t) or 0, t))
    scored.sort(reverse=True)
    if not scored or scored[0][0] < 8 or (len(scored) > 1 and scored[1][0] >= scored[0][0]):
        raise PatchError(f"no single author name producer among {[(hex(t), n) for n, t in scored]}")
    return scored[0][1]


def sym_dm_row_render(img):
    """The DM list row render (dms.rs): the function with the DM row's wave button and its
    Close DM menu item."""
    a = {b for b, _ in funcs_referencing(img, "dm-wave-sending")}
    c = {b for b, _ in funcs_referencing(img, "CLOSE_DM")}
    hits = sorted(a & c)
    if len(hits) != 1:
        raise PatchError(f"expected 1 DM row render, found {len(hits)}")
    return hits[0]


def sym_dm_row_render_view(img):
    """dm_row_render since canary 2.0.102307: (out, &view, window, app), where the view is the row and the DM in one and is
    only borrowed. A name of its own: the older hook takes the third argument, the window now, for the row. ui/dm_row.cpp
    has the places in the view, so each has to be read here as what it is: the name's Arc<str> at +0x80, cloned; the channel
    at +0x90 and the Option<user> at +0x38, by what is made of them, {tag, user, .., channel}."""
    import re
    f = sym_dm_row_render(img)
    if (n := _stack_args(img, f)) != 4:
        raise Absent(f"dm_row_render_view: it takes {n} arguments: see dm_row_render")
    text = "; ".join(f"{x.mnemonic} {x.op_str}" for x in img.disasm(*img.func_of(f)))
    view = re.search(r"; mov (rbx|rsi|rdi|r1[2-5]), rdx; ", text[:1500])
    if not view:
        raise PatchError("dm_row_render_view: it does not keep its second argument")
    v = view[1]
    name = re.search(rf"mov (r\w+), qword ptr \[{v} \+ 0x80\]; lock inc qword ptr \[\1\]; jle \w+; mov (r\w+), qword ptr \[{v} \+ 0x88\]; "
                     r"(?:[^;]*; ){0,4}lea rdx, \[\1 \+ 0x10\]; (?:[^;]*; ){0,4}mov r8, \2; call ", text)
    kept = [re.escape(m[1]) for at in ("0x90", "0x38", "0x40") if
            (m := re.search(rf"mov rax, qword ptr \[{v} \+ {at}\]; mov (qword ptr \[rbp \+ 0x[0-9a-f]+\]), rax; ", text))]
    if not name or len(kept) != 3:
        raise PatchError("dm_row_render_view: the name, the channel or the user is not where it was")
    channel, some, user = kept
    if not re.search(rf"mov (r\w+), {channel}; mov qword ptr \[(r\w+) \+ 0x18\], \1; mov (r\w+), {some}; mov qword ptr \[\2\], \3; "
                     rf"mov (r\w+), {user}; mov qword ptr \[\2 \+ 8\], \4; ", text) or not re.search(rf"cmp {some}, 0; ", text):
        raise PatchError("dm_row_render_view: the channel and the user are not used as such")
    return f


def _check_dm_row_render(img, f):
    """The older form has the row as its third argument and a context as its fifth: with fewer the window is the third."""
    _takes_at_most("dm_row_render", HOOK_ARGS["dm_row_render"])(img, f)
    if (_stack_args(img, f) or 0) < 5:
        raise PatchError(f"dm_row_render: {f:#x} takes fewer than 5 arguments: see dm_row_render_view")


# The DM list's rows have heights it declares, not measures (2.0.101989, checked live: a taller row
# overlaps the next). Its builder (dms.rs) makes each item's key, then each item's entry
# {u64 key, u64 0, u32 height in quarter units, ..} (0x18 bytes) from the key list and the item's
# height (DM rows: density + 2, times 4, rounded). A DM row's key is a hash of (a 2-byte name, the
# channel id). ui/dm_row.cpp adds the height of a "dm-top:<channel>" slot to that row's entry.
# 2.0.101321 and 2.0.101652 have the height builder but no separate key maker: no headers there.
_DMS_RS = ("external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/"
           "discord-desktop-private-channels/src\\ui\\sidebar\\dms.rs")


def _rip_f32(img, x):
    import re
    m = re.search(r"\[rip \+ (0x[0-9a-f]+)\]", x.op_str)
    if not m:
        return None
    try:
        o = img.rva_to_off(x.address + x.size + int(m.group(1), 16))
    except Exception:
        return None
    return struct.unpack("<f", bytes(img.data[o:o + 4]))[0]


def _dm_list_parts(img):
    """{"keys": set, "heights": set} among the dms.rs functions' callees: keys(vec, begin, end) maps
    each channel id to a key (a loop that hashes {&str, 2, id} and stores rax at [vec + i*8]);
    heights(acc, iter) (one call deeper) writes 0x18-byte entries with height = max(h, 0) * 4.0
    rounded (maxss, a 4.0 constant, cvttss2si)."""
    import re
    cache = img.__dict__.setdefault("_dm_list_cache", {})
    if "v" in cache:
        return cache["v"]

    def body_of(f, limit):
        try:
            b, e = img.func_of(f)
        except PatchError:
            return None
        return img.disasm(b, e) if b == f and e - b <= limit else None

    def is_keys(f):
        body = body_of(f, 0x140)
        if not body:
            return False
        two = any(x.mnemonic == "mov" and re.fullmatch(r"qword ptr \[r[sb]p [+-] 0x[0-9a-f]+\], 2", x.op_str) for x in body)
        store = any(x.mnemonic == "mov" and re.search(r"\[r\w+ \+ r\w+\*8\], rax$", x.op_str) for x in body)
        return two and store and sum(x.mnemonic == "call" for x in body) == 2

    def is_heights(f):
        body = body_of(f, 0x300)
        if not body:
            return False
        return (any(x.mnemonic == "movss" and _rip_f32(img, x) == 4.0 for x in body)
                and any(x.mnemonic == "cvttss2si" for x in body)
                and any(x.mnemonic == "maxss" for x in body)
                and any(x.mnemonic == "add" and x.op_str.endswith(", 0x18") for x in body))

    keys, heights = set(), set()
    for p in _location_funcs_any(img, _DMS_RS):
        for c1 in set(_calls_in(img, *img.func_of(p))):
            if is_keys(c1):
                keys.add(c1)
            try:
                b, e = img.func_of(c1)
            except PatchError:
                continue
            if e - b > 0x200:
                continue
            for c2 in set(_calls_in(img, b, e)):
                if is_heights(c2):
                    heights.add(c2)
    cache["v"] = {"keys": keys, "heights": heights}
    return cache["v"]


def sym_dm_list_keys(img):
    """keys(&mut Vec<u64>, *const u64 begin, *const u64 end): the DM list's key per DM channel."""
    hits = sorted(_dm_list_parts(img)["keys"])
    if len(hits) != 1:
        raise PatchError(f"expected 1 DM list key maker, found {len(hits)}")
    return hits[0]


def sym_dm_list_heights(img):
    """heights(&mut {cap, ptr, len}, iter): appends the DM list's 0x18-byte entries, the height
    (quarter units) at +0x10."""
    hits = sorted(_dm_list_parts(img)["heights"])
    if len(hits) != 1:
        raise PatchError(f"expected 1 DM list height builder, found {len(hits)}")
    return hits[0]


# Styled display names (runtime/ui/display_name.cpp). DisplayName (discord-desktop-base
# features_ui/display_name.rs) paints a name whose style effect animates (a hovered DM row) in a
# canvas, glyph by glyph: the canvas's paint closure calls its effect painter three times (once per
# line, from three branches); the painter hands each layer of the effect to a glyph loop that walks
# 0x38-byte glyphs and calls Window::paint_glyph. Line numbers differ between builds (1601 on
# 2.0.101652, 1592 on 2.0.101321), so these go by shape. Checked on both builds.
# 2.0.101989 (2.0.102086 and 2.0.102113 alike) moved what names display_name.rs out of the canvas into
# the functions it calls, and its glyphs are 0x40 bytes: a {dx, dy} at +0x10 is new, the rest moved up
# by 8. There the painter has a name of its own in the map, display_name_paint_40: a Cinder that knows
# only 0x38-byte glyphs must not hook it.
_DISPLAY_NAME_RS = ("external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/"
                    "discord-desktop-base/src\\features_ui\\display_name.rs")


def _copies_canvas(ins):
    """True if a canvas first moves its state to its own stack and takes the text at +0x70 from there
    (canary 2.0.102219): `mov rdx, rcx`, `lea R, [rbp + X]`, `mov r8d, 0xc8`, `mov rcx, R`, the call
    (memcpy), then `[rbp + X + 0x70]`."""
    at = {}
    for k, x in enumerate(ins):
        if x.mnemonic == "call":
            before = [f"{y.mnemonic} {y.op_str}" for y in ins[:k]]
            r = re.fullmatch(r"mov rcx, (r\w+)", before[-1]) if before else None
            return bool(r and r[1] in at and "mov rdx, rcx" in before and "mov r8d, 0xc8" in before and
                        any(y.op_str.endswith(f"[rbp + {at[r[1]] + 0x70:#x}]") for y in ins[k + 1:]))
        if x.mnemonic == "lea" and (m := re.fullmatch(r"(r\w+), \[rbp \+ (0x[0-9a-f]+)\]", x.op_str)):
            at[m[1]] = int(m[2], 16)
    return False


def _display_name_paint(img):
    """{canvas, painter, glyphs, glyph_size}: the display_name.rs function (or, where none fits, the
    caller of one) that calls one large function (the painter, >= 0x1000 bytes) exactly three times
    and reads the canvas state's text at +0x70; and the painter's glyph loop: a small callee that
    reads run+0x14/+0x18 (origin) and walks the run's glyphs in 0x38-byte steps (imul [rcx + 8],
    0x38) or 0x40-byte ones (shl 6). Once the painter is found, everything else has to be as the runtime
    knows it (_check_glyphs), or the build is Refused: no anchor rule may stand in."""
    cache = img.__dict__.setdefault("_display_name_cache", {})
    if "v" in cache:
        return cache["v"]
    def canvases(funcs):
        hits = []
        for b in sorted(funcs):
            e = img.func_of(b)[1]
            body = img.disasm(b, e)
            if not any(x.op_str.endswith("[rcx + 0x70]") for x in body[:60]) and not _copies_canvas(body[:60]):
                continue
            calls = {}
            for x in body:
                if x.mnemonic == "call" and x.op_str.startswith("0x"):
                    t = int(x.op_str, 16)
                    calls[t] = calls.get(t, 0) + 1
            for t, n in calls.items():
                try:
                    fb, fe = img.func_of(t)
                except PatchError:
                    continue
                if n == 3 and fb == t and fe - fb >= 0x1000:
                    hits.append((b, t))
        return hits
    named = _location_funcs_any(img, _DISPLAY_NAME_RS)
    hits = canvases(named)
    if not hits:
        callers = set()
        for f in named:
            for c in _call_sites(img, f):
                try:
                    callers.add(img.func_of(c)[0])
                except PatchError:
                    pass
        hits = canvases(callers - named)
    canvas, painter = _one(hits, "display name canvas paint and effect painter")
    try:
        cache["v"] = _display_name_glyphs(img, canvas, painter)
    except PatchError as e:
        raise Refused(str(e)) from None
    return cache["v"]


def _display_name_glyphs(img, canvas, painter):
    """_display_name_paint's result, from its canvas and painter."""
    loops = set()
    for x in img.disasm(*img.func_of(painter)):
        if x.mnemonic != "call" or not x.op_str.startswith("0x"):
            continue
        t = int(x.op_str, 16)
        try:
            fb, fe = img.func_of(t)
        except PatchError:
            continue
        if fb != t or fe - fb > 0x200:
            continue
        ops = [f"{y.mnemonic} {y.op_str}" for y in img.disasm(fb, fe)]
        if not (any(o.endswith("dword ptr [rcx + 0x14]") for o in ops) and
                any(o.endswith("dword ptr [rcx + 0x18]") for o in ops) and
                any(o.endswith("dword ptr [rcx + 0x10]") for o in ops)):
            continue
        if any(o.startswith("imul") and o.endswith("qword ptr [rcx + 8], 0x38") for o in ops):
            loops.add((t, 0x38))
        elif any(o.endswith("qword ptr [rcx + 8]") for o in ops) and \
                any(o.startswith("shl ") and o.endswith(", 6") for o in ops) and \
                all(any(o.endswith(f"dword ptr [rbx + r15 + {w:#x}]") for o in ops) for w in (0x10, 0x14, 0x28, 0x2c, 0x34)):
            loops.add((t, 0x40))
    glyphs, size = _one(loops, "display name glyph loop")
    _check_glyphs(img, canvas, painter, size)
    glyph_id = "[r8 + 0x2c]" if size == 0x38 else "[r8 + 0x34]"
    # gpui's glyph paints, which every effect ends in: the glyph loop's (window in rsi: mov rcx, rsi;
    # call), without a colour argument; and the one with a colour argument (stack +0x38), called by
    # the painter's single-glyph helper (a small callee reading the glyph id, +0x2c or +0x34: mov rcx,
    # rdx; call).
    gl = img.disasm(*img.func_of(glyphs))
    plain = {int(x.op_str, 16) for k, x in enumerate(gl) if k and x.mnemonic == "call" and x.op_str.startswith("0x")
             and gl[k - 1].mnemonic == "mov" and gl[k - 1].op_str == "rcx, rsi"}
    colour = set()
    for x in img.disasm(*img.func_of(painter)):
        if x.mnemonic != "call" or not x.op_str.startswith("0x"):
            continue
        t = int(x.op_str, 16)
        try:
            fb, fe = img.func_of(t)
        except PatchError:
            continue
        if fb != t or fe - fb > 0x80:
            continue
        ins = img.disasm(fb, fe)
        if not any(y.op_str.endswith(glyph_id) for y in ins):
            continue
        for k, y in enumerate(ins):
            if k and y.mnemonic == "call" and y.op_str.startswith("0x") and ins[k - 1].op_str == "rcx, rdx":
                colour.add(int(y.op_str, 16))
    return {"canvas": canvas, "painter": painter, "glyphs": glyphs, "glyph_size": size,
            "paint_glyph_plain": _one(plain, "glyph paint without colour"),
            "paint_glyph": _one(colour, "glyph paint with colour")}


# Where display_name.cpp reads a glyph, by its size: font id, byte index, x, glyph id and pass (each with the
# size of its store), and where its room ends (the next glyph's x).
_GLYPH_FIELDS = {0x38: (("qword", 0x10), ("qword", 0x18), ("dword", 0x20), ("dword", 0x2c), ("byte", 0x34)),
                 0x40: (("qword", 0x18), ("qword", 0x20), ("dword", 0x28), ("dword", 0x34), ("byte", 0x3c))}
_GLYPH_ROOM = {0x38: 0x28, 0x40: 0x30}


def _check_glyphs(img, canvas, painter, size):
    """Raises unless the code shows what display_name.cpp reads of a `size`-byte glyph: where the glyphs are
    made (from the canvas, at most four calls down) one function stores all of _GLYPH_FIELDS, and one gives
    every glyph the next one's x as its room's end; the painter reads the font size at state+0xa4; and the
    canvas hands it &bounds, the window and the app on the stack each time."""
    import re
    x_at = _GLYPH_FIELDS[size][2][1]
    seen, level, makers, rooms = {canvas, painter}, {canvas}, set(), set()
    for _ in range(4):
        below = set()
        for f in level:
            for t in _calls_in(img, *img.func_of(f)):
                try:
                    b, e = img.func_of(t)
                except PatchError:
                    continue
                if b != t or t in seen or e - b > 0x1000:
                    continue
                seen.add(t)
                below.add(t)
                ins = img.disasm(b, e)
                if e - b <= 0x300:
                    stores = {}                      # {register the glyph is in: the fields stored through it}
                    for y in ins:
                        m = re.match(r"(\w+) ptr \[(\w+) \+ (0x[0-9a-f]+)\], ", y.op_str) if y.mnemonic in ("mov", "movss") else None
                        if m and m[2] not in ("rbp", "rsp"):
                            stores.setdefault(m[2], set()).add((m[1], int(m[3], 16)))
                    if any(set(_GLYPH_FIELDS[size]) <= s for s in stores.values()):
                        makers.add(t)
                # The next glyph's x, copied: lea R, [glyphs + L]; for each: movss V, [R + a]; movss [R + b], V;
                # add R, size, where L + a is the next one's x (L + b: this one's room's end).
                for k, y in enumerate(ins):
                    m = re.fullmatch(r"(\w+), \[\w+ \+ (0x[0-9a-f]+)\]", y.op_str) if y.mnemonic == "lea" else None
                    if not m:
                        continue
                    near = [f"{z.mnemonic} {z.op_str}" for z in ins[k + 1:k + 16]]
                    if f"add {m[1]}, {size:#x}" not in near:
                        continue
                    at = rf"\[{m[1]}(?: ([+-]) (\w+))?\]"
                    for load, store in zip(near, near[1:]):
                        a = re.fullmatch(rf"movss (xmm\d+), dword ptr {at}", load)
                        s = re.fullmatch(rf"movss dword ptr {at}, {a[1]}", store) if a else None
                        if s and int(m[2], 16) + int((a[2] or "") + (a[3] or "0"), 0) == size + x_at:
                            rooms.add(int(m[2], 16) + int((s[1] or "") + (s[2] or "0"), 0))
        level = below
    _one(makers, "display name glyph maker")
    if rooms != {_GLYPH_ROOM[size]}:
        raise PatchError(f"display name glyphs: their room ends at {[hex(r) for r in sorted(rooms)]}, not at {_GLYPH_ROOM[size]:#x}")
    if not any(y.op_str.endswith(" + 0xa4]") and y.mnemonic == "movss" for y in img.disasm(*img.func_of(painter))[:60]):
        raise PatchError("display name painter: no font size at +0xa4")
    body = img.disasm(*img.func_of(canvas))
    sites = [k for k, y in enumerate(body) if y.mnemonic == "call" and y.op_str == hex(painter)]
    for k in sites:
        stores = [y.op_str for y in body[max(0, k - 16):k] if y.mnemonic == "mov"]
        if not all(any(o.startswith(f"qword ptr [rsp + {at:#x}], ") for o in stores) for at in (0x28, 0x40, 0x48)):
            raise PatchError("display name painter: its bounds, window and app are not where they were")


def _display_name_part(part, size=None):
    """Finder for one of _display_name_paint's functions, only on builds with `size`-byte glyphs if given
    (else refused: the runtime takes the layout from the painter's name, so no anchor rule may guess it)."""
    def find(img):
        found = _display_name_paint(img)
        if size and found["glyph_size"] != size:
            raise Refused(f"this build's styled names have {found['glyph_size']:#x}-byte glyphs, not {size:#x}")
        return found[part]
    return find


def _window_content_masks(img):
    """gpui Window: offset of its content mask stack's pointer (Vec<Bounds<Pixels>>: capacity 8 before, length
    8 after it), as the styled name painter pushes one: `mov I, [W + len]; cmp I, [W + cap]`, then the
    pointer loaded and the index scaled by 16. 0x2cd0 on 2.0.101321 and 2.0.101652, 0x2e68 on 2.0.101989."""
    import re
    ins = img.disasm(*img.func_of(_display_name_paint(img)["painter"]))
    found = set()
    for k, x in enumerate(ins[:-1]):
        a = re.fullmatch(r"(\w+), qword ptr \[(\w+) \+ (0x[0-9a-f]+)\]", x.op_str) if x.mnemonic == "mov" else None
        if not a or ins[k + 1].mnemonic != "cmp":
            continue
        length = int(a[3], 16)
        if length < 0x1000 or ins[k + 1].op_str != f"{a[1]}, qword ptr [{a[2]} + {length - 0x10:#x}]":
            continue
        after = ins[k + 2:k + 14]
        if any(y.mnemonic == "mov" and y.op_str.endswith(f" + {length - 8:#x}]") for y in after) and \
                any(y.mnemonic == "shl" and y.op_str.endswith(", 4") for y in after):
            found.add(length - 8)
    return _one(found, "content mask stack")


# mov L, [W + S + 8]; test L, L; je; mov P, [W + S]; mov r32, [P + L*8 - 8]; mov r32, [P + L*8 - 4]
_VIEW_STACK = rb"\x8b[\x80-\xbf]..\0\0[\x48-\x4d]\x85.(?:\x74.|\x0f\x84....)[\x48-\x4f]\x8b[\x80-\xbf]..\0\0[\x40-\x47]?\x8b"   # from the second byte on


def _view_stack_at(ins):
    """(S, whether it is Window::current_view) for the code above at the start of ins, or None."""
    import re
    if [x.mnemonic for x in ins[:6]] != ["mov", "test", "je", "mov", "mov", "mov"]:
        return None
    a = re.fullmatch(r"(\w+), qword ptr \[(\w+) \+ (0x[0-9a-f]+)\]", ins[0].op_str)
    if not a or ins[1].op_str != f"{a[1]}, {a[1]}":
        return None
    at = int(a[3], 16) - 8
    b = re.fullmatch(rf"(\w+), qword ptr \[{a[2]} \+ {at:#x}\]", ins[3].op_str)
    if not b or not 0x1000 <= at < 0x10000 or at % 8:
        return None
    halves = [h for k, x in zip((8, 4), ins[4:6])
              if (h := re.fullmatch(rf"(\w+), dword ptr \[{b[1]} \+ {a[1]}\*8 - {k}\]", x.op_str))]
    if len(halves) != 2:
        return None
    ends = [x.mnemonic for x in ins[6:8]]
    return at, a[2] == "rcx" and [h[1] for h in halves] == ["eax", "edx"] and (ends[:1] == ["ret"] or ends == ["add", "ret"])


def _window_view_stack(img):
    """gpui Window: offset of the pointer of the stack of views being drawn (Vec<EntityId>: capacity 8 before,
    length 8 after it, an id is two u32). Its last one is the view that paints right now: what App::notify
    (ui_app_notify) takes to have just that view painted again, for moving pictures behind a page.

    Window::current_view returns it, a function of 0x32 bytes, and is inlined in a few more places. All have to
    name the same place, and the function itself has to be among them. 0x2e38 on 2.0.102154 (PTB) and
    2.0.102170, 0x41d0 on Canary 2.0.102344."""
    import re
    found, getter = set(), False
    for m in re.finditer(_VIEW_STACK, _text_bytes(img), re.S):
        hit = _view_stack_at(_raw_disasm(img, img.text_rva + m.start() - 1, 0x30)[:8])
        if hit:
            found.add(hit[0])
            getter |= hit[1]
    at = _one(found, "stack of views being drawn")
    if not getter:
        raise PatchError(f"stack of views being drawn: no function returns the last one at {at:#x}")
    return at


# Elements above a message's text (runtime/ui/message_top.cpp). Phoenix builds a message's content
# with its node API (a tree of Rc node handles, see docs/ui-inject-research.md), not by returning
# GPUI elements, so the slot is a node child: a keyed element whose closure builds Cinder's tree.

def _smol_funcs(img, text):
    """Functions referencing an inline SmolStr static holding `text` (its first byte is the
    length, the bytes follow): the node API's keys ("reaction-bar-" ...) are written this way."""
    out = set()
    for s in img.strings(text):
        if s < 1 or img.data[img.rva_to_off(s - 1)] != len(text):
            continue
        for r in img.refs(s - 1):
            try:
                out.add(img.func_of(r)[0])
            except PatchError:
                pass
    return out


# movabs r64, 0x41b0000041800000: the message text's font sizes 16.0 and 22.0 as one immediate
_TEXT_SIZES = bytes.fromhex("000080410000b041")


def _message_text(img):
    """{"fn", "id"}: msg_text_build(parent node, &env) -> node, which adds a message's text (and what
    follows it) to the content column under the author's header (ui/message_top.cpp), and where
    MessageContentProps, at env + 8, has the message's id.

    There is one function that starts with `mov rax, [env]; cmp byte ptr [rax], 0; je` (nothing to
    show), sets the text's font sizes 16 and 22 as one immediate and 14 as another, and hands the
    message's id on: `mov rdx, qword ptr [props + ID]` before a call. Until 2.0.101652 the message body
    builder ("age-verification-retry") called it; on 2.0.101989 that was split up, so it is not asked
    here. 0x6baa7f2 on 2.0.101321, 0x6fdcfb6 on 2.0.101652 (id at +0x1f8 on all)."""
    cache = img.__dict__.setdefault("_message_text", {})
    if cache:
        return cache
    starts = set()
    for m in re.finditer(re.escape(_TEXT_SIZES), _text_bytes(img)):
        try:
            starts.add(img.func_of(img.text_rva + m.start()))
        except PatchError:
            pass
    hits = set()
    for b, e in starts:
        ins = img.disasm(b, e)
        ops = [(x.mnemonic, x.op_str) for x in ins]
        k = next((k for k, o in enumerate(ops[:20]) if o == ("mov", "rax, qword ptr [rdx]")), None)
        if k is None or ops[k + 1] != ("cmp", "byte ptr [rax], 0") or ops[k + 2][0] != "je" \
                or not any(m == "mov" and o.startswith("dword ptr [") and o.endswith(", 0x41600000") for m, o in ops):
            continue
        ids = _handed_on(ins, _props_of_env(ins))
        if len(ids) == 1:
            hits.add((b, ids.pop()))
    fn, at = _one(hits, "msg_text_build")
    # message_top.cpp passes on the four in registers. A fifth would be read from Cinder's stack.
    if _stack_args(img, fn) != 4:
        raise PatchError(f"msg_text_build: {fn:#x} reads more than the registers' arguments ({_stack_args(img, fn)})")
    cache.update(fn=fn, id=at)
    return cache


def _props_of_env(ins):
    """{(k, reg)}: where a function loads env's second qword, the props, into a register: from a copy of
    env + 8 it made in its frame, 16 bytes at a time (2.0.101652) or with rep movsq (2.0.101989)."""
    slots, vec, out = {"[rdx + 8]"}, set(), set()
    for k, x in enumerate(ins[:60]):
        dst, _, src = x.op_str.partition(", ")
        if x.mnemonic in ("movups", "movaps"):
            if src == "xmmword ptr [rdx + 8]":
                vec.add(dst)
            elif src in vec:
                slots.add(dst.partition("ptr ")[2])
            else:
                vec.discard(dst)
        elif x.mnemonic == "rep movsq":
            before = [(y.mnemonic, y.op_str) for y in ins[max(0, k - 8):k]]
            to = next((m[1] for op, o in before if op == "mov" and (m := re.match(r"rdi, (\w+)$", o))), None)
            if ("add", "rdx, 8") in before and ("mov", "rsi, rdx") in before and to:
                slots |= {f"[{to}]"} | {o.partition(", ")[2] for op, o in before if op == "lea" and o.startswith(to + ", ")}
        elif x.mnemonic == "mov" and src.startswith("qword ptr ") and src[len("qword ptr "):] in slots:
            out.add((k, dst))
    return out


def _handed_on(ins, props):
    """{offset}: the qwords far into the props that go to a call as its second argument, `mov rdx, qword
    ptr [props + N]` with nothing writing rdx or the props' register before the call. Jumps on the way
    only skip ahead, to the call at the latest (2.0.102307 sets the third argument in two branches)."""
    out = set()
    for start, reg in props:
        for k in range(start + 1, len(ins)):
            dst, _, src = ins[k].op_str.partition(", ")
            if dst == reg and ins[k].mnemonic not in ("cmp", "test", "push"):
                break
            m = re.match(rf"qword ptr \[{reg} \+ (0x[0-9a-f]{{3}})\]$", src)
            if ins[k].mnemonic != "mov" or dst != "rdx" or not m:
                continue
            joined = 0   # how far the jumps on the way lead
            for y in ins[k + 1:k + 40]:
                if y.mnemonic == "call" and joined <= y.address:
                    out.add(int(m[1], 16))
                if y.mnemonic in ("call", "ret") or y.op_str.partition(", ")[0] in ("rdx", "edx", "dl"):
                    break
                if y.mnemonic.startswith("j"):
                    to = int(y.op_str, 16) if y.op_str.startswith("0x") else 0
                    if to <= y.address:
                        break
                    joined = max(joined, to)
    return out


def sym_msg_text_build(img):
    return _message_text(img)["fn"]


DERIVED_FIELDS["content_props_message_id"] = lambda img: _message_text(img)["id"]


def _node_api(img):
    """The node API calls around the reaction bar's keyed element (0x69517e4 on 2.0.101321,
    0x71828e4 on 2.0.101652, the one function with the key "reaction-bar-"):

        node = new_node(); box = alloc(8, 8); *box = node; block = {5, box}
        wrapper(&out, &key, &env, &block)      // Rc::new(env), then keyed_element(...)
        add_cached(bar, &out)

    found by shape, not position (2.0.101652 added a memcpy, a stub call and a raw alloc):
    new_node is the call whose result is stored into the box, the wrapper is the first call after
    `mov qword ptr [r], 5`, add_cached the call after it, keyed_element the wrapper's call that
    takes the closure vtable (`lea r9, [rip + vtable]` just before it)."""
    if "_node_api" in img.__dict__:
        return img._node_api
    fs = _smol_funcs(img, "reaction-bar-")
    if len(fs) != 1:
        raise PatchError(f"node api: expected 1 reaction bar builder, found {len(fs)}")
    f = fs.pop()
    b, e = img.func_of(f)
    keys = {s - 1 for s in img.strings("reaction-bar-")}
    ins = img.disasm(b, e)
    start = next((i for i, x in enumerate(ins) if x.mnemonic == "lea" and rip_target(x) in keys), None)
    if start is None:
        raise PatchError("node api: reaction bar key not found")
    new_node = wrapper = add_cached = None
    from_call, last_call, five = {}, None, False
    for x in ins[start:start + 120]:
        if x.mnemonic == "call" and x.op_str.startswith("0x"):
            t = int(x.op_str, 16)
            if five and wrapper is None:
                wrapper = t
            elif wrapper is not None:
                add_cached = t
                break
            last_call = t
            continue
        if x.mnemonic == "mov" and x.op_str.endswith(", rax") and last_call is not None and "[" not in x.op_str:
            from_call[x.op_str.split(",")[0]] = last_call
        elif x.mnemonic == "mov" and x.op_str.startswith("qword ptr [rax], "):
            new_node = from_call.get(x.op_str.split(", ")[1])
        elif x.mnemonic == "mov" and x.op_str.startswith("qword ptr [r") and x.op_str.endswith("], 5"):
            five = True
        last_call = None if x.mnemonic not in ("mov", "nop") else last_call
    if not (new_node and wrapper and add_cached):
        raise PatchError(f"node api: shape not found (new_node {new_node}, wrapper {wrapper}, add_cached {add_cached})")
    keyed, vt = set(), False
    for x in img.disasm(*img.func_of(wrapper)):
        if x.mnemonic == "lea" and x.op_str.startswith("r9, [rip"):
            vt = True
        elif x.mnemonic == "call" and x.op_str.startswith("0x"):
            if vt:
                keyed.add(int(x.op_str, 16))
            vt = False
    keyed = _one(keyed, "node api: keyed element call in its wrapper")
    if len(_callers(img, keyed)) < 10 or len(_callers(img, add_cached)) < 50 or len(_call_sites(img, new_node)) < 500:
        raise PatchError("node api: a found call is not as widely used as the node API is")
    # message_top.cpp makes the block and the element itself, in buffers of 0x200 and 0x400 bytes.
    sizes = {"block": _moved_bytes(img, keyed), "element": _moved_bytes(img, add_cached)}
    if sizes["block"] > 0x200 or sizes["element"] > 0x400:
        raise PatchError(f"node api: the block has {sizes['block']:#x} bytes and the element {sizes['element']:#x}, "
                         "more than message_top.cpp has room for")
    img._node_api_sizes = sizes
    img._node_api = {"new_node": new_node, "add_cached": add_cached, "keyed_element": keyed}
    return img._node_api


def _node_sizes(img):
    """{"block", "element"}: how many bytes keyed_element and add_cached move out of what they are given."""
    _node_api(img)
    return img._node_api_sizes


def _moved_bytes(img, fn, below=False):
    """The size of the one large struct a small function moves: `mov r8d, N; ..; call memcpy`, or
    `mov ecx, N; ..; rep movsb` (movsq: N times 8). 2.0.101321's add_cached has its first call do it."""
    ins, sizes = img.disasm(*img.func_of(fn)), set()
    for k, x in enumerate(ins):
        m = re.match(r"(r8d|ecx), (0x[0-9a-f]+)$", x.op_str) if x.mnemonic == "mov" else None
        if not m:
            continue
        move = next((y.mnemonic for y in ins[k + 1:k + 8] if y.mnemonic == "call" or y.mnemonic.startswith("rep movs")), "")
        n = int(m[2], 16)
        if (m[1] == "r8d") == (move == "call") and move:
            n *= 8 if move == "rep movsq" else 1
            if n >= 0x80:
                sizes.add(n)
    first = next((int(x.op_str, 16) for x in ins if x.mnemonic == "call" and x.op_str.startswith("0x")), None)
    if not sizes and first is not None and not below:
        return _moved_bytes(img, first, below=True)
    return _one(sizes, f"node api: the size {fn:#x} moves")


_APP_API_CHAT =("external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/"
                 "discord-desktop-app-api/src\\chat.rs")
_PANE_NAME = "discord_desktop_chat::chat::pane::ChatPaneView"


def _click_handlers(img):
    """The chat pane's Edit and Reply message commands (runtime/ui/click_actions.cpp): each
    updates the ChatPaneView entity (its type name passed with length 0x2e) with a boxed closure
    whose call function starts editing or replying in app-api chat.rs, with a bool argument in dl:
    1 for edit, 0 for reply. On 2.0.101321 the closure goes through a modifiers wrapper and a thunk;
    on 2.0.101652 the wrapper is inlined, so the chat.rs function is searched up to 3 calls deep."""
    import re
    cache = img.__dict__.setdefault("_click_handlers", {})
    if cache:
        return cache
    targets = _location_funcs_any(img, _APP_API_CHAT)
    reach_memo = {}

    def reaches(f, depth):
        if f in targets:
            return True
        if depth == 0:
            return False
        key = (f, depth)
        if key in reach_memo:
            return reach_memo[key]
        reach_memo[key] = False
        try:
            b, e = img.func_of(f)
        except PatchError:
            return False
        ok = e - b <= 0x300 and any(reaches(t, depth - 1) for t in _calls_in(img, b, e))
        reach_memo[key] = ok
        return ok

    def flag(callfn):
        b, e = img.func_of(callfn)
        ins = img.disasm(b, e)
        for i, x in enumerate(ins):
            if x.mnemonic != "call" or not x.op_str.startswith("0x") or not reaches(int(x.op_str, 16), 2):
                continue
            for y in reversed(ins[max(0, i - 10):i]):
                t = f"{y.mnemonic} {y.op_str}"
                if y.mnemonic == "call":
                    break
                if t in ("mov dl, 1", "mov edx, 1"):
                    return 1
                if t in ("xor edx, edx", "xor dl, dl", "mov dl, 0"):
                    return 0
                if re.match(r"\w+ (rdx|edx|dx|dl),", t):
                    break
            return None
        return None

    found = {0: set(), 1: set()}
    for srva in img.strings(_PANE_NAME):
        for site in img.refs(srva):
            try:
                b, e = img.func_of(site)
            except PatchError:
                continue
            if not 0x100 <= e - b <= 0x200:
                continue
            for x in img.disasm(b, e):
                m = re.match(r"lea r\w+, \[rip \+ (0x[0-9a-f]+)\]", f"{x.mnemonic} {x.op_str}")
                if not m:
                    continue
                vt = x.address + x.size + int(m.group(1), 16)
                try:
                    q = struct.unpack("<5Q", bytes(img.data[img.rva_to_off(vt):img.rva_to_off(vt) + 40]))
                except Exception:
                    continue
                if q[0] != 0 or q[2] != 8 or q[4] <= img.base:
                    continue
                try:
                    f = flag(q[4] - img.base)
                except PatchError:
                    continue
                if f is not None:
                    found[f].add(b)
    if len(found[1]) != 1 or len(found[0]) != 1:
        raise PatchError(f"message commands: {len(found[1])} edit, {len(found[0])} reply")
    cache["edit"], cache["reply"] = found[1].pop(), found[0].pop()
    return cache


def sym_workspace_lookup(img):
    """Phoenix's Workspace lookup (handle -> Option<Entity<Workspace>>, runtime/ui/modal.cpp): a small
    function that first upgrades the handle with gpui's entity upgrade (the first call of the Edit
    command, _click_handlers) and then compares the TypeId with pcmpeqb. Of those, it is the one
    every workspace action calls: 144 callers on 2.0.101321 and 146 on 2.0.101652, the next 4."""
    edit = _click_handlers(img)["edit"]
    upgrade = _calls_in(img, edit, img.func_of(edit)[1])[0]
    d = _text_bytes(img)
    if img._funcs is None:
        img._build_funcs()
    begs, ends = img._funcs
    hits = []
    for b, e in zip(begs.tolist(), ends.tolist()):
        if not 0x50 <= e - b <= 0xb0:
            continue
        w = bytes(d[b - img.text_rva:b - img.text_rva + 0x60])
        j = w.find(b"\x66\x0f\x74\x05")              # pcmpeqb xmm0, [rip + disp32]
        k = w.find(b"\xe8", 0, j) if j > 0 else -1
        if 0 <= k <= 0x20 and b + k + 5 + int.from_bytes(w[k + 1:k + 5], "little", signed=True) == upgrade:
            hits.append(b)
    ranked = sorted(((len(_call_sites(img, b)), b) for b in hits), reverse=True)
    if not ranked or ranked[0][0] < 20 or (len(ranked) > 1 and ranked[0][0] < 4 * ranked[1][0]):
        raise PatchError(f"workspace lookup: callers {[n for n, _ in ranked[:3]]}")
    return ranked[0][1]


def sym_deep_link_open(img):
    """Phoenix's handler for a discord:// link the OS hands it (runtime/ui/navigate.cpp):
    open(const u8* url, usize len, App*). It resolves the active window from App and passes the link
    to the dispatcher, the one function logging "deep link: nothing in the app". The launch handler
    (the function with "a background launch: the app stays") and the open-URLs callback call it once
    per URL. Found as the dispatcher's caller that the launch handler calls (one on 2.0.101989)."""
    disp = _string_funcs(img, "deep link: nothing in the app")
    if len(disp) != 1:
        raise PatchError(f"deep link dispatcher: {len(disp)} functions")
    disp = next(iter(disp))
    launch = _string_funcs(img, "a background launch: the app stays")
    if not launch:
        raise PatchError("deep link: no launch handler")
    called = set()
    for b in launch:
        called.update(_calls_in(img, b, img.func_of(b)[1]))
    hits = sorted(c for c in _callers(img, disp) if c in called)
    if len(hits) != 1:
        raise PatchError(f"deep link open: {[hex(h) for h in hits]}")
    b, e = img.func_of(hits[0])
    if e - b > 0x200 or disp not in _calls_in(img, b, e):
        raise PatchError(f"deep link open: {b:#x} ({e - b:#x} bytes) is not the dispatcher's wrapper")
    return b


def sym_ui_field_state_new(img):
    """App::new::<FieldState> with FieldState::new(window, cx) as its closure: (out, app, window),
    returns Entity<FieldState> (native text fields, modal backing entities). Every App::new::<FieldState>
    calls one small helper naming "mana_gpui::field_state::FieldState" (the most-called function that
    names it: 230 callers on 2.0.101321, 218 on 2.0.101652). Its standalone callers are copies of a
    few closures; those of the plain FieldState::new make the fewest calls (the others add an initial
    value). Calls are counted direct and indirect: canary 2.0.102155 has closures that make one of
    their 11 calls through a pointer, which counting direct calls only took for the plain one.
    Of the closures with the fewest calls (30 on 2.0.102155, 28 on 2.0.102154) each calls one
    constructor that the others don't all call: FieldState::new is the one most called of these, at
    least 3 times the next (152 callers against 43 on 2.0.102155, 158 against 45 on 2.0.102154), else
    the build is refused. Its closures must be one code, and of them the most called copy is taken.
    The lead is no proof by itself (it is counted among those closures only), so the constructor must
    also be what FieldState::new is: a small wrapper that calls the builder with the flag 0 (`xor edx,
    edx`); the other wrapper around the same builder passes 1 (`mov dl, 1`)."""
    name = "mana_gpui::field_state::FieldState"
    named = set()
    for s in img.strings(name):
        for r in img.refs(s):
            try:
                named.add(img.func_of(r))
            except PatchError:
                pass
    small = [b for b, e in named if 0x50 <= e - b <= 0xc0]
    if not small:
        raise PatchError("field_state_new: no FieldState helper")
    helper = max(small, key=lambda b: len(_call_sites(img, b)))
    copies = {}
    for c in _call_sites(img, helper):
        b, e = img.func_of(c)
        if 0x150 <= e - b <= 0x400 and b not in copies:
            calls = [x for x in img.disasm(b, e) if x.mnemonic == "call"]
            copies[b] = (len(calls), [int(x.op_str, 16) for x in calls if x.op_str.startswith("0x")])
    if not copies:
        raise PatchError("field_state_new: no App::new::<FieldState> copies")
    fewest = min(n for n, _ in copies.values())
    tied = {b: t for b, (n, t) in copies.items() if n == fewest}
    common = set.intersection(*(set(t) for t in tied.values()))
    by_new = {}
    for b, t in tied.items():
        own = set(t) - common
        if len(own) > 1:
            raise PatchError(f"field_state_new: closure {b:#x} calls {len(own)} functions the others don't")
        if own:                       # none: its constructor is called through a pointer, not FieldState::new
            by_new.setdefault(own.pop(), []).append(b)
    ranked = sorted(((len(_call_sites(img, f)), f) for f in by_new), reverse=True)
    if len(ranked) > 1 and ranked[0][0] < 3 * ranked[1][0]:
        raise PatchError(f"field_state_new: no clear FieldState::new: constructors with {ranked[0][0]} and "
                         f"{ranked[1][0]} callers")
    if not ranked:
        raise PatchError("field_state_new: no closure calls a constructor directly")
    flag = _field_state_flag(img, ranked[0][1])
    if flag != 0:
        raise PatchError(f"field_state_new: the most called constructor {ranked[0][1]:#x} passes {flag}, "
                         "FieldState::new passes 0")
    closures = by_new[ranked[0][1]]
    if len(closures) > 1 and not same_code(img, closures) and \
            not all(_same_but_for_copies(img, closures[0], c) for c in closures[1:]):
        raise PatchError(f"field_state_new: the {len(closures)} closures calling FieldState::new are different code")
    best = max(closures, key=lambda b: (len(_call_sites(img, b)), b))
    n = len(_call_sites(img, best))
    if n < 3 or _stack_args(img, best) != 4:
        raise PatchError(f"field_state_new: best copy has {n} callers")
    return best


_RDX = {"rdx", "edx", "dx", "dl", "dh"}


def _field_state_flag(img, f):
    """The flag a FieldState constructor passes its builder: a wrapper of at most 0x40 bytes with one
    call, before which the last write to rdx is `xor r32, r32` (0) or `mov r, imm` (the value). Any
    other shape, or another write to rdx, is refused."""
    b, e = img.func_of(f)
    if e - b > 0x40:
        raise PatchError(f"field_state_new: constructor {f:#x} is {e - b:#x} bytes, not a wrapper")
    ins = img.disasm(b, e)
    calls = [i for i, x in enumerate(ins) if x.mnemonic == "call"]
    if len(calls) != 1 or not ins[calls[0]].op_str.startswith("0x") or ins[-1].mnemonic != "ret" or \
            any(x.mnemonic.startswith("j") for x in ins):
        raise PatchError(f"field_state_new: constructor {f:#x} is not a wrapper with one call")
    for x in reversed(ins[:calls[0]]):
        ops = [o.strip() for o in x.op_str.split(",")]
        if not ops or ops[0] not in _RDX or x.mnemonic in ("cmp", "test", "push"):
            continue
        if x.mnemonic == "xor" and len(ops) == 2 and ops[1] == ops[0] and ops[0] == "edx":
            return 0
        if x.mnemonic == "mov" and len(ops) == 2 and ops[0] in ("edx", "dl"):
            try:
                return int(ops[1], 0)
            except ValueError:
                pass
        raise PatchError(f"field_state_new: constructor {f:#x} sets its flag with `{x.mnemonic} {x.op_str}`")
    raise PatchError(f"field_state_new: constructor {f:#x} passes no flag")


def _same_but_for_copies(img, a, b):
    """True if the functions a and b are the same instructions with the same targets, where only a constant
    loaded into an xmm register may sit elsewhere, with the same 16 bytes. same_code looks at 16 bytes from
    8 bytes into a constant, so past the end of one of 16: canary 2.0.102307 gave each closure of FieldState
    its own copy of the TypeId, with something else behind it."""
    import re
    one, two = (list(img.disasm(*img.func_of(f))) for f in (a, b))
    if len(one) != len(two):
        return False
    rip = r"\[rip [+-] (0x[0-9a-f]+|\d+)\]"
    for x, y in zip(one, two):
        if x.mnemonic != y.mnemonic or x.address - a != y.address - b:
            return False
        if (x.mnemonic[0] == "j" or x.mnemonic == "call") and x.op_str.startswith("0x") and y.op_str.startswith("0x"):
            s, t = int(x.op_str, 16), int(y.op_str, 16)
            if s != t and s - a != t - b:
                return False
            continue
        if re.sub(rip, "[rip]", x.op_str) != re.sub(rip, "[rip]", y.op_str):
            return False
        if "[rip " not in x.op_str:
            continue
        s, t = rip_target(x), rip_target(y)
        if s == t:
            continue
        if not re.match(r"xmm\d+, xmmword ptr \[rip ", x.op_str):
            return False
        s, t = img.rva_to_off(s), img.rva_to_off(t)
        if bytes(img.data[s:s + 16]) != bytes(img.data[t:t + 16]):
            return False
    return True


def _same_but_one_call(img, a, b, old, new):
    """True if the functions a and b are the same instructions, where a calls `old` and b calls `new` instead."""
    import re
    one, two = (list(img.disasm(*img.func_of(f))) for f in (a, b))
    if len(one) != len(two):
        return False
    swapped = 0
    for x, y in zip(one, two):
        if x.mnemonic != y.mnemonic or x.address - a != y.address - b:
            return False
        if x.mnemonic[0] == "j" or x.mnemonic == "call":
            if x.op_str.startswith("0x") and y.op_str.startswith("0x"):
                s, t = int(x.op_str, 16), int(y.op_str, 16)
                if (s, t) == (old, new):
                    swapped += 1
                elif s != t and s - a != t - b:
                    return False
                continue
        rip = r"\[rip [+-] (0x[0-9a-f]+|\d+)\]"
        if re.sub(rip, "[rip]", x.op_str) != re.sub(rip, "[rip]", y.op_str):
            return False
    return swapped == 1


def sym_ui_field_state_new_multi(img):
    """ui_field_state_new for a field of several lines: (out, app, window), the same App::new closure, with the
    other small wrapper around FieldState's builder, the one that passes 1 (_field_state_flag). Only a closure
    that is ui_field_state_new instruction by instruction but for that one call is taken: the others also set a
    first value, a limit or the like from what their caller holds."""
    single = _symbol_any(img, "ui_field_state_new")

    def calls(f):
        return [int(x.op_str, 16) for x in img.disasm(*img.func_of(f)) if x.mnemonic == "call" and x.op_str.startswith("0x")]

    def flag(f):
        try:
            return _field_state_flag(img, f)
        except PatchError:
            return None

    new = _one({t for t in calls(single) if flag(t) == 0}, "field_state_new_multi: FieldState::new")
    builder = calls(new)[0]
    wrappers = {img.func_of(c)[0] for c in _call_sites(img, builder)}
    multi = _one({w for w in wrappers if flag(w) == 1}, "field_state_new_multi: the constructor that passes 1")
    copies = {f for f in {img.func_of(c)[0] for c in _call_sites(img, multi)} if _same_but_one_call(img, single, f, new, multi)}
    if not copies:
        raise PatchError("field_state_new_multi: no closure is ui_field_state_new with the other constructor")
    return max(copies, key=lambda f: (len(_call_sites(img, f)), f))


_RICH_TEXT_STATE = "mana_gpui::components::rich_text::state::RichTextState"


def _names_rich_text_state(img, f, limit=0x600):
    rts = img.__dict__.get("_rts_strings")
    if rts is None:
        rts = img.__dict__["_rts_strings"] = set(img.strings(_RICH_TEXT_STATE))
    try:
        b, e = img.func_of(f)
    except PatchError:
        return False
    if e - b > limit:
        return False
    return any(x.mnemonic == "lea" and "rip" in x.op_str and rip_target(x) in rts for x in img.disasm(b, e))


def _field_state_new_any(img):
    try:
        return pattern_copies(img, "ui_field_state_new")[0]
    except PatchError:
        return sym_ui_field_state_new(img)


def sym_ui_field_set_value_call(img):
    """Discord's FieldState::set_value closure (call_mut; runtime/ui/native_page.cpp finds its vtable
    from it). Closures that take their String (`or`/`mov qword [reg], -1`), check FieldState's TypeId
    (the 16-byte constant field_state_new loads: the same on 2.0.101321 and 2.0.101652) and call a
    RichTextState setter. FieldState::set_value is the setter with more than one caller (3 on both
    builds, 0x270/0x2fa bytes); of its closures the smallest is the plain one (0xe8/0xeb)."""
    import re
    fsn = _field_state_new_any(img)
    tid = None
    for x in img.disasm(fsn, img.func_of(fsn)[1]):
        if x.mnemonic.startswith("mov") and "xmm" in x.op_str and "rip" in x.op_str:
            t = rip_target(x)
            tid = bytes(img.data[img.rva_to_off(t):img.rva_to_off(t) + 16])
    if tid is None:
        raise PatchError("set_value closure: FieldState TypeId not found in field_state_new")
    d = _text_bytes(img)
    if img._funcs is None:
        img._build_funcs()
    begs, ends = img._funcs
    found = []
    for b, e in zip(begs.tolist(), ends.tolist()):
        if not 0xa0 <= e - b <= 0x160:
            continue
        w = bytes(d[b - img.text_rva:e - img.text_rva])
        if not re.search(rb"\x48\x83[\x08-\x0f]\xff|\x48\xc7[\x00-\x07]\xff\xff\xff\xff", w[:0x50]):
            continue
        j = w.find(b"\x66\x0f\x74\x05")                 # pcmpeqb xmm0, [rip + disp32]
        if j < 0:
            continue
        c = b + j + 8 + int.from_bytes(w[j + 4:j + 8], "little", signed=True)
        if bytes(img.data[img.rva_to_off(c):img.rva_to_off(c) + 16]) != tid:
            continue
        for t in _calls_in(img, b, e):
            try:
                tb, te = img.func_of(t)
            except PatchError:
                continue
            if te - tb >= 0x180 and _names_rich_text_state(img, t) and len(_call_sites(img, t)) >= 2:
                found.append((e - b, b))
                break
    if not found:
        raise PatchError("set_value closure: none found")
    return min(found)[1]


_REG32 = {f"e{r}": f"r{r}" for r in ("ax", "bx", "cx", "dx", "si", "di", "bp", "sp")}
_REG_LOW = {**{f"{r}l": f"r{r}x" for r in "abcd"}, **{f"{r}h": f"r{r}x" for r in "abcd"}, **{f"{r}x": f"r{r}x" for r in "abcd"},
            **{r: f"r{r}" for r in ("si", "di", "bp", "sp")}, **{f"{r}l": f"r{r}" for r in ("si", "di", "bp", "sp")}}
_REG32_OF = {**{v: k for k, v in _REG32.items()}, **{f"r{n}": f"r{n}d" for n in range(8, 16)}}
_PTR_SIZE = {"zmmword": 64, "ymmword": 32, "xmmword": 16, "qword": 8, "dword": 4, "word": 2, "byte": 1}


def _reg64(name):
    """The 64-bit register a register's name is (a part of)."""
    m = re.fullmatch(r"(r\d+)[dwb]?", name)
    return m[1] if m else _REG32.get(name) or _REG_LOW.get(name) or name


def _set_value_reads(img, call):
    """How many bytes the set_value closure (call_mut: env in rcx) reads of the Option<String> its env points
    to first. It moves the value out (`mov qword [reg], -1`) and may copy a field behind the String (2.0.102180
    does, and never uses it). Every register that points into the env or the value is followed, over copies and
    jumps, to the end of the function. Where one goes out of sight (stored, handed to a call, used as an index),
    what is read can't be known: refused."""
    def lost(x):
        return PatchError(f"set_value closure: can't follow its value at {x.address:#x} ({x.mnemonic} {x.op_str})")

    def join(a, b, x):
        if any(a[r] != b[r] for r in a.keys() & b.keys()):
            raise lost(x)
        return {**a, **b}

    held, later, end = {"rcx": ("env", 0)}, {}, 0   # held: {register: (what it points into, how far)}
    for x in img.disasm(call, img.func_of(call)[1]):
        if x.address in later:
            held = join(held, later.pop(x.address), x)
        if x.mnemonic in ("ret", "ud2", "int3"):
            held = {}
            continue
        if x.mnemonic.startswith("j"):
            if held:
                to = int(x.op_str, 16) if re.fullmatch(r"0x[0-9a-f]+", x.op_str) else 0
                if to <= x.address:
                    raise lost(x)
                later[to] = join(later.get(to, {}), held, x)
            if x.mnemonic == "jmp":
                held = {}
            continue
        ops = [o.strip() for o in x.op_str.split(",")] if x.op_str else []
        into = None   # what the instruction loads or computes from a followed register
        for o in ops:
            m = re.fullmatch(r"(?:(\w+) ptr )?(?:\w+:)?\[(.*)\]", o)
            at = [r for r in map(_reg64, re.findall(r"[a-z]\w*", m[2])) if r in held] if m else []
            if not at:
                continue
            f = re.fullmatch(r"(\w+)(?: ([+-]) (0x[0-9a-f]+|\d+))?", m[2])
            if not f or x.mnemonic.startswith("rep"):
                raise lost(x)
            what, far = held[at[0]]
            far += int((f[2] or "+") + (f[3] or "0"), 0)
            if x.mnemonic == "lea":
                into = (what, far)
                continue
            if m[1] not in _PTR_SIZE or far < 0:
                raise lost(x)
            if what == "value":
                end = max(end, far + _PTR_SIZE[m[1]])
            elif far == 0:
                if x.mnemonic != "mov" or m[1] != "qword" or o != ops[-1] or _reg64(ops[0]) != ops[0]:
                    raise lost(x)
                into = ("value", 0)
        if x.mnemonic == "call":
            if any(r in held for r in ("rcx", "rdx", "r8", "r9")) or any(_reg64(o) in held for o in ops):
                raise lost(x)
            held = {r: v for r, v in held.items() if r not in ("rax", "r10", "r11")}
            continue
        used = [o for o in ops if _reg64(o) in held]
        if x.mnemonic in ("test", "cmp"):
            continue
        writes = x.mnemonic in ("mov", "movabs", "movzx", "movsx", "movsxd", "movq", "movd", "lea", "pop")
        if x.mnemonic == "xor" and len(ops) == 2 and ops[0] == ops[1]:
            writes, used = True, []
        if x.mnemonic == "mov" and len(ops) == 2 and ops[1] in held and ops[0] == _reg64(ops[0]) and "[" not in ops[0]:
            into, used = held[ops[1]], []
        if writes and used == ops[:1]:
            used = []
        if used:
            raise lost(x)
        if writes and "[" not in ops[0]:
            to = _reg64(ops[0])
            if to in held and ops[0] not in (to, _REG32_OF.get(to)):
                raise lost(x)   # a part of the register only
            held.pop(to, None)
            if into:
                held[to] = into
        elif into:
            raise lost(x)
    if later:
        raise PatchError("set_value closure: it goes on in another function with its value")
    if not end:
        raise PatchError("set_value closure: it does not take its value from the start of its env")
    return end


_FIELD_STATE = "mana_gpui::field_state::FieldState"


def sym_ui_update_entity(img):
    """App::update_entity (dyn), proven by Discord's own calls: it passes FieldState's type name (r8, r9 its
    length), and on the stack an env and an FnMut vtable {drop, size, align 8, call_once, call_mut}, which is
    how runtime/ui/native_page.cpp calls it. The function itself counts updates in the App (rcx) and reads the
    entity's id pair (rdx). 2.0.101989: 0xb927da0, 2.0.102180: 0xbc87c50 (its inner function is built in)."""
    from collections import Counter
    lo, hi = img.text_rva, img.text_rva + len(_text_bytes(img))
    where = {}
    for s in img.strings(_FIELD_STATE):
        for r in img.refs(s):
            try:
                b, e = img.func_of(r)
            except PatchError:
                continue
            if e - b <= 0x2000:
                where.setdefault((b, e), set()).add(r)
    votes = Counter()
    for (b, e), refs in where.items():
        ins = list(img.disasm(b, e))
        for i, x in enumerate(ins):
            if x.address not in refs or x.mnemonic != "lea" or not x.op_str.startswith("r8, "):
                continue
            k = next((j for j in range(i, min(i + 10, len(ins))) if ins[j].mnemonic == "call"), None)
            if k is None or not ins[k].op_str.startswith("0x"):
                continue
            regs, slots, length = {}, {}, None
            for y in ins[max(0, i - 24):k]:
                if y.mnemonic == "call":
                    regs, slots, length = {}, {}, None
                elif m := re.match(r"qword ptr \[rsp \+ (0x20|0x28)\], (r\w+)$", y.op_str) if y.mnemonic == "mov" else None:
                    slots[m[1]] = regs.get(m[2], 0)
                elif y.op_str == f"r9d, {len(_FIELD_STATE):#x}":
                    length = True
                elif m := re.match(r"(r\w+), ", y.op_str):
                    regs[m[1]] = rip_target(y) if y.mnemonic == "lea" and "rip" in y.op_str else 0
            vt = slots.get("0x28")
            if not length or not vt or "0x20" not in slots:
                continue
            try:
                q = struct.unpack_from("<5Q", img.data, img.rva_to_off(vt))
            except (PatchError, struct.error):
                continue
            if q[2] == 8 and q[1] % 8 == 0 and q[1] <= 0x400 and all(lo <= a - img.base < hi for a in q[3:]):
                votes[int(ins[k].op_str, 16)] += 1
    if len(votes) != 1 or max(votes.values()) < 5:
        raise PatchError(f"update_entity: Discord's calls for a FieldState go to {[(hex(t), n) for t, n in votes.most_common(4)]}")
    f = next(iter(votes))
    ops = [(x.mnemonic, x.op_str) for x in img.disasm(f, f + 0x60)]
    if _stack_args(img, f) != 6 or not any(m == "inc" and re.match(r"qword ptr \[rcx \+ ", o) for m, o in ops) \
            or not any(re.search(r"dword ptr \[rdx \+ 4\]$", o) for _, o in ops):
        raise PatchError(f"update_entity: {f:#x} does not take (app, entity, name, length, env, vtable)")
    return f


def sym_ui_field_state_text(img):
    """FieldState's text: its pattern also fits a second function on 2.0.101652; the right one
    names RichTextState (and reads it from the entity map)."""
    spec = PATTERNS["ui_field_state_text"]
    pat = spec if isinstance(spec, str) else spec["pattern"]
    hits = [h for h in find_pattern(img, pat, limit=16) if _names_rich_text_state(img, h)]
    if len(hits) != 1:
        raise PatchError(f"field_state_text: {len(hits)} hits name RichTextState")
    return hits[0]


_DESKTOP_SRC = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/"


def _crate_location_funcs(img, crate, path):
    """Functions with a panic Location in <crate>/src/<path> (any line)."""
    return _location_funcs_any(img, _DESKTOP_SRC + crate + "/src\\" + path.replace("/", "\\"))


def _string_funcs(img, text):
    """Functions referencing a string that starts with `text` (leaf functions are skipped)."""
    out = set()
    for s in img.strings(text):
        for r in img.refs(s):
            try:
                out.add(img.func_of(r)[0])
            except PatchError:
                pass
    return out


# Plugin element sites (runtime/ui/ui_inject.cpp): each is the one function with both a panic
# Location in its source file(s) and one of its own strings (unique on 2.0.101321 and 2.0.101652).
_UI_SITES = {
    "ui_site_rail_item": ([("discord-desktop-guild-rail", "rail.rs"), ("discord-desktop-guild-rail", "rail/items.rs"),
                           ("discord-desktop-guild-rail", "rail/pending.rs")], "rail-home"),
    # Only where the panel is still discord-desktop's ui/user_panel.rs. On 2.0.101989 (and Linux
    # 2.0.101686) it moved to discord-desktop-workspace's frame_regions/user_panel.rs, an absolutely
    # placed frame region: wrapping it moved the panel up and put the slot over the server list, so
    # those builds get no account panel site (see LINUX_UI_SITES).
    "ui_site_account_panel": ([("discord-desktop", "ui/user_panel.rs")], "panelthread"),
    "ui_site_typing": ([("discord-desktop-chat", "chat/typing.rs")], "TypingUsers"),
    "ui_site_chatbar_gift": ([("discord-desktop-premium", "composer_gift_button.rs")], "gift-button.wrap"),
    "ui_site_chatbar_gif": ([("discord-desktop-expressions", "chat/composer_buttons.rs")], "gif-button-pulse-"),
    "ui_site_chatbar_emoji": ([("discord-desktop-expressions", "chat/composer_buttons.rs")], "default-emojis-popover"),
    "ui_site_chatbar_sticker": ([("discord-desktop-expressions", "chat/composer_buttons.rs")], "Open sticker picker"),
    "ui_site_chatbar_apps": ([("discord-desktop-apps", "chat/composer_apps_button.rs")], "apps-button"),
    "ui_site_chatbar_send": ([("discord-desktop-chat", "chat/composer_buttons.rs")], "SEND_MESSAGE"),
    "ui_site_settings_footer": ([("discord-desktop", "nav/settings/user/footer.rs")], "settings-footer-version"),
}


def _ui_site(name):
    locs, text = _UI_SITES[name]

    def find(img):
        hits = _string_funcs(img, text)
        for crate, path in locs:
            hits &= _crate_location_funcs(img, crate, path)
        if not hits and name == "ui_site_account_panel" and _crate_location_funcs(
                img, "discord-desktop-workspace", "frame_regions/user_panel.rs"):
            # A frame region (2.0.101989): no anchor rule may stand in for the site. Those rules
            # name another function of ui/user_panel.rs here (+0x8d9b544), and the runtime takes
            # the cards' call (user_panels_child_call) only where this site is not in the map.
            raise Refused(f"{name}: the account panel is a frame region on this build")
        if len(hits) != 1:
            raise PatchError(f"{name}: {len(hits)} functions with its locations and {text!r}")
        return hits.pop()
    return find


def sym_ui_site_rail_item(img):
    """The server list's item builder on Windows. On canary 2.0.102219 it no longer has a Location in
    rail/pending.rs (that part is in functions of its own); its other two and its id still name one
    function, which takes the same eight arguments. Canary 2.0.102307 has none in rail.rs either: there it also
    has to look up its item first, as the older ones do (_reads_rail_item)."""
    try:
        return _ui_site("ui_site_rail_item")(img)
    except PatchError as e:
        first = e
    locs, text = _UI_SITES["ui_site_rail_item"]
    parts = [_crate_location_funcs(img, crate, path) for crate, path in locs]
    named = _string_funcs(img, text) & parts[1]
    hits = named & parts[0]
    if len(hits) == 1 and parts[2] and _stack_args(img, min(hits)) == 8:
        return hits.pop()
    # Canary 2.0.102307: only rail/items.rs is left in it. There it has to begin with the item's bounds check too,
    # on a slice whose length is 8 after its pointer.
    if len(named) != 1 or _stack_args(img, min(named)) != 8 or not _reads_rail_item(img, min(named)):
        raise PatchError(f"{first}; without rail/pending.rs: {[hex(f) for f in sorted(hits)]}; with rail/items.rs alone: "
                         f"{[hex(f) for f in sorted(named)]}")
    return named.pop()


def _reads_rail_item(img, f):
    """True if f(out, &RailView, index, ..) first looks up its item: index < the length, then the 16 bytes at pointer + index * 16."""
    ins = img.disasm(*img.func_of(f))
    text = "; ".join(f"{x.mnemonic} {x.op_str}" for x in ins[:next((k for k, x in enumerate(ins) if x.mnemonic == "call"), len(ins))])
    n = re.search(r"cmp r8, qword ptr \[rdx \+ (0x[0-9a-f]+)\]; jae ", text)
    if not n or not _kept_out(ins):
        return False
    at = re.search(rf"mov (r\w+), qword ptr \[rdx \+ {int(n[1], 16) - 8:#x}\]; mov (r\w+), r8; shl \2, 4; mov e\w+, dword ptr \[\1 \+ \2\]; ", text[n.end():])
    return at is not None


def sym_ui_site_chatbar_send(img):
    """The chat bar's send button. On canary 2.0.102307 its builder has no Location left. It is the one function with
    its label's key that writes a hidden button (None, 0 in its out's first word) and otherwise gives its out to a call that
    writes an AnyElement to it. Nothing calls it: like the other buttons it is in the composer's table."""
    try:
        return _ui_site("ui_site_chatbar_send")(img)
    except PatchError as e:
        first = e
    hits = {f for f in _string_funcs(img, _UI_SITES["ui_site_chatbar_send"][1]) if _is_send_button(img, f)}
    if len(hits) != 1:
        raise PatchError(f"{first}; by what it hands back: {[hex(f) for f in sorted(hits)]}")
    return hits.pop()


def _is_send_button(img, f):
    if _stack_args(img, f) != 5 or _call_sites(img, f):
        return False
    ins = img.disasm(*img.func_of(f))
    out = _kept_out(ins)
    if not out or not any(x.mnemonic == "mov" and x.op_str == f"qword ptr [{out}], 0" for x in ins):
        return False
    given = [next((x for x in ins[k + 1:k + 4] if x.mnemonic == "call"), None) for k, x in enumerate(ins) if x.op_str == f"rcx, {out}" and x.mnemonic == "mov"]
    if len(given) != 1 or given[0] is None or not given[0].op_str.startswith("0x"):
        return False
    t = int(given[0].op_str, 16)
    for _ in range(3):   # a jmp or two on the way
        t = _thunk_target(img, t)
    try:
        return _makes_any(img, t)
    except PatchError:
        return False


def sym_composer_render(img):
    """The message box's render, by what only it has together: a Location in chat/composer.rs and the
    ids of the box's own parts. For a build where the pattern and too many other strings changed
    (canary 2.0.102219: 21 of the 22 that the anchor rule wants)."""
    hits = _crate_location_funcs(img, "discord-desktop-chat", "chat/composer.rs")
    for text in ("composer-shaker", "composer-scroller", "composer-field", "ta-attach"):
        hits = hits & _string_funcs(img, text)
    return _one(hits, "composer_render (composer.rs with the message box's parts)")


def _kept_out(ins):
    """The one register a function keeps its first argument in, `mov R, rcx` before its first call, or None."""
    first = next((k for k, x in enumerate(ins) if x.mnemonic == "call"), len(ins))
    outs = [x.op_str[:-5] for x in ins[:first] if x.mnemonic == "mov" and re.fullmatch(r"r(bx|si|di|1[2-5]), rcx", x.op_str)]
    return outs[0] if len(outs) == 1 else None


def _makes_any(img, f):
    """True if f(out, ..) -> out writes an AnyElement to its out, as ui_div_into_any does: the element's two
    words, its vtable at +0x10 and 0 at +0x18, all right after each other."""
    ins = img.disasm(*img.func_of(f))
    out = _kept_out(ins)
    if not out:
        return False
    want = (rf"mov qword ptr \[{out}\], (r\w+)", rf"mov qword ptr \[{out} \+ 8\], (r\w+)", r"lea (r\w+), \[rip \+ 0x[0-9a-f]+\]",
            rf"mov qword ptr \[{out} \+ 0x10\], (r\w+)", rf"mov qword ptr \[{out} \+ 0x18\], 0", rf"mov rax, {out}")
    found = 0
    for k in range(len(ins) - len(want) + 1):
        m = [fits for w, x in zip(want, ins[k:]) if (fits := re.fullmatch(w, f"{x.mnemonic} {x.op_str}"))]
        found += len(m) == len(want) and m[2][1] == m[3][1] and m[0][1] != m[1][1]
    return found == 1


def _hands_out_any(img, f):
    """True if f(out, ..) -> out gives its out to one call alone, which writes an AnyElement to it (_makes_any,
    maybe behind a jmp or two), and doesn't write to it itself."""
    ins = [x for x in img.disasm(*img.func_of(f)) if x.mnemonic != "nop"]
    out = _kept_out(ins)
    if not out:
        return False
    uses = [k for k, x in enumerate(ins) if x.op_str != f"{out}, rcx" and re.search(rf"\b{out}\b", x.op_str)
            and x.mnemonic not in ("push", "pop")]
    if len(uses) != 2 or [ins[k].op_str for k in uses] != [f"rcx, {out}", f"rax, {out}"]:
        return False
    call = next((x for x in ins[uses[0] + 1:uses[0] + 4] if x.mnemonic == "call"), None)
    if call is None or not call.op_str.startswith("0x"):
        return False
    t = int(call.op_str, 16)
    try:
        return _makes_any(img, _thunk_target(img, _thunk_target(img, t)))
    except PatchError:
        return False


def sym_ui_site_channel_toolbar(img):
    """The buttons at the right of the channel header (0x89fb5f5 on 2.0.102170): the function with the row's id,
    "tb-toolbar", and a Location in nav/toolbar.rs. The Locations are read from that function: the file has so many that
    finding all its functions first, as for the other sites, takes minutes."""
    path = (_DESKTOP_SRC + "discord-desktop-workspace/src\\nav\\toolbar.rs").encode()
    out = set()
    for f in _string_funcs(img, "tb-toolbar"):
        for x in img.disasm(*img.func_of(f)):
            if x.mnemonic == "lea" and (m := re.search(r"\[rip ([+-]) (0x[0-9a-f]+)\]$", x.op_str)):
                loc = _rdata_qwords(img, x.address + x.size + int(m[1] + m[2], 16), 2)   # {file ptr, file len, line, column}
                if loc and loc[1] == len(path) and (at := img.rva_to_off(loc[0] - img.base)) and img.data[at:at + len(path)] == path:
                    out.add(f)
                    break
    if len(out) != 1:
        raise PatchError(f"ui_site_channel_toolbar: {len(out)} functions with its location and 'tb-toolbar'")
    return out.pop()


def _rdata_qwords(img, rva, n):
    """n qwords at rva, or None if that is not in .rdata."""
    sec = img.secs[".rdata"]
    if not sec.VirtualAddress <= rva <= sec.VirtualAddress + sec.SizeOfRawData - 8 * n:
        return None
    return struct.unpack_from(f"<{n}Q", img.data, img.rva_to_off(rva))


def sym_ui_site_settings_footer(img):
    """The settings footer on Windows. Where the function with its id is no longer the footer itself
    (canary 2.0.102219: a builder with eight arguments, which hands back a node), the footer is the
    one function that calls it. The footer is a hook of the workspace's table, called only through
    it, with (out, u8, window, app) and no more. The runtime puts what it returns into a Div, so it has
    to be an AnyElement."""
    try:
        return _ui_site("ui_site_settings_footer")(img)
    except PatchError as e:
        first = e
    text = _UI_SITES["ui_site_settings_footer"][1]
    inner = _string_funcs(img, text)
    if len(inner) != 1:
        raise PatchError(f"{first}; {len(inner)} functions with {text!r}")
    outer = {img.func_of(c)[0] for c in _call_sites(img, inner.pop())}
    if len(outer) != 1:
        raise PatchError(f"{first}; its builder is called in {len(outer)} functions")
    foot = outer.pop()
    if foot not in _workspace_hooks(img) or _call_sites(img, foot) or _stack_args(img, foot) != 4:
        raise PatchError(f"{first}; {foot:#x}, which calls its builder, is not a hook of the workspace with 4 arguments")
    if not _hands_out_any(img, foot):
        raise PatchError(f"{first}; {foot:#x}, which calls its builder, isn't seen to return an AnyElement")
    return foot


def _symbol_any(img, name):
    """A symbol by its pattern, else its native fallback finder."""
    try:
        return pattern_copies(img, name)[0]
    except PatchError:
        if name in NATIVE_FALLBACKS:
            return NATIVE_FALLBACKS[name](img)
        raise


def sym_entity_read_rich_text(img):
    """Entity<RichTextState>::read (runtime/ui/ui_inject.cpp, DraftStore): small copies that look the
    entity up, compare its TypeId (pcmpeqb) and name RichTextState in their panic; any copy does,
    the one with the most callers is taken (98 on 2.0.101321)."""
    rts = set(img.strings(_RICH_TEXT_STATE))
    seen, hits = set(), []
    for s in rts:
        for r in img.refs(s):
            try:
                b, e = img.func_of(r)
            except PatchError:
                continue
            if b in seen or not 0x60 <= e - b <= 0xb0:
                continue
            seen.add(b)
            if b"\x66\x0f\x74\x05" not in bytes(img.data[img.rva_to_off(b):img.rva_to_off(e)]):
                continue
            # Entity::read(&handle, &App): the entity id comes from the handle in rcx, the entity
            # map from App in rdx, and it returns the state pointer right after the TypeId check.
            # 2.0.101652 inlines most of these copies; a look-alike there (same panic strings)
            # takes (out, &view, &App) and clones a FocusHandle into out: never that one.
            ins = img.disasm(b, e)
            head = " ; ".join(f"{x.mnemonic} {x.op_str}" for x in ins[:8])
            if "dword ptr [rcx]" not in head or "[rdx + 0x28]" not in head:
                continue
            k = next(i for i, x in enumerate(ins) if x.mnemonic == "pcmpeqb")
            tail = []
            for x in ins[k:]:
                tail.append(x.mnemonic)
                if x.mnemonic == "ret":
                    break
            if "call" in tail:
                continue
            hits.append((len(_call_sites(img, b)), b))
    if not hits:
        raise PatchError("entity_read_rich_text: no candidates")
    return max(hits)[1]


def _composer_clear(img):
    """Phoenix's clear-the-composer closure (from reset_composer): it checks the RichTextState TypeId,
    clones the entity handle, calls RichTextState::set_text(state, dangling, 0, &ctx) and drops the
    clone. set_text has no other caller (1 on 2.0.101321 and 2.0.101652); the other closures that
    call a RichTextState method between clone and drop pass a length or call a shared helper."""
    cache = img.__dict__.get("_composer_clear")
    if cache:
        return cache
    hc = _symbol_any(img, "entity_handle_clone")
    wd = _symbol_any(img, "entity_weak_drop")

    def typeid(f, limit):
        w = bytes(img.data[img.rva_to_off(f):img.rva_to_off(f) + limit])
        j = w.find(b"\x66\x0f\x74\x05")
        if j < 0:
            return None
        c = f + j + 8 + int.from_bytes(w[j + 4:j + 8], "little", signed=True)
        return bytes(img.data[img.rva_to_off(c):img.rva_to_off(c) + 16])
    rts_type = typeid(_symbol_any(img, "entity_read_rich_text"), 0xb0)
    if img._funcs is None:
        img._build_funcs()
    begs, ends = img._funcs
    d = _text_bytes(img)
    found = set()
    for b, e in zip(begs.tolist(), ends.tolist()):
        if not 0x90 <= e - b <= 0xd0:
            continue
        w = bytes(d[b - img.text_rva:e - img.text_rva])
        if b"\x66\x0f\x74\x05" not in w or b"\x45\x31\xc0" not in w:
            continue
        calls = _calls_in(img, b, e)
        if hc not in calls or wd not in calls or typeid(b, e - b) != rts_type:
            continue
        ins = img.disasm(b, e)
        for i, x in enumerate(ins):
            if x.mnemonic != "call" or not x.op_str.startswith("0x"):
                continue
            t = int(x.op_str, 16)
            if t in (hc, wd) or not any(y.mnemonic == "xor" and y.op_str == "r8d, r8d" for y in ins[max(0, i - 6):i]):
                continue
            if len(_call_sites(img, t)) == 1:
                found.add((b, t))
    if len(found) > 1:
        # 2.0.101989 has three such closures; the composer's is the one ChatPaneView's reset_composer
        # builds, which first looks at the pane's Option<ChannelId> (`cmp dword ptr [rcx], 1`: the
        # tag at +0 that ui_inject.cpp reads too) and reads no entity of another type (the other
        # builders also reference a "read" + discord_desktop_shared type name).
        def pane_builder(f):
            head = " ; ".join(f"{x.mnemonic} {x.op_str}" for x in img.disasm(f, f + 0x40))
            return "cmp dword ptr [rcx], 1" in head and not any(r.startswith("S:read") for r in func_refs(img, f))
        found = {(c, t) for c, t in found if any(pane_builder(f) for f in _closure_builders(img, c))}
    if len(found) != 1:
        raise PatchError(f"composer clear closure: {len(found)} candidates "
                         + " ".join(f"{c:#x}->{t:#x}" for c, t in sorted(found)))
    img.__dict__["_composer_clear"] = found.pop()
    return img.__dict__["_composer_clear"]


def sym_rich_text_set_text(img):
    return _composer_clear(img)[1]


def sym_reset_composer(img):
    """ChatPaneView's reset_composer: the function that builds the clear closure's vtable
    ({drop, size, align, call_once, call_mut = the closure}) and runs it on the composer entity."""
    out = _closure_builders(img, _composer_clear(img)[0])
    if len(out) != 1:
        raise PatchError(f"reset_composer: {len(out)} functions build the clear closure")
    return out.pop()


def _picker(img):
    """What the composer's picker does with Enter (ui/composer.cpp, docs/composer-submit-research.md
    section 8): {"enter", "move", "state", "index", "kind"}, the last three as offsets in ChatPaneView.
      enter(pane, window, cx)   Enter while the picker is open: chooses the highlighted row, or closes
                                the picker and sends when no row is highlighted
      move(pane, delta, cx)     the arrow keys
      state                     Option of the picker's state, dword 2 = closed
      index                     the highlighted row, state + 0xa8
      kind                      state + 0xb0: the character that opened it, '/' for a command's name
    They are neighbours in the static table chat/autocomplete.rs gives the workspace, through thunks. `state` is read in pane_send, the one function that calls both autocomplete_enter and
    submit_classify; every offset has to be the same in enter, move and pane_send. Cinder writes `index`
    past the rows so that enter takes its own "no row" way: that way is checked here."""
    cache = img.__dict__.setdefault("_picker_cache", {})
    if cache:
        return cache
    classify = pattern_copies(img, "submit_classify")[0]
    commit = pattern_copies(img, "autocomplete_enter")[0]
    send = _one(set(_callers(img, classify)) & set(_callers(img, commit)), "picker: pane_send")
    ops = [(x.mnemonic, x.op_str) for x in img.disasm(*img.func_of(send))]
    state = _one([int(m[1], 16) for op, o in ops[:40] if op == "cmp"
                  and (m := re.match(r"dword ptr \[rcx \+ (0x[0-9a-f]+)\], 2$", o))], "picker: the state pane_send tests")
    index, kind, chosen = state + 0xa8, state + 0xb0, state + 0xb4
    if not any(op == "cmp" and re.match(rf"byte ptr \[\w+ \+ {chosen:#x}\], 0$", o) for op, o in ops):
        raise PatchError(f"picker: pane_send does not ask for a highlighted row at {chosen:#x}")
    hits = set()
    needle = struct.pack("<IB", state, 2)       # cmp dword ptr [pane + state], 2: closed?
    for m in re.finditer(re.escape(needle), _text_bytes(img)):
        try:
            b, e = img.func_of(img.text_rva + m.start())
        except PatchError:
            continue
        if e - b <= 0x400 and (_picker_enter(img, b, e, state) or _picker_enter_by_calls(img, b, e, state)):
            hits.add(b)
    enter = _one(hits, "picker_enter")
    # The table starts 6 entries before enter, on 2.0.102307 4. Its neighbours are the same.
    slots = [slot for slot in _pointers_to(img, {enter} | _jumps_to(img, enter)) if any(img.refs(slot - n * 8) for n in (6, 4))]
    slot = _one(slots, "picker: the table with picker_enter as entry 6 or 4")

    def entry(i):
        o = img.rva_to_off(slot + 8 * i)
        return _through_jump(img, struct.unpack("<Q", bytes(img.data[o:o + 8]))[0] - img.base)
    # Two after it: for a picker opened by "@" alone. `kind` holds a character.
    mention = entry(2)
    if not any(x.mnemonic == "cmp" and x.op_str == f"dword ptr [rcx + {kind:#x}], 0x40"
               for x in img.disasm(*img.func_of(mention))[:40]):
        raise PatchError(f"picker_kind: {mention:#x} does not compare {kind:#x} with '@'")
    move = entry(-1)
    b, e = img.func_of(move)
    ops = [(x.mnemonic, x.op_str) for x in img.disasm(b, e)]
    cmps = [o for op, o in ops if op == "cmp"]
    if b != move or e - b > 0x400 or cmps[:1] != [f"dword ptr [rcx + {state:#x}], 2"] \
            or not any(re.match(rf"dword ptr \[\w+ \+ {kind:#x}\], ", o) for o in cmps) \
            or not any(op == "mov" and re.match(rf"\w+, qword ptr \[\w+ \+ {index:#x}\]$", o) for op, o in ops):
        raise PatchError(f"picker_move: {move:#x} does not move the picker's highlighted row")
    for name, fn in (("picker_enter", enter), ("picker_move", move)):    # the hooks pass on three
        if _stack_args(img, fn) != 4:
            raise PatchError(f"{name}: {fn:#x} reads more than the registers' arguments ({_stack_args(img, fn)})")
    cache.update(enter=enter, move=move, state=state, index=index, kind=kind)
    return cache


def _picker_enter(img, beg, end, state):
    """Whether this is enter(pane, window, cx) for a picker's state at that offset:
         if closed: return commit(pane, window, cx)
         row = index < rows.len ? clone(rows[index]) : none
         ...
         if !(highlighted && usable(state)): drop(state); state = closed; ..; pane_send(pane, window, cx)
    `usable` has to compare the index with the row count itself, so an index past the rows gets there."""
    ins = img.disasm(beg, end)
    ops = [(x.mnemonic, x.op_str) for x in ins]
    first = next((o for op, o in ops if op == "cmp"), "")
    if first != f"dword ptr [rcx + {state:#x}], 2":
        return False
    index, rows, count, chosen = state + 0xa8, state + 0x40, state + 0x48, state + 0xb4
    k = next((k for k, (op, o) in enumerate(ops) if op == "mov" and re.match(rf"rax, qword ptr \[\w+ \+ {index:#x}\]$", o)), None)
    if k is None:
        return False
    head = ops[k:k + 9]
    if not any(op == "cmp" and re.match(rf"rax, qword ptr \[\w+ \+ {count:#x}\]$", o) for op, o in head) \
            or not any(op == "add" and re.match(rf"\w+, qword ptr \[\w+ \+ {rows:#x}\]$", o) for op, o in head) \
            or not any(op in ("jae", "cmovb") for op, _ in head):
        return False
    k = next((k for k, (op, o) in enumerate(ops) if op == "cmp" and re.match(rf"byte ptr \[\w+ \+ {chosen:#x}\], 1$", o)), None)
    if k is None or ops[k + 1][0] != "jne":
        return False
    c = next((j for j in range(k + 2, min(k + 6, len(ops))) if ops[j][0] == "call" and ops[j][1].startswith("0x")), None)
    if c is None or ops[c + 1] != ("test", "al, al") or ops[c + 2][0] != "jne" or not _picker_usable(img, int(ops[c][1], 16)):
        return False
    closes = [j for j in range(c, len(ops)) if ops[j][0] == "mov" and re.match(rf"qword ptr \[\w+ \+ {state:#x}\], 2$", ops[j][1])]
    return len(closes) == 1 and sum(op == "call" for op, _ in ops[closes[0]:]) >= 2


def _picker_enter_by_calls(img, beg, end, state):
    """The same function on 2.0.102307, where the row comes from calls that get the state's address S:
         if closed: return commit(pane, window, cx)
         row = clone(highlighted(S))
         ...
         if *S != closed && !usable(S): old = *S; *S = closed; ..; pane_send(pane, window, cx)
    Both have to answer 0 for an index past the rows."""
    ops = [(x.mnemonic, x.op_str) for x in img.disasm(beg, end)]
    first = next((o for op, o in ops if op == "cmp"), "")
    lea = next((k for k, (op, o) in enumerate(ops) if op == "lea" and re.match(rf"r\w+, \[\w+ \+ {state:#x}\]$", o)), None)
    if first != f"dword ptr [rcx + {state:#x}], 2" or lea is None:
        return False
    s = ops[lea][1].partition(",")[0]

    def asks(k):
        """The function that `mov rcx, S; call` at k calls."""
        return k + 1 < len(ops) and ops[k] == ("mov", f"rcx, {s}") and ops[k + 1][0] == "call" \
            and ops[k + 1][1].startswith("0x") and int(ops[k + 1][1], 16)
    row = asks(lea + 1)
    k = next((k for k, o in enumerate(ops) if k > lea and o == ("cmp", f"qword ptr [{s}], 2")), None)
    if not row or k is None or ops[k + 1:k + 2] != [("je", ops[k + 1][1])]:
        return False
    usable = asks(k + 2)
    if not usable or ops[k + 4] != ("test", "rax, rax") or ops[k + 5][0] != "je" \
            or not _no_row_past_the_end(img, row) or not _no_row_past_the_end(img, usable):
        return False
    closes = [j for j in range(k, len(ops)) if ops[j] == ("mov", f"qword ptr [{s}], 2")]
    return len(closes) == 1 and sum(op == "call" for op, _ in ops[closes[0]:]) >= 2


def _no_row_past_the_end(img, fn):
    """Whether this leaf, given the picker's state, answers 0 when the index (+0xa8) is not below the row
    count (+0x48), before it reads the rows (+0x40)."""
    ins = img.disasm(fn, fn + 0x60)
    ops = [(x.mnemonic, x.op_str) for x in ins]
    end = next((k for k, (_, o) in enumerate(ops) if o.endswith("qword ptr [rcx + 0x40]")), None)
    m = re.match(r"(\w+), qword ptr \[rcx \+ 0xa8\]$", ops[0][1]) if ops and ops[0][0] == "mov" else None
    if not m or end is None:
        return False
    k = next((k for k in range(1, end) if ops[k] == ("cmp", f"{m[1]}, qword ptr [rcx + 0x48]")), None)
    if k is None or ops[k + 1][0] != "jae" or any(o.partition(",")[0] == m[1] for _, o in ops[1:k] if "," in o):
        return False
    to = [o for x, o in zip(ins, ops) if x.address >= int(ops[k + 1][1], 16)][:2]
    return to == [("xor", "eax, eax"), ("ret", "")] or (to[:1] == [("ret", "")] and ("xor", "eax, eax") in ops[1:k])


def _picker_usable(img, fn):
    """bool usable(&state): `mov rax, [state + 0xa8]; cmp rax, [state + 0x48]; jae <false>`, a leaf."""
    head = [(x.mnemonic, x.op_str) for x in img.disasm(fn, fn + 0x20)][:3]
    return len(head) == 3 and head[0] == ("mov", "rax, qword ptr [rcx + 0xa8]") \
        and head[1] == ("cmp", "rax, qword ptr [rcx + 0x48]") and head[2][0] == "jae"


def _through_jump(img, fn):
    """The function behind a thunk that is one `jmp`, else fn."""
    x = next(iter(img.disasm(fn, fn + 5)), None)
    return int(x.op_str, 16) if x is not None and x.mnemonic == "jmp" and x.op_str.startswith("0x") else fn


def _jumps_to(img, fn):
    """The addresses of `jmp fn` (e9 rel32), padding in front: thunks."""
    text, out = _text_bytes(img), set()
    t = np.frombuffer(text, np.uint8)
    for lo in range(0, len(t) - 4, 1 << 25):
        u = t[lo:lo + (1 << 25) + 4]
        at = np.nonzero(u[:-4] == 0xe9)[0]
        rel = (u[at + 1].astype(np.uint32) | u[at + 2].astype(np.uint32) << 8 | u[at + 3].astype(np.uint32) << 16
               | u[at + 4].astype(np.uint32) << 24).view(np.int32).astype(np.int64)
        for k in at[at + lo + img.text_rva + 5 + rel == fn]:
            k = int(k) + lo
            if k == 0 or text[k - 1] == 0xcc:
                out.add(k + img.text_rva)
    return out


def _pointers_to(img, fns):
    """The addresses of the qwords in .rdata that point at one of these functions."""
    sec = img.secs[".rdata"]
    blob = bytes(img.data[sec.PointerToRawData:sec.PointerToRawData + sec.SizeOfRawData])
    out = set()
    for fn in fns:
        needle, i = struct.pack("<Q", img.base + fn), -1
        while (i := blob.find(needle, i + 1)) >= 0:
            if (sec.VirtualAddress + i) % 8 == 0:
                out.add(sec.VirtualAddress + i)
    return out


for _name in ("state", "index", "kind"):
    DERIVED_FIELDS["picker_" + _name] = lambda img, _name=_name: _picker(img)[_name]


def _closure_builders(img, closure):
    """The functions that reference a closure vtable whose call_mut slot (+0x20) is `closure`."""
    import struct
    needle = struct.pack("<Q", img.base + closure)
    sec = img.secs[".rdata"]
    blob = bytes(img.data[sec.PointerToRawData:sec.PointerToRawData + sec.SizeOfRawData])
    out, i = set(), blob.find(needle)
    while i >= 0:
        for r in img.refs(sec.VirtualAddress + i - 0x20):
            try:
                out.add(img.func_of(r)[0])
            except PatchError:
                pass
        i = blob.find(needle, i + 1)
    return out


_X86_REG64 = {n: r[0] for r in ([f"r{x}x", f"e{x}x", f"{x}x", f"{x}l", f"{x}h"] for x in "abcd") for n in r} | \
    {n: r[0] for r in ([f"r{x}", f"e{x}", x, f"{x}l"] for x in ("si", "di", "bp", "sp")) for n in r} | \
    {f"r{k}{x}": f"r{k}" for k in range(8, 16) for x in ("", "d", "w", "b")}


def _reads_through(ins, arg):
    """{offset: {"byte", "qword", ..}}: what a function reads through the pointer it gets in register
    `arg`, followed in code order through the registers and stack slots it is moved to."""
    held, out = {arg}, {}
    for x in ins:
        dst, _, src = x.op_str.partition(", ")
        if x.mnemonic == "call":
            held -= {"rax", "rcx", "rdx", "r8", "r9", "r10", "r11"}
            continue
        for size, reg, at in re.findall(r"(\w+) ptr \[(\w+)(?: \+ (0x[0-9a-f]+|\d+))?\]", src or x.op_str):
            if reg in held:
                out.setdefault(int(at or "0", 0), set()).add(size)
        if x.mnemonic == "mov" and src in held:
            held.add(dst)
        elif x.mnemonic not in ("cmp", "test", "push"):
            held.discard(_X86_REG64.get(dst, dst))
    return out


def _member_rows(img):
    """The member list row builders, row(out, &MemberRowProps, ..), that ui/member_row.cpp hooks:
    a, under the hosted list (hosted_row.rs); b, the server member list's (mana_member_list.rs), the
    one it writes to; and c, what is left. Of the functions naming "member-row", those that read the
    props where member_row.cpp does: the shown name at +0x240 (a SmolStr), the user at +0x270, the
    owner's crown at +0x29e. The same three on 2.0.101321 to 2.0.102113; 2.0.101989 has a fourth
    builder, for the role popout, with other props."""
    cache = img.__dict__.setdefault("_member_rows", {})
    if cache:
        return cache
    rows = []
    for f in sorted({b for b, _ in funcs_referencing(img, "member-row")}):
        reads = _reads_through(img.disasm(*img.func_of(f)), "rdx")
        if "xmmword" in reads.get(0x240, ()) and "qword" in reads.get(0x250, ()) and "qword" in reads.get(0x270, ()) \
                and "byte" in reads.get(0x29e, ()):
            rows.append(f)

    def users(name):       # the functions of the member list's file `name`, in the crate or its -view part
        out = set()
        for crate in ("discord-desktop-channel-members", "discord-desktop-channel-members-view"):
            out |= _location_funcs_any(img, _DESKTOP + crate + "/src\\" + name)
        return out

    def above(f):          # who draws with builder f: through one or two wrappers
        first = {c for c in _callers(img, f) if img.func_of(c)[1] - c <= 0x200}
        second = {c for w in first for c in _callers(img, w)}
        return second | {c for w in second if img.func_of(w)[1] - w <= 0x200 for c in _callers(img, w)}
    over = {f: above(f) for f in rows}
    a = _one([f for f in rows if over[f] & users("hosted_row.rs")], "member_row_a: the hosted list's row builder")
    lists = users("mana_member_list.rs")
    b = _one([f for f in rows if over[f] & lists], "member_row_b: the server member list's row builder")
    if a == b or len(rows) != 3:
        raise PatchError(f"member rows: expected 3 builders with the props member_row.cpp reads, found {len(rows)}")
    # member_row.cpp also reads the server's id at +8. Not every build's builder does, but the list puts it there.
    if not any(_puts_guild_id(img, f, b) for f in over[b] & lists):
        raise PatchError(f"member_row_b: the member list does not store the server's id in {b:#x}'s props")
    # member_row.cpp passes on 12 arguments. A builder with more would read the rest from Cinder's stack.
    for f in rows:
        args = _stack_args(img, f)
        if args is None or args > 12:
            raise PatchError(f"member rows: {f:#x} takes {args or 'an unknown number of'} arguments, not up to 12")
    cache.update(a=a, b=b, c=next(f for f in rows if f not in (a, b)))
    return cache


def _check_member_row(kind):
    """member_row.cpp writes into the props of the row it hooks: another function with the same start is
    worse than none."""
    def check(img, rva):
        want = _member_rows(img)[kind]
        if rva != want:
            raise PatchError(f"member_row_{kind}: {rva:#x} is not that row's builder ({want:#x})")
    return check


def _puts_guild_id(img, f, row):
    """Whether f builds the props it draws `row` with in its own frame (`lea rcx, [rbp + P]` before the
    call that leads to row) with a register's value at P + 8."""
    ins = img.disasm(*img.func_of(f))
    wrappers = {c for c in _callers(img, row)}
    wrappers |= {c for w in wrappers for c in _callers(img, w)} - {f}
    for k, x in enumerate(ins):
        if x.mnemonic != "call" or not x.op_str.startswith("0x") or int(x.op_str, 16) not in wrappers:
            continue
        lea = next((y.op_str for y in reversed(ins[max(0, k - 8):k]) if y.mnemonic == "lea" and y.op_str.startswith("rcx, ")), "")
        m = re.match(r"rcx, \[rbp \+ (0x[0-9a-f]+)\]$", lea)
        if m and any(y.mnemonic == "mov" and re.match(rf"qword ptr \[rbp \+ {int(m[1], 16) + 8:#x}\], r\w+$", y.op_str) for y in ins[:k]):
            return True
    return False


def _theme_colours(img):
    """The names of the theme's colours, in the order of a live colour table: entry i is at 4 * i of it
    (runtime/ui/themes.cpp reads the same list). So `mov r32, dword ptr [table + 4 * i]` says which
    colour a function draws with, on every build."""
    if "_theme_colours" not in img.__dict__:
        o = img.rva_to_off(_theme_tokens_json(img))
        m = re.search(rb'"colors"\s*:\s*\{(.*?)\}', bytes(img.data[o:o + 0x20000]), re.S)
        names = [n.decode() for n in re.findall(rb'"([^"]+)"\s*:\s*"', m[1])] if m else []
        if len(names) < 100 or names != sorted(names):
            raise PatchError(f"the theme file's colours are not readable ({len(names)})")
        img._theme_colours = names
    return img._theme_colours


def _voice_names(img):
    """RoleColorEverywhere (ui/role_colors.cpp): {"row", "leaf", "text_color"} of a voice channel's users.
      leaf(out: Div*, in: Div*, env)  colours the name: with *(*env) set, the user speaks, in the
                                      colour env holds, else in the theme's "channels-default"
      text_color(out, in, rgba)       what it calls for both
      row(..)                         the voice user's row, the leaf's one caller. role_colors.cpp
                                      takes the server's id from its 3rd and 4th argument and the user's
                                      from *(5th + 0x48)
    Found by the leaf: the one small function that loads that colour and has this shape. Discord's
    builders text_color, bg and border_color are the same code but for the field they set, so the
    pattern fits all of them (on 2.0.101989 only the last two): here the colour says which it is.
    Between loading that colour and text_color nothing else is called and r8 stays (canary 2.0.102220
    copies the Div and asks for the theme before that).
    Since canary 2.0.102307 both change the Div in its place ("in_place", _voice_leaf_in_place): the
    hook of the form before would take the env for the Div, so there they have names of their own."""
    cache = img.__dict__.setdefault("_voice_names", {})
    if cache:
        return cache
    if "channels-default" not in _theme_colours(img):
        raise PatchError("voice_name_leaf: the theme has no channels-default")
    at = 4 * _theme_colours(img).index("channels-default")
    found = set()
    for m in re.finditer(rb"\x44\x8b[\x80-\x83\x85-\x87]" + re.escape(struct.pack("<I", at)), _text_bytes(img)):
        try:
            b, e = img.func_of(img.text_rva + m.start())
        except PatchError:
            continue
        if e - b > 0x100:
            continue
        ins = img.disasm(b, e)
        ops = [(x.mnemonic, x.op_str) for x in ins]
        calls = [k for k, x in enumerate(ins) if x.mnemonic == "call"]
        k = next((k for k, o in enumerate(ops) if o == ("mov", "rax, qword ptr [r8]")), None)
        reads = [(k, re.fullmatch(r"r8d, dword ptr \[\w+ \+ (\w+)\]", o)) for k, (mn, o) in enumerate(ops) if mn == "mov"]
        load = next((k for k, r in reads if r and int(r[1], 0) == at), None)
        after = next((c for c in calls if c > load), None) if load is not None else None
        speaks = k is not None and k < 12 and ops[k + 1] == ("cmp", "byte ptr [rax], 0") and ops[k + 2][0] == "je"
        if (speaks and load is not None and after is not None and calls[0] < load and ops[calls[0]][1].startswith("0x") and ops[after] == ops[calls[0]]
                and not any(_reg64(o.split(", ")[0]) == "r8" for _, o in ops[load + 1:after])):
            found.add((b, int(ops[after][1], 16)))
    in_place = not found
    if in_place:
        found = _voice_leaf_in_place(img, at)
    leaf, text_color = _one(found, "voice_name_leaf: the function colouring a voice user's name")
    row = _one(_callers(img, leaf), "voice_user_row: the caller of voice_name_leaf")
    # text_color(out, in, rgba): moves a whole Div (0x88 bytes) in and out again.
    b, e = img.func_of(text_color)
    ops = [(x.mnemonic, x.op_str) for x in img.disasm(b, e)] if b == text_color else []
    if in_place:
        if e - b > 0x100 or not _colours_in_place(ops):
            raise PatchError(f"role_text_color_in_place: {text_color:#x} does not take (Div, colour)")
    elif e - b > 0x100 or ("mov", "r8d, 0x88") not in ops or not any(m == "mov" and re.match(r"e\w\w, r8d$", o) for m, o in ops):
        raise PatchError(f"role_text_color: {text_color:#x} does not take (Div, Div, colour)")
    if not _reads_user_of_arg5(img, row):
        raise PatchError(f"voice_user_row: {row:#x} does not read a user's id where role_colors.cpp does")
    if not _takes_server_of_arg3(img, row):
        raise PatchError(f"voice_user_row: {row:#x} does not take a server's id where role_colors.cpp does")
    # role_colors.cpp passes on 12 arguments. A row with more would read the rest from Cinder's stack.
    args = _stack_args(img, row)
    if args is None or args > 12:
        raise PatchError(f"voice_user_row: {row:#x} takes {args or 'an unknown number of'} arguments, not up to 12")
    cache.update(row=row, leaf=leaf, text_color=text_color, in_place=in_place)
    return cache


def _voice_leaf_in_place(img, at):
    """{(leaf, text_color)} of canary 2.0.102307: leaf(Div*, env) and text_color(Div*, rgba), which hand the Div back in rax.
    at: where the theme's "channels-default" is in its colours."""
    found = set()
    for m in re.finditer(rb"\x8b[\x90-\x93\x95-\x97]" + re.escape(struct.pack("<I", at)), _text_bytes(img)):
        try:
            b, e = img.func_of(img.text_rva + m.start())
        except PatchError:
            continue
        if e - b > 0x100:
            continue
        ops = [(x.mnemonic, x.op_str) for x in img.disasm(b, e)]
        calls = [k for k, o in enumerate(ops) if o[0] == "call"]
        k = next((k for k, o in enumerate(ops) if o == ("mov", "rax, qword ptr [rdx]")), None)
        div = next((r[1] for mn, o in ops[:k] if mn == "mov" and (r := re.fullmatch(r"(rbx|rsi|rdi|r1[2-5]), rcx", o))), None) if k else None
        load = next((k for k, (mn, o) in enumerate(ops) if mn == "mov" and (r := re.fullmatch(r"edx, dword ptr \[\w+ \+ (\w+)\]", o)) and int(r[1], 0) == at), None)
        after = next((c for c in calls if c > load), None) if load is not None else None
        if not k or k > 12 or not div or after is None or load is None or ops[k + 1] != ("cmp", "byte ptr [rax], 0") or ops[k + 2][0] != "je":
            continue
        speaks, first = ops[k + 3:calls[0]], ops[calls[0]]
        if (calls[0] < load and first[1].startswith("0x") and ops[after] == first and ("mov", f"rcx, {div}") in speaks
                and any(mn == "mov" and re.fullmatch(r"edx, dword ptr \[\w+\]", o) for mn, o in speaks)
                and ("mov", f"rcx, {div}") in ops[calls[calls.index(after) - 1] + 1:after]
                and not any(_reg64(o.split(", ")[0]) == "rdx" for _, o in ops[load + 1:after])):
            found.add((b, int(first[1], 16)))
    return found


def _colours_in_place(ops):
    """Whether this is text_color(Div*, rgba): it makes a colour of its second argument, untouched until then, and hands the Div
    and that colour on. What that call returns is what it returns: the Div."""
    calls = [k for k, o in enumerate(ops) if o[0] == "call"]
    end = next((k for k, o in enumerate(ops) if o[0] == "ret"), None)
    if end is None or len([k for k in calls if k < end]) != 2:
        return False
    first, second = calls[:2]
    div = next((r[1] for mn, o in ops[:first] if mn == "mov" and (r := re.fullmatch(r"(rbx|rsi|rdi|r1[2-5]), rcx", o))), None)
    made = [o[5:] for mn, o in ops[:first] if mn == "lea" and o.startswith("rcx, ")]
    return bool(div and made and ("mov", f"rcx, {div}") in ops[first:second] and ("lea", "rdx, " + made[-1]) in ops[first:second]
                and not any(_reg64(o.split(", ")[0]) == "rdx" for _, o in ops[:first])
                and not any(_reg64(o.split(", ")[0]) == "rax" for _, o in ops[second + 1:end]))


def _voice_name_form(what, in_place):
    """The finder of voice_name_leaf or role_text_color, in one of their two forms."""
    def find(img):
        r = _voice_names(img)
        if r["in_place"] != in_place:
            raise Absent(f"{what}: this build has the other form, see _voice_names")
        return r[{"voice_name_leaf": "leaf", "role_text_color": "text_color"}[what]]
    return find


def _reads_user_of_arg5(img, fn):
    """Whether fn, with an rbp frame, loads its 5th argument and reads the qword at +0x48 of it."""
    b, e, entry = _rbp_frame(img, fn, "voice_user_row")
    slot, held = f"qword ptr [rbp + {entry + 0x28:#x}]", set()
    for x in img.disasm(b, e):
        dst, _, src = x.op_str.partition(", ")
        if any(src == f"qword ptr [{r} + 0x48]" for r in held):
            return True
        if x.mnemonic == "mov" and (src == slot or src in held):
            held.add(dst)
        elif x.mnemonic == "call":
            held -= {"rax", "rcx", "rdx", "r8", "r9", "r10", "r11"}
        elif x.mnemonic not in ("cmp", "test", "push"):
            held.discard(dst)
    return False


def _takes_server_of_arg3(img, fn):
    """Whether fn keeps its 3rd and 4th argument next to each other, asks whether the 3rd is 1 and reads the 4th: an
    Option<GuildId> {tag, id}, as role_colors.cpp takes them."""
    b, e, _ = _rbp_frame(img, fn, "voice_user_row")
    ins = img.disasm(b, e)
    first = next((k for k, x in enumerate(ins) if x.mnemonic == "call"), len(ins))
    kept = {r[2]: int(r[1], 0) for x in ins[:first] if x.mnemonic == "mov"
            and (r := re.fullmatch(r"qword ptr \[rbp \+ (\w+)\], (r8|r9)", x.op_str))}
    if len(kept) != 2 or kept["r9"] != kept["r8"] + 8:
        return False
    ops = [(x.mnemonic, x.op_str) for x in ins]
    return (any(mn == "cmp" and re.fullmatch(rf"(d|q)word ptr \[rbp \+ {kept['r8']:#x}\], 1", o) for mn, o in ops)
            and any(mn == "mov" and re.fullmatch(rf"r\w+, qword ptr \[rbp \+ {kept['r9']:#x}\]", o) for mn, o in ops))


def _voice_row(img):
    """RoleColorEverywhere (ui/role_colors.cpp): the other row of a voice channel's users, which the channel list draws on
    2.0.102154 and 2.0.102170. {"row", "text_color", "user", "channel", "speaking", "name_1", "name_2"}:
      row(props*, theme, f32 scale, style, a5)   its keys are "vu-row", "vu-name", ...
      text_color(Div*, rgba)                     changes the Div in its place and hands it back. Every element uses it, so the
                                                 hook only acts on the row's own two calls for the name:
      name_1, name_2                             where those calls return to, from the row's start
      user, channel, speaking                    offsets in the props: two ids and a byte
    The first name's colour is chosen right before its call: the theme's "interactive-text-active" for who speaks, else
    "channels-default". That says what text_color is, as its code fits bg and border_color too. The second name (without a
    nameplate) gets the colour from a variable, through the same text_color.
    What role_colors.cpp relies on is checked here. Anything else is refused, and then only these names stay grey."""
    cache = img.__dict__.setdefault("_voice_row", {})
    if cache:
        return cache
    what = "voice_row"
    sites = {at: img.refs(at) for key in ("vu-row", "vu-name", "voice-user-name") for at in img.strings(key)}
    def owners(key):
        return {img.func_of(site)[0] for at in img.strings(key) for site in sites[at]}
    rows = owners("vu-row") & owners("vu-name")
    if not rows:
        raise Absent(f"{what}: this build draws no such row: see voice_user_row")
    row = _one(rows, what)
    b, e, _ = _rbp_frame(img, row, what)
    if (args := _stack_args(img, row)) != 5:
        raise Refused(f"{what}: {row:#x} takes {args or 'an unknown number of'} arguments, not 5")
    ins = img.disasm(b, e)
    ops, at = [(x.mnemonic, x.op_str) for x in ins], {x.address: k for k, x in enumerate(ins)}

    # the props' fields that the row keeps in its frame, before it calls anything
    first = next((k for k, o in enumerate(ops) if o[0] == "call"), 0)
    props, held, kept, scale = {"rcx"}, {}, {}, False
    for mn, o in ops[:first]:
        dst, _, src = o.partition(", ")
        scale = scale or src == "xmm2"
        if mn in ("push", "cmp", "test"):
            continue
        if mn == "mov" and (r := re.fullmatch(r"(?:byte|qword) ptr \[rbp \+ (\w+)\]", dst)):
            kept[int(r[1], 0)] = held.get(_reg64(src))
            continue
        field = re.fullmatch(r"(byte|qword) ptr \[(\w+) \+ (\w+)\]", src) if mn == "mov" else None
        value = (field[1], int(field[3], 0)) if field and field[2] in props else held.get(src) if mn == "mov" else None
        moved = mn == "mov" and src in props
        props.discard(_reg64(dst))
        held.pop(_reg64(dst), None)
        if moved:
            props.add(dst)
        elif value:
            held[_reg64(dst)] = value
    if not scale:
        raise Refused(f"{what}: {row:#x} does not take its scale as the 3rd argument")

    def slot(mn, o, form):
        r = re.fullmatch(form, o) if mn in ("mov", "cmp") else None
        return kept.get(int(r[1], 0)) if r else None

    # each element key "vu-name" up to the "voice-user-name" after it: the one element that gets the colour
    places = []
    for key in sorted(at[x] for a in img.strings("vu-name") for x in sites[a] if b <= x < e):
        end = min((at[x] for a in img.strings("voice-user-name") for x in sites[a] if b <= x < e and at[x] > key), default=None)
        places.append((key, end))
    if len(places) != 2 or None in places[0] + places[1] or places[0][1] >= places[1][0]:
        raise Refused(f"{what}: {row:#x} does not draw the name in two places")

    users = set()
    for key, _ in places:
        call = next((k for k in range(key, len(ops)) if ops[k][0] == "call"), key)
        # the id is part of the key. It may be loaded before the key's text
        ids = [v for mn, o in ops[max(key - 12, 0):call] if (v := slot(mn, o, r"r9, qword ptr \[rbp \+ (\w+)\]"))]
        users.add(ids[-1] if ids else None)
    if len(users) != 1:
        raise Refused(f"{what}: the id in the names' keys: expected 1, found {len(users)}")
    user = users.pop()
    if not user or user[0] != "qword":
        raise Refused(f"{what}: the names' keys have no id of the props")
    channels = set()
    for k, (mn, o) in enumerate(ops):
        if slot(mn, o, r"rdx, qword ptr \[rbp \+ (\w+)\]") == user and ops[k + 1:]:
            v = slot(*ops[k + 1], r"r8, qword ptr \[rbp \+ (\w+)\]")
            if v and v != user:
                channels.add(v)
    if len(channels) != 1:
        raise Refused(f"{what}: the id that goes with the user's: expected 1, found {len(channels)}")
    channel = channels.pop()
    if channel[0] != "qword":
        raise Refused(f"{what}: {channel} is no id")

    names = _theme_colours(img)
    if not {"channels-default", "interactive-text-active"} <= set(names):
        raise PatchError(f"{what}: the theme lacks the name's colours")
    plain, active = (4 * names.index(n) for n in ("channels-default", "interactive-text-active"))
    key, end = places[0]
    adds = {n: [k for k in range(key, end) if ops[k][0] == "add" and re.fullmatch(rf"r\w+, {n:#x}", ops[k][1])] for n in (plain, active)}
    if [len(v) for v in adds.values()] != [1, 1]:
        raise Refused(f"{what}: {row:#x} does not choose between the name's two colours")
    default, speaks = adds[plain][0], adds[active][0]
    reg = ops[default][1].split(",")[0]
    load = default + 1
    call = next((k for k in range(load, end) if ops[k][0] == "call"), None)
    if (call is None or ops[load] != ("mov", f"edx, dword ptr [{reg}]") or ops[speaks][1].split(",")[0] != reg
            or ops[speaks + 1] != ("jmp", f"{ins[load].address:#x}") or not ops[call][1].startswith("0x")
            or any(_reg64(o.split(", ")[0]) == "rdx" for _, o in ops[load + 1:call])):
        raise Refused(f"{what}: {row:#x} does not hand on the colour it chose")
    test = next((k for k in range(key, end) if ops[k][0] == "cmp" and re.fullmatch(r"byte ptr \[rbp \+ \w+\], 0", ops[k][1])), None)
    if test is None or ops[test + 1][0] != "je":
        raise Refused(f"{what}: {row:#x} does not ask who speaks")
    if _leads_to(ops, at, test + 2, {default, speaks}) != {speaks} or _leads_to(ops, at, at.get(int(ops[test + 1][1], 0)), {default, speaks}) != {default}:
        raise Refused(f"{what}: what {row:#x} asks does not choose the colour")
    speaking = slot(*ops[test], r"byte ptr \[rbp \+ (\w+)\], 0")
    if not speaking or speaking[0] != "byte":
        raise Refused(f"{what}: who speaks is not in the props")

    text_color = int(ops[call][1], 0)
    tb, te = img.func_of(text_color)
    if tb != text_color or te - tb > 0x100 or not _colours_in_place([(x.mnemonic, x.op_str) for x in img.disasm(tb, te)]):
        raise Refused(f"voice_row_text_color: {text_color:#x} does not take (Div, colour)")
    calls = [[k for k in range(*p) if ops[k] == ops[call]] for p in places]
    if [len(c) for c in calls] != [1, 1]:
        raise Refused(f"{what}: {row:#x} colours a name {[len(c) for c in calls]} times")
    back = [ins[c[0] + 1].address - row for c in calls]
    cache.update(row=row, text_color=text_color, user=user[1], channel=channel[1], speaking=speaking[1], name_1=back[0], name_2=back[1])
    return cache


def _leads_to(ops, at, start, goals, most=24):
    """Which of the goals (instructions by number) the code from start on comes to first, over its jumps."""
    found, todo, seen = set(), [start], set()
    while todo:
        k = todo.pop()
        if k is None or k >= len(ops) or len(seen) > most:
            return set()
        if k in seen:
            continue
        seen.add(k)
        if k in goals:
            found.add(k)
            continue
        mn, o = ops[k]
        if mn.startswith("j"):
            if not o.startswith("0x"):
                return set()
            todo.append(at.get(int(o, 0)))
        if mn not in ("jmp", "ret"):
            todo.append(k + 1)
    return found


def sym_channel_list_label(img):
    """The channel list's name label (out, &ElementId, ArcInner<str>*, len): the one function that gets both a
    channel's and a category's name. Each caller fills the id {u8 5, u64 at +8, the key as a static SmolStr at
    +0x10} and takes a reference on the name for the call:
        mov byte [K + 0x10], 0x18; lea r, "ch-name"; mov [K + 0x18], r; mov [K + 0x20], 7; mov [K + 8], id;
        mov byte [K], 5; mov r8, name; lock inc [r8]; jle abort; mov r9, len; ...; call label
    On 2.0.102307 (0x1473e991) no category has such a key any more: there it is the one that the voice row calls so."""
    def called(key, rows=None):
        out = set()
        for at in img.strings(key):
            for site in img.refs(at):
                try:
                    b, end = img.func_of(site)
                except PatchError:
                    continue
                if rows is not None and b not in rows:
                    continue
                f = _label_call(img, site, min(end, site + 0x90), len(key))
                if f is not None:
                    out.add(f)
        return out
    channels = called("ch-name")
    hits = channels & called("cat-name")
    if not any(img.refs(at) for at in img.strings("cat-name")):
        hits = called("ch-name", {b for b in _sidebar_rows(img) if _stack_args(img, b) == 4})
        if hits != channels:
            hits = set()
    if len(hits) != 1:
        raise Refused(f"channel_list_label: {len(hits)} functions get both a channel's and a category's name")
    f = hits.pop()
    if _stack_args(img, f) != 4:
        raise Refused(f"channel_list_label: {f:#x} does not take 4 arguments")
    return f


def _label_call(img, site, end, key_len):
    """The function called with the element id whose key string is taken at `site` (sym_channel_list_label), or None."""
    ins = img.disasm(site, end)
    call = next((k for k, x in enumerate(ins) if x.mnemonic == "call"), None)
    if call is None or not ins[call].op_str.startswith("0x") or ins[0].mnemonic != "lea":
        return None
    reg = ins[0].op_str.split(",")[0]
    wrote = {}      # {(register, displacement): value} of the moves to memory
    for x in ins[1:call]:
        m = re.fullmatch(r"(byte|qword) ptr \[(\w+)(?: ([+-]) (0x[0-9a-f]+|\d+))?\], (\w+)", x.op_str) if x.mnemonic == "mov" else None
        if m:
            wrote[m[2], int(m[4] or "0", 0) * (-1 if m[3] == "-" else 1)] = (m[1], m[5])
    texts = [f"{x.mnemonic} {x.op_str}" for x in ins[1:call]]
    ids = [(b, d) for (b, d), v in wrote.items() if v == ("byte", "5") and wrote.get((b, d + 0x18)) == ("qword", reg)
           and wrote.get((b, d + 0x20)) == ("qword", str(key_len)) and wrote.get((b, d + 8), ("",))[0] == "qword"]
    if len(ids) != 1 or "lock inc qword ptr [r8]" not in texts or not any(t.startswith("mov r9, qword ptr") for t in texts):
        return None
    if [t for t in texts if t.startswith(("mov r8", "lea r8"))][-1:] != [t for t in texts if t.startswith("mov r8, qword ptr")][-1:]:
        return None
    return int(ins[call].op_str, 16)


def _sidebar_rows(img):
    """The two functions that build the channel list's rows: a text channel's and a voice channel's."""
    return {b for b, _ in funcs_referencing(img, "sidebar-channel")} & {f for f, _ in funcs_referencing(img, "APP_CHANNEL_APP_RUNNING")}


def sym_channel_list_item(img):
    """The channel list's text row builder (&item, ...): of the two functions with the sidebar
    channel row strings, the one taking 7 arguments (the other, the voice row, takes 4)."""
    hits = [f for f in _sidebar_rows(img) if _stack_args(img, f) == 7]
    if len(hits) != 1:
        raise PatchError(f"expected 1 channel list item builder, found {len(hits)}")
    return hits[0]


def _location_funcs_any(img, path):
    """Functions that reference a panic Location for `path`, any line."""
    out = set()
    for path, srva in [(p, s) for p in src_path_variants(path) for s in img.strings(p)]:
        want = np.uint64(img.base + srva)
        for sec_rva, q in _qwords(img):
            for i in np.nonzero(q == want)[0]:
                if i + 1 >= len(q) or int(q[i + 1]) != len(path):
                    continue
                for site in img.refs(sec_rva + int(i) * 8):
                    try:
                        out.add(img.func_of(site)[0])
                    except PatchError:
                        pass
    return out


_DESKTOP = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/"


def sym_shown_notice_clear(img):
    """shown_notice_clear ({u32 1, a, b}*, u8, App*): the one function called both from the
    workspace's shown_notice.rs and from platform/rpc_modals.rs (with at most 8 callers)."""
    a = _location_funcs_any(img, _DESKTOP + "discord-desktop-workspace/src\\shown_notice.rs")
    b = _location_funcs_any(img, _DESKTOP + "discord-desktop/src\\platform\\rpc_modals.rs")
    ca, cb = set(), set()
    for f in a:
        ca |= set(_calls_in(img, *img.func_of(f)))
    for f in b:
        cb |= set(_calls_in(img, *img.func_of(f)))
    hits = [t for t in ca & cb if len(_call_sites(img, t)) <= 8]
    if len(hits) != 1:
        raise PatchError(f"expected 1 shown_notice_clear, found {len(hits)}")
    return hits[0]


def _notice_render(img):
    """(renderer, shown_notice_get call site): the notice bar renderer is the caller of
    shown_notice_get that uses the "shown-notice" element id."""
    get = pattern_copies(img, "shown_notice_get")[0]
    users = {b for b, _ in funcs_referencing(img, "shown-notice")}
    sites = [c for c in _call_sites(img, get) if img.func_of(c)[0] in users]
    if len(sites) != 1:
        raise PatchError(f"expected 1 notice renderer call of shown_notice_get, found {len(sites)}")
    return img.func_of(sites[0])[0], sites[0]


def sym_shown_notice_render_ret(img):
    """The return address of the notice renderer's shown_notice_get call (not a function: the
    runtime compares it with the get hook's return address)."""
    _, site = _notice_render(img)
    return site + 5


def sym_message_notice_new(img):
    """message_notice_new (out 0x98, id, id_len, u8 colour, text, label): the notice renderer's
    6-argument callee that only it calls."""
    r, _ = _notice_render(img)
    hits = []
    for t in set(_calls_in(img, *img.func_of(r))):
        try:
            if img.func_of(t)[0] != t:
                continue
        except PatchError:
            continue
        if _stack_args(img, t) == 6 and {img.func_of(c)[0] for c in _call_sites(img, t)} == {r}:
            hits.append(t)
    if len(hits) != 1:
        raise PatchError(f"expected 1 message_notice_new, found {len(hits)}")
    return hits[0]


def _banner_layout(img, f):
    """Why f isn't GlobalBanner's constructor with the layout known from 2.0.101989 and 2.0.102180, or None:
    (out, String* id, u8 kind, bool, String* text) stores kind at +0x149, the bool at +0x14a, no promotion
    look (+0x148), no buttons (0xfffe at +0x40 and +0x70) and no close button (+0x130)."""
    out, regs, stored = None, {"r8": "kind", "r9": "flag"}, {}
    for x in img.disasm(*img.func_of(f)):
        ops = x.op_str.split(", ")
        if x.mnemonic == "call":
            regs = {r: v for r, v in regs.items() if r not in ("rax", "rcx", "rdx", "r8", "r9", "r10", "r11")}
        if x.mnemonic not in ("mov", "xor", "movabs") or len(ops) != 2:
            continue
        dst, src = ops
        if out is None and x.mnemonic == "mov" and src == "rcx" and "[" not in dst:
            out = dst
            continue
        value = 0 if x.mnemonic == "xor" and dst == src else int(src, 0) if re.fullmatch(r"-?(0x[0-9a-f]+|\d+)", src) \
            else regs.get(_reg64(src)) if x.mnemonic != "xor" else None
        if (m := re.fullmatch(r"(\w+) ptr \[(\w+) \+ (0x[0-9a-f]+)\]", dst)):
            if m[2] == out:
                stored[int(m[3], 16)] = (m[1], value)
        elif "[" not in dst:
            regs[_reg64(dst)] = value
    want = {0x149: ("byte", "kind"), 0x14a: ("byte", "flag"), 0x148: ("byte", 0), 0x40: ("word", 0xfffe),
            0x70: ("word", 0xfffe), 0x130: ("qword", 0)}
    wrong = [f"+{at:#x}" for at, what in want.items() if stored.get(at) != what]
    if wrong:
        return "its layout is another one at " + ", ".join(wrong)
    return None if _stack_args(img, f) == 5 else "it does not take 5 arguments"


def _banner_inside(img, f):
    """The constructor that f only wraps, or None. On canary 2.0.102219 the notice's renderer calls
    (out, id*, u8 kind, String* text), which makes the id's String, calls the constructor, sets one
    byte of its own and moves the GlobalBanner out. The constructor must be f's alone, get the kind
    and the text as they came, and f may write only behind what the runtime uses. After it, the only
    call is the memcpy of the 0x150 bytes from where it built them to f's own out."""
    b, e = img.func_of(f)
    if e - b > 0x100 or _stack_args(img, f) != 4:
        return None
    ins, found = img.disasm(b, e), []
    held: "dict[str, str | None]" = {"r8": "kind", "r9": "text"}
    def place(op):
        return _reg64(op) if "[" not in op else op[op.index("["):]
    for i, x in enumerate(ins):
        ops = x.op_str.split(", ")
        if x.mnemonic == "call":
            try:
                t = int(x.op_str, 16)
                if img.func_of(t)[0] == t and _banner_layout(img, t) is None:
                    found.append((t, i, held.get("r8"), held.get("[rsp + 0x20]")))
            except (ValueError, PatchError):
                pass
            held = {k: v for k, v in held.items() if k not in ("rax", "rcx", "rdx", "r8", "r9", "r10", "r11")}
        elif x.mnemonic in ("mov", "movzx") and len(ops) == 2:
            held[place(ops[0])] = held.get(place(ops[1]))
        elif x.mnemonic not in ("cmp", "test", "push", "nop"):
            held.pop(place(ops[0]), None)
    if len(found) != 1 or found[0][2:] != ("kind", "text"):
        return None
    inner, at = found[0][:2]
    if {img.func_of(c)[0] for c in _call_sites(img, inner)} != {f}:
        return None
    for x in ins[at + 1:]:
        m = re.match(r"\w+ ptr \[(\w+)(?: \+ (0x[0-9a-f]+))?", x.op_str)
        if m and x.mnemonic not in ("cmp", "test") and (m[1] in ("rbp", "rsp") or int(m[2] or "0", 16) < 0x14b):
            return None
    def given(k, r):
        """What r was last set to before the call at k, as "mov X" or "lea X"."""
        for x in reversed(ins[:k]):
            if x.mnemonic == "call":
                return None
            if _reg64(x.op_str.split(", ")[0]) == r and x.mnemonic not in ("cmp", "test"):
                return f"{x.mnemonic} {x.op_str.split(', ', 1)[-1]}"
        return None
    calls = [k for k, x in enumerate(ins) if k > at and x.mnemonic == "call"]
    out, made = _kept_out(ins), given(at, "rcx")
    if len(calls) != 1 or not out or not (made or "").startswith("lea [rbp"):
        return None
    k = calls[0]
    if (given(k, "rcx"), given(k, "rdx"), given(k, "r8")) != (f"mov {out}", made, "mov 0x150") or not _is_memcpy(img, ins[k].op_str):
        return None
    return inner


def _is_memcpy(img, op):
    """True if a call's operand is the C runtime's memcpy: it returns its first argument and starts with a
    table for up to 15 bytes."""
    if not op.startswith("0x"):
        return False
    a = int(op, 16)
    ins = [f"{x.mnemonic} {x.op_str}" for x in img.disasm(a, a + 0x10)[:3]]
    return len(ins) == 3 and ins[0] == "mov rax, rcx" and ins[1].startswith("lea r10, [rip ") and ins[2] == "cmp r8, 0xf"


def sym_global_banner_new(img):
    """The constructor of Discord's new notice bar, a GlobalBanner of 0x150 bytes. 2.0.102180 always draws the
    shown notice with it, canary 2.0.102219 through a wrapper (_banner_inside). 2.0.101989 has both, and
    Discord's experiment 2026-11-mana-global-banner chooses.
    In the notice's renderer: the constructor, then the function that puts the close button in (+0x130 and
    +0x138, a closure whose call is shown_notice_dismiss_click)."""
    import struct
    r, site = _notice_render(img)
    calls = [int(x.op_str, 16) for x in img.disasm(*img.func_of(r))
             if x.address > site and x.mnemonic == "call" and x.op_str.startswith("0x")]
    click, hits, why = None, [], {}
    for f, attach in zip(calls, calls[1:]):
        try:
            if img.func_of(f)[0] != f or img.func_of(attach)[0] != attach:
                continue
        except PatchError:
            continue
        ins = list(img.disasm(*img.func_of(attach)))
        puts = {m[1] for x in ins if x.mnemonic == "mov" and (m := re.match(r"qword ptr \[r\w+ \+ (0x13[08])\], r", x.op_str))}
        if puts != {"0x130", "0x138"}:
            continue
        click = click or sym_shown_notice_dismiss_click(img)
        tables = [img.rva_to_off(rip_target(x)) for x in ins if x.mnemonic == "lea" and "rip" in x.op_str]
        if not any(struct.unpack("<6Q", bytes(img.data[t:t + 48])) == (0, 0x10, 8, *[img.base + click] * 3) for t in tables):
            continue
        if (no := _banner_layout(img, f)):
            inner = _banner_inside(img, f)
            if inner is None:
                why[f] = no
            else:
                hits.append(inner)
        else:
            hits.append(f)
    if len(hits) != 1:
        raise PatchError(f"expected 1 global_banner_new, found {len(hits)}"
                         + "".join(f"; {f:#x}: {no}" for f, no in why.items()))
    return hits[0]


def sym_shown_notice_dismiss_click(img):
    """The notice's Dismiss click closure (self {a, b}, event, window, App*): `mov r8, r9;
    mov rax, [rcx]; mov rdx, [rcx + 8]; mov rcx, rax; jmp f` where f calls shown_notice_get."""
    import struct
    get = pattern_copies(img, "shown_notice_get")[0]
    d = _text_bytes(img)
    pre = bytes.fromhex("4d89c8488b01488b51084889c1e9")
    hits, i = [], 0
    while (i := d.find(pre, i)) >= 0:
        rva = img.text_rva + i
        tgt = rva + len(pre) + 4 + struct.unpack("<i", d[i + len(pre):i + len(pre) + 4])[0]
        i += 1
        try:
            if get in _calls_in(img, *img.func_of(tgt)):
                hits.append(rva)
        except PatchError:
            pass
    if len(hits) != 1:
        raise PatchError(f"expected 1 notice dismiss closure, found {len(hits)}")
    return hits[0]


# ---- nav menus (runtime/ui/nav_menus.cpp) on builds where the 2.0.101321 patterns no longer fit.
# 2.0.101652 inlined the menus' Vec::push into the builders (`if len == cap { grow_one(&vec) }
# memcpy(ptr + len * size, item, size); len += 1`), grew the user/channel item 0x210 -> 0x218 and
# the server menu record 0x488 -> 0x498, and called the u64-capturing item constructor directly
# (the old 3-argument wrapper is gone). Every finder below works from the builders (found by
# their strings) and the shape of what they do with the item list, and holds on both builds.

def _menu_fn(img, name):
    """A menu builder (or other nav-menus symbol): its pattern, else its ids (_MENU_IDS), else its
    reference rule. Ids and reference rules naming different functions is refused."""
    cache = img.__dict__.setdefault("_menu_cache", {})
    if name not in cache:
        try:
            cache[name] = pattern_copies(img, name)[0]
        except PatchError as e:
            by_ids, no_ids = None, None
            if name in _MENU_IDS:
                try:
                    by_ids = _menu_by_ids(img, name)
                except Refused:
                    raise
                except PatchError as e2:
                    no_ids = e2
            rva, why = _anchor(img, name)
            if by_ids is not None:
                if rva is not None and rva != by_ids:
                    raise Refused(f"{name}: its ids name {by_ids:#x}, its anchor rules {rva:#x}")
                rva = by_ids
            if rva is None:
                raise PatchError(f"{name} not found ({e}; " + (f"ids: {no_ids}; " if no_ids else "") +
                                 f"anchors: {why})")
            cache[name] = rva
    return cache[name]


# The server, group DM and channel menus by what they are made of: the one function with a panic Location of
# the menu's source file that references every item id below. Their patterns and the neighbouring
# strings their reference rules count on change from build to build (2.0.102168 moved two of the
# server menu's); the ids are the menu's items. Other functions of the same file reference some of
# them (the server menu's click handler, 2.0.101321's second server menu), none all of them.
_MENU_IDS = {
    "menu_guild_build": (_DESKTOP + "discord-desktop-channel-list-view/src\\guild_menu.rs",
                         ("MARK_AS_READ", "MUTE_SERVER", "UNMUTE_SERVER", "NOTIFICATION_SETTINGS",
                          "PRIVACY_SETTINGS", "SERVER_SETTINGS", "CREATE_CHANNEL", "CREATE_CATEGORY",
                          "SCHEDULE_EVENT", "LEAVE_SERVER", "HIDE_MUTED_CHANNELS", "MOVE_TO_MENU")),
    "menu_gdm_build": (_DESKTOP + "discord-desktop-friends/src\\nav\\menus\\group_dm.rs",
                       ("MARK_AS_READ", "INSTANT_INVITES", "EDIT_GDM", "LEAVE_GROUP_DM", "COPY_ID_CHANNEL")),
    # channels and categories share one builder (OPEN_CHAT is gone since 2.0.101989)
    "menu_channel_build": (_DESKTOP + "discord-desktop-channel-list/src\\channel_menu.rs",
                           ("MARK_AS_READ", "EDIT_CHANNEL", "EDIT_CATEGORY", "DELETE_CATEGORY", "COLLAPSE_CATEGORY",
                            "COLLAPSE_ALL_CATEGORIES")),
}


def _funcs_naming(img, text):
    """Functions with a RIP-relative reference to an occurrence of text (sites no function covers
    are left out)."""
    out = set()
    for at in img.strings(text):
        for site in img.refs(at):
            try:
                out.add(img.func_of(site)[0])
            except PatchError:
                pass
    return out


def _reply_quotes(img):
    """What builds a message's reply preview (plugins/replyTimestamp/native.cpp): out(props), the one kind of function with all
    four texts for a message that isn't shown. [address], one, or two since canary 2.0.102307: the crate that draws the
    timeline has a copy of its own, and prepared rows, pins and the rest use the other. Two only count when they write the
    same fields in the same order: the places in out are read from the first."""
    if "_reply_quotes" not in img.__dict__:
        texts = ("Original message was deleted", "Blocked message", "Ignored message", "Message could not be loaded")
        hits = sorted(set.intersection(*(_funcs_naming(img, t) for t in texts)))
        if not hits or len(hits) > 2:
            raise PatchError(f"reply_quote: expected one or two functions with the texts of a reply preview, found {len(hits)}")
        if len(hits) == 2:
            wrote = [_writes_of_reply_quote(img, f) for f in hits]
            if len(wrote[0]) < 15 or wrote[0] != wrote[1]:
                raise PatchError(f"reply_quote: {hits[0]:#x} and {hits[1]:#x} do not write the same")
        img._reply_quotes = hits
    return img._reply_quotes


def _writes_of_reply_quote(img, f):
    """What it stores through registers that calls keep: [(how, the place without its register)], in order."""
    at = r"(\w+ ptr) \[(?:rbx|rsi|rdi|r1[2-5])( \+ 0x[0-9a-f]+)?\], "
    return [(x.mnemonic, m[1], m[2]) for x in img.disasm(*img.func_of(f)) if x.mnemonic.startswith("mov") and (m := re.match(at, x.op_str))]


def sym_reply_quote(img):
    return _reply_quotes(img)[0]


def sym_reply_quote_b(img):
    """The second copy of reply_quote. An older Cinder hooks the first alone, which is right for the previews it builds."""
    hits = _reply_quotes(img)
    if len(hits) == 1:
        raise Absent("reply_quote_b: one function builds every reply preview")
    return hits[1]


def _helps(img, g, f, here):
    """Whether f calls g, and only functions in `here` do."""
    try:
        callers = {img.func_of(c)[0] for c in _call_sites(img, g)}
    except PatchError:
        return False
    return g != f and f in callers and callers <= here


def _menu_by_ids(img, name):
    """The menu builder `name` by its source file and item ids (_MENU_IDS). Refused when more than
    one function has them all; PatchError when none has (the reference rules may still find it)."""
    path, ids = _MENU_IDS[name]
    hits = set(_location_funcs_any(img, path))
    if not hits:
        raise PatchError(f"{name}: no function has a Location of {path.rsplit(chr(92), 1)[-1]}")
    here, named = set(hits), {t: _funcs_naming(img, t) for t in ids}
    hits = {f for f in here if all(f in named[t] for t in ids)}
    if not hits:
        # canary 2.0.102307: some items are made in functions of their own that only this file calls. The builder
        # still names most of the ids itself.
        most = {f for f in here if 2 * sum(f in named[t] for t in ids) > len(ids)}
        hits = {f for f in most if all(f in named[t] or any(_helps(img, g, f, here) for g in named[t]) for t in ids)}
    if not hits:
        lost = [t for t in ids if not here & named[t]]
        raise PatchError(f"{name}: no function of its file references all its ids" + (f" (not {', '.join(map(repr, lost))})" if lost else ""))
    if len(hits) > 1:
        raise Refused(f"{name}: {len(hits)} functions of its file reference all its ids: " +
                      ", ".join(f"{f:#x}" for f in sorted(hits)))
    return hits.pop()


def _menu_ins(img, f):
    cache = img.__dict__.setdefault("_menu_ins", {})
    if f not in cache:
        b, e = img.func_of(f)
        cache[f] = list(img.disasm(b, e))
    return cache[f]


def _imm(op):
    try:
        return int(op, 16)
    except ValueError:
        return None


def _rbp_slot(op_str, prefix):
    """D of `<prefix>[rbp + D]` (an operand string), else None."""
    if not op_str.startswith(prefix + "[rbp + ") or not op_str.endswith("]"):
        return None
    return _imm(op_str[len(prefix) + 7:-1])


def _grow_one_size(img, f):
    """Element size of a RawVec::grow_one (`sub rsp, 0x28; mov rdx, [rcx]; mov qword ptr
    [rsp + 0x20], size; mov r8d, 1; mov r9d, align; call finish_grow ...`), else None."""
    try:
        b, e = img.func_of(f)
    except PatchError:
        return None
    if b != f or e - b > 0x60:
        return None
    ins = list(img.disasm(b, min(e, b + 0x20)))
    ops = [(x.mnemonic, x.op_str) for x in ins[:5]]
    if len(ops) < 5 or ops[0] != ("sub", "rsp, 0x28") or ops[1] != ("mov", "rdx, qword ptr [rcx]") \
            or ops[3] != ("mov", "r8d, 1") or ops[2][0] != "mov" \
            or not ops[2][1].startswith("qword ptr [rsp + 0x20], "):
        return None
    return _imm(ops[2][1].split(", ")[1])


def _push_sites(img, f):
    """Vec::push sites in f: [(index of the grow_one call, grow_one, element size)]: a call of a
    grow_one followed within 4 instructions by `imul r, r, size` of that size."""
    ins = _menu_ins(img, f)
    out = []
    for i, x in enumerate(ins):
        if x.mnemonic != "call" or not x.op_str.startswith("0x"):
            continue
        g = int(x.op_str, 16)
        for y in ins[i + 1:i + 5]:
            parts = y.op_str.split(", ")
            if y.mnemonic == "imul" and len(parts) == 3:
                size = _imm(parts[2])
                if size and 0x100 <= size <= 0x800 and _grow_one_size(img, g) == size:
                    out.append((i, g, size))
                break
    return out


def _menu_small_callees(img, f, limit=0x80):
    out = []
    for x in _menu_ins(img, f):
        if x.mnemonic == "call" and x.op_str.startswith("0x"):
            t = int(x.op_str, 16)
            try:
                b, e = img.func_of(t)
            except PatchError:
                continue
            if b == t and e - b <= limit and t not in out:
                out.append(t)
    return out


def _menu_grow(img, builders):
    """(grow_one, element size) of the item list the builders push to: inline pushes in the
    builders (2.0.101652) or in a small push function they call (2.0.101321). All must agree."""
    cache = img.__dict__.setdefault("_menu_grow", {})
    key = tuple(builders)
    if key in cache:
        return cache[key]
    found = {}
    for name in builders:
        f = _menu_fn(img, name)
        for g in [f] + _menu_small_callees(img, f):
            for _, grow, size in _push_sites(img, g):
                found[(grow, size)] = found.get((grow, size), 0) + 1
    if len(found) != 1:
        raise PatchError(f"{'/'.join(builders)}: expected 1 item list grow_one, found "
                         f"{[(hex(g), hex(s), n) for (g, s), n in found.items()]}")
    cache[key] = next(iter(found))
    return cache[key]


def sym_menu_items_grow(img):
    """RawVec<item>::grow_one(&vec) of the user, channel and group DM menus' item list."""
    return _menu_grow(img, ("menu_channel_build", "menu_gdm_build"))[0]


def sym_menu_guild_items_grow(img):
    """RawVec<record>::grow_one(&vec) of the server menu's record list."""
    return _menu_grow(img, ("menu_guild_build",))[0]


def _is_item_ctor(img, f, size):
    """A user/channel menu item constructor writing a `size`-byte item: Rc'd closure data at
    out+0x10 and its vtable (a RIP address) at out+0x18, and the item body (size - 0x30 bytes:
    0x1e0 of 0x210 on 2.0.101321, 0x1e8 of 0x218 on 2.0.101652) copied to out+0x20."""
    try:
        b, e = img.func_of(f)
    except PatchError:
        return False
    if b != f or e - b > 0x100:
        return False
    body = size - 0x30
    ops = [(x.mnemonic, x.op_str) for x in img.disasm(b, e)]
    copies = ("mov", f"ecx, {body:#x}") in ops or ("mov", f"r8d, {body:#x}") in ops
    plus20 = any(m == "lea" and o.endswith(" + 0x20]") for m, o in ops)
    data = any(m == "mov" and o.startswith("qword ptr [r") and "+ 0x10], r" in o for m, o in ops)
    vt = any(a[0] == "lea" and "[rip + " in a[1] and b_[0] == "mov" and "+ 0x18], " in b_[1]
             for a, b_ in zip(ops, ops[1:]))
    return copies and plus20 and data and vt


def _rc_u64_new(img, f):
    """True for Rc::new(u64): allocates an 0x18-byte RcBox and stores the value at +0x10."""
    try:
        b, e = img.func_of(f)
    except PatchError:
        return False
    if b != f or e - b > 0x60:
        return False
    ops = [(x.mnemonic, x.op_str) for x in img.disasm(b, e)]
    return any(o in (("mov", "ecx, 0x18"), ("mov", "edx, 0x18")) for o in ops) and \
        ("mov", "qword ptr [rax + 0x10], rsi") in ops and ("mov", "qword ptr [rax + 8], rcx") in ops


def sym_menu_item_new_inner(img):
    """fn(out, &label, flag: u8, flag: u8, capture: u64 (5th, on the stack)) -> out: an item whose
    click closure captures a u64 (Rc::new(u64) at out+0x10), as the channel menu builds it.
    Phoenix has one copy per closure type, identical but for the vtable; Cinder replaces the
    click anyway, so the copy the channel builder calls will do. 2.0.101321's builder calls it
    through a wrapper (out, &label, u64) (menu_item_new_u64: `mov [rsp + 0x20], r8; xor r8d,
    r8d; call`), 2.0.101652's directly."""
    _, size = _menu_grow(img, ("menu_channel_build", "menu_gdm_build"))
    def u64_ctor(t):
        if not _is_item_ctor(img, t, size):
            return False
        b, e = img.func_of(t)
        return any(_rc_u64_new(img, c) for c in _calls_in(img, b, e))
    cands = set()
    for x in _menu_ins(img, _menu_fn(img, "menu_channel_build")):
        if x.mnemonic != "call" or not x.op_str.startswith("0x"):
            continue
        t = int(x.op_str, 16)
        if u64_ctor(t):
            cands.add(t)
            continue
        try:   # the wrapper
            b, e = img.func_of(t)
        except PatchError:
            continue
        if b != t or e - b > 0x30:
            continue
        w = list(img.disasm(b, e))
        ops = [(y.mnemonic, y.op_str) for y in w]
        if ("mov", "qword ptr [rsp + 0x20], r8") in ops and ("xor", "r8d, r8d") in ops:
            inner = [int(y.op_str, 16) for y in w if y.mnemonic == "call" and y.op_str.startswith("0x")]
            if len(inner) == 1 and u64_ctor(inner[0]):
                cands.add(inner[0])
    cands = sorted(cands)
    # Copies for different closures: the same instructions, other targets (their vtables).
    same = cands and all(_norm_code(img, c)[0] == _norm_code(img, cands[0])[0] and
                         [r for r, _ in _norm_code(img, c)[1]] == [r for r, _ in _norm_code(img, cands[0])[1]]
                         for c in cands)
    if not same:
        raise PatchError(f"menu_item_new_inner: expected 1 u64 item constructor in the channel menu, found {[hex(c) for c in cands]}")
    return cands[0]


# ---- where a menu item keeps its parts, for the sizes runtime/core/menu_layout.h doesn't know (canary 2.0.102307)

_ITEM_PART = re.compile(   # fn(out, item, value): writes it at item + 0x20 (or + 0x30, a submenu) + offset, moves the item
    rb"\x56\x48\x83\xec\x20\x48\x89\xce\x48\x8b\x0a\x48\x83\xe9\x02\xb8\x01\0\0\0\x48\x0f\x43\xc1\x48\x85\xc0\x74."
    rb"\x48\x83\xf8\x01\x75.\xb8\x30\0\0\0\xeb.\xb8\x20\0\0\0"
    rb"(?:(?P<word>\x66\x44\x89\x84\x02)|(?P<unless>\x41\x80\xf0\x01\x44\x88\x84\x02)|(?P<byte>\x44\x88\x84\x02)|(?P<two>\xc6\x84\x02(?=....\x02)))"
    rb"(?P<at>....)\x02?\x41\xb8(?P<size>....)", re.S)


def _menu_item_parts(img):
    """{label, id, icon, icon_2, disabled, danger} of the message, user, channel and group DM menus' items. The label
    and the id (None in a fresh item) are where the template behind menu_item_new_inner puts them, the others where the
    small functions write that set one part of an item: two of them the icons (each with a hundred callers, every
    other u16 with few), one the opposite of its argument (enabled), one a 2 (red), which another sets from its
    argument."""
    size = _menu_grow(img, ("menu_channel_build", "menu_gdm_build"))[1]
    t = img.secs[".text"]
    sets = {"word": {}, "unless": {}, "byte": {}, "two": {}}
    for m in _ITEM_PART.finditer(img.data, t.PointerToRawData, t.PointerToRawData + t.SizeOfRawData):
        if int.from_bytes(m["size"], "little") == size:
            at = 0x20 + int.from_bytes(m["at"], "little")
            sets[m.lastgroup if m.lastgroup in sets else next(k for k in sets if m[k])][at] = \
                len(_call_sites(img, m.start() - t.PointerToRawData + t.VirtualAddress))
    most = max(sets["word"].values(), default=0)
    icons = sorted(at for at, n in sets["word"].items() if n * 4 >= most)
    danger = [at for at in sets["two"] if at in sets["byte"]]
    if most < 20 or len(icons) > 2 or len(danger) != 1 or len(sets["unless"]) != 1:
        raise PatchError(f"menu item parts: icons {[hex(a) for a in icons]}, red {[hex(a) for a in danger]}, "
                         f"greyed out {[hex(a) for a in sets['unless']]}")
    new = next((int(x.op_str, 16) for x in _menu_ins(img, sym_menu_item_new_inner(img)) if x.mnemonic == "call"), None)
    ops, off = [], img.rva_to_off(new)   # a leaf: .pdata doesn't have it
    for x in img.cs.disasm(bytes(img.data[off:off + 0x200]), new):
        ops.append(f"{x.mnemonic} {x.op_str}")
        if x.mnemonic == "ret":
            break
    label = [int(m[1], 16) for a, b in zip(ops, ops[1:]) if a == "movups xmm0, xmmword ptr [rdx]"
             and (m := re.fullmatch(r"movups xmmword ptr \[rax \+ (0x[0-9a-f]+)\], xmm0", b))]
    if len(label) != 1 or "mov cl, 0xff" not in ops or f"mov byte ptr [rax + {label[0] + 0x18:#x}], cl" not in ops:
        raise PatchError("menu item parts: no label with an empty id behind it in a fresh item")
    out = {"label": label[0] + 0x20, "id": label[0] + 0x38, "icon": icons[0], "disabled": next(iter(sets["unless"])), "danger": danger[0]}
    return {**out, "icon_2": icons[1]} if len(icons) == 2 else out


def _menu_record_parts(img):
    """The same of a record of the server menu. Its constructor, (out, id, len, &label), puts the label behind the id.
    The others are what the functions that make records write into one: the same u16 in two places 4 bytes apart (the
    icons), a 2 as a byte (red), and in the server menu's builder the opposite of a flag (greyed out)."""
    from collections import Counter
    size, new = _menu_grow(img, ("menu_guild_build",))[1], sym_menu_guild_item_new(img)
    store = re.compile(r"(xmmword|word|byte) ptr \[(r(?!bp|sp)\w+) \+ (0x[0-9a-f]+)\], (\w+)")
    ops = [(x.mnemonic, x.op_str) for x in _menu_ins(img, new)]
    texts = [int(m[3], 16) for a, b in zip(ops, ops[1:]) if a[0] == b[0] == "movups" and a[1].startswith("xmm0, xmmword ptr [r")
             and (m := store.fullmatch(b[1]))]
    if len(texts) != 2 or texts[0] != texts[1] + 0x18:
        raise PatchError(f"menu record parts: its texts are at {[hex(a) for a in texts]}")
    words, pairs, red, grey = Counter(), Counter(), Counter(), set()
    build = _menu_fn(img, "menu_guild_build")
    for f in {img.func_of(c)[0] for c in _call_sites(img, new)}:
        ins, wrote, seen = _menu_ins(img, f), {}, set()
        for k, x in enumerate(ins):
            m = store.fullmatch(x.op_str) if x.mnemonic == "mov" else None
            if not m or not size - 0x40 < int(m[3], 16) < size:
                continue
            at = int(m[3], 16)
            if m[1] == "word":
                wrote.setdefault(m[4], set()).add(at)
            elif m[4] == "2":
                seen.add(at)
            elif f == build and any(y.mnemonic == "xor" and y.op_str == f"{m[4]}, 1" for y in ins[max(k - 2, 0):k]):
                grey.add(at)
        words.update({at for v in wrote.values() for at in v})
        pairs.update({at for v in wrote.values() for at in v if at + 4 in v and at + 2 not in v})
        red.update(seen)
    icon = (pairs or words).most_common(2)
    if not icon or icon[0][1] < 5 or len(icon) > 1 and icon[1][1] * 2 > icon[0][1] or len(grey) != 1 or not red \
            or len(red) > 1 and red.most_common(2)[1][1] * 4 > red.most_common(1)[0][1]:
        raise PatchError(f"menu record parts: icons {[(hex(a), n) for a, n in icon]}, greyed out {[hex(a) for a in grey]}, "
                         f"red {[(hex(a), n) for a, n in red.most_common(3)]}")
    out = {"label": texts[0], "id": texts[1], "icon": icon[0][0], "disabled": grey.pop(), "danger": red.most_common(1)[0][0]}
    return {**out, "icon_2": icon[0][0] + 4} if pairs else out


def _menu_part(kind, part):
    known, builders, read = {"item": ((0x210, 0x218, 0x220), ("menu_channel_build", "menu_gdm_build"), _menu_item_parts),
                             "record": ((0x488, 0x498, 0x4b0), ("menu_guild_build",), _menu_record_parts)}[kind]

    def find(img):
        if _menu_grow(img, builders)[1] in known:
            raise FieldDefault(f"menu_{kind}_{part}: core/menu_layout.h knows this size")
        cache = img.__dict__.setdefault("_menu_parts", {})
        if kind not in cache:
            try:
                cache[kind] = read(img)
            except PatchError as e:
                cache[kind] = e
        if isinstance(cache[kind], PatchError):
            raise cache[kind]
        if part not in cache[kind]:
            raise FieldDefault(f"menu_{kind}_{part}: these have one icon")
        return cache[kind][part]
    return find


DERIVED_FIELDS.update({f"menu_{kind}_{part}": _menu_part(kind, part) for kind in ("item", "record")
                       for part in ("label", "id", "icon", "icon_2", "disabled", "danger")})


def _thunk_target(img, f):
    """f, or the function a `jmp` thunk at f leads to."""
    ins = list(img.disasm(f, f + 8))
    if ins and ins[0].mnemonic == "jmp" and ins[0].op_str.startswith("0x"):
        return int(ins[0].op_str, 16)
    return f


def _vec_moves(img, f):
    """Calls in f that get a Vec moved into a temporary as their second argument:
    `mov rax, [rbp + V + 0x10]; lea rdx, [rbp + T]; mov [rdx + 0x10], rax; movups xmm0, [rbp + V];
    movaps [rdx], xmm0; ...; call F`. Returns [(V, F)] (F with thunks followed)."""
    ins = _menu_ins(img, f)
    out = []
    for i, x in enumerate(ins):
        if x.mnemonic != "movaps" or x.op_str != "xmmword ptr [rdx], xmm0" or i < 4:
            continue
        v = _rbp_slot(ins[i - 1].op_str, "xmm0, xmmword ptr ") if ins[i - 1].mnemonic == "movups" else None
        if v is None or ins[i - 2].op_str != "qword ptr [rdx + 0x10], rax" or not ins[i - 3].op_str.startswith("rdx, "):
            continue
        if _rbp_slot(ins[i - 4].op_str, "rax, qword ptr ") != v + 0x10:
            continue
        for y in ins[i + 1:i + 9]:
            if y.mnemonic == "call" and y.op_str.startswith("0x"):
                out.append((v, _thunk_target(img, int(y.op_str, 16))))
                break
            if y.mnemonic == "call":
                break
    return out


def _pushed_vecs(img, f):
    """V of `lea rcx, [rbp + V]` right before the inlined pushes' grow_one calls in f."""
    ins = _menu_ins(img, f)
    out = set()
    for i, _, _ in _push_sites(img, f):
        v = _rbp_slot(ins[i - 1].op_str, "rcx, ") if ins[i - 1].mnemonic == "lea" else None
        if v is not None:
            out.add(v)
    return out


def _menu_finisher(img, builders):
    """The function each builder hands its item list to (moved, as the second argument). Where
    the builders push inline, only moves of the list they push to count."""
    found = None
    for name in builders:
        f = _menu_fn(img, name)
        vecs = _pushed_vecs(img, f)
        got = {F for v, F in _vec_moves(img, f) if not vecs or v in vecs}
        found = got if found is None else found & got
    if not found or len(found) != 1:
        raise PatchError(f"{'/'.join(builders)}: expected 1 finishing function, found {[hex(x) for x in found or ()]}")
    return found.pop()


def sym_menu_finish(img):
    """fn(out, Vec<item>) finishing the channel and group DM menus (called through a thunk)."""
    return _menu_finisher(img, ("menu_channel_build", "menu_gdm_build"))


def sym_menu_guild_finish(img):
    """fn(out, Vec<record>) finishing the server menu (and its "Move to" submenu)."""
    return _menu_finisher(img, ("menu_guild_build",))


def _user_menu_kinds(img):
    """The user menu where Phoenix builds it from a list of item kinds (2.0.101989): {"build",
    "items", "kind", "collect", and "guild" and "members" where both are found}. The per-kind
    builder (builders.rs, "Mark As Read" among its labels) and the list builder call each other
    (submenus); the list builder's one other caller that hands the list to the collector right after
    is the user menu builder, (out, user, Option<GuildId>, &options, ...) as on 2.0.101652:
    `lea rcx, [rbp + D]; call items` ... `lea rdx, [rbp + D]; call collect`. The per-kind
    builder collects its submenus with the same collector. Its two other callers loop over the
    kinds themselves, (out, user, guild, ...): the guild settings members page's (its caller names
    "guild settings members page") and the server one. Nothing calls the server one directly: it
    sits next to the user menu builder in an .rdata table of user menu builders (RVA 0x14260c20 on
    2.0.101989, registered by 0x14052a5), so it is taken only where it hands the per-kind builder
    the {Some, guild} it builds from its own r8 (_r8_some_to)."""
    cache = img.__dict__.setdefault("_user_menu_kinds", {})
    if "v" not in cache:
        try:
            cache["v"] = _user_menu_kinds_find(img)
        except PatchError as e:
            cache["v"] = e
    if isinstance(cache["v"], PatchError):
        raise cache["v"]
    return cache["v"]


def _direct_callees(img, f):
    """Targets of f's `call rel32`s (empty where f is not a function start)."""
    try:
        b, _ = img.func_of(f)
    except PatchError:
        return set()
    if b != f:
        return set()
    return {int(x.op_str, 16) for x in _menu_ins(img, f) if x.mnemonic == "call" and x.op_str.startswith("0x")}


def _r8_some_to(img, f, callee):
    """True if f builds Option{Some, its r8} on its stack and hands it to callee as r8: a copy of
    the incoming r8 into a callee-saved register, taken before r8 is written or anything is called
    (`mov R, r8`), then `mov e?x, 1; mov [rbp + X], r?x` (or `mov qword ptr [rbp + X], 1`) and
    `mov [rbp + X + 8], R` with R unchanged since, and
    `lea r8, [rbp + X]` shortly before `call callee` (2.0.101989's server user menu builder)."""
    import re
    ins = _menu_ins(img, f)

    def regs(r):
        return {r, r + "d"} if r[1].isdigit() else {r, "e" + r[1:]}

    def writes(x, r):
        ops = x.op_str.split(", ")
        return x.mnemonic not in ("cmp", "test", "push") and ops[0] in regs(r)

    copies = {}
    for i, x in enumerate(ins[:32]):
        ops = x.op_str.split(", ")
        if x.mnemonic == "mov" and len(ops) == 2 and ops[1] == "r8" and                 ops[0] in ("rbx", "rsi", "rdi", "r12", "r13", "r14", "r15"):
            copies[ops[0]] = i
        elif x.mnemonic == "call" or writes(x, "r8"):
            break
    store = re.compile(r"^qword ptr \[rbp \+ (0x[0-9a-f]+)\], (\w+)$")
    slots = set()
    for i in range(1, len(ins) - 1):
        m, n = store.match(ins[i].op_str), store.match(ins[i + 1].op_str)
        if ins[i].mnemonic != "mov" or ins[i + 1].mnemonic != "mov" or not m or not n:
            continue
        x, src = int(m.group(1), 16), m.group(2)
        prev = ins[i - 1].op_str.split(", ")
        tag = src == "1" or (ins[i - 1].mnemonic == "mov" and prev[1:] == ["1"]
                             and re.match(r"^r[a-z0-9]+$", src) and prev[0] in regs(src))
        r = n.group(2)
        if tag and int(n.group(1), 16) == x + 8 and r in copies and copies[r] < i \
                and not any(writes(y, r) for y in ins[copies[r] + 1:i + 1]):
            slots.add(x)
    for j, x in enumerate(ins):
        if x.mnemonic == "lea" and x.op_str in {f"r8, [rbp + {s:#x}]" for s in slots}:
            for y in ins[j + 1:j + 7]:
                if y.mnemonic == "call":
                    if y.op_str == hex(callee):
                        return True
                    break
                if writes(y, "r8"):
                    break
    return False


def _user_menu_kinds_find(img):
    here = _location_funcs_any(img, _DESKTOP + "discord-desktop-profile/src\\nav\\user_menu\\builders.rs")
    labelled = set()
    for f, _ in funcs_referencing(img, "Mark As Read"):
        try:
            labelled.add(img.func_of(f)[0])
        except PatchError:
            pass

    def back(f):
        """What f calls that calls f too."""
        return [t for t in _direct_callees(img, f) if t != f and f in _direct_callees(img, t)]

    kinds = labelled & here
    # canary 2.0.102307: the per-kind builder doesn't name its file any more. Of the functions with the label it is the
    # one that the list builder calls back, and the menu's builder, found from it below, still names the file.
    unnamed = not kinds
    if unnamed:
        kinds = {f for f in labelled if back(f)}
    if len(kinds) != 1:
        raise PatchError(f"user menu kinds: {len(kinds)} builders.rs functions label Mark As Read")
    kind = kinds.pop()
    items = back(kind)
    if len(items) != 1:
        raise PatchError(f"user menu kinds: {[hex(t) for t in items]} call the per-kind builder back")
    items = items[0]
    # canary 2.0.102219 has a second caller besides the menu's builder, the menu of a user that isn't loaded:
    # it keeps the list as it is. The builder hands its list on to the collector right away.
    hands, shared = [], _direct_callees(img, kind)
    for b in sorted({img.func_of(c)[0] for c in _call_sites(img, items)} - {kind}):
        ins = _menu_ins(img, b)
        at = [i for i, x in enumerate(ins) if x.mnemonic == "call" and x.op_str == hex(items)]
        for i in at:
            slot = _reg_slot(ins, i, "rcx")
            call = next((k for k in range(i + 1, min(len(ins), i + 12)) if ins[k].mnemonic == "call"), None)
            if call is not None and slot is not None and ins[call].op_str.startswith("0x") and \
                    _reg_slot(ins, call, "rdx") == slot and int(ins[call].op_str, 16) in shared:
                hands.append((b, int(ins[call].op_str, 16), len(at)))
    if len(hands) != 1 or hands[0][2] != 1:
        raise PatchError("user menu kinds: the list builder's callers that hand its list to a collector: "
                         f"{[hex(b) for b, _, _ in hands]}, expected one that builds one list")
    build, collect, _ = hands[0]
    if unnamed and build not in here:
        raise PatchError(f"user menu kinds: neither the per-kind builder nor the menu's builder {build:#x} is in builders.rs")
    out = {"build": build, "items": items, "kind": kind, "collect": collect}
    others = {img.func_of(c)[0] for c in _call_sites(img, kind)} - {items}
    members = {f for f in others
               if any(r.startswith("S:guild settings members") for c in _call_sites(img, f)
                      for r in func_refs(img, img.func_of(c)[0]))}
    # 2.0.102180 has a third, which gives the per-kind builder no guild: neither of the two
    guilds = {f for f in others - members if _r8_some_to(img, f, kind)}
    if len(members) == 1 and len(guilds) == 1:
        m, g = members.pop(), guilds.pop()
        if collect in _direct_callees(img, m) and collect in _direct_callees(img, g):
            out["members"], out["guild"] = m, g
    return out


def _user_menu_kinds_part(part):
    def find(img):
        v = _user_menu_kinds(img)
        if part not in v:
            raise PatchError(f"user menu kinds: no {part} builder (expected two besides the list builder's caller)")
        return v[part]
    return find


def sym_menu_profile_actions_build(img):
    """fn(out Vec<item>, user, Option<GuildId>, ...): the profile's "..." menu, the one function of
    user_menu.rs naming full_profile_overflow_menu, with one caller (2.0.101321, 2.0.101652 and
    2.0.101989: 2.0.101989 moved its items' labels into small helpers)."""
    here = _location_funcs_any(img, _DESKTOP + "discord-desktop-profile/src\\nav\\user_menu.rs")
    hits = set()
    for f, _ in funcs_referencing(img, "full_profile_overflow"):
        if f in here:
            try:
                hits.add(img.func_of(f)[0])
            except PatchError:
                pass
    if len(hits) != 1:
        raise PatchError(f"menu_profile_actions_build: {len(hits)} user_menu.rs functions name full_profile_overflow")
    f = hits.pop()
    if len(_call_sites(img, f)) != 1:
        raise PatchError("menu_profile_actions_build: expected 1 caller")
    return f


def sym_menu_user_collect(img):
    """fn(out, &Vec<item>): collects the user menu's items inside its builder: the callee called
    twice there (the list's address in rdx) and nowhere else that strides by the item size
    (2.0.101652 has a generic Vec<item> collector of the same shape with 46 callers)."""
    _, size = _menu_grow(img, ("menu_channel_build", "menu_gdm_build"))
    f = _menu_fn(img, "menu_user_build")
    ins = _menu_ins(img, f)
    calls = {}
    for i, x in enumerate(ins):
        if x.mnemonic == "call" and x.op_str.startswith("0x") and i >= 2 and \
                any(y.mnemonic == "lea" and y.op_str.startswith("rdx, [rbp + ") for y in ins[i - 2:i]):
            t = int(x.op_str, 16)
            calls[t] = calls.get(t, 0) + 1
    cands = []
    for t, n in calls.items():
        if n != 2:
            continue
        try:
            b, e = img.func_of(t)
        except PatchError:
            continue
        if b == t and e - b <= 0x400 and len(_call_sites(img, t)) == 2 and any(y.mnemonic == "imul" and y.op_str.endswith(f", {size:#x}")
                                             for y in img.disasm(b, e)):
            cands.append(t)
    if len(cands) != 1:
        raise PatchError(f"menu_user_collect: expected 1 collector, found {[hex(c) for c in cands]}")
    return cands[0]


def _user_menu_route(img):
    """(by_kind, collect): (0, the builder's own collector, called from nowhere else, as
    sym_menu_user_collect checks) where the user menu is built in one function (2.0.101321,
    2.0.101652), else (1, the collector the list of item kinds is handed to,
    shared with the per-kind builder's submenus: 2.0.101989)."""
    cache = img.__dict__.setdefault("_user_menu_route", {})
    if "v" not in cache:
        try:
            cache["v"] = (0, sym_menu_user_collect(img))
        except PatchError as e:
            try:
                cache["v"] = (1, _user_menu_kinds(img)["collect"])
            except PatchError as e2:
                cache["v"] = PatchError(f"{e}; kinds: {e2}")
    if isinstance(cache["v"], PatchError):
        raise cache["v"]
    return cache["v"]


def sym_menu_user_collect_any(img):
    """menu_user_collect, by _user_menu_route."""
    return _user_menu_route(img)[1]


# Which user menu the build has, by its shape (_user_menu_route): 1 where it is built kind by kind
# and the runtime must find the per-kind builder too, 0 where the builder collects its own items.
DERIVED_FIELDS["menu_user_by_kind"] = lambda img: _user_menu_route(img)[0]


def _reg_slot(ins, k, reg, back=16):
    """D of the [rbp + D] that `reg` holds at instruction k: a `lea reg, [rbp + D]`, possibly
    through `mov reg, r`. None if a call or another write to reg comes first."""
    for j in range(k - 1, max(k - back, -1), -1):
        x = ins[j]
        if x.mnemonic == "call":
            return None
        if x.op_str.startswith(reg + ", "):
            if x.mnemonic == "lea":
                return _rbp_slot(x.op_str, reg + ", ")
            src = x.op_str[len(reg) + 2:]
            if x.mnemonic == "mov" and src.isalnum():
                return _reg_slot(ins, j, src, back)
            return None
    return None


def sym_menu_guild_item_new(img):
    """fn(out, id: *const u8, len, &label) -> out: the server menu's record constructor: the
    function most pushed records come from (the call that writes the record the push copies,
    following copies of it)."""
    f = _menu_fn(img, "menu_guild_build")
    _, size = _menu_grow(img, ("menu_guild_build",))
    ins = _menu_ins(img, f)
    srcs = []   # (index of the push, Y): each push copies the record at [rbp + Y]
    for i, _, _ in _push_sites(img, f):   # inline: ...; mov r8d, size; call memcpy (rdx = record)
        for j in range(i + 1, min(i + 12, len(ins))):
            if ins[j].mnemonic == "call":
                if any(z.op_str == f"r8d, {size:#x}" for z in ins[max(j - 4, 0):j]):
                    y = _reg_slot(ins, j, "rdx")
                    if y is not None:
                        srcs.append((i, y))
                break
    if not srcs:   # outlined (2.0.101321): push(&vec, &record)
        push = {g for g in _menu_small_callees(img, f) if _push_sites(img, g)}
        for i, x in enumerate(ins):
            if x.mnemonic == "call" and x.op_str.startswith("0x") and int(x.op_str, 16) in push:
                y = _reg_slot(ins, i, "rdx")
                if y is not None:
                    srcs.append((i, y))
    counts = {}
    for i, y in srcs:
        for k in range(i - 1, max(i - 80, 0), -1):
            x = ins[k]
            copy_n = any(z.op_str in (f"r8d, {size:#x}", f"ecx, {size:#x}") for z in ins[max(k - 4, 0):k])
            if x.mnemonic in ("rep movsb", "movsb") or x.op_str.startswith("byte ptr [rdi], byte ptr [rsi]"):
                if copy_n and _reg_slot(ins, k, "rdi") == y:
                    y = _reg_slot(ins, k, "rsi")
                    if y is None:
                        break
                continue
            if x.mnemonic != "call" or not x.op_str.startswith("0x"):
                continue
            if _reg_slot(ins, k, "rcx") != y:
                continue
            if copy_n:   # memcpy(&record, &other, size): follow the other
                y = _reg_slot(ins, k, "rdx")
                if y is None:
                    break
                continue
            t = int(x.op_str, 16)
            counts[t] = counts.get(t, 0) + 1
            break
    ranked = sorted(((n, t) for t, n in counts.items()), reverse=True)
    if not ranked or ranked[0][0] < 5 or (len(ranked) > 1 and ranked[0][0] < 2 * ranked[1][0]):
        raise PatchError(f"menu_guild_item_new: no dominant record constructor: {[(hex(t), n) for n, t in ranked[:4]]}")
    return ranked[0][1]


def sym_menu_guild_click(img):
    """fn(..., id: *const u8 (5th), len (6th), ...): the server menu's click dispatcher, the one
    function using the id prefixes "move-to-folder-" and "guild-notify-"."""
    sets = []
    for text in ("move-to-folder-", "guild-notify-"):
        sets.append({img.func_of(r)[0] for h in img.strings(text) for r in img.refs(h)})
    both = sets[0] & sets[1]
    if len(both) != 1:
        raise PatchError(f"menu_guild_click: expected 1 function using both id prefixes, found {[hex(f) for f in both]}")
    return both.pop()


# ---- the emoji picker's menu (a builder chain, runtime/ui/nav_menus.cpp append_chain) and the role
# menu. 2.0.101652 grew the chain item 0xe0 -> 0xe8 (its element slot moved from +0x30 to +0x38),
# which every 2.0.101321 pattern of the chain functions spells out. The emoji menu builder (found by
# its strings) makes each item the same way on both builds:
#     item_new(&item, id, len, &label); [r8] = {5, icon}; icon(&tmp, &item, r8);
#     wrapper(&item, &tmp, ...) (sets the click, through set_click); push(&next, &menu, &item)

# The emoji picker menu's own labels and action ids (not the sticker ones, not the analytics name
# "expression-picker" that only some builders log): a builder of that menu has some of both groups.
# The message menu's reaction items have one group each (Copy ... in one function, Favorite ... in another).
_EMOJI_FAVORITE = ("Favorite Emoji", "Unfavorite Emoji", "FAVORITE_EMOJI", "UNFAVORITE_EMOJI")
_EMOJI_COPY = ("Copy Emoji ID", "Copy Emoji Image Link", "COPY_ID_EMOJI", "COPY_EMOJI_IMAGE_LINK")


def _emoji_menu_builders(img):
    """Functions that build an emoji picker menu: at least two of each group of its labels and ids,
    and called (or jumped to) from somewhere."""
    def funcs(texts):
        got = {}
        for t in texts:
            fs = set()
            for at in img.strings(t)[:64]:
                for site in img.refs(at):
                    try:
                        fs.add(img.func_of(site)[0])
                    except PatchError:
                        pass
            for f in fs:
                got[f] = got.get(f, 0) + 1
        return got
    fav, copy = funcs(_EMOJI_FAVORITE), funcs(_EMOJI_COPY)
    both = sorted(f for f in fav if fav[f] >= 2 and copy.get(f, 0) >= 2)
    return [f for f in both if _call_sites(img, f) or _jmp_sites(img, f)]


def _emoji_record_builders(img, builders):
    """Those of the emoji menu builders that make the server menu's records (they call
    menu_guild_item_new). Refused if that function isn't found: then nothing tells the kinds apart, and a single
    builder can be of either."""
    try:
        new = hex(sym_menu_guild_item_new(img))
    except PatchError as e:
        raise Refused(f"menu_emoji_build: the emoji menu's two kinds can't be told apart ({e})")
    return [b for b in builders if any(x.mnemonic == "call" and x.op_str == new for x in _menu_ins(img, b))]


def _emoji_build(img):
    """menu_emoji_build: the one builder of the emoji menu's chain kind (its pattern where that fits,
    else _emoji_menu_builders). 2.0.101989 has two builders: this one (still called) and one making
    the server menu's records, whose menu has symbols of its own (_emoji_record_menu). With two of
    the chain kind (or none) it is refused: the chain symbols, found from it, go with it."""
    cache = img.__dict__.setdefault("_chain_cache", {})
    if "build" not in cache:
        try:
            cache["build"] = _emoji_build_uncached(img)
        except PatchError as e:
            cache["build"] = e
    if isinstance(cache["build"], PatchError):
        raise cache["build"]
    return cache["build"]


def _emoji_build_uncached(img):
    builders = _emoji_menu_builders(img)
    records = _emoji_record_builders(img, builders)
    builders = [b for b in builders if b not in records]
    try:
        at = pattern_copies(img, "menu_emoji_build")[0]
    except PatchError:
        at = None
    if len(builders) != 1 or (at is not None and at != builders[0]):
        raise Refused(f"menu_emoji_build: the emoji menu's chain is built by {len(builders)} functions "
                      f"({', '.join(hex(b) for b in builders) or 'none'})"
                      + (f", its pattern fits {at:#x}" if at is not None else "")
                      + ": which one the picker uses is not known")
    return builders[0]


def sym_menu_emoji_build(img):
    """The emoji picker menu's builder (_emoji_build), only if it builds the chain the runtime fills
    (_chain_fns): a builder that doesn't is refused, so no anchor rule stands in for it."""
    f = _emoji_build(img)
    try:
        _chain_fns(img)
    except Refused:
        raise
    except PatchError as e:
        raise Refused(str(e))
    return f


def _check_emoji_menu_build(img, f):
    if sym_menu_emoji_build(img) != f:
        raise Refused(f"menu_emoji_build: its pattern fits {f:#x}, not the emoji menu builder")


# The emoji menu made of the server menu's records (2.0.101989). Its caller does
#     builder(&vec, &emoji, url.is_some()); open(&out, window, &args)
# with the list at the start of args and the emoji's image URL at +0x78 (nav_menus.cpp's kOpenUrl). The sticker
# picker does the same with the same builder, another opener and other args. The opener ("Expression Picker
# Actions") boxes the menu's click closure, which compares the clicked id with the ids below and updates its
# picker, whose type name says which one it is.
_EMOJI_OPEN_URL = 0x78
_EMOJI_CLICK_IDS = (b"favorite", b"unfavori", b"copy", b"copy-ima", b"devmode-")   # as the immediates it compares
_EMOJI_PICKER = re.compile(rb"discord_desktop_expression_picker_view::\w*emoji\w*::EmojiPickerView")


def _frame_slot(op):
    """D of a `[rbp + D]` or `[rbp - D]` operand (with or without its size), else None."""
    m = re.fullmatch(r"(?:\w+ ptr )?\[rbp ([+-]) (0x[0-9a-f]+|\d+)\]", op)
    return int(m[2], 0) * (1 if m[1] == "+" else -1) if m else None


def _emoji_args(img, f, site):
    """(opener, {offset in args: frame slot it is copied from}, list's slot, url's slot) of the builder's call at
    `site` in f, None where it isn't such a call. args is what r8 points to at the next call that gets the list."""
    ins = _menu_ins(img, f)
    i = next((k for k, x in enumerate(ins) if x.address == site), None)
    if i is None:
        return None
    vec = url = None
    for k in range(i - 1, max(i - 9, 0), -1):
        x = ins[k]
        if x.mnemonic in ("call", "jmp", "ret"):
            break
        dst, _, src = x.op_str.partition(", ")
        if x.mnemonic == "lea" and dst == "rcx" and vec is None:
            vec = _frame_slot(src)
        if x.mnemonic == "setne" and dst == "r8b" and ins[k - 1].mnemonic == "cmp" and ins[k - 1].op_str.endswith("], -1"):
            url = _frame_slot(ins[k - 1].op_str.rpartition(", ")[0])
    if vec is None or url is None:
        return None
    held, args = {}, None      # {register: frame slot loaded}, {offset: frame slot} once r8 is the args
    for x in ins[i + 1:i + 200]:
        dst, _, src = x.op_str.partition(", ")
        if x.mnemonic == "call":
            if args and args.get(0) == vec and x.op_str.startswith("0x"):
                return int(x.op_str, 16), args, vec, url
            held, args = {}, None
        elif x.mnemonic.startswith("j") or x.mnemonic == "ret":
            if args:
                return None    # not one straight run of copies
            held = {}
        elif x.mnemonic == "lea" and dst == "r8":
            args = {}
        elif x.mnemonic in ("mov", "movups", "movaps", "movdqu", "movdqa"):
            m = re.fullmatch(r"(?:\w+ ptr )?\[r8(?: \+ (0x[0-9a-f]+|\d+))?\]", dst)
            if m and args is not None:
                args[int(m[1] or "0", 0)] = held.get(src)
            elif dst.isalnum():
                held["r" + dst[1:] if dst[0] == "e" else dst] = _frame_slot(src) if dst[0] in "rx" else None
                if dst in ("r8", "r8d"):
                    args = None
        elif dst.isalnum() and x.mnemonic not in ("cmp", "test"):
            held.clear()       # not a plain copy: whatever register it changes
    return None


def _emoji_click_closures(img, opener):
    """Click closures of the emoji picker's menu among the boxed closures (vtable {drop, size, align, call_once,
    call_mut, call} in .rdata) whose vtable the opener takes the address of."""
    out = set()
    base, r = img.base, img.secs[".rdata"]
    for x in _menu_ins(img, opener):
        at = rip_target(x) if x.mnemonic == "lea" else None
        if at is None or not r.VirtualAddress <= at <= r.VirtualAddress + r.SizeOfRawData - 48:
            continue
        off = img.rva_to_off(at)
        drop, size, align, _, call_mut, call = struct.unpack("<6Q", bytes(img.data[off:off + 48]))
        if align != 8 or not 0 < size < 0x1000 or call_mut != call:
            continue
        try:
            b, _ = img.func_of(call - base)
        except PatchError:
            continue
        if b != call - base:
            continue
        names = [rip_target(y) for y in _menu_ins(img, b) if y.mnemonic == "lea"]
        if not any(n is not None and r.VirtualAddress <= n < r.VirtualAddress + r.SizeOfRawData and
                   _EMOJI_PICKER.match(bytes(img.data[img.rva_to_off(n):img.rva_to_off(n) + 96])) for n in names):
            continue           # the sticker picker's
        said = {y.op_str.rpartition(", ")[2] for y in _menu_ins(img, b) if y.mnemonic in ("movabs", "cmp")}
        if all(hex(int.from_bytes(t, "little")) in said for t in _EMOJI_CLICK_IDS):
            out.add(b)
    return out


def _emoji_record_menu(img):
    """{"open", "click"} of the emoji picker's menu made of the server menu's records."""
    cache = img.__dict__.setdefault("_chain_cache", {})
    if "records" not in cache:
        try:
            cache["records"] = _emoji_record_menu_uncached(img)
        except PatchError as e:
            cache["records"] = e
    if isinstance(cache["records"], PatchError):
        raise cache["records"]
    return cache["records"]


def _emoji_record_menu_uncached(img):
    builders = _emoji_record_builders(img, _emoji_menu_builders(img))
    if not builders:
        raise PatchError("menu_emoji_open: no emoji menu is made of the server menu's records")
    if len(builders) != 1:
        raise Refused(f"menu_emoji_open: {len(builders)} functions make the emoji menu's records "
                      f"({', '.join(map(hex, builders))})")
    found = {}
    for site in _call_sites(img, builders[0]):
        got = _emoji_args(img, img.func_of(site)[0], site)
        if got is None:
            continue
        opener, args, vec, url = got
        for click in _emoji_click_closures(img, opener):
            if args.get(0x10) != vec + 0x10 or args.get(_EMOJI_OPEN_URL) != url or args.get(_EMOJI_OPEN_URL + 0x10) != url + 0x10:
                raise Refused(f"menu_emoji_open: {opener:#x} does not get the list and the image URL where Cinder looks for them")
            found[opener] = found.get(opener, set()) | {click}
    if len(found) != 1 or len(next(iter(found.values()))) != 1:
        raise Refused("menu_emoji_open: expected 1 emoji menu with 1 click closure, found "
                      f"{[(hex(o), sorted(map(hex, c))) for o, c in found.items()]}")
    opener, clicks = found.popitem()
    return {"open": opener, "click": clicks.pop()}


def _chain_fns(img):
    """{item_new, icon, push, set_click} of the emoji picker menu's builder chain."""
    cache = img.__dict__.setdefault("_chain_cache", {})
    if "item_new" in cache:
        return cache
    f = _emoji_build(img)
    ins = _menu_ins(img, f)

    def call_at(k):
        x = ins[k]
        return int(x.op_str, 16) if x.mnemonic == "call" and x.op_str.startswith("0x") else None

    seqs = []   # (item_new, icon, wrapper, push)
    for i, x in enumerate(ins):
        if x.mnemonic != "mov" or x.op_str != "qword ptr [r8], 5":
            continue
        a = next((k for k in range(i - 1, max(i - 8, -1), -1) if ins[k].mnemonic == "call"), None)
        b = next((k for k in range(i + 1, min(i + 10, len(ins))) if ins[k].mnemonic == "call"), None)
        if a is None or b is None or call_at(a) is None or call_at(b) is None:
            continue
        rest = [k for k in range(b + 1, min(b + 40, len(ins))) if ins[k].mnemonic == "call"][:2]
        if len(rest) != 2 or call_at(rest[0]) is None or call_at(rest[1]) is None:
            continue
        item = _reg_slot(ins, a, "rcx")
        if item is None or _reg_slot(ins, b, "rdx") != item or _reg_slot(ins, rest[1], "r8") != item:
            continue
        seqs.append((call_at(a), call_at(b), call_at(rest[0]), call_at(rest[1])))
    # One item (Favorite) comes from another constructor; the icon and push functions are shared.
    news = [s[0] for s in seqs]
    item_new = max(set(news), key=news.count) if news else None
    if len(seqs) < 2 or news.count(item_new) < 2 or len({(s[1], s[3]) for s in seqs}) != 1:
        raise PatchError(f"menu_emoji_build: expected one item_new/icon/push chain, found {[tuple(hex(v) for v in s) for s in seqs]}")
    _, icon, _, push = seqs[0]
    seqs = [s for s in seqs if s[0] == item_new]

    # item_new: push rsi; sub rsp, 0x20; mov rsi, rcx; add rcx, SLOT; call element ctor; ... tag 2 at +0x18
    head = [(y.mnemonic, y.op_str) for y in img.disasm(item_new, item_new + 0x40)]
    slot = _imm(head[3][1].split(", ")[1]) if len(head) > 4 and head[3][0] == "add" and head[3][1].startswith("rcx, ") else None
    if head[:3] != [("push", "rsi"), ("sub", "rsp, 0x20"), ("mov", "rsi, rcx")] or slot not in (0x30, 0x38) \
            or ("mov", "byte ptr [rsi + 0x18], 2") not in head:
        raise PatchError(f"menu_chain_item_new: {item_new:#x} is not an item constructor")
    # push: copies the item (size 0xe0 with the slot at +0x30, 0xe8 with it at +0x38) onto the
    # menu's list and moves the 0xb0-byte menu out
    b_, e_ = img.func_of(push)
    ops = [(y.mnemonic, y.op_str) for y in img.disasm(b_, e_)]
    size = slot + 0xb0
    if b_ != push or e_ - b_ > 0x140 or not any(m == "imul" and o.endswith(f", {size:#x}") for m, o in ops) \
            or not any(m == "mov" and o in ("ecx, 0xb0", "r8d, 0xb0") for m, o in ops):
        raise PatchError(f"menu_chain_push: {push:#x} does not push {size:#x}-byte items")
    b_, e_ = img.func_of(icon)
    if b_ != icon or e_ - b_ > 0x200:
        raise PatchError(f"menu_chain_icon: {icon:#x} is not a small function")

    # set_click(out, slot, rc, vtable): called by each item's click wrapper (directly or one call
    # down) with the closure's vtable in r9; it checks for the boxed element (tag 0x1a) first.
    def set_click_in(w, depth):
        b_, e_ = img.func_of(w)
        ins_w = list(img.disasm(b_, e_))
        found = set()
        for k, y in enumerate(ins_w):
            if y.mnemonic != "call" or not y.op_str.startswith("0x"):
                continue
            t = int(y.op_str, 16)
            if any(z.mnemonic == "lea" and z.op_str.startswith("r9, [rip + ") for z in ins_w[max(0, k - 4):k]):
                first = [(z.mnemonic, z.op_str) for z in img.disasm(t, t + 0x40)][:12]
                if ("cmp", "byte ptr [rdx], 0x1a") in first:
                    found.add(t)
            elif depth and e_ - b_ < 0x400:
                found |= set_click_in(t, depth - 1)
        return found
    clicks = set()
    for s in seqs:
        clicks |= set_click_in(s[2], 1)
    if len(clicks) != 1:
        raise PatchError(f"menu_chain_set_click: expected 1, found {[hex(c) for c in clicks]}")
    _check_set_click(img, min(clicks))
    cache.update(item_new=item_new, icon=icon, push=push, set_click=clicks.pop())
    return cache


def _check_set_click(img, f):
    """Refuses set_click(out, slot, rc, vtable) unless it writes exactly the 0x38 bytes of an item's slot to out,
    which is what append_chain gives it. Its writes are only to out (one register, kept from rcx), to its own
    stack frame and to the element's click (+0x100, +0x108), and out goes to nobody else."""
    import re
    b, e = img.func_of(f)
    ins = [(y.mnemonic, y.op_str) for y in img.disasm(b, e)]
    kept = [o.split(", ")[0] for m, o in ins[:12] if m == "mov" and o.endswith(", rcx") and "[" not in o]
    if b != f or len(kept) != 1:
        raise Refused(f"menu_chain_set_click: {f:#x} does not keep its result's address")
    out, size, wrote = kept[0], {"xmmword": 16, "qword": 8, "dword": 4, "word": 2, "byte": 1}, set()
    for k, (m, o) in enumerate(ins):
        if m == "call" and not any(x in ("lea", "mov") and y.startswith("rcx, ") for x, y in ins[max(0, k - 3):k]):
            raise Refused("menu_chain_set_click: its result's address may still be in rcx at a call")
        to = re.match(r"(\w+) ptr \[(\w+)(?: \+ (0x[0-9a-f]+|\d+))?\], ", o) if m.startswith("mov") else None
        if to and to[2] == out:
            at = int(to[3] or "0", 0)
            wrote.update(range(at, at + size.get(to[1], 0x1000)))
        elif to and int(to[3] or "0", 0) not in (0x100, 0x108):
            if to[2] not in ("rbp", "rsp"):
                raise Refused(f"menu_chain_set_click: an unknown write, {m} {o}")
        elif re.search(rf"\b{out}\b", o) and (m, o) not in (("mov", f"{out}, rcx"), ("mov", f"rax, {out}"), ("push", out), ("pop", out)):
            raise Refused(f"menu_chain_set_click: its result's address goes elsewhere, {m} {o}")
    if wrote != set(range(0x38)):
        raise Refused(f"menu_chain_set_click: writes {len(wrote):#x} bytes to its result, not 0x38")


def _role_fns(img):
    """{item, open} of the role menu: `role_item(out, role id)` makes its only item, "Copy Role ID"
    (its label's text is stored right before its id "COPY_ID_ROLE"; other menus use the pair too);
    its sole caller moves the item into a one-item Vec and opens the menu with the next call, which
    takes the click position as floats (xmm2, xmm3) and the Vec as its 5th argument."""
    cache = img.__dict__.setdefault("_role_cache", {})
    if cache:
        return cache
    label, key = b"Copy Role ID", b"COPY_ID_ROLE"
    users = set()
    for h in img.strings(label.decode()):
        off = img.rva_to_off(h)
        if bytes(img.data[off + len(label):off + len(label) + len(key)]) != key:
            continue
        users |= {img.func_of(r)[0] for r in img.refs(h)}

    def opener_after(item):
        sites = _call_sites(img, item)
        if len(sites) != 1:
            return None
        b_, e_ = img.func_of(sites[0])
        ins = list(img.disasm(b_, e_))
        k = next((i for i, y in enumerate(ins) if y.address == sites[0]), None)
        if k is None:
            return None
        for j in range(k + 1, min(k + 40, len(ins))):
            y = ins[j]
            if y.mnemonic == "call":
                prev = [(z.mnemonic, z.op_str.split(", ")[0]) for z in ins[max(0, j - 4):j]]
                if y.op_str.startswith("0x") and ("movaps", "xmm2") in prev and ("movaps", "xmm3") in prev and \
                        any(z.op_str.startswith("qword ptr [rsp + 0x20], ") for z in ins[max(0, j - 8):j]):
                    return int(y.op_str, 16)
        return None
    found = {u: o for u in users for o in [opener_after(u)] if o is not None}
    if len(found) != 1:
        raise PatchError(f"menu_role_item: expected 1 role item opened as a menu, found {[(hex(u), hex(o)) for u, o in found.items()]}")
    item, opener = found.popitem()
    cache.update(item=item, open=opener)
    return cache


# ---- native plugin hooks on 2.0.101652 (plugins/*/native.cpp). Each function's 2.0.101321 pattern
# spells out a frame size or a string reference that moved; these find the same functions on both.

def sym_rtc_panel_text(img):
    """CallTimer: the voice panel's status line (voice/rtc_panel_text.rs). The one function with a
    panic Location in rtc_panel_text.rs that calls rtc_status_label (out String, u8 status,
    locale) and is called by the voice panel (voice/panel.rs; the overlay has its own copy):
    0x82506fe on 2.0.101321, 0x8f0a58d on 2.0.101652 (frame 0x78 -> 0x98), 0xa2da2d9 on
    2.0.101989, where the panel moved to its own crate (discord-desktop-voice-view/src/voice_panel.rs)."""
    label = {_symbol_any(img, "rtc_status_label")}
    path = _DESKTOP + "discord-desktop-app-api/src\\voice\\rtc_panel_text.rs"
    panel = _location_funcs_any(img, _DESKTOP + "discord-desktop-voice/src\\voice\\panel.rs") | \
        _location_funcs_any(img, _DESKTOP + "discord-desktop-voice-view/src\\voice_panel.rs")

    def from_panel(f):
        for site in _call_sites(img, f):
            try:
                if img.func_of(site)[0] in panel:
                    return True
            except PatchError:
                pass
        return False
    hits = sorted(f for f in _location_funcs_any(img, path) if _callees(img, f) & label and from_panel(f))
    if len(hits) != 1:
        raise PatchError(f"rtc_panel_text: expected 1 status line of the voice panel, found {[hex(h) for h in hits]}")
    return hits[0]


def sym_hover_bar_render(img):
    """ShowAllMessageButtons: HoverBar::render(props, window, cx). The one function keying its
    buttons "msg-bar-" (inline SmolStr) that first tests the delete-only flag (`cmp byte ptr
    [rcx + 0x4c], 0`), tail-calls the delete-only bar when it is set, and walks the extra button
    kinds (`mov rax, [rsi + 0x20]; mov rdx, [rsi + 0x28]; add rdx, rax`, fields.py
    hover_bar_extra_kinds). 0xa11fd35 on 2.0.101321, 0x7fe0969 on 2.0.101652 (its "rule" string
    is now merged into another literal, so the pattern's reference no longer names it)."""
    import re
    flag = re.compile(r"byte ptr \[rcx \+ 0x[0-9a-f]+\], 0")
    hits = []
    for f in sorted(_smol_funcs(img, "msg-bar-")):
        try:
            b, e = img.func_of(f)
        except PatchError:
            continue
        head = list(img.disasm(b, min(e, b + 0xc0)))
        k = next((i for i, x in enumerate(head[:24]) if x.mnemonic == "cmp" and flag.fullmatch(x.op_str)), None)
        if k is None or k + 1 >= len(head) or head[k + 1].mnemonic != "je":
            continue
        tail = [x for x in head[k + 2:k + 20] if x.mnemonic == "jmp" and x.op_str.startswith("0x")]
        if not tail or b <= int(tail[0].op_str, 16) < e:
            continue
        ops = [(x.mnemonic, x.op_str) for x in head]
        if not any(m == "add" and o == "rdx, rax" and k2 >= 2 and ops[k2 - 1][1].startswith("rdx, qword ptr [")
                   and ops[k2 - 2][1].startswith("rax, qword ptr [") for k2, (m, o) in enumerate(ops)):
            continue
        hits.append(b)
    if len(hits) != 1:
        raise PatchError(f"hover_bar_render: expected 1 \"msg-bar-\" render with the delete-only test, found {[hex(h) for h in hits]}")
    return hits[0]


_QUICK_KEY = b"\x04bar-\xc0\x07", "-quick-", b"\xc0"   # format_args!("bar-{}-quick-{}", message id, emoji)


def _hover_bar_quick(img):
    """{"fn", "id"}: hover_bar_quick(bar node, &env) -> bar node, the step of the message hover bar that adds the quick
    reactions (ui/message_popover.cpp), and where env points to the message's id. The bar is built by steps handing the
    node on, so what a hook adds after this one stands where Vencord has its message popover buttons. Called once, from
    hover_bar_render, also when there are no quick reactions; the id is the first argument of the buttons' keys."""
    bar = sym_hover_bar_render(img)
    b, e = img.func_of(bar)
    calls = {int(x.op_str, 16) for x in img.disasm(b, e) if x.mnemonic == "call" and x.op_str.startswith("0x")}
    hits = {}
    before, text, after = _QUICK_KEY
    keys = [s - len(before) for s in img.strings(text) if s >= len(before)]
    for s in keys:
        at = img.rva_to_off(s)
        if bytes(img.data[at:at + len(before) + len(text) + len(after)]) != before + text.encode() + after:
            continue
        for r in img.refs(s):
            try:
                f, end = img.func_of(r)
            except PatchError:
                continue
            if f not in calls:
                continue
            ins = [(x.mnemonic, x.op_str) for x in img.disasm(f, end)]
            env = _from_env(ins[:60])
            # the arguments: [args] = the id's address, [args + 8] = its formatter; then format(out, key, args)
            for k, (n, o) in enumerate(ins):
                if n != "lea" or not (m := re.match(r"r8, \[(rbp [+-] 0x[0-9a-f]+)\]$", o)) or not any(c == "call" for c, _ in ins[k + 1:k + 3]):
                    continue
                store = next((s for c, s in reversed(ins[max(0, k - 14):k]) if c == "mov" and s.startswith(f"qword ptr [{m[1]}], ")), "")
                reg = store.rpartition(", ")[2]
                if reg in env:
                    hits.setdefault(f, set()).add(env[reg])
    if len(hits) != 1 or len(ids := next(iter(hits.values()))) != 1:
        raise PatchError(f"hover_bar_quick: expected 1 step with the quick reactions' keys, found { {hex(f): sorted(v) for f, v in hits.items()} }")
    return {"fn": next(iter(hits)), "id": next(iter(ids))}


def _from_env(ins):
    """{register: offset}: the qwords of env (rdx at the start) that the first instructions of a function leave in registers:
    loaded through rdx or a copy of it (canary 2.0.102318 keeps one in rsi), and moved on to another register."""
    env, bases = {}, {"rdx"}
    for n, o in ins:
        dst, _, src = o.partition(", ")
        if n == "call":
            for reg in ("rax", "rcx", "rdx", "r8", "r9", "r10", "r11"):
                env.pop(reg, None)
                bases.discard(reg)
            continue
        if n in ("cmp", "test", "push", "nop") or n.startswith("j") or "[" in dst:
            continue
        m = re.match(r"qword ptr \[(r\w+)(?: \+ (0x[0-9a-f]+|\d))?\]$", src) if n == "mov" else None
        got = int(m[2] or "0", 0) if m and m[1] in bases else env.get(src) if n == "mov" else None
        base = n == "mov" and src in bases
        for reg in [x for x in {*env, *bases} if dst in _reg_family(x)]:
            env.pop(reg, None)
            bases.discard(reg)
        if got is not None:
            env[dst] = got
        elif base:
            bases.add(dst)
    return env


def sym_hover_bar_quick(img):
    return _hover_bar_quick(img)["fn"]


DERIVED_FIELDS["hover_bar_quick_id"] = lambda img: _hover_bar_quick(img)["id"]


def _quick_reactions(img):
    """{"list", "take", "ret"}: MoreQuickReactions. list(out, app state, ..) -> out makes the reactions you use most and ends
    with `.take(3)`: `mov qword ptr [iter + 0x20], 3; ..; call take`, where take(out, &iter) collects it. Two places call
    list; ret is where the call of the hover bar's own one returns. That one is reached from the type name of its selector
    (hover_bar::quick::HoverQuickReactions): the function naming it calls the one that hands over the selector's closure,
    whose vtable {drop, size, align, call} leads to the selector. Canary 2.0.102318 calls the selector without a closure:
    there it is one of the small functions up to four calls down from the one naming the type (the longest of them
    has 90 instructions there, and 141 on 2.0.102344).

    list 0xe89ff0b, take 0xfbc3144, called from 0x81a7be6 on 2.0.102170."""
    cache = img.__dict__.setdefault("_quick_reactions", {})
    if "map" in cache:
        return cache["map"]

    def body(f):
        try:
            return img.disasm(*img.func_of(f))
        except PatchError:   # one without a frame of its own
            return []

    def targets(f):
        return [(x, int(x.op_str, 16)) for x in body(f) if x.mnemonic == "call" and x.op_str.startswith("0x")]

    def limited(f):
        """The function `.take(3)` of f goes to, or None."""
        ins = body(f)
        out = set()
        for k, x in enumerate(ins):
            if x.mnemonic == "mov" and re.match(r"qword ptr \[rdx \+ 0x20\], 3$", x.op_str):
                for y in ins[k + 1:k + 5]:
                    if y.mnemonic == "call":
                        if y.op_str.startswith("0x"):
                            out.add(int(y.op_str, 16))
                        break
                    if y.op_str.startswith(("rdx,", "edx,")):
                        break
        return out.pop() if len(out) == 1 else None

    named = {img.func_of(r)[0] for s in img.strings("discord_desktop_chat_timeline_view::hover_bar::quick::HoverQuickReactions")
             for r in img.refs(s)}
    shims = set()
    for f in named:
        for _, g in targets(f):
            ins = body(g)
            if len(ins) > 60:   # the one handing the closure over is short
                continue
            for x in ins:
                if x.mnemonic == "lea" and (m := re.search(r"\[rip ([+-]) (0x[0-9a-f]+)\]$", x.op_str)):
                    vt = x.address + x.size + int(m[1] + m[2], 16)
                    fn = _rdata_fn(img, vt + 0x18)
                    if fn is not None:
                        shims.add(fn)
    hits = {}
    for shim in shims:
        for _, select in targets(shim):
            for x, fn in targets(select):
                take = limited(fn)
                if take is not None:
                    hits[fn, take] = hits.get((fn, take), []) + [x.address + x.size]
    if not hits:
        level, seen = named, set(named)
        for _ in range(4):
            level = {g for f in level for _, g in targets(f) if 0 < len(body(g)) <= 160} - seen
            seen |= level
            for select in level:
                for x, fn in targets(select):
                    take = limited(fn)
                    if take is not None:
                        hits[fn, take] = hits.get((fn, take), []) + [x.address + x.size]
    if len(hits) != 1 or len(ret := next(iter(hits.values()))) != 1:
        raise PatchError(f"quick_reactions: expected 1 list of 3 behind the hover bar's selector, found {[hex(f) for f, _ in hits]}")
    fn, take = next(iter(hits))
    if _callers(img, take) != {fn}:
        raise PatchError("quick_reactions: the step that takes 3 has other callers")
    b, e = img.func_of(take)
    if not any(x.mnemonic == "mov" and x.op_str.endswith("qword ptr [rdx + 0x20]") for x in img.disasm(b, min(e, b + 0x40))):
        raise PatchError("quick_reactions: the step that takes 3 does not read the count at +0x20")
    cache["map"] = {"list": fn, "take": take, "ret": ret[0]}
    return cache["map"]


def _rdata_fn(img, rva):
    """The function start the qword at rva in .rdata points to, or None."""
    at = _rdata_qwords(img, rva, 1)
    if not at:
        return None
    fn = at[0] - img.base
    try:
        return fn if img.func_of(fn)[0] == fn else None
    except PatchError:
        return None


_GIF_PICKER = "discord_desktop_expressions::chat::gif_picker::GifPicker::"


def _task_callers(img, name, what):
    """The functions that start a task whose future is named by the closure type name `name`
    ("...::load_favorites::{{closure}}"): the one function referring to that name is called once,
    by the task's spawner, and the spawner's callers are the methods."""
    refs = {img.func_of(r)[0] for s in img.strings(name) for r in img.refs(s)}
    if len(refs) != 1:
        raise PatchError(f"{what}: {len(refs)} functions name the task")
    spawners = {img.func_of(c)[0] for c in _call_sites(img, refs.pop())}
    if len(spawners) != 1:
        raise PatchError(f"{what}: {len(spawners)} spawners of the task")
    return [(c, img.func_of(c)[0]) for c in _call_sites(img, spawners.pop())]


def _gif_task_callers(img, closure):
    """The functions that start one of GifPicker's tasks ("GifPicker::load_favorites::{{closure}}")."""
    return _task_callers(img, _GIF_PICKER + closure + "::{{closure}}", f"gif picker {closure}")


def _rbp_frame(img, fn, what):
    """(start, end, entry) of a function with an rbp frame (`push`es, `sub rsp, N` or `mov eax, N;
    call __chkstk; sub rsp, rax`, then `lea rbp, [rsp + K]`): [rbp + entry] is its return address,
    so stack argument n (from 5) is at [rbp + entry + 8 * n]."""
    b, e = img.func_of(fn)
    head = img.disasm(b, min(e, b + 0x60))
    pushes = 0
    for x in head:
        if x.mnemonic != "push":
            break
        pushes += 1
    frame = None
    for k, x in enumerate(head):
        if x.mnemonic == "sub" and x.op_str.startswith("rsp, 0x"):
            frame = int(x.op_str.split(", ")[1], 16)
        elif x.mnemonic == "sub" and x.op_str == "rsp, rax" and k >= 2 and head[k - 2].op_str.startswith("eax, 0x"):
            frame = int(head[k - 2].op_str.split(", ")[1], 16)
        elif x.mnemonic == "lea" and x.op_str.startswith("rbp, [rsp + 0x"):
            if frame is None:
                break
            return b, e, frame + 8 * pushes - int(x.op_str.split("+ ")[1].rstrip("]"), 16)
    raise Refused(f"{what}: no rbp frame")


def _reads_stack_arg(img, b, e, entry, n):
    """The first instruction in [b, e) reading stack argument n or a later one, or None."""
    import re
    disp = re.compile(r"\[rbp \+ (0x[0-9a-f]+)\]")
    for y in img.disasm(b, e):
        m = disp.search(y.op_str)
        if m and int(m.group(1), 16) >= entry + 8 * n:
            return y
    return None


def _gif_picker(img):
    """BetterGifPicker: GifPicker::new and its "favourites" view value.

    - load_favorites(self, query: String, track: bool, cx) is the one caller of the
      load_favorites task's spawner.
    - new(out, _, init, window, cx) is the one caller of the fetch_front_page task's spawner; it
      also loads the favourites (track = 0).
    - The category tiles' click handler opens the Favorites tile with
      `mov byte ptr [self + V], 4; ...; mov al, 1; mov byte ptr [self + V + 1], al; ...;
      mov r8b, 1; call load_favorites`. V is the picker's view (0 = the front page; the render
      shows "gif-favorites-list" at 4). The symbol view_store is that first mov: the runtime reads
      V from it.

    0x2f2e4f7 / 0x2f31a1b (V = 0x4d7) on 2.0.101989, 0x3867213 / 0x386a787 (0x48e) on 2.0.101652,
    0x365d0ab / 0x365fd37 (0x48e) on 2.0.101321."""
    cache = img.__dict__.setdefault("_gif_picker_cache", {})
    if "map" in cache:
        return cache["map"]
    import re
    loads = {f for _, f in _gif_task_callers(img, "load_favorites")}
    if len(loads) != 1:
        raise PatchError(f"gif picker: {len(loads)} callers of the load_favorites spawner")
    load = loads.pop()
    news = {f for _, f in _gif_task_callers(img, "fetch_front_page")}
    if len(news) != 1:
        raise PatchError(f"gif picker: {len(news)} callers of the fetch_front_page spawner")
    new = news.pop()
    sites = _call_sites(img, load)
    try:
        if not any(img.func_of(c)[0] == new for c in sites):
            raise Refused("gif_picker_new does not load the favourites")
        b, e, entry = _rbp_frame(img, new, "gif_picker_new")
        y = _reads_stack_arg(img, b, e, entry, 6)
        if y is not None:
            raise Refused(f"gif_picker_new reads a 6th argument at {y.address:#x}")

        store = re.compile(r"byte ptr \[(r[a-z0-9]+) \+ (0x[0-9a-f]+)\], 4")
        found = []
        for c in sites:
            f = img.func_of(c)[0]
            ins = [x for x in img.disasm(f, c + 5) if x.address <= c]
            if not ins or ins[-1].address != c or not any(x.op_str == "r8b, 1" for x in ins[-6:-1]):
                continue
            k = next((i for i in range(len(ins) - 1, -1, -1)
                      if ins[i].mnemonic == "mov" and store.fullmatch(ins[i].op_str)), None)
            if k is None:
                raise Refused(f"gif picker: the favourites load at {c:#x} sets no view")
            reg, view = store.fullmatch(ins[k].op_str).groups()
            view = int(view, 16)
            # the picker it stores to is the self it hands load_favorites
            rcx = next((x for x in reversed(ins[:-1]) if x.op_str.split(",")[0] in ("rcx", "ecx", "cx", "cl")), None)
            if rcx is None or rcx.mnemonic != "mov" or rcx.op_str != f"rcx, {reg}":
                raise Refused(f"gif picker: the favourites load at {c:#x} is not on the picker it sets ({reg})")
            nxt = [i for i in range(k + 1, len(ins))
                   if ins[i].op_str == f"byte ptr [{reg} + {view + 1:#x}], al"]
            if len(nxt) != 1 or ins[nxt[0] - 1].op_str != "al, 1":
                raise Refused(f"gif picker: the favourites view at {ins[k].address:#x} is not followed by 1")
            found.append((ins[k].address, view))
        if len(found) != 1:
            raise Refused(f"gif picker: {len(found)} favourites tile handlers")
        at, view = found[0]
        if not 0x100 <= view <= 0x2000:
            raise Refused(f"gif picker: view offset {view:#x}")
        _returns_struct(img, new, view + 2)
    except (ValueError, StopIteration, IndexError) as ex:
        raise Refused(f"gif picker: unexpected code ({ex})")
    cache["map"] = {"new": new, "view_store": at, "view": view}
    return cache["map"]


_GIF_TAB = "discord_desktop_expression_picker_view::gif::GifTab::"


def _gif_tab(img):
    """BetterGifPicker on builds with the expression picker refresh (2.0.101989): its GIF tab is
    GifTab, not GifPicker, with a view byte of its own.

    - load_favorites(self, &Option<(String, bool track)>, cx) and new(out, ...) -> out are the one
      callers of their tasks' spawners ("GifTab::load_favorites::{{closure}}",
      "GifTab::load_front_page::{{closure}}"); new loads the favourites (None: no query, no
      analytics) and returns the tab through its first argument, kept in a register.
    - new starts the tab on the front page: `mov word ptr [reg + V - 1], 0xff01` (view 0xff).
    - The Favorites tile's message sets `mov al, 1; mov byte ptr [self + V], al` and loads the
      favourites with track = al (`mov byte ptr [rdx + 0x18], al`) and an empty query
      (`mov qword ptr [rdx + 8], 1`). The symbol view_store is that store: the runtime reads V
      from it. A tab that new left at 0xff gets 1.
    - The query is an Option<(String, bool)>: String {cap, ptr, len} at +0 (None: cap = -1, as new
      passes it), track at +0x18; the tile's empty one is {0, 1, 0}. new's load only refreshes the
      favourite markers (the task gives the grid's list only for Some), so the runtime loads again
      with Some(("", false)) after new returns (load_favorites, symbol gif_tab_load_favorites), with
      new's cx: its fourth argument, which new hands its own load (`mov C, r9` ... `mov r8, C`). On canary 2.0.102307 it
      is the sixth, from the stack: gif_tab_new_cx6, a name of its own, since the older hook takes the fourth.

    The expression picker builds a GifTab when it switches to the GIF tab (0x11ff16be ->
    0x11ff1e3d -> new, traced statically). 0x11fe47f1 / 0x1201811a (V = 0x480) on 2.0.101989; 2.0.101321 and 2.0.101652
    have no GifTab."""
    cache = img.__dict__.setdefault("_gif_picker_cache", {})
    if "tab" in cache:
        return cache["tab"]
    import re

    loads = _gif_tab_methods(img, "load_favorites")
    if len(loads) != 1:
        raise PatchError(f"gif tab: {len(loads)} callers of the load_favorites spawner")
    load = loads.pop()
    news = _gif_tab_methods(img, "load_front_page")
    if len(news) != 1:
        raise PatchError(f"gif tab: {len(news)} callers of the load_front_page spawner")
    new = news.pop()
    try:
        sites = _call_sites(img, load)
        if not any(img.func_of(c)[0] == new for c in sites):
            raise Refused("gif_tab_new does not load the favourites")
        store = re.compile(r"byte ptr \[(r[a-z0-9]+) \+ (0x[0-9a-f]+)\], al")
        found = []
        for c in sites:
            f = img.func_of(c)[0]
            ins = [x for x in img.disasm(f, c + 5) if x.address <= c]
            if not ins or ins[-1].address != c:
                continue
            win = ins[-16:-1]
            k = next((i for i, x in enumerate(win) if x.mnemonic == "mov" and store.fullmatch(x.op_str)), None)
            if k is None or k == 0 or (win[k - 1].mnemonic, win[k - 1].op_str) != ("mov", "al, 1"):
                continue
            ops = [(x.mnemonic, x.op_str) for x in win[k + 1:]]
            if ("mov", "byte ptr [rdx + 0x18], al") not in ops:
                continue   # not the tracked (tile) load
            reg, view = store.fullmatch(win[k].op_str).groups()
            zeroed = {x.op_str.split(", ")[0] for x in win if x.mnemonic == "xor" and len(set(x.op_str.split(", "))) == 1}
            zeros = {"0"} | {"r" + z[1:] if z.startswith("e") else z.removesuffix("d") for z in zeroed}   # ecx -> rcx, r9d -> r9
            stores = {o.split(", ")[0]: o.split(", ")[1] for m, o in ops if m == "mov" and o.startswith("qword ptr [rdx")}
            if (("mov", "qword ptr [rdx + 8], 1") not in ops or stores.get("qword ptr [rdx]") not in zeros
                    or stores.get("qword ptr [rdx + 0x10]") not in zeros):
                raise Refused(f"gif tab: the favourites load at {c:#x} is not given an empty query {{0, 1, 0}}")
            rcx = next((x for x in reversed(win[k + 1:]) if x.op_str.split(",")[0] in ("rcx", "ecx")), None)
            if rcx is None or rcx.op_str != f"rcx, {reg}":
                raise Refused(f"gif tab: the favourites load at {c:#x} is not on the tab it sets ({reg})")
            found.append((win[k].address, int(view, 16)))
        if len(found) != 1:
            raise Refused(f"gif tab: {len(found)} favourites tile loads")
        at, view = found[0]
        if not 0x100 <= view <= 0x2000:
            raise Refused(f"gif tab: view offset {view:#x}")
        cx = _gif_tab_new_checks(img, new, view, load)
    except (ValueError, StopIteration, IndexError) as ex:
        raise Refused(f"gif tab: unexpected code ({ex})")
    cache["tab"] = {"new": new, "view_store": at, "view": view, "load": load, "cx": cx}
    return cache["tab"]


def _gif_tab_new(img, cx):
    tab = _gif_tab(img)
    if tab["cx"] != cx:
        raise Absent(f"gif tab: new's cx is its argument {tab['cx']}, not {cx}")
    return tab["new"]


def _gif_tab_methods(img, closure):
    """The functions calling the spawner of GifTab's `closure` task (as _gif_task_callers)."""
    names = img.strings(_GIF_TAB + closure + "::{{closure}}")
    refs = {img.func_of(r)[0] for s in names for r in img.refs(s)}
    if not refs:
        raise PatchError("gif tab: this build has no GifTab")
    if len(refs) != 1:
        raise PatchError(f"gif tab: {len(refs)} functions name the {closure} task")
    spawners = {img.func_of(c)[0] for c in _call_sites(img, refs.pop())}
    if len(spawners) != 1:
        raise PatchError(f"gif tab: {len(spawners)} spawners of the {closure} task")
    return {img.func_of(c)[0] for c in _call_sites(img, spawners.pop())}


def _gif_tab_new_checks(img, new, view, load):
    """GifTab::new starts the view at 0xff (`mov word ptr [reg + view - 1], 0xffNN`) and returns
    the tab through its first argument: rcx is kept in a register R that nothing else writes,
    the built tab (at least view + 1 bytes) is copied to R (`mov r8d, size; mov rcx, R; call`)
    and `mov rax, R` comes before every `ret`. Its own favourites load passes None (`mov qword ptr
    [rdx], -1`) and, as cx, new's fourth argument (`mov C, r9` in the prologue, `mov r8, C`) or its sixth (`mov C, [rbp +
    its place]`). Returns which."""
    import re
    b, e = img.func_of(new)
    ins = img.disasm(b, e)
    if not any(x.mnemonic == "mov" and re.fullmatch(r"word ptr \[r[a-z0-9]+ \+ " + f"{view - 1:#x}" + r"\], 0xff[0-9a-f]{2}", x.op_str)
               for x in ins):
        raise Refused(f"gif_tab_new does not start the view at 0xff")
    # the runtime's hook passes six arguments on: new() must read no seventh (rbp frame)
    pushes = 0
    for x in ins:
        if x.mnemonic != "push":
            break
        pushes += 1
    frame = lea = None
    for k, x in enumerate(ins[:40]):
        if x.mnemonic == "sub" and re.fullmatch(r"rsp, 0x[0-9a-f]+", x.op_str) and frame is None:
            frame = int(x.op_str.split(", ")[1], 16)
        elif x.mnemonic == "sub" and x.op_str == "rsp, rax" and frame is None and k >= 2:
            # a frame over a page (2.0.102180): `mov eax, size; call __chkstk; sub rsp, rax`
            m = re.fullmatch(r"eax, (0x[0-9a-f]+)", ins[k - 2].op_str)
            if ins[k - 1].mnemonic != "call" or ins[k - 2].mnemonic != "mov" or not m or int(m[1], 16) < 0x1000:
                raise Refused("gif_tab_new: its stack frame is not readable")
            frame = int(m[1], 16)
        elif x.mnemonic == "lea" and re.fullmatch(r"rbp, \[rsp \+ 0x[0-9a-f]+\]", x.op_str):
            lea = int(x.op_str.split("+ ")[1].rstrip("]"), 16)
            break
    if frame is None or lea is None:
        raise Refused("gif_tab_new: no rbp frame")
    arg7 = 0x38 + frame + 8 * pushes - lea
    for x in ins:
        m = re.search(r"\[rbp \+ (0x[0-9a-f]+)\]", x.op_str)
        if m and int(m.group(1), 16) >= arg7:
            raise Refused(f"gif_tab_new reads a 7th argument at {x.address:#x}")
    # not rsi or rdi: new copies with rep movs*, which writes them without naming them
    keep = next((x for x in ins[:40] if x.mnemonic == "mov" and re.fullmatch(r"(rbx|r1[2-5]), rcx", x.op_str)), None)
    if keep is None:
        raise Refused("gif_tab_new does not keep its first argument")
    reg = keep.op_str.split(",")[0]
    if any(x is not keep and x.op_str.split(",")[0] == reg and x.mnemonic not in ("push", "pop", "cmp", "test") for x in ins):
        raise Refused(f"gif_tab_new writes {reg} again")
    sizes = []
    for k, x in enumerate(ins):
        if x.mnemonic == "call" and k >= 1 and ins[k - 1].op_str == f"rcx, {reg}":
            sz = [int(y.op_str.split(", ")[1], 16) for y in ins[max(0, k - 4):k] if y.mnemonic == "mov" and re.fullmatch(r"r8d, 0x[0-9a-f]+", y.op_str)]
            if sz:
                sizes.append(sz[-1])
    if not sizes or min(sizes) < view + 1:
        raise Refused(f"gif_tab_new does not copy the tab out ({[hex(s) for s in sizes]})")
    for k, x in enumerate(ins):
        if x.mnemonic == "ret" and not any(y.mnemonic == "mov" and y.op_str == f"rax, {reg}" for y in ins[max(0, k - 16):k]):
            raise Refused(f"gif_tab_new does not return its first argument at {x.address:#x}")
    calls = [k for k, x in enumerate(ins) if x.mnemonic == "call" and x.op_str == f"{load:#x}"]
    if len(calls) != 1:
        raise Refused(f"gif_tab_new: {len(calls)} favourites loads")
    sixth = f"qword ptr [rbp + {arg7 - 8:#x}]"
    given = next((x.op_str[4:] for x in reversed(ins[max(0, calls[0] - 8):calls[0]]) if x.mnemonic == "mov" and x.op_str.startswith("r8, ")), None)
    kept = [x for x in ins[:120] if x.mnemonic == "mov" and x.op_str in (f"{given}, r9", f"{given}, {sixth}")]
    if not re.fullmatch(r"rbx|rsi|rdi|r1[2-5]", given or "") or len(kept) != 1:
        raise Refused(f"gif_tab_new: its favourites load is not (None, cx), cx not kept ({given})")
    cx = given
    if any(x is not kept[0] and x.op_str.split(",")[0] == cx and x.mnemonic not in ("push", "pop", "cmp", "test") for x in ins):
        raise Refused(f"gif_tab_new writes {cx} again")
    before = [(x.mnemonic, x.op_str) for x in ins[max(0, calls[0] - 8):calls[0]]]
    if ("mov", f"r8, {cx}") not in before or ("mov", "qword ptr [rdx], 0xffffffffffffffff") not in before:
        raise Refused(f"gif_tab_new: its favourites load is not (None, cx) ({before})")
    return 4 if kept[0].op_str.endswith(", r9") else 6


def _returns_struct(img, fn, size):
    """GifPicker::new returns the picker through its first argument: the prologue keeps rcx in a
    frame slot, and before each `ret` the built struct (at least `size` bytes) is copied to that
    pointer (`mov r8d, N; mov R, [rbp + slot]; mov rcx, R; call memcpy` or `mov ecx, N;
    mov R, [rbp + slot]; mov rdi, R; rep movsb`), which `mov rax, R` returns."""
    import re
    b, e = img.func_of(fn)
    ins = img.disasm(b, e)
    slot = None
    for x in ins[:60]:
        m = re.fullmatch(r"qword ptr \[rbp \+ (0x[0-9a-f]+)\], rcx", x.op_str)
        if x.mnemonic == "mov" and m:
            slot = m.group(1)
            break
        if x.op_str.split(",")[0] in ("rcx", "ecx"):
            break
    if slot is None:
        raise Refused("gif_picker_new does not keep its first argument")
    rets = [k for k, x in enumerate(ins) if x.mnemonic == "ret"]
    if not rets:
        raise Refused("gif_picker_new does not return")
    for k in rets:
        win = ins[max(0, k - 30):k]
        j = next((i for i in range(len(win) - 1, -1, -1) if win[i].op_str.split(",")[0] in ("rax", "eax")), None)
        reg = win[j].op_str.split(", ")[1] if j is not None and win[j].mnemonic == "mov" else None
        load = next((i for i in range(j - 1, -1, -1) if win[i].op_str.split(",")[0] == reg), None) if reg else None
        if load is None or win[load].op_str != f"{reg}, qword ptr [rbp + {slot}]":
            raise Refused(f"gif_picker_new does not return its first argument at {ins[k].address:#x}")
        body = win[max(0, load - 4):j]
        sizes = [int(x.op_str.split(", ")[1], 16) for x in body
                 if x.mnemonic == "mov" and re.fullmatch(r"(r8d|ecx), 0x[0-9a-f]+", x.op_str)]
        memcpy = any(x.op_str == f"rcx, {reg}" for x in body) and any(x.mnemonic == "call" for x in body)
        movs = any(x.op_str == f"rdi, {reg}" for x in body) and any(x.mnemonic == "rep movsb" for x in body)
        if len(sizes) != 1 or not (memcpy or movs):
            raise Refused(f"gif_picker_new does not copy the picker out at {ins[k].address:#x}")
        if sizes[0] < size:
            raise Refused(f"gif_picker_new copies {sizes[0]:#x} bytes, less than the view at {size - 2:#x}")


_PANE_PICKERS = ("<discord_desktop_chat::chat::pane::ChatPaneView as "
                 "discord_desktop_chat::chat::pane_pickers::PanePickers>::")


def _gif_paste(img):
    """GifPaste: the chat pane's handler for a GIF picked in the GIF picker.

    - chat_send_gif_link (it sends the GIF's link as a message) is the one caller of its task's
      spawner (`PanePickers>::chat_send_gif_link::{{closure}}`), and the handler is its one caller.
    - handler(self, url, _, _, insert: bool, window, cx) loads `insert` (stack argument 5) and
      `test`s it: 0 jumps to the block that calls chat_send_gif_link; otherwise it updates the
      composer's RichTextState with a closure that inserts a space (if the text doesn't end in one)
      and the link, then focuses the composer, and sends nothing. pick_gif passes Shift
      (bit 16 of the click's modifiers) as `insert`. Both paths first run the same common code.
    - Before the `test`, the common code may hand `insert` on once more: when the picker state it
      takes from self+0xa38 holds a callback, the handler calls it with (url, insert, window, cx)
      (`mov r9d, <flag>; call [rip + guard dispatch]`) and returns without sending or inserting.
      That one forward is accepted; any other use of the flag before the `test` is refused.
    - The handler reads no stack argument after the 7th.

    2.0.101989: handler 0x615c592 (insert at [rbp + 0x740]); 2.0.101321: 0x6e14c0e."""
    cache = img.__dict__.setdefault("_gif_paste_cache", {})
    if "handler" in cache:
        return cache["handler"]
    import re
    sends = {f for _, f in _task_callers(img, _PANE_PICKERS + "chat_send_gif_link::{{closure}}",
                                        "gif paste chat_send_gif_link")}
    if len(sends) != 1:
        raise PatchError(f"gif paste: {len(sends)} callers of the chat_send_gif_link spawner")
    send = sends.pop()
    calls = [(c, img.func_of(c)[0]) for c in _call_sites(img, send)]
    if len(calls) != 1:
        raise PatchError(f"gif paste: {len(calls)} calls of chat_send_gif_link")
    site, handler = calls[0]
    try:
        b, e, entry = _rbp_frame(img, handler, "gif paste handler")
        y = _reads_stack_arg(img, b, e, entry, 8)
        if y is not None:
            raise Refused(f"gif paste handler reads an 8th argument at {y.address:#x}")
        ins = img.disasm(b, e)
        at = {x.address: k for k, x in enumerate(ins)}
        arg5 = re.compile(rf"(\w+), byte ptr \[rbp \+ {entry + 0x28:#x}\]")
        loads = [x for x in ins if x.mnemonic in ("mov", "movzx") and arg5.fullmatch(x.op_str)]
        if len(loads) != 1:
            raise Refused(f"gif paste handler: {len(loads)} loads of the insert flag")
        reg = arg5.fullmatch(loads[0].op_str).group(1)
        tests = [k for k, x in enumerate(ins) if x.mnemonic == "test" and x.op_str == f"{reg}, {reg}"
                 and x.address > loads[0].address]
        if len(tests) != 1 or ins[tests[0] + 1].mnemonic != "je":
            raise Refused("gif paste handler: the insert flag is not tested once")
        # Between the load and the test the flag is only handed to the picker callback, once.
        fam = _reg_family(reg)
        uses = [j for j in range(at[loads[0].address] + 1, tests[0])
                if fam & set(re.findall(r"\b\w+\b", ins[j].op_str))]
        fwd = [j for j in uses if ins[j].mnemonic == "mov" and ins[j].op_str.startswith("r9d, ")
               and ins[j].op_str.split(", ")[1] in fam and ins[j + 1].mnemonic == "call"
               and ins[j + 1].op_str.startswith("qword ptr [rip")]
        if len(fwd) == 1:
            uses = [j for j in uses if j <= fwd[0] or j not in _dead_run(ins, fwd[0] + 1, tests[0], fam)]
        if len(uses) != len(fwd) or len(fwd) > 1:
            other = next((ins[j] for j in uses if j not in fwd), ins[fwd[-1]] if fwd else None)
            raise Refused(f"gif paste handler: the insert flag is used before its test at {other.address:#x}")
        k = tests[0] + 1
        target = int(ins[k].op_str, 16)
        if target not in at or site not in at or not target <= site:
            raise Refused("gif paste handler: chat_send_gif_link is not on the flag's 0 branch")
        for x in ins[at[target]:at[site]]:
            if x.mnemonic == "ret" or (x.mnemonic == "jmp" and x.op_str.startswith("0x")):
                raise Refused(f"gif paste handler: the send branch leaves at {x.address:#x}")
        ins_path = ins[k + 1:at[target]]   # the flag set: no send (the handler calls it once)
        # The insert branch's closure: `lea rax, [rip + vtable]`, whose call_mut inserts the link.
        inserts = sum(1 for x in ins_path if x.mnemonic == "lea" and rip_target(x)
                      and _inserts_link(img, _closure_fn(img, rip_target(x))))
        if inserts != 1:
            raise Refused(f"gif paste handler: {inserts} link inserts on the insert branch")
    except (ValueError, StopIteration, IndexError, KeyError) as ex:
        raise Refused(f"gif paste: unexpected code ({ex!r})")
    cache["handler"] = handler
    return handler


def _dead_run(ins, k, test, fam):
    """The indexes from where the code after k first writes the whole register `fam` anew up to the `jmp` that leaves for after
    `test`, when nothing between jumps elsewhere: there the register is something else, and the test never sees it
    (canary 2.0.102318 copies the picker's state through rsi once the callback has the flag). Else none."""
    wide = {r for r in fam if r.startswith("r") and not r.endswith(("b", "w", "d"))}
    start = next((j for j in range(k, test) if fam & set(re.findall(r"\b\w+\b", ins[j].op_str))), None)
    if start is None or ins[start].mnemonic not in ("mov", "lea"):
        return range(0)
    dst, _, src = ins[start].op_str.partition(", ")
    if dst not in wide or fam & set(re.findall(r"\b\w+\b", src)):
        return range(0)
    end = next((j for j in range(start, test) if ins[j].mnemonic.startswith("j") or ins[j].mnemonic in ("ret", "ud2")), None)
    if end is None or ins[end].mnemonic != "jmp" or not ins[end].op_str.startswith("0x") or int(ins[end].op_str, 16) <= ins[test].address:
        return range(0)
    return range(start, end)


def _reg_family(reg):
    """Every name of the general register `reg` is part of (r14b -> r14, r14d, r14w, r14b)."""
    legacy = {"a": "rax eax ax al ah", "b": "rbx ebx bx bl bh", "c": "rcx ecx cx cl ch", "d": "rdx edx dx dl dh",
              "si": "rsi esi si sil", "di": "rdi edi di dil", "bp": "rbp ebp bp bpl", "sp": "rsp esp sp spl"}
    for names in legacy.values():
        if reg in names.split():
            return set(names.split())
    import re
    m = re.fullmatch(r"(r(?:[89]|1[0-5]))[bwd]?", reg)
    if not m:
        raise Refused(f"gif paste handler: the insert flag is in {reg}")
    return {m.group(1)} | {m.group(1) + x for x in "bwd"}


def _closure_fn(img, vtable):
    """The call_mut of a Rust closure's vtable (drop, size, align, call_once, call_mut), or None
    when `vtable` isn't one."""
    import struct
    try:
        o = img.rva_to_off(vtable + 0x20)
        fn = struct.unpack("<Q", bytes(img.data[o:o + 8]))[0] - img.base
        return fn if img.func_of(fn)[0] == fn else None
    except (PatchError, struct.error, TypeError, ValueError):
        return None


def _inserts_link(img, fn):
    """GifPaste: the composer closure inserts text with one function, called first with " " of
    length 1 (`lea rdx, [rip + " "]; mov r8d, 1` or `push 1; pop r8`) and again after (the link)."""
    if fn is None:
        return False
    b, e = img.func_of(fn)
    body = img.disasm(b, e)
    for j, c in enumerate(body):
        if c.mnemonic != "call" or not c.op_str.startswith("0x"):
            continue
        prev = body[max(0, j - 6):j]
        one = (any(p.mnemonic == "mov" and p.op_str == "r8d, 1" for p in prev)
               or any(p.mnemonic == "push" and p.op_str == "1" and q.mnemonic == "pop" and q.op_str == "r8"
                      for p, q in zip(prev, prev[1:])))
        space = [rip_target(p) for p in prev if p.mnemonic == "lea" and p.op_str.startswith("rdx, [rip")]
        if not one or len(space) != 1:
            continue
        try:
            so = img.rva_to_off(space[0])
        except PatchError:
            continue
        if bytes(img.data[so:so + 1]) == b" " and any(d.mnemonic == "call" and d.op_str == c.op_str for d in body[j + 1:]):
            return True
    return False


def _char_count_host_callers(img, path=None):
    """Functions calling one of the composer's "char-count-host" element builders (with a panic
    Location in `path`, if given)."""
    out = set()
    for b, _ in funcs_referencing(img, "char-count-host"):
        for site in _call_sites(img, b):
            try:
                out.add(img.func_of(site)[0])
            except PatchError:
                pass
    return out & _location_funcs_any(img, path) if path else out


def sym_char_counter_render(img):
    """CharacterCounter: counter_render(props, ...), the composer counter's number. The function
    referencing "SlateCharacterCount" that the "char-count-host" builders reach: each one's
    nearest such callee (a direct call on 2.0.101321 and 2.0.101652; on 2.0.101989 through the
    "char-count" builder and a small wrapper, two or three calls down), and they must all agree.
    0x670234f on 2.0.101321, 0x6bb2d3b on 2.0.101652 (0x70f -> 0xa42 bytes), 0x11f3ca32 on
    2.0.101989 (which has six copies of the render, one per composer kind; the others are the
    forum, topic and sibling editors)."""
    renders = {b for b, _ in funcs_referencing(img, "SlateCharacterCount")}
    hits = set()
    for host, _ in funcs_referencing(img, "char-count-host"):
        level, seen, found = {host}, {host}, set()
        for _depth in range(4):
            if len(level) > 256:   # a wide fan-out is not the builder's chain: give up on this host
                break
            nxt = set()
            for f in level:
                try:
                    b, e = img.func_of(f)
                except PatchError:
                    continue
                for c in _calls_in(img, b, e):
                    if c in renders:
                        found.add(c)
                    elif c not in seen:
                        seen.add(c)
                        nxt.add(c)
            if found or not nxt:
                break
            level = nxt
        hits |= found
    if len(hits) != 1:
        raise PatchError(f"char_counter_render: expected 1 counter render under char-count-host, found {[hex(h) for h in sorted(hits)]}")
    return hits.pop()


def sym_char_counter_props(img):
    """CharacterCounter: counter_props(out, text ptr, text len, max), the composer counter's props
    (+0 kind: 2 = no counter). It counts the draft's UTF-16 units, then fills out as
    counter_state did (inlined into it on 2.0.101652). The chat composer (chat/composer.rs) function
    that builds the "char-count-host" element calls it; it is the callee comparing the count with
    2001 (`cmp reg, 0x7d1`, the Nitro-less limit) and writing kind 2 (`mov qword ptr [reg], 2`).
    0xbdc9bd1 on 2.0.101321, 0x1147b275 on 2.0.101652 (the edit field and the forum and forward
    composers have their own copies there)."""
    hits = set()
    for f in _char_count_host_callers(img, _DESKTOP + "discord-desktop-chat/src\\chat\\composer.rs"):
        for t in _callees(img, f):
            try:
                b, e = img.func_of(t)
            except PatchError:
                continue
            if b != t or e - b > 0x200:
                continue
            ops = [(x.mnemonic, x.op_str) for x in img.disasm(b, e)]
            if any(m == "cmp" and o.endswith(", 0x7d1") for m, o in ops) and \
                    any(m == "mov" and o.startswith("qword ptr [r") and o.endswith("], 2") and "+" not in o for m, o in ops):
                hits.add(t)
    if len(hits) != 1:
        raise PatchError(f"char_counter_props: expected 1 counter props builder, found {[hex(h) for h in sorted(hits)]}")
    return hits.pop()


def _dm_order(img):
    """PinDMs: {rebuild, key} from dm_order_update(out, order, state, change). Its first call is
    dm_order_rebuild(order, state) (every call to it is from the update). The update also calls the
    dm_order.rs helper that sorts the channels, which makes each key with dm_sort_key(&mut key,
    state, channel): `lea rcx, [rbp + K]; mov rdx, ...; mov r8, rax; call key`, and marks a missing
    channel's key with `mov byte ptr [rbp + K + 0x10], 2` (the flag, fields.py dm_key_flag).
    2.0.101321: rebuild 0xaac9bb0, key 0xc604810; 2.0.101652: 0xb98c850, 0xdae0310."""
    import re
    cache = img.__dict__.setdefault("_dm_order_cache", {})
    if cache:
        return cache
    upd = _symbol_any(img, "dm_order_update")
    b, e = img.func_of(upd)
    calls = _calls_in(img, b, e)
    if not calls:
        raise PatchError("dm_order_update: no calls")
    rebuild = calls[0]
    sites = _call_sites(img, rebuild)
    if len(sites) < 2 or any(not b <= s < e for s in sites):
        raise PatchError(f"dm_order_rebuild: {rebuild:#x} is also called outside dm_order_update")
    path = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/state-core/src\\dm_order.rs"
    helpers = _location_funcs_any(img, path) & set(calls)
    keys = set()
    for h in helpers:
        hb, he = img.func_of(h)
        ins = list(img.disasm(hb, he))
        for i, x in enumerate(ins):
            if x.mnemonic != "call" or not x.op_str.startswith("0x") or i < 3:
                continue
            args = _dm_key_args(ins[i - 3:i])
            if args is None:
                continue
            m = re.fullmatch(r"rcx, \[rbp(?: ([+-]) (0x[0-9a-f]+))?\]", args)
            k = (int(m.group(2), 16) * (-1 if m.group(1) == "-" else 1) if m.group(2) else 0) + 0x10
            want = f"byte ptr [rbp {'-' if k < 0 else '+'} {abs(k):#x}], 2" if k else "byte ptr [rbp], 2"
            if any(y.mnemonic == "mov" and y.op_str == want for y in ins[i + 1:i + 8]):
                keys.add(int(x.op_str, 16))
    if len(keys) != 1:
        raise PatchError(f"dm_sort_key: expected 1 key builder in the dm_order.rs helper, found {[hex(k) for k in sorted(keys)]}")
    cache.update(rebuild=rebuild, key=keys.pop())
    return cache


def _dm_key_args(ins):
    """The `lea` of dm_sort_key's first argument, `rcx, [rbp + K]`, from the three instructions before a
    call that set its arguments: lea rcx; mov rdx, state; mov r8, rax. On 2.0.102307 it is
    mov rdx, state; add r8, channels; lea rcx."""
    got = {x.op_str.partition(",")[0]: x for x in ins}
    if set(got) != {"rcx", "rdx", "r8"} or got["rcx"].mnemonic != "lea" or got["rdx"].mnemonic != "mov":
        return None
    r8 = got["r8"]
    if (r8.mnemonic, r8.op_str) != ("mov", "r8, rax") and not (r8.mnemonic == "add" and r8.op_str.startswith("r8, qword ptr [")):
        return None
    return got["rcx"].op_str if got["rcx"].op_str.startswith("rcx, [rbp") else None


def sym_dm_order_update(img):
    """PinDMs: dm_order_update(out, order, state, change), when its pattern no longer fits
    (2.0.101989: frame 0x198 -> 0x1b8). The update calls the dm_order.rs helper that sorts the
    channels (state-core's dm_order.rs names only that one function, and only the update calls it)
    and reports a change as the runtime does: `mov byte ptr [r], 0xff; mov byte ptr [r + K], 8`
    (fields.py dm_update_changed). 0xaac8790 on 2.0.101321, 0xb98b4e0 on 2.0.101652, 0xbe12da0 on
    2.0.101989."""
    import re
    path = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/state-core/src\\dm_order.rs"
    funcs = set()
    for h in _location_funcs_any(img, path):
        for site in _call_sites(img, h):
            try:
                funcs.add(img.func_of(site))
            except PatchError:
                pass
    hits = []
    for b, e in sorted(funcs):
        ins = list(img.disasm(b, e))
        for x, y in zip(ins, ins[1:]):
            m = re.fullmatch(r"byte ptr \[(r\w+)\], 0xff", x.op_str) if x.mnemonic == "mov" else None
            if m and y.mnemonic == "mov" and re.fullmatch(rf"byte ptr \[{m.group(1)} \+ 0x[0-9a-f]+\], 8", y.op_str):
                hits.append(b)
                break
    if len(hits) != 1:
        raise PatchError(f"dm_order_update: expected 1 caller of the dm_order.rs helper reporting a change, "
                         f"found {[hex(h) for h in hits]} of {[hex(b) for b, _ in sorted(funcs)]}")
    return hits[0]


def _roles_count_shape(img, f):
    """True when f reads its 5th argument as a float and its 6th as a byte right after its prologue, as
    the role-count helper (out, roles, total, visible, f32, u8 expanded) does: `push`es, `sub rsp, S`,
    then `mov al, byte ptr [rsp + E + 0x30]` and `movss xmm0, dword ptr [rsp + E + 0x28]`, E being
    S + 8 per push (the frame up to the return address). runtime/plugins/alwaysExpandRoles flips that
    byte."""
    import re
    ins = list(img.disasm(f, f + 0x60))[:16]
    pushes, k = 0, 0
    while k < len(ins) and ins[k].mnemonic == "push":
        pushes, k = pushes + 1, k + 1
    if k >= len(ins) or ins[k].mnemonic != "sub" or not re.fullmatch(r"rsp, 0x[0-9a-f]+", ins[k].op_str):
        return False
    e = int(ins[k].op_str[5:], 16) + 8 * pushes
    byte = float_ = False
    for x in ins[k + 1:k + 9]:
        m = re.fullmatch(r"\w+, (byte|dword) ptr \[rsp \+ (0x[0-9a-f]+)\]", x.op_str)
        if not m:
            continue
        at = int(m.group(2), 16) - e
        byte |= x.mnemonic in ("mov", "movzx") and m.group(1) == "byte" and at == 0x30
        float_ |= x.mnemonic == "movss" and m.group(1) == "dword" and at == 0x28
    return byte and float_


def sym_profile_roles_count(img):
    """AlwaysExpandRoles: the role-count helper, when its pattern no longer fits (2.0.102113 on). The
    other way round from sym_profile_roles_section: the roles section is the function keying its rows
    "pb-roles-last-{}-{}"; at each of its callers the direct call right before it (within 0x200 bytes,
    no `ret` or jump through a register between) is taken when it has the helper's shape
    (_roles_count_shape). Callers of the section without the helper (2.0.102155 has one that passes 2,
    "no button") name nothing. Two different helpers, or none, is refused, never guessed. 0xcb11fce on
    2.0.101321, 0x8f7e51d on 2.0.101989, 0x91861eb on 2.0.102155."""
    sections = {b for b, _ in funcs_referencing(img, "pb-roles-last-")}
    if not sections:
        raise Refused("profile_roles_count: no function keys its rows pb-roles-last-")
    found = {}
    for sec in sorted(sections):
        for site in _call_sites(img, sec):
            try:
                b, _ = img.func_of(site)
            except PatchError:
                continue
            prev = None   # from the caller's start, so the instructions line up
            for x in img.disasm(b, site):
                if x.mnemonic == "ret" or (x.mnemonic == "jmp" and not x.op_str.startswith("0x")):
                    prev = None
                elif x.mnemonic == "call":
                    prev = (x.address, int(x.op_str, 16)) if x.op_str.startswith("0x") else None
            if prev is not None and site - prev[0] <= 0x200 and _roles_count_shape(img, prev[1]):
                prev = prev[1]
                found.setdefault(prev, []).append(site)
    if len(found) != 1:
        raise Refused(f"profile_roles_count: the callers of the roles section name "
                      f"{len(found)} count helpers {[hex(f) for f in sorted(found)]}, want 1")
    return next(iter(found))


def sym_profile_roles_section(img):
    """AlwaysExpandRoles: the profile card's roles section, when its pattern no longer fits
    (2.0.101989: frame 0x6f8 -> 0x4c8). The card calls the role-count helper and right after it
    the section, which keys its rows "pb-roles-last-{}-{}"; the expanded byte is still the
    helper's 6th argument and the toggle the section's 10th. 0x12033fd on 2.0.101321, 0x13e9601
    on 2.0.101652, 0x116921c on 2.0.101989."""
    count = _symbol_any(img, "profile_roles_count")
    sections = {b for b, _ in funcs_referencing(img, "pb-roles-last-")}
    hits = set()
    for site in _call_sites(img, count):
        for x in img.disasm(site + 5, site + 0x200):
            if x.mnemonic == "call" and x.op_str.startswith("0x") and int(x.op_str, 16) in sections:
                hits.add(int(x.op_str, 16))
                break
            if x.mnemonic in ("ret", "jmp") and not x.op_str.startswith("0x"):
                break
    if len(hits) != 1:
        raise PatchError(f"profile_roles_section: expected 1 roles section after the count helper, found {[hex(h) for h in sorted(hits)]}")
    return hits.pop()


def _spotify_poll(img):
    """SpotifyCrack: (the auto-pause task's poll, its state byte). The one function naming
    "spotify: auto pause" and PUT /me/player/pause whose head dispatches on the future's state:
    `movzx eax, byte ptr [rcx + S]` then a jump table. 0xf8c0c20 (+0x330) on 2.0.101321,
    0x1125bc30 (+0x330) on 2.0.101652, 0x11d3e4e0 (+0x3f0) on 2.0.101989."""
    import re
    cache = img.__dict__.setdefault("_spotify_poll_cache", [])
    if cache:
        return cache[0]
    pause = {b for b, _ in funcs_referencing(img, "/me/player/pause")}
    hits = []
    for b, e in funcs_referencing(img, "spotify: auto pause"):
        if b not in pause:
            continue
        head = list(img.disasm(b, min(e, b + 0x60)))
        for i, x in enumerate(head[:16]):
            m = re.fullmatch(r"eax, byte ptr \[rcx \+ (0x[0-9a-f]+)\]", x.op_str) if x.mnemonic == "movzx" else None
            if m and any(y.mnemonic == "jmp" and y.op_str == "rax" for y in head[i + 1:i + 6]):
                hits.append((b, int(m.group(1), 16)))
                break
    if len(hits) != 1:
        raise PatchError(f"spotify_auto_pause_poll: expected 1 auto-pause poll, found {[(hex(b), hex(o)) for b, o in hits]}")
    cache.append(hits[0])
    return hits[0]


def sym_composer_plus_clicked(img):
    """BetterUploadButton: plus_clicked(view, click_count, window, cx), the chat composer's "+"
    ("ta-attach"): upload on a double click, else open or close the attach menu. Its click listener
    is a leaf thunk without unwind info that takes the click count from the ClickEvent (1 for a
    keyboard click, event + 0x2e is 2, else the mouse event's count) and tail-jumps to it.
    It is the only listener of that shape on both builds. The target must open with the view's
    state check (`cmp dword ptr [rcx], 1`) and compare the count with 2. 0x6e2a6a5 on 2.0.101321,
    0x7264390 on 2.0.101652 (which inlines the upload and menu calls, 0xa9 -> 0xe9 bytes)."""
    pat = "48 89 d0 48 8b 49 ?? ba 01 00 00 00 80 79 ?? 02 74 ?? 48 8b 51 ?? 48 89 c1 e9"
    hits = set()
    for t in find_pattern(img, pat, leaf=True):
        j = next(iter(img.disasm(t + 25, t + 30)), None)
        if j is None or j.mnemonic != "jmp" or not j.op_str.startswith("0x"):
            continue
        f = int(j.op_str, 16)
        try:
            b, e = img.func_of(f)
        except PatchError:
            continue
        if b != f or e - b > 0x200:
            continue
        ops = [(x.mnemonic, x.op_str) for x in img.disasm(b, e)]
        if ("cmp", "dword ptr [rcx], 1") not in ops[:12]:
            continue
        if not any(m == "cmp" and o.endswith(", 2") and not o.startswith(("byte", "word", "dword", "qword")) for m, o in ops):
            continue
        hits.add(f)
    if len(hits) != 1:
        raise PatchError(f"composer_plus_clicked: expected 1 click-count listener target, found {[hex(h) for h in sorted(hits)]}")
    return hits.pop()


def _volume_items(img):
    """The user context menu's volume item builders: the functions keying their item
    "user-volume" ("User Volume" / "Stream Volume"). 0x52e9e00 on 2.0.101321, 0x58d6820 on
    2.0.101652 (each with a voice panel copy that has no slider of its own)."""
    cache = img.__dict__.setdefault("_volume_items", None)
    if cache is None:
        cache = img.__dict__["_volume_items"] = sorted(b for b, _ in funcs_referencing(img, "user-volume"))
    return cache


def _rip_float(img, ins, fmt):
    import struct
    t = rip_target(ins)
    if t is None:
        return None
    try:
        off = img.rva_to_off(t)
    except PatchError:
        return None
    n = struct.calcsize(fmt)
    return struct.unpack(fmt, bytes(img.data[off:off + n]))[0]


def sym_volume_to_slider_position(img):
    """VolumeBooster: the volume slider's curve, position(f32 volume) -> f32: below 100%
    100 * (v/100)^(1/2.8), above 100 * (1 + 20*log10(v/100)/6), capped at 200 (+6 dB). The small
    callee of a volume item builder (_volume_items) whose constants are those: divsd by 6.0,
    mulsd by 20.0, minsd with 200.0. 0x8380e5f on 2.0.101321, 0x8f08c1b on 2.0.101652 (an extra
    `xorps xmm0, xmm0` there breaks the pattern)."""
    hits = set()
    for item in _volume_items(img):
        for t in _callees(img, item):
            try:
                b, e = img.func_of(t)
            except PatchError:
                continue
            if b != t or e - b > 0x100:
                continue
            consts = {(x.mnemonic, _rip_float(img, x, "<d")) for x in img.disasm(b, e) if rip_target(x) is not None}
            if {("divsd", 6.0), ("mulsd", 20.0), ("minsd", 200.0)} <= consts:
                hits.add(t)
    if len(hits) != 1:
        raise PatchError(f"volume_to_slider_position: expected 1 volume curve, found {[hex(h) for h in sorted(hits)]}")
    return hits.pop()


def _forum_getter_pair(calls, is_layout, is_sort):
    """(layout, sort) from a forum view resolver's three calls: exactly one call of each shape,
    two different functions, and neither of the shape of the other (one function matching both
    shapes is no answer: it would be hooked twice). None otherwise."""
    layout = {c for c in calls if is_layout(c)}
    sort = {c for c in calls if is_sort(c)}
    if len(layout) != 1 or len(sort) != 1 or layout & sort:
        return None
    return layout.pop(), sort.pop()


def _forum_resolvers(img, is_layout):
    """The callers of every function with the layout getter's shape, looked for by its `cmp word ptr [c + T], 0x10`."""
    getters = set()
    for m in re.finditer(rb"\x66\x41?\x83[\xb8-\xbf].{4}\x10", _text_bytes(img), re.S):
        try:
            b, e = img.func_of(img.text_rva + m.start())
        except PatchError:
            continue
        if e - b <= 0x140 and b not in getters and is_layout(b):
            getters.add(b)
    return {c for g in getters for c in _callers(img, g)}


def _forum_defaults(img):
    """OverrideForumDefaults: Phoenix's forum default getters (web's channel record
    getDefaultLayout / getDefaultSortOrder), both (store, channel_id):
      layout -> u8: 2 (gallery) for a media channel (`cmp word ptr [c + T], 0x10`) or one with the
                flag 0x400000 (`test dword ptr [c + F], 0x400000`), else default_forum_layout when
                it is 1 or 2, else 1 (list);
      sort   -> bool: 1 (date posted) when the same flag is set (`test byte ptr [c + F+2], 0x40`),
                else default_sort_order (an Option<bool>: `cmp byte ptr [x + O+1], 1` then
                `and al, byte ptr [x + O]`).
    The forum view's state resolver calls both, and a third getter (tag "match all"), in a row; it
    is found two calls down from the forum body (the function naming "forum-grid"). The admin
    channel settings do not call them (they read the channel's own fields). 0xcd90610 (layout) and
    0xcd919f0 (sort), resolver 0x113fcd41, on 2.0.101989. On 2.0.102180 layout (0xd1664c0) tests the flag
    as sort does, and an experiment can let a channel with the flag choose too (list only where its own
    default says 1); arguments and answers are the same. On 2.0.102307 (0xf2bd570, 0xf2bea00, resolver
    0x140d4806) the resolver is found from the layout getter, by its shape, instead of from the body."""
    cache = img.__dict__.setdefault("_forum_defaults_cache", {})
    if cache:
        return cache

    def small(f, limit=0x100):
        try:
            b, e = img.func_of(f)
        except PatchError:
            return None
        return list(img.disasm(b, e)) if b == f and e - b <= limit else None

    def is_layout(f):
        ins = small(f, 0x140)
        return bool(ins) and any(x.mnemonic == "cmp" and x.op_str.startswith("word ptr [") and x.op_str.endswith(", 0x10") for x in ins) \
            and any(x.mnemonic == "test" and re.fullmatch(r"dword ptr \[.*\], 0x400000|byte ptr \[.*\], 0x40", x.op_str) for x in ins) \
            and any((x.mnemonic, x.op_str) == ("mov", "al, 2") for x in ins)

    def is_sort(f):
        ins = small(f)
        return bool(ins) and any(x.mnemonic == "test" and x.op_str.startswith("byte ptr [") and x.op_str.endswith(", 0x40") for x in ins) \
            and any(x.mnemonic == "cmp" and x.op_str.startswith("byte ptr [") and x.op_str.endswith(", 1") for x in ins) \
            and any(x.mnemonic == "and" and x.op_str.startswith("al, byte ptr [") for x in ins)

    hits = set()
    seen = set()
    for body, _ in funcs_referencing(img, "forum-grid"):
        for c1 in _callees(img, body):
            for f in [c1, *_callees(img, c1)]:
                if f in seen:
                    continue
                seen.add(f)
                ins = small(f)
                if not ins:
                    continue
                calls = [int(x.op_str, 16) for x in ins if x.mnemonic == "call" and x.op_str.startswith("0x")]
                if len(calls) != 3:
                    continue
                pair = _forum_getter_pair(calls, is_layout, is_sort)
                if pair:
                    hits.add((f, *pair))
    if not hits:      # 2.0.102307: no way of two calls from the forum's body
        for f in _forum_resolvers(img, is_layout):
            calls = [int(x.op_str, 16) for x in small(f) or () if x.mnemonic == "call" and x.op_str.startswith("0x")]
            pair = _forum_getter_pair(calls, is_layout, is_sort) if len(calls) == 3 else None
            if pair:
                hits.add((f, *pair))
    if len(hits) != 1:
        raise PatchError(f"forum_default_layout: expected 1 forum view resolver calling both default getters, "
                         f"found {[tuple(hex(v) for v in h) for h in sorted(hits)]}")
    resolver, layout, sort = hits.pop()
    cache.update(resolver=resolver, layout=layout, sort=sort)
    return cache


def _image_link_hide(img):
    """ImageLink: Phoenix's check for hiding a message's text when that text is only the link that
    made its image or gif embed (Discord web's `SimpleEmbedTypes.has(embed.type) &&
    isEmbedInline(embed)`, which Vencord's ImageLink turns off). 0xf2cf090 on 2.0.101321, 0xbf9d150
    on 2.0.101652, 0xe83e700 on 2.0.101989. Three callers: two (the message body, and a message
    view not identified yet) store None (-2) as the text to draw when it answers true; the third,
    the message requests row (MessageRenderedContent, mr-row-leaf), shows its stand-in for a
    message without text instead of the link. The reply quote does not call it: it has its own
    inlined copy (sym_msg_image_link_reply).
    hide(content, content_len, embeds, embeds_len, ..) -> bool in al:
        there is exactly one embed,
        its type (a &str, "rich" when absent) is "gifv" or "image",
        inline(embed, ..) is true                    (isEmbedInline: compares "gifv" and "rich"),
        and the text is one node, of a link kind     (up to N, in the bit mask MASK).
    Found as the one small function holding both type compares, a `bt` and a single call, that
    starts by testing r9 against 1, and that has a caller doing `call; test al, al; je; mov qword
    ptr [r], -2` (the None store). Returns {"fn", "inline", "mask"}; the reply copy's finder
    keys on the last two."""
    import re
    text = _text_bytes(img)
    gifv = (0x76666967).to_bytes(4, "little")
    seen, hits = set(), {}
    for k in (m.start() for m in re.finditer(re.escape(gifv), text)):
        try:
            beg, end = img.func_of(img.text_rva + k)
        except PatchError:
            continue
        if beg in seen or end - beg > 0x100:
            continue
        seen.add(beg)
        ins = list(img.disasm(beg, end))
        ops = [(i.mnemonic, i.op_str) for i in ins]
        head = next((t for t, x in enumerate(ops[:6]) if x == ("cmp", "r9, 1")), None)
        if head is None or ops[head + 1][0] != "jne":
            continue
        if not any(m == "cmp" and o.endswith(", 0x76666967") for m, o in ops):
            continue
        if not any(m == "mov" and o.endswith(", 0x67616d69") for m, o in ops) or ("xor", "eax, 0x65") not in ops:
            continue
        calls = [i for i in ins if i.mnemonic == "call"]
        bts = [t for t, (m, o) in enumerate(ops) if m == "bt"]
        if len(calls) != 1 or len(bts) != 1:
            continue
        mask_reg = ops[bts[0]][1].split(",")[0]
        if not (bts[0] > 0 and ops[bts[0] - 1][0] == "mov" and ops[bts[0] - 1][1].startswith(mask_reg + ", 0x")):
            continue
        mask = int(ops[bts[0] - 1][1].split(", ")[1], 16)
        # the answer: `cmp <text len>, 1` right before the `sete al`
        if not any(ops[t] == ("sete", "al") and ops[t - 1][0] == "cmp" and ops[t - 1][1].endswith(", 1")
                   for t in range(bts[0] + 1, len(ops))):
            continue
        inline = int(calls[0].op_str, 16) if calls[0].op_str.startswith("0x") else None
        if inline is None or not _image_link_is_inline(img, inline):
            continue
        if not any(_image_link_none_store(img, s) for s in _call_sites(img, beg)):
            continue
        hits[beg] = {"fn": beg, "inline": inline, "mask": mask}
    return hits[_one(set(hits), "image link hide check")]


def _image_link_is_inline(img, fn):
    """isEmbedInline(embed, ..): it compares the embed's type with "gifv" (true) and "rich"."""
    try:
        beg, end = img.func_of(fn)
    except PatchError:
        return False
    if beg != fn:
        return False
    imms = {o.split(", ")[-1] for i in img.disasm(beg, end) if i.mnemonic == "cmp" for o in [i.op_str]}
    return {"0x76666967", "0x68636972"} <= imms


def _image_link_none_store(img, site):
    """`call hide; test al, al; je X; mov qword ptr [r], -2`: a caller storing None as the text."""
    import re
    ops = [(i.mnemonic, i.op_str) for i in list(img.disasm(site, site + 0x20))[:4]]
    return (len(ops) == 4 and ops[1] == ("test", "al, al") and ops[2][0] == "je" and ops[3][0] == "mov"
            and re.fullmatch(r"qword ptr \[\w+\], 0xfffffffffffffffe", ops[3][1]) is not None)


def sym_msg_image_link_hide(img):
    return _image_link_hide(img)["fn"]


_IMAGE_LINK_R32 = {"al": "eax", "bl": "ebx", "cl": "ecx", "dl": "edx", "sil": "esi", "dil": "edi", "bpl": "ebp"}


def sym_msg_image_link_reply(img):
    """ImageLink: the reply quote's copy of the image link check, inlined into a function of its
    own (0xf2cf1c0 on 2.0.101321, 0xbf9d280 on 2.0.101652, 0xe83e830 on 2.0.101989, 0x239 bytes),
    reached from the reply quote (REPLY_QUOTE_MESSAGE_*) through two callers that test al; one of
    them (0xe83e340 on 2.0.101989) is also reached from a surface not identified yet. It takes
    the message in rcx, picks its content and embeds (the forward snapshot's for a forward), parses
    the content, and answers the same question as msg_image_link_hide:
        exactly one embed, "gifv" / "image" as in the hide check, the hide check's own
        isEmbedInline and mask, and a text of one node.
    check(message) -> bool in al. Found among isEmbedInline's other callers as the one of
    0x100..0x400 bytes with that shape; it needs the hide check found first."""
    import re
    hide = _image_link_hide(img)
    hits = []
    for beg in sorted(_callers(img, hide["inline"]) - {hide["fn"]}):
        try:
            b0, end = img.func_of(beg)
        except PatchError:
            continue
        if b0 != beg or not 0x100 < end - beg <= 0x400:
            continue
        ins = list(img.disasm(beg, end))
        ops = [(i.mnemonic, i.op_str) for i in ins]
        gifv = [t for t, (m, o) in enumerate(ops) if m == "cmp" and o.endswith(", 0x76666967")]
        calls = [t for t, (m, o) in enumerate(ops) if m == "call" and o == f"{hide['inline']:#x}"]
        if len(gifv) != 1 or len(calls) != 1 or calls[0] < gifv[0]:
            continue
        if not any(m == "mov" and o.endswith(", 0x67616d69") for m, o in ops) or ("xor", "eax, 0x65") not in ops:
            continue
        # one embed: `cmp <reg>, 1; jne` ahead of the type compares
        if not any(m == "cmp" and re.fullmatch(r"r\w+, 1", o) and ops[t + 1][0] == "jne"
                   for t, (m, o) in enumerate(ops[:gifv[0]])):
            continue
        bts = [t for t, (m, o) in enumerate(ops) if m == "bt"]
        if len(bts) != 1 or bts[0] < calls[0]:
            continue
        mask_reg = ops[bts[0]][1].split(",")[0]
        if ops[bts[0] - 1] != ("mov", f"{mask_reg}, {hide['mask']:#x}"):
            continue
        k = next((t for t in range(bts[0] + 1, min(bts[0] + 5, len(ops))) if ops[t][0] == "sete"), None)
        if k is None or ops[k - 1][0] != "cmp" or not ops[k - 1][1].endswith(", 1"):
            continue
        r8 = ops[k][1]
        r32 = _IMAGE_LINK_R32.get(r8) or (re.sub(r"b$", "d", r8) if re.fullmatch(r"r\d+b", r8) else None)
        if r32 is None or ops[-1][0] != "ret" or ("mov", f"eax, {r32}") not in ops[k:]:
            continue
        hits.append(beg)
    return _one(set(hits), "reply quote image link check")


def sym_emoji_query(img):
    """The emoji autocomplete's rows, query(out: &mut Vec<Row>, ..), by its callers. For a build where its own code changed
    (0x13f482c3 on canary 2.0.102318, whose search takes one argument more): it still takes eight arguments, hands the out
    it got to one function of expressions/src/autocomplete.rs, and its three callers still step through 0x130-byte rows, one
    of them the one with the onboarding texts. That canary's other caller of the search is nobody's rows and has six."""
    searches = _location_funcs_any(img, "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/expressions/src\\autocomplete.rs")
    hits = set()
    for q in set().union(*(_callers(img, s) for s in searches), set()):
        ins = img.disasm(*img.func_of(q))
        out = _kept_out(ins)
        given = [k for k, x in enumerate(ins) if x.mnemonic == "call" and x.op_str in {hex(s) for s in searches}]
        if not out or len(given) != 1 or _stack_args(img, q) != 8:
            continue
        rcx = [x for x in ins[:given[0]] if x.op_str.split(",")[0] in ("rcx", "ecx")][-1:]
        users = _callers(img, q)
        rows = [f for f in users if any(x.mnemonic in ("add", "imul") and x.op_str.endswith(", 0x130") for x in img.disasm(*img.func_of(f)))]
        if [(x.mnemonic, x.op_str) for x in rcx] == [("mov", f"rcx, {out}")] and len(users) == len(rows) == 3 and \
                len(users & _string_funcs(img, "GUILD_ONBOARDING_HAS_PRO")) == 1:
            hits.add(q)
    return _one(hits, "emoji_query: the emoji search's caller")


def sym_emoji_search(img, scoped=False):
    """NoServerEmojis: the emoji autocomplete's search, search(out: &mut Vec<Row>, ..). emoji_query
    (FavoriteEmojiFirst's hook) keeps its out pointer from rcx and hands it to this one call
    (0xe4b8b58 on 2.0.101321, 0xef8f2e0 on 2.0.101652, 0xfbc5341 on 2.0.101989), its only caller;
    the rows it leaves there are what emoji_query returns. Hooked instead of emoji_query so both
    plugins can be on.

    scoped (emoji_search_scoped, 0x13f67aad on canary 2.0.102335): the search takes one argument more. Instead of the
    channel's id it gets what to search for, (0, channel id) or (1, server id), so everything behind is one further. Its
    second caller searches a server's emoji."""
    q = _symbol_any(img, "emoji_query")
    beg, end = img.func_of(q)
    ins = list(img.disasm(beg, end))
    out = next((i.op_str.split(",")[0] for i in ins[:24] if i.mnemonic == "mov" and i.op_str.endswith(", rcx")), None)
    if out is None:
        raise PatchError("emoji_search: emoji_query does not keep rcx (its out Vec)")
    def rcx_is_out(k):   # the last write to rcx before the call (within 4) is `mov rcx, out`
        for j in reversed(ins[max(0, k - 4):k]):
            if j.mnemonic == "call":
                return False
            if j.op_str.split(",")[0] in ("rcx", "ecx"):
                return j.mnemonic == "mov" and j.op_str == f"rcx, {out}"
        return False
    hits = {int(i.op_str, 16) for k, i in enumerate(ins)
            if i.mnemonic == "call" and i.op_str.startswith("0x") and rcx_is_out(k)}
    search = _one(hits, "emoji_search: emoji_query's call with its out Vec")
    sites = _call_sites(img, search)
    if not scoped and len(sites) != 1:
        raise Refused("emoji_search: called from more than emoji_query")
    try:
        if scoped:
            _emoji_search_scopes(img, q, sites)
        _emoji_search_shape(img, ins, out, search, 11 if scoped else 10)
    except (ValueError, StopIteration, IndexError) as e:   # code this does not read: not the shape checked
        raise Refused(f"emoji_search: unexpected code around the search ({type(e).__name__})") from e
    return search


def _emoji_search_scopes(img, q, sites):
    """emoji_search_scoped's two callers: emoji_query passes 0 (a channel) as the 3rd argument, the other one 1 (a server)."""
    scopes = {}
    for site in sites:
        f, _ = img.func_of(site)
        last = None
        for i in reversed(list(img.disasm(f, site))[-24:]):
            if i.mnemonic == "call":
                break
            if i.op_str.split(",")[0] in ("r8", "r8d", "r8w", "r8b"):
                last = (i.mnemonic, i.op_str)
                break
        scopes.setdefault(f, []).append({("xor", "r8d, r8d"): 0, ("mov", "r8d, 1"): 1}.get(last or ("", "")))
    if scopes.pop(q, None) != [0] or list(scopes.values()) != [[1]]:
        raise Refused("emoji_search_scoped: not called for a channel by emoji_query and for a server by one other function")


def _emoji_search_shape(img, ins, out, search, limit):
    """emoji_search's checks once it is found; a failure is Refused (no fallback may pick it).
    limit: which argument is the row limit."""
    import re
    # The hook passes 12 arguments through (4 registers, 8 on the stack up to [rsp + 0x58]), 13 with a scope, and
    # reads the Vec after the search returns, so: no stack argument past that, and emoji_query
    # neither writes its out Vec after the call nor reads the search's return value.
    at = next(k for k, i in enumerate(ins) if i.mnemonic == "call" and i.op_str == hex(search))
    args = [int(m.group(1), 16) for i in ins[max(0, at - 24):at]
            for m in [re.search(r"ptr \[rsp \+ (0x[0-9a-f]+)\], ", i.op_str)] if m and i.mnemonic in ("mov", "and")]
    if args and max(args) > 8 * (limit + 1):
        raise Refused("emoji_search: more stack arguments than the hook passes through")
    returned = True   # rax / rdx / xmm0 still hold what the search returned
    for i in ins[at + 1:]:
        if i.mnemonic == "ret":
            break
        dst, _, src = i.op_str.partition(", ")
        if re.match(rf"\w+ ptr \[{out}\b", dst):
            raise Refused("emoji_search: emoji_query writes its out Vec after the search")
        if i.mnemonic in ("call", "jmp"):
            returned = False
        elif returned and (re.search(r"\b(rax|eax|al|rdx|edx|dl|xmm0)\b", src)
                           or (i.mnemonic not in ("mov", "lea") and re.search(r"\b(rax|eax|al|rdx|edx|dl|xmm0)\b", dst))):
            raise Refused("emoji_search: emoji_query reads the search's return value")
    _emoji_search_limit(img, search, limit)


def _emoji_search_limit(img, search, limit):
    """The search's 10th argument (11th with a scope) is the row limit (the autocomplete's 10): its only use is as rdx
    of the call that sorts the matches and truncates them to it, `truncate(&matches, limit)`, which
    skips the truncate for 0. NoServerEmojis passes 0 and truncates after filtering, so a build
    where the argument is anything else is refused. The 10th argument sits at entry rsp + 0x50, read
    through rbp (`lea rbp, [rsp + K]` after the pushes and `sub rsp, N`)."""
    import re
    b, e = img.func_of(search)
    ins = list(img.disasm(b, e))
    pushes, sub, k = 0, None, None
    for i in ins[:20]:
        if i.mnemonic == "push":
            pushes += 1
        elif i.mnemonic == "sub" and i.op_str.startswith("rsp, "):
            sub = int(i.op_str.split(", ")[1], 16)
        elif i.mnemonic == "lea" and (m := re.fullmatch(r"rbp, \[rsp \+ (0x[0-9a-f]+)\]", i.op_str)):
            k = int(m.group(1), 16)
            break
    if sub is None or k is None:
        raise Refused("emoji_search: no rbp frame to find the row limit in")
    slot = f"[rbp + {hex(8 * limit + 8 * pushes + sub - k)}]"
    uses = [n for n, i in enumerate(ins) if slot in i.op_str]
    if len(uses) != 1 or ins[uses[0]].op_str != f"rdx, qword ptr {slot}" or ins[uses[0] + 1].mnemonic != "call":
        raise Refused("emoji_search: the row limit is not only the truncate's count")
    call = ins[uses[0] + 1]
    tb, te = img.func_of(int(call.op_str, 16))
    body = list(img.disasm(tb, min(te, tb + 0x80)))
    reg = next((i.op_str.split(",")[0] for i in body[:12] if i.mnemonic == "mov" and i.op_str.endswith(", rdx")), "rdx")
    # `test reg, reg; je past` where `past` is after the truncate's drop call: a limit of 0 skips it.
    def skips(n):
        j = body[n + 1]
        if body[n].mnemonic != "test" or body[n].op_str != f"{reg}, {reg}" or j.mnemonic != "je" or not j.op_str.startswith("0x"):
            return False
        past = int(j.op_str, 16)
        return past <= te and any(c.mnemonic == "call" and j.address < c.address < past for c in body)
    if not any(skips(n) for n in range(len(body) - 1)):
        raise Refused("emoji_search: the truncate does not skip a limit of 0")


def sym_emoji_rows_drop(img):
    """NoServerEmojis: drop_in_place::<[Row]>(first, count) for the autocomplete's 0x130-byte rows
    (0xbbf536a on 2.0.101652, 0xe872622 on 2.0.101989): emoji_query's callers truncate its Vec with
    `imul rcx, rax, 0x130; add rcx, ptr; ...; call drop` (rdx = len - new_len). Its body is the
    loop `call drop_row; add rcx, 0x130` over rdx rows. 2.0.101321's callers do not truncate, so it
    is not found there (the plugin stays off on that build)."""
    import re
    q = _symbol_any(img, "emoji_query")
    hits = set()
    for site in _call_sites(img, q):
        b, e = img.func_of(site)
        ins = list(img.disasm(b, e))
        at = next((k for k, i in enumerate(ins) if i.address == site), None)
        if at is None:   # the call is not on an instruction boundary this disassembly reached
            continue
        # Only a truncate of emoji_query's own out Vec: the caller passes `lea rcx, [rbp + X]`
        # and later steps from that Vec's ptr, `add rcx, qword ptr [rbp + X+8]`.
        lea = next((i for i in reversed(ins[max(0, at - 8):at]) if i.op_str.split(",")[0] == "rcx"), None)
        m = re.fullmatch(r"rcx, \[rbp \+ (0x[0-9a-f]+)\]", lea.op_str) if lea is not None and lea.mnemonic == "lea" else None
        if not m:
            continue
        ptr = f"rcx, qword ptr [rbp + {hex(int(m.group(1), 16) + 8)}]"
        for k, i in enumerate(ins):
            if i.mnemonic == "imul" and i.op_str.startswith("rcx, ") and i.op_str.endswith(", 0x130"):
                if not any(j.mnemonic == "add" and j.op_str == ptr for j in ins[k + 1:k + 3]):
                    continue
                call = next((j for j in ins[k + 1:k + 5] if j.mnemonic == "call"), None)
                if call is not None and call.op_str.startswith("0x"):
                    hits.add(int(call.op_str, 16))
    drop = _one(hits, "emoji_rows_drop: the truncate of emoji_query's own out Vec")
    b, e = img.func_of(drop)
    if b != drop or e - b > 0x100:
        raise PatchError("emoji_rows_drop: not a small function start")
    body = list(img.disasm(b, e))
    calls = {x.op_str for x in body if x.mnemonic == "call"}
    if not any(x.mnemonic == "test" and x.op_str == "rdx, rdx" for x in body[:8]):
        raise PatchError("emoji_rows_drop: does not start by testing the count in rdx")
    if not any(x.mnemonic == "add" and x.op_str == "rcx, 0x130" for x in body) or len(calls) != 1:
        raise PatchError("emoji_rows_drop: not one drop call stepping 0x130-byte rows")
    return drop


def _typing_dots(img):
    """NoTypingAnimation: Phoenix's typing indicator dots (leyline typing_dots_native.rs). Their
    render (0x9335ef0 on 2.0.101321, 0x9e84d50 on 2.0.101652, 0xaac2430 on 2.0.101989) is the one
    function with a panic Location in that file that also references "pulse" (its animation's id).
    It asks gpui's animation driver (`anim`: 0x94b5840 / 0xa02ef70 / 0xb1ba820, ~24 callers) for
    the pulse's state, anim(id, &spec, ..) -> (u32 running, f32 progress) in eax / xmm0, right
    before `test eax, eax; sete al; and al, byte ptr [props]`; the three dots pulse only while it
    answers running (1), and are drawn still otherwise. The driver's own no-animation exit drops
    the id and answers 0 without scheduling a frame; it is taken when the spec's Duration at +0
    (secs u64, nanos u32 at +8) is zero, or when the three-state value at +0x10 (a Duration, or one
    of two states without data niched into its nanos at +0x18 as 1_000_000_000 and 1_000_000_001)
    is in its first state. Checked here, since the plugin hands the dots' call a copy of its spec
    with both set (Vencord's NoTypingAnimation stops Discord's dots animating). Returns {"anim", "anim_ret", "spec"}:
    the driver, the return address of the render's call to it and the register with the spec: rdx, or r9 since
    canary 2.0.102307."""
    cache = img.__dict__.setdefault("_typing_dots", {})
    if "v" in cache:
        return cache["v"]
    funcs = _location_funcs_any(img, _DESKTOP + "leyline/src\\typing_dots_native.rs")
    render = _one(funcs & _string_funcs(img, "pulse"), "typing_dots render")
    beg, end = img.func_of(render)
    ins = list(img.disasm(beg, end))
    props = next((i.op_str.split(",")[0] for i in ins[:24] if i.mnemonic == "mov" and i.op_str.endswith(", rdx")), None)
    if props is None:
        raise PatchError("typing_dots: the render does not keep rdx (its props)")
    hits = []
    for k, i in enumerate(ins):
        if not (i.mnemonic == "and" and i.op_str == f"al, byte ptr [{props}]"):
            continue
        if k < 3 or ins[k - 1].op_str != "al" or ins[k - 1].mnemonic != "sete" or ins[k - 2].op_str != "eax, eax":
            continue
        call = next((j for j in range(k - 3, max(0, k - 8), -1) if ins[j].mnemonic == "call"), None)
        if call is None or not ins[call].op_str.startswith("0x"):
            continue
        hits.append((int(ins[call].op_str, 16), ins[call].address + ins[call].size, call))
    if len(hits) != 1:
        raise PatchError(f"typing_dots: expected 1 `anim(); test eax, eax; sete al; and al, [props]`, found {len(hits)}")
    anim, ret, call = hits[0]
    spec = _typing_dots_check_spec(ins, call)
    _typing_dots_check_anim(img, anim, spec)
    cache["v"] = {"anim": anim, "anim_ret": ret, "spec": spec}
    return cache["v"]


def _typing_dots_anim(img, spec):
    v = _typing_dots(img)
    if v["spec"] != spec:
        raise Absent(f"typing_dots: the driver takes its spec in {v['spec']}, not {spec}")
    return v["anim"]


def _typing_dots_check_spec(ins, call):
    """The spec the render hands the driver is 0x50 bytes (the plugin copies that much): right
    before the call, `lea rdx, [R + X]` (or r9) and five 16-byte stores filling [R + X, R + X + 0x50)
    (`movaps xmmword ptr [R + X + 0x10 * i], xmm`), the same on 2.0.101321 to 2.0.101989. Returns the register."""
    import re
    before = ins[max(0, call - 24):call]
    lea = next((m for i in reversed(before) if i.mnemonic == "lea"
                for m in [re.match(r"^(rdx|r9), \[(r[a-z0-9]+) \+ (0x[0-9a-f]+)\]$", i.op_str)] if m), None)
    if lea is None:
        raise PatchError("typing_dots: the spec is not `lea rdx, [r + X]` before the driver call")
    base, at = lea.group(2), int(lea.group(3), 16)
    stored = set()
    for i in before:
        m = re.match(r"^xmmword ptr \[(r[a-z0-9]+) \+ (0x[0-9a-f]+)\], xmm\d+$", i.op_str)
        if i.mnemonic in ("movaps", "movups", "movdqa", "movdqu") and m and m.group(1) == base:
            stored.add(int(m.group(2), 16) - at)
    if not {0, 0x10, 0x20, 0x30, 0x40} <= stored or 0x50 in stored:
        raise PatchError(f"typing_dots: the spec is not 0x50 bytes (stores at {sorted(hex(o) for o in stored)})")
    return lea.group(1)


def _typing_dots_check_anim(img, anim, arg):
    """The driver's start, the same on 2.0.101321 to 101989 (rbx = the spec, from `arg`):
    it leaves early when the value at +0x10 is in its first state (its word at +0x18 is 1000000000),
    and again when the Duration at +0 is zero (both of its parts, +0 and +8). The early exit drops
    the id and returns 0."""
    beg, end = img.func_of(anim)
    if beg != anim:
        raise PatchError("typing_dots: the driver call is not to a function start")
    ins = list(img.disasm(beg, min(end, beg + 0x140)))
    spec = next((i.op_str.split(",")[0] for i in ins[:16] if i.mnemonic == "mov" and i.op_str.endswith(f", {arg}")), None)
    if spec is None:
        raise PatchError(f"typing_dots: the driver does not keep {arg} (the spec)")
    ops = [(i.mnemonic, i.op_str) for i in ins]
    none_exits, zero_exits = set(), set()
    for k, (m, o) in enumerate(ops):
        if m == "sub" and o.endswith(", 0x3b9aca00") and any(
                x[0] == "mov" and x[1] in (f"r12d, dword ptr [{spec} + 0x18]", f"r15d, dword ptr [{spec} + 0x18]") for x in ops[max(0, k - 3):k]):
            tail = ops[k + 1:k + 6]
            j = next((t for t, x in enumerate(tail) if x == ("test", "eax, eax")), None)
            if j is not None and j + 1 < len(tail) and tail[j + 1][0] == "je":
                none_exits.add(int(tail[j + 1][1], 16))
        if m == "mov" and o in (f"r12d, dword ptr [{spec} + 8]", f"r15d, dword ptr [{spec} + 8]"):
            near = ops[k + 1:k + 10]
            if ("mov", f"rax, {spec}") in near and ("mov", "rsi, qword ptr [rax]") in near:
                for t, x in enumerate(ops[k + 1:k + 14]):
                    if x == ("test", f"{o[:4]}, {o[:4]}") and ops[k + 2 + t][0] == "je":
                        zero_exits.add(int(ops[k + 2 + t][1], 16))
    if len(none_exits) != 1 or none_exits != zero_exits:
        raise PatchError(f"typing_dots: the driver's no-animation exits do not match the spec layout "
                         f"(None: {[hex(e) for e in none_exits]}, zero: {[hex(e) for e in zero_exits]})")
    exit_ins = list(img.disasm(none_exits.pop(), end))[:2]
    if len(exit_ins) < 2 or exit_ins[0].mnemonic != "call" or (exit_ins[1].mnemonic, exit_ins[1].op_str) != ("xor", "eax, eax"):
        raise PatchError("typing_dots: the driver's no-animation exit is not `call drop; xor eax, eax`")


def _asset_tables(img, name):
    """The embedded asset bundles that hold `name`: [(descriptor, names)] for every sorted name
    table with an entry {ptr, len, index} for it, and the descriptor {names, count, entries, count,
    ...} that points at that table (all in .rdata)."""
    import struct
    sec = img.secs[".rdata"]
    blob = img.__dict__.get("_rdata_blob")
    if blob is None:
        blob = img._rdata_blob = bytes(memoryview(img.data)[sec.PointerToRawData:sec.PointerToRawData + sec.SizeOfRawData])
    lo, size = sec.VirtualAddress, len(blob)

    def q(rva, k=0):
        o = rva - lo + 8 * k
        return struct.unpack_from("<Q", blob, o)[0] if 0 <= o <= size - 8 else None

    def text(p, n):   # a name the table points at, or None
        r = p - img.base if p else -1
        return blob[r - lo:r - lo + n] if lo <= r and r - lo + n <= size else None

    def entry(rva):
        p, n, i = q(rva), q(rva, 1), q(rva, 2)
        if p is None or n is None or i is None or not 0 < n < 512 or i > 1 << 20:
            return None
        return text(p, n)

    out = []
    for at in img.strings(name):
        pat = struct.pack("<QQ", img.base + at, len(name))
        i = blob.find(pat)
        while i >= 0:
            if i % 8 == 0:
                start = lo + i
                while entry(start - 24) is not None:
                    start -= 24
                end = lo + i
                while entry(end) is not None:
                    end += 24
                count = (end - start) // 24
                names = [entry(r) for r in range(start, end, 24)]
                if names == sorted(names):
                    j = blob.find(struct.pack("<QQ", img.base + start, count))
                    while j >= 0:
                        if j % 8 == 0 and q(lo + j, 3) == count:
                            out.append((lo + j, start))
                        j = blob.find(struct.pack("<QQ", img.base + start, count), j + 1)
            i = blob.find(pat, i + 1)
    return out


def sym_asset_embedded_get(img):
    """Asset overrides (core/asset_overrides.cpp): the lookup of Phoenix's embedded asset bundles,
    get(out, bundle, path, path_len) -> out (0x1268e03b on 2.0.101989, 0x11f397b3 on 2.0.101652,
    0xfdeefea on 2.0.101321). Every bundle (lottie/, mana/, rive/, ...) is a sorted name table plus
    zstd-compressed data; the lookup decompresses the file into a Vec<u8> {cap, ptr, len} in out, or
    stores 0xfffffffffffffffe in out[0] when the bundle has no such path. Found from the bundle that
    holds mana/status-online.svg: the call its descriptor is passed to in rdx."""
    tables = _asset_tables(img, "mana/status-online.svg")
    if not tables:
        raise PatchError("asset_embedded_get: no bundle holds mana/status-online.svg")
    hits = set()
    for desc, _ in tables:
        for r in img.refs(desc):
            ins = img.disasm(r, r + 0x30)
            if not ins or not ins[0].op_str.startswith("rdx, "):
                continue
            for i in ins[1:8]:
                if i.mnemonic == "call":
                    if i.op_str.startswith("0x"):
                        hits.add(int(i.op_str, 16))
                    break
                if i.op_str.split(",")[0] in ("rdx", "edx"):
                    break
    good = []
    for t in hits:
        try:
            b, e = img.func_of(t)
        except PatchError:
            continue   # a leaf without unwind data (the bundle's name iterator)
        if b != t:
            continue
        ins = img.disasm(b, min(e, b + 0x800))
        head = ins[:24]
        out = next((i.op_str.split(",")[0] for i in head if i.mnemonic == "mov" and i.op_str.endswith(", rcx")), None)
        bundle = next((i.op_str.split(",")[0] for i in head if i.mnemonic == "mov" and i.op_str.endswith(", rdx")), None)
        if not out or not bundle:
            continue
        none = any(i.mnemonic == "mov" and i.op_str == f"qword ptr [{out}], 0xfffffffffffffffe" for i in ins)
        stores = {i.op_str.split(",")[0] for i in ins if i.mnemonic == "mov" and i.op_str.startswith(f"qword ptr [{out}")}
        vec = {f"qword ptr [{out}]", f"qword ptr [{out} + 8]", f"qword ptr [{out} + 0x10]"} <= stores
        names = any(i.mnemonic == "mov" and (i.op_str.endswith(f"qword ptr [{bundle} + 0x10]") or i.op_str.endswith("qword ptr [rdx + 0x10]"))
                    for i in head)   # the bundle's entries
        if none and vec and names:
            good.append(t)
    return _one(set(good), "asset_embedded_get: the bundle lookup")
# "[" {} "](" {} ")": rustc's format template for format!("[{}]({})"), one constant shared by every
# such format! in the binary (the same bytes on 2.0.101321 to 2.0.101989).
_MASKED_LINK_TEMPLATE = bytes.fromhex("015bc0025d28c0012900")


_MASKED_LINK_THUNK = [
    ("push", "rsi"), ("sub", "rsp, 0x30"), ("mov", "rax, r9"), ("mov", "rdx, r8"), ("mov", "rsi, rcx"),
    ("mov", "r9, qword ptr [rsp + 0x60]"), ("mov", "rcx, qword ptr [rsp + 0x68]"),
    ("mov", "qword ptr [rsp + 0x20], rcx"), ("mov", "rcx, rsi"), ("mov", "r8, rax"), ("call", ""),
    ("mov", "rax, rsi"), ("add", "rsp, 0x30"), ("pop", "rsi"), ("ret", "")]


# SecretRingToneEnabler: the `jae` past the secret ringtones in the call ring's pick (an instruction)
SYMBOLS.append(("ringtone_secret_roll", lambda img: _ringtone_secret_roll(img), "discord.exe"))


def _ringtone_secret_roll(img):
    """SecretRingToneEnabler: where Phoenix rolls for a secret ringtone, in the function that picks
    the incoming call ring (naming "call_ringing_beat" and "call_ringing_snow_halation";
    0x9b7cd40 on 2.0.101989). Halloween's and winter's rings are chosen before it. The roll is
    `random % 1000 == k`, as an inverse of 125 multiplied and rotated, compared; a `jae`
    goes to the plain ring, and otherwise an `and` with 1 << 32 keeps one more random bit: rax >> 32 then gives the name's length and rax == 0
    its pointer. Returns the RVA of that `jae` (0x9b7d045). The runtime makes the first byte of its
    distance 0 (always secret) and the `and` a `mov` (always the second name), so all of it, down to the
    two names and their lengths, has to be exactly this.
    2.0.102180 (0xa465cd0, 0xa465f70) has the same roll with the name in rdi and the length in rbx, and
    the plain ring too far away for a short `jae`: a near one, whose distance is under 0x100. The runtime
    tells the two apart by the bytes; one that only knows the first leaves the second alone.
    Canary 2.0.102318 (0xbf58b97) has the second's registers with a short `jae`."""
    fn = _one({b for b, _ in funcs_referencing(img, "call_ringing_beat")}
              & {b for b, _ in funcs_referencing(img, "call_ringing_snow_halation")},
              "ringtone_secret_roll: the function picking the call ring")
    b, e = img.func_of(fn)
    ins = list(img.disasm(b, e))
    ops = [(x.mnemonic, x.op_str) for x in ins]
    hits = []
    for k, x in enumerate(ins):
        if x.mnemonic != "jae" or ops[k + 1:k + 3] != [("movabs", "rcx, 0x100000000"), ("and", "rax, rcx")]:
            continue
        before = [("movabs", "rcx, 0x1cac083126e978d5"), ("imul", "rcx, rax"), ("movabs", "rdx, 0x1cac083126e978d1"),
                  ("add", "rdx, rcx"), ("ror", "rdx, 3"), ("movabs", "rcx, 0x4189374bc6a7f0"), ("cmp", "rdx, rcx")]
        near = bytes(x.bytes)[0] == 0x0f
        other = near or ops[k + 6:k + 7] == [("lea", "rbx, [rcx + rcx*8 + 0x11]")]
        length, picked = ("rbx", "rdi") if other else ("r14", "rbx")
        after = [("mov", "rcx, rax"), ("shr", "rcx, 0x20"), ("test", "rax, rax"), ("lea", f"{length}, [rcx + rcx*8 + 0x11]")]
        if k < 7 or ops[k - 7:k] != before or ops[k + 3:k + 7] != after:
            raise PatchError(f"ringtone_secret_roll: the code around {x.address:#x} is not the known roll")
        beat, snow, pick, end = ins[k + 7:k + 11]
        plain = int(x.op_str, 16)
        jump = bytes(x.bytes)
        if not (jump[0] == 0x73 or jump[:2] == b"\x0f\x83" and jump[2] and jump[3:] == b"\0\0\0") or (beat.mnemonic, snow.mnemonic) != ("lea", "lea") \
                or not beat.op_str.startswith("rax, ") or not snow.op_str.startswith(f"{picked}, ") \
                or (pick.mnemonic, pick.op_str) != ("cmove", f"{picked}, rax") or (end.mnemonic, end.op_str) != ("jmp", hex(plain)):
            raise PatchError(f"ringtone_secret_roll: {x.address:#x} does not pick between two names")
        for lea, name in ((beat, b"call_ringing_beat"), (snow, b"call_ringing_snow_halation")):
            at = img.rva_to_off(rip_target(lea))
            if bytes(img.data[at:at + len(name)]) != name:
                raise PatchError(f"ringtone_secret_roll: {lea.address:#x} is not {name.decode()}")
        targets = {i.op_str for i in ins if i.mnemonic.startswith("j")}
        if any(hex(i.address) in targets for i in ins[k - 6:k + 11]):
            raise PatchError("ringtone_secret_roll: something jumps into the roll")
        hits.append(x.address)
    return _one(hits, "ringtone_secret_roll: the roll for a secret ringtone")


def _stack_arg_slots(ins):
    """The stack argument slots (5 = the first after rcx, rdx, r8, r9) a function reads through
    rbp, from its prologue: pushes, `sub rsp, N`, `lea rbp, [rsp + K]`; then `[rbp + X]` is
    the caller's [rsp + X + K - N - 8*pushes - 8] at the call, and slots start at +0x20 there.
    None when the prologue is not of that form."""
    pushes, n, k = 0, None, None
    for x in ins[:16]:
        if x.mnemonic == "push":
            pushes += 1
        elif x.mnemonic == "sub" and x.op_str.startswith("rsp, 0x"):
            n = int(x.op_str.split(", ")[1], 16)
        elif x.mnemonic == "lea" and x.op_str.startswith("rbp, [rsp + 0x") and n is not None:
            k = int(x.op_str.split("+ ")[1].rstrip("]"), 16)
            break
    if n is None or k is None:
        return None
    slots = set()
    for x in ins:
        for m in re.finditer(r"\[rbp \+ (0x[0-9a-f]+)\]", x.op_str):
            at = int(m.group(1), 16) + k - n - 8 * pushes - 8   # offset from the caller's rsp
            if at >= 0x20:
                slots.add(5 + (at - 0x20) // 8)
    return slots


def _sound_play(img):
    """NotificationVolume: Phoenix's play of a bundled in-app sound on its audio thread
    (discord-desktop-platform/src/sounds.rs), play(rcx, rdx, r8, volume: f32 in xmm3, play: u8,
    u64, u64, u8): with `play` set it posts a Play command carrying the volume (`movaps xmm6,
    xmm3` ... `movss dword ptr [rcx + 0x48], xmm6`, tag 0x8000000000000001, on 2.0.102180 3) to the audio
    thread. It is what web's Sound.play is for Vencord's patch: the notification sound (the
    function naming "notification sound: playing"), the voice sounds (mute, unmute, push to talk:
    the one naming "voice sound: off"), the play-by-name helper and an async player all call it.
    The sounds in a call (join, leave) and soundboard sounds go to the voice engine instead, and
    the incoming call ring has its own command to the audio thread.
    Its four stack arguments are slots 5 to 8 exactly, and every call site sets xmm3 and slots 5, 6
    and 8, and slot 7 unless slot 6 is 0 (_sound_play_caller_ok), and none past them: a hook can
    forward all eight as they are. 0x9b7c214 on 2.0.101989, 0xa46503e on 2.0.102180."""
    cache = img.__dict__.setdefault("_sound_play_cache", {})
    if "v" in cache:
        return cache["v"]
    notif = {b for b, _ in funcs_referencing(img, "notification sound: playing")}
    voice = {b for b, _ in funcs_referencing(img, "voice sound: off")}
    both = set()
    for f in notif:
        both |= _callees(img, f)
    other = set()
    for f in voice:
        other |= _callees(img, f)

    def plays(f):
        try:
            b, e = img.func_of(f)
        except PatchError:
            return None
        if b != f or e - b > 0x200:
            return None
        ins = list(img.disasm(b, e))
        ops = [(x.mnemonic, x.op_str) for x in ins]
        # the volume from xmm3, stored as a float, in a Play command
        ok = ("movaps", "xmm6, xmm3") in ops \
            and any(m == "movss" and o.startswith("dword ptr [") and o.endswith("], xmm6") for m, o in ops) \
            and (("movabs", "rax, 0x8000000000000001") in ops
                 or {("movss", "dword ptr [rcx + 0x48], xmm6"), ("mov", "qword ptr [rcx], 3")} <= set(ops))
        return ins if ok else None

    hits = [f for f in sorted(both & other) if plays(f)]
    fn = _one(hits, "sound_play: the function both the notification and the voice sounds call to play")
    ins = plays(fn)
    if _stack_arg_slots(ins) != {5, 6, 7, 8}:
        raise PatchError(f"sound_play: {fn:#x} does not read exactly stack slots 5 to 8 ({_stack_arg_slots(ins)})")
    for site in _call_sites(img, fn):
        b, e = img.func_of(site)
        ins = list(img.disasm(b, e))
        targets = {int(x.op_str, 16) for x in ins if x.mnemonic.startswith("j") and x.op_str.startswith("0x")}
        if site in targets or not _sound_play_caller_ok([x for x in ins if x.address < site], targets):
            raise PatchError(f"sound_play: the call at {site:#x} does not pass a volume in xmm3 and stack slots 5 to 8")
    cache["v"] = fn
    return fn


_PTR_BYTES = {"byte": 1, "word": 2, "dword": 4, "qword": 8, "xmmword": 16, "ymmword": 32, "zmmword": 64}


def _sound_play_caller_ok(before, targets=()):
    """What a call to sound_play (NotificationVolume) must set up: the volume in xmm3 and the four
    stack arguments, [rsp + 0x20] to [rsp + 0x38] (slots 5 to 8: u8, u64, u64, u8), and nothing past
    them. before: the caller's instructions up to the call; targets: the addresses its jumps go to.
    Only the last straight run counts, after any other call (it may change xmm3 and the slots),
    jump or jump target (what comes before may be only one of the ways to the call).
    Slots 6 and 7 are a pair the player copies together (a tag and its value): on 2.0.101989 three
    of the four callers store 0 in slot 6 and leave slot 7 unset, so slot 7 may be missing only when
    slot 6 is the constant 0. A `setcc` writes a slot too (slot 5 is a sete)."""
    xmm3, no_value, wrote = False, False, set()   # wrote: the bytes written, from rsp
    for x in before:
        if x.address in targets:
            xmm3, no_value, wrote = False, False, set()
        if x.mnemonic == "call" or x.mnemonic.startswith("j"):
            xmm3, no_value, wrote = False, False, set()
            continue
        if x.op_str.startswith("xmm3, ") and x.mnemonic in ("movaps", "movss"):
            xmm3 = True
        m = re.match(r"(\w+) ptr \[rsp \+ (0x[0-9a-f]+|\d+)\](?:, (.+))?$", x.op_str)
        if not m or m.group(1) not in _PTR_BYTES or x.mnemonic in ("cmp", "test", "bt"):
            continue
        if m.group(3) is None and not x.mnemonic.startswith("set"):
            continue
        at, size = int(m.group(2), 0), _PTR_BYTES[m.group(1)]
        wrote |= set(range(at, at + size))
        if at < 0x30 and at + size > 0x28:
            no_value = (x.mnemonic, at, size, m.group(3)) == ("mov", 0x28, 8, "0")
    if not xmm3 or any(b >= 0x40 for b in wrote):
        return False
    if not {0x20, 0x38} | set(range(0x28, 0x30)) <= wrote:
        return False
    return no_value or set(range(0x30, 0x38)) <= wrote


def _last_run(img, site):
    """The caller's instructions that always run right before the call at site: after its last call,
    jump or jump target."""
    b, e = img.func_of(site)
    ins = list(img.disasm(b, e))
    targets = {int(x.op_str, 16) for x in ins if x.mnemonic.startswith("j") and x.op_str.startswith("0x")}
    return _straight_run([x for x in ins if x.address < site], targets, site)


def _straight_run(before, targets, site):
    if site in targets:
        return []
    run = []
    for x in before:
        if x.address in targets:
            run = []
        if x.mnemonic == "call" or x.mnemonic.startswith("j"):
            run = []
        else:
            run.append(x)
    return run


def _stack_float_ok(run, at, end):
    """Whether run passes a float in the stack slot at [rsp + at] and nothing from [rsp + end] on.
    The slot's last write must be a movss, or a dword 0 (0.0: a silent sound)."""
    last = None
    for x in run:
        m = re.match(r"(\w+) ptr \[rsp \+ (0x[0-9a-f]+|\d+)\], (.+)$", x.op_str)
        if not m or m.group(1) not in _PTR_BYTES or x.mnemonic in ("cmp", "test", "bt"):
            continue
        a, size = int(m.group(2), 0), _PTR_BYTES[m.group(1)]
        if a + size > end:
            return False
        if a < at + 8 and a + size > at:
            last = (x.mnemonic, a, size, m.group(3))
    return last is not None and last[1:3] == (at, 4) and (
        (last[0] == "movss" and last[3].startswith("xmm")) or last[0::3] == ("mov", "0"))


_RING_TAGS = (0x8000000000000000, 2)   # 2.0.101989 to 2.0.102170, 2.0.102180


def _ring_command(run):
    """The ring's command in [rcx], as run makes it: its tag, one of _RING_TAGS, at +0 and its
    volume, a float, at +0x18, with rcx left pointing at it for the call. Returns the tag, or None."""
    tag, sets = None, {}
    for x in run:
        dst, _, src = x.op_str.partition(", ")
        if dst in ("rcx", "ecx", "cx", "cl"):
            sets = {}
        elif dst in ("rax", "eax", "ax", "al"):
            tag = src if x.mnemonic == "movabs" else None
        m = re.match(r"(\w+) ptr \[rcx(?: \+ (0x[0-9a-f]+|\d+))?\]$", dst)
        if m and src:
            at = int(m.group(2) or "0", 0)
            sets[at] = (x.mnemonic if at or m.group(1) == "qword" else "", tag if src == "rax" else src)
    vol = sets.get(0x18, ("", ""))
    op, src = sets.get(0, ("", ""))
    tag = next((t for t in _RING_TAGS if op == "mov" and src == (hex(t) if t > 9 else str(t))), None)
    return tag if vol[0] == "movss" and vol[1].startswith("xmm") else None


def _compares_sets(img, site):
    """Whether the call at `site` is in a comparison of two whole sets, a == b: as many entries ([+0x18]) in both, and each of
    a's is looked up in b (rdx is the entry that the iterator gave in rax)."""
    import re
    b, e = img.func_of(site)
    text = "; ".join(f"{x.mnemonic} {x.op_str}" for x in img.disasm(b, e)) if e - b < 0x100 else ""
    lens = re.search(r"mov (r\w+), qword ptr \[rcx \+ 0x18\]; cmp \1, qword ptr \[rdx \+ 0x18\]; jne [^;]*; mov (r\w+), rdx; ", text)
    return bool(lens) and "test rax, rax; sete bl; je " in text and f"mov rcx, {lens[2]}; mov rdx, rax; call " in text


def _spoiler_is_open(img):
    """RevealAllSpoilers (ui/spoilers.cpp): whether a spoiler was opened, is_open(set*, key*) -> bool with
    key {u64 message id, u16 index}, 0xa007393 on 2.0.101989. It is a hash set's lookup (entries of
    0x10 bytes compared as that key), checked whole. The message text (chat-timeline-view's text.rs)
    asks it through a small function that first looks at "all spoilers are open". Another set with such a
    key could share the lookup, so it has to have the five callers it was read with, each building the
    key right before. Canary 2.0.102307 also compares two whole sets with it, for what it draws again: a "yes" for a
    message that a plugin opened is no harm there."""
    what = "spoiler_is_open"
    fn = _one(find_pattern(img, "56 57 48 83 ec 28 48 83 79 18 00 0f 84 9b 00 00 00 48 89 d6 48 89 cf 48 83 c1 20 e8 ?? ?? ?? ?? "
              "48 89 c1 48 c1 e9 39 48 8b 17 4c 8b 47 08 66 0f 6e c1 66 0f 60 c0 f2 0f 70 c0 00 66 0f 70 c0 44 4c 8b 0e 44 0f b7 56 08 "
              "45 31 db 66 0f 76 c9 4c 21 c0 f3 0f 6f 14 02 66 0f 6f da 66 0f 74 d8 66 0f d7 f3 85 f6 74 2c 0f bc ce 48 01 c1 4c 21 c1 "
              "48 c1 e1 04 48 89 d7 48 29 cf 4c 3b 4f f0 75 09 b1 01 66 44 3b 57 f8 74 25 8d 4e ff 66 21 f1 89 ce 75 d4 66 0f 74 d1 "
              "66 0f d7 ca 85 c9 75 0d 4c 01 d8 48 83 c0 10 49 83 c3 10 eb a3 31 c9 89 c8 48 83 c4 28 5f 5e c3"), f"{what}: the lookup")
    ask = _one(find_pattern(img, "48 83 ec 38 b0 01 80 b9 ?? ?? 00 00 00 75 21 48 8b 89 ?? ?? 00 00 48 83 c1 10 48 8d 44 24 28 "
               "48 89 10 66 44 89 40 08 48 89 c2 e8 ?? ?? ?? ?? 90 48 83 c4 38 c3"), f"{what}: the text's question")
    if ask not in _callers(img, fn):
        raise PatchError(f"{what}: {ask:#x} does not ask {fn:#x}")
    sites = [site for site in _call_sites(img, fn) if not _compares_sets(img, site)]
    if len(sites) != 5 or _jmp_sites(img, fn):
        raise PatchError(f"{what}: {fn:#x} has {len(sites)} callers, not the 5 that ask for spoilers")
    for site in sites:
        run = "; ".join(f"{x.mnemonic} {x.op_str}" for x in _last_run(img, site)[-6:])
        key = re.search(r"mov qword ptr \[(r\w+)\], r\w+; mov word ptr \[\1 \+ 8\], \w+", run)
        if not key or (key[1] != "rdx" and f"mov rdx, {key[1]}" not in run[key.end():]):
            raise PatchError(f"{what}: the call at {site:#x} builds another key")
    if not any("discord-desktop-chat-timeline-view/src\\text.rs" in r for f in _callers(img, ask) for r in func_refs(img, f)):
        raise PatchError(f"{what}: the message text does not ask {ask:#x}")
    return fn


def _channel_list_click(img):
    """VoiceChatDoubleClick (ui/channel_click.cpp): what Phoenix runs for a click on a channel in a
    server's channel list, click(window, app, row, event), 0x3c14e66 on 2.0.101989. The row's builder
    (the function naming its "ch-chat-ix" and "ch-inv-ix" buttons; on canary 2.0.102318, which has no such names,
    its "ch-chat-focus" button and "sidebar-channel" row) gives its captures, 0x30 bytes
    with the channel's id at +0x20, to a helper that boxes them with a vtable {drop, 0x30, 8, call_once,
    call, call}; `call` only reorders its arguments and jumps to the click. The click has to open
    channels (its closures reach nav_core.rs), and the ClickEvent's layout (+0x2e == 2: not the
    mouse, else the count at +0x08) is checked at the upload button's listener, which reads both."""
    import struct
    what = "channel_list_click"
    builders = {b for b, _ in funcs_referencing(img, "ch-chat-ix")} & {b for b, _ in funcs_referencing(img, "ch-inv-ix")}
    if not builders and not any(img.refs(at) for key in ("ch-chat-ix", "ch-inv-ix") for at in img.strings(key)):
        builders = {b for b in _sidebar_rows(img) if _stack_args(img, b) == 4}      # 2.0.102307 names its buttons otherwise
    builder = _one(builders, f"{what}: the channel row's builder")
    rd = img.secs[".rdata"]
    lo, hi = rd.VirtualAddress, rd.VirtualAddress + rd.Misc_VirtualSize

    def closures(func):
        """(size, call, the slot after it) of each closure vtable func has the address of."""
        for x in img.disasm(*img.func_of(func)):
            t = rip_target(x) if x.mnemonic == "lea" else None
            if t is None or not lo <= t < hi - 48:
                continue
            at = img.rva_to_off(t)
            _, size, align, once, call, after = struct.unpack("<6Q", bytes(img.data[at:at + 48]))
            if align in (1, 2, 4, 8, 16) and size < 0x1000 and all(img.text_rva <= v - img.base < lo for v in (once, call)):
                yield size, call - img.base, after - img.base

    reorder = [("mov", "rax, rdx"), ("mov", "r10, rcx"), ("mov", "rcx, r8"), ("mov", "rdx, r9"), ("mov", "r8, r10"), ("mov", "r9, rax")]
    hits = set()
    for site in {s for f in _callees(img, builder) for s in _call_sites(img, f) if builder <= s < img.func_of(builder)[1]}:
        run = [(x.mnemonic, x.op_str) for x in _last_run(img, site)]
        if ("mov", "qword ptr [r8 + 0x20], rdi") not in run:
            continue
        callee = next(int(x.op_str, 16) for x in img.disasm(site, site + 5))
        for size, call, after in closures(callee):
            ins = list(img.disasm(call, call + 0x20))[:7]
            if size == 0x30 and call == after and [(x.mnemonic, x.op_str) for x in ins[:6]] == reorder and ins[6].mnemonic == "jmp":
                hits.add(int(ins[6].op_str, 16))
    fn = _one(hits, f"{what}: the row's click")
    if img.func_of(fn)[0] != fn:
        raise PatchError(f"{what}: {fn:#x} is not a function")

    def opens(func, depth):
        try:
            b, e = img.func_of(func)
        except PatchError:
            return False
        if any("nav_core.rs" in r for r in func_refs(img, func)):
            return True
        if not depth or e - b > 0x280:   # 0x1fb on 2.0.101989, 0x20c on 2.0.102180
            return False
        return any(opens(f, depth - 1) for f in sorted(_callees(img, func)) + [c for _, c, _ in closures(func)])

    if not opens(fn, 6):
        raise PatchError(f"{what}: {fn:#x} does not open channels")
    if not find_pattern(img, "48 89 d0 48 8b 49 08 ba 01 00 00 00 80 79 2e 02 74 04 48 8b 51 08 48 89 c1 e9", leaf=True):
        raise PatchError(f"{what}: the click event is not laid out as known")
    return fn


# The rule for a picked sticker, rule(u8 source, text, len, bool has_uploads, bool has_stickers): the
# whole function, its three call targets left out.
_STICKER_RULE = (rb"\x56\x57\x48\x83\xec\x38\x44\x0a\x4c\x24\x70\x40\xb6\x01\x75\x42\x84\xc9\x74\x28\x0f\xb6\xc1"
                 rb"\x83\xf8\x01\x75\x34\x48\x8d\x7c\x24\x20\x48\x89\xf9\xe8....\x48\x83\x7f\x10\x02\x40\x0f\x93\xc6"
                 rb"\x48\x89\xf9\xe8....\xeb\x16\x48\x89\xd1\x4c\x89\xc2\xe8....\x48\x85\xd2\x40\x0f\x95\xc6\xeb\x02"
                 rb"\x31\xf6\x89\xf0\x48\x83\xc4\x38\x5f\x5e\xc3")


def _composer_sticker_draft(img):
    """StickerPaste (ui/composer_sticker.cpp): Phoenix's check whether a picked sticker goes in the
    message box or is sent at once (web's "STICKER_PICKER: ..." helper Vencord patches),
        bool check(core, u64 channel, u8 source, const char* text, size_t len)
    0x79b2ccc on 2.0.101989. It looks up the channel's uploads and stickers and asks the rule
    (_STICKER_RULE, 0xe87ed96): the box when there are any; else for source 0 when there is text,
    for 1 when there are two words, for others never. The rule has a second caller with its
    arguments in other places (forum posts), so the check is the one taking source in r8.
    Its only caller (0x6074e6f) takes source in edx. The runtime changes source 0 only, so the
    picker has to pass 0 (checked at one of its two sites, the function naming
    expression_picker_refresh/search.rs) and the
    message box's autocomplete 1 on this build too."""
    import re
    what = "composer_sticker_draft"
    rule = _one([img.text_rva + m.start() for m in re.finditer(_STICKER_RULE, _text_bytes(img), re.S)], f"{what}: the rule")
    if img.func_of(rule) != (rule, rule + 0x5b):
        raise PatchError(f"{what}: {rule:#x} is not a function of its own")

    def takes(site, src, dst):
        """The function around the call at site keeps src in ebx and gives it to the call as dst."""
        ins = list(img.disasm(*img.func_of(site)))
        writes = [x for x in ins if x.address < site and re.match(r"(rbx|ebx|bx|bl|bh),", x.op_str + ",")
                  and x.mnemonic not in ("push", "cmp", "test")]
        return [(x.mnemonic, x.op_str) for x in writes] == [("mov", f"ebx, {src}")] \
            and ("mov", f"{dst}, ebx") in [(x.mnemonic, x.op_str) for x in _last_run(img, site)]

    site = _one([s for s in _call_sites(img, rule) if takes(s, "r8d", "ecx")], f"{what}: the check taking source in r8")
    fn = img.func_of(site)[0]
    ask = _one(_call_sites(img, fn), f"{what}: the check's caller")
    if not takes(ask, "edx", "r8d"):
        raise PatchError(f"{what}: the caller at {ask:#x} does not pass its own source on")

    def passed(ref):
        got = []
        for s in _call_sites(img, img.func_of(ask)[0]):
            if not any(ref in r for r in func_refs(img, img.func_of(s)[0])):
                continue
            edx = [(x.mnemonic, x.op_str) for x in _last_run(img, s) if re.match(r"(rdx|edx|dx|dl),", x.op_str)]
            got.append(edx[-1] if edx else None)
        return got

    if passed("expression_picker_refresh\\search.rs") != [("xor", "edx, edx")]:
        raise PatchError(f"{what}: the sticker picker does not pass 0")
    if passed("S:autocomplete") != [("mov", "dl, 1")]:
        raise PatchError(f"{what}: the autocomplete does not pass 1")
    return fn


def _staged_files(img):
    """(list, drop), for the files of the message that is about to be sent (ui/composer.cpp).

    pane_send, which calls submit_classify, asks a small function of ops-forums/src/forum_post_media.rs whether a
    post in a media channel lacks its picture. That one starts with list(&vec, client, channel) (0xc29e1f0 on
    2.0.102170): a copy of the files waiting in the message box, its length at +0x10 (the vec is
    {capacity, pointer, length}). Its client is the one submit_classify gets.
    drop(&vec) (0x2c8ccb0) is what the callers that only count them do next: `cmp [vec + 0x10], 0; setne; mov rcx, vec;
    call drop`. Most callers of list call it."""
    import re
    what = "staged_files"

    def size(f):
        try:
            b, e = img.func_of(f)
        except PatchError:
            return None      # a leaf
        return e - b if b == f else None

    senders = {img.func_of(s)[0] for s in _call_sites(img, pattern_copies(img, "submit_classify")[0])}
    asks = {c for f in senders for c in _calls_in(img, *img.func_of(f)) if (size(c) or 0x1000) < 0x120
            and any("forum_post_media.rs" in r for r in func_refs(img, c))}
    ask = _one(asks, f"{what}: the media post check")
    ins = list(img.disasm(*img.func_of(ask)))
    k = next((i for i, x in enumerate(ins) if x.mnemonic == "call" and x.op_str.startswith("0x")), None)
    if k is None:
        raise PatchError(f"{what}: the media post check calls nothing")
    ops = [(x.mnemonic, x.op_str) for x in ins[:k]]
    kept = next((o.split(", ")[0] for m, o in ops if m == "mov" and o.endswith(", rcx")), None)
    if ("mov", "r8, rdx") not in ops or ("mov", f"rdx, {kept}") not in ops:
        raise PatchError(f"{what}: the media post check does not pass its client and channel on")
    lists = int(ins[k].op_str, 16)
    sites, drops = _call_sites(img, lists), set()
    for s in sites:
        after = [x for x in img.disasm(*img.func_of(s)) if x.address > s][:4]
        m = len(after) == 4 and re.fullmatch(r"qword ptr \[(r\w+) \+ 0x10\], 0", after[0].op_str)
        if m and [x.mnemonic for x in after] == ["cmp", "setne", "mov", "call"] and after[2].op_str == f"rcx, {m[1]}":
            drops.add(int(after[3].op_str, 16))
    drop = _one(drops, f"{what}: what lets go of the list")
    users = {img.func_of(s)[0] for s in sites}
    if 2 * sum(drop in _calls_in(img, *img.func_of(f)) for f in users) <= len(users):
        raise PatchError(f"{what}: most users of the list let go of it some other way")
    return lists, drop


def _sound_send(img):
    """NotificationVolume: Phoenix's send of a command to its sound thread, send(cmd*) (0x9b7cc9d on
    2.0.101989). sound_play posts its Play through it, and so does the incoming call ring (the
    function naming "call_ringing_snow_halation"), which makes its own command: tag
    0x8000000000000000, its volume a float at +0x18. The runtime scales that one volume, by its
    tag, so the ring must be the only caller that sends it.
    On 2.0.102180 (0xa465c26) the tags are small numbers, the ring's is 2 (field sound_ring_tag). 0 and 1
    are a value of the one command that has no tag of its own, whose sender takes it from its caller; that
    the tags start at 2 says the code that takes a command apart (_tags_from_2)."""
    return _sound_sender(img)[0]


def _tags_from_2(img, f):
    """Whether f tells what is in [rcx] apart by its first number, with 0 and 1 for one and the same."""
    try:
        ops = [(x.mnemonic, x.op_str) for x in list(img.disasm(*img.func_of(f)))[:16]]
    except PatchError:
        return False
    return any(ops[k] == ("mov", "rcx, qword ptr [rcx]") and ops[k + 1] == ("sub", "rcx, 2") and ops[k + 2][0] == "mov"
               and re.fullmatch(r"eax, (0x[0-9a-f]+|\d)", ops[k + 2][1]) and ops[k + 3] == ("cmovae", "rax, rcx") for k in range(len(ops) - 3))


def _sound_sender(img):
    """(sound_send, the ring's tag)"""
    ring = _one({b for b, _ in funcs_referencing(img, "call_ringing_snow_halation")}, "sound_send: the call ring")
    fn = _one({f for f in _callees(img, _sound_play(img)) & _callees(img, ring)
               if any(_ring_command(_last_run(img, s)) for s in _call_sites(img, f) if img.func_of(s)[0] == ring)},
              "sound_send: the function the player and the call ring both send with")
    tags = {_ring_command(_last_run(img, s)) for s in _call_sites(img, fn) if img.func_of(s)[0] == ring}
    if len(tags) != 1 or None in tags:
        raise PatchError("sound_send: the ring sends something else too")
    tag = tags.pop()
    if tag == 2 and not any(_tags_from_2(img, f) for f in sorted(_callees(img, fn))):
        raise PatchError("sound_send: nothing shows that the commands' tags start at 2")
    others = [s for s in _call_sites(img, fn) if img.func_of(s)[0] != ring]
    for s in others:
        b, e = img.func_of(s)
        if any((x.mnemonic == "movabs" and x.op_str.endswith(", 0x8000000000000000")) if tag != 2 else
               (x.mnemonic == "mov" and re.fullmatch(r"qword ptr \[[^\]]+\], 2", x.op_str)) for x in img.disasm(b, e)):
            raise PatchError(f"sound_send: the caller at {s:#x} may send the ring's command too")
    head = list(img.disasm(*img.func_of(fn)))[:12]
    if not any(x.mnemonic == "mov" and re.fullmatch(r"qword ptr \[rbp \+ 0x[0-9a-f]+\], rcx", x.op_str) for x in head):
        raise PatchError(f"sound_send: {fn:#x} does not take the command in rcx")
    return fn, tag


def _sound_ring_tag(img):
    """The field sound_ring_tag, only on a build whose ring has another tag than 2.0.101989: a map
    without it means 0x8000000000000000."""
    try:
        tag = _sound_sender(img)[1]
    except PatchError as e:
        raise FieldDefault(str(e))   # no sound_send, nothing to compare a tag with
    if tag == _RING_TAGS[0]:
        raise FieldDefault("sound_ring_tag: as before")
    return tag


DERIVED_FIELDS["sound_ring_tag"] = _sound_ring_tag


def _voice_sounds(img):
    """NotificationVolume: the voice engine's bundled sounds, {"play": one-shot, "loop": looped}
    (0x9b7d674 and 0x9b7bafc on 2.0.101989), both called only by the call sounds actor (the
    function naming "call sounds: the engine ended the ring"): joining, leaving and the like in a call. The one-shot takes
    twelve arguments, its volume a float in slot 9 (canary 2.0.102219: thirteen and slot 10, as a list
    before it comes as pointer and length); the loop six, its volume a float in slot 5.
    Every call site must pass that float and nothing past the last slot. The fetched sounds
    (soundboard, entrance sounds) use another function, which is left alone."""
    cache = img.__dict__.setdefault("_voice_sounds_cache", {})
    if cache:
        return cache
    actor = _one({b for b, _ in funcs_referencing(img, "call sounds: the engine ended the ring")}, "voice_sounds: the call sounds actor")
    out = {}
    for kind, shapes in (("play", ((12, 9), (13, 10))), ("loop", ((6, 5),))):
        hits = []
        for last, slot, f in [(*shape, f) for shape in shapes for f in _callees(img, actor)]:
            at, end = 0x20 + 8 * (slot - 5), 0x20 + 8 * (last - 4)
            try:
                b, e = img.func_of(f)
            except PatchError:
                continue
            if b != f or e - b > 0x400 or _callers(img, f) != {actor}:
                continue
            ins = list(img.disasm(b, e))
            if _stack_arg_slots(ins) == set(range(5, last + 1)) and _reads_float_slot(ins, slot) \
                    and all(_stack_float_ok(_last_run(img, s), at, end) for s in _call_sites(img, f)):
                hits.append(f)
        out[kind] = _one(hits, f"voice_sounds: the call sounds actor's {kind}")
    cache.update(out)
    return cache


def _lottie_size_ok(run):
    """Whether run passes a float in stack slot 5 and nothing after it: a size that is known when Phoenix is built is
    written as its bytes (0x43440000 is 196.0)."""
    if _stack_float_ok(run, 0x20, 0x28):
        return True
    writes = [x for x in run if x.mnemonic != "cmp" and re.match(r"\w+ ptr \[rsp \+ 0x[2-9a-f]\w+\], ", x.op_str)]
    m = re.match(r"dword ptr \[rsp \+ 0x20\], (0x[0-9a-f]+)$", writes[0].op_str) if len(writes) == 1 and writes[0].mnemonic == "mov" else None
    return bool(m) and 1.0 <= struct.unpack("<f", struct.pack("<I", int(m.group(1), 16)))[0] <= 4096.0


def _lottie_new(img, path, what):
    """The function that starts the animation at `path` for the one function that uses that path:
    new(out, id, path, path_len, size: f32 in stack slot 5) -> out, which copies the path into a string of its own and
    fills the animation element. A theme's own animation is put in by passing another path (ui/theme_boost.cpp).

    There is more than one copy of it, one for each kind of id: the boost message's character uses 0xe0af1e2 and the
    boost row 0x7d42e90 on 2.0.102170. Found by what it does: a small function whose only stack argument is that float
    and whose first call gets the path as it came (rdx from r8, r8 from r9)."""
    user = _one({b for b, _ in funcs_referencing(img, path)}, f"{what}: the function using {path}")
    hits = []
    for f in _callees(img, user):
        try:
            b, e = img.func_of(f)
        except PatchError:
            continue
        if b != f or e - b > 0x200:
            continue
        ins = list(img.disasm(b, e))
        if _stack_arg_slots(ins) != {5} or not _reads_float_slot(ins, 5):
            continue
        first = next((k for k, x in enumerate(ins) if x.mnemonic == "call"), 0)
        moves = [x.op_str for x in ins[:first] if x.mnemonic == "mov"]
        if "rdx, r8" not in moves or "r8, r9" not in moves or moves.index("rdx, r8") > moves.index("r8, r9"):
            continue
        sites = [s for s in _call_sites(img, f) if img.func_of(s)[0] == user]
        if sites and all(_lottie_size_ok(_last_run(img, s)) for s in sites):
            hits.append(f)
    return _one(hits, f"{what}: what starts {path}")


def sym_boost_peek_lottie(img):
    """Themes: the start of the character that looks out of a boost message (ui/theme_boost.cpp)."""
    return _lottie_new(img, "lottie/boost_easter_egg/top_left.json", "boost_peek_lottie")


def sym_boost_row_lottie(img):
    """Themes: the start of the moving highlight behind the channel list's boost row (ui/theme_boost.cpp)."""
    return _lottie_new(img, "lottie/server_boost_highlight.json", "boost_row_lottie")


def _quad_reads(ins):
    """The offsets that a function of (window, &quad) reads from its second argument near its start: rdx, or the register
    that keeps it."""
    import re
    kept = {"rdx"} | {x.op_str[:-5] for x in ins if x.mnemonic == "mov" and re.fullmatch(r"r\w+, rdx", x.op_str)}
    return {int(m[2], 16) for x in ins if (m := re.search(r", \w+ ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$", x.op_str)) and m[1] in kept}


def _reads_past_its_frame(ins):
    """Whether a function without a frame register (pushes, `sub rsp, N`) uses arguments on its caller's stack. True as well
    when it begins in another way: then nobody knows."""
    import re
    pushes = next((k for k, x in enumerate(ins) if x.mnemonic != "push"), 0)
    frame = re.fullmatch(r"rsp, (0x[0-9a-f]+)", ins[pushes].op_str) if ins and ins[pushes].mnemonic == "sub" else None
    if not frame or any(x.mnemonic in ("lea", "mov") and re.match(r"rbp, (?:rsp$|\[rsp)", x.op_str) for x in ins[:16]):
        return True
    args = int(frame[1], 16) + 8 * pushes + 8 + 0x20
    return any(int(m[1], 16) >= args for x in ins for m in re.finditer(r"\[rsp \+ (0x[0-9a-f]+)", x.op_str))


def _hands_over_a_quad(img, site):
    """Whether the caller at site builds the quad itself on its stack: lea rdx, [it], and it wrote to the background's
    kind (+0), the bounds (+0x4c), the corners (+0x5c) and the borders (+0x6c) before."""
    import re
    b, _ = img.func_of(site)
    ins = [x for x in img.disasm(b, site) if x.address >= site - 0x260]
    place = r"\[(r\w+)(?: ([+-]) (0x[0-9a-f]+|\d+))?\]"

    def at(m):
        return int(m[3] or "0", 0) * (-1 if m[2] == "-" else 1)
    last = next((x for x in reversed(ins[-14:]) if x.op_str.startswith("rdx, ")), None)
    given = re.fullmatch("rdx, " + place, last.op_str) if last is not None and last.mnemonic == "lea" else None
    if not given or given[1] not in ("rsp", "rbp"):
        return False
    wrote = {at(m) - at(given) for x in ins if (m := re.match(r"\w+ ptr " + place + ", ", x.op_str)) and m[1] == given[1]}
    return {0, 0x4c, 0x5c, 0x6c} <= wrote


def sym_paint_quad(img):
    """gpui's Window::paint_quad(window, &quad): paints one rectangle, with every background of Discord among them. For
    pictures behind a page (ui/theme_pages.cpp). The quad begins with the kind of border; at +4 it has the background (kind,
    then the colour at +8 or the gradient), at +0x4c the bounds (x, y, width, height), at +0x5c the corners, at +0x6c the
    borders' widths and at +0x7c their colour.

    Two signs that don't depend on each other. What it does: it calls one of the few-times-used helpers that the painters
    of pictures call too ("the atlas built no tile": paint_image), and begins with reading the bounds and the four borders
    from its second argument. And what it is given:
    at least five callers build exactly such a quad on their stack (15 on 2.0.102170, 16 on canary 2.0.102344)."""
    pictures = {b for b, _ in funcs_referencing(img, "the atlas built no tile")}
    near = set()
    for helper in set().union(*(_callees(img, f) for f in pictures)):
        sites = _call_sites(img, helper)
        if 8 <= len(sites) <= 60:
            near |= {f[0] for s in sites if (f := _func_or_none(img, s))}
    hits = []
    for f in sorted(near - pictures):
        b, e = img.func_of(f)
        ins = list(img.disasm(b, e)) if e - b >= 0x800 else []
        if not {0x4c, 0x54, 0x6c, 0x70, 0x74, 0x78} <= _quad_reads([x for x in ins if x.address < b + 0x200]) or _reads_past_its_frame(ins):
            continue
        if sum(_hands_over_a_quad(img, s) for s in _call_sites(img, f) if _func_or_none(img, s)) >= 5:
            hits.append(f)
    return _one(hits, "paint_quad")


SYMBOLS.append(("paint_quad", sym_paint_quad, "discord.exe"))


def _tile_paint(img):
    """Discord's painter of one sprite of a tile (mana-gpui, blob_mask/sprite.rs): (its address, how many arguments it has).
    The server list's tiles are made of them, and so is the Home button's icon, which a theme can replace
    (ui/theme_home.cpp).

      8 arguments  (sprite, state, -, bounds, -, -, window, app), up to 2.0.102170
      5 arguments  (sprite, state, bounds, window, app), canary 2.0.102335 on

    Two signs that don't depend on each other have to give the same function. By name: of those that name sprite.rs, the one
    that reads a size (+8, +0xc) from one argument and the scale of another, the window. And by what is drawn: where the
    sprite's mask begins at +0x280, its callers give the mask to the function that makes the pixels of an icon. That one takes
    the kind at +0x50 apart (4: an icon), and it or a function that it calls reads the icon's SVG at +0x18 and +0x20 and its
    scale at +0x28. The runtime reads the same places."""
    import re
    cache = img.__dict__.setdefault("_tile_paint", {})
    if "v" in cache:
        return cache["v"]
    src = _DESKTOP + "mana-gpui/src\\components\\blob_mask\\"
    named, raster = (_location_funcs_any(img, src + f) for f in ("sprite.rs", "raster.rs"))

    def body(f):
        b, e = img.func_of(f)
        return list(img.disasm(b, e))

    def reads_icon(ins):
        svg = {m[1] for x in ins if x.mnemonic == "mov" and (m := re.fullmatch(r"r8, qword ptr \[(r\w+) \+ 0x18\]", x.op_str))}
        svg &= {m[1] for x in ins if x.mnemonic == "mov" and (m := re.fullmatch(r"r9, qword ptr \[(r\w+) \+ 0x20\]", x.op_str))}
        return bool(svg) and any(x.mnemonic == "add" and x.op_str == "r8, 0x10" for x in ins) \
            and any(x.mnemonic == "cvtsi2ss" and re.search(r"dword ptr \[r\w+ \+ 0x28\]$", x.op_str) for x in ins)

    def icon_kind(ins):
        """`movzx eax, byte [rdx + 0x50]; sub al, 3`, and then a case for 1."""
        return any((a.mnemonic, a.op_str, b.mnemonic, b.op_str) == ("movzx", "eax, byte ptr [rdx + 0x50]", "sub", "al, 3")
                   for a, b in zip(ins, ins[1:])) and any(x.mnemonic == "cmp" and x.op_str == "eax, 1" for x in ins[:60])

    icons = {f for f in raster if reads_icon(body(f))}
    makers = set()
    for f in icons | {g[0] for i in icons for c in _call_sites(img, i) if (g := _func_or_none(img, c))}:
        if icon_kind(body(f)):
            makers.add(f)
    maker = _one(makers, "tile_paint: what makes the pixels of a tile's icon")
    drawn = set()
    for f in {g[0] for c in _call_sites(img, maker) if (g := _func_or_none(img, c))}:
        ins = body(f)
        masks = {m[1] for x in ins if x.mnemonic == "lea" and (m := re.fullmatch(r"rdx, \[(r\w+) \+ 0x280\]", x.op_str))}
        kept = {"rcx"} | {x.op_str[:-5] for x in ins[:40] if x.mnemonic == "mov" and re.fullmatch(r"r\w+, rcx", x.op_str)}
        if any(x.mnemonic == "cmp" and x.op_str == f"byte ptr [{r} + 0x2d0], 3" for r in masks & kept for x in ins):
            drawn.add(f)

    forms = {}
    for f in named:
        ins = body(f)
        regs: dict[str, int] = dict(zip(("rcx", "rdx", "r8", "r9"), (1, 2, 3, 4)))
        for k, x in enumerate(ins[:60]):
            dst, _, was = x.op_str.partition(", ")
            if x.mnemonic == "call":
                break
            if x.mnemonic != "mov" or dst in ("rcx", "rdx", "r8", "r9") or dst not in _REG64:
                continue
            if was in regs:
                regs[dst] = regs[was]
            elif re.fullmatch(r"qword ptr \[rbp \+ 0x[0-9a-f]+\]", was):
                slot = _stack_arg_slots([*ins[:16], x] if k >= 16 else ins[:k + 1])
                if slot:
                    regs[dst] = max(slot)
        size = set.intersection(*({regs.get(m[1]) for x in ins if x.mnemonic == "movss"
                                   and (m := re.fullmatch(rf"xmm\d+, dword ptr \[(r\w+) \+ {at}\]", x.op_str))} for at in ("8", "0xc")))
        scale = {regs.get(m[1]) for x in ins if x.mnemonic == "movss"
                 and (m := re.fullmatch(r"xmm\d+, dword ptr \[(r\w+) \+ 0x[4-7][0-9a-f]{3}\]", x.op_str))}
        for n, bounds, window in ((8, 4, 7), (5, 3, 4)):
            if bounds in size and window in scale and _stack_args(img, f) == n:
                forms[f] = n
    f = _one(forms, "tile_paint: what names sprite.rs and draws")
    if drawn != {f}:
        raise PatchError(f"tile_paint: {f:#x} by its name, but by what it draws {sorted(map(hex, drawn))}")
    cache["v"] = f, forms[f]
    return cache["v"]


def _tile_paint_with(args):
    def find(img):
        f, n = _tile_paint(img)
        if n != args:
            raise Absent(f"{'tile_paint' if args == 8 else 'tile_paint_5'}: this build's has {n} arguments, not {args}")
        return f
    return find


SYMBOLS.append(("tile_paint", _tile_paint_with(8), "discord.exe"))
SYMBOLS.append(("tile_paint_5", _tile_paint_with(5), "discord.exe"))


def _func_or_none(img, rva):
    try:
        return img.func_of(rva)
    except PatchError:
        return None


_REG64 = {**{r: r for r in ("rax", "rbx", "rcx", "rdx", "rsi", "rdi", "r8", "r9", "r10", "r11", "r12", "r13", "r14", "r15")},
          **{"e" + r: "r" + r for r in ("ax", "bx", "cx", "dx", "si", "di")}, **{f"r{n}d": f"r{n}" for n in range(8, 16)}}


def _voice_sound_bytes(img):
    """The field voice_sound_bytes: how voice_sound_play gets a sound's bytes, for a theme's own sounds (ui/theme_sounds.cpp).
    1: one argument, a Cow<[u8]>* (2.0.101989 to 2.0.102170), 2: a pointer and a length (canary 2.0.102335).

    Read from what the function does, not from its number of arguments: up to the call that passes the volume on, it runs in
    one line, and that call gets (out, self, .., name, name len, bytes, bytes len, volume). So the two are either
    arguments 8 and 9 themselves, or what a call made of argument 8; that one is then a Cow: at the end its first word is
    compared with -1 (borrowed: nothing to free). Besides that, what the runtime counts on: the name goes on as it came and may be
    null (a caller passes null for a sound that isn't Discord's own), and the loop has an Option<Cow>* as its last argument (-2:
    none, else pointer and length behind the first word)."""
    try:
        sounds = _voice_sounds(img)
    except PatchError as e:
        raise FieldDefault(str(e))   # (Linux: neither function is found)
    play, loop = ((f, list(img.disasm(*img.func_of(f)))) for f in (sounds["play"], sounds["loop"]))

    def no(why):
        return PatchError(f"voice_sound_bytes: {why}")

    def slot(ins, head, x):
        return next(iter(_stack_arg_slots(ins[:head] + [x]) or ()), None)

    f, ins = play
    head = next(k for k, x in enumerate(ins) if x.mnemonic == "lea" and x.op_str.startswith("rbp, [rsp + ")) + 1
    regs: dict = {"rcx": "out", "rdx": "self", "r9": "name"}
    passed, got = {}, None
    for x in ins[head:]:
        if x.mnemonic.startswith("j") or x.mnemonic == "ret":
            break
        if x.mnemonic == "call":
            if 0x38 in passed:
                got = (regs.get("rdx"), regs.get("r9"), *(passed.get(a) for a in (0x20, 0x28, 0x30, 0x38)))
                break
            made = regs.get("rcx")
            regs = {r: v for r, v in regs.items() if r in ("rbx", "rsi", "rdi", "r12", "r13", "r14", "r15")}
            regs["rax"], regs["rdx"], passed = ("made", 0, made), ("made", 1, made), {}
            continue
        dst, _, src = x.op_str.partition(", ")
        out = re.fullmatch(r"(?:qword|dword) ptr \[rsp \+ (0x[0-9a-f]+)\]", dst)
        if out:
            passed[int(out.group(1), 16)] = regs.get(src) if x.mnemonic in ("mov", "movss") else None
        elif x.mnemonic in ("mov", "movss") and re.fullmatch(r"[qd]word ptr \[rbp \+ 0x[0-9a-f]+\]", src):
            regs[_REG64.get(dst, dst)] = slot(ins, head, x)
        elif x.mnemonic == "mov" and dst in regs.keys() | _REG64.keys():
            regs[_REG64.get(dst, dst)] = regs.get(src)
        elif x.mnemonic not in ("cmp", "test"):
            regs.pop(_REG64.get(dst, dst), None)
    if got is None:
        raise no("no call that passes the volume on")
    if got[:3] != ("self", "name", 5):
        raise no(f"the name isn't passed on as it came: {got}")
    if got[3:] == (8, 9, 10):
        form = 2
    elif got[3:] == (("made", 0, 8), ("made", 1, 8), 9):
        form = 1
        if not any(a.mnemonic == "mov" and slot(ins, head, a) == 8 and b.mnemonic == "cmp"
                   and b.op_str == f"qword ptr [{a.op_str.partition(', ')[0]}], -1" for a, b in zip(ins[head:], ins[head + 1:])):
            raise no("argument 8 isn't a Cow")
    else:
        raise no(f"the bytes come in another way: {got}")
    if not any(re.match(r"cmov\w+$", x.mnemonic) and x.op_str.startswith("r9, ") for s in _call_sites(img, f) for x in _last_run(img, s)):
        raise no("no caller passes a name that may be null")

    _, ins = loop
    head = next(k for k, x in enumerate(ins) if x.mnemonic == "lea" and x.op_str.startswith("rbp, [rsp + ")) + 1
    for k in range(head, len(ins) - 2):
        a, b, c = ins[k:k + 3]
        r = a.op_str.partition(", ")[0]
        if a.mnemonic == "mov" and slot(ins, head, a) == 6 and (b.mnemonic, b.op_str) == ("mov", f"rax, qword ptr [{r}]") \
                and (c.mnemonic, c.op_str) == ("cmp", "rax, -2") \
                and any(x.mnemonic == "movups" and x.op_str.endswith(f", xmmword ptr [{r} + 8]") for x in ins[k + 3:]):
            return form
    raise no("the loop's last argument isn't an Option<Cow>")


DERIVED_FIELDS["voice_sound_bytes"] = _voice_sound_bytes


def _reads_float_slot(ins, slot):
    """Whether every read of the stack argument `slot` is a movss load."""
    start = next((k for k, x in enumerate(ins[:16]) if x.mnemonic == "lea" and x.op_str.startswith("rbp, [rsp + ")), None)
    if start is None:
        return False
    reads = [x for x in ins[start + 1:] if slot in (_stack_arg_slots(ins[:start + 1] + [x]) or ())]
    return bool(reads) and all(x.mnemonic == "movss" and x.op_str.startswith("xmm") for x in reads)


def _masked_link_paste(img):
    """NoMaskedUrlPaste: the rich text editor's paste-a-link hook. The editors (the composer, edit
    and the other rich text fields) install it as a trait object; its method masked(out, selection,
    pasted) -> Option<String> (0xaed23c0 on 2.0.101321, 0xe2e4320 on 2.0.101652, 0x115e20a0 on
    2.0.101989, behind a one-call vtable thunk) parses the pasted text as a link (`call parse`,
    `cmp [..], -1`: None when it is not one) and answers None, so the paste goes in as it is; when
    the selected text is a link too it answers the pasted link; otherwise format!("[{}]({})",
    selection, link), the masked link. It is the one function that uses the template above and has
    that shape: rsi = out from rcx, two calls to the same parser each checked for None, None
    written as `mov qword ptr [rsi], -1`, and `mov rax, rsi` before its ret. Its only direct
    caller is the thunk, which is called through the vtable (no direct callers). Returns its RVA."""
    cache = img.__dict__.setdefault("_masked_link_paste", {})
    if "v" in cache:
        return cache["v"]
    users = set()
    for name in (".rdata",):
        s = img.secs[name]
        raw = bytes(img.data[s.PointerToRawData:s.PointerToRawData + s.SizeOfRawData])
        at = raw.find(_MASKED_LINK_TEMPLATE)
        while at >= 0:
            for site in img.refs(s.VirtualAddress + at):
                try:
                    users.add(img.func_of(site)[0])
                except PatchError:
                    pass
            at = raw.find(_MASKED_LINK_TEMPLATE, at + 1)

    def shaped(f):
        beg, end = img.func_of(f)
        ins = list(img.disasm(beg, end))
        ops = [(i.mnemonic, i.op_str) for i in ins]
        if ("mov", "rsi, rcx") not in ops[:12] or ("mov", "qword ptr [rsi], 0xffffffffffffffff") not in ops:
            return False
        rets = [k for k, (m, _) in enumerate(ops) if m == "ret"]
        if len(rets) != 1 or ("mov", "rax, rsi") not in ops[max(0, rets[0] - 8):rets[0]]:
            return False
        checked = {}
        for k, (m, o) in enumerate(ops):
            if m == "call" and o.startswith("0x") and any(
                    mm == "cmp" and oo.startswith("qword ptr [rbp") and oo.endswith(", -1") for mm, oo in ops[k + 1:k + 4]):
                checked[o] = checked.get(o, 0) + 1
        return sorted(checked.values()) == [2]

    fn = _one([f for f in users if shaped(f)], "masked_link_paste: the paste-a-link hook (format!(\"[{}]({})\"))")
    thunks = _callers(img, fn)
    if len(thunks) != 1 or _callers(img, next(iter(thunks))):
        raise PatchError(f"masked_link_paste: expected one caller, a thunk with no direct callers, "
                         f"found {[hex(t) for t in thunks]}")
    # The thunk pins the argument count the runtime's hook passes through: it drops its self (rdx)
    # and passes out, selection (ptr, len) and pasted (ptr, len): four registers and one stack
    # argument. The same 14 instructions on 2.0.101321 to 2.0.101989.
    beg, end = img.func_of(next(iter(thunks)))
    got = [(i.mnemonic, i.op_str if i.mnemonic != "call" else hex(fn)) for i in img.disasm(beg, end)]
    if got != [(m, o if m != "call" else hex(fn)) for m, o in _MASKED_LINK_THUNK]:
        raise PatchError(f"masked_link_paste: the thunk at {beg:#x} does not pass (out, selection, pasted) "
                         f"as five arguments: {got}")
    cache["v"] = fn
    return fn



def _get_on_click(img):
    """chat::links' getOnClick (web `getOnClick`): sorts a clicked link into what Phoenix does with
    it (a route of its own, open, ask first through the "Leaving Discord" dialog, warn of a
    suspicious download, ..). 0xf125452 on 2.0.101321, 0x109abd82 on 2.0.101652, 0x10c2b809 on
    2.0.101989: the one function that references the "getOnClick" string."""
    return _one({b for b, _ in funcs_referencing(img, "getOnClick")}, "getOnClick")


def _download_abi(img, fn):
    """Whether fn is check(out, url, url_len) -> out, with None as -1 in out's first qword: it keeps
    rcx in a register R early (`mov R, rcx`), writes `mov qword ptr [R], -1` on its None exits and
    returns `mov rax, R`. True of the check on 2.0.101321, 2.0.101652 and 2.0.101989."""
    import re
    b, e = img.func_of(fn)
    ins = list(img.disasm(b, e))
    keep = [i.op_str.split(",")[0] for i in ins[:24] if i.mnemonic == "mov" and re.fullmatch(r"r\w+, rcx", i.op_str)]
    if len(keep) != 1:
        return False
    r = keep[0]
    ops = [(i.mnemonic, i.op_str) for i in ins]
    return ("mov", f"qword ptr [{r}], 0xffffffffffffffff") in ops and ("mov", f"rax, {r}") in ops


def sym_masked_link_download_warning(img):
    """AlwaysTrust: markup's suspicious_download check (web's, the one Vencord's AlwaysTrust makes
    return null), check(out, url, url_len) -> out: writes Some(the warning, 24 bytes) to *out for a
    link to a file type that can run code (or a known file host's download), None (-1 in the first
    qword) otherwise. Its callers test that first qword for None, most with `cmp qword ptr [out], -1`
    (2.0.101321's attachment classifier loads it, drops the Option, then compares the register).
    0xaec3480 on 2.0.101321, 0xe2d5b80 on 2.0.101652, 0xe8325d0 on 2.0.101989. Found as the one
    function with a panic Location in markup/src/suspicious_download.rs, that getOnClick calls, and
    with that ABI (_download_abi)."""
    goc = _get_on_click(img)
    path = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/markup/src\\suspicious_download.rs"
    hits = {f for f in _location_funcs_any(img, path) if goc in _callers(img, f) and _download_abi(img, f)}
    return _one(hits, "suspicious download check")


def _download_call_ret(img, fn, dl):
    """The return address of fn's one `call dl`, when its out pointer is set just before the call
    (`lea rcx, [M]` or `mov rcx, R`) and that same out is tested for None within the next 8
    instructions: `cmp qword ptr [out], -1`, or (2.0.101321's attachment classifier, whose compare is
    the 7th) its first qword loaded through a pointer to out, the Option dropped, then `cmp reg, -1`.
    Else None."""
    import re
    b, e = img.func_of(fn)
    ins = list(img.disasm(b, e))
    sites = [k for k, i in enumerate(ins) if i.mnemonic == "call" and i.op_str == f"{dl:#x}"]
    if len(sites) != 1:
        return None
    k = sites[0]
    out = None
    for i in reversed(ins[max(0, k - 6):k]):
        if i.mnemonic == "lea" and i.op_str.startswith("rcx, ["):
            out = i.op_str[5:]
            break
        if i.mnemonic == "mov" and re.fullmatch(r"rcx, r\w+", i.op_str):
            out = f"[{i.op_str[5:]}]"
            break
        if i.op_str.startswith("rcx") or i.mnemonic == "call":
            return None
    if out is None:
        return None
    mems, loaded = {out}, set()
    for i in ins[k + 1:k + 9]:
        m, o = i.mnemonic, i.op_str
        if m == "cmp" and (o == f"qword ptr {out}, -1" or o.split(",")[0] in loaded) and o.endswith(", -1"):
            return ins[k].address + ins[k].size
        if m == "lea" and o.split(", ", 1)[1] == out:
            mems.add(f"[{o.split(',')[0]}]")
        elif m == "mov" and ", qword ptr [" in o and o.split(", qword ptr ", 1)[1] in mems:
            loaded.add(o.split(",")[0])
    return None


def _jump_rejection_shape(img, fn):
    """Whether fn is the jump rejection check, for_message(out, store, message) -> out: it keeps rcx in
    a register R early (`mov R, rcx`), writes each of Blocked, Ignored and the allowed answer to its
    first qword as `movabs X, <tag>; mov qword ptr [R], X` (0x8000000000000001, ..02 and
    0x8000000000000000: the reason enum's niche tags; the likely-spammer reason is the dataful
    variant), tests the author's spammer flag (`and`/`test` with 0x100000, Discord's SPAMMER user
    flag), and returns `mov rax, R`. No other such tag may be written to [R]: a reason added would
    move the tags, and the hook writes 0x8000000000000000 as allowed. True of 2.0.101989's (0xcd73120)."""
    import re
    try:
        b, e = img.func_of(fn)
    except PatchError:
        return False
    if e - b > 0x2000:
        return False
    ins = list(img.disasm(b, e))
    keep = [i.op_str.split(",")[0] for i in ins[:24] if i.mnemonic == "mov" and re.fullmatch(r"r\w+, rcx", i.op_str)]
    if len(keep) != 1:
        return False
    r = keep[0]
    stored = set()
    for k, i in enumerate(ins):
        if i.mnemonic == "movabs" and re.fullmatch(r"\w+, 0x80000000000000[0-9a-f]{2}", i.op_str):
            x, tag = i.op_str.split(", ")
            if any(j.mnemonic == "mov" and j.op_str == f"qword ptr [{r}], {x}" for j in ins[k + 1:k + 3]):
                stored.add(int(tag, 16))
    spam = any(i.mnemonic in ("and", "test") and i.op_str.endswith(", 0x100000") for i in ins)
    ret = ("mov", f"rax, {r}") in [(i.mnemonic, i.op_str) for i in ins]
    return stored == {0x8000000000000000, 0x8000000000000001, 0x8000000000000002} and spam and ret


def sym_jump_rejection_for_message(img):
    """NoUnblockToJump: the jump rejection check, for_message(out, store, message) -> out, the one
    Vencord's NoUnblockToJump skips (the `isBlockedForMessage` test before Discord's "unblock to
    jump" modal). It answers Blocked (variant 1, with the author's name: "You'll need to unblock
    {name} before you can jump to their message"), Ignored (2, "unignore"), likely spammer (the
    dataful variant: the name and whether you moderate there, which turns "You cannot jump" into
    "Are you sure?"), or allowed (0x8000000000000000 in the first qword). Every caller is a jump:
    pins' Jump, search results (both), the inbox, the official messages page and the chat history
    pane (a reply or message link); on a rejection they open the dialog (0xa109e06, whose builder
    references UNBLOCK_TO_JUMP_TITLE) instead of navigating. 0xcd73120 on 2.0.101989. Found as the
    one function with that shape (_jump_rejection_shape) called by a function with a panic Location
    in discord-desktop-chat's nav/pins.rs (nav/pins/pin_view.rs on 2.0.102307)."""
    hits, seen = set(), {}
    pins = _DESKTOP + "discord-desktop-chat/src\\nav\\pins"
    for f in _location_funcs_any(img, pins + ".rs") | _location_funcs_any(img, pins + "\\pin_view.rs"):
        b, e = img.func_of(f)
        for i in img.disasm(b, e):
            if i.mnemonic != "call" or not i.op_str.startswith("0x"):
                continue
            t = int(i.op_str, 16)
            if t not in seen:
                seen[t] = _jump_rejection_shape(img, t)
            if seen[t]:
                hits.add(t)
    return _one(hits, "the jump rejection check")


def _masked_link_download_ret(img):
    """AlwaysTrust: the return address of getOnClick's call of the suspicious download check
    (sym_masked_link_download_warning), the call `file` answers with no warning: 0xf1258eb on
    2.0.101321, 0x109ac24a on 2.0.101652, 0x10c2bd1a on 2.0.101989. getOnClick runs when a link is
    opened: on 2.0.101989 a chat link click reaches it once through the link classifier (0x11218850)
    from the click itself, and then, for the open, through deferred closures, the open-URL handler
    and 0x8d2bae3 (the function holding "MALFORMED_LINK_BODY"), which asks the classifier again;
    that second call is the one that checks downloads. As in Vencord, every getOnClick call is
    answered, with no check of how the link was reached. The attachment link classifier's own call
    is answered too (_masked_link_download_attachment_ret); the check's other callers (the
    workspace's open-URL predicate, the video player's tile action, Activities' RPC link requests)
    keep Phoenix's answer."""
    ret = _download_call_ret(img, _get_on_click(img), sym_masked_link_download_warning(img))
    if ret is None:
        raise PatchError("getOnClick's call of the suspicious download check is not in its expected shape")
    return ret


def _attachment_classifier(img):
    """AlwaysTrust: the attachment link classifier (0x10c2b76d on 2.0.101989), which calls the
    suspicious download check itself (not through getOnClick). Found from the attachment link's
    click, the function referencing "attachment link: URL refresh failed" (0x62332d0 on
    2.0.101989): the one small function (<= 0x100 bytes) it calls that calls the download check.
    Markup's attachment link rule (text.rs layout) calls the classifier too. On canary 2.0.102318 the click
    calls it through a small function of its own (0x52e8b79), which is followed when the click itself has none."""
    dl = sym_masked_link_download_warning(img)

    def small(b, limit):
        """The functions of at most `limit` bytes that b calls."""
        out = set()
        for t in _callees(img, b):
            try:
                tb, te = img.func_of(t)
            except PatchError:
                continue
            if tb == t and te - tb <= limit:
                out.add(t)
        return out

    clicks = {b for b, _ in funcs_referencing(img, "attachment link: URL refresh failed")}
    hits = set()
    for callers in (clicks, {f for b in clicks for f in small(b, 0x200)}):
        hits = hits or {t for b in callers for t in small(b, 0x100) if dl in _callees(img, t)}
    return _one(hits, "attachment link classifier")


def _masked_link_download_attachment_ret(img):
    """AlwaysTrust: the return address of the attachment link classifier's call of the suspicious
    download check, which `file` answers with no warning, as Vencord drops the warning for
    attachments too: 0xf1262d8 on 2.0.101321, 0x109acec2 on 2.0.101652, 0x10c2b79b on 2.0.101989.
    Its out is tested for None right after the call (2.0.101321's loads it, drops the Option, then
    compares the register); see _download_call_ret."""
    ret = _download_call_ret(img, _attachment_classifier(img), sym_masked_link_download_warning(img))
    if ret is None:
        raise PatchError("the attachment classifier's call of the suspicious download check is not in its expected shape")
    return ret


def _masked_link_trusted(img):
    """AlwaysTrust's anchor: the masked link store's trusted-PROTOCOL check, trusted(ctx, url,
    url_len) -> bool in al. 0xf132af3 on 2.0.101321, 0x109ba8f2 on 2.0.101652, 0x1121867c on
    2.0.101989. It is not hooked: getOnClick asks it only for a link whose scheme isn't http(s)
    (`external`, 0xe81d510 on 2.0.101989, is "the scheme is not http: or https:"), which is what
    Vencord's AlwaysTrust leaves alone (a live click of an https masked link on 2.0.101989 never
    reached it). _masked_link_domain finds the domain check from its other caller. Two callers:
    - getOnClick, which asks it right after that scheme test, and keeps both results;
    - the protocol dialog's save (989 0x1121840b, from the confirm handler when its tick is set):
      `call trusted; test al, al; jne done`, else it adds the protocol to the trusted set.
    Found as the first call after that `external` test in getOnClick, checked for its shape: a small
    function of three calls before `mov bl, al` and `mov eax, ebx`, with exactly those two callers.
    Returns {"fn", "ret"}."""
    goc = _get_on_click(img)
    b, e = img.func_of(goc)
    ins = list(img.disasm(b, e))
    ops = [(i.mnemonic, i.op_str) for i in ins]

    def result(k):          # the call at k, then (nop) `mov r, eax`: the index after, else None
        k += 1               # (2.0.102033 keeps it on the stack: `mov [rbp + x], eax` or `mov byte [rbp + x], al`)
        if k < len(ops) and ops[k][0] == "nop":
            k += 1
        return k + 1 if k < len(ops) and ops[k][0] == "mov" and ops[k][1].endswith((", eax", ", al")) else None

    hits = {}
    for k, (m, o) in enumerate(ops):
        if m != "call" or not o.startswith("0x"):
            continue
        j = result(k)
        if j is None or j + 1 >= len(ops) or not _tests_al(ops[j - 1], ops[j]) or ops[j + 1][0] != "je":
            continue
        t = next((n for n in range(j + 2, min(j + 8, len(ops))) if ops[n][0] == "call"), None)
        if t is None or not ops[t][1].startswith("0x") or result(t) is None:
            continue
        fn = int(ops[t][1], 16)
        if _masked_link_trusted_shape(img, fn, goc):
            hits[fn] = {"fn": fn, "ret": ins[t].address + ins[t].size}
    return hits[_one(set(hits), "trusted link protocol check")]


def _masked_link_domain(img):
    """AlwaysTrust: the trusted-domain check, what Vencord's AlwaysTrust makes answer true, and
    getOnClick's calls of it. Returns {"fn", "rets"}.
    getOnClick asks it for an http(s) link: no means the "Leaving Discord" dialog for the domain.
    It is not _masked_link_trusted's check, which getOnClick asks only for a link whose scheme is
    not http(s) (0xe81d510 on 2.0.101989 is "not http: or https:"): that one is the trusted-protocol
    check, which Vencord leaves alone. The two dialogs save their choice through two sibling
    functions with the same callers (the dialogs' confirm handlers): the protocol one asks
    _masked_link_trusted's check first, the domain one this check (`call it; test al, al; jne`).
    So this check is the one function both the domain save and getOnClick call.
    - 0xf132833 on 2.0.101321, 0x109ba5a8 on 2.0.101652, check(ctx, url, url_len) -> al; getOnClick
      calls it once (`call; nop; test al, al; jne`).
    - 0x10c2b619 on 2.0.101989, check(ctx, url, url_len, key) -> al, a lookup taking the function
      that makes the key; getOnClick calls it twice, with two key functions (the second through
      `nop; jmp` to a shared `test al, al; jne`).
    Each getOnClick call's return address is one the hook answers; the save keeps Phoenix's answer,
    so a domain trusted from the dialog is still saved."""
    goc = _get_on_click(img)
    prot = _masked_link_trusted(img)["fn"]
    psave = _one(set(_callers(img, prot)) - {goc}, "trusted protocol save")
    confirm = set(_callers(img, psave))
    if not confirm:
        raise PatchError("the trusted protocol save has no callers")
    gb, ge = img.func_of(goc)
    gins = list(img.disasm(gb, ge))
    gcalls = {int(i.op_str, 16) for i in gins if i.mnemonic == "call" and i.op_str.startswith("0x")}
    by_addr = {i.address: k for k, i in enumerate(gins)}

    def tested(ins, k):     # after the call at k: (nop) (jmp to) `test al, al; jne` (yes skips the dialog/save)
        k += 1
        if k < len(ins) and ins[k].mnemonic == "nop":
            k += 1
        if k < len(ins) and ins[k].mnemonic == "jmp" and ins is gins and ins[k].op_str.startswith("0x"):
            k = by_addr.get(int(ins[k].op_str, 16), len(ins))
        return k + 1 < len(ins) and (ins[k].mnemonic, ins[k].op_str) == ("test", "al, al") and ins[k + 1].mnemonic == "jne"

    found = set()
    for f in set.intersection(*[set(_calls_in(img, *img.func_of(c))) for c in confirm]) - {psave}:
        try:
            fb, fe = img.func_of(f)
        except PatchError:
            continue
        if fb != f or fe - fb > 0x80 or set(_callers(img, f)) != confirm:
            continue
        fins = list(img.disasm(fb, fe))
        for k, i in enumerate(fins):
            if i.mnemonic == "call" and i.op_str.startswith("0x") and int(i.op_str, 16) in gcalls and tested(fins, k):
                found.add(int(i.op_str, 16))
    fn = _one(found, "trusted domain check")
    sites = [k for k, i in enumerate(gins) if i.mnemonic == "call" and i.op_str == f"{fn:#x}"]
    if not 1 <= len(sites) <= 2 or not all(tested(gins, k) for k in sites):
        raise PatchError(f"getOnClick's calls of the trusted domain check are not in their expected shape ({len(sites)})")
    return {"fn": fn, "rets": [gins[k].address + gins[k].size for k in sites]}


def _masked_link_domain_ret2(img):
    rets = _masked_link_domain(img)["rets"]
    if len(rets) < 2:
        raise Absent("getOnClick calls the trusted domain check once on this build")
    return rets[1]


def _tests_al(stored, test):
    """Whether `test` tests the bool a call just returned: `test al, al`, or (2.0.102033, which
    keeps it on the stack) `cmp byte ptr [x], 0` after `stored` = `mov byte ptr [x], al`."""
    if test == ("test", "al, al"):
        return True
    return (test[0] == "cmp" and stored[0] == "mov" and stored[1].endswith(", al")
            and test[1] == stored[1][:-len(", al")] + ", 0")


def _masked_link_trusted_shape(img, fn, goc):
    try:
        beg, end = img.func_of(fn)
    except PatchError:
        return False
    if beg != fn or end - beg > 0x100:
        return False
    ops = [(i.mnemonic, i.op_str) for i in img.disasm(beg, end)]
    calls = [k for k, (m, o) in enumerate(ops) if m == "call"]
    if len(calls) < 3 or ("mov", "eax, ebx") not in ops or ops[-1][0] != "ret":
        return False
    k = calls[2] + 1
    if k < len(ops) and ops[k][0] == "nop":
        k += 1
    if k >= len(ops) or ops[k] != ("mov", "bl, al"):
        return False
    callers = _callers(img, fn)
    if len(callers) != 2 or goc not in callers:
        return False
    other = next(iter(callers - {goc}))
    try:
        ob, oe = img.func_of(other)
    except PatchError:
        return False
    oops = [(i.mnemonic, i.op_str) for i in img.disasm(ob, oe)]
    at = next((n for n, (m, o) in enumerate(oops) if m == "call" and o == f"{fn:#x}"), None)
    return (at is not None and oe - ob <= 0x100 and at + 2 < len(oops) and oops[at + 1] == ("test", "al, al")
            and oops[at + 2][0] == "jne")

# NoSystemBadge: the tray icon's file names, in the order of its state (0 plain, 1 unread, ...).
_TRAY_NAMES = (b"tray.png", b"tray-unread.png", b"tray-connected.png", b"tray-speaking.png",
               b"tray-muted.png", b"tray-deafened.png")
_RDX_ANY = re.compile(r"\b(dl|dh|dx|edx|rdx)\b")
# Instructions that read or write rdx without naming it (mul/imul only in their one-operand form).
_RDX_IMPLICIT = {"div", "idiv", "mulx", "cqo", "cdq", "cwd", "cmpxchg8b", "cmpxchg16b", "rdtsc", "rdtscp",
                 "cpuid", "syscall", "rdmsr", "wrmsr", "xgetbv", "xsetbv", "rdpid", "rdpkru", "wrpkru"}
_RIP_REL = re.compile(r"\[rip ([+-]) (0x[0-9a-f]+|\d+)\]")


def _rip_target(i):
    """The address a `[rip +/- d]` operand of instruction i names, or None."""
    m = _RIP_REL.search(i.op_str)
    if not m:
        return None
    d = int(m.group(2), 0)
    return i.address + i.size + (d if m.group(1) == "+" else -d)


def _pending_sum_parts(ins):
    """The direct call targets of a small function, in order, when it adds two qwords off its
    stack (`add r64, qword ptr [rsp + X]`) and saturates the sum to u32 (`mov reg, 0xffffffff`,
    then `cmovae`); None when it does not."""
    calls = [int(x.op_str, 16) for x in ins if x.mnemonic == "call" and x.op_str.startswith("0x")]
    adds = any(x.mnemonic == "add" and x.op_str.startswith("r") and ", qword ptr [rsp + " in x.op_str for x in ins)
    sat = any(x.mnemonic == "mov" and x.op_str.endswith(", 0xffffffff") for x in ins) \
        and any(x.mnemonic == "cmovae" for x in ins)
    return calls if adds and sat else None


def _pending_counts(img):
    """NoPendingCount: Phoenix's badge counts of incoming friend requests and of message requests
    (web's RelationshipStore.getPendingCount / MessageRequestStore.getMessageRequestsCount).

    The pending friend request count is two store counts added, A(out, store)[+8] +
    B(out, store)[+8], saturated to u32, and Phoenix inlines that sum where it shows it:
      friends_row(store) -> u32: the sum alone. The DM list's Friends row (the function naming
          "dm-friends-link", or its caller in friends_nav_row.rs) calls it for its badge; it calls A
          and B and nothing else.
      home_total(store) -> u32: the sum plus the low half of message_requests(store), saturated
          (`add eax, ..` then a cmov to 0xffffffff); it calls A, B and message_requests and
          nothing else.
    message_requests(store) returns (requests, spam) in rax:rdx. The DM list's Message Requests
    row (the function naming "dm-message-requests-link") calls it: the row shows when requests +
    spam > 0 and its badge is requests. Its answer is only changed for the badge
    (_message_requests_badge_ret): zeroing it everywhere would hide the row.
    0xcb8f8b0, 0xccecba0 and 0xcbc2280 on 2.0.101989 (A 0xcd867d0, B 0xcd8b0c0)."""
    cache = img.__dict__.setdefault("_pending_counts_cache", {})
    if cache:
        return cache

    def small(f):
        try:
            b, e = img.func_of(f)
        except PatchError:
            return None
        return list(img.disasm(b, e)) if b == f and e - b <= 0x80 else None

    rows = set()
    bodies = {body for body, _ in funcs_referencing(img, "dm-friends-link")}
    # 2.0.102180: the row's view (friends_nav_row.rs) adds the counts and calls the function that draws it
    for site in [c for body in bodies for c in _call_sites(img, body)]:
        try:
            view = img.func_of(site)[0]
        except PatchError:
            continue
        if any(r.endswith("\\friends_nav_row.rs") for r in func_refs(img, view)):
            bodies = bodies | {view}
    for body in sorted(bodies):
        for f in _callees(img, body):
            ins = small(f)
            calls = _pending_sum_parts(ins) if ins else None
            if calls and len(calls) == 2 and calls[0] != calls[1]:
                rows.add((f, calls[0], calls[1]))
    if len(rows) != 1:
        raise PatchError(f"pending_friends_row: expected 1 two-count sum called by the Friends row, "
                         f"found {[tuple(hex(v) for v in r) for r in sorted(rows)]}")
    row, a, b = rows.pop()

    mr_callees = set()
    for body, _ in funcs_referencing(img, "dm-message-requests-link"):
        mr_callees |= _callees(img, body)
    homes = set()
    for site in _call_sites(img, a):
        try:
            f = img.func_of(site)[0]
        except PatchError:
            continue
        ins = small(f)
        calls = _pending_sum_parts(ins) if ins else None
        if not calls or len(calls) != 3 or calls[:2] != [a, b] or calls[2] in (a, b) or calls[2] not in mr_callees:
            continue
        after = [x for x in ins if x.address > next(x.address for x in ins if x.mnemonic == "call"
                                                       and x.op_str == hex(calls[2]))]
        if any(x.mnemonic == "add" and x.op_str.startswith("eax, e") for x in after) \
                and any(x.mnemonic.startswith("cmov") for x in after):
            homes.add((f, calls[2]))
    if len(homes) != 1:
        raise PatchError(f"pending_home_total: expected 1 sum of the two counts and the message request count, "
                         f"found {[tuple(hex(v) for v in h) for h in sorted(homes)]}")
    home, mr = homes.pop()
    if row == home:
        raise PatchError("pending_home_total: the same function as pending_friends_row")
    cache.update(row=row, home=home, message_requests=mr, a=a, b=b)
    return cache


def _message_requests_badge_ret(img):
    """NoPendingCount: where message_requests returns to for the badge of the Message Requests row
    (0x15be3b0 on 2.0.102170). The row's function keeps rax alone there; the call that decides
    whether the row shows adds rax and rdx, and the page's own call keeps both."""
    mr, found = _pending_counts(img)["message_requests"], []
    for body, _ in funcs_referencing(img, "dm-message-requests-link"):
        ins = list(img.disasm(*img.func_of(body)))
        for k, x in enumerate(ins):
            if x.mnemonic == "call" and x.op_str == hex(mr) and _keeps_only_rax(ins[k + 1:]):
                found.append(ins[k + 1].address)
    if len(set(found)) != 1:
        raise PatchError(f"message_requests_badge_ret: expected 1 call for the badge, found {[hex(v) for v in found]}")
    return found[0]


def _keeps_only_rax(ins):
    """Whether the code after a call stores rax and lets rdx go (up to the next call, which loses it)."""
    kept = False
    for x in ins[:12]:
        if x.mnemonic == "call":
            return kept
        if re.search(r"\b(rdx|edx|dx|dl)\b", x.op_str):
            return False
        kept = kept or x.mnemonic == "mov" and x.op_str.endswith(", rax")
    return False


def _tray_icon_load(img):
    """NoSystemBadge: the tray icon loader, load(out, state u8 in dl, scale in r8d, ..) (0x806e4f8 on
    2.0.101321, 0x8c2f408 on 2.0.101652, 0x9b5e0c4 on 2.0.101989). It builds a table of the six
    file names on its stack (each `lea reg, [rip + name]` with its length), picks one by the state
    (`movzx eax, dl; shl eax, 4`: 16-byte (ptr, len) entries; 0 tray.png, 1 tray-unread.png, then
    connected, speaking, muted, deafened), formats "tray/{name}" or "tray/{stem}@{scale}x.png" and
    loads it through Phoenix's asset source. It is the one function that references the names,
    which .rdata keeps back to back. It must take the state from dl at entry and use it for that
    pick only: on every path from the function's start the state register is read by that movzx and
    nothing else (no call, branch-out or other read) until it is overwritten, so the runtime can
    change the state for this call (1 -> 0) without anything else in the function seeing it.
    Returns its RVA."""
    cache = img.__dict__.setdefault("_tray_icon_load", {})
    if "v" in cache:
        return cache["v"]
    blob = b"".join(_TRAY_NAMES)
    s = img.secs[".rdata"]
    raw = bytes(img.data[s.PointerToRawData:s.PointerToRawData + s.SizeOfRawData])
    at = raw.find(blob)
    if at < 0 or raw.find(blob, at + 1) >= 0:
        raise PatchError("tray_icon_load: the tray file names are not in .rdata once")
    base = s.VirtualAddress + at
    names = []
    off = 0
    for n in _TRAY_NAMES:
        names.append((base + off, len(n)))
        off += len(n)
    users = set()
    for site in img.refs(base):
        try:
            users.add(img.func_of(site)[0])
        except PatchError:
            pass
    fn = _one(sorted(users), "tray_icon_load: the function that references the tray file names")
    beg, end = img.func_of(fn)
    ins = list(img.disasm(beg, end))
    ops = [(i.mnemonic, i.op_str) for i in ins]
    # The table: every name loaded (lea of its address).
    for rva, ln in names:
        if not any(i.mnemonic == "lea" and _rip_target(i) == rva for i in ins):
            raise PatchError(f"tray_icon_load: {fn:#x} does not load the name at {rva:#x}")
    picks = [k for k in range(len(ops) - 1) if ops[k] == ("movzx", "eax, dl") and ops[k + 1] == ("shl", "eax, 4")]
    if len(picks) != 1:
        raise PatchError(f"tray_icon_load: {fn:#x} does not pick a 16-byte entry by dl once")
    pick = ins[picks[0]].address
    # Entry 0 is tray.png and entry 1 tray-unread.png: the names' pointers are stored at the table
    # base the pick reads from (`mov reg, qword ptr [base + rax + D]`) and 16 bytes on.
    read = next((re.fullmatch(r"\w+, qword ptr \[(\w+) \+ rax \+ (0x[0-9a-f]+|\d+)\]", o) for m, o in ops[picks[0] + 2:picks[0] + 4]
                 if m == "mov" and re.fullmatch(r"\w+, qword ptr \[(\w+) \+ rax \+ (0x[0-9a-f]+|\d+)\]", o)), None)
    if not read:
        raise PatchError(f"tray_icon_load: {fn:#x} does not read the picked entry from its table")
    table = (read.group(1), int(read.group(2), 0))
    for k in (0, 1):
        rva = names[k][0]
        stored = set()
        for j, i in enumerate(ins):
            if i.mnemonic == "lea" and _rip_target(i) == rva:
                reg = i.op_str.split(",")[0]
                for x in ins[j + 1:j + 4]:
                    w = re.fullmatch(r"qword ptr \[(\w+) \+ (0x[0-9a-f]+|\d+)\], (\w+)", x.op_str)
                    if x.mnemonic == "mov" and w and w.group(3) == reg:
                        stored.add((w.group(1), int(w.group(2), 0)))
        if (table[0], table[1] + 16 * k) not in stored:
            raise PatchError(f"tray_icon_load: {fn:#x} does not keep {_TRAY_NAMES[k].decode()} as table entry {k}")
        # ... with its length at +8 (the others' may come from a register)
        want = (table[0], table[1] + 16 * k + 8, names[k][1])
        if not any(m == "mov" and (w := re.fullmatch(r"qword ptr \[(\w+) \+ (0x[0-9a-f]+|\d+)\], (0x[0-9a-f]+|\d+)", o)) and
                   (w.group(1), int(w.group(2), 0), int(w.group(3), 0)) == want for m, o in ops):
            raise PatchError(f"tray_icon_load: {fn:#x} does not store the length of table entry {k}")
    # The state register on every path from entry: read only by the pick, then overwritten.
    by_addr = {i.address: k for k, i in enumerate(ins)}
    todo, seen = [0], set()
    while todo:
        k = todo.pop()
        while k < len(ins) and k not in seen:
            seen.add(k)
            i = ins[k]
            m, o = i.mnemonic, i.op_str
            dst = o.split(",")[0].strip() if "," in o else (o.strip() if m == "pop" else "")
            if m in _RDX_IMPLICIT or (m in ("mul", "imul") and "," not in o):
                raise PatchError(f"tray_icon_load: {fn:#x} uses the state register at {i.address:#x} ({m} {o}, implicitly)")
            kills = m in ("mov", "lea", "movzx", "movsx", "movsxd", "pop") and dst in ("rdx", "edx") or \
                (m == "xor" and o in ("edx, edx", "rdx, rdx"))
            src = "" if kills and (m == "xor" or m == "pop") else (o.split(",", 1)[1] if "," in o else o)   # reads nothing of it
            if i.address != pick and (_RDX_ANY.search(src) or (not kills and _RDX_ANY.search(o))):
                raise PatchError(f"tray_icon_load: {fn:#x} uses the state register at {i.address:#x} ({m} {o})")
            if kills:
                break
            if m == "call" or m == "ret" or (m == "jmp" and not o.startswith("0x")):
                raise PatchError(f"tray_icon_load: {fn:#x} reaches {m} at {i.address:#x} with the state still in rdx")
            if m.startswith("j") and o.startswith("0x"):
                t = int(o, 16)
                if t not in by_addr:
                    raise PatchError(f"tray_icon_load: {fn:#x} branches out at {i.address:#x} with the state in rdx")
                todo.append(by_addr[t])
                if m == "jmp":
                    break
            k += 1
    if not any(ins[k].address == pick for k in seen):
        raise PatchError(f"tray_icon_load: {fn:#x} does not reach its pick from the start")
    cache["v"] = fn
    return fn

def sym_user_panels_child_call(img):
    """2.0.101989: the account panel is a frame region (frame_regions/user_panel.rs). Its builder
    makes a column with the id "user-panels-host" (absolute, anchored bottom left, no height: its
    children set it), then adds Discord's "user-panels-card" to it as the first child through
    ui_child_any(out, &host, &card): 0x8d5ae01 in 0x8d55eea. That call (a `call rel32`) is redirected
    so the "accountpanel-above" slot goes into the host first (ui/ui_inject.cpp). 2.0.101321 and
    2.0.101652 build the same host (0x660f599, 0x77d341d) inside the ui_site_account_panel site, which
    the slot wraps there: the runtime uses this call only where that site is gone."""
    host = funcs_referencing(img, "user-panels-host")
    both = host & funcs_referencing(img, "user-panels-card")
    if len(both) != 1:
        raise PatchError(f"user_panels_child_call: {len(both)} functions name both user-panels-host and user-panels-card")
    b, e = both.pop()
    def sites(text):
        return sorted(r for s in img.strings(text) for r in img.refs(s) if b <= r < e)
    hs, cs = sites("user-panels-host"), sites("user-panels-card")
    if len(hs) != 1 or len(cs) != 1 or cs[0] > hs[0]:
        raise PatchError(f"user_panels_child_call: host ids at {[hex(x) for x in hs]}, card ids at {[hex(x) for x in cs]}")
    child = _symbol_any(img, "ui_child_any")
    calls = [x for x in img.disasm(b, e) if x.mnemonic == "call" and x.op_str.startswith("0x")
             and int(x.op_str, 16) == child and x.address > hs[0]]
    if len(calls) != 1 or calls[0].size != 5 or img.data[img.rva_to_off(calls[0].address)] != 0xe8:
        raise PatchError(f"user_panels_child_call: {len(calls)} ui_child_any calls after the host's id, want one call rel32")
    return calls[0].address


def _member_list_child(img):
    """(call, child): the panel of a channel's members (0xde1008e on 2.0.102170) is a column "member-list-aside" that gets
    an optional "member-list-heading" and then the list. The list goes in through child(out, &panel, &list) (the call
    0xde13786): the one call, between the heading's id and the end of the building chain, whose function first makes an
    element of its third argument. It is redirected so the slot "memberlist-above" goes in before (ui/ui_inject.cpp)."""
    fs = funcs_referencing(img, "member-list-heading") & funcs_referencing(img, "member-list-aside")
    if len(fs) != 1:
        raise PatchError(f"member_list_child_call: {len(fs)} functions name both member-list-heading and member-list-aside")
    b, e = fs.pop()
    at = [r for s in img.strings("member-list-heading") for r in img.refs(s) if b <= r < e]
    if len(at) != 1:
        raise PatchError(f"member_list_child_call: {len(at)} uses of member-list-heading")
    found = []
    for x in img.disasm(b, e):
        if not at[0] < x.address < at[0] + 0x180 or x.mnemonic != "call" or not x.op_str.startswith("0x"):
            continue
        child = int(x.op_str, 16)
        if x.size == 5 and _adds_a_child(img, child):
            found.append((x.address, child))
    if len(found) != 1:
        raise PatchError(f"member_list_child_call: {len(found)} calls that add a child after the heading, want one")
    return found[0]


def _node_calls(img, fn, site):
    """The calls of fn after `site` that get one node as their first argument: the node that the first call after site
    returns, as each of these functions takes it and gives it back in rax. [(instruction, what rdx is then)]"""
    held, rdx, out = None, "", []
    for x in img.disasm(*img.func_of(fn)):
        if x.address <= site:
            continue
        dst, _, src = x.op_str.partition(", ")
        if x.mnemonic == "call":
            if held is None or "rcx" in held:
                if held:
                    out.append((x, rdx))
                held = {"rax"}
            else:
                held -= {"rax", "rcx", "rdx", "r8", "r9", "r10", "r11"}
            rdx = ""
            continue
        if x.mnemonic in ("cmp", "test", "push", "nop") or x.mnemonic.startswith("j"):
            continue
        if "[" not in dst and _reg64(dst) == "rdx":
            rdx = f"{x.mnemonic} {src}"
        if held is None:
            continue
        if x.mnemonic == "mov" and src in held:
            held.add(dst)
        else:
            held.discard(dst if "[" in dst else _reg64(dst))
    return out


def _user_panels_child_node(img):
    """(call, child): sym_user_panels_child_call's place on canary 2.0.102318, where the panel is made of nodes: the host
    (the node with the id "user-panels-host") gets "user-panels-card" as its first child through
    child(node, &card) -> node. A name of its own: the older code there takes three arguments."""
    what = "user_panels_child_node_call"
    fs = funcs_referencing(img, "user-panels-host") & funcs_referencing(img, "user-panels-card")
    if len(fs) != 1:
        raise PatchError(f"{what}: {len(fs)} functions name both user-panels-host and user-panels-card")
    b, e = fs.pop()
    hs, cs = (sorted(r for s in img.strings(t) for r in img.refs(s) if b <= r < e) for t in ("user-panels-host", "user-panels-card"))
    cs = [c for c in cs if hs and c > hs[0]]
    if len(hs) != 1 or len(cs) != 1:
        raise PatchError(f"{what}: host ids at {[hex(x) for x in hs]}, card ids after it at {[hex(x) for x in cs]}")
    card = _named_element(img, b, cs[0])
    found = [(x, rdx) for x, rdx in _node_calls(img, b, hs[0]) if x.address > cs[0]][:1]
    if not card or not found or found[0][1] != f"lea {card}":
        raise PatchError(f"{what}: the host does not get the card next")
    return _node_child_call(img, found[0][0], what)


def _named_element(img, fn, site):
    """Where the element is that gets the id taken at site: `lea rdx, id; lea rcx, [element]; mov r8d, len; call`."""
    place = None
    for x in img.disasm(site, img.func_of(fn)[1])[:10]:
        if x.mnemonic == "call":
            return place
        if x.op_str.startswith("rcx, "):
            place = x.op_str[5:] if x.mnemonic == "lea" else None
    return None


def _node_child_call(img, x, what):
    if x.size != 5 or not x.op_str.startswith("0x") or img.data[img.rva_to_off(x.address)] != 0xe8:
        raise PatchError(f"{what}: the call at {x.address:#x} is not a call rel32")
    child = int(x.op_str, 16)
    if not _returns_node(img, child) or _stack_args(img, child) != 4:
        raise PatchError(f"{what}: {child:#x} is not child(node, child) -> node")
    return x.address, child


def _returns_node(img, fn):
    """Whether fn, a small function without a branch, gives back the node it got in rcx: the last rax is read from where
    rcx, or a copy of it, was put in its frame."""
    try:
        b, e = img.func_of(fn)
    except PatchError:
        return False
    if b != fn or e - b > 0x100:
        return False
    held, at = {"rcx"}, {}   # at: {register: the place in the frame it points to}
    for x in img.disasm(b, e):
        if x.mnemonic == "ret":
            return "rax" in held
        if x.mnemonic.startswith("j"):
            return False
        if x.mnemonic == "call":
            held -= {"rax", "rcx", "rdx", "r8", "r9", "r10", "r11"}
            continue
        if x.mnemonic in ("cmp", "test", "push", "nop"):
            continue
        dst, _, src = x.op_str.partition(", ")
        if (m := re.search(r"\[(\w+)\]$", dst)) and m[1] in at:
            dst = dst[:m.start()] + at[m[1]]
        if "[" not in dst:
            at.pop(_reg64(dst), None)
            if x.mnemonic == "lea" and src.startswith("[rbp "):
                at[dst] = src
        if x.mnemonic == "mov" and src in held:
            held.add(dst)
        else:
            held.discard(dst if "[" in dst else _reg64(dst))
    return False


def _member_list_child_node(img):
    """(call, child): _member_list_child's place on canary 2.0.102318, where the panel is made of nodes: "member-list-aside"
    gets the optional heading and the optional "member-list-referral", and then the list, through child(node, list node)
    -> node. The list is the first child after those two that is a node itself."""
    what = "member_list_child_node_call"
    fs = funcs_referencing(img, "member-list-heading") & funcs_referencing(img, "member-list-aside")
    if len(fs) != 1:
        raise PatchError(f"{what}: {len(fs)} functions name both member-list-heading and member-list-aside")
    b, e = fs.pop()
    asides, heads, refer = (sorted(r for s in img.strings(t) for r in img.refs(s) if b <= r < e)
                            for t in ("member-list-aside", "member-list-heading", "member-list-referral"))
    aside = max((a for a in asides if heads and a < heads[0]), default=None)
    if aside is None or len(refer) != 1 or refer[0] < heads[-1]:
        raise PatchError(f"{what}: no panel with a heading and then a referral")
    after = [(x, rdx) for x, rdx in _node_calls(img, b, aside) if x.address > refer[0]]
    referral = _named_element(img, b, refer[0])
    if len(after) < 2 or not referral or after[0][1] != f"lea {referral}" or not after[1][1].startswith("mov r"):
        raise PatchError(f"{what}: the panel does not get the referral and then the list")
    return _node_child_call(img, after[1][0], what)


def _adds_a_child(img, fn):
    """Whether fn is child(out, &parent, &child): `mov rdx, r8` is what its first call gets, and no branch comes before."""
    try:
        body = list(img.disasm(*img.func_of(fn)))[:20]
    except Exception:
        return False   # (a leaf has no unwind info)
    third = False
    for x in body:
        if x.mnemonic == "call":
            return third
        if x.mnemonic.startswith("j"):
            return False
        ops = x.op_str.split(", ")
        if x.mnemonic == "mov" and ops[0] in ("rdx", "edx"):
            third = ops[1] == "r8"
    return False


def sym_member_list_child_call(img):
    return _member_list_child(img)[0]


def sym_member_list_child(img):
    return _member_list_child(img)[1]


_GPR = {}
for _r, _subs in {"rax": "eax ax al ah", "rbx": "ebx bx bl bh", "rcx": "ecx cx cl ch", "rdx": "edx dx dl dh",
                  "rsi": "esi si sil", "rdi": "edi di dil", "rbp": "ebp bp bpl", "rsp": "esp sp spl"}.items():
    for _n in [_r] + _subs.split():
        _GPR[_n] = _r
for _i in range(8, 16):
    for _n in (f"r{_i}", f"r{_i}d", f"r{_i}w", f"r{_i}b"):
        _GPR[_n] = f"r{_i}"
_VOLATILE = ("rax", "rcx", "rdx", "r8", "r9", "r10", "r11")
_NO_WRITE = {"cmp", "test", "push", "bt", "jmp", "call", "ret", "nop", "ucomiss", "ucomisd", "comiss", "comisd"}
_IMPLICIT = {"mul": ("rax", "rdx"), "div": ("rax", "rdx"), "idiv": ("rax", "rdx"), "cqo": ("rdx",), "cdq": ("rdx",),
             "cdqe": ("rax",), "cpuid": ("rax", "rbx", "rcx", "rdx"), "rdtsc": ("rax", "rdx"),
             "rep movsb": ("rcx", "rsi", "rdi"), "rep stosb": ("rcx", "rdi"), "rep movsq": ("rcx", "rsi", "rdi"),
             "rep stosq": ("rcx", "rdi"), "syscall": ("rax", "rcx", "r11")}


def _reg_writes(m, o):
    """The 64-bit registers an instruction writes (its register destination, implicit ones, a call's
    volatile registers); conservative where it does not know."""
    ops = o.split(", ") if o else []
    out = set(_IMPLICIT.get(m, ()))
    if m == "call":
        out |= set(_VOLATILE)
    if m in ("imul", "mul") and len(ops) == 1:
        out |= {"rax", "rdx"}
    base = m.split()[-1] if m else m   # without a lock / rep prefix
    if base in ("xchg", "xadd"):
        out |= {_GPR[x] for x in ops if x in _GPR}
    if base.startswith("cmpxchg"):
        out |= {_GPR[x] for x in ops if x in _GPR} | {"rax"}
    if m == "pop" and ops and ops[0] in _GPR:
        out.add(_GPR[ops[0]])
    if ops and ops[0] in _GPR and m not in _NO_WRITE and not m.startswith("j") and not m.startswith("lock "):
        out.add(_GPR[ops[0]])
    return out


def _value_flow(img, beg, end, seeds):
    """Must-dataflow over the instructions of [beg, end): where tagged values sit (registers and
    [rbp +- X] slots), moved by plain 64-bit movs, lost on any other write (a call loses the volatile
    registers). seeds: {location: tag} at the entry, plus {(address, register): tag} for a value
    produced by the instruction at that address. Branches follow direct targets and a `jmp reg`
    through a `lea r, [rip + T]` jump table of i32 offsets to T. Returns ([(address, mnemonic,
    op_str)], {address: state before it}) with states as frozensets of (location, tag)."""
    import re
    ins = [(i.address, i.size, i.mnemonic, i.op_str) for i in img.disasm(beg, end)]
    at = {a: k for k, (a, *_) in enumerate(ins)}

    def slot(x):
        mm = re.fullmatch(r"qword ptr \[rbp ([+-]) (0x[0-9a-f]+)\]", x)
        return (f"[rbp{mm.group(1)}{mm.group(2)}]") if mm else None

    def succ(k):
        a, sz, m, o = ins[k]
        out = []
        if m not in ("jmp", "ret", "ud2", "int3") and k + 1 < len(ins):
            out.append(k + 1)
        if (m == "jmp" or (m.startswith("j") and m != "jmp")) and o.startswith("0x"):
            t = int(o, 16)
            if t in at:
                out.append(at[t])
        if m == "jmp" and o in _GPR:
            # Only the shape of a jump table: lea t, [rip + T]; movsxd o, dword ptr [t + i*4]; add o, t.
            for j in range(max(0, k - 6), k - 2):
                mt = re.fullmatch(r"(r\w+), \[rip \+ (0x[0-9a-f]+)\]", ins[j][3])
                if not (ins[j][2] == "lea" and mt and ins[j + 1][2] == "movsxd"
                        and re.fullmatch(rf"{o}, dword ptr \[{mt.group(1)} \+ r\w+\*4\]", ins[j + 1][3])
                        and (ins[j + 2][2], ins[j + 2][3]) == ("add", f"{o}, {mt.group(1)}")):
                    continue
                tbl = ins[j][0] + ins[j][1] + int(mt.group(2), 16)
                for e in range(64):
                    try:
                        (d,) = struct.unpack_from("<i", img.data, img.rva_to_off(tbl + 4 * e))
                    except Exception:
                        break
                    if tbl + d not in at:
                        break
                    out.append(at[tbl + d])
                break
            else:
                # Where it goes is not known: the states after it can't be trusted.
                raise PatchError(f"value flow: the indirect jump at {a:#x} is not a jump table")
        return out

    def step(k, st):
        a, sz, m, o = ins[k]
        d = dict(st)
        ops = o.split(", ") if o else []
        moved = None
        if m == "mov" and len(ops) == 2:
            src = ops[1] if ops[1] in _GPR and _GPR[ops[1]] == ops[1] else slot(ops[1])
            if ops[0] in _GPR and _GPR[ops[0]] == ops[0]:
                moved = (ops[0], d.get(src))
            elif slot(ops[0]):
                d.pop(slot(ops[0]), None)
                if src in _GPR and src in d:
                    d[slot(ops[0])] = d[src]
        elif ops and "[rbp" in ops[0] and m not in _NO_WRITE:
            # A store of another size: the slots it overlaps are lost (any slot when it can't tell).
            mw = re.fullmatch(r"(byte|word|dword|qword|xmmword|ymmword) ptr \[rbp(?: ([+-]) (0x[0-9a-f]+))?\]", ops[0])
            size = {"byte": 1, "word": 2, "dword": 4, "qword": 8, "xmmword": 16, "ymmword": 32}
            lo = (int(mw.group(3) or "0", 16) * (-1 if mw.group(2) == "-" else 1)) if mw else None
            for key in [x for x in d if x.startswith("[rbp")]:
                k0 = int(key[4:-1].replace("+", ""), 16) if "+" in key else -int(key[5:-1], 16)
                if lo is None or (k0 < lo + size[mw.group(1)] and lo < k0 + 8):
                    d.pop(key, None)
        for r in _reg_writes(m, o):
            d.pop(r, None)
        if moved and moved[1] is not None:
            d[moved[0]] = moved[1]
        for key, tag in seeds.items():
            if isinstance(key, tuple) and key[0] == a:
                d[key[1]] = tag
        return frozenset(d.items())

    entry = frozenset((k, v) for k, v in seeds.items() if isinstance(k, str))
    before = {0: entry}
    work = [0]
    while work:
        k = work.pop()
        out = step(k, before[k])
        for n in succ(k):
            new = out if n not in before else before[n] & out
            if n not in before or new != before[n]:
                before[n] = new
                work.append(n)
    return [(a, m, o) for a, _, m, o in ins], {ins[k][0]: st for k, st in before.items()}


def sym_idle_state_set(img):
    """CustomIdle's "remain in idle": presence.rs's set_idle(out, &client, state, reason): state 1 idle, 0 active
    again, 2 as it was. The idle timer's poll calls it with what its comparison gave (`cmp elapsed,
    timeout; adc state, 1`) and reason 0: the first call after that comparison, with
    `mov r8d, state; xor r9d, r9d` right before it. The function must look at the state in r8 that way itself
    (`cmp r8b, 2` on the register it keeps it in). Input calls it with 0 and reason 1.
    0xc7b6ee0 on 2.0.102170."""
    import re
    timer = _idle_timer(img)
    beg, end = img.func_of(timer["poll"])
    ins = [(i.address, i.mnemonic, i.op_str) for i in img.disasm(beg, end)]
    hits = set()
    for k, (_, m, o) in enumerate(ins):
        ma = re.fullmatch(r"(r1[0-5]|r[89])b, 1", o)
        if m != "adc" or not ma or ins[k - 1][1] != "cmp":
            continue
        for j in range(k + 1, min(k + 24, len(ins))):
            if ins[j][1] != "call":
                continue
            before = [(x[1], x[2]) for x in ins[j - 3:j]]
            if ("mov", f"r8d, {ma.group(1)}d") in before and ("xor", "r9d, r9d") in before and ins[j][2].startswith("0x"):
                hits.add(int(ins[j][2], 16))
            break
    fn = _one(sorted(hits), "idle_state_set: the call with the idle timer's result")
    beg, end = img.func_of(fn)
    if beg != fn:
        raise PatchError(f"idle_state_set: {fn:#x} is inside the function at {beg:#x}")
    head = [(i.mnemonic, i.op_str) for i in img.disasm(beg, end)][:80]
    kept = [re.fullmatch(r"(r1[0-5]|r[89])d, r8d", o) for m, o in head if m == "mov"]
    if not any(m and ("cmp", f"{m.group(1)}b, 2") in head for m in kept):
        raise PatchError(f"idle_state_set: {fn:#x} doesn't tell state 2 (as it was) apart")
    return fn


def sym_presence_send(img):
    """CustomIdle's "Go online": presence.rs's send(out, &client, always, late), which sends the presence as it is now.
    set_idle (idle_state_set) ends in the update of every account, that in the update of one, and that sends with
    `xor r8d, r8d; xor r9d, r9d` right before the call: the one function called that way up to two calls below set_idle.
    What `always` does is told by the handler of Discord's "RESUMED", which has to send the same presence again: it
    compares the event's name and calls with `mov r8b, 1; xor r9d, r9d`. And the function must keep both flags.
    0xc7b7850 on 2.0.102170, 0x104abba0 on 2.0.102335 and 0x105068b0 on 2.0.102348 (Canary)."""
    import re

    def ops(f):
        try:
            beg, end = img.func_of(f)
        except PatchError:
            return []      # a leaf without unwind data
        return [(i.mnemonic, i.op_str) for i in img.disasm(f, end)] if f == beg and end - beg < 0x4000 else []

    def calls(f):
        return {int(o, 16) for m, o in ops(f) if m == "call" and o.startswith("0x")}

    def called_with(f, r8):
        code = ops(f)
        return {int(o, 16) for k, (m, o) in enumerate(code) if m == "call" and o.startswith("0x")
                and r8 in code[max(0, k - 5):k] and ("xor", "r9d, r9d") in code[max(0, k - 5):k]}

    near = calls(sym_idle_state_set(img))
    near |= {g for f in near for g in calls(f)}
    fn = _one({g for f in near for g in called_with(f, ("xor", "r8d, r8d"))}, "presence_send: what the update of one account sends with")
    head = ops(fn)[:40]
    if not all(any(m == "mov" and re.fullmatch(r"byte ptr \[.+\], " + r, o) for m, o in head) for r in ("r8b", "r9b")):
        raise PatchError(f"presence_send: {fn:#x} doesn't keep two flags")
    for f in _callers(img, fn):
        name = {o.split(", ")[-1] for _, o in ops(f)}
        if {"0x55534552", "0x44454d55"} <= name and fn in called_with(f, ("mov", "r8b, 1")):   # "RESU", "UMED"
            return fn
    raise PatchError(f"presence_send: the handler of RESUMED doesn't call {fn:#x}")


def _idle_timer(img):
    """CustomIdle: Phoenix's idle timer (libdiscord client ops/presence.rs). The presence update
    spawns a timer future holding the idle timeout in milliseconds, a fixed 10 minutes (600000;
    10000 under a debug flag on 2.0.101989). Each time it is polled it reads that field, compares the
    time since the last input with it (idle or not, the state behind status "idle") and sleeps until
    the earlier of the idle and AFK deadlines. threshold() (min(AFK timeout * 1000, 10 min), the
    one presence.rs function with `imul rcx, .., 1000`, the 600000 cap and `cmovb rax, rcx`) is
    the AFK side and is left alone; the timer's poll calls it, which ties the poll to presence.rs.

    The spawn: the 600000 goes into the future's field on the stack (inline, `mov qword ptr
    [rbp - X], 0x927c0`, on 2.0.101321 and 2.0.101652; in a spawn helper called with it in rdx,
    `mov qword ptr [rbp - X], rdx`, on 2.0.101989), the future is copied (`lea rdx, [rbp - Y];
    mov r8d, N`) into a box and spawned with its dyn vtable (`lea r9, [rip + V]`: {drop, N, 8,
    poll}). The field's offset is Y - X (0 on 321 and 652, 0x20 on 989); in a helper, rdx must still
    be its argument at the store. Every reference to the vtable must be such a spawn, all with the
    same field, and the poll must call threshold(), load the field through self and compare the
    time since the last input with that value (`cmp elapsed, timeout; adc state, 1`: 1 idle, 2
    active). Returns {"poll", "off"}: the poll (0xb37be20 / 0xc484720 / 0xc4f03e0 on
    2.0.101321 / 101652 / 101989) and the field's offset."""
    import re
    cache = img.__dict__.setdefault("_idle_timer", {})
    if "v" in cache:
        return cache["v"]
    path = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/client/src\\ops\\presence.rs"
    funcs = sorted({img.func_of(f)[0] for f in _location_funcs_any(img, path)})
    if not funcs:
        raise PatchError("idle_timer: no presence.rs functions")
    code = {}

    def ops_of(f):
        if f not in code:
            beg, end = img.func_of(f)
            code[f] = [(i.address, i.size, i.mnemonic, i.op_str) for i in img.disasm(beg, end)]
        return code[f]

    def cap(ops):
        return any(m in ("mov", "cmp") and o.endswith(", 0x927c0") for _, _, m, o in ops)

    def is_threshold(ops):
        imuls = [k for k, (_, _, m, o) in enumerate(ops) if m == "imul" and o.endswith(", 0x3e8")]
        if len(imuls) != 1 or not ops[imuls[0]][3].startswith("rcx, ") or not cap(ops):
            return False
        rets = [k for k, (_, _, m, _) in enumerate(ops) if m == "ret" and k > imuls[0]]
        if not rets:
            return False
        return any((m, o) == ("cmovb", "rax, rcx") for _, _, m, o in ops[imuls[0]:rets[0]])

    thr = _one([f for f in funcs if is_threshold(ops_of(f))], "idle_timer: threshold() (afk * 1000, capped at 10 min)")

    def rbp_slot(o):
        m = re.fullmatch(r"qword ptr \[rbp - (0x[0-9a-f]+)\], (\S+)", o)
        return (-int(m.group(1), 16), m.group(2)) if m else None

    def spawns(ops, value):
        """(site, vtable, poll, size, field offset) of each boxed spawn in ops whose future holds
        `value` (the 0x927c0 immediate, or rdx) in a stack slot stored before its copy."""
        out = []
        for k, (a, sz, m, o) in enumerate(ops):
            mv = re.fullmatch(r"r9, \[rip \+ (0x[0-9a-f]+)\]", o)
            if m != "lea" or not mv:
                continue
            vt = a + sz + int(mv.group(1), 16)
            try:
                drop, n, align, poll = struct.unpack_from("<4Q", img.data, img.rva_to_off(vt))
            except Exception:
                continue
            if align != 8 or not 0x20 <= n <= 0x1000:
                continue
            copy = None
            for j in range(max(0, k - 16), k):
                ml = re.fullmatch(r"rdx, \[rbp - (0x[0-9a-f]+)\]", ops[j][3])
                if ops[j][2] == "lea" and ml and any(x[3] == f"r8d, {n:#x}" for x in ops[j + 1:j + 3]):
                    copy = (j, -int(ml.group(1), 16))
            if copy is None:
                continue
            stores = [k2 for k2, x in enumerate(ops[:copy[0]]) if x[2] == "mov" and rbp_slot(x[3]) and rbp_slot(x[3])[1] == value]
            if value == "rdx":
                # The helper's argument: rdx untouched from the entry to the store.
                stores = [k2 for k2 in stores if not any("rdx" in _reg_writes(x[2], x[3]) for x in ops[:k2])]
            slots = {rbp_slot(ops[k2][3])[0] for k2 in stores}
            offs = {sl - copy[1] for sl in slots if 0 <= sl - copy[1] < n and (sl - copy[1]) % 8 == 0}
            if not offs:
                continue   # another future: nothing of `value` in it
            if len(offs) > 1:
                raise PatchError(f"idle_timer: the spawn at {a:#x} holds {value} at {sorted(offs)}")
            out.append((a, vt, poll - img.base, n, offs.pop()))
        return out

    found = []
    for f in funcs:
        if f == thr or not cap(ops_of(f)):
            continue
        found += spawns(ops_of(f), "0x927c0")
        for a, sz, m, o in ops_of(f):
            if m == "call" and o.startswith("0x") and int(o, 16) != thr:
                try:
                    g = img.func_of(int(o, 16))[0]
                except PatchError:
                    continue
                if g == int(o, 16) and len(ops_of(g)) < 400:
                    found += spawns(ops_of(g), "rdx")
    kinds = {(vt, poll, n, off) for _, vt, poll, n, off in found}
    if len(kinds) != 1:
        raise PatchError(f"idle_timer: expected one timer future, found {[(hex(v), hex(p), off) for v, p, _, off in kinds]}")
    vt, poll, n, off = kinds.pop()
    sites = {a for a, *_ in found}
    refs = set(img.refs(vt))
    spawn_refs = {img.func_of(r)[0] for r in refs}
    if len(refs) != len(sites) or spawn_refs != {img.func_of(a)[0] for a in sites}:
        raise PatchError(f"idle_timer: the timer's vtable {vt:#x} is used at {[hex(r) for r in sorted(refs)]}, "
                         f"the spawns found are at {[hex(a) for a in sorted(sites)]}")
    pops = ops_of(poll)
    if not any(m == "call" and o == hex(thr) for _, _, m, o in pops):
        raise PatchError(f"idle_timer: the timer's poll {poll:#x} does not call threshold() {thr:#x}")
    # The field must be read through self (rcx at the entry, wherever the poll keeps it) and that
    # value compared with the time since the last input: `cmp elapsed, timeout; adc state, 1`
    # (state 1 idle, 2 active).
    pb, pe = img.func_of(poll)
    mem = r"qword ptr \[(r\w+)\]" if off == 0 else rf"qword ptr \[(r\w+) \+ {off:#x}\]"
    ins, st = _value_flow(img, pb, pe, {"rcx": "self"})
    reads = {}
    for a, m, o in ins:
        mr = re.fullmatch(rf"(r\w+), {mem}", o)
        if m == "mov" and mr and a in st and (mr.group(2), "self") in st[a] and _GPR.get(mr.group(1)) == mr.group(1):
            reads[(a, mr.group(1))] = "timeout"
    if not reads:
        raise PatchError(f"idle_timer: the timer's poll {poll:#x} never reads the field at {off:#x} through self")
    ins, st = _value_flow(img, pb, pe, {"rcx": "self", **reads})
    cmps = [a for k, (a, m, o) in enumerate(ins[:-1])
            if m == "cmp" and a in st and len(o.split(", ")) == 2 and (o.split(", ")[1], "timeout") in st[a]
            and o.split(", ")[0] in _GPR and (o.split(", ")[0], "timeout") not in st[a]
            and ins[k + 1][1] == "adc" and re.fullmatch(r"\w+, 1", ins[k + 1][2])]
    if not cmps:
        raise PatchError(f"idle_timer: the timer's poll {poll:#x} reads the field at {off:#x} "
                         f"({[hex(a) for a, _ in reads]}) but never compares the elapsed time with it")
    cache["v"] = {"poll": poll, "off": off}
    return cache["v"]


def sym_volume_slider_call_ret(img):
    """VolumeBooster: the return address of the volume item's slider_new(out, min, max, value) call,
    the only one with min 0 (`xorps xmm1, xmm1`) and max 200.0 (`movss xmm2, [rip + ..]`) in a
    volume item builder (_volume_items) or one of its callees (the slider builder): 0x50eda50 on
    2.0.101321 (in 0x50ed972), 0x574bc7f on 2.0.101652 (in 0x574bba7). VolumeBooster raises the max
    for that call only."""
    slider = _symbol_any(img, "slider_new")
    funcs = set()
    for item in _volume_items(img):
        funcs.add(item)
        funcs |= _callees(img, item)
    hits = set()
    for f in sorted(funcs):
        try:
            b, e = img.func_of(f)
        except PatchError:
            continue
        if b != f:
            continue
        ins = list(img.disasm(b, e))
        for k, x in enumerate(ins):
            if x.mnemonic != "call" or not x.op_str.startswith("0x") or int(x.op_str, 16) != slider:
                continue
            before = ins[max(0, k - 4):k]
            zero_min = any(y.mnemonic == "xorps" and y.op_str == "xmm1, xmm1" for y in before)
            max_200 = any(y.mnemonic == "movss" and y.op_str.startswith("xmm2, dword ptr [rip")
                          and _rip_float(img, y, "<f") == 200.0 for y in before)
            if zero_min and max_200:
                hits.add(x.address + x.size)
    if len(hits) != 1:
        raise PatchError(f"volume_slider_call_ret: expected 1 slider_new(0, 200) call, found {[hex(h) for h in sorted(hits)]}")
    return hits.pop()


def _dominant_copy(name, ratio=10):
    """For a hot helper whose pattern also fits a rarely called function with the same prologue
    (SmolStr::new on 2.0.101652: 11178 callers against 1): the hit called at least `ratio` times
    as often as every other hit."""
    def find(img):
        spec = PATTERNS[name]
        pat = spec if isinstance(spec, str) else spec["pattern"]
        hits = find_pattern(img, pat, limit=64)
        counts = sorted(((len(_call_sites(img, h)), h) for h in hits), reverse=True)
        if not counts or counts[0][0] == 0:
            raise PatchError("no called hit")
        if len(counts) > 1 and counts[0][0] < ratio * max(counts[1][0], 1):
            raise PatchError(f"no dominant hit: {[(hex(h), n) for n, h in counts[:4]]}")
        return counts[0][1]
    return find


def _style_mut(img):
    """gpui's Styled::style() for Div (&mut StyleRefinement): the one callee of ui_items_center,
    `mov rax, [rcx]; ...; mov rax, [rcx + 8]; mov rax, [rax + BOX]` (the Div's Interactivity at
    +8, its boxed base style at BOX). Returns (function, BOX). The same on 2.0.101321 and
    2.0.101652 (BOX 0x410); 2.0.101989's gpui moved the box to 0x448."""
    import re
    cache = img.__dict__.setdefault("_style_mut", {})
    if "v" in cache:
        return cache["v"]
    ic = pattern_copies(img, "ui_items_center")[0]
    calls = [int(x.op_str, 16) for x in img.disasm(*img.func_of(ic)) if x.mnemonic == "call" and x.op_str.startswith("0x")]
    if len(calls) < 1:
        raise PatchError("style_mut: ui_items_center calls nothing")
    f = calls[0]
    ins = img.disasm(f, f + 0x40)[:12]
    ops = [(x.mnemonic, x.op_str) for x in ins]
    box = None
    for k in range(len(ops) - 1):
        if ops[k] == ("mov", "rax, qword ptr [rcx + 8]"):
            m = re.match(r"^rax, qword ptr \[rax \+ (0x[0-9a-f]+)\]$", ops[k + 1][1])
            if ops[k + 1][0] == "mov" and m:
                box = int(m.group(1), 16)
            break
    if box is None or not 0x100 <= box < 0x1000 or ("mov", "rax, qword ptr [rcx]") not in ops[:3]:
        raise PatchError(f"style_mut: {f:#x} is not Div's style() ({ops[:8]})")
    cache["v"] = (f, box)
    return cache["v"]


def sym_ui_flex(img):
    """Div::flex(self) (display: Some(Flex), StyleRefinement +0x277 = 1) where the arena-checked
    copy the 2.0.101321 pattern describes is gone (2.0.101989): the small function that calls
    style() and stores that byte before moving the 0x88-byte Div out. StyleRefinement itself is
    unchanged there (every style() caller writes the same set of offsets on 2.0.101652 and
    2.0.101989, display 0x277 and flex direction 0x278 with the same values)."""
    helper = _style_mut(img)[0]
    hits = set()
    for c in _call_sites(img, helper):
        ins = img.disasm(c, c + 0x18)
        if len(ins) >= 4 and ins[1].mnemonic == "nop" and ins[2].mnemonic == "mov" \
                and ins[2].op_str == "byte ptr [rax + 0x277], 1" and ins[3].op_str == "r8d, 0x88":
            b, e = img.func_of(c)
            if e - b <= 0x60:
                hits.add(b)
    if not hits:
        raise PatchError("ui_flex: no style() caller stores display flex")
    # identical copies (one per caller crate) do the same: the most called one
    return max(sorted(hits), key=lambda f: len(_call_sites(img, f)))


def sym_rust_alloc(img):
    """__rust_alloc(size, align): what Div::new calls to box its Interactivity (`mov ecx, SIZE;
    mov edx, 8; call`). The runtime wraps it into alloc_or_oom's (align, size) where that wrapper
    is gone (2.0.101989)."""
    div = pattern_copies(img, "ui_div")[0]
    ins = img.disasm(*img.func_of(div))
    for k in range(2, len(ins)):
        if ins[k].mnemonic == "call" and ins[k - 1].op_str == "edx, 8" and ins[k - 2].op_str.startswith("ecx, 0x") \
                and ins[k].op_str.startswith("0x"):
            return int(ins[k].op_str, 16)
    raise PatchError("rust_alloc: Div::new's allocation not found")


def sym_click_hitbox_is_hovered(img):
    """Hitbox::is_hovered(&Hitbox: rcx, &Window: rdx) -> bool: `mov rcx, [rcx]`, the hitbox id
    looked up in the Window's hit test, a SmallVec<[HitboxId; 8]> (`cmp r8, 9`), with
    `cmp rcx, [r9 + r10]` in a loop. Of the functions with that shape, the most called (the same
    code on 2.0.101652 and 2.0.101989, only the Window offsets moved)."""
    import re
    sec = img.secs[".text"]
    data = bytes(img.data[sec.PointerToRawData:sec.PointerToRawData + sec.SizeOfRawData])
    cands = {}
    for m in re.finditer(rb"\x49\x83\xf8\x09", data):
        try:
            b, e = img.func_of(sec.VirtualAddress + m.start())
        except PatchError:
            continue
        if e - b > 0xc0 or b in cands:
            continue
        ops = [(x.mnemonic, x.op_str) for x in img.disasm(b, e)]
        if ("mov", "rcx, qword ptr [rcx]") in ops[:4] and \
                any(o == "cmp" and re.match(r"^rcx, qword ptr \[r\w+ \+ r\w+\]$", a) for o, a in ops):
            cands[b] = len(_call_sites(img, b))
    ranked = sorted(((n, f) for f, n in cands.items()), reverse=True)
    if not ranked or ranked[0][0] < 50 or (len(ranked) > 1 and ranked[1][0] * 2 > ranked[0][0]):
        raise PatchError(f"click_hitbox_is_hovered: {[(hex(f), n) for n, f in ranked[:3]]}")
    return ranked[0][1]


def _paint_svg(img):
    """(the function that paints an SVG, the wrapper to call it with 8 arguments or None): see sym_paint_svg."""
    import re, collections
    if "_paint_svg" in img.__dict__:
        return img.__dict__["_paint_svg"]
    calls = collections.Counter()
    for f in _location_funcs_any(img, _DESKTOP + "vendor/gpui-pre/src\\elements\\svg.rs"):
        b, e = img.func_of(f)
        calls.update(int(x.op_str, 16) for x in img.disasm(b, e) if x.mnemonic == "call" and x.op_str.startswith("0x"))
    inner = set()
    for t, n in calls.items():
        try:
            b, e = img.func_of(t)
        except PatchError:
            continue
        if b != t:
            continue
        ins = img.disasm(b, e)
        if any(re.search(r"\[rcx \+ 0x[4-7][0-9a-f]{3}\]", x.op_str) for x in ins[:40]):
            inner.add(b)
    inner = _one(inner, "paint_svg")
    ins = img.disasm(*img.func_of(inner))
    wrapper = None
    if any(x.mnemonic == "cmp" and re.match(r"^dword ptr \[\w+ \+ 8\], -1$", x.op_str) for x in ins):
        wrap = set()
        for c in _call_sites(img, inner):
            b, e = img.func_of(c)
            body = img.disasm(b, e)
            if e - b <= 0x80 and any(x.mnemonic == "mov" and x.op_str.endswith("], 0xffffffff") for x in body) \
                    and sum(x.mnemonic == "call" for x in body) == 1:
                wrap.add(b)
        wrapper = _one(wrap, "paint_svg (8-argument wrapper)")
    img.__dict__["_paint_svg"] = inner, wrapper
    return inner, wrapper


def sym_paint_svg(img):
    """Window::paint_svg(window, &bounds, path, svg, len, &transform, &color, cx) -> Result: the
    callee of elements/svg.rs that reads the window's scale factor (`[rcx + 0x43b4]` on
    2.0.101989, 0x57b4 from canary 2.0.102086 on). 2.0.101989's gpui gave it a 9th argument, an Option passed by reference before the colour (None: dword +8 =
    -1, `cmp dword [r + 8], -1`); there the 8-argument wrapper that passes None is taken (the
    small caller that stores the -1), so the runtime's call is the same on every build."""
    inner, wrapper = _paint_svg(img)
    return wrapper or inner   # no wrapper: 8 arguments (2.0.101321, 2.0.101652)


def _listener_fields(img):
    """gpui Interactivity's mouse-down listeners (a Vec {cap, ptr, len} of Box<dyn Fn>) and App's
    propagate_event byte, from code (as phxpatch _lx_listener_fields on Linux):
      app_propagate         `mov byte [app + P], 0` (stop propagation) in the listeners that call
                            Hitbox::is_hovered
      listeners_mouse_down  the inline Vec pushes (`mov r, [rX + V + 0x10]; cmp r, [rX + V]`) whose
                            closure (the vtable `lea` after it) reads the event's button
                            (`[rdx + 0x10]`) go to two Vecs, mouse-down and mouse-up; down is the lower.
    2.0.101652: 0x198 and 0x5f0 (the runtime's constants); 2.0.101989: 0x198 and 0x5f8."""
    import re, collections
    cache = img.__dict__.setdefault("_listener_fields", {})
    if "v" in cache:
        return cache["v"]
    H = sym_click_hitbox_is_hovered(img)
    stop = collections.Counter()
    for f in {img.func_of(c)[0] for c in _call_sites(img, H)}:
        b, e = img.func_of(f)
        if e - b > 0x400:
            continue
        for x in img.disasm(b, e):
            m = re.match(r"^byte ptr \[(r\w+) \+ (0x[0-9a-f]+)\], 0$", x.op_str)
            if x.mnemonic == "mov" and m and 0x400 <= int(m.group(2), 16) < 0x1000:
                stop[int(m.group(2), 16)] += 1
    if not stop:
        raise PatchError("listener fields: no stop_propagation store")
    (prop, n), *rest = stop.most_common(2)
    if n < 20 or (rest and rest[0][1] * 4 > n):
        raise PatchError(f"listener fields: propagate {stop.most_common(3)}")
    sec = img.secs[".text"]
    d = bytes(img.data[sec.PointerToRawData:sec.PointerToRawData + sec.SizeOfRawData])
    pat = re.compile(rb"[\x48\x4c]\x8b[\x80-\xbf](....)[\x48\x4c]\x3b[\x80-\xbf](....)", re.S)
    vecs = collections.Counter()
    moves = collections.defaultdict(set)
    for m in pat.finditer(d):
        a, b2 = int.from_bytes(m.group(1), "little"), int.from_bytes(m.group(2), "little")
        if a != b2 + 0x10 or not 0x100 <= b2 <= 0x400:
            continue
        site = sec.VirtualAddress + m.start()
        for x in img.disasm(site, site + 0x60):
            if x.mnemonic != "lea" or "rip +" not in x.op_str:
                continue
            v = rip_target(x)
            try:
                q = struct.unpack_from("<6Q", img.data, img.rva_to_off(v))
                fe = img.func_of(q[3] - img.base) if q[2] in (1, 2, 4, 8, 16) else None
            except (PatchError, struct.error, ValueError):
                fe = None
            if fe:
                head = img.disasm(fe[0], min(fe[1], fe[0] + 0x300))[:40]
                if any("byte ptr [rdx + 0x10]" in y.op_str for y in head):
                    vecs[b2] += 1
                elif all(any(y.mnemonic == "movss" and y.op_str.endswith(f"dword ptr {m_}") for y in head)
                         for m_ in ("[rdx]", "[rdx + 4]")) and H in _calls_in(img, *fe):
                    moves[b2].add(fe[0])
            break
    offs = sorted(o for o, k in vecs.items() if k >= 5)
    if len(offs) != 2 or offs[1] - offs[0] != 0x18:
        raise PatchError(f"listener fields: button Vecs {[(hex(o), k) for o, k in vecs.most_common(4)]}")
    cache["v"] = {"listeners_mouse_down": offs[0], "app_propagate": prop}
    # The mouse-move Vec, as on macOS (docs/mac-ui-abi.md): the hovered-listener closures that read
    # the event's position and no button are pushed to two Vecs 0x18 apart, move the lower one;
    # gpui keeps it at mouse-up + 0x30 (down, up, pressure, move). 0x1e0 on 2.0.101652 and
    # 2.0.101989 (a closure there is pushed to both 0x1e0 and 0x1f8).
    pairs = [v for v in moves if moves[v] & moves.get(v + 0x18, set())]
    if len(pairs) == 1 and pairs[0] == offs[0] + 0x48:
        cache["move"] = pairs[0]
    else:
        cache["move"] = PatchError(f"listener fields: mouse-move Vec {[hex(v) for v in sorted(pairs)]}, down {offs[0]:#x}")
    return cache["v"]


def _listener_mouse_move(img):
    _listener_fields(img)
    v = img._listener_fields["move"]
    if isinstance(v, PatchError):
        raise v
    return v


def _window_modifiers(img):
    """Window's modifier block (u32: Shift in its third byte), as gpui's Shift checks read it: the
    offset of `bt dword ptr [r + M], 0x10` (Shift), the same in every such check. 0x413e on
    2.0.101321 and 2.0.101652 (ui/click_actions.cpp reads Shift at M + 2), 0x43c8 on 2.0.101989."""
    import re, collections
    c = collections.Counter()
    for m in re.finditer(rb"\x0f\xba[\xa0-\xa7](....)\x10", _text_bytes(img), re.S):
        v = int.from_bytes(m.group(1), "little")
        if 0x2000 <= v < 0x10000:
            c[v] += 1
    if not c:
        raise PatchError("window modifiers: no Shift test")
    (off, n), *rest = c.most_common(2)
    if n < 5 or (rest and rest[0][1] * 4 > n):
        raise PatchError(f"window modifiers: {[(hex(o), k) for o, k in c.most_common(3)]}")
    return off


def _win_element_id(img):
    """Interactivity's element_id (Option<ElementId>, tag byte 0xff = None) on Windows, as
    _lx_element_id finds it on Linux: mana's Scroll gives its div the id "mana-scroll" when it has
    none, `call interactivity; cmp byte ptr [rax + X], 0xff`. 0x390 on 2.0.101321 and 2.0.101652,
    0x3c8 on 2.0.101989 (with the style box, 0x410 -> 0x448). The cmp must come right after the
    call, every such function must call the same accessor and read the same X, and X must be in the
    range the runtime takes (it writes 0x20 bytes there). A nop may sit between the two (the call's
    unwind boundary)."""
    import re
    offs, accessors = set(), set()
    for f, e in funcs_referencing(img, "mana-scroll"):
        prev = None
        for x in img.disasm(f, min(e, f + 0x200)):
            m = re.match(r"^byte ptr \[rax \+ (0x[0-9a-f]+)\], 0xff$", x.op_str)
            if x.mnemonic == "cmp" and m:
                if prev is None or prev.mnemonic != "call" or not prev.op_str.startswith("0x"):
                    raise PatchError(f"ui_element_id: {f:#x} tests [rax + {m.group(1)}] but not right after a call")
                offs.add(int(m.group(1), 16))
                accessors.add(int(prev.op_str, 16))
                break
            if x.mnemonic != "nop":
                prev = x
    if len(accessors) != 1:
        raise PatchError(f"ui_element_id: mana-scroll functions call accessors {sorted(map(hex, accessors))}")
    off = _one(offs, "ui_element_id (mana-scroll)")
    if not 0x100 <= off < 0x1000:
        raise PatchError(f"ui_element_id: {off:#x} out of range")
    return off


def _win_scroll_handle(img):
    """Interactivity's tracked_scroll_handle (Option<ScrollHandle>) on Windows, as _lx_scroll_handle finds
    it on Linux: gpui's prepaint for a scrolled div loads it from the Interactivity, its first argument
    (rcx, or the register rcx was moved to), then stores the bounds (`movups [R + 0x50], xmm`) and
    scroll_to_bottom (`mov byte [R + 0x6a], 0`) into that state. 0x458 on 2.0.101989, 2.0.102170 and
    canary 2.0.102219."""
    offs = set()
    for f in _lx_scan(img, rb"\xc6(?:[\x40-\x43\x45-\x47]|\x44\x24)\x6a\x00", max_into=0x100):
        this, loads, bounds = {"rcx"}, {}, None
        for x in _lx_body(img, f, 0x100):
            m = re.match(r"^byte ptr \[(r\w+) \+ 0x6a\], 0$", x.op_str)
            if x.mnemonic == "mov" and m:
                if m.group(1) == bounds and bounds in loads:
                    offs.add(loads[bounds])
                break
            m = re.match(r"^xmmword ptr \[(r\w+) \+ 0x50\], xmm\d+$", x.op_str)
            if x.mnemonic == "movups" and m:
                bounds = m.group(1)
            if x.mnemonic in ("cmp", "test"):
                continue   # changes no register
            to, _, source = x.op_str.partition(", ")
            copied = x.mnemonic == "mov" and source in this
            m = re.match(r"^qword ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$", source)
            off = int(m.group(2), 16) if x.mnemonic == "mov" and m and m.group(1) in this else 0
            this.discard(to)
            loads.pop(to, None)
            if copied:
                this.add(to)
            elif 0x200 <= off < 0x1000:
                loads[to] = off
    return _one(offs, "ui_scroll_handle (div prepaint)")


DERIVED_FIELDS["ui_scroll_handle"] = _win_scroll_handle


def _win_redraw(img):
    """How Cinder asks a GPUI window to draw again (native_page_request_redraw): GPUI's own
    "force update window" message, posted with the window's validation token as wParam. The window
    procedure takes WM_USER + 1..0x14 through a jump table, the ones in a bit mask only with the
    token (`lea eax, [r - 0x401]; cmp eax, 0x13; ...; mov e?x, MASK; bt e?x, eax`):
    2.0.101321 and 2.0.101652 compare it inline (`cmp rdx, [rcx + T]`, rcx the window's RcBox);
    2.0.101989 hands the window (RcBox + 0x10) to a function that compares it first
    (`cmp r9, [rcx + T]`) and has the jump table; the window is handed over with `add rcx, imm` or
    `lea rcx, [rcx + imm]`. The message is the one validated case that only draws: before its first
    branch, `mov r8b, 1` (force) and a direct call to the draw function, the one function the same
    code calls both forced and unforced (`xor r8d, r8d`, the paint path). {"ui_redraw_msg": 0x405 (0x404 on 2.0.101989),
    "ui_redraw_token": T from the RcBox (0x1ac8 on 2.0.101652, 0x1b20 on 2.0.101989)}."""
    cache = img.__dict__.setdefault("_win_redraw", {})
    if "v" not in cache:
        try:
            cache["v"] = _win_redraw_find(img)
        except PatchError as e:
            cache["v"] = e
    if isinstance(cache["v"], PatchError):
        raise cache["v"]
    return cache["v"]


def _win_redraw_find(img):
    import re
    tok = re.compile(r"^r[a-z0-9]+, qword ptr \[rcx \+ (0x[0-9a-f]+)\]$")

    def dispatch(ins, start):
        """(index of the bt, mask) after `lea eax, [r - 0x401]; cmp eax, 0x13` at or after start."""
        for k in range(start, len(ins) - 1):
            x = ins[k]
            if x.mnemonic == "lea" and re.match(r"^eax, \[r[a-z0-9]+ - 0x401\]$", x.op_str) and \
                    any(y.mnemonic == "cmp" and y.op_str == "eax, 0x13" for y in ins[k + 1:k + 3]):
                return k
        return None

    def table(ins, k):
        for j in range(k, min(len(ins) - 1, k + 16)):
            if ins[j].mnemonic == "lea" and ins[j + 1].mnemonic == "movsxd" and "rax*4" in ins[j + 1].op_str:
                jt = rip_target(ins[j])
                if jt is not None:
                    off = img.rva_to_off(jt)
                    return {0x401 + i: (jt + struct.unpack_from("<i", img.data, off + 4 * i)[0]) & 0xFFFFFFFF
                            for i in range(0x14)}
        return None

    w = sym_ui_gpui_wndproc(img)
    ins = img.disasm(*img.func_of(w))
    k = dispatch(ins, 0)
    if k is None:
        raise PatchError("redraw: no WM_USER dispatch in the window procedure")
    mask = None
    for j in range(k, min(len(ins) - 1, k + 8)):
        m = re.match(r"^(e[a-z]+), (0x[0-9a-f]+)$", ins[j].op_str)
        if ins[j].mnemonic == "mov" and m and ins[j + 1].mnemonic == "bt" and ins[j + 1].op_str == f"{m.group(1)}, eax":
            mask, k = int(m.group(2), 16), j + 1
            break
    if mask is None:
        raise PatchError("redraw: no validated-message mask")
    token = cases = None
    base, owner = 0, ins
    for j in range(k + 1, min(len(ins), k + 12)):
        x = ins[j]
        m = tok.match(x.op_str)
        if x.mnemonic == "cmp" and m:                                   # checked inline
            token, cases = int(m.group(1), 16), table(ins, j)
            break
        # the window handed to the callee: `add rcx, imm` or `lea rcx, [rcx + imm]`
        a = re.match(r"^rcx, (0x[0-9a-f]+)$", x.op_str) if x.mnemonic == "add" else \
            re.match(r"^rcx, \[rcx \+ (0x[0-9a-f]+)\]$", x.op_str) if x.mnemonic == "lea" else None
        if a:
            base = int(a.group(1), 16)
        if x.mnemonic == "call" and x.op_str.startswith("0x"):         # checked in a callee
            h = img.disasm(*img.func_of(int(x.op_str, 16)))
            for i, y in enumerate(h[:16]):
                m = tok.match(y.op_str)
                if y.mnemonic == "cmp" and m and y.op_str.startswith("r9, "):
                    hk = dispatch(h, i)
                    if hk is not None:
                        token, cases, owner = base + int(m.group(1), 16), table(h, hk), h
                    break
            break
    if token is None or not cases:
        raise PatchError("redraw: no window token check before the message cases")
    # The draw function: the one function the cases' function calls both forced (`mov r8b, 1`) and
    # unforced (`xor r8d, r8d`, the paint path), r8 set within the 4 instructions before the call
    # and after any earlier call or branch; the force-draw case must call that one.
    def r8_at(i):
        for y in reversed(owner[max(0, i - 4):i]):
            if y.mnemonic == "call" or y.mnemonic.startswith("j") or y.mnemonic.startswith("ret"):
                return None
            if re.match(r"^r8[bdw]?, ", y.op_str):
                return (y.mnemonic, y.op_str)
        return None

    plain, forced_calls = set(), set()
    for i, x in enumerate(owner):
        if x.mnemonic == "call" and x.op_str.startswith("0x"):
            r8 = r8_at(i)
            if r8 == ("xor", "r8d, r8d"):
                plain.add(int(x.op_str, 16))
            elif r8 == ("mov", "r8b, 1"):
                forced_calls.add(int(x.op_str, 16))
    draw = _one(plain & forced_calls, "redraw: draw function (called forced and unforced)")
    draws = []
    for msg, at in cases.items():
        if not mask >> (msg - 0x401) & 1:
            continue
        head = []
        for y in img.disasm(at, at + 0x20)[:5]:
            if y.mnemonic.startswith("j") or y.mnemonic.startswith("ret"):
                break
            head.append(y)
        forced = False
        for y in head:
            if y.mnemonic == "mov" and y.op_str == "r8b, 1":
                forced = True
            elif y.mnemonic == "call":
                if forced and y.op_str.startswith("0x") and int(y.op_str, 16) == draw:
                    draws.append(msg)
                break
    msg = _one(set(draws), "ui_redraw_msg (force-draw case)")
    if not 0x1000 <= token < 0x10000:
        raise PatchError(f"redraw: token offset {token:#x} out of range")
    return {"ui_redraw_msg": msg, "ui_redraw_token": token}


# Windows fields for the element trees and plugin clicks (ui/native_page.cpp, ui/click_actions.cpp);
# Linux reads the same names from linux_fields.
DERIVED_FIELDS.update(_win_widget_fields())
DERIVED_FIELDS.update({
    "ui_style_box": lambda img: _style_mut(img)[1],
    "ui_element_id": _win_element_id,
    "ui_redraw_msg": lambda img: _win_redraw(img)["ui_redraw_msg"],
    "ui_redraw_token": lambda img: _win_redraw(img)["ui_redraw_token"],
    "listeners_mouse_down": lambda img: _listener_fields(img)["listeners_mouse_down"],
    "app_propagate": lambda img: _listener_fields(img)["app_propagate"],
    "listeners_mouse_move": _listener_mouse_move,
    "window_modifiers": _window_modifiers,
    "window_content_masks": _window_content_masks,
    "window_view_stack": _window_view_stack,
    "spotify_poll_state": lambda img: _spotify_poll(img)[1],
    "idle_timer_ms": lambda img: _idle_timer(img)["off"],
    "text_run_size": _text_run_size,
    "text_paint_app": _text_paint_app,
    "render_image_shift": lambda img: _render_image_shift(img),   # defined with paint_image's check
})


_THEME_RS = _DESKTOP + "mana-gpui/src\\theme.rs"
_PALETTE_RS = _DESKTOP + "mana-gpui/src\\palette.rs"


def _reads_args(ins):
    """The argument registers (rcx, rdx, r8, r9) a function reads up to its first call or jump."""
    args, written, read = {"rcx", "rdx", "r8", "r9"}, set(), set()
    names = {n: a for a in args for n in ([a, a + "d", a + "w", a + "b"] if a[1:].isdigit() else
                                          [a, "e" + a[1:], a[1:], a[1] + "l", a[1] + "h"])}
    for x in ins:
        dst, comma, src = x.op_str.partition(", ")
        whole = x.mnemonic in ("mov", "lea", "movzx", "movsxd") and "[" not in dst or x.mnemonic == "xor" and dst == src
        used = src if whole and x.mnemonic != "xor" else "" if whole else x.op_str
        read |= {names[w] for w in re.findall(r"\w+", used) if w in names} - written
        if whole and dst in names:
            written.add(names[dst])
        if x.mnemonic == "call" or x.mnemonic.startswith("j"):
            break
    return read


def _win_themes(img):
    """Themes (runtime/ui/themes.cpp, docs/themes-research.md) on Windows: {symbol: rva, "id": offset}.
    Anchor: ManaTheme's setters, the functions over 0x300 bytes with a panic Location in mana-gpui's
    theme.rs (8 on every build so far; the smallest has 0x7e0 bytes on canary 2.0.102220). Each copies
    the theme, changes one field and then runs
    resolve -> set_global -> rebuild derived styles -> per-window themes -> app-wide redraw. All have to
    agree, and each function has to look like what themes.cpp calls it as:
      theme_current(app) -> &ManaTheme          theme.rs' one small function; the live table's handle
                                                is at +0x10 (tag) and +0x18 of what it returns
      theme_resolve(out, theme)                 the setters' callee that calls a palette.rs function
      theme_rebuild_derived(app)                two calls before the redraw. It begins with
                                                theme_current(app) and turns the live table's colours
                                                into the ones kept outside it (18 on 2.0.101321, 6 on
                                                2.0.101989, where its pattern and strings are gone)
      app_refresh_windows(app)                  the redraw's one callee that nothing else calls
      theme_builtin(id: u8) -> &ThemeDef        what a setter starts from when there is no theme yet, called
                                                with 0; the setter then takes the result's +0x60 and
                                                the byte at ID
    That call also gives the ThemeDef: its colour table at +0x60, as themes.cpp has it, and its built-in
    id at ID, right behind the table (0xc24; 0xc54 from 2.0.102086 on, with 12 more colours)."""
    cache = img.__dict__.setdefault("_win_themes", {})
    if "error" in cache:
        raise PatchError(cache["error"])
    if not cache:
        try:
            cache.update(_win_themes_find(img))
        except PatchError as e:
            cache["error"] = str(e)
            raise
    return cache


def _win_themes_find(img):
    def body(f):
        return img.disasm(*img.func_of(f))

    def starts(f):
        try:
            return img.func_of(f)[0] == f
        except PatchError:
            return False

    size = {f: img.func_of(f)[1] - f for f in _location_funcs_any(img, _THEME_RS)}
    setters = sorted(f for f in size if size[f] > 0x300)
    if len(setters) < 4:
        raise PatchError(f"themes: expected at least 4 theme setters, found {len(setters)}")
    code = {f: body(f) for f in setters}
    calls = {f: [int(x.op_str, 16) for x in code[f] if x.mnemonic == "call" and x.op_str.startswith("0x")] for f in setters}
    common = {t for t in set.intersection(*map(set, calls.values())) if starts(t)}
    redraw = _one({b for b, _ in funcs_referencing(img, "mana-gpui: app-wide redraw")} & common, "themes: the app-wide redraw")
    before = {tuple(c[:c.index(redraw)][-3:]) for c in calls.values()}
    if len(before) != 1 or len(next(iter(before))) != 3:
        raise PatchError(f"themes: the setters do not end alike ({len(before)} ways)")
    rebuild = next(iter(before))[1]
    current = _one([f for f in size if size[f] <= 0x300], "theme_current: theme.rs' one small function")
    if _reads_args(body(current)) != {"rcx"}:
        raise PatchError(f"theme_current: {current:#x} does not take (app)")

    ins = body(rebuild)
    ops = {x.op_str for x in ins}
    first = next((x.op_str for x in ins if x.mnemonic == "call"), None)
    if first != hex(current) or not _reads_args(ins) <= {"rcx"} or any(
            re.match(r"(rcx|ecx|cx|cl),", x.op_str) for x in ins[:next(k for k, x in enumerate(ins) if x.mnemonic == "call")]):
        raise PatchError(f"theme_rebuild_derived: {rebuild:#x} does not begin with theme_current(app)")
    handle = {f"qword ptr [rax + {o:#x}]" for o in (0x10, 0x18)}
    if not handle <= {o.split(", ", 1)[-1] for o in ops}:
        # canary 2.0.102220: it hands the theme to a function that copies it, which reads the handle
        at = [k for k, x in enumerate(ins) if x.mnemonic == "call"][:2]
        given = [(x.mnemonic, x.op_str) for x in ins[at[0] + 1:at[-1]]]
        copy = int(ins[at[-1]].op_str, 16) if ("mov", "rdx, rax") in given and ins[at[-1]].op_str.startswith("0x") else None
        ops = {x.op_str.replace("[rdx", "[rax") for x in body(copy)} if copy is not None and starts(copy) else set()
    if not handle <= {o.split(", ", 1)[-1] for o in ops}:
        raise PatchError(f"theme_rebuild_derived: {rebuild:#x} does not read the live colour table's handle")

    palette = _location_funcs_any(img, _PALETTE_RS)
    resolve = _one([t for t in common if palette & set(_calls_in(img, *img.func_of(t)))], "theme_resolve")
    if _reads_args(body(resolve)) != {"rcx", "rdx"}:
        raise PatchError(f"theme_resolve: {resolve:#x} does not take (out, theme)")
    refresh = _one([t for t in set(_calls_in(img, *img.func_of(redraw))) if starts(t) and len(_call_sites(img, t)) == 1],
                   "app_refresh_windows")
    if _reads_args(body(refresh)) != {"rcx"}:
        raise PatchError(f"app_refresh_windows: {refresh:#x} does not take (app)")

    defaults = set()      # (builtin, where the table is in what it returns, where the id is)
    for f in setters:
        for k, x in enumerate(code[f]):
            if x.mnemonic != "call" or k == 0 or code[f][k - 1].op_str != "ecx, ecx" or code[f][k - 1].mnemonic != "xor":
                continue
            nxt = [(y.mnemonic, y.op_str) for y in code[f][k + 1:k + 6] if y.mnemonic != "nop"]
            table = next((m[1] for op, o in nxt if op == "add" and (m := re.match(r"rax, (0x[0-9a-f]+)$", o))), None)
            ident = next((m[1] for op, o in nxt if op == "movzx" and (m := re.match(r"ecx, byte ptr \[rdx \+ (0x[0-9a-f]+)\]$", o))), None)
            if ("mov", "rdx, rax") in nxt and table and ident and x.op_str.startswith("0x"):
                defaults.add((f, int(x.op_str, 16), int(table, 16), int(ident, 16)))
    if len(defaults) != len(setters) or len({d[1:] for d in defaults}) != 1:
        raise PatchError(f"theme_builtin: expected one default theme in each of {len(setters)} setters, found {len(defaults)}")
    _, builtin, table, ident = defaults.pop()
    ops = [(x.mnemonic, x.op_str) for x in body(builtin)] if starts(builtin) else []
    stride = _one([int(o.split(", ")[-1], 16) for m, o in ops if m == "imul" and o.count(",") == 2], "theme_builtin: the size of a ThemeDef")
    if len(ops) > 24 or ("mov", "ebx, ecx") not in ops or ("movzx", "eax, bl") not in ops:
        raise PatchError(f"theme_builtin: {builtin:#x} does not take a u8 id")
    colours = _theme_colour_count(img)
    if table != 0x60 or not table + 4 * colours <= ident < stride:
        raise PatchError(f"theme_builtin: a ThemeDef of {stride:#x} bytes with {colours} colours at {table:#x} and the id at {ident:#x}")
    return {"theme_current": current, "theme_resolve": resolve, "theme_rebuild_derived": rebuild,
            "app_refresh_windows": refresh, "theme_builtin": builtin, "id": ident}


def _theme_colour_count(img):
    """How many colours the built-in theme file names: the entries of a colour table, as
    themes.cpp's read_tokens counts them."""
    o = img.rva_to_off(_theme_tokens_json(img))
    m = re.search(rb'"colors"\s*:\s*\{(.*?)\}', bytes(img.data[o:o + 0x20000]), re.S)
    names = re.findall(rb'"([^"]+)"\s*:\s*"', m[1]) if m else []
    if len(names) < 100 or names != sorted(names):
        raise PatchError(f"the theme file's colours are not readable ({len(names)})")
    return len(names)


def _check_theme(name):
    """Only what the theme setters use counts as `name`, however it was found: themes.cpp calls these and
    writes into what they return, and a short pattern alone could fit another function."""
    def check(img, rva):
        want = _win_themes(img)[name]
        if rva != want:
            raise PatchError(f"{name}: {rva:#x} is not the one the theme setters use ({want:#x})")
    return check


_THEME_NAMES = ("theme_current", "theme_resolve", "theme_rebuild_derived", "app_refresh_windows", "theme_builtin")
DERIVED_FIELDS["theme_def_id"] = lambda img: _win_themes(img)["id"]
NATIVE_FALLBACKS = {
    # the setters say which they are, whatever Discord changes inside them
    **{name: (lambda name: lambda img: _win_themes(img)[name])(name) for name in _THEME_NAMES},
    "shown_notice_clear": sym_shown_notice_clear,
    "composer_render": sym_composer_render,
    "shown_notice_render_ret": sym_shown_notice_render_ret,
    "message_notice_new": sym_message_notice_new,
    "shown_notice_dismiss_click": sym_shown_notice_dismiss_click,
    "channel_list_item": sym_channel_list_item,
    "channel_list_label": sym_channel_list_label,
    "menu_emoji_build": sym_menu_emoji_build,
    "emoji_query": sym_emoji_query,
    "voice_name_leaf": _voice_name_form("voice_name_leaf", False),
    "voice_user_row": lambda img: _voice_names(img)["row"],
    "role_text_color": _voice_name_form("role_text_color", False),
    "member_row_a": lambda img: _member_rows(img)["a"],
    "member_row_b": lambda img: _member_rows(img)["b"],
    "member_row_c": lambda img: _member_rows(img)["c"],
    "header_time_build": sym_header_time_build,
    "header_author_name": sym_header_author_name,
    "dm_row_render": sym_dm_row_render,
    "reply_quote": sym_reply_quote,
    "smolstr_new": _dominant_copy("smolstr_new"),
    "smol_str_new": _dominant_copy("smol_str_new"),
    "ui_child_div": sym_ui_child_div,
    "ui_flex": sym_ui_flex,
    "click_hitbox_is_hovered": sym_click_hitbox_is_hovered,
    "paint_svg": sym_paint_svg,
    "ui_div_into_any": sym_ui_div_into_any,
    "ui_deferred_into_any": sym_ui_deferred_into_any,
    "ui_gpui_wndproc": sym_ui_gpui_wndproc,
    "ui_select_label": _either(lambda img: _select_setters(img)["label"], _key(_win_select, "label")),
    "ui_select_value": _either(lambda img: _select_setters(img)["value"], _key(_win_select, "value")),
    "ui_select_options": _either(lambda img: _select_setters(img)["options"], _key(_win_select, "options")),
    # 2.0.101989: Button and Select grew (0x360, 0x478 bytes) and Button's label moved
    "ui_button_new": sym_ui_button_new,
    "ui_child_button": sym_ui_child_button,
    "ui_select_option_new": _key(_win_select, "option_new"),
    "ui_select_into_any": _key(_win_select, "into_any"),
    "ui_text_input_placeholder": sym_ui_text_input_placeholder,
    "ui_switch_new": sym_ui_switch_new,
    "ui_select_new": _either(sym_ui_select_new, _key(_win_select, "new")),
    "ui_switch_row": sym_ui_switch_row,
    "ui_spacing": sym_ui_spacing,
    "ui_child_text_input": sym_ui_child_text_input,
    "workspace_lookup": sym_workspace_lookup,
    "ui_field_state_new": sym_ui_field_state_new,
    "ui_field_state_text": sym_ui_field_state_text,
    "ui_field_set_value_call": sym_ui_field_set_value_call,
    "ui_update_entity": sym_ui_update_entity,
    **{name: _ui_site(name) for name in _UI_SITES},
    "entity_read_rich_text": sym_entity_read_rich_text,
    "rich_text_set_text": sym_rich_text_set_text,
    "reset_composer": sym_reset_composer,
    # nav menus on builds the 2.0.101321 patterns no longer fit (2.0.101652)
    "menu_user_collect": sym_menu_user_collect_any,
    # 2.0.101989: the user menu built from a list of item kinds, and the profile "..." menu
    "menu_user_build": lambda img: _user_menu_kinds(img)["build"],
    "menu_profile_actions_build": sym_menu_profile_actions_build,
    "menu_finish": sym_menu_finish,
    # the server, group DM and channel menus where their patterns no longer fit (2.0.102168): by their ids
    "menu_guild_build": lambda img: _menu_fn(img, "menu_guild_build"),
    "menu_gdm_build": lambda img: _menu_fn(img, "menu_gdm_build"),
    "menu_channel_build": lambda img: _menu_fn(img, "menu_channel_build"),
    "menu_guild_finish": sym_menu_guild_finish,
    "menu_guild_click": sym_menu_guild_click,
    "menu_guild_item_new": sym_menu_guild_item_new,
    "menu_chain_item_new": lambda img: _chain_fns(img)["item_new"],
    "menu_chain_icon": lambda img: _chain_fns(img)["icon"],
    "menu_chain_push": lambda img: _chain_fns(img)["push"],
    "menu_chain_set_click": lambda img: _chain_fns(img)["set_click"],
    "menu_role_item": lambda img: _role_fns(img)["item"],
    "menu_role_open": lambda img: _role_fns(img)["open"],
    "rtc_panel_text": sym_rtc_panel_text,
    "hover_bar_render": sym_hover_bar_render,
    "char_counter_render": sym_char_counter_render,
    "dm_order_update": sym_dm_order_update,
    "profile_roles_count": sym_profile_roles_count,
    "profile_roles_section": sym_profile_roles_section,
    "spotify_auto_pause_poll": lambda img: _spotify_poll(img)[0],
    "dm_order_rebuild": lambda img: _dm_order(img)["rebuild"],
    "dm_sort_key": lambda img: _dm_order(img)["key"],
    "composer_plus_clicked": sym_composer_plus_clicked,
    "volume_to_slider_position": sym_volume_to_slider_position,
}


# A user's profile as Phoenix's request (its kind 2), what ui/nav_menus.cpp's ProfileRequest is: {field: offset}.
# The request is an enum of 0x68 bytes; the kinds with more in them use the rest.
_PROFILE_FIELDS = {"server?": 8, "server": 0x10, "channel?": 0x18, "channel": 0x20, "from": 0x28, "from len": 0x30,
                   "user": 0x38, "flag": 0x40}


def _switch_of_kinds(img, ins):
    """(index of `sub R, 2`, the address its jump table has for kind 2) of a function that switches on a
    request's kind (kinds from 2; anything below is number 10), or None."""
    import re
    import struct
    for i, y in enumerate(ins):
        r = re.fullmatch(r"(\w+), 2", y.op_str) if y.mnemonic == "sub" else None
        near = ins[i + 1:i + 12] if r else []
        if not any(z.mnemonic == "cmovae" for z in near[:4]) or not any(z.op_str.endswith((", 0xa", "0xa")) for z in near[:2]):
            continue
        for k, z in enumerate(near):
            m = re.fullmatch(r"\w+, dword ptr \[(\w+) \+ \w+\*4\]", z.op_str) if z.mnemonic == "movsxd" else None
            lea = [x for x in near[:k] if m and x.mnemonic == "lea" and x.op_str.startswith(m[1] + ", [rip ")]
            if lea:
                at = re.search(r"rip ([+-]) (\w+)", lea[-1].op_str)
                table = lea[-1].address + lea[-1].size + int(at[1] + at[2], 0)
                off = img.rva_to_off(table)
                return i, table + struct.unpack("<i", bytes(img.data[off:off + 4]))[0]
    return None


def _check_profile_request(img, f):
    """Refuses user_profile_open unless Phoenix's own code shows the request Cinder makes: f copies 0x68 bytes;
    every caller that copies any kind (two on canary 2.0.102219) copies kind 2 as
    _PROFILE_FIELDS; and the one function that reads the kinds hands on (app, user, server?, server,
    channel?, channel, from, from len) from those fields, after a look at the flag."""
    import re
    F, at = _PROFILE_FIELDS, {v: k for k, v in _PROFILE_FIELDS.items()}

    def code(a):
        return list(img.disasm(*img.func_of(a)))

    own = [f"{y.mnemonic} {y.op_str}" for y in code(f)]
    words = any(a == "mov ecx, 0xd" for a in own) and any(a.startswith("rep movsq ") for a in own)
    octets = any(a in ("push 0x68", "mov ecx, 0x68") for a in own) and any(a.startswith("rep movsb ") for a in own)
    if words == octets:
        raise Refused("user_profile_open: its request isn't 0x68 bytes")

    def kind_2(ins, start):
        k = next((k for k, y in enumerate(ins) if y.address == start), None)
        return ins[k:k + 40] if k is not None else []

    copies = set()
    for c in {img.func_of(s)[0] for s in _call_sites(img, f)}:
        ins = code(c)
        sw = _switch_of_kinds(img, ins)
        if not sw:
            continue
        tag = [m[1] for y in ins[:sw[0]] if (m := re.fullmatch(r"\w+, qword ptr \[(\w+)\]", y.op_str)) and y.mnemonic == "mov"]
        read, two = set(), False
        for y in kind_2(ins, sw[1]):
            if y.mnemonic == "jmp":
                break
            m = re.fullmatch(r"\w+, (\w+) ptr \[(\w+) \+ (\w+)\]", y.op_str)
            # the one the kind was read from, or a copy of its address
            if m and y.mnemonic in ("mov", "movups") and m[2] not in ("rbp", "rsp"):
                read.add((m[1], int(m[3], 0)))
            two = two or (y.mnemonic == "mov" and re.fullmatch(r"qword ptr \[.*\], 2", y.op_str) is not None)
        want = {("qword", F[n]) for n in F if n not in ("from", "from len", "flag")} | {("xmmword", F["from"]), ("byte", F["flag"])}
        if not tag or not two or read != want:
            raise Refused(f"user_profile_open: a user's profile request is copied as {sorted(read)}")
        copies.add(c)
    if not copies:
        raise Refused("user_profile_open: no caller copies any kind of request")

    readers = 0
    ten = rb"(?:[\xb8-\xbf]\x0a\x00\x00\x00|\x6a\x0a[\x58-\x5f])"
    for m in re.finditer(rb"\x48\x83[\xe8-\xef]\x02" + ten + rb"[\x48-\x4d]\x0f\x43", _text_bytes(img)):
        try:
            c = img.func_of(img.text_rva + m.start())[0]
        except PatchError:
            continue
        ins = code(c)
        sw = _switch_of_kinds(img, ins)
        base = [int(x[1], 0) for y in ins[:sw[0]] if (x := re.fullmatch(r"\w+, qword ptr \[rbp \+ (\w+)\]", y.op_str))] if sw else []
        if c in copies or not base:
            continue                                 # drops and copies take the kind from the request's address
        reg, stack, flag = {}, {}, False
        for y in kind_2(ins, sw[1]):
            if y.mnemonic == "call":
                break
            load = re.fullmatch(r"(\w+), qword ptr \[rbp \+ (\w+)\]", y.op_str)
            store = re.fullmatch(r"qword ptr \[rsp \+ (\w+)\], (\w+)", y.op_str)
            move = re.fullmatch(r"(\w+), (\w+)", y.op_str)
            if y.mnemonic == "cmp":
                flag = y.op_str == f"byte ptr [rbp + {base[-1] + F['flag']:#x}], 0"
            elif y.mnemonic == "mov" and load:
                reg[load[1]] = at.get(int(load[2], 0) - base[-1])
            elif y.mnemonic == "mov" and store:
                stack[int(store[1], 0)] = reg.get(store[2])
            elif y.mnemonic == "mov" and move:
                reg[move[1]] = reg.get(move[2])
        said = [reg.get(r) for r in ("rdx", "r8", "r9")] + [stack.get(o) for o in (0x20, 0x28, 0x30, 0x38)]
        if not flag or said != ["user", "server?", "server", "channel?", "channel", "from", "from len"]:
            raise Refused(f"user_profile_open: a user's profile request is read as {said}")
        readers += 1
    if readers != 1:
        raise Refused(f"user_profile_open: {readers} functions read the request, not 1")


# {symbol found by pattern: a check of its code that refuses it}
NATIVE_CHECKS = {"user_profile_open": _check_profile_request, "menu_emoji_build": _check_emoji_menu_build}
# Found by their scan alone: their patterns also fit functions that do something else. What the scan
# doesn't find is refused, so the anchor rules don't stand in for it either.
SCAN_ONLY = {"voice_name_leaf", "voice_user_row", "role_text_color"}


def _native_symbols():
    """Phoenix functions used by the native settings pages and themes, found by pattern, else by
    their scan in NATIVE_FALLBACKS."""
    def locate(name):
        def find(img):
            if name in SCAN_ONLY:
                try:
                    return NATIVE_FALLBACKS[name](img)
                except Absent:
                    raise
                except PatchError as e:
                    raise Refused(str(e)) from None   # or symbols() would ask the anchor rules
            try:
                at = pattern_copies(img, name)[0]
                if name in NATIVE_CHECKS:
                    NATIVE_CHECKS[name](img, at)
                return at
            except Refused:
                raise
            except PatchError as e:
                if name not in NATIVE_FALLBACKS:
                    raise
                try:
                    return NATIVE_FALLBACKS[name](img)
                except PatchError as e2:
                    # A scan's refusal stays one: symbols() then tries no anchor rules either.
                    raise (Refused if isinstance(e2, Refused) else PatchError)(f"{e}; scan: {e2}")
        return find
    return [(name, locate(name), "discord.exe") for name in PATTERNS if name not in FAST_PATTERNS]


def _fast(name, slow):
    """A symbol with its own finder (a code scan, slow on a 300 MB exe) that also has a pattern.
    On the exe the patterns were generated from (GENERATED_FOR), where pattern and scan were
    checked to agree, the pattern alone is used. On any other build the scan decides: a short
    pattern could fit a different function once Discord changes, and these are hook targets.
    A disagreement is printed so the patterns get regenerated."""
    def find(img):
        if name not in FAST_PATTERNS:
            return slow(img)
        if PATTERNS_EXE_SHA and image_sha256(img) == PATTERNS_EXE_SHA:
            try:
                return pattern_copies(img, name)[0]
            except PatchError:
                pass
        found = slow(img)
        try:
            fast = pattern_copies(img, name)
            if found not in fast:
                print(f"[{name}] pattern points at {fast[0]:#x}, scan found {found:#x}: patterns are stale")
        except PatchError:
            pass
        return found
    return find


SYMBOLS = [(name, _fast(name, fn), file) for name, fn, file in SYMBOLS]
# gpui's ScrollHandle::new(): the same instructions as on Linux, and it takes nothing.
SYMBOLS.append(("scroll_handle_new", lambda img: _lx_scroll_handle_new(img), "discord.exe"))


SYMBOLS += _native_symbols()


def _theme_tokens_json(img):
    """Phoenix's built-in theme file (Mana JSON, embedded in .rdata): the "colors" keys of its
    themes, sorted, are the colour token names, and a token's index in the live colour table is
    its position in that order. The runtime reads the names from here on each build."""
    hits = img.strings('"generated": "mana-gpui/tools/gen_tokens.py')
    if len(hits) != 1:
        raise PatchError(f"theme file marker found {len(hits)} times")
    off = img.rva_to_off(hits[0])
    start = bytes(img.data[off - 256:off]).rfind(b"{")
    if start < 0:
        raise PatchError("theme file start not found")
    return hits[0] - 256 + start


SYMBOLS.append(("theme_tokens_json", _theme_tokens_json, "discord.exe"))
# Not a function: the return address of the notice renderer's shown_notice_get call.
SYMBOLS.append(("shown_notice_render_ret", sym_shown_notice_render_ret, "discord.exe"))
# The chat pane's Edit and Reply commands (52 look alike: found by what their closures call).
SYMBOLS.append(("click_msg_edit_handler", lambda img: _click_handlers(img)["edit"], "discord.exe"))
SYMBOLS.append(("click_msg_reply_handler", lambda img: _click_handlers(img)["reply"], "discord.exe"))
# Only a field anchor (fields.py pane_composer): the function that clears the message box.
SYMBOLS.append(("reset_composer", sym_reset_composer, "discord.exe"))
# Opening a channel or message through Phoenix's discord:// handler (NavigationRouter, ui/navigate.cpp).
SYMBOLS.append(("deep_link_open", sym_deep_link_open, "discord.exe"))
# The DM list's declared row heights (ui/dm_row.cpp)
SYMBOLS.append(("dm_list_keys", sym_dm_list_keys, "discord.exe"))
SYMBOLS.append(("dm_list_heights", sym_dm_list_heights, "discord.exe"))
# Enter and the arrow keys in the message box's picker (runtime/ui/composer.cpp).
SYMBOLS.append(("picker_enter", lambda img: _picker(img)["enter"], "discord.exe"))
SYMBOLS.append(("picker_move", lambda img: _picker(img)["move"], "discord.exe"))
# Elements above a message's text (runtime/ui/message_top.cpp); without them the elements stay
# under the message (MessageAccessories).
SYMBOLS.append(("msg_text_build", sym_msg_text_build, "discord.exe"))
for _name in ("new_node", "add_cached", "keyed_element"):
    SYMBOLS.append(("ui_node_" + _name, (lambda n: lambda img: _node_api(img)[n])(_name), "discord.exe"))
# The settings footer's element site (ui_inject.cpp's "settings-footer" slot). Not in the pattern
# set (gen_native_patterns FUNCS): found by its scan, like on Linux.
_OWN_SITES = {"ui_site_rail_item": sym_ui_site_rail_item, "ui_site_chatbar_send": sym_ui_site_chatbar_send}
SYMBOLS = [(name, _OWN_SITES.get(name, fn), file) for name, fn, file in SYMBOLS]
SYMBOLS.append(("ui_site_settings_footer", sym_ui_site_settings_footer, "discord.exe"))
SYMBOLS.append(("ui_site_channel_toolbar", sym_ui_site_channel_toolbar, "discord.exe"))


def _rail_render_args(img, f, at):
    """(view, cx): which arguments of the server list's render (1 = rcx ... 4 = r9) are the RailView, whose list at `at` it
    uses, and the Context, whose first pointer, the App, goes into its first call. Read from the code, as the count of
    arguments on the stack is the same with one less."""
    import re
    low = {"rcx": 1, "rdx": 2, "r8": 3, "r9": 4}
    holds, slots, views, cx = dict(low), {}, set(), None
    ins = list(img.disasm(*img.func_of(f)))
    for x, y in zip(ins, [*ins[1:], None]):
        to, _, src = x.op_str.partition(", ")
        for r in re.findall(rf"\[(r\w+) \+ {at:#x}\]$", x.op_str):
            if r in holds:
                views.add(holds[r])
        app = re.match(r"^qword ptr \[(r\w+)\]$", src)
        if cx is None and x.mnemonic == "mov" and to == "rcx" and app and app[1] in holds and y is not None and y.mnemonic == "call":
            cx = holds[app[1]]
        slot, from_slot = re.match(r"^qword ptr \[(rbp \+ 0x[0-9a-f]+)\]$", to), re.match(r"^qword ptr \[(rbp \+ 0x[0-9a-f]+)\]$", src)
        value = holds.get(src) if x.mnemonic == "mov" else None
        if x.mnemonic == "mov" and from_slot:
            value = slots.get(from_slot[1])
        if x.mnemonic == "call":
            # the stack probe of a large frame (`mov eax, size; call`) leaves the arguments alone
            if y is None or (y.mnemonic, y.op_str) != ("sub", "rsp, rax"):
                for r in low:
                    holds.pop(r, None)
        elif x.mnemonic not in ("cmp", "test", "push"):
            if slot:
                slots.pop(slot[1], None)
                if value:
                    slots[slot[1]] = value
            else:
                wide = {"e" + r[1:]: r for r in holds if not r[1].isdigit()} | {r + "d": r for r in holds if r[1].isdigit()}
                holds.pop(wide.get(to, to), None)
                if value:
                    holds[to] = value
    if len(views) != 1 or cx is None:
        raise PatchError(f"the server list's render: its view is argument {sorted(views)}, its context {cx}")
    return views.pop(), cx


def _rail(img):
    """The server list's own list, whose items keep the height they were measured with (runtime/ui/rail_heights.cpp).
    The same code as on Linux (scanner/src/finders/rail.rs):

      render      RailView's render: the one function with "rail-list" and "rail-scroll".
      direct      False: (out, RailView, window, cx). True: (RailView, window, cx), and it returns what it made (canary
                  2.0.102307). With one shape taken for the other, the runtime would use the window as the RailView.
      remeasure   gpui's ListState::remeasure(&self), which forgets every height. The function with
                  "rail-measured-density" calls it when the density setting changed: `lea rcx, [RailView + a]; call`,
                  there `add rcx, b; jmp`.
      list        a + b, the ListState in the RailView: a pointer to {counts, RefCell flag +0x10, state}."""
    import re
    got = img.__dict__.get("_rail_found")
    if got is not None:
        return got

    def head(rva, size):
        return list(img.disasm(rva, rva + size))

    def remeasure(f):
        """(function, b) if f is that thunk and ends where the RefCell is checked first."""
        ins = head(f, 0x10)
        m = ins and ins[0].mnemonic == "add" and re.match(r"^rcx, (0x[0-9a-f]+|\d+)$", ins[0].op_str)
        if not m or len(ins) < 2:
            return None
        jump, to = ins[1], None
        for _ in range(4):
            if jump.mnemonic != "jmp" or not jump.op_str.startswith("0x"):
                break
            to = int(jump.op_str, 16)
            jump = head(to, 8)[0]
        if to is None:
            return None
        ins = head(to, 0x40)
        for k, x in enumerate(ins[:-2]):
            r = re.match(r"^(r\w+), qword ptr \[rcx\]$", x.op_str) if x.mnemonic == "mov" else None
            if r:
                ok = (ins[k + 1].mnemonic, ins[k + 1].op_str) == ("cmp", f"qword ptr [{r[1]} + 0x10], 0") and ins[k + 2].mnemonic == "jne"
                return (to, int(m[1], 0)) if ok else None
        return None

    beg, end = img.func_of(_one(_string_funcs(img, "rail-measured-density"), "the server list's density check"))
    ins, hits = list(img.disasm(beg, end)), set()
    for x, y in zip(ins, ins[1:]):
        m = re.match(r"^rcx, \[r\w+ \+ (0x[0-9a-f]+)\]$", x.op_str) if x.mnemonic == "lea" else None
        if m and y.mnemonic == "call" and y.op_str.startswith("0x"):
            found = remeasure(int(y.op_str, 16))
            if found:
                hits.add((found[0], int(m[1], 16) + found[1]))
    f, at = _one(hits, "ListState::remeasure")
    render = _one(_string_funcs(img, "rail-list") & _string_funcs(img, "rail-scroll"), "the server list's render")
    if _stack_args(img, render) != 4:
        raise PatchError(f"the server list's render {render:#x} does not take four arguments")
    if not any(re.search(rf"\[r(?!bp|sp)\w+ \+ {at:#x}\]$", x.op_str) for x in img.disasm(*img.func_of(render))):
        raise PatchError(f"the server list's render does not use the list at {at:#x}")
    args = _rail_render_args(img, render, at)
    if args not in ((2, 4), (1, 3)):
        raise PatchError(f"the server list's render: its view is argument {args[0]}, its context {args[1]}")
    got = img.__dict__["_rail_found"] = {"render": render, "direct": args == (1, 3), "remeasure": f, "list": at}
    return got


def sym_rail_render(img):
    r = _rail(img)
    if r["direct"]:
        raise Absent("rail_render: it returns what it made: see rail_render_direct")
    return r["render"]


def sym_rail_render_direct(img):
    """rail_render where it returns what it made. A name of its own: a Cinder that takes it for the older one would use
    the wrong arguments."""
    r = _rail(img)
    if not r["direct"]:
        raise Absent("rail_render_direct: it writes what it made to its first argument: see rail_render")
    return r["render"]


SYMBOLS.append(("dm_row_render_view", sym_dm_row_render_view, "discord.exe"))
SYMBOLS.append(("reply_quote_b", sym_reply_quote_b, "discord.exe"))
SYMBOLS.append(("voice_name_leaf_in_place", _voice_name_form("voice_name_leaf", True), "discord.exe"))
SYMBOLS.append(("role_text_color_in_place", _voice_name_form("role_text_color", True), "discord.exe"))
SYMBOLS.append(("voice_row", lambda img: _voice_row(img)["row"], "discord.exe"))
SYMBOLS.append(("voice_row_text_color", lambda img: _voice_row(img)["text_color"], "discord.exe"))
DERIVED_FIELDS.update({f"voice_row_{_n}": lambda img, _n=_n: _voice_row(img)[_n] for _n in ("user", "channel", "speaking", "name_1", "name_2")})
SYMBOLS.append(("header_time_build_21", sym_header_time_build_21, "discord.exe"))
SYMBOLS.append(("rail_render", sym_rail_render, "discord.exe"))
SYMBOLS.append(("rail_render_direct", sym_rail_render_direct, "discord.exe"))
SYMBOLS.append(("rail_remeasure", lambda img: _rail(img)["remeasure"], "discord.exe"))
DERIVED_FIELDS["rail_list"] = lambda img: _rail(img)["list"]
SYMBOLS.append(("ui_field_state_new_multi", sym_ui_field_state_new_multi, "discord.exe"))


_A11Y_NAMES = (0x13, 0xf, 0x10, 0x19)     # accesskit's AuthorId, Label, Description, RoleDescription


def _win_a11y(img):
    """{"a11y_label", "a11y_role"}: where gpui's Interactivity keeps what a screen reader is told, as
    scanner/src/finders/access.rs finds it on Linux. Interactivity::write_a11y sets four properties from four
    SharedStrings in a row, each only when its first byte isn't 0xff (None): `cmp byte ptr [r + X], 0xff` ... `mov dl,
    property; call set`. Its callers in gpui's prepaint read the role, for which 0xff and 0xe (GenericContainer) are
    none, after testing the same element's id (reloaded in between on canary 2.0.102244)."""
    import re
    got = img.__dict__.get("_a11y")
    if got is not None:
        return got
    d, per = _text_bytes(img), []
    for prop in _A11Y_NAMES:                                       # mov dl, property; call set
        here = set()
        for m in re.finditer(re.escape(bytes([0xb2, prop, 0xe8])), d):
            try:
                here.add(img.func_of(img.text_rva + m.start())[0])
            except PatchError:
                pass
        per.append(here)
    writers = set.intersection(*per)

    def names(f):
        ins, out, targets = img.disasm(*img.func_of(f)), {}, set()
        guard = None
        for k, x in enumerate(ins[:-1]):
            m = re.match(r"^byte ptr \[(r\w+) \+ (0x[0-9a-f]+)\], 0xff$", x.op_str) if x.mnemonic == "cmp" else None
            if m:
                guard = (m[1], int(m[2], 16))
            m = re.match(r"^dl, (0x[0-9a-f]+|\d+)$", x.op_str) if x.mnemonic == "mov" else None
            if m and int(m[1], 0) in _A11Y_NAMES and ins[k + 1].mnemonic == "call":
                if guard is None or int(m[1], 0) in out:
                    return None
                out[int(m[1], 0)] = guard
                targets.add(ins[k + 1].op_str)
                guard = None
        if set(out) != set(_A11Y_NAMES) or len(targets) != 1 or len({r for r, _ in out.values()}) != 1:
            return None
        at = [out[p][1] for p in _A11Y_NAMES]
        return at[1] if at == [at[0] + 0x18 * i for i in range(4)] else None

    found = {(f, n) for f in writers if (n := names(f)) is not None}
    write, label = _one(found, "a11y_label: Interactivity::write_a11y")
    eid, roles, n = _win_element_id(img), set(), 0
    for c in {img.func_of(s)[0] for s in _call_sites(img, write)}:
        ins = img.disasm(*img.func_of(c))
        if not any(x.mnemonic == "cmp" and re.match(rf"^byte ptr \[r\w+ \+ {eid:#x}\], 0xff$", x.op_str) for x in ins):
            continue
        for k, x in enumerate(ins):
            m = re.match(r"^(e\w+), byte ptr \[r\w+ \+ (0x[0-9a-f]+)\]$", x.op_str) if x.mnemonic == "movzx" else None
            tested = {y.op_str for y in ins[k + 1:k + 9] if y.mnemonic == "cmp"} if m else ()
            if m and f"{m[1]}, 0xe" in tested and f"{m[1]}, 0xff" in tested:
                roles.add(int(m[2], 16))
                n += 1
    role = _one(roles, "a11y_role")
    if n < 2 or not 0 < label < 0x400 or label % 8 or not 0x400 <= role < 0x1000:
        raise PatchError(f"a11y: label {label:#x}, role {role:#x} read by {n} callers of write_a11y")
    img._a11y = {"a11y_label": label, "a11y_role": role}
    return img._a11y


DERIVED_FIELDS["a11y_label"] = lambda img: _win_a11y(img)["a11y_label"]
DERIVED_FIELDS["a11y_role"] = lambda img: _win_a11y(img)["a11y_role"]


# Leyline's TextArea, the box of several lines (TextInput draws one line and doesn't take Enter, whatever its
# FieldState allows). The runtime (native_page.cpp, TextArea) writes the rows itself, so a TextArea of another layout is refused.
# size: (the entity, the placeholder, the rows: two Option<u8>, the least and the most, each "is there one" and then the number)
TEXT_AREAS = {0x1b0: (0x148, 0x110, 0x198),      # 2.0.102170, canary 2.0.102244
              0x1c0: (0x150, 0x118, 0x1a0)}      # canary 2.0.102307: one more number at +0x58


def _win_text_area(img):
    """{"into_any", "new", "size", "placeholder", "rows"}. TextArea::new(out, &Entity<FieldState>) -> out clones the entity
    into it first, sets the placeholder to None (0xff) and clears only the first byte of both numbers of rows: the second is not
    set, as for an Option<u8> that is None."""
    import re
    got = img.__dict__.get("_text_area")
    if got is not None:
        return got
    into_any, size = _win_type_into_any(img, "leyline::hosted::text_area::TextArea", "ui_text_area")
    if size not in TEXT_AREAS:
        raise PatchError(f"ui_text_area: TextArea is {size:#x} bytes, proven are {', '.join(map(hex, TEXT_AREAS))}")
    entity, placeholder, rows = TEXT_AREAS[size]
    found = set()
    for m in re.finditer(re.escape(b"\x48\x81\xc1" + entity.to_bytes(4, "little") + b"\xe8"), _text_bytes(img)):
        try:
            b, e = img.func_of(img.text_rva + m.start())
        except PatchError:
            continue
        if img.text_rva + m.start() - b > 0x20 or e - b > 0x200:
            continue
        ins = img.disasm(b, e)
        me = next((x.op_str.split(", ")[0] for x in ins[:4] if x.mnemonic == "mov" and x.op_str.endswith(", rcx")), None)
        sets = {}
        for x in ins:
            s = re.match(rf"^(\w+) ptr \[{me} \+ (0x[0-9a-f]+)\], (0x[0-9a-f]+|\d+)$", x.op_str) if x.mnemonic == "mov" else None
            if s:
                size_of = {"byte": 1, "word": 2, "dword": 4, "qword": 8}[s[1]]
                for k in range(size_of):
                    sets[int(s[2], 16) + k] = int(s[3], 0) >> 8 * k & 0xff
        if sets.get(placeholder) == 0xff and all(sets.get(o) == 0 and o + 1 not in sets for o in (rows, rows + 2)):
            found.add(b)
    img._text_area = {"into_any": into_any, "new": _one(found, "ui_text_area_new: TextArea::new"),
                      "size": size, "placeholder": placeholder, "rows": rows}
    return img._text_area


def sym_ui_text_area_placeholder(img):
    """fn(out, self: *mut TextArea, placeholder: *const SharedString) -> out, as for TextInput. It has a copy per
    codegen unit: the same code, the most called is taken. What nothing calls is no setter, nor is what doesn't copy a whole
    TextArea to out (both are cleanup code)."""
    area = _win_text_area(img)
    size = f"r8d, {area['size']:#x}"
    found = [f for f in _field_setters(img, area["placeholder"], area["size"])
             if _takes_value_ptr(img, f, area["placeholder"]) and _call_sites(img, f)
             and any(x.mnemonic == "mov" and x.op_str == size for x in img.disasm(*img.func_of(f)))]
    if not found or not same_code(img, found):
        raise PatchError(f"ui_text_area_placeholder: {len(found)} setters, not copies of one")
    return max(found, key=lambda f: (len(_call_sites(img, f)), f))


DERIVED_FIELDS["ui_text_area_rows"] = lambda img: _win_text_area(img)["rows"]
SYMBOLS.append(("ui_text_area_new", lambda img: _win_text_area(img)["new"], "discord.exe"))
SYMBOLS.append(("ui_text_area_placeholder", sym_ui_text_area_placeholder, "discord.exe"))
SYMBOLS.append(("ui_child_text_area", lambda img: _win_div_child(img, _win_text_area(img)["into_any"], "ui_child_text_area"), "discord.exe"))


def sym_ui_app_notify(img):
    """gpui's App::notify(app, entity id: edx low, r8d high), what a view's cx.notify() calls: every view that read
    the entity is drawn anew. As on Linux: the callees of FieldState::set_value's closure call it; of their
    callees, the one with over 1000 callers that keeps the id's two halves side by side (`mov [rbp + X], edx;
    mov [rbp + X + 4], r8d`, the key of window_invalidators_by_entity) and takes that map from the app
    (`lea r64, [app + imm]`, app in rcx or a copy) before its first call."""
    import re

    def body(f):
        try:
            return list(img.disasm(*img.func_of(f)))
        except PatchError:         # a function too small for .pdata
            return []

    def calls(f):
        return {int(x.op_str, 16) for x in body(f) if x.mnemonic == "call" and x.op_str.startswith("0x")}

    found = set()
    for f in {u for t in calls(_symbol_any(img, "ui_field_set_value_call")) for u in calls(t)}:
        if len(_call_sites(img, f)) < 1000:
            continue
        ins = body(f)[:40]
        first = next((k for k, x in enumerate(ins) if x.mnemonic == "call"), 0)
        at = {}
        for x in ins[:first]:
            m = re.match(r"^dword ptr \[rbp ([+-]) (0x[0-9a-f]+|\d+)\], (edx|r8d)$", x.op_str) if x.mnemonic == "mov" else None
            if m:
                at[m[3]] = int(m[2], 0) * (1 if m[1] == "+" else -1)
        app = {"rcx"} | {x.op_str[:-5] for x in ins[:first] if x.mnemonic == "mov" and re.match(r"^r\w+, rcx$", x.op_str)}
        maps = [m[1] for x in ins[:first] if x.mnemonic == "lea" and (m := re.match(r"^r\w+, \[(r\w+) \+ 0x[0-9a-f]+\]$", x.op_str))]
        if len(at) == 2 and at["r8d"] == at["edx"] + 4 and app & set(maps):
            found.add(f)
    return _one(found, "ui_app_notify")


def sym_member_list_view(img):
    """The render of the view the server's member list is in: (the view, its Context) -> element. The Context has the App
    first, the view's own id after it, and that id is what gpui needs to draw the list anew (runtime/ui/member_row.cpp).
    The view holds what it shows as an Rc<dyn ..> (data and vtable next to each other) and starts with two calls through
    it, slot 6 (+0x30) and then slot 3 (+0x18), each with the App (canary 2.0.102244: a third between them); nothing else in the app starts like that."""
    import re
    dyn = rb"\x48\x8b[\x40-\x7f]\x10\x48\x8b[\x40-\x7f]\x30\x48\xff[\xc8-\xcf]\x48\x83[\xe0-\xe7]\xf0"
    fs = set()
    for m in re.finditer(dyn, _text_bytes(img), re.S):
        try:
            fs.add(img.func_of(img.text_rva + m.start())[0])
        except PatchError:
            continue
    hits = set()
    for f in fs:
        beg, end = img.func_of(f)
        ins = [(x.mnemonic, x.op_str) for x in img.disasm(beg, min(end, beg + 0x200))]
        me = next((x for m, o in ins if m == "mov" and (x := re.match(r"rcx, qword ptr \[rcx \+ (0x[0-9a-f]+)\]$", o))), None)
        cx = next((x[1] for m, o in ins if m == "mov" and (x := re.match(r"(r\w+), rdx$", o))), None)
        if not me or not cx:
            continue
        vtable = re.compile(rf"rax, qword ptr \[r\w+ \+ {int(me[1], 16) + 8:#x}\]$")
        slots = [x[1] for m, o in ins if m == "mov" and (x := re.match(r"rax, qword ptr \[rax \+ (0x18|0x30)\]$", o))]
        if slots == ["0x30", "0x18"] and sum(m == "mov" and bool(vtable.match(o)) for m, o in ins) >= 2 and \
                ("mov", f"rdx, qword ptr [{cx}]") in ins:
            hits.add(f)
    return _one(hits, "member_list_view")


def sym_message_deleted_remove(img):
    """What takes a message out of Phoenix's own list once the user's delete request succeeded: (app, channel, message),
    runtime/plugins/messageLogger/native.cpp. A small function: it drops the message (the only call that is still given
    all three), tells the channel's views (a key of kind 9 with the channel) and sends an event without fields, whose
    tag is a niche value (0x800000000000000e)."""
    import re
    fs = set()
    for m in re.finditer(rb"[\x48\x49][\xb8-\xbf]\x0e\x00\x00\x00\x00\x00\x00\x80", _text_bytes(img), re.S):
        try:
            beg, end = img.func_of(img.text_rva + m.start())
        except PatchError:
            continue
        if end - beg <= 0x180:
            fs.add((beg, end))
    hits = set()
    for beg, end in fs:
        ins = [(x.mnemonic, x.op_str) for x in img.disasm(beg, end)]
        kept = {m[2]: m[1] for n, o in ins[:12] if n == "mov" and (m := re.match(r"(r\w+), (rcx|rdx|r8)$", o))}
        if len(kept) != 3:
            continue
        again = [("mov", f"{to}, {kept[to]}") for to in ("rcx", "rdx", "r8")]
        whole = sum(n == "call" and set(again) <= set(ins[max(0, k - 3):k]) for k, (n, _) in enumerate(ins))
        kind = next((k for k, (n, o) in enumerate(ins) if n == "mov" and re.match(r"byte ptr \[r[sb]p.*\], 9$", o)), None)
        if whole == 1 and kind is not None and ins[kind + 1][0] == "mov" and ins[kind + 1][1].endswith(f"], {kept['rdx']}") and \
                sum(n == "call" for n, _ in ins) == 4:
            hits.add(beg)
    return _one(hits, "message_deleted_remove")


def sym_member_list_rows(img):
    """What makes the list out of the server's member list's rows: (out, key, the key's length, count, heights), with the
    key "member-list-rows". The list keeps the rows it has while its key stays the same, whatever draws it anew
    (runtime/ui/member_row.cpp gives it another one). The first call copies the key, so Cinder's only has to last that long."""
    import re
    key = "member-list-rows"

    def makes_list(f):
        """Only the member list calls it (canary 2.0.102310 has the same text for an id as well, made by a function of
        thousands of callers), with five arguments, and the key goes on to its first call untouched."""
        if len(_call_sites(img, f)) != 1 or _stack_args(img, f) != 5:
            return False
        head = list(img.disasm(*img.func_of(f)))[:40]
        n = next((n for n, x in enumerate(head) if x.mnemonic == "call"), 0)
        return n > 0 and not any(re.match(r"(rdx|edx|r8|r8d),", x.op_str) for x in head[:n])

    called = set()
    for site in {site for at in img.strings(key) for site in img.refs(at)}:
        ins = list(img.disasm(site, min(img.func_of(site)[1], site + 0x40)))
        n = next((n for n, x in enumerate(ins) if x.mnemonic == "call"), 0)
        if n and ins[0].op_str.startswith("rdx, ") and ins[n].op_str.startswith("0x") and \
                ("mov", f"r8d, {len(key):#x}") in {(x.mnemonic, x.op_str) for x in ins[:n]}:
            called.add(int(ins[n].op_str, 16))
    return _one({f for f in called if makes_list(f)}, "member_list_rows")


def _channel_row(img):
    """What builds one row of a server's channel list, two calls above channel_list_item, and where it gets the list's
    view from. It upgrades a WeakEntity first (`lea rsi, [out]; mov rcx, rsi; call upgrade; cmp dword ptr [rsi], 0`) and
    reads the view by the id it got (`mov edx, [..]; mov r8d, [.. + 4]; call ui_entity_map_get`). "view": 0 for a weak
    entity that is the first argument itself (2.0.102170), else its offset in the second one (canary 2.0.102244: 0x38)."""
    import re
    item, get = _symbol_any(img, "channel_list_item"), _symbol_any(img, "ui_entity_map_get")
    full = lambda r: "r" + r[1:] if r[0] == "e" else re.sub(r"[dwb]$", "", r)
    hits = {}
    for f in {g for c in _callers(img, item) for g in _callers(img, c)}:
        ins = [(x.mnemonic, x.op_str) for x in list(img.disasm(*img.func_of(f)))[:80]]
        up = next((k for k, x in enumerate(ins) if x[0] == "call"), None)
        read = next((k for k, x in enumerate(ins) if x == ("call", f"{get:#x}")), None)
        if up is None or read is None or read <= up:
            continue
        if ins[up + 1][0] != "cmp" or not re.match(r"dword ptr \[r\w+\], 0$", ins[up + 1][1]):
            continue
        near = ins[max(up, read - 5):read]
        if not any(m == "mov" and s.startswith("edx, dword ptr [") for m, s in near) or \
                not any(m == "mov" and s.startswith("r8d, dword ptr [") for m, s in near):
            continue
        at = {"rcx": ("rcx", 0), "rdx": ("rdx", 0)}   # register -> (argument, offset)
        for m, s in ins[:up]:
            to = re.match(r"(\w+)(?:, |$)", s)
            if m in ("push", "cmp", "test") or not to or not re.match(r"(r|e)\w+$", to[1]):
                continue
            old, reg = dict(at), full(to[1])
            at.pop(reg, None)
            if m == "mov" and (x := re.match(r"\w+, (r\w+)$", s)) and x[1] in old:
                at[reg] = old[x[1]]
            elif m == "add" and reg in old and (x := re.match(r"\w+, (0x[0-9a-f]+|\d+)$", s)):
                at[reg] = (old[reg][0], old[reg][1] + int(x[1], 0))
            elif m == "lea" and (x := re.match(r"\w+, \[(r\w+) \+ (0x[0-9a-f]+|\d+)\]$", s)) and x[1] in old:
                at[reg] = (old[x[1]][0], old[x[1]][1] + int(x[2], 0))
        who = at.get("rdx")
        if who == ("rcx", 0):
            hits[f] = 0
        elif who and who[0] == "rdx" and who[1] > 0:
            hits[f] = who[1]
    f = _one(set(hits), "channel_list_row")
    return {"row": f, "view": hits[f]}


def sym_channel_list_row(img):
    return _channel_row(img)["row"]


DERIVED_FIELDS["channel_row_view"] = lambda img: _channel_row(img)["view"]


SYMBOLS.append(("ui_app_notify", sym_ui_app_notify, "discord.exe"))
SYMBOLS.append(("member_list_view", sym_member_list_view, "discord.exe"))
SYMBOLS.append(("member_list_rows", sym_member_list_rows, "discord.exe"))
SYMBOLS.append(("channel_list_row", sym_channel_list_row, "discord.exe"))
SYMBOLS.append(("message_deleted_remove", sym_message_deleted_remove, "discord.exe"))
SYMBOLS.append(("hover_bar_quick", sym_hover_bar_quick, "discord.exe"))
for _name in ("list", "take", "ret"):
    SYMBOLS.append(("quick_reactions_" + _name, lambda img, _name=_name: _quick_reactions(img)[_name], "discord.exe"))
SYMBOLS.append(("ui_child_switch", sym_ui_child_switch, "discord.exe"))
# Nav menus where the builders push inline (2.0.101652): the item lists' grow_one, and the item
# constructor the old menu_item_new_u64 wrapper called (found on 2.0.101321 too).
# Phoenix's allocator, for alloc_or_oom where that wrapper is gone (2.0.101989).
SYMBOLS.append(("rust_alloc", sym_rust_alloc, "discord.exe"))
SYMBOLS.append(("menu_items_grow", sym_menu_items_grow, "discord.exe"))
SYMBOLS.append(("menu_guild_items_grow", sym_menu_guild_items_grow, "discord.exe"))
SYMBOLS.append(("menu_item_new_inner", sym_menu_item_new_inner, "discord.exe"))
# The emoji picker's menu made of the server menu's records (2.0.101989).
SYMBOLS.append(("menu_emoji_open", lambda img: _emoji_record_menu(img)["open"], "discord.exe"))
SYMBOLS.append(("menu_emoji_click", lambda img: _emoji_record_menu(img)["click"], "discord.exe"))
SYMBOLS.append(("menu_user_kind_build", lambda img: _user_menu_kinds(img)["kind"], "discord.exe"))
SYMBOLS.append(("menu_user_build_guild", _user_menu_kinds_part("guild"), "discord.exe"))
SYMBOLS.append(("menu_user_build_members", _user_menu_kinds_part("members"), "discord.exe"))
# CharacterCounter on builds where counter_state is inlined into it (2.0.101652): the counter's
# props builder, hooked instead.
SYMBOLS.append(("char_counter_props", sym_char_counter_props, "discord.exe"))
# NoServerEmojis: the emoji autocomplete's search, and the drop for its rows
SYMBOLS.append(("emoji_search", sym_emoji_search, "discord.exe"))
SYMBOLS.append(("emoji_search_scoped", lambda img: sym_emoji_search(img, scoped=True), "discord.exe"))
SYMBOLS.append(("emoji_rows_drop", sym_emoji_rows_drop, "discord.exe"))
SYMBOLS.append(("volume_slider_call_ret", sym_volume_slider_call_ret, "discord.exe"))
# The account panel's card column on 2.0.101989 (accountpanel-above, ui/ui_inject.cpp): a call site
SYMBOLS.append(("user_panels_child_call", sym_user_panels_child_call, "discord.exe"))
# Above the member list (memberlist-above, ui/ui_inject.cpp): a call site, and the function it calls.
SYMBOLS.append(("member_list_child_call", sym_member_list_child_call, "discord.exe"))
SYMBOLS.append(("member_list_child", sym_member_list_child, "discord.exe"))
SYMBOLS.append(("user_panels_child_node_call", lambda img: _user_panels_child_node(img)[0], "discord.exe"))
SYMBOLS.append(("user_panels_child_node", lambda img: _user_panels_child_node(img)[1], "discord.exe"))
SYMBOLS.append(("member_list_child_node_call", lambda img: _member_list_child_node(img)[0], "discord.exe"))
SYMBOLS.append(("member_list_child_node", lambda img: _member_list_child_node(img)[1], "discord.exe"))
# BetterGifPicker: GifPicker::new (hooked) and the favourites tile's view store (the runtime reads
# the view's offset from it).
SYMBOLS.append(("gif_picker_new", lambda img: _gif_picker(img)["new"], "discord.exe"))
SYMBOLS.append(("gif_picker_view_store", lambda img: _gif_picker(img)["view_store"], "discord.exe"))
SYMBOLS.append(("gif_picker_chat_pick", _gif_paste, "discord.exe"))
SYMBOLS.append(("gif_tab_new", lambda img: _gif_tab_new(img, 4), "discord.exe"))
SYMBOLS.append(("gif_tab_new_cx6", lambda img: _gif_tab_new(img, 6), "discord.exe"))
SYMBOLS.append(("gif_tab_view_store", lambda img: _gif_tab(img)["view_store"], "discord.exe"))
SYMBOLS.append(("gif_tab_load_favorites", lambda img: _gif_tab(img)["load"], "discord.exe"))
# DisableCallIdle: the call idle handler's `cmp rax, 1` on the camp-in-dm answer (an instruction)
SYMBOLS.append(("voice_call_idle_check", lambda img: _call_idle_check(img), "discord.exe"))
# styled display names: no patterns, the scan is quick (one source file's functions)
SYMBOLS.append(("display_name_paint", _display_name_part("painter", 0x38), "discord.exe"))
SYMBOLS.append(("display_name_paint_40", _display_name_part("painter", 0x40), "discord.exe"))
SYMBOLS.append(("display_name_glyphs", _display_name_part("glyphs"), "discord.exe"))
SYMBOLS.append(("paint_glyph", _display_name_part("paint_glyph"), "discord.exe"))
SYMBOLS.append(("paint_glyph_plain", _display_name_part("paint_glyph_plain"), "discord.exe"))
# NoPendingCount: the friend request badge count, the friends + message requests total, and the
# message request count (hooked for the row's badge alone, by the return address)
SYMBOLS.append(("pending_friends_row", lambda img: _pending_counts(img)["row"], "discord.exe"))
SYMBOLS.append(("pending_home_total", lambda img: _pending_counts(img)["home"], "discord.exe"))
SYMBOLS.append(("message_requests_count", lambda img: _pending_counts(img)["message_requests"], "discord.exe"))
SYMBOLS.append(("message_requests_badge_ret", _message_requests_badge_ret, "discord.exe"))
# NoTypingAnimation: gpui's animation driver, and the return address of the typing dots' call to it
SYMBOLS.append(("typing_dots_anim", lambda img: _typing_dots_anim(img, "rdx"), "discord.exe"))
SYMBOLS.append(("typing_dots_anim_r9", lambda img: _typing_dots_anim(img, "r9"), "discord.exe"))
SYMBOLS.append(("typing_dots_anim_ret", lambda img: _typing_dots(img)["anim_ret"], "discord.exe"))
# NotificationVolume: the play of a bundled in-app sound on the audio thread (its volume is scaled)
SYMBOLS.append(("spoiler_is_open", _spoiler_is_open, "discord.exe"))
SYMBOLS.append(("channel_list_click", _channel_list_click, "discord.exe"))
SYMBOLS.append(("composer_sticker_draft", _composer_sticker_draft, "discord.exe"))
SYMBOLS.append(("staged_files", lambda img: _staged_files(img)[0], "discord.exe"))
SYMBOLS.append(("staged_files_drop", lambda img: _staged_files(img)[1], "discord.exe"))

SYMBOLS.append(("sound_play", _sound_play, "discord.exe"))
SYMBOLS.append(("sound_send", _sound_send, "discord.exe"))
SYMBOLS.append(("voice_sound_play", lambda img: _voice_sounds(img)["play"], "discord.exe"))
SYMBOLS.append(("voice_sound_loop", lambda img: _voice_sounds(img)["loop"], "discord.exe"))
SYMBOLS.append(("boost_peek_lottie", sym_boost_peek_lottie, "discord.exe"))
SYMBOLS.append(("boost_row_lottie", sym_boost_row_lottie, "discord.exe"))
# ImageLink: the check that hides a message's text when it is only a link to an image or gif
SYMBOLS.append(("msg_image_link_hide", sym_msg_image_link_hide, "discord.exe"))
SYMBOLS.append(("msg_image_link_reply", sym_msg_image_link_reply, "discord.exe"))
# Asset overrides: the lookup of Phoenix's embedded asset bundles
SYMBOLS.append(("asset_embedded_get", sym_asset_embedded_get, "discord.exe"))


# ---------------------------------------------------------------- pages that a theme gives a background (ui/theme_pages.cpp)

def _passed_colour(img, f, name):
    """The functions that f hands the theme's colour `name` to: `mov edx|r8d, dword ptr [table + 4 * i]` and the next
    call, when that register isn't written in between."""
    at = 4 * _theme_colours(img).index(name) if name in _theme_colours(img) else None
    if at is None:
        raise PatchError(f"the theme has no colour {name}")
    out, ins = set(), img.disasm(*img.func_of(f))
    for k, x in enumerate(ins):
        m = re.match(r"(edx|r8d), dword ptr \[r(?!sp|bp)\w+ \+ (0x[0-9a-f]+|\d)\]$", x.op_str) if x.mnemonic == "mov" else None
        if not m or int(m[2], 16) != at:
            continue
        own = {"edx": ("rdx", "edx", "dx", "dl"), "r8d": ("r8", "r8d", "r8w", "r8b")}[m[1]]
        for y in ins[k + 1:k + 25]:
            if y.mnemonic == "call":
                if y.op_str.startswith("0x"):
                    out.add(int(y.op_str, 16))
                break
            if y.mnemonic.startswith("j") or (y.mnemonic not in ("cmp", "test", "push") and y.op_str.split(",")[0] in own):
                break
    return out


def _writes_background(ins):
    """Whether this writes a solid Background to a style: 0 at + 0x150 (its kind and colour space), the Hsla it was given
    at + 0x158 and 0 in the rest of the 0x48 bytes (a gradient's angle and two stops). The setters of the text's and the
    border's colour are the same code with another place."""
    for k, x in enumerate(ins):
        m = re.match(r"qword ptr \[(r\w+) \+ 0x150\], 0$", x.op_str) if x.mnemonic == "mov" else None
        if not m:
            continue
        ops = [(y.mnemonic, y.op_str) for y in ins[k + 1:k + 7]]
        given = re.match(r"(xmm\d+), xmmword ptr \[r\w+\]$", ops[0][1]) if len(ops) == 6 and ops[0][0] == "movups" else None
        zero = re.match(r"(xmm\d+), (xmm\d+)$", ops[2][1]) if given and ops[2][0] == "xorps" else None
        return given is not None and zero is not None and zero[1] == zero[2] and [ops[1], *ops[3:]] == [
            ("movups", f"xmmword ptr [{m[1]} + {at:#x}], {xmm}") for at, xmm in
            ((0x158, given[1]), (0x168, zero[1]), (0x178, zero[1]), (0x188, zero[1]))]
    return False


def _is_background_setter(img, f):
    """Whether f, a small function, turns a colour into an Hsla and gives that to one that writes a style's Background."""
    try:
        beg, end = img.func_of(f)
        calls = _calls_in(img, beg, end)
        if beg != f or end - beg > 0x80 or len(calls) < 2 or calls[-1] == calls[-2]:
            return False
        w, w_end = img.func_of(calls[-1])
    except PatchError:
        return False            # a leaf without unwind data
    return w == calls[-1] and w_end - w <= 0x100 and _writes_background(img.disasm(w, w_end))


def _settings_body(img):
    """(settings_body, settings_body_background), as in scanner/src/finders/pages.rs.
      settings_body(rcx, rdx) -> node                 draws User Settings: the one function that names both of its parts,
                                                      and it draws with background-base-low through the other one
      settings_body_background(node: rcx, rgba: edx) -> node   takes the node over, sets its background and gives it back"""
    body = _one({b for b, _ in funcs_referencing(img, "us-sidebar-native")}
                & {b for b, _ in funcs_referencing(img, "dom-user-settings")}, "settings_body: functions that draw User Settings")
    setter = _one(_passed_colour(img, body, "background-base-low"), "settings_body: what draws background-base-low")
    if not _is_background_setter(img, setter):
        raise PatchError(f"settings_body: {setter:#x} sets no background")
    return body, setter


def _chat_column(img):
    """(chat_column, its background setter), as in scanner/src/finders/pages.rs.
      chat_column(out: rcx, self: rdx, &props: r8, &mut cx: r9) -> out   draws the large area beside the channel list: the
                                      function of the workspace's ui\\chat_column.rs that draws with background-base-lowest
                                      and background-base-lower through one background setter, and with app-frame-border"""
    hits = set()
    for f in _location_funcs_any(img, _DESKTOP + "discord-desktop-workspace/src\\ui\\chat_column.rs"):
        outer, inner = (_passed_colour(img, f, f"background-base-{name}") for name in ("lowest", "lower"))
        if len(outer) == 1 and outer == inner and _passed_colour(img, f, "app-frame-border") and _is_background_setter(img, *outer):
            hits.add((f, *outer))
    return _one(hits, "chat_column")


def sym_chat_column_background(img):
    """chat_column_background(out: rcx, div: rdx, rgba: r8d) -> out: moves the Div (0x88 bytes) from rdx to out, so afterwards
    only out is a Div. Newer Canaries change the Div in its place: another function, not this one."""
    setter = _chat_column(img)[1]
    ins = img.disasm(*img.func_of(setter))
    first = next(k for k, x in enumerate(ins) if x.mnemonic == "call")
    ops = [(x.mnemonic, x.op_str) for x in ins[:first]]
    if ("mov", "r8d, 0x88") not in ops or not any(m == "mov" and re.match(r"\w+, r8d$", o) for m, o in ops):
        raise Absent("chat_column_background: this build changes the Div in its place")
    return setter


def sym_friends_page(img):
    """friends_page(out: rcx, ..) -> out: draws the Friends page. The one function that names its element "friends-page" and draws
    with background-base-lower through chat_column's background setter (what is under the mouse gets that colour through
    another). Canary draws the page in one larger function that gives it no colour: not found there."""
    setter = _chat_column(img)[1]
    return _one({b for b, _ in funcs_referencing(img, "friends-page")
                 if setter in _passed_colour(img, b, "background-base-lower")}, "friends_page")


SYMBOLS += [
    ("settings_body", lambda img: _settings_body(img)[0], "discord.exe"),
    ("settings_body_background", lambda img: _settings_body(img)[1], "discord.exe"),
    ("chat_column", lambda img: _chat_column(img)[0], "discord.exe"),
    ("chat_column_background", sym_chat_column_background, "discord.exe"),
    ("friends_page", sym_friends_page, "discord.exe"),
]
# NoMaskedUrlPaste: the rich text editor's paste-a-link hook (format!("[{}]({})"))
SYMBOLS.append(("masked_link_paste", _masked_link_paste, "discord.exe"))
SYMBOLS.append(("masked_link_domain_trusted", lambda img: _masked_link_domain(img)["fn"], "discord.exe"))
SYMBOLS.append(("masked_link_domain_trusted_ret", lambda img: _masked_link_domain(img)["rets"][0], "discord.exe"))
SYMBOLS.append(("masked_link_domain_trusted_ret2", _masked_link_domain_ret2, "discord.exe"))
SYMBOLS.append(("masked_link_download_warning", sym_masked_link_download_warning, "discord.exe"))
SYMBOLS.append(("jump_rejection_for_message", sym_jump_rejection_for_message, "discord.exe"))
SYMBOLS.append(("masked_link_download_ret", _masked_link_download_ret, "discord.exe"))
SYMBOLS.append(("masked_link_download_attachment_ret", _masked_link_download_attachment_ret, "discord.exe"))
# NoSystemBadge: the tray icon loader (its state 1 is the unread icon)
SYMBOLS.append(("tray_icon_load", _tray_icon_load, "discord.exe"))
# OverrideForumDefaults: the forum default layout and sort order getters
SYMBOLS.append(("forum_default_layout", lambda img: _forum_defaults(img)["layout"], "discord.exe"))
SYMBOLS.append(("forum_default_sort", lambda img: _forum_defaults(img)["sort"], "discord.exe"))


# Experiment overrides (core/experiments.cpp): Phoenix's bool experiment evaluator.
# eval(ctx, def, key, track_exposure) -> bool: without exposure tracking it asks for the account's
# bucket and answers def->values[bucket] (the values slice at +0/+8, bounds-checked), or the
# definition's default (+0x38) when there is no bucket or the bucket is held out (a list at
# +0x20/+0x28); with tracking it does the same through a closure that also logs the exposure.
# A definition is a static: its name (&'static str) at +0x10/+0x18, a date-shaped experiment id.
# 2.0.101989: 0xc2859f0, 241 calls, 126 distinct definitions passed as `lea rdx, [def]`.
# The runtime overrides only the names in EXPERIMENT_OVERRIDES (core/experiment_override.h's
# kOverrides, the same list: tests/test_experiment_overrides.py checks they agree).
EXPERIMENT_OVERRIDES = ["2026-11-media-picture-in-picture"]
_EXPERIMENT_NAME = re.compile(rb"20\d\d-\d\d-[a-z0-9][a-z0-9-]*\Z")


def _experiment_defs(img):
    """{definition rva: name} for every (name, len) slice in .rdata/.data that points at a date-shaped
    experiment id in .rdata: the definition is the 0x10 bytes before the slice. Experiment name
    tables (the same slices without a definition around them) come out too; nothing refers to
    their "definitions", so the evaluator search below never counts them."""
    if "_experiment_defs_cache" in img.__dict__:
        return img._experiment_defs_cache
    rd = img.secs.get(".rdata")
    out = {}
    if rd is not None:
        lo, hi = img.base + rd.VirtualAddress, img.base + rd.VirtualAddress + rd.Misc_VirtualSize
        d = np.frombuffer(img.data, dtype=np.uint8)
        delta = rd.PointerToRawData - rd.VirtualAddress
        for va, a in _qwords(img):
            ptr, ln = a[:-1], a[1:]
            idx = np.nonzero((ptr >= lo) & (ptr < hi - 128) & (ln >= 10) & (ln <= 100))[0]
            if not len(idx):
                continue
            off = (ptr[idx] - img.base).astype(np.int64) + delta
            ok = (d[off] == 0x32) & (d[off + 1] == 0x30) & (d[off + 4] == 0x2D) & (d[off + 7] == 0x2D)
            for i, o in zip(idx[ok], off[ok]):
                raw = bytes(img.data[int(o):int(o) + int(ln[i])])
                if _EXPERIMENT_NAME.match(raw):
                    out[va + int(i) * 8 - 0x10] = raw.decode()
    img._experiment_defs_cache = out
    return out


def _call_after(img, site, reg="rdx", limit=10):
    """The target of the first direct call within `limit` instructions after `site` (a `lea reg,
    [def]`), if nothing in between writes `reg`; else None."""
    sub = {"rdx": ("rdx", "edx", "dx", "dl")}[reg]
    for n, i in enumerate(img.disasm(site, site + 0x60)):
        if n == 0:
            if i.mnemonic != "lea" or not i.op_str.startswith(reg + ","):
                return None
            continue
        if n > limit:
            return None
        if i.mnemonic == "call":
            try:
                return int(i.op_str, 16)
            except ValueError:
                return None
        if i.mnemonic in ("ret", "jmp") or any(i.op_str.startswith(r + ",") for r in sub) and i.mnemonic not in ("cmp", "test"):
            return None
    return None


def _experiment_eval_shape(img, fn):
    """Whether fn reads a definition as the evaluator does (see above): the definition (rdx) kept in
    a register R early, `test r9b, r9b` (track the exposure?), the values slice [R]/[R+8], the
    held-out list [R+0x20]/[R+0x28] and the default byte at R+0x38."""
    b, e = img.func_of(fn)
    if b != fn or e - b > 0x200:
        return False
    ins = list(img.disasm(b, e))
    keep = [i.op_str.split(",")[0] for i in ins[:8] if i.mnemonic == "mov" and i.op_str.endswith(", rdx")
            and i.op_str.split(",")[0] in ("rbx", "rsi", "rdi", "rbp", "r12", "r13", "r14", "r15")]
    if len(set(keep)) != 1:
        return False
    r = keep[0]
    reads = {i.op_str.split(",", 1)[1].strip() for i in ins if i.mnemonic == "mov"}
    slots = {f"qword ptr [{r}]", f"qword ptr [{r} + 8]", f"qword ptr [{r} + 0x20]", f"qword ptr [{r} + 0x28]"}
    default = any(i.mnemonic == "movzx" and i.op_str.endswith(f"byte ptr [{r} + 0x38]") for i in ins) or any(
        a.mnemonic == "add" and a.op_str == f"{r}, 0x38" and c.mnemonic == "movzx" and c.op_str.endswith(f"byte ptr [{r}]")
        for a, c in zip(ins, ins[1:]))
    track = any(i.mnemonic == "test" and i.op_str == "r9b, r9b" for i in ins)
    return slots <= reads and default and track


def sym_experiment_eval_bool(img):
    """Phoenix's bool experiment evaluator: of the call targets given 20 or more distinct experiment
    definitions (`lea rdx, [def]` then the call), the one in the evaluator's shape. Every
    overridable experiment (EXPERIMENT_OVERRIDES) this build defines must be read through it,
    else the build is refused (the override would not reach it)."""
    defs = _experiment_defs(img)
    per = {}
    for d in defs:
        for site in img.refs(d):
            t = _call_after(img, site)
            if t is not None:
                per.setdefault(t, set()).add(d)
    # The bucket lookup (0xc283bb0 on 2.0.101989) gets many definitions too (experiments whose
    # values are not plain bools are read through it directly): only the evaluator has the shape.
    many = [t for t, ds in per.items() if len(ds) >= 20]
    if not many:
        raise PatchError(f"experiment evaluator: no call target gets 20 or more experiment definitions "
                         f"({max((len(v) for v in per.values()), default=0)} at most)")
    fn = _one([t for t in many if _experiment_eval_shape(img, t)], "experiment evaluator (bool)")
    got = per[fn]
    for name in EXPERIMENT_OVERRIDES:
        mine = [d for d, n in defs.items() if n == name and img.refs(d)]
        if mine and not any(d in got for d in mine):
            raise PatchError(f"experiment evaluator: {name} is not read through {fn:#x} on this build")
    return fn


SYMBOLS.append(("experiment_eval_bool", sym_experiment_eval_bool, "discord.exe"))
# CustomIdle: the idle timer future's poll (its timeout field is DERIVED_FIELDS["idle_timer_ms"])
SYMBOLS.append(("idle_timer_poll", lambda img: _idle_timer(img)["poll"], "discord.exe"))
SYMBOLS.append(("idle_state_set", sym_idle_state_set, "discord.exe"))
SYMBOLS.append(("presence_send", sym_presence_send, "discord.exe"))


def _workspace_hooks(img):
    """Phoenix's workspace hook table (open modal, close modal, open context menu, ...) is filled
    by one function: a run of `lea r, [rip+fn]; mov [table+slot], r`, through any register (r11 for
    most on 2.0.102170, r10 on canary 2.0.102219). Returns {fn: slot}. Found from the modal opener's
    pattern: the one function that takes its address."""
    cache = img.__dict__.setdefault("_hooks_cache", {})
    if "map" in cache:
        return cache["map"]
    opener = pattern_copies(img, "modal_open_fn")
    if len(opener) != 1:
        raise PatchError(f"modal opener pattern fits {len(opener)} functions")
    writers = {img.func_of(site)[0] for site in img.refs(opener[0])}
    if len(writers) != 1:
        raise PatchError(f"modal opener's address is taken in {len(writers)} functions")
    beg, end = img.func_of(writers.pop())
    runs, ins = [{}], img.disasm(beg, end)
    for a, b in zip(ins, ins[1:]):
        lea = re.fullmatch(r"(r\w+), \[rip [+-] (?:0x)?[0-9a-f]+\]", a.op_str) if a.mnemonic == "lea" else None
        mov = re.fullmatch(r"qword ptr \[(r\w+) \+ (0x[0-9a-f]+)\], (r\w+)", b.op_str) if b.mnemonic == "mov" else None
        if lea and mov and lea[1] == mov[3] != mov[1]:
            runs[-1].setdefault(mov[1], {})[rip_target(a)] = int(mov[2], 16)
        elif a.mnemonic == "call" or a.op_str.split(",")[0] in runs[-1]:
            runs.append({})      # the register that held the table may hold something else from here
    out = [t for run in runs for t in run.values() if opener[0] in t]
    if len(out) != 1 or len(out[0]) < 8:
        raise PatchError(f"hook table writer stores {[len(t) for t in out] or 0} hooks")
    cache["map"] = out[0]
    return out[0]


def _hook(pattern_name):
    """A workspace hook: its own pattern, confirmed by being stored in the hook table (two keys:
    a short pattern alone could fit another function on a new build, and these are called)."""
    def find(img):
        hits = pattern_copies(img, pattern_name)
        hooks = _workspace_hooks(img)
        stored = [h for h in hits if h in hooks]
        if len(stored) != 1:
            raise PatchError(f"{pattern_name}: {len(stored)} of its {len(hits)} matches are hooks")
        return stored[0]
    return find


def _modal_opts_vtable_lea(img):
    """The vtable of the options a modal opens with: modal_opts_user passes it to the opener as
    the fifth argument (`lea rcx, [rip+vt]; mov [rsp+0x20], rcx`). The symbol is that lea (the
    runtime reads its target): a vtable's own bytes are pointers, moved by relocation, so they
    cannot serve as the symbol's head check."""
    try:
        fn = pattern_copies(img, "modal_opts_user")
        need_one = False
    except PatchError:
        # 2.0.101652: the pattern no longer fits. The opener is the function that names the
        # modal's type ("leyline::modal::ModalView") and passes has_opts = 1 with the vtable.
        fn = set()
        for s in img.strings("leyline::modal::ModalView"):
            for r in img.refs(s):
                try:
                    fn.add(img.func_of(r)[0])
                except PatchError:
                    pass
        need_one = True
    targets = set()
    for f in fn:
        ins = img.disasm(f, img.func_of(f)[1])
        for i, (a, b) in enumerate(zip(ins, ins[1:])):
            if a.mnemonic == "lea" and a.op_str.startswith("rcx, [rip") and b.mnemonic == "mov" \
                    and b.op_str == "qword ptr [rsp + 0x20], rcx":
                nxt = [f"{x.mnemonic} {x.op_str}" for x in ins[i + 2:i + 6]]
                if need_one and not ("push 1" in nxt and "pop r9" in nxt or "mov r9d, 1" in nxt):
                    continue
                targets.add((rip_target(a), a.address))
    if len({t for t, _ in targets}) != 1:
        raise PatchError(f"modal options vtable: {len(targets)} candidates")
    return min(targets)[1]


def _chat_pane_type_id(img):
    """ChatPaneView's TypeId: 16 hash bytes followed by the type name (the runtime checks the
    name). The name is also in panic paths and next to vtable pointers: keep the entries whose
    16 bytes before are neither text nor two image pointers, and whose name ends there. Copies
    carry the same id, so they must all agree."""
    name = "discord_desktop_chat::chat::pane::ChatPaneView"
    base = img.base
    size = img.size_of_image
    ids = {}
    for h in img.strings(name):
        o = img.rva_to_off(h)
        before, after = bytes(img.data[o - 16:o]), bytes(img.data[o + len(name):o + len(name) + 2])
        if after != b"\0\0" or sum(32 <= c < 127 for c in before) > 10:
            continue
        q = [int.from_bytes(before[i:i + 8], "little") for i in (0, 8)]
        if all(base <= v < base + size for v in q):
            continue
        ids.setdefault(before, h - 0x10)
    if len(ids) != 1:
        raise PatchError(f"ChatPaneView type id: {len(ids)} candidates")
    return ids.popitem()[1]


def _client_mods_false(img):
    """A check for the release, not used by the runtime: a field that Phoenix's constructor sets to a
    constant. F, its offset, comes from the serializers that write the key next to the field at F-4
    (two structs set the same way). When it isn't found, look at the build before shipping."""
    import re
    fields = set()
    for s in img.strings("has_client_mods"):
        for r in img.refs(s):
            try:
                b, e = img.func_of(r)
            except PatchError:
                continue
            lea = [x for x in img.disasm(b, e) if x.mnemonic == "lea" and r - 0x20 <= x.address < r + 0x40]
            offs = [int(m.group(1), 16) for x in lea for m in [re.match(r"r9, \[r\w+ \+ (0x[0-9a-f]+)\]$", x.op_str)] if m]
            fields |= {f for f in offs if f - 4 in offs}
    t = bytes(img.text)
    found = {}
    for f in sorted(fields):
        for reg in range(8):
            if reg == 4:
                continue
            pat = bytes([0xC6, 0x80 | reg]) + f.to_bytes(4, "little") + b"\0" + \
                bytes([0xC7, 0x80 | reg]) + (f - 4).to_bytes(4, "little") + (4).to_bytes(4, "little")
            i = t.find(pat)
            if i >= 0:
                found[f] = img.text_rva + i
                break
    missing = sorted(fields - set(found))
    if not found or missing:
        raise PatchError("client_mods_false: not the expected constant (fields "
                         f"{[hex(f) for f in missing] or 'none found'}): check it before shipping this build")
    return found[max(found)]   # the last one is the one wanted (0x214 on 2.0.101321 and 2.0.101652)


for _name, _fn in (("modal_open", _hook("modal_open_fn")), ("modal_close", _hook("modal_close_fn")),
                   ("client_mods_false", _client_mods_false),
                   ("context_menu_open", _hook("context_menu_open_fn")), ("modal_opts_vtable_lea", _modal_opts_vtable_lea),
                   ("chat_pane_type_id", _chat_pane_type_id)):
    SYMBOLS.append((_name, _fn, "discord.exe"))
look_elements.register(sys.modules[__name__])


# Which Windows symbols a build may lack (update.py: a warning, and the runtime leaves that feature
# off) comes from the declarations (cinder_symbols.py); the pattern helpers are all optional. A
# symbol registered here but not declared there counts as required (patcher/tests catches it).
OPTIONAL_SYMBOLS = {name for name, _, _ in SYMBOLS if cinder_symbols.is_pattern_helper(name)
                    or (cinder_symbols.is_declared(name) and name not in cinder_symbols.required("w"))}


# ---------------------------------------------------------------- Linux symbols
#
# Phoenix's Linux build is the same Rust code compiled for the SysV ABI: arguments in rdi, rsi,
# rdx, rcx, r8, r9; most calls go through the GOT; some functions the Windows build keeps apart
# are inlined. So Linux has its own finders, and its symbol map holds only what has been checked
# on Linux: the runtime installs nothing else there.

def _linux_gateway(img):
    """Gateway functions on Linux (gateway/src/transport.rs, compression.rs).

    gateway_peek(out, ptr, len) has two callers: gateway_parse_a(out, ptr, len) and
    gateway_decode(out, transport, &frame, a5, flag, a6), which calls parse_a for ordinary frames
    and has the second parser (frames over 1 MiB, e.g. a large READY) inlined. Both check the
    frame with core::str::from_utf8 through the same GOT slot just before peeking it: hooking that
    slot and keeping the two call sites' return addresses sees every inbound frame as text and
    can hand Phoenix a different one."""
    cache = img.__dict__.setdefault("_linux_gateway", {})
    if cache:
        return cache
    peek = sym_gateway_peek(img)
    callers = sorted({img.func_of(c)[0] for c in _call_sites(img, peek)})
    if len(callers) != 2:
        raise PatchError(f"gateway: expected 2 callers of gateway_peek, found {len(callers)}")
    pa = [f for f in callers if any(img.func_of(c)[0] in callers and img.func_of(c)[0] != f for c in _call_sites(img, f))]
    if len(pa) != 1:
        raise PatchError(f"gateway: expected 1 parser called by the other peek caller, found {len(pa)}")
    parse_a = pa[0]
    decode = next(f for f in callers if f != parse_a)

    def utf8_sites(func):
        """GOT calls (ff 15) followed by the call to peek within 12 instructions, with the slot."""
        ins = img.disasm(*img.func_of(func))
        out = []
        for k, x in enumerate(ins):
            if x.mnemonic != "call" or x.op_str != hex(peek):
                continue
            for y in reversed(ins[max(0, k - 12):k]):
                if y.mnemonic == "call":
                    raw = bytes(img.data[y.address:y.address + 6])
                    if raw[:2] == b"\xff\x15":
                        slot = y.address + 6 + int.from_bytes(raw[2:6], "little", signed=True)
                        out.append((y.address, slot))
                    break
        return out

    a, b = utf8_sites(parse_a), utf8_sites(decode)
    if len(a) != 1 or len(b) != 1 or a[0][1] != b[0][1]:
        raise PatchError(f"gateway: expected one from_utf8 GOT call before each peek, found {len(a)}+{len(b)}")
    slot = a[0][1]
    g0, gn = img.got
    if not g0 <= slot < g0 + gn:
        raise PatchError(f"gateway: from_utf8 slot {slot:#x} is not in .got")
    # decode's small callers: decode_text(out, transport, ptr, len, a5, a6) builds {ptr, len} in two
    # adjacent stack slots (mov [rsp+k], rdx; mov [rsp+k+8], rcx; k = 0 on the Dec 4 build, 8 on
    # 2.0.101686) and passes its address; on_message takes the transport's inflater
    # (lea r, [rsi + 0x3xx]) and decodes what it holds.
    import re
    infl = re.compile(r"^r\w+, \[r(si|14) \+ 0x3[0-9a-f]{2}\]$")
    stk = re.compile(r"^qword ptr \[rsp(?: \+ (0x[0-9a-f]+|\d+))?\], (rdx|rcx)$")

    def stores_ptr_len(ops):
        at = {"rdx": set(), "rcx": set()}
        for m, o in ops:
            s = stk.match(o) if m == "mov" else None
            if s:
                at[s.group(2)].add(int(s.group(1) or "0", 0))
        return any(k + 8 in at["rcx"] for k in at["rdx"])

    dt, om = [], []
    for f in {img.func_of(c)[0] for c in _call_sites(img, decode)}:
        fb, fe = img.func_of(f)
        ops = [(x.mnemonic, x.op_str) for x in img.disasm(fb, min(fe, fb + 0x80))]
        if fe - fb <= 0x60 and stores_ptr_len(ops):
            dt.append(f)
        elif any(m == "lea" and infl.match(o) for m, o in ops):
            om.append(f)
    if len(dt) != 1 or len(om) != 1:
        raise PatchError(f"gateway: expected 1 decode_text and 1 on_message among decode's callers, found {len(dt)}+{len(om)}")
    polls = {img.func_of(c)[0] for c in _call_sites(img, om[0])}
    if len(polls) != 1:
        raise PatchError(f"gateway: expected 1 caller of on_message, found {len(polls)}")
    cache.update({
        "gateway_parse_a": parse_a, "gateway_decode": decode,
        "gateway_utf8_got": slot, "gateway_utf8_ret_a": a[0][0] + 6, "gateway_utf8_ret_b": b[0][0] + 6,
        "gateway_decode_text": dt[0], "gateway_on_message": om[0], "gateway_poll": polls.pop(),
    })
    return cache


def _lx(name):
    return lambda img: _linux_gateway(img)[name]


def _lx_inline_icons(img, sidebar, title):
    """The icon table where the sidebar reads it itself (2.0.102033; 2.0.101989 calls icon(page)):
    right after a call of the page title function, the page it passed in esi is read again and looked
    up, `movzx esi, byte ptr [rsp + P]; ..; call title; movzx eax, byte ptr [rsp + P];
    lea rcx, [rip + icons]; movzx r, word ptr [rcx + rax*2]`."""
    import re
    ins = img.disasm(*img.func_of(sidebar))
    found = set()
    for k, x in enumerate(ins[:-3]):
        if x.mnemonic != "call" or x.op_str != f"{title:#x}":
            continue
        page = next((y.op_str.split(", ", 1)[1] for y in reversed(ins[max(0, k - 4):k])
                     if y.mnemonic == "movzx" and y.op_str.startswith("esi, byte ptr [")), None)
        a, b, c = ins[k + 1:k + 4]
        if page and (a.mnemonic, a.op_str) == ("movzx", f"eax, {page}") and b.mnemonic == "lea" \
                and b.op_str.startswith("rcx, [rip") and c.mnemonic == "movzx" \
                and re.match(r"^\w+, word ptr \[rcx \+ rax\*2\]$", c.op_str):
            found.add(rip_target(b))
    return found


def _linux_settings(img):
    """The Cinder category in User Settings on Linux (see runtime/core/settings_entry.cpp).

    Same Rust code as on Windows, different machine code: the patcher reads the offsets the
    Windows runtime decodes from x64 bytes, and passes them as fields:
      settings_page_off       HostState's selected page (u8), from the body dispatcher
      settings_prev_off       the previous page, compared against it in on_page_changed
      settings_category_table the sidebar's category table (6 x 0x40; pages at +0x30, count at +0x38)
      settings_jump_table     the body dispatcher's jump table (rel32 entries, 31 pages)
    The body dispatcher is a closure (out, id, &{state, data, vtable, window, cx}) on Linux, where
    Windows passes those five as arguments."""
    cache = img.__dict__.setdefault("_linux_settings", {})
    if cache:
        return cache
    import re
    title = _one({f for f, _ in funcs_referencing(img, "DESKTOP_PHOENIX_DEV")}
                 & {f for f, _ in funcs_referencing(img, "USER_SETTINGS_PROFILES")}, "settings page title")
    # title(out, page: sil): `movzx eax, sil; lea rcx, [rip + table]; movsxd` into 31 cases; the
    # case of the page Cinder borrows must name Developer Options.
    ins = img.disasm(*img.func_of(title))
    jt = None
    for k, x in enumerate(ins[:12]):
        if x.mnemonic == "lea" and k + 1 < len(ins) and ins[k + 1].mnemonic == "movsxd":
            jt = rip_target(x)
            break
    if jt is None:
        raise PatchError("settings page title: no jump table")
    dev = set(img.strings("Developer Options"))
    case = (jt + struct.unpack_from("<i", img.data, jt + 4 * SETTINGS_BORROWED_PAGE)[0]) & 0xFFFFFFFF
    if not any(rip_target(x) in dev for x in img.disasm(case, case + 0x60)[:16]):
        raise PatchError(f"settings page title: page {SETTINGS_BORROWED_PAGE} is not Developer Options")

    # The sidebar: the function that calls title and reads a category table (entries
    # {tag, SmolStr key, SmolStr ..., hash, &[page], count}, the first keyed USER_SETTINGS_USER_SECTION).
    key = "USER_SETTINGS_USER_SECTION"
    tables = []
    for srva in img.strings(key):
        for sec_rva, q in _qwords(img):
            for i in np.nonzero(q[:-1] == np.uint64(img.base + srva))[0]:
                if int(q[i + 1]) == len(key) and i + 6 < len(q) and int(q[i + 3]) == 7 and int(q[i + 6]) < 32:
                    tables.append(sec_rva + int(i) * 8 - 8)
    found = []
    for t in tables:
        for r in img.refs(t):
            try:
                f = img.func_of(r)[0]
            except PatchError:
                continue
            if title in _callees(img, f):
                found.append((t, f))
    if len({t for t, _ in found}) != 1 or len({f for _, f in found}) != 1:
        raise PatchError(f"settings sidebar: expected 1 category table read by the sidebar, found {len(found)}")
    table, sidebar = found[0]
    # Staff Only (holds Developer Options) must be among its six entries.
    pages = []
    for k in range(6):
        e = table + 0x40 * k
        pp, n = struct.unpack_from("<QQ", img.data, e + 0x30)
        pages.append(bytes(img.data[pp:pp + n]) if n < 32 else b"")
    staff = next((p for p in pages if SETTINGS_BORROWED_PAGE in p), None)
    if staff is None:
        raise PatchError("settings sidebar: no category holds Developer Options")
    # The staff page Cinder leaves alone when the staff pages are visible (Vendicated's patcher
    # enables Experiments by default): the one whose title case names "Experiments".
    exp = set(img.strings("Experiments"))
    keep = [pg for pg in staff if pg != SETTINGS_BORROWED_PAGE and any(
        rip_target(x) in exp for x in img.disasm(
            (jt + struct.unpack_from("<i", img.data, jt + 4 * pg)[0]) & 0xFFFFFFFF,
            ((jt + struct.unpack_from("<i", img.data, jt + 4 * pg)[0]) & 0xFFFFFFFF) + 0x60)[:16])]
    if len(keep) != 1:
        raise PatchError(f"settings sidebar: expected 1 Experiments page among {list(staff)}, found {keep}")

    visible, header, icons = set(), set(), set()
    for t in _callees(img, sidebar):
        try:
            b, e = img.func_of(t)
        except PatchError:
            continue
        if e - b > 0x200:
            continue
        xs = img.disasm(b, e)
        ops = [(x.mnemonic, x.op_str) for x in xs]
        # page_visible(page: dil, gates: rsi) -> bool: gate bits from rsi, Phoenix Dev (0x19) special.
        if ops and ops[0][0] == "movabs" and any(m == "cmp" and o.endswith(", 0x19") for m, o in ops) \
                and (("shr", "rsi, 0x38") in ops or ("shr", "rsi, 0x30") in ops):
            visible.add(t)
        # header(out, &Category): kind 3 or 2 at [out], text at out + 8.
        if ("cmp", "dword ptr [rsi], 1") in ops and ("mov", "eax, 3") in ops and ("mov", "eax, 2") in ops \
                and len({o for m, o in ops if m == "call"}) == 1:
            header.add(t)
        # icon(page) = table[page]: movzx eax, dil; lea rcx, [rip + icons]; movzx eax, word [rcx + rax*2]
        if len(xs) == 4 and ops[0] == ("movzx", "eax, dil") and xs[1].mnemonic == "lea" \
                and ops[2] == ("movzx", "eax, word ptr [rcx + rax*2]") and ops[3][0] == "ret":
            icons.add(rip_target(xs[1]))
    if not icons:
        icons = _lx_inline_icons(img, sidebar, title)

    off = _section_page_offset(img)
    dispatch = sym_settings_page_dispatch(img)
    jump = None
    xs = img.disasm(*img.func_of(dispatch))
    for k, x in enumerate(xs[:-2]):
        if x.mnemonic == "movzx" and x.op_str.endswith(f"+ {off:#x}]") and xs[k + 1].mnemonic == "lea" \
                and xs[k + 2].mnemonic == "movsxd":
            jump = rip_target(xs[k + 1])
            break
    # Its captures: `mov rX, rdx` then state at [rX], window at [rX + 0x18], cx at [rX + 0x20].
    ops = [(x.mnemonic, x.op_str) for x in xs[:80]]
    capt = next((o.split(",")[0] for m, o in ops if m == "mov" and o.endswith(", rdx")), None)
    if not capt or not all(any(m == "mov" and o.endswith(f"qword ptr [{capt}{d}]") for m, o in ops)
                           for d in ("", " + 0x18", " + 0x20")):
        raise PatchError("settings body dispatcher: captures {state, .., window, cx} not recognised")

    # on_page_changed(state, cx): reads the page and compares it with the previous one.
    changed, prev = set(), set()
    pat = re.compile(r"^byte ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$")
    for f, _ in funcs_referencing(img, "account_paneldata_and_privacy_panel"):
        ys = img.disasm(*img.func_of(f))
        for k, y in enumerate(ys[:-3]):
            if y.mnemonic in ("mov", "movzx") and y.op_str.endswith(f"+ {off:#x}]"):
                reg = y.op_str.split(",")[0]
                for z in ys[k + 1:k + 4]:
                    if z.mnemonic == "cmp" and z.op_str.startswith(reg + ","):
                        m = pat.match(z.op_str.split(", ", 1)[1])
                        if m:
                            changed.add(f)
                            prev.add(int(m.group(2), 16))
    cache.update({
        "settings_page_title": title,
        "settings_page_visible": _one(visible, "settings page_visible"),
        "settings_category_header": _one(header, "settings category header"),
        "settings_page_icons": _one(icons, "settings page icons"),
        "settings_page_dispatch": dispatch,
        "settings_page_changed": _one(changed, "settings on_page_changed"),
        "fields": {"settings_page_off": off, "settings_prev_off": _one(prev, "settings previous page"),
                   "settings_category_table": table, "settings_jump_table": jump or 0,
                   "settings_keep_page": keep[0]},
    })
    if not jump:
        raise PatchError("settings body dispatcher: jump table not found")
    return cache


def _callees(img, func):
    try:
        b, e = img.func_of(func)
    except PatchError:
        return set()
    return {int(x.op_str, 16) for x in img.disasm(b, e) if x.mnemonic == "call" and x.op_str.startswith("0x")}


def _call_idle_check(img):
    """DisableCallIdle: the check in Phoenix's call idle handler that decides whether an idle DM
    call is left (web's CallIdleManager idleTimeout, 3 minutes).

    The handler (the function naming "call_idle_disconnect", a method of the call idle manager)
    asks the experiment "2026-10-camp-in-dm" (location CallIdleManager; its accessor names
    "CallIdleManager2026-10-camp-in-dm") and leaves the call only when the accessor answers 1:
    `call accessor; [nop;] cmp rax, 1; jne skip`. The accessor answers 1 for the default and
    bucket 0, 0 for bucket 1 ("camp in DM") or when there is no config, and the skip path is the
    handler's normal end. Returns the RVA of that `cmp rax, 1` (48 83 f8 01): the runtime makes
    its immediate 0x7f while the plugin is on (the accessor never answers that, so the jne is
    always taken: bucket 1's outcome) and 01 again when it is off. 0xc4e2197 on 2.0.101989
    (handler 0xc4e1f70, accessor 0xc796890)."""
    cache = img.__dict__.setdefault("_call_idle_check_cache", {})
    if "v" in cache:
        return cache["v"]
    accessor = _one(sorted({b for b, _ in funcs_referencing(img, "CallIdleManager2026-10-camp-in-dm")}),
                    "voice_call_idle_check: the camp-in-dm experiment's accessor")
    handlers = {b for b, _ in funcs_referencing(img, "call_idle_disconnect")}
    checks = []
    for h in sorted(handlers):
        b, e = img.func_of(h)
        ins = list(img.disasm(b, e))
        for k, x in enumerate(ins):
            if x.mnemonic != "call" or x.op_str != hex(accessor):
                continue
            nxt = [i for i in ins[k + 1:k + 4] if i.mnemonic != "nop"]
            if len(nxt) < 2:
                continue
            cmp, jne = nxt[0], nxt[1]
            if bytes(cmp.bytes) != b"\x48\x83\xf8\x01" or jne.mnemonic != "jne":
                raise PatchError(f"voice_call_idle_check: {h:#x} does not test the accessor's answer with `cmp rax, 1; jne`")
            target = int(jne.op_str, 16)
            if not b <= target < e:
                raise PatchError(f"voice_call_idle_check: {h:#x}'s jne leaves the function")
            checks.append(cmp.address)
    v = _one(checks, "voice_call_idle_check: the call idle handler's check of the camp-in-dm answer")
    cache["v"] = v
    return v


def _lxs(name):
    return lambda img: _linux_settings(img)[name]


# ---------------------------------------------------------------- Linux: native settings pages

def _lx_call_index(img):
    """Every `call rel32` and `call [rip + GOT]` in .text as (site, target) arrays, sorted by
    target; built once."""
    if "_lx_calls" not in img.__dict__:
        b = img.text
        n = len(b) - 5
        idx = np.nonzero(b[:n] == 0xE8)[0]
        rel = (b[idx + 1].astype(np.int64) | (b[idx + 2].astype(np.int64) << 8) |
               (b[idx + 3].astype(np.int64) << 16) | (b[idx + 4].astype(np.int64) << 24))
        rel = np.where(rel >= 1 << 31, rel - (1 << 32), rel)
        site = idx.astype(np.int64) + img.text_rva
        tgt = site + 5 + rel
        if img.is_elf:   # -fno-plt: calls between Phoenix's own crates often go through the GOT
            gs, gt, op = img.got_calls()
            keep = op == 0x15
            site = np.concatenate([site, np.asarray(gs, dtype=np.int64)[keep]])
            tgt = np.concatenate([tgt, np.asarray(gt, dtype=np.int64)[keep]])
        order = np.argsort(tgt, kind="stable")
        img._lx_calls = (tgt[order], site[order])
    return img._lx_calls


def _lx_callers(img, target):
    t, s = _lx_call_index(img)
    lo, hi = np.searchsorted(t, target, "left"), np.searchsorted(t, target, "right")
    return [int(x) for x in s[lo:hi]]


def _lx_ncallers(img, target):
    t, _ = _lx_call_index(img)
    return int(np.searchsorted(t, target, "right") - np.searchsorted(t, target, "left"))


def _lx_fn(img, rva):
    try:
        return img.func_of(rva)
    except PatchError:
        return None


def _lx_body(img, f, limit=None):
    b, e = img.func_of(f)
    return img.disasm(b, e if limit is None else min(e, b + limit))


def _lx_moves(ins, size):
    """A move of `size` bytes: `mov edx, size` before memcpy."""
    return any(x.mnemonic == "mov" and x.op_str == f"edx, {size:#x}" for x in ins)


def _lx_direct(img, ins):
    """Call targets in order: `call rel32` and `call [rip + GOT slot]` of a function of this image."""
    img.got_calls()
    out = []
    for x in ins:
        if x.mnemonic != "call":
            continue
        if x.op_str.startswith("0x"):
            out.append(int(x.op_str, 16))
        elif x.op_str.startswith("qword ptr [rip") and x.address in img._got_by_site:
            out.append(img._got_by_site[x.address])
    return out


def _lx_scan(img, pattern, max_size=None, max_into=None):
    """Functions containing a regex match in .text: {function start: [match rvas]}."""
    import re
    d = _text_bytes(img)
    out = {}
    for m in re.finditer(pattern, d, re.S):
        rva = img.text_rva + m.start()
        fe = _lx_fn(img, rva)
        if not fe or (max_size and fe[1] - fe[0] > max_size) or (max_into and rva - fe[0] > max_into):
            continue
        out.setdefault(fe[0], []).append(rva)
    return out


def _lx_most_called(img, cands, what):
    cands = sorted(set(cands))
    if not cands:
        raise PatchError(f"{what}: not found")
    best = max(cands, key=lambda f: _lx_ncallers(img, f))
    return best


def _lx_takes_two_strs(ins):
    """Whether a SelectOption constructor has the arguments Cinder passes (SelOptNewStr in
    native_page.cpp: out rdi, value rsi and rdx, label rcx and r8). It keeps the label's length from r8
    and hands it on as a &str's length, in rdx. Its twin for a label that is a SharedString already
    takes a pointer to that in rcx, and would read Cinder's text as one."""
    kept = [x.op_str[:-len(", r8")] for x in ins[:20] if x.mnemonic == "mov" and x.op_str.endswith(", r8")]
    return any(x.mnemonic == "mov" and x.op_str == f"rdx, {n}" for n in kept for x in ins)


def _lx_code(ins):
    """A function's code without what differs between two copies of it: its own address in jumps, and
    distances to data. Calls keep their targets."""
    start, out = ins[0].address if ins else 0, []
    for x in ins:
        if x.mnemonic != "call" and x.op_str.startswith("0x"):
            out.append(f"{x.mnemonic} +{int(x.op_str, 16) - start:#x}")
        else:
            out.append(f"{x.mnemonic} [rip]" if "[rip" in x.op_str else f"{x.mnemonic} {x.op_str}")
    return out


def _lx_one_function(cands, what):
    """Of candidates (address, code, callers) the most called one, when all of them are copies of one
    function (generic code is compiled more than once). Otherwise a PatchError: how often a function is
    called says nothing about which one it is."""
    if not cands:
        raise PatchError(f"{what}: not found")
    kinds = {tuple(code) for _, code, _ in cands}
    if len(kinds) > 1:
        raise PatchError(f"{what}: {len(kinds)} different functions fit")
    return max(sorted(cands), key=lambda c: c[2])[0]


def _lx_to_return(ins):
    """A function's instructions up to its first return: what it does when nothing panics. The cleanup
    code after it calls each crate's own copies of the drops, so copies of one function differ there.
    All of it when a jump leads past that return: then code after it runs as well."""
    end = next((i for i, x in enumerate(ins) if x.mnemonic == "ret"), None)
    if end is None or not _lx_jumps_stay(ins[:end], ins[0].address, ins[end].address):
        return ins
    return ins[:end + 1]


def _lx_jumps_stay(ins, lo, hi):
    """Whether every jump in ins leads to an address from lo to hi. A jump through a register or a table
    can lead anywhere."""
    return all(x.op_str.startswith("0x") and lo <= int(x.op_str, 16) <= hi for x in ins if x.mnemonic.startswith("j"))


def _lx_steps(ins, at):
    """_lx_code up to the first return, for generic code: a direct call other than ins[at] loses its
    target, since a crate can call its own copies of the other generic functions. An indirect call keeps
    its operand, one through the GOT the address of its slot."""
    ins = _lx_to_return(ins)
    out = _lx_code(ins)
    for i, x in enumerate(ins):
        if x.mnemonic == "call" and i != at:
            if x.op_str.startswith("0x"):
                out[i] = "call"
            elif "[rip" in x.op_str:
                out[i] = f"call [{rip_target(x):#x}]"
    return out


# A register's names, the whole one first.
_LX_REGS = {names.split()[0]: tuple(names.split()) for names in (
    "rax eax ax al ah", "rbx ebx bx bl bh", "rcx ecx cx cl ch", "rdx edx dx dl dh", "rsi esi si sil", "rdi edi di dil",
    "rbp ebp bp bpl", "rsp esp sp spl", *(f"r{n} r{n}d r{n}w r{n}b" for n in range(8, 16)))}
_LX_LOST = ("rax", "rcx", "rdx", "rsi", "rdi", "r8", "r9", "r10", "r11")     # what a call may change
_LX_WIDTH = {"byte": 1, "word": 2, "dword": 4, "qword": 8, "xmmword": 16, "ymmword": 32, "zmmword": 64}


def _lx_sets(x, reg):
    """Whether an instruction writes a register (named whole: "rdx"), a part of it, or may do so."""
    m, ops = x.mnemonic.split(" ")[-1], [o.strip() for o in x.op_str.split(",")]
    names = _LX_REGS[reg]
    if m == "call":
        return reg in _LX_LOST
    if m.startswith("j") or m in ("cmp", "test", "push", "bt", "ret", "nop"):
        return False
    if ops[0] in names:
        return True
    if m in ("xchg", "xadd", "cmpxchg") and (ops[-1] in names or reg == "rax"):
        return True
    if "es:[" in x.op_str:                                       # movs, stos and the like
        return reg in ("rcx", "rsi", "rdi")
    if m in ("mul", "div", "idiv", "cqo", "cdq", "cwd", "rdtsc", "rdtscp", "xgetbv") or m == "imul" and len(ops) == 1:
        return reg in ("rax", "rdx") or m == "rdtscp" and reg == "rcx"
    return m == "cpuid" and reg in ("rax", "rbx", "rcx", "rdx") or m in ("cdqe", "cwde", "cbw") and reg == "rax"


def _lx_reads(x, reg):
    """Whether an instruction uses what is in a register, as a value or in an address."""
    import re
    first, comma, rest = x.op_str.partition(",")
    if comma and "[" not in first and (x.mnemonic in ("mov", "movabs", "lea", "movzx", "movsx", "movsxd") or
                                       x.mnemonic == "xor" and first.strip() == rest.strip()):
        text = "" if x.mnemonic == "xor" else rest
    else:
        text = x.op_str
    return any(name in _LX_REGS[reg] for name in re.findall(r"[a-z][a-z0-9]*", text))


def _lx_memory(op):
    """The memory operands of an instruction: [(registers, offset, bytes)], bytes 1 when not given."""
    out = []
    for part in op.split("[")[1:]:
        regs, offset, sign = [], 0, 1
        for word in part.split("]")[0].split(" "):
            if word in ("+", "-"):
                sign = 1 if word == "+" else -1
            elif word[:1].isdigit():
                offset += sign * int(word, 0)
            else:
                regs.append(word.split("*")[0])
        out.append((regs, offset))
    size = op.split(" ptr")[0].split(" ")[-1] if " ptr" in op else ""
    return [(regs, offset, _LX_WIDTH.get(size, 1)) for regs, offset in out]


def _lx_leaves_state(ins, at, end, slot, size):
    """Whether nothing between the call ins[at] and ins[end] reads or writes the `size` bytes at
    [rsp + slot] or takes their address: straight, or through a register known to hold an address on
    the stack. ins[at] returns the address of what it made there in rax."""
    known = {"rsp": 0}
    for i, x in enumerate(ins[:end]):
        if i > at:
            for regs, offset, wide in _lx_memory(x.op_str):
                held = [r for r in regs if r in known]
                if held and (len(regs) > 1 or known[held[0]] + offset < slot + size and known[held[0]] + offset + wide > slot):
                    return False
            if "es:[" in x.op_str or any(slot <= v < slot + size and _lx_reads(x, r) for r, v in known.items()):
                return False
        if len(known) > 1 and (x.mnemonic in ("push", "pop") or _lx_sets(x, "rsp")):
            return False
        to, _, source = x.op_str.partition(", ")
        value, memory = None, _lx_memory(source)
        if x.mnemonic == "lea" and memory and len(memory[0][0]) == 1 and memory[0][0][0] in known:
            value = known[memory[0][0][0]] + memory[0][1]
        elif x.mnemonic == "mov" and source in known:
            value = known[source]
        elif x.mnemonic in ("add", "sub") and to in known and source[:1].isdigit():
            value = known[to] + (1 if x.mnemonic == "add" else -1) * int(source, 0)
        for r in [r for r in known if r != "rsp" and _lx_sets(x, r)]:
            del known[r]
        if value is not None and to in _LX_REGS and to != "rsp":
            known[to] = value
        if i == at:
            known["rax"] = slot
    return True


def _lx_only_makes_field(ins, at):
    """Whether an App::new::<FieldState> only makes the field; ins[at] is its call of FieldState::new.
    Cinder passes (out, app, window), FieldNew in native_page.cpp: the third argument has to go on to
    FieldState::new as it came, and the new state has to go into the entity as it came. Its twins take
    a pointer to captured values there, or give the state a placeholder or a first text on the way.
    Code that can't be followed line by line (other jumps than short ones inside a part) is refused."""
    import re
    before = ins[:at]
    if any(x.mnemonic.startswith("j") for x in before):
        return False
    def last(reg):
        return next((x for x in reversed(before) if _lx_sets(x, reg)), None)
    window, state = last("rsi"), last("rdi")
    if window is None or state is None or window.mnemonic != "mov" or state.mnemonic != "lea":
        return False
    kept = window.op_str.partition(", ")[2]
    if not window.op_str.startswith("rsi, ") or kept not in _LX_REGS or kept in _LX_LOST:
        return False
    saved = [i for i, x in enumerate(before) if _lx_sets(x, kept)]
    if len(saved) != 1 or (before[saved[0]].mnemonic, before[saved[0]].op_str) != ("mov", f"{kept}, rdx") \
            or any(_lx_sets(x, "rdx") for x in before[:saved[0]]):
        return False
    m = re.match(r"^rdi, \[rsp \+ (0x[0-9a-f]+)\]$", state.op_str)
    if not m:
        return False
    moved = f"rsi, [rsp + {m[1]}]"
    end = next((i for i in range(at + 1, len(ins)) if ins[i].mnemonic == "lea" and ins[i].op_str == moved), None)
    if end is None or any(x.mnemonic == "ret" for x in ins[at:end]) \
            or not _lx_jumps_stay(ins[at:end], ins[at + 1].address, ins[end].address):
        return False
    size = next((int(x.op_str[len("edx, "):], 16) for x in ins[end:end + 4]
                 if x.mnemonic == "mov" and re.match(r"^edx, 0x[0-9a-f]+$", x.op_str)), 0)
    return size > 0 and _lx_leaves_state(ins, at, end, int(m[1], 16), size)


def _lx_location_arg(ins, at):
    """The address that the call ins[at] gets as its second argument when it is one in the program's data
    (`lea rsi, [rip + ..]`, a &'static Location), else None."""
    x = next((x for x in reversed(ins[:at]) if _lx_sets(x, "rsi")), None)
    return rip_target(x) if x is not None and x.mnemonic == "lea" and x.op_str.startswith("rsi, [rip") else None


def _lx_rc_slot(img, size, what):
    """Offset of the Rc<dyn Fn> slot Phoenix's setters fill most often on a value of `size`
    bytes: `mov [rbx + X], r; lea rax, [rip + vtable]; mov [rbx + X + 8], rax; mov edx, size`."""
    import re, collections
    d = _text_bytes(img)
    c = collections.Counter()
    pat = rb"[\x48\x4c]\x89[\x83\x8b\x93\x9b\xa3\xab\xb3\xbb](....)\x48\x8d\x05....\x48\x89\x83(....)"
    tail = b"\xba" + size.to_bytes(4, "little")
    for m in re.finditer(pat, d, re.S):
        a, b = (int.from_bytes(m.group(k), "little") for k in (1, 2))
        if b == a + 8 and a < size and tail in d[m.end():m.end() + 8]:
            c[a] += 1
    if not c:
        raise PatchError(f"{what}: no Rc setter on a {size:#x}-byte value")
    (slot, n), *rest = c.most_common(2)
    if rest and rest[0][1] * 4 > n:
        raise PatchError(f"{what}: slots {slot:#x} ({n}) and {rest[0][0]:#x} ({rest[0][1]}) are close")
    return slot


def _lx_type_into_any(img, type_name, what):
    """(into_any, size): the short AnyElement::new::<T> that names T and moves the T in."""
    import re
    found = []
    for f, e in funcs_referencing(img, type_name):
        if e - f > 0xa0:
            continue
        ins = img.disasm(f, e)
        sizes = [int(x.op_str.split(", ")[1], 16) for x in ins
                 if x.mnemonic == "mov" and re.match(r"^edx, 0x[0-9a-f]+$", x.op_str)]
        if sizes:
            found.append((f, sizes[0]))
    if len(found) != 1:
        raise PatchError(f"{what}: expected 1 short into_any naming {type_name}, found {len(found)}")
    return found[0]


def _linux_native(img):
    """What runtime/ui/native_page.cpp builds Cinder's settings pages from, on Linux: GPUI's Div
    builders and Discord's Switch, Button and Select. The same Rust as on Windows, so the same
    signatures (SysV registers); a few types are larger here, so their sizes and callback slots
    are passed as fields (ui_*), and Linux-only finders read them off this build."""
    cache = img.__dict__.setdefault("_linux_native", {})
    if "_error" in cache:
        raise PatchError(cache["_error"])
    if cache:
        return cache
    try:
        return _linux_native_find(img, cache)
    except PatchError as e:
        cache["_error"] = str(e)
        raise


def _linux_native_find(img, cache):
    import re, collections
    S, F = {}, {}
    alone = cache["_alone"] = {}    # symbols nothing else depends on that were not found, and why

    # Div::flex / flex_col: `mov rax, [div + 8]; mov rax, [rax + box]; mov byte [rax + 0x277|0x278], 1`.
    def style_setter(field, what):
        hits = _lx_scan(img, rb"\x48\x8b\x80(..)\x00\x00\xc6\x80" + field + rb"\x00\x00\x01", 0x100)
        hits = {f: v for f, v in hits.items() if _lx_moves(_lx_body(img, f), 0x88)}
        f = _one(hits, what)
        box = int.from_bytes(bytes(img.data[img.rva_to_off(hits[f][0]) + 3:img.rva_to_off(hits[f][0]) + 5]), "little")
        return f, box
    S["ui_flex"], box = style_setter(b"\x77\x02", "ui_flex")
    S["ui_flex_col"], box2 = style_setter(b"\x78\x02", "ui_flex_col")
    if box != box2:
        raise PatchError(f"ui_flex: style box {box:#x} vs {box2:#x}")
    F["ui_style_box"] = box

    # div(out, &Location): the call right before most Div::flex calls.
    c = collections.Counter()
    for s in _lx_callers(img, S["ui_flex"])[:3000]:
        prev = _lx_direct(img, img.disasm(s - 0x40, s))
        if prev:
            c[prev[-1]] += 1
    (div, n), (_, n2) = c.most_common(2)
    if n < 3 * n2:
        raise PatchError("ui_div: no clear call before Div::flex")
    S["ui_div"] = div

    # items_center / gap: style_mut(div) then a store, then the 0x88-byte move.
    ic = _lx_scan(img, rb"\xc6\x80\x79\x02\x00\x00\x04", 0x80)
    ic = [f for f in ic if _lx_moves(_lx_body(img, f), 0x88)]
    S["ui_items_center"] = _lx_most_called(img, ic, "ui_items_center")
    style_mut = _lx_direct(img, _lx_body(img, S["ui_items_center"]))[0]
    gap = _lx_scan(img, rb"\x48\x89.\xb8\x01\x00\x00\x48\x89.\xc0\x01\x00\x00", 0x80)
    gap = [f for f in gap if style_mut in _lx_direct(img, _lx_body(img, f)) and _lx_moves(_lx_body(img, f), 0x88)]
    S["ui_gap"] = _lx_most_called(img, gap, "ui_gap")

    # spacing(token) -> f32: `push rax; movzx eax, dil; cvtsi2ss xmm0, eax`, scaled by a thread local.
    sp = [img.text_rva + m.start() for m in re.finditer(re.escape(b"\x50\x40\x0f\xb6\xc7\xf3\x0f\x2a\xc0"), _text_bytes(img))]
    S["ui_spacing"] = _one(sp, "ui_spacing")

    # Div::child::<T>(out, parent, child): into_any::<T>, push onto [parent + 0x40], move 0x88.
    push = collections.Counter()
    d = _text_bytes(img)
    for m in re.finditer(rb"\x48\x8d\x7b\x40\x48\x89\xe6(?:\xe8|\xff\x15)", d):
        t = call_target(img, img.text_rva + m.start() + 7)
        if t:
            push[t] += 1
    if not push:
        raise PatchError("ui_child_div: no Div child push")
    push = push.most_common(1)[0][0]
    kids = {}
    for s in _lx_callers(img, push):
        fe = _lx_fn(img, s)
        if not fe or fe[1] - fe[0] > 0xa0:
            continue
        ins = img.disasm(*fe)
        calls = _lx_direct(img, ins)
        if _lx_moves(ins, 0x88) and push in calls and calls.index(push) >= 1:
            kids[fe[0]] = calls[:calls.index(push)]
    intos = {c[-1] for c in kids.values()}
    div_any = [t for t in intos if _lx_moves(_lx_body(img, t, 0x80), 0x88)]
    S["ui_div_into_any"] = _one(div_any, "ui_div_into_any")
    S["ui_child_div"] = _lx_most_called(img, [f for f, c in kids.items() if c == [S["ui_div_into_any"]]], "ui_child_div")
    # child::<String> converts to a SharedString, then calls child::<SharedString>'s into_any.
    str_any = {c[-1] for c in kids.values() if len(c) == 2 and c[-1] != S["ui_div_into_any"]}
    str_any = _one(str_any, "ui_child_str (into_any of a SharedString)")
    S["ui_child_str"] = _lx_most_called(img, [f for f, c in kids.items() if c == [str_any]], "ui_child_str")

    # child::<AnyElement>: copy the 0x20-byte element, push it onto the Div itself, move 0x88.
    ident = b"\x48\x89\xf8\x0f\x10\x06\x0f\x10\x4e\x10\x0f\x11\x4f\x10\x0f\x11\x07\xc3"
    idents = {img.text_rva + m.start() for m in re.finditer(re.escape(ident), d)}
    anys = []
    for t in idents:
        for s in _lx_callers(img, t):
            fe = _lx_fn(img, s)
            if not fe or fe[1] - fe[0] > 0xa0:
                continue
            ins = img.disasm(*fe)
            calls = _lx_direct(img, ins)
            if _lx_moves(ins, 0x88) and len(calls) >= 2 and calls[0] == t and calls[1] != push \
                    and any(x.op_str == "rdi, rbx" for x in ins):
                anys.append(fe[0])
    S["ui_child_any"] = _lx_most_called(img, anys, "ui_child_any")

    # Switch::new(out, id: &'static str, checked: cl): id as a static SharedString (tag 0x18) from
    # rsi/rdx; checked at +C, +C+3 = 2; the inner part (moved with `mov edx, inner`) at 0.
    sw = []
    for f, sites in _lx_scan(img, rb"\xc6\x83(..)\x00\x00\x02", 0x300).items():
        ins = _lx_body(img, f)
        ops = [x.op_str for x in ins[:16]]
        if not ("ebp, ecx" in ops and any(o.endswith(", 0x18") and o.startswith("byte ptr [rsp") for o in ops)
                and any(o.endswith("], rsi") for o in ops) and any(o.endswith("], rdx") for o in ops)):
            continue
        two = int.from_bytes(bytes(img.data[img.rva_to_off(sites[0]) + 2:img.rva_to_off(sites[0]) + 4]), "little")
        chk = [x for x in ins if x.op_str == f"byte ptr [rbx + {two - 3:#x}], bpl"]
        inner = [int(x.op_str[5:], 16) for x in ins if x.mnemonic == "mov" and re.match(r"^edx, 0x1[0-9a-f]{2}$", x.op_str)]
        if chk and inner:
            sw.append((f, two - 3, inner[0]))
    if not sw:
        raise PatchError("ui_switch_new: not found")
    f = _lx_most_called(img, [s[0] for s in sw], "ui_switch_new")
    _, checked, inner = next(s for s in sw if s[0] == f)
    S["ui_switch_new"] = f
    sw_size = (checked + 4 + 7) & ~7
    slot = checked - 0x10
    if not any(x.op_str == f"qword ptr [rbx + {slot:#x}], 0" or x.op_str == f"qword ptr [rbx + {slot:#x}], rax"
               for x in _lx_body(img, f)):
        raise PatchError(f"ui_switch_new: on_change slot {slot:#x} is not cleared")
    F.update({"ui_switch_size": sw_size, "ui_switch_inner": inner, "ui_switch_slot": slot})

    # Switch::label/description are inlined; their setters on the inner part are called with the
    # whole Switch moved right after (`mov edx, sw_size`).
    size_le = sw_size.to_bytes(4, "little")
    def inner_setter(pattern, extra, what):
        cands = [f for f in _lx_scan(img, pattern, None, 0x40) if extra(f)]
        def score(f):
            return sum(1 for s in _lx_callers(img, f) if size_le in d[s - img.text_rva:s - img.text_rva + 0xa0])
        scored = sorted(((score(f), f) for f in cands), reverse=True)
        if not scored or scored[0][0] == 0:
            raise PatchError(f"{what}: not found")
        return scored[0][1]
    S["ui_switch_inner_label"] = inner_setter(re.escape(b"\x0f\xb6\x86\x98\x00\x00\x00\x3c\xff"), lambda f: True,
                                              "ui_switch_inner_label")
    S["ui_switch_inner_description"] = inner_setter(
        rb"[\x48\x4c]\x8d[\x86\x8e\x96\x9e\xa6\xae\xb6\xbe]\xb0\x00\x00\x00",
        lambda f: b"\x48\xc7\x43\x30\xff\xff\xff\xff" in d[f - img.text_rva:f - img.text_rva + 0x80],
        "ui_switch_inner_description")

    # The forms.rs row around a Switch: div first, the spacing scale, the Switch moved in. Other pages
    # have rows of their own like that (overlay.rs: a caption below the Switch), so the file decides that
    # the div's own Location names. Code from forms.rs built into another function isn't enough.
    rows, forms = [], _lx_locations(img, "discord-desktop-kit/src/forms.rs")
    for s in _lx_callers(img, div):
        fe = _lx_fn(img, s)
        if not fe or fe[1] - fe[0] > 0x200:
            continue
        ins = img.disasm(*fe)
        calls = _lx_direct(img, ins)
        if calls and calls[0] == div and S["ui_spacing"] in calls[:6] and _lx_moves(ins, sw_size) \
                and _lx_location_arg(ins, next(i for i, x in enumerate(ins) if div in _lx_direct(img, [x]))) in forms:
            rows.append((fe[0], _lx_code(_lx_to_return(ins)), _lx_ncallers(img, fe[0])))
    try:                                    # missed alone: the functions after it don't depend on it
        S["ui_switch_row"] = _lx_one_function(rows, "ui_switch_row")
    except PatchError as e:
        alone["ui_switch_row"] = str(e)

    # Button: into_any names the type (and gives its size); Div::child::<Button> calls it.
    btn_any, btn_size = _lx_type_into_any(img, "mana_gpui::components::button::Button", "ui_button")
    cb = []
    for s in _lx_callers(img, btn_any):
        fe = _lx_fn(img, s)
        if fe and fe[1] - fe[0] < 0x100 and _lx_moves(img.disasm(*fe), 0x88):
            cb.append(fe[0])
    S["ui_child_button"] = _lx_most_called(img, cb, "ui_child_button")
    # Button::new(out, id, id_len, label: rcx): a leaf that starts with the label's move.
    bn = [f for f in _lx_scan(img, rb"\x48\x89\xf8\x48\x8b\x79\x10\x48\x89\xb8..\x00\x00\x0f\x10\x01\x0f\x11\x80", 0x300)
          if _lx_fn(img, f)[0] == f]
    bn = [f for f in bn if bytes(img.data[img.rva_to_off(f):img.rva_to_off(f) + 3]) == b"\x48\x89\xf8"]
    S["ui_button_new"] = _lx_most_called(img, bn, "ui_button_new")
    F.update({"ui_button_size": btn_size, "ui_button_slot": _lx_rc_slot(img, btn_size, "ui_button on_click")})
    try:
        F.update(_lx_button_style(img, S["ui_button_new"], btn_size))
    except PatchError:
        pass   # optional: plain buttons

    # Select: into_any names the type; Select::new is the &str constructor that also writes fields
    # past 0x400 (only Select is that large); its setters follow it.
    sel_any, sel_size = _lx_type_into_any(img, "leyline::hosted::select::Select", "ui_select")
    S["ui_select_into_any"] = sel_any
    # Select::new and Switch::new both call the builder of the inner part that takes the id: Switch::new's
    # second call. (Its first builds the default style: inline on 2.0.101989, a helper on 2.0.102033's
    # most called copy, which Select::new does not call.)
    sw_calls = _lx_direct(img, _lx_body(img, S["ui_switch_new"]))
    if len(sw_calls) < 2:
        raise PatchError("ui_select_new: Switch::new has fewer than 2 calls")
    inner_new = sw_calls[1]
    news = []
    for s in _lx_callers(img, inner_new):
        fe = _lx_fn(img, s)
        if not fe or fe[1] - fe[0] > 0x400:
            continue
        ins = img.disasm(*fe)
        ops = [x.op_str for x in ins[:12]]
        hi = [int(m.group(1), 16) for x in ins for m in [re.match(r"^\w+ ptr \[rbx \+ (0x[0-9a-f]+)\]", x.op_str)] if m]
        if any(o.endswith(", 0x18") for o in ops) and any(o.endswith("], rsi") for o in ops) \
                and any(o.endswith("], rdx") for o in ops) and hi and 0x400 <= max(hi) < sel_size:
            news.append(fe[0])
    S["ui_select_new"] = new = _lx_most_called(img, news, "ui_select_new")
    label = value = options = None
    opt_size = 0
    a = img.func_of(new)[1]
    while a < new + 0x2000:
        fe = _lx_fn(img, a)
        if not fe:
            a += 1
            continue
        ins = img.disasm(*fe)
        a = fe[1]
        if fe[1] - fe[0] > 0x200 or not _lx_moves(ins, sel_size):
            continue
        ops = [(x.mnemonic, x.op_str) for x in ins[:12]]
        if value is None and ("mov", "bpl, byte ptr [rdx]") in ops and ("cmp", "bpl, 0xff") in ops:
            value = fe[0]
        elif options is None and any(m == "imul" and re.match(r"^rcx, qword ptr \[rdx \+ 0x10\], 0x[0-9a-f]+$", o) for m, o in ops):
            options = fe[0]
            opt_size = int(next(o for m, o in ops if m == "imul").split(", ")[-1], 16)
        elif label is None and any(m == "lea" and re.match(r"^r\w+, \[rsi \+ 0x[0-9a-f]+\]$", o) for m, o in ops[:10]) \
                and ("mov", "r15, rdx") in ops and not any("rcx" in o for _, o in ops):
            label = fe[0]
    if not (label and value and options):
        raise PatchError(f"ui_select setters: label {label}, value {value}, options {options}")
    S.update({"ui_select_label": label, "ui_select_value": value, "ui_select_options": options})
    # SelectOption::new(out, value: &str, label: &str): both converted to SharedStrings, value at
    # +0x28, label at +0x40, and the option's last field (a u16 0xffff) at size - 8. The twin that takes
    # the label as a SharedString looks the same but for its arguments, and is the most called one
    # since 2.0.101989.
    tail = (opt_size - 8).to_bytes(4, "little")
    so = []
    for f in _lx_scan(img, re.escape(b"\x66\xc7\x83" + tail + b"\xff\xff"), 0x140):
        body = list(_lx_body(img, f))
        ops = [x.op_str for x in body]
        if "xmmword ptr [rbx + 0x28], xmm0" in ops and "xmmword ptr [rbx + 0x40], xmm0" in ops and _lx_takes_two_strs(body):
            so.append((f, _lx_code(body), _lx_ncallers(img, f)))
    try:                                    # missed alone: the functions after it don't depend on it
        S["ui_select_option_new_str"] = _lx_one_function(so, "ui_select_option_new_str")
    except PatchError as e:
        alone["ui_select_option_new_str"] = str(e)
    F.update({"ui_select_size": sel_size, "ui_select_option_size": opt_size,
              "ui_select_slot": _lx_rc_slot(img, sel_size, "ui_select on_change")})

    # Text fields are optional: without them the pages just have no search box or text options.
    try:
        _linux_native_text(img, S, F)
    except PatchError as e:
        F["ui_text_error"] = 1
        cache["_text_error"] = str(e)

    cache.update(S)
    cache["fields"] = F
    return cache


def _lx_button_style(img, new, size):
    """Button style fields, written by Phoenix's call sites right after Button::new:
      ui_button_icon     u16, 0xffff in new; the 0xffff word callers set to icon ids most often
      ui_button_scale    u8, 2 (medium) in new; the 2-byte callers set to 1 (small) most often
      ui_button_variant  u8; the byte callers set to the most different small values (0 primary,
                         1 secondary, 2 critical, ... 8 ghost)"""
    import re
    from collections import Counter, defaultdict
    ffff, twos = set(), set()
    reg = {}
    for x in img.disasm(*img.func_of(new)):
        m = re.match(r"^(\w+), (0x[0-9a-f]+|\d+)$", x.op_str)
        if x.mnemonic == "mov" and m:
            reg[m.group(1)] = int(m.group(2), 0)
        m = re.match(r"^(byte|word) ptr \[rax \+ (0x[0-9a-f]+)\], (\w+)$", x.op_str)
        if x.mnemonic == "mov" and m:
            v = int(m.group(3), 0) if m.group(3).startswith("0x") or m.group(3).isdigit() else reg.get(m.group(3))
            off = int(m.group(2), 16)
            if m.group(1) == "word" and v == 0xffff:
                ffff.add(off)
            elif m.group(1) == "byte" and v == 2:
                twos.add(off)
    words, bytes_ = Counter(), defaultdict(Counter)
    for site in sorted(_lx_callers(img, new))[:600]:
        A, regs = None, {}
        for x in img.disasm(site - 0x40, site + 0x140):
            if x.address < site:
                m = re.match(r"^rdi, \[rsp(?: \+ (0x[0-9a-f]+))?\]$", x.op_str)
                if x.mnemonic == "lea" and m:
                    A = int(m.group(1) or "0", 16)
                continue
            if A is None or x.address == site:
                continue
            m = re.match(r"^(r\w+), \[rsp(?: \+ (0x[0-9a-f]+))?\]$", x.op_str)
            if x.mnemonic == "lea" and m:
                regs[m.group(1)] = int(m.group(2) or "0", 16)
            m = re.match(r"^(byte|word) ptr \[(r\w+)(?: \+ (0x[0-9a-f]+))?\], (0x[0-9a-f]+|\d+)$", x.op_str)
            if x.mnemonic == "mov" and m:
                r, off = m.group(2), int(m.group(3) or "0", 16)
                if r == "rsp":
                    off -= A
                elif r in regs:
                    off += regs[r] - A
                else:
                    continue
                v = int(m.group(4), 0)
                if 0 <= off < size:
                    if m.group(1) == "word":
                        words[off] += 1
                    else:
                        bytes_[off][v] += 1
            if x.mnemonic == "call" and "rip" not in x.op_str:
                break
    icon = max(ffff, key=lambda o: words[o], default=None)
    scale = max(twos, key=lambda o: bytes_[o][1], default=None)
    variant = max(bytes_, key=lambda o: len([v for v in bytes_[o] if v < 16]), default=None)
    if icon is None or not words[icon] or scale is None or not bytes_[scale][1] or variant is None \
            or len(bytes_[variant]) < 4 or len({icon, scale, variant}) < 3:
        raise PatchError("ui_button style fields not found")
    return {"ui_button_icon": icon, "ui_button_scale": scale, "ui_button_variant": variant}


def _linux_native_text(img, S, F):
    """Text fields (search, string/number options): a leyline TextInput element over an
    Entity<FieldState> that owns the text. Same layouts as on Windows (TextInput 0x310 bytes,
    entity at +0x298, placeholder at +0x1d8; App's EntityMap at +0x28)."""
    import re, collections
    d = _text_bytes(img)
    ti_any, ti_size = _lx_type_into_any(img, "leyline::hosted::text_input::TextInput", "ui_text_input")
    F["ui_text_input_size"] = ti_size
    cti = []
    for s in _lx_callers(img, ti_any):
        fe = _lx_fn(img, s)
        if fe and fe[1] - fe[0] < 0x100 and _lx_moves(img.disasm(*fe), 0x88):
            cti.append(fe[0])
    S["ui_child_text_input"] = child = _lx_most_called(img, cti, "ui_child_text_input")

    # TextInput::new(out, &entity) and .placeholder(out, self, s): called right before the child.
    near = collections.Counter()
    for s in _lx_callers(img, child)[:400]:
        for t in _lx_direct(img, img.disasm(s - 0x100, s))[-6:]:
            near[t] += 1
    new = ph = None
    for t, _ in near.most_common(40):
        o = img.rva_to_off(t)
        head = bytes(img.data[o:o + 16])
        if new is None and re.match(rb"\x53\x48\x89\xfb\x48\x81\xc7\x98\x02\x00\x00", head):
            new = t
        if ph is None:
            ins = _lx_body(img, t, 0x60)
            if any(x.mnemonic == "lea" and re.match(r"^r\w+, \[rsi \+ 0x1d8\]$", x.op_str) for x in ins[:10]) \
                    and _lx_moves(_lx_body(img, t), ti_size):
                ph = t
    if not (new and ph):
        raise PatchError(f"ui_text_input: new {new}, placeholder {ph}")
    S["ui_text_input_new"], S["ui_text_input_placeholder"] = new, ph

    # cx.new(|window, cx| FieldState::new(window, cx)) -> Entity<FieldState>: (out, app, window).
    # Every App::new::<FieldState> calls the most-called small helper that names the type; the
    # single-line FieldState::new thunk is `push rbx; mov rcx, rdx; mov rdx, rsi; mov rbx, rdi;
    # xor esi, esi; call` (multiline: `mov esi, 1`). Most of those callers add something to the field;
    # the plain one is compiled into many crates, and one of them calls its own copies of the entity
    # map's reserve and insert.
    named = [(b, e) for b, e in funcs_referencing(img, "mana_gpui::field_state::FieldState") if 0x40 <= e - b <= 0xc0]
    if not named:
        raise PatchError("ui_field_state_new: no FieldState helper")
    helper = max((b for b, _ in named), key=lambda b: _lx_ncallers(img, b))
    thunks = {img.text_rva + m.start() for m in re.finditer(re.escape(b"\x53\x48\x89\xd1\x48\x89\xf2\x48\x89\xfb\x31\xf6\xe8"), d)}
    fsn = []
    for c in _lx_callers(img, helper):
        fe = _lx_fn(img, c)
        if not fe or not 0x120 <= fe[1] - fe[0] <= 0x400:
            continue
        ins = _lx_to_return(img.disasm(*fe))
        at = next((i for i, x in enumerate(ins) if thunks & set(_lx_direct(img, [x]))), None)
        if at is not None and _lx_only_makes_field(ins, at):
            fsn.append((fe[0], _lx_steps(ins, at), _lx_ncallers(img, fe[0])))
    S["ui_field_state_new"] = fsn = _lx_one_function(fsn, "ui_field_state_new")

    # FieldState::text(out, field, app): EntityMap::get(app + 0x28, field+0xb0 ids) for the
    # RichTextState, then a copy of its text (ptr +0x38, len +0x40).
    ft = []
    for b, e in funcs_referencing(img, "mana_gpui::components::rich_text::state::RichTextState"):
        if e - b > 0x300:
            continue
        ops = [x.op_str for x in img.disasm(b, min(e, b + 0x80))]
        if "rdi, [rdx + 0x28]" in ops and "eax, dword ptr [rsi + 0xb0]" in ops and \
                any(re.match(r"^r\w+, qword ptr \[r\w+ \+ 0x38\]$", o) for o in ops) and \
                any(re.match(r"^r\w+, qword ptr \[r\w+ \+ 0x40\]$", o) for o in ops):
            ft.append(b)
    S["ui_field_state_text"] = ftext = _lx_most_called(img, ft, "ui_field_state_text")
    S["ui_entity_map_get"] = _lx_direct(img, _lx_body(img, ftext))[0]

    # Discord's set_value closure (call_mut): takes its String (cap := -1), checks FieldState's
    # TypeId (the constant field_state_new stores in the handle), calls FieldState::set_value.
    tid = None
    for x in _lx_body(img, fsn):
        if x.mnemonic.startswith("mov") and "xmm" in x.op_str and "rip" in x.op_str:
            t = rip_target(x)
            tid = bytes(img.data[img.rva_to_off(t):img.rva_to_off(t) + 16])
            break
    if tid is None:
        raise PatchError("ui_field_set_value_call: FieldState TypeId not found")
    rts = set(img.strings("mana_gpui::components::rich_text::state::RichTextState"))
    if img._funcs is None:
        img._build_funcs()
    begs, ends = img._funcs
    found = []
    for b, e in zip(begs.tolist(), ends.tolist()):
        if not 0x80 <= e - b <= 0x180:
            continue
        w = d[b - img.text_rva:e - img.text_rva]
        j = w.find(b"\x66\x0f\x74\x05")
        if j < 0:
            continue
        c = b + j + 8 + int.from_bytes(w[j + 4:j + 8], "little", signed=True)
        if bytes(img.data[img.rva_to_off(c):img.rva_to_off(c) + 16]) != tid:
            continue
        if not re.search(rb"[\x48\x49]\xc7[\x00-\x07]\xff\xff\xff\xff|\x48\x83[\x08-\x0f]\xff", w[:0x60]):
            continue
        ins = img.disasm(b, e)
        if not any(x.op_str == "byte ptr [rax], 1" for x in ins):   # *done = 1
            continue
        for t in _lx_direct(img, ins):   # FieldState::set_value: large, names RichTextState, 2+ callers
            fe = _lx_fn(img, t)
            if fe and 0x180 <= fe[1] - fe[0] <= 0x600 and _lx_ncallers(img, t) >= 2 and \
                    any(x.mnemonic == "lea" and "rip" in x.op_str and rip_target(x) in rts for x in img.disasm(*fe)):
                found.append((e - b, b))
                break
    if not found:
        raise PatchError("ui_field_set_value_call: not found")
    call = min(found)[1]
    S["ui_field_set_value_call"] = call
    # Its FnMut vtable {drop, size 0x18, align 8, call_once, call_mut} and App::update_entity,
    # called with that vtable in r9 and the type name's length (0x22) in ecx.
    vts = []
    for sec_rva, qq in _qwords(img):
        for i in np.nonzero(qq == np.uint64(call))[0]:
            vt = sec_rva + int(i) * 8 - 0x20
            v = struct.unpack_from("<QQQ", img.data, img.rva_to_off(vt) + 8)
            if v == (0x18, 8, struct.unpack_from("<Q", img.data, img.rva_to_off(vt) + 24)[0]):
                vts.append(vt)
    vt = _one(vts, "ui_field_set_value vtable")
    F["ui_field_set_value_vtable"] = vt
    ue = set()
    for s in img.refs(vt):
        ins = img.disasm(s, s + 0x30)[:6]
        if ins and ins[0].op_str.startswith("r9, ") and any(x.op_str == "ecx, 0x22" for x in ins):
            ue.update(t for t in _lx_direct(img, ins))
    S["ui_update_entity"] = _one(ue, "ui_update_entity")
    # gpui App::notify(app: rdi, entity id: esi lo, edx hi), what a view's cx.notify() calls: the
    # setter closure's callees call it; of their callees, the one with over 1000 callers that
    # stores its id pair to the stack first thing (the key of window_invalidators_by_entity).
    # Cinder uses it to redraw one view (a scrolled modal) instead of refreshing every window.
    notify = set()
    for t in set(_lx_direct(img, _lx_body(img, call))):
        try:
            inner = set(_lx_direct(img, _lx_body(img, t)))
        except PatchError:
            continue
        for u in inner:
            if _lx_ncallers(img, u) < 1000:
                continue
            if _lx_stores_id_pair(img.disasm(u, u + 0x40)[:16]):
                notify.add(u)
    S["ui_app_notify"] = _one(notify, "ui_app_notify")


def _lx_stores_id_pair(head):
    """App::notify's head stores the entity id pair it gets in esi, edx to the stack:
    `mov dword ptr [rsp], esi; mov dword ptr [rsp + 4], r32`, r32 being edx or a copy of it
    (2.0.102033 copies it to ecx first; 2.0.102086 stores edx itself and copies it to ebp)."""
    import re
    lo = any(x.mnemonic == "mov" and x.op_str == "dword ptr [rsp], esi" for x in head)
    hi = {x.op_str.split(", ")[1] for x in head
          if x.mnemonic == "mov" and re.match(r"^dword ptr \[rsp \+ 4\], e[a-z]+$", x.op_str)}
    copies = {"edx"} | {x.op_str.split(", ")[0] for x in head if x.mnemonic == "mov" and x.op_str.endswith(", edx")}
    return lo and bool(hi) and (bool(hi & copies) or any(x.op_str == "ecx, edx" for x in head))


def _lxn(name):
    def find(img):
        cache = _linux_native(img)
        if name not in cache:
            # Some are missing alone, each with its own reason: an error here is only this symbol's (a
            # KeyError would stop every other symbol's lookup).
            why = cache.get("_alone", {}).get(name) or cache.get("_text_error")
            raise PatchError(why or f"{name}: not found")
        return cache[name]
    return find


def _linux_themes(img):
    """Themes (runtime/ui/themes.cpp, docs/themes-research.md) on Linux. Anchor: ManaTheme's
    setters, the large functions with a panic Location in mana-gpui's theme.rs. Each runs
    resolve -> set_global -> rebuild derived styles -> per-window themes -> app-wide redraw.
      theme_current          the ManaTheme global (Linux inlines cx.theme(); the global is what
                             the setters change): the setters' common callee that reads App's
                             globals map and returns the theme
      theme_resolve          the common callee that calls a palette.rs function
      theme_rebuild_derived  two calls before the redraw (after set_global)
      app_refresh_windows    the redraw's only callee with a single caller
      theme_builtin          builtin(id) -> &ThemeDef: `imul r, r, <its size>` without the +0x60
      theme_tokens_json      the built-in theme file (same as Windows)"""
    cache = img.__dict__.setdefault("_linux_themes", {})
    if "_error" in cache:
        raise PatchError(cache["_error"])
    if cache:
        return cache
    try:
        import re
        locs = _lx_location_funcs(img, "mana-gpui/src/theme.rs")
        setters = [f for f in locs if img.func_of(f)[1] - f > 0x800]
        if len(setters) < 4:
            raise PatchError(f"theme setters: {len(setters)} found")
        common = None
        for s in setters:
            c = set(_lx_direct(img, _lx_body(img, s)))
            common = c if common is None else common & c
        common = {t for t in common if _lx_fn(img, t)}
        redraw = _one({b for b, _ in funcs_referencing(img, "mana-gpui: app-wide redraw")} & common, "theme redraw")
        pal = _lx_location_funcs(img, "mana-gpui/src/palette.rs")
        resolve = _one([t for t in common if set(_lx_direct(img, _lx_body(img, t))) & pal], "theme_resolve")
        order = _lx_direct(img, _lx_body(img, setters[0]))
        i = order.index(redraw)
        rebuild = order[i - 2]
        if rebuild not in common:
            raise PatchError("theme_rebuild_derived: not a call of every setter")
        refresh = _one([t for t in set(_lx_direct(img, _lx_body(img, redraw))) if _lx_ncallers(img, t) == 1],
                       "app_refresh_windows")
        glob = []
        for t in common:
            fe = _lx_fn(img, t)
            if not fe or fe[1] - fe[0] > 0x300:
                continue
            ops = [x.op_str for x in img.disasm(*fe)[:12]]
            if any(o.startswith("xmm0, xmmword ptr [rip") for o in ops) and \
                    any(re.match(r"^qword ptr \[rdi \+ 0x[0-9a-f]{3}\], 0$", o) for o in ops):
                glob.append(t)
        current = _one(glob, "theme_current (ManaTheme global)")
        builtin = []
        for t in common:
            fe = _lx_fn(img, t)
            if not fe or fe[1] - fe[0] > 0x40:
                continue
            size = _lx_theme_def_size(img.disasm(*fe))
            if size:
                builtin.append((t, size))
        builtin, size = _one(builtin, "theme_builtin")
        cache.update({"theme_current": current, "theme_resolve": resolve, "theme_rebuild_derived": rebuild,
                      "app_refresh_windows": refresh, "theme_builtin": builtin,
                      "theme_tokens_json": _theme_tokens_json(img), "_def_size": size, "_setters": setters})
        return cache
    except PatchError as e:
        cache["_error"] = str(e)
        raise


def _lx_theme_def_size(ins):
    """The size of a ThemeDef in theme_builtin: `imul r, r, SIZE` without the +0x60 of the function that
    gives the colour table. 0xc28, and 0xc58 with 12 more colours. None in another function."""
    import re
    if any(x.op_str.endswith(", 0x60") for x in ins):
        return None
    m = next((re.match(r"^r\w+, r\w+, (0x[0-9a-f]+)$", x.op_str) for x in ins if x.mnemonic == "imul"), None)
    return int(m[1], 16) if m and 0x800 <= int(m[1], 16) < 0x4000 else None


def _lx_theme_def_id(img):
    """Where a ThemeDef has its built-in id (dark, light, ..). It is behind the colour table, so it moves
    with every colour Discord adds (0xc24, then 0xc54 with 12 more). Every setter reads it from the theme
    it starts from when there is none yet, as on Windows (_win_themes)."""
    t = _linux_themes(img)
    return _lx_def_id([_lx_body(img, f) for f in t["_setters"]],
                      lambda x: _lx_direct(img, [x]) == [t["theme_builtin"]], t["_def_size"])


def _lx_def_id(setters, is_builtin, size):
    """`call theme_builtin; mov r, rax; add r, 0x60; movzx e, byte ptr [rax + ID]` in every setter: 0x60 is
    the colour table, ID the last thing in the theme's `size` bytes. All have to agree."""
    import re
    at = set()
    for ins in setters:
        here = set()
        for k, x in enumerate(ins):
            if x.mnemonic != "call" or not is_builtin(x):
                continue
            after = ins[k + 1:k + 6]
            table = any(y.mnemonic == "add" and re.match(r"^r\w+, 0x60$", y.op_str) for y in after)
            here |= {int(m[1], 16) for y in after if table and y.mnemonic == "movzx"
                     and (m := re.match(r"^e\w+, byte ptr \[rax \+ (0x[0-9a-f]+)\]$", y.op_str))}
        at.add(_one({o for o in here if size - 0x10 <= o < size}, "theme_def_id: a setter's default theme"))
    return _one(at, "theme_def_id: the setters")


def _lx_locations(img, path):
    """The panic Locations in <desktop>/<path> (any line), Linux paths."""
    return {sec_rva + int(i) * 8
            for s in img.strings("external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/" + path)
            for sec_rva, qq in _qwords(img) for i in np.nonzero(qq == np.uint64(s))[0]}


def _lx_location_funcs(img, path):
    """Functions with a panic Location in <desktop>/<path> (any line), Linux paths."""
    found = (_lx_fn(img, site) for at in _lx_locations(img, path) for site in img.refs(at))
    return {fe[0] for fe in found if fe}


def _linux_modal(img):
    """Modals (runtime/ui/modal.cpp) on Linux. Anchor: Phoenix's open_modal::<V> monomorphs, the
    functions naming "leyline::modal::ModalView" that build a ModalHandle (type name length 0x19)
    and call a hook from the workspace hook table: `call G(app); mov r, [rax + slot]; ... mov ecx, 1;
    lea r8, [rip + opts_vt]; call r`. G returns the table; the table is copied whole from a struct
    one builder fills with `lea reg, [rip + fn]; mov [rdi + slot], reg`, which names the hooks.
      modal_open             the hook at the open-with-options slot
      modal_opts_vtable_lea  the `lea r8, [rip + vt]` of an opener (the vtable every opener passes)
      modal_close            close by key: Phoenix's Escape handler reads the top modal's key from
                             one hook (`cmp byte [out], 0xff`: none) and passes it to this one
      workspace_lookup       open's implementation calls it first (upgrade + Workspace TypeId check)
      smol_str_new           the common callee of the openers without options (key from &str)
      window_request_frame   GPUI's per-frame closure (names "frame duration"): Cinder's
                             between-frames hand-off on Linux"""
    cache = img.__dict__.setdefault("_linux_modal", {})
    if "_error" in cache:
        raise PatchError(cache["_error"])
    if cache:
        return cache
    try:
        import re
        openers = {b for b, _ in funcs_referencing(img, "leyline::modal::ModalView")}
        with_opts, no_opts = [], []
        for f in openers:
            ins = _lx_body(img, f, 0x400)
            ops = [(x.mnemonic, x.op_str) for x in ins]
            if not any(m == "mov" and re.match(r"^qword ptr \[r\w+ \+ 0x30\], 0x19$", o) for m, o in ops):
                continue
            for i, x in enumerate(ins[:-1]):
                if x.mnemonic != "call" or not x.op_str.startswith("0x"):
                    continue
                m = re.search(r"\[rax \+ (0x[0-9a-f]+)\]$", " ".join(y.op_str for y in ins[i + 1:i + 4]))
                if not m:
                    continue
                g, slot = int(x.op_str, 16), int(m.group(1), 16)
                leas = [y for y in ins[i:] if y.mnemonic == "lea" and y.op_str.startswith("r8, [rip")]
                if any(o == "ecx, 1" for _, o in ops) and leas:
                    with_opts.append((g, slot, leas[0].address, rip_target(leas[0])))
                else:
                    no_opts.append((f, g, slot))
                break
        if not with_opts:
            raise PatchError("modal openers with options: none")
        getter = _one({w[0] for w in with_opts}, "modal hook table getter")
        open_slot = _one({w[1] for w in with_opts if w[0] == getter}, "modal open slot")
        _one({w[3] for w in with_opts}, "modal options vtable")
        vt_lea = min(w[2] for w in with_opts)
        builder = _lx_scan(img, rb"\x4c\x8d[\x05\x0d\x15\x1d\x25\x2d\x35\x3d].{4}\x4c\x89[\x87\x8f\x97\x9f\xa7\xaf\xb7\xbf]"
                           + re.escape(open_slot.to_bytes(4, "little")))
        bf = _one(list(builder), "modal hook table builder")
        hooks = {}
        ins = _lx_body(img, bf)
        for a, b in zip(ins, ins[1:]):
            m = re.match(r"^qword ptr \[rdi \+ (0x[0-9a-f]+)\], (\w+)$", b.op_str)
            if a.mnemonic == "lea" and "[rip" in a.op_str and b.mnemonic == "mov" and m \
                    and a.op_str.split(",")[0] == m.group(2):
                hooks[int(m.group(1), 16)] = rip_target(a)
        if open_slot not in hooks:
            raise PatchError("modal open slot not stored by the table builder")
        # The Escape handler: [hook A](out, ...) then `cmp byte ptr [out], 0xff`, then [hook B](ws, ptr, len, app).
        close_slots = set()
        for site in _lx_callers(img, getter):
            fe = _lx_fn(img, site)
            if not fe or fe[1] - fe[0] > 0x400:
                continue
            body = img.disasm(*fe)
            for i, x in enumerate(body):
                if x.mnemonic == "call" and re.match(r"^qword ptr \[rax \+ 0x[0-9a-f]+\]$", x.op_str) and \
                        any(y.mnemonic == "cmp" and y.op_str.startswith("byte ptr [") and y.op_str.endswith(", 0xff")
                            for y in body[i + 1:i + 3]):
                    for y in body[i + 3:]:
                        m = re.match(r"^qword ptr \[rax \+ (0x[0-9a-f]+)\]$", y.op_str)
                        if y.mnemonic == "call" and m:
                            close_slots.add(int(m.group(1), 16))
                            break
        close_slot = _one(close_slots, "modal close slot (Escape handler)")
        if close_slot not in hooks:
            raise PatchError("modal close slot not stored by the table builder")
        impl = _lx_direct(img, _lx_body(img, hooks[open_slot], 0x80))
        if len(impl) != 1:
            raise PatchError(f"modal open: {len(impl)} calls")
        first = _lx_direct(img, _lx_body(img, impl[0], 0x40))
        if not first:
            raise PatchError("modal open implementation: no calls")
        lookup = first[0]
        lb = bytes(img.data[lookup:lookup + 0x60])
        if b"\x66\x0f\x74\x05" not in lb:
            raise PatchError("workspace lookup: no TypeId compare")
        common = None
        for f, g, slot in no_opts:
            if g != getter:
                continue
            body = _lx_body(img, f, 0x200)
            # calls before the hook's own `call reg` (landing pads come after it)
            cut = next((i for i, x in enumerate(body) if x.mnemonic == "call" and re.match(r"^r\w+$", x.op_str)), len(body))
            c = set(_lx_direct(img, body[:cut])) - {getter}
            common = c if common is None else common & c
        smol = _one(list(common or ()), "smol_str_new (openers without options)")
        frame = _one([b for b, _ in funcs_referencing(img, "frame duration")], "window_request_frame")
        cache.update({"modal_open": hooks[open_slot], "modal_close": hooks[close_slot],
                      "modal_opts_vtable_lea": vt_lea, "workspace_lookup": lookup, "smol_str_new": smol,
                      "window_request_frame": frame})
        return cache
    except PatchError as e:
        cache["_error"] = str(e)
        raise


LINUX_MODAL_NAMES = ["modal_open", "modal_close", "modal_opts_vtable_lea", "workspace_lookup", "smol_str_new",
                     "window_request_frame"]


LINUX_THEME_NAMES = ["theme_current", "theme_resolve", "theme_rebuild_derived", "app_refresh_windows",
                     "theme_builtin", "theme_tokens_json"]


LINUX_NATIVE_NAMES = ["ui_div", "ui_flex", "ui_flex_col", "ui_gap", "ui_spacing", "ui_child_div", "ui_child_str",
                      "ui_div_into_any", "ui_items_center", "ui_child_any", "ui_switch_new", "ui_switch_inner_label",
                      "ui_switch_inner_description", "ui_switch_row", "ui_button_new", "ui_child_button",
                      "ui_select_new", "ui_select_label", "ui_select_value", "ui_select_options",
                      "ui_select_option_new_str", "ui_select_into_any",
                      "ui_child_text_input", "ui_text_input_new", "ui_text_input_placeholder", "ui_field_state_new",
                      "ui_field_state_text", "ui_entity_map_get", "ui_field_set_value_call", "ui_update_entity",
                      "ui_app_notify"]


# Plugin element sites (runtime/ui/ui_inject.cpp): the Windows finders (_UI_SITES) fit the Linux
# build too, but for the account panel: on 2.0.101686 it is a frame region
# (discord-desktop-workspace's frame_regions/user_panel.rs, element id "panel"), absolutely placed
# at the bottom of the window, and a column wrapped around it puts the slot under the panel; its
# inner "user-panels-host" builder returns a Div, not an AnyElement. So no account panel site.
LINUX_UI_SITES = [n for n in _UI_SITES if n != "ui_site_account_panel"]


def _lx_copy_field(img, ins, k, args):
    """The field of the footer's version info that holds the text "Click to copy version" copies:
    the info is built by the call before footer_copy_text (k) writing the slot it reads in rsi (a
    wrapper that hands its out pointer on to the formatter, its tail call); the formatter joins the
    pieces with " " (`lea rcx, [rip + " "]; mov r8d, 1; call join`) and moves the joined String
    (`movups xmm0, [rsp + out]`) into a field of its out (`movups [reg + field], xmm0`)."""
    import re
    info = next((m.group(1) for y in args(k) for m in [re.match(r"^rsi, \[rsp \+ (0x[0-9a-f]+)\]$", y.op_str)]
                 if y.mnemonic == "lea" and m), None)
    wrap = None
    for j in range(k - 1, max(0, k - 40), -1):
        if ins[j].mnemonic != "call":
            continue
        setup = []   # back to the previous call, at most 10: this call pushes two stack arguments
        for y in reversed(ins[max(0, j - 10):j]):
            if y.mnemonic == "call":
                break
            setup.append(y)
        if any(y.mnemonic == "lea" and y.op_str == f"rdi, [rsp + {info}]" for y in setup):
            wrap = _lx_direct(img, [ins[j]])
            break
    if not info or not wrap:
        raise PatchError("footer: the version info's builder not found")
    calls = [t for t in _lx_direct(img, _lx_body(img, wrap[0], 0x200))]
    for f in calls:
        body = _lx_body(img, f)
        for i, x in enumerate(body):
            if x.mnemonic != "call" or i < 3:
                continue
            pre = body[max(0, i - 4):i]
            sep = next((rip_target(y) for y in pre if y.mnemonic == "lea" and y.op_str.startswith("rcx, [rip")), None)
            if not sep or not any(y.mnemonic == "mov" and y.op_str == "r8d, 1" for y in pre):
                continue
            if bytes(img.data[img.rva_to_off(sep):img.rva_to_off(sep) + 1]) != b" ":
                continue
            out = next((m.group(1) for y in pre for m in [re.match(r"^rdi, \[rsp \+ (0x[0-9a-f]+)\]$", y.op_str)]
                        if y.mnemonic == "lea" and m), None)
            for a, b in zip(body[i + 1:i + 30], body[i + 2:i + 31]):
                m = re.match(r"^xmmword ptr \[r\w+ \+ (0x[0-9a-f]+)\], xmm(\d+)$", b.op_str)
                if (out and a.mnemonic == "movups" and m and
                        re.match(rf"^xmm{m.group(2)}, xmmword ptr \[rsp \+ {out}\]$", a.op_str)):
                    return int(m.group(1), 16)
    raise PatchError("footer: the copied text's field not found")


def _lx_moved_string(ins, kv, kb):
    """Where the String passed in rcx to the call at kb was built, when it was moved into rcx's slot
    first (2.0.102033; 2.0.101989 passes its slot): just before kv, `lea rcx, [rsp + A];
    mov [rcx + 0x10], rax` (rax from [rsp + B + 0x10]) and `movaps [rcx], xmm0` (xmm0 from
    [rsp + B]), with nothing else writing rcx up to the call. Returns B as a hex string, or None."""
    import re
    lo = max(0, kv - 8)
    lea = next((j for j in range(kv - 1, lo - 1, -1) if ins[j].mnemonic == "lea"
                and re.match(r"^rcx, \[rsp \+ 0x[0-9a-f]+\]$", ins[j].op_str)), None)
    if lea is None or any(x.op_str.startswith(("rcx,", "ecx,")) for x in ins[lea + 1:kb]):
        return None
    lo16 = hi8 = None
    regs = {}
    for x in ins[lo:lea + 8]:
        m = re.match(r"^(\w+), (?:xmm|q)word ptr \[rsp \+ (0x[0-9a-f]+)\]$", x.op_str)
        if x.mnemonic in ("mov", "movups", "movaps") and m:
            regs[m.group(1)] = int(m.group(2), 16)
        m = re.match(r"^(xmm|q)word ptr \[rcx( \+ 0x10)?\], (\w+)$", x.op_str)
        if x.mnemonic in ("mov", "movups", "movaps") and m and m.group(3) in regs:
            if m.group(1) == "xmm" and not m.group(2):
                lo16 = regs[m.group(3)]
            elif m.group(1) == "q" and m.group(2):
                hi8 = regs[m.group(3)]
    if lo16 is None or hi8 != lo16 + 0x10:
        return None
    return f"{lo16:#x}"


def _lx_footer_text(img):
    """The settings footer's own text, for ui_inject.cpp to put the "settings-footer" slot inside
    Discord's build line element (under its text, above the links, where Vencord's rows are), in
    the build line's style and in the text it copies:
      footer_copy_text      the footer's only callee that turns the version info (rsi; its field
                            footer_copy_field is the copied text) into the String (out in rdi) that
                            the "settings-footer-version" builder then gets in rcx; hooked to append
                            Cinder's lines to that field first
      footer_version_child_call  the call (`call rel32` or `call [rip + GOT slot]`) after that
                            builder that adds the build line's row to the element: its child (rdx)
                            is the Div just moved there (`mov edx, size; call memcpy`); Cinder
                            hands it a column of that row and its own lines instead
      footer_version_child  that call's callee
      footer_text_new       design-system Text::new(out, variant: esi, &String, &Location), the
                            footer callee that stores a word variant and zeroes a dword colour
      footer_text_into_any  the first call after its Text is moved (`mov edx, size; call memcpy`)
    and the fields footer_text_variant (esi), footer_text_colour_off / footer_text_colour (the
    `mov dword [rsi + off], k` after Text::new), footer_text_bytes (the move's size),
    footer_text_loc (the Location in rcx, an rva), footer_row_bytes (the row Div's size) and
    footer_copy_field (where the copied text sits in the version info footer_copy_text reads)."""
    import re
    cache = img.__dict__.setdefault("_lx_footer_text", {})
    if "_error" in cache:
        raise PatchError(cache["_error"])
    if cache:
        return cache
    try:
        foot = _ui_site("ui_site_settings_footer")(img)
        ins = _lx_body(img, foot)
        ver = set(img.strings("settings-footer-version"))
        kv = next((k for k, x in enumerate(ins) if x.mnemonic == "lea" and "rip" in x.op_str and rip_target(x) in ver), None)
        if kv is None:
            raise PatchError("footer: no settings-footer-version reference")
        kb = next((k for k in range(kv, min(kv + 12, len(ins))) if ins[k].mnemonic == "call"), None)
        copy_slot = next((m.group(1) for x in ins[kv:kb] for m in [re.match(r"^rcx, \[rsp \+ (0x[0-9a-f]+)\]$", x.op_str)]
                          if x.mnemonic == "lea" and m), None)
        if copy_slot is None and kb is not None:
            copy_slot = _lx_moved_string(ins, kv, kb)
        if kb is None or copy_slot is None:
            raise PatchError("footer: the version element's builder call not as expected")
        def args(k):   # the instructions setting up call k: back to the previous call, at most 4
            out = []
            for y in reversed(ins[max(0, k - 4):k]):
                if y.mnemonic == "call":
                    break
                out.append(y)
            return out
        copy_text = None
        for k in range(kv - 1, 0, -1):
            if ins[k].mnemonic == "call" and any(y.mnemonic == "lea" and y.op_str == f"rdi, [rsp + {copy_slot}]" for y in args(k)):
                copy_text = _lx_direct(img, [ins[k]])
                break
        if not copy_text or _lx_ncallers(img, copy_text[0]) != 1:
            raise PatchError("footer: the copied text's builder not found")
        copy_field = _lx_copy_field(img, ins, k, args)
        moved = row_bytes = site = None
        for k in range(kb + 1, min(kb + 120, len(ins))):
            x = ins[k]
            if x.mnemonic != "call":
                continue
            prev = args(k)
            size = next((int(m.group(1), 16) for y in prev for m in [re.match(r"^edx, (0x[0-9a-f]+)$", y.op_str)]
                         if y.mnemonic == "mov" and m), None)
            dest = next((m.group(1) for y in prev for m in [re.match(r"^rdi, (r\w+)$", y.op_str)] if y.mnemonic == "mov" and m), None)
            if moved and any(y.mnemonic == "mov" and y.op_str == f"rdx, {moved}" for y in prev):
                site = x
                break
            if size and dest and not _lx_direct(img, [x]):   # memcpy: outside the image
                moved, row_bytes = dest, size
        if site is None or bytes(site.bytes[:1]) != b"\xe8" and bytes(site.bytes[:2]) != b"\xff\x15":
            raise PatchError("footer: the build line row's child call not found")
        news = set()
        for t in set(_lx_direct(img, ins)):
            fe = _lx_fn(img, t)
            if not fe or fe[1] - fe[0] > 0x300:
                continue
            word = zero = None
            for x in img.disasm(*fe):
                m = re.match(r"^word ptr \[r\w+ \+ (0x[0-9a-f]+)\], [a-z]\w*$", x.op_str)
                if x.mnemonic == "mov" and m:
                    word = int(m.group(1), 16)
                m = re.match(r"^dword ptr \[r\w+ \+ (0x[0-9a-f]+)\], 0$", x.op_str)
                if x.mnemonic == "mov" and m:
                    zero = int(m.group(1), 16)
            if word is not None and zero is not None:
                news.add((t, zero))
        new, colour_off = _one(news, "footer Text::new")
        k = next(k for k, x in enumerate(ins) if x.mnemonic == "call" and _lx_direct(img, [x]) == [new])
        back, fwd = ins[max(0, k - 6):k], ins[k + 1:k + 12]
        variant = loc = colour = size = into_any = None
        for x in back:
            m = re.match(r"^esi, (0x[0-9a-f]+|\d+)$", x.op_str)
            if x.mnemonic == "mov" and m:
                variant = int(m.group(1), 0)
            if x.mnemonic == "lea" and x.op_str.startswith("rcx, [rip"):
                loc = rip_target(x)
        for x in fwd:
            m = re.match(rf"^dword ptr \[r\w+ \+ {colour_off:#x}\], (0x[0-9a-f]+|\d+)$", x.op_str)
            if x.mnemonic == "mov" and m:
                colour = int(m.group(1), 0)
            m = re.match(r"^edx, (0x[0-9a-f]+)$", x.op_str)
            if x.mnemonic == "mov" and m:
                size = int(m.group(1), 16)
            if size and x.mnemonic == "call" and x.op_str.startswith("0x"):
                into_any = int(x.op_str, 16)
                break
        if None in (variant, loc, colour, size, into_any):
            raise PatchError(f"footer: Text::new call not as expected ({variant}, {loc}, {colour}, {size}, {into_any})")
        if not any(x.mnemonic == "mov" and x.op_str == f"edx, {size:#x}" for x in _lx_body(img, into_any, 0x40)):
            raise PatchError("footer: the Text into_any does not move a Text")
        cache.update({"footer_copy_text": copy_text[0], "footer_version_child_call": site.address,
                      "footer_version_child": _lx_direct(img, [site])[0],
                      "footer_text_new": new, "footer_text_into_any": into_any,
                      "fields": {"footer_text_variant": variant, "footer_text_colour_off": colour_off,
                                 "footer_text_colour": colour, "footer_text_bytes": size, "footer_text_loc": loc,
                                 "footer_row_bytes": row_bytes, "footer_copy_field": copy_field}})
        return cache
    except PatchError as e:
        cache["_error"] = str(e)
        raise


LINUX_FOOTER_NAMES = ["footer_copy_text", "footer_version_child_call", "footer_version_child", "footer_text_new",
                      "footer_text_into_any"]


def _lx_hitbox_is_hovered(img):
    """Hitbox::is_hovered(&Hitbox: rdi, &Window: rsi) -> bool on Linux, for clicks on plugin
    elements (ui/click_actions.cpp): it first compares the hitbox id with the Window's captured
    hitbox, an Option<HitboxId> {tag: u32, id: u64} (`mov ID, [rdi]; cmp dword [rsi + C], 1; ...;
    cmp [rsi + C + 8], ID`), then looks it up in the hit test, a SmallVec<[HitboxId; 8]>
    (`cmp LEN, 9`). Of the functions with that shape, the most called. Its neighbour
    should_handle_scroll has no captured hitbox, and also says yes under elements that block the
    mouse for everything but the scroll wheel."""
    import re
    cands = []
    for f in _lx_scan(img, rb"\x83\xbe....\x01", max_size=0x200, max_into=0x10):
        ops = [(x.mnemonic, x.op_str) for x in _lx_body(img, f)]
        ids = [m.group(1) for o, a in ops[:12] if o == "mov" and (m := re.match(r"^(r\w+), qword ptr \[rdi\]$", a))]
        tags = [int(m.group(1), 16) for o, a in ops[:12] if o == "cmp" and (m := re.match(r"^dword ptr \[rsi \+ (0x[0-9a-f]+)\], 1$", a))]
        if ids and tags and ("cmp", f"qword ptr [rsi + {tags[0] + 8:#x}], {ids[0]}") in ops[:12] and \
                any(o == "cmp" and re.match(r"^r\w+, 9$", a) for o, a in ops):
            cands.append((_lx_ncallers(img, f), f))
    cands.sort(reverse=True)
    if not cands or cands[0][0] < 20 or (len(cands) > 1 and cands[1][0] * 2 > cands[0][0]):
        raise PatchError(f"click_hitbox_is_hovered: {[(n, hex(f)) for n, f in cands[:3]]}")
    return cands[0][1]


def _lx_listener_fields(img):
    """For plugin element clicks on Linux: gpui Interactivity's mouse-down listeners (a Vec
    {cap, ptr, len} of Box<dyn Fn>) and App's propagate_event byte, as the Mac patcher reads them:
      app_propagate         `mov byte [app + P], 0` (stop propagation) in the listeners that call
                            Hitbox::is_hovered (app is their sixth argument, r9)
      listeners_mouse_down  the inline Vec pushes (`mov r, [rX + V + 0x10]; cmp r, [rX + V]`) whose
                            closure (the vtable `lea` after it) reads the event's button
                            (`[rsi + 0x10]`) go to two Vecs, mouse-down and mouse-up; down is the lower."""
    import re, collections
    H = _lx_hitbox_is_hovered(img)
    stop = collections.Counter()
    for f in {_lx_fn(img, c)[0] for c in _lx_callers(img, H) if _lx_fn(img, c)}:
        ins = _lx_body(img, f)
        app = {"r9"} | {m.group(1) for x in ins[:24] if x.mnemonic == "mov"
                        for m in [re.match(r"^(r\w+), r9$", x.op_str)] if m}
        for x in ins:
            m = re.match(r"^byte ptr \[(r\w+) \+ (0x[0-9a-f]+)\], 0$", x.op_str)
            if x.mnemonic == "mov" and m and m.group(1) in app:
                stop[int(m.group(2), 16)] += 1
    if not stop:
        raise PatchError("listener fields: no stop_propagation store")
    (prop, n), *rest = stop.most_common(2)
    if n < 3 or (rest and rest[0][1] * 2 > n):
        raise PatchError(f"listener fields: propagate {stop.most_common(3)}")
    d = _text_bytes(img)
    pat = re.compile(rb"[\x48\x4c]\x8b[\x80-\xbf](....)[\x48\x4c]\x3b[\x80-\xbf](....)", re.S)
    vecs = collections.Counter()
    for m in pat.finditer(d):
        a, b = int.from_bytes(m.group(1), "little"), int.from_bytes(m.group(2), "little")
        if a != b + 0x10 or not 0x100 <= b <= 0x400:
            continue
        site = img.text_rva + m.start()
        for x in img.disasm(site, site + 0x60):
            if x.mnemonic != "lea" or "rip" not in x.op_str:
                continue
            v = rip_target(x)
            if not 0 <= v < len(img.data) - 0x30:
                continue
            q = struct.unpack_from("<6Q", img.data, v)
            fe = _lx_fn(img, q[3]) if q[2] in (1, 2, 4, 8, 16) else None
            if fe:
                if any("byte ptr [rsi + 0x10]" in y.op_str for y in img.disasm(fe[0], min(fe[1], fe[0] + 0x300))[:40]):
                    vecs[b] += 1
                break
    offs = sorted(o for o, k in vecs.items() if k >= 5)
    if len(offs) != 2 or offs[1] - offs[0] != 0x18:
        raise PatchError(f"listener fields: button Vecs {[(hex(o), k) for o, k in vecs.most_common(4)]}")
    return {"listeners_mouse_down": offs[0], "app_propagate": prop}


# name -> finder. Data/slot symbols ("_got", "_ret_") are addresses, not function starts.
LINUX_SYMBOLS = [
    ("gateway_peek", sym_gateway_peek),
    ("gateway_parse_a", _lx("gateway_parse_a")),
    ("gateway_decode", _lx("gateway_decode")),
    ("gateway_utf8_got", _lx("gateway_utf8_got")),
    ("gateway_utf8_ret_a", _lx("gateway_utf8_ret_a")),
    ("gateway_utf8_ret_b", _lx("gateway_utf8_ret_b")),
    ("gateway_decode_text", _lx("gateway_decode_text")),
    ("gateway_on_message", _lx("gateway_on_message")),
    ("gateway_poll", _lx("gateway_poll")),
    ("icon_names", sym_icon_names),
    ("settings_page_title", _lxs("settings_page_title")),
    ("settings_page_visible", _lxs("settings_page_visible")),
    ("settings_category_header", _lxs("settings_category_header")),
    ("settings_page_icons", _lxs("settings_page_icons")),
    ("settings_page_dispatch", _lxs("settings_page_dispatch")),
    ("settings_page_changed", _lxs("settings_page_changed")),
] + [(n, _lxn(n)) for n in LINUX_NATIVE_NAMES] + [(n, (lambda n: lambda img: _linux_themes(img)[n])(n))
                                                   for n in LINUX_THEME_NAMES] + [(n, (lambda n: lambda img: _linux_modal(img)[n])(n)) for n in LINUX_MODAL_NAMES] + [
    ("scroll_handle_new", lambda img: _lx_scroll_handle_new(img))] + [
    ("crash_reports_gate_branch" + (f"_{i + 1}" if i else ""), (lambda i: lambda img: _lx_crash_gate_n(i)(img))(i)) for i in range(4)] + [
    (n, _ui_site(n)) for n in LINUX_UI_SITES] + [
    (n, (lambda n: lambda img: _lx_footer_text(img)[n])(n)) for n in LINUX_FOOTER_NAMES] + [
    ("click_hitbox_is_hovered", lambda img: _lx_hitbox_is_hovered(img)),
    ("paint_line", lambda img: _lx_paint_line(img)),
    ("text_align_x", lambda img: _lx_text_align_x(img)),
    ("rich_text_glyph_runs", lambda img: _lx_rich_text_glyph_runs(img)),
    ("paint_svg", lambda img: _lx_paint_svg(img))] + [
    # Outgoing gateway frames and the REST hooks (core/gateway_out.cpp, core/http.cpp): the Windows
    # finders hold on Linux (strings and call structure; checked on 2.0.101686). The functions take
    # the Windows argument order in SysV registers: buffer_frame(out, &mut self, stream, &Frame),
    # poll(out, self, cx), drop(self), encode_body(out, json, opts). rest_request itself is inlined
    # into each route on Linux, so the future's size comes as the field rest_future_size instead.
    ("bytes_static_clone", sym_bytes_static_clone),
    ("ws_buffer_frame_a", lambda img: _ws_buffer_frames(img)[0]),
    ("ws_buffer_frame_b", lambda img: _ws_buffer_frames(img)[1]),
    ("rest_encode_body", sym_rest_encode_body),
    ("rest_future_poll", lambda img: _rest_future(img)["poll"]),
    ("rest_future_drop", lambda img: _rest_future(img)["drop"])]


_LX_GPUI = _DESKTOP + "vendor/gpui/src/"


def _lx_paint_line(img):
    """gpui text_system/line.rs paint_line(rdi = Window*, rsi = &Args) on Linux, where Discord's
    newer gpui passes the line in one struct (Windows: separate arguments) and WrappedLine::paint is
    inlined into its callers, so every line of text reaches the screen here (core/inline_icons.cpp).
    The one function in .text that reads the decoration runs' length from the struct and scales it by
    their 0x5c-byte size (`imul r, [r + 0x18], 0x5c`); paint_background reads them at +8. Searched in
    all of .text: from 2.0.101989 it no longer refers to a line.rs panic location."""
    import re
    hits = set()
    for f in _lx_scan(img, rb"[\x48-\x4f]\x6b[\x40-\x7f]\x18\x5c"):
        if any(x.mnemonic == "imul" and re.match(r"^\w+, qword ptr \[\w+ \+ 0x18\], 0x5c$", x.op_str)
               for x in _lx_body(img, f)):
            hits.add(f)
    f = _one(hits, "paint_line")
    if len({img.func_of(c)[0] for c in _call_sites(img, f)}) < 2:
        raise PatchError("paint_line: fewer than 2 callers")
    return f


def _lx_text_align_x(img):
    """gpui's aligned_origin_x(align: u8, &LineLayout, text, len, Option<&WrapBoundary>, origin_x,
    align_width, row_start_x) -> f32 on Linux: where paint_line starts a row of centred or
    right-aligned text. Discord's gpui leaves trailing whitespace out of the row's width, so Cinder
    calls it rather than redo it. The call target of paint_line that walks the shaped runs backwards
    (`mov r, -SIZE` ... `add r, -SIZE`), divides by their size (a reciprocal: 0xcccccccccccccccd
    for 0x28 bytes up to 2.0.101686, 0xaaaaaaaaaaaaaaab for 0x30 from 2.0.101989) and tests characters
    for whitespace (`cmp r, 0x85`)."""
    return _lx_text_align(img)[0]


def _lx_text_align(img):
    """(aligned_origin_x, the shaped run's size in bytes): see _lx_text_align_x."""
    import re
    cache = img.__dict__.setdefault("_lx_text_align_cache", [])
    if cache:
        return cache[0]
    b, e = img.func_of(_lx_paint_line(img))
    recip = {"0xcccccccccccccccd": 5, "0xaaaaaaaaaaaaaaab": 3}
    hits = {}
    for t in {int(x.op_str, 16) for x in img.disasm(b, e) if x.mnemonic == "call" and x.op_str.startswith("0x")}:
        try:
            tb, te = img.func_of(t)
        except PatchError:
            continue
        body = img.disasm(tb, te)
        divs = {recip[x.op_str.split(", ")[-1]] for x in body
                if x.mnemonic == "movabs" and x.op_str.split(", ")[-1] in recip}
        if len(divs) != 1 or not any(x.mnemonic == "cmp" and x.op_str.endswith(", 0x85") for x in body):
            continue
        moved = {2**64 - v for x in body if x.mnemonic == "mov"
                 for m in [re.match(r"^\w+, (0xffffffffffff[0-9a-f]{4})$", x.op_str)] if m
                 for v in [int(m.group(1), 16)]}
        added = {int(m.group(1), 16) for x in body if x.mnemonic == "add"
                 for m in [re.match(r"^\w+, -(0x[0-9a-f]+)$", x.op_str)] if m}
        d = divs.pop()
        sizes = {n for n in moved & added if 0x20 <= n <= 0x60 and n % 8 == 0 and n % d == 0
                 and (n // d) & (n // d - 1) == 0}
        if len(sizes) == 1:
            hits[tb] = sizes.pop()
    f = _one(set(hits), "text_align_x")
    cache.append((f, hits[f]))
    return cache[0]


def _lx_rich_text_glyph_runs(img):
    """mana rich_text's span painter on Linux (rdi = the span: Arc<LineLayout> at +0x20, text SmolStr
    at +0x28, as on Windows). Its runs paint passes paint_line an empty text, so Cinder keeps the
    span while it paints (core/inline_icons.cpp). The paint_line caller of at most 0x100 bytes that
    passes its r9 on as the Window (`mov rdi, r9`) is the runs paint; the span painter is its
    caller that reads the span's text (`add rdi, 0x28`)."""
    pl = _lx_paint_line(img)
    runs = set()
    for c in _call_sites(img, pl):
        b, e = img.func_of(c)
        if e - b <= 0x100 and any(x.mnemonic == "mov" and x.op_str == "rdi, r9" for x in img.disasm(b, e)):
            runs.add(b)
    runs = _one(runs, "shaped_line_paint_runs")
    hits = set()
    for c in _call_sites(img, runs):
        b, e = img.func_of(c)
        if any(x.mnemonic == "add" and x.op_str == "rdi, 0x28" for x in img.disasm(b, e)):
            hits.add(b)
    return _one(hits or _span_painter_over_helper(img, runs), "rich_text_glyph_runs")


def _lx_paint_svg(img):
    """gpui Window::paint_svg(window, &bounds, path, svg, len, &transform, &color, cx) on Linux, the
    8 arguments of the Windows one: Discord's gpui added a 9th, an Option (None: dword +8 = -1) that
    this wrapper passes as None. The callee is the function svg.rs calls with the window's scale
    factor read from rdi (`[rdi + 0x43d4]`; 0x57d4 on canary 2.0.102113) and the option checked
    (`cmp dword [r + 8], -1`); the wrapper is its small caller that stores that -1."""
    import re, collections
    calls = collections.Counter()
    for f in _location_funcs_any(img, _LX_GPUI + "elements/svg.rs"):
        b, e = img.func_of(f)
        calls.update(int(x.op_str, 16) for x in img.disasm(b, e) if x.mnemonic == "call" and x.op_str.startswith("0x"))
    inner = set()
    for t, n in calls.items():
        if n < 2:
            continue
        try:
            b, e = img.func_of(t)
        except PatchError:
            continue
        ins = img.disasm(b, e)
        if (any(re.search(r"\[rdi \+ 0x[4-7][0-9a-f]{3}\]", x.op_str) for x in ins[:40]) and
                any(x.mnemonic == "cmp" and re.match(r"^dword ptr \[\w+ \+ 8\], -1$", x.op_str) for x in ins)):
            inner.add(b)
    inner = _one(inner, "paint_svg (9 arguments)")
    wrap = set()
    for c in _call_sites(img, inner):
        b, e = img.func_of(c)
        if e - b <= 0x40 and any(x.mnemonic == "mov" and x.op_str.endswith("], 0xffffffff") for x in img.disasm(b, e)):
            wrap.add(b)
    return _one(wrap, "paint_svg")


def _lx_scroll_handle_new(img):
    """gpui's ScrollHandle::new() on Linux and Windows: it allocates the state and two Rcs, the offset (0x20)
    and one of Discord's fork (0x30, initialised `mov dword [rax + 0x20], -1; mov byte [rax + 0x28], 2`),
    then fills the state: no active item (`mov byte [S + 0x38], 2`), the Rcs at 0x40 and 0x48, and
    bounds and max offset zeroed from 0x50 (the layout native_page's scrollbar reads)."""
    import re
    hits = set()
    for f in _lx_scan(img, rb"\xc7[\x40-\x47]\x20\xff\xff\xff\xff\xc6[\x40-\x47]\x28\x02", max_size=0x200):
        ops = [(x.mnemonic, x.op_str) for x in _lx_body(img, f)]
        regs = {m.group(1) for mn, o in ops if mn == "mov" for m in [re.match(r"^byte ptr \[(r\w+) \+ 0x38\], 2$", o)] if m}
        for r in regs:
            if (any(mn == "mov" and re.match(rf"^qword ptr \[{r} \+ 0x40\], r\w+$", o) for mn, o in ops) and
                    any(mn == "mov" and re.match(rf"^qword ptr \[{r} \+ 0x48\], r\w+$", o) for mn, o in ops) and
                    any(mn == "movups" and o.startswith(f"xmmword ptr [{r} + 0x50]") for mn, o in ops)):
                hits.add(f)
    return _one(hits, "scroll_handle_new")


def _lx_crash_gate(img):
    """The crash-report gate's DSN-is-None checks on Linux (`cmp qword [rsp + X], -1; je NO_DSN`),
    one per path through the CRASH_REPORTS variable. NO_DSN is the block that builds the status
    "no DSN in this build" (a 0x14-byte string copied with movups, so no plain lea refers to it).
    The runtime makes each je unconditional before Phoenix's main() runs: status Disabled, no crash
    report (listing libcinder.so) leaves the machine. The Linux counterpart of crash-reports-off
    (Windows) and mac_symbols.crash_gate_branches."""
    import re
    nodsn = set(img.strings("no DSN in this build"))
    if not nodsn:
        raise PatchError("crash gate: no 'no DSN in this build' string")
    d = _text_bytes(img)
    sites = []
    # movups/movaps/lea with a rip-relative operand (optional REX), target = end of instruction + disp
    for m in re.finditer(rb"[\x40-\x4f]?(?:\x0f[\x10\x28]|\x8d)[\x05\x0d\x15\x1d\x25\x2d\x35\x3d](....)", d, re.S):
        if img.text_rva + m.end() + int.from_bytes(m.group(1), "little", signed=True) in nodsn:
            sites.append(img.text_rva + m.start())
    fns = {_lx_fn(img, a) for a in sites} - {None}
    if len(fns) != 1:
        raise PatchError(f"crash gate: {len(fns)} functions load 'no DSN in this build'")
    beg, end = fns.pop()
    ins = list(img.disasm(beg, end))
    site = max(a for a in sites if beg <= a < end)
    targets = {int(x.op_str, 16) for x in ins if x.mnemonic.startswith("j") and x.op_str.startswith("0x")}
    before = [t for t in targets if beg <= t <= site]
    if not before:
        raise PatchError("crash gate: no branch into the no-DSN block")
    block = max(before)
    if not any(x.mnemonic == "mov" and x.op_str == "esi, 0x14" for x in ins if block <= x.address < site):
        raise PatchError("crash gate: the no-DSN block does not allocate its 20-byte message")
    hits = [y.address for x, y in zip(ins, ins[1:])
            if y.mnemonic == "je" and y.op_str == hex(block) and x.mnemonic == "cmp" and x.op_str.endswith(", -1")]
    if not 1 <= len(hits) <= 4:
        raise PatchError(f"crash gate: {len(hits)} DSN checks into the no-DSN block")
    return hits


class Absent(PatchError):
    """An optional symbol this build simply does not have (not a failed search)."""


def _lx_crash_gate_n(i):
    def find(img):
        hits = _lx_crash_gate(img)
        if i >= len(hits):
            raise Absent(f"crash gate: no branch {i + 1}")
        return hits[i]
    return find


def _lx_element_id(img):
    """Interactivity's element_id (Option<ElementId>, tag byte 0xff = None) on Linux: mana's Scroll
    gives its div the id "mana-scroll" when it has none: `call interactivity; cmp byte [rax + X], 0xff`."""
    import re
    offs = set()
    for f, _ in funcs_referencing(img, "mana-scroll"):
        for x in _lx_body(img, f, 0x200):
            m = re.match(r"^byte ptr \[rax \+ (0x[0-9a-f]+)\], 0xff$", x.op_str)
            if x.mnemonic == "cmp" and m:
                offs.add(int(m.group(1), 16))
                break
    return {"ui_element_id": _one(offs, "ui_element_id (mana-scroll)")}


def _lx_request_frame_force(img):
    """The force_render byte of GPUI's RequestFrameOptions on Linux (field request_frame_force), as
    patcher/mac_ui_symbols.py finds it on macOS: the per-frame closure (window_request_frame) keeps
    the options pointer, and while the App is borrowed it remembers the byte in its env
    (`movzx eA, byte ptr [rO + F]; ...; or byte ptr [rE + L], aL`); the draw decision reads the remembered
    byte again and clears it (`mov byte ptr [rE + L], 0`). F is the option byte (0x11 on
    2.0.101686, as on macOS). The runtime sets it to force a draw (native_page_request_redraw)."""
    import re
    f = _linux_modal(img)["window_request_frame"]
    ins = _lx_body(img, f, 0x800)
    # The env pointer is reloaded between the two, so only the env offset L is compared, and on
    # 2.0.101989 one instruction sits between the movzx and the or.
    cleared = {m.group(1) for x in ins if x.mnemonic == "mov"
               for m in [re.match(r"^byte ptr \[r\w+ \+ (0x[0-9a-f]+)\], 0$", x.op_str)] if m}
    hits = set()
    for k, a in enumerate(ins):
        ma = re.match(r"^e(\w+), byte ptr \[r\w+ \+ (0x[0-9a-f]+)\]$", a.op_str)
        if a.mnemonic != "movzx" or not ma:
            continue
        for b in ins[k + 1:k + 4]:
            mb = re.match(r"^byte ptr \[r\w+ \+ (0x[0-9a-f]+)\], (\w+)$", b.op_str)
            if b.mnemonic == "or" and mb and mb.group(1) in cleared \
                    and mb.group(2) in (ma.group(1)[0] + "l", ma.group(1) + "b"):
                hits.add(int(ma.group(2), 16))
    off = _one(hits, "request_frame_force")
    if not 0x10 <= off < 0x18:
        raise PatchError(f"request_frame_force: {off:#x} is outside the options' flag bytes")
    return {"request_frame_force": off}


def _lx_viewport(img):
    """gpui Window's viewport_size (Size<Pixels>: width, height as f32) on Linux: of the offsets that
    code reads as an f32 pair (`movss xmm, [reg + X]` and `[reg + X + 4]` in one function), the one
    the most functions read (gpui's viewport_size() is inlined everywhere: 114 functions on
    2.0.101686, the next offset 59). The runtime checks the value before using it."""
    import re, collections
    d = _text_bytes(img)
    if img._funcs is None:
        img._build_funcs()
    begs = img._funcs[0]
    per = collections.defaultdict(set)
    for m in re.finditer(rb"\xf3[\x40-\x4f]?\x0f\x10([\x80-\xbf])(....)", d, re.S):
        if (m.group(1)[0] & 7) == 4:
            continue
        off = int.from_bytes(m.group(2), "little")
        if not 0x800 <= off < 0x40000:
            continue
        a = img.text_rva + m.start()
        per[off].add(int(begs[np.searchsorted(begs, a, "right") - 1]))
    score = sorted(((len(per[o] & per.get(o + 4, set())), o) for o in per if o % 4 == 0), reverse=True)
    if len(score) < 2 or score[0][0] < 40 or score[0][0] * 2 < score[1][0] * 3:
        raise PatchError(f"ui_window_viewport: {[(hex(o), n) for n, o in score[:3]]}")
    return {"ui_window_viewport": score[0][1]}


def _lx_scroll_handle(img):
    """Interactivity's tracked_scroll_handle (Option<ScrollHandle>, an Rc<RefCell<ScrollHandleState>>)
    on Linux. gpui's prepaint for a scrolled div loads it (`mov R, [rdi + X]`), then, under the
    RefCell's borrow, stores the overflow and the bounds into the state
    (`movups [R + 0x50], xmm` bounds, `mov byte [R + 0x6a], 0` scroll_to_bottom): the runtime reads
    bounds (+0x50) and max_offset (+0x60) of a handle it gives its own scrolling box."""
    import re
    offs = set()
    # `[r + 0x6a]`; r12, which canary 2.0.102113 uses, takes one byte more (0x24)
    for f in _lx_scan(img, rb"\xc6(?:[\x40-\x43\x45-\x47]|\x44\x24)\x6a\x00", max_into=0x100):
        loads = {}
        bounds = clear = None
        for x in _lx_body(img, f, 0x100):
            m = re.match(r"^(r\w+), qword ptr \[rdi \+ (0x[0-9a-f]+)\]$", x.op_str)
            if x.mnemonic == "mov" and m and 0x200 <= int(m.group(2), 16) < 0x1000:
                loads[m.group(1)] = int(m.group(2), 16)
            m = re.match(r"^xmmword ptr \[(r\w+) \+ 0x50\], xmm\d+$", x.op_str)
            if x.mnemonic == "movups" and m:
                bounds = m.group(1)
            m = re.match(r"^byte ptr \[(r\w+) \+ 0x6a\], 0$", x.op_str)
            if x.mnemonic == "mov" and m:
                clear = m.group(1)
        if bounds and bounds == clear and bounds in loads:
            offs.add(loads[bounds])
    return {"ui_scroll_handle": _one(offs, "ui_scroll_handle (div prepaint)")}


def _lx_rail_items(img):
    """The server list's items slice (ptr, len) in RailView on Linux, for ui_inject's rail_home:
    the rail item builder (out, &RailView, index, ...) starts with `cmp rdx, [rsi + LEN]`, then
    `mov r, [rsi + LEN - 8]` and `shl r, 4` (16-byte items)."""
    import re
    f = _ui_site("ui_site_rail_item")(img)
    ins = _lx_body(img, f, 0x80)
    for k, x in enumerate(ins):
        m = re.match(r"^rdx, qword ptr \[rsi \+ (0x[0-9a-f]+)\]$", x.op_str)
        if x.mnemonic == "cmp" and m:
            n = int(m.group(1), 16)
            ops = [(y.mnemonic, y.op_str) for y in ins[k + 1:k + 8]]
            if any(mn == "mov" and op.endswith(f"qword ptr [rsi + {n - 8:#x}]") for mn, op in ops) and \
                    any(mn == "shl" and op.endswith(", 4") for mn, op in ops):
                return {"rail_items": n - 8}
    raise PatchError("rail_items: the rail item builder's bounds check not found")


def linux_fields(img):
    """Numbers the Linux runtime reads from the map's "fields" (offsets, data addresses)."""
    out, errors = {}, []
    for fn in (lambda: _linux_settings(img)["fields"], lambda: _linux_native(img)["fields"],
               lambda: _lx_element_id(img), lambda: _lx_viewport(img),
               lambda: _lx_scroll_handle(img), lambda: _lx_rail_items(img),
               lambda: _lx_footer_text(img)["fields"], lambda: {"theme_def_id": _lx_theme_def_id(img)},
               lambda: _lx_listener_fields(img),
               lambda: _lx_request_frame_force(img),
               lambda: {"text_run_size": _lx_text_align(img)[1]},
               lambda: {"rest_future_size": _rest_future(img)["size"]}):
        try:
            out.update(fn())
        except PatchError as e:
            errors.append(("fields", str(e)))
    return out, errors
# From the declarations, like OPTIONAL_SYMBOLS. linux.py does not enforce it: every missing symbol
# turns its feature off (cinder_symbols.py).
LINUX_OPTIONAL_SYMBOLS = {name for name, _ in LINUX_SYMBOLS
                          if cinder_symbols.is_declared(name) and name not in cinder_symbols.required("l")}


# PTB and canary ship the same app under their own exe name (buildinfo.CHANNEL_EXES): the patches
# and symbols listed for discord.exe are theirs too.
CHANNEL_APP_EXES = ("discordptb.exe", "discordcanary.exe")


def file_key(img):
    """The file name PATCHES and SYMBOLS list an image under (lowercase; the app is discord.exe)."""
    import os
    here = os.path.basename(img.path).lower()
    return "discord.exe" if here in CHANNEL_APP_EXES else here


def symbol_names(img):
    """The symbols symbols(img) looks for, in order."""
    if img.is_elf:
        return [name for name, _ in LINUX_SYMBOLS]
    here = file_key(img)
    return [name for name, _, file in SYMBOLS if file == here]


def failed(err):
    """The reason to give for a name whose finder ended in anything but a PatchError: something it did not
    expect in this build. The name is missing then, and the scan goes on. Running out of memory says nothing
    about the build, so that still ends the scan (a map with holes would be kept)."""
    if isinstance(err, MemoryError):
        raise err
    tb = err.__traceback__
    while tb.tb_next:
        tb = tb.tb_next
    return f"its finder failed: {type(err).__name__}: {err} ({tb.tb_frame.f_code.co_name}, line {tb.tb_lineno})"


def symbols(img, progress=None, found=None, needs=()):
    """progress(done, total, name), if given, is called before each symbol is looked up;
    found(name, rva) after each one that is found (also those found late, through callers).

    needs (a Windows app): names a build can't do without. When one of them isn't found, and can't be found late
    either, the rest isn't looked for: that one is the last of the errors then."""
    if img.is_elf:
        out, errors = {}, []
        for i, (name, fn) in enumerate(LINUX_SYMBOLS):
            if progress:
                progress(i, len(LINUX_SYMBOLS), name)
            try:
                rva = fn(img)
                out[name] = {"rva": rva, "head": bytes(img.data[rva:rva + 16]).hex()}
                if found:
                    found(name, rva)
            except Absent:
                pass
            except PatchError as err:
                errors.append((name, str(err)))
            except Exception as err:
                errors.append((name, failed(err)))
        return out, errors
    here = file_key(img)
    out, errors, refused = {}, [], set()
    todo = [s for s in SYMBOLS if s[2] == here]
    last = {n for n in needs if n not in VIA}
    for i, (name, fn, file) in enumerate(todo):
        if errors and errors[-1][0] in last:
            break
        if progress:
            progress(i, len(todo), name)
        try:
            rva = fn(img)
        except Absent:       # another symbol does its work here: not missing
            continue
        except Refused as err:
            errors.append((name, str(err)))
            refused.add(name)
            continue
        except Exception as err:
            if not isinstance(err, PatchError):   # nobody knows what it met: no other way to the name either
                errors.append((name, failed(err)))
                refused.add(name)
                continue
            # The finder (scan or byte pattern) no longer fits: find the function by the source
            # files and strings it references instead (anchor_rules.py; checked on every build
            # the rules were made on, and every rule must name the same function).
            try:
                rva, why = _anchor(img, name)
            except Exception as e:
                rva, why = None, failed(e)
            if rva is None:
                errors.append((name, str(err) + (f"; anchors: {why}" if why else "")))
                continue
        off = img.rva_to_off(rva)
        out[name] = {"rva": rva, "head": bytes(img.data[off:off + 16]).hex()}
        if found:
            found(name, rva)
    if errors and errors[-1][0] in last:
        return out, errors
    # Helpers with no strings of their own: through the call windows of callers found above (or
    # found by their own reference rules), until nothing more turns up.
    todo = {n for n, _ in errors if n in VIA and n not in refused}
    progress = True
    while todo and progress:
        progress = False
        known = {k: v["rva"] for k, v in out.items()}
        for name in sorted(todo):
            import anchor_rules
            try:
                rva, _ = anchor_rules.resolve_via(img, VIA[name], known)
            except Exception as err:
                errors = [(n, failed(err) if n == name else e) for n, e in errors]
                todo.discard(name)
                continue
            if rva is not None:
                off = img.rva_to_off(rva)
                out[name] = {"rva": rva, "head": bytes(img.data[off:off + 16]).hex()}
                if found:
                    found(name, rva)
                known[name] = rva
                todo.discard(name)
                progress = True
    errors = [(n, e) for n, e in errors if n not in out]
    # Functions found whose structs the runtime builds itself: dropped where the layout moved.
    for name, check in LAYOUT_CHECKS.items():
        if name in out:
            try:
                check(img, out[name]["rva"])
            except Exception as err:
                del out[name]
                errors.append((name, str(err) if isinstance(err, PatchError) else failed(err)))
    return out, errors


def _render_image_shift(img):
    """How far RenderImage's fields sit past where core/inline_icons.cpp first built them (0 or 8),
    read from gpui's RenderImage::new, which Phoenix inlines in a few places:
        +0xf0 + S   the id                      +0x138 + S  1.0
        +0xf8 + S   the frames, up to +0x138 + S (SmallVec<[Frame; 1]>, 0x40 bytes)
        +0          0 (S = 0) or a pointer (S = 8)
        +0x50 + S   2 (a byte)                  +0xe4 + S   0xffffffff
    2.0.101321 (0x9cbe789) and 2.0.101652 (0xa5e7f19): 0. 2.0.101989 (0xb813df7, 0xea4de96): 8, a
    new first field, an Arc of nothing (`mov ecx, 0x10; mov edx, 8; call alloc`, counts 1 and 1),
    that every constructor sets. Every constructor found must agree."""
    import re
    cache = img.__dict__.setdefault("_render_image_shift", [])
    if cache:
        return cache[0]
    sec = next(s for s in img.pe.sections if s.Name.startswith(b".text"))
    d = bytes(img.data)
    lo = sec.PointerToRawData
    shifts, arc_alloc = set(), False
    for scale in (0x138, 0x140):
        sh = scale - 0x138
        pat = re.compile(rb"[\x40-\x4f]?\xc7[\x80-\x87]" + scale.to_bytes(4, "little") + rb"\x00\x00\x80\x3f")
        for m in pat.finditer(d, lo, lo + sec.SizeOfRawData):
            at = m.start() - lo + sec.VirtualAddress
            ins = [x for x in _raw_disasm(img, at - 0x48, 0xe8)]
            k = next((i for i, x in enumerate(ins) if x.address == at), None)
            mm = k is not None and re.match(r"dword ptr \[(r\w+) \+ ", ins[k].op_str)
            if not mm:
                continue
            reg = mm.group(1)
            after = [x.op_str for x in ins[max(0, k - 2):k + 20]]
            need = [f"qword ptr [{reg} + {0xf0 + sh:#x}], ", f"byte ptr [{reg} + {0x50 + sh:#x}], 2",
                    f"dword ptr [{reg} + {0xe4 + sh:#x}], 0xffffffff"]
            need += [f"xmmword ptr [{reg} + {off + sh:#x}], " for off in (0xf8, 0x108, 0x118, 0x128)]
            if not all(any(op.startswith(n) for op in after) for n in need):
                continue
            head = {op for op in after if op.startswith(f"qword ptr [{reg}], ")}
            if head != ({f"qword ptr [{reg}], 0"} if sh == 0 else {f"qword ptr [{reg}], rax"}):
                raise PatchError(f"render image: the constructor at {at:#x} starts the image with {sorted(head)}")
            if sh:
                ops = [(x.mnemonic, x.op_str) for x in ins[:k]]
                for i in range(len(ops) - 3):
                    if ops[i:i + 3] == [("mov", "ecx, 0x10"), ("mov", "edx, 8"), (ops[i + 2][0], ops[i + 2][1])] \
                            and ops[i + 2][0] == "call" and ("mov", "qword ptr [rax], 1") in ops[i + 3:] \
                            and ("mov", "qword ptr [rax + 8], 1") in ops[i + 3:]:
                        arc_alloc = True
            shifts.add(sh)
    if len(shifts) != 1:
        raise PatchError(f"render image: constructors with shifts {sorted(shifts)}")
    sh = shifts.pop()
    if sh and not arc_alloc:
        raise PatchError("render image: no constructor shows the first field to be an Arc of nothing")
    cache.append(sh)
    return sh


def _raw_disasm(img, rva, size):
    """Decodes `size` bytes from `rva` whether or not a function table entry covers them (gpui's
    small constructors are leaf functions without one)."""
    from capstone import Cs, CS_ARCH_X86, CS_MODE_64
    o = img.rva_to_off(rva)
    return list(Cs(CS_ARCH_X86, CS_MODE_64).disasm(bytes(img.data[o:o + size]), rva))


def _check_paint_image(img, rva):
    """core/inline_icons.cpp builds the Arc<RenderImage> it hands to paint_image itself: RenderImage
    (at ArcInner+0x10) with its ImageId at +0xf0, frame count at +0xf8 and Frame at +0x100, each
    S bytes later (render_image_shift: 8 on 2.0.101989, where a new first field is an Arc).
    paint_image must read RenderImage at +0xf4/+0xf8/+0x100 plus S, or Cinder's image would be
    misread: refuse the function then (images off)."""
    import re
    sh = _render_image_shift(img)
    begin, end = img.func_of(rva)
    seen = {}
    for ins in img.disasm(begin, end):
        m = re.search(r"(dword|byte|qword) ptr \[(r\w+) \+ (0x[0-9a-f]+)\]", ins.op_str)
        if m and ins.mnemonic in ("mov", "movzx", "movss") and not ins.op_str.startswith(m.group(1)):
            seen.setdefault(m.group(2), set()).add((m.group(1), int(m.group(3), 16)))
    want = {("dword", 0xf4 + sh), ("byte", 0xf8 + sh), ("qword", 0x100 + sh)}
    if not any(want <= fields for fields in seen.values()):
        raise PatchError(f"paint_image: RenderImage is not read at the offsets Cinder builds it with "
                         f"(shift {sh:#x}: ImageId +{0xf0 + sh:#x}, frames +{0xf8 + sh:#x}, Frame +{0x100 + sh:#x}), "
                         f"images in text off")


def _check_update_entity(img, rva):
    """native_page.cpp calls it with the set_value closure and a value it built: a String and 8 zero bytes
    behind it. Dropped where the closure reads further, or can't be read."""
    end = _set_value_reads(img, sym_ui_field_set_value_call(img))
    if not 0x18 <= end <= 0x20:
        raise PatchError(f"update_entity: the set_value closure reads {end:#x} bytes of its value, not 0x18 to 0x20")


def _menu_ctx_message(img, builder):
    """The message pointer's offset in the message menu's context (0x40 on 2.0.101989 and 2.0.102180): the
    builder loads the context with `mov R, [rdx]`, and the message is the field it uses most (nearly every
    item reads it) and reads the first 8 bytes of (the message's id)."""
    from collections import Counter
    ins = list(img.disasm(builder, img.func_of(builder)[1]))
    reg = _menu_ctx_direct(img, builder) or \
        next((m[1] for x in ins[:32] if x.mnemonic == "mov" and (m := re.match(r"(r\w+), qword ptr \[rdx\]$", x.op_str))), None)
    if reg is None:
        raise PatchError("menu_ctx_message: the message menu builder does not load its context")
    loads, ids = Counter(), Counter()
    for k, x in enumerate(ins):
        m = re.match(r"(r\w+), qword ptr \[" + reg + r" \+ (0x[0-9a-f]+|\d+)\]$", x.op_str) if x.mnemonic == "mov" else None
        if not m:
            continue
        loads[int(m[2], 0)] += 1
        if any(y.mnemonic == "mov" and y.op_str.endswith(f", qword ptr [{m[1]}]") for y in ins[k + 1:k + 4]):
            ids[int(m[2], 0)] += 1
    top = loads.most_common(2)
    if not top or (len(top) > 1 and top[0][1] < 2 * top[1][1]) or ids[top[0][0]] < 3:
        raise PatchError(f"menu_ctx_message: no field stands out as the message: {[(hex(o), n, ids[o]) for o, n in top]}")
    return top[0][0]


def _check_message_menu_ctx(img, rva):
    """context_menu.cpp reads the message through the field menu_ctx_message, whose window is one instruction
    pair. Without the field the runtime takes an old build's offset, so the menu needs both to agree."""
    import fields
    from native_fields import FIELDS
    value = fields.find(img, sys.modules[__name__], rva, FIELDS["menu_ctx_message"])
    proven = _menu_ctx_message(img, rva)
    if value != proven:
        raise PatchError(f"message_menu_entry_item: menu_ctx_message would be {value:#x}, the builder reads the message at {proven:#x}")


def _holds_argument(ins, at, reg, first):
    """Whether the register `reg` still holds the argument that came in the register `first` when ins[at]
    runs. Copies are followed in the order of the code, through registers and the rbp frame; anything else
    that writes a copy, and a call for the registers it may change, ends it. Code right after a `jmp` that is
    only reached by jumps from further up (canary 2.0.102307) goes on with what all of those still held."""
    import re
    last = {}       # {address: the last instruction that jumps there}
    for k, x in enumerate(ins):
        if x.mnemonic[0] == "j" and x.op_str.startswith("0x"):
            last[x.op_str] = k
    jumped, after_jmp = {}, False
    full = lambda r: next(iter(sorted((n for n in _reg_family(r) if n[0] == "r" and n[-1] not in "bwd"), key=len)))
    held = {first}
    for k, x in enumerate(ins[:at + 1]):
        if after_jmp and (here := hex(x.address)) in jumped and last[here] < k:
            held = jumped[here]
        if k == at:
            break
        after_jmp = x.mnemonic == "jmp"
        if x.mnemonic[0] == "j" and x.op_str.startswith("0x"):
            jumped[x.op_str] = jumped.get(x.op_str, held) & held
        if x.mnemonic == "call":
            held -= {"rax", "rcx", "rdx", "r8", "r9", "r10", "r11"}
            continue
        if x.mnemonic in ("cmp", "test", "push", "pop") or x.mnemonic[0] == "j" or not x.op_str:
            continue   # (a pop belongs to a way out of the function)
        dst, _, src = x.op_str.partition(", ")
        copied = x.mnemonic == "mov" and src in held
        if (slot := re.fullmatch(r"\w+ ptr (\[rbp [+-] 0x[0-9a-f]+\])", dst)):
            dst = f"qword ptr {slot.group(1)}"
        elif re.fullmatch(r"[a-z][a-z0-9]{1,3}", dst) and not re.match(r"[xyz]mm|[cdefgs]s$", dst):
            dst = full(dst)
        else:
            continue
        held = held | {dst} if copied else held - {dst}
    return reg in held


def _settings_page_reads(img, rva):
    """The dispatcher's instructions, and for each of its jump tables on the page byte (where, register of the state)."""
    import re
    ins = list(img.disasm(*img.func_of(rva)))
    page = f"+ {_section_page_offset(img):#x}]"
    at = [k for k, x in enumerate(ins[:-2]) if x.mnemonic == "movzx" and x.op_str.endswith(page)
          and ins[k + 1].mnemonic == "lea" and ins[k + 2].mnemonic == "movsxd"]
    base = [re.search(r"\[(r\w+) \+", ins[k].op_str) for k in at]
    return ins, [(k, m and m.group(1)) for k, m in zip(at, base)]


def _staff_pages(img):
    """The pages the runtime borrows (find_category in core/settings_entry.cpp): the first three of the sidebar
    category that holds Developer Options."""
    off = img.rva_to_off(_settings(img)["table"])
    for k in range(6):
        ptr, n = struct.unpack_from("<QQ", img.data, off + 0x40 * k + 0x30)
        if not 0 < n < 32:
            break
        pages = list(img.data[(at := img.rva_to_off(ptr - img.base)):at + n])
        if SETTINGS_BORROWED_PAGE in pages:
            return pages[:3]
    raise PatchError(f"settings sidebar: no category holds page {SETTINGS_BORROWED_PAGE}")


def _check_pages_drawn(img, name, ins, reads):
    """The dispatcher draws the borrowed pages itself: each has a case of its own in the jump table. Page 1's case
    draws nothing, because Discord draws that page somewhere else. Canary 2.0.102220 has the staff pages there too:
    the runtime's hook is never asked for them, and Cinder's rows would open Discord's internal pages."""
    if elsewhere := _drawn_elsewhere(img, ins, reads):
        raise PatchError(f"{name}: pages {elsewhere} are drawn somewhere else, Cinder can't take them over")


def _drawn_elsewhere(img, ins, reads):
    """The borrowed pages with page 1's empty case."""
    pages, out = _staff_pages(img), set()
    for k, _ in reads:
        cases = struct.unpack_from("<31i", img.data, img.rva_to_off(rip_target(ins[k + 1])))
        out |= {p for p in pages if cases[p] == cases[1]}
    return sorted(out)


def sym_settings_page_has_view(img):
    """has(&views: rcx, &page: rdx) -> bool: what User Settings asks to know whether a page is drawn by a view of its
    own; the body dispatcher is only called if not. Canary 2.0.102307 has such views for the staff pages, and the
    runtime answers no for the ones that are Cinder's. As on Linux (scanner/src/finders/settings.rs): the function
    that draws User Settings asks it about its map of views and, on a yes, the settings themselves; it is a hash
    map's contains_key, and nothing else asks it."""
    import re
    if not _drawn_elsewhere(img, *_settings_page_reads(img, sym_settings_page_dispatch(img))):
        raise Absent("settings_page_has_view: the body dispatcher draws the staff pages")
    body = _one({b for b, _ in funcs_referencing(img, "us-sidebar-native")}
                & {b for b, _ in funcs_referencing(img, "dom-user-settings")}, "function that draws User Settings")
    ins = [x for x in img.disasm(*img.func_of(body)) if x.mnemonic != "nop"]
    ops = [(x.mnemonic, x.op_str) for x in ins]
    tested = lambda k: ops[k + 1:k + 2] == [("test", "al, al")] and ops[k + 2:k + 3] and ops[k + 2][0] == "je"
    hits = set()
    for k, (mnemonic, target) in enumerate(ops):
        if mnemonic != "call" or not target.startswith("0x") or not tested(k):
            continue
        args = ops[max(0, k - 4):k]
        if ("mov", "byte ptr [rdx], al") not in args or not any(m == "lea" and re.match(r"rcx, \[r\w+ \+ 0x", o) for m, o in args):
            continue
        asks = next((j for j in range(k + 1, min(k + 20, len(ops))) if ops[j][0] == "call"), None)
        if asks is None or not tested(asks) or not any(m == "mov" and re.fullmatch(r"rax, qword ptr \[rax \+ 0x38\]", o)
                                                       for m, o in ops[k + 1:asks]):
            continue
        f = int(target, 16)
        look = [(x.mnemonic, x.op_str) for x in img.disasm(*img.func_of(f))]
        first = next((j for j, (m, _) in enumerate(look) if m == "cmp"), len(look))
        if look[first:first + 1] == [("cmp", "qword ptr [rcx + 0x18], 0")] and look[first + 1][0] == "je" \
                and ("xor", "eax, eax") in look and len(list(_call_sites(img, f))) == 1:
            hits.add(f)
    return _one(hits, "settings_page_has_view")


def _check_settings_dispatch(img, rva):
    """The runtime's hook reads the page from the settings state in rdx: (out, state, data, vtable, window,
    cx). Canary 2.0.102155 calls it with (out, a u32, &{state, data, vtable, window, cx}): reading the page
    from that number crashes Discord as soon as its settings open."""
    ins, reads = _settings_page_reads(img, rva)
    if not reads or not all(state and _holds_argument(ins, k, state, "rdx") for k, state in reads):
        raise PatchError(f"settings_page_dispatch: {rva:#x} does not take the settings state as its second argument")
    _check_pages_drawn(img, "settings_page_dispatch", ins, reads)


def _check_settings_dispatch_closure(img, rva):
    """The other form: (out, a u32, &{state, data, vtable, window, cx}). The runtime's hook takes the state, the
    window and the cx from that list. Proven here: the five are read from the third argument; the page comes from
    the first; the third is used as a vtable (its fourth entry is called); the last is a context, the App at +0
    and the entity's id at +8 and +0xc. The window is the one that is left."""
    import re
    ins, reads = _settings_page_reads(img, rva)
    loaded = {}      # {offset in the list: (where, register)}, the first read of each
    for k, x in enumerate(ins):
        if x.mnemonic == "mov" and (m := re.fullmatch(r"(r\w+), qword ptr \[(r\w+)(?: \+ (0x[0-9a-f]+|\d+))?\]", x.op_str)) \
                and _holds_argument(ins, k, m[2], "r8"):
            loaded.setdefault(int(m[3] or "0", 0), (k, m[1]))

    def used(slot, form):
        """Whether an instruction reads through this value of the list, as `form` says ({} is its register)."""
        start, reg = loaded[slot]
        return any(re.search(form.format(reg), x.op_str) and _holds_argument(ins[start + 1:], k, reg, reg)
                   for k, x in enumerate(ins[start + 1:]))
    if set(loaded) != {0, 8, 0x10, 0x18, 0x20}:
        why = "does not take a list of five values as its third argument"
    elif not reads or not all(state and k > loaded[0][0] and _holds_argument(ins[loaded[0][0] + 1:], k - loaded[0][0] - 1, state, loaded[0][1])
                              for k, state in reads):
        why = "does not read the page from the list's first value"
    elif not used(0x10, r"^rax, qword ptr \[{} \+ 0x18\]"):
        why = "does not use the list's third value as a vtable"
    elif not all(used(0x20, form) for form in (r", qword ptr \[{}\]", r", dword ptr \[{} \+ (?:0x)?8\]", r", dword ptr \[{} \+ 0xc\]")):
        why = "does not use the list's last value as a context"
    elif _stack_args(img, rva) != 4:
        why = "takes more than the registers' arguments"
    else:
        if _drawn_elsewhere(img, ins, reads):
            try:
                sym_settings_page_has_view(img)      # with it the runtime has the dispatcher draw them
            except PatchError:
                _check_pages_drawn(img, "settings_page_dispatch_closure", ins, reads)
        return
    raise PatchError(f"settings_page_dispatch_closure: {rva:#x} {why}")


def _takes_at_most(name, n):
    """The runtime's hook of `name` passes on n arguments. A function with more would read the rest from
    Cinder's stack: refuse it, however it was found."""
    def check(img, rva):
        args = _stack_args(img, rva)
        if args is None or args > n:
            raise PatchError(f"{name}: {rva:#x} takes {args or 'an unknown number of'} arguments, not up to {n}")
    return check


# {symbol: how many arguments its hook passes on}, for hooks whose finders don't count them themselves
HOOK_ARGS = {
    "channel_list_item": 8, "channel_list_label": 8, "dm_row_render": 8, "dm_row_render_view": 4, "dm_order_update": 8, "hover_bar_render": 8, "hover_bar_quick": 4, "quick_reactions_list": 4, "quick_reactions_take": 4,
    "rtc_panel_text": 8, "rtc_status_label": 8, "char_counter_render": 8, "emoji_query": 12, "reply_quote": 12, "reply_quote_b": 12,
    "header_author_name": 16, "header_time_build": 20, "header_time_build_21": 21, "tile_paint": 8, "tile_paint_5": 5, "ui_site_rail_item": 12, "ui_site_typing": 12, "ui_site_channel_toolbar": 12,
    "profile_roles_section": 16, "gif_picker_new": 5,   # its start value (3rd) only passes through
    **{f"ui_site_chatbar_{kind}": 5 for kind in ("gift", "gif", "sticker", "emoji", "apps", "send")},
}
LAYOUT_CHECKS = {"paint_image": _check_paint_image,
                 "ui_update_entity": _check_update_entity,
                 "message_menu_entry_item": _check_message_menu_ctx,
                 "settings_page_dispatch": _check_settings_dispatch,
                 "settings_page_dispatch_closure": _check_settings_dispatch_closure,
                 **{name: _takes_at_most(name, n) for name, n in HOOK_ARGS.items()},
                 "dm_row_render": _check_dm_row_render,
                 **{f"member_row_{kind}": _check_member_row(kind) for kind in "abc"},
                 **{name: _check_theme(name) for name in ("theme_resolve", "theme_rebuild_derived", "theme_builtin")}}


def _load_anchors():
    try:
        import native_anchors as m
    except ImportError:
        return {}, {}
    return m.ANCHORS, getattr(m, "VIA", {})


ANCHORS, VIA = _load_anchors()


def _anchor(img, name):
    if name not in ANCHORS:
        return None, None
    import anchor_rules
    return anchor_rules.resolve_symbol(img, ANCHORS[name])


# ---------------------------------------------------------------- runtime loader

def add_entry_loader(data, dll, record=None):
    """Return new PE bytes that load `dll` from the app folder before the real entry.

    Discord.exe sets DependentLoadFlags = LOAD_LIBRARY_SEARCH_SYSTEM32, so a
    DLL added to its import table is never found. Instead a new code section holds a stub:

        sub  rsp, 28h
        lea  rcx, [rip+name]          ; L"<dll>"
        xor  edx, edx
        mov  r8d, 200h                ; LOAD_LIBRARY_SEARCH_APPLICATION_DIR
        call [rip+LoadLibraryExW]     ; existing IAT slot
        add  rsp, 28h
        jmp  <__scrt_common_main_seh>

    The entry point itself is NOT moved: ntdll calls it through a Control
    Flow Guard check, and our stub is not in the CFG table (fast-fail 0xa).
    The MSVC entry is `sub rsp,28h; call cookie_init; add rsp,28h; jmp main_seh`;
    that final direct `jmp` (not CFG-checked) is redirected to the stub, which
    runs after the security cookie is initialised. Only this one DLL name is looked up
    in the app folder; every other import stays System32-only. If the DLL is
    missing, LoadLibraryExW fails and the app starts unmodded. The (already
    invalid) Authenticode certificate is stripped.

    With a `record` list, also appends what was done, for build.json's edits and the patch maps
    (docs/patch-maps.md): a strip_cert entry, byte edits (PE header fields, the new section header
    and the entry's tail jmp; header offsets are their own RVAs) and an append_section entry.
    """
    import hashlib
    import struct
    pe = pefile.PE(data=bytes(data), fast_load=True)
    pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_IMPORT"]])
    oh = pe.OPTIONAL_HEADER
    iat = [i.address - oh.ImageBase for e in pe.DIRECTORY_ENTRY_IMPORT if e.dll.lower() == b"kernel32.dll"
           for i in e.imports if i.name == b"LoadLibraryExW"]
    if len(iat) != 1:
        raise PatchError("entry loader: no kernel32!LoadLibraryExW import")
    out = bytearray(data)
    sec = oh.DATA_DIRECTORY[4]
    if sec.VirtualAddress:
        if record is not None:
            blob = bytes(data[sec.VirtualAddress:sec.VirtualAddress + sec.Size])
            record.append({"kind": "strip_cert", "offset": hex(sec.VirtualAddress), "size": sec.Size,
                           "file_size": len(data), "blob_sha256": hashlib.sha256(blob).hexdigest(),
                           "why": "drop the Authenticode certificate (and anything after it)"})
        del out[sec.VirtualAddress:]
    last = pe.sections[-1]
    falign, salign = oh.FileAlignment, oh.SectionAlignment
    up = lambda v, a: (v + a - 1) // a * a
    va = up(last.VirtualAddress + max(last.Misc_VirtualSize, last.SizeOfRawData), salign)
    raw_off = up(len(out), falign)
    entry_rva = oh.AddressOfEntryPoint
    eoff = pe.get_offset_from_rva(entry_rva)
    head = bytes(data[eoff:eoff + 0x20])
    cs = Cs(CS_ARCH_X86, CS_MODE_64)
    ins = list(cs.disasm(head, entry_rva))
    shape = [x.mnemonic for x in ins[:4]]
    if shape != ["sub", "call", "add", "jmp"] or ins[3].size != 5 or ins[3].bytes[0] != 0xE9:
        raise PatchError(f"entry loader: unexpected entry shape {shape}")
    tail = ins[3].address
    entry = int(ins[3].op_str, 16)          # original jmp target
    name = dll.encode("utf-16-le") + b"\0\0"
    stub_len = 4 + 7 + 2 + 6 + 6 + 4 + 5
    o_name = up(stub_len, 16)
    rel = lambda at, size, tgt: struct.pack("<i", tgt - (va + at + size))
    code = b"\x48\x83\xEC\x28"
    code += b"\x48\x8D\x0D" + rel(len(code), 7, va + o_name)
    code += b"\x31\xD2"
    code += b"\x41\xB8\x00\x02\x00\x00"
    code += b"\xFF\x15" + rel(len(code), 6, iat[0])
    code += b"\x48\x83\xC4\x28"
    code += b"\xE9" + rel(len(code), 5, entry)
    assert len(code) == stub_len
    body = code + b"\xCC" * (o_name - len(code)) + name
    raw_size = up(len(body), falign)
    hdr_off = last.get_file_offset() + 40
    first_raw = min(x.PointerToRawData for x in pe.sections if x.PointerToRawData)
    if hdr_off + 40 > min(oh.SizeOfHeaders, first_raw):
        raise PatchError("entry loader: no room for another section header")
    # code | initialized data | execute | read
    out[hdr_off:hdr_off + 40] = struct.pack("<8sIIIIIIHHI", b".vpload\0", len(body), va, raw_size, raw_off, 0, 0, 0, 0, 0x60000060)
    out += b"\0" * (raw_off - len(out))
    out += body + b"\0" * (raw_size - len(body))
    fh = pe.FILE_HEADER.get_file_offset()
    struct.pack_into("<H", out, fh + 2, pe.FILE_HEADER.NumberOfSections + 1)
    o = oh.get_file_offset()
    # redirect the entry's tail jmp to the stub (entry point unchanged)
    toff = pe.get_offset_from_rva(tail)
    out[toff:toff + 5] = b"\xE9" + struct.pack("<i", va - (tail + 5))
    struct.pack_into("<I", out, o + 56, up(va + len(body), salign))       # SizeOfImage
    struct.pack_into("<I", out, o + 64, 0)                                # CheckSum
    struct.pack_into("<II", out, o + 112 + 4 * 8, 0, 0)                   # security dir
    if record is not None:
        hdr = oh.SizeOfHeaders
        i = 0
        while i < hdr:                      # header changes as byte edits, runs at most 8 bytes apart
            if out[i] == data[i]:
                i += 1
                continue
            j = i
            k = i + 1
            while k < hdr and k - j <= 8:
                if out[k] != data[k]:
                    j = k
                k += 1
            record.append({"rva": hex(i), "old": bytes(data[i:j + 1]).hex(), "new": bytes(out[i:j + 1]).hex(),
                           "why": "PE header: .vpload section, SizeOfImage, CheckSum, security dir"})
            i = j + 1
        record.append({"rva": hex(tail), "old": bytes(data[toff:toff + 5]).hex(), "new": bytes(out[toff:toff + 5]).hex(),
                       "why": f"entry tail jmp -> .vpload stub {va:#x} (loads {dll})"})
        record.append({"kind": "append_section", "name": ".vpload", "rva": hex(va), "offset": hex(raw_off),
                       "raw_size": raw_size, "characteristics": "0x60000060", "body": body.hex(),
                       "why": f"stub that loads {dll} from the app folder, then jumps to {entry:#x}"})
    return bytes(out)



# Experiments gating who may use Phoenix at all ("No Access: This client is only available for
# select users"). Only when asked for (update.py --app-access, or launcher.json's app_access, which
# install.ps1 sets).
#
# The patch changes one answer, the gate's: a short function B that asks the experiment's evaluator
# E (call E; cmp al, 1; sete al) gets `mov al, 1; nop` in place of the sete, so it answers yes.
# Its first checks stay, and E is left as it is: the exposure log, the evaluator's only other
# caller, still gets the user's own value. They are found from that log, a small function X that
# names one of these experiments: it calls a wrapper W (a lock around E), compares the result with
# 2 (none) and passes it on to the logger. Anything that doesn't fit exactly is refused, also when E
# takes more than the settings it reads (then it may answer for other experiments, too) or is used in
# a way that isn't one of the two calls.
APP_ACCESS_EXPERIMENTS = [
    "2026-11-phoenix-app-access", "2026-12-phoenix-app-access", "2026-12-phoenix-app-access-desktop",
    "2027-01-phoenix-app-access", "2027-01-phoenix-app-access-desktop",
    "2027-02-phoenix-app-access", "2027-02-phoenix-app-access-desktop",
    "2027-03-phoenix-app-access", "2027-03-phoenix-app-access-desktop",
]
ACCESS_STOCK = bytes.fromhex("0f94c0")     # sete al
ACCESS_OPEN = bytes.fromhex("b00190")      # mov al, 1; nop
ACCESS_OLD = bytes.fromhex("b001c3")       # mov al, 1; ret: how older patches changed the evaluator itself
_ACCESS_SMALL = 0x60                       # most bytes X and W may have
_ACCESS_GATE_MAX = 0x40                    # most bytes B may have
_ACCESS_NEAR = 0x40                        # how near a definition E must point


def _qwords(img):
    if "_qwords_cache" in img.__dict__:
        return img._qwords_cache
    out = img._qwords_cache = []
    for sn in (".rdata", ".data"):
        s = img.secs.get(sn)
        if s is None:
            continue
        raw = bytes(img.data[s.PointerToRawData:s.PointerToRawData + (s.SizeOfRawData // 8) * 8])
        out.append((s.VirtualAddress, np.frombuffer(raw, dtype=np.uint64)))
    return out


def _access_disasm(img, beg, end):
    """img.disasm, also for an image without a disassembler of its own (a mapped one)."""
    cs = getattr(img, "cs", None) or Cs(CS_ARCH_X86, CS_MODE_64)
    off = img.rva_to_off(beg)
    return list(cs.disasm(bytes(img.data[off:off + end - beg]), beg))


def _access_target(x):
    return int(x.op_str, 16) if x.op_str.startswith("0x") else None


def _access_rip_targets(code):
    out = []
    for x in code:
        m = re.search(r"\[rip ([+-]) (0x[0-9a-f]+)\]", x.op_str)
        if m:
            d = int(m.group(2), 16)
            out.append(x.address + x.size + (d if m.group(1) == "+" else -d))
    return out


def _access_rel32(img, target):
    """(call sites, jump sites) of every `call`, `jmp` and `jcc` rel32 in .text that lands on target. One
    pass in pieces, so a mapped image needs no copy of its code."""
    t = img.secs[".text"]
    calls, jumps, piece = [], [], 1 << 22
    for at in range(0, max(t.SizeOfRawData - 5, 0) + 1, piece):
        off = t.PointerToRawData + at
        b = np.frombuffer(bytes(img.data[off:off + min(piece + 5, t.SizeOfRawData - at)]), dtype=np.uint8)
        n = len(b) - 4
        op = b[:n]
        before = np.concatenate(([0], op[:-1]))   # 0f 8x: x's byte, right before the rel32 like e8 and e9
        jcc = ((op & 0xF0) == 0x80) & (before == 0x0F)
        idx = np.nonzero((op == 0xE8) | (op == 0xE9) | jcc)[0]
        rel = np.zeros(len(idx), dtype=np.uint32)
        for k in range(4):
            rel |= b[idx + 1 + k].astype(np.uint32) << np.uint32(8 * k)
        site = idx.astype(np.int64) + t.VirtualAddress + at
        for i in np.nonzero(site + 5 + rel.view(np.int32) == target)[0]:
            (calls if op[idx[i]] == 0xE8 else jumps).append(int(site[i]))
    return sorted(set(calls)), sorted(set(jumps))


def _access_other_users(img, beg, end, jumps):
    """What uses the function beg..end other than by a call: jumps to it, its address in the code, and
    pointers to it in the data. Someone who gets there that way wouldn't show among its callers."""
    out = [f"a jump at {j:#x}" for j in jumps if not beg <= j < end]
    out += [f"its address in the code at {s:#x}" for s in img.refs(beg)]
    for va, a in _qwords(img):
        out += [f"a pointer at {va + int(i) * 8:#x}" for i in np.nonzero(a == img.base + beg)[0]]
    # short jumps, from the functions right next to it (their two bytes alone would match by chance)
    at, last = beg - 0x90, beg + 0x90
    while at < last:
        try:
            fb, fe = img.func_of(at)
        except PatchError:
            at += 1
            continue
        if fb != beg:
            out += [f"a jump at {x.address:#x}" for x in _access_disasm(img, fb, fe)
                    if x.size == 2 and x.mnemonic.startswith("j") and _access_target(x) == beg]
        at = max(fe, at + 1)
    return out


def _access_args(img, beg, end):
    """The instructions in beg..end that write the second to fourth argument (rdx, r8, r9)."""
    cs = Cs(CS_ARCH_X86, CS_MODE_64)
    cs.detail = True
    off, out = img.rva_to_off(beg), []
    for x in cs.disasm(bytes(img.data[off:off + end - beg]), beg):
        names = {x.reg_name(r) for r in x.regs_access()[1]}
        if names & {"rdx", "edx", "dx", "dl", "dh"} or any(re.fullmatch(r"r[89][dwb]?", n) for n in names):
            out.append(f"{x.mnemonic} {x.op_str} at {x.address:#x}")
    return out


def _access_slots(img):
    """Where the experiments' names sit as &'static str slices (pointer, length) in .rdata/.data,
    and the pointers to those. (no slot, False) when no name is in the build at all."""
    qws = _qwords(img)
    slots, present = set(), False
    for name in APP_ACCESS_EXPERIMENTS:
        strs = img.strings(name)
        present = present or bool(strs)
        for st in strs:
            for va, a in qws:
                for i in np.nonzero(a[:-1] == img.base + st)[0]:
                    if int(a[i + 1]) == len(name):
                        slots.add(va + int(i) * 8)
    for va, a in qws:
        for slot in list(slots):
            for i in np.nonzero(a == img.base + slot)[0]:
                slots.add(va + int(i) * 8)
    return slots, present


def _access_logs(img):
    """(X, W) for every small function X naming an app-access experiment with one call (W), a
    `cmp al, 2` and a jmp at its end."""
    out = set()
    strs = {name: img.strings(name) for name in APP_ACCESS_EXPERIMENTS}
    if hasattr(img, "find_refs"):   # a mapped image: all of them in one pass
        img.find_refs([st for v in strs.values() for st in v])
    for name in APP_ACCESS_EXPERIMENTS:
        for st in strs[name]:
            for site in img.refs(st):
                try:
                    beg, end = img.func_of(site)
                except PatchError:
                    continue
                if end - beg > _ACCESS_SMALL:
                    continue
                code = _access_disasm(img, beg, end)
                calls = [_access_target(x) for x in code if x.mnemonic == "call"]
                if (len(calls) == 1 and calls[0] is not None and code and code[-1].mnemonic == "jmp"
                        and any(x.mnemonic == "cmp" and x.op_str == "al, 2" for x in code)):
                    out.add((beg, calls[0]))
    return sorted(out)


class AccessChanged(PatchError):
    """The evaluator isn't Discord's own any more: an older patch made it answer yes everywhere."""


def app_access_gate(img):
    """(rva, bytes there) of the `sete al` in the gate's question B; PatchError when anything on the
    way doesn't fit exactly. The bytes are ACCESS_STOCK, or ACCESS_OPEN where it was opened already."""
    slots, present = _access_slots(img)
    if not present:
        raise PatchError("no phoenix-app-access experiment in this build (gate moved?)")
    logs = _access_logs(img)
    if len(logs) != 1:
        raise PatchError(f"app-access: {len(logs)} exposure logs for the experiments, expected 1")
    _, w = logs[0]
    wb, we = img.func_of(w)
    if wb != w or we - wb > _ACCESS_SMALL:
        raise PatchError(f"app-access: the log's call {w:#x} isn't a small function of its own")
    wcalls = [x for x in _access_disasm(img, wb, we) if x.mnemonic == "call"]
    if len(wcalls) < 2 or _access_target(wcalls[1]) is None:
        raise PatchError(f"app-access: wrapper {w:#x} makes {len(wcalls)} calls, the evaluator isn't the second")
    e = _access_target(wcalls[1])
    args = _access_args(img, wcalls[0].address + wcalls[0].size, wcalls[1].address)
    if args:
        raise PatchError(f"app-access: the wrapper gives evaluator {e:#x} more than one argument ({args[0]})")
    eb, ee = img.func_of(e)
    if eb != e:
        raise PatchError(f"app-access: evaluator {e:#x} isn't the start of a function")
    off = img.rva_to_off(e)
    if bytes(img.data[off:off + 3]) == ACCESS_OLD:
        raise AccessChanged("app-access: this isn't Discord's own program any more. An older patch changed it "
                            f"(evaluator {e:#x} always answers yes). Install Discord again, then Cinder can use it")
    if not any(abs(t - s) <= _ACCESS_NEAR for t in _access_rip_targets(_access_disasm(img, eb, ee)) for s in slots):
        raise PatchError(f"app-access: evaluator {e:#x} doesn't point at an experiment definition")
    sites, jumps = _access_rel32(img, e)
    others = []
    for c in sites:
        try:
            cb, _ = img.func_of(c)
        except PatchError:
            cb = None
        if cb != wb:
            others.append(c)
    if len(sites) != 2 or len(others) != 1:
        raise PatchError(f"app-access: evaluator {e:#x} has {len(sites)} callers, expected the wrapper and one more")
    used = _access_other_users(img, eb, ee, jumps)
    if used:
        raise PatchError(f"app-access: evaluator {e:#x} is used in another way, too ({used[0]})")
    c = others[0]
    bb, be = img.func_of(c)
    if be - bb > _ACCESS_GATE_MAX:
        raise PatchError(f"app-access: the evaluator's other caller {bb:#x} has {be - bb:#x} bytes, more than a question")
    code = _access_disasm(img, bb, be)
    k = next((i for i, x in enumerate(code) if x.address == c), None)
    if k is None or k + 2 >= len(code):
        raise PatchError(f"app-access: the call at {c:#x} isn't an instruction of {bb:#x}")
    args = _access_args(img, bb, c)
    if args:
        raise PatchError(f"app-access: {bb:#x} gives evaluator {e:#x} more than one argument ({args[0]})")
    cmp_ = code[k + 1]
    at = cmp_.address + cmp_.size
    off = img.rva_to_off(at)
    now = bytes(img.data[off:off + 3])
    rest = [x for x in code if x.address >= at + 3]
    if (f"{cmp_.mnemonic} {cmp_.op_str}" != "cmp al, 1" or now not in (ACCESS_STOCK, ACCESS_OPEN)
            or not rest or rest[0].address != at + 3 or rest[-1].mnemonic != "ret"
            or any(x.mnemonic not in ("add", "pop", "ret") for x in rest)
            or any(x.mnemonic == "add" and not x.op_str.startswith("rsp, ") for x in rest)):
        raise PatchError(f"app-access: {bb:#x} doesn't end in `call E; cmp al, 1; sete al; ret`")
    return at, now


def patch_app_access(img):
    """[(rva, old, new, why)]: the gate's question answers yes. Where it was opened already, the edit
    keeps the bytes as they are."""
    at, now = app_access_gate(img)
    why = "the access gate's question answers yes (sete al -> mov al, 1)"
    return [(at, now, ACCESS_OPEN, why + (", opened already" if now == ACCESS_OPEN else ""))]


def unpatch_app_access(img):
    """[(rva, old, new, why)] that put Discord's own answer back where the gate was opened, else []
    (also where the gate isn't found: then there is nothing of ours to take back). AccessChanged where
    an older patch changed the evaluator: its own bytes aren't known, so they can't be put back."""
    try:
        at, now = app_access_gate(img)
    except AccessChanged:
        raise
    except PatchError:
        return []
    return [(at, now, ACCESS_STOCK, "the access gate's question asks again (mov al, 1 -> sete al)")] if now == ACCESS_OPEN else []


def app_access_check(img):
    """None when patch_app_access can open the gate on this build, else why not. A look at the exe
    alone: no symbol scan."""
    try:
        app_access_gate(img)
        return None
    except PatchError as e:
        return str(e)


# The same gate in the Windows ARM64 build (Discord.exe for Windows on ARM), followed link for link
# as above on ARM64 code. Every function on the way must be a .pdata function of its own.
#   X, the exposure log: small, makes the address of an experiment's name (adrp + add), calls W
#     once (bl), tests the answer against 2 (`[and wN, w0, #0xff;] cmp wN, #2`) and ends in a tail b;
#   W: a small function whose second bl is E, with nothing written to x1..x7 between its first two;
#   E: the start of a function, an adrp + add/ldr in it lands near an experiment's slot, called by
#     W and by exactly one other function B, and reached in no other way (no b, b.cond, cbz/cbnz,
#     tbz/tbnz, no range-extension thunk with a third caller, no adrp + add of its address outside
#     a thunk, no pointer to it in .rdata/.data);
#   B: small, writes nothing to x1..x7 before `bl E`, then `[and wN, w0, #0xff;] cmp wN, #1;
#     cset w0, eq` and from there only its epilogue (directly, or through one b inside B) to ret.
# The edit: that cset becomes `mov w0, #1` (B answers yes), as `sete al` -> `mov al, 1; nop` on
# x64. E and the exposure log stay as they are.
ACCESS_STOCK_ARM64 = bytes.fromhex("e0179f1a")   # cset w0, eq
ACCESS_OPEN_ARM64 = bytes.fromhex("20008052")    # mov w0, #1
ACCESS_OLD_ARM64 = bytes.fromhex("20008052c0035fd6")   # mov w0, #1; ret: an evaluator changed itself
_ACCESS_SMALL_ARM64 = 0x80                       # most bytes X and W may have
_ACCESS_GATE_MAX_ARM64 = 0x60                    # most bytes B may have
_ACCESS_PIECE_ARM64 = 1 << 20                    # instructions per piece of .text (4 MB)
_ARGS_ARM64 = {f"{p}{n}" for p in "xw" for n in range(1, 8)}   # the second to eighth argument


class _AccessArm64:
    """What the ARM64 finder needs of a pe_arm64.PeArm64Image: functions from .pdata, file bytes
    by rva, and code read in pieces (the 400 MB of code is never copied whole)."""

    def __init__(self, img):
        from capstone import CS_ARCH_ARM64, CS_MODE_ARM
        self.img = img
        begin, n = img.pdata()
        order = np.argsort(begin, kind="stable")
        self.begin, self.length = begin[order], n[order]
        self.cs = Cs(CS_ARCH_ARM64, CS_MODE_ARM)
        self.cs.detail = True
        self.t0, self.nwords = img.text_rva, len(img.text)

    def off(self, rva, n=1):
        for srva, _vs, fo, fs in self.img.segs.values():
            if srva <= rva and rva + n <= srva + fs:
                return fo + rva - srva
        raise PatchError(f"app-access: rva {rva:#x} is not in the file")

    def bytes_at(self, rva, n):
        o = self.off(rva, n)
        return bytes(self.img.data[o:o + n])

    def func_of(self, rva):
        """(begin, end) of the .pdata function holding rva."""
        i = int(np.searchsorted(self.begin, rva, side="right")) - 1
        if i < 0 or not self.begin[i] <= rva < self.begin[i] + self.length[i]:
            raise PatchError(f"app-access: {rva:#x} isn't inside a function of the exception directory")
        return int(self.begin[i]), int(self.begin[i] + self.length[i])

    def disasm(self, beg, end):
        code = list(self.cs.disasm(self.bytes_at(beg, end - beg), beg))
        if sum(x.size for x in code) != end - beg:
            raise PatchError(f"app-access: {beg:#x}..{end:#x} doesn't read as ARM64 code throughout")
        return code

    def thunk_target(self, rva):
        """Where a range-extension thunk (adrp x16; add x16, x16, #lo; br x16) at rva goes, else None."""
        try:
            w0, w1, w2 = struct.unpack("<3I", self.bytes_at(rva, 12))
        except PatchError:
            return None
        if (w0 & 0x9F00001F) != 0x90000010 or (w1 & 0xFFC003FF) != 0x91000210 or w2 != 0xD61F0200:
            return None
        imm = (((w0 >> 5) & 0x7FFFF) << 2) | ((w0 >> 29) & 3)
        imm -= (1 << 21) if imm & (1 << 20) else 0
        return (rva & ~0xFFF) + (imm << 12) + ((w1 >> 10) & 0xFFF)

    def pieces(self):
        """(pc int64 array, words int64 array) for .text, piece by piece, each with 8 more words
        after it (an adrp's add may lie in the next piece)."""
        for at in range(0, self.nwords, _ACCESS_PIECE_ARM64):
            w = self.img.text[at:min(at + _ACCESS_PIECE_ARM64 + 8, self.nwords)].astype(np.int64)
            yield self.t0 + 4 * (at + np.arange(len(w), dtype=np.int64)), w, min(_ACCESS_PIECE_ARM64, self.nwords - at)

    def made_addresses(self, targets):
        """[(site, target)]: every adrp followed within 5 instructions by an add to the same register
        whose sum is one of targets (the adrp's rva first)."""
        pages = np.array(sorted({t >> 12 for t in targets}), dtype=np.int64)
        out = []
        for pc, w, n in self.pieces():
            i = np.nonzero((w[:n] & 0x9F000000) == 0x90000000)[0]
            imm = ((w[i] >> 29) & 3) | (((w[i] >> 5) & 0x7FFFF) << 2)
            imm = np.where(imm & (1 << 20), imm - (1 << 21), imm)
            page = (pc[i] >> 12) + imm
            for k in np.nonzero(np.isin(page, pages))[0]:
                j0, rd = int(i[k]), int(w[i[k]] & 31)
                for j in range(j0 + 1, min(j0 + 6, len(w))):
                    x = int(w[j])
                    if (x & 0xFF800000) == 0x91000000 and ((x >> 5) & 31) == rd:   # add Xd, Xrd, #imm12
                        t = (int(page[k]) << 12) + ((x >> 10) & 0xFFF)
                        if t in targets:
                            out.append((int(pc[j0]), t))
                        break
        return out

    def branches_to(self, targets):
        """{target: [(site, kind)]} of every b, bl, b.cond, cbz/cbnz and tbz/tbnz in .text that lands on one
        of targets (kind "bl" or "jump")."""
        tg = np.array(sorted(targets), dtype=np.int64)
        out = {t: [] for t in targets}

        def sx(v, bits):
            return np.where(v & (1 << (bits - 1)), v - (1 << bits), v)
        for pc, w, n in self.pieces():
            w, pc = w[:n], pc[:n]
            for mask, imm in (((w & 0x7C000000) == 0x14000000, sx(w & 0x3FFFFFF, 26)),
                              ((w & 0xFF000010) == 0x54000000, sx((w >> 5) & 0x7FFFF, 19)),
                              ((w & 0x7E000000) == 0x34000000, sx((w >> 5) & 0x7FFFF, 19)),
                              ((w & 0x7E000000) == 0x36000000, sx((w >> 5) & 0x3FFF, 14))):
                i = np.nonzero(mask)[0]
                d = pc[i] + 4 * imm[i]
                for k in np.nonzero(np.isin(d, tg))[0]:
                    x = int(w[i[k]])
                    kind = "bl" if (x & 0xFC000000) == 0x94000000 else "jump"
                    out[int(d[k])].append((int(pc[i[k]]), kind))
        return out

    def pointers_to(self, targets):
        """[(slot, target)]: 8-aligned words of .rdata/.data that hold ImageBase + target (pointers
        are absolute on disk)."""
        base, out = self.img.image_base, []
        want = np.array([base + t for t in sorted(targets)], dtype=np.uint64)
        for name in (".rdata", ".data"):
            s = self.img.secs.get(name)
            if not s or s[1] < 8:
                continue
            rva, size, fo = s
            q = np.frombuffer(self.img.data, dtype="<u8", count=size // 8, offset=fo)
            for i in np.nonzero(np.isin(q, want))[0]:
                out.append((rva + int(i) * 8, int(q[i]) - base))
        return out


def _arm64_target(x):
    """The branch target of a b/bl/b.cond, else None."""
    op = x.op_str.split(", ")[-1]
    return int(op[1:], 16) if op.startswith("#0x") else None


def _arm64_writes(code, beg, end):
    """Instructions in beg..end that write one of x1..x7 (w1..w7)."""
    out = []
    for x in code:
        if beg <= x.address < end and x.mnemonic != "bl":
            names = {x.reg_name(r) for r in x.regs_access()[1]}
            if names & _ARGS_ARM64:
                out.append(f"{x.mnemonic} {x.op_str} at {x.address:#x}")
    return out


def _arm64_answer(code, k, want):
    """Index of `cmp wN, #want` that tests the answer of the bl at code[k]: right after it, or after
    `and wN, w0, #0xff` right after it. None when it isn't there."""
    reg, i = "w0", k + 1
    if i < len(code) and code[i].mnemonic == "and":
        ops = code[i].op_str.split(", ")
        if len(ops) != 3 or ops[1] != "w0" or ops[2] != "#0xff" or not ops[0].startswith("w"):
            return None
        reg, i = ops[0], i + 1
    if i < len(code) and code[i].mnemonic == "cmp" and code[i].op_str in (f"{reg}, #{want}", f"{reg}, #{want:#x}"):
        return i
    return None


def _arm64_epilogue(code, at, beg, end, hops=1):
    """True when from at (inside beg..end) only epilogue instructions run up to a ret: ldp/ldr from
    sp, add sp, sp, #n, nothing that writes w0 or x0, and at most one b inside the function."""
    by = {x.address: x for x in code}
    while True:
        x = by.get(at)
        if x is None:
            return False
        if x.mnemonic == "ret" and x.op_str == "":
            return True
        if x.mnemonic == "b":
            t = _arm64_target(x)
            if hops == 0 or t is None or not beg <= t < end:
                return False
            hops, at = hops - 1, t
            continue
        ops = x.op_str.split(", ")
        names = {x.reg_name(r) for r in x.regs_access()[1]}
        if names & {"w0", "x0"}:
            return False
        if x.mnemonic in ("ldp", "ldr") and "[sp" in x.op_str:
            pass
        elif x.mnemonic == "add" and ops[:2] == ["sp", "sp"] and len(ops) == 3 and ops[2].startswith("#"):
            pass
        else:
            return False
        at += 4


def app_access_gate_arm64(img):
    """(rva, bytes there) of the `cset w0, eq` in the gate's question B of a Windows ARM64
    Discord.exe (a pe_arm64.PeArm64Image); PatchError when anything on the way doesn't fit
    exactly. The bytes are ACCESS_STOCK_ARM64, or ACCESS_OPEN_ARM64 where it was opened already."""
    a = _AccessArm64(img)
    strs = {name: img.strings(name) for name in APP_ACCESS_EXPERIMENTS}
    if not any(strs.values()):
        raise PatchError("no phoenix-app-access experiment in this build (gate moved?)")
    # the names' slots (&'static str: pointer, length) and the pointers to those, as on x64
    lengths = {}
    for name, rvas in strs.items():
        for st in rvas:
            lengths.setdefault(st, set()).add(len(name))
    slots = {slot for slot, st in a.pointers_to(set(lengths))
             if struct.unpack("<Q", a.bytes_at(slot + 8, 8))[0] in lengths[st]}
    if slots:
        slots |= {p for p, _ in a.pointers_to(slots)}
    # 1. the exposure log X
    logs = set()
    for site, _ in a.made_addresses({st for v in strs.values() for st in v}):
        try:
            beg, end = a.func_of(site)
        except PatchError:
            continue
        if end - beg > _ACCESS_SMALL_ARM64:
            continue
        code = a.disasm(beg, end)
        bls = [k for k, x in enumerate(code) if x.mnemonic == "bl"]
        if len(bls) != 1 or code[-1].mnemonic != "b" or _arm64_answer(code, bls[0], 2) is None:
            continue
        w = _arm64_target(code[bls[0]])
        if w is not None:
            logs.add((beg, a.thunk_target(w) or w))
    if len(logs) != 1:
        raise PatchError(f"app-access: {len(logs)} exposure logs for the experiments, expected 1")
    _, w = logs.pop()
    # 2. the wrapper W and its second call, the evaluator E
    wb, we = a.func_of(w)
    if wb != w or we - wb > _ACCESS_SMALL_ARM64:
        raise PatchError(f"app-access: the log's call {w:#x} isn't a small function of its own")
    wcode = a.disasm(wb, we)
    wcalls = [x for x in wcode if x.mnemonic == "bl"]
    if len(wcalls) < 2 or _arm64_target(wcalls[1]) is None:
        raise PatchError(f"app-access: wrapper {w:#x} makes {len(wcalls)} calls, the evaluator isn't the second")
    e = _arm64_target(wcalls[1])
    e = a.thunk_target(e) or e
    args = _arm64_writes(wcode, wcalls[0].address + 4, wcalls[1].address)
    if args:
        raise PatchError(f"app-access: the wrapper gives evaluator {e:#x} more than one argument ({args[0]})")
    eb, ee = a.func_of(e)
    if eb != e:
        raise PatchError(f"app-access: evaluator {e:#x} isn't the start of a function")
    if a.bytes_at(e, 8) == ACCESS_OLD_ARM64:
        raise AccessChanged("app-access: this isn't Discord's own program any more. An older patch changed it "
                            f"(evaluator {e:#x} always answers yes). Install Discord again, then Cinder can use it")
    ecode = a.disasm(eb, ee)
    pages, near = {}, False
    for x in ecode:
        ops = x.op_str.split(", ")
        if x.mnemonic == "adrp":
            pages[ops[0]] = int(ops[1][1:], 16)
        elif x.mnemonic in ("add", "ldr") and len(ops) == 3:
            base_reg, imm = ops[1].strip("[]!"), ops[2].strip("[]!")
            if base_reg in pages and imm.startswith("#"):
                t = pages[base_reg] + int(imm[1:], 0)
                near = near or any(abs(t - s) <= _ACCESS_NEAR for s in slots)
                if x.mnemonic == "add":
                    pages[ops[0]] = t
    if not near:
        raise PatchError(f"app-access: evaluator {e:#x} doesn't point at an experiment definition")
    # 3. everything that reaches E: through thunks, too
    made = [s for s, _ in a.made_addresses({e})]
    thunks = [s for s in made if a.thunk_target(s) == e]
    other_made = [s for s in made if s not in thunks]
    hits = a.branches_to({e, *thunks})
    sites = [s for t in hits for s, k in hits[t] if k == "bl"]
    jumps = [s for t in hits for s, k in hits[t] if k == "jump" and not eb <= s < ee]
    used = ([f"a jump at {j:#x}" for j in sorted(jumps)] + [f"its address in the code at {s:#x}" for s in other_made]
            + [f"a pointer at {p:#x}" for p, _ in a.pointers_to({e, *thunks})])
    others = []
    for c in sites:
        try:
            cb, _ = a.func_of(c)
        except PatchError:
            cb = None
        if cb != wb:
            others.append(c)
    if len(sites) != 2 or len(others) != 1:
        raise PatchError(f"app-access: evaluator {e:#x} has {len(sites)} callers, expected the wrapper and one more")
    if used:
        raise PatchError(f"app-access: evaluator {e:#x} is used in another way, too ({used[0]})")
    # 4. the question B
    c = others[0]
    bb, be = a.func_of(c)
    if be - bb > _ACCESS_GATE_MAX_ARM64:
        raise PatchError(f"app-access: the evaluator's other caller {bb:#x} has {be - bb:#x} bytes, more than a question")
    code = a.disasm(bb, be)
    k = next((i for i, x in enumerate(code) if x.address == c), None)
    if k is None:
        raise PatchError(f"app-access: the call at {c:#x} isn't an instruction of {bb:#x}")
    args = _arm64_writes(code, bb, c)
    if args:
        raise PatchError(f"app-access: {bb:#x} gives evaluator {e:#x} more than one argument ({args[0]})")
    i = _arm64_answer(code, k, 1)
    at = code[i].address + 4 if i is not None else None
    now = a.bytes_at(at, 4) if at is not None and at < be else None
    if at is None or now not in (ACCESS_STOCK_ARM64, ACCESS_OPEN_ARM64) or not _arm64_epilogue(code, at + 4, bb, be):
        raise PatchError(f"app-access: {bb:#x} doesn't end in `bl E; cmp w0, #1; cset w0, eq; ret`")
    return at, now


def patch_app_access_arm64(img):
    """[(rva, old, new, why)] for a Windows ARM64 Discord.exe: the gate's question answers yes.
    Where it was opened already, the edit keeps the bytes as they are."""
    at, now = app_access_gate_arm64(img)
    why = "the access gate's question answers yes (cset w0, eq -> mov w0, #1)"
    return [(at, now, ACCESS_OPEN_ARM64, why + (", opened already" if now == ACCESS_OPEN_ARM64 else ""))]


def unpatch_app_access_arm64(img):
    """As unpatch_app_access, for a Windows ARM64 Discord.exe."""
    try:
        at, now = app_access_gate_arm64(img)
    except AccessChanged:
        raise
    except PatchError:
        return []
    return [(at, now, ACCESS_STOCK_ARM64, "the access gate's question asks again (mov w0, #1 -> cset w0, eq)")] if now == ACCESS_OPEN_ARM64 else []


def is_arm64_pe(path):
    """True when path is a PE for ARM64 (machine 0xaa64)."""
    with open(path, "rb") as f:
        head = f.read(0x400)
    if len(head) < 0x40 or head[:2] != b"MZ":
        return False
    pe = struct.unpack_from("<I", head, 0x3C)[0]
    if pe + 6 > len(head) or head[pe:pe + 4] != b"PE\0\0":
        return False
    return struct.unpack_from("<H", head, pe + 4)[0] == 0xAA64

# (name, function, binaries it applies to)
PATCHES = [
    ("crash-reports-off", patch_crash_reports_off, ("discord.exe", "discord_clips.exe")),
    ("krisp-host-check", patch_krisp_host_check, ("discord_media_core.dll",)),
]

# Only applied when asked for (update.py --app-access, launcher.json's app_access).
OPTIONAL_PATCHES = {
    "app-access": ("app-access", patch_app_access, ("discord.exe",)),
}


def plan(img, optional=()):
    out, errors = [], []
    here = file_key(img)
    for name, fn, files in PATCHES + [OPTIONAL_PATCHES[o] for o in optional]:
        if here not in files:
            continue
        try:
            for e in fn(img):
                out.append((name,) + e)
        except PatchError as err:
            errors.append((name, str(err)))
        except Exception as err:   # looking for the gate never stops a build that can do without it
            if name != "app-access":
                raise
            errors.append((name, f"{type(err).__name__}: {err}"))
    if "app-access" not in optional and here in OPTIONAL_PATCHES["app-access"][2]:
        # A Discord whose gate was opened already gets its own answer back when it isn't asked for.
        try:
            out += [("app-access-off",) + e for e in unpatch_app_access(img)]
        except Exception as err:
            errors.append(("app-access-off", str(err) if isinstance(err, PatchError) else f"{type(err).__name__}: {err}"))
    return out, errors


def main(argv):
    if len(argv) < 3 or argv[1] not in ("check", "patch", "access-check"):
        print(__doc__)
        return 2
    if argv[1] == "access-check":
        arm64 = is_arm64_pe(argv[2])
        if arm64:
            import pe_arm64
            img = pe_arm64.PeArm64Image(argv[2])
        else:
            img = globals().get("MappedImage", Image)(argv[2])
        try:
            at, now = (app_access_gate_arm64 if arm64 else app_access_gate)(img)
        except PatchError as e:
            print(f"no: {e}")
            return 1
        finally:
            getattr(img, "close", lambda: None)()
        state = "Discord's own" if now in (ACCESS_STOCK, ACCESS_STOCK_ARM64) else "opened"
        print(f"yes: Cinder can open the access gate on this build (rva {at:#x}: {now.hex()}, {state})")
        return 0
    img = Image(argv[2])
    print(f"{argv[2]}  sha256 {hashlib.sha256(img.data).hexdigest()[:16]}")
    edits, errors = plan(img)
    for name, rva, old, new, why in edits:
        print(f"  [{name}] {rva:#x}: {old.hex()} -> {new.hex()}  ({why})")
    for name, err in errors:
        print(f"  [{name}] FAILED: {err}")
    if errors:
        return 1
    if argv[1] == "patch":
        if len(argv) < 4:
            print("patch needs an output path")
            return 2
        for _, rva, old, new, _ in edits:
            off = img.rva_to_off(rva)
            if bytes(img.data[off:off + len(old)]) != old:
                raise PatchError(f"bytes at {rva:#x} changed")
            img.write(rva, new)
        open(argv[3], "wb").write(img.data)
        print(f"wrote {argv[3]}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
