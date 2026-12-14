import sys; sys.path.insert(0, "patcher")
from phxpatch import Image, rip_target
img = Image("_ref/phoenix-2.0.101321/Discord.exe")
def cs(t, n=40):
    o = img.rva_to_off(t); b = bytes(img.data[o:o+n]); return b.split(b"\0")[0].decode("latin1")
b, e = img.func_of(0x2be243)
for x in img.disasm(b, e):
    t = rip_target(x)
    s = f"  ; {cs(t)!r}" if t and x.mnemonic == "lea" else (f"  -> {t:#x}" if t else "")
    if x.mnemonic in ("call","cmp","test","je","jne","jmp","lea","movzx","ret","sete","setne") or "byte" in x.op_str:
        print(f"{x.address:#x}: {x.mnemonic} {x.op_str}{s}")
