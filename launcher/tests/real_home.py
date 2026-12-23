"""The launcher's tests never use the real %LOCALAPPDATA%\\Cinder and %LOCALAPPDATA%\\Discord*.

cinder.py works out its paths from %LOCALAPPDATA%, so a test that forgets one path would read or
write the files of whoever runs it. Imported before cinder (conftest.py, or a test file run on its
own), this points %LOCALAPPDATA% at an empty temp folder, also for child processes, and refuses
every file access under the real folders in this process: the test that tries it fails."""
import atexit
import os
import shutil
import sys
import tempfile

REAL = os.environ.get("LOCALAPPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Local")
NAMES = ("cinder", "discord", "discordptb", "discordcanary", "discord-phoenixdata", "libdiscord")
# (Windows takes any case for one folder: so does the guard, also where the system running the tests doesn't)
_GUARDED = tuple(os.path.normcase(os.path.abspath(os.path.join(REAL, n))).lower() for n in NAMES)
_EVENTS = {"open", "os.listdir", "os.scandir", "os.mkdir", "os.remove", "os.rename", "os.rmdir", "os.link", "os.symlink",
           "os.truncate", "os.utime", "os.chmod", "shutil.rmtree", "shutil.copyfile", "shutil.move", "sqlite3.connect"}


class RealHome(BaseException):
    """Not an Exception: code under test must not swallow it."""


def guarded(path):
    if isinstance(path, bytes):
        path = os.fsdecode(path)
    if not isinstance(path, (str, os.PathLike)):
        return False
    p = os.path.normcase(os.path.abspath(os.fspath(path))).lower()
    return any(p == g or p.startswith(g + os.sep) for g in _GUARDED)


def _hook(event, args):
    if event in _EVENTS and any(guarded(a) for a in args[:2]):
        raise RealHome(f"a test tried to use this computer's real folder: {event} {args[0]}")


HOME = tempfile.mkdtemp(prefix="cinder-tests-home-")
os.environ["LOCALAPPDATA"] = HOME
atexit.register(shutil.rmtree, HOME, ignore_errors=True)
sys.addaudithook(_hook)
