"""Checks cinder-scan against the Python scan on a Windows build: the map it writes must be, byte for
byte, the one phxpatch.py's finders give for the same symbols, at every thread count.

    python scanner/tests/golden_win.py <cinder-scan> <Discord.exe> [--only a,b] [--threads "1 4 19"]
        [--map <map.json>] [--patcher <folder>] [--save <map.json>]

The reference is a live run of the Python scan (--patcher: the folder with phxpatch.py, default this
checkout's; it needs patcher/requirements-scan.txt), or with --map a map made earlier: a
vp-symbols.json, a published patch map, or what --save wrote. The build is checked against the
hash a patch map names. --only compares those symbols, else every symbol cinder-scan looks for on this
build (it has no fields for Windows yet, so none are compared); a symbol the reference has and cinder-scan does not look for,
or says it has no finder for yet, is counted, not compared. Prints each symbol and field that
differs, with both sides' reason for one not found, the symbols an anchor rule found (cinder-scan
names those under "fallbacks" in its map, which Python's has no place for), and the time and peak
memory of each scan. Exit 0 only when nothing differs.
"""
import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))


FIELDS = False    # whether cinder-scan looks for the fields of a Windows build
NOT_YET = "cinder-scan does not have phxpatch's finder yet"


def rva(v):
    return int(v, 16) if isinstance(v, str) else v


def map_text(version, symbols, fields):
    """The map as patcher/update.py writes vp-symbols.json."""
    return json.dumps({"version": version, "symbols": symbols, "fields": fields}, indent=2)


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while b := f.read(1 << 20):
            h.update(b)
    return h.hexdigest()


def peak_mib():
    """This process's peak memory (working set on Windows, RSS elsewhere)."""
    if sys.platform != "win32":
        import resource
        return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024
    import ctypes
    from ctypes import wintypes

    class Counters(ctypes.Structure):
        _fields_ = [("cb", wintypes.DWORD), ("faults", wintypes.DWORD)] + [
            (n, ctypes.c_size_t) for n in ("peak", "now", "a", "b", "c", "d", "pagefile", "peak_pagefile")]
    c = Counters(cb=ctypes.sizeof(Counters))
    k = ctypes.WinDLL("kernel32")
    k.GetCurrentProcess.restype = wintypes.HANDLE
    k.K32GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
    k.K32GetProcessMemoryInfo(k.GetCurrentProcess(), ctypes.byref(c), c.cb)
    return c.peak >> 20


def python_scan(patcher, exe, names, with_fields):
    """({name: {"rva", "head"}}, {field: value}, {name: why}) of the Python scan for these symbols."""
    sys.path.insert(0, patcher)
    import phxpatch
    t = time.time()
    img = phxpatch.open_image(exe)
    img.path = "discord.exe"    # symbols() goes by the file's name, and the copy may have any
    own = {}

    def finder(name, fn):
        def find(i):
            try:
                return fn(i)
            except phxpatch.PatchError as e:
                own[name] = str(e)
                raise
        return find
    phxpatch.SYMBOLS = [(n, finder(n, fn), f) for n, fn, f in phxpatch.SYMBOLS if n in names]
    symbols, errors = phxpatch.symbols(img)
    for n, why in own.items():
        if n in symbols:
            print(f"note: Python's own finder of {n} failed ({why}); an anchor rule found it")
    fields = {}
    if with_fields:
        import fields as fieldmod
        fields, field_errors = fieldmod.fields(img, symbols)
        errors = errors + field_errors
    print(f"python: {len(symbols)} of {len(names)} symbols, {len(fields)} fields, {time.time() - t:.1f} s, peak {peak_mib()} MiB")
    return symbols, fields, dict(errors)


def run_rust(scan, exe, extra, tmp):
    """(map text, {name: why}, the summary line, stdout) of one cinder-scan run."""
    out, errs = os.path.join(tmp, "map.json"), os.path.join(tmp, "errors.json")
    r = subprocess.run([scan, "scan", exe, "--out", out, "--errors", errs, *extra], capture_output=True, text=True, encoding="utf-8")
    if r.returncode:
        sys.exit(f"SCAN FAILED: {r.stderr.strip()}")
    with open(out, encoding="utf-8", newline="") as f:
        text = f.read()
    with open(errs, encoding="utf-8") as f:
        return text, dict(json.load(f)), r.stderr.strip().splitlines()[-1], r.stdout


