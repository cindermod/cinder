import sys; sys.path.insert(0, "tools")
from xref import XrefDB
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
P = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/"
for s in ["gateway/src\\compression.rs", "gateway/src\\session.rs", "gateway/src\\transport\\ws.rs", "client/src\\client\\gateway_capture.rs", "net/src\\capture\\gateway.rs"]:
    for r in X.str_rva(P + s)[:3]:
        fs = {}
        for kind, site, via in X.refs_any(r):
            f = X.func_of(site)
            if f: fs.setdefault(f, 0); fs[f] += 1
        print(repr(s), hex(r), len(fs), [(hex(a), b-a) for (a, b) in list(fs)[:14]])
