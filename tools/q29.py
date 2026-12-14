import sys; sys.path.insert(0, "patcher")
from phxpatch import Image, rip_target
img = Image("_ref/phoenix-2.0.101321/Discord.exe")
b, e = img.func_of(0x2f45a7); ins = img.disasm(b, e)
for x in ins:
    if 0x2f6100 <= x.address <= 0x2f6240:
        t = rip_target(x)
        print(f"{x.address:#x}: {x.mnemonic} {x.op_str}" + (f"  -> {t:#x}" if t else ""))
