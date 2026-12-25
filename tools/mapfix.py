"""Trying somebody else's change to a finder, without trusting it (tools/mapai.py; docs/ai-maps.md).

A finder patch is code that runs on this machine. What is done about that:
- Only finder files can change (FINDERS), by replacing text that is there exactly once. The added
  lines may not import, open files, start programs, use the network or reach into Python's insides
  (python_problems, rust_problems).
- It runs in a copy of tools/ and patcher/, in a process of its own, without secrets in its
  environment. The repository stays as it is.
- What it gives back is only data. This code, unchanged, makes the map from it and checks every byte
  against Discord's own files, which must be the same before and after.
- accept() refuses a result that lost or moved anything the patch wasn't for, or that changes what
  Cinder writes into Discord's files.
That stops mistakes. It is NOT a sandbox: somebody who wants to do harm can get around such a list.
Read a patch before it runs, and let only an AI connect that you trust that far.
"""
import ast
import difflib
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import hostinfo  # noqa: E402

FINDERS = re.compile(r"patcher/(phxpatch|fields|native_fields|native_patterns|native_anchors|anchor_rules|look_elements|"
                     r"mac_symbols|mac_ui_symbols|winarm64_symbols)\.py|scanner/src/finders/[a-z_]+\.rs")
MAX_EDITS, MAX_TEXT = 30, 60000
MAX_ANSWER = 8 << 20             # bytes of what a patched finder gives back
MAX_ERROR = 4000                 # characters of a finder's reason in try_finder: an AI prints what it needs there
IMPORTS = {"re", "struct", "collections", "bisect", "itertools", "functools", "math", "numpy", "capstone",
           "phxpatch", "fields", "native_fields", "native_patterns", "native_anchors", "anchor_rules", "look_elements", "mac_symbols",
           "mac_ui_symbols", "macho", "elf_arm64", "pe_arm64", "cinder_symbols"}
NAMES = {"open", "exec", "eval", "compile", "input", "breakpoint", "getattr", "setattr", "delattr", "vars", "globals",
         "locals", "os", "sys", "subprocess", "shutil", "socket", "ctypes", "urllib", "http", "importlib", "builtins",
         "pathlib", "tempfile", "threading", "multiprocessing", "signal", "pickle", "marshal", "io", "exit", "quit"}
ATTRIBUTES = {"system", "popen", "tofile", "fromfile", "save", "savez", "savetxt", "load", "loadtxt", "genfromtxt",
              "memmap", "DataSource", "f2py", "ctypeslib", "os", "sys"}
RUST = re.compile(r"\bunsafe\b|\bextern\b|\binclude\w*!|\basm!|\b(?:option_)?env!|\bmacro_rules!|\bproc_macro\b|#!?\[(?!allow|inline|test|cfg\(test\)|derive)"
                  r"|\bstd::(?:fs|io|process|net|env|os|thread|ffi|path)\b|\bstd::\{|\buse\s+std\s*(?:;|as)|\b(?:File|Command|TcpStream|UdpSocket)::")


class Refused(Exception):
    """The patch isn't run, or its result isn't taken; str(e) says why, for whoever handed it in."""


# --- what a patch may be

def source(rel, edits=()):
    """A finder file's text with the edits made that name it."""
    if not isinstance(rel, str) or not FINDERS.fullmatch(rel):
        raise Refused(f"{str(rel)[:80]!r} is not a finder file")
    try:
        with open(os.path.join(REPO, *rel.split("/")), encoding="utf-8") as f:
            text = f.read()
    except FileNotFoundError:
        raise Refused(f"{rel} doesn't exist here") from None
    for e in edits:
        if e["file"] == rel:
            n = text.count(e["old"])
            if n != 1:
                raise Refused(f"{rel}: the old text of an edit is there {n} times, it must be there exactly once")
            text = text.replace(e["old"], e["new"])
    return text


def _added(before, after):
    """The line numbers of after that are new."""
    m = difflib.SequenceMatcher(None, before.splitlines(), after.splitlines(), autojunk=False)
    return {n + 1 for tag, _, _, a, b in m.get_opcodes() if tag != "equal" for n in range(a, b)}


