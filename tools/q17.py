import sys
sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
for s in ["no DSN in this build", "turned off (", "local stack (LIBDISCORD_ENV=local)", "debug build", "https://bf46dfc4bf056a8290a99b9d2b0a93fe@o64374", "https://a6d1a1ca54ed4a729c6949f0237969e3@o64374", "SENTRY_DSN"]:
    for r in X.str_rva(s)[:3]:
        refs = X.refs_any(r)
        print(f"{s!r} @ {r:#x}: " + ", ".join(f"{k}:{site:#x}(fn {X.func_of(site)[0]:#x})" for k, site, v in refs[:8] if X.func_of(site)))
