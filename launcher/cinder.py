"""Cinder launcher: start Discord Phoenix with Cinder, re-patching after Discord updates.

1. Find the current official Phoenix install (%LOCALAPPDATA%\\Discord\\phoenix-<ver>,
   read only, never modified).
2. If %LOCALAPPDATA%\\Cinder\\builds\\phoenix-<ver> is missing, failed or stale
   (official Discord.exe, vpcore.dll, patcher or app-access setting changed),
   rebuild it with patcher/update.py. Only the newest builds are kept.
3. Start the patched Discord.exe detached, watch it for CONFIRM_SECS (below), then exit.

If patching fails the new build is NOT started: a message box offers stock Phoenix, and the build
made before when that is whole and for the same Discord (previous_build). Details go to
%LOCALAPPDATA%\\Cinder\\launcher.log.

When Cinder cannot run a Discord build, Discord still starts, without Cinder (docs/updater.md):
- a build the patcher reported as failed (its build.json / build.failed.json record for this
  Discord.exe, runtime, patcher and setting) is not patched again (no 6-minute scan on every
  start) until one of them changes; a failure without such a record (files in use, an exception,
  missing dependencies) is retried at the next start;
- the launcher watches the Discord it started for CONFIRM_SECS: a crash at start counts against
  that build and runtime, and after CRASH_LIMIT in a row Discord starts without Cinder (asked once;
  "No" tries Cinder again). A start that lasts, or any exit that is not a crash, clears the count.
- each time Discord starts without Cinder for one of these reasons, a short message says so (once
  per Windows session), and the Start Menu gets "Cinder (try again)" (`Cinder.exe --retry`: forget
  the failures and crashes and start with Cinder again; removed once Cinder runs again).
Kept in launcher-state.json, with "stock_started" while Cinder itself starts stock Discord
(paused, fallback), so the watcher takes discord:// back from stock Discord too.

Usage (pythonw for no console; launcher\\Cinder.cmd does that):
  pythonw launcher\\cinder.py [--out DIR] [--force] [--build-only] [-- discord args]
  python  launcher\\cinder.py --install-shortcut      # Start Menu entry "Cinder"
  --app-access  TEMPORARY, test accounts only: also apply the app-access patch.
  --gate-only   Discord with only its access gate opened: no Cinder runtime, no plugins
                (a separate build under <out>\\gate; for when Cinder does not support a build yet).
  --doctor      show local diagnostics and exit. Add --share to omit private details.
  --stock       start stock Discord Phoenix.
  --retry       forget remembered build failures and crashes, then start with Cinder.
  Cinder.exe --expand-brotli IN OUT   decompress a brotli file (Discord's .distro package) and exit:
                0 when done, else non-zero and a message on stderr. install.ps1 uses it on a
                Windows PowerShell 5.1 with no other brotli decoder (no pwsh, brotli or node).

launcher.json (%LOCALAPPDATA%\\Cinder, written by install/install.ps1; every key optional):
  source        the Phoenix folder to use instead of %LOCALAPPDATA%\\Discord (a Phoenix the
                installer downloaded into a folder of Cinder's own)
  app_access    true: open Discord's access gate where Cinder's patch is ported (a build it is
                not ported to still builds and starts, with the gate as Discord has it)
  pin           "phoenix-<ver>": keep using this build while it is installed ("skip this Discord
                update"), even when a newer one is
  paused        "<ver>": Cinder waits for a release that supports this Discord build; until then
                the launcher starts stock Discord for it
  check_update  install.ps1 to run (-CheckUpdate -Gui) when the watcher sees a new Discord build
  url_handler   Replace mode: the discord:// command install.ps1 set (Cinder.exe); url_icon its icon.
                Discord registers discord:// to its own exe each time it starts, which for Cinder is
                the patched copy under builds\\; the watcher puts Cinder's handler back.
"""
import argparse, contextlib, gc, io, json, logging, logging.handlers, ntpath, os, re, shutil, subprocess, sys, threading, time, traceback

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
if not getattr(sys, "frozen", False):
    sys.path.insert(0, os.path.join(REPO, "patcher"))
import buildinfo  # noqa: E402  (light: no numpy/pefile)
import updater  # noqa: E402  (Cinder's own updates, docs/updater.md)

LOCAL = os.environ.get("LOCALAPPDATA") or os.path.expanduser(r"~\AppData\Local")
CINDER_HOME = os.path.join(LOCAL, "Cinder")
DEFAULT_OUT = os.path.join(CINDER_HOME, "builds")
LOG_PATH = os.path.join(CINDER_HOME, "launcher.log")
# What a running build is doing, for the installer to show: "<percent>\t<text>" (UTF-8).
PROGRESS_PATH = os.path.join(CINDER_HOME, "progress.txt")
# One record per function the scan looks for (patcher/progress_text.ScanReport), for install.ps1's
# live list; progress.txt keeps its single "<percent>\t<text>" line for the windows.
DETAIL_PATH = os.path.join(CINDER_HOME, "progress-detail.txt")
CONFIG_PATH = os.path.join(CINDER_HOME, "launcher.json")
# install.ps1's record of the install (mode, the Discord.lnk files a Replace install took over).
RECORD_PATH = os.path.join(CINDER_HOME, "install.json")
# What the launcher learned about builds (failed patches, crashes at start), launcher-owned.
STATE_PATH = os.path.join(CINDER_HOME, "launcher-state.json")
# Discord's channel this launcher serves (use_channel): stable, or a PTB/canary Cinder beside it.
CHANNEL = "stable"
DISCORD_SOURCE = buildinfo.DEFAULT_SOURCE   # Discord's own install of CHANNEL
LNK_NAME = "Cinder"                         # Start Menu name: "Cinder PTB", "Cinder Canary"
CONFIRM_SECS = 90   # a Discord that runs this long counts as a good start
SETTLE_SECS = 1     # a Discord that ends sooner was not opened (open_discord)
READY_SECS = 3      # a Discord opened less long ago may not take a link yet (just_opened)
CRASH_LIMIT = 2     # crashes at start in a row before Discord starts without Cinder
TELL_EVERY = 18 * 3600   # "Discord started without Cinder" at most this often within one session


def channel_from(argv, exe=None):
    """The channel to serve: --channel, else (the installed Cinder.exe, also a staged update's copy)
    the folder it sits in: %LOCALAPPDATA%\\Cinder\\ptb\\... or ...\\canary\\..., else stable."""
    for i, x in enumerate(argv):
        if x == "--":
            break
        if x.startswith("--channel="):
            return x.split("=", 1)[1].lower()
        if x == "--channel" and i + 1 < len(argv):
            return argv[i + 1].lower()
    if exe:
        home = os.path.normcase(os.path.abspath(os.path.join(LOCAL, "Cinder"))) + os.sep
        path = os.path.normcase(os.path.abspath(exe))
        if path.startswith(home):
            first = path[len(home):].split(os.sep)[0]
            if first in ("ptb", "canary"):
                return first
    return "stable"


def use_channel(ch):
    """PTB and canary get a Cinder of their own beside stable's: its launcher files, builds, locks
    and records under %LOCALAPPDATA%\\Cinder\\<channel>, Discord's own %LOCALAPPDATA%\\DiscordPTB (or
    DiscordCanary) as the default source, and "Cinder PTB" (or "Cinder Canary") as the Start Menu
    name. vpcore's settings, plugins and themes (%LOCALAPPDATA%\\Cinder) are shared."""
    global CHANNEL, CINDER_HOME, DEFAULT_OUT, LOG_PATH, PROGRESS_PATH, DETAIL_PATH, CONFIG_PATH, RECORD_PATH, \
        STATE_PATH, DISCORD_SOURCE, LNK_NAME
    if ch not in buildinfo.CHANNEL_DIRS:
        raise ValueError(f"unknown channel {ch!r} (stable, ptb or canary)")
    CHANNEL = ch
    CINDER_HOME = os.path.join(LOCAL, "Cinder") if ch == "stable" else os.path.join(LOCAL, "Cinder", ch)
    DEFAULT_OUT = os.path.join(CINDER_HOME, "builds")
    LOG_PATH = os.path.join(CINDER_HOME, "launcher.log")
    PROGRESS_PATH = os.path.join(CINDER_HOME, "progress.txt")
    DETAIL_PATH = os.path.join(CINDER_HOME, "progress-detail.txt")
    CONFIG_PATH = os.path.join(CINDER_HOME, "launcher.json")
    RECORD_PATH = os.path.join(CINDER_HOME, "install.json")
    STATE_PATH = os.path.join(CINDER_HOME, "launcher-state.json")
    DISCORD_SOURCE = buildinfo.channel_source(ch)
    LNK_NAME = {"stable": "Cinder", "ptb": "Cinder PTB", "canary": "Cinder Canary"}[ch]


def app_exe_path(folder):
    """The app's exe in a phoenix-<ver> folder (official or a build): Discord.exe, DiscordPTB.exe, ..."""
    return os.path.join(folder, buildinfo.app_exe(folder))


def load_config(path=None):
    """launcher.json as a dict ({} when missing or unreadable: the launcher then works as before)."""
    try:
        with open(path or CONFIG_PATH, encoding="utf-8") as f:
            cfg = json.load(f)
    except (OSError, ValueError):
        return {}
    return cfg if isinstance(cfg, dict) else {}


def pick_build(source, cfg):
    """The Phoenix folder name to use: launcher.json's pin while that build is installed, else the
    current one (buildinfo.pick_version)."""
    pin = cfg.get("pin")
    if isinstance(pin, str) and buildinfo.parse_version(pin) and \
            os.path.isfile(app_exe_path(os.path.join(source, pin))):
        return pin
    return buildinfo.pick_version(source)


def is_paused(cfg, name):
    """True when launcher.json says Cinder waits for a release supporting this Discord build."""
    paused = cfg.get("paused")
    return bool(paused) and name is not None and buildinfo.folder_name(str(paused)) == name


def report_progress(pct, text):
    """Best effort: a missed update only means the installer shows the previous step a bit longer."""
    try:
        tmp = PROGRESS_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(f"{int(pct)}\t{text}")
        os.replace(tmp, PROGRESS_PATH)
    except OSError:
        pass


def load_state(path=None):
    """launcher-state.json: {"failed": {build dir: {"key", "stock"}}, "crashes": {key: {"count", ...}},
    "stock_started": {"at", "pid", "born", "classic"}, "without": {"app", "session"} (pick_app), "told": session, "opened_at" and "stock_wish": seconds, "links": [[time, args]]
    (leave_link)}. Anything malformed is dropped: a broken file must never keep Discord from starting."""
    try:
        with open(path or STATE_PATH, encoding="utf-8") as f:
            st = json.load(f)
    except (OSError, ValueError):
        st = {}
    if not isinstance(st, dict):
        st = {}
    for k in ("failed", "crashes"):
        v = st.get(k)
        st[k] = {n: e for n, e in v.items() if isinstance(e, dict)} if isinstance(v, dict) else {}
    for e in st["crashes"].values():
        try:
            e["count"] = max(int(e.get("count", 0)), 0)
        except (TypeError, ValueError):
            e["count"] = 0
    t = st.get("told")
    if isinstance(t, dict):
        try:
            at = float(t.get("at") or 0)
        except (TypeError, ValueError):
            at = 0.0
        st["told"] = {"session": str(t.get("session") or ""), "at": at}
    else:
        st.pop("told", None)
    return st


def save_state(st, path=None):
    """Atomic: a temp file of its own in the same folder, then renamed (retried while another
    process or a scanner holds the file)."""
    import tempfile
    path = path or STATE_PATH
    tmp = None
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix="launcher-state.", suffix=".tmp", dir=os.path.dirname(path))
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(st, f, indent=1)
        for i in range(20):
            try:
                os.replace(tmp, path)
                tmp = None
                break
            except PermissionError:
                if i == 19:
                    raise
                time.sleep(0.05)
    except OSError as e:
        log.warning("could not save %s: %s", path, e)
    finally:
        if tmp:
            with contextlib.suppress(OSError):
                os.remove(tmp)


