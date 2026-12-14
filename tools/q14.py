import sys
sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
def scan(fbeg, depth=0, seen=set(), maxd=2):
    if fbeg in seen or depth > maxd: return
    seen.add(fbeg)
    fn = X.func_of(fbeg); ins = X.disasm(*fn, max_insn=8000)
    for x in ins:
        if x.mnemonic == "movabs" or (x.mnemonic in ("and", "or", "xor") and "0x" in x.op_str and len(x.op_str.split("0x")[-1]) >= 6):
            print("  "*depth + f"{fn[0]:#x} {x.address-X.base:#x}: {x.mnemonic} {x.op_str}")
    for x in ins:
        if x.mnemonic == "call" and x.op_str.startswith("0x"):
            t = int(x.op_str, 16) - X.base
            f2 = X.func_of(t)
            if f2 and f2[1]-f2[0] < 3000: scan(f2[0], depth+1, seen, maxd)
print("== ctor 0xf7ef79d and callees"); scan(0xf7ef79d)
print("== caller 0xf7f1912"); scan(0xf7f1912, maxd=1)
