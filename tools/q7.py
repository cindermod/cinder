import sys
sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
fn = X.func_of(0xf7eda6d)
prev = None
for x in X.disasm(*fn):
    a = x.address - X.base
    if "rip +" in x.op_str and x.mnemonic == "lea":
        t = a + x.size + int(x.op_str.split("rip + ")[1].split("]")[0], 16)
        s = X.cstr_at(t, 40)
        print(f"{a:#x}: field? {s[:28]!r}  (prev: {prev})")
    if x.mnemonic == "lea" and "r9" in x.op_str.split(",")[0]:
        prev = x.op_str
    if x.mnemonic in ("push",) and False: pass
