import sys; sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
P = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/"
for f in (0xd4e1b60, 0xd4e24c0):
    fn = X.func_of(f)
    print("####", hex(fn[0]), fn[1] - fn[0], "callers", [hex(c) for c in callers(X, fn[0])][:6])
    for x in X.disasm(*fn, max_insn=400):
        a = x.address - X.base
        extra = ""
        if "rip +" in x.op_str:
            t = a + x.size + int(x.op_str.split("rip + ")[1].split("]")[0], 16)
            extra = "  ; " + repr(X.cstr_at(t, 60).replace(P, "~/"))
        print(f"  {a:#x}: {x.mnemonic} {x.op_str}{extra}")
