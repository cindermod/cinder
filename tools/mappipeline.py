"""Make unsigned patch maps on a build machine (issue #173; docs/patch-maps.md).

    python tools/mappipeline.py build <stock phoenix-<build> folder> --channel stable --cinder-min 0.96.0 --out DIR
    python tools/mappipeline.py fetch --out DIR --work DIR [--channels stable,ptb,canary] [--platforms win,linux] --cinder-min 0.96.0
    python tools/mappipeline.py sign DIR/<name>.json | sign --all DIR [--key-store [PATH]]
    python tools/mappipeline.py key-setup [--key-store PATH]
    python tools/mappipeline.py index DIR
    python tools/mappipeline.py stale DIR [--json]
    python tools/mappipeline.py publish DIR [DIR ...] --out TREE [--min-status S] [--to user@host:/path]
    python tools/mappipeline.py attest MAP --installed BUILD_DIR --check launch=pass ... --by WHO --cinder VER -o ATT.json
    python tools/mappipeline.py promote MAP --attestation ATT.json [--out DIR]

build: runs the patcher's scan on a stock Discord into a temp folder, makes the map from it
(tools/patchmap.py build_map) and puts it through the static gate: the map is applied to the stock
files in memory, and every stock hash, every edit's old bytes, every patched hash and every symbol's
head must match, and nothing Cinder must have may be missing (tools/mapneeds.py). The map's status is
"verified-static" when all that is so, else "experimental", and checks.static says why.
It writes DIR/<channel>-<platform>-<arch>-<build>.json (unsigned), its .debug.jsonc, DIR/index.json and DIR/finders.txt (which finders made it: tools/mapbehind.py). It never
overwrites a signed map.

fetch: Discord's manifest feed (tools/discord_manifests.py) for the latest build of every channel,
platform and arch; for each one an adapter (tools/mapplatforms.py) can scan, the full .distro
unpacked into WORK/stock, then build unless DIR has its map. Targets that can't be scanned are
skipped with the reason, and one failure doesn't stop the run.

stale: the maps in DIR (such as the published tree) made by finders that never looked for a symbol this
checkout's finders know, and the symbols: what to rebuild. No Discord files are needed.

publish: the hostable tree (tools/mappublish.py): index.json and the maps signed with the key in
patcher/map_pubkey.py, never an unsigned one; --to copies it to the map server.

attest / promote: the live launch gate (tools/mapverify.py). The live check records a launch of a
build made from a verified-static map as an attestation; promote checks it against the map and
writes the map as "verified" (unsigned, before signing).

sign: done by hand. Asks for the key (32 bytes in base64) without echo; it stays in memory. Nothing is
written unless it is the one in patcher/map_pubkey.py. key-check asks the same way and only says whether
it is that one.

Pure Python on any OS. The win scan needs patcher/requirements-scan.txt, the linux scan cinder-scan,
fetch needs brotli. Windows x64 and Linux x64 builds can be scanned, and the arm64 builds of osx, ios,
android and win (symbols only): tools/mapplatforms.py has an adapter per platform (and per arch where
they differ), and the others say why they can't be scanned yet.
"""
import argparse
import contextlib
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import patchmap as pm  # noqa: E402  (also puts patcher/ on sys.path)
import discord_manifests as dm  # noqa: E402
import ed25519  # noqa: E402
from mapapply import made, map_name, not_looked_for  # noqa: E402
import mapbehind  # noqa: E402
import mapkey  # noqa: E402
import mapneeds  # noqa: E402
import mapplatforms  # noqa: E402
import mappublish  # noqa: E402
import mapshape  # noqa: E402
import mapverify  # noqa: E402
from mapplatforms import NotScannable, ScanToolMissing, unpack_distro  # noqa: E402,F401
import ownfolder  # noqa: E402

CHANNEL_DIRS = {"stable": "Discord", "ptb": "DiscordPTB", "canary": "DiscordCanary"}
INDEX = "index.json"
WORK_LOCK = "work.lock"          # in a work folder: whoever writes there holds it (ownfolder.Lock)


# --- timing

