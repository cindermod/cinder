"""Replace mode in place on Windows (docs/in-place.md): keep the installed Discord build patched, or
stock. The file work is patcher/inplace.py; this decides what to do with a build and remembers it.

prepare() is called before Discord starts and by the sign-in watcher when a build needs work. It
never closes Discord, and Discord can be started after every answer it gives:

- READY: patched with a signed map, with this Cinder's runtime.
- NO_MAP: no signed map for this build (yet), so it is stock.
- HELD: something (Discord's own repair, an antivirus) undid Cinder's patch REPAIR_LIMIT times for
  this build. Cinder leaves it alone from then on.
- BUSY: Discord runs or a file is in use; nothing was changed.
- BROKEN: a file is neither stock nor Cinder's; put_stock_files() can fetch it from Discord.
- FAILED: anything else (a full disk); tried again next time.

make_stock() undoes the patch, for starting Discord without Cinder and for uninstalling.

What is remembered per build (launcher-state.json "in_place"): "stamp", the size and time of every
file involved once all is patched, so an unchanged build isn't hashed at each start (Discord.exe is
over 500 MB); "patched", so a change by someone else is told from a run of ours that was cut short;
"undone", how often that happened. "Discord" is the build folder's name.
"""
import hashlib
import json
import logging
import os
import re
import sqlite3
import tarfile
import urllib.request

import buildinfo
import inplace
import mapapply

log = logging.getLogger("cinder")

READY, NO_MAP, HELD, BUSY, BROKEN, FAILED = "ready", "no map", "held", "busy", "broken", "failed"
STOCK = "stock"         # make_stock()'s good answer
REPAIR_LIMIT = 2
FEED = "https://updates.discord.com/distributions/phoenix/manifests/latest?platform=win&arch=x64&channel={}"
PACKAGE_HOST = re.compile(r"https://[a-z0-9-]+\.dl2\.discordapp\.net/")     # as install.ps1's Discord-UrlOk
MAX_UNPACKED_BYTES = 4 << 30


def stamp(folder):
    """{file: [size, mtime]} of the record, the patched files and Cinder's own, or None when the
    folder isn't wholly patched (as far as sizes and names say)."""
    try:
        rec = inplace.load_record(folder)
        if rec is None:
            return None
        out = {}
        for rel in (inplace.RECORD_NAME, *rec["files"], *rec["added"]):
            st = os.stat(os.path.join(folder, *rel.split("/")))
            out[rel] = [st.st_size, st.st_mtime_ns]
        return out
    except (OSError, inplace.InPlaceError):
        return None


def current(folder, memo, runtime_sha):
    """True when prepare() has nothing to do: patched by it, with this runtime, untouched since."""
    return bool(memo.get("patched")) and memo.get("runtime") == runtime_sha and memo.get("stamp") is not None \
        and memo["stamp"] == stamp(folder)


