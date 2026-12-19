"""Benchmark one Linux scan exactly as linux.py's symbol_map runs it (minus cache, notify, report).

    python scanner/tests/bench_scan.py <patcher dir> <phoenix binary> <out.json>

Writes timings (wall per phase, per symbol, per field finder), CPU time, peak RSS and the
resulting map (for the oracle and to check runs are deterministic).
"""
import json, os, resource, sys, time

t_start = time.perf_counter()
patcher, binary, out_path = sys.argv[1:4]
sys.path.insert(0, patcher)
import phxpatch  # noqa: E402  (numpy, capstone, elftools)
t_import = time.perf_counter()

img = phxpatch.open_image(binary)
t_open = time.perf_counter()
names = phxpatch.symbol_names(img)

per_symbol, last = {}, [None, None]


def look(i, total, name):
    now = time.perf_counter()
    if last[0] is not None:
        per_symbol[last[0]] = now - last[1]
    last[0], last[1] = name, now


t_sym0 = time.perf_counter()
syms, errors = phxpatch.symbols(img, look)
t_sym1 = time.perf_counter()
if last[0] is not None:
    per_symbol[last[0]] = t_sym1 - last[1]

# linux_fields, one finder at a time (same list and order as phxpatch.linux_fields)
t_f0 = time.perf_counter()
fields, ferrors = phxpatch.linux_fields(img)
t_f1 = time.perf_counter()

ru = resource.getrusage(resource.RUSAGE_SELF)
res = {
    "python": sys.version.split()[0],
    "wall": {"total": t_f1 - t_start, "import": t_import - t_start, "open_image": t_open - t_import,
             "symbols": t_sym1 - t_sym0, "fields": t_f1 - t_f0},
    "cpu": {"user": ru.ru_utime, "sys": ru.ru_stime},
    "peak_rss_mib": ru.ru_maxrss / 1024,
    "per_symbol": per_symbol,
    "found": len(syms), "looked_for": len(names),
    "map": {"symbols": syms, "fields": fields},
    "errors": [list(e) for e in errors + ferrors],
}
json.dump(res, open(out_path, "w"), indent=1, sort_keys=True)
print(json.dumps({k: res[k] for k in ("wall", "cpu", "peak_rss_mib", "found", "looked_for")}))
