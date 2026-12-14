import sys
sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
fn = X.func_of(0xf7ef79d)
ins = X.disasm(*fn, max_insn=8000)
for i, x in enumerate(ins):
    a = x.address - X.base
    if "0x214" in x.op_str or "0x215" in x.op_str or "0x148" in x.op_str:
        for y in ins[max(0,i-3):i+3]:
            print(f"{y.address-X.base:#x}: {y.mnemonic} {y.op_str}")
        print("--")
print("callers:", [hex(c) for c in callers(X, fn[0])], [hex(X.func_of(c)[0]) for c in callers(X, fn[0]) if X.func_of(c)])
