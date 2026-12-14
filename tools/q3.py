import sys
sys.path.insert(0, "tools")
from xref import XrefDB
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
for t in range(0x1661f060, 0x1661f0a0, 8):
    for s in X.code_refs(t):
        print(f"table? {t:#x} <- code {s:#x} func {X.func_of(s)}")
# also the 'dll-proxy' funcs and gum-js-loop func: print them
for beg in (0xee45ce3, 0xee76a30):
    f = X.func_of(beg)
    print("==== func", hex(f[0]), hex(f[1]))
    for i in X.disasm(*f)[:400]:
        print(f"{i.address-X.base:#x}: {i.mnemonic} {i.op_str}")
