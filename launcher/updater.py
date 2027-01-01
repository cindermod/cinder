"""Cinder's own updates on Windows (docs/updater.md): check, stage, apply, roll back.

The watcher (Cinder.exe --watch, there while Discord is open) calls tick() on every round:

1. check: every CHECK_EVERY seconds (or on request) read the release manifest from the base URL,
   compare its version with app\\version.txt; never a lower or equal one, never one that was
   rolled back, never one that does not list the installed Discord build.
2. stage (mode "auto", the default, or an "install"/"restart" request): download the Windows files into
   updates\\<version>\\, check size and SHA-256, unpack Cinder.exe's folder there with the runtime
   next to it; staged.json is written last, so a stage cut short is never used.
3. apply, once no Discord started by Cinder and no other Cinder.exe from app\\ runs: the watcher
   starts the staged copy as `Cinder.exe --apply-update <version>` and exits (app\\ cannot be
   swapped while a process runs from it). apply_update() swaps app\\ (the old one stays as
   app.prev), patches Discord with the new release (`app\\Cinder.exe --build-only`) and starts the
   new watcher; when the patch fails it puts app.prev back, starts the old watcher and records the
   rollback, so that release is not tried again.

State for the launcher, the runtime's notice and the Updater page: update.json (atomic). Requests
from the runtime: update-request.json ({"action": "check" | "install" | "restart"}).
launcher.json "updates": "auto", "notify" or "off". Without it: auto, but while Cinder is paused it asks first (mode_now). A
value nobody knows, or a damaged launcher.json, counts as notify. "update_base" overrides the base URL
(else install.json "base_url", else DEFAULT_BASE, the /dl tree: manifest.json and <version>/<name>).
With no base at all (DEFAULT_BASE None), nothing is checked. A pinned release key requires a
detached OpenSSH signature before decoding remote offers. Notify mode still requires consent
for the exact version and build shown. Start with a trusted installer or launcher.

The applier holds update.lock while it swaps app\\ and patches; update.json "applying" records
what it was doing, so a round after a crash can finish the rollback (handoff_rollback). Between the
swap's two renames there is no app\\ and nothing that could look: way_back() covers that moment.
"""
import base64, contextlib, hashlib, json, os, re, shutil, stat, sys, tempfile, time, urllib.parse, uuid

if not getattr(sys, "frozen", False):
    sys.path.append(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "patcher"))
import buildinfo  # noqa: E402
from buildinfo import discord_in as _discord_in, is_link as _is_link  # noqa: E402

SCHEMA = 1
DEFAULT_BASE = "https://cinder.inimi.dev/dl"   # the installers' default (install.ps1 $CinderDefaultBase)
NO_BASE = None   # base_of() when no release location is configured: nothing is checked
# Installers before the real URL recorded their placeholder as install.json "base_url" (and so do
# installs made from it since): it means "the default", never a place to ask.
PLACEHOLDER_BASES = ("https://cinder.example/dl",)
CHECK_EVERY = 6 * 3600
RETRY_EVERY = 1800   # after a failed check or download, or a failed install (transient)
APPLY_TRIES = 3      # installs of one release (hand-offs, transient patch failures) before it is given up
IN_USE_TRIES = 5     # EXIT_IN_USE this often in a row without an open Discord: from then on only every IN_USE_EVERY
IN_USE_EVERY = 6 * 3600
LAUNCHER_ENDS = 30     # seconds an install waits for a Cinder.exe that is about to end, or still starts (that can take 10 right after Windows started)
NO_APP_ENDS = 10       # the same while app\ is missing: a click then starts app.prev, and the one of 1.0.0 waits 20 for app\ (leave_prev)
START_AGAIN = (0.5, 1, 2)   # seconds between the tries to start Discord after an install, when Windows refuses it
BUILD_TIMEOUT = 1800   # the new release's --build-only (a patch is minutes, never half an hour)
EXIT_REPORTED = 2    # --build-only: the patcher itself reported these inputs as failed (cinder.py)
EXIT_IN_USE = 8      # --build-only (buildinfo.IN_USE): Discord ran from the old build, or launcher.json could not be read; try again
OS_ARCH = ("windows", "x86_64")
ARM = ("windows", "aarch64")   # as install/make_manifest.py names it
MODES = ("notify", "auto", "off")   # (what counts without one: mode_of, mode_now)
USER_AGENT = "cinder-updater"


def _log(msg, *args):
    import logging
    logging.getLogger("cinder").info("update: " + msg, *args)


def _warn(msg, *args):
    import logging
    logging.getLogger("cinder").warning("update: " + msg, *args)


class Paths:
    arm = False   # not a path: the Discord there is now is the one for Windows on ARM (cinder.updater_paths)

    @property
    def os_arch(self):
        """Whose files and list of a release count: those for the Discord there is, not for this Cinder or the PC."""
        return ARM if self.arm else OS_ARCH

    def __init__(self, home):
        self.home = home
        self.app = os.path.join(home, "app")
        self.prev = os.path.join(home, "app.prev")
        self.builds = os.path.join(home, "builds")
        self.updates = os.path.join(home, "updates")
        self.state = os.path.join(home, "update.json")
        self.request = os.path.join(home, "update-request.json")
        self.record = os.path.join(home, "install.json")
        self.config = os.path.join(home, "launcher.json")
        self.script = os.path.join(home, "install.ps1")
        self.lock = os.path.join(home, "update.lock")

    def stage(self, version):
        """updates\\<version>; ValueError for anything but a version (it comes from a manifest and
        from update.json, and the folder is deleted with rmtree)."""
        if not isinstance(version, str) or not VERSION_RE.fullmatch(version):
            raise ValueError(f"not a release version: {version!r}")
        p = os.path.abspath(os.path.join(self.updates, version))
        if os.path.dirname(p) != os.path.abspath(self.updates):
            raise ValueError(f"not a release version: {version!r}")
        return p


# ---------------------------------------------------------------- small helpers

def read_json(path):
    try:
        with open(path, encoding="utf-8-sig") as f:   # (an editor may have added the mark: still a whole file)
            v = json.load(f)
    except (OSError, ValueError):
        return {}
    return v if isinstance(v, dict) else {}


class Damaged(dict):
    """The settings when launcher.json is there but holds none (cut short, broken by hand): empty, and what they said is lost."""


class SettingsUnreadable(PermissionError):
    """Windows refuses to have a file with settings read, also after some tries: nobody knows what it says."""


def read_patiently(path):
    """What a json file holds. Windows can refuse the read while another program has the file or just replaces it: tried
    again for a second, then SettingsUnreadable. FileNotFoundError or ValueError when it is missing or malformed."""
    for more in range(20)[::-1]:
        try:
            with open(path, encoding="utf-8-sig") as f:
                return json.load(f)
        except PermissionError as e:
            if not more:
                raise SettingsUnreadable(e.errno, e.strerror, str(path)) from e
            time.sleep(0.05)


def read_settings(path):
    """read_json for a file whose settings decide something: SettingsUnreadable instead of an empty answer."""
    try:
        v = read_patiently(path)
    except (FileNotFoundError, ValueError):
        return {}
    return v if isinstance(v, dict) else {}


def write_json(path, obj):
    """Atomic: a temp file of its own in the same folder, renamed over path (retried while a scanner
    or a reader holds the file), as launcher-state.json is written."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=os.path.basename(path) + ".", suffix=".tmp", dir=os.path.dirname(path))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(obj, f, indent=1)
            f.flush()
            os.fsync(f.fileno())   # else a power cut can leave the new name on an empty file
        for i in range(20):
            try:
                os.replace(tmp, path)
                tmp = None
                return
            except PermissionError:
                if i == 19:
                    raise
                time.sleep(0.05)
    finally:
        if tmp:
            with contextlib.suppress(OSError):
                os.remove(tmp)


@contextlib.contextmanager
def file_lock(path, timeout=10):
    """A lock on path held for the block: a byte lock (msvcrt) on Windows, flock elsewhere, so
    another process (and another open of the file in this one) sees it as held. Raises
    TimeoutError."""
    lock, unlock = _lockers()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    f = open(path, "a+")
    deadline = time.monotonic() + timeout
    while True:
        try:
            lock(f)
            break
        except OSError:
            if time.monotonic() >= deadline:
                f.close()
                raise TimeoutError(f"{path} is held")
            time.sleep(0.2)
    try:
        yield
    finally:
        with contextlib.suppress(OSError):
            unlock(f)
        f.close()


def _lockers():
    """(lock, unlock) for file_lock; lock raises OSError while another holder has it."""
    if os.name == "nt":
        import msvcrt

        def lock(f):
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)

        def unlock(f):
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
    else:
        import fcntl

        def lock(f):
            fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)

        def unlock(f):
            fcntl.flock(f.fileno(), fcntl.LOCK_UN)
    return lock, unlock


def lock_held(path):
    """True while another process holds path's lock (the applier's update.lock)."""
    if not os.path.exists(path):
        return False
    try:
        with file_lock(path, timeout=0):
            return False
    except TimeoutError:
        return True
    except (OSError, ImportError):
        return False


def now_iso(t=None):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))


# "0.3.1+1a2b3c4-dirty"; no / or \, and no dot at the end (Windows drops it from a folder name)
VERSION_RE = re.compile(r"(\d+)\.(\d+)\.(\d+)(?:[+-][0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?")


def parse_version(v):
    """'0.15.0' or '0.15.0+abc' -> (0, 15, 0); anything else (also '0.15.0+/../..') -> None."""
    m = VERSION_RE.fullmatch(str(v or "").strip())
    return tuple(map(int, m.groups()[:3])) if m else None


def installed_build(paths):
    """app\\version.txt: the build id the installers and releases write ("0.14.0+abc1234"); without
    it (an older CinderInstaller.exe install) the Apps & Features DisplayVersion (the same build id).
    None when neither is there."""
    try:
        with open(os.path.join(paths.app, "version.txt"), encoding="utf-8-sig") as f:
            return f.read().strip() or None
    except FileNotFoundError:
        pass
    except (OSError, UnicodeError):
        return None
    if os.path.isfile(os.path.join(paths.app, "Cinder.exe")):
        v = display_version(paths)
        return v if parse_version(v) else None
    return None


def channel_suffix(paths):
    """"", "-ptb" or "-canary": each channel's Cinder has registry entries of its own, named as both
    installers name them (install.ps1, installer.cpp)."""
    leaf = os.path.basename(os.path.normpath(paths.home)).lower()
    return f"-{leaf}" if leaf in ("ptb", "canary") else ""


def uninstall_key(paths):
    return r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Cinder" + channel_suffix(paths)


def display_version(paths):
    """This Cinder's Apps & Features DisplayVersion (HKCU), or None."""
    with contextlib.suppress(OSError, ImportError):
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, uninstall_key(paths)) as k:
            v = winreg.QueryValueEx(k, "DisplayVersion")[0]
            return v if isinstance(v, str) else None
    return None


def mode_of(cfg, unset="notify"):
    """launcher.json's "updates"; unset: what counts when it isn't there (mode_now here, linux_update.mode_now on Linux). A value nobody knows, or settings
    that are damaged, may have been a "notify" or an "off": never more automatic than notify."""
    if "updates" not in cfg:
        return "notify" if isinstance(cfg, Damaged) else unset
    return cfg["updates"] if cfg["updates"] in MODES else "notify"


def mode_now(cfg, discord_build):
    """The mode on Windows: automatic when the user chose none. But that is no yes for a Discord build that Cinder is paused
    for: there it asks first, as in notify. Only an "auto" the user chose doesn't."""
    return mode_of(cfg, "notify" if paused_for(cfg, discord_build) else "auto")


def base_of(cfg, record):
    """The release location: launcher.json "update_base", else install.json "base_url" (absent for
    GUI-installer installs), else DEFAULT_BASE. NO_BASE when none is configured."""
    for v in (cfg.get("update_base"), record.get("base_url")):
        if isinstance(v, str) and v and v.rstrip("/") not in PLACEHOLDER_BASES:
            return v.rstrip("/")
    return DEFAULT_BASE or NO_BASE


def local_ok():
    return os.environ.get("CINDER_ALLOW_LOCAL") == "1"


# ---------------------------------------------------------------- fetching (https only)

def _HttpsOnly(url):
    """Load the network stack only for an update. A normal launch needs just the local state."""
    import net

    class Redirects(net.HttpsOnly):
        def __init__(self, address):
            super().__init__()
            self.chain = [address]

        def redirect_request(self, req, fp, code, msg, headers, newurl):
            new = super().redirect_request(req, fp, code, msg, headers, newurl)
            self.chain.append(newurl)
            return new

    return Redirects(url)


def named_url(chain):
    """The last URL of a redirect chain that still names the file asked for. A host that redirects
    the manifest to storage or a CDN under a URL without the file name (GitHub's release assets
    do) must not make the release's other files resolve against that URL."""
    want = urllib.parse.urlsplit(chain[0]).path.rsplit("/", 1)[-1]
    for u in reversed(chain):
        if urllib.parse.urlsplit(u).path.rsplit("/", 1)[-1] == want:
            return u
    return chain[0]


