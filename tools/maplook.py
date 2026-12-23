"""Looking into one Discord executable without loading it: bytes, strings, references, function bounds
and code. For whoever checks a map (tools/mapai.py), so it must be cheap: the file is read through
mmap, and nothing is indexed beforehand. PE, ELF and thin Mach-O, x64 and arm64.

    python tools/maplook.py FILE find "text"           where a string is
    python tools/maplook.py FILE find 48b8??00 --hex   where these bytes are (?? is any byte)
    python tools/maplook.py FILE refs 0x1234           code that points at or calls an address
    python tools/maplook.py FILE code 0x1234 [-n 40]   the code there

Addresses are RVAs, as in patch maps. finders' own images (phxpatch.Image and the like) know much more,
and need about 2 GB.
"""
import argparse
import bisect
import json
import mmap
import re
import struct
import sys

MAX_HITS = 50
CHUNK = 1 << 22


class Binary:
    """regions: [(rva, file offset, size, executable)]; arch: "x64" or "arm64"."""

    def __init__(self, path):
        self.file = open(path, "rb")
        try:
            self.data = mmap.mmap(self.file.fileno(), 0, access=mmap.ACCESS_READ)
        except ValueError:
            self.file.close()
            raise ValueError(f"{path}: empty") from None
        self._starts = None
        try:
            magic = self.data[:4]
            read = self._pe if magic[:2] == b"MZ" else self._elf if magic == b"\x7fELF" else \
                self._macho if magic == b"\xcf\xfa\xed\xfe" else None
            if read is None:
                raise ValueError("not a PE, ELF or thin 64-bit Mach-O file")
            read()
        except (struct.error, IndexError):
            self.close()
            raise ValueError(f"{path}: damaged") from None
        except ValueError as e:
            self.close()
            raise ValueError(f"{path}: {e}") from None

    def close(self):
        self.data.close()
        self.file.close()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def _u(self, fmt, off):
        return struct.unpack_from("<" + fmt, self.data, off)

    # --- the three kinds of file: regions, arch, and where the function starts are listed

    def _pe(self):
        pe = self._u("I", 0x3C)[0]
        machine, count = self._u("HH", pe + 4)
        self.arch = {0x8664: "x64", 0xAA64: "arm64"}.get(machine)
        optional = self._u("H", pe + 20)[0]
        self.regions, at = [], pe + 24 + optional
        for i in range(count):
            vsize, rva, raw, off = self._u("4I", at + 40 * i + 8)
            flags = self._u("I", at + 40 * i + 36)[0]
            self.regions.append((rva, off, min(raw, vsize or raw), bool(flags & 0x20000000)))
        self.regions.insert(0, (0, 0, min((r[1] for r in self.regions if r[1]), default=0), False))   # the headers
        pdata, size = self._u("II", pe + 24 + 112 + 3 * 8)
        self._list = lambda: self._pdata(pdata, size)

    def _pdata(self, rva, size):
        off, step = self.offset(rva), 12 if self.arch == "x64" else 8
        return sorted({self._u("I", off + i)[0] for i in range(0, size - size % step, step)} - {0}) if off and size else []

    def _elf(self):
        self.arch = {62: "x64", 183: "arm64"}.get(self._u("H", 18)[0])
        table, (step, count) = self._u("Q", 32)[0], self._u("HH", 54)
        self.regions, frames = [], None
        for i in range(count):
            kind, flags, off, rva, _, size = self._u("IIQQQQ", table + i * step)
            if kind == 1:
                self.regions.append((rva, off, size, bool(flags & 1)))
            elif kind == 0x6474E550:                       # PT_GNU_EH_FRAME: a sorted table of functions
                frames = (rva, off)
        self._list = lambda: self._eh_frame_hdr(*frames) if frames else []

    def _eh_frame_hdr(self, rva, off):
        if self.data[off:off + 4] != b"\x01\x1b\x03\x3b":   # the one encoding linkers write
            return []
        count = min(self._u("I", off + 8)[0], (len(self.data) - off - 12) // 8)
        return [rva + self._u("i", off + 12 + 8 * i)[0] for i in range(count)]

    def _macho(self):
        self.arch = {0x01000007: "x64", 0x0100000C: "arm64"}.get(self._u("I", 4)[0])
        count, at = self._u("I", 16)[0], 32
        segments, starts = [], None
        for _ in range(count):
            cmd, size = self._u("II", at)
            if cmd == 0x19:
                name = self.data[at + 8:at + 24].rstrip(b"\0")
                va, _, off, length = self._u("4Q", at + 24)
                segments.append((name, va, off, length))
            elif cmd == 0x26:                              # LC_FUNCTION_STARTS
                starts = self._u("II", at + 8)
            if size < 8:
                raise ValueError("damaged load commands")
            at += size
        base = next((va for name, va, _, _ in segments if name == b"__TEXT"), None)
        if base is None:
            raise ValueError("no __TEXT segment")
        self.regions = [(va - base, off, length, name == b"__TEXT") for name, va, off, length in segments if length]
        self._list = lambda: self._uleb_starts(*starts) if starts else []

    def _uleb_starts(self, off, size):
        out, rva, value, shift = [], 0, 0, 0
        for byte in self.data[off:off + size]:
            value |= (byte & 0x7F) << shift
            shift += 7
            if not byte & 0x80:
                if value == 0:
                    break
                rva += value
                out.append(rva)
                value = shift = 0
        return out

    # --- asking

    def offset(self, rva):
        for start, off, size, _ in self.regions:
            if start <= rva < start + size:
                return off + rva - start
        return None

    def rva(self, offset):
        for start, off, size, _ in self.regions:
            if off <= offset < off + size:
                return start + offset - off
        return None

    def executable(self, rva):
        return any(start <= rva < start + size for start, _, size, code in self.regions if code)

    def bytes(self, rva, n):
        """Up to n bytes at rva (fewer at the end of a region); ValueError when nothing is there."""
        for start, off, size, _ in self.regions:
            if start <= rva < start + size:
                return bytes(self.data[off + rva - start:off + min(size, rva - start + n)])
        raise ValueError(f"{rva:#x} is not in the file")

    def function(self, rva):
        """(start, end) of the function rva is in, from the file's own list; None when it says nothing.
        A PE lists parts of functions too, so a long one can come in pieces."""
        if self._starts is None:
            self._starts = self._list()
        i = bisect.bisect_right(self._starts, rva) - 1
        if i < 0 or not self.executable(rva):
            return None
        region = next(start + size for start, _, size, code in self.regions if code and start <= rva < start + size)
        return self._starts[i], self._starts[i + 1] if i + 1 < len(self._starts) else region

    def find(self, pattern, limit=MAX_HITS):
        """RVAs of a bytes regex (find_text and find_hex make one)."""
        out = []
        for m in re.compile(pattern, re.S).finditer(self.data):
            rva = self.rva(m.start())
            if rva is not None:
                out.append(rva)
                if len(out) >= limit:
                    break
        return out

    def find_text(self, text, limit=MAX_HITS):
        if len(text) < 4:
            raise ValueError("give at least 4 characters")
        return self.find(re.escape(text.encode("utf-8")), limit)

    def find_hex(self, pattern, limit=MAX_HITS):
        pairs = re.findall(r"\?\?|[0-9a-fA-F]{2}", pattern)
        if "".join(pairs) != re.sub(r"\s", "", pattern) or not 4 <= len(pairs) <= 256 or "??" in pairs[0] + pairs[1]:
            raise ValueError("give 4 to 256 bytes as hex, ?? for any byte, the first two known")
        return self.find(b"".join(b"." if p == "??" else re.escape(bytes.fromhex(p)) for p in pairs), limit)

    def refs(self, target, limit=MAX_HITS):
        """RVAs in code that point at target. x64: where a 32-bit displacement counted from its own
        end gives target (calls, jumps, [rip + x]); a few can be chance. arm64: bl and b, and the
        adrp whose next instructions add up to target."""
        import numpy as np
        out = []
        for start, off, size, code in self.regions:
            if not code:
                continue
            for at in range(0, size, CHUNK):
                n = min(CHUNK + 4, size - at)
                raw = np.frombuffer(self.data[off + at:off + at + n], dtype=np.uint8)
                found = self._refs_x64 if self.arch == "x64" else self._refs_arm64
                out += found(np, raw, start + at, target)
                if len(out) >= limit:
                    return sorted(set(out))[:limit]
        return sorted(set(out))

    def _refs_x64(self, np, raw, rva, target):
        out = []
        for shift in range(4):
            part = raw[shift:]
            disp = part[:len(part) // 4 * 4].view("<i4").astype(np.int64)
            ends = rva + shift + 4 + 4 * np.arange(len(disp), dtype=np.int64)
            out += [int(x) - 4 for x in ends[disp + ends == target]]
        return [x for x in out if x < rva + CHUNK]

    def _refs_arm64(self, np, raw, rva, target):
        code = raw[:len(raw) // 4 * 4].view("<u4").astype(np.int64)
        pc = rva + 4 * np.arange(len(code), dtype=np.int64)
        imm = code & 0x3FFFFFF
        branch = pc[((code & 0x7C000000) == 0x14000000) & (pc + ((imm ^ 0x2000000) - 0x2000000) * 4 == target)]
        page = ((code >> 5) & 0x7FFFF) << 2 | (code >> 29) & 3
        adrp = np.nonzero(((code & 0x9F000000) == 0x90000000)
                          & ((pc >> 12) + ((page ^ 0x100000) - 0x100000) == target >> 12))[0]
        out = [int(x) for x in branch]
        for i in adrp:
            reg = int(code[i]) & 31
            for word in code[i + 1:i + 9]:
                word = int(word)
                if (word >> 5) & 31 != reg:
                    continue
                low = (word >> 10) & 0xFFF
                if word & 0xFF800000 == 0x91000000 and low == target & 0xFFF or \
                        word & 0x3B000000 == 0x39000000 and low << (word >> 30) == target & 0xFFF:   # add; ldr, str
                    out.append(int(pc[i]))
                    break
        return out

    def _text_at(self, rva):
        try:
            raw = self.bytes(rva, 60)
        except ValueError:
            return ""
        m = re.match(rb"[\x20-\x7e]{5,}", raw)
        return " ; " + json.dumps(m.group().decode("ascii")) if m else ""      # a quote in it can't end it

    def start_of_instruction(self, rva):
        """The address where the instruction that rva is in begins, read from the start of its function;
        rva itself when the function isn't known. x64 code read from the middle of one is nonsense."""
        f = self.function(rva)
        if not f or self.arch != "x64" or rva - f[0] > 1 << 20:
            return rva & ~3 if self.arch == "arm64" else rva
        import capstone
        for address, size, _, _ in capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64).disasm_lite(self.bytes(f[0], rva - f[0] + 16), f[0]):
            if address <= rva < address + size:
                return address
        return rva

    def code(self, rva, count=40, names=None):
        """Up to count instructions at rva as text lines: address, instruction, and what an address in
        it points at (a string, or a name from names, {rva: name})."""
        import capstone
        md = capstone.Cs(*((capstone.CS_ARCH_X86, capstone.CS_MODE_64) if self.arch == "x64" else
                           (capstone.CS_ARCH_ARM64, capstone.CS_MODE_ARM)))
        names, out, pages = names or {}, [], {}
        for i in md.disasm(self.bytes(rva, count * 16), rva, count):
            target, note = None, ""
            if self.arch == "x64":
                m = re.search(r"\[rip ([+-]) (0x[0-9a-f]+|\d+)\]", i.op_str)
                if m:
                    target = i.address + i.size + int(m.group(2), 0) * (1 if m.group(1) == "+" else -1)
            elif i.mnemonic == "adrp":
                reg, page = i.op_str.split(", #")
                pages[reg] = int(page, 0)
            elif i.mnemonic == "add" and (m := re.fullmatch(r"\w+, (\w+), #(\w+)", i.op_str)) and m.group(1) in pages:
                target = pages[m.group(1)] + int(m.group(2), 0)
            if target is None and i.mnemonic in ("call", "jmp", "bl", "b"):
                m = re.fullmatch(r"#?(0x[0-9a-f]+)", i.op_str)
                target = int(m.group(1), 0) if m else None
            if target is not None:
                note = f" ; {names[target]}" if target in names else self._text_at(target) or f" ; -> {target:#x}"
            out.append(f"{i.address:#x}: {i.mnemonic} {i.op_str}".rstrip() + note)
        return out


def shape(lines):
    """code() lines without what differs between any two builds (addresses, far displacements), for
    comparing."""
    out = []
    for line in lines:
        text, _, note = line.split(": ", 1)[1].partition(" ; ")
        text = re.sub(r"\[rip [+-] \w+\]", "[rip]", text)
        text = re.sub(r"0x[0-9a-f]{5,}", "ADDR", text)
        out.append(text + (f" ; {note}" if note.startswith('"') or re.fullmatch(r"[a-z]\w+", note) else ""))
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("file")
    ap.add_argument("what", choices=("find", "refs", "code"))
    ap.add_argument("value")
    ap.add_argument("--hex", action="store_true")
    ap.add_argument("-n", type=int, default=40)
    a = ap.parse_args(argv)
    with Binary(a.file) as b:
        if a.what == "code":
            print("\n".join(b.code(int(a.value, 0), a.n)))
            return 0
        hits = b.refs(int(a.value, 0)) if a.what == "refs" else (b.find_hex if a.hex else b.find_text)(a.value)
        for rva in hits:
            f = b.function(rva)
            print(f"{rva:#x}" + (f" in the function at {f[0]:#x}" if f else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
