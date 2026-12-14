import sys; sys.path.insert(0, "tools")
from xref import XrefDB
X = XrefDB("build/phoenix-2.0.101321/discord_media_core.dll")
for s in ["krisp: host is signed by Discord", "krisp: host not verified as signed by Discord", "no valid Authenticode signature (WinVerifyTrust ", "Discord Inc."]:
    for r in X.str_rva(s):
        for kind, site, via in X.refs_any(r)[:6]:
            f = X.func_of(site)
            print(repr(s), hex(r), kind, hex(site), "via", via, "fn", (hex(f[0]), f[1]-f[0]) if f else None)
