"""A copy of a Phoenix binary with some anchor strings overwritten (same length), to exercise the
finders' error paths: `python scanner/tests/mutate.py <in> <out> <string>...`."""
import sys
src, dst, texts = sys.argv[1], sys.argv[2], sys.argv[3:]
data = bytearray(open(src, "rb").read())
for t in texts:
    b = t.encode()
    n = data.count(b)
    if not n:
        sys.exit(f"{t!r} not in {src}")
    data[:] = data.replace(b, bytes(0x23 if c else 0 for c in b))   # keep length, break the text
    print(f"{t!r}: {n} occurrence(s) overwritten")
open(dst, "wb").write(data)
