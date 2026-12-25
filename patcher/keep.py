"""Saves the user's own file before Cinder puts something in its place.

One rule for every platform: a backup is written once, read back, and never written over. The first one is
the true original. A later one that is different is added beside it. When it cannot be written, keep()
raises OSError, and the caller changes nothing. install.sh (keep_once), install.ps1 (Keep-Once) and
installer.cpp (keep_once) do the same.
"""
import os
import shutil
import stat

LIMIT = 1000   # names tried beside the first
PART = ".part"


def keep(src, folder, name):
    """A copy of the file (or the link itself) at src in folder, with its mode: as name, or beside it as
    name.kept-1, -2, ... when another one has that name. Nothing new is written when the same content is there
    already. Returns the copy's path. It is written as name.part first: one that was cut short never looks
    like a backup."""
    os.makedirs(folder, exist_ok=True)
    want = _content(src)
    part = os.path.join(folder, name + PART)
    for n in range(LIMIT):
        path = os.path.join(folder, name + (f".kept-{n}" if n else ""))
        if os.path.lexists(path):
            if _same(path, want):
                return path
            continue
        if os.path.lexists(part):   # a run that was cut short
            _drop(part)
        try:
            _write_new(part, want)
            if want[0] == "file":
                shutil.copystat(src, part)
            if not _same(part, want):
                raise OSError(f"the backup {path} does not read back as it was written")
            if os.path.lexists(path):   # another one was quicker: never over it
                _drop(part)
                continue
            os.rename(part, path)
        except OSError:
            try:
                _drop(part)
            except OSError:
                pass
            raise
        return path
    raise OSError(f"too many backups of {name} in {folder}")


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
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o600), "wb") as f:
        f.write(want[1])
        f.flush()
        os.fsync(f.fileno())