def python_problems(before, after):
    """Why the lines after has and before hasn't are not allowed to run, [text]."""
    try:
        tree = ast.parse(after)
    except (SyntaxError, ValueError, RecursionError) as e:
        return [f"it isn't Python any more: {e}"]
    new, out = _added(before, after), []
    for node in ast.walk(tree):
        if getattr(node, "lineno", None) not in new:
            continue
        what = None
        if isinstance(node, ast.Import):
            what = next((a.name for a in node.names if a.name.split(".")[0] not in IMPORTS or "." in a.name), None)
        elif isinstance(node, ast.ImportFrom):
            what = f"{'.' * node.level}{node.module or ''}"
            what = None if what in IMPORTS else what
        elif isinstance(node, ast.Name) and (node.id in NAMES or node.id.startswith("__")):
            what = node.id
        elif isinstance(node, ast.Attribute) and (node.attr in ATTRIBUTES or node.attr.startswith("__") and node.attr != "__dict__"):
            what = "." + node.attr
        if what is not None:
            out.append(f"line {node.lineno}: a finder has no use for {what}")
    return out


def rust_problems(before, after):
    lines = after.splitlines()
    return [f"line {n}: a finder has no use for {m.group()}" for n in sorted(_added(before, after))
            if (m := RUST.search(lines[n - 1]))]


def check_edits(edits, base=()):
    """edits as [{"file", "old", "new"}], or Refused. base: edits that are made already."""
    if not isinstance(edits, list) or not 1 <= len(edits) <= MAX_EDITS:
        raise Refused(f"give 1 to {MAX_EDITS} edits")
    out = []
    for e in edits:
        if not isinstance(e, dict) or not all(isinstance(e.get(k), str) for k in ("file", "old", "new")) or not e["old"]:
            raise Refused('each edit is {"file", "old", "new"}, all text, and old isn\'t empty')
        out.append({k: e[k].replace("\r\n", "\n") for k in ("file", "old", "new")})
    if sum(len(e["old"]) + len(e["new"]) for e in out) > MAX_TEXT:
        raise Refused(f"the patch is longer than {MAX_TEXT} characters")
    problems = []
    for rel in sorted({e["file"] for e in out}):
        before, after = source(rel, base), source(rel, list(base) + out)
        problems += [f"{rel}: {p}" for p in (rust_problems if rel.endswith(".rs") else python_problems)(before, after)]
    if problems:
        raise Refused("; ".join(problems[:10]))
    return out


def diff(edits, base=()):
    """The edits as one unified diff that `git apply` takes."""
    out = []
    for rel in sorted({e["file"] for e in edits}):
        a, b = source(rel, base), source(rel, list(base) + list(edits))
        out += difflib.unified_diff(a.splitlines(True), b.splitlines(True), f"a/{rel}", f"b/{rel}")
    return "".join(line if line.endswith("\n") else line + "\n\\ No newline at end of file\n" for line in out)


def patch_id(edits):
    return hashlib.sha256(json.dumps(edits, sort_keys=True).encode()).hexdigest()[:12]


def is_rust(edits):
    return any(e["file"].endswith(".rs") for e in edits)


def cargo():
    """Rust's cargo: on PATH, or where rustup puts it. None when there is none."""
    name = "cargo.exe" if os.name == "nt" else "cargo"
    home = os.path.join(os.environ.get("CARGO_HOME") or os.path.join(os.path.expanduser("~"), ".cargo"), "bin", name)
    return shutil.which("cargo") or (home if os.path.isfile(home) else None)


# --- running it, in a copy

def environment():
    """This process's environment without anything that looks like a secret."""
    bad = re.compile(r"KEY|TOKEN|SECRET|PASSW|CREDENTIAL|AUTH|COOKIE|SESSION", re.I)
    return {k: v for k, v in os.environ.items() if not bad.search(k)}


