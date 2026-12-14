import sys, struct; sys.path.insert(0, "tools")
from xref import XrefDB
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
for t in ["experiments_sidebar_item", "developer_section", "experiments_panel", "experiments_setting"]:
    for r in X.str_rva(t):
        # exact string start? check preceding context
        for kind, site, via in X.refs_any(r)[:6]:
            f = X.func_of(site)
            print(t, hex(r), kind, hex(site), "via", via, "fn", hex(f[0]) if f else None)
