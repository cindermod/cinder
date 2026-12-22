"""Patch maps for every Discord build there is right now, in one command (docs/all-maps.md).

    python tools/allmaps.py [run] [--root DIR] [--channels stable,ptb,canary] [--platforms win,linux,osx]
                                  [--arches x64,arm64] [--force]
    python tools/allmaps.py check [--root DIR] ...        only look: what is new, what would be made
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

Maps are left UNSIGNED in ROOT/maps: Inimi signs them (`mappipeline.py sign --all ROOT/maps`).
Nothing here signs, publishes, or touches the Discord or Cinder installed on this machine.

Exit codes: 0 every target that can be done has a map; 1 one or more don't (the report says which
and why); 3 another run is going on in ROOT; 4 the run itself stopped with an error.
"""
import argparse
import json
import os
import re
import sys
import time
import traceback
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import hostinfo  # noqa: E402
import mapimpact  # noqa: E402
import mappipeline as mp  # noqa: E402
import mapplatforms  # noqa: E402
import mappublish  # noqa: E402
import discord_manifests as dm  # noqa: E402
import mapapply  # noqa: E402
from ownfolder import Lock, Locked, NotOurs, OwnFolder, Unpacked, new_run, put, runs, size_of, write_own  # noqa: E402
from ownfolder import clean, read_json as _read_json  # noqa: E402

CINDER_MIN = "0.39.0"            # the oldest Cinder these maps work with; raise it when one needs a newer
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
    "experimental": ("the static check failed", False),
    "failed": ("failed", False),
    "setup": ("this machine lacks something", False),
    "feed": ("Discord's feed gave an error", False),
    "not yet": ("not possible yet", True),
    "not offered": ("Discord doesn't offer it", True),
    "unsupported": ("Cinder doesn't support this channel", True),
}
HAS_MAP = ("made", "current", "same")
STICKY = ("experimental", "failed")     # the same finders on the same build give the same again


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

        maps/          the maps, unsigned until Inimi signs them there
        experimental/  maps that failed the static check
        replaced/      the maps that newer ones took the place of
        work/          Discord's packages and a folder for each run; stays until `clean`
        logs/          each target's last scan output
        state.json     what each build was scanned with, and what it cost
        report.json, report.md"""

    def __init__(self, path):
        parts = ("maps", "experimental", "replaced", "work", "logs")
        super().__init__(path, parts)
        for name in parts:
            setattr(self, name, os.path.join(self.path, name))
        self.state_path = os.path.join(self.path, "state.json")
        self.lock = os.path.join(self.work, mp.WORK_LOCK)

    def state(self):
        s = _read_json(self.state_path)
        return s if isinstance(s.get("targets"), dict) else {"targets": {}}

    def save_state(self, state, run):
        write_own(self.state_path, json.dumps(state, indent=1, sort_keys=True) + "\n", run, self.replaced)

    def write_indexes(self, run):
        """index.json of maps/ and experimental/ as the files there are, whatever a run before left."""
        for folder in (self.maps, self.experimental):
            write_own(os.path.join(folder, mp.INDEX), mp.index_of(folder)[1], run, self.replaced)


# --- what Discord offers

def official(url):
    """Whether url is one of Discord's own download addresses, over https."""
    try:
        u = urllib.parse.urlsplit(url)
        host = u.hostname or ""
    except ValueError:
        return False
    return u.scheme == "https" and any(host == d or host.endswith("." + d) for d in ("discordapp.net", "discord.com"))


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
            b = builds[0]
            if not re.fullmatch(r"[0-9]+(?:\.[0-9]+)*", str(b["build"])) or not official(b["url"]):
                t.update(result="feed", why="the feed's answer has a strange build number or address: not used")
                continue
            t.update(build=b["build"], feed=b)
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

