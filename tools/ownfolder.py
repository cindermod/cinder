"""Writing files without ever touching somebody else's (tests: tools/test_ownfolder.py).

The rule: nothing is deleted on the way.
- Every run writes into a brand-new folder of its own with a random name (new_run) and leaves it there.
- What a run unpacks is large, so it is emptied when it isn't needed any more: through the handle that
  has been open since the file was created (Unpacked). Whatever is at its path by then doesn't matter.
- clean() lists the run folders, and deletes whole ones after somebody said yes. A run folder is one
  whose marker has the folder's own random name.
- A file people keep is never overwritten: the old one is moved aside first, as it is (put).
- A folder is the tool's own (OwnFolder) only when it made it or found it empty. Links are refused.
- One process at a time (Lock), held by the system: it can't go stale, and it ends with the process.
"""
import argparse
import contextlib
import json
import os
import re
import shutil
import stat
import sys
import tempfile
import time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WINDOWS = os.name == "nt"
MARKER = ".cinder-maps.json"
MARK = {"kind": "cinder-allmaps", "format": 1,
        "about": "This folder belongs to Cinder's tools/allmaps.py."}
RUN_MARKER = "cinder-run.json"   # in each run folder: {"kind": "cinder-run", "folder": its name, "number", "for", "when"}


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


def a_person_is_here():
    """Whether somebody can answer a question: stdin is a terminal. Windows says that of NUL, too, so there it has to
    be a console."""
    try:
        if not sys.stdin or not sys.stdin.isatty():
            return False
        if WINDOWS:
            import ctypes
            import msvcrt
            from ctypes import wintypes
            handle = wintypes.HANDLE(msvcrt.get_osfhandle(sys.stdin.fileno()))
            return bool(ctypes.windll.kernel32.GetConsoleMode(handle, ctypes.byref(wintypes.DWORD())))
        return True
    except (OSError, ValueError):                     # closed, or not a real file
        return False


def _norm(path):
    return os.path.normcase(os.path.realpath(path))


def _within(path, folder):
    """Whether path is folder or inside it (both _norm'ed)."""
    return path == folder or path.startswith(folder.rstrip(os.sep) + os.sep)


def really_in(path, folder):
    """Whether path is where it seems to be: in folder (a real path), and no link on the way or itself."""
    here = os.path.normcase(path)
    return not is_link(path) and os.path.normcase(os.path.realpath(path)) == here and _within(here, os.path.normcase(folder))


