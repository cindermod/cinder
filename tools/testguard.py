"""Keeps the Python tests inside a temporary folder of their own.

start() makes one folder for the whole run and points everything a program takes its paths from at it:
the home folder, LOCALAPPDATA and APPDATA, the XDG folders and the temporary folder. From then on this
Python refuses to write, move or delete anything outside that folder, and to write to the registry.

Why: a launcher test forgot one mock and wrote into the real %LOCALAPPDATA%\\Cinder of the person who ran
it. The code under test works its paths out while it is imported, so start() has to come before that:
conftest.py calls it for pytest, `import keep_in_folder` does for a test file run by itself.

A refusal raises PermissionError. The code under test may well catch that, so it is noted as well, and
conftest.py fails the test (without pytest: the run) for it.

Not covered: what other programs do that a test starts. They get the same folders in their environment.
"""
import atexit
import os
import shutil
import site
import stat
import sys
import tempfile

PREFIX = "cinder-tests-"
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROOT = None        # the run's folder, once start() ran
refused = []       # what was refused, for conftest.py
_cleaning = False
_made_here = False

_WRITES = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND
# audit event: which of its arguments are paths that get changed
_CHANGES = {
    "os.remove": (0,), "os.rmdir": (0,), "os.mkdir": (0,), "os.rename": (0, 1), "os.link": (1,), "os.symlink": (1,),
    "os.truncate": (0,), "os.chmod": (0,), "os.chown": (0,), "os.utime": (0,), "shutil.rmtree": (0,),
    "_winapi.CopyFile2": (1,), "_winapi.CreateJunction": (1,),
}
_NEVER = {"winreg.CreateKey", "winreg.SetValue", "winreg.DeleteKey", "winreg.DeleteValue", "winreg.LoadKey", "os.startfile"}
_DEVICES = {os.path.normcase(p) for p in (os.devnull, "NUL", "/dev/null", "/dev/tty", "CONOUT$", "CONIN$")}


def _plain(path):
    path = os.fsdecode(path)
    if path.startswith("\\\\.\\"):        # a device: os.path.abspath("nul") on Windows
        return path[4:]
    if path.startswith("\\\\?\\") and not path.startswith("\\\\?\\UNC\\"):
        path = path[4:]
    return path


def _inside(path):
    """Is the entry itself, not what it may link to, below the run's folder (or a cache of Python's)?"""
    full = os.path.abspath(_plain(path))
    parent = os.path.normcase(os.path.realpath(os.path.dirname(full)))
    entry = os.path.join(parent, os.path.normcase(os.path.basename(full)))
    if entry.startswith(_root + os.sep) or _cleaning and entry == _root:
        return True
    return entry.startswith(_repo + os.sep) and any(p in ("__pycache__", ".pytest_cache") for p in entry[len(_repo):].split(os.sep))


def _follows_out(path):
    """Opening a link to write changes the file it points to."""
    return os.path.islink(path) and not _inside(os.path.realpath(path))


def _refuse(event, what):
    refused.append(f"{event}: {what}")
    raise PermissionError(13, f"the tests may only change files in their own folder ({ROOT}), not this: {event}", str(what))


def _hook(event, args):
    if event == "open":
        path, mode, flags = args
        if isinstance(path, int) or path is None:
            return
        if not (set(mode or "") & set("wax+") or (flags or 0) & _WRITES):
            return
        if os.path.normcase(_plain(path)) in _DEVICES:
            return
        if not _inside(path) or _follows_out(path):
            _refuse(event, path)
    elif event in _CHANGES:
        for i in _CHANGES[event]:
            path = args[i]
            if isinstance(path, int):
                continue
            if event == "os.mkdir" and os.path.isdir(path):
                continue        # makes nothing: makedirs(exist_ok=True) on a folder that is there
            if not _inside(path):
                _refuse(event, path)
    elif event in _NEVER:
        _refuse(event, args[1] if len(args) > 1 else args)
    elif event == "subprocess.Popen":
        # The launcher writes shortcuts through PowerShell, out of this hook's sight, and names them here.
        lnk = (args[3] or os.environ).get("CINDER_LNK")
        if lnk and not _inside(lnk):
            _refuse("shortcut", lnk)


def _writable_then_again(func, path, _):
    os.chmod(path, stat.S_IWRITE | stat.S_IREAD)       # git makes its objects read-only
    func(path)


def _clean_up():
    if not _made_here:
        return          # shared: it belongs to the process that made it
    if os.environ.get("CINDER_KEEP_TEST_DIR"):
        sys.stderr.write(f"kept the tests' folder: {ROOT}\n")
        return
    global _cleaning
    _cleaning = True        # only now may the folder itself go, not just what is in it
    os.chdir(REPO)
    try:
        shutil.rmtree(ROOT, onerror=_writable_then_again)
    except OSError as e:
        sys.stderr.write(f"could not delete the tests' folder {ROOT}: {e}\n")


def _environment(root):
    home = os.path.join(root, "home")
    folders = {
        "HOME": home, "USERPROFILE": home,
        "LOCALAPPDATA": os.path.join(home, "AppData", "Local"), "APPDATA": os.path.join(home, "AppData", "Roaming"),
        "TEMP": os.path.join(root, "tmp"), "TMP": os.path.join(root, "tmp"), "TMPDIR": os.path.join(root, "tmp"),
    }
    for folder in folders.values():
        os.makedirs(folder, exist_ok=True)
    # packages installed for this user only are found through the home folder: keep that place
    os.environ.setdefault("PYTHONUSERBASE", site.getuserbase())
    for name in ("XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "CINDER_DATA_DIR", "CINDER_PHOENIX", "HOMEDRIVE", "HOMEPATH"):
        os.environ.pop(name, None)
    os.environ.update(folders)
    tempfile.tempdir = folders["TEMP"]


def start():
    """Once per process. A test process started by another one (pytest-xdist) shares its folder."""
    global ROOT, _root, _repo, _made_here
    if ROOT:
        return ROOT
    shared = os.environ.get("CINDER_TEST_DIR", "")
    if os.path.basename(shared).startswith(PREFIX) and os.path.isdir(shared):
        ROOT = shared
    else:
        ROOT = os.path.realpath(tempfile.mkdtemp(prefix=PREFIX))
        _made_here = True
        os.environ["CINDER_TEST_DIR"] = ROOT
        atexit.register(_clean_up)
    _root, _repo = os.path.normcase(os.path.realpath(ROOT)), os.path.normcase(os.path.realpath(REPO))
    _environment(ROOT)
    sys.addaudithook(_hook)
    return ROOT


def start_alone():
    """For a test file run without pytest: a refusal the test did not notice still fails the run."""
    start()
    if "pytest" in sys.modules:
        return          # conftest.py reports there

    def verdict():
        if refused:
            sys.stderr.write("refused, outside the tests' folder:\n  " + "\n  ".join(refused) + "\n")
            sys.stdout.flush()
            sys.stderr.flush()
            _clean_up()
            os._exit(1)
    atexit.register(verdict)