def plan(targets, root, state, served=(), force=False):
    """Fill in each target's "result" ("todo": a map must be made), "why", "name", "finders" and
    "new" (nobody has a map for this build: neither ROOT/maps nor the public index)."""
    for t in targets:
        t["runtime"] = NO_RUNTIME.get(key(t), "")
        if "result" in t:
            continue
        t["name"] = name = mp.map_name(t)
        have = _read_map(root.maps, name)
        t["new"] = have is None and name not in served
        if have:
            t["signed"] = bool(have.get("signature"))
        try:
            mapplatforms.adapter(*key(t), need_scan=False)
        except mapplatforms.NotScannable as e:
            t.update(result="not yet", why=str(e))
            continue
        try:
            t["finders"] = mapplatforms.adapter(*key(t)).finders()
        except mapplatforms.NotScannable as e:
            t.update(result="current" if have else "setup", why="" if have else str(e))
            continue
        before, package = state["targets"].get(name, {}), t["feed"]["package_sha256"]
        unchanged = before.get("finders") == t["finders"] and before.get("package") == package and not force
        if have and unchanged:
            t.update(result="current", why="")
        elif unchanged and before.get("result") in STICKY:
            t.update(result=before["result"], why=f"{before.get('why')} (nothing changed since: not tried again)")
        else:
            t.update(result="todo", why="new build" if not have else "asked for" if force else
                     "Discord replaced this build" if before.get("package") not in (None, package) else
                     "the finders changed")
    return targets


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

def _errors_in(scratch):
    """The finders' reasons in the build*.json a failed scan leaves behind: [(name, error)]."""
    out = []
    for folder, _, files in os.walk(scratch):
        for fn in files:
            if fn.startswith("build") and fn.endswith(".json"):
                out += [(str(e.get("patch", "?")), str(e.get("error", ""))[:300])
                        for e in _read_json(os.path.join(folder, fn)).get("errors") or ()]
    return list(dict.fromkeys(out))


def worker(spec_path):
    """The part of a target that needs the memory, in a process of its own: scan, map, static check.
    Reads the spec make() wrote and writes answer.json next to it."""
    spec = _read_json(spec_path)
    timer, answer = mp.Timer(), {}
    try:
        path, _ = mp.make_map(spec["stock"], spec["channel"], spec["cinder_min"], spec["out"], spec["platform"],
                              spec["arch"], spec["scratch"], timer=timer)
        answer = {"map": path}
    except MemoryError:
        answer = {"error": "not enough memory", "again": True}
    except Exception as e:                            # noqa: BLE001  (whatever it is, the report says it)
        traceback.print_exc()
        reasons = _errors_in(spec["scratch"])
        answer = {"error": f"{type(e).__name__}: {e}", "reasons": reasons,
                  "again": not reasons and isinstance(e, OSError)}      # a full disk isn't the build's fault
    answer["phases"] = {phase: round(s, 1) for _, phase, s, _ in timer.rows}
    with open(os.path.join(os.path.dirname(spec_path), "answer.json"), "x", encoding="utf-8") as f:
        json.dump(answer, f)
    return 0


def make(t, root, run, args, download=dm.download, run_worker=hostinfo.run):
    """Download and unpack the target and run the worker on it, in the folder of this run. Returns the
    answer: "found" (the map, not put away yet) and "debug" (its commented copy), or "error",
    "reasons" and "again" (whether trying again without a change can help); with "phases", "seconds"
    and "peak_mb"."""
    t0, name, unpacked, peak = time.monotonic(), t["name"][:-len(".json")], Unpacked(), None
    try:
        root.check()
        distro = mp.package(root.work, t["feed"], download)
        phases = {"download": round(time.monotonic() - t0, 1)}
        job = os.path.join(run, name)
        os.mkdir(job)
        spec = {k: t[k] for k in ("channel", "platform", "arch", "name")} | {
            "cinder_min": args.cinder_min, "stock": os.path.join(job, "stock", mp.CHANNEL_DIRS[t["channel"]], f"phoenix-{t['build']}"),
            "scratch": os.path.join(job, "scan"), "out": os.path.join(job, "out")}
        t1 = time.monotonic()
        mapplatforms.adapter(*key(t), need_scan=False).unpack(distro, spec["stock"], unpacked)
        phases["unpack"] = round(time.monotonic() - t1, 1)
        spec_path, log_path = os.path.join(job, "spec.json"), os.path.join(job, "log.txt")
        with open(spec_path, "x", encoding="utf-8") as f:
            json.dump(spec, f)
        with open(log_path, "xb") as log:
            code, peak = run_worker([sys.executable, os.path.abspath(__file__), "_worker", spec_path], log, args.timeout)
        write_own(os.path.join(root.logs, name + ".log"), _read_text(log_path) or "", run)
        answer = _read_json(os.path.join(job, "answer.json")) or {
            "again": True, "error": f"stopped: it took longer than {args.timeout // 60} minutes" if code is None else
            f"the scan ended with exit code {code} and no answer (often: too little memory)"}
        if answer.get("map"):
            answer["found"] = _read_json(answer["map"])
            answer["debug"] = _read_text(answer["map"][:-len(".json")] + ".debug.jsonc")
        answer["phases"] = phases | (answer.get("phases") or {})
    except Exception as e:                            # noqa: BLE001  (one target never stops the run)
        answer = {"error": f"{type(e).__name__}: {e}", "again": True}
    finally:
        unpacked.empty()
    return answer | {"seconds": round(time.monotonic() - t0, 1), "peak_mb": peak}