def update_state(fn, path=None):
    """Read, change with fn(state), write, under a small lock (launchers and the watcher share the
    file). Returns fn's result. Without the lock in 10 s it goes on anyway: losing a count is
    better than not starting Discord."""
    path = path or STATE_PATH
    with contextlib.ExitStack() as held:
        try:
            held.enter_context(single_instance(path + ".lock", timeout=10))
        except (TimeoutError, OSError) as e:
            log.warning("%s.lock: %s; going on without it", path, e)
        st = load_state(path)
        r = fn(st)
        save_state(st, path)
        return r


def stamp():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def session_id():
    """Changes with every Windows start (boot time, to the minute): "once per session"."""
    try:
        import ctypes
        up = ctypes.windll.kernel32.GetTickCount64
        up.restype = ctypes.c_uint64
        return str(int(time.time() - up() / 1000) // 60)
    except (OSError, AttributeError):
        return time.strftime("%Y-%m-%d")


KEEP = 2
# update.py temp folders: phoenix-<ver>.partial, .old-<time> and .old-<time>-<n> (swap_in, a name taken)
LEFTOVER_RE = re.compile(r"phoenix-\d+\.\d+\.\d+\.(partial|old-\d+(?:-\d+)?)")
CLASSIC_RE = re.compile(r"app-(\d+)\.(\d+)\.(\d+)")     # the classic app's folders, next to phoenix-<ver>

log = logging.getLogger("cinder")


# ---------------------------------------------------------------- decisions (unit tested)

def check_build(build_dir, src_dir, *, runtime, app_access, patcher_hash, with_runtime=True):
    """None if build_dir is a usable, current build of src_dir; else why it must be rebuilt.
    with_runtime=False checks a --gate-only build (patches only, no vpcore.dll)."""
    manifest = os.path.join(build_dir, "build.json")
    if not os.path.isfile(manifest):
        return "not built yet"
    try:
        with open(manifest, encoding="utf-8") as f:
            info = json.load(f)
    except (OSError, ValueError) as e:
        return f"unreadable build.json ({e})"
    if not isinstance(info, dict):
        return "unreadable build.json"
    if info.get("status") != "ok":
        return f"previous build {info.get('status', 'incomplete')}"
    if info.get("version") != os.path.basename(src_dir):
        return f"build.json is for {info.get('version')}"
    if bool(info.get("runtime")) != with_runtime:
        return "built without the Cinder runtime" if with_runtime else "built with the Cinder runtime"
    if bool(info.get("app_access")) != bool(app_access):
        return "app-access patch " + ("requested" if app_access else "must be removed")
    if (info.get("app_access") == "auto") != (app_access == "auto"):
        return "app-access setting changed"
    exe = buildinfo.app_exe(src_dir)   # Discord.exe; DiscordPTB.exe, DiscordCanary.exe
    for f in (exe, "vpcore.dll", "vp-symbols.json") if with_runtime else (exe,):
        if not os.path.isfile(os.path.join(build_dir, f)):
            return f"{f} missing from build"
    if "runtime_sha256" not in info or "patcher_sha256" not in info:
        return "built by an older patcher"
    if info["patcher_sha256"] != patcher_hash:
        return "patcher changed"
    if with_runtime and os.path.isfile(runtime) and info["runtime_sha256"] != buildinfo.sha256_file(runtime):
        return "vpcore.dll changed"
    recorded = (info.get("sources") or {}).get(exe)
    if not recorded or recorded != buildinfo.sha256_file(os.path.join(src_dir, exe)):
        return f"official {exe} changed"
    return None


def reported_failure(build_dir, src_dir, runtime, patcher_hash, app_access, with_runtime=True):
    """The patcher's own record of a failed build of exactly this input, or None: build.json with
    status "failed" (no good build there) or build.failed.json (a good build was kept), whose
    Discord.exe, runtime and patcher hashes and settings are the current ones. Only such a failure
    is worth remembering: files in use, an exception or missing dependencies leave no record and are
    simply retried."""
    for name in ("build.failed.json", "build.json"):
        try:
            with open(os.path.join(build_dir, name), encoding="utf-8") as f:
                info = json.load(f)
        except (OSError, ValueError):
            continue
        if not isinstance(info, dict) or info.get("status") != "failed":
            continue
        if info.get("patcher_sha256") != patcher_hash or bool(info.get("runtime")) != with_runtime:
            continue
        if info.get("app_access") != app_access:
            continue
        exe = app_exe_path(src_dir)
        if not os.path.isfile(exe) or (info.get("sources") or {}).get(os.path.basename(exe)) != buildinfo.sha256_file(exe):
            continue
        if with_runtime and (not os.path.isfile(runtime) or info.get("runtime_sha256") != buildinfo.sha256_file(runtime)):
            continue
        errs = [f"{e.get('patch')}: {e.get('error')}" for e in info.get("errors") or [] if isinstance(e, dict)]
        key = "|".join(str(x) for x in (info.get("built"), info.get("patcher_sha256"), info.get("runtime_sha256")))
        return {"key": key, "why": "\n".join(errs[:6]) or "the patcher reported a failure"}
    return None


def previous_build(build_dir, src_dir, *, app_access, with_runtime=True):
    """The Cinder build made before this Cinder, for exactly the Discord in src_dir: its folder, or None.
    check_build has rejected it, and that is right as long as a new one can be made. When that fails it is
    still a working pair: it brings its own vpcore.dll, and was patched for that. So this asks only what
    makes it usable: is it whole, for this Discord, and with the access setting as it is now?
    build_dir itself, else a backup swap_in could not put back (phoenix-<ver>.old-...), newest first."""
    parent, name = os.path.split(build_dir)
    try:
        backups = [(tuple(int(x) for x in n.rsplit(".old-", 1)[1].split("-")), n) for n in os.listdir(parent)
                   if n.startswith(name + ".old-") and LEFTOVER_RE.fullmatch(n)]
    except OSError:
        return None
    folders = [build_dir] + ([os.path.join(parent, n) for _, n in sorted(backups, reverse=True)] if only_a_record(build_dir) else [])
    for folder in folders:
        why = why_not_previous(folder, src_dir, app_access, with_runtime, build_dir)
        if why is None:
            return folder
        log.info("%s can't be used instead: %s", folder, why)
    return None


def only_a_record(build_dir):
    """True when a backup can take build_dir's place: nothing is there, or only the record of a failed build."""
    try:
        return os.listdir(build_dir) == ["build.json"]
    except FileNotFoundError:
        return True
    except OSError:
        return False


def why_not_previous(folder, src_dir, app_access, with_runtime, build_dir):
    """None when folder (build_dir or a backup of it) holds a build previous_build may offer, else why not."""
    try:
        with open(os.path.join(folder, "build.json"), encoding="utf-8") as f:
            info = json.load(f)
        if info.get("status") != "ok" or info.get("version") != os.path.basename(src_dir):
            return f"build.json says {info.get('status')} for {info.get('version')}"
        if bool(info.get("runtime")) != with_runtime or info.get("app_access", False) != app_access:
            return "made with other settings"
        exe, sources = buildinfo.app_exe(src_dir), info.get("sources") or {}
        if exe not in sources:
            return f"no record of the {exe} it was made from"
        for rel, digest in sources.items():
            if buildinfo.sha256_file(os.path.join(src_dir, rel)) != digest:
                return f"Discord's {rel} has changed since"
        for f in (exe, "vpcore.dll", "vp-symbols.json") if with_runtime else (exe,):
            if not os.path.isfile(os.path.join(folder, f)):
                return f"{f} is missing"
        if folder != build_dir:     # its clean-up may have begun: every file of Discord's has to be there still
            for root, _, files in os.walk(src_dir):
                for f in files:
                    rel = os.path.relpath(os.path.join(root, f), src_dir)
                    if not os.path.isfile(os.path.join(folder, rel)):
                        return f"{rel} is missing"
    except (OSError, ValueError, TypeError, AttributeError) as e:
        return f"{type(e).__name__}: {e}"
    # its crashes were counted under the name it had
    key = "|".join((os.path.normcase(os.path.abspath(build_dir)), run_key(folder).split("|", 1)[1]))
    crash = load_state()["crashes"].get(key)
    if crash and (crash["count"] >= CRASH_LIMIT or crash.get("stock")):
        return f"it closed {crash['count']} times right after starting"
    return None


def put_back(backup, build_dir):
    """Give a backup its name again, before the clean-up after the next good build takes it for a leftover
    (LEFTOVER_RE). The caller has launcher.lock, as every clean-up does. The record of the failed build
    that took its place stays, as build.failed.json, so that build isn't tried again at every start.
    Raises OSError."""
    failed = None
    if os.path.isdir(build_dir):       # only_a_record
        record = os.path.join(build_dir, "build.json")
        with open(record, "rb") as f:
            failed = f.read()
        os.remove(record)
        os.rmdir(build_dir)
    for i in range(20):     # a virus scanner may be looking at it
        try:
            os.rename(backup, build_dir)
            break
        except PermissionError:
            if i == 19:
                raise
            time.sleep(0.05)
    log.info("%s is %s again", backup, build_dir)
    if failed is not None:
        try:
            with open(os.path.join(build_dir, "build.failed.json"), "wb") as f:
                f.write(failed)
        except OSError as e:
            log.warning("the failed build is tried again at the next start: %s", e)


def run_key(build_dir):
    """The crash count's key for a build that check_build accepted: its folder and the hashes its
    build.json records (Discord.exe, runtime, patcher). A rebuild for anything new starts at 0."""
    try:
        with open(os.path.join(build_dir, "build.json"), encoding="utf-8") as f:
            info = json.load(f)
    except (OSError, ValueError):
        info = {}
    if not isinstance(info, dict):
        info = {}
    src = ((info.get("sources") or {}).get(buildinfo.app_exe(build_dir)) or "-")[:16]
    return "|".join((os.path.normcase(os.path.abspath(build_dir)), src, str(info.get("runtime_sha256") or "-")[:16],
                     str(info.get("patcher_sha256") or "-")[:16]))


def is_crash_exit(rc):
    """A Discord exit code that means it crashed: an NTSTATUS error/warning (0xC0000005 access
    violation, 0xC0000409 fail-fast, 0x80000003 breakpoint...), abort() (3) or Rust's panic (101).
    0 and 1 are ordinary exits (a second Discord hands its link to the first and exits). KILLED_EXITS
    are not crashes either."""
    if rc is None:
        return False
    u = rc & 0xFFFFFFFF
    if u in KILLED_EXITS:
        return False
    return u >= 0x80000000 or u in (3, 101)


# Ended from outside: Task Manager / Stop-Process (0xFFFFFFFF), Ctrl+C or console closed (0xC000013A).
# Neither a crash nor a good run: the crash count stays as it is.
KILLED_EXITS = (0xFFFFFFFF, 0xC000013A)


def builds_to_prune(out, keep=KEEP, protect=()):
    """Folders under out to delete: all but the newest `keep` builds, plus leftovers.

    Only folders carrying our build.json count as builds; anything else is left alone.
    `protect` names are never returned.
    """
    try:
        names = os.listdir(out)
    except OSError:
        return []
    builds, junk, protected = [], [], 0
    for name in names:
        path = os.path.join(out, name)
        if not os.path.isdir(path):
            continue
        is_build = buildinfo.parse_version(name) and os.path.isfile(os.path.join(path, "build.json"))
        if name in protect:
            protected += bool(is_build)
            continue
        if LEFTOVER_RE.fullmatch(name):
            junk.append(path)
        elif is_build:
            builds.append((buildinfo.parse_version(name), path))
    builds.sort(reverse=True)
    room = max(keep - protected, 0)
    return [p for _, p in builds[room:]] + sorted(junk)


def shortcut_spec(out=None, python=sys.executable):
    """(target, arguments, working dir) for the Start Menu shortcut. Never adds --app-access."""
    out = out or DEFAULT_OUT
    if buildinfo.FROZEN:   # the installed Cinder.exe starts itself (its folder says the channel)
        args = "" if os.path.normcase(os.path.abspath(out)) == os.path.normcase(os.path.abspath(DEFAULT_OUT)) \
            else f'--out "{os.path.abspath(out)}"'
        return sys.executable, args, os.path.dirname(sys.executable)
    d = os.path.dirname(python)
    pyw = os.path.join(d, "pythonw.exe")
    target = pyw if os.path.isfile(pyw) else python
    args = f'"{os.path.join(HERE, "cinder.py")}"' + (f" --channel {CHANNEL}" if CHANNEL != "stable" else "")
    if os.path.normcase(os.path.abspath(out)) != os.path.normcase(os.path.abspath(DEFAULT_OUT)):
        args += f' --out "{os.path.abspath(out)}"'
    return target, args, REPO


# ---------------------------------------------------------------- side effects

def setup_logging(path=None):
    path = path or LOG_PATH
    os.makedirs(os.path.dirname(path), exist_ok=True)
    log.setLevel(logging.INFO)
    h = logging.handlers.RotatingFileHandler(path, maxBytes=1_000_000, backupCount=1, encoding="utf-8")
    h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    log.addHandler(h)
    if sys.stderr is not None:  # None under pythonw
        log.addHandler(logging.StreamHandler(sys.stderr))


@contextlib.contextmanager
def single_instance(path, timeout=900):
    """Serialise launchers (a second start says so and waits: wait_for_turn)."""
    import msvcrt
    os.makedirs(os.path.dirname(path), exist_ok=True)
    f = open(path, "a+")
    deadline = time.monotonic() + timeout
    while True:
        try:
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
            break
        except OSError:
            if time.monotonic() >= deadline:
                f.close()
                raise TimeoutError("another Cinder launcher is still running")
            time.sleep(0.5)
    try:
        yield
    finally:
        try:
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
        except OSError:
            pass
        f.close()


MB_OK, MB_YESNO, MB_ICONERROR, MB_ICONWARNING, MB_ICONINFORMATION, MB_SETFOREGROUND, IDYES = 0x0, 0x4, 0x10, 0x30, 0x40, 0x10000, 6
MB_DEFBUTTON2 = 0x100
MB_YESNOCANCEL, IDNO = 0x3, 7


def message_box(text, flags, timeout=None):
    """A message box; with timeout (seconds) it closes by itself (MessageBoxTimeoutW)."""
    try:
        import ctypes
        if timeout:
            return ctypes.windll.user32.MessageBoxTimeoutW(None, text, "Cinder", flags | MB_SETFOREGROUND, 0,
                                                           int(timeout * 1000))
        return ctypes.windll.user32.MessageBoxW(None, text, "Cinder", flags | MB_SETFOREGROUND)
    except Exception:
        print(text, file=sys.stderr or sys.__stderr__)
        return 0


def start_detached(exe, args=()):
    """Start exe on its own (it outlives the launcher). Returns the Popen, for confirm_start."""
    flags = 0x00000008 | 0x00000200  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    log.info("starting %s %s", exe, " ".join(args))
    return subprocess.Popen([exe, *args], cwd=os.path.dirname(exe), creationflags=flags, close_fds=True,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def run_patcher(source, out, name, runtime, app_access, no_runtime=False):
    """Run update.build in-process. Returns (ok, short reason). Never raises."""
    buf = io.StringIO()
    try:
        with contextlib.redirect_stdout(buf):
            report_progress(1, "Loading the patcher")
            try:
                import update
            except ImportError as e:
                return False, f"patcher dependencies missing ({e}); run: pip install -r patcher/requirements-scan.txt"
            rc = update.build(source=source, out=out, version=name, force=True, no_runtime=no_runtime,
                              app_access=app_access, runtime=runtime, progress=report_progress,
                              detail=DETAIL_PATH)
    except Exception as e:
        log.error("patcher crashed:\n%s", traceback.format_exc())
        return False, f"{type(e).__name__}: {e}"
    finally:
        for line in buf.getvalue().splitlines():
            log.info("patcher: %s", line)
    if rc != 0:
        failed = [l for l in buf.getvalue().splitlines() if "FAILED" in l or l.startswith("no ")]
        return False, "\n".join(failed[:6]) or f"patcher exited with {rc}"
    return True, ""


def with_progress(title, text, fn, stock=None, opened=None):
    """Run fn() in a worker thread while a small window says what is happening. stock: what the
    window's "Open Discord without Cinder now" does; the window then closes and fn() goes on. It also
    closes when opened() says that Discord was opened some other way."""
    result = {}

    def work():
        result["v"] = fn()

    t = threading.Thread(target=work, daemon=True)
    try:
        import tkinter as tk
        from tkinter import ttk
        root = tk.Tk()
    except Exception:
        t.start()
        t.join()
        return result.get("v")
    asked, looks = [], []
    root.title(title)
    root.resizable(False, False)
    root.attributes("-topmost", True)
    root.protocol("WM_DELETE_WINDOW", lambda: None)
    tk.Label(root, text=text, justify="left", padx=16, pady=12).pack()
    bar = ttk.Progressbar(root, mode="determinate", maximum=100, length=360)
    bar.pack(padx=16)
    step = tk.Label(root, text="Starting...", justify="left", anchor="w", width=52, padx=16, pady=8)
    step.pack(pady=(0, 8))
    if stock:
        tk.Button(root, text=STOCK_BUTTON, command=lambda: (asked.append(1), root.destroy())).pack(pady=(0, 12))
    with contextlib.suppress(OSError):
        os.remove(PROGRESS_PATH)
    root.update_idletasks()
    w, h = root.winfo_reqwidth(), root.winfo_reqheight()
    root.geometry(f"+{(root.winfo_screenwidth() - w) // 2}+{(root.winfo_screenheight() - h) // 2}")

    def poll():
        with contextlib.suppress(OSError, ValueError):
            pct, msg = open(PROGRESS_PATH, encoding="utf-8").read().split("\t", 1)
            bar["value"] = int(pct)
            step["text"] = msg
        looks.append(1)
        if t.is_alive() and not (opened and len(looks) % 5 == 0 and opened()):
            root.after(200, poll)
        else:
            root.destroy()

    t.start()
    root.after(200, poll)
    root.mainloop()
    if asked:
        stock()     # (never raises: the start goes on either way)
    t.join()
    return result.get("v")


STOCK_BUTTON = "Open Discord without Cinder now"
WAIT_TITLE = "Cinder: one moment"     # the one waiting window (wait_for_turn)


def show_window(title):
    """Bring the windows with this title that other Cinder starts opened to the front. Never raises."""
    try:
        import ctypes
        from ctypes import wintypes
        user32, found = ctypes.windll.user32, []
        paths = {pid: os.path.normcase(p) for pid, p in updater.process_paths().items() if pid != os.getpid()}

        @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        def look(hwnd, _):
            text, pid = ctypes.create_unicode_buffer(64), wintypes.DWORD()
            user32.GetWindowTextW(wintypes.HWND(hwnd), text, 64)
            if text.value == title and user32.IsWindowVisible(wintypes.HWND(hwnd)):
                user32.GetWindowThreadProcessId(wintypes.HWND(hwnd), ctypes.byref(pid))
                if paths.get(pid.value) == os.path.normcase(sys.executable):
                    found.append(hwnd)
            return True
        user32.EnumWindows(look, 0)
        for hwnd in found:
            if user32.IsIconic(wintypes.HWND(hwnd)):
                user32.ShowWindow(wintypes.HWND(hwnd), 9)   # SW_RESTORE
            user32.SetForegroundWindow(wintypes.HWND(hwnd))
        return len(found)
    except Exception as e:
        log.info("could not look for another Cinder window: %s: %s", type(e).__name__, e)
        return 0


def wait_window(text, button, look):
    """The waiting window: text (and the "without Cinder" button) until look() says how the waiting
    ended. That, "stock" (the button), "closed", or None when there are no windows here."""
    try:
        import tkinter as tk
        root = tk.Tk()
    except Exception:
        return None
    done = []

    def end(what):
        done.append(what)
        root.destroy()

    def poll():
        what = look()
        if what:
            end(what)
        else:
            root.after(500, poll)
    root.title(WAIT_TITLE)
    root.resizable(False, False)
    root.attributes("-topmost", True)
    root.protocol("WM_DELETE_WINDOW", lambda: end("closed"))
    tk.Label(root, text=text, justify="left", padx=16, pady=12).pack()
    if button:
        tk.Button(root, text=STOCK_BUTTON, command=lambda: end("stock")).pack(pady=(0, 12))
    root.update_idletasks()
    w, h = root.winfo_reqwidth(), root.winfo_reqheight()   # below the centre, where the other window is
    root.geometry(f"+{(root.winfo_screenwidth() - w) // 2}+{root.winfo_screenheight() // 2 + h}")
    root.after(100, poll)
    root.mainloop()
    return done[0]


def wait_for_turn(a, take):
    """Another start of Cinder has launcher.lock: it is getting Discord ready, or one of its windows
    waits for an answer. One window for all the starts that find it so says that at once, and offers
    Discord without Cinder: the first of them has it (waiting.lock), the others bring it to the front,
    leave their link with it (leave_link) and end. take(): try for launcher.lock. True once it is ours;
    False when this start is over."""
    name = pick_build(a.source, load_config())
    src = os.path.join(a.source, name) if name else None
    exe = discord_exe(a)
    if exe:     # it is open: this click is for the Discord there is
        if a.discord_args or not just_opened():
            send_links(a, [a.discord_args], exe)
        return False
    if a.stock and src:     # asked for already, and it needs nothing the other start is doing
        start_stock(src, a, "--stock, while another start is busy", exe=app_exe_path(src))
        return False
    window = os.path.join(os.path.dirname(STATE_PATH), "waiting.lock")
    with contextlib.ExitStack() as held:
        def first():
            try:
                held.enter_context(single_instance(window, timeout=0))
                return True
            except (TimeoutError, OSError):
                return False
        if not first():
            leave_link(a)
            a.discord_args = []
            show_window(WAIT_TITLE)
            if not first():     # (else that window has just closed: the link is still there for this start)
                return False
        what = wait_here(a, src, take)
    if what == "closed":
        take_links()            # what was clicked for that window goes with it
    elif what != "turn":
        send_own_link(a)
        send_links(a, take_links())
    return what == "turn"


def wait_here(a, src, take):
    """wait_for_turn for the start that has the window: "turn", "opened" or "closed"."""
    text = "Cinder is already getting Discord ready. Discord opens when that is done."

    def look():
        if opened_meanwhile(a):
            return "opened"
        try:
            return "turn" if take() else None
        except OSError as e:
            log.info("launcher.lock: %s", e)     # tried again
    windows = show_window("Cinder")
    log.info("another start is busy: %d Cinder window(s) brought to the front", windows)
    if windows:
        text += "\n\nAnother Cinder window may be waiting for your answer."
    if src:
        text += no_access_hint(a)
    while True:
        what = look() or wait_window(text, bool(src), look)
        gc.collect()   # Tcl aborts the process when a window's remains are freed on the patcher's thread
        if what is None:
            if src and message_box(f"{text}\n\nOpen Discord without Cinder now? (No: keep waiting)",
                                   MB_YESNO | MB_ICONINFORMATION) == IDYES:
                what = "stock"
            end = time.monotonic() + 900
            while not what:
                what = look()
                if not what and time.monotonic() > end:
                    raise TimeoutError("another Cinder launcher is still running")
                time.sleep(0 if what else 0.5)
        log.info("waiting for the other start ended: %s", what)
        if what != "stock":
            return what
        if stock_now(src, a):
            return "opened"


def prune(out, keep, protect):
    for path in builds_to_prune(out, keep, protect):
        log.info("removing old build %s", path)
        shutil.rmtree(path, ignore_errors=True)


def install_shortcut(source, out):
    name = buildinfo.pick_version(source)
    icon_src = next((p for p in ([os.path.join(source, name, "app.ico")] if name else []) + [os.path.join(source, "app.ico")]
                     if os.path.isfile(p)), None)
    os.makedirs(CINDER_HOME, exist_ok=True)
    icon = os.path.join(CINDER_HOME, "cinder.ico")  # stable copy: phoenix-<ver> folders come and go
    if icon_src:
        shutil.copyfile(icon_src, icon)
    target, args, workdir = shortcut_spec(out)
    appdata = os.environ.get("APPDATA") or os.path.expanduser(r"~\AppData\Roaming")
    lnk = os.path.join(appdata, "Microsoft", "Windows", "Start Menu", "Programs", f"{LNK_NAME}.lnk")
    ps = ("$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:CINDER_LNK);"
          "$s.TargetPath = $env:CINDER_TARGET; $s.Arguments = $env:CINDER_ARGS;"
          "$s.WorkingDirectory = $env:CINDER_WORKDIR; $s.Description = 'Discord Phoenix with Cinder';"
          "if ($env:CINDER_ICON) { $s.IconLocation = $env:CINDER_ICON + ',0' }; $s.Save()")
    env = dict(os.environ, CINDER_LNK=lnk, CINDER_TARGET=target, CINDER_ARGS=args,
               CINDER_WORKDIR=workdir, CINDER_ICON=icon if os.path.isfile(icon) else "")
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps],
                   env=env, check=True, creationflags=0x08000000)  # CREATE_NO_WINDOW
    log.info("shortcut %s -> %s %s", lnk, target, args)
    return lnk


