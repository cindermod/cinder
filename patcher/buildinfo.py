"""Light helpers shared by update.py and the launcher (no numpy/pefile imports).

- which official Phoenix version is current (folder layout of %LOCALAPPDATA%\\Discord)
- hashes recorded in build.json so a build can be checked for staleness
"""
import contextlib, functools, hashlib, json, logging, logging.handlers, os, re, stat, sys

# Frozen (the installed Cinder.exe, built by installer/build.py): the patcher sources ship as data
# under <bundle>/patcher (for patcher_hash) and the runtime sits next to Cinder.exe.
FROZEN = bool(getattr(sys, "frozen", False))
HERE = os.path.join(sys._MEIPASS, "patcher") if FROZEN else os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
DEFAULT_SOURCE = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Discord")
# Discord's channels on Windows: the install folder under %LOCALAPPDATA% and the app's exe in each
# phoenix-<ver> folder (discord-packaging.json's runtime_executable names it too).
CHANNEL_DIRS = {"stable": "Discord", "ptb": "DiscordPTB", "canary": "DiscordCanary"}
CHANNEL_EXES = {"stable": "Discord.exe", "ptb": "DiscordPTB.exe", "canary": "DiscordCanary.exe"}
# The runtime's file name: in Cinder's folder, in every patched build, and in the loader that the patched Discord.exe
# gets (phxpatch.add_entry_loader, winarm64_patch.py). A patch map records that loader, so another name needs new maps,
# and a cinder_min in them that keeps older Cinders away.
RUNTIME_DLL = "cindercore.dll"
OLD_RUNTIME_DLL = "vpcore.dll"   # its name before Cinder 0.96.0


def runtime_in(folder):
    """The runtime's path in Cinder's folder. An updater or install.ps1 from before 0.96.0 puts the new release's
    runtime there under its old name; the next build copies it under the new one."""
    new, old = os.path.join(folder, RUNTIME_DLL), os.path.join(folder, OLD_RUNTIME_DLL)
    return old if os.path.isfile(old) and not os.path.isfile(new) else new


def rename_old_runtime(runtime, app):
    """The path to use for `runtime`. In Cinder's installed folder `app` a runtime with the old name gets the new one.
    Never in a downloaded update (its receipt lists every file) or in app.prev (the older Cinder looks for the old name).
    Deletes and replaces nothing: when something has the new name already, or a link is in the way, all stays as it is."""
    norm = lambda p: os.path.normcase(os.path.abspath(p))                                        # noqa: E731
    if norm(runtime) != norm(os.path.join(app, OLD_RUNTIME_DLL)):
        return runtime
    new, home = os.path.join(app, RUNTIME_DLL), os.path.dirname(app)
    above = [os.path.dirname(home)] if os.path.basename(home) in ("ptb", "canary") else []      # Cinder\ptb\app: Cinder too
    try:
        if not os.path.lexists(new) and not any(map(_is_link, (*above, home, app, runtime))):
            os.rename(runtime, new)      # one step: the file always has one of the two names. Windows refuses a name that is taken
    except OSError:      # another Cinder.exe did it just now, or the file is in use: the next run tries again
        pass
    return runtime_in(app)


def _is_link(path):
    st = os.lstat(path)
    return stat.S_ISLNK(st.st_mode) or bool(getattr(st, "st_file_attributes", 0) & 0x400)   # FILE_ATTRIBUTE_REPARSE_POINT: junctions too


DEFAULT_RUNTIME = (runtime_in(os.path.dirname(sys.executable)) if FROZEN
                   else os.path.join(REPO, "runtime", "out", RUNTIME_DLL))
# Every patcher source a Windows build depends on: a change to any of them makes builds stale.
# installer/build.py bundles exactly these (as data, for this hash) into Cinder.exe.
PATCHER_FILES = ("phxpatch.py", "update.py", "native_patterns.py", "fields.py", "native_fields.py", "cinder_symbols.py",
                 "anchor_rules.py", "native_anchors.py", "look_elements.py")
# What finds Discord's functions on the Mac. A signed Mac map is only taken when exactly these made it
# (mac_finders_hash), so a change to one of them sends every Mac back to scanning until there are new maps.
MAC_FINDERS = ("mac_symbols.py", "macho.py", "native_anchors.py", "mac_ui_symbols.py")