def open_url(url, timeout=60):
    """A readable response for an https:// URL (redirects only to https), or a local file when
    CINDER_ALLOW_LOCAL=1 (testing). Returns (stream, the URL that names the file (named_url) or path)."""
    if url.lower().startswith("https://"):
        import net
        import urllib.request
        handler = _HttpsOnly(url)
        opener = net.build_opener(handler)
        r = opener.open(urllib.request.Request(url, headers={"User-Agent": USER_AGENT}), timeout=timeout)
        return r, named_url(handler.chain + [r.geturl()])
    path = url[len("file:///"):] if url.lower().startswith("file:///") else url
    if local_ok() and os.path.isfile(path):
        return open(path, "rb"), path
    raise ValueError(f"refusing {url} (not https)")


def join(base, rel):
    """rel (a manifest url) against base (a URL or a local folder). Absolute https stays."""
    if rel.lower().startswith("https://"):
        return rel
    if base.lower().startswith("https://"):
        return base.rstrip("/") + "/" + rel.lstrip("/")
    return os.path.join(base, *rel.split("/"))


def files_base(final_manifest_url):
    """Where the manifest's relative urls (<version>/<name> in the /dl tree) point: the folder of the
    manifest URL that open_url returned (named_url: after redirects, the last one that still names
    manifest.json)."""
    if final_manifest_url.lower().startswith("https://"):
        return final_manifest_url.rsplit("/", 1)[0]
    return os.path.dirname(final_manifest_url)


RELEASE_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGR3fBcGomojMv7a2b5QLU2OqN/Wy/uyVFGzxLqHKjYN'


def _ssh_strings(blob, count):
    """count length-prefixed fields, and nothing after them."""
    out = []
    for _ in range(count):
        n = int.from_bytes(blob[:4], "big")
        if len(blob) < 4 + n:
            raise ValueError("cut short")
        out.append(blob[4:4 + n])
        blob = blob[4 + n:]
    if blob:
        raise ValueError("something after the end")
    return out


def _ssh_string(data):
    return len(data).to_bytes(4, "big") + data


def verify_manifest(data, signature, namespace=b"cinder-release-json", key=None):
    """Raises ValueError unless signature is `ssh-keygen -Y sign`'s, made with key (RELEASE_KEY) over exactly
    these bytes. Checked here and not by ssh-keygen, which a machine may not have: without it nobody
    there could update. The format is OpenSSH's PROTOCOL.sshsig."""
    pinned = key or RELEASE_KEY
    if not pinned:
        raise ValueError("no release signing key pinned in this build")
    import ed25519   # patcher/, in Cinder.exe already for the patch maps
    try:
        lines = signature.decode("ascii").strip().splitlines()
        if lines[0] != "-----BEGIN SSH SIGNATURE-----" or lines[-1] != "-----END SSH SIGNATURE-----":
            raise ValueError("not an SSH signature")
        blob = base64.b64decode("".join(lines[1:-1]), validate=True)
        if blob[:10] != b"SSHSIG\0\0\0\1":
            raise ValueError("not a version 1 SSH signature")
        key, space, reserved, hashed, sig = _ssh_strings(blob[10:], 5)
        # The signature names its own key, purpose and hash: none of them is taken on trust.
        if key != base64.b64decode(pinned.split()[1], validate=True):
            raise ValueError("made with another key")
        if space != namespace or reserved or hashed not in (b"sha512", b"sha256"):
            raise ValueError("made for something else")
        kind, public = _ssh_strings(key, 2)
        sig_kind, raw = _ssh_strings(sig, 2)
        if kind != b"ssh-ed25519" or sig_kind != kind:
            raise ValueError("not an Ed25519 signature")
        signed = b"SSHSIG" + b"".join(map(_ssh_string, (
            space, reserved, hashed, hashlib.new(hashed.decode(), data).digest())))
        if not ed25519.verify(public, signed, raw):
            raise ValueError("not made for this manifest")
    except (ValueError, IndexError) as e:
        raise ValueError(f"release signature verification failed: {e}") from e


def read_manifest(base, opener=open_url):
    """(manifest, base for its files). Raises ValueError for anything that is not a Cinder manifest."""
    stream, final = opener(join(base, "manifest.json"))
    with contextlib.closing(stream):
        data = stream.read((4 << 20) + 1)
    if len(data) > 4 << 20:
        raise ValueError("release manifest too large")
    remote = base.lower().startswith("https://") or not local_ok()
    if remote:   # (always, also in a build without a key: verify_manifest refuses everything then)
        stream, _ = opener(join(files_base(final), "manifest.json.sig"))
        with contextlib.closing(stream):
            signature = stream.read(16385)
        if not signature or len(signature) > 16384:
            raise ValueError("invalid release signature size")
        verify_manifest(data, signature)
    try:
        m = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as e:
        raise ValueError(f"the manifest is not JSON ({e})")
    if not isinstance(m, dict) or m.get("schema") != 1 or m.get("name") != "cinder":
        raise ValueError("that is not a Cinder manifest (schema 1)")
    if not parse_version(m.get("version")) or m["version"] != m["version"].strip():
        raise ValueError(f"the manifest's version is not a.b.c: {m.get('version')!r}")
    return m, files_base(final)


def assets(m, os_arch=OS_ARCH):
    """{role: file entry} of what Windows needs: app (Cinder.exe's folder), runtime (cindercore.dll)
    and the install.ps1 the Apps & Features entry runs. Raises ValueError when one is missing."""
    out = {}
    for f in m.get("files") or []:
        if not isinstance(f, dict):
            continue
        if (f.get("os"), f.get("arch")) == os_arch and f.get("role") in ("app", "runtime"):
            out.setdefault(f["role"], f)
        elif f.get("role") == "script" and f.get("name") == "install.ps1":
            out.setdefault("script", f)
    missing = [r for r in ("app", "runtime", "script") if r not in out]
    if missing:
        raise ValueError(f"the release has no {', '.join(missing)} for {'-'.join(os_arch)}")
    for f in out.values():
        if not re.fullmatch(r"[0-9a-f]{64}", str(f.get("sha256", ""))) or not isinstance(f.get("size"), int):
            raise ValueError(f"{f.get('name')}: no sha256/size in the manifest")
        if "/" in f["name"] or "\\" in f["name"] or f["name"] in (".", ".."):
            raise ValueError(f"bad file name {f['name']!r}")
    return out


def supports(m, discord_build, os_arch=OS_ARCH):
    """True when the release lists this Discord build (a.b.c) or lets unlisted builds run. False for one
    it lists as bad (install/compat.json)."""
    if not discord_build:
        return True
    d = (m.get("discord") or {}).get("-".join(os_arch)) or {}
    if discord_build in (d.get("builds") or {}):
        return discord_build in good_builds(d)
    return d.get("unlisted") == "try"


def is_for_arm(m):
    """Whether a release has all its files and a list for Windows on ARM. An odd entry is none."""
    key = "-".join(ARM)
    try:
        d = m["discord"][key]
        return key not in (m.get("missing") or ()) and all(isinstance(f["url"], str) and f["url"] for f in assets(m, ARM).values()) \
            and all(isinstance(b, dict) for b in (d.get("builds") or {}).values())
    except (AttributeError, KeyError, TypeError, ValueError):
        return False


def good_builds(d):
    """The Discord builds a manifest's "discord" entry lists, without the ones known not to work."""
    return sorted(v for v, b in (d.get("builds") or {}).items() if (b or {}).get("status") != "bad")


def bad_builds(d):
    """The ones it says don't work (install/compat.json "bad")."""
    return sorted(v for v, b in (d.get("builds") or {}).items() if (b or {}).get("status") == "bad")


def known_bad(paths, cfg, record, opener=open_url):
    """The Discord builds the release on the server says don't work. The list of a release older than the
    installed one doesn't count. Raises OSError or ValueError when it can't be read."""
    base = base_of(cfg, record)
    if base is NO_BASE:
        return []
    m, _ = read_manifest(base, opener)
    have = parse_version(installed_build(paths))
    if have and parse_version(m["version"]) < have:
        return []
    if paths.arm and not is_for_arm(m):
        return []
    return bad_builds((m.get("discord") or {}).get("-".join(paths.os_arch)) or {})


def staged_supports(paths, s, discord_build):
    """supports() and runs_from_map() for a downloaded release, by its staged.json."""
    if not discord_build:
        return True
    if s.get("arch", OS_ARCH[1]) != paths.os_arch[1]:   # (Discord's versions have the same numbers for both)
        return False
    if discord_build in s["discord_builds"]:
        return True
    if discord_build in (s.get("discord_bad") or ()):
        return False
    return s.get("unlisted") == "try" or built_from_map(paths, discord_build)


def runs_from_map(paths, m, discord_build):
    """Whether Cinder already runs on this Discord build because a signed patch map fits it, and the
    release doesn't say that the build is bad: then it needs no entry in the release's list."""
    d = (m.get("discord") or {}).get("-".join(paths.os_arch)) or {}
    if not discord_build or discord_build in (d.get("builds") or {}):
        return False
    return built_from_map(paths, discord_build)


def built_from_map(paths, discord_build):
    if paths.arm:   # (a build that is there is one of the x64 Discord with that number: this Cinder makes none for ARM)
        return False
    info = read_json(os.path.join(paths.builds, buildinfo.folder_name(discord_build), "build.json"))
    return isinstance(info, dict) and info.get("status") == "ok" and bool(info.get("patch_map"))


def download(url, dest, size, sha, opener=open_url, progress=None):
    """Fetch url into dest and check size and SHA-256; a file that fails is deleted."""
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    h = hashlib.sha256()
    got = 0
    stream, _ = opener(url)
    try:
        with contextlib.closing(stream), open(dest + ".part", "wb") as out:
            while chunk := stream.read(1 << 20):
                out.write(chunk)
                h.update(chunk)
                got += len(chunk)
                if got > size:   # never more than the manifest says
                    raise ValueError(f"{os.path.basename(dest)}: more than the {size} bytes the manifest says")
                if progress:
                    progress(got, size)
        if got != size:
            raise ValueError(f"{os.path.basename(dest)}: got {got} bytes, the manifest says {size}")
        if h.hexdigest() != sha.lower():
            raise ValueError(f"{os.path.basename(dest)}: SHA-256 mismatch")
        os.replace(dest + ".part", dest)
    except BaseException:
        with contextlib.suppress(OSError):
            os.remove(dest + ".part")
        raise


# ---------------------------------------------------------------- state

class StateUnreadable(OSError):
    """update.json is there, but it can't be opened or read now (a scanner holds it, its permissions)."""


def _state_file(paths):
    """What update.json holds: None when there is none, {} when it is broken. StateUnreadable when that
    can't be told now: it may name a download, so nobody may take it for an empty one."""
    try:
        with open(paths.state, encoding="utf-8-sig") as f:
            v = json.load(f)
    except FileNotFoundError:
        return None
    except OSError as e:
        raise StateUnreadable(f"could not read update.json ({e.strerror or type(e).__name__})") from e
    except ValueError:
        return {}
    return v if isinstance(v, dict) else {}


def load_state(paths) -> dict:
    """update.json; "idle" only when there is none. A broken one is a failed check: a new check writes it again,
    and complete downloads stay until then. StateUnreadable: leave everything as it is, the next round reads it."""
    st = _state_file(paths)
    if st is None:
        st = {}
    elif not st:
        st = {"state": "failed", "error": "Cinder could not read its update record. Check for updates again."}
    st.setdefault("schema", SCHEMA)
    st.setdefault("state", "idle")
    return st


def save_state(paths, st):
    st["schema"] = SCHEMA
    try:
        try:
            with file_lock(paths.state + ".lock", timeout=5):
                write_json(paths.state, st)
        except (TimeoutError, ImportError):
            write_json(paths.state, st)
    except OSError as e:
        _warn("could not save %s: %s", paths.state, e)
        return False
    return True


def record_saved(paths, st):
    """save_state, and what a rollback goes by ("state", "applying") reads back from the disk as it is in st."""
    if not save_state(paths, st):
        return False
    disk = read_json(paths.state)
    return all(disk.get(k) == st.get(k) for k in ("state", "applying"))


def update_state(paths, fn):
    """load, fn(state), save, all under update.json.lock (the launcher and the watcher both write)."""
    try:
        with file_lock(paths.state + ".lock", timeout=10):
            st = load_state(paths)   # (StateUnreadable: nothing is written over it)
            r = fn(st)
            st["schema"] = SCHEMA
            write_json(paths.state, st)
            return r
    except (TimeoutError, ImportError, OSError) as e:
        _warn("could not update %s: %s", paths.state, e)
        return None


UNFINISHED = ("applying", "rollback-pending")   # an install that must be finished or rolled back first


def given_up(st, version, discord_build):
    """True when this release was given up for this Discord build: its own patcher reported the
    build as failed, or it failed APPLY_TRIES times. A new Discord build offers it again."""
    last = st.get("last") or {}
    return last.get("result") in ("rolled-back", "not-installed") and last.get("version") == version \
        and last.get("discord") == discord_build


def attempts(st, version):
    a = st.get("attempts")
    return int(a.get("count") or 0) if isinstance(a, dict) and a.get("version") == version else 0


def not_a_try(st, version):
    """Discord or another installer was in the way: this install doesn't count, and nothing holds the next one off."""
    if attempts(st, version):
        st["attempts"]["count"] -= 1
    st.pop("retry_after", None)
    st.pop("retry_for", None)


def hold_off(st, version, now=None, every=RETRY_EVERY):
    """After a failed or cut-short install: this release not again before every. Scoped to
    the release by "retry_for", so a newer one staged meanwhile goes in at once. "retry_after"
    stays a plain number: an older watcher (float(st["retry_after"])) still reads the state."""
    st["retry_after"] = (time.time() if now is None else now) + every
    st["retry_for"] = version


