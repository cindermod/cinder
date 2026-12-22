"""Light helpers shared by update.py and the launcher (no numpy/pefile imports).

- which official Phoenix version is current (folder layout of %LOCALAPPDATA%\\Discord)
- hashes recorded in build.json so a build can be checked for staleness
"""
import hashlib, json, os, re, sys

# Frozen (the installed Cinder.exe, built by installer/build.py): the patcher sources ship as data
# under <bundle>/patcher (for patcher_hash) and vpcore.dll sits next to Cinder.exe.
FROZEN = bool(getattr(sys, "frozen", False))
HERE = os.path.join(sys._MEIPASS, "patcher") if FROZEN else os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
DEFAULT_SOURCE = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Discord")
# Discord's channels on Windows: the install folder under %LOCALAPPDATA% and the app's exe in each
# phoenix-<ver> folder (discord-packaging.json's runtime_executable names it too).
CHANNEL_DIRS = {"stable": "Discord", "ptb": "DiscordPTB", "canary": "DiscordCanary"}
CHANNEL_EXES = {"stable": "Discord.exe", "ptb": "DiscordPTB.exe", "canary": "DiscordCanary.exe"}
DEFAULT_RUNTIME = (os.path.join(os.path.dirname(sys.executable), "vpcore.dll") if FROZEN
                   else os.path.join(REPO, "runtime", "out", "vpcore.dll"))
# Every patcher source a Windows build depends on: a change to any of them makes builds stale.
# installer/build.py bundles exactly these (as data, for this hash) into Cinder.exe.
PATCHER_FILES = ("phxpatch.py", "update.py", "native_patterns.py", "fields.py", "native_fields.py", "cinder_symbols.py",
                 "anchor_rules.py", "native_anchors.py")

_VERSION_RE = re.compile(r"phoenix-(\d+)\.(\d+)\.(\d+)")


def parse_version(name):
    """'phoenix-2.0.101321' -> (2, 0, 101321); anything else -> None."""
    m = _VERSION_RE.fullmatch(name)
    return tuple(map(int, m.groups())) if m else None


def channel_of(source):
    """Discord's channel from its install folder's name: Discord, DiscordPTB, DiscordCanary."""
    base = os.path.basename(os.path.normpath(source)).lower()
    return "ptb" if base.endswith("ptb") else "canary" if base.endswith("canary") else "stable"


def channel_source(channel):
    """Discord's own install folder for a channel (%LOCALAPPDATA%\\DiscordPTB, ...)."""
    return os.path.join(os.path.dirname(DEFAULT_SOURCE), CHANNEL_DIRS[channel])


def app_exe(folder):
    """The app's exe (a name, not a path) in a phoenix-<ver> folder: Discord.exe, DiscordPTB.exe or
    DiscordCanary.exe. discord-packaging.json's runtime_executable when it names a file that is
    there, else the one for the channel of the install folder (Discord, DiscordPTB, ...), else any
    channel's exe that is there. Never a glob: DiscordHookHelper.exe and the like are helpers."""
    try:
        with open(os.path.join(folder, "discord-packaging.json"), encoding="utf-8") as f:
            name = json.load(f).get("runtime_executable")
        if isinstance(name, str) and name == os.path.basename(name) and name.lower().endswith(".exe") \
                and name not in (".", "..") and os.path.isfile(os.path.join(folder, name)):
            return name
    except (OSError, ValueError, AttributeError):
        pass
    guess = CHANNEL_EXES[channel_of(os.path.dirname(os.path.normpath(folder)))]
    if os.path.isfile(os.path.join(folder, guess)):
        return guess
    return next((n for n in CHANNEL_EXES.values() if os.path.isfile(os.path.join(folder, n))), guess)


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


IN_USE = 4   # update.build's result when a program runs from the old build: nothing is wrong, it can be built once that is closed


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


def sha256_file(path):
    """The one copy (linux.py and install/make_manifest.py import it)."""
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1 << 22):
            h.update(chunk)
    return h.hexdigest()


def patcher_hash(root=HERE, names=PATCHER_FILES):
    """One hash over the patcher sources (these names in root): a changed patcher means builds are
    stale. linux.py hashes every module of root with it, for its own cache."""
    h = hashlib.sha256()
    for name in names:
        h.update(name.encode() + b"\0")
        with open(os.path.join(root, name), "rb") as f:
            h.update(f.read())
    return h.hexdigest()
