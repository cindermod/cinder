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
The sha256s say how far a run got, so running patch() or restore() again finishes it. One run at a
time per folder (_only_one).

Files are streamed (Discord.exe is over 500 MB). Pure stdlib.
"""
import base64
import contextlib
import hashlib
import json
import os
import shutil
import tempfile

import mapapply

FORMAT = 1
RECORD_NAME = "cinder-unpatch.json"
MAX_RECORD_BYTES = 16 << 20
TMP_SUFFIX = ".cinder-new"
CHUNK = 1 << 20
SPARE_BYTES = 64 << 20      # free space to leave on top of the new files

STOCK, PATCHED, OTHER, MISSING = "stock", "patched", "other", "missing"


class InPlaceError(Exception):
    """Not done, and Discord's files are as they were unless the message says otherwise."""


class InUse(InPlaceError):
    """Discord runs, or another run is busy with the folder: nothing was changed, try again later."""


class OtherMap(InPlaceError):
    """Patched with another map: restore() it first."""


class NeedsReinstall(InPlaceError):
    """A file can't be put back: it is neither stock nor what the record patched, or the record is
    unusable. Only a stock reinstall helps."""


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
                raise InPlaceError(f"{os.path.basename(src)}: the file is too short")
            h_in.update(data)
            data = bytearray(data)
            while todo and todo[0][0] < pos + size:
                off, old, new = todo.pop(0)
                i = off - pos
                if data[i:i + len(old)] != old:
                    raise InPlaceError(f"{os.path.basename(src)}: unexpected bytes at {off:#x}")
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
        if not isinstance(cut, int) or cut < 0 or not all(isinstance(e[0], int) and e[0] >= 0 for e in edits):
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
    with contextlib.suppress(FileNotFoundError):
        os.remove(path)


@contextlib.contextmanager
def _io(what):
    """OSErrors (a file in use, a full disk) as InPlaceError."""
    try:
        yield
    except OSError as e:
        raise InPlaceError(f"{what}: {e}") from e


def _write_new(path, write):
    """Write path + TMP_SUFFIX through write(f), flushed to the disk; removed again on failure."""
    tmp = path + TMP_SUFFIX
    try:
        with open(tmp, "wb") as f:
            result = write(f)
            f.flush()
            os.fsync(f.fileno())
        return result
    except BaseException:
        with contextlib.suppress(OSError):
            _drop(tmp)
        raise


def _put(path):
    """The finished path + TMP_SUFFIX becomes path (one rename)."""
    os.replace(path + TMP_SUFFIX, path)


def _write_bytes(path, data):
    _write_new(path, lambda f: f.write(data))
    try:
        _put(path)
    except OSError:
        with contextlib.suppress(OSError):
            _drop(path + TMP_SUFFIX)
        raise


def _sha_or_none(path):
    """The file's sha256, or None when there is no file."""
    try:
        return mapapply._sha256(path)
    except FileNotFoundError:
        return None
    except OSError as e:
        raise InPlaceError(f"{os.path.basename(path)}: {e}") from e


@contextlib.contextmanager
def _only_one(folder):
    """Two runs on one folder (the watcher and an uninstall) must not mix. The lock file is in the
    temp folder, not Discord's; the system lets go of it when the process ends, however it ends."""
    key = hashlib.sha256(os.path.normcase(os.path.realpath(folder)).encode("utf-8", "surrogatepass")).hexdigest()[:24]
    with _io("lock"):
        f = open(os.path.join(tempfile.gettempdir(), f"cinder-inplace-{key}.lock"), "a+b")
    with f:
        try:
            if os.name == "nt":
                import msvcrt
                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as e:
            raise InUse("Cinder is already changing this Discord build") from e
        yield


def clean(folder):
    """Remove the unfinished files a stopped run left behind (they are never in use by Discord)."""
    for root, dirs, names in os.walk(folder):
        dirs[:] = [d for d in dirs if not getattr(os.path, "isjunction", os.path.islink)(os.path.join(root, d))]
        for n in names:
            if n.endswith(TMP_SUFFIX):
                with contextlib.suppress(OSError):
                    os.remove(os.path.join(root, n))


