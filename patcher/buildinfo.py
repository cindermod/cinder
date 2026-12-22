"""Light helpers shared by update.py and the launcher (no numpy/pefile imports).

- which official Phoenix version is current (folder layout of %LOCALAPPDATA%\\Discord)
- hashes recorded in build.json so a build can be checked for staleness
"""
import hashlib, json, logging, os, re, sys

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

# What never goes into a log, because people share it when they ask for help: the user's name in a path, what a
# discord:// link opens, and ids. The same for the runtime's log: runtime/core/log_clean.h.
_PRIVATE = [(re.compile(p), r) for p, r in (
    (r'(?i)(\\users\\+)[^\\/:"<>|\r\n]+', r"\1~"),
    (r'(:/Users/)[^\\/:"<>|\r\n]+', r"\1~"),   # C:/Users/John Smith; no spaces on a Mac or Linux
    (r'(/Users/|/home/)[^\\/:"<>|\s]+', r"\1~"),
    (r"""(discord://)[^\s"'<>)]+""", r"\1..."),
    (r"(?<![\d.])[1-9]\d{15,}", ":id"),
)]


def clean_log(text):
    for pattern, to in _PRIVATE:
        text = pattern.sub(to, text)
    return text


class LogFormatter(logging.Formatter):
    def format(self, record):
        return clean_log(super().format(record))   # with the traceback


class CleanStream:
    """A stream whose text goes into a log (linux.py's stderr when the launcher runs it)."""
    def __init__(self, stream):
        self._stream = stream

    def write(self, text):
        self._stream.write(clean_log(text))
        return len(text)

    def __getattr__(self, name):
        return getattr(self._stream, name)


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
