"""A newer signed patch map for the Discord in use, without an update of Cinder or Discord (docs/patch-maps.md).

Linux only. The launcher runs `linux.py --refresh-map` in the background at most every mapapply.REFRESH_EVERY seconds.
While the symbols come from a signed map, look() compares it with the server's index.json:
- the same checksum: nothing to do, one small request;
- another one: the map is downloaded and checked as at a start (signature, this binary, the Cinder it needs, not
  revoked), and taken only if it supersedes the one in use. One that is not taken is not downloaded again; one that
  could not be downloaded is, at the next look;
- the one in use is no longer offered: it was withdrawn, and Cinder scans Discord itself.
While they come from Cinder's own scan, a map only takes away what it marks as wrong in scans ("removed").
What comes of it is there for Discord's next start; the running one is not touched. A map that Discord crashes
with at that start is dropped again (drop, from linux.py exited) and not taken a second time.

The index is not signed, so it is only a hint: with it a server can hold a map back or make Cinder scan, which it
does without a server too, but not bring in a map that is not signed, or an older one.
lx is linux.py, running as the main program.
"""
import contextlib, copy, hashlib, json, os, platform, time, types

import keep
import mapapply

REFUSED = "map-refused"   # <root>/runtime: the maps Discord crashed with, one checksum (map_id) a line
ARCHES = {"x86_64": "x64", "amd64": "x64", "aarch64": "arm64", "arm64": "arm64"}


def map_id(m):
    """The same for a map however it is written down, as in mapapply.REVOKED_MAPS."""
    return hashlib.sha256(mapapply.signing_bytes(m)).hexdigest()


def refused(root):
    try:
        with open(os.path.join(root, "runtime", REFUSED)) as f:
            return set(f.read().split())
    except (OSError, ValueError):
        return set()


def refuse(root, ids):
    """Never one of these maps again, whatever version of Cinder is in."""
    new = sorted(set(ids) - refused(root))
    if new:
        os.makedirs(os.path.join(root, "runtime"), mode=0o700, exist_ok=True)
        with open(os.path.join(root, "runtime", REFUSED), "a") as f:
            f.write("".join(i + "\n" for i in new))


def _cache(root):
    try:
        with open(os.path.join(root, "symbols-cache.json")) as f:
            c = json.load(f)
        return c if isinstance(c, dict) else {}
    except (OSError, ValueError):
        return {}


def _change(root, exe_sha, was, **new):
    """The cache entry of this binary with new in it. Not when a start wrote another one meanwhile."""
    path, cache = os.path.join(root, "symbols-cache.json"), _cache(root)
    if cache.get(exe_sha) != was:
        return False
    cache[exe_sha] = {**was, **new}
    keep.put(path, json.dumps(cache))
    return True


def in_use(root, exe_sha):
    """The cache entry with this binary's symbols, from a signed map ("patch_map") or a scan, or None."""
    hit = _cache(root).get(exe_sha)
    return hit if isinstance(hit, dict) and isinstance(hit.get("map"), dict) else None


def watch(root, exe_sha, mark):
    """<root>/runtime/map-refresh is there while there is such an entry; its age is the time since the last look."""
    if in_use(root, exe_sha):
        with open(mark, "a"):
            os.utime(mark)
    elif os.path.exists(mark):
        os.remove(mark)


def _stored(root, exe_sha, hit):
    """(path, checksum of the file) of the map in use where a download is kept (<root>/maps), or (None, None)."""
    folder = os.path.join(root, "maps")
    with contextlib.suppress(OSError):
        for name in sorted(os.listdir(folder)):
            path = os.path.join(folder, name)
            with contextlib.suppress(OSError, ValueError, RecursionError, KeyError, TypeError, AttributeError):
                m = mapapply._load(path) if name.endswith(".json") else {}
                if any(h.get("stock_sha256") == exe_sha for h in m.get("files", {}).values()) and map_id(m) == hit.get("id"):
                    return path, mapapply._sha256(path)
    return None, None


def _offers(base, name, exe_sha):
    """(the checksums index.json lists for this binary, whether it lists Linux maps at all)."""
    index = json.loads(mapapply._get(f"{base}/index.json", mapapply.MAX_INDEX_BYTES, time.monotonic() + mapapply.REFRESH_DEADLINE).decode())
    expect = {"platform": "linux", "arch": ARCHES.get(platform.machine().lower())}
    return [h for _, h in mapapply._hosted_names(index, expect, {name: exe_sha}) if isinstance(h, str)], \
        bool(mapapply._hosted_names(index, expect))


def _no_requests(root):
    """Updates are off (launcher.json), or the maps come from somewhere the user chose."""
    try:
        with open(os.path.join(root, "launcher.json")) as f:
            if json.load(f).get("updates") == "off":
                return True
    except (OSError, ValueError, AttributeError):
        pass
    return mapapply.map_source()[0] != "base"


@contextlib.contextmanager
def _start_lock(root, wait=20.0):
    """The launcher's lock (runtime/start.lock) while something is made ready, so that no start does it at the same
    time. False when a start has it for that long."""
    try:
        import fcntl
    except ImportError:   # the tests, on another system
        yield True
        return
    with open(os.path.join(root, "runtime", "start.lock"), "a") as f:
        end = time.monotonic() + wait
        while True:
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= end:
                    yield False
                    return
                time.sleep(0.2)
            except OSError:   # no locks on this file system: as the launcher, without
                break
        yield True