def held_off(st, version, now):
    """True while version waits out its hold_off. Without "retry_for" (written by an older
    updater) the window holds off whichever release is staged, as it did then."""
    try:
        until = float(st.get("retry_after") or 0)
    except (TypeError, ValueError):
        return False
    who = st.get("retry_for")
    return until > now and (who is None or who == version)


TAKING = ".taking"     # update-request.json.<time>.<id>.taking: a request a round has taken
TAKING_STALE = 600    # seconds: one this old was left by a round that died while reading it


def take_request(paths, full=False, now=None):
    """The runtime's request ("check", "install", "restart"), removed once read; None if none.
    full: (action, the request as read), for the scope an approval names (approval_of).
    The file is first renamed to a name of this round's own (atomic): a request the runtime writes
    while it is read stays in update-request.json for the next round instead of being removed
    unread. Taken files left by a round that died (by the time in their name) are removed."""
    now = time.time() if now is None else now
    d, base = os.path.split(paths.request)
    with contextlib.suppress(OSError):
        for name in os.listdir(d):
            if name.startswith(base + ".") and name.endswith(TAKING):
                with contextlib.suppress(ValueError, OSError):
                    if now - int(name[len(base) + 1:].split(".")[0]) > TAKING_STALE:
                        os.remove(os.path.join(d, name))
    mine = f"{paths.request}.{int(now)}.{uuid.uuid4().hex}{TAKING}"
    try:
        os.replace(paths.request, mine)
    except OSError:   # none waiting (or being written just now: the next round takes it)
        return (None, {}) if full else None
    try:
        req = read_json(mine)
    finally:
        with contextlib.suppress(OSError):
            os.remove(mine)
    req = req if isinstance(req, dict) else {}
    a = req.get("action")
    a = a if a in ("check", "install", "restart") else None
    return (a, req) if full else a


def give_back_request(paths, body):
    """A round that could not read update.json did nothing for the request it took: the next one gets it, unless
    a newer one waits. A link fails when there is one, so a click at this very moment is never replaced."""
    if not body:
        return
    mine = f"{paths.request}.{int(time.time())}.{uuid.uuid4().hex}{TAKING}"   # (left behind, take_request removes it)
    try:
        write_json(mine, body)
        try:
            os.link(mine, paths.request)
        except FileExistsError:
            pass
        except OSError:   # a file system without links: "x" fails too when there is one
            with contextlib.suppress(FileExistsError), open(paths.request, "x", encoding="utf-8") as f:
                json.dump(body, f)
    except OSError as e:
        _warn("could not keep the request for the next round: %s", e)
    finally:
        with contextlib.suppress(OSError):
            os.remove(mine)


def approval_of(st, discord_build):
    """What a yes while Cinder is paused is for: the release shown (version and build) and the
    Discord build it is for. A yes for anything else does not count (tick)."""
    return {"version": st.get("latest"), "build": st.get("latest_build") or st.get("latest"), "discord": discord_build}


def staged(paths, version, build=None):
    """The staged.json of a complete stage of version, or None. With build: only a stage of that
    exact build (a release can be republished under the same version with another build)."""
    try:
        d = paths.stage(version)
    except ValueError:
        return None
    s = read_json(os.path.join(d, "staged.json"))
    if s.get("trust") != RELEASE_KEY or s.get("version") != version or not os.path.isfile(os.path.join(d, "app", "Cinder.exe")):
        return None
    if build is not None and s.get("build") != build:
        return None
    return s


def staged_latest(paths, st):
    """The stage of the release update.json names, exactly its build (latest_build), or None."""
    v = st.get("latest")
    return staged(paths, v, st.get("latest_build") or v) if v else None


def agreed(st, discord_build, paused_here):
    """In notify mode a wish counts only while it is for the release update.json names: exactly its
    version and build, and the Discord build when it names one (a yes to ask(), which while
    paused must name it)."""
    wf = st.get("wanted_for")
    if not st.get("wanted") or not isinstance(wf, dict):
        return False
    a = approval_of(st, discord_build)
    if paused_here:
        return wf == a
    return wf.get("version") == a["version"] and wf.get("build") == a["build"] \
        and wf.get("discord", a["discord"]) == a["discord"]


def paused_for(cfg, discord_build):
    """Whether Cinder is paused for this Discord build."""
    paused = str(cfg.get("paused") or "").removeprefix("phoenix-")
    return bool(paused) and paused == discord_build


def waiting(paths, cfg, st, discord_build, now=None):
    """The version of a complete download that only waits until Discord is closed: agreed to (or the mode is auto), and not
    held off after a try that failed. Else None."""
    mode, version = mode_now(cfg, discord_build), st.get("latest")
    if mode == "off" or st.get("state") != "staged" or not version or not staged_latest(paths, st):
        return None
    if mode != "auto" and not agreed(st, discord_build, paused_for(cfg, discord_build)):
        return None
    if held_off(st, version, time.time() if now is None else now) or attempts(st, version) >= APPLY_TRIES:
        return None
    return version


def _directory(path):
    import stat
    info = os.lstat(path)
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise OSError("the download contains a redirected path")
    if stat.S_ISDIR(info.st_mode):
        return True
    if not stat.S_ISREG(info.st_mode):
        raise OSError("the download contains a special file")
    return False


def _digest(path):
    if _directory(path):
        raise OSError("expected a regular file in the download")
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _payload(app, script):
    """Exactly the files the updater will install, including the bundled libraries.
    listdir raises on an unreadable directory, unlike a default os.walk."""
    result = {"install.ps1": _digest(script)}
    todo = [("app", app)]
    while todo:
        key, path = todo.pop()
        if _directory(path):
            todo.extend((key + "/" + name, os.path.join(path, name)) for name in os.listdir(path))
        else:
            result[key] = _digest(path)
    return result


def _verified_stage(paths, st, discord_build=None):
    """Check the receipt saved at download and re-read the payload. This detects
    damage between runs. It does not authenticate the release publisher."""
    version = st.get("latest")
    expected = st.get("stage_sha256")
    if not version or not expected:
        return None
    try:
        folder = paths.stage(version)
        if not _directory(paths.updates) or not _directory(folder):
            return None
        if _digest(os.path.join(folder, "staged.json")) != expected:
            return None
        s = staged_latest(paths, st)
        if not s or parse_version(s.get("build")) != parse_version(version):
            return None
        if not staged_supports(paths, s, discord_build):
            return None
        if s.get("payload") == _payload(os.path.join(folder, "app"), os.path.join(folder, "install.ps1")):
            return s
    except (OSError, ValueError):
        pass
    return None


def _ready_to_install(paths, st, version, current, discord_build):
    """Both the watcher and the applier check independently. A different release
    may have been installed or queued while the watcher was waiting."""
    if st.get("state") != "staged" or st.get("latest") != version:
        return None
    scope = st.get("wanted_for")
    if st.get("mode") == "notify" and scope:
        expected = approval_of(st, discord_build)
        if isinstance(scope, dict) and "discord" not in scope:
            expected.pop("discord")
        if scope != expected:
            for key in ("wanted", "wanted_for", "restart"):
                st.pop(key, None)
            save_state(paths, st)
            return None
    target, have = parse_version(version), parse_version(current)
    if not target or not have or target <= have:
        st.update(state="idle", current=current, error="Could not confirm this update is newer. Check for updates again.")
        for key in ("wanted", "wanted_for", "attempts", "retry_after", "retry_for"):
            st.pop(key, None)
    else:
        s = _verified_stage(paths, st)
        if not s:
            error = ("The download is incomplete or changed. Check for updates to download it again."
                     if st.get("stage_sha256") else
                     "This download has no file checks. Check for updates again or run the latest Cinder installer.")
            st.update(state="failed", error=error)
            st.pop("stage_sha256", None)
        elif not staged_supports(paths, s, discord_build):
            st.update(state="available", error=f"Cinder {version} does not list Discord {discord_build} yet")
        else:
            return s
    st.pop("restart", None)
    save_state(paths, st)
    return None


# ---------------------------------------------------------------- check and stage

def _matching_launcher(paths, files):
    """Return file hashes only for the exact signed launcher, libraries, file list and script."""
    try:
        app = files["app"]
        if not app.get("content_sha256") or not app.get("list_sha256") or not _directory(paths.app):
            return None
        if _digest(paths.script) != files["script"]["sha256"]:
            return None
        listing = os.path.join(paths.app, APP_LIST)
        if _directory(listing):
            return None
        with open(listing, "rb") as f:
            data = f.read((1 << 20) + 1)
        if len(data) > 1 << 20 or hashlib.sha256(data).hexdigest() != app["list_sha256"]:
            return None
        hashes = {}
        seen = set()
        for name in data.decode("utf-8").splitlines():
            if name.casefold() in seen or name.casefold() in (APP_LIST, "version", "version.txt"):
                return None
            seen.add(name.casefold())
            if name == buildinfo.RUNTIME_DLL:
                continue
            if not PLAIN_PATH.fullmatch(name) or name.casefold() == buildinfo.RUNTIME_DLL:
                return None
            folder = paths.app
            parts = name.split("/")
            for part in parts[:-1]:
                folder = os.path.join(folder, part)
                if not _directory(folder):
                    return None
            hashes[name] = _digest(os.path.join(folder, parts[-1]))
        if "Cinder.exe" not in hashes or buildinfo.RUNTIME_DLL not in seen or buildinfo.app_content_id(hashes) != app["content_sha256"]:
            return None
        return {**hashes, APP_LIST: app["list_sha256"]}
    except (OSError, KeyError, TypeError, ValueError):
        return None


def installed_matches(paths, manifest):
    """Skip an offer only when the runtime also matches. Older manifests follow the regular path."""
    try:
        files = assets(manifest, paths.os_arch)
        return (_matching_launcher(paths, files) is not None
                and _digest(os.path.join(paths.app, buildinfo.RUNTIME_DLL)) == files["runtime"]["sha256"])
    except (OSError, KeyError, TypeError, ValueError):
        return False


def check(paths, cfg, record, discord_build, opener=open_url, now=None):
    """Read the manifest and update the state. Returns (state, manifest or None, files base)."""
    st = load_state(paths)
    if st.get("state") in UNFINISHED:   # app\ may hold the failed release: the rollback comes first
        return st, None, None
    now = time.time() if now is None else now
    cur = installed_build(paths)
    st.update(mode=mode_now(cfg, discord_build), current=cur, checked=now_iso(now), checked_at=now, error=None)
    base = base_of(cfg, record)
    if base is NO_BASE:
        st.update(state="idle", error="no release location is configured for this build")
        save_state(paths, st)
        return st, None, None
    st["resume_stage"] = st["state"] == "staged" or (st["state"] == "checking" and st.get("resume_stage", False))
    st["state"] = "checking"
    save_state(paths, st)
    resume = st.pop("resume_stage")
    try:
        m, fbase = read_manifest(base, opener)
    except Exception as e:   # network, TLS, JSON: try again at the next interval
        import net
        # A release already downloaded stays ready to install.
        st.update(state="staged" if resume and _verified_stage(paths, st, discord_build) else "failed",
                  error=f"Cinder could not check for updates.\n{net.why(e)}")
        save_state(paths, st)
        _warn("update check: %s: %s", type(e).__name__, e)
        return st, None, None
    latest = m["version"]
    st.update(latest=latest, latest_build=m.get("build") or latest, released=m.get("released"), urgent=m.get("urgent") is True,
              notes=m.get("notes") if isinstance(m.get("notes"), str) else None,
              notes_url=m.get("notes_url") if str(m.get("notes_url", "")).startswith("https://") else None)
    have = parse_version(cur)
    if have is None:
        st.update(state="idle", error="Cinder could not find its version number in app\\version.txt.")
    elif parse_version(latest) <= have:
        st["state"] = "idle"
    elif given_up(st, latest, discord_build):
        st.update(state="idle", error=f"Cinder {latest} did not work with Discord {discord_build or ''}. Cinder rolled back to the previous version and will wait for an update to either app.")
    # No install or repair is needed when every payload already matches.
    # A changed release still has to pass all compatibility checks below.
    elif installed_matches(paths, m):
        st["state"] = "idle"
    elif paths.arm and not is_for_arm(m):
        st.update(state="available", error=f"Cinder {latest} does not support Windows on ARM yet.")
    elif not supports(m, discord_build, paths.os_arch) and not runs_from_map(paths, m, discord_build):
        st.update(state="available", error=f"Cinder {latest} does not yet list Discord {discord_build} as supported.")
    elif parse_version(m.get("min_updater")) and parse_version(m["min_updater"]) > have:
        st.update(state="available", error=f"To update to Cinder {latest}, download the latest Cinder installer and select Repair / Update.")
    else:
        st["state"] = "staged" if _verified_stage(paths, st, discord_build) else "available"   # another build: staged again
    if st["state"] not in ("available", "staged"):
        # nothing the user could have asked to install: a stale request must not keep the watcher busy
        for k in ("restart", "wanted", "wanted_for"):
            st.pop(k, None)
    if not save_state(paths, st):   # on the disk "latest" is another release: a download now would be recorded as that one
        return st, None, None
    return st, m, fbase


def _stage_entry(name):
    """Release folders, private workspaces and pre-upgrade scratch folders only."""
    if VERSION_RE.fullmatch(name):
        return True
    if name.startswith((".new-", ".old-")):
        return bool(VERSION_RE.fullmatch(name[5:]))
    return name.endswith((".new", ".old")) and bool(VERSION_RE.fullmatch(name[:-4]))


