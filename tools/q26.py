import sys, re, struct; sys.path.insert(0, "patcher")
from phxpatch import Image, rip_target
img = Image("_ref/phoenix-2.0.101321/Discord.exe")
tb = img.text.tobytes(); base = img.text_rva
# mov al,1 ; [REX] lea idx,[reg+disp8] ; [REX] cmp idx, imm8 ; ja rel8
pat = re.compile(rb"\xB0\x01(?:[\x40-\x4F])?\x8D[\x40-\x7F][\x80-\xFF](?:\x41)?\x83[\xF8-\xFF][\x00-\x7F]\x77", re.S)
n = 0
for m in pat.finditer(tb):
    a = base + m.start()
    ins = list(img.cs.disasm(tb[m.start():m.start()+40], a))
    if len(ins) < 7: continue
    lea_i = ins[1]; cmp_i = ins[2]
    first = -int(lea_i.op_str.split("- ")[-1].rstrip("]"), 16) if "- " in lea_i.op_str else None
    limit = int(cmp_i.op_str.split(", ")[1], 16)
    if first is None: continue
    first = -first
    count = limit + 1
    if not (first <= 22 and 24 < first + count): continue
    tl = next((x for x in ins[4:8] if x.mnemonic == "lea" and rip_target(x)), None)
    if not tl: continue
    T = rip_target(tl)
    try:
        ents = [T + struct.unpack("<i", img.data[img.rva_to_off(T+4*i):img.rva_to_off(T+4*i)+4])[0] for i in range(count)]
    except Exception: continue
    e = lambda p: ents[p - first]
    def ret_true(t):
        o = img.rva_to_off(t); return img.data[o] == 0xC3
    print(f"{a:#x} first={first} count={count} table={T:#x} exp={e(22):#x} bo={e(23):#x} dev={e(24):#x} bo==dev:{e(23)==e(24)} true(bo):{ret_true(e(23))} true(exp):{ret_true(e(22))}")
    n += 1
print("hits", n)