# What never goes into a log, because people share it when they ask for help: everything after the site in an address,
# the user's name in a path, and ids. The same as runtime/core/log_clean.h, with the same cases: runtime/test/log_cases.json.
_ADDRESS = re.compile(r'''(?i:(?<=[a-z0-9+.-][a-z0-9])(?::(?:\\*/){2}([^\s"<>`]*)|(%(?:25)*3a(?:%(?:25)*2f){2})[^\s"<>`]*))''')
_SITE = re.compile(r"(?:[^/?#\\]*@)?([A-Za-z0-9_.-]*(?::[0-9]+)?)")
_FOLDERS = (
    # C:\Users\Alice Example, C:/users/..., /c/Users/...: a name can have spaces there.
    re.compile(r'(?i)((?:(?:(?<=:)|(?<=[/\\][a-z]))[/\\]+users[/\\]+|\\[/\\]*users[/\\]+|/[/\\]*users\\[/\\]*))[^\\/:"<>|\r\n]+'),
    # Discord has routes that begin with /users/, so without a drive only with a capital.
    re.compile(r'(/+Users/+|/+home/+)[^\\/:"<>|\s]+'))
_ID = re.compile(r"(?<!\d)(?<!\d\.)[1-9]\d{15,}")


def _site(m):
    if m[2]:
        return m[2]   # an address inside another one
    rest = m[1]
    return m[0][:len(m[0]) - len(rest)] + _SITE.match(rest)[1]


@functools.lru_cache(maxsize=None)
def _own_home(home):
    """[(pattern, what takes its place)] for the user's own home folder on Linux. It can be anywhere, and its name can have a space
    in it, where the rules for all others would end. The same as clean_log in install/install.sh."""
    found = []
    for at in dict.fromkeys((os.path.realpath(home), home)) if home else ():
        at = at.rstrip("/")
        if at.startswith("/") and "\n" not in at:
            near = at[:at.rindex("/") + 1]
            found.append((re.compile(re.escape(at) + "(?![0-9A-Za-z_])"), (near if near.endswith("/home/") else "") + "~"))
    return found


def clean_log(text):
    if sys.platform.startswith("linux"):
        for folder, instead in _own_home(os.environ.get("HOME")):
            text = folder.sub(lambda _: instead, text)
    text = _ADDRESS.sub(_site, text)
    for folder in _FOLDERS:
        text = folder.sub(r"\1~", text)
    return _ID.sub(":id", text)


# The first line of every log. Its number goes up when more is taken out than before: a log that begins with another line
# is started again, so that the line is true for all of it (cinder_log_note in log_clean.h, install.sh, install.ps1).
LOG_NOTE = "Cinder's log (3). "
LOG_FIRST = LOG_NOTE + "No names, texts, links or ids\n"


LOGS = ("cindercore", "vpcore", "cinder", "launcher", "redirect", "install")
CHANNELS = ("ptb", "canary")    # folders in Cinder's own


class NotALog(OSError):
    """There is something else where a log should be, or in a folder that isn't the user's own."""


class NotAFolder(NotALog):
    """The channel's folder is something else: a link, for example."""


def open_log(home, name, create=True):
    """A log of Cinder's in its folder home ("launcher.log", "ptb/launcher.log"), open for reading and adding, as a file
    descriptor. Everything that reads, empties or adds to one goes through this. People can put a link to another file
    there, or a second name of one (a hard link): what is written would go into that file. So it is opened without
    following a link and then looked at through the open file, and only a regular file with one name counts, in a folder
    that is the user's own. Nothing can be swapped in between, as nothing is opened a second time.
    home itself may be a link: some keep Cinder's data on another disk. A channel's folder in it may not. Behind such a
    link can be any folder, and names like install.log exist in many.

    NotALog for anything else: that stays exactly as it is, and this log isn't written. There is no other file instead.
    Nobody would look for it, and it would need the same care everywhere. The other logs say so (restart_old_logs).
    FileNotFoundError when there is none and create is False. The same in runtime/core/log_file.h."""
    try:
        with _folder(home, name) as (at, file):
            return _open_windows(at, file, create) if os.name == "nt" else _open_posix(at, file, create)
    except (NotALog, FileNotFoundError):
        raise
    except OSError as e:
        raise NotALog(e.errno, f"can't be written ({e.strerror})", name) from None