def hide(value, root):
    """value (text, or lists and dicts with text) for a file that gets passed on: "<root>" for the
    tool's folder, "<cinder>" for this repo and "~" for the home folder, which has the user's name in
    it. Also where the text has other slashes, or doubled ones."""
    if isinstance(value, dict):
        return {hide(k, root): hide(v, root) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [hide(v, root) for v in value]
    if not isinstance(value, str):
        return value
    home = os.path.expanduser("~")
    for name, path in (("<root>", root), ("<cinder>", REPO), ("~", home)):
        for p in dict.fromkeys((os.path.abspath(path), os.path.realpath(path))):
            parts = [x for x in re.split(r"[\\/]+", p) if x]
            if parts and parts != [os.path.splitdrive(p)[0]]:       # never for "/" or "C:\\"
                lead = r"[\\/]+" if p[0] in "\\/" else ""
                whole = lead + r"[\\/]+".join(map(re.escape, parts)) + r"(?![\w.-]*\w)"
                value = re.sub(whole, lambda m, name=name: name, value, flags=re.I if WINDOWS else 0)
    return value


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


# --- run folders

def new_run(parent, what, **about):
    """A new folder <parent>/<what>-<random> with its marker. parent: a real folder of the caller's."""
    if not os.path.isdir(parent) or not really_in(parent, parent):
        raise NotOurs(f"{parent} is a link or not a folder: nothing is made there")
    path = os.path.join(parent, f"{what}-{os.urandom(8).hex()}")
    os.mkdir(path)                                    # fails when there is one, so it is new
    with open(os.path.join(path, RUN_MARKER), "x", encoding="utf-8", newline="\n") as f:
        json.dump({"kind": "cinder-run", "folder": os.path.basename(path), "number": os.lstat(path).st_ino, "for": what, "when": int(time.time())} | about, f)
    return path


def about_run(path):
    """The marker of a run folder, or None when path isn't one: a link, no marker, or a marker of another
    folder. A copy or a restored backup is another one, also under the same name: the file system
    gives it another number."""
    marker = os.path.join(path, RUN_MARKER)
    if is_link(path) or is_link(marker):
        return None
    about = read_json(marker)
    name = os.path.basename(path)
    if about.get("kind") != "cinder-run" or about.get("folder") != name or not re.fullmatch(r"[a-z-]+-[0-9a-f]{16}", name) \
            or not isinstance(about.get("when"), int) or about.get("number") != os.lstat(path).st_ino:
        return None
    return about


def runs(parent, what=None):
    """[(path, marker)] of the run folders in parent, the oldest first."""
    out = []
    if os.path.isdir(parent) and really_in(parent, parent):
        for fn in sorted(os.listdir(parent)):
            path = os.path.join(parent, fn)
            about = about_run(path)
            if about and what in (None, about.get("for")):
                out.append((path, about))
    return sorted(out, key=lambda r: r[1]["when"])


def size_of(path):
    """(files, bytes) in a folder. Links are counted, not followed."""
    files = total = 0
    for root, _, names in os.walk(path):
        for fn in names:
            with contextlib.suppress(OSError):
                total += os.lstat(os.path.join(root, fn)).st_size
                files += 1
    return files, total


def age(text):
    """Seconds in "7d", "12h" or "30m" (an argparse type)."""
    m = re.fullmatch(r"(\d{1,5})([dhm])", text.strip())
    if not m:
        raise argparse.ArgumentTypeError("a time such as 7d, 12h or 30m")
    return int(m.group(1)) * {"d": 86400, "h": 3600, "m": 60}[m.group(2)]


def clean(parent, ask, older_than=0, log=print):
    """List the run folders in parent that are at least older_than seconds old, and delete them, whole,
    when ask(text) says yes. Returns (listed, deleted). The caller holds the lock of parent."""
    now, found = time.time(), []
    for path, about in runs(parent):
        if now - about["when"] >= older_than:
            files, size = size_of(path)
            found.append((path, about))
            log(f"{size / 1e6:9.1f} MB  {files:4} files  {time.strftime('%Y-%m-%d %H:%M', time.localtime(about['when']))}  {path}")
    if not found:
        log("Nothing to clean up.")
        return 0, 0
    if not ask(f"Delete these {len(found)} folders with everything in them?"):
        log("Nothing was deleted.")
        return len(found), 0
    gone = 0
    for path, about in found:
        if about_run(path) != about or not really_in(path, parent):    # looked at again, just now
            log(f"Not deleted, it changed: {path}")
            continue
        try:
            shutil.rmtree(path)                       # doesn't follow links or junctions
            gone += 1
        except OSError as e:
            log(f"Not deleted, or not all of it: {path}: {e}")
    log(f"Deleted {gone} of {len(found)} folders.")
    return len(found), gone


class Unpacked(list):
    """The files a run has unpacked, open since they were made. empty() gives their disk space back,
    whatever is at their paths by then: it is those very files that shrink, and nothing is deleted."""

    def make(self, path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        self.append(open(path, "xb"))
        return self[-1]

    def empty(self):
        for f in self:
            with contextlib.suppress(OSError, ValueError):
                f.truncate(0)
            with contextlib.suppress(OSError):
                f.close()
        self.clear()


# --- files people keep

def _staged(folder, path, data):
    """A finished new file in folder (a run folder on the same disk) with what path is to say."""
    tmp = os.path.join(folder, f"{os.urandom(4).hex()}-{os.path.basename(path)}")
    with open(tmp, "xb") as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    with open(tmp, "rb") as f:
        if f.read() != data:
            raise OSError(f"{path}: the new file reads back differently")
    return tmp


def write_whole(path, text):
    """Replace path with a finished file (text or bytes), by way of a temporary one next to it that is
    new for sure."""
    data, tmp = text if isinstance(text, bytes) else text.encode("utf-8"), f"{path}.{os.urandom(4).hex()}.part"
    with open(tmp, "xb") as f:
        try:
            f.write(data)
        except BaseException:
            f.close()
            os.remove(tmp)
            raise
    try:
        os.replace(tmp, path)
    except BaseException:
        os.remove(tmp)
        raise


def _same(path, data):
    try:
        with open(path, "rb") as f:
            return not is_link(path) and f.read() == data
    except OSError:
        return False


def write_own(path, text, run, aside=None):
    """Replace one of the tool's own files (a report, its state, an index) with a finished new one.
    NotOurs when something else than a file is there. aside: for a JSON file; one that can't be read
    as JSON is moved there first, because nobody knows what it was."""
    if os.path.lexists(path) and (is_link(path) or not os.path.isfile(path)):
        raise NotOurs(f"{path} is a link or a folder, so nothing was written there")
    if aside and os.path.lexists(path) and not read_json(path):
        return put({path: text}, aside, run)
    data = text.encode("utf-8")
    if not _same(path, data):
        os.replace(_staged(run, path, data), path)


def put(files, aside, run):
    """Put files, {path: text}, in place. All of them are complete on the disk (in the folder run)
    before the first one is; what is at a path already is moved into the folder aside, as it is, and
    never overwritten. When a move fails, the ones before it are taken back. If even that fails, the
    error says where the old file is."""
    todo = {p: text.encode("utf-8") for p, text in files.items()}
    for path in todo:
        if os.path.lexists(path) and (is_link(path) or not os.path.isfile(path)):
            raise NotOurs(f"{path} is a link or a folder, so nothing was changed")
    staged = {p: _staged(run, p, data) for p, data in todo.items() if not _same(p, data)}
    stamp, back = time.strftime("%Y%m%d-%H%M%S"), []                                # (from, to), to be undone
    try:
        for path, new in staged.items():
            if os.path.lexists(path):
                old = os.path.join(aside, f"{stamp}-{os.urandom(4).hex()}-{os.path.basename(path)}")
                os.rename(path, old)
                back.append((path, old))
            os.rename(new, path)
            back.append((new, path))
    except OSError as e:
        lost = []
        for was, now in reversed(back):
            try:
                os.rename(now, was)
            except OSError:
                lost.append(f"{was} is at {now} now")
        raise OSError(f"{e}" + (f". It couldn't be put back: {'; '.join(lost)}" if lost else ". Everything is as it was")) from e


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
            with open(os.path.join(self.path, MARKER), "x", encoding="utf-8", newline="\n") as f:
                json.dump(MARK, f, indent=1)
        self.check()
        for p in self.parts:
            os.makedirs(os.path.join(self.path, p), exist_ok=True)
        self.check()
        self.exists = True


if __name__ == "__main__":
    print(refused(sys.argv[1]) or "fine")
