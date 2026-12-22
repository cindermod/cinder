"""A folder a tool may write to and clean up, without ever touching somebody else's files.

The rules (tests: tools/test_ownfolder.py):
- A folder is the tool's own only when the tool made it or found it empty: then it puts a marker file
  in it. A folder with anything in it and no marker is refused, before a byte is written.
- Some places are always refused: a home folder, a drive's root, the repository, the system's folders,
  and where Discord and Cinder live. The real path counts, links resolved.
- Only what is written down is deleted: downloads by name, and the files of a job folder by name, size
  and time. Whatever else lies there stays, and so does the folder around it.
- Nothing is deleted or written through a link or a junction. That is looked at again right before
  each delete.
- A file is replaced only by a finished new one, and what was there before is kept.
"""
import json
import os
import re
import shutil
import stat
import sys
import tempfile
import time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MARKER = ".cinder-maps.json"
MARK = {"kind": "cinder-allmaps", "format": 1,
        "about": "This folder belongs to Cinder's tools/allmaps.py. It deletes only files it has written down."}
LIST = "made.json"               # in work/: the jobs and downloads; in a job folder: its files


class NotOurs(Exception):
    """The folder can't be used, or something in it isn't what the tool made; str(e) says it."""


def is_link(path):
    """Whether path itself is a symlink, a junction or another kind of redirection."""
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        return False
    return stat.S_ISLNK(st.st_mode) or bool(getattr(st, "st_file_attributes", 0) & 0x400)    # REPARSE_POINT


def _norm(path):
    return os.path.normcase(os.path.realpath(path))


def _within(path, folder):
    """Whether path is folder or inside it (both _norm'ed)."""
    return path == folder or path.startswith(folder.rstrip(os.sep) + os.sep)


def _protected():
    """(folders that are refused with everything in them, folders that are only refused themselves)."""
    home, env = os.path.expanduser("~"), os.environ.get
    deep, alone = [REPO], [home, tempfile.gettempdir()]
    if os.name == "nt":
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
        if _within(p, real) and p != real:
            return f"{p} is inside it"
    if real in alone or any(_within(p, real) for p in alone):
        return "it is a folder that holds other things too"
    return ""


def write_text(path, text):
    """Write a finished file or nothing: into a new temporary file next to it, read back, then moved
    into place (a link there is replaced, not followed)."""
    tmp = os.path.join(os.path.dirname(path), f".new-{os.urandom(8).hex()}")
    f = open(tmp, "x", encoding="utf-8", newline="\n")
    try:
        with f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        with open(tmp, encoding="utf-8", newline="") as f:
            if f.read() != text:
                raise OSError(f"{path}: the new file reads back differently: nothing was replaced")
        os.replace(tmp, path)
    except BaseException:
        os.remove(tmp)
        raise


def read_json(path):
    """The JSON object in path, or {}."""
    try:
        with open(path, encoding="utf-8") as f:
            got = json.load(f)
    except (OSError, ValueError):
        return {}
    return got if isinstance(got, dict) else {}


def files_in(folder):
    """{relative path with "/": [size, time]} of the regular files in folder. Links and junctions
    are neither listed nor entered."""
    out, todo = {}, [""]
    while todo:
        rel = todo.pop()
        with os.scandir(os.path.join(folder, rel)) as entries:
            for e in entries:
                here = f"{rel}/{e.name}" if rel else e.name
                if is_link(e.path):
                    continue
                if e.is_dir(follow_symlinks=False):
                    todo.append(here)
                elif e.is_file(follow_symlinks=False):
                    st = os.lstat(e.path)              # a DirEntry's own copy can be old on Windows
                    out[here] = [st.st_size, st.st_mtime_ns]
    return out


def really_in(path, folder):
    """Whether path is where it seems to be: in folder (a real path), and no link on the way or itself."""
    here = os.path.normcase(path)
    return not is_link(path) and os.path.normcase(os.path.realpath(path)) == here and _within(here, os.path.normcase(folder))


