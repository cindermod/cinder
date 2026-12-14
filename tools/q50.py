import sys; sys.path.insert(0, "patcher")
import phxpatch
img = phxpatch.Image("_ref/phoenix-2.0.101321/Discord.exe")
T = 0x83260a5
cs = phxpatch._call_sites(img, T)
print("title fn callers:", [hex(c) for c in cs])
for c in cs[:8]:
    f = img.func_of(c); print("caller fn", hex(f[0]), hex(f[1]), "size", f[1]-f[0])
# also references by pointer/lea
print("refs:", [hex(r) for r in img.refs(T)][:20])
