import sys
sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
def show(f, n=60, start=None):
    fn = X.func_of(f); ins = X.disasm(*fn, max_insn=3000)
    print("#### func", hex(fn[0]), fn[1]-fn[0], "callers", [hex(c) for c in callers(X, fn[0])][:6])
    if start: ins = [x for x in ins if x.address - X.base >= start]
    for x in ins[:n]:
        extra = ""
        if "rip +" in x.op_str:
            t = x.address - X.base + x.size + int(x.op_str.split("rip + ")[1].split("]")[0], 16)
            extra = "  ; " + repr(X.cstr_at(t, 40))
        print(f"{x.address-X.base:#x}: {x.mnemonic} {x.op_str}{extra}")
show(0xee70086, 40)
show(0x1026123a, 50, start=0x10261200)
