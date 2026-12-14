import sys; sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
for s in ["gateway/src\\compression.rs", "gateway/src\\session.rs", "gateway/src\\transport\\ws.rs", "client/src\\client\\gateway_capture.rs", "net/src\\capture\\gateway.rs", "gateway message inflated to", "gateway: message too large to inflate"]:
    for r in X.str_rva(s)[:3]:
        fs = {}
        for kind, site, via in X.refs_any(r):
            f = X.func_of(site)
            if f: fs.setdefault(f, []).append(kind)
        print(repr(s), hex(r), [(hex(a), b-a, len(k)) for (a, b), k in list(fs.items())[:10]])
