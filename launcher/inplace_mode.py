"""Replace mode in place on Windows (docs/in-place.md): keep the installed Discord build patched, or
stock. The file work is patcher/inplace.py; Build decides what to do with a build and remembers it.

prepare() is called before Discord starts and by the sign-in watcher when a build needs work. It
never closes Discord. Its answers:

- READY: patched with a signed map, with this Cinder's runtime.
- NO_MAP: no signed map for this build (yet), so it is stock.
- HELD: something (Discord's own repair) undid Cinder's patch REPAIR_LIMIT times for this build, or
  this PC doesn't want the patched Discord.exe at all: Windows refuses to start it (an antivirus,
  Smart App Control), or it was taken away. Cinder leaves the build alone from then on ("Cinder
  (try again)" starts over).
- BUSY: Discord runs or a file is in use; nothing was changed.
- BLOCKED: another program's file is under one of Cinder's names (Build.names).
- BROKEN: a file is neither stock nor Cinder's, or can't be undone; fetch() can get it from Discord.
- FAILED: anything else (a full disk); tried again next time.

make_stock() undoes the patch and answers STOCK only after comparing the files with checksums that
come from Discord's updater or a signed map, never on the word of Cinder's own record.
without_cinder() is what to call before Discord starts without Cinder: it says what will really start.

What is remembered per build (launcher-state.json "in_place"): "stamp", the size, time and id of
every file involved once all is patched, so an unchanged build isn't hashed at each start
(Discord.exe is over 500 MB); "stock_stamp", the same once it was found to be stock; "patched", so a
change by someone else is told from a run of ours that was cut short; "undone", how often that
happened; "refused", why this PC doesn't take the patched exe; "added", the sha256s of Cinder's own files there; "map", what refresh() needs to tell a
newer signed map from the one in use. A copy of the unpatch record is kept in Cinder's own folder
too (copies): it is the way back when the one beside Discord's files is lost, also offline.
"""
import hashlib
import json
import logging
import os
import re
import sqlite3
import tarfile
import time
import urllib.request

import buildinfo
import inplace
import mapapply

log = logging.getLogger("cinder")

READY, NO_MAP, HELD, BUSY, BLOCKED, BROKEN, FAILED = "ready", "no map", "held", "busy", "blocked", "broken", "failed"
STOCK = "stock"                                             # make_stock()'s good answer
UNLOADED, AS_IT_IS = "unloaded", "as it is"                 # without_cinder()'s others
REPAIR_LIMIT = 2
FEED = "https://updates.discord.com/distributions/phoenix/manifests/latest?platform=win&arch=x64&channel={}"
FEED_HOST = re.compile(r"https://updates\.discord\.com/")
PACKAGE_HOST = re.compile(r"https://[a-z0-9-]+\.dl2\.discordapp\.net/")     # as install.ps1's Discord-UrlOk
MAX_UNPACKED_BYTES = 4 << 30


def _stamp(folder, names):
    """{file: [size, time, file id]}, or None when one is missing or can't be read: what can't be read
    is never taken to be as it was."""
    try:
        out = {}
        for rel in names:
            with open(os.path.join(folder, *rel.split("/")), "rb") as f:
                f.read(1)
                st = os.fstat(f.fileno())
            out[rel] = [st.st_size, st.st_mtime_ns, st.st_ino]
        return out
    except OSError:
        return None


def _is_x64(exe):
    """Cinder's Windows maps are for x64 (Discord also makes an ARM64 build). True when it can't be
    told: patch() compares every file with the map anyway."""
    try:
        with open(exe, "rb") as f:
            head = f.read(4096)
    except OSError:
        return True
    at = int.from_bytes(head[60:64], "little")
    return head[:2] != b"MZ" or head[at:at + 4] != b"PE\0\0" or head[at + 4:at + 6] == b"\x64\x86"


