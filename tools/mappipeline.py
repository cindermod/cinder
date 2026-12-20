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

fetch: Discord's manifest feed (tools/discord_manifests.py) for the latest build of every channel,
platform and arch; for each one an adapter (tools/mapplatforms.py) can scan, the full .distro
unpacked into WORK/stock, then build unless DIR has its map. Targets that can't be scanned are
skipped with the reason, and one failure doesn't stop the run.

sign: Inimi's step. Asks for the password of the Bitwarden item "Cinder patch map signing key
(Ed25519 seed source)" without echo; the seed (its SHA-256) stays in memory. Nothing is written
unless the key is the one in patcher/map_pubkey.py.

Pure Python on any OS. The win scan needs patcher/requirements-scan.txt, the linux scan cinder-scan
or the same packages, fetch needs brotli. Windows x64 and Linux x64 builds can be scanned:
tools/mapplatforms.py has one adapter per platform, and the others say why they can't be scanned yet.
"""
import argparse
import getpass
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import patchmap as pm  # noqa: E402  (also puts patcher/ on sys.path)
import discord_manifests as dm  # noqa: E402
import ed25519  # noqa: E402
from mapapply import map_name  # noqa: E402
import mapplatforms  # noqa: E402
from mapplatforms import NotScannable, unpack_distro  # noqa: E402,F401

CHANNEL_DIRS = {"stable": "Discord", "ptb": "DiscordPTB", "canary": "DiscordCanary"}
INDEX = "index.json"
KEY_ITEM = "Cinder patch map signing key (Ed25519 seed source)"


# --- scan

def run_scan(stock, work):
    """Windows' scan (mapplatforms.Win.scan), kept for callers of the old name."""
    return mapplatforms.PLATFORMS["win"].scan(stock, work)


# --- the static gate

def static_gate(m, stock, plat=None):
    """(ok, why): the map applied to the stock files must give the patched hashes, and every stock
    hash, edit's old bytes and symbol head must match. plat: the mapplatforms adapter (default:
    the map's platform)."""
    plat = plat or mapplatforms.PLATFORMS[m["discord"]["platform"]]
    problems, states = plat.verify(m, stock)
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
            if not plat.old_bytes_ok(data, e):
                problems.append(f"{rel}: the old bytes of the {e['patch']} edit at {e['offset']} don't match")
        try:
            got = hashlib.sha256(plat.apply_file(data, edits.get(rel, []))).hexdigest()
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


def make_map(stock, channel, cinder_min, out, platform="win", arch="x64", work=None, scan=None):
    """Scan, build, gate and write one map. Returns (path, map). Raises NotScannable for a target
    no adapter can scan yet. scan: overrides the adapter's scan (tests)."""
    plat = mapplatforms.adapter(platform, arch, need_scan=scan is None)
    scan = scan or plat.scan
    tmp = None
    if work is None:
        work = tmp = tempfile.mkdtemp(prefix="cinder-map-")
    os.makedirs(work, exist_ok=True)
    try:
        folder = scan(stock, work)
        with open(os.path.join(folder, "build.json"), encoding="utf-8") as f:
            info = json.load(f)
        m = pm.build_map(folder, platform, arch, channel, cinder_min)
        edited = {e["file"] for e in m["edits"]}
        for rel, h in m["files"].items():               # symbols-only platforms leave files unpatched
            if h["patched_sha256"] is None and rel not in edited:
                h["patched_sha256"] = h["stock_sha256"]
        ok, why = static_gate(m, stock, plat)
        m["status"] = "verified-static" if ok else "experimental"
        m["checks"] = {"static": why} | ({"scanner": info["scanner"]} if info.get("scanner") else {})
        if info.get("app_build"):                       # iOS: the app's own build number
            m["discord"]["app_build"] = info["app_build"]
        pm.check_plain(m)
        path = write_map(m, out, info, folder)
    finally:
        if tmp:
            shutil.rmtree(tmp, ignore_errors=True)
    write_index(out)
    return path, m


# --- fetch