# ---------------------------------------------------------------- main flow

def programs_dir():
    """The user's Start Menu Programs folder (FOLDERID_Programs; it can be redirected)."""
    try:
        import ctypes, uuid
        from ctypes import wintypes
        fid = uuid.UUID("{A77F5D77-2E2B-44C3-A6A2-ABA601054A51}")   # FOLDERID_Programs
        guid = (ctypes.c_byte * 16).from_buffer_copy(fid.bytes_le)
        out = ctypes.c_wchar_p()
        get = ctypes.windll.shell32.SHGetKnownFolderPath
        get.argtypes = [ctypes.c_void_p, wintypes.DWORD, wintypes.HANDLE, ctypes.POINTER(ctypes.c_wchar_p)]
        if get(ctypes.byref(guid), 0, None, ctypes.byref(out)) == 0 and out.value:
            path = out.value
            ctypes.windll.ole32.CoTaskMemFree(out)
            return path
    except (OSError, AttributeError, ValueError):
        pass
    return os.path.join(os.environ.get("APPDATA") or os.path.expanduser(r"~\AppData\Roaming"),
                        "Microsoft", "Windows", "Start Menu", "Programs")


RETRY_NAME = "Cinder (try again).lnk"


def retry_shortcut(on):
    """Start Menu "Cinder (try again)" (Cinder.exe --retry) while Discord falls back to stock;
    removed once Cinder runs again. Installed Cinder.exe only; best effort."""
    if not buildinfo.FROZEN:
        return
    RETRY_LNK = os.path.join(programs_dir(), RETRY_NAME.replace("Cinder", LNK_NAME, 1))
    try:
        if not on:
            if os.path.exists(RETRY_LNK):
                os.remove(RETRY_LNK)
                log.info("removed %s", RETRY_LNK)
            return
        if os.path.exists(RETRY_LNK):
            return
        ps = ("$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:CINDER_LNK);"
              "$s.TargetPath = $env:CINDER_TARGET; $s.Arguments = '--retry'; $s.WorkingDirectory = $env:CINDER_WORKDIR;"
              "$s.Description = 'Start Discord with Cinder again'; $s.IconLocation = $env:CINDER_TARGET + ',0'; $s.Save()")
        subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps],
                       env=dict(os.environ, CINDER_LNK=RETRY_LNK, CINDER_TARGET=sys.executable,
                                CINDER_WORKDIR=os.path.dirname(sys.executable)),
                       check=True, timeout=60, creationflags=0x08000000)
        log.info("created %s", RETRY_LNK)
    except (OSError, subprocess.SubprocessError) as e:
        log.warning("%s: %s", RETRY_LNK, e)


