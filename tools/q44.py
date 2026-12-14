import sys; sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
P = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/"
def strs(fn):
    out = []
    for x in X.disasm(*fn, max_insn=6000):
        if "rip +" in x.op_str and x.mnemonic == "lea":
            t = x.address - X.base + x.size + int(x.op_str.split("rip + ")[1].split("]")[0], 16)
            s = X.cstr_at(t, 60)
            if len(s) > 3: out.append(s.replace(P, "~/"))
    return out
for c in (0xd4e1b92, 0xd4e250b):
    fn = X.func_of(c)
    print("####", hex(c), "in", hex(fn[0]), fn[1]-fn[0], "callers", [hex(x) for x in callers(X, fn[0])][:5])
    for s in strs(fn)[:15]: print("   ", repr(s))
    for x in X.disasm(*fn, max_insn=6000):
        a = x.address - X.base
        if c - 0x40 <= a <= c + 0x30:
            print(f"      {a:#x}: {x.mnemonic} {x.op_str}")
