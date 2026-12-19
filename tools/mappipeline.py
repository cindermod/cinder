"""Make unsigned patch maps on a build machine (issue #173; docs/patch-maps.md).

    python tools/mappipeline.py build <stock phoenix-<build> folder> --channel stable --cinder-min 0.36.0 --out DIR
    python tools/mappipeline.py fetch --out DIR --work DIR [--channels stable,ptb,canary] --cinder-min 0.36.0
    python tools/mappipeline.py sign DIR/<name>.json
    python tools/mappipeline.py index DIR

build: runs the patcher's scan on a stock Discord into a temp folder, makes the map from it
(tools/patchmap.py build_map) and puts it through the static gate: the map is applied to the stock
files in memory, and every stock hash, every edit's old bytes, every patched hash and every symbol's
head must match. The map's status is "verified-static" when they all do, else "experimental", and
checks.static says why. It writes DIR/<channel>-<platform>-<arch>-<build>.json (unsigned), its
.debug.jsonc and DIR/index.json. It never overwrites a signed map.

fetch: Discord's manifest feed (tools/discord_manifests.py) for the latest build per channel, the
full .distro (a brotli tar; the app is under files/) unpacked into WORK/stock, then build for each
build that has no map in DIR yet.

sign: Inimi's step. Asks for the password of the Bitwarden item "Cinder patch map signing key
(Ed25519 seed source)" without echo; the seed (its SHA-256) stays in memory. Nothing is written
unless the key is the one in patcher/map_pubkey.py.

Pure Python on any OS. The scan needs patcher/requirements-scan.txt, fetch needs brotli. Only
Windows x64 builds can be scanned so far.
"""
import argparse
import getpass
import hashlib
import json
import os
import shutil
import sys
import tarfile
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import patchmap as pm  # noqa: E402  (also puts patcher/ on sys.path)
import discord_manifests as dm  # noqa: E402
import ed25519  # noqa: E402
from mapapply import apply_file, map_name  # noqa: E402

CHANNEL_DIRS = {"stable": "Discord", "ptb": "DiscordPTB", "canary": "DiscordCanary"}
SCANNABLE = {("win", "x64")}
INDEX = "index.json"
KEY_ITEM = "Cinder patch map signing key (Ed25519 seed source)"


# --- scan

def run_scan(stock, work):
    """The patcher's scan of a stock phoenix-<build> folder into work/; returns the output folder."""
    import update                                       # patcher/update.py: needs the scan's packages
    name = os.path.basename(os.path.normpath(stock))
    if not name.startswith("phoenix-"):
        raise ValueError(f"{stock}: the stock folder must be Discord's phoenix-<build> folder")
    runtime = os.path.join(work, "vpcore-placeholder.dll")   # maps never carry the runtime
    with open(runtime, "wb") as f:
        f.write(b"placeholder: the map only records the entry loader that loads vpcore.dll\n")
    rc = update.build(source=os.path.dirname(os.path.normpath(stock)), out=work, version=name,
                      force=True, runtime=runtime, use_maps=False)
    folder = os.path.join(work, name)
    if rc != 0:
        raise RuntimeError(f"the scan of {name} failed (see {folder}*/build*.json)")
    return folder


# --- the static gate

def static_gate(m, stock):
    """(ok, why): the map applied to the stock files must give the patched hashes, and every stock
    hash, edit's old bytes and symbol head must match."""
    problems, states = pm.verify(m, stock)
    problems += [f"{rel}: is the patched build, not stock" for rel, st in states.items() if st != "stock"]
    if problems:
        return False, "; ".join(problems)
    edits = {}
    for e in m.get("edits", []):
        edits.setdefault(e["file"], []).append(e)
    for rel, h in m["files"].items():
        with open(os.path.join(stock, rel), "rb") as f:
            data = f.read()
        for e in edits.get(rel, []):
            if "kind" in e:
                continue
            off, old = pm._int(e["offset"]), bytes.fromhex(e["old"])
            if data[off:off + len(old)] != old:
                problems.append(f"{rel}: the old bytes of the {e['patch']} edit at {e['offset']} don't match")
        try:
            got = hashlib.sha256(apply_file(data, edits.get(rel, []))).hexdigest()
        except ValueError as e:
            problems.append(f"{rel}: {e}")
            continue
        if got != h.get("patched_sha256"):
            problems.append(f"{rel}: applying the map gives {got}, not the patched build's {h.get('patched_sha256')}")
    if problems:
        return False, "; ".join(problems)
    n_bytes = sum(1 for e in m.get("edits", []) if "kind" not in e)
    return True, (f"static gate passed: {len(m['files'])} stock hashes, {n_bytes} byte edits' old bytes, "
                  f"{len(m['files'])} patched hashes and {len(m.get('symbols', {}))} symbol heads match")


