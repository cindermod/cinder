import sys, re
sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
text, ts = X.sec_bytes(".text"); tb = text.tobytes()
cands = {}
for m in re.finditer(rb"(?:[\x40-\x4F])?(?:\xC6[\x80-\x83\x86\x87]\x14\x02\x00\x00[\x00-\x02]|\x88[\x80-\xBF]\x14\x02\x00\x00)", tb):
    st = m.start() + (1 if 0x40 <= tb[m.start()] <= 0x4F else 0)
    modrm = tb[st+1]
    if (modrm & 7) in (4, 5): continue
    rva = m.start() + ts.VirtualAddress
    f = X.func_of(rva)
    if f: cands.setdefault(f, []).append((rva, tb[m.start():m.end()].hex()))
print("non-stack writers of +0x214:", len(cands))
keys = ["Discord Client", "x64", "stable", "client_launch", "launch_signature", "Windows"]
for f, sites in cands.items():
    strs = []
    for x in X.disasm(*f, max_insn=8000):
        if "rip +" in x.op_str and x.mnemonic == "lea":
            t = x.address - X.base + x.size + int(x.op_str.split("rip + ")[1].split("]")[0], 16)
            strs.append(X.cstr_at(t, 50))
    score = [k for k in keys if any(s.startswith(k) for s in strs)]
    if score:
        print(hex(f[0]), f[1]-f[0], sites[:3], score, [s for s in strs if len(s) > 5][:6])
