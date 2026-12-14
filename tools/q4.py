import sys
sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
def tree(f, depth=0, seen=set()):
    if depth > 4 or f in seen: return
    seen.add(f)
    cs = callers(X, f)
    for c in cs[:8]:
        fn = X.func_of(c)
        # strings referenced in caller, to name it
        names = []
        if fn:
            for ins in X.disasm(*fn, max_insn=3000):
                if ins.mnemonic == "lea" and "rip" in ins.op_str:
                    t = ins.address - X.base + ins.size + int(ins.op_str.split("+ ")[-1].rstrip("]"), 16) if "+ 0x" in ins.op_str else None
                    if t:
                        s = X.cstr_at(t, 90)
                        if len(s) >= 8 and ("rs" in s or " " in s): names.append(s[:90])
        print("  " * depth + f"<- {c:#x} in {fn[0]:#x}" if fn else f"<- {c:#x}", "|", "; ".join(names[:3]))
        if fn: tree(fn[0], depth + 1, seen)
for f in (0xee45bcf, 0xee45c59, 0xee45ce3):
    print("### callers of", hex(f)); tree(f)
