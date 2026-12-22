"""Write, check, sign and publish the fixes for one Discord build (docs/build-fixes.md).

    python tools/buildfix.py add BINARY NAME --use 0xADDRESS --why "what was wrong"
    python tools/buildfix.py add BINARY NAME --off --why "..." [--before 0.55.0]
    python tools/buildfix.py check FILE BINARY
    python tools/buildfix.py sign FILE [--key KEYFILE]
    python tools/buildfix.py publish FILE... --out TREE

BINARY is the stock Linux discord-phoenix. `add` scans it, so the fix says by itself which answer it
replaces, reads the function's first bytes from the binary, and writes fixes/<platform>-<arch>-<build
id>.json with the next serial, unsigned. NAME is a symbol, or a field with --field (then --use is a
number). --replaces gives the wrong answer by hand (repeatable; "none": not found), for one that an
older scanner gives and this one doesn't.

Try a fix before it is signed:  CINDER_FIXES=fixes/<file> cinder --rescan
"""
import argparse
import json
import os
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import patchmap as pm  # noqa: E402  (also puts patcher/ on sys.path)
import mapplatforms  # noqa: E402
import cinder_symbols  # noqa: E402
import fixes  # noqa: E402
import linux  # noqa: E402

HEAD = 16
PLATFORM, ARCH = "linux", "x64"     # the only one that scans at the user's; others get theirs with their scanner


def scan(binary, build_id):
    """What this checkout's cinder-scan says about the binary: the map linux.py would cache."""
    class Quiet:
        def __getattr__(self, _):
            return lambda *a, **k: None
    return linux.run_scanner(linux.require_scanner(), binary, build_id, Quiet())[0]


def build_id(binary):
    bid = linux.phoenix_build_id(binary)
    if not bid:
        sys.exit(f"{binary}: no GNU build-id, not a Phoenix binary")
    return bid


def heads(binary, rvas):
    return mapplatforms.LoadedElf(binary).read_many([(r, HEAD) for r in rvas])


def add(a, scanned=None):
    bid = build_id(a.binary)
    kind = "field" if a.field else "symbol"
    if kind == "symbol" and not cinder_symbols.is_declared(a.name):
        sys.exit(f"{a.name}: not a symbol Cinder knows (patcher/cinder_symbols.py)")
    use = None
    if not a.off:
        use = int(a.use, 0)
        if kind == "symbol":
            head = heads(a.binary, [use])[0]
            if head is None:
                sys.exit(f"{a.use} is outside {a.binary}")
            use = {"rva": hex(use), "head": head.hex()}
    if a.replaces:
        olds = [None if r == "none" else int(r, 0) for r in a.replaces]
    else:
        m = scanned or scan(a.binary, bid)
        olds = [m["fields"].get(a.name) if a.field else m["symbols"].get(a.name, {}).get("rva")]
    path = os.path.join(a.dir, fixes.file_name(PLATFORM, ARCH, bid))
    try:
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
    except FileNotFoundError:
        doc = {"format": fixes.FORMAT, "kind": fixes.KIND, "serial": 0, "fixes": [],
               "build": {"platform": PLATFORM, "arch": ARCH, "id": bid, "discord": a.discord or linux.phoenix_release(a.binary)}}
    olds = [hex(o) if kind == "symbol" and o is not None else o for o in olds]
    doc["fixes"] = [f for f in doc["fixes"] if not (f.get(kind) == a.name and f["scan"] in olds)]
    for old in olds:
        doc["fixes"].append({kind: a.name, "scan": old, "use": use, "why": a.why, **({"before": a.before} if a.before else {})})
    if doc.get("signature") or not doc["serial"]:
        doc["serial"] += 1          # a signed file may be out already: the next one has to replace it
    doc["signature"] = None
    try:
        pm.check_plain(doc)
        fixes.check(doc, PLATFORM, ARCH, bid, signed=False)
    except (ValueError, fixes.FixError) as e:
        sys.exit(f"not written: {e}")
    write(path, doc)
    print(f"{path}: serial {doc['serial']}, {len(doc['fixes'])} fixes, unsigned\ntry it:  CINDER_FIXES={path} cinder --rescan")
    return 0


def write(path, doc):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path + ".new", "w", encoding="utf-8", newline="\n") as f:
        json.dump(doc, f, indent=2)
        f.write("\n")
    os.replace(path + ".new", path)


def load(path):
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    b = doc.get("build") if isinstance(doc, dict) else None
    if not isinstance(b, dict):
        raise fixes.FixError("not a fixes file")
    return doc, (b.get("platform"), b.get("arch"), b.get("id"))


