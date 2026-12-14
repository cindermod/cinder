import sys
sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
for s in ("launch_signature", "client_launch_id", "client_heartbeat_session_id"):
    for r in X.str_rva(s)[:6]:
        for kind, site, via in X.refs_any(r)[:8]:
            f = X.func_of(site)
            print(s, hex(r), kind, hex(site), hex(f[0]) if f else None, (f[1]-f[0]) if f else None)
# strings mentioning signature near launch
