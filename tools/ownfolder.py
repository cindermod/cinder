"""Writing files and cleaning up after oneself without ever touching somebody else's.

The rules (tests: tools/test_ownfolder.py):
- Every step writes into a brand-new folder with a name nobody else has (Made). What it writes is put
  in that folder's journal as it happens: from what this process itself opens, copies, moves and
  makes there, never from looking at what lies in the folder.
- Cleaning up deletes exactly the files in the journal, each only while it is the same file, unchanged
  (size, time and the file system's own number for it), and then the folders it made, if they are
  empty. Anything else stays, and so does whatever can't be proven to be ours, such as a file that was
  being written when the machine went off. Those are reported.
- Links and junctions are never followed, and that is looked at again right before each delete.
- A folder is the tool's own (OwnFolder) only when it made it or found it empty; others are refused
  before a byte is written, and some places always are.
- Files that belong together are replaced together, or not at all (replace_all).
- One process at a time (Lock), held by the system: it can't go stale, and it ends with the process.
"""
import contextlib
import json
import os
import re
import stat
import sys
import tempfile
import threading
import time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WINDOWS = os.name == "nt"
MARKER = ".cinder-maps.json"
MARK = {"kind": "cinder-allmaps", "format": 1,
        "about": "This folder belongs to Cinder's tools/allmaps.py. It deletes only files it has written down."}
JOURNAL = "made.jsonl"           # in each folder a step made: a header, then one line for each thing written


class NotOurs(Exception):
    """The folder can't be used, or something in it isn't what the tool made; str(e) says it."""


class Locked(Exception):
    """Another process is at work here."""


def is_link(path):
    """Whether path itself is a symlink, a junction or another kind of redirection."""
    try:
        st = os.lstat(path)
    except (FileNotFoundError, NotADirectoryError):
        return False
    return stat.S_ISLNK(st.st_mode) or bool(getattr(st, "st_file_attributes", 0) & 0x400)    # REPARSE_POINT


def _norm(path):
    return os.path.normcase(os.path.realpath(path))


def _within(path, folder):
    """Whether path is folder or inside it (both _norm'ed)."""
    return path == folder or path.startswith(folder.rstrip(os.sep) + os.sep)


def really_in(path, folder):
    """Whether path is where it seems to be: in folder (a real path), and no link on the way or itself."""
    here = os.path.normcase(path)
    return not is_link(path) and os.path.normcase(os.path.realpath(path)) == here and _within(here, os.path.normcase(folder))


def fingerprint(path):
    """[size, time, the file system's number for the file] of a regular file, else None. A copy of a
    file has another number, and so has one that was put in its place."""
    try:
        st = os.lstat(path)
    except OSError:
        return None
    return [st.st_size, st.st_mtime_ns, st.st_ino] if stat.S_ISREG(st.st_mode) and not is_link(path) else None


def read_json(path):
    """The JSON object in path, or {}."""
    try:
        with open(path, encoding="utf-8") as f:
            got = json.load(f)
    except (OSError, ValueError, RecursionError):
        return {}
    return got if isinstance(got, dict) else {}


# --- the lock

