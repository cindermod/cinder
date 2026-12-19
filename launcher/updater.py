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
launcher.json "updates": "auto" (default), "notify" or "off"; "update_base" overrides the base URL
(else install.json "base_url", else the default). While the base URL is the placeholder nothing is
checked.
"""
import contextlib, hashlib, json, os, re, shutil, time, urllib.error, urllib.request, zipfile

SCHEMA = 1
DEFAULT_BASE = "https://cinder.example/dl"   # the installers' placeholder (docs/install.md)
CHECK_EVERY = 6 * 3600
RETRY_EVERY = 1800   # after a failed check or download
OS_ARCH = ("windows", "x86_64")
MODES = ("auto", "notify", "off")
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

    def stage(self, version):
        return os.path.join(self.updates, version)


# ---------------------------------------------------------------- small helpers

def read_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            v = json.load(f)
    except (OSError, ValueError):
        return {}
    return v if isinstance(v, dict) else {}


def write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, indent=1)
    os.replace(tmp, path)


def now_iso(t=None):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))


def parse_version(v):
    """'0.15.0' or '0.15.0+abc' -> (0, 15, 0); anything else -> None."""
    m = re.match(r"(\d+)\.(\d+)\.(\d+)(?:$|[+-])", str(v or "").strip())
    return tuple(map(int, m.groups())) if m else None


def installed_build(paths):
    """app\\version.txt: the build id the installer wrote ("0.14.0+abc1234"), or None."""
    try:
        with open(os.path.join(paths.app, "version.txt"), encoding="utf-8-sig") as f:
            return f.read().strip() or None
    except OSError:
        return None


def mode_of(cfg):
    m = cfg.get("updates", "auto")
    return m if m in MODES else "auto"


def base_of(cfg, record):
    for v in (os.environ.get("CINDER_UPDATE_BASE"), cfg.get("update_base"), record.get("base_url")):
        if isinstance(v, str) and v:
            return v
    return DEFAULT_BASE


def local_ok():
    return os.environ.get("CINDER_ALLOW_LOCAL") == "1"


# ---------------------------------------------------------------- fetching (https only)

class _HttpsOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not newurl.lower().startswith("https://"):
            raise urllib.error.URLError(f"redirected to {newurl} (not https)")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def open_url(url, timeout=60):
    """A readable response for an https:// URL (redirects only to https), or a local file when
    CINDER_ALLOW_LOCAL=1 (testing). Returns (stream, final URL or path)."""
    if url.lower().startswith("https://"):
        opener = urllib.request.build_opener(_HttpsOnly())
        r = opener.open(urllib.request.Request(url, headers={"User-Agent": USER_AGENT}), timeout=timeout)
        return r, r.geturl()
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
    """Where the manifest's relative urls point: the folder the manifest was finally served from
    (GitHub's releases/latest/download/manifest.json redirects to download/<tag>/manifest.json, so a
    release published meanwhile cannot mix two releases' files)."""
    if final_manifest_url.lower().startswith("https://"):
        return final_manifest_url.rsplit("/", 1)[0]
    return os.path.dirname(final_manifest_url)


def read_manifest(base, opener=open_url):
    """(manifest, base for its files). Raises ValueError for anything that is not a Cinder manifest."""
    stream, final = opener(join(base, "manifest.json"))
    with contextlib.closing(stream):
        data = stream.read(4 << 20)
    try:
        m = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as e:
        raise ValueError(f"the manifest is not JSON ({e})")
    if not isinstance(m, dict) or m.get("schema") != 1 or m.get("name") != "cinder":
        raise ValueError("that is not a Cinder manifest (schema 1)")
    if not parse_version(m.get("version")):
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
        write_json(paths.state, st)
    except OSError as e:
        _warn("could not save %s: %s", paths.state, e)


def take_request(paths):
    """The runtime's request ("check", "install", "restart"), removed once read; None if none."""
    req = read_json(paths.request)
    if not req and not os.path.exists(paths.request):
        return None
    with contextlib.suppress(OSError):
        os.remove(paths.request)
    a = req.get("action")
    return a if a in ("check", "install", "restart") else None


def staged(paths, version):
    """The staged.json of a complete stage of version, or None."""
    s = read_json(os.path.join(paths.stage(version), "staged.json"))
    if s.get("version") != version or not os.path.isfile(os.path.join(paths.stage(version), "app", "Cinder.exe")):
        return None
    return s


# ---------------------------------------------------------------- check and stage

def check(paths, cfg, record, discord_build, opener=open_url, now=None):
    """Read the manifest and update the state. Returns (state, manifest or None, files base)."""
    st = load_state(paths)
    now = time.time() if now is None else now
    cur = installed_build(paths)
    st.update(mode=mode_of(cfg), current=cur, checked=now_iso(now), checked_at=now, error=None)
    base = base_of(cfg, record)
    if base == DEFAULT_BASE:
        st.update(state="idle", error="no release location yet (the base URL is a placeholder)")
        save_state(paths, st)
        return st, None, None
    st["state"] = "checking"
    save_state(paths, st)
    try:
        m, fbase = read_manifest(base, opener)
    except Exception as e:   # network, TLS, JSON: try again at the next interval
        st.update(state="failed", error=f"could not read the release manifest: {e}")
        save_state(paths, st)
        return st, None, None
    latest = m["version"]
    st.update(latest=latest, latest_build=m.get("build") or latest, released=m.get("released"),
              notes=m.get("notes") if isinstance(m.get("notes"), str) else None,
              notes_url=m.get("notes_url") if str(m.get("notes_url", "")).startswith("https://") else None)
    last = st.get("last") or {}
    have = parse_version(cur)
    if have is None:
        st.update(state="idle", error="the installed version is unknown (no app\\version.txt)")
    elif parse_version(latest) <= have:
        st["state"] = "idle"
    elif last.get("result") == "rolled-back" and last.get("version") == latest:
        st.update(state="idle", error=f"Cinder {latest} could not start Discord here and was rolled back; waiting for a newer release")
    elif not supports(m, discord_build):
        st.update(state="available", error=f"Cinder {latest} does not list Discord {discord_build} yet")
    elif parse_version(m.get("min_updater")) and parse_version(m["min_updater"]) > have:
        st.update(state="available", error=f"Cinder {latest} needs the installer: run install.ps1 -Update")
    elif not record:
        st.update(state="available", error="Cinder was not installed by install.ps1; update by running the installer")
    else:
        st["state"] = "staged" if staged(paths, latest) else "available"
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
    write_json(os.path.join(dest, "staged.json"), {"version": version, "build": m.get("build") or version,
                                                    "staged": now_iso()})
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

def tick(paths, cfg, record, discord_build, *, start, my_pid, opener=open_url, procs=None, now=None):
    """One round of the watcher. Returns "exit" when the watcher must stop (the applier runs)."""
    now = time.time() if now is None else now
    st = load_state(paths)
    mode = mode_of(cfg)
    req = take_request(paths)
    if mode == "off" and req is None:
        return None
    if req in ("install", "restart"):
        st["wanted"] = True   # notify mode: the user asked for this update; it goes in when Discord closes
        if req == "restart":
            st["restart"] = True
        save_state(paths, st)
    every = RETRY_EVERY if st.get("state") == "failed" else CHECK_EVERY
    due = req is not None or now - float(st.get("checked_at") or 0) >= every
    m = fbase = None
    if due:
        st, m, fbase = check(paths, cfg, record, discord_build, opener, now)
    want = mode == "auto" or bool(st.get("wanted"))
    if st.get("state") == "available" and want and not st.get("error") and m:
        try:
            stage(paths, m, fbase, opener)
        except Exception as e:
            st = load_state(paths)
            st.update(state="failed", error=f"download failed: {e}")
            save_state(paths, st)
            _warn("%s", st["error"])
            return None
        st = load_state(paths)
    version = st.get("latest")
    if st.get("state") != "staged" or not version or not staged(paths, version) or not want:
        return None
    if busy(paths, procs, ignore={my_pid}):
        return None   # Discord with Cinder is open: it goes in once it closes
    exe = os.path.join(paths.stage(version), "app", "Cinder.exe")
    args = ["--apply-update", version, "--wait-pid", str(my_pid)] + (["--restart"] if st.get("restart") else [])
    _log("Discord is closed: installing Cinder %s (%s %s)", version, exe, " ".join(args))
    start(exe, args)
    return "exit"


# ---------------------------------------------------------------- apply (runs from the staged copy)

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
    """app.prev back into place (the new app goes). True when done."""
    if not os.path.isdir(paths.prev):
        return False
    bad = paths.app + ".failed"
    shutil.rmtree(bad, ignore_errors=True)
    if os.path.isdir(paths.app):
        _rename(paths.app, bad)
    _rename(paths.prev, paths.app)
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
    """install.json "version", the Apps & Features DisplayVersion, the saved install.ps1."""
    rec = read_json(paths.record)
    if rec:
        rec["version"] = build
        write_json(paths.record, rec)
    set_display_version(build)


def set_display_version(build):
    """Apps & Features shows the installed version (install.ps1 Register-Cinder wrote the key)."""
    with contextlib.suppress(OSError, ImportError):
        import winreg
        key = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Cinder"
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key, 0, winreg.KEY_SET_VALUE) as k:
            winreg.SetValueEx(k, "DisplayVersion", 0, winreg.REG_SZ, build)


