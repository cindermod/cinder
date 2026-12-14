import sys; sys.path.insert(0, "patcher")
from phxpatch import Image, rip_target
img = Image("build/phoenix-2.0.101321/discord_media_core.dll")
def cs(t, n=46):
    o = img.rva_to_off(t); b = bytes(img.data[o:o+n]); return b.split(b"\0")[0].decode("latin1")
for x in img.disasm(0xe77e40, 0xe77fc0):
    t = rip_target(x)
    print(f"{x.address:#x}: {x.mnemonic} {x.op_str}" + (f"  ; {cs(t)!r}" if t and x.mnemonic == 'lea' else (f" -> {t:#x}" if t else "")))
