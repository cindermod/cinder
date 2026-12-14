import sys, re, struct; sys.path.insert(0, "patcher")
from phxpatch import Image, rip_target
img = Image("_ref/phoenix-2.0.101321/Discord.exe")
tb = img.text.tobytes(); base = img.text_rva
rd = img.secs[".rdata"]; rlo, rhi = rd.VirtualAddress, rd.VirtualAddress + rd.Misc_VirtualSize
# lea rT,[rip+d]; movsxd rX,[rT+rI*4]; add rX,rT; jmp rX
pat = re.compile(rb"[\x48\x4C]\x8D[\x05\x0D\x15\x1D\x2D\x35\x3D].{4}[\x48-\x4F]\x63[\x04\x0C\x14\x1C\x24\x2C\x34\x3C][\x80-\xBF]", re.S)
def ent(T, i):
    o = img.rva_to_off(T + 4*i); return T + struct.unpack("<i", img.data[o:o+4])[0]
def kind(t):
    o = img.rva_to_off(t); b = bytes(img.data[o:o+4])
    if b[:2] == b"\xB0\x01" and b[2] == 0xC3: return "T"
    if b[:3] == b"\x31\xC0\xC3" or (b[:2] == b"\xB0\x00" and b[2] == 0xC3): return "F"
    return "?"
hits = 0
for m in pat.finditer(tb):
    a = base + m.start()
    T = a + 7 + struct.unpack("<i", tb[m.start()+3:m.start()+7])[0]
    if not (rlo <= T < rhi): continue
    # look back for cmp idx, imm8 ; ja
    back = tb[m.start()-16:m.start()]
    cm = re.search(rb"\x83[\xF8-\xFF](.)\x77", back, re.S) or re.search(rb"\x80[\xF8-\xFF](.)\x77", back, re.S)
    if not cm: continue
    count = cm.group(1)[0] + 1
    if count < 20 or count > 40: continue
    try: es = [ent(T, i) for i in range(count)]
    except Exception: continue
    ks = "".join(kind(e) for e in es)
    if ks.count("T") + ks.count("F") < count // 2: continue
    hits += 1
    print(f"{a:#x} count={count} kinds={ks}")
print("hits", hits)
