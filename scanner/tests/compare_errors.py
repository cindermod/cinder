"""Python (bench_scan.py output) vs Rust (`scan --out --errors`) on a binary where finders fail:
same symbols, same fields, same failing names. `python compare_errors.py <py.json> <rust map> <rust errors>`."""
import json, sys
py, rm, re_ = json.load(open(sys.argv[1])), json.load(open(sys.argv[2])), json.load(open(sys.argv[3]))
ok = True
ps, rs = py["map"]["symbols"], rm["symbols"]
if ps != rs:
    ok = False
    for n in sorted(set(ps) | set(rs)):
        if ps.get(n) != rs.get(n):
            print(f"symbol {n}: python {ps.get(n)} rust {rs.get(n)}")
if py["map"]["fields"] != rm["fields"]:
    ok = False
    print("fields differ:", {k: (py["map"]["fields"].get(k), rm["fields"].get(k)) for k in set(py["map"]["fields"]) | set(rm["fields"]) if py["map"]["fields"].get(k) != rm["fields"].get(k)})
pe, rerr = [e[0] for e in py["errors"]], [e[0] for e in re_]
if pe != rerr:
    ok = False
    print("error names differ:\n  python", pe, "\n  rust  ", rerr)
for (n, a), (_, b) in zip(py["errors"], re_):
    print(f"  {n}: python {a[:90]!r}\n  {' ' * len(n)}  rust   {b[:90]!r}")
print(f"{len(ps)} symbols, {len(py['map']['fields'])} fields, {len(pe)} errors:", "SAME" if ok else "DIFFERENT")
