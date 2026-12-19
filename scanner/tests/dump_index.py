"""The Python side of `cinder-scan dump-index`: the same digests from patcher/phxpatch.py's ElfImage.

    python scanner/tests/dump_index.py <patcher dir> <phoenix binary> [strings...]
"""
import hashlib, json, sys, time
patcher, binary, needles = sys.argv[1], sys.argv[2], sys.argv[3:]
sys.path.insert(0, patcher)
import phxpatch
t = time.perf_counter()
img = phxpatch.open_image(binary)
out = {}
img.func_of(img.text_rva)
b, e = img._funcs
out["funcs"] = [len(b), hashlib.sha256("".join(f"{s},{x}\n" for s, x in zip(b.tolist(), e.tolist())).encode()).hexdigest()]
img.refs(0)
rt, rs = img._rip_index
out["rip"] = [len(rt), hashlib.sha256("".join(f"{x},{y}\n" for x, y in zip(rt.tolist(), rs.tolist())).encode()).hexdigest()]
s, tg, op = img.got_calls()
out["got"] = [len(s), hashlib.sha256("".join(f"{a},{c},{d}\n" for a, c, d in zip(s.tolist(), tg.tolist(), op.tolist())).encode()).hexdigest()]
out["strings"] = {n: img.strings(n) for n in needles}
h, n = hashlib.sha256(), 0
bl, el = b.tolist(), e.tolist()
for i in range(0, len(bl), 500):
    for x in img.disasm(bl[i], el[i]):
        h.update(f"{x.address:x} {x.size} {x.mnemonic} {x.op_str}\n".encode())
        n += 1
out["disasm"] = [n, h.hexdigest()]
out["seconds"] = time.perf_counter() - t
print(json.dumps(out, indent=2))