@contextlib.contextmanager
def _folder(home, name):
    """The folder of this log, checked and held open: a descriptor, on Windows its path. With the file's name."""
    channel, file = os.path.split(os.path.normpath(name))
    if channel and channel not in CHANNELS:
        raise NotALog(f"no folder of Cinder's: {channel}")
    if os.name == "nt":
        with _hold_windows(home, True), _hold_windows(os.path.join(home, channel), False) if channel else contextlib.nullcontext():
            yield os.path.join(home, channel), file
        return
    at = os.open(home, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        if os.fstat(at).st_uid != os.geteuid():
            raise NotALog("the folder is somebody else's")
        if channel:
            try:
                into = os.open(channel, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=at)
            except FileNotFoundError:
                raise
            except OSError:
                raise NotAFolder("no plain folder") from None
            os.close(at)
            at = into
            if os.fstat(at).st_uid != os.geteuid():
                raise NotAFolder("the folder is somebody else's")
        yield at, file
    finally:
        os.close(at)


def _open_posix(at, file, create):
    # O_NONBLOCK: a pipe with nobody at its other end must not hold up the start.
    fd = os.open(file, os.O_RDWR | os.O_APPEND | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC | (os.O_CREAT if create else 0), 0o600, dir_fd=at)
    st = os.fstat(fd)
    if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_uid != os.geteuid():
        os.close(fd)
        raise NotALog("not a plain file with one name")
    return fd


def _windows():
    """The functions of Windows that this needs, and a way to open something."""
    import ctypes
    from ctypes import wintypes as w
    k, adv = ctypes.WinDLL("kernel32", use_last_error=True), ctypes.WinDLL("advapi32", use_last_error=True)

    class Info(ctypes.Structure):       # BY_HANDLE_FILE_INFORMATION
        _fields_ = [("attributes", w.DWORD), ("times", w.DWORD * 6), ("volume", w.DWORD), ("size", w.DWORD * 2), ("links", w.DWORD), ("index", w.DWORD * 2)]
    ptr = ctypes.POINTER(w.LPVOID)
    k.CreateFileW.restype, k.CreateFileW.argtypes = w.HANDLE, [w.LPCWSTR, w.DWORD, w.DWORD, w.LPVOID, w.DWORD, w.DWORD, w.HANDLE]
    k.CloseHandle.argtypes, k.LocalFree.argtypes = [w.HANDLE], [w.HLOCAL]
    k.GetFileInformationByHandle.argtypes = [w.HANDLE, ctypes.POINTER(Info)]
    k.GetCurrentProcess.restype = w.HANDLE
    adv.GetSecurityInfo.argtypes = [w.HANDLE, ctypes.c_int, w.DWORD, ptr, ptr, ptr, ptr, ptr]
    adv.EqualSid.argtypes, adv.IsWellKnownSid.argtypes = [w.LPVOID, w.LPVOID], [w.LPVOID, ctypes.c_int]
    adv.OpenProcessToken.argtypes = [w.HANDLE, w.DWORD, ctypes.POINTER(w.HANDLE)]
    adv.GetTokenInformation.argtypes = [w.HANDLE, ctypes.c_int, w.LPVOID, w.DWORD, ctypes.POINTER(w.DWORD)]

    def handle(path, access, share, how, follow):
        # FILE_FLAG_BACKUP_SEMANTICS: folders too. FILE_FLAG_OPEN_REPARSE_POINT: a link itself, not what it points to.
        h = k.CreateFileW(path, access, share, None, how, 0x02000000 | (0 if follow else 0x00200000), None)
        if h == w.HANDLE(-1).value:
            raise ctypes.WinError(ctypes.get_last_error())
        return h
    return ctypes, w, k, adv, Info, handle


@contextlib.contextmanager
def _hold_windows(folder, follow):
    """Checks whose folder this is and holds it: until it is let go, nobody can rename it or put a link in its place."""
    ctypes, w, k, adv, Info, handle = _windows()
    owner, sd, info = w.LPVOID(), w.LPVOID(), Info()
    wrong = NotALog if follow else NotAFolder
    try:
        at = handle(folder, 0x80000000, 7 if follow else 3, 3, follow)      # GENERIC_READ; without FILE_SHARE_DELETE
    except FileNotFoundError:
        raise
    except OSError as e:
        raise wrong(e.errno, f"can't be opened ({e.strerror})") from None
    try:
        if not k.GetFileInformationByHandle(at, ctypes.byref(info)) or info.attributes & (0x10 if follow else 0x410) != 0x10:      # a folder, and no link
            raise wrong("no plain folder")
        if adv.GetSecurityInfo(at, 1, 1, ctypes.byref(owner), None, None, None, ctypes.byref(sd)) or not owner:
            raise wrong("nobody knows whose folder it is")
        # The administrators, the system, and everybody (a disk without owners) count as well: nobody else can make those.
        if not any(adv.IsWellKnownSid(owner, kind) for kind in (26, 22, 1)):
            token, me, n = w.HANDLE(), ctypes.create_string_buffer(256), w.DWORD()
            if not adv.OpenProcessToken(k.GetCurrentProcess(), 8, ctypes.byref(token)):
                raise wrong("nobody knows who this is")
            got = adv.GetTokenInformation(token, 1, me, len(me), ctypes.byref(n))      # TokenUser
            k.CloseHandle(token)
            if not got or not adv.EqualSid(owner, ctypes.cast(me, ctypes.POINTER(w.LPVOID))[0]):
                raise wrong("the folder is somebody else's")
        yield
    finally:
        if sd:
            k.LocalFree(sd)
        k.CloseHandle(at)


def _open_windows(folder, file, create):
    import msvcrt
    ctypes, w, k, adv, Info, handle = _windows()
    h = handle(os.path.join(folder, file), 0xC0000000, 7, 4 if create else 3, False)     # to read and write
    info = Info()
    if not k.GetFileInformationByHandle(h, ctypes.byref(info)) or info.attributes & 0x410 or info.links != 1:    # a link or a folder
        k.CloseHandle(h)
        raise NotALog("not a plain file with one name")
    return msvcrt.open_osfhandle(h, os.O_APPEND | os.O_NOINHERIT)


_CORE = re.compile(r"[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3} ")
_LAUNCHER = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2},[0-9]{3} ")
_INSTALL = re.compile(r"===== [0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}  install\.")
_SAID = re.compile(r"cinder: |Cinder: |Cinder |Discord .* Cinder")     # on Linux launcher.log also had what its helpers said


