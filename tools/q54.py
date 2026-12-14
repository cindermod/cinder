import sys, re; sys.path.insert(0, "tools")
from xref import XrefDB
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
P = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/"
want = [int(x, 16) for x in sys.argv[1:]]
data = X.data
files = {}
for m in re.finditer(rb"external/\+desktop_crates\+ld_desktop_src/misc/incubator/libdiscord/desktop/([A-Za-z0-9_\-./\\]+\.rs)", data):
    r = m.group(1).decode()
    if any(k in r for k in ("text_system", "rich_text", "components\\text.rs", "discord_text_model", "message-row", "row_parts", "markdown", "elements\\text")):
        for s in X.str_rva(P + r):
            for slot in X.ptr_refs(s):
                line = int.from_bytes(X.read(slot+16, 4), "little")
                for c in X.code_refs(slot):
                    try:
                        f = X.func_of(c)[0]
                        if f in want: files.setdefault(f, set()).add(f"{r.split('src')[0][:28]}..{r.split(chr(92))[-1]}:{line}")
                    except Exception: pass
for w in want:
    print(hex(w), X.func_of(w)[1]-w, sorted(files.get(w, [])))