class Timer:
    """Wall-clock time of each phase of a fetch or build: printed to stderr as
    "time: <target> <phase> 12.3 s" as each phase ends, and kept in .rows as (target, phase, seconds,
    note) for the summary."""

    def __init__(self, out=None):
        self.rows, self.out = [], out

    @contextlib.contextmanager
    def phase(self, target, phase):
        """Time the block. It may set note["note"] (e.g. a download's size) for the line."""
        note, t = {}, time.monotonic()
        try:
            yield note
        finally:
            s = time.monotonic() - t
            self.rows.append((target, phase, s, note.get("note", "")))
            extra = f" ({note['note']})" if note.get("note") else ""
            print(f"time: {target} {phase} {s:.1f} s{extra}", file=self.out or sys.stderr, flush=True)


def peak_ram_mb():
    """Peak memory in MB, or None. Windows: this process's peak working set (needs psutil; the win
    scan runs in this process). Elsewhere: the larger of this process's ru_maxrss and that of its
    largest finished child (a cinder-scan run)."""
    try:
        import resource
        kb = max(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
                 resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss)
        return round(kb / (1 << 20 if sys.platform == "darwin" else 1 << 10))   # macOS reports bytes
    except ImportError:
        pass
    try:
        import psutil
        return round(psutil.Process().memory_info().peak_wset / (1 << 20))
    except (ImportError, AttributeError):
        return None


# --- the static gate

def static_gate(m, stock, plat=None):
    """(ok, why): the map applied to the stock files must give the patched hashes, and every stock
    hash, edit's old bytes and symbol head must match. plat: the mapplatforms adapter (default:
    the map's platform)."""
    plat = plat or mapplatforms.adapter(m["discord"]["platform"], m["discord"]["arch"], need_scan=False)
    problems, states = plat.verify(m, stock)
    problems += [f"{rel}: is the patched build, not stock" for rel, st in states.items() if st != "stock"]
    if problems:
        return False, "; ".join(problems)
    edits = {}
    for e in m.get("edits", []):
        edits.setdefault(e["file"], []).append(e)
    for rel, h in m["files"].items():
        if not edits.get(rel):          # not patched: verify has checked its stock hash already
            if h.get("patched_sha256") != h.get("stock_sha256"):
                problems.append(f"{rel}: the map has no edits for it, but other bytes than stock")
            continue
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
    ownfolder.write_whole(path, json.dumps(m, indent=1) + "\n")
    pm.write_debug(m, path, info, folder)
    return path


def index_of(out, new=None):
    """(entries, the text of index.json) for the maps in out: mappublish.index_entry of each (name,
    discord, status, checks, signed, sha256, files). Live launch attestations (<name>.live.json) and
    other JSON files in out are not maps and are left out. new: {name: text} of maps that are about
    to be written there."""
    maps, new = [], new or {}
    for fn in sorted({*os.listdir(out), *new}):
        if not fn.endswith(".json") or fn == INDEX or fn.endswith(mappublish.ATTESTATION):
            continue
        path = os.path.join(out, fn)
        try:
            if fn in new:
                m = json.loads(new[fn])
            else:
                with open(path, encoding="utf-8") as f:
                    m = json.load(f)
        except (OSError, ValueError, RecursionError):
            continue
        try:
            if not mappublish.is_map(fn, m) or not mapverify.ai_ok(m)[0]:     # other JSON lying there, or no approval
                continue
            maps.append(mappublish.index_entry(fn, m, path, hashlib.sha256(new[fn].encode()).hexdigest() if fn in new else None))
        except (AttributeError, TypeError):       # a map in a form no map has: never signed, not worth listing
            continue
    return maps, json.dumps({"format": 1, "maps": maps}, indent=1) + "\n"


def write_index(out):
    """Write out/index.json (index_of), whole or not at all. Returns its entries."""
    maps, text = index_of(out)
    path = os.path.join(out, INDEX)
    ownfolder.write_whole(path, text)
    return maps


def earlier_map(target, folders):
    """The newest map for exactly this Discord in folders, or None: what it removes, the next one does too."""
    found = [m for f in folders if os.path.isdir(f) for path, m in folder_maps(f)
             if os.path.basename(path) == map_name(target) and map_name(m["discord"]) == map_name(target)]
    return max(found, key=made, default=None)