class Lock:
    """with Lock(path): one process at a time. The system holds it for as long as the process lives,
    so a run that takes days keeps it and one that dies doesn't. The file itself stays."""

    def __init__(self, path):
        if is_link(path) or os.path.isdir(path):
            raise NotOurs(f"{path} is a link or a folder, not a lock file")
        self.fd = os.open(path, os.O_RDWR | os.O_CREAT | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0), 0o644)
        try:
            if WINDOWS:
                import msvcrt
                os.lseek(self.fd, 1 << 20, os.SEEK_SET)       # a byte past the end: the file stays readable
                msvcrt.locking(self.fd, msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            os.close(self.fd)
            self.fd = None
            raise Locked(f"{path} is held by another run") from None

    def release(self):
        if self.fd is not None:
            os.close(self.fd)                                 # which lets go of it
            self.fd = None

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.release()


# --- replacing files people keep

def _staged(path, data):
    """A finished new file next to path with data in it, read back. Returns its name."""
    tmp = os.path.join(os.path.dirname(path), f".new-{os.urandom(8).hex()}")
    try:
        with open(tmp, "xb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        with open(tmp, "rb") as f:
            if f.read() != data:
                raise OSError(f"{path}: the new file reads back differently")
    except BaseException:
        with contextlib.suppress(OSError):
            os.remove(tmp)
        raise
    return tmp


def write_text(path, text):
    """A finished file or nothing. A link at path is replaced, not followed."""
    replace_all({path: text})


def _old_name(path, folder):
    """A name in folder that nothing has yet, for a copy of path."""
    base, ends = os.path.basename(path), ".debug.jsonc"
    base, ends = (base[:-len(ends)], ends) if base.endswith(ends) else os.path.splitext(base)
    stamp, n = time.strftime("%Y%m%d-%H%M%S"), 0
    while os.path.lexists(name := os.path.join(folder, f"{base}.{stamp}{f'-{n}' if n else ''}{ends}")):
        n += 1
    return name


def replace_all(files, copies=None, keep=lambda path: True):
    """Write files, {path: text}, all of them or none.

    Every new file is complete on the disk before the first one takes its place, so a full disk
    changes nothing. When a step after that fails, the ones done are put back. With copies (a
    folder), what a file said before is kept there, for the paths keep() says; a copy gets its name
    only when it is complete."""
    old, new, kept, done = {}, {}, [], []
    try:
        for path, text in files.items():
            if os.path.isdir(path):
                raise NotOurs(f"{path} is a folder: nothing is written there")
            data = text.encode("utf-8")
            if not is_link(path) and os.path.lexists(path):
                with open(path, "rb") as f:
                    before = f.read()
                if before == data:
                    continue
                old[path] = _staged(path, before)
            new[path] = _staged(path, data)
        for path in old if copies else ():
            if keep(path):
                with open(old[path], "rb") as f:
                    kept.append(_staged(os.path.join(copies, "x"), f.read()))
                name = _old_name(path, copies)
                os.rename(kept[-1], name)
                kept[-1] = name
        for path in list(new):
            os.replace(new[path], path)
            del new[path]
            done.append(path)
    except BaseException:
        for path in reversed(done):
            if path in old:
                os.replace(old.pop(path), path)
            else:
                os.remove(path)
        for copy in kept:                              # nothing was replaced, so no copy is needed
            with contextlib.suppress(OSError):
                os.remove(copy)
        raise
    finally:
        for tmp in [*new.values(), *old.values()]:
            with contextlib.suppress(OSError):
                os.remove(tmp)


# --- the folders steps write into

_REL = re.compile(r"[^/\\:\x00-\x1f]+")


def _safe(rel):
    return isinstance(rel, str) and all(_REL.fullmatch(p) and p not in (".", "..") for p in rel.split("/"))


def _is_print(v):
    return isinstance(v, list) and len(v) == 3 and all(isinstance(n, int) and not isinstance(n, bool) for n in v)


_recording = []                  # the Made folders that write down what this process does now
_hooked, _hook_is_on = threading.Lock(), []
_inside = threading.local()
_WRITES = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND


def _hook(event, args):
    """Python's audit hook: called before this process opens, copies, moves, makes or removes a file."""
    if not _recording or event not in _EVENTS or getattr(_inside, "on", False):
        return
    _inside.on = True
    try:
        for made in list(_recording):
            _EVENTS[event](made, args)
    except Exception:                                 # noqa: BLE001  (then it isn't written down, and stays)
        pass
    finally:
        _inside.on = False


def _on_open(made, args):
    path, mode, flags = args[:3]
    if isinstance(mode, str) and set(mode) & set("wax+") or mode is None and isinstance(flags, int) and flags & _WRITES:
        made._writes(path)
    else:
        made._settle()


_EVENTS = {
    "open": _on_open,
    "_winapi.CopyFile2": lambda made, args: made._writes(args[1]),
    "shutil.copyfile": lambda made, args: made._writes(args[1]),
    "os.mkdir": lambda made, args: made._makes(args[0]),
    "os.rename": lambda made, args: made._moves(args[0], args[1]),
    "os.remove": lambda made, args: made._removes(args[0]),
    "os.rmdir": lambda made, args: made._removes(args[0]),
}


class Made:
    """A folder one step made, with its journal. about: what it is for ({"for": "job", ...})."""

    def __init__(self, path, about):
        self.path, self.about = path, about
        self.files, self.dirs = {}, set()             # {relative path: fingerprint, or None: not known yet}
        self._seen, self._write_down = {}, None

    # --- making and finding them

    @classmethod
    def new(cls, parent, name, **about):
        """A new folder <parent>/<name>-<random>. parent: a real folder of the caller's."""
        if not os.path.isdir(parent) or not really_in(parent, parent):
            raise NotOurs(f"{parent} is a link or not a folder: nothing is made there")
        path = os.path.join(parent, f"{name}-{os.urandom(6).hex()}")
        os.mkdir(path)                                # fails when there is one, so it is new
        made = cls(path, about)
        header = {"kind": "cinder-made", "format": 1, "folder": os.path.basename(path), "number": os.lstat(path).st_ino, "about": about}
        with open(os.path.join(path, JOURNAL), "x", encoding="utf-8", newline="\n") as f:
            f.write(json.dumps(header) + "\n")
        return made

    @classmethod
    def load(cls, path):
        """The folder at path if a step of this tool made it: its journal is whole and names this very
        folder (a renamed or copied one isn't it). Else None."""
        journal = os.path.join(path, JOURNAL)
        if is_link(path) or not fingerprint(journal):
            return None
        try:
            with open(journal, encoding="utf-8") as f:
                text = f.read()
            lines = [json.loads(line) for line in text.split("\n")[:-1]]      # the last one may be cut off
            head = lines[0]
            if head["kind"] != "cinder-made" or head["format"] != 1 or not isinstance(head["about"], dict) or \
                    head["folder"] != os.path.basename(path) or head["number"] != os.lstat(path).st_ino:
                return None
            made = cls(path, head["about"])
            for line in lines[1:]:
                made._replay(line)
        except (OSError, ValueError, LookupError, TypeError, AttributeError, RecursionError):
            return None
        return made

    def _replay(self, line):
        what, rel = line["did"], line["path"]
        if not _safe(rel):
            raise ValueError
        if what == "file" and (line["is"] is None or _is_print(line["is"])):
            self.files[rel] = line["is"]
        elif what == "dir":
            self.dirs.add(rel)
        elif what == "gone":
            self._forget(rel)
        elif what == "moved" and _safe(line["to"]):
            self._rename(rel, line["to"])
        elif what != "done":
            raise ValueError
        self.about["done"] = self.about.get("done", False) or what == "done"

    # --- writing down what this process does

    @contextlib.contextmanager
    def recording(self):
        """Write down every file this process writes in the folder while the block runs. What other
        programs write there has to be named with wrote()."""
        with _hooked:
            if not _hook_is_on:
                sys.addaudithook(_hook)               # for good: Python can't take one back
                _hook_is_on.append(True)
        with open(os.path.join(self.path, JOURNAL), "a", encoding="utf-8", newline="\n") as f:
            self._write_down = f
            _recording.append(self)
            try:
                yield self
            finally:
                _recording.remove(self)
                self._settle(end=True)
                self._write_down = None

    def _line(self, did, rel, **more):
        self._write_down.write(json.dumps({"did": did, "path": rel} | more) + "\n")
        self._write_down.flush()

    def _rel(self, path):
        """path relative to the folder, or None when it is somewhere else, the journal, or behind a link."""
        if isinstance(path, (bytes, os.PathLike)):
            path = os.fsdecode(path)
        if not isinstance(path, str):
            return None
        full = os.path.abspath(path)
        base = self.path + os.sep
        if os.path.normcase(full[:len(base)]) != os.path.normcase(base):
            return None
        rel = full[len(base):].replace(os.sep, "/")
        return rel if _safe(rel) and rel != JOURNAL and really_in(os.path.dirname(full), self.path) else None

    def _full(self, rel):
        return os.path.join(self.path, *rel.split("/"))

    def _writes(self, path):
        self._settle()
        rel = self._rel(path)
        if rel is None:
            return
        full = self._full(rel)
        if os.path.lexists(full) and (rel not in self.files or self.files[rel] is not None and fingerprint(full) != self.files[rel]):
            return                                    # it was there before us, or isn't ours any more
        self.files[rel] = None
        self._seen.pop(rel, None)
        self._line("file", rel, **{"is": None})

    def _settle(self, end=False):
        """Fingerprint the files this process has finished: at the end all of them, before that the ones
        that haven't changed for two seconds. From then on a change is somebody else's."""
        for rel in [r for r, seen in self.files.items() if seen is None]:
            now = fingerprint(self._full(rel))
            if now is None:
                if end:
                    self._forget(rel)
                    self._line("gone", rel)
            elif end or now == self._seen.get(rel) and time.time_ns() - now[1] > 2_000_000_000:
                self.files[rel] = now
                self._line("file", rel, **{"is": now})
            else:
                self._seen[rel] = now

    def _makes(self, path):
        rel = self._rel(path)
        if rel is not None and not os.path.lexists(self._full(rel)):
            self.dirs.add(rel)
            self._line("dir", rel)

    def _moves(self, a, b):
        a, b = self._rel(a), self._rel(b)
        if a and b and (a in self.files or a in self.dirs):
            self._rename(a, b)
            self._line("moved", a, to=b)

    def _removes(self, path):
        rel = self._rel(path)
        if rel in self.files or rel in self.dirs:
            self._forget(rel)
            self._line("gone", rel)

    def _forget(self, rel):
        self.files.pop(rel, None)
        self.dirs.discard(rel)
        self._seen.pop(rel, None)

    def _rename(self, a, b):
        def moved(rel):
            return b + rel[len(a):] if rel == a or rel.startswith(a + "/") else rel
        self.files = {moved(r): seen for r, seen in self.files.items()}
        self.dirs = {moved(r) for r in self.dirs}

    def finished(self):
        """The files written so far are whole: from now on a change to one is somebody else's."""
        self._settle(end=True)

    def wrote(self, *rels):
        """Files that a program this process has just run wrote here, at the paths it was told."""
        for rel in rels:
            now = fingerprint(self._full(rel))
            if now and rel not in self.files and really_in(self._full(rel), self.path):
                self.files[rel] = now
                self._line("file", rel, **{"is": now})

    def done(self):
        """Write down that the step ended well: what is in the folder is whole."""
        self.about["done"] = True
        with open(os.path.join(self.path, JOURNAL), "a", encoding="utf-8", newline="\n") as f:
            f.write(json.dumps({"did": "done", "path": "-"}) + "\n")

    def prove(self, rel, whole):
        """Take the file at rel as ours when its bytes are the first ones of `whole`, a file that was just
        checked: nothing is lost with it. For a download that was cut off with the machine."""
        path, before = self._full(rel), fingerprint(self._full(rel))
        if rel not in self.files or not before or not really_in(path, self.path):
            return
        with open(path, "rb") as a, open(whole, "rb") as b:
            while chunk := a.read(1 << 20):
                if chunk != b.read(len(chunk)):
                    return
        if fingerprint(path) == before:
            self.files[rel] = before
            with open(os.path.join(self.path, JOURNAL), "a", encoding="utf-8", newline="\n") as f:
                f.write(json.dumps({"did": "file", "path": rel, "is": before}) + "\n")

    # --- using and deleting

    def unchanged(self, rel):
        """Whether the file at rel is the one this tool wrote."""
        return self.files.get(rel) is not None and really_in(self._full(rel), self.path) \
            and fingerprint(self._full(rel)) == self.files[rel]

    def _delete(self, rel):
        if self.unchanged(rel):
            with contextlib.suppress(OSError):
                os.remove(self._full(rel))

    def drop(self):
        """Delete what the journal has and is unchanged, then the empty folders. Returns what is left,
        [relative path]; with anything left, it stays with its folders and the journal."""
        now = Made.load(self.path) if really_in(self.path, os.path.dirname(self.path)) else None
        if now is None:
            return ["."]
        self.files, self.dirs = now.files, now.dirs   # other processes of ours may have added some
        for rel in self.files:
            self._delete(rel)
        for rel in sorted(self.dirs, key=lambda r: r.count("/"), reverse=True):
            if really_in(self._full(rel), self.path):
                with contextlib.suppress(OSError):
                    os.rmdir(self._full(rel))         # only ever takes an empty one
        left = [e.name for e in os.scandir(self.path) if e.name != JOURNAL]
        if not left and not is_link(os.path.join(self.path, JOURNAL)):
            with contextlib.suppress(OSError):
                os.remove(os.path.join(self.path, JOURNAL))
                os.rmdir(self.path)
        return sorted(left)


def made_in(parent, **about):
    """The Made folders in parent whose about has all of these, in the order of their names."""
    out = []
    if os.path.isdir(parent) and really_in(parent, parent):
        for fn in sorted(os.listdir(parent)):
            made = Made.load(os.path.join(parent, fn))
            if made and all(made.about.get(k) == v for k, v in about.items()):
                out.append(made)
    return out


# --- a folder of one's own

def _protected():
    """(folders that are refused with everything in them, folders that are only refused themselves)."""
    home, env = os.path.expanduser("~"), os.environ.get
    deep, alone = [REPO], [home, tempfile.gettempdir()]
    if WINDOWS:
        deep += [env(k) for k in ("SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData")]
        for base in filter(None, (env("LOCALAPPDATA"), env("APPDATA"))):
            alone.append(base)
            deep += [os.path.join(base, n) for n in ("Discord", "DiscordPTB", "DiscordCanary", "DiscordDevelopment", "Cinder")]
    else:
        deep += ["/bin", "/boot", "/dev", "/etc", "/lib", "/lib64", "/proc", "/sbin", "/sys", "/usr", "/Applications", "/System",
                 "/Library"]
        config = [env("XDG_CONFIG_HOME") or os.path.join(home, ".config"),
                  env("XDG_DATA_HOME") or os.path.join(home, ".local", "share"),
                  env("XDG_CACHE_HOME") or os.path.join(home, ".cache"), os.path.join(home, "Library", "Application Support")]
        alone += config
        deep += [os.path.join(base, n) for base in config
                 for n in ("discord", "discordptb", "discordcanary", "Discord", "cinder", "Cinder")]
        deep.append(os.path.join(home, "Applications"))
    return [_norm(p) for p in deep if p], [_norm(p) for p in alone if p]


def refused(path):
    """Why this folder (its real path) must not be used, or ""."""
    real = _norm(path)
    if os.path.dirname(real) == real:
        return "it is the root of a drive"
    deep, alone = _protected()
    for p in deep:
        if _within(real, p):
            return f"it is in {p}, which isn't this tool's to use"
        if _within(p, real):
            return f"{p} is inside it"
    if any(_within(p, real) for p in alone):
        return "it is a folder that holds other things too"
    return ""


class OwnFolder:
    """path: where the tool keeps its things. parts: the names of its subfolders ("work" is one)."""

    def __init__(self, path, parts=("work",)):
        self.path, self.parts = os.path.realpath(path), tuple(parts)
        why = refused(self.path)
        if why:
            raise NotOurs(f"{self.path} can't be used: {why}. Give a folder of its own, such as "
                          f"{os.path.join(os.path.expanduser('~'), 'cinder-maps')}.")
        self.work = os.path.join(self.path, "work")
        self.exists = False
        if os.path.lexists(self.path):
            if not os.path.isdir(self.path):
                raise NotOurs(f"{self.path} is not a folder.")
            self.exists = self._marked()
            if self.exists:
                self.check()
            elif os.listdir(self.path):
                raise NotOurs(f"{self.path} has files in it that this tool didn't make, so it stays as it is. Give a new "
                              f"folder, such as {os.path.join(self.path, 'cinder-maps')}.")

    def _marked(self):
        path = os.path.join(self.path, MARKER)
        return not is_link(path) and read_json(path).get("kind") == MARK["kind"]

    def check(self):
        """NotOurs when one of the subfolders is a link now, or something else than a folder."""
        for d in (os.path.join(self.path, p) for p in self.parts):
            if os.path.lexists(d) and (not os.path.isdir(d) or not really_in(d, self.path)):
                raise NotOurs(f"{d} is a link or not a folder: nothing is done here.")

    def make(self):
        """Create what isn't there: the folder with its marker first, then its parts."""
        os.makedirs(self.path, exist_ok=True)
        if not self._marked():
            if os.listdir(self.path):                  # somebody was quicker
                raise NotOurs(f"{self.path} isn't empty any more: nothing is done here.")
            write_text(os.path.join(self.path, MARKER), json.dumps(MARK, indent=1) + "\n")
        self.check()
        for p in self.parts:
            os.makedirs(os.path.join(self.path, p), exist_ok=True)
        self.check()
        self.exists = True


if __name__ == "__main__":
    print(refused(sys.argv[1]) or "fine")