NO_ACCESS = ("If Discord without Cinder shows \"No Access\", it hasn't opened its new app to your account yet.\n"
             "Discord in your browser works with every account: https://discord.com/app")


def classic_dirs(a):
    return list(dict.fromkeys([a.source, DISCORD_SOURCE]))    # (source: maybe a Phoenix of Cinder's own)


def classic_exe(a):
    """Discord's classic app, which works with every account: the exe of the newest whole app-<ver> folder
    in Discord's install, or None. It is only started, the way discord:// links start it."""
    found = []
    for d in classic_dirs(a):
        try:
            names = os.listdir(d)
        except OSError:
            continue
        for n in names:
            m = CLASSIC_RE.fullmatch(n)
            exe = os.path.join(d, n, buildinfo.CHANNEL_EXES[CHANNEL])
            if m and os.path.isfile(exe) and os.path.isdir(os.path.join(d, n, "resources")):
                found.append((tuple(map(int, m.groups())), exe))
    return max(found)[1] if found else None


def is_classic(a, exe):
    folder = os.path.dirname(os.path.normcase(os.path.realpath(exe)))
    return bool(CLASSIC_RE.fullmatch(os.path.basename(folder))) and \
        os.path.dirname(folder) in [os.path.normcase(os.path.realpath(d)) for d in classic_dirs(a)]


def access_unknown(a):
    """Whether Discord's new app may show this account "No Access" without Cinder. Cinder can't see that
    itself; what it knows is whether it opened Discord's access gate. Only builds that all left the gate as
    Discord has it say that the account does without. No build yet, or a record that can't be read: unknown."""
    left = []
    try:
        if os.path.isdir(os.path.join(a.out, "gate")):      # --gate-only was used
            return True
        for n in os.listdir(a.out):
            path = os.path.join(a.out, n, "build.json")
            if buildinfo.parse_version(n) and os.path.lexists(path):
                with open(path, encoding="utf-8") as f:
                    info = json.load(f)
                if info.get("status") == "ok":
                    left.append(info.get("gate_open") is False)
    except (OSError, ValueError, AttributeError):
        return True
    return not (left and all(left))


def no_access_hint(a):
    """What a text or window that offers Discord without Cinder adds when that may end at "No Access" and there is no
    classic app to open instead (pick_app asks when there is one)."""
    return f"\n\n{NO_ACCESS}" if access_unknown(a) and not classic_exe(a) else ""


def pick_app(a, src, ask=True):
    """The exe that Discord without Cinder is: the new app's (src), or the classic one's when this account
    may not get into the new app. With both there the user is asked, before anything is opened. The classic
    app stays the answer until Discord opens with Cinder again; the new one, which may turn out to show
    "No Access", for this Windows session. None: neither. ask=False: when nobody can be asked, the classic
    app, because it works with every account."""
    new = app_exe_path(src)
    classic = classic_exe(a) if access_unknown(a) else None
    if not classic:
        return new
    was = load_state().get("without")
    if isinstance(was, dict):
        if was.get("app") == "classic":
            return classic
        if was.get("app") == "new" and was.get("session") == session_id():
            return new
    if not ask:
        return classic
    ans = message_box(
        "Which Discord should open without Cinder?\n\n"
        "Yes: the classic Discord app. It works with every account.\n"
        "No: Discord's new app. It shows \"No Access\" if Discord hasn't opened it to your account yet.\n"
        "Cancel: neither", MB_YESNOCANCEL | MB_ICONINFORMATION)
    if ans not in (IDYES, IDNO):
        return None
    update_state(lambda st: st.__setitem__("without", {"app": "classic" if ans == IDYES else "new", "session": session_id()}))
    return classic if ans == IDYES else new


def classic_opened(st):
    """Whether the Discord that Cinder opened without itself (launcher-state.json) is the classic app."""
    mark = st.get("stock_started")
    return isinstance(mark, dict) and mark.get("classic") is True


def discord_procs(a):
    """{pid: exe} of this Discord's app (stock, or a build of Cinder's) that is running now. The classic app
    counts while Cinder has opened it: no second app is opened then."""
    roots = [os.path.normcase(os.path.realpath(d)) + os.sep for d in (a.source, a.out)]
    names, found, classic = {n.lower() for n in buildinfo.CHANNEL_EXES.values()}, {}, classic_opened(load_state())
    try:
        for pid, p in updater.process_paths().items():
            if os.path.basename(p).lower() in names:
                folder = os.path.dirname(os.path.normcase(os.path.realpath(p)))
                if buildinfo.parse_version(os.path.basename(folder)) and any(folder.startswith(r) for r in roots) or \
                        classic and is_classic(a, p):
                    found[pid] = p
    except (OSError, AttributeError) as e:      # (AttributeError: not on Windows)
        log.debug("processes not listed: %s", e)
    return found


def discord_exe(a):
    return next(iter(discord_procs(a).values()), None)


def is_stock(a, exe):
    return is_classic(a, exe) or os.path.normcase(os.path.realpath(exe)).startswith(os.path.normcase(os.path.realpath(a.source)) + os.sep)


def marked_runs(mark, procs):
    """Whether the stock Discord that "stock_started" names is among procs (discord_procs): the same
    process, not another one that got its id later."""
    return isinstance(mark, dict) and mark.get("pid") in procs and mark.get("born") == updater.process_born(mark["pid"])


def take_links_back(a, cfg):
    """The watcher's reassert_url_handler. A stock Discord that Cinder started took discord:// too. That
    one is the only stock Discord it is taken back from: one the user started keeps it."""
    mark = load_state().get("stock_started")
    if not mark:
        reassert_url_handler(cfg)
        return
    procs = {pid: exe for pid, exe in discord_procs(a).items() if is_stock(a, exe)}
    runs = marked_runs(mark, procs)
    # It ended since the last look: once more, unless the user has started another one since
    stock = classic_dirs(a) if classic_opened({"stock_started": mark}) else [a.source]
    reassert_url_handler(cfg, stock_dirs=stock if runs or not procs else ())
    if not runs:
        update_state(lambda st: st.pop("stock_started") if st.get("stock_started") == mark else None)


def opened_meanwhile(a):
    """True when Discord runs and didn't when this start began: another start opened it, or the user."""
    if not hasattr(a, "was_open"):
        a.was_open = False
    return not a.was_open and discord_exe(a) is not None


def wish_stock():
    """Write down that the user wants Discord without Cinder now (launcher-state.json "stock_wish"),
    before anything is opened for it: should this start end first, the one that holds launcher.lock
    carries it out (who_opens)."""
    update_state(lambda st: st.__setitem__("stock_wish", time.time()))


def who_opens(a):
    """What the start that holds launcher.lock does about opening Discord, asked right before it:
    "nobody" (it was opened meanwhile), "stock" (somebody clicked "without Cinder" since this start
    began, and Discord isn't open yet) or "cinder"."""
    if opened_meanwhile(a):
        return "nobody"
    at = load_state().get("stock_wish")
    return "stock" if isinstance(at, (int, float)) and getattr(a, "began", float("inf")) <= at <= time.time() + 1 else "cinder"


