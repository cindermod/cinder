import sys; sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
cs = callers(X, 0x83260a5)
print(len(cs))
for c in cs[:30]:
    f = X.func_of(c); print(hex(c), hex(f[0]) if f else None, (f[1]-f[0]) if f else None)
