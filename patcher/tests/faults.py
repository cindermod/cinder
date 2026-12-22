"""Lets every step that changes something on disk fail once (used by the *_steps tests).

    steps = count(folder, scenario)                    # what it changes in folder, in order
    with Faults(folder, n, mode): scenario()           # and now step n fails

mode "once": that step fails, the next ones work. "rest": it and every later one fail (a full or read-only
disk). "half": a file is written halfway, then it fails. "killed": the process ends there, so no except or
finally of the code changes anything any more either (Killed is no Exception).
Only steps inside folder count; everything is put back on exit.
"""
import builtins
import os
import shutil
from unittest import mock

MODES = ("once", "rest", "half", "killed")


class Killed(BaseException):
    pass


class _Half:
    """A file whose first write stops halfway."""

    def __init__(self, f, fail):
        self._f, self._fail = f, fail

    def write(self, data):
        self._f.write(data[:len(data) // 2])
        self._f.flush()
        self._fail()

    def fileno(self):
        raise OSError("not for shortcuts around write()")

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self._f.close()

    def __getattr__(self, name):
        return getattr(self._f, name)


class Faults:
    def __init__(self, folder, n=0, mode="once"):
        self.folder, self.n, self.mode = os.path.realpath(folder), n, mode
        self.steps, self.hit = [], False
        self._patches = []

    def _inside(self, path, dir_fd=None):
        if isinstance(path, int):
            return False
        path = os.fsdecode(path)
        if dir_fd is not None:   # shutil.rmtree on Linux
            path = os.path.join(os.readlink(f"/proc/self/fd/{dir_fd}"), path)
        path = os.path.join(os.path.realpath(os.path.dirname(os.path.abspath(path))), os.path.basename(path))
        return path == self.folder or path.startswith(self.folder + os.sep)

    def _fail(self):
        self.hit = True
        if self.mode == "killed":
            raise Killed()
        raise OSError(28, "No space left on device (made up)")

    def _step(self, what, path):
        """True when this step is to be written halfway."""
        self.steps.append(f"{what} {os.path.basename(os.fsdecode(path))}")
        now = len(self.steps)
        if now == self.n and self.mode == "half":
            return True
        if now == self.n or (self.n and now > self.n and self.mode in ("rest", "killed")):
            self._fail()
        return False

    def _wrap(self, module, name, at=0):
        real = getattr(module, name)

        def step(*a, **k):
            fd = k.get("dir_fd")
            if self._inside(a[at], fd):
                self._step(name, a[at])
            return real(*a, **k)
        self._patches.append(mock.patch.object(module, name, step))

    def __enter__(self):
        for name, at in (("replace", 1), ("rename", 1), ("remove", 0), ("unlink", 0), ("rmdir", 0), ("mkdir", 0),
                         ("symlink", 1), ("chmod", 0)):
            self._wrap(os, name, at)
        real_open, real_os_open, real_copy2, real_fdopen, paths = builtins.open, os.open, shutil.copy2, os.fdopen, {}

        def open_(file, mode="r", *a, **k):
            if not isinstance(file, int) and any(c in mode for c in "wax+") and self._inside(file):
                half = self._step("write", file)
                f = real_open(file, mode, *a, **k)
                return _Half(f, self._fail) if half else f
            return real_open(file, mode, *a, **k)

        def os_open(path, flags, *a, **k):
            made = flags & os.O_CREAT and self._inside(path, k.get("dir_fd"))
            if made:
                self._step("create", path)
            fd = real_os_open(path, flags, *a, **k)
            paths.pop(fd, None)
            if made:
                paths[fd] = path
            return fd

        def fdopen(fd, mode="r", *a, **k):   # (tempfile.mkstemp's file)
            path = paths.pop(fd, None)
            f = real_fdopen(fd, mode, *a, **k)
            try:
                half = path is not None and any(c in mode for c in "wax+") and self._step("write", path)
            except BaseException:   # (Windows does not delete a file that is still open)
                f.close()
                raise
            return _Half(f, self._fail) if half else f

        def copy2(src, dst, *a, **k):   # (on Windows it does not go through open)
            if os.name == "nt" and self._inside(dst):
                self._step("copy", dst)
            return real_copy2(src, dst, *a, **k)
        self._patches += [mock.patch.object(builtins, "open", open_), mock.patch.object(os, "open", os_open),
                          mock.patch.object(os, "fdopen", fdopen),
                          mock.patch.object(shutil, "copy2", copy2)]
        for p in self._patches:
            p.start()
        return self

    def __exit__(self, kind, e, tb):
        for p in reversed(self._patches):
            p.stop()
        return kind is Killed   # the process has ended; what comes next is another one


def count(folder, scenario):
    with Faults(folder) as f:
        scenario()
    return f.steps