def opened_without_cinder(a, src):
    """who_opens carried out, unless it says "cinder": False then, and when stock Discord can't be opened."""
    who = who_opens(a)
    if who == "nobody":
        log.info("Discord was opened meanwhile: not opening another")
        send_own_link(a)
    return who == "nobody" or who == "stock" and stock_now(src, a)


def send_own_link(a):
    if not getattr(a, "link_sent", False):
        a.link_sent = True
        send_links(a, [a.discord_args])


def just_opened():
    """True for a few seconds after a launcher opened Discord: it may not take links or a second start
    of its exe yet."""
    at = load_state().get("opened_at")
    return isinstance(at, (int, float)) and 0 <= time.time() - at < READY_SECS


@contextlib.contextmanager
def opening():
    """open.lock: held while a launcher starts Discord, until it is known whether that worked."""
    with contextlib.ExitStack() as held:
        try:
            held.enter_context(single_instance(os.path.join(os.path.dirname(STATE_PATH), "open.lock"), timeout=15))
        except (TimeoutError, OSError) as e:
            log.warning("open.lock: %s; going on without it", e)
        yield


def open_discord(a, exe):
    """Every start of Discord goes through here, one at a time over all launchers (open.lock). Opens
    exe, or none when Discord was opened meanwhile (opened_meanwhile) or only just: then False, and
    only the link goes there. Returns the process. OSError when it can't be started, or crashes at
    once without Cinder: nobody then takes it for open, because what counts is a running Discord."""
    with opening():
        there = opened_meanwhile(a) or just_opened() and discord_exe(a) is not None
        if not there:
            p = start_detached(exe, a.discord_args)
            rc = None
            if p is not None:
                with contextlib.suppress(subprocess.TimeoutExpired):
                    rc = p.wait(timeout=SETTLE_SECS)     # under the lock: the next one looks at what runs
            stock = is_stock(a, exe)
            if is_crash_exit(rc) and stock:
                raise OSError(f"Discord closed right after it was started (exit 0x{rc & 0xFFFFFFFF:08x})")
            if rc is None:      # (else it handed over to a Discord that was open already, or crashed)
                pid, procs = getattr(p, "pid", None), {i: path for i, path in discord_procs(a).items() if is_stock(a, path)}

                def opened(st):
                    """"stock_started" (take_links_back) names the stock Discord it is about: written once
                    that is open, and only taken away by a Discord with Cinder when that one is gone."""
                    st["opened_at"] = time.time()
                    st.pop("stock_wish", None)
                    if stock:
                        st["stock_started"] = {"at": stamp(), "pid": pid, "born": updater.process_born(pid),
                                               **({"classic": True} if is_classic(a, exe) else {})}
                    elif not marked_runs(st.get("stock_started"), procs):
                        st.pop("stock_started", None)
                    if not stock:
                        st.pop("without", None)
                update_state(opened)
            a.link_sent = True
            return p
    log.info("Discord was opened meanwhile: not opening another")
    send_own_link(a)
    return False


def send_links(a, links, exe=None):
    """Hand these arguments (a link each) to the Discord that is open: its own exe, started again,
    passes them on and ends. With exe also without arguments: Discord then shows itself."""
    links = [args for args in links if args or exe]
    if not links:
        return
    with opening():     # one that is being opened right now counts as just opened then
        exe = exe or discord_exe(a)
        new = exe and just_opened()
    if new:
        time.sleep(READY_SECS)
    for args in links:
        if exe:
            start_detached(exe, args)
        else:
            log.warning("no Discord is open for %s", " ".join(args))


def leave_link(a):
    """This start ends; the one with the waiting window passes its link on (launcher-state.json)."""
    if a.discord_args:
        update_state(lambda st: st.__setitem__("links", [*left_links(st), [time.time(), list(a.discord_args)]][-10:]))


def left_links(st):
    """The links in a state, without old or malformed ones."""
    v, now = st.get("links"), time.time()
    return [e for e in v if isinstance(e, list) and len(e) == 2 and isinstance(e[0], (int, float)) and 0 <= now - e[0] < 900
            and isinstance(e[1], list) and all(isinstance(x, str) for x in e[1])] if isinstance(v, list) else []


def take_links():
    """The links other starts left, each given to one caller only."""
    if not load_state().get("links"):
        return []

    def take(st):
        found = [e[1] for e in left_links(st)]
        st.pop("links", None)
        return found
    return update_state(take)


def stock_now(src, a):
    """The "Open Discord without Cinder now" button. True when Discord is open; else the user is told
    and Cinder goes on getting it ready. The click doesn't wait for the start that holds launcher.lock:
    that one may hang, or sit in a question. (Patched in place, it would have to.)"""
    exe = pick_app(a, src)      # (first: a wish that is written down may be carried out by another start)
    if exe is None:
        update_state(lambda st: st.pop("stock_wish", None))
        return False
    wish_stock()
    try:
        start_stock(src, a, "asked for while Cinder gets it ready", exe=exe)
        return True
    except OSError as e:
        update_state(lambda st: st.pop("stock_wish", None))
        log.error("Discord could not be opened without Cinder: %s", e)
        message_box(f"Discord could not be opened without Cinder.\n\n{e}\n\nCinder goes on getting it ready and opens it then.",
                    MB_OK | MB_ICONWARNING)
        return False


def open_without(a, src, exe):
    """open_discord for pick_app's answer. A classic app that can't be started is not the answer any more,
    or it would be picked again at every start: the new app then, now and until the user is asked again."""
    try:
        return open_discord(a, exe)
    except OSError as e:
        if not is_classic(a, exe):
            raise
        log.error("the classic app could not be opened, trying the new one: %s", e)
        update_state(lambda st: st.pop("without", None))
        return open_discord(a, app_exe_path(src))


def start_stock(src, a, why, tell=False, retry=False, exe=None):
    """Discord without Cinder, started by Cinder: noted, so the watcher takes discord:// back from
    stock Discord too (it registers itself as the handler when it starts). tell: say so once per
    Windows session (after Discord is on its way, and after launcher.lock is released: the message
    is queued in a.notes for main()); retry: offer "Cinder (try again)"; exe: pick_app's answer, when
    it was asked already."""
    exe = exe or pick_app(a, src)
    if exe is None:
        log.info("Discord not started: neither app was wanted")
        return None
    log.info("starting Discord %s without Cinder: %s", os.path.basename(os.path.dirname(exe)), why)
    p = open_without(a, src, exe)
    if p is False:
        return None
    if retry:
        retry_shortcut(True)
    if tell and not a.build_only:
        sid, now = session_id(), time.time()

        def due(st):   # once a Windows session, and at least once a day (fast startup keeps sessions)
            t = st.get("told") if isinstance(st.get("told"), dict) else {}
            if t.get("session") == sid and now - float(t.get("at") or 0) < TELL_EVERY:
                return False
            st["told"] = {"session": sid, "at": now}
            return True
        if update_state(due):
            again = "\n\nTo try with Cinder again: Start Menu > Cinder (try again)." if retry else ""
            notes = getattr(a, "notes", None)
            text = f"Discord started without Cinder: {why}.{again}{no_access_hint(a)}\n\nDetails: {LOG_PATH}"
            if notes is None:
                message_box(text, MB_OK | MB_ICONINFORMATION)
            else:
                notes.append(text)
    return p


def show_notes(a):
    """The messages launch() queued (start_stock's), shown once launcher.lock is released, so a
    message left open does not hold up the next start."""
    for text in getattr(a, "notes", None) or []:
        message_box(text, MB_OK | MB_ICONINFORMATION)
    a.notes = []


def start_previous(a, src, folder, dst, retry):
    """Discord with the build of the Cinder that was here before (previous_build). OSError when it can't be
    put back or started: main() then offers Discord without Cinder. retry: offer "Cinder (try again)"."""
    if folder != dst:
        put_back(folder, dst)
    log.info("starting Discord with the previous Cinder build %s", dst)
    exe = app_exe_path(dst)
    p = open_discord(a, exe)
    a.previous = True
    a.started = None if p is False else (p, run_key(dst), src, exe)
    if retry:
        retry_shortcut(True)


def tidy_state(st):
    """Forget failures and crashes of builds that are gone (Discord or Cinder moved on)."""
    for d in [d for d in st["failed"] if not os.path.isdir(d)]:
        del st["failed"][d]
    for k in [k for k in st["crashes"] if not os.path.isdir(k.split("|", 1)[0])]:
        del st["crashes"][k]


def launch(a):
    """Returns process exit code. Never starts a build that check_build rejects, except the previous one
    when the user wants it because a new one can't be made (previous_build).
    When it starts a Cinder build it sets a.started = (process, crash key, Phoenix folder, exe) for
    confirm_start."""
    gui = not a.build_only
    a.started = None
    a.previous = False
    a.notes = []
    if getattr(a, "retry", False):
        log.info("--retry: forgetting remembered build failures and crashes")
        update_state(lambda st: (st["failed"].clear(), st["crashes"].clear(), st.pop("without", None)))
    update_state(tidy_state)
    cfg = load_config()
    name = pick_build(a.source, cfg)
    if not name:
        msg = f"No Discord Phoenix install found under\n{a.source}\n\nInstall Discord Phoenix first."
        log.error(msg.replace("\n", " "))
        if gui:
            message_box(msg, MB_OK | MB_ICONERROR)
        return 1
    src, dst = os.path.join(a.source, name), os.path.join(a.out, name)
    ver = name.removeprefix("phoenix-")
    if gui and opened_without_cinder(a, src):   # while this start waited: nothing to patch before
        return 0
    if a.stock or (is_paused(cfg, name) and not a.gate_only):
        if not a.build_only:
            if a.stock:     # (it names the new app)
                start_stock(src, a, "--stock", exe=app_exe_path(src))
            else:
                start_stock(src, a, f"Cinder is paused for Discord {ver} until a Cinder release supports it", tell=True)
        return 0
    with_runtime = not a.gate_only
    if a.gate_only:   # Discord with only its access gate opened, in a folder of its own
        dst = os.path.join(a.out, "gate", name)
    phash = buildinfo.patcher_hash()
    check = lambda: check_build(dst, src, runtime=a.runtime, app_access=a.app_access, patcher_hash=phash,
                                with_runtime=with_runtime)
    reported = lambda: reported_failure(dst, src, a.runtime, phash, a.app_access, with_runtime)
    reason = "--force" if a.force else check()
    log.info("current Phoenix: %s; build %s: %s", name, dst, reason or "up to date")
    if a.app_access:
        log.warning("app-access patch requested (TEMPORARY, test accounts only)")

    if reason:
        made = False     # the patcher put a new build in dst: what is there now is not the previous one
        known = None if (a.force or getattr(a, "retry", False)) else reported()
        if known:
            # The patcher reported this exact build (Discord.exe, runtime, patcher, setting) as
            # failed: it would fail again, after minutes of scanning. Any change, --force or --retry
            # tries again.
            ok, why = False, known["why"]
            log.info("%s failed before with this Discord, runtime and patcher; not patching again", name)
        else:
            gate = {} if with_runtime else {"no_runtime": True}
            job = lambda: run_patcher(a.source, os.path.dirname(dst), name, a.runtime, a.app_access, **gate)
            if gui:
                res = with_progress("Cinder", f"Patching Discord {ver} for Cinder...\n({reason}){no_access_hint(a)}", job,
                                    stock=lambda: stock_now(src, a), opened=lambda: opened_meanwhile(a))
            else:
                res = job()
            ok, why = res or (False, "patcher did not finish")
            made = ok
            if ok:
                # Re-check with the same rules: never start something the checker would reject.
                why = check()
                ok = why is None
                why = why and f"new build is not usable: {why}"
            if not ok:
                known = reported()   # None: files in use, an exception... retried next start
        if ok:
            update_state(lambda st: st["failed"].pop(dst, None))
        else:
            log.error("build of %s failed%s: %s", name, "" if known else " (no patcher record: retried next start)", why)
            if not gui:
                # 2: the patcher's own record for these inputs (the self-update gives a release up
                # only for that); 1: anything else, worth another try
                return updater.EXIT_REPORTED if known else 1
            if opened_without_cinder(a, src):   # nothing to ask: the next start tries again, or says why
                return 1
            memo = load_state()["failed"].get(dst) or {}
            if known and memo.get("key") == known["key"] and memo.get("stock"):
                start_stock(src, a, f"Cinder could not patch Discord {ver}", tell=True, retry=True)
                return 1
            before = None if made else previous_build(dst, src, app_access=a.app_access, with_runtime=with_runtime)
            if before:
                use = known and memo.get("key") == known["key"] and memo.get("previous")
                ans = IDYES if use else ask_previous(ver, why, known, no_access_hint(a))
                if ans == IDYES:
                    start_previous(a, src, before, dst, retry=bool(known))
                elif ans == IDNO:
                    start_stock(src, a, "the build failed", retry=bool(known))
                if known and not use and ans in (IDYES, IDNO):
                    remember = {"key": known["key"], "previous" if ans == IDYES else "stock": True, "at": stamp()}
                    update_state(lambda st: st["failed"].__setitem__(dst, remember))
                return 1
            later = ("(Until Discord or Cinder updates, Discord then starts without Cinder.)" if known
                     else "(Cinder tries again at the next start.)")
            ans = message_box(
                f"Cinder could not patch Discord {ver}.\n\n{why}\n\n"
                f"The modded client was not started. Start stock (unmodded) Discord Phoenix instead?\n"
                f"{later}{no_access_hint(a)}\n\nDetails: {LOG_PATH}", MB_YESNO | MB_ICONWARNING)
            if ans == IDYES:
                if known:
                    update_state(lambda st: st["failed"].__setitem__(dst, {"key": known["key"], "stock": True, "at": stamp()}))
                start_stock(src, a, "the build failed", retry=bool(known))
            return 1
        if reason:
            log.info("built %s", dst)
            prune(os.path.dirname(dst), a.keep, protect=(name,))

    if a.build_only or opened_without_cinder(a, src):
        return 0
    key = run_key(dst)
    exe = app_exe_path(dst)
    crash = load_state()["crashes"].get(key)
    if crash and crash["count"] >= CRASH_LIMIT and not a.force:
        why = f"Discord {ver} closed {crash['count']} times right after starting with Cinder"
        if crash.get("stock"):
            start_stock(src, a, why, tell=True, retry=True)
            return 0
        if ask_crash_fallback(ver, crash["count"], no_access_hint(a)):
            update_state(lambda st: st["crashes"].get(key, {}).__setitem__("stock", True))
            start_stock(src, a, why, retry=True)
            return 0
        log.info("crashed %d times at start, trying with Cinder again (asked)", crash["count"])
        update_state(lambda st: st["crashes"].pop(key, None))
    p = open_discord(a, exe)
    a.started = None if p is False else (p, key, src, exe)
    return 0


