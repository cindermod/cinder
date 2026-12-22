"""Cinder launcher: start Discord Phoenix with Cinder, re-patching after Discord updates.

1. Find the current official Phoenix install (%LOCALAPPDATA%\\Discord\\phoenix-<ver>,
   read only, never modified).
2. If %LOCALAPPDATA%\\Cinder\\builds\\phoenix-<ver> is missing, failed or stale
   (official Discord.exe, vpcore.dll, patcher or app-access setting changed),
   rebuild it with patcher/update.py. Only the newest builds are kept.
3. Start the patched Discord.exe detached, watch it for CONFIRM_SECS (below), then exit.

If patching fails the patched client is NOT started: a message box offers to
start stock Phoenix instead. Details go to %LOCALAPPDATA%\\Cinder\\launcher.log.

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
  --unpatch     in-place installs: turn in_place off, put Discord's own files back (fetched from Discord
                where Cinder's record can't) and exit: 0 done, 3 Discord is running (nothing changed),
                1 some files aren't Discord's own yet.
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
  in_place      true: patch the installed Discord itself instead of a copy (docs/in-place.md). Only for a
                Discord in this user's own %LOCALAPPDATA%; --unpatch turns it off
  check_update  install.ps1 to run (-CheckUpdate -Gui) when the watcher sees a new Discord build
  url_handler   Replace mode: the discord:// command install.ps1 set (Cinder.exe); url_icon its icon.
                Discord registers discord:// to its own exe each time it starts, which for Cinder is
                the patched copy under builds\\; the watcher puts Cinder's handler back.
"""
import argparse, contextlib, io, json, logging, logging.handlers, ntpath, os, re, shutil, subprocess, sys, threading, time, traceback

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
if not getattr(sys, "frozen", False):
    sys.path.insert(0, os.path.join(REPO, "patcher"))
import buildinfo  # noqa: E402  (light: no numpy/pefile)
import discord_updates  # noqa: E402  (Discord's own updates in place, docs/in-place.md)
import inplace_mode  # noqa: E402  (Replace mode in place, docs/in-place.md)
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


