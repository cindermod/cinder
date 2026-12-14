import sys; sys.path.insert(0, "tools")
from xref import XrefDB, callers
X = XrefDB("_ref/phoenix-2.0.101321/Discord.exe")
P = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/"
for rel in ["vendor/gpui-pre/src\\text_system.rs", "vendor/gpui-pre/src\\text_system\\line.rs",
            "vendor/gpui-pre/src\\text_system\\line_layout.rs", "vendor/gpui-pre/src\\text_system\\line_wrapper.rs",
            "mana-gpui/src\\components\\rich_text\\element.rs", "mana-gpui/src\\components\\rich_text\\layout.rs",
            "mana-gpui/src\\components\\text.rs", "vendor/gpui-pre/src\\elements\\text\\discord_natural_width.rs",
            "vendor/gpui-pre/src\\window\\discord_text_model.rs", "vendor/gpui-pre/src\\text_system\\line\\discord_text_model.rs"]:
    for s in X.str_rva(P + rel):
        fns = set()
        for site in X.refs_any(s):
            try: fns.add(X.func_of(site))
            except Exception: pass
        print(rel, hex(s), "funcs:", sorted((hex(a), b-a) for a, b in fns)[:12])
