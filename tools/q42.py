import sys; sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
for f in (0xd4dfb90, 0xd4df890, 0xd4deec0, 0xd4e26f0, 0xd4e1c70):
    fn = X.func_of(f)
    strs, calls = [], []
    for x in X.disasm(*fn, max_insn=3000):
        if "rip +" in x.op_str and x.mnemonic == "lea":
            t = x.address - X.base + x.size + int(x.op_str.split("rip + ")[1].split("]")[0], 16)
            s = X.cstr_at(t, 50)
            if len(s) > 3: strs.append(s.replace("external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/", "~/"))
        if x.mnemonic == "call": calls.append(x.op_str)
    print(f"#### {fn[0]:#x} {fn[1]-fn[0]}b callers={[hex(c) for c in callers(X, fn[0])][:4]} ncalls={len(calls)}")
    for s in strs[:12]: print("   ", repr(s))
