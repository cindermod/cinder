import sys; sys.path.insert(0, "patcher")
from phxpatch import Image, rip_target
for exe in ["build/phoenix-2.0.101321/discord_media_core.dll", "_ref/phoenix-2.0.101321/Discord.exe"]:
    img = Image(exe)
    for s in ["host not verified as signed by Discord", "signature hasn't been verified yet", "has no valid Authenticode signature", "no valid Authenticode signature"]:
        for r in img.strings(s):
            for site in img.refs(r):
                try: f = img.func_of(site)
                except Exception: f = None
                print(exe.split("/")[-1], repr(s), hex(r), "ref", hex(site), "fn", (hex(f[0]), f[1]-f[0]) if f else None)
