"""Compares a `cinder-scan scan` map with the Python scan's (the oracle), symbol by symbol.

    python scanner/tests/oracle.py <rust map.json> <oracle.json> [--errors rust-errors.json] [--only a,b] [--fields x,y]

<oracle.json> is bench_scan.py's output for the same binary ({"map": {"symbols", "fields"}, "errors"}).
Exit 0 only when every symbol (or every --only symbol) and every field (or every --fields field; none
with --only alone) matches. A symbol Python leaves out without an error (Absent) must have no Rust
error either.
"""
import json, sys

args = sys.argv[1:]
only = errs = fields_only = None
if "--fields" in args:
    i = args.index("--fields"); fields_only = args[i + 1].split(","); del args[i:i + 2]
if "--only" in args:
    i = args.index("--only"); only = args[i + 1].split(","); del args[i:i + 2]
if "--errors" in args:
    i = args.index("--errors"); errs = dict(json.load(open(args[i + 1]))); del args[i:i + 2]
rust, oracle = json.load(open(args[0])), json.load(open(args[1]))
want, got = oracle["map"]["symbols"], rust["symbols"]
oerr = {n: m for n, m in oracle.get("errors", [])}
names = only or list(dict.fromkeys(list(want) + list(got) + list(errs or {})))
bad = 0
for n in names:
    w, g = want.get(n), got.get(n)
    if w == g and not (w is None and n in (errs or {}) and n not in oerr):
        state = "same" if w else "same (absent in both)"
    else:
        bad += 1
        if w is None and g is None:
            state = f"RUST ERROR, python leaves it out (Absent): {errs[n]}"
        elif g is None:
            state = f"MISSING: python {w['rva']:#x}; rust: {(errs or {}).get(n, 'no error recorded')}"
        elif w is None:
            state = f"EXTRA: rust {g['rva']:#x}; python: {oerr.get(n, 'absent')}"
        else:
            state = f"WRONG: python {w['rva']:#x} {w['head']}, rust {g['rva']:#x} {g['head']}"
    print(f"{n:32} {state}")
if fields_only is not None:
    wf, gf = oracle["map"]["fields"], rust["fields"]
    for k in fields_only:
        if wf.get(k) != gf.get(k):
            bad += 1
            print(f"field {k:26} python {wf.get(k)} rust {gf.get(k)}")
        else:
            print(f"field {k:26} same")
elif only is None:
    wf, gf = oracle["map"]["fields"], rust["fields"]
    for k in dict.fromkeys(list(wf) + list(gf)):
        if wf.get(k) != gf.get(k):
            bad += 1
            print(f"field {k:26} python {wf.get(k)} rust {gf.get(k)}")
    if wf == gf:
        # bench_scan.py writes the oracle with sorted keys, so key order is not checked here: compare
        # the real vp-symbols.json from patcher/linux.py byte for byte for that.
        print(f"fields: all {len(wf)} same")
print(f"{'OK' if not bad else 'MISMATCH'}: {bad} difference(s)")
sys.exit(1 if bad else 0)
