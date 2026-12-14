import sys
sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
def name_strings(fn, n=4):
    out = []
    for x in X.disasm(*fn, max_insn=6000):
        if "rip +" in x.op_str and x.mnemonic == "lea":
            t = x.address - X.base + x.size + int(x.op_str.split("rip + ")[1].split("]")[0], 16)
            s = X.cstr_at(t, 70)
            if len(s) >= 6: out.append(s[:70])
    return out[:n]
seen = set()
def up(f, depth=0, maxd=7):
    if depth > maxd: return
    cs = callers(X, f) or []
    ind = X.ptr_refs(f) + X.code_refs(f)
    for c in cs[:6]:
        fn = X.func_of(c)
        if not fn: continue
        print("  " * depth + f"<- {fn[0]:#x} (call @ {c:#x})", name_strings(fn, 3))
        if fn[0] not in seen:
            seen.add(fn[0]); up(fn[0], depth + 1, maxd)
    for r in ind[:4]:
        print("  " * depth + f"<~ indirect ref @ {r:#x} func {X.func_of(r)}")
for f in (0xee76ccd, 0xee76e8e, 0xee7722b):
    fn = X.func_of(f)
    print("####", hex(fn[0]), fn[1]-fn[0], name_strings(fn, 5)); up(fn[0])
