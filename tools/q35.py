import sys; sys.path.insert(0, "patcher")
from phxpatch import Image, rip_target
img = Image("_ref/phoenix-2.0.101321/Discord.exe")
def cs(t, n=50):
    o = img.rva_to_off(t); b = bytes(img.data[o:o+n]); return b.split(b"\0")[0].decode("latin1")
for s in ["host not verified as signed by Discord", "the application's signature hasn't been verified yet", "WinVerifyTrust", "no valid Authenticode signature"]:
    for r in img.strings(s):
        for site in img.refs(r):
            try: f = img.func_of(site)
            except Exception: f = None
            print(repr(s), hex(r), "ref", hex(site), "fn", (hex(f[0]), f[1]-f[0]) if f else None)