def prepare(folder, channel, runtime, map_dirs, memo, save, find_map=mapapply.find_map):
    """(answer, why): see the module's docstring. memo: this build's remembered dict, changed here;
    save() writes it down (before and after the files change, so a cut run is known as ours)."""
    runtime_sha = buildinfo.sha256_file(runtime)
    if current(folder, memo, runtime_sha):
        return READY, ""
    try:
        state = inplace.check(folder)["state"]
    except inplace.NeedsReinstall:
        state = "broken"
    except inplace.InPlaceError as e:
        return FAILED, str(e)
    if memo.get("patched") and state != "patched":
        # Whole when we left it, and not whole now: Discord's updater put its files back, or an
        # antivirus took ours. That is their right; twice is enough.
        memo["patched"] = False
        memo["undone"] = int(memo.get("undone") or 0) + 1
        save()
        log.info("in place: %s was changed by something else (now: %s), %d of %d times",
                 os.path.basename(folder), state, memo["undone"], REPAIR_LIMIT)
    if int(memo.get("undone") or 0) >= REPAIR_LIMIT:
        answer, why = make_stock(folder, memo, save)
        return (HELD, "Discord's own files keep coming back") if answer == STOCK else (answer, why)

    build = os.path.basename(folder).removeprefix("phoenix-")
    expect = {"build": build, "platform": "win", "arch": "x64", "channel": channel}
    m, where, whys = find_map(expect, map_dirs, hosted=True, cache_dir=map_dirs[-1])
    for w in whys:
        log.info("in place: patch map refused: %s", w)
    if m is None:
        answer, why = make_stock(folder, memo, save)
        return (NO_MAP, f"there is no signed patch map for Discord {build} yet") if answer == STOCK else (answer, why)

    with open(runtime, "rb") as f:
        add = {"vpcore.dll": f.read(),
               "vp-symbols.json": json.dumps(mapapply.symbol_map(m, os.path.basename(folder)), indent=2).encode()}
    memo["patched"] = False
    save()
    try:
        try:
            done = inplace.patch(folder, m, expect, add=add)
        except inplace.OtherMap:        # a newer map for the same build
            inplace.restore(folder)
            done = inplace.patch(folder, m, expect, add=add)
    except inplace.InUse as e:
        return BUSY, str(e)
    except inplace.NeedsReinstall as e:
        return BROKEN, str(e)
    except inplace.InPlaceError as e:
        return FAILED, str(e)
    memo.update(patched=True, runtime=runtime_sha, stamp=stamp(folder))
    save()
    log.info("in place: %s patched with %s (%s): %s", os.path.basename(folder), where, m.get("status"),
             ", ".join(f"{k} {v}" for k, v in done.items()))
    return READY, ""


def make_stock(folder, memo, save):
    """(STOCK, "") when Discord's files are its own now, else BUSY, BROKEN (put_stock_files() can
    fetch them) or FAILED, and why."""
    memo["patched"] = False
    memo.pop("stamp", None)
    save()
    try:
        if inplace.load_record(folder) is not None:
            log.info("in place: %s: %s", os.path.basename(folder), inplace.restore(folder))
        elif os.path.isfile(os.path.join(folder, "vpcore.dll")):
            raise inplace.NeedsReinstall("Cinder is in this Discord build, but the unpatch record is gone")
        return STOCK, ""
    except inplace.InPlaceError as e:
        log.warning("in place: %s can't be made stock: %s", os.path.basename(folder), e)
        return BUSY if isinstance(e, inplace.InUse) else BROKEN if isinstance(e, inplace.NeedsReinstall) else FAILED, str(e)


# --- Discord's own checksums and package

def stock_hashes(source, channel, build):
    """{rel: sha256} of every file of the installed build, as Discord's updater wrote it down
    (installer.db, opened read-only), or {} when it can't be read."""
    try:
        uri = "file:" + urllib.request.pathname2url(os.path.join(source, "installer.db")) + "?mode=ro"
        db = sqlite3.connect(uri, uri=True, timeout=2)
        try:
            row = db.execute("SELECT value FROM key_values WHERE key=?", (f"host/phoenix/{channel}/win/x64",)).fetchone()
        finally:
            db.close()
        for host in json.loads(row[0]):
            if ".".join(map(str, host["host_version"]["version"])) != build:
                continue
            out = {}
            for rel, how in host["distro_manifest"]["files"].items():
                kind, v = next(iter(how.items()))
                sha = v["hash"]["Sha256"] if "hash" in v else v.get("Sha256")
                if isinstance(sha, str) and re.fullmatch(r"[0-9a-f]{64}", sha) and kind != "Deleted":
                    out[rel] = sha
            return out
    except (sqlite3.Error, OSError, ValueError, KeyError, TypeError, AttributeError, StopIteration) as e:
        log.info("in place: installer.db not read: %s: %s", type(e).__name__, e)
    return {}