def _prepare(path, change, want_in, want_out):
    """Write the changed copy of path beside it. Both sha256s must be the expected ones."""
    def write(f):
        got_in, got_out = _transform(path, *change, out=f)
        if got_in != want_in:
            raise InPlaceError(f"{os.path.basename(path)}: changed while it was read")
        if got_out != want_out:
            raise InPlaceError(f"{os.path.basename(path)}: the result has the wrong sha256")
    _write_new(path, write)
    shutil.copystat(path, path + TMP_SUFFIX)


def _need_room(folder, sizes):
    free = shutil.disk_usage(folder).free
    if free < sum(sizes) + SPARE_BYTES:
        raise InPlaceError(f"not enough free disk space: {(sum(sizes) + SPARE_BYTES) >> 20} MB needed, {free >> 20} MB free")


def _need_unlocked(paths):
    """Windows refuses to open a running exe or a loaded DLL for writing: say so before any change."""
    for p in paths:
        try:
            with open(p, "r+b"):
                pass
        except FileNotFoundError:
            pass                # one of Cinder's files that isn't there yet
        except OSError as e:
            raise InUse(f"{os.path.basename(p)} is in use or can't be written; close Discord first ({e})") from e


# --- the record

def load_record(folder):
    """The build folder's unpatch record, or None when there is none. NeedsReinstall when it is
    damaged or of a format this Cinder doesn't know."""
    path = os.path.join(folder, RECORD_NAME)
    try:
        with open(path, "rb") as f:
            raw = f.read(MAX_RECORD_BYTES + 1)
    except FileNotFoundError:
        return None
    except OSError as e:
        raise InPlaceError(f"{RECORD_NAME}: {e}") from e
    try:
        if len(raw) > MAX_RECORD_BYTES:
            raise ValueError("too big")
        rec = json.loads(raw.decode("utf-8"))
        if rec["format"] != FORMAT:
            raise ValueError(f"unknown format {rec['format']!r}")
        if not isinstance(rec["discord"], dict) or not rec["files"]:
            raise ValueError("no files")
        for rel, r in rec["files"].items():
            mapapply._parts(rel)
            if not all(isinstance(r[k], str) for k in ("stock_sha256", "patched_sha256")):
                raise ValueError("no sha256")
            _backward(rel, r)
        theirs = {rel.casefold() for rel in rec["files"]}
        for n, shas in rec["added"].items():
            if len(mapapply._parts(n)) != 1 or n.casefold() in theirs or not shas or not all(isinstance(x, str) for x in shas):
                raise ValueError(f"bad added file {n!r}")
    except (KeyError, TypeError, AttributeError, ValueError, RecursionError, mapapply.MapError) as e:
        raise NeedsReinstall(f"{RECORD_NAME} is not a usable unpatch record ({type(e).__name__}: {e})") from e
    return rec


def _state_of(path, stock, patched):
    got = _sha_or_none(path)
    return MISSING if got is None else STOCK if got == stock else PATCHED if got == patched else OTHER


