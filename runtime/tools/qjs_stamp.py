#!/usr/bin/env python3
"""Keeps the QuickJS objects a build reuses (Windows out\\qjs, macOS out/mac/qjs) honest, and writes
the QuickJS commit into the build.

Those builds compile QuickJS once and reuse the objects. Reusing them only by "the object exists"
silently kept an old engine after a submodule bump. A stamp file next to the objects now says what
they were built from: the submodule commit, a hash of its sources (local changes included, also
without git), the compiler and the flags. When any of it differs, the objects are deleted and built
again. The stamp also covers the four target-specific object names and their contents, so missing,
empty, changed or leftover objects invalidate the cache. Use --ext .obj on Windows and .o on macOS.

    python tools/qjs_stamp.py check  OBJDIR --ext EXT --compiler CC --flags "FLAGS"   exit 0: up to date,
                                    1: OBJDIR emptied, build it (the reason is printed)
    python tools/qjs_stamp.py write  OBJDIR --ext EXT --compiler CC --flags "FLAGS"   after a good build;
                                    exit 2 (no stamp) unless every object is there
    python tools/qjs_stamp.py current OBJDIR --ext EXT    exit 0 when the objects are from today's QuickJS
                                                  (the smoke tests that link them), 2 if not
    python tools/qjs_stamp.py header out/gen/qjs_commit.h                   CINDER_QJS_COMMIT, for
                                                  core/js.cpp's log line and tools/release.py's check

CC is the compiler command (cl, clang, gcc): its path and version line go into the stamp. Linux's
build.sh has its own rebuild rules (dependency files, out/obj/flags) and only uses `header`.
Run from runtime/. Standard library only.
"""
import argparse, hashlib, os, shutil, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
RUNTIME = os.path.dirname(HERE)
QJ = os.path.join(RUNTIME, "third_party", "quickjs")
STAMP = "stamp.txt"
OBJ_EXT = (".obj", ".o")
OBJECTS = ("quickjs", "libregexp", "libunicode", "dtoa")   # what build.cmd and mac/build.sh compile


def _git(cwd, *args):
    try:
        r = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return r.stdout.strip() if r.returncode == 0 else None


def sources_hash(src=QJ):
    """sha256 over every .c and .h file in the QuickJS folder (names and bytes, sorted): changes
    with the commit and with any local change, git or not."""
    h = hashlib.sha256()
    for name in sorted(os.listdir(src)):
        if not name.endswith((".c", ".h")):
            continue
        h.update(name.encode() + b"\0")
        with open(os.path.join(src, name), "rb") as f:
            h.update(f.read())
        h.update(b"\0")
    return h.hexdigest()


def commit(src=QJ):
    """The checked-out QuickJS commit, with -dirty for local changes to tracked files; "unknown"
    without git."""
    # Its own repository only: a folder without one inside another checkout isn't that commit.
    top = _git(src, "rev-parse", "--show-toplevel")
    if not top or os.path.normcase(os.path.realpath(top)) != os.path.normcase(os.path.realpath(src)):
        return "unknown"
    head = _git(src, "rev-parse", "HEAD")
    if not head or len(head) != 40:
        return "unknown"
    changed = _git(src, "status", "--porcelain", "--untracked-files=no")
    return head + ("-dirty" if changed else "")


def compiler_id(cc):
    """The compiler's path and its version line: another compiler or version means other objects."""
    path = shutil.which(cc) or cc
    try:
        args = [path] if os.path.basename(path).lower() in ("cl", "cl.exe") else [path, "--version"]
        r = subprocess.run(args, capture_output=True, text=True, timeout=60)
        lines = [l.strip() for l in (r.stderr + "\n" + r.stdout).splitlines() if l.strip()]
        version = next((l for l in lines if "ersion" in l), lines[0] if lines else "?")
    except (OSError, subprocess.TimeoutExpired):
        version = "?"
    return f"{path} {version}"


def stamp_text(src, compiler, flags, objects):
    return (f"quickjs {commit(src)}\n"
            f"sources {sources_hash(src)}\n"
            f"compiler {compiler}\n"
            f"flags {' '.join(flags.split())}\n"
            f"objects {objects}\n")


