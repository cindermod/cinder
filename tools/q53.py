# build probe list: functions referencing panic Locations in text/rich-text/message-row sources
import sys; sys.path.insert(0, "tools")
from xref import XrefDB
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
P = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/"
import re
data = X.data
rels = set()
for m in re.finditer(rb"external/\+desktop_crates\+ld_desktop_src/misc/incubator/libdiscord/desktop/([A-Za-z0-9_\-./\\]+\.rs)", data):
    r = m.group(1).decode()
    if any(k in r for k in ("text_system", "rich_text", "components\\text.rs", "discord_text_model", "message-row", "row_parts", "markdown", "elements\\text")):
        rels.add(r)
fns = {}
for r in sorted(rels):
    for s in X.str_rva(P + r):
        for slot in X.ptr_refs(s):
            for c in X.code_refs(slot):
                try:
                    f = X.func_of(c)
                    if f[1] - f[0] >= 24: fns.setdefault(f[0], r)
                except Exception: pass
print(len(rels), "files", len(fns), "functions", file=sys.stderr)
from collections import Counter
print(Counter(fns.values()).most_common(40), file=sys.stderr)
open("sandbox/cinder/probes.txt", "w").write("".join(f"{a:x}\n" for a in sorted(fns)))
