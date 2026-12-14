"""Build a patched Vencord Phoenix copy from the newest official Phoenix install.

Never touches the official install. Copies %LOCALAPPDATA%\\Discord\\phoenix-<ver>
to <out>\\phoenix-<ver>, patches the copy's Discord.exe with phxpatch, and
writes build.json with what was applied. If any patch fails to locate its
target, the build is marked failed and the copy is not left half-patched.

Usage:
  python update.py [--out DIR] [--source DIR] [--force]
"""
import argparse, json, os, re, shutil, sys, time, hashlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import phxpatch

DEFAULT_SOURCE = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Discord")
DEFAULT_OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "build")


def versions(source):
    out = []
    for name in os.listdir(source):
        m = re.fullmatch(r"phoenix-(\d+)\.(\d+)\.(\d+)", name)
        if m and os.path.isfile(os.path.join(source, name, "Discord.exe")):
            out.append((tuple(map(int, m.groups())), name))
    return sorted(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", default=DEFAULT_SOURCE)
    ap.add_argument("--out", default=DEFAULT_OUT)
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--no-runtime", action="store_true", help="patches only, no vpcore.dll")
    ap.add_argument("--app-access", action="store_true", help="TEMP: bypass the phoenix-app-access gate (test accounts)")
    a = ap.parse_args()

    vs = versions(a.source)
    if not vs:
        print(f"no phoenix-* install under {a.source}")
        return 1
    _, name = vs[-1]
    src, dst = os.path.join(a.source, name), os.path.join(a.out, name)
    manifest = os.path.join(dst, "build.json")
    if os.path.exists(manifest) and not a.force:
        info = json.load(open(manifest))
        print(f"{name} already built ({info['status']})")
        return 0 if info["status"] == "ok" else 1

    # Binaries we patch: main exe, media engine (Krisp check), clips (crash reporter).
    targets = ["Discord.exe", "discord_media_core.dll"]
    for root, _, files in os.walk(os.path.join(src, "modules")):
        targets += [os.path.relpath(os.path.join(root, f), src) for f in files if f.lower() == "discord_clips.exe"]
    images, all_edits, errors = {}, [], []
    for rel in targets:
        img = phxpatch.Image(os.path.join(src, rel))
        edits, errs = phxpatch.plan(img, ("app-access",) if a.app_access else ())
        images[rel] = (img, edits)
        all_edits += [{"file": rel, "patch": n, "rva": hex(r), "old": o.hex(), "new": w.hex(), "why": y} for n, r, o, w, y in edits]
        errors += [(f"{rel}:{n}", e) for n, e in errs]
    syms, sym_errors = phxpatch.symbols(images["Discord.exe"][0])
    errors += [(f"symbol:{n}", e) for n, e in sym_errors]
    runtime = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "runtime", "out", "vpcore.dll")
    if not a.no_runtime and not os.path.isfile(runtime):
        errors.append(("runtime", f"missing {runtime} (run runtime/build.cmd)"))
    info = {
        "version": name,
        "runtime": not a.no_runtime,
        "app_access": a.app_access,
        "symbols": {k: {"rva": hex(v["rva"]), "head": v["head"]} for k, v in syms.items()},
        "built": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "sources": {rel: hashlib.sha256(img.data).hexdigest() for rel, (img, _) in images.items()},
        "edits": all_edits,
        "errors": [{"patch": n, "error": e} for n, e in errors],
        "status": "failed" if errors else "ok",
    }
    if errors:
        for n, e in errors:
            print(f"[{n}] FAILED: {e}")
        os.makedirs(dst, exist_ok=True)
        json.dump(info, open(manifest, "w"), indent=2)
        return 1

    tmp = dst + ".partial"
    shutil.rmtree(tmp, ignore_errors=True)
    shutil.copytree(src, tmp)
    for rel, (img, edits) in images.items():
        for _, rva, old, new, _ in edits:
            img.write(rva, new)
        data = img.data
        if rel == "Discord.exe" and not a.no_runtime:
            data = phxpatch.add_entry_loader(data, "vpcore.dll")
        open(os.path.join(tmp, rel), "wb").write(data)
    if not a.no_runtime:
        shutil.copy2(runtime, os.path.join(tmp, "vpcore.dll"))
        json.dump({"version": name, "symbols": syms}, open(os.path.join(tmp, "vp-symbols.json"), "w"), indent=2)
    json.dump(info, open(os.path.join(tmp, "build.json"), "w"), indent=2)
    shutil.rmtree(dst, ignore_errors=True)
    os.replace(tmp, dst)
    for e in info["edits"]:
        print(f"{e['file']} [{e['patch']}] {e['rva']}: {e['why']}")
    print(f"built {dst}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
