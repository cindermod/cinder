import sys, re
sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
for f in (0xf7ece4d, 0xf7ed321, 0xf7ed75f):
    fn = X.func_of(f)
    names = []
    for x in X.disasm(*fn):
        if "rip +" in x.op_str and x.mnemonic == "lea":
            t = x.address - X.base + x.size + int(x.op_str.split("rip + ")[1].split("]")[0], 16)
            s = X.cstr_at(t, 40)
            if "SuperProp" in s or "Context" in s: names.append(s)
    print(hex(f), "callers", [hex(c) for c in callers(X, fn[0])], names[:4])
