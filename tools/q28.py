import sys; sys.path.insert(0, "patcher")
from phxpatch import Image, rip_target
img = Image("_ref/phoenix-2.0.101321/Discord.exe")
def cs(t, n=45):
    o = img.rva_to_off(t); b = bytes(img.data[o:o+n]); return b.split(b"\0")[0].decode("latin1")
for f in (0x2f45a7, 0x344666, 0x16cd9b):
    b, e = img.func_of(f); ins = img.disasm(b, e)
    print("####", hex(b), e-b)
    for i, x in enumerate(ins):
        if x.mnemonic in ("cmp", "test") and any(x.op_str.endswith(s) for s in (", 0x16", ", 0x17", ", 0x18")):
            print("  ", hex(x.address), x.mnemonic, x.op_str)
    strs = sorted({cs(rip_target(x)) for x in ins if x.mnemonic == "lea" and rip_target(x) and len(cs(rip_target(x))) > 5})
    print("  strings:", [s for s in strs if any(k in s.lower() for k in ("staff","dev","experiment","visible","override","panel","settings"))][:20])
