"""Patch maps for every Discord build there is right now, in one command (docs/all-maps.md).

    python tools/allmaps.py [run] [--root DIR] [--channels stable,ptb,canary] [--platforms win,linux,osx]
                                  [--arches x64,arm64] [--force] [--ai]
    python tools/allmaps.py check [--root DIR] ...        only look: what is new, what would be made
    python tools/allmaps.py doctor [--install]            what this machine still needs
    python tools/allmaps.py clean [--root DIR] [--older-than 7d] [--yes]        free the disk space of old runs

run asks Discord which builds it offers, and for every one without an up-to-date map: downloads it
(an interrupted download goes on where it stopped), unpacks it, looks for what Cinder needs, runs the
static check, and compares the map with the one before. It ends with a table and writes
ROOT/report.json and ROOT/report.md. One failure never stops the others, and a target it can't do
says why. It is mappipeline.py's fetch and make_map with a plan and a report around them.

A map is made again when the build changed or the finders did (mapplatforms: Platform.finders). If
the new map says the same, the one that is there stays, with its signature.

ROOT is a folder of the tool's own, with a marker in it. It doesn't start in a folder with anything
else in it. A run deletes nothing: each has a new folder in ROOT/work and leaves it, with what it
unpacked emptied. clean lists those folders with their sizes and deletes them after a yes
(tools/ownfolder.py).

With --ai the run waits until an AI has connected (MCP, on this machine only), and no map counts
before the AI approved it. It can fix what the finders missed (docs/ai-maps.md).

Maps are left UNSIGNED in ROOT/maps: the maintainer signs them (`mappipeline.py sign --all ROOT/maps`).
Nothing here signs, publishes, or touches the Discord or Cinder installed on this machine.

Exit codes: 0 every target that can be done has a map; 1 one or more don't (the report says which
and why); 3 another run is going on in ROOT; 4 the run itself stopped with an error; 5 with --ai: the
AI left or never came, and what is open waits in ROOT/waiting for the next run with --ai.
"""
import argparse
import concurrent.futures
import contextlib
import hashlib
import itertools
import json
import os
import queue
import re
import sys
import threading
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import hostinfo  # noqa: E402
import phase_memory  # noqa: E402
import mapai  # noqa: E402
import mapbehind  # noqa: E402
import mapfix  # noqa: E402
import mapneeds  # noqa: E402
import mapimpact  # noqa: E402
import maplook  # noqa: E402
import mappipeline as mp  # noqa: E402
import mapplatforms  # noqa: E402
import mapsetup  # noqa: E402
import mappublish  # noqa: E402
import mapshape  # noqa: E402
import mapverify  # noqa: E402
import discord_manifests as dm  # noqa: E402
import buildinfo  # noqa: E402
import map_notes  # noqa: E402
import mapapply  # noqa: E402
from ownfolder import Lock, Locked, NotOurs, OwnFolder, Unpacked, a_person_is_here, new_run, put, runs, size_of, write_own  # noqa: E402
from ownfolder import age, clean, hide, read_json as _read_json  # noqa: E402

CINDER_MIN = "0.96.0"            # the oldest Cinder these maps work with; raise it when one needs a newer
SCAN_TIMEOUT = 2 * 3600          # a scan that hangs is stopped (the slowest one takes about 20 minutes)
ON_REQUEST = ("development",)    # Discord's feed has it, Cinder doesn't support it: a row, never a download

PLATFORM_NAMES = {"win": "Windows", "linux": "Linux", "osx": "Mac", "ios": "iOS", "android": "Android"}
# the targets Discord ships, in the order of how many people wait for them
ORDER = [("win", "x64"), ("linux", "x64"), ("osx", "arm64"), ("win", "arm64"), ("osx", "x64")]

# Maps can be made before there is a Cinder that uses them. That is its own state, not a failure.
# Delete a line when that runtime works.
NO_RUNTIME = {
    ("win", "arm64"): "Cinder doesn't run on Windows arm64 yet",
    ("osx", "x64"): "Cinder doesn't run on Intel Macs yet",
}

# What can happen to a target: (in the table, whether that is fine).
RESULTS = {
    "made": ("new map", True),
    "current": ("has its map", True),
    "same": ("checked again, same map", True),
    "todo": ("needs a map", False),
    "experimental": ("not good enough", False),
    "waiting": ("waits for an AI's approval", False),
    "rejected": ("an AI rejected it", False),
    "failed": ("failed", False),
    "setup": ("this machine lacks something", False),
    "feed": ("Discord's feed gave an error", False),
    "not yet": ("not possible yet", True),
    "not offered": ("Discord doesn't offer it", True),
    "unsupported": ("Cinder doesn't support this channel", True),
}
HAS_MAP = ("made", "current", "same")
STICKY = ("experimental", "failed", "rejected")     # the same finders on the same build give the same again


def label(t):
    return f"{PLATFORM_NAMES.get(t['platform'], t['platform'])} {t['arch']}"


def key(t):
    return (t["platform"], t["arch"])


def _rank(t):
    return ORDER.index(key(t)) if key(t) in ORDER else len(ORDER)


def _version(build):
    return [int(x) if x.isdigit() else 0 for x in str(build).split(".")]


