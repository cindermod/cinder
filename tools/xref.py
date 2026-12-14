"""Static cross-reference helper for the Phoenix PE (x64).

Builds (once, cached as .npz next to the binary's analysis dir):
  - rip_sites/rip_targets: every byte position in .text that looks like a ModRM
    with RIP-relative addressing (mod=00, rm=101), with its computed target RVA
    (assuming the instruction ends right after disp32; true for lea/mov/cmp/etc
    without an immediate).
  - ptr_sites/ptr_targets: every 8-byte aligned absolute pointer in .rdata/.data
    that points into the image (Rust &str / Location structs live here).
  - functions: .pdata begin/end RVAs.

Usage (as a module):
  X = XrefDB(path_to_exe)
  X.str_rva("some text")           -> list of RVAs where the bytes occur (in .rdata)
  X.code_refs(rva)                  -> code sites whose RIP-relative target == rva
  X.ptr_refs(rva)                   -> data sites holding a pointer to rva
  X.func_of(code_rva)               -> (begin, end) of the containing function
  X.refs_any(rva)                   -> code refs to rva, plus code refs to data
                                       slots that point at rva (one level)
"""
import os, sys, bisect
import numpy as np
import pefile

class XrefDB:
    def __init__(self, exe, cache_dir=None):
        self.exe = exe
        self.pe = pefile.PE(exe, fast_load=True)
        self.base = self.pe.OPTIONAL_HEADER.ImageBase
        self.data = open(exe, "rb").read()
        self.secs = {s.Name.rstrip(b"\0").decode(): s for s in self.pe.sections}
        cache_dir = cache_dir or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "analysis")
        cache = os.path.join(cache_dir, os.path.basename(exe) + ".xref.npz")
        if os.path.exists(cache):
            z = np.load(cache)
            self.rip_sites, self.rip_targets = z["rip_sites"], z["rip_targets"]
            self.ptr_sites, self.ptr_targets = z["ptr_sites"], z["ptr_targets"]
            self.fbeg, self.fend = z["fbeg"], z["fend"]
        else:
            self._build()
            np.savez(cache, rip_sites=self.rip_sites, rip_targets=self.rip_targets,
                     ptr_sites=self.ptr_sites, ptr_targets=self.ptr_targets,
                     fbeg=self.fbeg, fend=self.fend)
        o = np.argsort(self.rip_targets, kind="stable")
        self.rip_targets_sorted = self.rip_targets[o]; self.rip_sites_by_t = self.rip_sites[o]
        o = np.argsort(self.ptr_targets, kind="stable")
        self.ptr_targets_sorted = self.ptr_targets[o]; self.ptr_sites_by_t = self.ptr_sites[o]

    # ---- address helpers
    def sec_bytes(self, name):
        s = self.secs[name]
        return np.frombuffer(self.data, dtype=np.uint8, count=s.SizeOfRawData, offset=s.PointerToRawData), s

    def off_to_rva(self, off):
        for s in self.pe.sections:
            if s.PointerToRawData <= off < s.PointerToRawData + s.SizeOfRawData:
                return off - s.PointerToRawData + s.VirtualAddress
        return None

    def rva_to_off(self, rva):
        for s in self.pe.sections:
            if s.VirtualAddress <= rva < s.VirtualAddress + max(s.Misc_VirtualSize, s.SizeOfRawData):
                return rva - s.VirtualAddress + s.PointerToRawData
        return None

    def read(self, rva, n):
        off = self.rva_to_off(rva)
        return self.data[off:off + n]

    # ---- build
    def _build(self):
        text, ts = self.sec_bytes(".text")
        b = text.astype(np.int64)
        idx = np.nonzero((text & 0xC7) == 0x05)[0]
        idx = idx[idx + 5 <= len(text)]
        disp = (b[idx + 1] | (b[idx + 2] << 8) | (b[idx + 3] << 16) | (b[idx + 4] << 24)).astype(np.int64)
        disp = np.where(disp >= 2**31, disp - 2**32, disp)
        site_rva = idx + ts.VirtualAddress
        tgt = site_rva + 5 + disp
        img = self.pe.OPTIONAL_HEADER.SizeOfImage
        keep = (tgt > 0) & (tgt < img)
        self.rip_sites = site_rva[keep].astype(np.uint32)
        self.rip_targets = tgt[keep].astype(np.uint32)
        ps, pt = [], []
        for name in (".rdata", ".data"):
            sb, s = self.sec_bytes(name)
            n = len(sb) // 8
            q = np.frombuffer(sb[: n * 8].tobytes(), dtype=np.uint64)
            lo, hi = self.base, self.base + img
            m = (q >= lo) & (q < hi)
            pos = np.nonzero(m)[0]
            ps.append((pos * 8 + s.VirtualAddress).astype(np.uint32))
            pt.append((q[pos] - self.base).astype(np.uint32))
        self.ptr_sites = np.concatenate(ps); self.ptr_targets = np.concatenate(pt)
        pd, s = self.sec_bytes(".pdata")
        e = np.frombuffer(pd[: (len(pd) // 12) * 12].tobytes(), dtype=np.uint32).reshape(-1, 3)
        e = e[e[:, 0] != 0]
        o = np.argsort(e[:, 0]); e = e[o]
        self.fbeg, self.fend = e[:, 0].copy(), e[:, 1].copy()

    # ---- queries
    def str_rva(self, text, sec=".rdata", limit=50):
        if isinstance(text, str): text = text.encode()
        s = self.secs[sec]
        start, end = s.PointerToRawData, s.PointerToRawData + s.SizeOfRawData
        out, i = [], self.data.find(text, start, end)
        while i != -1 and len(out) < limit:
            out.append(self.off_to_rva(i)); i = self.data.find(text, i + 1, end)
        return out

    def _lookup(self, sorted_t, sites, rva):
        l = np.searchsorted(sorted_t, rva, "left"); r = np.searchsorted(sorted_t, rva, "right")
        return [int(x) for x in sites[l:r]]

    def code_refs(self, rva):
        return self._lookup(self.rip_targets_sorted, self.rip_sites_by_t, rva)

    def ptr_refs(self, rva):
        return self._lookup(self.ptr_targets_sorted, self.ptr_sites_by_t, rva)

    def refs_any(self, rva):
        out = [("code", s, None) for s in self.code_refs(rva)]
        for p in self.ptr_refs(rva):
            for c in self.code_refs(p):
                out.append(("via_ptr", c, p))
            # pointer inside a struct: allow struct start up to 0x18 before
            for d in (8, 16, 24):
                for c in self.code_refs(p - d):
                    out.append((f"via_ptr-{d}", c, p - d))
        return out

    def func_of(self, rva):
        i = bisect.bisect_right(self.fbeg, rva) - 1
        if i >= 0 and self.fbeg[i] <= rva < self.fend[i]:
            return int(self.fbeg[i]), int(self.fend[i])
        return None

    def disasm(self, beg, end, max_insn=4000):
        import capstone
        md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
        md.detail = False
        code = self.read(beg, end - beg)
        return list(md.disasm(code, self.base + beg))[:max_insn]

    def cstr_at(self, rva, n=120):
        b = self.read(rva, n)
        out = []
        for c in b:
            if 0x20 <= c < 0x7F: out.append(chr(c))
            else: break
        return "".join(out)

if __name__ == "__main__":
    X = XrefDB(sys.argv[1])
    print("rip sites", len(X.rip_sites), "ptr sites", len(X.ptr_sites), "functions", len(X.fbeg))

def _call_index(X):
    import numpy as np, os
    cache = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "analysis", "calls.npz")
    if os.path.exists(cache):
        z = np.load(cache); return z["s"], z["t"]
    text, ts = X.sec_bytes(".text")
    idx = np.nonzero(text == 0xE8)[0]; idx = idx[idx + 5 <= len(text)]
    b = text.astype(np.int64)
    d = b[idx+1] | (b[idx+2] << 8) | (b[idx+3] << 16) | (b[idx+4] << 24)
    d = np.where(d >= 2**31, d - 2**32, d)
    s = idx + ts.VirtualAddress; t = s + 5 + d
    keep = (t >= ts.VirtualAddress) & (t < ts.VirtualAddress + ts.Misc_VirtualSize)
    s, t = s[keep].astype(np.uint32), t[keep].astype(np.uint32)
    o = np.argsort(t, kind="stable"); s, t = s[o], t[o]
    np.savez(cache, s=s, t=t); return s, t

def callers(X, func_rva):
    import numpy as np
    if not hasattr(X, "_cs"): X._cs, X._ct = _call_index(X)
    l = np.searchsorted(X._ct, func_rva, "left"); r = np.searchsorted(X._ct, func_rva, "right")
    return [int(v) for v in X._cs[l:r]]