def config_damaged(path=None):
    """launcher.json is there, but load_config() can't make anything of it."""
    try:
        with open(path or CONFIG_PATH, encoding="utf-8") as f:
            return not isinstance(json.load(f), dict)
    except FileNotFoundError:
        return False
    except (OSError, ValueError):
        return True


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
    "stock_started": time, "told": session, "open_after": take_open_wish()}. Anything malformed is
    dropped: a broken file must
    never keep Discord from starting."""
    try:
        with open(path or STATE_PATH, encoding="utf-8") as f:
            st = json.load(f)
    except (OSError, ValueError):
        st = {}
    if not isinstance(st, dict):
        st = {}
    for k in ("failed", "crashes", "in_place"):
        v = st.get(k)
        st[k] = {n: e for n, e in v.items() if isinstance(e, dict)} if isinstance(v, dict) else {}
    for e in st["crashes"].values():
        try:
            e["count"] = max(int(e.get("count", 0)), 0)
        except (TypeError, ValueError):
            e["count"] = 0
    if not isinstance(st.get("discord_update"), dict):
        st["discord_update"] = {}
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
            f.flush()
            os.fsync(f.fileno())       # else a power cut can leave zeros under the name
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
    """Serialise launchers (a double-click while patching waits, then just starts)."""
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
            if time.monotonic() > deadline:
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


def launcher_lock(timeout=900):
    """Held by the one start of Cinder that works on Discord. In place, that is Discord's own folder:
    only the holder changes it or starts Discord from it (touches_discord)."""
    return single_instance(os.path.join(CINDER_HOME, "launcher.lock"), timeout)


MB_OK, MB_YESNO, MB_ICONERROR, MB_ICONWARNING, MB_ICONINFORMATION, MB_SETFOREGROUND, IDYES = 0x0, 0x4, 0x10, 0x30, 0x40, 0x10000, 6
MB_RETRYCANCEL, IDRETRY = 0x5, 4
MB_YESNOCANCEL, IDNO = 0x3, 7
MB_DEFBUTTON2 = 0x100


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


def with_progress(title, text, fn):
    """Run fn() in a worker thread while a small window says what is happening."""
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
    root.title(title)
    root.resizable(False, False)
    root.attributes("-topmost", True)
    root.protocol("WM_DELETE_WINDOW", lambda: None)
    tk.Label(root, text=text, justify="left", padx=16, pady=12).pack()
    bar = ttk.Progressbar(root, mode="determinate", maximum=100, length=360)
    bar.pack(padx=16)
    step = tk.Label(root, text="Starting...", justify="left", anchor="w", width=52, padx=16, pady=8)
    step.pack(pady=(0, 8))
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
        if t.is_alive():
            root.after(200, poll)
        else:
            root.destroy()

    t.start()
    root.after(200, poll)
    root.mainloop()
    t.join()
    return result.get("v")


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


def in_place_on(source, cfg=None):
    """launcher.json in_place, for a Discord in this Windows user's own %LOCALAPPDATA%. A folder
    anywhere else may be shared with other users: patching it would change Discord for them too.
    Not together with app_access: the signed maps don't open Discord's access gate, and somebody who
    needs that would only see "No Access". A Discord that is patched in place already stays looked after."""
    cfg = load_config() if cfg is None else cfg
    on = cfg.get("in_place") is True
    gate = on and config_app_access(cfg)
    if gate or not on and not cfg and config_damaged():
        # Unreadable is not "off": a Discord that Cinder has patched in place stays looked after.
        inside = os.path.normcase(os.path.abspath(source)) + os.sep
        on = any(m.get("patched") is True and os.path.normcase(os.path.abspath(d)).startswith(inside)
                 for d, m in load_state()["in_place"].items())
        if gate and not on and "gate" not in _NOT_HERE:
            _NOT_HERE.add("gate")
            log.warning("in place: not possible together with the access-gate patch (app_access); using a copy of Discord instead")
    if not on:
        return False
    home = os.path.normcase(os.path.realpath(LOCAL)) + os.sep
    if os.path.normcase(os.path.realpath(source)).startswith(home):
        return True
    if source not in _NOT_HERE:
        _NOT_HERE.add(source)
        log.warning("in place: %s is not in %s; using a copy of Discord instead", source, LOCAL)
    return False


_NOT_HERE = set()   # logged once, not at every round of the watcher


def in_place_build(src, a):
    """inplace_mode.Build for the installed build src, with what the launcher remembers about it."""
    memo = dict(load_state()["in_place"].get(src) or {})
    maps = [os.path.join(os.path.dirname(sys.executable) if buildinfo.FROZEN else REPO, "maps"), os.path.join(a.out, "maps")]

    def save(change=None):
        """The whole memo (under launcher_lock), or change(the memo as it is by now)."""
        update_state(lambda st: change(st["in_place"].setdefault(src, {})) if change else st["in_place"].__setitem__(src, dict(memo)))
    return inplace_mode.Build(src, CHANNEL, a.runtime, maps, memo, save,
                              copies=os.path.join(CINDER_HOME, "unpatch"), can_start=start_refused)


def start_refused(exe):
    """None when Windows lets exe start, else why not (for the user). An antivirus and Smart App Control
    decide when a process is made, so one is made that never runs: it is suspended, and ended at once."""
    try:
        p = subprocess.Popen([exe], cwd=os.path.dirname(exe), creationflags=0x4 | 0x08000000,      # CREATE_SUSPENDED | CREATE_NO_WINDOW
                             close_fds=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError as e:
        return f"Windows doesn't let the changed Discord.exe start ({e.strerror or e})"
    p.kill()
    with contextlib.suppress(subprocess.TimeoutExpired):
        p.wait(timeout=30)
    return None


def discord_open(source):
    return inplace_mode.discord_open(source, updater.process_paths())


def settle(work, secs=10):
    """work() -> (answer, why) again while files are in use although Discord itself is closed: its
    helper programs end a moment after it."""
    end = time.monotonic() + secs
    while True:
        res = work()
        if res[0] != inplace_mode.BUSY or time.monotonic() >= end:
            return res
        time.sleep(1)


def in_place_crash_key(src, runtime_sha):
    return "|".join((os.path.normcase(os.path.abspath(src)), "in place", runtime_sha[:16]))


def gave_up_on_cinder(key):
    """The user chose Discord without Cinder after it crashed at start (start_watched)."""
    crash = load_state()["crashes"].get(key) or {}
    return bool(crash.get("stock")) and crash.get("count", 0) >= CRASH_LIMIT


def launch_in_place(a, src):
    """launch() for an install that patches Discord in place (launcher.json in_place). Whatever
    prepare() says, Discord starts: patched, or without Cinder and with one message saying why."""
    ver = os.path.basename(src).removeprefix("phoenix-")
    exe = app_exe_path(src)
    if discord_open(a.source):
        log.info("in place: Discord is running; not touching %s", ver)
        if not a.build_only:
            start_detached(exe, a.discord_args)      # it hands its link to the running one and exits
        return updater.EXIT_BUSY if a.build_only else 0
    build = in_place_build(src, a)
    if not os.path.isfile(a.runtime):
        log.error("in place: %s is missing", a.runtime)
        if a.build_only:
            return 1
        start_stock(src, a, f"a file of Cinder itself is missing ({os.path.basename(a.runtime)}); its installer brings it back", tell=True)
        return 0
    runtime_sha = buildinfo.sha256_file(a.runtime)
    key = in_place_crash_key(src, runtime_sha)
    # Before anything is patched: after crashes the user may have chosen, or choose now, to go without
    if a.build_only and gave_up_on_cinder(key) and not a.force:
        return in_place_exit(settle(build.make_stock)[0])
    if not a.build_only and after_crashes(a, src, ver, key):
        return 0
    prepare = lambda: settle(build.prepare)
    title = f"Getting Discord {ver} ready for Cinder..."
    if a.build_only or build.current(runtime_sha):
        res = prepare()
    else:
        res = with_progress("Cinder", title, prepare)
    failed = (inplace_mode.FAILED, "it did not finish; see the log")
    answer, why = res or failed
    log.info("in place: Discord %s: %s%s", ver, answer, f" ({why})" if why else "")
    still_current(a, src)
    if a.build_only:
        return in_place_exit(answer)
    if answer == inplace_mode.BLOCKED and message_box(
            f"Cinder needs a file name in Discord's folder that something else already uses:\n\n{', '.join(build.names)}\n\n"
            f"Rename that file and go on? It is not deleted.\n"
            f"No: Discord starts without Cinder.\n\nFolder: {src}", MB_YESNO | MB_ICONWARNING) == IDYES:
        if build.set_aside():
            answer, why = with_progress("Cinder", title, prepare) or failed
    if answer == inplace_mode.BROKEN:
        done, why = ask_and_fetch(build, exe, why)
        if done:
            answer, why = with_progress("Cinder", title, prepare) or failed
    if not os.path.isfile(exe):
        say_exe_gone(exe)
        return 1
    if answer != inplace_mode.READY:
        start_stock(src, a, why, tell=True, retry=answer == inplace_mode.HELD)
        return 0
    return run_watched(a, src, exe, key)


def ask_and_fetch(build, exe, why):
    """Files are neither Discord's own nor undoable, or gone: offer to download Discord's package.
    (whether the build is stock now, why not)."""
    if os.path.isfile(exe):
        text = (f"Some of Discord's files aren't Discord's own any more, and Cinder can't undo that:\n\n{why}\n\n"
                f"Download them again from Discord? Without that, Discord starts as it is, and may not work.\n"
                f"Reinstalling Discord from discord.com puts them right too.")
    else:
        text = (f"Discord's program file ({os.path.basename(exe)}) is missing, so Discord can't start.\n\n"
                f"Download it again from Discord? That is a few hundred MB.\n"
                f"Reinstalling Discord from discord.com works too.")
    if message_box(f"{text}\n\nDetails: {LOG_PATH}", MB_YESNO | MB_ICONWARNING) != IDYES:
        return False, why
    return with_progress("Cinder", "Getting Discord's files from Discord...", build.fetch) or (False, "it did not finish")


def say_exe_gone(exe):
    message_box(f"Discord can't start: {os.path.basename(exe)} is missing from\n{os.path.dirname(exe)}\n\n"
                f"Reinstall Discord from discord.com, or start Cinder again to download it.\n\nDetails: {LOG_PATH}",
                MB_OK | MB_ICONERROR)


def put_back_for_start(src, a):
    """Before Discord starts without Cinder, in place: its own files, as far as that goes.
    (Build.without_cinder's answer, why); None when there is no Discord.exe to start."""
    build, exe = in_place_build(src, a), app_exe_path(src)
    if build.known_stock():
        return inplace_mode.STOCK, ""

    def work():
        settle(build.make_stock)
        return build.without_cinder()
    # (it takes up to a minute: not without a word)
    res = with_progress("Cinder", "Putting Discord's own files back...", work) or (inplace_mode.AS_IT_IS, "it did not finish")
    still_current(a, src)
    if not os.path.isfile(exe):
        ask_and_fetch(build, exe, res[1])
        if not os.path.isfile(exe):
            say_exe_gone(exe)
            return None
        res = build.without_cinder()
    return res


def in_place_exit(answer):
    """--build-only's exit code. 1: worth another try. No map, held back, blocked or broken is not
    this Cinder release's fault: a self-update is not rolled back for it, nor for an open Discord."""
    return {inplace_mode.BUSY: updater.EXIT_BUSY, inplace_mode.FAILED: 1}.get(answer, 0)


def in_place_damaged(a):
    """The build Discord calls current when its app exe is gone but Cinder was at work there (an
    antivirus): buildinfo.pick_version passes over it."""
    ver = buildinfo.committed_version(a.source)
    src = os.path.join(a.source, buildinfo.folder_name(ver)) if ver else ""
    if ver and os.path.isdir(src) and not os.path.isfile(app_exe_path(src)) and not in_place_build(src, a).untouched():
        return os.path.basename(src)
    return None


def current_build(a, cfg):
    """The build to start: the one whose Discord.exe is gone too, where Cinder was at work on it."""
    return (in_place_on(a.source, cfg) and in_place_damaged(a)) or pick_build(a.source, cfg)


class DiscordMoved(Exception):
    """Discord updated itself while this start was getting its old build ready: begin again."""


def still_current(a, src):
    """Before a build is started or called broken: Discord's own update may have replaced it."""
    name = current_build(a, load_config())
    if name and name != os.path.basename(src) and not getattr(a, "settled", False):
        raise DiscordMoved(name)


def with_current_build(work, a):
    """work(a), again with the new build after a DiscordMoved, or when the exe went away right before it
    was started and another build is current by then."""
    for _ in range(3):
        name = current_build(a, load_config())
        try:
            return work(a)
        except DiscordMoved as e:
            log.info("in place: Discord has updated itself meanwhile: going on with %s", e)
        except FileNotFoundError:
            now = current_build(a, load_config())
            if not now or now == name:
                raise
            log.info("Discord has updated itself at the last moment: going on with %s", now)
    a.settled = True        # whatever this is, it doesn't settle down: take what there is
    return work(a)


def touches_discord(a, src):
    """Whether Discord can start from files that Cinder changes: then only under launcher_lock()."""
    return in_place_on(a.source) or in_place_build(src, a).maybe_changed()


def set_config(**change):
    """Change launcher.json (None removes a key), atomically. OSError, and nothing written, when it
    can't be read: another program has it open, and what is in it must not get lost. One that isn't
    a launcher.json at all is kept beside it."""
    for i in range(20):
        try:
            with open(CONFIG_PATH, encoding="utf-8") as f:
                text = f.read()
            break
        except FileNotFoundError:
            text = "{}"
            break
        except UnicodeDecodeError:
            text = ""
            break
        except OSError:
            if i == 19:
                raise
            time.sleep(0.25)
    try:
        cfg = json.loads(text)
    except ValueError:
        cfg = None
    if not isinstance(cfg, dict):
        shutil.copyfile(CONFIG_PATH, CONFIG_PATH + ".damaged")
        cfg = {}
    for k, v in change.items():
        if v is None:
            cfg.pop(k, None)
        else:
            cfg[k] = v
    updater.write_json(CONFIG_PATH, cfg)


def unpatch(a):
    """--unpatch: every build of this Discord back to Discord's own files, for good: in_place goes off
    first, or the watcher would patch again. 0; updater.EXIT_BUSY, with in_place as it was, while
    Discord runs or a file is in use (run it again then: a build that is done is quick); 1 when a
    build isn't stock by Discord's checksums."""
    if discord_open(a.source):
        log.info("unpatch: Discord is running")
        return updater.EXIT_BUSY
    was = True if in_place_on(a.source) else load_config().get("in_place")
    try:
        set_config(in_place=None)
    except OSError as e:
        log.warning("unpatch: launcher.json can't be changed now: %s", e)
        return updater.EXIT_BUSY
    rc = 0
    for src in inplace_mode.phoenix_folders(a.source):
        build = in_place_build(src, a)
        if build.untouched():
            continue        # nothing says Cinder was ever here, and nothing is claimed about it
        answer, why = settle(build.make_stock)
        if answer == inplace_mode.BUSY:
            set_config(in_place=was)
            return updater.EXIT_BUSY
        if answer == inplace_mode.BROKEN:
            done, why = build.fetch()
            answer = inplace_mode.STOCK if done else answer
        if answer != inplace_mode.STOCK:
            log.error("unpatch: %s: %s. Reinstalling Discord brings back its own files.", build.name, why)
            rc = 1
    return rc


def start_stock(src, a, why, tell=False, retry=False):
    """Discord without Cinder, started by Cinder: noted, so the watcher takes discord:// back from
    stock Discord too (it registers itself as the handler when it starts; not in place). tell: say so once per
    Windows session (after Discord is on its way, and after launcher.lock is released: the message
    is queued in a.notes for main()); retry: offer "Cinder (try again)"."""
    log.info("starting Discord %s without Cinder: %s", os.path.basename(src), why)
    how, unsaid = inplace_mode.STOCK, ""
    if touches_discord(a, src):
        if discord_open(a.source):
            how, unsaid = None, ""
        else:
            res = put_back_for_start(src, a)
            if res is None:
                return None
            how, unsaid = res
        log.info("in place: Discord %s starts %s%s", os.path.basename(src), how or "in the open one", f" ({unsaid})" if unsaid else "")
    update_state(lambda st: st.__setitem__("stock_started", stamp()))
    p = start_detached(app_exe_path(src), a.discord_args)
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
            again = "\n\nTo try again, open the Start menu and select Cinder (try again)." if retry else ""
            notes = getattr(a, "notes", None)
            text = f"{started_text(how, why, unsaid)}{again}\n\nDetails: {LOG_PATH}"
            if notes is None:
                message_box(text, MB_OK | MB_ICONINFORMATION)
            else:
                notes.append(text)
    return p


def started_text(how, why, unsaid=""):
    """What start_stock says: always what really started (inplace_mode.Build.without_cinder)."""
    if how == inplace_mode.STOCK:
        return f"Discord started without Cinder: {why}."
    if how == inplace_mode.UNLOADED:
        return f"Discord started without Cinder: {why}.\n\nSome of its files are still changed: {unsaid}."
    if how == inplace_mode.AS_IT_IS:
        return f"Cinder couldn't be taken out of Discord, so Discord may have started with it: {unsaid}.\n\nWhy it should have started without: {why}."
    return f"Discord was already open, so nothing was changed ({why})."


def show_notes(a):
    """The messages launch() queued (start_stock's), shown once launcher.lock is released, so a
    message left open does not hold up the next start."""
    for text in getattr(a, "notes", None) or []:
        message_box(text, MB_OK | MB_ICONINFORMATION)
    a.notes = []


def tidy_state(st):
    """Forget failures and crashes of builds that are gone (Discord or Cinder moved on)."""
    for d in [d for d in st["failed"] if not os.path.isdir(d)]:
        del st["failed"][d]
    for k in [k for k in st["crashes"] if not os.path.isdir(k.split("|", 1)[0])]:
        del st["crashes"][k]
    for d in [d for d in st["in_place"] if not os.path.isdir(d)]:
        del st["in_place"][d]


def launch(a):
    return with_current_build(launch_once, a)


def launch_once(a):
    """Returns process exit code. Never starts a build that check_build rejects.
    When it starts a Cinder build it sets a.started = (process, crash key, Phoenix folder, exe) for
    confirm_start."""
    gui = not a.build_only
    a.started = None
    a.notes = []
    if getattr(a, "retry", False):
        log.info("--retry: forgetting remembered build failures and crashes")
        update_state(lambda st: (st["failed"].clear(), st["crashes"].clear(), [m.pop(k, None) for m in st["in_place"].values() for k in ("undone", "refused")]))
    update_state(tidy_state)
    cfg = end_of_skip(a, load_config(), look=False)
    kept = None if a.stock or a.gate_only else kept_copy(a, cfg)
    if kept:
        log.info("Discord has removed %s, which is pinned: going on with Cinder's copy of it", kept)
        if a.build_only:
            return 0
        dst, src = os.path.join(a.out, kept), os.path.join(a.source, buildinfo.pick_version(a.source) or kept)
        return start_watched(a, src, app_exe_path(dst), kept.removeprefix("phoenix-"), run_key(dst))
    in_place = in_place_on(a.source, cfg)
    name = current_build(a, cfg)
    if not name:
        msg = f"Cinder could not find Discord Phoenix in this folder.\n{a.source}\n\nInstall Discord Phoenix, then open Cinder again."
        log.error(msg.replace("\n", " "))
        if gui:
            message_box(msg, MB_OK | MB_ICONERROR)
        return 1
    src, dst = os.path.join(a.source, name), os.path.join(a.out, name)
    ver = name.removeprefix("phoenix-")
    if a.stock or (is_paused(cfg, name) and not a.gate_only):
        if not a.build_only:
            if a.stock:
                start_stock(src, a, "--stock")
            else:
                start_stock(src, a, f"Cinder is paused for Discord {ver}. It will turn back on when you install a compatible Cinder update", tell=True)
        elif in_place and is_paused(cfg, name):     # Discord's own shortcut has to open it without Cinder too
            return updater.EXIT_BUSY if discord_open(a.source) else in_place_exit(settle(in_place_build(src, a).make_stock)[0])
        return 0
    if in_place and not a.gate_only:
        return launch_in_place(a, src)
    build = in_place_build(src, a)
    # Patched in place before, and in_place is off now: a copy needs stock files. (Another program's
    # vpcore.dll alone doesn't keep anybody from a copy: the patcher sees for itself what it copies.)
    if build.worked_on() and build.maybe_changed():
        if discord_open(a.source):
            if not a.build_only:
                start_detached(app_exe_path(src), a.discord_args)
            return updater.EXIT_BUSY if a.build_only else 0
        answer, why = settle(build.make_stock)
        if answer != inplace_mode.STOCK:
            if a.build_only:
                return 1
            start_stock(src, a, f"Discord's own files could not be put back ({why})", tell=True)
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
                res = with_progress("Cinder", f"Patching Discord {ver} for Cinder...\n({reason})", job)
            else:
                res = job()
            ok, why = res or (False, "patcher did not finish")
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
            memo = load_state()["failed"].get(dst) or {}
            if known and memo.get("key") == known["key"] and memo.get("stock"):
                start_stock(src, a, f"Cinder could not prepare Discord {ver} to run with plugins", tell=True, retry=True)
                return 1
            later = ("If you choose Yes, Discord will open without Cinder until either app updates." if known
                     else "Cinder will try again at the next start.")
            ans = message_box(
                f"Cinder could not prepare Discord {ver} to run with plugins.\n\n{why}\n\n"
                f"Start Discord without Cinder using the original (stock) app?\n"
                f"{later}\n\nDetails: {LOG_PATH}", MB_YESNO | MB_ICONWARNING)
            if ans == IDYES:
                if known:
                    update_state(lambda st: st["failed"].__setitem__(dst, {"key": known["key"], "stock": True, "at": stamp()}))
                start_stock(src, a, "the build failed", retry=bool(known))
            return 1
        if reason:
            log.info("built %s", dst)
            prune(os.path.dirname(dst), a.keep, protect=(name,))

    if a.build_only:
        return 0
    return start_watched(a, src, app_exe_path(dst), ver, run_key(dst))


def start_watched(a, src, exe, ver, key):
    """Start Discord with Cinder (exe), or without it after CRASH_LIMIT crashes in a row at start."""
    return 0 if after_crashes(a, src, ver, key) else run_watched(a, src, exe, key)


def after_crashes(a, src, ver, key):
    """True when Discord was started without Cinder because it crashed at start CRASH_LIMIT times: the
    user chose so then, or chooses it now."""
    crash = load_state()["crashes"].get(key)
    if not crash or crash["count"] < CRASH_LIMIT or a.force:
        return False
    why = f"Discord {ver} closed {crash['count']} times right after starting with Cinder"
    if crash.get("stock"):
        start_stock(src, a, why, tell=not getattr(a, "answered", False), retry=True)
        return True
    if ask_crash_fallback(ver, crash["count"]):
        update_state(lambda st: st["crashes"].get(key, {}).__setitem__("stock", True))
        start_stock(src, a, why, retry=True)
        return True
    log.info("crashed %d times at start, trying with Cinder again (asked)", crash["count"])
    update_state(lambda st: st["crashes"].pop(key, None))
    return False


def run_watched(a, src, exe, key):
    update_state(lambda st: st.pop("stock_started", None))
    try:
        p = start_detached(exe, a.discord_args)
    except FileNotFoundError:
        raise
    except OSError as e:
        if exe != app_exe_path(src):        # a copy of Discord: Discord's own is as it was
            raise
        why = f"Windows doesn't let the changed Discord.exe start ({e.strerror or e})"
        in_place_build(src, a).refuse(why)
        start_stock(src, a, why, tell=True, retry=True)
        return 0
    a.started = (p, key, src, exe)
    return 0


def ask_crash_fallback(ver, count):
    """True: start Discord without Cinder (and keep doing so until Discord or Cinder updates)."""
    return message_box(
        f"Discord {ver} closed {count} times right after starting with Cinder.\n\n"
        f"Start Discord without Cinder?\n\n"
        f"Choose Yes to leave Cinder off until either app updates. To retry sooner, open the Start menu and select Cinder (try again).\n"
        f"Choose No to try again with Cinder now.\n\nDetails: {LOG_PATH}", MB_YESNO | MB_ICONWARNING) == IDYES


def confirm_start(started, a, secs=CONFIRM_SECS):
    """Watch the Discord launch() started, outside the launcher lock. Still running after `secs`:
    a good start. Gone without a crash code: an ordinary exit. Both clear the crash count (a kill,
    KILLED_EXITS, leaves it as it is). Gone with a crash code: one more crash in a row for this
    build and runtime; at CRASH_LIMIT the user is asked right away: Yes starts Discord without
    Cinder, No clears the count and starts the Cinder build again (watched the same way). In place,
    that is a new launch(), under the lock: another start may be at work on Discord by then. Returns
    the last exit code, or None for a good start."""
    proc, key, src, exe = started
    rc = None
    while proc is not None:
        try:
            rc = proc.wait(timeout=secs)
        except subprocess.TimeoutExpired:
            if update_state(lambda st: st["crashes"].pop(key, None)):
                log.info("Discord with Cinder is running after %d s: crash count cleared", secs)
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
        stock = ask_crash_fallback(ver, n)
        if stock:
            update_state(lambda st: st["crashes"].get(key, {}).__setitem__("stock", True))
        else:
            log.info("crashed %d times at start, trying with Cinder again (asked)", n)
            update_state(lambda st: st["crashes"].pop(key, None))
        if touches_discord(a, src):
            a.answered = True       # not to be told again what was just chosen
            a.retry = a.force = False       # those were for the start that crashed: the answer counts now
            a.started = None        # nothing is on its way until launch() says so
            with launcher_lock():
                launch(a)
            show_notes(a)
            if not a.started:
                return rc
            proc, key, src, exe = a.started
        elif stock:
            start_stock(src, a, f"Discord {ver} closed {n} times right after starting with Cinder", retry=True)
            return rc
        else:
            proc = start_detached(exe, a.discord_args)
    return rc


def refresh_map(a, name, now=None):
    """A build made from a signed patch map older than this Cinder lacks the functions its finders
    didn't know, so the features that need them are off. Every few hours, look for a refreshed map and
    put it into the build for Discord's next start (mapapply.refresh_build). Quick when there is
    nothing to do; never raises."""
    try:
        import mapapply
        if in_place_on(a.source):
            in_place_build(os.path.join(a.source, name), a).refresh(now)
            return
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
    updates = DiscordUpdates()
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
            if not in_place_on(a.source, cfg):      # in place, links and shortcuts are Discord's own
                # stock Discord that Cinder started (paused, fallback) took discord:// too: take it back
                reassert_url_handler(cfg, stock_dirs=[a.source] if load_state().get("stock_started") else ())
                if buildinfo.FROZEN:   # the installed Cinder.exe: what the shortcuts start
                    retake_shortcuts(load_config(RECORD_PATH), sys.executable, [a.source, DISCORD_SOURCE])
            if uninstall_as_chosen(a, cfg):
                updates.end()
                return 0
            if discord_request(a, cfg):
                cfg = load_config()
            updates.round(a, cfg)
            skipped = cfg.get("pin")
            cfg = end_of_skip(a, cfg)
            if skipped and not cfg.get("pin"):
                asked.clear()       # the question comes again
            discord_page(a, cfg)
            name = pick_build(a.source, cfg)
            # (in place, Discord's updates are asked about before they are there: DiscordUpdates)
            if name and name not in asked and cfg.get("check_update") and not in_place_on(a.source, cfg) and \
                    not kept_copy(a, cfg) and needs_build(a, cfg, name):
                # A Discord build Cinder has not built yet: let the installer check that a Cinder
                # release supports it, and ask what to do when none does (it may pause Cinder).
                asked.add(name)
                run_check_update(cfg["check_update"])
                cfg = load_config()
                name = pick_build(a.source, cfg)
            current = name   # the update check wants it even while Cinder is paused for it
            if name and is_paused(cfg, name) and not in_place_on(a.source, cfg) or kept_copy(a, cfg):
                name = None
            if name:
                phash = buildinfo.patcher_hash()
                key = (phash, os.path.getmtime(a.runtime) if os.path.isfile(a.runtime) else 0)
                reason = needs_build(a, cfg, name)
                in_place = in_place_on(a.source, cfg)
                if in_place:
                    note_without_cinder(a, name, reason)
                    key += (int(time.time() // 3600),)      # its map may be out by now: look again every hour
                    if reason and discord_open(a.source):
                        reason = None       # Discord is open: a later round, or the next start through Cinder
                if reason and failed.get(name) != key:
                    log.info("watch: %s needs a build (%s)", name, reason)
                    args = ["--build-only", "--source", a.source, "--out", a.out, "--runtime", a.runtime]
                    BELOW_NORMAL = 0x00004000
                    rc = subprocess.call(self_command(*args), creationflags=BELOW_NORMAL | 0x08000000,
                                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    if rc == updater.EXIT_BUSY:
                        log.info("watch: Discord is open; %s waits", name)
                    elif rc == 0 and in_place and needs_build(a, cfg, name):
                        log.info("watch: %s stays without Cinder for now", name)
                        failed[name] = key
                    elif rc == 0:
                        log.info("watch: built %s", name)
                        failed.pop(name, None)
                    else:
                        log.error("watch: build of %s failed (exit %d)", name, rc)
                        failed[name] = key
                elif not reason:
                    if in_place and "open_after" in load_state() and not discord_open(a.source) and \
                            not updater.lock_held(updater.Paths(CINDER_HOME).lock):
                        carry_out_wish(self_command())      # nothing to patch before it opens again
                    refresh_map(a, name)
            if buildinfo.FROZEN and update_round(a, cfg, current) == "exit":
                log.info("watch: the update runs from its own copy; this watcher stops")
                return 0
        except Exception:
            log.error("watch: %s", traceback.format_exc())
        woke = idle(a.interval, *([discord_changed(a)] if in_place_on(a.source) else []))


def discord_changed(a):
    """For idle(), in place: a function that says True once a round is worth it. Discord installed a build,
    it was closed (a new build is patched then, before it is opened again), or the user answered."""
    def look():
        try:
            st = os.stat(os.path.join(a.source, "install-state", "phoenix.toml"))
            installed = st.st_mtime_ns, st.st_size
        except OSError:
            installed = None
        d, procs = load_state()["discord_update"], updater.process_paths()
        return installed, inplace_mode.discord_open(a.source, procs), d.get("choice"), d.get("at"), discord_updates.setup_runs(a.source, procs)
    before = look()

    def changed():
        now = look()
        return now != before and not (now[1] and not before[1] and now[0] == before[0] and now[2:] == before[2:])     # (only opened: nothing to do)
    return changed


def needs_build(a, cfg, name):
    """None when Discord build `name` is ready to start with Cinder, else why not."""
    src = os.path.join(a.source, name)
    if in_place_on(a.source, cfg):
        if is_paused(cfg, name):
            return "paused: Discord's own files must go back" if in_place_build(src, a).maybe_changed() else None
        if not os.path.isfile(a.runtime):
            log.error("watch: %s is missing", a.runtime)
            return None     # nothing to patch with; the update round goes on, and can bring it back
        build, runtime_sha = in_place_build(src, a), buildinfo.sha256_file(a.runtime)
        if gave_up_on_cinder(in_place_crash_key(src, runtime_sha)) or build.held():
            return None if build.known_stock() else "Discord's own files must go back"
        return None if build.current(runtime_sha) else NOT_PATCHED
    return check_build(os.path.join(a.out, name), src, runtime=a.runtime, app_access=config_app_access(cfg),
                       patcher_hash=buildinfo.patcher_hash())


def idle(seconds, changed=None, step=5):
    """Sleep until the next round. Returns early: "discord" when changed() says so; "request" when the runtime asks for something
    (update-request.json), "restart" when a staged release waits for Discord to close for a
    restart the user asked for (then every few seconds, update round only); None at the end."""
    paths = updater.Paths(CINDER_HOME)
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        time.sleep(min(step, max(end - time.monotonic(), 0.1)))
        if os.path.exists(paths.request):
            return "request"
        if changed and changed():
            return "discord"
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
        text = (f"Cinder {shown} supports Discord {discord_build}. Discord is currently running without Cinder.\n\n"
                f"Install Cinder {shown} now?\n\n"
                "If you choose No, Cinder will stay off for this version of Discord. You can run the Cinder installer later.")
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
                        ask=ask_paused_update, discord_dirs=inplace_mode.phoenix_folders(a.source) if in_place_on(a.source, cfg) else ())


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
    text = ("Cinder is installing an update, so Discord started without Cinder this time.\n\n"
            "Wait a minute, then quit and reopen Discord to use Cinder.")
    if name:
        src = os.path.join(a.source, name)
        if touches_discord(a, src):
            text = start_during_update(src, a, text, paths)
            if text is None:
                return False
        else:
            start_detached(app_exe_path(src), a.discord_args)
    # This process runs from app\, which the applier swaps: the note closes by itself.
    message_box(text, MB_OK | MB_ICONINFORMATION, timeout=5)
    return True


def start_during_update(src, a, text, paths):
    """installing_now() for a Discord patched in place. Returns what to say. While the new release is
    patching it, Discord isn't opened: that is left to the applier (carry_out_wish). None: the update
    has just ended, and this is an ordinary start after all."""
    # First the wish, then the lock: whoever takes the wish out of the state opens Discord.
    update_state(lambda st: st.__setitem__("open_after", {"at": time.time(), "args": list(a.discord_args)}))
    try:
        with launcher_lock(timeout=0):
            if take_open_wish() is not None:
                # only Cinder's own files come out: the update can't wait for all of Discord's to be put back
                if discord_open(a.source):
                    text = "Cinder is installing an update. Discord was already open and stays as it is."
                elif not in_place_build(src, a).unload():
                    text = "Cinder is installing an update. Discord started as it is, possibly with the older Cinder."
                start_detached(app_exe_path(src), a.discord_args)
                return text
    except TimeoutError:
        # Still being applied: the applier looks for the wish after it has let go of update.lock.
        if not updater.lock_held(paths.lock) and take_open_wish() is not None:
            return None
        log.info("the new release is patching Discord: it opens after that")
    return "Cinder is installing an update. Discord opens when that is done, in a minute or two."


OPEN_WISH_SECS = 900   # an older wish has been forgotten: Discord must not open out of nowhere


def take_open_wish():
    """The Discord arguments of a start that came during Cinder's update, once; else None."""
    if "open_after" not in load_state():     # (nearly always: nothing to write then)
        return None
    w = update_state(lambda st: st.pop("open_after", None))
    try:
        fresh = 0 <= time.time() - w["at"] < OPEN_WISH_SECS
        return [x for x in w["args"] if isinstance(x, str)] if fresh else None
    except (TypeError, KeyError):
        return None


def discord_request(a, cfg):
    """What was clicked about Discord's update on Cinder's Updater page (update-request.json, "discord-now",
    "discord-skip", "discord-restart"). After the last one Discord quits by itself: once it is closed, and
    patched where it needs that, it opens again. True when there was such a request."""
    path = updater.Paths(CINDER_HOME).request
    try:
        with open(path, encoding="utf-8") as f:
            req = json.load(f)
    except (OSError, ValueError):
        return False
    action = req.get("action") if isinstance(req, dict) else None
    if action not in updater.ABOUT_DISCORD:
        return False
    with contextlib.suppress(OSError):
        os.remove(path)
    if action == "discord-restart":
        if in_place_on(a.source, cfg):
            update_state(lambda st: st.__setitem__("open_after", {"at": time.time(), "args": []}))
    elif in_place_on(a.source, cfg):
        choose_discord_update(req.get("build"), action.removeprefix("discord-"))
    elif action == "discord-now":
        end_skip_now(a, cfg, req.get("build"))
    return True


def end_skip_now(a, cfg, build):
    """"Update now" for a skipped build, with Cinder's copy of Discord: what the installer's question does
    for the same answer. build: the one the page showed; for another one the answer doesn't count."""
    newest = buildinfo.pick_version(a.source)
    if not cfg.get("pin") or not newest or build != newest.removeprefix("phoenix-"):
        return
    set_config(pin=None, paused=build)
    update_state(lambda st: st.pop("skipped", None))
    log.info("discord update: %s isn't skipped any more", build)


def discord_page(a, cfg, now=None):
    """discord-update.json: what Cinder's Updater page says about an update of Discord (runtime/plugins/
    updater). Written again in every round: an older file is from a watcher that is gone."""
    now, st, page = time.time() if now is None else now, load_state(), {}
    name = pick_build(a.source, {})
    here = name.removeprefix("phoenix-") if name else None
    if here and in_place_on(a.source, cfg):
        d, runs = st["discord_update"], running_build(a)
        if runs and discord_updates.is_newer(here, runs.removeprefix("phoenix-")):
            if d.get("build") == here and d.get("supported"):       # (else a restart wouldn't bring Cinder)
                page = {"what": "installed", "build": here}
        elif discord_updates.is_newer(d.get("build"), here):
            wait, _, _ = discord_updates.decide(d, here, now)
            page = {"what": "asked" if wait else "coming", "build": d["build"], "supported": bool(d.get("supported"))}
            if wait and d.get("choice") == discord_updates.SKIP and discord_updates.since(d, "at", now) is not None:
                page.update(what="skipped", at=d["at"], again=d["at"] + discord_updates.ASK_AGAIN)
    elif here and isinstance(cfg.get("pin"), str) and discord_updates.is_newer(here, cfg["pin"].removeprefix("phoenix-")):
        page, skip = {"what": "skipped", "build": here}, st.get("skipped")
        if isinstance(skip, dict) and discord_updates.since(skip, "at", now) is not None:
            page.update(at=skip["at"], again=skip["at"] + discord_updates.ASK_AGAIN)
    path = os.path.join(CINDER_HOME, "discord-update.json")
    if page or os.path.exists(path):
        try:
            updater.write_json(path, {**page, "restart": "open_after" in st, "written": int(now)})
        except OSError as e:
            log.info("discord update: the page can't be told: %s", e)


def carry_out_wish(cmd):
    """Start Cinder (cmd) for somebody who wanted Discord during an update of Cinder."""
    args = take_open_wish()
    if args is not None:
        log.info("Discord was asked for during the update: starting it now")
        start_detached(cmd[0], [*cmd[1:], *(["--", *args] if args else [])])


def apply_update(a):
    """Cinder.exe --apply-update VERSION, run from updates\\<version>\\app by the watcher."""
    paths = updater.Paths(CINDER_HOME)
    run = lambda cmd: subprocess.call(cmd, creationflags=0x00004000 | 0x08000000, stdin=subprocess.DEVNULL,
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                      timeout=updater.BUILD_TIMEOUT)   # killed and counted as a failure
    try:
        return updater.apply_update(paths, a.apply_update, run=run, start=start_detached,
                                    wait=lambda: updater.wait_pid(a.wait_pid), restart=a.restart,
                                    discord_build=a.discord_build, roll_back_only=a.roll_back,
                                    discord_dirs=inplace_mode.phoenix_folders(a.source) if in_place_on(a.source) else ())
    finally:
        carry_out_wish([os.path.join(paths.app, "Cinder.exe")])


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


class DiscordUpdates:
    """The watcher's part in Discord's updates, for a Discord patched in place (discord_updates.py)."""

    def __init__(self):
        self.hold, self.tried = None, None

    def round(self, a, cfg, opener=None, now=None):
        """Look at the feed when it is time, and hold Discord's updater back or let it go."""
        if not in_place_on(a.source, cfg):
            return self.end()
        now = time.time() if now is None else now
        name = pick_build(a.source, {})         # Discord's own, whatever launcher.json pins
        installed = name.removeprefix("phoenix-") if name else None
        if self.tried is None or not 0 <= now - self.tried < discord_updates.FEED_EVERY:
            self.tried = now
            self.apply(a, installed, now)       # by what is known: Discord's own check doesn't wait for the network below
            try:
                build = discord_updates.newest(CHANNEL, *([opener] if opener else []))
                supported = None
                if discord_updates.is_newer(build, installed) and discord_updates.look_for_map(load_state()["discord_update"], build, now):
                    supported = in_place_build(os.path.join(a.source, buildinfo.folder_name(build)), a).signed_map()[0] is not None
                update_discord_state(lambda st: discord_updates.found(st, build, supported, now))
            except (OSError, ValueError) as e:
                log.info("discord update: the feed doesn't answer: %s", e)
        st, ask, why = self.apply(a, installed, now)
        if ask == "say" and st.get("said") != st["build"]:
            update_discord_state(lambda s: {**s, "said": s["build"]})
            say(f"Discord updates to {st['build']} now, because the question about it was not answered for three days.\n\n"
                "Cinder doesn't support that version yet. It comes back by itself as soon as it does.")
        if ask == "ask":
            update_discord_state(lambda st: discord_updates.asked(st, now))
            start_detached(*split_command(self_command("--ask-discord-update", st["build"])))
        return why

    def apply(self, a, installed, now):
        """Take the lock or let it go, by what is remembered. (the state, what to ask or say, why)"""
        st = load_state()["discord_update"]
        wait, ask, why = discord_updates.decide(st, installed, now)
        if self.hold is None or self.hold.path != os.path.join(a.source, "installer.db"):
            self.end()
            self.hold = discord_updates.Hold(a.source)
        had = self.hold.held
        if installed is None or discord_updates.setup_runs(a.source, updater.process_paths()):
            wait, ask, why = False, None, "Discord is being installed or removed"
        if wait:
            self.hold.take()        # (False: Discord's updater is at work; the next round tries again)
        else:
            self.hold.release()
        if had != self.hold.held:
            log.info("discord update: Discord's updater %s: %s", "waits" if self.hold.held else "may go on", why)
        return st, ask, why

    def end(self):
        if self.hold is not None:
            self.hold.release()
            self.hold = None


def split_command(cmd):
    return cmd[0], cmd[1:]


def update_discord_state(fn):
    update_state(lambda st: st.__setitem__("discord_update", fn(st["discord_update"])))


def choose_discord_update(build, choice):
    """The user's answer, from the window or Cinder's Updater page. False when it is about another build."""
    update_discord_state(lambda st: discord_updates.chosen(st, build, choice, time.time()))
    took = load_state()["discord_update"].get("choice") == choice and load_state()["discord_update"].get("build") == build
    log.info("discord update: %s: %s%s", build, choice, "" if took else " (ignored: another build is out by now)")
    return took


def ask_discord_update(build):
    """The three choices, in a process of its own: the watcher goes on meanwhile. Closing the window is
    no answer: it comes back."""
    try:
        with single_instance(os.path.join(CINDER_HOME, "ask-discord-update.lock"), timeout=0):
            choice = three_choices(build)
            if choice:
                choose_discord_update(build, choice)
    except TimeoutError:
        log.info("discord update: the question is on the screen already")
    return 0


def three_choices(build):
    """discord_updates.NOW, SKIP, UNINSTALL, or None when the window was closed."""
    head = f"Discord {build} is out, but Cinder doesn't support it yet."
    choices = [(discord_updates.NOW, "Update now", "Discord updates and runs without Cinder. Cinder comes back by itself\nas soon as it supports the new version."),
               (discord_updates.SKIP, "Skip this update", "Keep your Discord with Cinder. It updates as soon as Cinder supports it,\nand you're asked again in 14 days."),
               (discord_updates.UNINSTALL, "Update and uninstall Cinder", "Cinder puts Discord's own files back and removes itself.")]
    try:
        import tkinter as tk
        root = tk.Tk()
    except Exception:
        ans = message_box(f"{head}\n\nYes: update now. Cinder comes back by itself as soon as it supports the new version.\n"
                          "No: skip this update. You're asked again in 14 days.\nCancel: decide later.", MB_YESNOCANCEL | MB_ICONINFORMATION)
        return {IDYES: discord_updates.NOW, IDNO: discord_updates.SKIP}.get(ans)
    picked = []
    root.title("Cinder")
    root.resizable(False, False)
    root.attributes("-topmost", True)
    tk.Label(root, text=head, justify="left", anchor="w", padx=16, pady=12, font=("Segoe UI", 11, "bold")).pack(fill="x")
    for what, name, text in choices:
        tk.Button(root, text=name, width=30, command=lambda what=what: (picked.append(what), root.destroy())).pack(padx=16, pady=(4, 0), anchor="w")
        tk.Label(root, text=text, justify="left", anchor="w", padx=16).pack(fill="x", pady=(0, 10))
    root.update_idletasks()
    root.geometry(f"+{(root.winfo_screenwidth() - root.winfo_reqwidth()) // 2}+{(root.winfo_screenheight() - root.winfo_reqheight()) // 2}")
    root.mainloop()
    return picked[0] if picked else None


def uninstall_as_chosen(a, cfg):
    """"Update and uninstall Cinder": once Discord is closed, its own files go back, then the installer's
    uninstall asks as always. Discord updates itself after that. True when it was started."""
    if load_state()["discord_update"].get("choice") != discord_updates.UNINSTALL or not in_place_on(a.source, cfg) or discord_open(a.source):
        return False
    with launcher_lock():
        rc = unpatch(a)
    if rc == updater.EXIT_BUSY:
        return False            # the next round
    update_discord_state(lambda st: {k: v for k, v in st.items() if k not in ("choice", "at")})
    if rc:
        say("Cinder could not put all of Discord's own files back, so it did not uninstall itself.\n\n"
            f"Reinstalling Discord from discord.com puts them right.\n\nDetails: {LOG_PATH}")
        return False
    script = cfg.get("check_update")
    if not isinstance(script, str) or not os.path.isfile(script):
        say("Discord is as it came from Discord again. To remove Cinder: Settings > Apps > Installed apps > Cinder.")
        return False
    start_detached("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-Uninstall", "-Gui",
                                  *(["-Channel", CHANNEL] if CHANNEL != "stable" else [])])
    return True


def say(text):
    """A message from the watcher, which goes on meanwhile."""
    threading.Thread(target=lambda: message_box(text, MB_OK | MB_ICONINFORMATION), name="message", daemon=True).start()


def running_build(a):
    """The folder name of the Phoenix build of this Discord that is open, or None."""
    exes = {n.lower() for n in buildinfo.CHANNEL_EXES.values()}
    for p in updater.process_paths().values():
        if os.path.basename(p).lower() in exes:
            for d in inplace_mode.phoenix_folders(a.source):
                if inplace_mode.runs_from(d, p):
                    return os.path.basename(d)
    return None


# --- a skipped update for people who use Cinder's copy of Discord (launcher.json "pin")

def kept_copy(a, cfg):
    """The pinned build's name when Discord has removed that build from its own folder: Cinder's copy of it
    is complete and goes on working. None when there is no such copy, or no need for it."""
    pin = cfg.get("pin")
    if not isinstance(pin, str) or not buildinfo.parse_version(pin) or in_place_on(a.source, cfg) or \
            os.path.isfile(app_exe_path(os.path.join(a.source, pin))):
        return None
    folder = os.path.join(a.out, pin)
    try:
        with open(os.path.join(folder, "build.json"), encoding="utf-8") as f:
            info = json.load(f)
        good = info.get("status") == "ok" and info.get("version") == pin and info.get("runtime")
    except (OSError, ValueError, AttributeError):
        return None
    return pin if good and all(os.path.isfile(p) for p in (app_exe_path(folder), os.path.join(folder, "vpcore.dll"),
                                                           os.path.join(folder, "vp-symbols.json"))) else None


def end_of_skip(a, cfg, now=None, look=True):
    """A pin holds until Cinder supports a newer build that Discord has, at most discord_updates.ASK_AGAIN:
    nobody stays on an old Discord for ever. Takes it out of launcher.json then, and returns the new
    config. look: also ask for a signed map of the newer build, at most once an hour."""
    pin, now = cfg.get("pin"), time.time() if now is None else now
    newest = buildinfo.pick_version(a.source)
    if not isinstance(pin, str) or in_place_on(a.source, cfg) or not newest or \
            not discord_updates.is_newer(newest.removeprefix("phoenix-"), pin.removeprefix("phoenix-")):
        return cfg
    st = load_state().get("skipped")
    if not isinstance(st, dict) or st.get("pin") != pin or discord_updates.since(st, "at", now) is None:
        st = {"pin": pin, "at": int(now)}
        update_state(lambda s: s.__setitem__("skipped", st))
    why, looked = None, discord_updates.since(st, "looked", now)
    if discord_updates.since(st, "at", now) >= discord_updates.ASK_AGAIN:
        why = "two weeks are over"
    elif look and (looked is None or looked >= discord_updates.MAP_EVERY):
        update_state(lambda s: s.__setitem__("skipped", {**st, "looked": int(now)}))
        if in_place_build(os.path.join(a.source, newest), a).signed_map()[0] is not None:
            why = f"Cinder supports {newest} now"
    if why is None:
        return cfg
    log.info("the skipped Discord update comes back (%s): %s is no longer kept", why, pin)
    try:
        set_config(pin=None)
    except OSError as e:        # somebody has launcher.json open: Discord starts all the same
        log.warning("launcher.json can't be changed now: %s", e)
        return {k: v for k, v in cfg.items() if k != "pin"}
    update_state(lambda s: s.pop("skipped", None))
    return load_config()


NOT_PATCHED = "not patched in place yet"


def note_without_cinder(a, name, reason):
    """Discord updated itself and was opened before Cinder could get the new build ready: said once per
    build, and once more when it is ready. reason: needs_build's."""
    st, number = load_state()["discord_update"], name.removeprefix("phoenix-")
    if reason is None:      # (that is also a build left alone on purpose: stock, and it stays so)
        if st.get("last") != name and in_place_build(os.path.join(a.source, name), a).memo.get("patched"):
            update_discord_state(lambda st: {**st, "last": name})
            if st.get("noted") == name:
                say(f"Discord {number} is ready: it opens with Cinder again.")
    # (without a "last" one this is the first build that Cinder patches in place, and no update)
    elif reason == NOT_PATCHED and st.get("last") not in (None, name) and st.get("noted") != name and running_build(a) == name:
        update_discord_state(lambda st: {**st, "noted": name})
        there = in_place_build(os.path.join(a.source, name), a).signed_map()[0] is not None
        say(f"Discord was updated to {number} and runs without Cinder for now.\n\n"
            + ("Cinder gets it ready the next time you close Discord, and tells you when it's done." if there else
               "Cinder doesn't support this version yet. It comes back by itself as soon as it does, and tells you."))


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
    ap.add_argument("--unpatch", action="store_true", help="in-place installs: put Discord's own files back and exit")
    ap.add_argument("--ask-discord-update", metavar="BUILD", help=argparse.SUPPRESS)
    ap.add_argument("--discord-update", choices=discord_updates.CHOICES,
                    help="in-place installs, for the Discord update that Cinder holds back: install it now, skip it, or uninstall Cinder")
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
            src = os.path.join(a.source, name)
            ready = in_place_build(src, a).current() if in_place_on(a.source, a.config) else \
                check_build(os.path.join(a.out, name), src, runtime=a.runtime, app_access=a.app_access,
                            patcher_hash=buildinfo.patcher_hash()) is None
    checks = {"Discord found": bool(name), "Runtime found": runtime, "Build ready": ready,
              "Launcher active": active, "Launcher config readable": a.config_readable}
    # Channels have separate update records but share runtime health.
    report = support_report.render(CINDER_HOME, "Windows", checks=checks, version=version,
                                   build=name.removeprefix("phoenix-") if name else None,
                                   runtime_root=os.path.join(LOCAL, "Cinder"))
    update = kept = None
    if name and a.config_readable is not False:
        with contextlib.suppress(OSError, ValueError, TypeError, AttributeError, RecursionError):
            if in_place_on(a.source, a.config):
                update = discord_updates.status(load_state()["discord_update"], name.removeprefix("phoenix-"), time.time())
            kept = kept_copy(a, a.config)
    if kept:
        update = f"Discord {name.removeprefix('phoenix-')} is installed, but its update is skipped: Cinder opens {kept.removeprefix('phoenix-')}"
    if update:
        report += f"\n{update}"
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


def start_anyway(a):
    """Discord without Cinder after the launcher failed, with as little of it as possible."""
    name = current_build(a, load_config())
    if not name:
        return
    src, said = os.path.join(a.source, name), ""
    with contextlib.ExitStack() as held:
        if touches_discord(a, src):
            while True:
                try:
                    held.enter_context(launcher_lock(timeout=5))
                    break
                except TimeoutError:        # it is what failed, or it came in between
                    if message_box("Another start of Cinder is still working on Discord's files, so Discord "
                                   f"can't be opened yet.\n\nTry again now?\n\nDetails: {LOG_PATH}",
                                   MB_RETRYCANCEL | MB_ICONWARNING) != IDRETRY:
                        return
                except OSError as e:        # no lock at all, for anyone (a full or read-only disk)
                    log.warning("starting Discord without launcher.lock: %s", e)
                    break
            if not discord_open(a.source):
                how, why = inplace_mode.AS_IT_IS, "Cinder's launcher failed"
                try:
                    res = put_back_for_start(src, a)
                    if res is None:
                        return
                    how, why = res
                except DiscordMoved:
                    raise
                except Exception as e:      # noqa: BLE001  (whatever it is, Discord still opens)
                    log.error("in place: %s: %s", type(e).__name__, e)
                if how != inplace_mode.STOCK:
                    said = started_text(how, "Cinder's launcher failed", why)
        start_detached(app_exe_path(src), a.discord_args)
    if said:
        message_box(said, MB_OK | MB_ICONWARNING)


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
        if a.ask_discord_update:
            return ask_discord_update(a.ask_discord_update)
        if a.discord_update:
            cfg = load_config()
            if a.discord_update == discord_updates.NOW and cfg.get("pin") and not in_place_on(a.source, cfg):
                newest = buildinfo.pick_version(a.source)
                end_skip_now(a, cfg, newest.removeprefix("phoenix-") if newest else None)
                return 0 if not load_config().get("pin") else 1
            return 0 if choose_discord_update(load_state()["discord_update"].get("build"), a.discord_update) else 1
        if a.apply_update:
            return apply_update(a)
        if a.unpatch:
            with launcher_lock():
                return unpatch(a)
        if not a.build_only and installing_now(a):
            return 0
        if not a.build_only:
            take_open_wish()    # this start fulfils it: Discord must not open by itself later
        with launcher_lock():
            rc = launch(a)
        if a.build_only and not updater.lock_held(updater.Paths(CINDER_HOME).lock):
            carry_out_wish(self_command())      # the applier is gone without having done it
        show_notes(a)
        if a.started and not a.build_only:
            confirm_start(a.started, a)   # outside the lock: a second start is not held up
            refresh_map(a, os.path.basename(a.started[2]))
        return rc
    except Exception as e:
        log.error("launcher crashed:\n%s", traceback.format_exc())
        if a.build_only or a.watch or a.unpatch or (a.apply_update and not a.restart):   # nobody asked for Discord
            return 1
        if getattr(a, "started", None):   # Discord is already on its way
            message_box(f"Cinder ran into a problem while opening Discord.\n\n{type(e).__name__}: {e}\n\nDetails: {LOG_PATH}", MB_OK | MB_ICONERROR)
        else:
            # Never no Discord: offer it without Cinder.
            if message_box(f"Cinder ran into a problem while opening Discord.\n\n{type(e).__name__}: {e}\n\n"
                           f"Start Discord without Cinder?\n\nDetails: {LOG_PATH}", MB_YESNO | MB_ICONERROR) == IDYES:
                with contextlib.suppress(Exception):
                    with_current_build(start_anyway, a)
        return 1


if __name__ == "__main__":
    sys.exit(main())