def _remove(path, folder):
    """Delete one file in folder, looked at again just now. True when it is gone."""
    if not really_in(path, folder):
        return False
    try:
        os.remove(path)
    except FileNotFoundError:
        pass
    except OSError:
        return False
    return True


def drop_noted(path, noted):
    """Delete the files of the folder path (a real path) that noted has, {relative path: [size, time]},
    as long as they are unchanged, and then the empty folders. Returns what is left, [relative path];
    with anything left its folders stay."""
    if not really_in(path, path):
        return ["."]
    for rel, seen in files_in(path).items():
        if noted.get(rel) == seen:
            _remove(os.path.join(path, *rel.split("/")), path)
    left, folders = list(files_in(path)), [path]
    for f in folders:                                  # grows while it is read; links aren't entered
        with os.scandir(f) as entries:
            for e in entries:
                if is_link(e.path):
                    left.append(os.path.relpath(e.path, path).replace("\\", "/"))
                elif e.is_dir(follow_symlinks=False):
                    folders.append(e.path)
    for f in reversed(folders):
        if really_in(f, path):
            try:
                os.rmdir(f)                            # only ever takes an empty one
            except OSError:
                pass
    return sorted(left)


class NotedFolders:
    """Folders a tool fills in a place that has other things in it too, such as the unpacked Discord
    builds in work/stock. base/made.json has every file they were filled with; only those are deleted."""

    def __init__(self, base):
        self.base = os.path.realpath(base)
        self.path = os.path.join(self.base, LIST)

    def _list(self):
        got = read_json(self.path)
        return ({k: v for k, v in (got.get("folders") or {}).items() if self._safe(k) and isinstance(v, dict)},
                [k for k in got.get("begun") or () if self._safe(k)])

    @staticmethod
    def _safe(rel):
        return isinstance(rel, str) and all(re.fullmatch(r"\.?\w[\w.-]*", p) for p in rel.split("/"))

    def _save(self, folders, begun):
        write_text(self.path, json.dumps({"folders": folders, "begun": begun}) + "\n")

    def _full(self, rel):
        return os.path.join(self.base, *rel.split("/"))

    def fill(self, rel, fill):
        """Make the folder base/<rel> with fill(path), in place of one this tool made before. NotOurs
        when there is one with files it didn't make. The new one is whole before the old one goes."""
        path = self._full(rel)
        parent, name = os.path.split(path)
        os.makedirs(parent, exist_ok=True)
        if not really_in(parent, self.base):
            raise NotOurs(f"{parent} is a link: nothing is written there.")
        folders, begun = self._list()
        if os.path.lexists(path) and rel not in folders:
            raise NotOurs(f"{path} is there already and this tool didn't write down that it made it: move it away first.")
        new = f"{rel.rpartition('/')[0]}/.new-{os.urandom(8).hex()}".lstrip("/")
        self._save(folders, begun + [new])                                # before it exists
        try:
            os.mkdir(self._full(new))
            fresh = os.path.join(self._full(new), name)
            fill(fresh)
            files = files_in(fresh)
            left = self.drop(rel)
            if left:
                raise NotOurs(f"{path} has files this tool didn't make ({', '.join(left[:3])}): move them away first.")
            folders, begun = self._list()
            self._save(folders | {rel: files}, begun)                     # and before it is moved
            os.rename(fresh, path)
        finally:
            self._drop_begun(new)
        return path

    def _drop_begun(self, rel):
        """An unfinished folder: its name is one nobody else would take, so what is in it is ours."""
        path = self._full(rel)
        if os.path.lexists(path) and (not really_in(path, self.base) or drop_noted(path, files_in(path))):
            return
        folders, begun = self._list()
        self._save(folders, [b for b in begun if b != rel])

    def drop(self, rel):
        """Delete base/<rel> as it was filled. Returns what stays, [relative path] (["."]: all of it)."""
        folders, begun = self._list()
        path = self._full(rel)
        if not os.path.lexists(path):
            left = []
        elif rel not in folders or not really_in(path, self.base):
            return ["."]
        else:
            left = drop_noted(path, folders[rel])
        if not left and rel in folders:
            del folders[rel]
            self._save(folders, begun)
        return left

    def clean(self):
        """Delete what a run that died left unfinished."""
        for rel in self._list()[1]:
            self._drop_begun(rel)