class Build:
    """One installed phoenix-<ver> folder. memo: what is remembered about it, changed here; save()
    writes it down (before and after the files change, so a cut run is known as ours)."""

    def __init__(self, folder, channel, runtime, map_dirs, memo, save, copies=None, can_start=None, find_map=mapapply.find_map):
        self.copy = copies and os.path.join(copies, f"{channel}-{os.path.basename(folder)}.json")
        self.folder, self.channel, self.runtime, self.map_dirs = folder, channel, runtime, map_dirs
        self.memo, self.save, self.find_map, self.can_start = memo, save, find_map, can_start
        self.name = os.path.basename(folder)
        self.number = self.name.removeprefix("phoenix-")
        self.names = []                 # BLOCKED: the files in the way
        self._map = self._sums = None

    # --- what is known without reading Discord's files

    def _patched_stamp(self):
        try:
            rec = inplace.load_record(self.folder)
        except inplace.InPlaceError:
            return None
        return rec and _stamp(self.folder, (inplace.RECORD_NAME, *rec["files"], *rec["added"]))

    def current(self, runtime_sha=None):
        """True when prepare() has nothing to do: patched by it, with this runtime, untouched since."""
        m = self.memo
        return bool(m.get("patched")) and m.get("runtime") == (runtime_sha or buildinfo.sha256_file(self.runtime)) \
            and m.get("stamp") is not None and m["stamp"] == self._patched_stamp()

    def known_stock(self):
        """True when make_stock() found it stock before, and no file has changed since."""
        was = self.memo.get("stock_stamp")
        return isinstance(was, dict) and bool(was) and was == _stamp(self.folder, was)

    def held(self):
        return bool(self.memo.get("refused")) or int(self.memo.get("undone") or 0) >= REPAIR_LIMIT

    def refuse(self, why):
        """This PC doesn't take the patched exe. Patching again would only break Discord again."""
        log.warning("in place: %s is left alone from now on: %s", self.name, why)
        self.memo["refused"] = why
        self.save()

    def worked_on(self):
        """Cinder's own notes say that it worked on this build: what is remembered, the record, or the
        second copy of it."""
        return bool(self.memo) or any(os.path.lexists(p) for p in (os.path.join(self.folder, inplace.RECORD_NAME), self.copy) if p)

    def untouched(self):
        """No sign that Cinder ever worked on this build. A file under one of Cinder's names is one
        too, although it can be another program's."""
        return not self.worked_on() and not any(os.path.lexists(os.path.join(self.folder, n)) for n in inplace.ADDED)

    def maybe_changed(self):
        """There are signs of Cinder, and the build's files aren't known to be Discord's own again."""
        return not self.untouched() and not self.known_stock()

    # --- a second copy of the unpatch record

    def _keep_copy(self):
        """After patching. Best effort: the record beside Discord's files is the one that is used."""
        if self.copy:
            try:
                with open(os.path.join(self.folder, inplace.RECORD_NAME), "rb") as f:
                    raw = f.read()
                os.makedirs(os.path.dirname(self.copy), exist_ok=True)
                with open(self.copy + ".new", "wb") as f:
                    f.write(raw)
                os.replace(self.copy + ".new", self.copy)
            except OSError as e:
                log.warning("in place: no second copy of the unpatch record: %s", e)

    def _recover(self):
        """Put the copy back when the record is gone or unreadable and the copy still fits."""
        try:
            with open(self.copy, "rb") as f:
                raw = f.read(inplace.MAX_RECORD_BYTES + 1)
            if inplace.recover_record(self.folder, raw):
                log.info("in place: %s: the unpatch record was lost; put the copy back", self.name)
        except (OSError, TypeError, inplace.InPlaceError) as e:
            log.debug("in place: no copy of the record used: %s", e)

    # --- checksums

    def signed_map(self, **kw):
        if self._map is None:
            expect = {"build": self.number, "platform": "win", "arch": "x64", "channel": self.channel}
            m, where, whys = self.find_map(expect, self.map_dirs, hosted=True, cache_dir=self.map_dirs[-1], **kw)
            for w in whys:
                log.info("in place: patch map refused: %s", w)
            self._map = (m, where)
        return self._map

    def checksums(self):
        """{rel: stock sha256} from Discord's installer.db (every file of the build), else from a
        signed map (the files Cinder changes): the one in the record, or one that is found; else {}."""
        if self._sums is None:
            self._sums = stock_hashes(os.path.dirname(self.folder), self.channel, self.number)
            if not self._sums:
                try:
                    rec = inplace.load_record(self.folder)
                    if rec and rec["discord"].get("build") == self.number:
                        self._sums = inplace.signed_stock(rec)
                except inplace.InPlaceError:
                    pass
            if not self._sums:
                m, _ = self.signed_map()
                self._sums = {rel: h["stock_sha256"] for rel, h in m["files"].items()} if m else {}
        return self._sums

    # --- the work

    def prepare(self):
        """(answer, why): patch the build where it needs it. See the module's docstring."""
        runtime_sha = buildinfo.sha256_file(self.runtime)
        if self.current(runtime_sha):
            return READY, ""
        self._recover()
        try:
            state = inplace.check(self.folder)["state"]
        except inplace.NeedsReinstall:
            state = "damaged record"
        except inplace.InPlaceError as e:
            return FAILED, str(e)
        if self.memo.get("patched") and state != "patched":
            # Whole when we left it, and not whole now: Discord's updater put its files back, or an
            # antivirus took ours. That is their right; twice is enough.
            self.memo["undone"] = int(self.memo.get("undone") or 0) + 1
            log.info("in place: %s was changed by something else (now: %s), %d of %d times",
                     self.name, state, self.memo["undone"], REPAIR_LIMIT)
            if not os.path.lexists(os.path.join(self.folder, buildinfo.app_exe(self.folder))):
                self.refuse("something on this PC, such as an antivirus, removed the changed Discord.exe")
            self._not_patched()
        if self.held():
            answer, why = self.make_stock()
            return (HELD, self.memo.get("refused") or "Discord's own files keep coming back") if answer == STOCK else (answer, why)
        if not _is_x64(os.path.join(self.folder, buildinfo.app_exe(self.folder))):
            answer, why = self.make_stock()
            return (NO_MAP, "Cinder can't patch this kind of Discord (not x64) in place") if answer == STOCK else (answer, why)
        m, where = self.signed_map()
        if m is None:
            answer, why = self.make_stock()
            return (NO_MAP, f"there is no signed patch map for Discord {self.number} yet") if answer == STOCK else (answer, why)

        with open(self.runtime, "rb") as f:
            add = {"vpcore.dll": f.read(),
                   "vp-symbols.json": json.dumps(mapapply.symbol_map(m, self.name), indent=2).encode()}
        self._not_patched()
        try:
            try:
                done = inplace.patch(self.folder, m, m["discord"], add=add)
            except inplace.OtherMap:        # a newer map for the same build
                inplace.restore(self.folder, self.checksums())
                done = inplace.patch(self.folder, m, m["discord"], add=add)
        except inplace.NotOurs as e:
            self.names = e.names
            return BLOCKED, str(e)
        except inplace.InPlaceError as e:
            return _answer(e), _why(e)
        refused = self.can_start and self.can_start(os.path.join(self.folder, buildinfo.app_exe(self.folder)))
        if refused:         # found out now, not when the user clicks Discord's own shortcut
            self.refuse(refused)
            answer, why = self.make_stock()
            return (HELD, refused) if answer == STOCK else (answer, why)
        self._keep_copy()
        self.memo.update(patched=True, runtime=runtime_sha, stamp=self._patched_stamp(),
                         added={n: [hashlib.sha256(b).hexdigest()] for n, b in add.items()},
                         map={"made": mapapply.made(m), "lacks": mapapply.not_looked_for(m)})
        self.save()
        log.info("in place: %s patched with %s (%s): %s", self.name, where, m.get("status"),
                 ", ".join(f"{k} {v}" for k, v in done.items()))
        return READY, ""

    def refresh(self, now=None):
        """A patched build whose signed map was made before this Cinder knew every function it looks
        for: look for a newer map every few hours. One that is found is cached, and the build counts
        as not ready, so the next prepare() with Discord closed puts it in. True when one was found."""
        used, now = self.memo.get("map") or {}, time.time() if now is None else now
        last = self.memo.get("map_checked")
        if not self.memo.get("patched") or not used.get("lacks") or \
                isinstance(last, (int, float)) and 0 <= now - last < mapapply.REFRESH_EVERY:
            return False
        self._map = None
        m, where = self.signed_map(deadline=mapapply.REFRESH_DEADLINE)
        found = m is not None and mapapply.supersedes(m, used.get("made") or 0, used["lacks"])
        if found:
            log.info("in place: %s has a refreshed patch map (%s): it goes in once Discord is closed", self.name, where)

        def change(memo):
            """Looking took a while, without the launcher's lock: another start may have patched the
            build or put it back meanwhile. Only what was learned here is written down."""
            memo["map_checked"] = int(now)
            if found and memo.get("map") == used:       # (still the older map, whoever patched it)
                memo.pop("stamp", None)
        change(self.memo)
        self.save(change)
        return found

    def _not_patched(self):
        self.memo["patched"] = False
        for k in ("stamp", "stock_stamp"):
            self.memo.pop(k, None)
        self.save()

    def make_stock(self):
        """(STOCK, "") when every file is Discord's own now, by Discord's checksums; else BUSY, BROKEN
        (fetch() can get the files) or FAILED, and why."""
        if self.known_stock():
            return STOCK, ""
        if self.memo.get("patched") or "stamp" in self.memo:
            self._not_patched()
        self._recover()
        sums, why = self.checksums(), None
        if not sums:
            return FAILED, "Discord's checksums for this build can't be read, so Cinder can't tell whether its files are stock"
        try:
            if inplace.load_record(self.folder) is not None:
                log.info("in place: %s: %s", self.name, inplace.restore(self.folder, sums))
        except inplace.NeedsReinstall as e:
            why = e.why
        except inplace.InPlaceError as e:
            log.warning("in place: %s can't be made stock: %s", self.name, e)
            return _answer(e), _why(e)
        before = _stamp(self.folder, sums)
        try:
            bad = inplace.not_stock(self.folder, sums)
        except inplace.InPlaceError as e:
            return _answer(e), _why(e)
        if bad:
            why = why or f"not Discord's own files: {', '.join(bad)}"
            log.warning("in place: %s: %s", self.name, why)
            return BROKEN, why
        self.memo["stock_stamp"] = before
        self.save()
        if self.copy:
            try:
                os.remove(self.copy)
            except OSError:
                pass
        return STOCK, ""

    def unload(self):
        """Take only Cinder's own files out: quick, and possible on a full disk. True when Discord
        starts without Cinder now, although its files may still be changed."""
        self._not_patched()
        try:
            inplace.unload(self.folder, self.checksums(), self.memo.get("added"))
            return True
        except inplace.InPlaceError as e:
            log.warning("in place: %s: %s", self.name, e)
        return not self.loads_cinder()

    def loads_cinder(self):
        """Whether Discord started from here now would load Cinder's runtime. Unsure counts as yes."""
        if not os.path.lexists(os.path.join(self.folder, "vpcore.dll")):
            return False
        exe = buildinfo.app_exe(self.folder)
        want = self.checksums().get(exe)
        try:
            return want is None or inplace._sha_or_none(os.path.join(self.folder, exe)) != want
        except inplace.InPlaceError:
            return True

    def without_cinder(self):
        """(what will start, why not better): STOCK; UNLOADED, without Cinder but with changed files;
        or AS_IT_IS, possibly with Cinder. For the message that goes with the start."""
        answer, why = self.make_stock()
        if answer == STOCK:
            return STOCK, ""
        return (UNLOADED if self.unload() else AS_IT_IS), why

    def set_aside(self):
        """Rename the files that BLOCKED named, after the user's yes. False when that failed."""
        try:
            log.info("in place: moved aside in %s: %s", self.name, inplace.set_aside(self.folder, self.names))
            return True
        except inplace.InPlaceError as e:
            log.warning("in place: %s", e)
            return False

    def fetch(self, opener=urllib.request.urlopen):
        """Get every file that isn't stock from Discord, check it against Discord's checksums, and put
        it in. (True, "") when the build is stock afterwards, else (False, why)."""
        try:
            sums = self.checksums()
            if not sums:
                return False, "Discord's checksums for this build can't be read: reinstall Discord"

            def members():
                url = package_url(self.channel, self.number, opener)
                log.info("in place: getting stock files from %s", url)
                with opener(urllib.request.Request(url, headers={"User-Agent": "Cinder"}), timeout=60) as r:
                    _from_discord(r, url)
                    yield from package_members(r)
            log.info("in place: %s: %s", self.name, inplace.put_stock(self.folder, sums, members(), self.memo.get("added")))
        except Exception as e:      # noqa: BLE001  (network, tar and brotli errors: brotli.error is its own class)
            return False, f"{type(e).__name__}: {e}"
        answer, why = self.make_stock()
        return answer == STOCK, why


