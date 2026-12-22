"""Cinder's own updates on Windows (docs/updater.md): check, stage, apply, roll back.

The sign-in watcher (Cinder.exe --watch) calls tick() on every round:

1. check: every CHECK_EVERY seconds (or on request) read the release manifest from the base URL,
   compare its version with app\\version.txt; never a lower or equal one, never one that was
   rolled back, never one that does not list the installed Discord build.
2. stage (mode "auto", or an "install"/"restart" request): download the Windows files into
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
launcher.json "updates": "notify" (default), "auto" or "off"; "update_base" overrides the base URL
(else install.json "base_url", else DEFAULT_BASE, the /dl tree: manifest.json and <version>/<name>).
With no base at all (DEFAULT_BASE None), nothing is checked. A pinned release key requires a
detached OpenSSH signature before decoding remote offers. Notify mode still requires consent
for the exact version and build shown. Start with a trusted installer or launcher.

The applier holds update.lock while it swaps app\\ and patches; update.json "applying" records
what it was doing, so a round after a crash can finish the rollback (finish_interrupted).
"""
import base64, contextlib, hashlib, json, os, re, shutil, sys, tempfile, time, urllib.error, urllib.parse, urllib.request, uuid, zipfile

if not getattr(sys, "frozen", False):
    sys.path.append(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "patcher"))
import net  # noqa: E402  (every https request)

SCHEMA = 1
DEFAULT_BASE = "https://cinder.inimi.dev/dl"   # the installers' default (install.ps1 $CinderDefaultBase)
NO_BASE = None   # base_of() when no release location is configured: nothing is checked
# Installers before the real URL recorded their placeholder as install.json "base_url" (and so do
# installs made from it since): it means "the default", never a place to ask.
PLACEHOLDER_BASES = ("https://cinder.example/dl",)
CHECK_EVERY = 6 * 3600
RETRY_EVERY = 1800   # after a failed check or download, or a failed install (transient)
APPLY_TRIES = 3      # installs of one release (hand-offs, transient patch failures) before it is given up
BUILD_TIMEOUT = 1800   # the new release's --build-only (a patch is minutes, never half an hour)
EXIT_REPORTED = 2    # --build-only: the patcher itself reported these inputs as failed (cinder.py)
OS_ARCH = ("windows", "x86_64")
MODES = ("notify", "auto", "off")   # the first is the default
USER_AGENT = "cinder-updater"


def _log(msg, *args):
    import logging
    logging.getLogger("cinder").info("update: " + msg, *args)


def _warn(msg, *args):
    import logging
    logging.getLogger("cinder").warning("update: " + msg, *args)


class Paths:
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
        with open(path, encoding="utf-8") as f:
            v = json.load(f)
    except (OSError, ValueError):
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
    except OSError:
        pass
    if os.path.isfile(os.path.join(paths.app, "Cinder.exe")):
        v = display_version()
        return v if parse_version(v) else None
    return None


def display_version():
    """HKCU Uninstall\\Cinder DisplayVersion, or None."""
    with contextlib.suppress(OSError, ImportError):
        import winreg
        key = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Cinder"
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as k:
            v = winreg.QueryValueEx(k, "DisplayVersion")[0]
            return v if isinstance(v, str) else None
    return None


def mode_of(cfg):
    m = cfg.get("updates", MODES[0])
    return m if m in MODES else MODES[0]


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

