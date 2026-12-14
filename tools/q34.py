import sys, struct; sys.path.insert(0, "patcher")
from phxpatch import Image, rip_target
img = Image("_ref/phoenix-2.0.101321/Discord.exe")
for x in img.disasm(0xdec4ee0, 0xdec4f40):
    t = rip_target(x); print(f"{x.address:#x}: {x.bytes.hex():24} {x.mnemonic} {x.op_str}" + (f" -> {t:#x}" if t else ""))
try: print(img.func_of(0xdec4f23))
except Exception as e: print(e)
