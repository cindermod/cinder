import sys; sys.path.insert(0, "patcher")
from phxpatch import Image, funcs_referencing
img = Image("_ref/phoenix-2.0.101321/Discord.exe")
for t in ["developer_section", "experiments_sidebar_item", "experiments_panel", "build_overrides_sidebar_item", "developer_options_sidebar_item", "phoenix_category", "Experiments"]:
    ss = img.strings(t)
    fs = set()
    for s in ss:
        for site in img.refs(s):
            try: fs.add(img.func_of(site))
            except Exception: fs.add(("leaf", site))
    print(t, len(ss), [(hex(a) if isinstance(a, int) else a, (b - a) if isinstance(a, int) else hex(b)) for a, b in fs][:8])