def ask_previous(ver, why, known, hint=""):
    """A new build can't be made and the previous one is still there: IDYES (that one), IDNO (Discord
    without Cinder) or anything else (don't open Discord)."""
    later = ("Your choice is kept until Discord or Cinder updates (or Start Menu > Cinder (try again))." if known
             else "Cinder tries again at the next start.")
    return message_box(
        f"Cinder could not get Discord {ver} ready this time.\n\n"
        f"The Cinder you used before is still there, and was made for this same Discord.\n\n"
        f"Yes: open Discord with the Cinder you used before\n"
        f"No: open Discord without Cinder (no plugins or themes)\n"
        f"Cancel: don't open Discord\n\n"
        f"{later}{hint}\n\nWhat went wrong: {why}\n\nDetails: {LOG_PATH}", MB_YESNOCANCEL | MB_ICONWARNING)


def ask_crash_fallback(ver, count, hint=""):
    """True: start Discord without Cinder (and keep doing so until Discord or Cinder updates)."""
    return message_box(
        f"Discord {ver} closed {count} times right after starting with Cinder.\n\n"
        f"Start Discord without Cinder?\n\n"
        f"Yes: Discord starts without Cinder until Discord or Cinder updates (or Start Menu > Cinder (try again)).\n"
        f"No: try with Cinder once more.{hint}\n\nDetails: {LOG_PATH}", MB_YESNO | MB_ICONWARNING) == IDYES


def confirm_start(started, a, secs=CONFIRM_SECS):
    """Watch the Discord launch() started, outside the launcher lock. Still running after `secs`:
    a good start. Gone without a crash code: an ordinary exit. Both clear the crash count (a kill,
    KILLED_EXITS, leaves it as it is). Gone with a crash code: one more crash in a row for this
    build and runtime; at CRASH_LIMIT the user is asked right away: Yes starts Discord without
    Cinder, No clears the count and starts the Cinder build again (watched the same way). Returns
    the last exit code, or None for a good start."""
    proc, key, src, exe = started
    rc = None
    while proc is not None:
        try:
            rc = proc.wait(timeout=secs)
        except subprocess.TimeoutExpired:
            if update_state(lambda st: st["crashes"].pop(key, None)):
                log.info("Discord with Cinder is running after %d s: crash count cleared", secs)
            if getattr(a, "previous", False):   # says nothing about the Cinder that is installed now
                return None
            retry_shortcut(False)
            if buildinfo.FROZEN and updater.confirmed(updater.Paths(CINDER_HOME)):
                log.info("the new Cinder release started Discord: the previous one (app.prev) is removed")
            return None
        if (rc & 0xFFFFFFFF) in KILLED_EXITS:
            log.info("Discord was ended (exit 0x%08x) within %d s; crash count unchanged", rc & 0xFFFFFFFF, secs)
            return rc
        if not is_crash_exit(rc):
            update_state(lambda st: st["crashes"].pop(key, None))
            log.info("Discord exited with %d within %d s (handed over to a running Discord?)", rc, secs)
            return rc

        def bump(st):
            c = st["crashes"].setdefault(key, {"count": 0})
            c["count"] += 1
            c["last"], c["code"] = stamp(), f"0x{rc & 0xFFFFFFFF:08x}"
            return c["count"]
        n = update_state(bump)
        log.error("Discord with Cinder crashed at start (exit 0x%08x, %d of %d); see vpcore.log", rc & 0xFFFFFFFF, n, CRASH_LIMIT)
        if n < CRASH_LIMIT:
            return rc
        ver = os.path.basename(src).removeprefix("phoenix-")
        if ask_crash_fallback(ver, n, no_access_hint(a)):
            update_state(lambda st: st["crashes"].get(key, {}).__setitem__("stock", True))
            start_stock(src, a, f"Discord {ver} closed {n} times right after starting with Cinder", retry=True)
            return rc
        log.info("crashed %d times at start, trying with Cinder again (asked)", n)
        update_state(lambda st: st["crashes"].pop(key, None))
        a.link_sent = False     # (it went to the Discord that crashed)
        proc = open_discord(a, exe) or None     # (None too when another start opened it meanwhile)
    return rc


def refresh_map(a, name, now=None):
    """A build made from a signed patch map older than this Cinder lacks the functions its finders
    didn't know, so the features that need them are off. Every few hours, look for a refreshed map and
    put it into the build for Discord's next start (mapapply.refresh_build). Quick when there is
    nothing to do; never raises."""
    try:
        import mapapply
        dst, now = os.path.join(a.out, name), time.time() if now is None else now
        with open(os.path.join(dst, "build.json"), encoding="utf-8") as f:
            info = json.load(f)
        if not (info.get("patch_map") or {}).get("not_looked_for") or info.get("patcher_sha256") != buildinfo.patcher_hash():
            return   # (a build by another patcher is about to be made anew)
        last = load_state().get("map_checked")
        if isinstance(last, (int, float)) and 0 <= now - last < mapapply.REFRESH_EVERY:
            return
        update_state(lambda st: st.__setitem__("map_checked", int(now)))
        gained, why = mapapply.refresh_build(
            dst, os.path.join(a.out, "maps"),
            lock=lambda: single_instance(os.path.join(CINDER_HOME, "launcher.lock"), timeout=30))
        if why:
            log.info("%s was built from a patch map older than this Cinder, and stays as it is: %s", name, why)
        elif gained is not None:
            log.info("%s has a refreshed patch map now; from Discord's next start Cinder also has: %s", name,
                     ", ".join(gained) or "nothing new")
    except Exception as e:
        log.warning("refreshing the patch map of %s: %s: %s", name, type(e).__name__, e)


WATCH_INTERVAL = 120   # seconds between looks at the Discord folder


def self_command(*args):
    """The command line that runs this launcher again (installed Cinder.exe or cinder.py)."""
    if buildinfo.FROZEN:   # its folder says the channel
        return [sys.executable, *args]
    return [sys.executable, os.path.join(HERE, "cinder.py"), *(["--channel", CHANNEL] if CHANNEL != "stable" else []), *args]