def apply_update(paths, version, *, run, start, wait=None, procs=None, restart=False):
    """Swap in a staged release, patch Discord with it, roll back when that fails. Runs from the
    staged copy (updates\\<v>\\app\\Cinder.exe --apply-update). run(cmd) -> exit code; start(exe,
    args) starts a process on its own. Returns 0 when the new release is in, 1 otherwise."""
    if wait:
        wait()
    st = load_state(paths)
    s = staged(paths, version)
    if not s:
        st.update(state="failed", error=f"Cinder {version} is not staged completely")
        save_state(paths, st)
        return 1
    old = installed_build(paths)
    app_exe = os.path.join(paths.app, "Cinder.exe")
    if busy(paths, procs):
        _log("Discord with Cinder is open again: Cinder %s waits for the next time it closes", version)
        start(app_exe, ["--watch"])
        return 1
    st["state"] = "applying"
    save_state(paths, st)
    try:
        recover(paths)
        swap_in(paths, version)
    except OSError as e:
        st.update(state="staged", error=f"could not swap the app folder ({e}); trying again later")
        save_state(paths, st)
        start(app_exe, ["--watch"])
        return 1
    rc = run([app_exe, "--build-only"])
    last = {"version": version, "from": old, "at": now_iso()}
    if rc == 0:
        set_installed(paths, s.get("build") or version)
        with contextlib.suppress(OSError):
            shutil.copyfile(os.path.join(paths.stage(version), "install.ps1"), paths.script)
        last.update(result="ok")
        st.update(state="idle", current=s.get("build") or version, error=None, last=last, confirm=True)
        _log("Cinder %s is installed (was %s)", version, old)
    else:
        try:
            back = roll_back(paths)
        except OSError as e:
            back = False
            _warn("rollback failed: %s", e)
        last.update(result="rolled-back" if back else "failed",
                    why=f"the new release could not patch Discord (exit {rc}); see launcher.log")
        st.update(state="idle", current=installed_build(paths), error=last["why"], last=last)
        _warn("Cinder %s could not patch Discord (exit %s): %s", version, rc,
              "the previous release is back" if back else "rollback failed")
    st.pop("restart", None)
    st.pop("wanted", None)
    save_state(paths, st)
    shutil.rmtree(paths.stage(version), ignore_errors=True)
    start(app_exe, ["--watch"])
    if restart:
        start(app_exe, [])
    return 0 if rc == 0 else 1


def confirmed(paths):
    """The new release started Discord and it lasted: app.prev is no longer needed."""
    st = load_state(paths)
    if st.pop("confirm", None):
        shutil.rmtree(paths.prev, ignore_errors=True)
        save_state(paths, st)
        return True
    return False