def log_start(name, head):
    """What a file with the name of a log begins with, going by its first 4 KB: "now", our line; "older", like a log Cinder
    wrote before that line; "empty"; or "foreign", like nothing Cinder ever wrote. That one is somebody else's.
    The same in runtime/core/log_clean.h, install/install.sh and install.ps1, with the cases in runtime/test/log_starts.json."""
    if not head:
        return "empty"
    name = os.path.basename(name)
    lines = [ln for ln in head.decode("utf-8", "replace").removeprefix("\ufeff").split("\n") if ln.strip(" \t\r")]
    if not lines:
        return "older"          # nothing to keep
    if lines[0].startswith("Cinder's log"):
        return "now" if lines[0].startswith(LOG_NOTE) else "older"
    if name.startswith("launcher."):
        return "older" if any(_LAUNCHER.match(ln) or _SAID.match(ln) for ln in lines) else "foreign"
    shape = _CORE if name.startswith(("cindercore.", "vpcore.", "cinder.")) else _INSTALL if name.startswith("install.") else _LAUNCHER
    return "older" if shape.match(lines[0]) else "foreign"


def _restart(fd, name, fill):
    """Empties the open log when it is one of Cinder's from before our first line. fill: one that is empty gets that line
    too. NotALog when it doesn't begin as a log of Cinder's: then nothing is changed."""
    os.lseek(fd, 0, os.SEEK_SET)
    start = log_start(name, os.read(fd, 4096))
    if start == "foreign":
        raise NotALog("not a log of Cinder's")
    if start == "older":
        os.ftruncate(fd, 0)
    if start == "older" or fill and start == "empty":
        os.write(fd, LOG_FIRST.encode())