def previous(t, root, served=None, get=mapapply._get):
    """(map, its name) to compare the target's new map with: the one it replaces, else the newest
    older build's, here or signed in the public index. (None, "") when there is none."""
    old = _read_map(root.maps, t["name"])
    if old:
        return old, t["name"]
    served, found = served or {}, {}
    for name, e in served.items():
        found[name] = (e["discord"], None)
    for fn in os.listdir(root.maps) if root.exists else ():
        m = _read_map(root.maps, fn) if fn.endswith(".json") else None
        if m:
            found[fn] = (m["discord"], m)
    older = [(_version(d["build"]), name, m) for name, (d, m) in found.items()
             if all(d.get(k) == t[k] for k in ("channel", "platform", "arch")) and _version(d["build"]) < _version(t["build"])]
    for _, name, m in sorted(older, key=lambda o: o[0], reverse=True):
        if m is None:
            try:
                url = f"{mapapply.map_source()[1]}/{name}"
                m = json.loads(get(url, mapapply.MAX_MAP_BYTES, time.monotonic() + 20))
                if m["discord"] != served[name]["discord"] or not mapapply.check_signature(m, mapapply.default_pubkey()):
                    continue
            except Exception:                         # noqa: BLE001  (it is only to compare with)
                continue
        return m, name
    return None, ""


def judge(t, answer, old=None, old_name="", plugin_index=None):
    """What came of one target, filled into t: "result", "why", "notes" (plain sentences), and for a
    map "symbols", "fields", "missing" and "change" (against the old map, with the plugins it
    touches). This is the one result that whoever looks at a target gets."""
    t.update({k: answer.get(k) for k in ("seconds", "peak_mb", "phases")}, notes=[], again=bool(answer.get("again")))
    m = answer.get("found")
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
    if old:
        change = mapimpact.compare(m, old)
        touches = mapimpact.plugins(change["lost"] + change["fields_lost"], t["platform"], plugin_index)
        t["change"] = change | {"map": old_name, "touches": touches}
        t["notes"] += mapimpact.lines(change, touches)
    else:
        t["notes"].append(f"No older map to compare with. Not found: {', '.join(t['missing']) or 'nothing'}.")
    return t


def put_away(t, answer, root, run):
    """The target's map into its place: a good one into maps/ (what it takes the place of moves to
    replaced/; one that says the same leaves the old one as it is, signature included), one that
    failed the static check into experimental/. The map and its readable copy get there together or
    not at all; the index is made from what is there."""
    m, name = answer.get("found"), t["name"]
    if not m:
        return
    folder = root.maps if t["result"] == "made" else root.experimental
    if t["result"] == "made":
        old = _read_map(root.maps, name)
        if old and mapimpact.same(m, old):
            t.update(result="same", signed=bool(old.get("signature")))
            return
        if old and old.get("signature"):
            t["notes"].append("The map it replaces was signed (it is in replaced/). The new one needs a signature.")
    root.check()
    text = json.dumps(m, indent=1) + "\n"
    files = {os.path.join(folder, name[:-len(".json")] + ".debug.jsonc"): answer["debug"]} if answer.get("debug") else {}
    put(files | {os.path.join(folder, name): text}, root.replaced, run)
    try:
        root.write_indexes(run)
    except (OSError, NotOurs) as e:
        t["notes"].append(f"The map is in its place, but index.json isn't up to date: {e}. The next run writes it.")


# --- the report

def table(targets):
    rows = [("System", "Channel", "Build", "Map", "Cinder runs there", "Time", "Peak memory")]
    for t in targets:
        text = RESULTS[t["result"]][0]
        change = t.get("change") or {}
        lost = len(change.get("lost", ())) + len(change.get("fields_lost", ()))
        if t["result"] in HAS_MAP:
            text += (f", {lost} things lost" if lost else "") + (", signed" if t.get("signed") else ", not signed")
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
        text = ([t["why"]] if t.get("why") and t["result"] != "todo" else []) + list(t.get("notes") or ())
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

