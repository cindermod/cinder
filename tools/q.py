import sys
sys.path.insert(0, "tools")
from xref import XrefDB
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
for s in sys.argv[1:]:
    rvas = X.str_rva(s)
    print(f"### {s!r}: {len(rvas)} hits")
    for r in rvas[:6]:
        refs = X.refs_any(r)
        print(f"  str @ {r:#x}  refs={len(refs)}")
        for kind, site, via in refs[:12]:
            f = X.func_of(site)
            print(f"    {kind:10s} site {site:#x} func {f[0]:#x}-{f[1]:#x} ({f[1]-f[0]} b)" if f else f"    {kind} site {site:#x} (no func)", f" via {via:#x}" if via else "")