def _is_plain(at, file):
    """Whether there is nothing by this name in the folder, or only a plain file with one name. For renaming, which never
    follows a link: this only keeps a link or a folder where it is."""
    try:
        st = os.lstat(os.path.join(at, file)) if os.name == "nt" else os.stat(file, dir_fd=at, follow_symlinks=False)
    except FileNotFoundError:
        return True
    except OSError:
        return False
    return stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and not getattr(st, "st_file_attributes", 0) & 0x400


def _is_ours(home, name):
    """Whether nothing of somebody else's has this name: there is nothing, or a log of Cinder's."""
    try:
        fd = open_log(home, name, create=False)
    except FileNotFoundError:
        return True
    except OSError:
        return False
    try:
        return log_start(name, os.read(fd, 4096)) != "foreign"
    finally:
        os.close(fd)


def restart_old_logs(home):
    """Empties every log in Cinder's folder that is from before, whoever writes it, with the older half of each. Gives
    what nobody writes to, because it is something else (open_log). A channel's folder is there once, and not its logs."""
    refused = []
    for channel in ("", *CHANNELS):
        for name in (log + end for log in LOGS for end in (".log", ".log.1")):
            name = f"{channel}/{name}" if channel else name
            try:
                fd = open_log(home, name, create=False)
            except FileNotFoundError:
                continue
            except NotAFolder:
                refused.append(channel)
                break
            except OSError:
                refused.append(name)
                continue
            try:
                _restart(fd, name, False)
            except OSError:
                refused.append(name)
            finally:
                os.close(fd)
    return refused


def log_to(log, home, name):
    """Sends this logger's lines into the log of that name in home, and starts old logs there again first. When something
    else is in its place there is no log file, and that is said once. Gives whether there is one."""
    refused, written = restart_old_logs(home), True
    try:
        log.addHandler(LogFile(home, name))
    except OSError as e:
        written = False
        log.addHandler(logging.NullHandler())
        if sys.stderr is not None:
            print(f"cinder: {name} isn't written: {e.args[-1] if len(e.args) == 1 else e.strerror}. "
                  "Move away what is there, and Cinder makes a new one.", file=sys.stderr)
    for what in refused:
        if what != name:
            log.warning("%s isn't a plain file or folder of Cinder's: it is left as it is, and nothing is written to it", what)
    return written


def read_log(home, name):
    """The text of a log. NotALog when something else is there: that isn't shown as if it was Cinder's."""
    with os.fdopen(open_log(home, name, create=False), "rb") as f:
        f.seek(0)
        return f.read().decode("utf-8", "replace").replace("\r\n", "\n")


class LogFormatter(logging.Formatter):
    def format(self, record):
        return clean_log(super().format(record))   # with the traceback


class LogFile(logging.handlers.RotatingFileHandler):
    """A log of Cinder's: cleaned, and with its first line, also after the old half was put aside."""
    def __init__(self, home, name):
        self.home, self.log = home, name
        super().__init__(os.path.join(home, name), maxBytes=1_000_000, backupCount=1, encoding="utf-8")
        self.setFormatter(LogFormatter("%(asctime)s %(levelname)s %(message)s"))

    def _open(self):
        fd = open_log(self.home, self.log)
        try:
            _restart(fd, self.log, True)
            return os.fdopen(fd, "a", encoding=self.encoding, errors="replace")
        except OSError:
            os.close(fd)
            raise

    def doRollover(self):
        """The full half gets the name .1. When something else has that name, this log starts again instead."""
        if self.stream:
            self.stream.close()
            self.stream = None
        moved, ours = False, _is_ours(self.home, self.log + ".1")
        with _folder(self.home, self.log) as (at, file):
            if ours and _is_plain(at, file) and _is_plain(at, file + ".1"):
                moved = True
                with contextlib.suppress(OSError):      # another program has it open: it grows on, until it can be renamed
                    if os.name == "nt":
                        os.replace(os.path.join(at, file), os.path.join(at, file + ".1"))
                    else:
                        os.replace(file, file + ".1", src_dir_fd=at, dst_dir_fd=at)
        if not moved:
            fd = open_log(self.home, self.log)
            os.ftruncate(fd, 0)
            os.close(fd)
        self.stream = self._open()


_VERSION_RE = re.compile(r"phoenix-(\d+)\.(\d+)\.(\d+)")


