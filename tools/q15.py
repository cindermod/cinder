import sys
sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
fn = X.func_of(0xf7ef79d); ins = X.disasm(*fn, max_insn=8000)
print("ctor", hex(fn[0]), hex(fn[1]))
for i, x in enumerate(ins[:60]): print(f"{x.address-X.base:#x}: {x.mnemonic} {x.op_str}")
print("...")
for i, x in enumerate(ins):
    if "+ 0x118]" in x.op_str or "+ 0x120]" in x.op_str or "+ 0x128]" in x.op_str:
        for y in ins[max(0,i-6):i+2]: print(f"{y.address-X.base:#x}: {y.mnemonic} {y.op_str}")
        print("--")
