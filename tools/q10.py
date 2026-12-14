import sys, struct
sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
for a in range(0x1661d190, 0x1661d200, 8):
    v = struct.unpack("<Q", X.read(a, 8))[0]
    tgt = v - X.base if X.base <= v < X.base + 0x30000000 else None
    refs = X.code_refs(a)
    print(f"{a:#x}: {v:#x} {'-> fn '+hex(X.func_of(tgt)[0]) if tgt and X.func_of(tgt) else ''} code_refs={[hex(r) for r in refs]} funcs={[hex(X.func_of(r)[0]) for r in refs if X.func_of(r)]}")