def main(argv):
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("scan")
    p.add_argument("exe")
    p.add_argument("--only")
    p.add_argument("--threads", default=f"1 {os.cpu_count()} 19")
    p.add_argument("--map")
    p.add_argument("--patcher", default=os.path.join(HERE, "..", "..", "patcher"))
    p.add_argument("--save", help="write the reference used, to give to --map later")
    a = p.parse_args(argv)
    only = ["--only", a.only] if a.only else []
    exe_sha = sha256(a.exe)
    bad = 0
    with tempfile.TemporaryDirectory() as tmp:
        runs = []
        for k in a.threads.split():
            text, errors, line, stdout = run_rust(a.scan, a.exe, [*only, "--threads", k, "--progress"], tmp)
            names = json.loads(stdout.splitlines()[0])["names"]
            print(f"--threads {k}: {line}")
            runs.append((k, text, errors))
    if a.only and set(a.only.split(",")) - set(names):
        sys.exit(f"cinder-scan does not look for {', '.join(sorted(set(a.only.split(',')) - set(names)))}")
    got = json.loads(runs[0][1])
    for k, text, errors in runs[1:]:
        if (text, errors) != runs[0][1:]:
            bad += 1
            print(f"DIFFERENT with --threads {k} than with {runs[0][0]}")

    if a.map:
        with open(a.map, encoding="utf-8") as f:
            ref = json.load(f)
        hashes = [f["stock_sha256"] for n, f in ref.get("files", {}).items() if n.lower().startswith("discord") and n.lower().endswith(".exe")]
        named = [ref["version"].rsplit("-", 1)[-1]] if "version" in ref else hashes
        if not any(exe_sha.startswith(h) for h in named):
            sys.exit(f"{a.map} is for another build ({', '.join(named)}), not {exe_sha}")
        known = {n: {"rva": rva(v["rva"]), "head": v["head"]} for n, v in ref["symbols"].items()}
        why = {m["name"]: m.get("why") or m.get("error") for m in ref.get("missing", []) if isinstance(m, dict)}
        # a published map lists its symbols by name: only their order is taken from cinder-scan
        want = {n: known[n] for n in (names if "files" in ref else known) if n in known and n in names}
        fields = {} if a.only or not FIELDS else {n: ref["fields"][n] for n in (got["fields"] if "files" in ref else ref["fields"]) if n in ref["fields"]}
        fields |= {} if a.only or not FIELDS else {n: v for n, v in ref["fields"].items() if n not in fields}
        print(f"reference: {a.map}, {len(known)} symbols, {len(set(known) - set(names))} of them not looked for here")
    else:
        want, fields, why = python_scan(os.path.abspath(a.patcher), a.exe, names, FIELDS and not a.only)
    if a.save:
        with open(a.save, "w", encoding="utf-8", newline="") as f:
            f.write(map_text(got["version"], want, fields))
    errors = runs[0][2]
    later = [n for n in want if n not in got["symbols"] and NOT_YET in errors.get(n, "")]
    if later:
        print(f"no finder in cinder-scan yet, not compared: {', '.join(later)}")
        want = {n: v for n, v in want.items() if n not in later}
    for n, f in got.pop("fallbacks", {}).items():
        print(f"by {f['by']} rule: {n}")

    for n in names:
        w, g = want.get(n), got["symbols"].get(n)
        if w == g and g:
            continue
        if w is None and g is None:
            print(f"  {n:28} in neither: python: {why.get(n, 'not in the reference')}; rust: {errors.get(n, 'absent')}")
            continue
        say = lambda x, reasons: f"{x['rva']:#x} {x['head']}" if x else f"none ({reasons.get(n, 'no reason given')})"
        print(f"  {n:28} DIFFERENT: python {say(w, why)}, rust {say(g, errors)}")
        bad += 1
    for n in dict.fromkeys([*fields, *got["fields"]]):
        if fields.get(n) != got["fields"].get(n):
            print(f"  field {n:22} DIFFERENT: python {fields.get(n, why.get(n))}, rust {got['fields'].get(n, errors.get(n))}")
            bad += 1
    text = map_text(got["version"], want, fields)
    if not bad and runs[0][1] != text and not runs[0][1].startswith(text.removesuffix("\n}") + ',\n  "fallbacks": {'):
        bad += 1
        print("DIFFERENT: the same symbols, but the maps' text differs (order or format)")
    found = sum(n in got["symbols"] for n in names)
    equal = "every address, head and field is the reference's (a patch map has no order to compare)" if a.map and "files" in ref else \
        "the map is byte for byte the reference's"
    print(f"{'DIFFERENT' if bad else 'same'}: {os.path.basename(a.exe)} ({got['version']}), {found} symbols and {len(got['fields'])} fields found, "
          + (f"{bad} difference(s)" if bad else equal))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