def watch(a):
    """Background mode (started at sign-in): Discord updates itself, which installs a new
    phoenix-<ver> next to the old one and never touches Cinder's builds. Patch each new build as
    soon as it appears, so the next start of Cinder is instant and never falls back to stock.
    Each build runs in a child launcher (--build-only, below normal priority), so the patcher's
    memory is returned as soon as it is done. A build that failed is retried only when the
    Discord build, the runtime or the patcher changes. One watcher per user."""
    try:
        lock = single_instance(os.path.join(CINDER_HOME, "watch.lock"), timeout=0)
        lock.__enter__()
    except TimeoutError:
        log.info("watch: another watcher is running")
        return 0
    log.info("watch: started, every %d s", a.interval)
    failed = {}   # build name -> (patcher hash, runtime mtime) it failed with
    asked = set()  # builds install.ps1 -CheckUpdate already ran for
    if buildinfo.FROZEN:
        with contextlib.suppress(OSError):
            updater.clean_stages(updater.Paths(CINDER_HOME))
    woke = None
    while True:
        try:
            cfg = load_config()
            if woke == "restart":   # only the update: Discord is about to close, nothing else changed
                woke = None
                if buildinfo.FROZEN and update_round(a, cfg, pick_build(a.source, cfg)) == "exit":
                    log.info("watch: the update runs from its own copy; this watcher stops")
                    return 0
                woke = idle(a.interval)
                continue
            take_links_back(a, cfg)
            if buildinfo.FROZEN:   # the installed Cinder.exe: what the shortcuts start
                retake_shortcuts(load_config(RECORD_PATH), sys.executable, [a.source, DISCORD_SOURCE])
            name = pick_build(a.source, cfg)
            if name and name not in asked and cfg.get("check_update") and \
                    check_build(os.path.join(a.out, name), os.path.join(a.source, name), runtime=a.runtime,
                                app_access=config_app_access(cfg), patcher_hash=buildinfo.patcher_hash()):
                # A Discord build Cinder has not built yet: let the installer check that a Cinder
                # release supports it, and ask what to do when none does (it may pause Cinder).
                asked.add(name)
                run_check_update(cfg["check_update"])
                cfg = load_config()
                name = pick_build(a.source, cfg)
            current = name   # the update check wants it even while Cinder is paused for it
            if name and is_paused(cfg, name):
                name = None
            if name:
                src, dst = os.path.join(a.source, name), os.path.join(a.out, name)
                phash = buildinfo.patcher_hash()
                key = (phash, os.path.getmtime(a.runtime) if os.path.isfile(a.runtime) else 0)
                reason = check_build(dst, src, runtime=a.runtime, app_access=config_app_access(cfg), patcher_hash=phash)
                if reason and failed.get(name) != key:
                    log.info("watch: %s needs a build (%s)", name, reason)
                    args = ["--build-only", "--source", a.source, "--out", a.out, "--runtime", a.runtime]
                    BELOW_NORMAL = 0x00004000
                    rc = subprocess.call(self_command(*args), creationflags=BELOW_NORMAL | 0x08000000,
                                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    if rc == 0:
                        log.info("watch: built %s", name)
                        failed.pop(name, None)
                    else:
                        log.error("watch: build of %s failed (exit %d)", name, rc)
                        failed[name] = key
                elif not reason:
                    refresh_map(a, name)
            if buildinfo.FROZEN and update_round(a, cfg, current) == "exit":
                log.info("watch: the update runs from its own copy; this watcher stops")
                return 0
        except Exception:
            log.error("watch: %s", traceback.format_exc())
        woke = idle(a.interval)


def idle(seconds, step=5):
    """Sleep until the next round. Returns early: "request" when the runtime asks for something
    (update-request.json), "restart" when a staged release waits for Discord to close for a
    restart the user asked for (then every few seconds, update round only); None at the end."""
    paths = updater.Paths(CINDER_HOME)
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        time.sleep(min(step, max(end - time.monotonic(), 0.1)))
        if os.path.exists(paths.request):
            return "request"
        st = updater.load_state(paths)
        if st.get("restart") and st.get("state") == "staged" and updater.staged_latest(paths, st):
            return "restart"
    return None


def ask_paused_update(approval):
    """updater.tick's ask(): while Cinder is paused for this Discord build, stock Discord runs and
    has no Updater page, so a window asks whether to install the release that supports it. On its
    own thread, so the watcher keeps going. Yes writes an "install" request naming the release
    (version and build) and the Discord build that were shown: tick counts it only for those.
    (The release manifest is not signed yet, so nothing installs without this yes.)"""
    version, build, discord_build = approval["version"], approval["build"], approval["discord"]

    def run():
        shown = version if build == version else f"{version} (build {build})"   # same version, another build: told apart
        text = (f"Cinder {shown} supports Discord {discord_build}, which runs without Cinder for now.\n\n"
                f"Install Cinder {shown} now?\n\n"
                "No: Cinder stays paused for this Discord build (run the Cinder installer to update later).")
        if message_box(text, MB_YESNO | MB_ICONINFORMATION | MB_DEFBUTTON2) == IDYES:   # No is the default
            updater.write_json(updater.Paths(CINDER_HOME).request,
                               {"action": "install", "at": updater.now_iso(), "version": version,
                                "build": build, "discord": discord_build})
            log.info("update: the user asked to install Cinder %s", version)
        else:
            log.info("update: the user declined Cinder %s for now", version)
    threading.Thread(target=run, name="update-question", daemon=True).start()


def update_round(a, cfg, name):
    """The watcher's update round (installed Cinder.exe only): check, stage, start the applier."""
    paths = updater.Paths(CINDER_HOME)
    record = load_config(paths.record)
    discord = name.removeprefix("phoenix-") if name else None
    return updater.tick(paths, cfg, record, discord, start=start_detached, my_pid=os.getpid(),
                        ask=ask_paused_update)


URL_KEY = r"Software\Classes\discord"


def _url_read(sub):
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, URL_KEY + "\\" + sub) as k:
            return winreg.QueryValueEx(k, "")[0]
    except OSError:
        return None


def _url_write(sub, value):
    import winreg
    with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, URL_KEY + "\\" + sub, 0, winreg.KEY_SET_VALUE) as k:
        winreg.SetValueEx(k, "", 0, winreg.REG_SZ, value)


def reassert_url_handler(cfg, read=_url_read, write=_url_write, home=None, stock_dirs=()):
    """Replace mode (launcher.json url_handler): Discord registers discord:// (command and icon) to
    its own exe whenever it starts, and Cinder's build is a Discord.exe under Cinder\\builds, so the
    handler drifts to that copy (which goes away with the next Discord update or an uninstall). Put
    Cinder's back, but only over a value that points into Cinder's folder: one written by Discord's
    own install stays, unless stock_dirs names it (stock Discord that Cinder itself started, while
    a build is paused or falls back: Cinder.exe starts stock for links then too). Returns the
    subkeys it rewrote."""
    # folder paths ending in a separator: "...\\Discord\\" must not match "...\\DiscordPTB\\"
    ours = [os.path.normcase(os.path.abspath(d)).lower().rstrip("\\/") + "\\" for d in [home or CINDER_HOME, *stock_dirs] if d]
    done = []
    for sub, want in (("shell\\open\\command", cfg.get("url_handler")), ("DefaultIcon", cfg.get("url_icon"))):
        if not isinstance(want, str) or not want:
            continue
        try:
            now = read(sub)
            if now and now != want and any(d in now.lower() for d in ours):
                write(sub, want)
                done.append(sub)
        except OSError as e:
            log.warning("discord:// %s: %s", sub, e)
    if done:
        log.info("discord:// pointed at a Cinder build again: set back to %s", cfg.get("url_handler"))
    return done


def takeover_shortcuts(record):
    """[(Discord.lnk path, backup path)] a Replace install took over (install.json "takeover")."""
    if record.get("mode") != "Replace":
        return []
    out = []
    for t in record.get("takeover") or []:
        if isinstance(t, dict) and t.get("kind") == "shortcut" and isinstance(t.get("path"), str) and isinstance(t.get("backup"), str):
            out.append((t["path"], t["backup"]))
    return out


def _file_sha(path):
    try:
        return buildinfo.sha256_file(path)
    except OSError:
        return None


_PS = ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"]


def _read_lnk(path):
    """{"target", "args", "icon"} of a .lnk, or None (PowerShell failed, or no target: a missing,
    broken or half-written file). PowerShell writes UTF-8 here, so a target under C:\\Users\\Jöran
    comes back as it is (its default is the OEM code page)."""
    ps = ("[Console]::OutputEncoding = [Text.Encoding]::UTF8;"
          "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:CINDER_LNK);"
          "@{target = $s.TargetPath; args = $s.Arguments; icon = $s.IconLocation} | ConvertTo-Json -Compress")
    try:
        r = subprocess.run(_PS + [ps], env=dict(os.environ, CINDER_LNK=path), stdout=subprocess.PIPE,
                           stderr=subprocess.DEVNULL, encoding="utf-8", errors="strict", timeout=60, creationflags=0x08000000)
        if r.returncode != 0:
            return None
        info = json.loads(r.stdout or "null")
        if not isinstance(info, dict) or not isinstance(info.get("target"), str) or not info["target"]:
            return None
        return info
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def _write_lnk(path, target, workdir, icon):
    ps = ("$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:CINDER_LNK);"
          "$s.TargetPath = $env:CINDER_TARGET; $s.Arguments = ''; $s.WorkingDirectory = $env:CINDER_WORKDIR;"
          "$s.Description = 'Discord with Cinder'; $s.IconLocation = $env:CINDER_ICON; $s.Save()")
    subprocess.run(_PS + [ps], env=dict(os.environ, CINDER_LNK=path, CINDER_TARGET=target, CINDER_WORKDIR=workdir,
                                        CINDER_ICON=icon), check=True, timeout=60, creationflags=0x08000000)


_LNK_RETRY = {}   # path -> (file SHA-256, failed tries, next try): a shortcut that cannot be read or written


def _lnk_wait(path, digest, now):
    """True while a shortcut that failed (this same file) waits for its next try."""
    r = _LNK_RETRY.get(path)
    return bool(r) and r[0] == digest and now < r[2]


def _lnk_failed(path, digest, now):
    """Back off: 2 minutes, doubling up to 6 hours, for this file (a changed file is tried at once)."""
    r = _LNK_RETRY.get(path)
    n = r[1] + 1 if r and r[0] == digest else 1
    _LNK_RETRY[path] = (digest, n, now + min(120 * 2 ** (n - 1), 6 * 3600))


def retake_shortcuts(record, exe, stock_dirs, read=_read_lnk, write=_write_lnk, sha=_file_sha, state_path=None,
                     now=None):
    """Replace mode: Discord's updater writes its Discord.lnk files again (Start Menu, desktop,
    taskbar), back to stock Discord, so opening Discord quietly stops opening Cinder. Each one the
    install took over is looked at when its file changed since Cinder last saw it; one that starts
    stock Discord again (a target in stock_dirs) is taken over again, keeping its icon, and Discord's
    new file becomes the backup the uninstall puts back. One pointing anywhere else (the user's) is
    left alone. Returns the paths taken back. A .lnk's target and the stock folders are Windows
    paths, compared as such (ntpath) whatever runs this."""
    entries = takeover_shortcuts(record)
    if not entries:
        return []
    dirs = [ntpath.normcase(ntpath.abspath(d)).rstrip("\\/") + "\\" for d in stock_dirs if d]
    seen = load_state(state_path).get("shortcuts")
    if not isinstance(seen, dict):
        seen = {}
    done = []
    before = dict(seen)
    t = time.time() if now is None else now
    for path, backup in entries:
        digest = sha(path)
        if digest is None or seen.get(path) == digest or _lnk_wait(path, digest, t):
            continue
        info = read(path)
        if info is None or not info.get("target"):
            # could not read it now (locked, half-written, PowerShell failed): not seen; look again
            # later (backing off while it stays the same file)
            _lnk_failed(path, digest, t)
            continue
        _LNK_RETRY.pop(path, None)
        target = ntpath.normcase(ntpath.abspath(info["target"]))
        if target and any(target.startswith(d) for d in dirs):
            try:
                os.makedirs(os.path.dirname(backup), exist_ok=True)
                shutil.copyfile(path, backup)
                icon = info.get("icon") or ""
                if not icon or icon.startswith(","):
                    icon = f"{info['target']},0"
                write(path, exe, os.path.dirname(exe), icon)
                log.info("watch: %s started stock Discord again (Discord's updater?): it opens Cinder again", path)
                done.append(path)
            except (OSError, subprocess.SubprocessError) as e:
                # a read-only .lnk: not every round, with a PowerShell start and a warning each time
                _lnk_failed(path, digest, t)
                log.warning("watch: could not take %s back: %s", path, e)
                continue
            # Not recorded: the next round reads the file Cinder wrote and records that.
            seen.pop(path, None)
            continue
        seen[path] = digest
    if seen != before:
        update_state(lambda st: st.__setitem__("shortcuts", seen), state_path)   # under the state lock
    return done


def installing_now(a):
    """While a new Cinder release goes in (update.lock held, update.json "applying"), app\\ is being
    swapped and patched: this launcher must not wait inside it. Starts Discord without Cinder, says
    why, and returns True."""
    paths = updater.Paths(CINDER_HOME)
    if updater.load_state(paths).get("state") not in updater.UNFINISHED or not updater.lock_held(paths.lock):
        return False   # update.lock is held only by an applier (install or rollback)
    name = buildinfo.pick_version(a.source)
    log.info("a Cinder update is being installed: starting Discord %s without Cinder this time", name)
    if name:
        src = os.path.join(a.source, name)
        open_without(a, src, pick_app(a, src, ask=False))
    # This process runs from app\, which the applier swaps: no question, and the note closes by itself.
    message_box("Cinder is installing an update, so Discord started without Cinder this time.\n\n"
                "Start Discord again in a minute to have Cinder back.", MB_OK | MB_ICONINFORMATION, timeout=5)
    return True


def apply_update(a):
    """Cinder.exe --apply-update VERSION, run from updates\\<version>\\app by the watcher."""
    paths = updater.Paths(CINDER_HOME)
    run = lambda cmd: subprocess.call(cmd, creationflags=0x00004000 | 0x08000000, stdin=subprocess.DEVNULL,
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                      timeout=updater.BUILD_TIMEOUT)   # killed and counted as a failure
    return updater.apply_update(paths, a.apply_update, run=run, start=start_detached,
                                wait=lambda: updater.wait_pid(a.wait_pid), restart=a.restart,
                                discord_build=a.discord_build, roll_back_only=a.roll_back)


