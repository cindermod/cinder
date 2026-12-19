"""Light helpers shared by update.py and the launcher (no numpy/pefile imports).

- which official Phoenix version is current (folder layout of %LOCALAPPDATA%\\Discord)
- hashes recorded in build.json so a build can be checked for staleness
"""
import hashlib, os, re, sys

# Frozen (the installed Cinder.exe, built by installer/build.py): the patcher sources ship as data
# under <bundle>/patcher (for patcher_hash) and vpcore.dll sits next to Cinder.exe.
FROZEN = bool(getattr(sys, "frozen", False))
HERE = os.path.join(sys._MEIPASS, "patcher") if FROZEN else os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
DEFAULT_SOURCE = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Discord")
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
        if v and os.path.isfile(os.path.join(source, name, "Discord.exe")):
            out.append((v, name))
    return sorted(out)


def committed_version(source):
    """Version the official updater considers current (install-state/phoenix.toml `next`), or None.
    The same file on Linux (~/.config/discord), where linux.py reads it through here.

    Discord's updater installs a new phoenix-<ver> folder next to the old one and
    then records it here, so a folder that exists but is not (yet) recorded may
    still be mid-install.
    """
    path = os.path.join(source, "install-state", "phoenix.toml")
    try:
        with open(path, encoding="utf-8", errors="replace") as f:   # a garbled file is no answer, not a crash
            text = f.read()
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
