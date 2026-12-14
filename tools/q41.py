import sys; sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
def info(f, depth=0, seen=set()):
    fn = X.func_of(f)
    if not fn or fn[0] in seen or depth > 3: return
    seen.add(fn[0])
    strs = []
    for x in X.disasm(*fn, max_insn=3000):
        if "rip +" in x.op_str and x.mnemonic == "lea":
            t = x.address - X.base + x.size + int(x.op_str.split("rip + ")[1].split("]")[0], 16)
            s = X.cstr_at(t, 60)
            if len(s) > 5 and not s.startswith("external/"): strs.append(s)
    print("  " * depth + f"{fn[0]:#x} ({fn[1]-fn[0]}b) strs={strs[:5]}")
    for c in (callers(X, fn[0]) or [])[:4]:
        info(c, depth + 1, seen)
info(0xe283f50)
info(0xcc5661a)