def _mounted_in(path):
    # (On Windows a mounted disk is a kind of link: _is_link knows it, and rmtree doesn't go into one.)
    return os.name != "nt" and buildinfo.mounted_in(path)


def _clear(paths, path):
    """Deletes one of Cinder's own folders in updates, as another one takes its name. OSError when updates is a link (nothing
    is deleted behind one) or somebody has put a copy of Discord's app in that folder (install.ps1 -Dir)."""
    if _is_link(paths.updates):
        raise OSError(f"{paths.updates} is a link. Delete the link, then update again.")
    found = _discord_in(path)
    if found:
        raise OSError(f"A copy of Discord's app is, or may be, in {found}. Move it somewhere else, then update again.")
    if os.path.lexists(path) and _mounted_in(path):
        raise OSError(f"Another disk is, or may be, mounted in {path}. Unmount it, then update again.")
    shutil.rmtree(path, ignore_errors=True)


def _drop(paths, path):
    """The same for a folder that can stay."""
    try:
        _clear(paths, path)
    except OSError as e:
        _warn("%s stays: %s", path, e)


def _prune_stages(paths, keep):
    # (what is behind a link is not looked through for something to delete: the downloads stay)
    if not os.path.isdir(paths.updates) or _is_link(paths.home) or _is_link(paths.updates):
        return
    keep = {os.path.normcase(v) for v in keep if isinstance(v, str)}
    for name in os.listdir(paths.updates):
        path = os.path.join(paths.updates, name)
        if _stage_entry(name) and os.path.normcase(name) not in keep and not _is_link(path) and not _discord_in(path) and not _mounted_in(path):
            shutil.rmtree(path, ignore_errors=True)


def _intact(folder, version):
    """A complete Windows stage of version, with every file as its own record says."""
    try:
        s = read_json(os.path.join(folder, "staged.json")) if _directory(folder) else {}
        return (s.get("version") == version and parse_version(s.get("build")) == parse_version(version)
                and s.get("payload") == _payload(os.path.join(folder, "app"), os.path.join(folder, "install.ps1")))
    except (OSError, ValueError):
        return False


def _settle_stages(paths, intact, tries=20):
    """new_stage was cut short (power cut, killed process): put the stage that counts in its place before anything
    is deleted. That is the one update.json's receipt names. When none is, it is a complete one: the one in place,
    else the one from before, else the new one, and update.json gets its receipt. Under the stage lock. Cut short
    itself, it goes on the next time. OSError when a folder is in use or update.json can't be read or written."""
    st = load_state(paths)
    names = os.listdir(paths.updates) if os.path.isdir(paths.updates) else []
    versions = {n[5:] for n in names if n.startswith((".new-", ".old-")) and VERSION_RE.fullmatch(n[5:])}
    if st["state"] == "downloading" and st.get("latest") in names and VERSION_RE.fullmatch(st["latest"]):
        versions.add(st["latest"])   # (only its receipt may be missing)
    for version in sorted(versions):
        dest, old, work = paths.stage(version), *(os.path.join(paths.updates, p + version) for p in (".old-", ".new-"))
        whole = [f for f in (dest, old, work) if intact(f, version)]
        named = [f for f in whole if _digest(os.path.join(f, "staged.json")) == st.get("stage_sha256")]
        if not whole:
            continue
        take = (named or whole)[0]
        if not named and version == st.get("latest") and (take != dest or st["state"] == "downloading"):
            sha = _digest(os.path.join(take, "staged.json"))   # first: from here on it is the one that is named
            if not update_state(paths, lambda st: st.update(stage_sha256=sha) or True):
                raise OSError("could not record the download in update.json")
        if take != dest:
            aside = old if take == work else work
            if os.path.lexists(dest):
                _clear(paths, aside)
                _rename(dest, aside, tries)
            _rename(take, dest, tries)


@contextlib.contextmanager
def new_stage(paths, version, *, receipt=False, intact=_intact):
    """Publish only a complete download. The lock also excludes startup cleanup until
    the staged state is visible. Prefixes cannot collide with legal versions such as 1.0.0+a.new.
    Its receipt is recorded before it takes its place, and the other downloads go only once "staged" is
    recorded too. OSError when one of them could not be.
    """
    def record(**new):   # (update_state only warns, and returns what the function does)
        if not update_state(paths, lambda st: st.update(new) or True):
            raise OSError("could not record the download in update.json")
    dest = paths.stage(version)
    work = os.path.join(paths.updates, ".new-" + version)
    old = os.path.join(paths.updates, ".old-" + version)
    with file_lock(os.path.join(paths.home, "update-stage.lock")):
        _settle_stages(paths, intact)   # (.new- and .old- are deleted below)
        _clear(paths, work)   # (nothing is recorded when that can't be done)
        record(state="downloading")
        before = load_state(paths).get("stage_sha256")
        try:
            os.makedirs(work)
        except (FileExistsError, PermissionError) as e:
            raise OSError("An unfinished download is in use. Close programs using it and try again.") from e
        moved = False
        try:
            yield work
            if receipt:
                sha = _digest(os.path.join(work, "staged.json"))
                record(stage_sha256=sha)
                if load_state(paths).get("stage_sha256") != sha:   # what is on the disk decides
                    raise OSError("could not record the download in update.json")
            if os.path.isdir(dest):
                _clear(paths, old)
                _rename(dest, old)
                moved = True
            _rename(work, dest)
        except BaseException:
            _drop(paths, work)
            if moved:
                _rename(old, dest)
            if receipt:   # the one that is still there
                update_state(paths, lambda st: st.update(stage_sha256=before))
            raise
        record(state="staged", error=None)   # (not saved: it is complete and has its receipt, tick() finds it)
        _prune_stages(paths, (version,))


def stage(paths, m, fbase, opener=open_url):
    """Download and check the Windows files, unpack them into updates\\<version>\\app. Returns the
    version staged. Older stages are removed once it is in; a failed download leaves nothing."""
    version = m["version"]
    if parse_version(m.get("build") or version) != parse_version(version):
        raise ValueError("the build does not match the release version")
    files = assets(m, paths.os_arch)
    with new_stage(paths, version, receipt=True) as dest:
        _stage_windows(m, files, fbase, opener, dest, paths)
    _log("Cinder %s is staged in %s", version, paths.stage(version))
    return version


def _unpack_launcher(files, dl, app):
    import zipfile
    with zipfile.ZipFile(os.path.join(dl, files["app"]["name"])) as z:
        for n in z.namelist():
            p = os.path.normpath(os.path.join(app, n))
            if not p.startswith(os.path.normpath(app) + os.sep):
                raise ValueError(f"{files['app']['name']}: entry outside the folder: {n}")
        z.extractall(os.path.join(dl, "app"))
    _copy_tree(os.path.join(dl, "app"), app)
    shutil.rmtree(os.path.join(dl, "app"), ignore_errors=True)
    if not os.path.isfile(os.path.join(app, "Cinder.exe")):
        raise ValueError(f"{files['app']['name']} has no Cinder.exe")


def _stage_windows(m, files, fbase, opener, dest, paths):
    version = m["version"]
    os_arch = paths.os_arch
    dl = os.path.join(dest, "files")
    app = os.path.join(dest, "app")
    script = os.path.join(dest, "install.ps1")
    build = m.get("build") or version
    reuse = _matching_launcher(paths, files)
    for role in (("runtime",) if reuse else ("app", "runtime", "script")):
        f = files[role]
        download(join(fbase, f["url"]), os.path.join(dl, f["name"]), f["size"], f["sha256"], opener)

    if reuse:
        # Only the signed list, never a directory copy. Leave the live installation alone.
        for name in reuse:
            source = os.path.join(paths.app, *name.split("/"))
            target = os.path.join(app, *name.split("/"))
            os.makedirs(os.path.dirname(target), exist_ok=True)
            if _directory(source):
                raise ValueError("the installed files changed during the update")
            _copy_file(source, target)
        shutil.copyfile(paths.script, script, follow_symlinks=False)
        with open(os.path.join(app, "VERSION"), "xb") as f:
            f.write((build + "\n").encode("utf-8"))
            f.flush()
            os.fsync(f.fileno())
    else:
        _unpack_launcher(files, dl, app)
        shutil.copyfile(os.path.join(dl, files["script"]["name"]), script)
    shutil.copyfile(os.path.join(dl, files["runtime"]["name"]), os.path.join(app, buildinfo.RUNTIME_DLL))
    with open(os.path.join(app, "version.txt"), "w", encoding="utf-8") as f:
        f.write(build)
    payload = _payload(app, script)
    if reuse:
        # Recheck the staged bytes, including files that could have changed during the download.
        expected = {"app/" + name: digest for name, digest in reuse.items()}
        expected["install.ps1"] = files["script"]["sha256"]
        expected["app/" + buildinfo.RUNTIME_DLL] = files["runtime"]["sha256"]
        expected["app/VERSION"] = hashlib.sha256((build + "\n").encode("utf-8")).hexdigest()
        expected["app/version.txt"] = hashlib.sha256(build.encode("utf-8")).hexdigest()
        if payload != expected:
            raise ValueError("the installed files changed during the update")
    d = (m.get("discord") or {}).get("-".join(os_arch)) or {}
    d = {**d, "builds": good_builds(d), "bad": bad_builds(d)}
    write_json(os.path.join(dest, "staged.json"), {"trust": RELEASE_KEY, "version": version, "build": m.get("build") or version,
                                                    "arch": os_arch[1],
                                                    "staged": now_iso(), "discord_builds": sorted(d.get("builds") or {}),
                                                    "discord_bad": d["bad"],
                                                    "unlisted": d.get("unlisted"),
                                                    "payload": payload})


# ---------------------------------------------------------------- processes (Windows)

def process_paths(*, strict=False):
    """{pid: full image path} of the processes this user can see (ctypes, no psutil)."""
    import ctypes
    from ctypes import wintypes
    k32, psapi = ctypes.windll.kernel32, ctypes.windll.psapi
    arr = (wintypes.DWORD * 4096)()
    needed = wintypes.DWORD()
    if not psapi.EnumProcesses(arr, ctypes.sizeof(arr), ctypes.byref(needed)):
        if strict:
            raise ctypes.WinError()
        return {}
    if strict and needed.value >= ctypes.sizeof(arr):
        raise OSError("process list may be incomplete")
    out = {}
    for pid in arr[:needed.value // ctypes.sizeof(wintypes.DWORD)]:
        h = k32.OpenProcess(0x1000, False, pid)   # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            continue
        try:
            buf = ctypes.create_unicode_buffer(1024)
            n = wintypes.DWORD(len(buf))
            if k32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(n)):
                out[pid] = buf.value
        finally:
            k32.CloseHandle(h)
    return out


def process_born(pid):
    """When a process started (a FILETIME number), or None. With its id that names one process for
    good: Windows gives the id of one that has ended to another."""
    try:
        import ctypes
        from ctypes import wintypes
        k32 = ctypes.windll.kernel32
        h = k32.OpenProcess(0x1000, False, pid)   # PROCESS_QUERY_LIMITED_INFORMATION
    except (AttributeError, TypeError, ctypes.ArgumentError):      # (not on Windows; no pid)
        return None
    if not h:
        return None
    try:
        times = [wintypes.FILETIME() for _ in range(4)]
        if not k32.GetProcessTimes(h, *(ctypes.byref(t) for t in times)):
            return None
        return times[0].dwHighDateTime << 32 | times[0].dwLowDateTime
    finally:
        k32.CloseHandle(h)


def busy(paths, procs=None, ignore=()):
    """Paths of processes that keep an update from going in: Discord started from builds\\, and any
    other process running from app\\ (a launcher still watching the Discord it started)."""
    procs = process_paths() if procs is None else procs
    dirs = [os.path.normcase(os.path.abspath(d)) + os.sep for d in (paths.builds, paths.app)]
    return sorted(p for pid, p in procs.items()
                  if pid not in ignore and any(os.path.normcase(os.path.abspath(p)).startswith(d) for d in dirs))


def starts_end(*folders, clicks=lambda: (), no_app=False):
    """Just before a rename of folders: waits until no Cinder.exe runs from them, LAUNCHER_ENDS seconds at most (no_app: NO_APP_ENDS).
    A Cinder.exe that is still starting reads its code through its own path, piece by piece, so with the folder swapped under
    it, it breaks or mixes two releases. busy() was asked before app.new was copied, which takes seconds.
    It only waits. Whatever happens in here, the caller goes on: an update that was given up here could be given up each time,
    and in the middle of a swap there may be no app\\.
    clicks(): starts of Cinder that only wait for this rename (their pids, leave_prev): waiting for them would be for nothing."""
    try:
        roots = tuple(os.path.normcase(os.path.abspath(d)) + os.sep for d in folders)
        end = time.monotonic() + (NO_APP_ENDS if no_app else LAUNCHER_ENDS)

        def there():
            return {pid for pid, p in process_paths().items() if pid != os.getpid() and os.path.normcase(os.path.abspath(p)).startswith(roots)}
        while (pids := there()) and pids - set(clicks()):
            if time.monotonic() >= end:
                _log("a Cinder.exe still runs from the folder that gets another name now: not waiting any longer")
                return
            time.sleep(0.05)
    except Exception as e:   # (also not on Windows: no process_paths)
        if os.name == "nt":
            _warn("could not wait for a Cinder.exe that is starting: %s", e)