def copy_tree(dest, edits):
    """tools/ and patcher/ (and scanner/ for a Rust patch) copied to dest, with the edits made."""
    for folder in ("tools", "patcher"):
        os.makedirs(os.path.join(dest, folder))
        for fn in os.listdir(os.path.join(REPO, folder)):
            if fn.endswith(".py") and not fn.startswith("test_"):
                shutil.copyfile(os.path.join(REPO, folder, fn), os.path.join(dest, folder, fn))
    shutil.copyfile(os.path.join(REPO, "tools", "map_exceptions.json"), os.path.join(dest, "tools", "map_exceptions.json"))
    if is_rust(edits):
        shutil.copytree(os.path.join(REPO, "scanner"), os.path.join(dest, "scanner"),
                        ignore=shutil.ignore_patterns("target", "tests"))
    for rel in {e["file"] for e in edits}:
        with open(os.path.join(dest, *rel.split("/")), "w", encoding="utf-8", newline="\n") as f:
            f.write(source(rel, edits))
    return dest


def _hashes(folder):
    out = {}
    for root, _, files in os.walk(folder):
        for fn in files:
            h, path = hashlib.sha256(), os.path.join(root, fn)
            with open(path, "rb") as f:
                while chunk := f.read(1 << 20):
                    h.update(chunk)
            out[os.path.relpath(path, folder)] = h.hexdigest()
    return out


