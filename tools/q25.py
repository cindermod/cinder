import sys; sys.path.insert(0, "patcher")
from phxpatch import Image, rip_target
img = Image("_ref/phoenix-2.0.101321/Discord.exe")
def cs(t, n=50):
    o = img.rva_to_off(t); b = bytes(img.data[o:o+n]); return b.split(b"\0")[0].decode("latin1")
for f in (0x5a04144,):
    b, e = img.func_of(f)
    for x in img.disasm(b, e):
        t = rip_target(x)
        print(f"{x.address:#x}: {x.mnemonic} {x.op_str}" + (f"  ; {cs(t)!r}" if t and x.mnemonic == 'lea' else ""))