def read(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except (OSError, UnicodeDecodeError):
        return None


def differs(old, new):
    """Why the objects can't be reused ("" when they can)."""
    if old is None:
        return "no stamp: built before stamps, or never"
    o = dict(l.split(" ", 1) for l in old.splitlines() if " " in l)
    for key, line in (l.split(" ", 1) for l in new.splitlines()):
        if o.get(key) != line:
            what = {"quickjs": "the QuickJS commit", "sources": "the QuickJS sources (local changes)",
                    "compiler": "the compiler", "flags": "the flags", "objects": "object contents"}[key]
            return f"{what} changed: {o.get(key, '(none)')} -> {line}"
    return ""


def remove_stamp(objdir):
    for name in (STAMP, STAMP + ".tmp"):
        try:
            os.remove(os.path.join(objdir, name))
        except FileNotFoundError:
            pass


def empty(objdir):
    if not os.path.isdir(objdir):
        return
    remove_stamp(objdir)
    for name in os.listdir(objdir):
        if name.lower().endswith(OBJ_EXT):
            os.remove(os.path.join(objdir, name))


def object_hash(objdir, ext):
    """Digest of exactly the four linker inputs, or a reason to rebuild."""
    if ext not in OBJ_EXT:
        raise ValueError(f"unknown object extension: {ext}")
    try:
        names = {name for name in os.listdir(objdir) if name.lower().endswith(OBJ_EXT)}
    except FileNotFoundError:
        names = set()
    if not names:
        return None, "no objects yet"
    gone = [n for n in OBJECTS if n + ext not in names]
    if gone:
        return None, f"objects missing: {', '.join(gone)}"
    extra = names - {n + ext for n in OBJECTS}
    if extra:
        return None, f"unexpected objects: {', '.join(sorted(extra))}"
    h = hashlib.sha256()
    for name in sorted(names):
        path = os.path.join(objdir, name)
        if not os.path.isfile(path) or os.path.islink(path):
            return None, f"invalid object: {name}"
        with open(path, "rb") as f:
            data = f.read()
        if not data:
            return None, f"empty object: {name}"
        h.update(name.encode() + b"\0" + hashlib.sha256(data).digest())
    return h.hexdigest(), ""


def check(objdir, compiler, flags, src=QJ, out=sys.stdout, *, ext=".obj"):
    """Reuse only an intact, matching build. Otherwise invalidate its stamp before cleanup."""
    objects, why = object_hash(objdir, ext)
    if not why:
        new = stamp_text(src, compiler, flags, objects)
        why = differs(read(os.path.join(objdir, STAMP)), new)
    if not why:
        return True
    if why != "no objects yet":
        print(f"QuickJS objects in {objdir} rebuilt: {why}", file=out)
    empty(objdir)
    return False


def write(objdir, compiler, flags, src=QJ, *, ext=".obj"):
    """Publish a stamp atomically only after the compiler produced all four objects."""
    objects, why = object_hash(objdir, ext)
    if why:
        remove_stamp(objdir)
        print(f"{objdir}: no stamp written, {why}", file=sys.stderr)
        return False
    path = os.path.join(objdir, STAMP)
    with open(path + ".tmp", "w", encoding="utf-8", newline="\n") as f:
        f.write(stamp_text(src, compiler, flags, objects))
    os.replace(path + ".tmp", path)
    return True


def current(objdir, src=QJ, *, ext=".obj"):
    """Check the smoke test's inputs without changing the cache or requiring its compiler."""
    old = read(os.path.join(objdir, STAMP))
    if old is None:
        return False
    objects, why = object_hash(objdir, ext)
    if why:
        return False
    o = dict(l.split(" ", 1) for l in old.splitlines() if " " in l)
    return (o.get("objects") == objects and o.get("quickjs") == commit(src)
            and o.get("sources") == sources_hash(src))


def header_text(src=QJ):
    return ("// Written by tools/qjs_stamp.py header: the QuickJS commit this build compiled.\n"
            f"#define CINDER_QJS_COMMIT \"{commit(src)}\"\n")


def write_header(path, src=QJ):
    """Rewrites the header only when it changed (so nothing that includes it rebuilds for nothing).
    Without git (the Linux release container's copy) a header already written outside is kept."""
    text = header_text(src)
    old = read(path)
    if old == text or (old is not None and commit(src) == "unknown"):
        return False
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    return True


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("what", choices=["check", "write", "current", "header"])
    ap.add_argument("path")
    ap.add_argument("--ext", choices=OBJ_EXT, help="target object extension")
    ap.add_argument("--compiler", default="")
    ap.add_argument("--flags", default="")
    ap.add_argument("--src", default=QJ, help=argparse.SUPPRESS)
    a = ap.parse_args(argv)
    if not os.path.isfile(os.path.join(a.src, "quickjs.c")):
        print(f"{a.src}: no QuickJS sources (git submodule update --init)", file=sys.stderr)
        return 2
    if a.what == "header":
        write_header(a.path, a.src)
        return 0
    if not a.ext:
        ap.error("--ext is needed for object caches")
    # Exit 1 tells the build scripts the cache is clean and ready to repopulate.
    # An I/O error (e.g. a locked object during cleanup) must stop the build instead.
    try:
        return cache_command(a)
    except OSError as e:
        print(f"{a.path}: QuickJS cache error: {e}", file=sys.stderr)
        return 2


def cache_command(a):
    if a.what == "current":
        if current(a.path, a.src, ext=a.ext):
            return 0
        print(f"{a.path} has missing, changed or outdated QuickJS objects: run the runtime build first", file=sys.stderr)
        return 2
    if not a.compiler:
        print("--compiler is needed", file=sys.stderr)
        return 2
    compiler = compiler_id(a.compiler)
    if a.what == "write":
        return 0 if write(a.path, compiler, a.flags, a.src, ext=a.ext) else 2
    return 0 if check(a.path, compiler, a.flags, a.src, ext=a.ext) else 1


if __name__ == "__main__":
    sys.exit(main())