def make_map(stock, channel, cinder_min, out, platform="win", arch="x64", work=None, scan=None, timer=None, before=(), restore=()):
    """Scan, build, gate and write one map. Returns (path, map). Raises NotScannable for a target
    no adapter can scan yet. scan: overrides the adapter's scan (tests). timer: a Timer that times
    the scan and the map + static gate (default: a new one, printing to stderr). before: folders with
    maps that this one may take the place of, besides out: their "removed" goes on, but for the names in
    restore (a finder that found a wrong address finds the right one now)."""
    timer = timer or Timer()
    target = f"{channel}-{platform}-{arch}-{os.path.basename(os.path.normpath(stock)).replace('phoenix-', '', 1)}"
    plat = mapplatforms.adapter(platform, arch, need_scan=scan is None)
    found = plat.channel_of(stock)
    if found not in (None, channel):
        raise ValueError(f"{stock}: this is Discord's {found} app, not {channel}: no map was made")
    scan = scan or plat.scan
    tmp = None
    if work is None:
        work = tmp = tempfile.mkdtemp(prefix="cinder-map-")
    os.makedirs(work, exist_ok=True)
    made_by = mapbehind.finders(platform)       # before the scan: the files may change while it runs
    try:
        with timer.phase(target, "scan"):
            folder = scan(stock, work)
        with timer.phase(target, "map + static gate") as note:
            with open(os.path.join(folder, "build.json"), encoding="utf-8") as f:
                info = json.load(f)
            build = os.path.basename(os.path.normpath(stock)).replace("phoenix-", "", 1)
            last = earlier_map({"channel": channel, "platform": platform, "arch": arch, "build": build}, (out, *before))
            if last and last.get("removed"):
                last = {**last, "removed": [n for n in last["removed"] if n not in restore]}
                print(f"{target}: still removed, as in the map before: {', '.join(last['removed']) or 'nothing'}", file=sys.stderr)
            m = pm.build_map(folder, platform, arch, channel, cinder_min, earlier=last)
            edited = {e["file"] for e in m["edits"]}
            for rel, h in m["files"].items():           # symbols-only platforms leave files unpatched
                if h["patched_sha256"] is None and rel not in edited:
                    h["patched_sha256"] = h["stock_sha256"]
            ok, why = static_gate(m, stock, plat)
            lacks = mapneeds.why_not(m)
            if ok and lacks:
                ok, why = False, mapneeds.PREFIX + lacks
            m["status"] = "verified-static" if ok else "experimental"
            m["checks"] = {"static": why} | ({"scanner": info["scanner"]} if info.get("scanner") else {})
            if info.get("app_build"):                   # iOS: the app's own build number
                m["discord"]["app_build"] = info["app_build"]
            pm.check_plain(m)
            path = write_map(m, out, info, folder)
            mapbehind.record(out, os.path.basename(path), m, made_by)
            note["note"] = f"{len(m.get('symbols', {}))} symbols, {len(m.get('fields', {}))} fields, {m['status']}"
    finally:
        if tmp:
            shutil.rmtree(tmp, ignore_errors=True)
    write_index(out)
    return path, m


# --- fetch

def package(work, b, download=dm.download):
    """The path of build b's package, whole and with the feed's sha256: one that is in a package folder
    of work already, else downloaded into a new one. A download that was cut off goes on from a copy
    of what is there. Packages stay until somebody cleans up (ownfolder.clean)."""
    name = f"{b['channel']}-{b['platform']}-{b['arch']}-{b['build']}.distro"
    sha256, cut = str(b.get("package_sha256", "")).lower(), None
    for folder, about in ownfolder.runs(work, "package"):
        if about.get("sha256") == sha256:
            path = os.path.join(folder, name)
            if os.path.isfile(path) and pm.sha256_file(path) == sha256:
                return path
            if os.path.isfile(path + ".part") and os.path.getsize(path + ".part"):
                cut = path + ".part"
    folder = ownfolder.new_run(work, "package", sha256=sha256, package=name)
    if cut:
        shutil.copyfile(cut, os.path.join(folder, name + ".part"))
    return download(b, folder)


def fetch(out, work, *args, **kw):
    """_fetch, alone in WORK: ownfolder.Locked when another run is at work there."""
    work = os.path.realpath(work)
    os.makedirs(work, exist_ok=True)
    with ownfolder.Lock(os.path.join(work, WORK_LOCK)):
        return _fetch(out, work, *args, **kw)


