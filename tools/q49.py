import sys; sys.path.insert(0, "patcher")
import numpy as np, struct, phxpatch
img = phxpatch.Image("_ref/phoenix-2.0.101321/Discord.exe")
b = bytes(img.text); base = img.text_rva
TT = 0x14d85ee8
arr = np.frombuffer(b, np.uint8)
idx = np.nonzero(((arr[:-16] & 0xfb) == 0x48) & (arr[1:-15] == 0x8d) & ((arr[2:-14] & 0xc7) == 5))[0]
for off in idx:
    off = int(off)
    disp = struct.unpack_from("<i", b, off+3)[0]
    tgt = base + off + 7 + disp
    if TT <= tgt <= TT + 0x800:
        f = img.func_of(base+off)
        print(f"lea @ {base+off:#x} -> {tgt:#x} (+{tgt-TT:#x}) fn {f[0]:#x}-{f[1]:#x}")
        for x in img.disasm(base+off-0x20, base+off+0x14):
            print(f"     {x.address-0x140000000 if x.address>0x140000000 else x.address:#x}: {x.mnemonic} {x.op_str}")
