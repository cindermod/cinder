"""Saves the user's own file before Cinder puts something in its place.

One rule for every platform: a backup is written once, read back, and never written over. The first one is
the true original. A later one that is different is added beside it. When it cannot be written, keep()
raises OSError, and the caller changes nothing. install.sh (keep_once), install.ps1 (Keep-Once) and
installer.cpp (keep_once) do the same.
"""
import os
import shutil

LIMIT = 1000   # names tried beside the first


def keep(src, folder, name):
    """A copy of the file (or the link itself) at src in folder: as name, or beside it as name.kept-1, -2, ...
    when another one has that name. Nothing new is written when the same content is there already. Returns
    the copy's path."""
    os.makedirs(folder, exist_ok=True)
    want = _content(src)
    for n in range(LIMIT):
        path = os.path.join(folder, name + (f".kept-{n}" if n else ""))
        if os.path.lexists(path):
            if _same(path, want):
                return path
            continue
        try:
            _write_new(path, want)
        except FileExistsError:   # another one was quicker: never over it
            continue
        try:
            if not _same(path, want):
                raise OSError(f"the backup {path} does not read back as it was written")
            if want[0] == "file":
                shutil.copystat(src, path)
        except OSError:
            os.remove(path)   # this run's own, unfinished
            raise
        return path
    raise OSError(f"too many backups of {name} in {folder}")


def is_original(name):
    """The first backup of its name, not one added beside it."""
    return ".kept-" not in name


def _content(path):
    if os.path.islink(path):
        return "link", os.readlink(path)
    with open(path, "rb") as f:
        return "file", f.read()


def _same(path, want):
    try:
        return _content(path) == want
    except OSError:
        return False


def _write_new(path, want):
    if want[0] == "link":
        os.symlink(want[1], path)   # fails when something is there
        return
    with open(path, "xb") as f:     # the same
        try:
            f.write(want[1])
            f.flush()
            os.fsync(f.fileno())
        except OSError:
            f.close()
            os.remove(path)
            raise
