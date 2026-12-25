"""Keeps the Python tests inside a temporary folder of their own.

start() makes one folder for the whole run and points everything a program takes its paths from at it:
the home folder, LOCALAPPDATA and APPDATA, the XDG folders and the temporary folder. From then on this
Python refuses to write, move or delete anything outside that folder, and to write to the registry.

Why: a launcher test forgot one mock and wrote into the real %LOCALAPPDATA%\\Cinder of the person who ran
it. The code under test works its paths out while it is imported, so start() has to come before that:
conftest.py calls it for pytest, `import keep_in_folder` does for a test file run by itself.

A refusal raises PermissionError. The code under test may well catch that, so it is noted as well, and
conftest.py fails the test for it, or the run when it was not in a test or runs without pytest.

Python writes no .pyc files from then on: many would go beside the standard library.

A path can also be relative to an open folder (dir_fd, as shutil.rmtree uses it on Linux and macOS). Then that
folder counts and never the current one, and when it can't be found out, the change is refused.

A link in the folder may lead out of it. Deleting or renaming the link is fine, that touches only the link. What
goes through it (writing, chmod, utime and so on, unless called with follow_symlinks=False) counts for its target.

Programs that a test starts are other processes, out of the guard's sight. They get the same folders in their
environment, and on Linux and macOS a program is not started at all with an environment that leads somewhere else: a
home or XDG folder outside the run's, or a PATH with one of the person's own folders. Why: linux.py's uninstall looks for
`cinder` on PATH, and on a PC with Cinder installed that was the real one. So PATH loses the folders in the person's home
and any other with a Cinder in it. TOOLS from there stay in reach by links. The Cinder that was in reach before may not be
opened or started, and has to be the same at the end of the run. A decoy is always there too, first in the PATH this
starts from, so a way to it shows on every PC.
"""
import atexit
import functools
import hashlib
import os
import shutil
import site
import stat
import sys
import tempfile
import threading
import time

PREFIX = "cinder-tests-"
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LAUNCHER = "linux.py --install"      # in every `cinder` that Cinder writes (is_our_launcher in patcher/linux.py)
# What the tests start that a person can have in the home folder only. The same list as in install/tests/own_home.sh.
TOOLS = ("node npm npx python3 python brotli unzip zstd curl wget openssl git ssh-keygen cc gcc c++ g++ clang clang++ "
         "cargo rustc flock pwsh powershell").split()