def parse_version(name):
    """'phoenix-2.0.101321' -> (2, 0, 101321); anything else -> None."""
    m = _VERSION_RE.fullmatch(name)
    return tuple(map(int, m.groups())) if m else None


class UnknownChannel(ValueError):
    """Nothing says whether a Discord is the stable, PTB or canary one."""


def _packaging(folder):
    """discord-packaging.json of a phoenix-<ver> folder (Discord's own notes about its files), {} without a usable one."""
    try:
        with open(os.path.join(folder, "discord-packaging.json"), encoding="utf-8") as f:
            said = json.load(f)
        return said if isinstance(said, dict) else {}
    except (OSError, ValueError, RecursionError):
        return {}


def _files_channel(folder):
    """The channel that Discord's own files in a phoenix-<ver> folder name, else None."""
    said = _packaging(folder).get("channel")
    if isinstance(said, str) and said in CHANNEL_DIRS:
        return said
    there = [ch for ch, exe in CHANNEL_EXES.items() if os.path.isfile(os.path.join(folder, exe))]
    return there[0] if len(there) == 1 else None


def channel_of(source, name):
    """Discord's channel of source\\<name>: what its own files say, else what Cinder wrote down when it downloaded that copy
    (.cinder-phoenix: version, channel), else the other builds in the folder (for a build that isn't there yet). Never from
    the folder's name: Cinder's own copy is in a folder "phoenix" on every channel. UnknownChannel when nothing says it."""
    ch = _files_channel(os.path.join(source, name))
    if ch:
        return ch
    try:
        with open(os.path.join(source, ".cinder-phoenix"), encoding="utf-8", errors="replace") as f:
            said = (f.read(200).split("\n") + [""])[1].strip()
    except OSError:
        said = ""
    if said == "pinned":       # a release's tested build, which is always stable's
        return "stable"
    if said in CHANNEL_DIRS:
        return said
    try:
        others = {_files_channel(os.path.join(source, n)) for n in os.listdir(source) if parse_version(n)} - {None}
    except OSError:
        others = set()
    if len(others) == 1:
        return others.pop()
    raise UnknownChannel(f"can't tell if {name} is Discord's stable, PTB or canary version, so no patch map was looked for")


def win_discord(source, name):
    """The Discord a patch map for source\\<name> must be made for (mapapply.check_map). UnknownChannel: see channel_of."""
    return {"build": name.split("-", 1)[1], "platform": "win", "arch": "x64", "channel": channel_of(source, name)}


def channel_source(channel):
    """Discord's own install folder for a channel (%LOCALAPPDATA%\\DiscordPTB, ...)."""
    return os.path.join(os.path.dirname(DEFAULT_SOURCE), CHANNEL_DIRS[channel])


def app_exe(folder):
    """The app's exe (a name, not a path) in a phoenix-<ver> folder: Discord.exe, DiscordPTB.exe or
    DiscordCanary.exe. discord-packaging.json's runtime_executable when it names a file that is
    there, else the one for the channel of the install folder (Discord, DiscordPTB, ...), else any
    channel's exe that is there. Never a glob: DiscordHookHelper.exe and the like are helpers."""
    name = _packaging(folder).get("runtime_executable")
    if isinstance(name, str) and name == os.path.basename(name) and name.lower().endswith(".exe") \
            and name not in (".", "..") and os.path.isfile(os.path.join(folder, name)):
        return name
    install = os.path.basename(os.path.dirname(os.path.normpath(folder))).lower()
    guess = CHANNEL_EXES[next((ch for ch, d in CHANNEL_DIRS.items() if install == d.lower()), "stable")]
    if os.path.isfile(os.path.join(folder, guess)):
        return guess
    return next((n for n in CHANNEL_EXES.values() if os.path.isfile(os.path.join(folder, n))), guess)


def is_arm64(folder):
    """Whether the Discord in a phoenix-<ver> folder is the one for Windows on ARM, which has the same version numbers. Its
    program decides, not the PC: the x64 one works there too. False when it can't be told (installer/pe.h, install.ps1 Pe-Arch)."""
    try:
        with open(os.path.join(folder, app_exe(folder)), "rb") as f:
            head = f.read(4096)
    except OSError:
        return False
    at = int.from_bytes(head[0x3c:0x40], "little")
    return len(head) >= 0x40 and head[:2] == b"MZ" and head[at:at + 6] == b"PE\0\0\x64\xaa"