def _discord_among(paths, used):
    """Whether one of the programs of busy() is Discord, and not only a Cinder.exe."""
    root = os.path.normcase(os.path.abspath(paths.builds)) + os.sep
    return any(os.path.normcase(os.path.abspath(p)).startswith(root) for p in used)


# ---------------------------------------------------------------- the watcher's round

_last_wait = None


def _wait_reason(version, reason):
    """Report a change once per watcher. Never include full process paths in the log."""
    global _last_wait
    key = (version, reason) if reason else None
    if key and key != _last_wait:
        _log("Cinder %s waits: %s", version, reason)
    _last_wait = key


def _local_time(seconds):
    try:
        return time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(float(seconds)))
    except (OSError, OverflowError, TypeError, ValueError):
        return "unknown"


def _blocked(paths, st, version, now, procs, my_pid, clicks):
    if held_off(st, version, now) and not st.get("restart"):
        _wait_reason(version, "next try at " + _local_time(st["retry_after"]))
        return True
    ignore = {my_pid, *clicks()}
    seen = process_paths() if procs is None else procs
    used = set(busy(paths, seen, ignore=ignore))
    if not used:
        _wait_reason(version, None)
        return False
    programs = []
    for pid, path in seen.items():
        if pid not in ignore and path in used:
            born = process_born(pid)
            since = _local_time(born / 10000000 - 11644473600) if born else "unknown"
            programs.append(f"{os.path.basename(path)} (pid {pid}, started {since})")
    _wait_reason(version, ", ".join(sorted(programs)))
    return True


def tick(paths, cfg, record, discord_build, *, start, my_pid, opener=open_url, procs=None, now=None,
         handoff_wait=10, ask=None, runs=None, clicks=lambda: ()):
    """One round of the watcher. Returns "exit" when the watcher must stop (the applier runs).
    discord_build: the current Discord build, also while Cinder is paused for it.
    ask(approval): asks the user, while Cinder is paused for that build, whether to install a
    release that supports it (stock Discord has no Updater page to ask with). approval is
    approval_of(): {"version", "build", "discord"}; a yes comes back as an "install" request that
    names the same three, and counts only while they still match.
    clicks(): starts of Cinder that only wait for this update to go in (their pids): they don't keep it from that."""
    now = time.time() if now is None else now
    if handoff_rollback(paths, start, my_pid, handoff_wait, now, procs):
        return "exit"
    st = load_state(paths)
    if st.get("state") in UNFINISHED:
        # An applier runs, or its rollback waits for its next try: nothing else meanwhile. A request
        # is dropped (left on disk it would wake cinder.idle every step).
        take_request(paths)
        return None
    mode = mode_now(cfg, discord_build)
    if st["state"] == "downloading":
        try:
            with file_lock(os.path.join(paths.home, "update-stage.lock"), timeout=0):
                st = load_state(paths)  # a live download may just have finished
                if st["state"] != "downloading":
                    return None
                try:
                    _settle_stages(paths, _intact, tries=3)
                except StateUnreadable:
                    raise
                except OSError:   # (a folder in use: the next start or download tries again)
                    pass
                st = load_state(paths)
                if _verified_stage(paths, st, discord_build):   # only its last record is missing
                    st.update(state="staged", error=None)
                else:
                    st.update(state="failed", error="The download was interrupted. Check for updates to try again.")
                save_state(paths, st)
        except (TimeoutError, OSError):
            return None
    req, req_body = take_request(paths, full=True)

    def check_now():
        try:
            return check(paths, cfg, record, discord_build, opener, now)
        except StateUnreadable:
            give_back_request(paths, req_body if req else None)
            raise
    # A killed check must neither hide an approved download for six hours nor
    # promote a release that an earlier check already marked ineligible.
    if (mode != "off" and st["state"] == "checking" and st.get("resume_stage")
            and _verified_stage(paths, st, discord_build)):
        st.pop("resume_stage")
        st["state"] = "staged"
        save_state(paths, st)
    # A restart or install wish only lasts while there is a release to install and updates are on:
    # left over, it would wake the watcher every few seconds (cinder.py idle) for nothing.
    if mode == "off" and (st.get("restart") or st.get("wanted")):
        for k in ("restart", "wanted", "wanted_for"):
            st.pop(k, None)
        save_state(paths, st)
    elif st.get("restart") and not staged_latest(paths, st):
        st.pop("restart", None)   # nothing downloaded to restart into
        save_state(paths, st)
    if mode == "off":
        if req != "check":
            return None
        check_now()   # "off" still answers Check for Updates
        return None
    fresh = False   # a yes this round: tested after this round's check (which may be the first)
    if req in ("install", "restart") and mode == "auto":
        st["wanted"] = True   # (auto installs anyway; the wish also lets a restart through a hold-off)
        scope = {k: req_body.get(k) for k in ("version", "build", "discord")}
        if all(isinstance(v, str) and v for v in scope.values()):
            st["wanted_for"] = scope
        else:
            st.pop("wanted_for", None)
        if req == "restart":
            st["restart"] = True
        save_state(paths, st)
    elif req in ("install", "restart"):
        # notify mode: a yes is for the release it names, exactly its build: the Updater page and
        # its notices send the version and build they showed, ask() also the Discord build. One that
        # names none is a yes to nothing (update.json may have changed since it was drawn: a check
        # can find another build meanwhile) and only starts a check.
        scope = {k: req_body.get(k) for k in ("version", "build")}
        if all(isinstance(v, str) and v for v in scope.values()):
            d = req_body.get("discord")
            if isinstance(d, str) and d:
                scope["discord"] = d   # a yes to ask(): for that Discord build too
            st["wanted"] = True   # it goes in when Discord closes
            st["wanted_for"] = scope
            if req == "restart":
                st["restart"] = True
            save_state(paths, st)
            fresh = True
        else:
            _log("an %s request that names no release: nothing is installed for it, checking", req)
            req = "check"
    # While paused there is no Updater page. In notify mode a yes to ask() covers only
    # the displayed release and Discord build, even with a valid signature.
    paused_here = paused_for(cfg, discord_build) and mode != "auto"

    # A wish without its release (left by an older Cinder) or for another release or build is
    # dropped; the page then shows the new offer (ask() asks again).
    def approved(st):
        return agreed(st, discord_build, paused_here)

    def drop_unapproved(st):
        if mode != "auto" and (st.get("wanted") or st.get("wanted_for")) and not approved(st):
            for k in ("wanted", "wanted_for", "restart"):
                st.pop(k, None)
            save_state(paths, st)

    if not fresh:
        drop_unapproved(st)
    every = RETRY_EVERY if st.get("state") == "failed" else CHECK_EVERY
    # A complete stage that is wanted waits only for Discord to close: no check in between (a
    # failed or newer check must not hold up a restart the user asked for, with Discord closed).
    ready = st.get("state") == "staged" and st.get("latest") and staged_latest(paths, st) \
        and (mode == "auto" or approved(st)) and not held_off(st, st["latest"], now)
    due = req == "check" or (not ready and (req is not None or now - float(st.get("checked_at") or 0) >= every))
    m = fbase = None
    if due or st["state"] == "checking":
        st, m, fbase = check_now()
        drop_unapproved(st)   # the check may have found another release
    approval = approval_of(st, discord_build)
    if ask and paused_here and not st.get("wanted") and approval["version"] \
            and st.get("state") in ("available", "staged") and not st.get("error") and st.get("asked") != approval:
        st["asked"] = approval   # one question per release and Discord build, also when the answer is no
        save_state(paths, st)
        ask(approval)
    want = mode == "auto" or approved(st)
    if st.get("state") == "available" and want and not st.get("error") and m:
        try:
            stage(paths, m, fbase, opener)
        except Exception as e:
            import net
            st = load_state(paths)
            st.update(state="failed", error=f"download failed: {net.why(e)}")
            save_state(paths, st)
            _warn("download failed: %s: %s", type(e).__name__, e)
            return None
        st = load_state(paths)
    version = st.get("latest")
    if st.get("state") != "staged" or not version or not want:
        return None
    if _blocked(paths, st, version, now, procs, my_pid, clicks):
        return None
    st["mode"] = mode   # (the one from the last check can be another: the applier goes by this)
    if not _ready_to_install(paths, st, version, installed_build(paths), discord_build):
        return None
    return hand_over(paths, st, version, discord_build, start=start, my_pid=my_pid, now=now, handoff_wait=handoff_wait, runs=runs)


def forget_restart(paths):
    """A wish for a restart that nobody carries out any more: its applier was killed before it began. Discord would open by
    itself after a later install."""
    if load_state(paths).get("restart") and not lock_held(paths.lock):
        update_state(paths, lambda st: st.pop("restart", None))


def before_start(paths, cfg, discord_build, *, start, my_pid, procs=None, now=None, handoff_wait=3, runs=None):
    """For a start of Cinder without an open Discord: a release that waits (waiting) goes in first, as with "Restart now".
    True when the applier runs: it opens Discord once this process has ended. The watcher alone would never get to it when
    Windows is always shut down with Discord open, as Discord is there again before the watcher is. runs(process): the
    applier has shown that it runs, so nothing waits any longer."""
    now = time.time() if now is None else now
    st = load_state(paths)
    version = waiting(paths, cfg, st, discord_build, now)
    if not version or lock_held(paths.lock) or busy(paths, procs, ignore={my_pid}):
        return False
    st["restart"], st["mode"] = True, mode_now(cfg, discord_build)
    if not _ready_to_install(paths, st, version, installed_build(paths), discord_build):
        return False
    try:
        return hand_over(paths, st, version, discord_build, start=start, my_pid=my_pid, now=now,
                         handoff_wait=handoff_wait, reopen=False, runs=runs) == "exit"
    except OSError as e:   # (the applier could not be started: Discord opens with the Cinder there is)
        _warn("the update to Cinder %s could not be started: %s", version, e)
        update_state(paths, lambda st: st.pop("restart", None))
        return False


def hand_over(paths, st, version, discord_build, *, start, my_pid, now, handoff_wait, reopen=True, runs=None):
    """Counts the try and starts the applier from the staged copy: "exit", this process must end for it. reopen: when that
    fails and the user closed Discord for it, open Discord again."""
    n = attempts(st, version)
    if n >= APPLY_TRIES:
        restart = st.get("restart")
        give_up(paths, st, version, discord_build, f"Cinder {version} could not be installed after {n} tries; see launcher.log",
                "not-installed")
        if restart and reopen:   # the user closed Discord for this: start it again, with the Cinder there is
            start(os.path.join(paths.app, "Cinder.exe"), [])
        return None
    st["attempts"] = {"version": version, "count": n + 1}
    hold_off(st, version, now)   # if the copy dies at once: not again before this
    if not save_state(paths, st):   # (a try that cannot be counted would be made every round)
        return None
    exe = os.path.join(paths.stage(version), "app", "Cinder.exe")
    args = ["--apply-update", version, "--wait-pid", str(my_pid)] + (["--restart"] if st.get("restart") else [])
    if discord_build:
        args += ["--discord-build", discord_build]
    _log("Discord is closed: installing Cinder %s (%s %s)", version, exe, " ".join(args))
    if handed_off(start(exe, args), handoff_wait, runs):
        return "exit"
    if st.get("restart"):
        # The user closed Discord for this: start it again now and try the install after retry_after
        # (a copy that dies at once must not be retried every few seconds and given up in seconds).
        update_state(paths, lambda st: st.pop("restart", None))   # (Discord starts also when this can't be saved)
        if reopen:
            start(os.path.join(paths.app, "Cinder.exe"), [])
    return None


def handed_off(proc, wait, runs=None):
    """The applier waits for this watcher to exit, so it must still be running a moment later. A
    copy that dies at once (antivirus, a broken download) keeps this watcher going; tick counts the
    try in "attempts"."""
    if proc is None or not hasattr(proc, "poll"):
        return True
    deadline = time.monotonic() + wait
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            _warn("the installer copy exited at once (%s); this watcher keeps running", proc.poll())
            return False
        if runs and runs(proc):
            return True
        time.sleep(min(0.1 if runs else 0.5, wait))
    return proc.poll() is None


def give_up(paths, st, version, discord_build, why, result="rolled-back"):
    """This release is not tried again for this Discord build (a new build offers it again).
    result: "rolled-back" (it was in and could not patch) or "not-installed" (it never got in)."""
    st.update(state="idle", error=why, last={"version": version, "from": installed_build(paths), "at": now_iso(),
                                             "result": result, "discord": discord_build, "why": why})
    for k in ("attempts", "retry_after", "retry_for", "restart", "wanted", "wanted_for", "applying"):
        st.pop(k, None)
    if record_saved(paths, st):   # (else the record still offers it, so the download stays)
        _drop(paths, paths.stage(version))
    _warn("%s", why)


def _replaced_during_rollback(paths, st, version):
    """A manual install can supersede an interrupted update. Never roll it back
    just because app.prev and a stale recovery record are still present."""
    current = installed_build(paths)
    have, target = parse_version(current), parse_version(version)
    previous = st["applying"].get("from") if isinstance(st.get("applying"), dict) else None
    if not have and os.path.isdir(paths.app):
        return True  # locked or unreadable version: leave recovery pending
    if not have or not target or current in (previous, st.get("latest_build") or version):
        return False
    if not previous and have < target:
        return False
    for key in ("applying", "wanted", "wanted_for", "restart", "stage_sha256", "attempts",
                "retry_after", "retry_for", "rollback_after", "rollback_tries"):
        st.pop(key, None)
    st.update(state="idle", current=current, error=None)
    save_state(paths, st)
    return True