def fetch(out, work, channels, cinder_min, poll=dm.poll, download=dm.download, scan=None,
          platforms=dm.PLATFORMS, arches=dm.ARCHES):
    """The latest build of every channel, platform and arch the feed has: for each one an adapter
    can scan, download, unpack and make its map unless out has one. A target that can't be scanned
    is skipped with the reason, and one that fails doesn't stop the others. Returns
    [(name, status or what happened)]."""
    builds, skipped = poll(channels, tuple(platforms), tuple(arches))
    done = [(f"{s['channel']}-{s['platform']}-{s['arch']}", f"skipped: {s}") for s in skipped]
    for b in builds:
        expect = {k: b[k] for k in ("channel", "platform", "arch", "build")}
        name = map_name(expect)
        try:
            plat = mapplatforms.adapter(b["platform"], b["arch"], need_scan=scan is None)
        except NotScannable as e:
            done.append((name, f"not scannable: {e}"))
            continue
        if os.path.isfile(os.path.join(out, name)):
            done.append((name, "has a map already"))
            continue
        scratch = None
        try:
            distro = download(b, os.path.join(work, "downloads"))
            stock = os.path.join(work, "stock", f"{b['platform']}-{b['arch']}", CHANNEL_DIRS[b["channel"]],
                                 f"phoenix-{b['build']}")
            plat.unpack(distro, stock)
            os.remove(distro)
            scratch = tempfile.mkdtemp(prefix="scan-", dir=work)
            _, m = make_map(stock, b["channel"], cinder_min, out, b["platform"], b["arch"], scratch, scan)
            done.append((name, m["status"]))
        except NotScannable as e:
            done.append((name, f"not scannable: {e}"))
        except Exception as e:                          # one target never fails the whole run
            done.append((name, f"failed: {type(e).__name__}: {e}"))
        finally:
            if scratch:
                shutil.rmtree(scratch, ignore_errors=True)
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


def local_status(out, target):
    """Report one exact local map, without trusting a possibly stale index."""
    from map_pubkey import PUBLIC_KEY
    try:
        with open(os.path.join(out, map_name(target)), encoding="utf-8") as f:
            m = json.load(f)
    except FileNotFoundError:
        return "missing"
    except OSError:
        return "unreadable"
    except (ValueError, RecursionError):
        return "invalid-map"
    if (not isinstance(m, dict) or m.get("format") != pm.FORMAT or
            m.get("discord") != target or not isinstance(m.get("status"), str)):
        return "invalid-map"
    if m.get("signature") is None:
        return "unsigned"
    return "signed" if pm.check_signature(m, PUBLIC_KEY) else "invalid-signature"


def status(out, channels):
    """One row per feed target. A failed request must not hide the other targets."""
    for channel in channels:
        for platform in dm.PLATFORMS:
            for arch in dm.ARCHES:
                row = dict(channel=channel, platform=platform, arch=arch)
                try:
                    builds, skipped = dm.poll((channel,), (platform,), (arch,))
                except OSError as e:
                    yield dict(row, error=str(e))
                    continue
                if skipped:
                    skip = skipped[0]
                    yield dict(row, error=skip.get("error") or f"HTTP {skip.get('http')}")
                    continue
                build = builds[0]["build"]
                if not re.fullmatch(r"[0-9]+(?:[.][0-9]+)*", build):
                    yield dict(row, error="invalid build number")
                    continue
                row["build"] = build
                yield dict(row, map=local_status(out, row))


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
    report = sub.add_parser("status", help="compare current Discord feeds with local maps (read only)")
    report.add_argument("--out", required=True, help="local maps directory")
    report.add_argument("--channels", default=",".join(CHANNEL_DIRS))
    report.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    if a.cmd == "status":
        channels = tuple(dict.fromkeys(c.strip() for c in a.channels.split(",")))
        if not all(c in CHANNEL_DIRS for c in channels):
            ap.error("--channels expects stable,ptb,canary or a subset")
        rows = list(status(a.out, channels))
        if a.json:
            print(json.dumps(rows, indent=2))
        else:
            print("CHANNEL  PLATFORM ARCH   BUILD            LOCAL MAP / FEED ERROR")
            for r in rows:
                print(f"{r['channel']:8} {r['platform']:8} {r['arch']:6} {r.get('build', '-'):16} "
                      f"{r.get('map') or r.get('error')}")
        return 0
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