class OwnFolder:
    """path: where the tool keeps its things. parts: the names of its subfolders ("work" is one)."""

    def __init__(self, path, parts=("work",)):
        self.path, self.parts = os.path.realpath(path), tuple(parts)
        why = refused(self.path)
        if why:
            raise NotOurs(f"{self.path} can't be used: {why}. Give a folder of its own, such as "
                          f"{os.path.join(os.path.expanduser('~'), 'cinder-maps')}.")
        self.work = os.path.join(self.path, "work")
        self.downloads = os.path.join(self.work, "downloads")
        self.exists = os.path.lexists(self.path)
        if self.exists:
            if not os.path.isdir(self.path):
                raise NotOurs(f"{self.path} is not a folder.")
            marked = self._marked()
            if not marked and os.listdir(self.path):
                raise NotOurs(f"{self.path} has files in it that this tool didn't make, so it stays as it is. Give a new "
                              f"folder, such as {os.path.join(self.path, 'cinder-maps')}.")
            self.exists = marked
            if marked:
                self._check_parts()

    def _marked(self):
        path = os.path.join(self.path, MARKER)
        return not is_link(path) and read_json(path).get("kind") == MARK["kind"]

    def _folders(self):
        return [os.path.join(self.path, p) for p in self.parts] + [self.downloads]

    def _check_parts(self):
        for d in self._folders():
            if is_link(d) or (os.path.lexists(d) and not os.path.isdir(d)):
                raise NotOurs(f"{d} is a link or not a folder: nothing is done here.")

    def make(self):
        """Create what isn't there: the folder with its marker first, then its parts."""
        os.makedirs(self.path, exist_ok=True)
        if not self._marked():
            if os.listdir(self.path):                  # somebody was quicker
                raise NotOurs(f"{self.path} isn't empty any more: nothing is done here.")
            write_text(os.path.join(self.path, MARKER), json.dumps(MARK, indent=1) + "\n")
        for d in self._folders():
            os.makedirs(d, exist_ok=True)
        self._check_parts()
        self.exists = True

    def _real(self, path):
        """Whether path is where it seems to be: in this folder, and no link on the way or itself."""
        return self._marked() and really_in(path, self.path)

    # --- what is written down

    def _list(self):
        got = read_json(os.path.join(self.work, LIST))
        return {k: [n for n in got.get(k, ()) if isinstance(n, str) and re.fullmatch(r"[\w][\w.-]*", n)] for k in ("jobs", "downloads")}

    def _note(self, kind, name, there):
        made = self._list()
        if there != (name in made[kind]):
            (made[kind].append if there else made[kind].remove)(name)
            write_text(os.path.join(self.work, LIST), json.dumps(made, indent=1) + "\n")

    def _remove(self, path):
        return self._marked() and _remove(path, self.path)

    # --- downloads: files named by the tool, noted before they are begun

    def may_download(self, name):
        """Note that work/downloads/<name> is ours from now on. NotOurs when a file with that name (or
        its .part) is there that we didn't make."""
        paths = [os.path.join(self.downloads, name + end) for end in ("", ".part")]
        if any(is_link(p) for p in paths) or not self._real(self.downloads):
            raise NotOurs(f"{paths[0]} is a link: nothing is downloaded there.")
        if name not in self._list()["downloads"]:
            if any(os.path.lexists(p) for p in paths):
                raise NotOurs(f"{paths[0]} is there already and this tool didn't make it: move it away first.")
            self._note("downloads", name, True)

    def drop_download(self, name):
        """Delete a download of ours, whole or begun."""
        if name in self._list()["downloads"]:
            gone = [self._remove(os.path.join(self.downloads, name + end)) for end in ("", ".part")
                    if os.path.lexists(os.path.join(self.downloads, name + end))]
            if all(gone):
                self._note("downloads", name, False)

    # --- jobs: a new folder each, whose files are noted as they are made

    def new_job(self, name):
        """A new empty folder in work/, noted before it is made."""
        while True:
            job = f"{name}-{os.urandom(4).hex()}"
            path = os.path.join(self.work, job)
            if not os.path.lexists(path):
                break
        self._note("jobs", job, True)
        os.mkdir(path)
        return path

    def drop_job(self, path):
        """Delete a job folder: the files note_files() wrote down, as long as they are unchanged, and
        then the empty folders. Returns what is left, [relative path]; with anything left the
        folder stays."""
        name = os.path.basename(path)
        if name not in self._list()["jobs"] or os.path.dirname(path) != self.work:
            return [name]
        if not os.path.lexists(path):
            self._note("jobs", name, False)
            return []
        if not self._real(path):
            return [name]
        noted = read_json(os.path.join(path, LIST)).get("files")
        left = [r for r in drop_noted(path, noted if isinstance(noted, dict) else {}) if r != LIST]
        if not left and self._remove(os.path.join(path, LIST)):
            try:
                os.rmdir(path)
            except FileNotFoundError:
                pass
            self._note("jobs", name, False)
        return left

    def clean(self, wanted=(), all_downloads=False):
        """Delete what earlier runs left behind and wrote down: their job folders, and unless
        all_downloads are to stay, the downloads not in wanted. Returns the job files that stay because
        nobody wrote them down."""
        left = []
        for name in self._list()["downloads"]:
            if name not in wanted and not all_downloads:
                self.drop_download(name)
        for name in self._list()["jobs"]:
            left += [os.path.join(self.work, name, rel) for rel in self.drop_job(os.path.join(self.work, name))]
        return left

    # --- files people keep

    def put(self, path, text, old_copies):
        """Write path (in this folder) with text, whole or not at all. What was there before is first
        copied into the folder old_copies, unless it says the same."""
        folder = os.path.dirname(path)
        for d in (folder, old_copies):
            os.makedirs(d, exist_ok=True)
            if not self._real(d):
                raise NotOurs(f"{d} is a link: nothing is written there.")
        if is_link(path) or os.path.isdir(path):
            raise NotOurs(f"{path} is a link or a folder: nothing is written there.")
        try:
            with open(path, "rb") as f:
                old = f.read()
        except FileNotFoundError:
            old = None
        if old is not None and old != text.encode("utf-8"):
            self.keep_copy(path, old_copies)
        write_text(path, text)

    def keep_copy(self, path, old_copies):
        """A copy of path in old_copies, under a new name; it is there and the same when this returns."""
        base, dot, ends = os.path.basename(path).rpartition(".debug.jsonc")
        if not dot:
            base, ends = os.path.splitext(os.path.basename(path))
        else:
            ends = ".debug.jsonc"
        stamp, n = time.strftime("%Y%m%d-%H%M%S"), 0
        while True:
            copy = os.path.join(old_copies, f"{base}.{stamp}{f'-{n}' if n else ''}{ends}")
            try:
                with open(copy, "xb") as out, open(path, "rb") as f:
                    shutil.copyfileobj(f, out)
                break
            except FileExistsError:
                n += 1
        with open(copy, "rb") as a, open(path, "rb") as b:
            if a.read() != b.read():
                raise OSError(f"{copy}: the copy isn't the same as {path}: nothing was replaced")
        return copy


def note_files(job, names):
    """Write down the files of a job folder that a step has just made, so they can be deleted later:
    names are files, or folders (ending in "/") with everything in them. A run that dies leaves a list
    of everything but its last step."""
    files = {rel: seen for rel, seen in files_in(job).items()
             if any(rel == n or n.endswith("/") and rel.startswith(n) for n in names)}
    noted = read_json(os.path.join(job, LIST)).get("files")
    write_text(os.path.join(job, LIST), json.dumps({"files": (noted if isinstance(noted, dict) else {}) | files}) + "\n")


if __name__ == "__main__":
    print(refused(sys.argv[1]) or "fine")
