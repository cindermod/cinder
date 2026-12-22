"""Patch a Discord build in its own folder from a signed patch map, and undo it exactly
(docs/in-place.md, issue #173). Nothing uses this yet: the installers still patch a copy.

patch() writes an unpatch record (RECORD_NAME, inside the build folder) with everything needed to
rebuild the stock files: the original bytes of each edit, the original end of the file (the
Authenticode certificate) and both sha256s. restore() writes the stock files back and removes what
Cinder added. check() says what each file is now, by its sha256.

What keeps Discord startable whenever this stops, a power cut included:
- a file is never edited where it is: the new one is written beside it, checked by sha256, then
  renamed over it, so every file is always all stock or all patched;
- every new file is ready and checked, and the record is on disk and proven to give back the stock
  sha256, before the first rename;
- Discord's exe, the only file that loads Cinder, is patched last and restored first;
- a file that is neither stock nor patched is never touched: NeedsReinstall.
"Stock" is only ever claimed against checksums from outside the record (Discord's installer.db, or
the signed map): the record sits in a folder anyone can write to, so restore() needs them.
A file under one of Cinder's names is only replaced or deleted when a readable record has its sha256;
otherwise it stays, and the caller is told.
The sha256s say how far a run got, so running patch() or restore() again finishes it. One run at a
time per folder (_Run).

Files are streamed (Discord.exe is over 500 MB). Pure stdlib.
"""
import base64
import contextlib
import hashlib
import json
import os
import re
import secrets
import shutil
import stat
import tempfile

import buildinfo
import mapapply

FORMAT = 1
RECORD_NAME = "cinder-unpatch.json"
MAX_RECORD_BYTES = 16 << 20
ADDED = ("vpcore.dll", "vp-symbols.json")       # the only files Cinder ever adds or deletes
TMP_SUFFIX = ".cinder-new"
LOCK_HEAD = b'{"cinder-inplace": '          # how every version of Cinder starts its lock file; then its format
LOCK_BYTE = 1 << 30         # past anything the lock file holds: a locked byte can't be read on Windows
CHUNK = 1 << 20
SPARE_BYTES = 64 << 20      # free space to leave on top of the new files

_SHA = re.compile(r"[0-9a-f]{64}\Z")
_TOKEN = re.compile(r"[0-9a-f]{32}\Z")

STOCK, PATCHED, OTHER, MISSING = "stock", "patched", "other", "missing"


class InPlaceError(Exception):
    """Not done, and Discord's files are as they were unless the message says otherwise."""


class InUse(InPlaceError):
    """Discord runs, or another run is busy with the folder: nothing was changed, try again later."""


class OtherMap(InPlaceError):
    """Patched with another map: restore() it first."""


class NotOurs(InPlaceError):
    """Files under Cinder's names that aren't known to be Cinder's (names) are in the way. They stay;
    set_aside() moves them, when the user wants that."""

    def __init__(self, names, why):
        super().__init__(why)
        self.names = list(names)


class WrongBytes(InPlaceError):
    """A file, or what the record or map makes of it, isn't what it should be."""


class NeedsReinstall(InPlaceError):
    """A file can't be put back: it is neither stock nor what the record patched, or the record is
    unusable. Only Discord's own files help. str() is for the user: what is wrong, whether Discord
    still starts, and what to do. why is the first part alone, for a caller with another way out
    (put the files in from Discord's package) or a log."""

    def __init__(self, why, folder=None, exe_sha256s=(), damaged=False):
        self.why = why
        super().__init__(f"{why}. {_way_out(folder, exe_sha256s, damaged)}" if folder else why)


def _way_out(folder, exe_sha256s=(), damaged=False):
    """What is known about Discord still starting, and what to do. Only what was checked is claimed:
    that the exe has one of these sha256s. damaged: other files of Discord are known to be wrong."""
    name = buildinfo.app_exe(folder)
    try:
        have = _sha_or_none(os.path.join(folder, name))
    except InPlaceError as e:
        return f"{e}, so it can't tell whether Discord still starts. If it doesn't, reinstall Discord"
    if have is None:
        return f"{name} is missing, so Discord can't start: reinstall Discord"
    if have not in [h for h in exe_sha256s if h]:
        return "Cinder can't tell whether Discord still starts. If it doesn't, or to get its original files back, reinstall Discord"
    if damaged:
        return f"{name} itself is in order, but the other files may keep Discord from starting. To get them back, reinstall Discord"
    return f"{name} itself is in order, so Discord should still start. To get its original files back, reinstall Discord"


# --- one file: out = src[:cut] with the edits applied, then tail