def _fetch(out, work, channels, cinder_min, poll=dm.poll, download=dm.download, scan=None,
           platforms=dm.PLATFORMS, arches=dm.ARCHES, timer=None):
    """The latest build of every channel, platform and arch the feed has: for each one an adapter
    can scan, download, unpack and make its map unless out has one. A target that can't be scanned
    is skipped with the reason, and one that fails doesn't stop the others. A target that could be
    scanned if this host had the tools for it (ScanToolMissing) and has no map yet has failed. Returns
    [(name, status or what happened)]. timer: a Timer for the phases (feed, download, unpack, scan,
    map + static gate, total).

    Nothing in WORK is deleted: a run writes into a new folder of its own there and leaves it, with
    what it unpacked emptied, and packages are kept and used again (ownfolder.clean frees the space)."""
    timer = timer or Timer()
    with timer.phase("feed", "poll") as note:
        builds, skipped = poll(channels, tuple(platforms), tuple(arches))
        note["note"] = f"{len(builds)} builds"
    done, run = [(f"{s['channel']}-{s['platform']}-{s['arch']}", f"skipped: {s}") for s in skipped], None
    for b in builds:
        expect = {k: b[k] for k in ("channel", "platform", "arch", "build")}
        name = map_name(expect)
        try:
            plat = mapplatforms.adapter(b["platform"], b["arch"], need_scan=scan is None)
        except ScanToolMissing as e:
            have = os.path.isfile(os.path.join(out, name))
            done.append((name, "has a map already" if have else f"failed: {e}"))
            continue
        except NotScannable as e:
            done.append((name, f"not scannable: {e}"))
            continue
        if os.path.isfile(os.path.join(out, name)):
            done.append((name, "has a map already"))
            continue
        target, t0, unpacked = name[:-len(".json")], time.monotonic(), ownfolder.Unpacked()
        try:
            with timer.phase(target, "download") as note:
                asked = []
                distro = package(work, b, lambda *a: asked.append(a) or download(*a))
                note["note"] = f"{os.path.getsize(distro) / 1e6:.1f} MB" + ("" if asked else ", cached")
            run = run or ownfolder.new_run(work, "run")
            stock = os.path.join(run, target, "stock", CHANNEL_DIRS[b["channel"]], f"phoenix-{b['build']}")
            with timer.phase(target, "unpack"):
                plat.unpack(distro, stock, unpacked)
            _, m = make_map(stock, b["channel"], cinder_min, out, b["platform"], b["arch"], os.path.join(run, target, "scan"), scan, timer)
            done.append((name, m["status"]))
        except ScanToolMissing as e:
            done.append((name, f"failed: {e}"))
        except NotScannable as e:
            done.append((name, f"not scannable: {e}"))
        except Exception as e:                          # one target never fails the whole run
            done.append((name, f"failed: {type(e).__name__}: {e}"))
        finally:
            unpacked.empty()
            timer.rows.append((target, "total", time.monotonic() - t0, ""))
            print(f"time: {target} total {time.monotonic() - t0:.1f} s", file=timer.out or sys.stderr, flush=True)
    return done


# --- sign (by hand)

SIGNABLE = ("verified-static", "verified", "supported")   # what sign --all and a stored key sign


def sign_file(path, encoded, pubkey=None, unchecked=False):
    """Sign the map at path with the key in base64; writes it only when that key is the expected one.
    The key is never printed or written."""
    seed = mapkey.parse_seed(encoded)
    try:
        return sign_with_seed(path, seed, pubkey, unchecked=unchecked)
    finally:
        del seed