class _Unbrotli:
    """A brotli stream as a readable file, for tarfile's stream mode; never more than `limit` bytes."""

    def __init__(self, src, limit=MAX_UNPACKED_BYTES):
        import brotli
        self.src, self.d, self.left = src, brotli.Decompressor(), limit
        self.buf, self.pos = b"", 0

    def read(self, n):
        out = []
        while n > 0:
            if self.pos == len(self.buf):
                b = self.src.read(1 << 18)
                if not b:
                    break
                self.buf, self.pos = self.d.process(b), 0
                self.left -= len(self.buf)
                if self.left < 0:
                    raise OSError("Discord's package is larger than expected")
            b = self.buf[self.pos:self.pos + n]
            self.pos += len(b)
            n -= len(b)
            out.append(b)
        return b"".join(out)


def package_members(src):
    """(path in the app folder, file) for each regular file of Discord's package (a brotli tar with
    the app under files/), read as a stream."""
    with tarfile.open(fileobj=_Unbrotli(src), mode="r|", bufsize=1 << 20) as t:
        for mem in t:
            if mem.isfile() and mem.name.startswith("files/"):
                yield mem.name[len("files/"):], t.extractfile(mem)


def package_url(channel, build, opener=urllib.request.urlopen):
    """Discord's full package of this build: the feed's when it is the latest, else the same path
    with this build's number (Discord keeps older ones). Every file taken from it is checked against
    its stock sha256, so the address needs no trust."""
    with opener(urllib.request.Request(FEED.format(channel), headers={"User-Agent": "Cinder"}), timeout=30) as r:
        full = json.loads(r.read(1 << 20))["full"]
    latest = ".".join(map(str, full["host_version"]))
    url = full["url"] if latest == build else full["url"].replace(f"/{latest}/", f"/{build}/")
    if not PACKAGE_HOST.match(url) or f"/{build}/" not in url:
        raise OSError(f"unexpected address for Discord's package: {url}")
    return url


def put_stock_files(folder, source, channel, opener=urllib.request.urlopen):
    """Fetch from Discord every file of the build that isn't stock, check it against installer.db's
    sha256 (or the record's), and put it in. Returns (True, "") or (False, why)."""
    build = os.path.basename(folder).removeprefix("phoenix-")
    stock = stock_hashes(source, channel, build)
    try:
        if not stock:
            rec = inplace.load_record(folder)
            stock = {rel: r["stock_sha256"] for rel, r in rec["files"].items()} if rec else {}
        if not stock:
            return False, "Discord's checksums for this build can't be read: reinstall Discord"
        own = {"vpcore.dll": None, "vp-symbols.json": None}     # Cinder's names, whatever is in them

        def members():
            url = package_url(channel, build, opener)
            log.info("in place: getting stock files from %s", url)
            with opener(urllib.request.Request(url, headers={"User-Agent": "Cinder"}), timeout=60) as r:
                yield from package_members(r)
        log.info("in place: stock files put back: %s", inplace.put_stock(folder, stock, members(), own))
        return True, ""
    except (inplace.InPlaceError, OSError, ValueError, KeyError, TypeError, tarfile.TarError, ImportError) as e:
        return False, f"{type(e).__name__}: {e}"
    except Exception as e:      # noqa: BLE001  (brotli.error is its own class)
        return False, f"{type(e).__name__}: {e}"


def phoenix_folders(source):
    """Every phoenix-<ver> folder of this Discord, complete or not."""
    try:
        return [os.path.join(source, n) for n in os.listdir(source) if buildinfo.parse_version(n)]
    except OSError:
        return []


def phoenix_runs(source, procs):
    """True while any Phoenix build of this Discord runs (procs: updater.process_paths()). Not only
    the build about to be patched: a running older one checks the new build's signature before it
    restarts into it, so the new one stays stock until then. The Electron app doesn't count."""
    roots = tuple(os.path.normcase(os.path.abspath(d)) + os.sep for d in phoenix_folders(source))
    return bool(roots) and any(os.path.normcase(os.path.abspath(p)).startswith(roots) for p in procs.values())