def run(args, log=print, poll=dm.poll, download=dm.download, run_worker=hostinfo.run, get_hosted=hosted, look_at=None):
    """One run (args: parser()). Returns (exit code, report). look_at(t, answer) is called with each
    finished target before its map is put away: the place for a second look at it."""
    root = Root(args.root)
    folder = None
    if args.cmd != "check":                           # which writes nothing, not even the folder
        root.make()
        folder = new_run(root.work, "run")
        root.write_indexes(folder)
    state = root.state()
    targets = lookup(args.channels, args.platforms, args.arches, poll)
    served = get_hosted()
    plan(targets, root, state, served, args.force)
    report = {"started": time.strftime("%Y-%m-%d %H:%M"), "host": _host(), "maps": root.maps}
    if args.cmd != "check":
        log(headline(targets))
        # first what nobody has a map for, then by how many people wait for it
        todo = sorted((t for t in targets if t["result"] == "todo"),
                      key=lambda t: (not t["new"], _rank(t), list(args.channels).index(t["channel"])))
        plugin_index = mapimpact.index() if todo else None
        for i, t in enumerate(todo, 1):
            log(f"[{i}/{len(todo)}] {label(t)}, {t['channel']} {t['build']}: {t['why']}")
            answer = make(t, root, folder, args, download, run_worker)
            judge(t, answer, *previous(t, root, served), plugin_index)
            if look_at:
                look_at(t, answer)
            try:
                put_away(t, answer, root, folder)
            except (OSError, NotOurs) as e:           # what was there before is still there
                t.update(result="failed", why=f"the map could not be put away: {type(e).__name__}: {e}", again=True)
            if not t.pop("again"):
                state["targets"][t["name"]] = {
                    "finders": t["finders"], "package": t["feed"]["package_sha256"], "result": t["result"],
                    "why": t["why"], "seconds": t["seconds"], "peak_mb": t["peak_mb"], "when": int(time.time())}
                root.save_state(state, folder)
            log(f"      {RESULTS[t['result']][0]}, {t['seconds']:.0f} s" + (f": {t['why']}" if t["why"] else ""))
    unsigned = len([1 for _, status in mp.unsigned_maps(root.maps) if status in mp.SIGNABLE]) if root.exists else 0
    for t in targets:
        t.pop("feed", None)
    report |= {"headline": headline(targets), "targets": targets + on_request(poll), "unsigned": unsigned,
               "sign": f"{unsigned} map(s) wait for Inimi's signature: "
                       f"python tools/mappipeline.py sign --all \"{root.maps}\"",
               "work": _work(root), "exit": 0 if all(RESULTS[t["result"]][1] for t in targets) else 1}
    log("\n" + report_text(report))
    if args.cmd != "check":
        write_own(os.path.join(root.path, "report.json"), json.dumps(report, indent=1) + "\n", folder)
        write_own(os.path.join(root.path, "report.md"), report_md(report), folder)
        log(f"\nReport: {os.path.join(root.path, 'report.md')}")
    return report["exit"], report


def _age(text):
    """Seconds in "7d", "12h" or "30m"."""
    m = re.fullmatch(r"(\d{1,5})([dhm])", text.strip())
    if not m:
        raise argparse.ArgumentTypeError("a time such as 7d, 12h or 30m")
    return int(m.group(1)) * {"d": 86400, "h": 3600, "m": 60}[m.group(2)]


def _ask(text):
    """A yes from the person at the terminal; no when there is none."""
    if not sys.stdin or not sys.stdin.isatty():
        print(f"{text} Nobody is here to answer: add --yes.")
        return False
    try:
        return input(f"{text} [y/N] ").strip().lower() in ("y", "yes")
    except EOFError:
        return False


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
        epilog="Exit codes: 0 all done, 1 a target has no map, 3 already running, 4 the run stopped with an error.")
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
    p = sub.add_parser("clean", help="list the folders of earlier runs and the packages, and delete them after a yes")
    p.add_argument("--root", default=os.path.join(os.path.expanduser("~"), "cinder-maps"),
                   help="the folder given to run (default: cinder-maps in your home folder)")
    p.add_argument("--older-than", type=_age, default=0, metavar="AGE", help="only those at least this old: 7d, 12h, 30m")
    p.add_argument("--yes", action="store_true", help="don't ask (for a timer)")
    return ap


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