def _why(e):
    """What is wrong, without inplace's advice to reinstall Discord: the launcher has its own way out."""
    return getattr(e, "why", str(e))


def _answer(e):
    return BUSY if isinstance(e, inplace.InUse) else BROKEN if isinstance(e, inplace.NeedsReinstall) else FAILED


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
    """A brotli stream as a readable file, for tarfile's stream mode. Unpacked piece by piece: never
    more than PIECE and what brotli keeps itself in memory, and never more than `limit` bytes in all,
    however small the input is."""

    PIECE = 1 << 20

    def __init__(self, src, limit=MAX_UNPACKED_BYTES):
        import brotli
        self.src, self.d, self.left = src, brotli.Decompressor(), limit
        self.buf, self.pos = b"", 0

    def read(self, n):
        out = []
        while n > 0:
            if self.pos == len(self.buf):
                b = self.src.read(1 << 18) if self.d.can_accept_more_data() and not self.d.is_finished() else b""
                self.buf, self.pos = self.d.process(b, output_buffer_limit=min(self.PIECE, self.left + 1)), 0
                if not b and not self.buf:
                    if not self.d.is_finished():
                        raise OSError("Discord's package ends early")
                    break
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


def _from_discord(r, asked):
    """OSError when a redirect led away from Discord's own addresses. (Every file is checked against
    its sha256 as well; this keeps Cinder from talking to anyone else.)"""
    at = r.geturl() if hasattr(r, "geturl") else asked
    if not (PACKAGE_HOST.match(at) or FEED_HOST.match(at)):
        raise OSError(f"the download was redirected away from Discord: {at}")