# --- output

def _signed(path):
    try:
        with open(path, encoding="utf-8") as f:
            return bool(json.load(f).get("signature"))
    except (OSError, ValueError, AttributeError):
        return False


def write_map(m, out, info=None, folder=None):
    """out/<name>.json and its .debug.jsonc; refuses to overwrite a signed map. Returns the path."""
    os.makedirs(out, exist_ok=True)
    path = os.path.join(out, map_name(m["discord"]))
    if _signed(path):
        raise FileExistsError(f"{path} is signed already: not overwritten")
    with open(path + ".part", "w", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps(m, indent=1) + "\n")
    os.replace(path + ".part", path)
    pm.write_debug(m, path, info, folder)
    return path


def write_index(out):
    """out/index.json: one entry per map in out (name, discord, status, checks, signed, sha256)."""
    maps = []
    for fn in sorted(os.listdir(out)):
        if not fn.endswith(".json") or fn == INDEX:
            continue
        path = os.path.join(out, fn)
        try:
            with open(path, encoding="utf-8") as f:
                m = json.load(f)
        except (OSError, ValueError):
            continue
        if not isinstance(m, dict) or m.get("format") != pm.FORMAT:
            continue
        maps.append({"name": fn, "discord": m.get("discord"), "status": m.get("status"),
                     "cinder_min": m.get("cinder_min"), "checks": m.get("checks"),
                     "signed": bool(m.get("signature")), "sha256": pm.sha256_file(path)})
    with open(os.path.join(out, INDEX), "w", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps({"format": 1, "maps": maps}, indent=1) + "\n")
    return maps


def make_map(stock, channel, cinder_min, out, platform="win", arch="x64", work=None, scan=run_scan):
    """Scan, build, gate and write one map. Returns (path, map)."""
    if (platform, arch) not in SCANNABLE:
        raise ValueError(f"only {sorted(SCANNABLE)} builds can be scanned so far, not {platform}-{arch}")
    tmp = None
    if work is None:
        work = tmp = tempfile.mkdtemp(prefix="cinder-map-")
    try:
        folder = scan(stock, work)
        with open(os.path.join(folder, "build.json"), encoding="utf-8") as f:
            info = json.load(f)
        m = pm.build_map(folder, platform, arch, channel, cinder_min)
        ok, why = static_gate(m, stock)
        m["status"] = "verified-static" if ok else "experimental"
        m["checks"] = {"static": why}
        pm.check_plain(m)
        path = write_map(m, out, info, folder)
    finally:
        if tmp:
            shutil.rmtree(tmp, ignore_errors=True)
    write_index(out)
    return path, m


# --- fetch

def unpack_distro(distro, dest):
    """Discord's .distro (brotli tar, app under files/) into dest. Returns dest."""
    import brotli
    tar_path = distro + ".tar"
    d = brotli.Decompressor()
    with open(distro, "rb") as src, open(tar_path, "wb") as dst:
        while chunk := src.read(1 << 20):
            dst.write(d.process(chunk))
    tmp = dest + ".partial"
    shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(tmp)
    with tarfile.open(tar_path) as t:
        members = []
        for mem in t.getmembers():
            name = mem.name.replace("\\", "/")
            while name.startswith("./"):
                name = name[2:]
            if not name.startswith("files/") or name == "files/":
                continue
            if ".." in name.split("/"):                 # never write outside the unpack folder
                continue
            mem.name = name[len("files/"):]
            members.append(mem)
        try:
            t.extractall(tmp, members=members, filter="data")
        except TypeError:                               # Python without extraction filters
            t.extractall(tmp, members=[x for x in members if x.isfile() or x.isdir()])
    os.remove(tar_path)
    shutil.rmtree(dest, ignore_errors=True)
    os.replace(tmp, dest)
    return dest


