import sys, struct; sys.path.insert(0, "patcher")
from phxpatch import Image, rip_target
img = Image("_ref/phoenix-2.0.101321/Discord.exe")
for x in img.disasm(0x83492f0, 0x8349400):
    t = rip_target(x)
    print(f"{x.address:#x}: {x.bytes.hex():22} {x.mnemonic} {x.op_str}" + (f"  -> {t:#x}" if t else ""))