def check(a, scanned=None):
    """What each fix does with this checkout's scanner; exit 1 when one can't be right."""
    doc, _ = load(a.file)
    bid, bad = build_id(a.binary), 0
    fixes.check(doc, PLATFORM, ARCH, bid, signed=bool(doc.get("signature")))
    m = scanned or scan(a.binary, bid)
    names = {n for n, _, _ in fixes.apply(m, doc)[1]}
    syms = [f for f in doc["fixes"] if "symbol" in f and f["use"]]
    wrong = {id(f) for f, h in zip(syms, heads(a.binary, [int(f["use"]["rva"], 16) for f in syms]))
             if h is None or h[:len(f["use"]["head"]) // 2].hex() != f["use"]["head"]}
    for f in doc["fixes"]:
        kind, name = fixes._target(f)
        now = m["symbols"].get(name, {}).get("rva") if kind == "symbol" else m["fields"].get(name)
        use = f["use"] and (int(f["use"]["rva"], 16) if kind == "symbol" else f["use"])
        old = None if f["scan"] is None else int(f["scan"], 16) if kind == "symbol" else f["scan"]
        if id(f) in wrong:
            what, bad = "WRONG: other bytes are at that address in this binary", 1
        elif name in names and now == old:
            what = "applies"
        elif now == use:
            what = "not needed: this scanner finds the same"
        else:
            what = f"doesn't apply: this scanner says {now if now is None or kind == 'field' else hex(now)}"
        print(f"{name}: {what}")
    return bad


def sign(a):
    import mappipeline as mp
    doc, key = load(a.file)
    if a.key or os.environ.get("CINDER_MAP_SIGNING_KEY"):
        seed = pm.load_signing_key(a.key)
    else:
        import getpass
        import hashlib
        seed = hashlib.sha256(getpass.getpass(f"Password of the Bitwarden item '{mp.KEY_ITEM}': ").encode()).digest()
    import base64
    import ed25519
    pm.check_plain(doc)
    doc["signature"] = pm.SIG_PREFIX + base64.b64encode(ed25519.sign(seed, pm.signing_bytes(doc))).decode()
    fixes.check(doc, *key)          # refused unless it is Cinder's key
    write(a.file, doc)
    print(f"{a.file}: signed, serial {doc['serial']}")
    return 0


def publish(a):
    """Signed files into TREE, the folder served as fixes.DEFAULT_BASE; never an older serial."""
    for path in a.files:
        doc, key = load(path)
        fixes.check(doc, *key)
        dst = os.path.join(a.out, fixes.file_name(*key))
        if os.path.exists(dst) and load(dst)[0]["serial"] >= doc["serial"]:
            sys.exit(f"{path}: serial {doc['serial']} is not newer than the one in {a.out}")
        os.makedirs(a.out, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=a.out, delete=False) as t, open(path, "rb") as f:
            shutil.copyfileobj(f, t)
        os.chmod(t.name, 0o644)
        os.replace(t.name, dst)
        print(dst)
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("add", help="add a fix to a build's file")
    p.add_argument("binary")
    p.add_argument("name")
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--use", help="the right address (or number, with --field)")
    g.add_argument("--off", action="store_true", help="turn it off on this build")
    p.add_argument("--field", action="store_true", help="NAME is a field, not a symbol")
    p.add_argument("--why", required=True, help="what was wrong; users see it in cinder --status and the log")
    p.add_argument("--replaces", action="append", metavar="ANSWER", help='the wrong answer, or "none" (default: what the scan says)')
    p.add_argument("--before", metavar="VERSION", help="only for Cinder versions before this one")
    p.add_argument("--discord", metavar="BUILD", help="Discord's build number, for people reading the file")
    p.add_argument("--dir", default="fixes")
    p = sub.add_parser("check", help="what a file does on a build, with this checkout's scanner")
    p.add_argument("file")
    p.add_argument("binary")
    p = sub.add_parser("sign", help="sign a file (asks for the password)")
    p.add_argument("file")
    p.add_argument("--key")
    p = sub.add_parser("publish", help="put signed files into the served folder")
    p.add_argument("files", nargs="+")
    p.add_argument("--out", required=True)
    a = ap.parse_args(argv)
    try:
        return {"add": add, "check": check, "sign": sign, "publish": publish}[a.cmd](a)
    except (fixes.FixError, ValueError, OSError) as e:
        sys.exit(f"{a.cmd}: {e}")


if __name__ == "__main__":
    sys.exit(main())
