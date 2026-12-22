"""Light helpers shared by update.py and the launcher (no numpy/pefile imports).

- which official Phoenix version is current (folder layout of %LOCALAPPDATA%\\Discord)
- hashes recorded in build.json so a build can be checked for staleness
"""
import hashlib, json, logging, logging.handlers, os, re, sys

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

# What never goes into a log, because people share it when they ask for help: everything after the site in an address,
# the user's name in a path, and ids. The same as runtime/core/log_clean.h, with the same cases: runtime/test/log_cases.json.
_ADDRESS = re.compile(r'''(?i:(?<=[a-z0-9+.-][a-z0-9])(?::(?:\\*/){2}([^\s"<>`]*)|(%(?:25)*3a(?:%(?:25)*2f){2})[^\s"<>`]*))''')
_SITE = re.compile(r"(?:[^/?#\\]*@)?([A-Za-z0-9_.-]*(?::[0-9]+)?)")
_FOLDERS = (
    # C:\Users\Anna Andersson, C:/users/..., /c/Users/...: a name can have spaces there.
    re.compile(r'(?i)((?:(?:(?<=:)|(?<=[/\\][a-z]))[/\\]+users[/\\]+|\\[/\\]*users[/\\]+|/[/\\]*users\\[/\\]*))[^\\/:"<>|\r\n]+'),
    # Discord has routes that begin with /users/, so without a drive only with a capital.
    re.compile(r'(/+Users/+|/+home/+)[^\\/:"<>|\s]+'))
_ID = re.compile(r"(?<!\d)(?<!\d\.)[1-9]\d{15,}")


def _site(m):
    if m[2]:
        return m[2]   # an address inside another one
    rest = m[1]
    return m[0][:len(m[0]) - len(rest)] + _SITE.match(rest)[1]


def clean_log(text):
    text = _ADDRESS.sub(_site, text)
    for folder in _FOLDERS:
        text = folder.sub(r"\1~", text)
    return _ID.sub(":id", text)


# The first line of every log. Its number goes up when more is taken out than before: a log that begins with another line
# is started again, so that the line is true for all of it (cinder_log_note in log_clean.h, install.sh, install.ps1).
LOG_NOTE = "Cinder's log (2). "
LOG_FIRST = LOG_NOTE + "No names, texts, links or ids\n"


def restart_old_logs(home):
    """Empties every log in Cinder's folder that is from before, whoever writes it, with the older half of each."""
    for folder in ("", "ptb", "canary"):
        for name in ("vpcore", "cinder", "launcher", "redirect", "install"):
            for end in (".log", ".log.1"):
                path = os.path.join(home, folder, name + end)
                try:
                    with open(path, "rb") as f:
                        old = f.readline(200)
                    if old and not old.startswith(LOG_NOTE.encode()):
                        with open(path, "wb") as f:
                            f.write(LOG_FIRST.encode())
                except OSError:
                    pass   # there is none, or it is being written


class LogFormatter(logging.Formatter):
    def format(self, record):
        return clean_log(super().format(record))   # with the traceback


class LogFile(logging.handlers.RotatingFileHandler):
    """A log of Cinder's: cleaned, and with its first line, also after the old half was put aside."""
    def __init__(self, path):
        super().__init__(path, maxBytes=1_000_000, backupCount=1, encoding="utf-8")
        self.setFormatter(LogFormatter("%(asctime)s %(levelname)s %(message)s"))

    def _open(self):
        stream = super()._open()
        if os.fstat(stream.fileno()).st_size == 0:
            stream.write(LOG_FIRST)
        return stream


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


if __name__ == "__main__":   # the launcher on Linux (linux.py): buildinfo.py FOLDER <a log of its own >>launcher.log
    restart_old_logs(sys.argv[1])
    sys.stdin.reconfigure(errors="replace")
    sys.stdout.write(clean_log(sys.stdin.read()))
