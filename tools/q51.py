import sys; sys.path.insert(0, "patcher")
import numpy as np, struct, phxpatch
img = phxpatch.Image("_ref/phoenix-2.0.101321/Discord.exe")
b = bytes(img.text); base = img.text_rva
def rd(rva, n):
    o = img.rva_to_off(rva); return bytes(img.data[o:o+n])
arr = np.frombuffer(b, np.uint8)
idx = np.nonzero(((arr[:-16] & 0xfb) == 0x48) & (arr[1:-15] == 0x8d) & ((arr[2:-14] & 0xc7) == 5))[0]
for off in idx:
    off = int(off)
    if b[off+8] != 0x63: continue
    win = b[off-24:off]
    if b"\xb0\x01" not in win: continue
    # find cmp imm8 + ja
    lim = None
    for k in range(2, 20):
        s = off-k
        if b[s] == 0x77 and b[s-3] == 0x83: lim = b[s-1]; break
        if b[s:s+2] == b"\x0f\x87" and b[s-3] == 0x83: lim = b[s-1]; break
    if lim is None or lim < 20: continue
    tbl = base + off + 7 + struct.unpack_from("<i", b, off+3)[0]
    ents = [tbl + struct.unpack("<i", rd(tbl+4*i, 4))[0] for i in range(lim+1)]
    kinds = [rd(e, 2).hex() for e in ents]
    nret = sum(k.startswith("c3") or k == "5dc3" for k in kinds)
    print(f"site {base+off:#x} lim {lim} tbl {tbl:#x} rets {nret} distinct {len(set(ents))} pre {win.hex()}")