def in_copy(tree, what, spec, edits, cargo_target=None):
    """Run this file's `what` ("_scan" or "_try") in a copy of the finders with the edits made.
    Returns its answer; what it prints goes to our own output."""
    copy_tree(tree, edits)
    env = environment()
    if is_rust(edits):
        if not cargo():
            raise RuntimeError("the patch is for a Rust finder, and there is no Rust (cargo) on this machine to build it")
        target = cargo_target or os.path.join(tree, "target")
        # dev-fast (scanner/Cargo.toml) finds the same as a release build and is built much faster
        r = subprocess.run([cargo(), "build", "--profile", "dev-fast", "--locked", "--jobs", str(hostinfo.build_jobs())], cwd=os.path.join(tree, "scanner"),
                           env=env | {"CARGO_TARGET_DIR": target}, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                           encoding="utf-8", errors="replace")
        print(r.stderr[-20000:], flush=True)
        if r.returncode:
            raise Refused("the Rust finder doesn't build: " + r.stderr[-3000:])
        env["CINDER_SCAN"] = os.path.join(target, "dev-fast", "cinder-scan" + (".exe" if os.name == "nt" else ""))
    else:
        import mapplatforms
        helper, _ = mapplatforms.PLATFORMS["linux"].native()    # the copy has no scanner/target to look in
        env |= {"CINDER_SCAN": helper} if helper else {}
    path = os.path.join(tree, "spec.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(spec, f)
    before = _hashes(spec["stock"])
    r = subprocess.run([sys.executable, os.path.join(tree, "tools", "mapfix.py"), what, path], env=env,
                       stdin=subprocess.DEVNULL)
    if _hashes(spec["stock"]) != before:
        raise RuntimeError("the patched finders changed Discord's files: nothing of this result is used")
    if r.returncode:
        raise RuntimeError(f"the patched finders ended with exit code {r.returncode}: nothing of this result is used")
    try:
        with open(path + ".answer", "rb") as f:
            raw = f.read(MAX_ANSWER + 1)
        answer = json.loads(raw) if len(raw) <= MAX_ANSWER else None
    except (OSError, ValueError, RecursionError):
        raise RuntimeError("the patched finders ended without an answer") from None
    if isinstance(answer, dict) and set(answer) == {"error"} and isinstance(answer["error"], str):
        raise RuntimeError(answer["error"][:20000] or "the patched finders failed and don't say why")
    if not well_formed(what, answer, spec):
        raise RuntimeError("the patched finders gave an answer in a form that none has: nothing of this result is used")
    return answer


def well_formed(what, answer, spec):
    """Whether this is what `what` gives back: only patched code would give something else."""
    if not isinstance(answer, dict):
        return False
    if what == "_scan":                                 # the scan's folder, inside the one that was made for it
        folder, work = answer.get("folder"), os.path.realpath(spec["work"])
        if set(answer) != {"folder"} or not isinstance(folder, str) or "\0" in folder or not os.path.isdir(folder):
            return False
        return os.path.realpath(folder).startswith(work + os.sep)
    found, errors, names = answer.get("found"), answer.get("errors"), set(spec["names"])
    return set(answer) == {"found", "errors"} and isinstance(found, dict) and isinstance(errors, dict) \
        and set(found) <= names and set(errors) <= names \
        and all(type(v) is int and 0 <= v < 1 << 40 for v in found.values()) \
        and all(isinstance(v, str) and len(v) <= MAX_ERROR for v in errors.values())


def head_at(plat, stock, rva):
    """The 16 bytes a map has for a symbol at rva, or ValueError when nothing is there."""
    import mapplatforms
    import patchmap
    path = os.path.join(stock, *plat.exe(stock).split("/"))
    if plat.name == "linux":
        head = mapplatforms.LoadedElf(path).read_many([(rva, 16)])[0]
    else:
        off = patchmap.rva_to_offset(plat.read_sections(path), rva)
        with open(path, "rb") as f:
            f.seek(off or 0)
            head = f.read(16) if off is not None else None
    if not head or len(head) != 16 or not any(head):
        raise ValueError(f"{rva:#x}: there is nothing at that address in the file")
    return head.hex()


def _give(plat, stock, work, given, scan_cache):
    """Make plat's scan take these addresses, {name: rva}, for symbols it doesn't find itself."""
    import mapplatforms
    if not given:
        return
    symbols = {n: {"rva": rva, "head": head_at(plat, stock, rva)} for n, rva in given.items()}

    def add(syms, errors):
        for n, s in symbols.items():
            syms[n] = s
        return syms, [e for e in errors if e[0] not in symbols]
    if isinstance(plat, mapplatforms.Win) and scan_cache:
        import buildinfo                                # patcher/update.py takes the scan from here again
        for entry in scan_cache.values():
            entry["symbols"], entry["errors"] = add(entry["symbols"], [tuple(e) for e in entry["errors"]])
            entry["patcher"] = buildinfo.patcher_hash()
        with open(os.path.join(work, "symbols-cache.json"), "w", encoding="utf-8") as f:
            json.dump(scan_cache, f)
    elif isinstance(plat, mapplatforms.Linux):
        for name in ("scan_native", "scan_python"):
            def wrap(*a, _real=getattr(plat, name)):
                names, syms, fields, errors = _real(*a)
                syms, errors = add(syms, errors)
                return names, syms, fields, errors
            setattr(plat, name, wrap)
    elif isinstance(plat, mapplatforms.Arm64Symbols):
        real = plat.find

        def find(img):
            syms, fields, problems, names = real(img)
            return syms | given, fields, [p for p in problems if str(p).partition(": ")[0] not in given], names
        plat.find = find
    else:
        raise RuntimeError(f"an address by hand isn't possible for {plat.name}")


def _scan(spec):
    import mapplatforms
    plat = mapplatforms.adapter(spec["platform"], spec["arch"])
    os.makedirs(spec["work"], exist_ok=True)
    _give(plat, spec["stock"], spec["work"], {n: int(r) for n, r in spec["given"].items()}, spec.get("scan_cache"))
    return {"folder": plat.scan(spec["stock"], spec["work"])}


def _try(spec):
    """Only these finders on the build: {"found": {name: rva}, "errors": {name: why}}."""
    import mapplatforms
    plat, names = mapplatforms.adapter(spec["platform"], spec["arch"]), spec["names"]
    path, found, errors = os.path.join(spec["stock"], *plat.exe(spec["stock"]).split("/")), {}, {}
    if isinstance(plat, mapplatforms.Win):
        import phxpatch
        phxpatch.SYMBOLS = [s for s in phxpatch.SYMBOLS if s[0] in names]
        got, wrong = phxpatch.symbols(phxpatch.Image(path))
        found, errors = {n: int(s["rva"]) for n, s in got.items()}, dict(wrong)
    elif isinstance(plat, mapplatforms.Linux) and plat.scanner()[0] == "cinder-scan":
        real = plat.scan_cmd
        plat.scan_cmd = lambda helper: _OnlyThese(real(helper), names)
        os.makedirs(spec["work"], exist_ok=True)
        _, got, _, wrong = plat.scan_native(plat.scanner()[1], path, "0" * 64, spec["work"])
        found, errors = {n: int(s["rva"]) for n, s in got.items() if n in names}, {n: e for n, e in wrong if n in names}
    elif isinstance(plat, mapplatforms.Linux):
        import phxpatch
        phxpatch.LINUX_SYMBOLS = [s for s in phxpatch.LINUX_SYMBOLS if s[0] in names]
        got, wrong = phxpatch.symbols(phxpatch.open_image(path))
        found, errors = {n: int(s["rva"]) for n, s in got.items()}, dict(wrong)
    elif isinstance(plat, mapplatforms.Arm64Symbols):
        got, _, problems, _ = plat.find(plat.image(path))
        found = {n: int(r) for n, r in got.items() if n in names}
        errors = {n: why for n, _, why in (str(p).partition(": ") for p in problems) if n in names}
    else:
        raise RuntimeError(f"one finder alone can't be tried for {plat.name}")
    return {"found": found, "errors": {n: str(errors.get(n, "not found"))[:MAX_ERROR] for n in names if n not in found}}


class _OnlyThese(list):
    """cinder-scan's command, to which --only goes behind the file it scans."""

    def __init__(self, cmd, names):
        super().__init__(cmd)
        self.names = names

    def __add__(self, rest):
        return list(self) + rest[:2] + ["--only", ",".join(self.names)] + rest[2:]


# --- whether the result is taken

def accept(new, old, names=(), wrong=()):
    """Why a map made with a fix is not taken, [text]. old: the map of the same build without it.
    names: what the fix is for. wrong: what is said to have been wrong in old, so it may be somewhere
    else now, but not gone. Everything else must be exactly as before."""
    if not new:
        return ["no map came of it"]
    out = []
    import mapneeds
    static = str((new.get("checks") or {}).get("static"))
    if new.get("status") != "verified-static" and not static.startswith(mapneeds.PREFIX):     # one fix need not find everything
        out.append(f"the static check failed: {static[:500]}")
    if old:
        for kind in ("symbols", "fields"):
            for n, was in old.get(kind, {}).items():
                if n in names:
                    continue
                now = new.get(kind, {}).get(n)
                if now is None:
                    out.append(f"{n} was found before and is lost now")
                elif now != was and n not in wrong:
                    out.append(f"{n} is somewhere else now ({now.get('rva') if isinstance(now, dict) else now}, before "
                               f"{was.get('rva') if isinstance(was, dict) else was})")
        if new.get("edits") != old.get("edits"):
            out.append("it changes what Cinder writes into Discord's files, which a finder fix must not do")
    out += [f"{n} is still not found" for n in names if n not in new.get("symbols", {}) and n not in new.get("fields", {})]
    return out


def same_patches(new, other):
    """Whether two maps of different builds change the same things in Discord's files, whatever the
    addresses: what is left to compare when a build has no map without the fix."""
    def what(m):
        return sorted((re.sub(r"Discord\w*\.exe", "Discord.exe", e["file"]), str(e.get("patch")), str(e.get("kind")))
                      for e in m.get("edits", ()))
    return what(new) == what(other)


def main(argv):
    with open(argv[1], encoding="utf-8") as f:
        spec = json.load(f)
    try:
        answer = {"_scan": _scan, "_try": _try}[argv[0]](spec)
    except Exception as e:                              # noqa: BLE001  (the other side reports it)
        import traceback
        traceback.print_exc()
        answer = {"error": f"{type(e).__name__}: {e}"}
    with open(argv[1] + ".answer", "w", encoding="utf-8") as f:
        json.dump(answer, f)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