def handoff_rollback(paths, start, my_pid, wait=10, now=None, procs=None, restart=False):
    """An install cut short (the applier was killed or the power went) left update.json "applying"
    or "rollback-pending" with nobody holding update.lock. The watcher runs from app\\ and cannot
    rename it, so the staged copy finishes the rollback (apply_update roll_back_only). Never while Discord with Cinder is
    open, or another start prepares it: the release that is in works then, and that start says so (finish_cut_short).
    restart: Discord is opened after it."""
    st = load_state(paths)
    a = st.get("applying")
    a = a if isinstance(a, dict) else {}
    if st.get("state") not in ("applying", "rollback-pending") or lock_held(paths.lock):
        return False
    version = a.get("version")
    if _replaced_during_rollback(paths, st, version):
        return False
    if already_back(paths, a):   # rolled back (or never swapped) and cut short before it was recorded
        rolled_back(paths, st, version, a)
        return False
    if busy(paths, procs, ignore={my_pid}):
        return False
    st.pop("restart", None)   # (that install's: whether Discord opens after this is only up to restart)
    try:
        exe = os.path.join(paths.stage(version), "app", "Cinder.exe")
    except ValueError:
        version, exe = None, ""
    if not version or version != st.get("latest") or not _verified_stage(paths, st):
        recover(paths)
        if os.path.isdir(paths.prev) and os.path.isdir(paths.app):
            # The release that failed is still in app\ and this watcher runs from it: only an
            # installer can put app.prev back. Stay unfinished (no install over it) and say so.
            if st.get("state") != "rollback-pending" or not str(st.get("error") or "").startswith("could not finish"):
                st["state"] = "rollback-pending"   # (also from "applying": the page then says why)
                st["error"] = ("could not finish rolling back an update (its files are gone): run the Cinder "
                               "installer to repair; the previous release is in app.prev")
                save_state(paths, st)
                _warn("%s", st["error"])
            return False
        st.update(state="idle", error="The update was interrupted. Cinder could not find the downloaded update files.")
        st.pop("applying", None)
        save_state(paths, st)
        return False
    now = time.time() if now is None else now
    if float(st.get("rollback_after") or 0) > now:
        return False
    n = int(st.get("rollback_tries") or 0)
    st.update(rollback_tries=n + 1, rollback_after=now + (60 if n < 2 else RETRY_EVERY))   # no tight loop
    save_state(paths, st)
    _log("an install of Cinder %s was cut short: its own copy puts the previous release back", version)
    return handed_off(start(exe, ["--apply-update", version, "--wait-pid", str(my_pid), "--roll-back"]
                            + (["--restart"] if restart else [])), wait)

def wait_pid(pid, timeout=60):
    """Wait for a process to end (the watcher that started the applier)."""
    if not pid:
        return
    try:
        import ctypes
        k32 = ctypes.windll.kernel32
        h = k32.OpenProcess(0x00100000, False, int(pid))   # SYNCHRONIZE
        if h:
            k32.WaitForSingleObject(h, int(timeout * 1000))
            k32.CloseHandle(h)
    except (OSError, AttributeError, ValueError):
        time.sleep(2)


def _rename(src, dst, tries=20):
    """os.replace with retries: antivirus and the indexer hold new files open for a moment."""
    for i in range(tries):
        try:
            os.replace(src, dst)
            return
        except OSError:
            if i == tries - 1:
                raise
            time.sleep(0.5)


# ---------------------------------------------------------------- the way back when app\ is missing

RUN_ONCE = r"Software\Microsoft\Windows\CurrentVersion\RunOnce"
RUN_ONCE_MAX = 260   # characters; Windows ignores a longer command


def run_once_name(paths):
    """CinderUpdate, CinderUpdate-ptb, CinderUpdate-canary: one per Cinder, as the uninstallers
    (install.ps1 Remove-Cinder, installer.cpp do_uninstall) know it."""
    return "CinderUpdate" + channel_suffix(paths)


def set_run_once(name, command):
    """This user's RunOnce entry name (no admin rights needed), on disk when this returns; None
    removes it. Raises OSError."""
    import winreg
    with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, RUN_ONCE, 0, winreg.KEY_SET_VALUE | winreg.KEY_QUERY_VALUE) as k:
        if command is None:
            with contextlib.suppress(FileNotFoundError):
                winreg.DeleteValue(k, name)
        else:
            winreg.SetValueEx(k, name, 0, winreg.REG_SZ, command)
            winreg.FlushKey(k)   # Windows writes the registry up to a minute later by itself


def clear_way_back(paths):
    try:
        set_run_once(run_once_name(paths), None)
    except (OSError, ImportError) as e:   # harmless: put_back does nothing while app\ is there
        _warn("could not remove the RunOnce entry: %s", e)


@contextlib.contextmanager
def way_back(paths):
    """Around the two renames that swap app\\: killed (or the power cut) between them, there is no
    app\\, and the shortcuts and discord:// all point into it. So for that
    moment only, the next sign-in also starts the downloaded copy, which lies outside app\\
    (put_back). Windows removes a RunOnce entry before it runs it: it runs once at most.

    Only a download that still matches its receipt is ever named there. Without the entry (a damaged
    download, a policy, an antivirus that blocks it) the update goes on as it did before there was one."""
    armed = False
    try:
        st = load_state(paths)
        if _verified_stage(paths, st):
            exe = os.path.join(paths.stage(st["latest"]), "app", "Cinder.exe")
            command = f'"{exe}" ' + " ".join(put_back_args(st["latest"]))
            if len(command) > RUN_ONCE_MAX:
                raise OSError(f"the path is too long for it ({len(command)} characters)")
            set_run_once(run_once_name(paths), command)
            armed = True
    except (OSError, ImportError) as e:
        _warn("no RunOnce entry for this swap: %s", e)
    try:
        yield
    finally:
        if armed and os.path.isdir(paths.app):
            _settle(paths)   # the entry must not be gone from the disk before the renames are on it
            clear_way_back(paths)


def put_back_args(version):
    return ["--apply-update", version, "--roll-back", "--if-missing"]


def open_discord(app_exe, start):
    """Starts app\\Cinder.exe for the click behind an install or a way back: it opens Discord. Windows can refuse a program that
    was put there a moment ago (a virus scanner looks at it), so there are a few tries. False when it refused each one."""
    tries = len(START_AGAIN) + 1
    for n, pause in enumerate((*START_AGAIN, None), 1):
        try:
            start(app_exe, [])
            return True
        except OSError as e:
            _warn("Windows refused to start %s, which opens Discord (try %d of %d): %s: %s", app_exe, n, tries, type(e).__name__, e)
        if pause is not None:
            time.sleep(pause)
    return False


def icons_back(paths):
    """A click while app\\ was missing (an update between its two renames) made Windows write app.prev into that shortcut. Now
    that app\\ is there it opens that again (shortcut.open_app_again). Returns [(path, why)] for those that may still open
    app.prev. It never raises. A desktop folder can be slow, so nobody may wait for this (cinder.after_install)."""
    if sys.platform != "win32":
        return []
    try:
        import shortcut     # (here: Linux has this file without that one)
        left = shortcut.open_app_again(paths.home)
    except Exception as e:
        left = [("Cinder's icons", f"{type(e).__name__}: {e}")]
    for path, why in left:
        _warn("%s may still open the Cinder from before the update: %s", path, why)
    return left


def put_back(paths, version, *, start, wait=None, restart=False, clicks=lambda: (), not_opened=lambda: None):
    """The downloaded copy, started by the RunOnce entry (way_back) or by a Cinder.exe that was
    started from app.prev (leave_prev). app\\ there: whatever happened since (the swap finished, an
    installer ran), nothing is touched. Missing: the previous release goes back, the update stays
    downloaded for a later try, and the watcher starts."""
    if wait:
        wait()
    if os.path.isdir(paths.app):
        _log("app is there: nothing to put back")
        if restart and not open_discord(os.path.join(paths.app, "Cinder.exe"), start):
            not_opened()
        return 0
    apply_update(paths, version, run=None, start=start, restart=restart, roll_back_only=True, clicks=clicks, not_opened=not_opened)
    return 0 if os.path.isdir(paths.app) else 1


def leave_prev(paths, start, my_pid, args, restart=True, wait=20):
    """For a Cinder.exe running from app.prev: Windows follows a rename, so with app\\ missing a
    click on a shortcut to app\\Cinder.exe starts app.prev\\Cinder.exe (and Windows rewrites the
    shortcut). True when the Cinder that belongs there takes over: app\\Cinder.exe, or the
    downloaded copy, which puts app.prev back once this process has ended (a folder cannot be renamed
    while a program runs from it) and then starts it."""
    app_exe = os.path.join(paths.app, "Cinder.exe")
    deadline = time.monotonic() + wait
    while not os.path.isfile(app_exe) and lock_held(paths.lock) and time.monotonic() < deadline:
        time.sleep(0.2)   # an update between its two renames
    if os.path.isfile(app_exe):
        start(app_exe, args)
        return True
    st = load_state(paths)
    if os.path.isdir(paths.app) or not _verified_stage(paths, st):
        return False
    exe = os.path.join(paths.stage(st["latest"]), "app", "Cinder.exe")
    more = ["--wait-pid", str(my_pid)] + (["--restart"] if restart else [])
    return handed_off(start(exe, put_back_args(st["latest"]) + more), 1)


def _copy_file(src, dst, *, follow_symlinks=True):
    """shutil.copy2, with the file on the disk before it is closed (opening it again to flush it costs
    a virus scan per file)."""
    with open(src, "rb") as i, open(dst, "wb") as o:
        shutil.copyfileobj(i, o, 1 << 20)
        o.flush()
        os.fsync(o.fileno())
    shutil.copystat(src, dst)
    return dst


def _copy_tree(src, dst):
    """Written files reach the disk some seconds later, and a rename can get there first: after a
    power cut app\\ would be there with empty files. So these are written through."""
    shutil.copytree(src, dst, copy_function=_copy_file)


def _settle(paths):
    """The renames so far on disk: flushing a file created after them writes NTFS's journal that far."""
    with contextlib.suppress(OSError):
        fd, tmp = tempfile.mkstemp(prefix="update.json.", suffix=".tmp", dir=paths.home)
        try:
            os.write(fd, b"x")
            os.fsync(fd)
        finally:
            os.close(fd)
            os.remove(tmp)


# ---------------------------------------------------------------- swap and roll back

# What Cinder itself puts into app\\ besides the files in the list that comes with every release (install/make_manifest.py).
# install.ps1 ($CinderAppFiles) and installer.cpp (kAppFiles) have the same names. The list is the last to go.
APP_LIST = "cinder-files.txt"
APP_FILES = ("Cinder.exe", "cindercore.dll", "vpcore.dll", "version.txt", "VERSION", "CinderInstaller.exe",
             "install-unfinished", APP_LIST)   # (install.ps1 writes that one until its install is finished)
KEPT = "kept-files"   # nothing of Cinder's ever deletes it, no uninstall either
_PART = r'[^\\/:*?"<>|\x00-\x1f]*[^\\/:*?"<>|\x00-\x1f. ]'
PLAIN_PATH = re.compile(f"{_PART}(?:/{_PART})*")


def _app_names(folder):
    """Cinder's own files in its app folder, "/" between the parts, Cinder.exe first: without it nobody puts that copy back."""
    listed = []
    if os.path.lexists(os.path.join(folder, APP_LIST)):
        with open(os.path.join(folder, APP_LIST), encoding="utf-8-sig") as f:
            listed = [n for n in f.read().split("\n") if PLAIN_PATH.fullmatch(n) and n not in APP_FILES]
    return ["Cinder.exe", *listed, *APP_FILES[1:]]


_moved, _stays = [], []   # what set_aside made in kept-files, and what is still in an old copy, until _remember


def _others_in(folder):
    """Whether something in an old copy of app\\ isn't Cinder's, or may not be."""
    if _is_link(folder) or not os.path.isdir(folder):
        return False
    try:
        names = {os.path.normcase(n) for n in _app_names(folder)}
    except (OSError, UnicodeError):
        return True
    return any(_is_link(os.path.join(root, n)) or n in files and os.path.normcase(os.path.relpath(os.path.join(root, n), folder)) not in names
               for root, dirs, files in os.walk(folder) for n in dirs + files)


def _remember(st):
    """What set_aside did goes into update.json, for the result of this update. True when there was something."""
    new = bool(_moved or _stays)
    for key, folders in (("kept", _moved), ("left", _stays)):
        if folders:
            st[key] = [*(st[key] if isinstance(st.get(key), list) else []), *folders]
            folders.clear()
    return new


def _told(st):
    """The same for "last", which the Updater page shows: {"kept": folders, "left": folders}, without what there is not."""
    kept, left = (v if isinstance(v, list) else [] for v in (st.pop("kept", None), st.pop("left", None)))
    left = [f for f in left if _others_in(f)]   # (moved since)
    return {k: ", ".join(dict.fromkeys(map(str, v))) for k, v in (("kept", kept), ("left", left)) if v}


