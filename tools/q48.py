# find switch dispatches (lea tbl,[rip]; movsxd t,[tbl+idx*4]; add t,tbl; jmp t) preceded by cmp idx,imm8; ja
import sys; sys.path.insert(0, "patcher")
import numpy as np, struct, phxpatch
img = phxpatch.Image("_ref/phoenix-2.0.101321/Discord.exe")
b = bytes(img.text); base = img.text_rva
def rd(rva, n):
    o = img.rva_to_off(rva); return bytes(img.data[o:o+n])
out = []
arr = np.frombuffer(b, np.uint8)
idx = np.nonzero(((arr[:-16] & 0xfb) == 0x48) & (arr[1:-15] == 0x8d) & ((arr[2:-14] & 0xc7) == 5))[0]
for off in idx:
    off = int(off)
    if (b[off+7] & 0xf0) != 0x40 or b[off+8] != 0x63: continue
    sib = b[off+10]
    if (b[off+9] & 7) != 4: continue
    disp = struct.unpack_from("<i", b, off+3)[0]
    tbl = base + off + 7 + disp
    # look back up to 24 bytes for cmp r, imm8 ; ja
    lim = None; first = None
    for k in range(4, 24):
        s = off - k
        if s < 0: break
        if b[s] == 0x77 and b[s-3] == 0x83 and (b[s-2] & 0xf8) == 0xf8: lim = b[s-1]; cs = s-3; break
        if b[s] == 0x0f and b[s+1] == 0x87 and b[s-3] == 0x83 and (b[s-2] & 0xf8) == 0xf8: lim = b[s-1]; cs = s-3; break
    if lim is None or lim < 24 or lim > 60: continue
    # optional lea idx,[r - first] / add idx, -first just before cmp
    for k in range(3, 8):
        s = cs - k
        if b[s] == 0x8d or (b[s] == 0x83 and (b[s+1] & 0xf8) in (0xc0, 0xe8)):
            pass
    n = lim + 1
    try:
        ents = [tbl + struct.unpack("<i", rd(tbl + 4*i, 4))[0] for i in range(n)]
    except Exception: continue
    out.append((base+off, lim, tbl, ents, bytes(b[cs-8:cs]).hex()))
print(len(out), "switches with limit 24..60")
fn_title = 0x83260a5
for site, lim, tbl, ents, pre in out:
    # candidate: some pair (i, i+1) equal targets and i-1 distinct, near 22..24 for first in 0..3
    for first in range(0, 4):
        e, bo, do = 22-first, 23-first, 24-first
        if do < len(ents) and ents[bo] == ents[do] and ents[e] != ents[bo]:
            t = ents[bo]; tb = rd(t, 8)
            te = rd(ents[e], 8)
            print(f"site {site:#x} lim {lim} first {first} tbl {tbl:#x}  E->{ents[e]:#x} {te.hex()}  BO/DO->{t:#x} {tb.hex()}  pre {pre}")
print("----- near title table")
TT = 0xd85ee8
for va in (0x14d85ee8,):
    TT = va
print("title table rva", hex(TT), "in text?", img.text_rva <= TT < img.text_rva + len(b))
for site, lim, tbl, ents, pre in out:
    if abs(tbl - TT) < 0x2000:
        print(f"site {site:#x} lim {lim} tbl {tbl:#x} (+{tbl-TT:#x}) pre {pre}")
        print("   ", [hex(e) for e in ents])