def sign_with_seed(path, seed, pubkey=None, statuses=None, unchecked=False, ai="any"):
    """Sign the map at path with the 32-byte seed; writes it only when the seed gives the expected
    key and the new signature verifies. statuses: only maps with one of these statuses are signed
    (PermissionError otherwise). Any map must look like one Cinder's tools make (mapshape.why_not),
    unless unchecked is set: that is for one map a person has looked at (`sign MAP --unchecked`), and
    signs any status when statuses is None. Either way a verified or supported map is signed only with
    a passing live launch in checks.live (mapverify.live_ok), else PermissionError.
    ai: which maps that went through allmaps.py --ai are signed, if approved: "any" (a person signs this
    one map), "unfixed" (only where the AI added nothing itself) or "none" (nobody is there)."""
    if pubkey is None:
        from map_pubkey import PUBLIC_KEY as pubkey
    import base64
    if base64.b64encode(ed25519.public_key(seed)).decode() != pubkey:
        raise PermissionError("that key isn't the one in patcher/map_pubkey.py: nothing was written")
    with open(path, encoding="utf-8") as f:
        m = json.load(f)
    if not isinstance(m, dict):
        raise PermissionError(f"{path}: not a map: nothing was written")
    if statuses is not None and m.get("status") not in statuses:
        raise PermissionError(f"{path}: status {m.get('status')!r} is not signed automatically "
                              f"(only {', '.join(statuses)}): nothing was written")
    why = mapneeds.why_not(m)                   # no flag skips this: only an entry in map_exceptions.json does
    if why:
        raise PermissionError(f"{path}: {mapneeds.PREFIX}{why}: nothing was written")
    ok, why = mapverify.live_ok(m)              # by hand too: "verified" is a claim the signature vouches for
    if not ok:
        raise PermissionError(f"{path}: {why}: nothing was written (promote it from a passing live "
                              f"attestation first, or keep it verified-static)")
    ok, why = mapverify.ai_ok(m)
    said = m["checks"].get("ai") if isinstance(m.get("checks"), dict) else None
    if ok and said is not None and (ai == "none" or ai == "unfixed" and "fix" in said):
        ok, why = False, (f"an AI's own work is in it ({str(said['fix'])[:300]}). Look at that" if "fix" in said else
                          "an AI approved it, not a person. Look at it") + ", then sign it by itself, by hand: sign MAP"
    if not ok:
        raise PermissionError(f"{path}: {why}: nothing was written")
    m = {**m, "signature": None}
    why = None if unchecked else mapshape.why_not(os.path.basename(path), m, statuses or SIGNABLE, ai=True)
    if why:
        raise PermissionError(f"{path}: {why}: nothing was written")
    sig = ed25519.sign(seed, pm.signing_bytes(m))
    signed = {**m, "signature": pm.SIG_PREFIX + base64.b64encode(sig).decode()}
    if not pm.check_signature(signed, pubkey):
        raise RuntimeError("the new signature doesn't verify: nothing was written")
    ownfolder.write_whole(path, json.dumps(signed, indent=1) + "\n")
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


def folder_maps(folder):
    """(path, map) of each format 1 map in folder."""
    for fn in sorted(os.listdir(folder)):
        if not fn.endswith(".json") or fn == INDEX or fn.endswith(mappublish.ATTESTATION):
            continue
        path = os.path.join(folder, fn)
        try:
            with open(path, encoding="utf-8") as f:
                m = json.load(f)
        except (OSError, ValueError, RecursionError):
            continue
        if mappublish.is_map(fn, m):
            yield path, m


def unsigned_maps(folder):
    """[(path, status)] of the unsigned format 1 maps in folder."""
    return [(path, m.get("status")) for path, m in folder_maps(folder) if not m.get("signature")]


def stale_maps(folder):
    """[{"name", "made", "not_looked_for"}] of the maps in folder that are stale for this checkout's
    finders (mapapply.not_looked_for)."""
    return [{"name": os.path.basename(path), "made": made(m), "not_looked_for": lacks}
            for path, m in folder_maps(folder) if (lacks := not_looked_for(m))]


SKIPPED = "not signed: status "     # sign_all's result for a map whose status is never signed


def skipped(what):
    """Whether a sign_all result is an expected skip (an experimental map) rather than a failure
    (a bad key, a verified map without live evidence, an unwritable file)."""
    return what.startswith(SKIPPED)