def set_aside(paths, folder):
    """Makes the name of an old copy of app\\ (app.prev, app.failed) free. Cinder's own files in it are deleted. When anything
    else is in there, the folder with the rest is renamed into kept-files, and the new place is returned: files only ever move by
    that one rename. All that isn't known counts as somebody's: without a list that is most of an old release. OSError when
    the name is not free afterwards. What isn't Cinder's is still in there then, and the next try goes on."""
    if not os.path.lexists(folder):
        return None
    if _is_link(folder):   # only the link goes
        (os.unlink if os.path.islink(folder) else os.rmdir)(folder)
        return None
    found = _discord_in(folder)
    if found:
        raise OSError(f"a copy of Discord's app is, or may be, in {found}")
    try:
        names = _app_names(folder)
    except (OSError, UnicodeError) as e:
        _warn("%s can't be read (%s): the whole folder is kept", os.path.join(folder, APP_LIST), e)
        names = []
    dirs = set()
    for n in names:
        parts = n.split("/")
        above = [os.path.join(folder, *parts[:i]) for i in range(1, len(parts))]
        path = os.path.join(folder, *parts)
        if any(map(_is_link, above)) or not os.path.isfile(path):
            continue
        dirs.update(above)
        try:
            os.remove(path)
        except PermissionError:   # read-only, or a scanner looks at it
            os.chmod(path, 0o666)
            time.sleep(0.1)
            os.remove(path)
    for d in sorted(dirs, key=len, reverse=True):
        with contextlib.suppress(OSError):   # something else is in it
            os.rmdir(d)
    if not os.listdir(folder):
        os.rmdir(folder)
        return None
    inside = os.path.join(paths.home, KEPT)
    if os.path.lexists(inside) and (_is_link(inside) or not os.path.isdir(inside)):
        raise OSError(f"{folder} has files that aren't Cinder's, and they can't be moved: {inside} is a link or a file. Rename or remove it, then try again.")
    os.makedirs(inside, exist_ok=True)
    first = to = os.path.join(inside, time.strftime("%Y-%m-%d"))
    n = 1
    while os.path.lexists(to):
        n += 1
        to = f"{first}-{n}"
    _rename(folder, to)
    _log("files in %s that aren't Cinder's are in %s now", paths.app, to)
    _moved.append(to)
    return to


def _set_aside_later(paths, folder):
    """The same where nothing waits for the name."""
    try:
        return set_aside(paths, folder)
    except OSError as e:
        _warn("%s stays for now: %s", folder, e)
        if _others_in(folder):
            _stays.append(folder)
        return None


def swap_in(paths, version, *, expected=None, clicks=lambda: ()):
    """updates\\<v>\\app -> app.new -> app, the old app kept as app.prev. On any failure app is as
    it was. Returns True when the old app was moved to app.prev."""
    src = os.path.join(paths.stage(version), "app")
    new = paths.app + ".new"
    # Somebody can have put Discord's app in there with install.ps1 -Dir. It goes with the old app, so nothing does.
    for folder in (paths.app, paths.prev, new, new + "-2", paths.app + ".failed"):
        found = _discord_in(folder)
        if found:
            raise OSError(f"A copy of Discord's app is, or may be, in {found}. Move it somewhere else, then update again.")
    shutil.rmtree(new, ignore_errors=True)
    _set_aside_later(paths, new + "-2")   # (from a copy_back that was cut short)
    _copy_tree(src, new)
    # Check the copy before adding the existing local uninstaller or moving app.
    if expected is not None:
        try:
            if _payload(new, os.path.join(paths.stage(version), "install.ps1")) != expected:
                raise OSError("the download changed as it was copied")
            have = parse_version(installed_build(paths))
            if not have or have >= parse_version(version):
                raise OSError("the installed version changed as the update was copied")
        except OSError:
            shutil.rmtree(new, ignore_errors=True)
            raise
    # An install made by CinderInstaller.exe keeps it in app\ as its uninstaller (Apps & Features).
    keep = os.path.join(paths.app, "CinderInstaller.exe")
    if os.path.isfile(keep) and not os.path.exists(os.path.join(new, "CinderInstaller.exe")):
        _copy_file(keep, os.path.join(new, "CinderInstaller.exe"))
    try:
        set_aside(paths, paths.prev)
    except OSError:
        shutil.rmtree(new, ignore_errors=True)
        raise
    had = os.path.isdir(paths.app)
    with way_back(paths):
        if had:
            starts_end(paths.app, clicks=clicks)   # (in here: way_back() reads the whole download first)
            _rename(paths.app, paths.prev)
        try:
            _rename(new, paths.app)
        except OSError:
            if had:
                _rename(paths.prev, paths.app)
            raise
    return had


def roll_back(paths, clicks=lambda: ()):
    """app.prev back into place (the new app goes). True when done. Never leaves app\\ missing:
    when app.prev cannot go in, the new app comes back (False), or as a last resort app.prev is
    copied."""
    if not os.path.isfile(os.path.join(paths.prev, "Cinder.exe")):   # (set_aside was not done with it: no release any more)
        return False
    bad = paths.app + ".failed"
    moved = os.path.isdir(paths.app)
    if moved:   # (else nothing needs the name, and app is missing: that comes first)
        try:
            set_aside(paths, bad)
        except OSError as e:
            _warn("app.prev is not put back: %s", e)
            return False
    with way_back(paths):
        starts_end(paths.app, paths.prev, clicks=clicks, no_app=not moved)   # (before the first of the two: app\ is not missing meanwhile)
        if moved:
            _rename(paths.app, bad)
        try:
            _rename(paths.prev, paths.app)
        except OSError as e:
            _warn("could not put app.prev back (%s)", e)
            if moved:
                with contextlib.suppress(OSError):
                    _rename(bad, paths.app)
            if os.path.isdir(paths.app):
                return False
            copy_back(paths)   # last resort: never no app\
    _set_aside_later(paths, bad)
    return True


def copy_back(paths):
    """app.prev, which cannot be renamed, copied to the app folder: beside it first, so app is never half a copy. Under
    another name when app.new can't go (it has a copy of Discord's app in it, or is in use): there is no app until this is done."""
    new, n = paths.app + ".new", 1
    if not _discord_in(new):
        shutil.rmtree(new, ignore_errors=True)
    while os.path.lexists(new):
        n += 1
        new = f"{paths.app}.new-{n}"
    os.mkdir(new)   # (not in the try: a folder that somebody else made just now is not deleted)
    try:
        # The list first: when this is cut short, the next update or install knows by it what is Cinder's in here.
        if os.path.isfile(os.path.join(paths.prev, APP_LIST)):
            _copy_file(os.path.join(paths.prev, APP_LIST), os.path.join(new, APP_LIST))
        shutil.copytree(paths.prev, new, copy_function=_copy_file, dirs_exist_ok=True)   # (on the disk before the rename, as _copy_tree)
        _rename(new, paths.app)
    except BaseException:
        shutil.rmtree(new, ignore_errors=True)
        raise


def recover(paths, clicks=lambda: ()):
    """A swap cut short (power loss between the two renames): app missing, app.prev there."""
    if not os.path.isdir(paths.app) and os.path.isfile(os.path.join(paths.prev, "Cinder.exe")):
        starts_end(paths.prev, clicks=clicks, no_app=True)   # (with app\ missing, a click on the shortcut starts app.prev)
        _rename(paths.prev, paths.app)
        _warn("app was missing after an interrupted update: the previous release is back")
        return True
    return False


def _save_installer(paths, version, expected):
    """The build may have taken minutes. Check the copy before replacing the
    saved installer so a changed source or a full disk leaves the old one intact."""
    with tempfile.NamedTemporaryFile(prefix="install.ps1.", suffix=".tmp", dir=paths.home, delete=False) as f:
        tmp = f.name
    try:
        shutil.copyfile(os.path.join(paths.stage(version), "install.ps1"), tmp)
        if _digest(tmp) == expected:
            os.replace(tmp, paths.script)
    finally:
        with contextlib.suppress(OSError):
            os.remove(tmp)


def set_installed(paths, build):
    """install.json "version", the Apps & Features DisplayVersion. Best effort."""
    try:
        rec = read_json(paths.record)
        if rec:
            rec["version"] = build
            write_json(paths.record, rec)
    except OSError as e:
        _warn("could not record version %s in install.json: %s", build, e)
    set_display_version(paths, build)


def unpause(paths, s, st):
    """launcher.json "paused" (Cinder waits for a release that supports this Discord build) goes when
    the release being installed lists that build. Returns the value removed (for repause), or None. OSError when
    the settings can't be read: the release is put back then, and tried again later, instead of leaving Cinder paused."""
    cfg = read_settings(paths.config)
    raw = cfg.get("paused")
    p = str(raw or "").removeprefix("phoenix-")
    listed = p in (s.get("discord_builds") or [])
    if p and p not in (s.get("discord_bad") or ()) and (listed or s.get("unlisted") == "try"):
        # A crash after the config write must still leave a usable rollback record.
        st["applying"]["paused"] = raw
        if not record_saved(paths, st):
            raise OSError("could not save the previous pause for rollback")
        del cfg["paused"]
        if listed:   # the release's own word: no check has to come before the patch (cinder.py may_build)
            cfg["allowed"] = {**(cfg["allowed"] if isinstance(cfg.get("allowed"), dict) else {}), p: "list"}
        write_json(paths.config, cfg)
        _log("Cinder supports Discord %s now: no longer paused", p)
        return raw
    return None


def repause(paths, raw):
    """A rollback: the previous release does not support that build, so Cinder is paused again. False when
    launcher.json could not be written now: the record must stay, for another try."""
    if not raw:
        return True
    try:
        # unpause() changed an existing object. A missing file or
        # a partial write during rollback is not an empty configuration.
        with open(paths.config, encoding="utf-8-sig") as f:
            cfg = json.load(f)
        if not isinstance(cfg, dict):
            raise ValueError("expected an object")
        if "paused" in cfg:  # someone changed it after unpause()
            return True
        cfg["paused"] = raw
        p, allowed = str(raw).removeprefix("phoenix-"), cfg.get("allowed")
        if isinstance(allowed, dict) and allowed.get(p) == "list":   # that was the word of the release that goes
            del allowed[p]
            if not allowed:
                del cfg["allowed"]
        write_json(paths.config, cfg)
    except (FileNotFoundError, ValueError) as e:   # nothing whole to put it back into, now or later
        _warn("could not restore the pause in launcher.json: %s", e)
    except OSError as e:
        _warn("could not restore the pause in launcher.json: %s; trying again later", e)
        return False
    return True

def set_display_version(paths, build):
    """Apps & Features shows the installed version (install.ps1 Register-Cinder wrote the key)."""
    with contextlib.suppress(OSError, ImportError):
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, uninstall_key(paths), 0, winreg.KEY_SET_VALUE) as k:
            winreg.SetValueEx(k, "DisplayVersion", 0, winreg.REG_SZ, build)


def apply_update(paths, version, *, run, start, wait=None, procs=None, restart: object = False, discord_build=None,
                 roll_back_only=False, clicks=lambda: (), not_opened=lambda: None):
    """Swap in a staged release, patch Discord with it, roll back when that fails. Runs from the
    staged copy (updates\\<v>\\app\\Cinder.exe --apply-update). run(cmd) -> exit code; start(exe,
    args) starts a process on its own. Returns 0 when the new release is in, 1 otherwise.

    The patch's exit code says why it failed: EXIT_REPORTED (the patcher's own record for these
    inputs) gives this release up for this Discord build; anything else (a file in use, out of
    memory, a timeout) rolls back, keeps it staged and tries again after RETRY_EVERY, at most
    APPLY_TRIES times. EXIT_IN_USE (Discord was opened meanwhile, or the settings can't be read) rolls back too, but is
    not one of those tries: it goes in when Discord closes, or later. Whatever happens, app\\ is there and a watcher starts at the end.
    restart: whether Discord opens after it; or a function that says so, asked at the end.
    clicks(): starts of Cinder that only wait for a rename (starts_end).
    not_opened(): called at the end when Discord was to open and Windows refused it (open_discord)."""
    if wait:
        wait()
    app_exe = os.path.join(paths.app, "Cinder.exe")
    discord_open = False
    try:
        try:
            with file_lock(paths.lock, timeout=30):
                if roll_back_only:
                    if os.path.isdir(paths.app) and busy(paths, procs):
                        _log("Discord with Cinder is open: nothing is put back now")
                        return 1
                    return _finish_rollback(paths, version, clicks)
                rc, discord_open = _apply(paths, version, run, procs, discord_build, clicks)
                return rc
        except (TimeoutError, StateUnreadable) as e:   # (update.json is read before anything is changed)
            _warn("%s; Cinder %s waits", e if isinstance(e, StateUnreadable) else "another installer holds update.lock", version)

            update_state(paths, lambda st: (not_a_try(st, version), st.pop("restart", None)))
            return 1
    finally:
        if not os.path.isdir(paths.app):
            try:
                recover(paths, clicks)
            except OSError as e:   # app.prev cannot be renamed: a copy, never no app\
                _warn("could not put app.prev back (%s): copying it", e)
                with contextlib.suppress(OSError):
                    copy_back(paths)
        try:
            start(app_exe, ["--watch"])
        except OSError as e:   # (Discord's own start starts one too)
            _warn("could not start %s to watch: %s", app_exe, e)
        wanted = (restart() if callable(restart) else restart) and not discord_open
        if wanted and not open_discord(app_exe, start):
            not_opened()


