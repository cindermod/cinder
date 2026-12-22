#!/usr/bin/env python3
"""Compiles the runtime's C/C++ files for build.cmd: several cl processes at once, and with --dev
only what changed since the last build.

    python tools\\cl_build.py --obj out\\obj --rsp out\\obj\\objs.rsp --flags "%CF%" [--dev] [--jobs N] GLOB...

GLOB is relative to runtime\\ (e.g. core\\*.cpp, plugins\\*\\*.cpp). Each source becomes
OBJ\\<its folder>\\<name>.obj, and the response file lists every object, quoted, for link @RSP.

Jobs: --jobs, else CINDER_JOBS, else the logical cores, capped by free memory (about 300 MB per cl
plus a reserve), at least 1. cl gets no /Zi from build.cmd, so it writes no PDB and the parallel
processes share no file. If /Zi is ever added, /FS is added with it.

--dev keeps the objects and compiles a file again only when it, or a header of this tree it
includes (cl /sourceDependencies), changed. Another compiler, other flags, another MSVC environment
(CL, _CL_, INCLUDE, CINDER_MSVC_ARM64) or a newer tools\\cl_build.py throws all objects away first.
Without --dev every file is compiled. Objects of deleted sources are removed in both modes.
Run from runtime\\. Standard library only.
"""
import argparse, ctypes, glob, hashlib, json, os, subprocess, sys, threading
from concurrent.futures import ThreadPoolExecutor

sys.stdout.reconfigure(line_buffering=True)
HERE = os.path.dirname(os.path.abspath(__file__))
RUNTIME = os.path.dirname(HERE)
ROOT = RUNTIME   # --root: the tree whose headers are tracked (tests use a temporary one)
CL = "cl"
sys.path.insert(0, HERE)
from qjs_stamp import compiler_id  # noqa: E402

STATE = "cl_build.json"
MB_PER_JOB = 300
RESERVE_MB = 768


def free_mb():
    class MemoryStatus(ctypes.Structure):
        _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]
    try:
        m = MemoryStatus()
        m.dwLength = ctypes.sizeof(m)
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m)):
            return m.ullAvailPhys // (1024 * 1024)
    except (AttributeError, OSError):
        pass
    return None


