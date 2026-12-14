import sys, numpy as np; sys.path.insert(0, "patcher")
from phxpatch import Image, PatchError
img = Image("_ref/phoenix-2.0.101321/Discord.exe")
def slots_for(name):
    strs = set(img.strings(name)); out = []
    for sn in (".rdata", ".data"):
        s = img.secs[sn]
        a = np.frombuffer(bytes(img.data[s.PointerToRawData:s.PointerToRawData + (s.SizeOfRawData // 8) * 8]), dtype=np.uint64)
        for st in strs:
            for i in np.nonzero(a[:-1] == img.base + st)[0]:
                if a[i + 1] == len(name): out.append(s.VirtualAddress + int(i) * 8)
    return out
def func_bounds(site):
    try: return img.func_of(site)
    except PatchError:
        off = img.rva_to_off(site); b = off
        while img.data[b - 1] != 0xCC and off - b < 64: b -= 1
        e = off
        while img.data[e] != 0xCC and e - off < 64: e += 1
        return (site - (off - b), site + (e - off))
for n in ["2026-11-phoenix-app-access", "2026-12-phoenix-app-access", "2026-12-phoenix-app-access-desktop"]:
    for slot in slots_for(n):
        for d in (0, -16, -32):
            for x in img.refs(slot + d):
                a, b = func_bounds(x)
                print(f"{n} slot {slot:#x}{d:+} ref {x:#x} fn {a:#x} size {b-a}")
                if b - a < 80:
                    for i in img.disasm(a, b): print(f"      {i.address:#x}: {i.mnemonic} {i.op_str}")
