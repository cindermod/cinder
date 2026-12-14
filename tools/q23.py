import sys, struct; sys.path.insert(0, "patcher")
from phxpatch import Image, rip_target
img = Image("_ref/phoenix-2.0.101321/Discord.exe")
beg, end = img.func_of(0x83260a5)
T = 0x14d85ee8
ents = []
for i in range(256):
    d = struct.unpack("<i", img.data[img.rva_to_off(T + 4*i):img.rva_to_off(T + 4*i)+4])[0]
    tg = T + d
    if not (beg <= tg < end): break
    ents.append(tg)
print("panels:", len(ents))
ins = img.disasm(beg, end)
labels = {}
for t in ["DESKTOP_EXPERIMENTS", "Build Overrides", "Developer Options"]:
    addrs = set(img.strings(t))
    for x in ins:
        if rip_target(x) in addrs:
            case = max(e for e in ents if e <= x.address)
            labels[t] = [i for i, e in enumerate(ents) if e == case]
print(labels)
# tables placed right after title table: find RIP refs to T+4*n .. T+0x800
cands = {}
for a in range(T + 4*len(ents), T + 0x1000, 4):
    for s in img.refs(a):
        cands.setdefault(a, []).append(s)
for a, ss in sorted(cands.items())[:15]:
    for s in ss:
        f = img.func_of(s)
        print(f"table {a:#x} (T+{a-T:#x}) ref @ {s:#x} in fn {f[0]:#x} size {f[1]-f[0]}")
