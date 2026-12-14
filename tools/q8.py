import sys, re
sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
text, ts = X.sec_bytes(".text"); tb = text.tobytes()
hits = {}
# mov byte [r+disp32], imm8  (C6 /0, mod=10) ; mov byte [r+disp32], r8 (88 /r, mod=10)
for disp in (0x214, 0x215):
    d = disp.to_bytes(4, "little")
    for m in re.finditer(rb"(?:\xC6[\x80-\x83\x85-\x87]|\x88[\x80-\xBF])" + re.escape(d), tb):
        if tb[m.start()] == 0x88 and (tb[m.start()+1] & 7) == 4: continue
        rva = m.start() + ts.VirtualAddress
        f = X.func_of(rva)
        if f: hits.setdefault(f, {}).setdefault(disp, []).append((rva, tb[m.start():m.end()+1].hex()))
both = {f: v for f, v in hits.items() if 0x214 in v and 0x215 in v}
print("funcs writing both 0x214 and 0x215:", len(both))
for f, v in list(both.items())[:20]:
    print(hex(f[0]), f[1]-f[0], {hex(k): [(hex(a), h) for a, h in l] for k, l in v.items()}, "callers", [hex(c) for c in callers(X, f[0])][:4])