def check(folder, record=None):
    """{"state", "files": {rel: "stock" | "patched" | "other" | "missing"}} for a build folder.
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
    names = {RECORD_NAME.casefold()} | {rel.casefold() for rel in listed}
    for n in add:
        if "/" in n or n.casefold() in names:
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
    for n in add:
        _path(folder, n)
    with _only_one(folder):
        return _patch(folder, m, edits, add)


def _patch(folder, m, edits, add):
    listed = m["files"]
    # Discord's exe last: it gets the section that loads Cinder
    files = {rel: listed[rel] for rel in sorted(edits, key=lambda r: any(e.get("kind") == "append_section" for e in edits[r]))}
    state = {rel: _state_of(_path(folder, rel), h["stock_sha256"], h["patched_sha256"]) for rel, h in listed.items()}
    try:
        old, unusable = load_record(folder), False
    except NeedsReinstall:
        if set(state.values()) != {STOCK}:
            raise
        old, unusable = None, True      # Discord put its files back beside it: nothing left to undo
    if old is None or not _same_files(old, files):
        # patched by another map (another Cinder), or by this one without its record
        if old is not None and check(folder, old)["state"] != "stock":
            raise OtherMap("this build is already patched differently: restore it first")
        if any(state[rel] == PATCHED for rel in files):
            raise NeedsReinstall("Discord is patched, but its unpatch record is missing")
    bad = [rel for rel, s in state.items() if s in (OTHER, MISSING)]
    if bad:
        raise NeedsReinstall(f"not this build's stock files: {', '.join(bad)}")

    # Cinder's own files: what is there now must be ours (by sha256) to be replaced
    known = dict(old["added"]) if old else {}
    added, new = dict(known), {}
    for n, data in add.items():
        want, have = hashlib.sha256(data).hexdigest(), _sha_or_none(_path(folder, n))
        if have not in (None, want) and have not in known.get(n, ()) and not unusable:
            raise InPlaceError(f"{n}: a file that isn't Cinder's is already there")
        added[n] = [want] + ([have] if have not in (None, want) else [])
        if have != want:
            new[n] = data
    todo = [rel for rel in files if state[rel] == STOCK]
    clean(folder)
    if not todo and not new:
        return {rel: "already patched" for rel in files}

    paths = {rel: _path(folder, rel) for rel in files}
    own = {n: _path(folder, n) for n in new}
    in_use = [*paths.values(), *own.values()]
    rec, before = None, {}
    try:
        with _io("patching"):
            _need_unlocked(in_use)
            _need_room(folder, [os.path.getsize(paths[rel]) for rel in todo] + [len(b) for b in new.values()])
            entries = {rel: old["files"][rel] for rel in files if rel not in todo}
            for rel in todo:
                h, size = files[rel], os.path.getsize(paths[rel])
                change = _forward(rel, edits[rel], size)
                _prepare(paths[rel], change, h["stock_sha256"], h["patched_sha256"])
                entries[rel] = entry = _entry(paths[rel], change, h)
                # the proof: the record gives back the stock file from the patched one
                if _transform(paths[rel] + TMP_SUFFIX, *_backward(rel, entry)) != (h["patched_sha256"], h["stock_sha256"]):
                    raise InPlaceError(f"{rel}: the unpatch record doesn't give back the stock file")
            for n, data in new.items():
                _write_new(own[n], lambda f, data=data: f.write(data))
            _need_unlocked(in_use)      # again: preparing takes a while, and Discord may have started
            for n in new:
                if _sha_or_none(own[n]) not in (None, *added[n]) and not unusable:
                    raise InPlaceError(f"{n}: a file that isn't Cinder's is already there")
            todo_rec = {"format": FORMAT, "discord": m["discord"],
                        "map_sha256": hashlib.sha256(mapapply.signing_bytes(m)).hexdigest(),
                        "files": {rel: entries[rel] for rel in files}, "added": dict(sorted(added.items()))}
            _write_bytes(os.path.join(folder, RECORD_NAME), json.dumps(todo_rec, indent=1).encode())
            rec = todo_rec
            for n in new:
                was = _read(own[n])
                _put(own[n])
                before[n] = was
            for rel in todo:
                _put(paths[rel])
    except InPlaceError as e:
        clean(folder)
        if rec is None:
            raise
        try:
            if todo:
                _restore(folder, rec)
            else:       # Discord was patched all along: only Cinder's own files go back
                with _io("putting Cinder's files back"):
                    for n, data in before.items():
                        _drop(own[n]) if data is None else _write_bytes(own[n], data)
        except NeedsReinstall:
            raise
        except InPlaceError as e2:
            raise InPlaceError(f"{e}; putting the files back failed too ({e2}): run it again") from e
        raise
    return {rel: "patched" if rel in todo else "already patched" for rel in files}


def _read(path):
    try:
        with open(path, "rb") as f:
            return f.read()
    except FileNotFoundError:
        return None


def _entry(path, change, h):
    """The record entry that undoes `change` on the stock file at path."""
    edits, cut, _ = change
    with open(path, "rb") as f:
        f.seek(cut)
        tail = f.read()
    return {"stock_sha256": h["stock_sha256"], "patched_sha256": h["patched_sha256"], "cut": cut,
            "stock_tail": base64.b64encode(tail).decode(),
            "edits": [{"offset": off, "stock": old.hex(), "patched": new.hex()} for off, old, new in edits]}


def restore(folder, stock=None):
    """Put the stock files back, then remove Cinder's added files and the record.

    stock: {rel: sha256} from another source (Discord's installer.db), which the record must agree
    with. Returns {rel: "restored" | "already stock"}. A file that is neither stock nor patched is
    left alone: the others are restored all the same, so Discord no longer loads Cinder, and then
    NeedsReinstall names it."""
    with _only_one(folder):
        rec = load_record(folder)
        if rec is None:
            raise InPlaceError(f"no {RECORD_NAME} in {folder}")
        for rel, r in rec["files"].items():
            want = (stock or {}).get(rel)
            if want is not None and want.lower() != r["stock_sha256"]:
                raise NeedsReinstall(f"{rel}: the unpatch record is for another build")
        return _restore(folder, rec)


def _restore(folder, rec):
    state = check(folder, rec)["files"]
    bad = [rel for rel, s in state.items() if s in (OTHER, MISSING)]
    # the other way round: Discord's exe first, so nothing loads Cinder while the rest goes back
    todo = [rel for rel in reversed(rec["files"]) if state[rel] == PATCHED]
    paths = {rel: _path(folder, rel) for rel in rec["files"]}
    own = {n: _path(folder, n) for n in rec["added"]}
    in_use = [*paths.values(), *own.values()]
    clean(folder)
    moved = 0
    try:
        with _io("restoring"):
            _need_unlocked(in_use)
            _need_room(folder, [os.path.getsize(paths[rel]) for rel in todo])
            for rel in todo:
                r = rec["files"][rel]
                _prepare(paths[rel], _backward(rel, r), r["patched_sha256"], r["stock_sha256"])
            _need_unlocked(in_use)
            for rel in todo:
                _put(paths[rel])
                moved += 1
            for n, shas in rec["added"].items():
                if _sha_or_none(own[n]) in shas:        # another program's file under this name stays
                    _drop(own[n])
                    moved += 1
            if not bad:
                _drop(os.path.join(folder, RECORD_NAME))
    except InPlaceError as e:
        clean(folder)
        if moved:
            raise InPlaceError(f"{e} (only partly restored: run it again)") from e
        raise
    if bad:
        raise NeedsReinstall(f"neither stock nor patched by Cinder: {', '.join(bad)} (the other files are stock again)")
    return {rel: "restored" if state[rel] == PATCHED else "already stock" for rel in rec["files"]}


def put_stock(folder, stock, members, own=None):
    """The way out of NeedsReinstall: put Discord's own files in from its official package.

    stock: {rel: sha256} of the files that must be stock (from Discord's installer.db, or a record).
    members: (rel, binary file) pairs, read once, in any order; only files that aren't stock yet are
    taken, and only when their sha256 is the stock one. own: {name: [sha256] or None for any} of
    Cinder's added files when there is no usable record. Nothing is changed unless every such file was in members.
    Returns the files replaced."""
    with _only_one(folder):
        try:
            rec = load_record(folder)
        except NeedsReinstall:
            rec = None
        own = dict(rec["added"] if rec else own or {})
        clean(folder)
        bad = {rel for rel, h in stock.items() if _sha_or_none(_path(folder, rel)) != h}
        ready = set()
        # as in a restore: what loads Cinder goes first
        order = sorted(bad, key=lambda rel: ("/" in rel, not rel.lower().endswith(".exe"), rel))
        try:
            with _io("putting stock files back"):
                _need_unlocked(_path(folder, rel) for rel in bad)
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
                    if _write_new(_path(folder, rel), write) != stock[rel]:
                        raise InPlaceError(f"{rel}: Discord's package has another file than this build")
                    ready.add(rel)
                    if ready == bad:
                        break
                if ready != bad:
                    raise InPlaceError(f"not in Discord's package: {', '.join(sorted(bad - ready))}")
                _need_unlocked(_path(folder, rel) for rel in bad)
                for rel in order:
                    _put(_path(folder, rel))
                for n, shas in own.items():
                    if shas is None or _sha_or_none(_path(folder, n)) in shas:
                        _drop(_path(folder, n))
                _drop(os.path.join(folder, RECORD_NAME))
        except BaseException:
            clean(folder)
            raise
    return order
