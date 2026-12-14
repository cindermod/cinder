import sys; sys.path.insert(0, "patcher")
from phxpatch import Image, funcs_referencing, rip_target
img = Image("_ref/phoenix-2.0.101321/Discord.exe")
for t in ["DESKTOP_EXPERIMENTS", "Build Overrides", "Developer Options", "devtools-experiments", "settings-show-dev-tools"]:
    print(t, [hex(s) for s in img.strings(t)][:4], [ (hex(a), b-a) for a, b in funcs_referencing(img, t)][:6])