_FOLDERS = ("HOME", "CINDER_DATA_DIR", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR")
ROOT = None        # the run's folder, once start() ran
refused = []       # what was refused, for conftest.py
_cleaning = False
_made_here = False
_off_path = set()  # the folders PATH lost
_theirs = {}       # the person's own `cinder`, and the decoy: the real path, and what is in it

_WRITES = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND
# audit event: which of its arguments are paths that get changed, each with the argument that holds its dir_fd
_CHANGES = {
    "os.remove": ((0, 1),), "os.rmdir": ((0, 1),), "os.mkdir": ((0, 2),), "os.rename": ((0, 2), (1, 3)), "os.link": ((0, 2), (1, 3)),
    "os.symlink": ((1, 2),), "os.truncate": ((0, None),), "os.chmod": ((0, 2),), "os.chown": ((0, 3),), "os.utime": ((0, 3),),
    "os.chflags": ((0, None),), "os.setxattr": ((0, None),), "os.removexattr": ((0, None),),
    "shutil.rmtree": ((0, 1),), "_winapi.CopyFile2": ((1, None),), "_winapi.CreateJunction": ((1, None),),
}
# the ones that change what a link points to, with that argument. (os.link: a second name for a file outside
# would let everything after it write there.)
_THROUGH = {("os.truncate", 0), ("os.chmod", 0), ("os.chown", 0), ("os.utime", 0), ("os.chflags", 0), ("os.setxattr", 0),
            ("os.removexattr", 0), ("os.link", 0), ("_winapi.CopyFile2", 1)}
# Their audit events don't tell follow_symlinks, so these are wrapped to know it.
_TELL = ("chmod", "chown", "utime", "chflags", "setxattr", "removexattr", "link", "lchmod", "lchown", "lchflags")
_NEVER = {"winreg.CreateKey", "winreg.SetValue", "winreg.DeleteKey", "winreg.DeleteValue", "winreg.LoadKey", "os.startfile"}
# (NUL and the like are ordinary file names anywhere but on Windows, and /dev/null is one there)
_DEVICES = {os.path.normcase(p) for p in (("NUL", "CONOUT$", "CONIN$") if os.name == "nt" else ("/dev/null", "/dev/tty"))}


def _plain(path):
    path = os.fsdecode(path)
    if path.startswith("\\\\.\\"):        # a device: os.path.abspath("nul") on Windows
        return path[4:]
    # \\?\C:\x is C:\x, and \\?\UNC\pc\x is \\pc\x. (Any other, \\?\Volume{...} say, stays: without the prefix it would look relative.)
    if path[:8].upper() == "\\\\?\\UNC\\":
        return "\\\\" + path[8:]
    if path.startswith("\\\\?\\") and path[5:7] == ":\\":
        return path[4:]
    return path


def _behind(fd):
    """The path of the open file or folder fd. OSError when it can't be found out, also when it was deleted."""
    if sys.platform == "darwin":
        import fcntl
        path = os.fsdecode(fcntl.fcntl(fd, getattr(fcntl, "F_GETPATH", 50), bytes(1024)).split(b"\0")[0])
    else:
        path = os.readlink(f"/proc/self/fd/{fd}")
    if not os.path.isabs(path) or not os.path.samestat(os.stat(path), os.fstat(fd)):
        raise FileNotFoundError(2, "no path leads to this handle", path)
    return path


def _full(path, dir_fd=None):
    """path from the root on, as the system will take it: from the folder dir_fd, else from the current one."""
    path = _plain(path)
    if not os.path.isabs(path):
        path = os.path.join(os.getcwd() if dir_fd in (None, -1) else _behind(dir_fd), path)
    return os.path.abspath(path) if os.name == "nt" else path      # (elsewhere link/.. is not the link's own folder)


def _inside(full):
    """Is the entry itself, not what it may link to, below the run's folder (or a cache of Python's)?"""
    parent, name = os.path.split(full.rstrip("/") if os.name != "nt" else full)
    if name in ("", ".", ".."):
        entry = _real(full)
    else:
        entry = os.path.join(_real(parent), os.path.normcase(name))
    if entry.startswith(_root + os.sep) or _cleaning and entry == _root:
        return True
    if not entry.startswith(_repo + os.sep):
        return False
    parts = entry[len(_repo) + 1:].split(os.sep)
    # pytest makes its cache under the second name and then renames it
    return "__pycache__" in parts or parts[0] == ".pytest_cache" or parts[0].startswith("pytest-cache-files-")


def _check(event, path, dir_fd=None, through=False):
    try:
        full = _full(path, dir_fd)
    except (OSError, ValueError) as e:
        _refuse(event, f"{os.fsdecode(path)} (the folder it is in can't be found out: {e})")
    if event == "os.mkdir" and os.path.isdir(full):
        return          # makes nothing: makedirs(exist_ok=True) on a folder that is there
    if not _inside(full) or _is_theirs(full):
        _refuse(event, full)
    if through or full.endswith("/"):       # (link/ is the folder it leads to)
        target = os.path.realpath(full)
        if not _inside(target):
            _refuse(event, f"{full} (a link to {target})")


def _check_handle(event, fd):
    """os.chmod and the like on an open file: it can have been opened only to read."""
    if os.name == "nt":
        return
    try:
        if os.fstat(fd).st_nlink == 0:
            return      # a temporary file without a name
        full = _behind(fd)
    except OSError as e:
        _refuse(event, f"handle {fd} (what it is can't be found out: {e})")
    if not _inside(full):
        _refuse(event, full)


# About the call that runs in this thread. .how: what _open knows about an os.open. .link_itself: it was told
# not to follow links. Without that a link is taken to be followed.
_call = threading.local()
_real_open = os.open


def _open(path, flags, mode=0o777, *, dir_fd=None):
    """os.open. Its audit event doesn't tell the dir_fd, so a path relative to one is checked here."""
    how = "current folder"
    if dir_fd is not None and flags & _WRITES and not os.path.isabs(_plain(path)):
        _check("open", path, dir_fd, through=True)
        how = "checked"
    _call.how = how
    try:
        return _real_open(path, flags, mode, dir_fd=dir_fd)
    finally:
        _call.how = None


def _tell(name):
    """os.<name>, noting for the hook whether it changes a link itself or what the link points to."""
    real = getattr(os, name)
    default = not name.startswith("lch") and (name != "chmod" or os.name != "nt")

    @functools.wraps(real)
    def call(*args, **kw):
        _call.link_itself = not kw.get("follow_symlinks", default)
        try:
            return real(*args, **kw)
        finally:
            _call.link_itself = False
    return call


def _replace(name, new):
    """Puts new in the place of os.<name>, also where shutil and others ask what it can do."""
    real = getattr(os, name)
    for can in (os.supports_dir_fd, os.supports_fd, os.supports_follow_symlinks):
        if real in can:
            can.add(new)
    setattr(os, name, new)


def _refuse(event, what):
    refused.append(f"{event}: {what}")
    raise PermissionError(13, f"the tests may only change files in their own folder ({ROOT}), not this: {event}", str(what))


def _real(path):
    # (Windows' realpath can answer with \\?\ in front, for a file that another thread replaces at that moment)
    return os.path.normcase(_plain(os.path.realpath(path)))


def _content(path):
    """A checksum, or None when it can't be read (or is gone)."""
    try:
        with open(path, "rb") as f:
            return hashlib.sha256(f.read()).hexdigest()
    except OSError:
        return None


def _is_theirs(path):
    """Is it the `cinder` of the person who runs the tests? (Asked for every file that is opened: the name first.)"""
    try:
        path = os.fsdecode(path)
        return bool(_theirs) and not _cleaning and os.path.basename(path) == "cinder" and _real(path) in _theirs
    except (TypeError, ValueError):
        return False


def _check_program(event, argv, env):
    """A program about to be started: it finds the run's folders, and nothing of the person's Cinder."""
    for arg in argv or ():
        if _is_theirs(arg):
            _refuse(event, f"{os.fsdecode(arg)} (the Cinder installed here)")
    if os.name == "nt":
        return
    env = os.environ if env is None else {os.fsdecode(k): os.fsdecode(v) for k, v in env.items()}
    if argv and os.path.basename(os.fsdecode(argv[0])) == "ldconfig":
        return          # (Python's own ctypes.util.find_library, with nearly no environment)
    if not os.path.isabs(env.get("HOME", "")):       # (many programs then ask the system for the real one)
        _refuse(event, "a program without HOME, so it can find the real one")
    for name in _FOLDERS:
        # (a relative one is taken from the program's own current folder)
        if os.path.isabs(env.get(name, "")) and not _inside(os.path.realpath(env[name])):
            _refuse(event, f"a program with {name}={env[name]}")
    for folder in env.get("PATH", "").split(os.pathsep):
        if folder and (_real(folder) in _off_path or _is_theirs(os.path.join(folder, "cinder"))):
            _refuse(event, f"a program with {folder} in its PATH")


def _hook(event, args):
    if event == "open":
        path, mode, flags = args
        if isinstance(path, int) or path is None:
            return
        if _is_theirs(path):
            _refuse(event, f"{os.fsdecode(path)} (the Cinder installed here)")
        if not (set(mode or "") & set("wax+") or (flags or 0) & _WRITES):
            return
        if os.path.normcase(_plain(path)) in _DEVICES:
            return
        if mode is None and _open in os.supports_dir_fd:       # os.open, which can have a dir_fd
            how = getattr(_call, "how", None)
            if how == "checked":
                return
            if how is None and not os.path.isabs(_plain(path)):
                _refuse(event, f"{os.fsdecode(path)} (not opened through os.open, so its folder can't be found out)")
        _check(event, path, through=True)
    elif event in _CHANGES:
        for i, at in _CHANGES[event]:
            if isinstance(args[i], int):
                _check_handle(event, args[i])
            else:
                through = (event, i) in _THROUGH and not getattr(_call, "link_itself", False)
                _check(event, args[i], args[at] if at is not None and at < len(args) else None, through)
    elif event in _NEVER:
        _refuse(event, args[1] if len(args) > 1 else args)
    elif event == "subprocess.Popen":
        # The launcher writes shortcuts through PowerShell, out of this hook's sight, and names them here.
        lnk = (args[3] or os.environ).get("CINDER_LNK")
        if lnk and not _inside(_full(lnk)):
            _refuse("shortcut", lnk)
        _check_program(event, args[1] if not isinstance(args[1], (str, bytes)) else (), args[3])
    elif event in ("os.exec", "os.posix_spawn"):
        _check_program(event, (args[0], *args[1]), args[2])
    elif event == "os.system":
        _check_program(event, (), None)


def _writable_then_again(func, path, error):
    if func not in (os.unlink, os.remove, os.rmdir):
        raise error[1]
    os.chmod(path, stat.S_IWRITE | stat.S_IREAD)       # git makes its objects read-only
    func(path)


def _clean_up():
    if not _made_here or ROOT is None:
        return          # shared: it belongs to the process that made it
    if os.environ.get("CINDER_KEEP_TEST_DIR"):
        sys.stderr.write(f"kept the tests' folder: {ROOT}\n")
        return
    global _cleaning
    _cleaning = True        # only now may the folder itself go, not just what is in it
    os.chdir(REPO)
    for more in range(30)[::-1]:    # (Windows can hold a program's file for a moment after that has ended)
        try:
            shutil.rmtree(ROOT, onerror=_writable_then_again)
            return
        except OSError as e:
            if not os.path.lexists(ROOT):
                return
            if not more:
                sys.stderr.write(f"could not delete the tests' folder {ROOT}: {e}\n")
        if more:
            time.sleep(0.1)


DECOY = f"""#!/bin/sh
# Discord (Phoenix) with Cinder 0.0.0. Written by `{LAUNCHER}`. A decoy: tools/testguard.py.
echo "$*" >>"$0.started"
"""


def _decoy(root):
    """A `cinder` as an installed one, in a folder of its own. Returns the folder."""
    path = os.path.join(root, "decoy", "cinder")
    if not os.path.lexists(path):       # (else another process of this run made it)
        os.makedirs(os.path.dirname(path))
        with open(path, "w") as f:
            f.write(DECOY)
        os.chmod(path, 0o755)
    return os.path.dirname(path)


def _own_programs(root):
    """Takes the person's own folders off PATH (Linux, macOS): the ones in the home folder, and any with a Cinder in it.
    What is needed from there is linked in a folder of the run. A virtual environment stays, it is no such folder."""
    import pwd
    homes = [os.environ.get("HOME")]
    try:
        homes.append(pwd.getpwuid(os.getuid()).pw_dir)
    except KeyError:
        pass                # a user without an entry, as in some containers
    homes = {_real(h) for h in homes if h and os.path.isabs(h)} - {os.sep}
    homes = {h for h in homes if not (h + os.sep).startswith(_root + os.sep)}       # (a test process of this run: its PATH is clean)
    os.environ["PATH"] = _decoy(root) + os.pathsep + os.environ.get("PATH", os.defpath)
    folders = [f for f in os.environ["PATH"].split(os.pathsep) if os.path.isabs(f)]
    for path in {os.path.join(f, "cinder") for f in (*folders, *(os.path.join(h, ".local", "bin") for h in homes))}:
        try:
            with open(path, encoding="utf-8", errors="replace") as f:
                if LAUNCHER in f.read():
                    _theirs[_real(path)] = _content(path)
        except OSError:
            pass
    kept = []
    for folder in folders:
        real = _real(folder)
        inside = (real + os.sep).startswith(_root + os.sep)
        at_home = not inside and any((real + os.sep).startswith(h + os.sep) for h in homes)
        cinder = _is_theirs(os.path.join(folder, "cinder"))
        if not cinder and (not at_home or os.path.isfile(os.path.join(os.path.dirname(real), "pyvenv.cfg"))):
            kept.append(folder)
            continue
        if real in _off_path or not os.path.isdir(folder):
            continue
        _off_path.add(real)
        programs = [os.path.join(folder, n) for n in (TOOLS if at_home else os.listdir(folder)) if n != "cinder"]
        programs = [p for p in programs if os.path.isfile(p) and os.access(p, os.X_OK)]
        if programs:
            links = tempfile.mkdtemp(prefix="bin-", dir=root)
            for program in programs:
                os.symlink(program, os.path.join(links, os.path.basename(program)))
            kept.append(links)
    os.environ["PATH"] = os.pathsep.join(kept)


def changed():
    """What the run did to the person's own Cinder, a line for each: empty, or something got past everything above."""
    global _cleaning
    before, _cleaning = _cleaning, True         # (to look at it)
    try:
        return [f"{path} was {'removed' if not os.path.lexists(path) else 'changed'} during the run"
                for path, was in _theirs.items() if _content(path) != was] + [
                    f"{path} was started during the run" for path in _theirs if os.path.exists(path + ".started")]
    finally:
        _cleaning = before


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
    # (without the XDG ones a program takes its folders from HOME; without the last three it finds no desktop to show a message on)
    for name in [n for n in os.environ if n.startswith("XDG_")] + [
            "CINDER_DATA_DIR", "CINDER_PHOENIX", "HOMEDRIVE", "HOMEPATH", "DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "WAYLAND_DISPLAY"]:
        os.environ.pop(name, None)
    if os.name != "nt":
        folders["XDG_RUNTIME_DIR"] = os.path.join(root, "runtime")
        os.makedirs(folders["XDG_RUNTIME_DIR"], mode=0o700, exist_ok=True)
    os.environ.update(folders, PYTHONDONTWRITEBYTECODE="1")
    sys.dont_write_bytecode = True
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
    _root, _repo = _real(ROOT), _real(REPO)
    if os.name != "nt":
        _own_programs(ROOT)     # (before the next line, which moves HOME)
    _environment(ROOT)
    if os.open in os.supports_dir_fd:
        _replace("open", _open)
    for name in _TELL:
        if hasattr(os, name):
            _replace(name, _tell(name))
    sys.addaudithook(_hook)
    return ROOT


def start_alone():
    """For a test file run without pytest: a refusal the test did not notice still fails the run."""
    start()
    if "pytest" in sys.modules:
        return          # conftest.py reports there

    def verdict():
        found = refused + changed()
        if found:
            sys.stderr.write("refused, outside the tests' folder:\n  " + "\n  ".join(found) + "\n")
            sys.stdout.flush()
            sys.stderr.flush()
            _clean_up()
            os._exit(1)
    atexit.register(verdict)