class _HttpsOnly(net.HttpsOnly):
    """Keeps the chain of redirects (chain[0] is the URL asked for)."""

    def __init__(self, url):
        super().__init__()
        self.chain = [url]

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        self.chain.append(newurl)
        return new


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
        if space != namespace or hashed not in (b"sha512", b"sha256"):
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
    if remote and not RELEASE_KEY:
        _warn("release key not yet configured. The manifest is unauthenticated.")
    if remote and RELEASE_KEY:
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
    """{role: file entry} of what Windows needs: app (Cinder.exe's folder), runtime (vpcore.dll)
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
    """True when the release lists this Discord build (a.b.c) or lets unlisted builds run."""
    if not discord_build:
        return True
    d = (m.get("discord") or {}).get("-".join(os_arch)) or {}
    if discord_build in (d.get("builds") or {}):
        return True
    return d.get("unlisted") == "try"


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

def load_state(paths):
    st = read_json(paths.state)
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


def update_state(paths, fn):
    """load, fn(state), save, all under update.json.lock (the launcher and the watcher both write)."""
    try:
        with file_lock(paths.state + ".lock", timeout=10):
            st = load_state(paths)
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


def hold_off(st, version, now=None):
    """After a failed or cut-short install: this release not again before RETRY_EVERY. Scoped to
    the release by "retry_for", so a newer one staged meanwhile goes in at once. "retry_after"
    stays a plain number: an older watcher (float(st["retry_after"])) still reads the state."""
    st["retry_after"] = (time.time() if now is None else now) + RETRY_EVERY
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


# ---------------------------------------------------------------- check and stage

def check(paths, cfg, record, discord_build, opener=open_url, now=None):
    """Read the manifest and update the state. Returns (state, manifest or None, files base)."""
    st = load_state(paths)
    if st.get("state") in UNFINISHED:   # app\ may hold the failed release: the rollback comes first
        return st, None, None
    now = time.time() if now is None else now
    cur = installed_build(paths)
    st.update(mode=mode_of(cfg), current=cur, checked=now_iso(now), checked_at=now, error=None)
    base = base_of(cfg, record)
    if base is NO_BASE:
        st.update(state="idle", error="no release location is configured for this build")
        save_state(paths, st)
        return st, None, None
    st["state"] = "checking"
    save_state(paths, st)
    try:
        m, fbase = read_manifest(base, opener)
    except Exception as e:   # network, TLS, JSON: try again at the next interval
        # A release already downloaded stays ready to install.
        st.update(state="staged" if staged_latest(paths, st) else "failed",
                  error=f"Cinder could not check for updates.\n{net.why(e)}")
        save_state(paths, st)
        _warn("update check: %s: %s", type(e).__name__, e)
        return st, None, None
    latest = m["version"]
    st.update(latest=latest, latest_build=m.get("build") or latest, released=m.get("released"),
              notes=m.get("notes") if isinstance(m.get("notes"), str) else None,
              notes_url=m.get("notes_url") if str(m.get("notes_url", "")).startswith("https://") else None)
    have = parse_version(cur)
    if have is None:
        st.update(state="idle", error="Cinder could not find its version number in app\\version.txt.")
    elif parse_version(latest) <= have:
        st["state"] = "idle"
    elif given_up(st, latest, discord_build):
        st.update(state="idle", error=f"Cinder {latest} did not work with Discord {discord_build or ''}. Cinder rolled back to the previous version and will wait for an update to either app.")
    elif not supports(m, discord_build):
        st.update(state="available", error=f"Cinder {latest} does not yet list Discord {discord_build} as supported.")
    elif parse_version(m.get("min_updater")) and parse_version(m["min_updater"]) > have:
        st.update(state="available", error=f"To update to Cinder {latest}, download the latest Cinder installer and select Repair / Update.")
    else:
        st["state"] = "staged" if staged_latest(paths, st) else "available"   # another build: staged again
    if st["state"] not in ("available", "staged"):
        # nothing the user could have asked to install: a stale request must not keep the watcher busy
        for k in ("restart", "wanted", "wanted_for"):
            st.pop(k, None)
    save_state(paths, st)
    return st, m, fbase


def stage(paths, m, fbase, opener=open_url):
    """Download and check the Windows files, unpack them into updates\\<version>\\app. Returns the
    version staged. Older stages are removed."""
    version = m["version"]
    files = assets(m)
    st = load_state(paths)
    st["state"] = "downloading"
    save_state(paths, st)
    dest = paths.stage(version)
    if os.path.isdir(paths.updates):
        for name in os.listdir(paths.updates):
            if name != version:
                shutil.rmtree(os.path.join(paths.updates, name), ignore_errors=True)
    shutil.rmtree(dest, ignore_errors=True)
    dl = os.path.join(dest, "files")
    for role in ("app", "runtime", "script"):
        f = files[role]
        download(join(fbase, f["url"]), os.path.join(dl, f["name"]), f["size"], f["sha256"], opener)
    app = os.path.join(dest, "app")
    with zipfile.ZipFile(os.path.join(dl, files["app"]["name"])) as z:
        for n in z.namelist():
            p = os.path.normpath(os.path.join(app, n))
            if not p.startswith(os.path.normpath(app) + os.sep):
                raise ValueError(f"{files['app']['name']}: entry outside the folder: {n}")
        z.extractall(app)
    if not os.path.isfile(os.path.join(app, "Cinder.exe")):
        raise ValueError(f"{files['app']['name']} has no Cinder.exe")
    shutil.copyfile(os.path.join(dl, files["runtime"]["name"]), os.path.join(app, "vpcore.dll"))
    with open(os.path.join(app, "version.txt"), "w", encoding="utf-8") as f:
        f.write(m.get("build") or version)
    shutil.copyfile(os.path.join(dl, files["script"]["name"]), os.path.join(dest, "install.ps1"))
    d = (m.get("discord") or {}).get("-".join(OS_ARCH)) or {}
    write_json(os.path.join(dest, "staged.json"), {"trust": RELEASE_KEY, "version": version, "build": m.get("build") or version,
                                                    "staged": now_iso(), "discord_builds": sorted(d.get("builds") or {}),
                                                    "unlisted": d.get("unlisted")})
    st = load_state(paths)
    st.update(state="staged", error=None)
    save_state(paths, st)
    _log("Cinder %s is staged in %s", version, dest)
    return version


# ---------------------------------------------------------------- processes (Windows)

def process_paths():
    """{pid: full image path} of the processes this user can see (ctypes, no psutil)."""
    import ctypes
    from ctypes import wintypes
    k32, psapi = ctypes.windll.kernel32, ctypes.windll.psapi
    arr = (wintypes.DWORD * 4096)()
    needed = wintypes.DWORD()
    if not psapi.EnumProcesses(arr, ctypes.sizeof(arr), ctypes.byref(needed)):
        return {}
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


def busy(paths, procs=None, ignore=()):
    """Paths of processes that keep an update from going in: Discord started from builds\\, and any
    other process running from app\\ (a launcher still watching the Discord it started)."""
    procs = process_paths() if procs is None else procs
    dirs = [os.path.normcase(os.path.abspath(d)) + os.sep for d in (paths.builds, paths.app)]
    return sorted(p for pid, p in procs.items()
                  if pid not in ignore and any(os.path.normcase(os.path.abspath(p)).startswith(d) for d in dirs))


# ---------------------------------------------------------------- the watcher's round

def tick(paths, cfg, record, discord_build, *, start, my_pid, opener=open_url, procs=None, now=None,
         handoff_wait=10, ask=None):
    """One round of the watcher. Returns "exit" when the watcher must stop (the applier runs).
    discord_build: the current Discord build, also while Cinder is paused for it.
    ask(approval): asks the user, while Cinder is paused for that build, whether to install a
    release that supports it (stock Discord has no Updater page to ask with). approval is
    approval_of(): {"version", "build", "discord"}; a yes comes back as an "install" request that
    names the same three, and counts only while they still match."""
    now = time.time() if now is None else now
    if handoff_rollback(paths, start, my_pid, handoff_wait, now):
        return "exit"
    st = load_state(paths)
    if st.get("state") in UNFINISHED:
        # An applier runs, or its rollback waits for its next try: nothing else meanwhile. A request
        # is dropped (left on disk it would wake cinder.idle every step).
        take_request(paths)
        return None
    mode = mode_of(cfg)
    req, req_body = take_request(paths, full=True)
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
        check(paths, cfg, record, discord_build, opener, now)   # "off" still answers Check for Updates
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
    paused = str(cfg.get("paused") or "").removeprefix("phoenix-")
    paused_here = bool(paused) and paused == discord_build and mode != "auto"

    # In notify mode a wish counts only while it is for the release update.json names: exactly its
    # version and build, and the Discord build when it names one (a yes to ask(), which while
    # paused must name it). One without its release (left by an older Cinder) or for another
    # release or build is dropped; the page then shows the new offer (ask() asks again).
    def approved(st):
        wf = st.get("wanted_for")
        if not st.get("wanted") or not isinstance(wf, dict):
            return False
        a = approval_of(st, discord_build)
        if paused_here:
            return wf == a
        return wf.get("version") == a["version"] and wf.get("build") == a["build"] \
            and wf.get("discord", a["discord"]) == a["discord"]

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
    if due:
        st, m, fbase = check(paths, cfg, record, discord_build, opener, now)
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
            st = load_state(paths)
            st.update(state="failed", error=f"download failed: {net.why(e)}")
            save_state(paths, st)
            _warn("download failed: %s: %s", type(e).__name__, e)
            return None
        st = load_state(paths)
    version = st.get("latest")
    if st.get("state") != "staged" or not version or not staged_latest(paths, st) or not want:
        return None
    if held_off(st, version, now) and not st.get("restart"):
        return None   # a transient failure: try again later (or now, when the user asks to restart)
    if busy(paths, procs, ignore={my_pid}):
        return None   # Discord with Cinder is open: it goes in once it closes
    n = attempts(st, version)
    if n >= APPLY_TRIES:
        restart = st.get("restart")
        give_up(paths, st, version, discord_build, f"Cinder {version} could not be installed after {n} tries; see launcher.log",
                "not-installed")
        if restart:   # the user closed Discord for this: start it again, with the Cinder there is
            start(os.path.join(paths.app, "Cinder.exe"), [])
        return None
    st["attempts"] = {"version": version, "count": n + 1}
    hold_off(st, version, now)   # if the copy dies at once: not again before this
    save_state(paths, st)
    exe = os.path.join(paths.stage(version), "app", "Cinder.exe")
    args = ["--apply-update", version, "--wait-pid", str(my_pid)] + (["--restart"] if st.get("restart") else [])
    if discord_build:
        args += ["--discord-build", discord_build]
    _log("Discord is closed: installing Cinder %s (%s %s)", version, exe, " ".join(args))
    if handed_off(start(exe, args), handoff_wait):
        return "exit"
    if st.get("restart"):
        # The user closed Discord for this: start it again now and try the install after retry_after
        # (a copy that dies at once must not be retried every few seconds and given up in seconds).
        st = load_state(paths)
        st.pop("restart", None)
        save_state(paths, st)
        start(os.path.join(paths.app, "Cinder.exe"), [])
    return None


def handed_off(proc, wait):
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
        time.sleep(min(0.5, wait))
    return proc.poll() is None


def give_up(paths, st, version, discord_build, why, result="rolled-back"):
    """This release is not tried again for this Discord build (a new build offers it again).
    result: "rolled-back" (it was in and could not patch) or "not-installed" (it never got in)."""
    st.update(state="idle", error=why, last={"version": version, "from": installed_build(paths), "at": now_iso(),
                                             "result": result, "discord": discord_build, "why": why})
    for k in ("attempts", "retry_after", "retry_for", "restart", "wanted", "wanted_for", "applying"):
        st.pop(k, None)
    save_state(paths, st)
    shutil.rmtree(paths.stage(version), ignore_errors=True)
    _warn("%s", why)


def handoff_rollback(paths, start, my_pid, wait=10, now=None):
    """An install cut short (the applier was killed or the power went) left update.json "applying"
    or "rollback-pending" with nobody holding update.lock. The watcher runs from app\\ and cannot
    rename it, so the staged copy finishes the rollback (apply_update roll_back_only)."""
    st = load_state(paths)
    a = st.get("applying") if isinstance(st.get("applying"), dict) else {}
    if st.get("state") not in ("applying", "rollback-pending") or lock_held(paths.lock):
        return False
    version = a.get("version")
    if already_back(paths, a):   # rolled back (or never swapped) and cut short before it was recorded
        rolled_back(paths, st, version, a)
        return False
    try:
        exe = os.path.join(paths.stage(version), "app", "Cinder.exe")
    except ValueError:
        version, exe = None, ""
    if not version or not os.path.isfile(exe):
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
    return handed_off(start(exe, ["--apply-update", version, "--wait-pid", str(my_pid), "--roll-back"]), wait)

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


def swap_in(paths, version):
    """updates\\<v>\\app -> app.new -> app, the old app kept as app.prev. On any failure app is as
    it was. Returns True when the old app was moved to app.prev."""
    src = os.path.join(paths.stage(version), "app")
    new = paths.app + ".new"
    shutil.rmtree(new, ignore_errors=True)
    shutil.copytree(src, new)
    # An install made by CinderInstaller.exe keeps it in app\ as its uninstaller (Apps & Features).
    keep = os.path.join(paths.app, "CinderInstaller.exe")
    if os.path.isfile(keep) and not os.path.exists(os.path.join(new, "CinderInstaller.exe")):
        shutil.copy2(keep, new)
    shutil.rmtree(paths.prev, ignore_errors=True)
    had = os.path.isdir(paths.app)
    if had:
        _rename(paths.app, paths.prev)
    try:
        _rename(new, paths.app)
    except OSError:
        if had:
            _rename(paths.prev, paths.app)
        raise
    return had


def roll_back(paths):
    """app.prev back into place (the new app goes). True when done. Never leaves app\\ missing:
    when app.prev cannot go in, the new app comes back (False), or as a last resort app.prev is
    copied."""
    if not os.path.isdir(paths.prev):
        return False
    bad = paths.app + ".failed"
    shutil.rmtree(bad, ignore_errors=True)
    if os.path.isdir(paths.app):
        _rename(paths.app, bad)
    try:
        _rename(paths.prev, paths.app)
    except OSError as e:
        _warn("could not put app.prev back (%s)", e)
        if os.path.isdir(bad):
            with contextlib.suppress(OSError):
                _rename(bad, paths.app)
        if os.path.isdir(paths.app):
            return False
        shutil.copytree(paths.prev, paths.app)   # last resort: never no app\
    shutil.rmtree(bad, ignore_errors=True)
    return True

def recover(paths):
    """A swap cut short (power loss between the two renames): app missing, app.prev there."""
    if not os.path.isdir(paths.app) and os.path.isdir(paths.prev):
        _rename(paths.prev, paths.app)
        _warn("app was missing after an interrupted update: the previous release is back")
        return True
    return False


def set_installed(paths, build):
    """install.json "version", the Apps & Features DisplayVersion. Best effort."""
    try:
        rec = read_json(paths.record)
        if rec:
            rec["version"] = build
            write_json(paths.record, rec)
    except OSError as e:
        _warn("could not record version %s in install.json: %s", build, e)
    set_display_version(build)


def unpause(paths, s):
    """launcher.json "paused" (Cinder waits for a release that supports this Discord build) goes when
    the release being installed lists that build. Returns the value removed (for repause), or None."""
    try:
        cfg = read_json(paths.config)
        raw = cfg.get("paused")
        p = str(raw or "").removeprefix("phoenix-")
        if p and (p in (s.get("discord_builds") or []) or s.get("unlisted") == "try"):
            del cfg["paused"]
            write_json(paths.config, cfg)
            _log("Cinder supports Discord %s now: no longer paused", p)
            return raw
    except OSError as e:
        _warn("could not update launcher.json: %s", e)
    return None


def repause(paths, raw):
    """A rollback: the previous release does not support that build, so Cinder is paused again."""
    if not raw:
        return
    try:
        cfg = read_json(paths.config)
        cfg["paused"] = raw
        write_json(paths.config, cfg)
    except OSError as e:
        _warn("could not update launcher.json: %s", e)

def set_display_version(build):
    """Apps & Features shows the installed version (install.ps1 Register-Cinder wrote the key)."""
    with contextlib.suppress(OSError, ImportError):
        import winreg
        key = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Cinder"
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key, 0, winreg.KEY_SET_VALUE) as k:
            winreg.SetValueEx(k, "DisplayVersion", 0, winreg.REG_SZ, build)


def apply_update(paths, version, *, run, start, wait=None, procs=None, restart=False, discord_build=None,
                 roll_back_only=False):
    """Swap in a staged release, patch Discord with it, roll back when that fails. Runs from the
    staged copy (updates\\<v>\\app\\Cinder.exe --apply-update). run(cmd) -> exit code; start(exe,
    args) starts a process on its own. Returns 0 when the new release is in, 1 otherwise.

    The patch's exit code says why it failed: EXIT_REPORTED (the patcher's own record for these
    inputs) gives this release up for this Discord build; anything else (a file in use, out of
    memory, a timeout) rolls back, keeps it staged and tries again after RETRY_EVERY, at most
    APPLY_TRIES times. Whatever happens, app\\ is there and a watcher starts at the end."""
    if wait:
        wait()
    app_exe = os.path.join(paths.app, "Cinder.exe")
    discord_open = False
    try:
        try:
            with file_lock(paths.lock, timeout=30):
                if roll_back_only:
                    return _finish_rollback(paths, version)
                rc, discord_open = _apply(paths, version, run, procs, discord_build)
                return rc
        except TimeoutError:
            _warn("another installer holds update.lock; Cinder %s waits", version)

            def later(st):   # not a failed try either
                if attempts(st, version):
                    st["attempts"]["count"] -= 1
                st.pop("retry_after", None)
                st.pop("retry_for", None)
            update_state(paths, later)
            return 1
    finally:
        if not os.path.isdir(paths.app):
            try:
                recover(paths)
            except OSError as e:   # app.prev cannot be renamed: a copy, never no app\
                _warn("could not put app.prev back (%s): copying it", e)
                with contextlib.suppress(OSError):
                    shutil.copytree(paths.prev, paths.app)
        try:
            start(app_exe, ["--watch"])
            if restart and not discord_open:
                start(app_exe, [])
        except OSError as e:
            _warn("could not start %s: %s", app_exe, e)


def _apply(paths, version, run, procs, discord_build):
    """apply_update under update.lock. Returns (exit code, whether Discord was open)."""
    st = load_state(paths)
    if st.get("state") in UNFINISHED:   # app.prev may be the only good release: never swapped over
        _warn("an earlier install of Cinder is not finished (%s); Cinder %s waits", st["state"], version)
        return 1, False
    s = staged(paths, version)
    if not s:
        st.update(state="failed", error=f"The update files for Cinder {version} are incomplete.")
        st.pop("restart", None)
        save_state(paths, st)
        return 1, False
    old = installed_build(paths)
    if parse_version(old) and parse_version(version) <= parse_version(old):
        # Installed by hand after this one was downloaded. check() compared with the Cinder of that time.
        st.update(state="idle", current=old, error=None)
        for k in ("attempts", "retry_after", "retry_for", "restart", "wanted", "wanted_for"):
            st.pop(k, None)
        save_state(paths, st)
        shutil.rmtree(paths.stage(version), ignore_errors=True)
        _log("Cinder %s stays: the downloaded %s is not newer", old, version)
        return 1, False
    app_exe = os.path.join(paths.app, "Cinder.exe")
    if busy(paths, procs):
        _log("Discord with Cinder is open again: Cinder %s waits for the next time it closes", version)
        if attempts(st, version):   # not a failed try
            st["attempts"]["count"] -= 1
        st.pop("retry_after", None)   # it goes in as soon as Discord closes again
        st.pop("retry_for", None)
        save_state(paths, st)
        return 1, True
    st.update(state="applying", applying={"version": version, "from": old, "at": now_iso(), "swapped": False})
    st.pop("confirm", None)   # an older install's: app.prev is about to be this one's way back
    save_state(paths, st)
    try:
        recover(paths)
        swap_in(paths, version)
    except OSError as e:
        st.pop("applying", None)
        st.update(state="staged", error=f"Cinder could not replace the app folder. It will try again later.\n{e}")
        hold_off(st, version)
        st.pop("restart", None)
        save_state(paths, st)
        return 1, False
    st["applying"]["swapped"] = True
    save_state(paths, st)
    # --build-only does nothing for a build Cinder is paused for: unpause first when this release
    # lists it (put back on a rollback), so the patch really runs.
    was_paused = unpause(paths, s)
    if was_paused:   # an applier killed during the patch: the rollback (_finish_rollback) pauses again
        st["applying"]["paused"] = was_paused
        save_state(paths, st)
    try:
        rc = run([app_exe, "--build-only"])
    except Exception as e:   # the patch's own process could not run, or ran too long
        _warn("--build-only: %s", e)
        rc = -1
    last = {"version": version, "from": old, "at": now_iso(), "discord": discord_build}
    final = True
    if rc == 0:
        set_installed(paths, s.get("build") or version)
        with contextlib.suppress(OSError):
            shutil.copyfile(os.path.join(paths.stage(version), "install.ps1"), paths.script)
        last.update(result="ok")
        st.update(state="idle", current=s.get("build") or version, error=None, last=last, confirm=True)
        for k in ("attempts", "retry_after", "retry_for"):
            st.pop(k, None)
        _log("Cinder %s is installed (was %s)", version, old)
    else:
        repause(paths, was_paused)
        try:
            back = roll_back(paths)
        except OSError as e:
            back = False
            _warn("rollback failed: %s", e)
        if not back:
            # app\ still holds the new release: a later round finishes the rollback
            st.update(state="rollback-pending", error=f"Cinder {version} could not prepare Discord. Cinder has not yet restored the previous version.")
            st.pop("restart", None)
            save_state(paths, st)
            _warn("%s", st["error"])
            return 1, False
        reported = rc == EXIT_REPORTED
        tries = attempts(st, version)
        if reported or tries >= APPLY_TRIES:
            why = (f"Cinder {version} could not prepare Discord {discord_build or ''}. The previous version of Cinder is back. See launcher.log for details."
                   if reported else f"Cinder {version} could not prepare Discord after {tries} tries. The previous version of Cinder is back. See launcher.log for details (exit {rc}).")
            last.update(result="rolled-back", why=why)
            st.update(state="idle", current=installed_build(paths), error=why, last=last)
            for k in ("attempts", "retry_after", "retry_for"):
                st.pop(k, None)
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
    save_state(paths, st)
    if final:
        shutil.rmtree(paths.stage(version), ignore_errors=True)
    return (0 if rc == 0 else 1), False


def already_back(paths, a):
    """app\\ holds the release the install started from: rolled back already (or never swapped),
    and only the record is missing. Unknown "from": not decided here (False)."""
    was = a.get("from")
    return bool(was) and parse_version(was) is not None and installed_build(paths) == was


def _finish_rollback(paths, version):
    """An install that was cut short: the previous release back, the release tried again later."""
    st = load_state(paths)
    a = st.get("applying") if isinstance(st.get("applying"), dict) else {}
    recover(paths)
    if not already_back(paths, a) and (st.get("state") == "rollback-pending" or a.get("swapped")
                                       or os.path.isdir(paths.prev)):
        # (also when "swapped" was not saved yet: app.prev there and app\ not the old release)
        try:
            if not roll_back(paths):
                _warn("the previous release could not be put back yet")
                return 1
        except OSError as e:
            _warn("rollback failed: %s", e)
            return 1
    rolled_back(paths, st, version, a)
    return 1


def rolled_back(paths, st, version, a):
    """Record a cut-short install as rolled back: tried again after RETRY_EVERY."""
    repause(paths, a.get("paused"))
    why = f"The update to Cinder {version} was interrupted. The previous version is back."
    st.update(state="staged" if staged(paths, version) else "idle", current=installed_build(paths), error=why,
              last={"version": version, "from": a.get("from"), "at": now_iso(), "result": "retry", "why": why})
    hold_off(st, version)
    for k in ("applying", "rollback_tries", "rollback_after"):
        st.pop(k, None)
    save_state(paths, st)
    _warn("%s", why)


def clean_stages(paths):
    """At watcher start: stages no state points at (left by an old release or a crash) go."""
    st = load_state(paths)
    keep = st.get("latest") if st.get("state") in ("staged", "applying", "rollback-pending") else None
    a = st.get("applying") if isinstance(st.get("applying"), dict) else {}
    if not os.path.isdir(paths.updates):
        return
    for name in os.listdir(paths.updates):
        if name not in (keep, a.get("version")):
            shutil.rmtree(os.path.join(paths.updates, name), ignore_errors=True)

def confirmed(paths):
    """The new release started Discord and it lasted: app.prev is no longer needed. Only for the
    install that asked (last ok, that release in app\\, no install under way)."""
    have = parse_version(installed_build(paths))

    def take(st):
        last = st.get("last") if isinstance(st.get("last"), dict) else {}
        ok = (st.pop("confirm", None) and st.get("state") not in UNFINISHED and last.get("result") == "ok"
              and have is not None and parse_version(last.get("version")) == have)
        return bool(ok)
    if update_state(paths, take):
        shutil.rmtree(paths.prev, ignore_errors=True)
        return True
    return False