def package_url(channel, build, opener=urllib.request.urlopen):
    """Discord's full package of this build: the feed's when it is the latest, else the same path
    with this build's number (Discord keeps older ones). Every file taken from it is checked against
    its stock sha256, so the address needs no trust."""
    with opener(urllib.request.Request(FEED.format(channel), headers={"User-Agent": "Cinder"}), timeout=30) as r:
        _from_discord(r, FEED)
        full = json.loads(r.read(1 << 20))["full"]
    latest = ".".join(map(str, full["host_version"]))
    url = full["url"] if latest == build else full["url"].replace(f"/{latest}/", f"/{build}/")
    if not PACKAGE_HOST.match(url) or f"/{build}/" not in url:
        raise OSError(f"unexpected address for Discord's package: {url}")
    return url


def phoenix_folders(source):
    """Every phoenix-<ver> folder of this Discord, complete or not."""
    try:
        return [os.path.join(source, n) for n in os.listdir(source) if buildinfo.parse_version(n)]
    except OSError:
        return []


def discord_open(source, procs):
    """True while the app itself of any Phoenix build of this Discord runs (procs:
    updater.process_paths()). Not only the build about to be patched: a running older one checks the
    new build's signature before it restarts into it, so the new one stays stock until then. Helpers
    that outlive the app by a moment don't count (a file they hold is found to be in use), nor does
    the Electron app."""
    exes = {n.lower() for n in buildinfo.CHANNEL_EXES.values()}
    apps = [p for p in procs.values() if os.path.basename(p).lower() in exes]
    return any(runs_from(d, p) for d in phoenix_folders(source) for p in apps)


def runs_from(folder, program):
    """Whether program (as Windows reports a process: its real path) lies in folder, however folder is
    written: through a junction, a link or a short 8.3 name."""
    root = os.path.normcase(os.path.realpath(folder)) + os.sep
    if os.path.normcase(os.path.realpath(program)).startswith(root):
        return True
    try:
        return os.path.samefile(program, os.path.join(folder, os.path.basename(program)))
    except OSError:
        return False
