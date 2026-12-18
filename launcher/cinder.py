"""Cinder launcher: start Discord Phoenix with Cinder, re-patching after Discord updates.

1. Find the current official Phoenix install (%LOCALAPPDATA%\\Discord\\phoenix-<ver>,
   read only, never modified).
2. If %LOCALAPPDATA%\\Cinder\\builds\\phoenix-<ver> is missing, failed or stale
   (official Discord.exe, vpcore.dll, patcher or app-access setting changed),
   rebuild it with patcher/update.py. Only the newest builds are kept.
3. Start the patched Discord.exe detached and exit.

If patching fails the patched client is NOT started: a message box offers to
start stock Phoenix instead. Details go to %LOCALAPPDATA%\\Cinder\\launcher.log.

Usage (pythonw for no console; launcher\\Cinder.cmd does that):
  pythonw launcher\\cinder.py [--out DIR] [--force] [--build-only] [-- discord args]
  python  launcher\\cinder.py --install-shortcut      # Start Menu entry "Cinder"
  --app-access  TEMPORARY, test accounts only: also apply the app-access patch.
  --gate-only   Discord with only its access gate opened: no Cinder runtime, no plugins
                (a separate build under <out>\\gate; for when Cinder does not support a build yet).
  --stock       start stock Discord Phoenix.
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
import argparse, contextlib, io, json, logging, logging.handlers, os, re, shutil, subprocess, sys, threading, time, traceback

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
if not getattr(sys, "frozen", False):
    sys.path.insert(0, os.path.join(REPO, "patcher"))
import buildinfo  # noqa: E402  (light: no numpy/pefile)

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
            os.path.isfile(os.path.join(source, pin, "Discord.exe")):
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
KEEP = 2
LEFTOVER_RE = re.compile(r"phoenix-\d+\.\d+\.\d+\.(partial|old-\d+)")  # update.py temp folders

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
    for f in ("Discord.exe", "vpcore.dll", "vp-symbols.json") if with_runtime else ("Discord.exe",):
        if not os.path.isfile(os.path.join(build_dir, f)):
            return f"{f} missing from build"
    if "runtime_sha256" not in info or "patcher_sha256" not in info:
        return "built by an older patcher"
    if info["patcher_sha256"] != patcher_hash:
        return "patcher changed"
    if with_runtime and os.path.isfile(runtime) and info["runtime_sha256"] != buildinfo.sha256_file(runtime):
        return "vpcore.dll changed"
    recorded = (info.get("sources") or {}).get("Discord.exe")
    if not recorded or recorded != buildinfo.sha256_file(os.path.join(src_dir, "Discord.exe")):
        return "official Discord.exe changed"
    return None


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


def shortcut_spec(out=DEFAULT_OUT, python=sys.executable):
    """(target, arguments, working dir) for the Start Menu shortcut. Never adds --app-access."""
    if buildinfo.FROZEN:   # the installed Cinder.exe starts itself
        args = "" if os.path.normcase(os.path.abspath(out)) == os.path.normcase(os.path.abspath(DEFAULT_OUT)) \
            else f'--out "{os.path.abspath(out)}"'
        return sys.executable, args, os.path.dirname(sys.executable)
    d = os.path.dirname(python)
    pyw = os.path.join(d, "pythonw.exe")
    target = pyw if os.path.isfile(pyw) else python
    args = f'"{os.path.join(HERE, "cinder.py")}"'
    if os.path.normcase(os.path.abspath(out)) != os.path.normcase(os.path.abspath(DEFAULT_OUT)):
        args += f' --out "{os.path.abspath(out)}"'
    return target, args, REPO


# ---------------------------------------------------------------- side effects

def setup_logging(path=LOG_PATH):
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


MB_OK, MB_YESNO, MB_ICONERROR, MB_ICONWARNING, MB_SETFOREGROUND, IDYES = 0x0, 0x4, 0x10, 0x30, 0x10000, 6


def message_box(text, flags):
    try:
        import ctypes
        return ctypes.windll.user32.MessageBoxW(None, text, "Cinder", flags | MB_SETFOREGROUND)
    except Exception:
        print(text, file=sys.stderr or sys.__stderr__)
        return 0


def start_detached(exe, args=()):
    flags = 0x00000008 | 0x00000200  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    log.info("starting %s %s", exe, " ".join(args))
    subprocess.Popen([exe, *args], cwd=os.path.dirname(exe), creationflags=flags, close_fds=True,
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
                return False, f"patcher dependencies missing ({e}); run: pip install numpy pefile capstone"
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
    lnk = os.path.join(appdata, "Microsoft", "Windows", "Start Menu", "Programs", "Cinder.lnk")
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

def launch(a):
    """Returns process exit code. Never starts a build that check_build rejects."""
    gui = not a.build_only
    cfg = load_config()
    name = pick_build(a.source, cfg)
    if not name:
        msg = f"No Discord Phoenix install found under\n{a.source}\n\nInstall Discord Phoenix first."
        log.error(msg.replace("\n", " "))
        if gui:
            message_box(msg, MB_OK | MB_ICONERROR)
        return 1
    src, dst = os.path.join(a.source, name), os.path.join(a.out, name)
    if a.stock or (is_paused(cfg, name) and not a.gate_only):
        if not a.stock:
            log.info("Cinder is paused for %s until a release supports it: starting stock Discord", name)
        if not a.build_only:
            start_detached(os.path.join(src, "Discord.exe"), a.discord_args)
        return 0
    with_runtime = not a.gate_only
    if a.gate_only:   # Discord with only its access gate opened, in a folder of its own
        dst = os.path.join(a.out, "gate", name)
    phash = buildinfo.patcher_hash()
    check = lambda: check_build(dst, src, runtime=a.runtime, app_access=a.app_access, patcher_hash=phash,
                                with_runtime=with_runtime)
    reason = "--force" if a.force else check()
    log.info("current Phoenix: %s; build %s: %s", name, dst, reason or "up to date")
    if a.app_access:
        log.warning("app-access patch requested (TEMPORARY, test accounts only)")

    if reason:
        gate = {} if with_runtime else {"no_runtime": True}
        job = lambda: run_patcher(a.source, os.path.dirname(dst), name, a.runtime, a.app_access, **gate)
        if gui:
            res = with_progress("Cinder", f"Patching Discord {name.removeprefix('phoenix-')} for Cinder...\n({reason})", job)
        else:
            res = job()
        ok, why = res or (False, "patcher did not finish")
        if ok:
            # Re-check with the same rules: never start something the checker would reject.
            why = check()
            ok = why is None
            why = why and f"new build is not usable: {why}"
        if not ok:
            log.error("build of %s failed: %s", name, why)
            if not gui:
                return 1
            stock = os.path.join(src, "Discord.exe")
            ans = message_box(
                f"Cinder could not patch Discord {name.removeprefix('phoenix-')}.\n\n{why}\n\n"
                f"The modded client was not started. Start stock (unmodded) Discord Phoenix instead?\n\n"
                f"Details: {LOG_PATH}", MB_YESNO | MB_ICONWARNING)
            if ans == IDYES:
                start_detached(stock, a.discord_args)
            return 1
        log.info("built %s", dst)
        prune(os.path.dirname(dst), a.keep, protect=(name,))

    if a.build_only:
        return 0
    start_detached(os.path.join(dst, "Discord.exe"), a.discord_args)
    return 0


WATCH_INTERVAL = 120   # seconds between looks at the Discord folder


def self_command(*args):
    """The command line that runs this launcher again (installed Cinder.exe or cinder.py)."""
    if buildinfo.FROZEN:
        return [sys.executable, *args]
    return [sys.executable, os.path.join(HERE, "cinder.py"), *args]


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
    while True:
        try:
            cfg = load_config()
            reassert_url_handler(cfg)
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
        except Exception:
            log.error("watch: %s", traceback.format_exc())
        time.sleep(a.interval)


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


def reassert_url_handler(cfg, read=_url_read, write=_url_write, home=None):
    """Replace mode (launcher.json url_handler): Discord registers discord:// (command and icon) to
    its own exe whenever it starts, and Cinder's build is a Discord.exe under Cinder\\builds, so the
    handler drifts to that copy (which goes away with the next Discord update or an uninstall). Put
    Cinder's back, but only over a value that points into Cinder's folder: one written by Discord's
    own install stays. Returns the subkeys it rewrote."""
    home = (home or CINDER_HOME).lower()
    done = []
    for sub, want in (("shell\\open\\command", cfg.get("url_handler")), ("DefaultIcon", cfg.get("url_icon"))):
        if not isinstance(want, str) or not want:
            continue
        try:
            now = read(sub)
            if now and now != want and home in now.lower():
                write(sub, want)
                done.append(sub)
        except OSError as e:
            log.warning("discord:// %s: %s", sub, e)
    if done:
        log.info("discord:// pointed at a Cinder build again: set back to %s", cfg.get("url_handler"))
    return done


def config_app_access(cfg):
    """launcher.json's app_access as update.build takes it: "auto" (where ported) or False."""
    return "auto" if cfg.get("app_access") is True else False


