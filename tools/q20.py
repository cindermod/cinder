import sys
sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
for f in (0xf7a9955, 0xf7aa5d0, 0x1146):
    fn = X.func_of(f)
    strs = []
    for x in X.disasm(*fn, max_insn=4000):
        if "rip +" in x.op_str and x.mnemonic == "lea":
            t = x.address - X.base + x.size + int(x.op_str.split("rip + ")[1].split("]")[0], 16)
            s = X.cstr_at(t, 45)
            if len(s) > 4: strs.append(s)
    print(hex(f), "in fn", hex(fn[0]), fn[1]-fn[0], "callers", [hex(c) for c in callers(X, fn[0])][:4])
    for s in strs[:14]: print("   ", repr(s))