def job_count(asked, files):
    if asked:
        return max(1, asked), "set by hand"
    env = os.environ.get("CINDER_JOBS", "").strip()
    if env:
        try:
            return max(1, int(env)), "CINDER_JOBS"
        except ValueError:
            raise SystemExit(f"CINDER_JOBS must be a number, not {env!r}")
    cores = os.cpu_count() or 1
    free = free_mb()
    by_memory = cores if free is None else max(1, (free - RESERVE_MB) // MB_PER_JOB)
    n = max(1, min(cores, by_memory, files or 1))
    return n, f"{cores} cores, {free if free is not None else '?'} MB free"


def stamp(flags):
    """What every object depends on besides its own sources."""
    with open(os.path.abspath(__file__), "rb") as f:
        me = hashlib.sha256(f.read()).hexdigest()
    env = "\0".join(os.environ.get(n, "") for n in ("CL", "_CL_", "INCLUDE", "CINDER_MSVC_ARM64"))
    text = f"{CL}\n{compiler_id(CL)}\n{' '.join(flags.split())}\n{env}\n{me}\n"
    return hashlib.sha256(text.encode("utf-8", "surrogatepass")).hexdigest()


_hashes = {}
_hash_lock = threading.Lock()


def file_hash(path):
    with _hash_lock:
        if path in _hashes:
            return _hashes[path]
    try:
        with open(path, "rb") as f:
            h = hashlib.sha256(f.read()).hexdigest()
    except OSError:
        h = "missing"
    with _hash_lock:
        _hashes[path] = h
    return h


def own_includes(dep_file):
    """The headers of this tree a source included, from cl's /sourceDependencies file.
    Headers of the compiler and the SDK are covered by the stamp."""
    try:
        with open(dep_file, encoding="utf-8") as f:
            data = json.load(f).get("Data", {})
    except (OSError, ValueError):
        return None
    root = os.path.normcase(ROOT) + os.sep
    out = set()
    for p in data.get("Includes", []):
        n = os.path.normcase(os.path.abspath(p))
        if n.startswith(root):
            out.add(os.path.relpath(n, os.path.normcase(ROOT)))
    return sorted(out)


def inputs_hash(src, includes):
    return {p: file_hash(os.path.join(ROOT, p)) for p in [src, *includes]}


def up_to_date(entry, obj, src):
    if not entry or not os.path.isfile(obj) or os.path.getsize(obj) == 0:
        return False
    hashes = entry.get("inputs", {})
    if src not in hashes:
        return False
    return all(file_hash(os.path.join(ROOT, p)) == h for p, h in hashes.items())


def quote(p):
    return f'"{p}"'


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--obj", required=True)
    ap.add_argument("--rsp", required=True)
    ap.add_argument("--flags", required=True)
    ap.add_argument("--dev", action="store_true")
    ap.add_argument("--jobs", type=int, default=0)
    ap.add_argument("--root", default=RUNTIME, help=argparse.SUPPRESS)
    ap.add_argument("--cl", default="cl", help=argparse.SUPPRESS)
    ap.add_argument("globs", nargs="+")
    a = ap.parse_args(argv)
    global ROOT, CL
    ROOT, CL = os.path.abspath(a.root), a.cl
    _hashes.clear()
    os.chdir(ROOT)

    flags = a.flags
    if any(t.lower() in ("/zi", "-zi") for t in flags.split()) and "/fs" not in flags.lower():
        flags += " /FS"

    sources = []
    for g in a.globs:
        hits = sorted(glob.glob(g))
        sources += [os.path.normpath(s) for s in hits if os.path.isfile(s)]
    if len({os.path.normcase(s) for s in sources}) != len(sources):
        raise SystemExit("cl_build: a source is listed twice")
    units = [(s, os.path.join(a.obj, os.path.splitext(s)[0] + ".obj")) for s in sources]

    os.makedirs(a.obj, exist_ok=True)
    state_path = os.path.join(a.obj, STATE)
    now = stamp(flags)
    state = {}
    if a.dev:
        try:
            with open(state_path, encoding="utf-8") as f:
                state = json.load(f)
        except (OSError, ValueError):
            state = {}
        if state.get("stamp") != now:
            if state:
                print("dev build: the compiler, flags, environment or build script changed: compiling everything")
            state = {}
    objects = state.get("objects", {}) if a.dev else {}

    # objects of sources that no longer exist (or every object, after a stamp change)
    keep = {os.path.normcase(os.path.abspath(o)) for _, o in units} if objects else set()
    for dirpath, _, names in os.walk(a.obj):
        for n in names:
            p = os.path.join(dirpath, n)
            if n.lower().endswith((".obj", ".dep.json")) and os.path.normcase(os.path.abspath(p.replace(".dep.json", ".obj"))) not in keep:
                os.remove(p)

    todo = [(s, o) for s, o in units if not up_to_date(objects.get(o), o, s)]
    objects = {o: e for o, e in objects.items() if o in {u[1] for u in units}}
    jobs, why = job_count(a.jobs, len(todo))
    if a.dev:
        names = ", ".join(src for src, _ in todo[:12]) + (", ..." if len(todo) > 12 else "")
        print(f"dev build: {len(todo)} of {len(units)} files changed, {jobs} jobs ({why})" + (f": {names}" if todo else ""))
    else:
        print(f"compiling {len(units)} files, {jobs} jobs ({why})")

    failed = []
    lock = threading.Lock()

    def compile_one(unit):
        src, obj = unit
        if failed:
            return
        os.makedirs(os.path.dirname(obj), exist_ok=True)
        dep = obj[:-4] + ".dep.json"
        cmd = f"{CL} {flags} /sourceDependencies {quote(dep)} /Fo{quote(obj)} {quote(src)}"
        r = subprocess.run(cmd, shell=os.name != "nt", capture_output=True, text=True, errors="replace")
        text = (r.stdout + r.stderr).strip()
        with lock:
            if r.returncode != 0:
                failed.append(src)
                for p in (obj, dep):
                    if os.path.exists(p):
                        os.remove(p)
                objects.pop(obj, None)
                print(text)
                return
            for line in text.splitlines():
                if "warning" in line:
                    print(line)
        includes = own_includes(dep)
        entry = {"inputs": inputs_hash(src, includes)} if includes is not None else None
        with lock:
            if entry:
                objects[obj] = entry
            else:
                objects.pop(obj, None)   # no dependency list: compile it again next time

    with ThreadPoolExecutor(max_workers=jobs) as pool:
        list(pool.map(compile_one, todo))

    with open(state_path, "w", encoding="utf-8") as f:
        json.dump({"stamp": now, "objects": objects}, f, indent=1)
    if failed:
        print(f"cl_build: {len(failed)} file(s) failed: {', '.join(failed)}")
        return 1
    with open(a.rsp, "w", encoding="utf-8") as f:
        f.write("\n".join(quote(os.path.abspath(o)) for _, o in units) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
