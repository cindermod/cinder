"""The newest CinderInstaller.exe, for an older one (installer/newest.h starts this):

    Cinder.exe --fetch-installer FOLDER SHOWN HAVE [HAVE ...]

FOLDER is one the old installer has just made. SHOWN is the version its button names, read from a list
nobody had checked yet. HAVE is the old installer's own version, which the new one has to be above, then
the installed Cinder's, which it must not be below: the same one again repairs it. The release's signed list comes from GitHub, and only what is in it counts from
there on: its version has to be SHOWN, and the installer has to have its size and SHA-256.

FOLDER/result.txt says how it went. Exit code 0: "<sha256> <size>" of FOLDER/INSTALLER, which the old
installer checks once more while it holds the file open, right before it starts it. Else: why not, in one
line. FOLDER/progress.txt has the percent meanwhile.
"""
import contextlib, os, re, urllib.error

import net
import updater

RELEASES = "https://github.com/cindermod/cinder/releases/download"   # the same list and files as /dl
INSTALLER = "CinderInstaller-windows-x86_64.exe"
MAX_SIZE = 512 << 20
TIMEOUT = 20    # seconds without an answer or any data
# The version goes into an address and into a text, so nothing else than a.b.c is one. (newest.h has the same.)
VERSION_RE = re.compile(r"(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}")


def numbers(version):
    """(a, b, c) of a.b.c."""
    if not isinstance(version, str) or not VERSION_RE.fullmatch(version):
        raise ValueError("that is not a version of Cinder")
    return tuple(map(int, version.split(".")))


def installer_in(m):
    """The entry of the Windows installer in a list whose signature was checked."""
    found = [f for f in m.get("files") or [] if isinstance(f, dict) and f.get("name") == INSTALLER]
    if len(found) != 1:
        raise ValueError("this release has no installer for Windows")
    f = found[0]
    if (f.get("os"), f.get("arch"), f.get("role")) != ("windows", "x86_64", "gui-installer"):
        raise ValueError("the release's list is not right")
    if not re.fullmatch(r"[0-9a-f]{64}", str(f.get("sha256"))) or type(f.get("size")) is not int \
            or not 0 < f["size"] <= MAX_SIZE:
        raise ValueError("the release's list is not right")
    return f


def fetch(folder, shown, have, opener=None):
    """Downloads the installer of release SHOWN into folder. Returns its entry in the signed list."""
    opener = opener or (lambda url: updater.open_url(url, timeout=TIMEOUT))
    want = numbers(shown)
    own, *installed = [numbers(re.split("[+-]", v)[0]) for v in have]
    if want <= own or any(want < v for v in installed):
        raise ValueError("this release is not newer than the Cinder that is here")
    if not updater.RELEASE_KEY:     # (read_manifest refuses everything then, but only after asking)
        raise ValueError("this installer has no key to check a release with")
    base = f"{RELEASES}/v{shown}"
    m, _ = updater.read_manifest(base, opener)      # (raises unless the signature is good)
    if m["version"] != shown:
        raise ValueError("the release's list is for another version")
    f = installer_in(m)
    last = [-1]

    def progress(got, size):
        if got * 100 // size != last[0]:
            last[0] = got * 100 // size
            with contextlib.suppress(OSError), open(os.path.join(folder, "progress.txt"), "w") as out:
                out.write(str(last[0]))
    # By name, from this release: the list's own addresses are those of the /dl tree.
    updater.download(f"{base}/{INSTALLER}", os.path.join(folder, INSTALLER), f["size"], f["sha256"], opener, progress)
    return f


def why(error):
    """One line for the installer's window."""
    if not net.untrusted(error):
        if isinstance(error, urllib.error.HTTPError):
            return f"GitHub answered with error {error.code}"
        if isinstance(error, (urllib.error.URLError, TimeoutError, ConnectionError)):
            return "GitHub could not be reached"
    return " ".join(net.why(error).split())[:300] or type(error).__name__


def main(args):
    """The exit code. Never an exception: a windowed program would show it in a dialog."""
    if len(args) < 3 or not os.path.isabs(args[0]) or not os.path.isdir(args[0]):
        return 2
    try:
        f = fetch(args[0], args[1], args[2:])
        code, text = 0, f"{f['sha256']} {f['size']}"
    except Exception as e:      # noqa: BLE001
        code, text = 1, why(e)
    try:
        with open(os.path.join(args[0], "result.txt"), "w", encoding="utf-8") as out:
            out.write(text)
    except OSError:
        return 1
    return code
