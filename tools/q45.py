import sys; sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
P = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/"
def show(f):
    fn = X.func_of(f)
    print("####", hex(fn[0]), fn[1]-fn[0], "callers", [hex(c) for c in callers(X, fn[0])][:5])
    for x in X.disasm(*fn, max_insn=3000):
        a = x.address - X.base
        extra = ""
        if "rip +" in x.op_str:
            t = a + x.size + int(x.op_str.split("rip + ")[1].split("]")[0], 16)
            s = X.cstr_at(t, 50).replace(P, "~/")
            extra = "  ; " + repr(s)
        if x.mnemonic in ("call", "lea", "movabs") or "0x118" in x.op_str or "0x120" in x.op_str or "0x128" in x.op_str:
            print(f"  {a:#x}: {x.mnemonic} {x.op_str}{extra}")
show(0xf7f1912)
