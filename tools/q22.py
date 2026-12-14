import sys, struct; sys.path.insert(0, "patcher")
from phxpatch import Image, rip_target
img = Image("_ref/phoenix-2.0.101321/Discord.exe")
beg, end = img.func_of(0x83260a5)
ins = img.disasm(beg, end)
for x in ins[:30]:
    t = rip_target(x)
    print(f"{x.address:#x}: {x.mnemonic} {x.op_str}" + (f"  -> {t:#x}" if t else ""))
