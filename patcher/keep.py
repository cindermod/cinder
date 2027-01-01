"""Saves the user's own file before Cinder puts something in its place.

One rule for every platform: a backup is written once, read back, and never written over. The first one is
the true original. A later one that is different is added beside it. When it cannot be written, keep()
raises OSError, and the caller changes nothing. install.sh (keep_once), install.ps1 (Keep-Once) and
installer.cpp (keep_once) do the same.

And writes Cinder's own files so that each is always whole: put(), copy(), whole().
"""
import contextlib
import os
import re
import shutil
import stat
import tempfile
import time

LIMIT = 1000   # names tried beside the first
PART = ".part"        # <name>.<8 characters>.part: a backup that keep() still writes (<name>.part: from Cinder 1.0.1 and earlier)
NEW = ".cinder-new"   # .<name>.<8 characters>.cinder-new: a file that whole() still writes
LEFT = 24 * 3600      # seconds: one that is older was left by a run that was killed, or that a power cut ended


@contextlib.contextmanager
def whole(path, kind="w", mode=0o600, like=None):
    """The file to write what path is to hold from now on. path has the old content until all of the new one is on the disk,
    also when that fails, when another process does the same or when the power goes. mode: the new file's, or like: a
    file whose mode and times it gets. A link at path is replaced, never followed."""
    folder, name = os.path.split(path)
    drop_left(path)
    fd, new = tempfile.mkstemp(prefix=f".{name}.", suffix=NEW, dir=folder)   # (a name nobody has yet)
    try:
        with os.fdopen(fd, kind) as f:
            yield f
            f.flush()
            os.fsync(f.fileno())   # else a power cut can leave path's name on an empty file
        if like:
            shutil.copystat(like, new)
        else:
            os.chmod(new, mode)
        os.replace(new, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.remove(new)
        raise


def put(path, text, mode=0o600):
    """text as the file path (see whole)."""
    with whole(path, "w", mode) as f:
        f.write(text)


def copy(src, path):
    """A copy of src as the file path, with its mode and times (see whole)."""
    with open(src, "rb") as old, whole(path, "wb", like=src) as f:
        shutil.copyfileobj(old, f, 1 << 20)


def drop_left(path, older: "float | None" = LEFT):
    """Deletes what whole() left of path when it was cut short. older: seconds, or None for any age."""
    folder, name = os.path.split(path)
    with contextlib.suppress(OSError):
        for n in os.listdir(folder or os.curdir):
            if n.startswith(f".{name}.") and re.fullmatch(r"[a-z0-9_]{8}" + re.escape(NEW), n[len(name) + 2:], re.A):
                with contextlib.suppress(OSError):   # (a folder isn't Cinder's: os.remove leaves it)
                    if older is None or time.time() - os.lstat(os.path.join(folder, n)).st_ctime > older:
                        os.remove(os.path.join(folder, n))


def keep(src, folder, name):
    """A copy of the file (or the link itself) at src in folder, with its mode: as name, or beside it as
    name.kept-1, -2, ... when another one has that name. Nothing new is written when the same content is there
    already. Returns the copy's path. It is written under a name of its own first (PART): one that was cut short
    never looks like a backup, and two Cinders that do this at once don't touch each other's file."""
    os.makedirs(folder, exist_ok=True)
    want = _content(src)
    drop_parts(folder, name, LEFT)
    part = os.path.join(folder, f"{name}.{os.urandom(4).hex()}{PART}")
    owned = False
    try:
        for n in range(LIMIT):
            path = os.path.join(folder, name + (f".kept-{n}" if n else ""))
            if not os.path.lexists(path):
                if not owned:
                    # An existing part can belong to another writer, even with a random name.
                    _write_new(part, want)
                    owned = True
                    if want[0] == "file":
                        shutil.copystat(src, part)
                    if not _same(part, want):
                        raise OSError(f"the backup {path} does not read back as it was written")
                result = _name(part, path)
                if result:
                    owned = result == "linked"
                    return path
            if _same(path, want):
                return path
        raise OSError(f"too many backups of {name} in {folder}")
    finally:
        if owned:
            with contextlib.suppress(OSError):
                _drop(part)


def _name(part, path):
    """Gives the finished part its name. Only a hard link leaves the temporary name in place."""
    if os.name != "nt":   # (os.rename replaces there without a word, a second name for the same file doesn't)
        try:
            os.link(part, path, follow_symlinks=False)
            return "linked"
        except FileExistsError:
            return None
        except (OSError, NotImplementedError):   # a disk without second names, FAT say: look right before instead
            if os.path.lexists(path):
                return None
    try:
        os.rename(part, path)
    except FileExistsError:
        return None
    return "renamed"


def drop_parts(folder, name, older: "float | None" = None):
    """Deletes what keep() left of name in folder when it was cut short. older: seconds, or None for any age."""
    with contextlib.suppress(OSError):
        for n in os.listdir(folder):
            if re.fullmatch(re.escape(name) + r"(?:\.[0-9a-f]{8})?" + re.escape(PART), n):
                path = os.path.join(folder, n)
                with contextlib.suppress(OSError):   # (a folder isn't Cinder's: os.remove leaves it)
                    if older is None or time.time() - os.lstat(path).st_ctime > older:
                        _drop(path)


def is_original(name):
    """The first backup of its name, not one added beside it or cut short."""
    return ".kept-" not in name and not name.endswith(PART)


def _content(path):
    if os.path.islink(path):
        return "link", os.readlink(path)
    with open(path, "rb") as f:
        return "file", f.read()


def _drop(part):
    if os.name == "nt" and not os.path.islink(part):
        os.chmod(part, stat.S_IREAD | stat.S_IWRITE)    # (it got the source's mode: Windows doesn't delete a read-only file)
    os.remove(part)


def _same(path, want):
    try:
        return _content(path) == want
    except OSError:
        return False


def _write_new(path, want):
    if want[0] == "link":
        os.symlink(want[1], path)
        return
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o600)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(want[1])
            f.flush()
            os.fsync(f.fileno())
    except BaseException:
        with contextlib.suppress(OSError):
            _drop(path)
        raise