def _read_text(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return None


def _read_map(folder, name):
    m = _read_json(os.path.join(folder, name))
    return m if mappublish.is_map(name, m) else None


class Root(OwnFolder):
    """The one folder the tool keeps everything in:

        maps/          the maps, unsigned until the maintainer signs them there
        experimental/  maps that failed the static check or lack a must-have (mapneeds.py)
        waiting/       with --ai: what no AI has answered yet; the next run with --ai goes on there
        rejected/      with --ai: maps an AI said no to
        finder-patches/  with --ai: changes to the finders, for a review and a pull request
        excerpts/      a little code around each symbol of a map, to compare the next build with
        replaced/      the maps that newer ones took the place of
        work/          Discord's packages and a folder for each run; stays until `clean`
        logs/          each target's last scan output
        state.json     what each build was scanned with, and what it cost
        report.json, report.md"""

    def __init__(self, path):
        parts = ("maps", "experimental", "waiting", "rejected", "finder-patches", "excerpts", "replaced", "work", "logs")
        super().__init__(path, parts)
        for name in parts:
            setattr(self, name.replace("-", "_"), os.path.join(self.path, name))
        self.state_path = os.path.join(self.path, "state.json")
        self.lock = os.path.join(self.work, mp.WORK_LOCK)

    def state(self):
        s = _read_json(self.state_path)
        return s if isinstance(s.get("targets"), dict) else {"targets": {}}

    def save_state(self, state, run):
        write_own(self.state_path, json.dumps(hide(state, self.path), indent=1, sort_keys=True) + "\n", run, self.replaced)

    def move_aside(self, path):
        """path (if it is there) into replaced/, as it is."""
        if os.path.lexists(path):
            os.rename(path, os.path.join(self.replaced, f"{time.strftime('%Y%m%d-%H%M%S')}-{os.urandom(3).hex()}-{os.path.basename(path)}"))

    def write_indexes(self, run):
        """index.json of maps/ and experimental/ as the files there are, whatever a run before left."""
        for folder in (self.maps, self.experimental):
            write_own(os.path.join(folder, mp.INDEX), mp.index_of(folder)[1], run, self.replaced)


# --- what Discord offers

def lookup(channels, platforms, arches, poll=dm.poll):
    """One target per channel, platform and arch: "channel", "platform", "arch", and either "build"
    with the feed's record in "feed", or "result" and "why" when there is nothing to do. Each is
    asked alone, so one that fails doesn't hide the others."""
    out = []
    for channel in channels:
        wanted = [{"channel": channel, "platform": p, "arch": a} for p in platforms for a in arches]
        for t in sorted(wanted, key=_rank):
            out.append(t)
            try:
                builds, skipped = poll((channel,), (t["platform"],), (t["arch"],))
            except OSError as e:
                t.update(result="feed", why=f"{type(e).__name__}: {e}")
                continue
            if skipped:
                why = skipped[0].get("error") or f"the feed answers HTTP {skipped[0].get('http')}"
                t.update(result="feed" if key(t) in ORDER else "not offered", why=why)
                continue
            t.update(build=builds[0]["build"], feed=builds[0])
    return out


def on_request(poll=dm.poll):
    """A row for each channel the feed has and Cinder doesn't support."""
    out = []
    for channel in ON_REQUEST:
        try:
            builds, _ = poll((channel,), ("win",), ("x64",))
        except OSError:
            continue
        out += [{"channel": channel, "platform": "win", "arch": "x64", "build": str(b["build"]), "result": "unsupported",
                 "why": "Discord's feed has this channel, Cinder doesn't. Not downloaded."} for b in builds]
    return out


def hosted(get=mapapply._get):
    """The signed maps everybody can get now, from the public index: {name: index entry}. {} when it
    can't be read or $CINDER_MAP_URL turns it off: it is only a hint."""
    kind, base = mapapply.map_source()
    if kind != "base":
        return {}
    try:
        index = json.loads(get(f"{base}/index.json", mapapply.MAX_INDEX_BYTES, time.monotonic() + 10))
        return {e["name"]: e for e in index["maps"] if e.get("signed") and e["name"] == mp.map_name(e["discord"])}
    except Exception:                                 # noqa: BLE001
        return {}


# --- what has to be done

def _signed(m):
    """Whether this Cinder's map key signed the map. One that another key signed is of no use to anybody who has
    this Cinder, so it is made again."""
    return mapapply.check_signature(m, mapapply.default_pubkey())


PATCHED_MAC = ("an AI's finder patch made it, so Macs take this map only once that patch is in the repository "
               "and in the Cinder they have. Until then they scan")


def _other_mac_finders(m):
    """Whether m is a Mac map that this checkout's Cinder passes over: other finders than its own made it, or it
    doesn't say which (buildinfo.map_finders)."""
    return m["discord"].get("platform") == "osx" and buildinfo.map_finders(m) != buildinfo.mac_finders_hash(mapplatforms.PATCHER)


def _behind_linux(m):
    """Whether m is a Linux map that this checkout's Cinder passes over: its finders never looked for some symbols."""
    return m["discord"].get("platform") == "linux" and bool(mapapply.not_looked_for(m))


def _patched_mac(m):
    """Whether that is because of an AI's finder patch. Making the map again would give the same, on every run."""
    said = m["checks"].get("ai") if isinstance(m.get("checks"), dict) else None
    return _other_mac_finders(m) and buildinfo.map_finders(m) is not None and isinstance(said, dict) \
        and "finder patch" in str(said.get("fix"))


def plan(targets, root, state, served=(), force=False, ai=False):
    """Fill in each target's "result" ("todo": a map must be made), "why", "name", "finders" and
    "new" (nobody has a map for this build: neither ROOT/maps nor the public index). ai: what waits for
    an AI, and what failed without one having looked, is to be done too."""
    for t in targets:
        t["runtime"] = NO_RUNTIME.get(key(t), "")
        if "result" in t:
            continue
        t["name"] = name = mp.map_name(t)
        have = _read_map(root.maps, name)
        t["new"] = have is None and name not in served
        if have:
            t["signed"] = _signed(have)
            t["notes"] = mapneeds.excepted(have)
        lacks = mapneeds.why_not(have) if have else None
        if lacks and t["signed"]:                 # it stays as it is, but nobody should forget
            t["notes"].append(f"This signed map isn't good enough: {lacks}.")
        foreign = bool(have and have.get("signature") and not t["signed"])
        patched = bool(have and _patched_mac(have))
        passed_over = bool(have and _other_mac_finders(have) and not patched)
        try:
            mapplatforms.adapter(*key(t), need_scan=False)
        except mapplatforms.NotScannable as e:
            t.update(result="not yet", why=str(e))
            continue
        try:
            t["finders"] = mapplatforms.adapter(*key(t)).finders()
            t["scanner"] = mapsetup.scanner(t)
        except mapplatforms.NotScannable as e:
            useless = not have or passed_over or _behind_linux(have)
            t.update(result="setup" if useless else "current", why=str(e) if useless else PATCHED_MAC if patched else "")
            continue
        before, package = state["targets"].get(name, {}), t["feed"]["package_sha256"]
        unchanged = before.get("finders") == t["finders"] and before.get("package") == package and not force
        waits = _read_json(os.path.join(root.waiting, _review_name(name)))
        saved = _read_map(root.waiting, name) if waits else None
        if saved and _other_mac_finders(saved) and not _patched_mac(saved):
            waits, passed_over = {}, True
        if not force and waits.get("finders") == t["finders"] and waits.get("package") == package:
            t.update(result="todo" if ai else "waiting", why="waits for an AI's approval", waits=waits if ai else None)
        elif have and unchanged and not foreign and not passed_over and (t["signed"] or not lacks):
            t.update(result="current", why=PATCHED_MAC if patched else "")
        elif unchanged and before.get("result") in STICKY and (before.get("ai") or not ai) \
                and (before["result"] != "experimental" or before.get("needs") == mapneeds.version()):
            t.update(result=before["result"], why=f"{before.get('why')} (nothing changed since: not tried again)")
        else:
            t.update(result="todo", why="other Mac finders made it" if passed_over and not force else
                     "new build" if not have else "asked for" if force else
                     "another key than this Cinder's signed it" if foreign and unchanged else
                     "it lacks something Cinder must have" if lacks else
                     "Discord replaced this build" if before.get("package") not in (None, package) else
                     "it failed, and no AI has looked at it" if before.get("finders") == t["finders"] else
                     "the finders changed")
    return targets


def _review_name(name):
    return name[:-len(".json")] + ".review.json"


def headline(targets):
    """The one line that matters: which channels moved to a build nobody had a map for."""
    out = []
    for channel in dict.fromkeys(t["channel"] for t in targets):
        new = [t for t in targets if t["channel"] == channel and t.get("new") and t["result"] != "not yet"]
        for build in dict.fromkeys(t["build"] for t in new):
            done = ", ".join(label(t) for t in new if t["build"] == build and t["result"] == "made")
            none = ", ".join(label(t) for t in new if t["build"] == build and t["result"] != "made")
            moved = not any(t["channel"] == channel and t.get("build") == build and t.get("new") is False for t in targets)
            line = f"{channel} {'moved to ' if moved else ''}{build}"
            if not done:
                out.append(f"{line} {'and nobody has a map for it' if moved else 'still has no map'}: {none}.")
            else:
                out.append(f"{line}{', which had no map' if moved else ''}. Made now: {done}."
                           + (f" Still none: {none}." if none else ""))
    if any(t["result"] == "feed" for t in targets):
        out.append("Discord's feed didn't answer for every target, so a new build may be missing here.")
    return " ".join(out) or "No new builds."


# --- one target

def _errors_in(scratch, what="errors"):
    """The finders' reasons in the build*.json a scan leaves behind: [(name, error)]. what: "errors" (it
    failed because of them) or "warnings" (the map does without)."""
    out = []
    for folder, _, files in os.walk(scratch):
        for fn in files:
            if fn.startswith("build") and fn.endswith(".json"):
                out += [(str(e.get("patch", "?")), str(e.get("error", ""))[:300])
                        for e in _read_json(os.path.join(folder, fn)).get(what) or ()]
    return list(dict.fromkeys(out))


def worker(spec_path):
    """The part of a target that needs the memory, in a process of its own: scan, map, static check.
    Reads the spec make() wrote and writes answer.json next to it."""
    spec = _read_json(spec_path)
    timer, answer, job = mp.Timer(), {}, os.path.dirname(spec_path)
    scan = None
    if spec.get("edits") or spec.get("given"):        # finders that aren't this repository's: in a copy
        def scan(stock, work):
            return mapfix.in_copy(os.path.join(job, "tree"), "_scan", {
                "platform": spec["platform"], "arch": spec["arch"], "stock": stock, "work": work,
                "given": spec.get("given") or {}, "scan_cache": spec.get("scan_cache")},
                spec.get("edits") or [], spec["cargo"])["folder"]
    try:
        if spec.get("try"):
            answer = {"tried": mapfix.in_copy(os.path.join(job, "tree"), "_try", {
                "platform": spec["platform"], "arch": spec["arch"], "stock": spec["stock"], "work": spec["scratch"],
                "names": spec["try"]}, spec.get("edits") or [], spec["cargo"])}
        else:
            path, m = mp.make_map(spec["stock"], spec["channel"], spec["cinder_min"], spec["out"], spec["platform"],
                                  spec["arch"], spec["scratch"], scan, timer, before=spec.get("before") or ())
            answer = {"map": path, "excerpts": _excerpts(m, spec)}
    except MemoryError:
        answer = {"error": "not enough memory", "again": True}
    except mapfix.Refused as e:
        answer = {"error": str(e), "refused": True}
    except Exception as e:                            # noqa: BLE001  (whatever it is, the report says it)
        traceback.print_exc()
        reasons = _errors_in(spec["scratch"])
        answer = {"error": f"{type(e).__name__}: {e}", "reasons": reasons,
                  "again": not reasons and isinstance(e, OSError)}      # a full disk isn't the build's fault
    answer["missing"] = dict(_errors_in(spec["scratch"], "warnings"))
    answer["scan_cache"] = _read_json(os.path.join(spec["scratch"], "symbols-cache.json")) or None
    if timer.private_mb:
        answer["sampled_private_mb"] = timer.private_mb
    answer["phases"] = {phase: round(s, 1) for _, phase, s, _ in timer.rows}
    with open(os.path.join(job, "answer.json"), "x", encoding="utf-8") as f:
        json.dump(answer, f)
    return 0


def _excerpts(m, spec):
    """{symbol: {"rva", "code"}}: the first instructions of each symbol of the map, to compare the next
    build with. {} when this machine can't disassemble."""
    exe, out = mapplatforms.adapter(spec["platform"], spec["arch"]).exe(spec["stock"]), {}
    try:
        with maplook.Binary(os.path.join(spec["stock"], *exe.split("/"))) as b:
            names = {int(s["rva"], 0): n for n, s in m["symbols"].items()}
            for n, s in m["symbols"].items():
                if b.executable(int(s["rva"], 0)):
                    out[n] = {"rva": s["rva"], "code": b.code(int(s["rva"], 0), 50, names)}
    except (ImportError, ValueError):
        pass
    return out


def _package(t, root, download):
    root.check()
    return mp.package(root.work, t["feed"], download)


def unpack(t, root, run, download, unpacked, samples=None):
    """The target's stock folder, unpacked into a new place in run. Returns (path, phases)."""
    t0 = time.monotonic()
    samples = {} if samples is None else samples
    with phase_memory.sample(samples, "download"):
        distro = _package(t, root, download)
    phases, t1 = {"download": round(time.monotonic() - t0, 1)}, time.monotonic()
    stock = os.path.join(_job(run, t["name"][:-len(".json")]), "stock", mp.CHANNEL_DIRS[t["channel"]], f"phoenix-{t['build']}")
    with phase_memory.sample(samples, "unpack"):
        mapplatforms.adapter(*key(t), need_scan=False).unpack(distro, stock, unpacked)
    return stock, phases | {"unpack": round(time.monotonic() - t1, 1)}


def _job(run, name):
    """A new folder in run: <name>, or <name>-2 and so on."""
    n = 1
    while True:
        path = os.path.join(run, name if n == 1 else f"{name}-{n}")
        try:
            os.mkdir(path)
            return path
        except FileExistsError:
            n += 1


def scan(t, root, run, args, stock, run_worker, **fix):
    """Run the worker on an unpacked build. fix: "edits" (to the finders), "given" (addresses), "try" (only
    these finders), "scan_cache". Returns its answer: "found" (the map, not put away yet), "debug" (its
    commented copy), "excerpts", "missing" ({symbol: why}), or "error", "reasons" and "again" (whether
    trying again without a change can help); or "tried"; with "phases" and "peak_mb"."""
    name = t["name"][:-len(".json")]
    job = _job(run, name + "-scan")
    spec = {k: t[k] for k in ("channel", "platform", "arch", "name")} | fix | {
        "cinder_min": args.cinder_min, "stock": stock, "scratch": os.path.join(job, "scan"), "out": os.path.join(job, "out"),
        "before": [root.maps, root.waiting],              # the map this one may replace
        "cargo": os.path.join(root.work, "cargo-target")}
    spec_path, log_path = os.path.join(job, "spec.json"), os.path.join(job, "log.txt")
    with open(spec_path, "x", encoding="utf-8") as f:
        json.dump(spec, f)
    with open(log_path, "xb") as log:
        code, peak = run_worker([sys.executable, os.path.abspath(__file__), "_worker", spec_path], log, args.timeout)
    write_own(os.path.join(root.logs, name + ".log"), hide(_read_text(log_path) or "", root.path), run)
    answer = _read_json(os.path.join(job, "answer.json")) or {
        "again": True, "error": f"stopped: it took longer than {args.timeout // 60} minutes" if code is None else
        f"the scan ended with exit code {code} and no answer (often: too little memory)"}
    if answer.get("map"):
        answer["found"] = _read_json(answer["map"])
        answer["debug"] = _read_text(answer["map"][:-len(".json")] + ".debug.jsonc")
        if not fix.get("edits") and not fix.get("given"):      # an AI's work in it: not this checkout's finders alone
            answer["made_by"] = mapbehind.records(os.path.dirname(answer["map"])).get(t["name"], (None,))[0]
    return answer | {"peak_mb": peak}


def make(t, root, run, args, download=dm.download, run_worker=hostinfo.run, unpacked=None, edits=()):
    """Download, unpack and scan the target. Returns scan()'s answer with "seconds". unpacked: the caller
    keeps the unpacked build (answer["stock"]) and empties it; without it, it is emptied here."""
    t0, mine, phases, stock = time.monotonic(), Unpacked() if unpacked is None else unpacked, {}, None
    samples = {}
    try:
        stock, phases = unpack(t, root, run, download, mine, samples)
        answer = scan(t, root, run, args, stock, run_worker, **({"edits": list(edits)} if edits else {}))
    except Exception as e:                            # noqa: BLE001  (one target never stops the run)
        answer = {"error": f"{type(e).__name__}: {e}", "again": True}
    finally:
        if unpacked is None:
            mine.empty()
    if samples:
        answer["sampled_private_mb"] = samples | answer.get("sampled_private_mb", {})
    return {"peak_mb": None} | answer | {"stock": stock, "phases": phases | (answer.get("phases") or {}),
                                         "seconds": round(time.monotonic() - t0, 1)}


def previous(t, root, served=None, get=mapapply._get):
    """(map, its name) to compare the target's new map with: the last good one. That is the one it replaces,
    else the newest older build's of the same system, its own channel first, here or signed in the public
    index, that has every must-have (mapneeds). Without a good one: the nearest of its own channel.
    (None, "") when there is none."""
    old = _read_map(root.maps, t["name"])
    nearest = (old, t["name"]) if old else (None, "")
    if old and not mapneeds.missing(old):
        return nearest
    served, found = served or {}, {}
    for name, e in served.items():
        found[name] = (e["discord"], None)
    for fn in os.listdir(root.maps) if root.exists else ():
        m = _read_map(root.maps, fn) if fn.endswith(".json") else None
        if m:
            found[fn] = (m["discord"], m)
    older = [(d.get("channel") == t["channel"], _version(d.get("build")), name, m) for name, (d, m) in found.items()
             if all(d.get(k) == t[k] for k in ("platform", "arch")) and name != t["name"]]
    asked = 0
    for own, build, name, m in sorted(older, key=lambda o: o[:2], reverse=True):
        if build > _version(t["build"]) or own and build == _version(t["build"]):
            continue
        if m is None:
            asked += 1
            if asked > 6:                                 # enough to know: each is a download
                continue
            try:
                url = f"{mapapply.map_source()[1]}/{name}"
                m = json.loads(get(url, mapapply.MAX_MAP_BYTES, time.monotonic() + 20))
                if m["discord"] != served[name]["discord"] or not mapapply.check_signature(m, mapapply.default_pubkey()):
                    continue
            except Exception:                         # noqa: BLE001  (it is only to compare with)
                continue
        if not mapneeds.missing(m) and (own or mapneeds.known(m)):
            return m, name
        if own and not nearest[0]:
            nearest = m, name
    return nearest


def judge(t, answer, old=None, old_name="", plugin_index=None):
    """What came of one target, filled into t: "result", "why", "notes" (plain sentences), and for a
    map "symbols", "fields", "missing" and "change" (against the old map, with the plugins it
    touches). This is the one result that whoever looks at a target gets."""
    t.pop("sampled_private_mb", None)
    if answer.get("sampled_private_mb"):
        t["sampled_private_mb"] = answer["sampled_private_mb"]
    t.update({k: answer.get(k) for k in ("seconds", "peak_mb", "phases")}, notes=[], again=bool(answer.get("again")))
    m = answer.get("found")
    for k in ("change", "symbols", "fields", "missing", "lacks"):       # from a try before this one
        t.pop(k, None)
    if not m:
        t.update(result="failed", why=answer.get("error") or "no map")
        same = {}
        for name, error in answer.get("reasons") or ():
            same.setdefault(error, []).append(name.removeprefix("symbol:"))
        if same:
            t["why"] = "the finders didn't find everything Cinder needs, so there is no map and Cinder doesn't work on this build"
            t["notes"] += [f"{', '.join(names)}: {error}" for error, names in same.items()]
        return t
    good = m["status"] == "verified-static"
    t.update(result="made" if good else "experimental", why="" if good else m["checks"]["static"],
             symbols=len(m["symbols"]), fields=len(m["fields"]), missing=mapimpact.missing(m), signed=False)
    t["lacks"] = {feature: x._asdict() for feature, x in mapneeds.missing(m).items()}
    t["notes"] += mapneeds.excepted(m) + map_notes.extras_off(m)
    if old:
        change = mapimpact.compare(m, old)
        touches = mapimpact.plugins(change["lost"] + change["fields_lost"], t["platform"], plugin_index)
        t["change"] = change | {"map": old_name, "touches": touches}
        t["notes"] += mapimpact.lines(change, touches)
        both = {n for x in mapneeds.missing(old).values() for n in x.names} & {n for x in t["lacks"].values() for n in x["names"]}
        if both:
            t["notes"].append(f"There is no older map with every must-have to compare with. Missing in {old_name} too: {', '.join(sorted(both))}.")
    else:
        t["notes"].append(f"No older map to compare with. Not found: {', '.join(t['missing']) or 'nothing'}.")
    return t


def put_away(t, answer, root, run):
    """_put_away(), and then what waited for an AI's answer about this target isn't open any more. It stays when
    nothing took its place: no map came of this, or it could not be written."""
    _put_away(t, answer, root, run)
    if t["result"] in ("made", "same") and _patched_mac(answer["found"]):
        t["notes"].append(PATCHED_MAC[0].upper() + PATCHED_MAC[1:] + ".")
    if t["result"] != "waiting" and (answer.get("found") or t.get("ai")):
        try:
            for fn in (_review_name(t["name"]), t["name"], t["name"][:-len(".json")] + ".debug.jsonc"):       # the record first
                root.move_aside(os.path.join(root.waiting, fn))
        except OSError as e:
            t["notes"].append(f"What waited for an AI before is still in waiting/, so the next run asks about it again: {e}")


def _put_away(t, answer, root, run):
    """The target's map into its place: a good one into maps/ (what it takes the place of moves to
    replaced/; one that says the same leaves the old one as it is, signature included), one that
    failed the static check or lacks a must-have into experimental/. The map and its readable copy get there together or
    not at all; the index is made from what is there."""
    m, name = answer.get("found"), t["name"]
    if not m:
        return
    folder = {"made": root.maps, "waiting": root.waiting, "rejected": root.rejected}.get(t["result"], root.experimental)
    if t["result"] == "made":
        old = _read_map(root.maps, name)
        if old and mapimpact.same(m, old) and (not old.get("signature") or _signed(old)) and (not t.get("ai") or mapverify.ai_ok(old)[0] and "ai" in old["checks"]):
            t.update(result="same", signed=_signed(old))
            _note_finders(root, name, old, answer.get("made_by"), run)        # they say the same as that map
            return
        if old and old.get("signature"):
            t["notes"].append("The map it replaces was signed (it is in replaced/). The new one needs a signature.")
    root.check()
    text = json.dumps(m, indent=1) + "\n"
    files = {os.path.join(folder, name[:-len(".json")] + ".debug.jsonc"): answer["debug"]} if answer.get("debug") else {}
    put(files | {os.path.join(folder, name): text}, root.replaced, run)
    if t["result"] == "made" and answer.get("excerpts"):
        write_own(os.path.join(root.excerpts, name), json.dumps({"build": t["build"], "symbols": answer["excerpts"]}) + "\n", run)
    if t["result"] == "made":
        _note_finders(root, name, m, answer.get("made_by"), run)
    try:
        root.write_indexes(run)
    except (OSError, NotOurs) as e:
        t["notes"].append(f"The map is in its place, but index.json isn't up to date: {e}. The next run writes it.")


def _note_finders(root, name, m, made_by, run):
    """Note in maps/finders.txt which finders made the map, for the check before a release (tools/mapbehind.py)."""
    if made_by or name in mapbehind.records(root.maps):
        write_own(os.path.join(root.maps, mapbehind.FINDERS), mapbehind.noted(root.maps, name, m, made_by), run)


# --- with --ai

class TakenBack(Exception):
    """The AI answered something else before the person had said yes or no."""


class AiLook:
    """What the script does around one target for the AI: scans, checks and the word that goes into the
    map (mapai.Reviewer talks to the AI). answer: the one of the target that is open."""

    def __init__(self, root, run, args, reviewer, state, download, run_worker, ask, log, plugin_index):
        self.root, self.run, self.args, self.reviewer, self.state = root, run, args, reviewer, state
        self.download, self.run_worker, self.ask, self.log, self.plugin_index = download, run_worker, ask, log, plugin_index
        self.allowed, self.answer, self.gone = set(), None, None

    def patches(self, t):
        """The finder patches handed in for these finders so far, the oldest first: [{"id", "edits", ...}].
        One for finders that changed since isn't used any more."""
        out = [_read_json(os.path.join(self.root.finder_patches, fn)) for fn in sorted(os.listdir(self.root.finder_patches))
               if fn.endswith(".json")]
        out = sorted((p for p in out if p.get("finders") == t["finders"]), key=lambda p: p["when"])
        try:
            mapfix.check_edits([e for p in out for e in p["edits"]]) if out else None
        except mapfix.Refused:
            return []
        return out

    def target(self, t, old, old_name):
        """Everything from the scan to the AI's last word. Returns the answer to put away."""
        unpacked, waits, self.warnings = Unpacked(), t.pop("waits", None), []
        try:
            used = self.patches(t)
            self.edits, self.fix = [e for p in used for e in p["edits"]], ", ".join(f"finder patch {p['id']} for {', '.join(p['fixes'])}" for p in used)
            if self.edits and not self._allowed(self.edits):
                self.edits, self.fix = [], ""
            saved = self._saved(t, waits) if waits else None
            if waits and not saved:
                self.log("      what was saved for it isn't whole or doesn't belong together: it is scanned again")
            if saved:                                 # scanned before, and no AI answered
                self.reviewer.working(f"unpacking {label(t)}, {t['channel']} {t['build']}")
                self.edits, self.fix = waits["edits"], waits["fix"]
                try:
                    self.answer = saved | {"stock": unpack(t, self.root, self.run, self.download, unpacked)[0]}
                except Exception as e:                # noqa: BLE001  (one target never stops the run; it goes on waiting)
                    self.answer = {"error": f"{type(e).__name__}: {e}", "again": True, "seconds": 0, "phases": {}}
            else:
                self.reviewer.working(f"scanning {label(t)}, {t['channel']} {t['build']}")
                self.answer = make(t, self.root, self.run, self.args, self.download, self.run_worker, unpacked, self.edits)
            judge(t, self.answer, old, old_name, self.plugin_index)
            if self.answer.get("again"):              # no network, no memory: nothing an AI can do
                self.reviewer.tell("skipped", target=self._title(t), why=t["why"])
                return self.answer
            return self._talk(t, old, old_name)
        except mapai.Gone:
            try:
                self._save_waiting(t)
            except (OSError, NotOurs) as e:           # what was saved before is still there
                self.answer = {}
                t.update(result="failed", why=f"no AI answered, and it could not be saved for the next run: {type(e).__name__}: {e}", again=True)
            raise
        finally:
            unpacked.empty()

    def _saved(self, t, waits):
        """The answer that _save_waiting saved, with its map, or None when it can't be used: the two files are
        written one after the other, so after an interruption one can be older than the other."""
        try:
            answer, edits, fix, sha = waits["answer"], waits["edits"], waits["fix"], waits["map"]
            if not (isinstance(answer, dict) and isinstance(edits, list) and isinstance(fix, str)):
                return None
            if edits:                                 # from a file: only what would be taken from an AI, too
                mapfix.check_edits(edits)
        except (KeyError, mapfix.Refused):
            return None
        m = _read_map(self.root.waiting, t["name"]) if sha is not None else None
        if sha is not None and (m is None or _whole_sha256(m) != sha):
            return None
        answer.pop("sampled_private_mb", None)
        return {"seconds": 0, "phases": {}, "peak_mb": None} | answer | {"found": m}

    @staticmethod
    def _title(t):
        return f"{label(t)}, {t['channel']} {t['build']}"

    def _show(self, t, old_name):
        a, m = self.answer, self.answer.get("found")
        plat = mapplatforms.adapter(*key(t), need_scan=False)
        language = "rust" if t["platform"] == "linux" else "python"
        reasons = {n.removeprefix("symbol:"): why for n, why in [*(a.get("missing") or {}).items(), *(a.get("reasons") or ())]}
        change = t.get("change") or {}
        self.reviewer.show({
            "map": m, "stock": a["stock"], "exe": os.path.join(a["stock"], *plat.exe(a["stock"]).split("/")), "platform": t["platform"],
            "arch": t["arch"], "base": self.edits, "finders_in": language, "reasons": reasons,
            "excerpts": _read_json(os.path.join(self.root.excerpts, old_name)) if old_name else {},
            "result": {"target": self._title(t), "what_came_of_it": RESULTS[t["result"]][0], "why": t["why"], "notes": t["notes"],
                       "can_be_approved": t["result"] == "made", "checksum": mapverify.content_sha256(m) if m else None,
                       "found": {"symbols": t.get("symbols"), "fields": t.get("fields")}, "compared_with": change.get("map"),
                       "lost": change.get("lost", []) + change.get("fields_lost", []), "gained": change.get("gained", []),
                       "field_values": (m or {}).get("fields") or {}, "not_found": reasons, "finders_are_in": language, "fixed_so_far": self.fix or None}})

    def _talk(self, t, old, old_name):
        self._show(t, old_name)
        while True:
            want = self.reviewer.answer()
            do = want["do"]
            if do == "approve" and not self._may_approve(t, want):
                self.reviewer.working("")
                self.reviewer.tell("refused", why="that approval isn't for the map that is open now, or this one can't be approved: look at it again")
                continue
            if do in ("approve", "reject"):
                word = "approved" if do == "approve" else "rejected"
                if self.answer.get("found"):
                    self.answer["found"] = m = mapai.mark(self.answer["found"], word, want["by"], want["reason"], self.fix)
                    t["ai"] = {k: v for k, v in m["checks"]["ai"].items() if k != "content"}
                else:
                    t["ai"] = mapai.word(word, want["by"], want["reason"])
                if do == "reject" and self.answer.get("found"):
                    t.update(result="rejected", why="")
                self.reviewer.close(word)
                return self.answer
            self.log(f"      the AI: {want['do']} {', '.join(want['names'])}" + (f" ({want['reason']})" if want.get("reason") else ""))
            try:
                getattr(self, f"_{do}")(t, want, old, old_name)
            except TakenBack:
                self.log("      taken back: the AI went on without an answer")
            except mapfix.Refused as e:
                self.log(f"      not taken: {mapai.plain(e)}")
                self.reviewer.working("")
                self.reviewer.tell("refused", why=str(e)[:4000], the_map="is as it was: go on with it")

    def _may_approve(self, t, want):
        """The script's own look at an approval, whatever the server let through: only for exactly the map
        that is open, and only when the static check passed."""
        m = self.answer.get("found")
        return bool(m) and t["result"] == "made" and m.get("status") == "verified-static" and want.get("checksum") == mapverify.content_sha256(m)

    def _allowed(self, edits):
        """Whether these edits may run here: a person's yes for each patch, unless --ai-patches says otherwise."""
        number = mapfix.patch_id(edits)
        if number in self.allowed:
            return True
        self.log(f"\nFinder patch {number}:\n" + "\n".join("  " + re.sub(r"[^\x20-\x7e\t]", "?", line) for line in mapfix.diff(edits).splitlines()) + "\n")
        self.reviewer.working("waiting for a person to read your patch and allow it")
        if self.args.ai_patches == "never" or self.args.ai_patches == "ask" and not self._person(
                f"Finder patch {number} is code from the AI, and it runs on this machine. Run it?"):
            return False
        self.reviewer.working("running your patch; the first one can take a while to build")
        self.allowed.add(number)
        return True

    def _person(self, question):
        got = self.reviewer.ask_person(self.ask, question) if self.ask else False
        if got is None:
            raise TakenBack
        return got

    def _scan(self, t, stock, **fix):
        if fix.get("edits") and not self._allowed(fix["edits"]):      # also those from an earlier run
            raise mapfix.Refused("the person at this machine didn't let this patch run")
        got = scan(t, self.root, self.run, self.args, stock, self.run_worker, **fix)
        if got.get("refused") or got.get("again"):
            raise mapfix.Refused(got["error"])
        return got

    def _try(self, t, want, old, old_name):
        got = self._scan(t, self.answer["stock"], edits=self.edits + want["edits"], **{"try": want["names"]})
        if "tried" not in got:
            raise mapfix.Refused(got.get("error") or "no answer")
        self.reviewer.working("")
        self.reviewer.tell("tried", **{k: ({n: hex(v) for n, v in x.items()} if k == "found" else x) for k, x in got["tried"].items() if k in ("found", "errors")})

    def _patch(self, t, want, old, old_name):
        edits = self.edits + want["edits"]
        got = self._scan(t, self.answer["stock"], edits=edits)
        self._check(t, got, want["names"], old, want["wrong"])
        tested, moved = self._earlier(t, edits, want["wrong"])
        for name, symbols in moved.items():
            self.state["targets"][name]["finders"] = f"wrong for {', '.join(symbols)}"       # so it is made again
            self.warnings.append(f"{name} has a wrong address for {', '.join(symbols)}, says the AI "
                                 f"({'; '.join(want['wrong'][n] for n in symbols)}). Don't use it: the next run makes it again.")
        if moved:
            self.root.save_state(self.state, self.run)
        number = mapfix.patch_id(want["edits"])
        record = {"id": number, "edits": want["edits"], "fixes": want["names"], "reason": want["reason"], "by": want["by"],
                  "when": time.time_ns(), "finders": t["finders"], "tested_on": [self._title(t), *tested]}
        put({os.path.join(self.root.finder_patches, number + ".json"): json.dumps(record, indent=1) + "\n",
             os.path.join(self.root.finder_patches, number + ".patch"): mapfix.diff(want["edits"], self.edits)}, self.root.replaced, self.run)
        self._take(t, got, edits, f"finder patch {number} for {', '.join(want['names'])}, not reviewed yet, tested on "
                   + (f"this build and {len(tested)} before" if tested else "this build only"), old, old_name)

    def _address(self, t, want, old, old_name):
        got = self._scan(t, self.answer["stock"], edits=self.edits, given=want["given"], scan_cache=self.answer.get("scan_cache"))
        self._check(t, got, want["names"], old, {})
        self._take(t, got, self.edits, f"addresses by hand for {', '.join(want['names'])}, for this one map only ({want['reason']})", old, old_name)

    def _check(self, t, got, names, old, wrong):
        problems = mapfix.accept(got.get("found"), self.answer.get("found"), names, wrong)
        if got.get("error"):
            problems = [got["error"], *(f"{n}: {why}" for n, why in got.get("reasons") or ())]
        elif not self.answer.get("found") and old and not mapfix.same_patches(got["found"], old):
            problems.append("it changes other things in Discord's files than the map before does")
        if problems:
            raise mapfix.Refused("not taken: " + "; ".join(problems[:20]))

    def _earlier(self, t, edits, wrong):
        """Run a patch on the newest builds before this one that have a map and whose package is still
        here, at most two, one after the other. Refused when anything there is lost or moved, except
        what the AI says was wrong there and a person agrees. Returns ([title], {map name: [moved]})."""
        done, moved = [], {}
        for name, was in sorted(self.state["targets"].items(), key=lambda kv: kv[1].get("when", 0), reverse=True):
            m = _read_map(self.root.maps, name)
            if not m or name == t["name"] or was.get("finders") != t["finders"] or key(m["discord"]) != key(t) or len(done) == 2 \
                    or mapverify.ai_ok(m)[0] and "by hand" in str((m["checks"].get("ai") or {}).get("fix")):
                continue
            other = m["discord"] | {"name": name, "feed": m["discord"] | {"package_sha256": was["package"]}}
            unpacked = Unpacked()
            try:
                stock, _ = unpack(other, self.root, self.run, _not_here, unpacked)
                self.reviewer.working(f"testing your patch on {self._title(other)}")
                got = self._scan(other, stock, edits=edits)
                problems = [got["error"]] if got.get("error") else mapfix.accept(got.get("found"), m, wrong=wrong)
                if problems:
                    raise mapfix.Refused(f"on {self._title(other)}, where everything was found before: " + "; ".join(problems[:20])
                                         + ". If the place there was wrong before, hand the patch in again and say so in was_wrong")
                there = [n for n in wrong if got["found"]["symbols"].get(n) != m["symbols"].get(n)]
                if there:
                    self._agreed(other, m, got["found"], there, wrong)
                    moved[name] = there
                done.append(self._title(other))
            except FileNotFoundError:
                continue
            finally:
                unpacked.empty()
        return done, moved

    def _agreed(self, other, was, now, names, wrong):
        """Refused unless a person agrees that these addresses in an earlier map were wrong."""
        self.log(f"\nThe AI says that the map of {self._title(other)} is wrong in:")
        for n in names:
            self.log(f"  {n}: {(was['symbols'].get(n) or {}).get('rva', 'not there')} before, {now['symbols'][n]['rva']} with its patch. {wrong[n]}")
        self.reviewer.working("waiting for a person to agree that an earlier map was wrong")
        if not self._person("Do you agree?"):          # also with --ai-patches run: that is about running code
            raise mapfix.Refused(f"the person at this machine didn't agree that {', '.join(names)} was wrong on {self._title(other)}")

    def _take(self, t, got, edits, fix, old, old_name):
        spent = t["seconds"]
        self.answer = got | {"stock": self.answer["stock"], "seconds": spent, "phases": self.answer.get("phases"),
                             "peak_mb": max(got.get("peak_mb") or 0, self.answer.get("peak_mb") or 0) or None}
        self.edits, self.fix = edits, "; ".join(x for x in (self.fix, fix) if x)
        judge(t, self.answer, old, old_name, self.plugin_index)
        t["notes"] += self.warnings
        self._show(t, old_name)

    def _save_waiting(self, t):
        """What nobody answered, so the next run with --ai goes on without a scan."""
        if not self.answer or self.answer.get("again") or not t.get("result") or t["result"] in ("todo",):
            t.update(result="waiting", why="the AI left while it was being made", notes=t.get("notes") or [], seconds=0, peak_mb=None, again=True)
            return
        if self.answer.get("found"):
            self.answer["found"] = mapai.mark(self.answer["found"], "waiting", "nobody", "no AI has answered yet", self.fix)
        keep = {k: v for k, v in self.answer.items() if k not in ("found", "stock", "map", "sampled_private_mb")}
        write_own(os.path.join(self.root.waiting, _review_name(t["name"])), json.dumps({
            "finders": t["finders"], "package": t["feed"]["package_sha256"], "edits": self.edits, "fix": self.fix, "answer": keep,
            "map": _whole_sha256(self.answer["found"]) if self.answer.get("found") else None}) + "\n", self.run)      # see _saved
        t.update(result="waiting", why="")


def _whole_sha256(m):
    """A map's checksum with everything in it, however the file is laid out."""
    return hashlib.sha256(json.dumps(m, sort_keys=True).encode()).hexdigest()


def _not_here(b, folder):
    raise FileNotFoundError("the package of that build isn't here any more")


# --- the report

def table(targets):
    rows = [("System", "Channel", "Build", "Map", "Cinder runs there", "Time", "Peak memory")]
    for t in targets:
        text = RESULTS[t["result"]][0]
        change = t.get("change") or {}
        lost = len(change.get("lost", ())) + len(change.get("fields_lost", ()))
        if t["result"] in HAS_MAP:
            text += (f", {lost} things lost" if lost else "") + (", fixed by an AI" if (t.get("ai") or {}).get("fix") else "") \
                + (", signed" if t.get("signed") else ", not signed")
        secs, mb = t.get("seconds"), t.get("peak_mb")
        rows.append((label(t), t["channel"], t.get("build", "-"), text,
                     "-" if t["result"] in ("not offered", "unsupported") else "not yet" if t.get("runtime") else "yes",
                     "-" if secs is None else f"{secs / 60:.1f} min" if secs >= 90 else f"{secs:.0f} s",
                     "-" if not mb else f"{mb} MB"))
    return rows


def details(targets):
    """[(heading, [sentences])] of the targets with something to say; channels with the same to say
    share one."""
    same, out = {}, []
    for t in targets:
        text = ([t["why"]] if t.get("why") and (t["result"] != "todo" or t["why"].startswith("not begun")) else []) \
            + list(t.get("notes") or ())
        for name, mb in (t.get("sampled_private_mb") or {}).items():
            seconds = (t.get("phases") or {}).get(name)
            duration = f" in {seconds} s" if seconds is not None else ""
            text.append(f"{name}{duration}, sampled process peak {mb} MiB private.")
        ai = t.get("ai")
        if ai:
            text.append(f"{ai['by']} {ai['answer']} it on {ai['when'].replace('T', ' ')}: {ai['reason']}"
                        + (f". Fixed: {ai['fix']}" if ai.get("fix") else ""))
        if t.get("runtime") and t["result"] in HAS_MAP:
            text.append(f"{t['runtime']}, so nobody can use this map yet.")
        if text:
            text = tuple(" ".join(str(x).split()) for x in text)
            same.setdefault((label(t), text), []).append(" ".join((t["channel"], t.get("build", ""))).strip())
    for (name, text), channels in same.items():
        out.append((f"{name}: {', '.join(channels)}", list(text)))
    return out


def report_md(report):
    rows = table(report["targets"])
    out = ["# Patch maps", "", f"**{report['headline']}**", "", f"{report['started']}, {report['host']}.", "",
           "| " + " | ".join(rows[0]) + " |", "|" + " --- |" * len(rows[0])]
    out += ["| " + " | ".join(r) + " |" for r in rows[1:]]
    if report["unsigned"]:
        out += ["", report["sign"]]
    if report.get("work"):
        out += ["", report["work"]]
    for heading, text in details(report["targets"]):
        out += ["", f"## {heading}", ""] + [f"- {x}" for x in text]
    return "\n".join(out) + "\n"


def report_text(report):
    rows = table(report["targets"])
    widths = [max(len(r[i]) for r in rows) for i in range(len(rows[0]))]
    out = [report["headline"], ""] + ["  ".join(c.ljust(w) for c, w in zip(r, widths)).rstrip() for r in rows]
    for heading, text in details(report["targets"]):
        out += ["", heading] + [f"  - {x}" for x in text]
    if report["unsigned"]:
        out += ["", report["sign"]]
    if report.get("work"):
        out += ["", report["work"]]
    return "\n".join(out)


def _work(root):
    """What `clean` could free, as a sentence, or ""."""
    found = runs(root.work)
    size = sum(size_of(path)[1] for path, _ in found)
    return f"{root.work} has {len(found)} folders of runs and packages, {size / 1e9:.1f} GB: " \
           f"python tools/allmaps.py clean --root \"{root.path}\"" if found else ""


def _host():
    total, _ = hostinfo.memory()
    system = {"win32": "Windows", "darwin": "macOS", "linux": "Linux"}.get(sys.platform, sys.platform)
    return f"{system}, {os.cpu_count()} cores" + (f", {round(total / 1024)} GB memory" if total else "")


# --- the run

def _say(text):
    """Print it, but nothing that could move the cursor: some of it comes from an AI."""
    print(mapshape.shown(text, keep="\n\t"), flush=True)


def run(args, log=_say, poll=dm.poll, download=dm.download, run_worker=hostinfo.run, get_hosted=hosted, reviewer=None,
        ask=None):
    """One run (args: parser()). Returns (exit code, report). reviewer: a mapai.Reviewer; then every map
    needs its approval. ask(text): a person's yes or no, before a finder patch runs."""
    root = Root(args.root)
    folder = gone = None
    if args.cmd != "check":                           # which writes nothing, not even the folder
        root.make()
        folder = new_run(root.work, "run")
        root.write_indexes(folder)
    state = root.state()
    targets = lookup(args.channels, args.platforms, args.arches, poll)
    served = get_hosted()
    plan(targets, root, state, served, args.force, ai=reviewer is not None)
    report = {"started": time.strftime("%Y-%m-%d %H:%M"), "host": _host(), "maps": root.maps}
    if args.cmd != "check":
        log(headline(targets))
        # first what nobody has a map for, then by how many people wait for it
        todo = sorted((t for t in targets if t["result"] == "todo"),
                      key=lambda t: (not t["new"], _rank(t), list(args.channels).index(t["channel"])))
        plugin_index = mapimpact.index() if todo else None
        look = None
        if reviewer:
            look = AiLook(root, folder, args, reviewer, state, download, run_worker, ask, log, plugin_index)
        results = _with_ai_one_by_one(todo, look, root, served, log) if look else \
            _side_by_side(todo, root, folder, args, state, download, run_worker, log)
        with contextlib.closing(results):             # also after an error here: then no other scan begins
            for t, answer in results:
                if look:
                    gone = look.gone
                else:
                    judge(t, answer, *previous(t, root, served), plugin_index)
                try:
                    put_away(t, answer, root, folder)
                except (OSError, NotOurs) as e:           # what was there before is still there
                    t.update(result="failed", why=f"the map could not be put away: {type(e).__name__}: {e}", again=True)
                if not t.pop("again") and t["result"] != "waiting":
                    state["targets"][t["name"]] = {
                        "finders": t["finders"], "package": t["feed"]["package_sha256"], "result": t["result"], "ai": t.get("ai"),
                        "scanner": t.get("scanner"), "needs": mapneeds.version(),
                        "why": t["why"], "seconds": t["seconds"], "peak_mb": t["peak_mb"], "when": int(time.time())}
                    root.save_state(state, folder)
                log(f"{_short(t)}: {RESULTS[t['result']][0]}, {t['seconds']:.0f} s" + (f": {t['why']}" if t["why"] else ""))
    unsigned = len([1 for _, status in mp.unsigned_maps(root.maps) if status in mp.SIGNABLE]) if root.exists else 0
    for t in targets:
        for k in ("feed", "waits"):
            t.pop(k, None)
    report |= {"headline": headline(targets), "targets": targets + on_request(poll), "unsigned": unsigned,
               "sign": f"{unsigned} map(s) wait for a signature. Cinder's team does that (docs/maintaining.md): "
                       "you don't have to do anything.",
               "work": _work(root), "exit": 5 if args.cmd != "check" and gone else 0 if all(RESULTS[t["result"]][1] for t in targets) else 1}
    log("\n" + report_text(report))
    if args.cmd != "check":
        shown = hide(report, root.path)               # these get passed on: no folder names of this machine's
        write_own(os.path.join(root.path, "report.json"), json.dumps(shown, indent=1) + "\n", folder)
        write_own(os.path.join(root.path, "report.md"), report_md(shown), folder)
        log(f"\nReport: {os.path.join(root.path, 'report.md')}")
    return report["exit"], report


def _short(t):
    return f"{label(t)}, {t['channel']} {t['build']}"


def _with_ai_one_by_one(todo, look, root, served, log):
    """(target, answer) of each target, the AI's word included. When the AI is gone, the rest isn't begun."""
    for i, t in enumerate(todo, 1):
        log(f"[{i}/{len(todo)}] {_short(t)}: {t['why']}")
        try:
            answer = look.target(t, *previous(t, root, served))
        except mapai.Gone as e:
            look.gone, answer = str(e), look.answer
            log(f"{_short(t)}: {e}: this one waits for an AI")
            for rest in todo[i:]:
                rest["why"] = f"not begun: {e}"
        yield t, answer
        if look.gone:
            return


def _side_by_side(todo, root, run, args, state, download, run_worker, log):
    """(target, answer) of each target as it ends. As many at once as fit into the free memory (at most
    --jobs); they begin in the order of todo, and one that fits may overtake one that doesn't yet."""
    room, numbers, say = mapsetup.Room(args.jobs), {id(t): i for i, t in enumerate(todo, 1)}, threading.Lock()
    memory = {id(t): mapsetup.needs(t, state) for t in todo}      # before anything runs: the caller adds to state

    def loads(*what):
        room.go_on()
        got = download(*what)
        room.go_on()                                  # before it is unpacked
        return got

    def scans(*what):
        room.go_on()
        return run_worker(*what)

    def one(t):
        with room.take(memory[id(t)]) as tight:
            with say:
                log(f"[{numbers[id(t)]}/{len(todo)}] {_short(t)}: {t['why']}"
                    + (" (there is less free memory than it needs, so it will be slow)" if tight else ""))
            return make(t, root, run, args, loads, scans)
    with concurrent.futures.ThreadPoolExecutor(room.jobs) as pool:
        try:
            # Wait on a separate queue. An interrupt during the wait must not leave the
            # workers trying to notify an abandoned waiter while shutdown joins them.
            finished = queue.SimpleQueue()
            waiting = {}
            for i, t in enumerate(todo):
                future = pool.submit(one, t)
                waiting[i] = future
                future.add_done_callback(lambda _, index=i: finished.put(index))
            while waiting:
                try:
                    done = [finished.get(timeout=0.5)]   # Windows checks Ctrl+C between waits
                except queue.Empty:
                    continue
                for _ in range(len(waiting) - 1):
                    try:
                        done.append(finished.get_nowait())
                    except queue.Empty:
                        break
                for i in sorted(done):
                    yield todo[i], waiting.pop(i).result()
        finally:                                      # an error or Ctrl+C: the step that runs ends, no other one begins
            room.close()
            pool.shutdown(wait=False, cancel_futures=True)


_typed = queue.Queue()             # lines from the terminal, while _ask(text, stop) needs them
_questions = itertools.count(1)


def _read_terminal():
    # os.read: Python's own stdin would be locked by this thread for good, also when the program ends
    while True:
        try:
            line = os.read(0, 4096)
        except OSError:
            line = b""
        for one in line.decode(errors="replace").splitlines():
            _typed.put(one)
        if not line:
            _typed.put(None)
            return


def _ask(text, stop=None):
    """A yes from the person at the terminal; no when there is none. stop: checked while waiting; None when it
    says that nobody needs the answer any more. Then another question can follow at once, so each has a number,
    and a yes needs it: one that was typed for the question before never counts for this one."""
    text = mapshape.shown(text, keep="\n\t")
    if not a_person_is_here():
        print(f"{text} Nobody is here to answer" + ("." if stop else ": add --yes."))
        return False
    if stop:
        if not any(t.name == "terminal" for t in threading.enumerate()):
            threading.Thread(target=_read_terminal, daemon=True, name="terminal").start()
        while not _typed.empty():                     # typed before the question
            _typed.get_nowait()
        yes = f"yes {next(_questions)}"
        print(f"{text} Type \"{yes}\" to agree, or \"no\": ", end="", flush=True)
        while not stop():
            try:
                line = _typed.get(timeout=0.3)
            except queue.Empty:
                continue
            said = " ".join((line or "").lower().split())
            if said == yes or not re.fullmatch(r"y|yes( \d+)?", said):
                return said == yes
            print(f"To agree with this question, type \"{yes}\": ", end="", flush=True)
        print("\nThe AI doesn't need an answer any more.")
        return None
    try:
        return input(f"{text} [y/N] ").strip().lower() in ("y", "yes")
    except EOFError:
        return False


def _positive(text):
    if not re.fullmatch(r"0*[1-9][0-9]{0,3}", text):
        raise argparse.ArgumentTypeError("give a number from 1 on")
    return int(text)


def _list(allowed):
    def parse(text):
        got = tuple(dict.fromkeys(x.strip() for x in text.split(",") if x.strip()))
        if not got or any(x not in allowed for x in got):
            raise argparse.ArgumentTypeError(f"give one or more of {','.join(allowed)}")
        return got
    return parse


def parser():
    ap = argparse.ArgumentParser(
        description=__doc__.split("\n\n")[0],
        epilog="Exit codes: 0 all done, 1 a target has no map, 3 already running, 4 the run stopped with an error, "
               "5 the AI left (--ai).")
    sub = ap.add_subparsers(dest="cmd")
    for cmd, what in (("run", "make every map that is missing or out of date"),
                      ("check", "only look: which builds are new, what would be made")):
        p = sub.add_parser(cmd, help=what)
        p.add_argument("--root", default=os.path.join(os.path.expanduser("~"), "cinder-maps"),
                       help="where everything is kept (default: cinder-maps in your home folder)")
        p.add_argument("--channels", type=_list(dm.CHANNELS), default=dm.CHANNELS)
        p.add_argument("--platforms", type=_list(dm.PLATFORMS), default=dm.PLATFORMS)
        p.add_argument("--arches", type=_list(dm.ARCHES), default=dm.ARCHES)
        p.add_argument("--force", action="store_true", help="make every map again")
        p.add_argument("--cinder-min", default=CINDER_MIN, help="the oldest Cinder the maps are for (default: %(default)s)")
        p.add_argument("--timeout", type=int, default=SCAN_TIMEOUT,
                       help="seconds before a scan is stopped (default: %(default)s)")
        p.add_argument("--jobs", type=_positive, default=None, metavar="N",
                       help="at most this many scans at once (default: as many as fit into the free memory; with --ai always one)")
        if cmd == "run":
            p.add_argument("--ai", action="store_true", help="an AI connects first, and has to approve or fix every map (docs/ai-maps.md)")
            p.add_argument("--ai-wait", type=int, default=60, metavar="MINUTES",
                           help="how long to wait for the AI to connect or to answer (default: %(default)s)")
            p.add_argument("--ai-patches", choices=("ask", "run", "never"),
                           help="finder patches from the AI are code that runs here: ask a person first (default when one is "
                                "at the terminal), run them without asking, or never run any (default when nobody is there)")
    p = sub.add_parser("doctor", help="what this machine has and what it still needs")
    p.add_argument("--root", default=os.path.join(os.path.expanduser("~"), "cinder-maps"), help="the folder run will use")
    p.add_argument("--install", action="store_true", help="offer to install what is missing, for your user only, one question each")
    p.add_argument("--yes", action="store_true", help="with --install: don't ask")
    p = sub.add_parser("clean", help="list the folders of earlier runs and the packages, and delete them after a yes")
    p.add_argument("--root", default=os.path.join(os.path.expanduser("~"), "cinder-maps"),
                   help="the folder given to run (default: cinder-maps in your home folder)")
    p.add_argument("--older-than", type=age, default=0, metavar="AGE", help="only those at least this old: 7d, 12h, 30m")
    p.add_argument("--yes", action="store_true", help="don't ask (for a timer)")
    return ap


def doctor(args, log=print, poll=dm.poll):
    """What this machine has. Returns 0 when everything Discord offers and Cinder can scan could be made
    here, else 1."""
    root = Root(args.root)
    installed = not args.install or mapsetup.install((lambda text: log(text) or True) if args.yes else _ask, log)
    state, can = root.state(), []
    for platform, arch in ORDER:
        try:
            mapplatforms.adapter(platform, arch, need_scan=False)
            can += [{"platform": platform, "arch": arch}] * len(dm.CHANNELS)
        except mapplatforms.NotScannable:
            pass

    def feed():
        builds, skipped = poll(("stable",), ("win",), ("x64",))
        if not builds:
            raise OSError(skipped[0].get("error") or f"HTTP {skipped[0].get('http')}")
    found = mapsetup.look(root.path, can, state, feed)
    log(mapsetup.text(found))
    room, free = mapsetup.Room(), (hostinfo.memory()[1] or 0)
    small = min(mapsetup.needs(t, state) for t in can)
    log(f"\nScans at once with the memory that is free now: up to {max(1, min(room.jobs, (free - mapsetup.SPARE) // small))}.")
    good = all(ok is not False for ok, _, _ in found)
    if not installed:
        log("Something that was to be installed didn't work: see above.")
    log(("Everything that is needed is here." if not installed else "Everything is here.") if good else "Not everything is here" + ("." if args.install else ": python tools/allmaps.py doctor --install offers what it can."))
    return 0 if good and installed else 1


def _with_ai(root, args, log=_say, **kw):
    """run() with an AI: the server is up, the AI is told how to connect, and it has said it is ready."""
    args.ai_patches = args.ai_patches or ("ask" if a_person_is_here() else "never")
    reviewer = mapai.Reviewer(args.ai_wait * 60, log)
    server, connect = mapai.Server(reviewer), Unpacked()
    try:
        path = os.path.join(new_run(root.work, "ai"), "connect.json")
        f = connect.make(path)
        os.chmod(path, 0o600)                         # it holds the password: before that is in it
        f.write(server.config().encode())
        f.flush()
        log(mapai.how_to_connect(path, server.url))
        if not reviewer.rust:
            log("There is no Rust on this machine, so the AI can't try a change to the Linux finders here. For Linux it can only "
                "hand in an address for one map. https://rustup.rs has Rust.")
        log({"ask": "Before a finder patch of the AI runs, you are shown it and asked.", "never": "Finder patches of the AI are never run.",
             "run": "Finder patches of the AI run here WITHOUT ANYBODY READING THEM (--ai-patches ask changes that)."}[args.ai_patches])
        try:
            reviewer.wait_for_ai()
        except mapai.Gone as e:
            log(f"{e}: nothing was made.")
            return 5
        code, report = run(args, log, reviewer=reviewer, ask=_ask, **kw)
        reviewer.finished(report["headline"], report_text(report))
        return code
    finally:
        connect.empty()
        server.close()


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv[:1] == ["_worker"]:
        return worker(argv[1])
    if not argv or (argv[0].startswith("-") and argv[0] not in ("-h", "--help")):
        argv.insert(0, "run")
    args = parser().parse_args(argv)
    try:
        if args.cmd == "check":                       # changes nothing, so it may look during a run
            return run(args)[0]
        if args.cmd == "doctor":
            return doctor(args, poll=dm.poll)
        root = Root(args.root)
        if args.cmd == "clean" and not root.exists:
            print(f"{root.path}: there is nothing of this tool's here.")
            return 0
        root.make()
        lock = Lock(root.lock)
    except Locked as e:
        print(e, file=sys.stderr)
        return 3
    except (OSError, NotOurs) as e:
        print(e, file=sys.stderr)
        return 4
    try:
        if getattr(args, "ai", False):
            return _with_ai(root, args)
        if args.cmd == "clean":
            listed, gone = clean(root.work, (lambda text: True) if args.yes else _ask, args.older_than)
            return 0 if gone in (0, listed) else 1
        return run(args)[0]
    except Exception:                                 # noqa: BLE001
        traceback.print_exc()
        return 4
    finally:
        lock.release()


if __name__ == "__main__":
    sys.exit(main())
