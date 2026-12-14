import sys; sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
def show(f, lo=None, hi=None, n=400):
    fn = X.func_of(f)
    print("####", hex(fn[0]), fn[1]-fn[0])
    for x in X.disasm(*fn, max_insn=n):
        a = x.address - X.base
        if lo and not (lo <= a <= hi): continue
        extra = ""
        if "rip +" in x.op_str:
            t = a + x.size + int(x.op_str.split("rip + ")[1].split("]")[0], 16)
            extra = "  ; " + repr(X.cstr_at(t, 40))
        print(f"{a:#x}: {x.mnemonic} {x.op_str}{extra}")
show(0xd4e1c70, n=140)
