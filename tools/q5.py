import sys
sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
# indirect references to scanner funcs
for f in (0xee45bcf, 0xee45c59, 0xee45ce3, 0xee76f7b, 0xee460ae, 0xee461cc):
    print(hex(f), "ptr refs", [hex(p) for p in X.ptr_refs(f)], "lea refs", [hex(p) for p in X.code_refs(f)], "direct callers", [hex(c) for c in callers(X, f)])
def window(site, before=40, after=30):
    fn = X.func_of(site); ins = X.disasm(*fn, max_insn=5000)
    k = next(i for i, x in enumerate(ins) if x.address - X.base >= site - 7)
    for x in ins[max(0, k-before): k+after]:
        extra = ""
        if "rip +" in x.op_str:
            t = x.address - X.base + x.size + int(x.op_str.split("rip + ")[1].split("]")[0], 16)
            extra = "  ; " + repr(X.cstr_at(t, 60))
        print(f"{x.address-X.base:#x}: {x.mnemonic} {x.op_str}{extra}")
for s in (0xe2f39e5, 0xf7ed003):
    print("==== site", hex(s), "func", [hex(v) for v in X.func_of(s)], "callers", [hex(c) for c in callers(X, X.func_of(s)[0])][:6])
    window(s)