def fetch(out, work, channels, cinder_min, poll=dm.poll, download=dm.download, scan=run_scan):
    """The latest Windows x64 build of each channel: download, unpack, make its map unless out has
    one. Returns [(name, status or what happened)]."""
    builds, skipped = poll(channels, ("win",), ("x64",))
    done = [(f"{s['channel']}-{s['platform']}-{s['arch']}", f"skipped: {s}") for s in skipped]
    for b in builds:
        expect = {k: b[k] for k in ("channel", "platform", "arch", "build")}
        name = map_name(expect)
        if os.path.isfile(os.path.join(out, name)):
            done.append((name, "has a map already"))
            continue
        distro = download(b, os.path.join(work, "downloads"))
        stock = os.path.join(work, "stock", CHANNEL_DIRS[b["channel"]], f"phoenix-{b['build']}")
        unpack_distro(distro, stock)
        os.remove(distro)
        scratch = tempfile.mkdtemp(prefix="scan-", dir=work)
        try:
            _, m = make_map(stock, b["channel"], cinder_min, out, b["platform"], b["arch"], scratch, scan)
        finally:
            shutil.rmtree(scratch, ignore_errors=True)
        done.append((name, m["status"]))
    return done


# --- sign (Inimi's step)

def sign_file(path, password, pubkey=None):
    """Sign the map at path with the key from `password` (the Bitwarden item's password); writes it
    only when that key is the expected one. The password and the seed are never printed or written."""
    if pubkey is None:
        from map_pubkey import PUBLIC_KEY as pubkey
    seed = hashlib.sha256(password.encode("utf-8")).digest()
    import base64
    if base64.b64encode(ed25519.public_key(seed)).decode() != pubkey:
        raise PermissionError("that password doesn't give the key in patcher/map_pubkey.py: nothing was written")
    with open(path, encoding="utf-8") as f:
        m = json.load(f)
    m = {**m, "signature": None}
    sig = ed25519.sign(seed, pm.signing_bytes(m))
    del seed
    signed = {**m, "signature": pm.SIG_PREFIX + base64.b64encode(sig).decode()}
    if not pm.check_signature(signed, pubkey):
        raise RuntimeError("the new signature doesn't verify: nothing was written")
    with open(path + ".part", "w", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps(signed, indent=1) + "\n")
    os.replace(path + ".part", path)
    write_index(os.path.dirname(os.path.abspath(path)))
    return signed


# --- CLI

def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build", help="a map from a stock phoenix-<build> folder")
    b.add_argument("stock")
    b.add_argument("--channel", required=True, choices=tuple(CHANNEL_DIRS))
    b.add_argument("--platform", default="win")
    b.add_argument("--arch", default="x64")
    b.add_argument("--cinder-min", required=True)
    b.add_argument("--out", required=True)
    b.add_argument("--work", help="where the scan writes (default: a temp folder, removed after)")
    f = sub.add_parser("fetch", help="download the latest builds and make their maps")
    f.add_argument("--channels", default=",".join(CHANNEL_DIRS))
    f.add_argument("--cinder-min", required=True)
    f.add_argument("--out", required=True)
    f.add_argument("--work", required=True, help="downloads, stock folders and scans")
    s = sub.add_parser("sign", help="sign a map (asks for the key item's password)")
    s.add_argument("map")
    i = sub.add_parser("index", help="rewrite DIR/index.json")
    i.add_argument("out")
    a = ap.parse_args(argv)
    if a.cmd == "build":
        path, m = make_map(a.stock, a.channel, a.cinder_min, a.out, a.platform, a.arch, a.work)
        print(f"{path}: {m['status']} ({m['checks']['static']})")
        return 0 if m["status"] == "verified-static" else 1
    if a.cmd == "fetch":
        results = fetch(a.out, a.work, tuple(c for c in a.channels.split(",") if c), a.cinder_min)
        for name, what in results:
            print(f"{name}: {what}")
        return 0
    if a.cmd == "sign":
        password = getpass.getpass(f"Password of the Bitwarden item '{KEY_ITEM}': ")
        try:
            sign_file(a.map, password)
        except PermissionError as e:
            print(e, file=sys.stderr)
            return 1
        finally:
            del password
        print(f"signed {a.map}")
        return 0
    write_index(a.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