def config_app_access(cfg):
    """launcher.json's app_access as update.build takes it: "auto" (where ported) or False."""
    return "auto" if cfg.get("app_access") is True else False


def run_check_update(script):
    """install.ps1 -CheckUpdate -Gui: asks with a window when no Cinder release supports the new build."""
    if not os.path.isfile(script):
        log.info("watch: %s is gone; not checking Discord updates", script)
        return
    cmd = ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-CheckUpdate", "-Gui",
           *(["-Channel", CHANNEL] if CHANNEL != "stable" else [])]
    log.info("watch: %s", " ".join(cmd))
    try:
        rc = subprocess.call(cmd, creationflags=0x08000000, stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3600)
        log.info("watch: update check exited %d", rc)
    except (OSError, subprocess.SubprocessError) as e:
        log.error("watch: update check failed: %s", e)


def _diagnostic_options(options):
    return any(x.partition("=")[0] in ("--doctor", "--share") for x in options)


def parse_args(argv):
    argv = list(argv)
    extra = []
    if "--" in argv:
        i = argv.index("--")
        argv, extra = argv[:i], argv[i + 1:]
    # A regular argparse error (or --help) could print arguments or local paths.
    diagnostic = _diagnostic_options(argv)
    ap = argparse.ArgumentParser(prog="cinder", description="Start Discord Phoenix with Cinder.",
                                 allow_abbrev=False, add_help=not diagnostic, exit_on_error=not diagnostic)
    ap.add_argument("--doctor", action="store_true", help="show local diagnostics without starting Discord")
    ap.add_argument("--share", action="store_true", help="with --doctor, show a report for support")
    if diagnostic:
        cfg, readable = _doctor_config()
    else:
        cfg = load_config()
    source = cfg.get("source") if isinstance(cfg.get("source"), str) and cfg.get("source") else DISCORD_SOURCE
    ap.add_argument("--channel", default=CHANNEL, choices=tuple(buildinfo.CHANNEL_DIRS),
                    help="Discord's channel (stable, ptb, canary): PTB and canary get their own files "
                         "under %%LOCALAPPDATA%%\\Cinder\\<channel>")
    ap.add_argument("--source", default=source, help="official Discord folder (read only)")
    ap.add_argument("--out", default=DEFAULT_OUT, help=f"where patched builds live (default {DEFAULT_OUT})")
    ap.add_argument("--runtime", default=buildinfo.DEFAULT_RUNTIME, help="vpcore.dll to bundle")
    ap.add_argument("--keep", type=int, default=KEEP, help="builds to keep (default 2)")
    ap.add_argument("--force", action="store_true", help="rebuild even if the build looks current")
    ap.add_argument("--build-only", action="store_true", help="build if needed, do not start Discord, no dialogs")
    ap.add_argument("--install-shortcut", action="store_true", help='create Start Menu shortcut "Cinder" and exit')
    ap.add_argument("--watch", action="store_true",
                    help="stay running and patch each new Discord build as soon as Discord installs it")
    ap.add_argument("--interval", type=int, default=WATCH_INTERVAL, help=argparse.SUPPRESS)
    ap.add_argument("--app-access", action="store_true",
                    help="TEMPORARY, test accounts only: also bypass the phoenix-app-access gate")
    ap.add_argument("--gate-only", action="store_true",
                    help="Discord with only its access gate opened (no Cinder runtime, no plugins)")
    ap.add_argument("--stock", action="store_true", help="start stock Discord Phoenix")
    ap.add_argument("--retry", action="store_true",
                    help="forget remembered build failures and crashes, then start with Cinder")
    # the watcher starts a staged release's own Cinder.exe with these (launcher/updater.py)
    ap.add_argument("--apply-update", metavar="VERSION", help=argparse.SUPPRESS)
    ap.add_argument("--wait-pid", type=int, default=0, help=argparse.SUPPRESS)
    ap.add_argument("--restart", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--discord-build", default=None, help=argparse.SUPPRESS)
    ap.add_argument("--roll-back", action="store_true", help=argparse.SUPPRESS)
    if diagnostic:
        a, unknown = ap.parse_known_args(argv)
        if unknown or not a.doctor:
            raise argparse.ArgumentError(None, "invalid diagnostic arguments")
        a.config, a.config_readable = cfg, readable
    else:
        a = ap.parse_args(argv)
    a.discord_args = extra
    # --app-access: the patch must apply. launcher.json's app_access: where it is ported ("auto").
    a.app_access = True if (a.app_access or a.gate_only) else config_app_access(cfg)
    return a


def expand_brotli(src, dst, chunk=1 << 20):
    """Decompress the brotli file src into dst, streaming (Discord's packages are large). A
    truncated or corrupt input raises, and leaves no dst behind."""
    import brotli   # pip brotli; bundled into Cinder.exe by installer/build.py
    d = brotli.Decompressor()
    try:
        with open(src, "rb") as fi, open(dst, "wb") as fo:
            while True:
                data = fi.read(chunk)
                if not data:
                    break
                fo.write(d.process(data))
            if not d.is_finished():
                raise ValueError("the brotli stream ends early (truncated download?)")
    except BaseException:
        with contextlib.suppress(OSError):
            os.remove(dst)
        raise


def expand_brotli_cli(args):
    """Cinder.exe --expand-brotli IN OUT: no logging, lock or dialogs (Cinder.exe is a windowed app,
    so the exit code is the answer; the message goes to stderr when there is one)."""
    def err(text):
        if sys.stderr is not None:
            with contextlib.suppress(Exception):
                sys.stderr.write(f"cinder --expand-brotli: {text}\n")
                sys.stderr.flush()
    if len(args) != 2:
        err("usage: --expand-brotli IN OUT")
        return 2
    try:
        expand_brotli(args[0], args[1])
    except BaseException as e:   # never an unhandled exception: a windowed exe would show a dialog
        err(f"{type(e).__name__}: {e}")
        return 1
    return 0


def _doctor_config():
    """Distinguish an optional, absent config from a broken one without reporting its contents."""
    import support_report

    if not os.path.lexists(CONFIG_PATH):
        return {}, None
    cfg = support_report.read_record(CINDER_HOME, "launcher.json", default=False)
    return cfg or {}, cfg is not False


def _doctor_report(a):
    import support_report

    version = name = ready = active = None
    paths = updater.Paths(CINDER_HOME)
    with contextlib.suppress(OSError, ValueError):
        version_path = os.path.join(paths.app, "version.txt")
        if not os.path.lexists(version_path) or (os.path.isfile(version_path) and os.path.getsize(version_path) <= 1024):
            version = updater.installed_build(paths)
    with contextlib.suppress(OSError, ValueError, RecursionError):
        name = pick_build(a.source, a.config)
    runtime = os.path.isfile(a.runtime)
    if name and a.config_readable is not False:
        if isinstance(a.config.get("paused", ""), str):
            active = not is_paused(a.config, name)
        with contextlib.suppress(OSError, ValueError, TypeError, AttributeError, RecursionError):
            ready = check_build(os.path.join(a.out, name), os.path.join(a.source, name),
                                runtime=a.runtime, app_access=a.app_access,
                                patcher_hash=buildinfo.patcher_hash()) is None
    checks = {"Discord found": bool(name), "Runtime found": runtime, "Build ready": ready,
              "Launcher active": active, "Launcher config readable": a.config_readable}
    # Channels have separate update records but share runtime health.
    report = support_report.render(CINDER_HOME, "Windows", checks=checks, version=version,
                                   build=name.removeprefix("phoenix-") if name else None,
                                   runtime_root=os.path.join(LOCAL, "Cinder"))
    if not a.share:
        report += (f"\nCinder folder: {CINDER_HOME}\nDiscord folder: {a.source}\nBuilds: {a.out}"
                   f"\nRuntime: {a.runtime}\nRun Cinder with --doctor --share to preview a report without paths or plugin names. Nothing is sent.")
    return report


def doctor_cli(argv):
    """Read-only. Never echo command lines, invalid input or exceptions in support output."""
    try:
        a = parse_args(argv)
        text, rc = _doctor_report(a), 0
    except argparse.ArgumentError:
        text, rc = "Usage: Cinder.exe --doctor [--share]", 2
    except Exception:
        text, rc = "Cinder could not prepare the diagnostic report.", 1
    if sys.stdout is not None:
        try:
            print(text)
        except (OSError, ValueError):
            return 1
    elif "--doctor" in argv:   # PyInstaller --windowed and pythonw have no standard streams
        message_box(text + "\n\nPress Ctrl+C to copy this dialog.", MB_OK | MB_ICONINFORMATION)
    return rc


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    options = argv[:argv.index("--")] if "--" in argv else argv
    diagnostic = _diagnostic_options(options)
    if not diagnostic and argv and argv[0] == "--expand-brotli":
        return expand_brotli_cli(argv[1:])
    ch = channel_from(argv, sys.executable if buildinfo.FROZEN else None)
    use_channel(ch if ch in buildinfo.CHANNEL_DIRS else "stable")   # a wrong --channel: argparse says so
    if diagnostic:
        return doctor_cli(options)
    a = parse_args(argv)
    setup_logging()
    log.info("cinder launcher: %s", " ".join(argv))
    try:
        if a.install_shortcut:
            lnk = install_shortcut(a.source, a.out)
            print(f"created {lnk}")
            return 0
        if a.watch:
            return watch(a)
        if a.apply_update:
            return apply_update(a)
        a.was_open, a.began = discord_exe(a) is not None, time.time()
        if not a.build_only and installing_now(a):
            return 0
        with contextlib.ExitStack() as held:
            def take(timeout=0):
                try:
                    held.enter_context(single_instance(os.path.join(CINDER_HOME, "launcher.lock"), timeout=timeout))
                    return True
                except TimeoutError:
                    return False
            if a.build_only:   # the watcher's: nobody waits for a window
                held.enter_context(single_instance(os.path.join(CINDER_HOME, "launcher.lock")))
            elif not take() and not wait_for_turn(a, take):
                return 0
            rc = launch(a)
        if not a.build_only:
            send_links(a, take_links())     # of the starts that ended while this one waited for its turn
        show_notes(a)
        if a.started and not a.build_only:
            confirm_start(a.started, a)   # outside the lock: a second start is not held up
            if not a.previous:   # (that build keeps what it was made with)
                refresh_map(a, os.path.basename(a.started[2]))
        return rc
    except Exception as e:
        log.error("launcher crashed:\n%s", traceback.format_exc())
        if a.build_only or a.watch or (a.apply_update and not a.restart):   # nobody asked for Discord
            return 1
        if getattr(a, "started", None):   # Discord is already on its way
            message_box(f"Cinder launcher error:\n\n{type(e).__name__}: {e}\n\nDetails: {LOG_PATH}", MB_OK | MB_ICONERROR)
        else:
            # Never no Discord: offer it without Cinder.
            hint = ""
            with contextlib.suppress(Exception):
                hint = no_access_hint(a)
            if message_box(f"Cinder launcher error:\n\n{type(e).__name__}: {e}\n\n"
                           f"Start Discord without Cinder?{hint}\n\nDetails: {LOG_PATH}", MB_YESNO | MB_ICONERROR) == IDYES:
                with contextlib.suppress(Exception):
                    name = buildinfo.pick_version(a.source)
                    src = name and os.path.join(a.source, name)
                    exe = name and app_exe_path(src)
                    if name:
                        with contextlib.suppress(Exception):     # (what went wrong may be in here too)
                            exe = pick_app(a, src)
                    if exe:
                        open_without(a, src, exe)
        return 1


if __name__ == "__main__":
    sys.exit(main())
