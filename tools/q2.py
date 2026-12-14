import sys, struct
sys.path.insert(0, "tools")
from xref import XrefDB
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
# dump the region containing the mod-name blob, find pointer-table entries pointing into it
lo, hi = 0x1661eb00, 0x1661f000
import numpy as np
m = (X.ptr_targets >= lo) & (X.ptr_targets < hi)
sites = X.ptr_sites[m]; tg = X.ptr_targets[m]
o = np.argsort(sites)
for s, t in zip(sites[o], tg[o]):
    ln = struct.unpack("<Q", X.read(int(s) + 8, 8))[0]
    txt = X.read(int(t), ln if ln < 200 else 40)
    print(f"slot {int(s):#x} -> {int(t):#x} len {ln:<4} {txt!r}")