def look(lx, phoenix, runtime, root):
    """--refresh-map. Returns what happened: "", "same", "none newer", "new", "withdrawn", "scanned" or "removed"."""
    exe_sha, mark = lx.phoenix_sha256(phoenix, root), os.path.join(root, "runtime", lx.MAP_REFRESH)
    watch(root, exe_sha, mark)      # the next look is hours away, whatever comes of this one
    hit = in_use(root, exe_sha)
    if hit is None or lx.load_state(root).get("trial"):   # (one new thing at a time)
        return ""
    if hit.get("patch_map") and not lx.cache_fresh(hit, lx.scanner_runnable()):
        # The map is stale, and the scanner can run again: its scan is better than any stale map.
        with contextlib.suppress(OSError):
            os.nice(10)             # nobody waits for it
        with _start_lock(root) as mine:
            if not mine or in_use(root, exe_sha) != hit:
                return ""
            lx.prepare(phoenix, runtime, root, quiet=True)
        return "scanned"
    if _no_requests(root):
        return ""
    path, have = _stored(root, exe_sha, hit) if hit.get("patch_map") else (None, None)
    try:
        offers, any_linux = _offers(mapapply.map_source()[1], os.path.basename(phoenix), exe_sha)
    except Exception as e:          # noqa: BLE001  (no network, a slow server, a broken list)
        lx.log(f"could not look for a newer patch map ({type(e).__name__}: {e})")
        return ""
    if have in offers:
        return "same"
    if not offers:
        if not (any_linux and path) or hit.get("withdrawn"):   # (a map the server never had, or an empty list)
            return ""
        return _scan_instead(lx, phoenix, runtime, root, exe_sha, hit, path)
    if offers == hit.get("offered"):   # looked at already, and not taken
        return "none newer"
    unread = []
    m = lx.signed_map(phoenix, exe_sha, root, to_use=False, deadline=mapapply.REFRESH_DEADLINE, unread=unread)
    if unread:
        lx.log("could not download a patch map that the server offers; the next look tries again")
        offers = None               # not looked at, whatever else comes of this look
    if not hit.get("patch_map"):
        why = hit.get("why_scan", lx.NO_MAP)
        return _take_away(lx, phoenix, runtime, root, exe_sha, hit, offers, lx.map_entry(m, exe_sha)["removed"] if m else [],
                          lx.LATE_MAP if m and why == lx.NO_MAP else why)
    if m is None or not mapapply.supersedes(m, hit.get("made", 0), hit.get("not_looked_for") or ()):
        _change(root, exe_sha, hit, offered=offers)
        if unread:
            return ""
        lx.log("no newer patch map yet")
        return "none newer"
    with _start_lock(root) as mine:
        # (modules: none, so prepare looks for a map again, and still knows that scans failed on this Discord)
        if not mine or not _change(root, exe_sha, hit, modules=None):
            return ""
        lx.prepare(phoenix, runtime, root, quiet=True)   # takes the new map: signed_map has kept it in <root>/maps
        if (in_use(root, exe_sha) or {}).get("patch_map"):   # (else that map is stale as well, and a scan took its place)
            st = lx.load_state(root)
            st["trial"] = {"key": lx.stamp(phoenix, runtime), "map": map_id(m), "since": int(time.time())}
            lx.save_state(root, st)
    lx.log("a newer patch map is ready for Discord's next start")
    return "new"


def _take_away(lx, phoenix, runtime, root, exe_sha, hit, offers, removed, why):
    """What a signed map says that scans get wrong in this Discord goes from the saved scan. Nothing else of the map is
    used: the scan is from this Cinder's own finders. offers: None when not all of the maps could be read. why: why there is a
    scan, for the status, which must not go on saying that there is no map."""
    new = copy.deepcopy(hit)
    new["errors"] = lx.without_removed(new["map"], new["errors"], removed, types.SimpleNamespace(found={}))
    if new["map"] == hit["map"]:
        if _change(root, exe_sha, hit, offered=offers, why_scan=why) and why == lx.LATE_MAP:
            keep.put(os.path.join(root, "runtime", "patch-source.txt"), f"{lx.FROM_SCAN} ({why}; saved earlier)\n")
        return "none newer" if offers else ""
    with _start_lock(root) as mine:
        if not mine or not _change(root, exe_sha, hit, map=new["map"], errors=new["errors"], offered=offers, why_scan=why):
            return ""
        lx.prepare(phoenix, runtime, root, quiet=True)
    lx.log("the patch map says that a scan gets something wrong in this Discord: off from Discord's next start")
    return "removed"


def _scan(lx, phoenix, root):
    """A scan of this Discord in place of any map, in symbols-cache.json. False when it fails."""
    try:
        _, errors = lx.symbol_map(phoenix, os.path.join(root, "symbols-cache.json"), rescan=True, maps=False)
        return not lx.internal_errors(errors)
    except SystemExit as e:         # ScanFailed, or no scanner
        lx.log(str(e.code).removeprefix("cinder: ").replace("; Discord starts without Cinder", ""))
        return False


def _scan_instead(lx, phoenix, runtime, root, exe_sha, hit, path):
    lx.log("the patch map in use was withdrawn: scanning Discord instead")
    with contextlib.suppress(OSError):
        os.nice(10)                 # nobody waits for it
    if not _scan(lx, phoenix, root):
        _change(root, exe_sha, hit, withdrawn=True)   # better this map than no Cinder, and one try is enough
        return ""
    with _start_lock(root):
        os.remove(path)
        lx.prepare(phoenix, runtime, root)
    lx.log("Cinder's own scan is ready for Discord's next start")
    return "withdrawn"


def drop(lx, root, which):
    """Discord crashes since map `which` (map_id) is in use: Cinder's own scan in its place, from now on. False when
    that fails (then nothing has changed)."""
    conf = lx.load_conf(root)
    phoenix, runtime = conf.get("phoenix"), conf.get("runtime")
    if not phoenix or not runtime or not _scan(lx, phoenix, root):
        return False
    refuse(root, [which])
    lx.prepare(phoenix, runtime, root)
    return True