def sign_all(folder, seed, pubkey=None, ai="unfixed"):
    """Sign every unsigned map in folder whose status is in SIGNABLE (never an experimental one) and that
    looks like a map Cinder's tools make (mapshape). ai: as for sign_with_seed; one with an AI's own work
    in it is never signed among others, so that a person sees it.
    Returns [(path, "signed" or why not)]."""
    if pubkey is None:
        from map_pubkey import PUBLIC_KEY as pubkey
    # one signed with the key from before would stay behind, and publish leaves it out
    done = [(path, "not signed: it has another key's signature. Look at it, then take the signature out")
            for path, m in folder_maps(folder) if m.get("signature") and not pm.check_signature(m, pubkey)]
    for path, status in unsigned_maps(folder):
        if status not in SIGNABLE:
            done.append((path, f"{SKIPPED}{status!r} (only {', '.join(SIGNABLE)} are)"))
            continue
        try:
            sign_with_seed(path, seed, pubkey, SIGNABLE, ai=ai)
            done.append((path, "signed"))
        except (PermissionError, RuntimeError, OSError, ValueError, TypeError, AttributeError) as e:
            done.append((path, f"not signed: {e}"))      # only this one: the others still get signed
    return done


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
    b.add_argument("--before", action="append", default=[], metavar="DIR", help="a folder with the map that this one replaces, "
                   "when that isn't in --out: what it removes stays removed")
    b.add_argument("--restore", action="append", default=[], metavar="NAME", help="a removed symbol or field that is right now")
    b.add_argument("--work", help="where the scan writes (default: a temp folder, removed after)")
    f = sub.add_parser("fetch", help="download the latest builds and make their maps")
    f.add_argument("--channels", default=",".join(CHANNEL_DIRS))
    f.add_argument("--cinder-min", required=True)
    f.add_argument("--out", required=True)
    f.add_argument("--work", required=True, help="downloads, stock folders and scans")
    f.add_argument("--platforms", default=",".join(dm.PLATFORMS), help="only these platforms (default: all)")
    s = sub.add_parser("sign", help="sign a map, or --all in a folder (asks for the key, "
                                    "or uses the stored key with --key-store)")
    s.add_argument("map", nargs="?", help="the map to sign (or use --all DIR)")
    s.add_argument("--all", metavar="DIR", help="sign every unsigned verified-static (or better) map in DIR")
    s.add_argument("--key-store", nargs="?", const="", metavar="PATH",
                   help="unattended: the key stored by key-setup (default place, or PATH); only "
                        "verified-static or better maps are signed")
    s.add_argument("--unchecked", action="store_true",
                   help="one map, by hand: sign it although it doesn't look like a map Cinder's tools make "
                        "(mapshape.py). Only after looking at every edit in it yourself")
    k = sub.add_parser("key-setup", help="store the signing key for the user who signs (asks for the key once; never for the job's user)")
    k.add_argument("--key-store", metavar="PATH", help="where (default: mapkey.default_path())")
    sub.add_parser("key-check", help="ask for the signing key and say whether it is the right one. Signs and stores nothing")
    i = sub.add_parser("index", help="rewrite DIR/index.json")
    i.add_argument("out")
    report = sub.add_parser("status", help="compare current Discord feeds with local maps (read only)")
    report.add_argument("--out", required=True, help="local maps directory")
    report.add_argument("--channels", default=",".join(CHANNEL_DIRS))
    report.add_argument("--json", action="store_true")
    st = sub.add_parser("stale", help="the maps in DIR that this checkout's finders know more symbols than (read only)")
    st.add_argument("dir")
    st.add_argument("--json", action="store_true")
    p = sub.add_parser("publish", help="the hostable tree: index.json and the signed maps only")
    p.add_argument("dirs", nargs="+", help="folders of maps (unsigned ones are skipped)")
    p.add_argument("--out", required=True, help="the tree to write (what the server serves as /maps)")
    p.add_argument("--min-status", default="verified-static", choices=tuple(mappublish.STATUS_RANK))
    p.add_argument("--to", help="also copy the tree there (an rsync/scp target, e.g. user@host:/srv/maps)")
    t = sub.add_parser("attest", help="record a live launch of a build made from a map")
    t.add_argument("map")
    t.add_argument("--installed", required=True, help="the build folder that was launched")
    t.add_argument("--check", action="append", default=[], metavar="NAME=RESULT",
                   help=f"one per check ({', '.join(mapverify.LIVE_CHECKS)}): pass, or fail: why")
    t.add_argument("--by", required=True, help="who or what ran the live check, and where")
    t.add_argument("--cinder", required=True, help="the Cinder version that ran")
    t.add_argument("-o", "--out", required=True, help="the attestation file to write")
    p = sub.add_parser("promote", help="mark a verified-static map verified, from a passing attestation")
    p.add_argument("map")
    p.add_argument("--attestation", required=True)
    p.add_argument("--out", help="where to write the promoted map (needed when the map is signed)")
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
    if a.cmd == "stale":
        rows = stale_maps(a.dir)
        if a.json:
            print(json.dumps(rows, indent=2))
        else:
            for r in rows:
                print(f"{r['name']}: never looked for {', '.join(r['not_looked_for'])}")
            print(f"{len(rows)} stale map(s) in {a.dir}")
        return 0
    if a.cmd == "publish":
        done, refused = mappublish.publish(a.dirs, a.out, min_status=a.min_status)
        for path, why in refused:
            print(mapshape.shown(f"not published: {path}: {why}"))
        print(f"published {len(done)} map(s) into {a.out}")
        if a.to:
            try:
                mappublish.upload(a.out, a.to)
            except mappublish.UploadError as e:
                print(f"not uploaded: {e}", file=sys.stderr)
                return 2
            print(f"uploaded {a.out} to {a.to}")
        return 0
    if a.cmd == "attest":
        with open(a.map, encoding="utf-8") as f:
            m = json.load(f)
        checks = dict(c.split("=", 1) for c in a.check if "=" in c)
        att = mapverify.attest(m, a.installed, checks, a.by, a.cinder)
        with open(a.out, "w", encoding="utf-8", newline="\n") as f:
            f.write(json.dumps(att, indent=1) + "\n")
        print(f"{a.out}: {att['result']}" + (f" ({'; '.join(att['problems'])})" if att["problems"] else ""))
        return 0 if att["result"] == "pass" else 1
    if a.cmd == "promote":
        try:
            path = mapverify.promote_file(a.map, a.attestation, a.out)
        except mapverify.GateError as e:
            print(f"not promoted: {e}", file=sys.stderr)
            return 1
        print(f"{path}: verified (unsigned: sign it next)")
        return 0
    if a.cmd == "build":
        try:
            path, m = make_map(a.stock, a.channel, a.cinder_min, a.out, a.platform, a.arch, a.work, before=a.before, restore=a.restore)
        except NotScannable as e:                    # a system without finders, or no cinder-scan here
            print(e, file=sys.stderr)
            return 1
        print(f"{path}: {m['status']} ({m['checks']['static']})")
        ram = peak_ram_mb()
        if ram:
            print(f"time: peak RAM {ram} MB", file=sys.stderr)
        return 0 if m["status"] == "verified-static" else 1
    if a.cmd == "fetch":
        t0, timer = time.monotonic(), Timer()
        try:
            results = fetch(a.out, a.work, tuple(c for c in a.channels.split(",") if c), a.cinder_min,
                            platforms=tuple(p for p in a.platforms.split(",") if p), timer=timer)
        except ownfolder.Locked as e:
            print(e, file=sys.stderr)
            return 3
        for name, what in results:
            print(f"{name}: {what}")
        ram = peak_ram_mb()
        print(f"time: fetch total {time.monotonic() - t0:.1f} s" + (f", peak RAM {ram} MB" if ram else ""),
              file=sys.stderr)
        return 0
    if a.cmd == "key-check":
        try:
            mapkey.ask()
        except mapkey.KeyStoreError as e:
            print(f"STOP: {e}")
            return 1
        print("ALL GOOD: that is the key for Cinder's maps. Nothing was signed or stored.")
        return 0
    if a.cmd == "key-setup":
        try:
            path = mapkey.store(mapkey.ask(), a.key_store or None)
        except mapkey.KeyStoreError as e:
            print(f"nothing was stored: {e}", file=sys.stderr)
            return 1
        print(f"stored the signing key for this user at {path} (sign with --key-store)")
        return 0
    if a.cmd == "sign":
        if bool(a.map) == bool(a.all):
            ap.error("sign: give a map or --all DIR")
        if a.unchecked and (a.all or a.key_store is not None):
            ap.error("sign: --unchecked is for one map, signed by hand")
        if a.key_store is not None:
            try:
                seed = mapkey.load(a.key_store or None)
            except mapkey.KeyStoreError as e:
                print(e, file=sys.stderr)
                return 2
        else:
            try:
                seed = mapkey.ask()
            except mapkey.KeyStoreError as e:
                print(f"STOP: nothing was signed: {e}", file=sys.stderr)
                return 1
        try:
            if a.all:
                results = sign_all(a.all, seed, ai="unfixed" if a.key_store is None else "none")
                for path, what in results:
                    print(mapshape.shown(f"{path}: {what}"))
                return 0 if all(w == "signed" or skipped(w) for _, w in results) else 1
            sign_with_seed(a.map, seed, statuses=SIGNABLE if a.key_store is not None else None,
                           unchecked=a.unchecked, ai="any" if a.key_store is None else "none")
        except PermissionError as e:
            print(mapshape.shown(e), file=sys.stderr)
            return 1
        finally:
            del seed
        print(f"signed {a.map}")
        return 0
    write_index(a.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