def folder_name(version):
    """Accept 'phoenix-2.0.1' or '2.0.1'; return the folder name."""
    return version if version.startswith("phoenix-") else f"phoenix-{version}"


def installed_versions(source):
    """[(version tuple, folder name)] of complete phoenix-* folders, oldest first."""
    try:
        names = os.listdir(source)
    except OSError:
        return []
    out = []
    for name in names:
        v = parse_version(name)
        if v and os.path.isfile(os.path.join(source, name, app_exe(os.path.join(source, name)))):
            out.append((v, name))
    return sorted(out)


def committed_version(source):
    """Version the official updater considers current (install-state/phoenix.toml `next`), or None.

    Discord's updater installs a new phoenix-<ver> folder next to the old one and
    then records it here, so a folder that exists but is not (yet) recorded may
    still be mid-install.
    """
    path = os.path.join(source, "install-state", "phoenix.toml")
    try:
        text = open(path, encoding="utf-8").read()
    except OSError:
        return None
    m = re.search(r'^\s*next\s*=\s*"([^"]+)"', text, re.M)
    return m.group(1) if m else None


def pick_version(source):
    """Folder name of the Phoenix build to use, or None if nothing is installed.

    Prefers the version install-state records as current when its folder is
    complete; otherwise the newest complete folder.
    """
    vs = installed_versions(source)
    if not vs:
        return None
    names = {n for _, n in vs}
    c = committed_version(source)
    if c and folder_name(c) in names:
        return folder_name(c)
    return vs[-1][1]


IN_USE = 8   # update.build's result when a program runs from the old build: nothing is wrong, it can be built once that is closed


def running_from(folder, unsure=False):
    """The name of a program that runs from folder (Windows), or None. Windows lets such a folder be moved,
    and most of it be deleted, when nothing in it is open and the program was started in another directory.
    Asked of the exes and not of the process list: that goes on naming a moved program's old place. Windows
    refuses to open a running exe for writing (32, a sharing violation), wherever it is now.
    An exe that can't be opened for another reason (5: read-only, no right to) may be running or not, and
    so may one in a folder that can't be read: unsure=True counts both, for a caller that is about to delete."""
    if os.name != "nt":
        return None     # (elsewhere a running program keeps its files when they are moved or deleted)
    import _winapi, time
    unread = []
    for root, _, files in os.walk(folder, onerror=unread.append):
        for f in files:
            if not f.lower().endswith(".exe"):
                continue
            for _ in range(10):     # a virus scanner that looks at it lets go of it soon
                try:
                    _winapi.CloseHandle(_winapi.CreateFile(os.path.join(root, f), _winapi.GENERIC_WRITE, 3, 0,
                                                           _winapi.OPEN_EXISTING, 0, 0))     # 3: shared
                    held = False
                except OSError as e:
                    held = e.winerror in (32, 33) or unsure and e.winerror not in (2, 3)    # (2, 3: gone)
                if not held:
                    break
                time.sleep(0.1)
            else:
                return f
    unread = [e for e in unread if getattr(e, "winerror", None) not in (2, 3)]     # (2, 3: gone)
    if unsure and unread:
        return f"a program in {os.path.basename(unread[0].filename or folder)} (can't be read)"
    return None


def app_content_id(hashes):
    """Stable fingerprint of installed application files, independent of archive metadata."""
    return hashlib.sha256(json.dumps(hashes, sort_keys=True, separators=(",", ":")).encode("ascii")).hexdigest()


def sha256_file(path):
    """The one copy (linux.py and install/make_manifest.py import it)."""
    with open(path, "rb") as f:
        # Startup checks the entire file. Reuse a buffer even on Python 3.9 and 3.10.
        file_digest = getattr(hashlib, "file_digest", None)
        if file_digest is not None:
            return file_digest(f, "sha256").hexdigest()
        h = hashlib.sha256()
        buf = memoryview(bytearray(256 * 1024))
        while True:
            n = f.readinto(buf)
            if n == 0:
                break
            if n is None:
                raise BlockingIOError("file read would block")
            h.update(buf[:n])
    return h.hexdigest()