def _transform(src, edits, cut, tail, out=None):
    """(sha256 of src, sha256 of the result). edits: [(offset, old, new)] inside src[:cut], sorted,
    not overlapping, old and new equally long; the old bytes must be there. Writes to `out` (a
    binary file) when given."""
    h_in, h_out = hashlib.sha256(), hashlib.sha256()
    todo, pos = list(edits), 0

    def emit(b):
        h_out.update(b)
        if out:
            out.write(b)

    with open(src, "rb") as f:
        while pos < cut:
            size = min(CHUNK, cut - pos)
            # an edit is never split over two chunks
            for off, old, _ in todo:
                if off >= pos + size:
                    break
                size = max(size, off + len(old) - pos)
            data = f.read(size)
            if len(data) != size:
                raise WrongBytes(f"{os.path.basename(src)}: the file is too short")
            h_in.update(data)
            data = bytearray(data)
            while todo and todo[0][0] < pos + size:
                off, old, new = todo.pop(0)
                i = off - pos
                if data[i:i + len(old)] != old:
                    raise WrongBytes(f"{os.path.basename(src)}: unexpected bytes at {off:#x}")
                data[i:i + len(old)] = new
            emit(data)
            pos += size
        while rest := f.read(CHUNK):
            h_in.update(rest)
    emit(tail)
    return h_in.hexdigest(), h_out.hexdigest()


def _check_edits(edits, cut, what):
    """The edits sorted by offset, or InPlaceError when _transform could not undo them."""
    edits, end = sorted(edits), 0
    for off, old, new in edits:
        if off < end or not old or len(old) != len(new) or off + len(old) > cut:
            raise InPlaceError(f"{what}: the edit at {off:#x} overlaps another, changes the size or is outside the file")
        end = off + len(old)
    return edits


def _forward(rel, edits, size):
    """(byte edits, cut, tail) that patch a stock file of `size` bytes as mapapply.apply_file does
    with these map edits."""
    cut, tail, changes, strip, append = size, b"", [], None, None
    try:
        for e in edits:
            kind = e.get("kind")
            if kind is None:
                changes.append((mapapply._int(e["offset"]), bytes.fromhex(e["old"]), bytes.fromhex(e["new"])))
            elif kind == "strip_cert" and strip is None:
                strip = e
                cut = mapapply._int(e["offset"])
                if e["file_size"] != size or not 0 < cut < size:
                    raise InPlaceError(f"{rel}: not the file size the map was made for")
            elif kind == "append_section" and append is None:
                append = e
            else:
                raise InPlaceError(f"{rel}: unknown or repeated edit {kind!r}")
        if append:
            body, off = bytes.fromhex(append["body"]), mapapply._int(append["offset"])
            if off < cut or off - cut > CHUNK or not len(body) <= append["raw_size"] <= CHUNK:
                raise InPlaceError(f"{rel}: the added section doesn't fit")
            tail = b"\0" * (off - cut) + body + b"\0" * (append["raw_size"] - len(body))
    except (KeyError, TypeError, ValueError) as e:
        raise InPlaceError(f"{rel}: malformed edit in the map ({type(e).__name__}: {e})") from e
    return _check_edits(changes, cut, rel), cut, tail


def _backward(rel, r):
    """(byte edits, cut, tail) that restore a patched file from its record entry."""
    try:
        cut, tail = r["cut"], base64.b64decode(r["stock_tail"], validate=True)
        edits = [(e["offset"], bytes.fromhex(e["patched"]), bytes.fromhex(e["stock"])) for e in r["edits"]]
        if type(cut) is not int or cut < 0 or not all(type(e[0]) is int and e[0] >= 0 for e in edits):
            raise ValueError("bad offset")
    except (KeyError, TypeError, ValueError) as e:
        raise InPlaceError(f"{rel}: malformed unpatch record ({type(e).__name__}: {e})") from e
    return _check_edits(edits, cut, rel), cut, tail


# --- files on disk

def _path(folder, rel):
    try:
        return mapapply._inside(folder, rel)
    except mapapply.MapError as e:
        raise InPlaceError(f"{rel}: {e}") from e


def _drop(path):
    with contextlib.suppress(FileNotFoundError), _held(path):
        os.remove(path)


@contextlib.contextmanager
def _held(path):
    """A rename or delete that Windows refuses: said as _need_unlocked says it, with the file's name."""
    try:
        yield
    except PermissionError as e:
        _need_unlocked([path])
        raise InPlaceError(f"Windows doesn't let Cinder replace {os.path.basename(path)} ({e.strerror or e})") from e


@contextlib.contextmanager
def _io(what):
    """OSErrors (a file in use, a full disk) as InPlaceError."""
    try:
        yield
    except OSError as e:
        raise InPlaceError(f"{what}: {e}") from e


def _sha_or_none(path):
    """The file's sha256, or None when there certainly is no file. One that can't be read is neither:
    InPlaceError, so nobody takes it for missing, for Cinder's or for in order."""
    try:
        return mapapply._sha256(path)
    except FileNotFoundError:
        return None
    except OSError as e:
        raise InPlaceError(f"Cinder can't read {os.path.basename(path)} ({e.strerror or e})") from e


def _read(path, limit=None):
    try:
        with open(path, "rb") as f:
            return f.read() if limit is None else f.read(limit)
    except FileNotFoundError:
        return None


def _rename(old, new):
    with _held(old):
        os.rename(old, new)


def _identity(st):
    return st.st_dev, st.st_ino


def _remove_if(path, identity):
    """Delete the file at path only if it is the very one that identity was taken from. True when
    that file is gone from there."""
    try:
        st = os.lstat(path)
        if stat.S_ISREG(st.st_mode) and _identity(st) == identity:
            os.remove(path)
        return True
    except FileNotFoundError:
        return True
    except OSError:
        return False