def _apply(paths, version, run, procs, discord_build, clicks=lambda: ()):
    """apply_update under update.lock. Returns (exit code, whether Discord was open)."""
    st = load_state(paths)
    if st.get("state") in UNFINISHED:   # app.prev may be the only good release: never swapped over
        _warn("an earlier install of Cinder is not finished (%s); Cinder %s waits", st["state"], version)
        return 1, False
    old = installed_build(paths)
    if parse_version(old) and parse_version(version) <= parse_version(old):
        # Installed by hand after this one was downloaded. check() compared with the Cinder of that time.
        st.update(state="idle", current=old, error=None)
        for k in ("attempts", "retry_after", "retry_for", "restart", "wanted", "wanted_for"):
            st.pop(k, None)
        save_state(paths, st)
        _drop(paths, paths.stage(version))
        _log("Cinder %s stays: the downloaded %s is not newer", old, version)
        return 1, False
    s = _ready_to_install(paths, st, version, old, discord_build)
    if not s:
        return 1, False
    app_exe = os.path.join(paths.app, "Cinder.exe")
    used, end = busy(paths, procs), time.monotonic() + LAUNCHER_ENDS
    while used and procs is None and not _discord_among(paths, used) and time.monotonic() < end:
        time.sleep(0.2)   # (a second click: that Cinder.exe sees the update and ends)
        used = busy(paths)
    if used:
        _log("Discord with Cinder is open again: Cinder %s waits for the next time it closes", version)
        not_a_try(st, version)   # it goes in as soon as Discord closes again
        st.pop("restart", None)  # (nobody waits for Discord then)
        save_state(paths, st)
        return 1, _discord_among(paths, used)
    st.update(state="applying", applying={"version": version, "from": old, "at": now_iso(), "swapped": False})
    st.pop("confirm", None)   # an older install's: app.prev is about to be this one's way back
    if not record_saved(paths, st):   # without the record nobody could put it back
        _warn("could not record the install of Cinder %s: nothing was changed; trying again later", version)
        return 1, False
    try:
        recover(paths, clicks)
        swap_in(paths, version, expected=s["payload"], clicks=clicks)
    except OSError as e:
        _remember(st)
        st.pop("applying", None)
        st.update(state="staged", error=f"Cinder could not replace the app folder. It will try again later.\n{e}")
        hold_off(st, version)
        st.pop("restart", None)
        save_state(paths, st)
        return 1, False
    _remember(st)
    st["applying"]["swapped"] = True
    # --build-only does nothing for a build Cinder is paused for: unpause first when this release
    # lists it (put back on a rollback), so the patch really runs.
    was_paused = None
    try:
        if not record_saved(paths, st):   # (rolled back below; cut short, the first record is enough for that)
            raise OSError("could not record the swap")
        was_paused = unpause(paths, s, st)
        rc = run([app_exe, "--build-only"])
        if rc == 0 and not os.path.isfile(app_exe):   # (moved away by something else meanwhile)
            raise FileNotFoundError(f"{app_exe} is gone")
    except SettingsUnreadable as e:   # (unpause)
        _warn("launcher.json can't be read: %s", e)
        rc = EXIT_IN_USE
    except Exception as e:   # the patch's own process could not run, or ran too long
        _warn("--build-only: %s", e)
        rc = -1
    if _replaced_during_rollback(paths, st, version):
        return 1, False
    last = {"version": version, "from": old, "at": now_iso(), "discord": discord_build}
    final, opened = True, False
    if rc == 0:
        try:
            _save_installer(paths, version, s["payload"]["install.ps1"])
        except OSError as e:   # (the old one is still whole, and uninstalls this release too)
            _warn("could not save the new install.ps1: %s", e)
        last.update(result="ok", **_told(st))
        st.update(state="idle", current=s.get("build") or version, error=None, last=last, confirm=True)
        st.pop("in_use", None)
        for k in ("attempts", "retry_after", "retry_for"):
            st.pop(k, None)
    else:
        paused = repause(paths, was_paused)
        try:
            back = roll_back(paths, clicks)
        except OSError as e:
            back = False
            _warn("rollback failed: %s", e)
        _remember(st)
        if rc == EXIT_IN_USE:
            not_a_try(st, version)
            opened = _discord_among(paths, busy(paths, procs))   # (not a Cinder.exe that is about to end)
        if rc != EXIT_IN_USE or opened:
            st.pop("in_use", None)
        if not back:
            # app\ still holds the new release: a later round finishes the rollback
            st.update(state="rollback-pending", error=f"Cinder {version} could not prepare Discord. Cinder has not yet restored the previous version.")
            st.pop("restart", None)
            save_state(paths, st)
            _warn("%s", st["error"])
            return 1, opened
        if not paused:   # the record keeps the pause: a later round puts it back and settles the rest
            if st.get("kept") or st.get("left"):
                save_state(paths, st)
            return 1, opened
        last.update(_told(st))
        reported = rc == EXIT_REPORTED
        tries = attempts(st, version)
        if reported or tries >= APPLY_TRIES:
            why = (f"Cinder {version} could not prepare Discord {discord_build or ''}. The previous version of Cinder is back. See launcher.log for details."
                   if reported else f"Cinder {version} could not prepare Discord after {tries} tries. The previous version of Cinder is back. See launcher.log for details (exit {rc}).")
            last.update(result="rolled-back", why=why)
            st.update(state="idle", current=installed_build(paths), error=why, last=last)
            for k in ("attempts", "retry_after", "retry_for"):
                st.pop(k, None)
        elif rc == EXIT_IN_USE:
            final = False
            why = (f"Discord was opened while Cinder {version} was being installed. Cinder installs it when you close Discord." if opened
                   else f"Cinder {version} could not be installed yet, because a file it needs was in use. Cinder will try again later.")
            last.update(result="retry", why=why)
            st.update(state="staged", current=installed_build(paths), error=why, last=last)
            if not opened:   # closed again, or something else has it open: tick would come back at once, each time
                seen = st.get("in_use")
                n = 1 + (int(seen.get("count") or 0) if isinstance(seen, dict) and seen.get("version") == version else 0)
                st["in_use"] = {"version": version, "count": n}
                hold_off(st, version, every=RETRY_EVERY if n < IN_USE_TRIES else IN_USE_EVERY)
                if n == IN_USE_TRIES:
                    _warn("a file was in use %d times in a row without an open Discord: from now on Cinder %s is tried every %d hours",
                          n, version, IN_USE_EVERY // 3600)
        else:
            final = False
            why = f"Cinder {version} could not prepare Discord this time (exit {rc}). Cinder will try again later."
            last.update(result="retry", why=why)
            st.update(state="staged", current=installed_build(paths), error=why, last=last)
            hold_off(st, version)
        _warn("%s: the previous release is back", why)
    st.pop("applying", None)
    st.pop("restart", None)
    if final:
        st.pop("wanted", None)
        st.pop("wanted_for", None)
    # Only this makes it final. Until it is on the disk the record says "applying", and a later round puts
    # app.prev back: for that the staged copy stays, and nothing else says the new version is installed.
    if not record_saved(paths, st):
        _warn("could not record how the install of Cinder %s ended: %s", version,
              "it works, but the previous release comes back and it is tried again" if rc == 0 else "looking at it again later")
        return 1, False
    if rc == 0:
        set_installed(paths, s.get("build") or version)
        _log("Cinder %s is installed (was %s)", version, old)
    if final:
        _drop(paths, paths.stage(version))
    return (0 if rc == 0 else 1), opened


def finish_cut_short(paths):
    """An install that was cut short after the new release was in place, and that release has opened Discord since: it is
    in, and recorded as _apply does it. Nothing rolls it back any more. Returns whether there was one."""
    try:
        if load_state(paths).get("state") not in UNFINISHED:
            return False
        with file_lock(paths.lock, timeout=0):
            st = load_state(paths)
            a = st.get("applying")
            a = a if isinstance(a, dict) else {}
            version, build = a.get("version"), installed_build(paths)
            if st.get("state") not in UNFINISHED or not build or already_back(paths, a) or parse_version(build) != parse_version(version):
                return False
            s = _verified_stage(paths, st) if version == st.get("latest") else None
            if s:
                try:
                    _save_installer(paths, version, s["payload"]["install.ps1"])
                except OSError as e:
                    _warn("could not save the new install.ps1: %s", e)
            _remember(st)
            st.update(state="idle", current=build, error=None, confirm=True,
                      last={"version": version, "from": a.get("from"), "at": now_iso(), "discord": None, "result": "ok", **_told(st)})
            for k in ("applying", "attempts", "retry_after", "retry_for", "in_use", "restart", "wanted", "wanted_for",
                      "rollback_after", "rollback_tries"):
                st.pop(k, None)
            if not record_saved(paths, st):
                return False
            set_installed(paths, build)
            _drop(paths, paths.stage(version))
    except (TimeoutError, OSError, ValueError) as e:
        _warn("an install that was cut short is not settled yet: %s", e)
        return False
    _log("Cinder %s is installed: it was cut short, and has opened Discord since", version)
    return True


def already_back(paths, a):
    """app\\ holds the release the install started from: rolled back already (or never swapped),
    and only the record is missing. Unknown "from": not decided here (False)."""
    was = a.get("from")
    return bool(was) and parse_version(was) is not None and installed_build(paths) == was


def _finish_rollback(paths, version, clicks):
    """An install that was cut short: the previous release back, the release tried again later."""
    st = load_state(paths)
    a = st.get("applying") if isinstance(st.get("applying"), dict) else {}
    if st.get("state") not in UNFINISHED or a.get("version") != version:
        return 1
    if _replaced_during_rollback(paths, st, version):
        return 1
    recover(paths, clicks)
    if not already_back(paths, a) and (st.get("state") == "rollback-pending" or a.get("swapped")
                                       or os.path.isdir(paths.prev)):
        # (also when "swapped" was not saved yet: app.prev there and app\ not the old release)
        try:
            back = roll_back(paths, clicks)
            if not back:
                _warn("the previous release could not be put back yet")
        except OSError as e:
            back = False
            _warn("rollback failed: %s", e)
        if _remember(st):
            save_state(paths, st)
        if not back:
            return 1
    rolled_back(paths, st, version, a)
    return 1


def rolled_back(paths, st, version, a):
    """Record a cut-short install as rolled back: tried again after RETRY_EVERY."""
    if not repause(paths, a.get("paused")):
        return   # the record stays as it is: the next round tries again
    why = f"The update to Cinder {version} was interrupted. The previous version is back."
    st.update(state="staged" if staged(paths, version) else "idle", current=installed_build(paths), error=why,
              last={"version": version, "from": a.get("from"), "at": now_iso(), "result": "retry", "why": why, **_told(st)})
    hold_off(st, version)
    for k in ("applying", "rollback_tries", "rollback_after", "restart"):
        st.pop(k, None)
    save_state(paths, st)
    _warn("%s", why)


def clean_stages(paths, *, validate=staged_latest, intact=_intact):
    """Prune abandoned stages at startup, after a swap cut short is settled. Never wait for or disturb a live
    download. Nothing is deleted while that can't be done or update.json can't be read."""
    try:
        with file_lock(os.path.join(paths.home, "update-stage.lock"), timeout=0):
            if _state_file(paths) == {}:   # broken: it can't say which download counts
                return
            try:
                _settle_stages(paths, intact, tries=3)
            except OSError as e:
                _warn("could not put a download back in its place: %s", e)
                return
            st = load_state(paths)
            keep = st.get("latest") if st.get("state") in ("staged", "applying", "rollback-pending") else None
            # A manifest check can stop before it replaces the previous target. Preserve
            # that exact, complete build without changing the state or granting approval.
            bad = None
            if st.get("state") == "checking":
                keep, bad = (st.get("latest"), None) if validate(paths, st) else (None, st.get("latest"))
            a = st.get("applying") if isinstance(st.get("applying"), dict) else {}
            # Nothing is settled while a newer one is only found, or its download failed: complete ones stay until
            # it is recorded.
            whole = [n for n in (os.listdir(paths.updates) if os.path.isdir(paths.updates) else [])
                     if n != bad and VERSION_RE.fullmatch(n) and intact(os.path.join(paths.updates, n), n)] \
                if st.get("state") in ("available", "checking", "downloading", "failed") else []
            _prune_stages(paths, (keep, a.get("version"), *whole))
    except TimeoutError:
        return
    except StateUnreadable as e:
        _warn("%s: no download is cleaned up", e)


def confirmed(paths):
    """The new release started Discord and it lasted: app.prev is no longer needed. Only for the
    install that asked (last ok, that release in app\\, no install under way). While an icon may still open app.prev, that
    stays until the next update: its Cinder.exe starts the one in app\\ (leave_prev)."""
    have = parse_version(installed_build(paths))

    def take(st):
        last = st.get("last") if isinstance(st.get("last"), dict) else {}
        ok = (st.pop("confirm", None) and st.get("state") not in UNFINISHED and last.get("result") == "ok"
              and have is not None and parse_version(last.get("version")) == have)
        return bool(ok)
    if update_state(paths, take):
        build = installed_build(paths)
        if read_json(paths.record).get("version") not in (None, build):   # cut short just before it was written
            set_installed(paths, build)
        if not icons_back(paths):
            _set_aside_later(paths, paths.prev)
        _set_aside_later(paths, paths.app + ".failed")

        def tell(st):   # (the Updater page says so with the result of this update, and no longer after the next one)
            _remember(st)
            if isinstance(st.get("last"), dict):
                for k, v in _told(st).items():
                    st["last"][k] = f"{st['last'][k]}, {v}" if st["last"].get(k) else v
        if _moved or _stays:
            update_state(paths, tell)
        return True
    return False