def run_check_update(script):
    """install.ps1 -CheckUpdate -Gui: asks with a window when no Cinder release supports the new build."""
    if not os.path.isfile(script):
        log.info("watch: %s is gone; not checking Discord updates", script)
        return
    cmd = ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-CheckUpdate", "-Gui"]
    log.info("watch: %s", " ".join(cmd))
    try:
        rc = subprocess.call(cmd, creationflags=0x08000000, stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3600)
        log.info("watch: update check exited %d", rc)
    except (OSError, subprocess.SubprocessError) as e:
        log.error("watch: update check failed: %s", e)


def parse_args(argv):
    argv = list(argv)
    extra = []
    if "--" in argv:
        i = argv.index("--")
        argv, extra = argv[:i], argv[i + 1:]
    ap = argparse.ArgumentParser(prog="cinder", description="Start Discord Phoenix with Cinder.")
    cfg = load_config()
    source = cfg.get("source") if isinstance(cfg.get("source"), str) and cfg.get("source") else buildinfo.DEFAULT_SOURCE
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


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if argv and argv[0] == "--expand-brotli":
        return expand_brotli_cli(argv[1:])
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
        with single_instance(os.path.join(CINDER_HOME, "launcher.lock")):
            return launch(a)
    except Exception as e:
        log.error("launcher crashed:\n%s", traceback.format_exc())
        if not a.build_only:
            message_box(f"Cinder launcher error:\n\n{type(e).__name__}: {e}\n\nDetails: {LOG_PATH}", MB_OK | MB_ICONERROR)
        return 1


if __name__ == "__main__":
    sys.exit(main())