class _Run:
    """One run on one folder, with the unfinished files it makes.

    Two runs on one folder (the watcher and an uninstall) must not mix: the lock file is in the temp
    folder, not Discord's, and the system lets go of it when the process ends, however it ends.
    Unfinished files get a random name of this run and are created new, so a file that is already
    there is never written to. As soon as one exists, and before anything is written to it, the lock
    file gets its name and its identity (volume and file id). If this run is cut short, the next one
    removes a file only when both still fit: a name alone never makes a file Cinder's, however often
    a refused run is repeated."""

    def __init__(self, folder):
        self.folder = os.path.realpath(folder)
        self.token = secrets.token_hex(16)
        self.made = {}          # path: identity of its unfinished new version

    def __enter__(self):
        key = hashlib.sha256(os.path.normcase(self.folder).encode("utf-8", "surrogatepass")).hexdigest()[:24]
        path = os.path.join(tempfile.gettempdir(), f"cinder-inplace-{key}.lock")
        with _io("lock"):
            # the temp folder may be everyone's (not on Windows): no links, and only our own file
            fd = os.open(path, os.O_RDWR | os.O_CREAT | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0), 0o600)
            self.f = os.fdopen(fd, "r+b")
            st = os.fstat(fd)
            head = self.f.read(len(LOCK_HEAD) + 1).lstrip(b"\n")[:len(LOCK_HEAD)]
            # empty, ours, or ours after a power cut (its start only, or zeros); anything else stays
            if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or (hasattr(os, "getuid") and st.st_uid != os.getuid()) \
                    or not (LOCK_HEAD.startswith(head) or not head.strip(b"\0")):
                self.f.close()
                raise InPlaceError(f"{path} is not Cinder's lock file: move it away first")
        try:
            if os.name == "nt":
                import msvcrt
                self.f.seek(LOCK_BYTE)
                msvcrt.locking(self.f.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(self.f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as e:
            self.f.close()
            raise InUse("Cinder is already changing this Discord build") from e
        try:
            self._remove_leftovers()
        except BaseException:
            self.__exit__()
            raise
        return self

    def __exit__(self, *exc):
        if os.name == "nt":
            import msvcrt
            with contextlib.suppress(OSError):
                self.f.seek(LOCK_BYTE)
                msvcrt.locking(self.f.fileno(), msvcrt.LK_UNLCK, 1)
        self.f.close()

    def _note(self, path):
        """Add an unfinished file to the list, for the next run in case this one is cut short. Only
        ever added to: a power cut can spoil the last line, not what was noted before."""
        rel = os.path.relpath(path, self.folder).replace(os.sep, "/")
        line = json.dumps({"cinder-inplace": FORMAT, "folder": self.folder, "token": self.token, "file": rel, "id": self.made[path]})
        with _io("lock"):
            self.f.seek(0, os.SEEK_END)
            self.f.write(b"\n" + line.encode() + b"\n")
            self.f.flush()
            os.fsync(self.f.fileno())

    def _remove_leftovers(self):
        """The unfinished files of a run that was cut short. The list starts anew once they are gone."""
        with _io("lock"):
            self.f.seek(0)
            lines = self.f.read(1 << 20).split(b"\n")
        done = True
        for line in lines:
            try:
                note = json.loads(line)
                if note["cinder-inplace"] != FORMAT or note["folder"] != self.folder or not _TOKEN.match(note["token"]):
                    continue
                path, identity = _path(self.folder, note["file"]) + f".{note['token']}{TMP_SUFFIX}", tuple(note["id"])
            except (ValueError, KeyError, TypeError, AttributeError, RecursionError, InPlaceError):
                continue
            done = _remove_if(path, identity) and done
        if done:
            with _io("lock"):
                self.f.seek(0)
                self.f.truncate()

    def new(self, path):
        return f"{path}.{self.token}{TMP_SUFFIX}"

    def write(self, path, write):
        """Make the new version of path through write(f), flushed to the disk."""
        with open(self.new(path), "xb") as f:
            self.made[path] = _identity(os.fstat(f.fileno()))
            self._note(path)
            result = write(f)
            f.flush()
            os.fsync(f.fileno())
        return result

    def put(self, path, replace=True):
        """The finished new version becomes path, in one rename. replace=False: only when there is no
        file at path."""
        if _identity(os.lstat(self.new(path))) != self.made[path]:
            raise WrongBytes(f"{os.path.basename(path)}: its new version was replaced by another file")
        with _held(path):
            if replace:
                os.replace(self.new(path), path)
            elif os.name == "nt":
                os.rename(self.new(path), path)     # refuses an existing file
            else:
                os.link(self.new(path), path)       # refuses an existing file
                os.remove(self.new(path))
        del self.made[path]

    def write_bytes(self, path, data, replace=True):
        self.write(path, lambda f: f.write(data))
        self.put(path, replace)

    def clean_one(self, path):
        if path in self.made and _remove_if(self.new(path), self.made[path]):
            del self.made[path]

    def clean(self):
        for path in list(self.made):
            self.clean_one(path)

    def prepare(self, path, change, want_in, want_out):
        """Write the changed copy of path. Both sha256s must be the expected ones."""
        def write(f):
            got_in, got_out = _transform(path, *change, out=f)
            if got_in != want_in:
                raise WrongBytes(f"{os.path.basename(path)}: changed while it was read")
            if got_out != want_out:
                raise WrongBytes(f"{os.path.basename(path)}: the result has the wrong sha256")
        self.write(path, write)
        # not its times: a stock file that comes back must never look like the patched one
        shutil.copymode(path, self.new(path))


def clean(folder):
    """Remove the unfinished files of a run that was cut short. patch() and restore() do it too."""
    with _Run(folder):
        pass


def _need_room(folder, sizes):
    free = shutil.disk_usage(folder).free
    if free < sum(sizes) + SPARE_BYTES:
        raise InPlaceError(f"not enough free disk space: {(sum(sizes) + SPARE_BYTES) >> 20} MB needed, {free >> 20} MB free")


def _need_unlocked(paths):
    """Windows refuses to open a running exe or a loaded DLL for writing: say so before any change. Say
    it too when closing Discord wouldn't help."""
    for p in paths:
        name = os.path.basename(p)
        try:
            if not os.lstat(p).st_mode & stat.S_IWRITE:
                raise InPlaceError(f"{name} is read-only: turn that off in its properties, then try again")
            with open(p, "r+b"):
                pass
        except FileNotFoundError:
            pass                # one of Cinder's files that isn't there yet
        except OSError as e:
            if _no_right(p):
                raise InPlaceError(f"Windows doesn't let Cinder change {name}: this user has no right to") from e
            raise InUse(f"{name} is in use or can't be written; close Discord first ({e.strerror or e})") from e


def _need_readable(paths):
    """What can't be read can't be compared: found out before any change."""
    for p in paths:
        try:
            with open(p, "rb") as f:
                f.read(1)
        except FileNotFoundError:
            pass
        except OSError as e:
            raise InPlaceError(f"Cinder can't read {os.path.basename(p)} ({e.strerror or e})") from e


def _no_right(path):
    """Whether opening path for writing fails for lack of rights and not because it is in use: Python's
    own open() gives the same error for both."""
    if os.name != "nt":
        return True
    import _winapi
    try:
        _winapi.CloseHandle(_winapi.CreateFile(path, _winapi.GENERIC_WRITE, 0, 0, _winapi.OPEN_EXISTING, 0, 0))
    except OSError as e:
        return e.winerror == 5      # ERROR_ACCESS_DENIED; a running exe gives ERROR_SHARING_VIOLATION
    return False


# --- the record

def load_record(folder):
    """The build folder's unpatch record, or None when there is none. NeedsReinstall when it is
    damaged or of a format this Cinder doesn't know."""
    try:
        raw = _read(os.path.join(folder, RECORD_NAME), MAX_RECORD_BYTES + 1)
    except OSError as e:
        raise InPlaceError(f"Cinder can't read {RECORD_NAME} ({e.strerror or e})") from e
    return None if raw is None else _parse_record(raw, folder)


def _parse_record(raw, folder=None):
    def sha(x):
        if not isinstance(x, str) or not _SHA.match(x):
            raise ValueError(f"bad sha256 {x!r}")
    try:
        if len(raw) > MAX_RECORD_BYTES:
            raise ValueError("too big")
        rec = json.loads(raw.decode("utf-8"))
        if rec["format"] != FORMAT:
            raise ValueError(f"unknown format {rec['format']!r}")
        if not isinstance(rec["discord"], dict) or not isinstance(rec["files"], dict) or not isinstance(rec["added"], dict):
            raise ValueError("malformed")
        if not rec["files"]:
            raise ValueError("no files")
        seen = {RECORD_NAME.casefold()}
        for rel, r in rec["files"].items():
            mapapply._parts(rel)
            sha(r["stock_sha256"])
            sha(r["patched_sha256"])
            _backward(rel, r)
        for n, shas in rec["added"].items():
            if n not in ADDED or not isinstance(shas, list) or not shas:
                raise ValueError(f"bad added file {n!r}")
            for x in shas:
                sha(x)
        for n in (*rec["files"], *rec["added"]):
            if n.casefold() in seen:
                raise ValueError(f"{n!r} is listed twice")
            seen.add(n.casefold())
    except (KeyError, TypeError, AttributeError, ValueError, RecursionError, InPlaceError, mapapply.MapError) as e:
        raise NeedsReinstall(f"Cinder's record of how to undo its changes to Discord ({RECORD_NAME}) can't be read", folder) from e
    return rec


def signed_stock(rec, pubkey=None):
    """{rel: stock sha256} from the signed map in a record, or {}: Cinder's signature vouches for them,
    so they count although the record itself proves nothing. For a restore without Discord's
    installer.db and without the network."""
    m = rec.get("map")
    if not isinstance(m, dict) or m.get("discord") != rec["discord"] or \
            not mapapply.check_signature(m, mapapply.default_pubkey() if pubkey is None else pubkey):
        return {}
    try:
        return {rel: h["stock_sha256"].lower() for rel, h in m["files"].items()}
    except (KeyError, TypeError, AttributeError):
        return {}


def recover_record(folder, copy):
    """Put a second copy of the record (bytes, kept outside Discord's folder) in place of one that is
    gone or can't be read. Only when it fits: it names a file that is patched just as it says. An
    unreadable record is moved aside, not deleted. True when it was put back."""
    with _Run(folder) as run:
        try:
            if load_record(folder) is not None:
                return False
            damaged = False
        except NeedsReinstall:
            damaged = True
        try:
            rec = _parse_record(copy or b"")
        except NeedsReinstall:
            return False
        if PATCHED not in [_state_of(_path(folder, rel), r["stock_sha256"], r["patched_sha256"]) for rel, r in rec["files"].items()]:
            return False
        path = os.path.join(folder, RECORD_NAME)
        with _io(f"putting {RECORD_NAME} back"):
            if damaged:
                _rename(path, f"{path}.damaged-{run.token[:8]}")
            run.write_bytes(path, copy, replace=False)
        return True


def _state_of(path, stock, patched):
    got = _sha_or_none(path)
    return MISSING if got is None else STOCK if got == stock else PATCHED if got == patched else OTHER


def check(folder, record=None):
    """{"state", "files": {rel: "stock" | "patched" | "other" | "missing"}} for a build folder, by its
    record: enough to decide what to do next, but no proof. Whoever tells the user that Discord is
    stock compares the files with Discord's own checksums.
    state: "no record" (never patched, or Discord put a fresh copy there); "stock" (also after
    Discord's own repair put its files back: an unpatched install, not an error); "patched"
    (Cinder's added files are there too); "mixed" (a run was cut short, or Discord repaired some
    files: patch() or restore() again); "broken" (a file is neither: reinstall stock Discord)."""
    rec = record or load_record(folder)
    if rec is None:
        return {"state": "no record", "files": {}}
    files = {rel: _state_of(_path(folder, rel), r["stock_sha256"], r["patched_sha256"])
             for rel, r in rec["files"].items()}
    kinds = set(files.values())
    if kinds & {OTHER, MISSING}:
        state = "broken"
    elif kinds == {PATCHED}:
        state = "patched" if all(_sha_or_none(_path(folder, n)) == shas[0] for n, shas in rec["added"].items()) else "mixed"
    else:
        state = "stock" if kinds == {STOCK} else "mixed"
    return {"state": state, "files": files}


def _same_files(rec, files):
    return {rel: (r["stock_sha256"], r["patched_sha256"]) for rel, r in rec["files"].items()} == \
           {rel: (h["stock_sha256"], h["patched_sha256"]) for rel, h in files.items()}


# --- patch and restore

def _checked_edits(m, expect, add, pubkey):
    """{rel: [edits]} of the files the map changes, after every check that needs no Discord files."""
    try:
        mapapply.check_map(m, expect, pubkey)
    except mapapply.MapError as e:
        raise InPlaceError(f"patch map refused: {e}") from e
    if not mapapply._exact(expect):
        raise InPlaceError("the installed Discord's build, platform, arch and channel must all be known")
    edits, listed = {}, m["files"]
    for e in m.get("edits", []):
        edits.setdefault(e["file"], []).append(e)
    if set(edits) - set(listed):
        raise InPlaceError(f"edits for files the map doesn't list: {sorted(set(edits) - set(listed))}")
    if not edits:
        raise InPlaceError("the map changes no files")
    for rel, h in listed.items():
        if not isinstance(h.get("stock_sha256"), str) or not isinstance(h.get("patched_sha256"), str):
            raise InPlaceError(f"{rel}: no sha256 in the map")
        if (rel in edits) == (h["stock_sha256"] == h["patched_sha256"]):
            raise InPlaceError(f"{rel}: the map's sha256s and edits disagree")
    _discords_names(listed)
    for n in add:
        if n not in ADDED:
            raise InPlaceError(f"{n}: not a name for a file of Cinder's")
    return edits


def patch(folder, m, expect, add=None, pubkey=None):
    """Patch the build in `folder` with the signed map m (mapapply.check_map against `expect`).

    add: {file name: bytes}, Cinder's own files for the folder (vpcore.dll, vp-symbols.json).
    Returns {rel: "patched" | "already patched"}. InPlaceError when it can't be done: the files are
    then as before, or stock when an earlier run had left the folder half patched; the message says
    so when even that failed. A folder that an earlier run left half patched is finished."""
    add = dict(add or {})
    edits = _checked_edits(m, expect, add, pubkey)
    with _Run(folder) as run:
        return _patch(run, folder, m, edits, add)


def _patch(run, folder, m, edits, add):
    listed = m["files"]
    # Discord's exe last: it gets the section that loads Cinder
    files = {rel: listed[rel] for rel in sorted(edits, key=lambda r: any(e.get("kind") == "append_section" for e in edits[r]))}
    state = {rel: _state_of(_path(folder, rel), h["stock_sha256"], h["patched_sha256"]) for rel, h in listed.items()}
    exe = listed.get(buildinfo.app_exe(folder)) or {}
    exe_ok = [exe.get("stock_sha256"), exe.get("patched_sha256")]
    try:
        old, damaged = load_record(folder), False
    except NeedsReinstall as e:
        if set(state.values()) != {STOCK}:
            raise NeedsReinstall(e.why, folder, exe_ok) from e
        old, damaged = None, True       # Discord put its files back beside it: nothing left to undo
    if old is None or not _same_files(old, files):
        # patched by another map (another Cinder), or by this one without its record
        if old is not None and check(folder, old)["state"] != "stock":
            raise OtherMap("this build is already patched differently: restore it first")
        if any(state[rel] == PATCHED for rel in files):
            raise NeedsReinstall(f"Discord is patched, but Cinder's record of how to undo that ({RECORD_NAME}) is missing", folder, exe_ok)
    bad = [rel for rel, s in state.items() if s in (OTHER, MISSING)]
    if bad:
        raise NeedsReinstall(f"These files of Discord are neither its own nor Cinder's: {', '.join(bad)}", folder, exe_ok,
                             any(rel != buildinfo.app_exe(folder) for rel in bad))

    # Cinder's own files: what is there now must be ours (by sha256) to be replaced
    known = dict(old["added"]) if old else {}
    added, new, strangers = dict(known), {}, []
    for n, data in add.items():
        want, have = hashlib.sha256(data).hexdigest(), _sha_or_none(_path(folder, n))
        if have not in (None, want) and have not in known.get(n, ()):
            strangers.append(n)
        added[n] = [want] + ([have] if have not in (None, want) else [])
        if have != want:
            new[n] = data
    if strangers:
        raise NotOurs(strangers, f"{', '.join(strangers)}: Cinder can't tell whether this is its own file, because the unpatch "
                                 "record is damaged" if damaged else
                                 f"{', '.join(strangers)}: a file that isn't Cinder's is already there")
    todo = [rel for rel in files if state[rel] == STOCK]
    if not todo and not new:
        return {rel: "already patched" for rel in files}

    paths = {rel: _path(folder, rel) for rel in files}
    own = {n: _path(folder, n) for n in new}
    record = os.path.join(folder, RECORD_NAME)
    in_use = [*paths.values(), *own.values(), record]
    started, moved, before, old_record = False, None, {}, None
    try:
        with _io("patching"):
            _need_unlocked(in_use)
            _need_room(folder, [os.path.getsize(paths[rel]) for rel in todo] + [len(b) for b in new.values()])
            entries = {rel: old["files"][rel] for rel in files if rel not in todo}
            for rel in todo:
                h, size = files[rel], os.path.getsize(paths[rel])
                change = _forward(rel, edits[rel], size)
                run.prepare(paths[rel], change, h["stock_sha256"], h["patched_sha256"])
                entries[rel] = entry = _entry(paths[rel], change, h)
                # the proof: the record gives back the stock file from the patched one
                if _transform(run.new(paths[rel]), *_backward(rel, entry)) != (h["patched_sha256"], h["stock_sha256"]):
                    raise InPlaceError(f"{rel}: the unpatch record doesn't give back the stock file")
            for rel in files if todo else ():       # done by an earlier run: is its record still good?
                if rel not in todo:
                    h = files[rel]
                    try:
                        good = _transform(paths[rel], *_backward(rel, entries[rel])) == (h["patched_sha256"], h["stock_sha256"])
                    except WrongBytes:
                        good = False
                    if not good:
                        raise NeedsReinstall(f"Cinder's record can't give back Discord's own {rel}", folder, exe_ok)
            for n, data in new.items():
                run.write(own[n], lambda f, data=data: f.write(data))
            rec = {"format": FORMAT, "discord": m["discord"], "map": m,
                   "files": {rel: entries[rel] for rel in files}, "added": dict(sorted(added.items()))}
            raw = json.dumps(rec, indent=1).encode()
            _parse_record(raw)          # never one that couldn't be read back
            old_record = _read(record)
            _need_unlocked(in_use)      # again: preparing takes a while, and Discord may have started
            if damaged:                 # kept, in case it says something to somebody
                moved = f"{record}.damaged-{run.token[:8]}"
                _rename(record, moved)
            run.write_bytes(record, raw, replace=not damaged)
            started = True
            for n in new:
                was = _read(own[n])
                if was is not None and hashlib.sha256(was).hexdigest() not in added[n]:
                    raise NotOurs([n], f"{n}: a file that isn't Cinder's is already there")
                run.put(own[n], replace=was is not None)
                before[n] = was
            for rel in todo:
                run.put(paths[rel])
    except InPlaceError as e:
        run.clean()
        try:
            if started and todo:
                _restore(run, folder, rec, {rel: h["stock_sha256"] for rel, h in listed.items()})
            elif started:       # Discord was patched all along: Cinder's own files go back, then their record
                with _io("putting Cinder's files back"):
                    for n, data in before.items():
                        if _sha_or_none(own[n]) != added[n][0]:
                            continue        # not the one put there just now
                        _drop(own[n]) if data is None else run.write_bytes(own[n], data)
                    run.write_bytes(record, old_record)
            if moved:
                with _io(f"putting {RECORD_NAME} back"):
                    if not os.path.lexists(record):
                        _rename(moved, record)
        except NeedsReinstall:
            raise
        except InPlaceError as e2:
            raise InPlaceError(f"{e}; putting the files back failed too ({e2}): run it again") from e
        finally:
            run.clean()
        raise
    return {rel: "patched" if rel in todo else "already patched" for rel in files}


def _entry(path, change, h):
    """The record entry that undoes `change` on the stock file at path."""
    edits, cut, _ = change
    with open(path, "rb") as f:
        f.seek(cut)
        tail = f.read()
    return {"stock_sha256": h["stock_sha256"], "patched_sha256": h["patched_sha256"], "cut": cut,
            "stock_tail": base64.b64encode(tail).decode(),
            "edits": [{"offset": off, "stock": old.hex(), "patched": new.hex()} for off, old, new in edits]}


def _discords_names(*names):
    """InPlaceError when Discord itself has a file under a name Cinder uses, in any spelling: it is
    Discord's then, whatever a record says."""
    ours = {n.casefold() for n in (*ADDED, RECORD_NAME)}
    taken = sorted({n for ns in names for n in ns if n.casefold() in ours})
    if taken:
        raise InPlaceError(f"Discord has a file of its own named {', '.join(taken)}, which Cinder uses too: nothing was changed")


def not_stock(folder, stock):
    """The files of {rel: sha256} that aren't stock: the only way to say that a build is."""
    return [rel for rel, h in stock.items() if _sha_or_none(_path(folder, rel)) != h.lower()]


def restore(folder, stock=None, pubkey=None):
    """Put the stock files back, then remove Cinder's added files and the record.

    stock: {rel: sha256} of this build's stock files from Discord's installer.db; without it, the
    signed map in the record has those of the files Cinder changed (signed_stock). Without a checksum for each file the record names, nothing is done. It returns
    only after every file in stock has its checksum, whether the record names it or not: {rel:
    "restored" | "already stock"}, and {name: "kept: not Cinder's"} for a file under one of Cinder's
    names that isn't what the record says Cinder put there. A file that can't be made stock is left
    alone: the others are restored all the same, so Discord no longer loads Cinder, the record stays,
    and NeedsReinstall names it."""
    stock = {rel: h.lower() for rel, h in (stock or {}).items()}
    _discords_names(stock)
    with _Run(folder) as run:
        rec = load_record(folder)
        if rec is not None:
            return _restore(run, folder, rec, stock or signed_stock(rec, pubkey))
        if not stock:
            raise NeedsReinstall("There is no checksum from Discord to tell whether its files are its own", folder)
        bad = not_stock(folder, stock)
        if bad:
            raise NeedsReinstall(f"These files of Discord aren't its own, and Cinder's record of how to undo that ({RECORD_NAME}) "
                                 f"is missing: {', '.join(bad)}", folder, [stock.get(buildinfo.app_exe(folder))], True)
        return {rel: "already stock" for rel in stock}


def _restore(run, folder, rec, stock):
    _discords_names(stock)
    exe = rec["files"].get(buildinfo.app_exe(folder)) or {}
    exe_ok = [stock.get(buildinfo.app_exe(folder)), exe.get("patched_sha256")]
    for rel, r in rec["files"].items():
        if stock.get(rel) != r["stock_sha256"]:
            raise NeedsReinstall(f"Cinder's record has another checksum for {rel} than Discord" if rel in stock else
                                 f"There is no checksum from Discord to compare Cinder's record of {rel} with", folder, exe_ok)
    state = check(folder, rec)["files"]
    bad = [rel for rel, s in state.items() if s in (OTHER, MISSING)]
    # the other way round: Discord's exe first, so nothing loads Cinder while the rest goes back
    todo = [rel for rel in reversed(rec["files"]) if state[rel] == PATCHED]
    paths = {rel: _path(folder, rel) for rel in rec["files"]}
    own = {n: _path(folder, n) for n in rec["added"]}
    in_use = [*paths.values(), *own.values(), os.path.join(folder, RECORD_NAME)]
    _need_readable([*(_path(folder, rel) for rel in stock), *own.values()])
    moved, kept = 0, []
    try:
        with _io("restoring"):
            _need_unlocked(in_use)
            _need_room(folder, [os.path.getsize(paths[rel]) for rel in todo])
            for rel in list(todo):
                r = rec["files"][rel]
                try:
                    run.prepare(paths[rel], _backward(rel, r), r["patched_sha256"], r["stock_sha256"])
                except WrongBytes:      # a damaged record: this file stays as it is
                    run.clean_one(paths[rel])
                    todo.remove(rel)
                    bad.append(rel)
            _need_unlocked(in_use)
            for rel in todo:
                run.put(paths[rel])
                moved += 1
            for n, shas in rec["added"].items():
                have = _sha_or_none(own[n])
                if have in shas:
                    _drop(own[n])
                    moved += 1
                elif have is not None:
                    kept.append(n)
            # also what the record doesn't name: only this makes it a success
            bad += [rel for rel in not_stock(folder, stock) if rel not in bad]
            if not bad:
                _drop(os.path.join(folder, RECORD_NAME))
    except InPlaceError as e:
        run.clean()
        if moved:
            raise InPlaceError(f"{e} (only partly restored: run it again)") from e
        raise
    if bad:
        raise NeedsReinstall(f"Cinder can't put these files of Discord back: {', '.join(bad)}. The others are Discord's own again",
                             folder, exe_ok, any(rel != buildinfo.app_exe(folder) for rel in bad))
    return {**{rel: "restored" if rel in todo else "already stock" for rel in stock},
            **{n: "kept: not Cinder's" for n in kept}}


def _is_ours(folder, name, rec, known):
    """Whether the file under one of Cinder's names has a sha256 that the record, or the caller's own
    memory of what it put there, gives for it."""
    have = _sha_or_none(_path(folder, name))
    return have is not None and any(have in ((d or {}).get(name) or ()) for d in (rec and rec["added"], known))


def put_stock(folder, stock, members, known=None):
    """The way out of NeedsReinstall: put Discord's own files in from its official package.

    stock: {rel: sha256} of the build's files, from outside the record (Discord's installer.db).
    members: (rel, binary file) pairs, read once, in any order; only files that aren't stock yet are
    taken, and only when their sha256 is the stock one. Nothing is changed unless every such file was
    in members. known: {name: [sha256]} of Cinder's own files, when the caller knows them although the
    record is gone. Returns {rel: "replaced"}, and {name: "kept: ..."} for files under Cinder's names that
    can't be told to be its own: Discord never loads them, now that its exe is stock."""
    _discords_names(stock)
    with _Run(folder) as run:
        try:
            rec = load_record(folder)
        except NeedsReinstall:
            rec = None
        bad = set(not_stock(folder, stock))
        ready = set()
        # as in a restore: what loads Cinder goes first
        order = sorted(bad, key=lambda rel: ("/" in rel, not rel.lower().endswith(".exe"), rel))
        try:
            with _io("putting stock files back"):
                # what goes away afterwards too: a held one is found out before the first change
                own = [n for n in ADDED if _is_ours(folder, n, rec, known)] + ([RECORD_NAME] if rec else [])
                in_use = [_path(folder, rel) for rel in (*bad, *own)]
                _need_unlocked(in_use)
                for rel, src in members if bad else ():
                    if rel not in bad or rel in ready:
                        continue
                    os.makedirs(os.path.dirname(_path(folder, rel)), exist_ok=True)

                    def write(f, src=src):
                        h = hashlib.sha256()
                        while b := src.read(CHUNK):
                            h.update(b)
                            f.write(b)
                        return h.hexdigest()
                    if run.write(_path(folder, rel), write) != stock[rel].lower():
                        raise WrongBytes(f"{rel}: Discord's package has another file than this build")
                    ready.add(rel)
                    if ready == bad:
                        break
                if ready != bad:
                    raise InPlaceError(f"not in Discord's package: {', '.join(sorted(bad - ready))}")
                _need_unlocked(in_use)
                for rel in order:
                    run.put(_path(folder, rel))
                kept = {}
                for n in ADDED:
                    if _is_ours(folder, n, rec, known):
                        _drop(_path(folder, n))
                    elif os.path.lexists(_path(folder, n)):
                        kept[n] = "kept: Cinder can't tell whether it is its own"
                if rec:
                    _drop(os.path.join(folder, RECORD_NAME))
                elif os.path.lexists(os.path.join(folder, RECORD_NAME)):
                    kept[RECORD_NAME] = "kept: unreadable"
        finally:
            run.clean()
    return {**{rel: "replaced" for rel in order}, **kept}


def unload(folder, stock=(), known=None):
    """The last resort when restore() can't be done, for example on a full disk: take only Cinder's
    own files out, which needs no space. Discord's patched exe then starts without Cinder. The record
    stays, so restore() can finish later. NotOurs when a file under one of Cinder's names is left.
    stock: the names of Discord's own files, if known: none of them is ever taken for Cinder's.
    known: as in put_stock()."""
    _discords_names(stock)
    with _Run(folder):
        try:
            rec, why = load_record(folder), f"Cinder's record ({RECORD_NAME}) is missing"
        except NeedsReinstall as e:
            rec, why = None, e.why
        with _io("removing Cinder's files"):
            _discords_names(signed_stock(rec) if rec else ())
            mine = [_path(folder, n) for n in ADDED if _is_ours(folder, n, rec, known)]
            _need_unlocked(mine)
            for p in mine:
                _drop(p)
        left = [n for n in ADDED if os.path.lexists(_path(folder, n))]
        if left:
            raise NotOurs(left, f"{', '.join(left)}: Cinder can't tell whether this is its own file"
                          f"{'' if rec else ', because ' + why[0].lower() + why[1:]}, so it stays. {_way_out(folder)}")


def set_aside(folder, names):
    """Rename files under Cinder's own names (NotOurs.names) so that Cinder can put its own there:
    only when the user said so. {name: its new name}; the content is never touched."""
    out = {}
    with _Run(folder) as run, _io("moving a file"):
        for n in names:
            if n in ADDED and os.path.lexists(_path(folder, n)):
                out[n] = f"{n}.not-cinder-{run.token[:8]}"
                _rename(_path(folder, n), _path(folder, n) + f".not-cinder-{run.token[:8]}")
    return out