def patcher_hash(root=HERE, names=PATCHER_FILES):
    """One hash over the patcher sources (these names in root): a changed patcher means builds are
    stale. linux.py hashes only the modules of its app with it (app_modules), for its own cache."""
    h = hashlib.sha256()
    for name in names:
        h.update(name.encode() + b"\0")
        with open(os.path.join(root, name), "rb") as f:
            h.update(f.read())
    return h.hexdigest()


def mac_finders_hash(root=HERE):
    """One hash over MAC_FINDERS in root. Line endings don't count: maps can be made in a checkout on
    Windows, and the Mac app is built from one on a Mac."""
    h = hashlib.sha256()
    for name in MAC_FINDERS:
        with open(os.path.join(root, name), "rb") as f:
            text = f.read().replace(b"\r\n", b"\n")
        h.update(f"{name}\0{len(text)}\0".encode() + text)
    return h.hexdigest()


def map_finders(m):
    """The mac_finders_hash of the finders behind a map, or None when the map doesn't say."""
    checks = m.get("checks")
    said = checks.get("scanner") if isinstance(checks, dict) else None
    found = re.search(r" finders:([0-9a-f]{64})\Z", said) if isinstance(said, str) else None
    return found[1] if found else None


DISCORD_BUILD_RE = re.compile(r"phoenix-[0-9]+\.[0-9]+\.[0-9]+(\.partial|\.old-[0-9]{10}(-[0-9]+)?)?")   # as is_build_name in installer.cpp


def is_link(path):
    """A symbolic link, a junction, or anything else that leads somewhere else. True when that can't be told."""
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        return False
    except OSError:
        return True
    return stat.S_ISLNK(st.st_mode) or bool(getattr(st, "st_file_attributes", 0) & 0x400)   # FILE_ATTRIBUTE_REPARSE_POINT


def mounted_in(path):
    """Is another disk or folder mounted at path or anywhere below it? Yes too when that cannot be found out.
    (Linux; elsewhere only at path itself)"""
    real = os.path.realpath(path)
    try:
        with open("/proc/self/mountinfo", "rb") as f:   # (bytes: the locale can have another encoding than the disk)
            # (the kernel writes a space, a tab, a newline and a backslash in a path as \\040, \\011, \\012 and \\134)
            points = [re.sub(rb"\\([0-7]{3})", lambda m: bytes([int(m[1], 8) & 255]), line.split(b" ")[4]) for line in f]
    except (OSError, IndexError):
        if sys.platform.startswith("linux"):
            return True
        points = []
    here = os.fsencode(real.rstrip(os.sep) + os.sep)
    return os.path.ismount(real) or any((p + b"/").startswith(here) for p in points)


def discord_in(folder):
    """The first folder in FOLDER (or that one) that has a copy of Discord's app, or can't be read; None without one. The same
    signs as the installers' is_phoenix: the marker, Discord's own state, .cinder-keep, or a build. No link is followed."""
    if is_link(folder) or not os.path.isdir(folder):
        return None
    try:
        with os.scandir(folder) as it:
            names = {e.name.lower(): e.path for e in it}
    except OSError:
        return folder
    if names.keys() & {".cinder-phoenix", ".cinder-keep"} or os.path.isfile(os.path.join(folder, "install-state", "phoenix.toml")) or any(
            DISCORD_BUILD_RE.fullmatch(n) and os.path.isdir(p) for n, p in names.items()):
        return folder
    return next(filter(None, map(discord_in, names.values())), None)


def overlap(a, b):
    """Whether two folders are the same one, or one is in the other, however their paths are written."""
    a, b = (os.path.normcase(os.path.realpath(p)) for p in (a, b))
    try:
        return os.path.commonpath((a, b)) in (a, b)
    except ValueError:   # (on two drives)
        return False


if __name__ == "__main__":   # the launcher on Linux (linux.py): buildinfo.py FOLDER <what a helper said
    home = sys.argv[1]
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    said = clean_log(sys.stdin.read())
    restart_old_logs(home)
    try:
        log_fd = open_log(home, "launcher.log")
        _restart(log_fd, "launcher.log", True)
        with os.fdopen(log_fd, "ab") as out:
            out.write(said.encode("utf-8", "replace"))
    except OSError as e:
        sys.exit(f"launcher.log isn't written: {e}")
