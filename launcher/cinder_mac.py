"""Cinder launcher for macOS: start Discord Phoenix with Cinder, rebuilding after Discord updates.

Where Discord keeps Phoenix on a Mac: /Applications/Discord.app is only the small Electron host
(the "launcher"); the Phoenix app itself is installed per user, like on Windows, as
  ~/Library/Application Support/discord/phoenix-<ver>/Discord.app
with install-state/phoenix.toml naming the current one. Phoenix running from there ("integrated")
updates itself by installing phoenix-<new> next to the old folder. A copy anywhere else runs
"standalone": its updater is off ("updater: selected none") and it keeps its data in
~/Library/Application Support/libdiscord, never touching the official install.

1. Pick the current official Phoenix (read only: never modified, re-signed or written into).
2. If ~/Library/Application Support/Cinder/builds/phoenix-<ver> is missing, failed or stale
   (official binary, libcinder.dylib or the map finders changed), rebuild it:
   APFS clone of Discord.app, ad-hoc re-sign (no hardened runtime, no entitlements, so
   DYLD_INSERT_LIBRARIES works), quarantine stripped, libcinder.dylib + vp-symbols.json beside
   the copy. The symbols come from a signed patch map when one fits, else from a scan (signed_map).
   Built as phoenix-<ver>.partial and renamed when complete. The newest 2 are kept.
3. Start the copy with `open -n --env DYLD_INSERT_LIBRARIES=...` (LaunchServices: Dock icon and
   notifications work) and exit. If a copy already runs, it is brought to the front instead (and
   gets the discord:// URL Cinder was opened with). The copy's Info.plist also carries
   LSEnvironment DYLD_INSERT_LIBRARIES, so any LaunchServices start of it runs with Cinder.

"Open Cinder when Discord opens" (mac_takeover.py): `--takeover on|off|status` and the LaunchAgent
entry point `--redirect-watch`. Start Cinder with Option held (or `--stock`) for stock Discord.

If the symbol map lacks what the runtime needs to run safely (the crash-report gate, the
gateway), the patched copy is NOT started: a dialog offers stock Discord instead. If macOS privacy
protection blocks the reads, it says how to allow Cinder, waits for that and goes on by itself.
Details go to ~/Library/Application Support/Cinder/launcher.log.

Usage:
  python3 launcher/cinder_mac.py [--source DIR] [--out DIR] [--force] [--build-only] [--stock]
                                 [discord://URL..] [-- discord args]
  python3 launcher/cinder_mac.py --build-only --map-file FILE | --no-map-file     (own_map.py)
  python3 launcher/cinder_mac.py --doctor [--share]
  python3 launcher/cinder_mac.py --takeover on|off|status [--app CINDER.app]
  python3 launcher/cinder_mac.py --redirect-watch [--app CINDER.app] [--source DIR]
Environment variables named CINDER_* are passed on to Discord (for tests, e.g.
CINDER_REST_GET_ONLY=1); nothing is set by default.
"""
import argparse, contextlib, hashlib, json, logging, os, plistlib, re, shutil
import subprocess, sys, time, traceback

FROZEN = bool(getattr(sys, "frozen", False))
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
PATCHER_DIR = os.path.join(sys._MEIPASS, "patcher") if FROZEN else os.path.join(REPO, "patcher")
if not FROZEN:
    sys.path.insert(0, os.path.join(REPO, "patcher"))
import buildinfo  # noqa: E402  (light: no numpy)
import cinder_symbols  # noqa: E402  (plain data)
import progress_text  # noqa: E402  (plain data: what the progress window says)
import mac_takeover as takeover  # noqa: E402  (Open Cinder when Discord opens)
import own_map  # noqa: E402  (a patch map the user chose from a file)

HOME = os.path.expanduser("~")
DEFAULT_SOURCE = os.path.join(HOME, "Library", "Application Support", "discord")
STOCK_HOSTS = ("/Applications/Discord.app", os.path.join(HOME, "Applications", "Discord.app"))
CINDER_HOME = os.path.join(HOME, "Library", "Application Support", "Cinder")
DEFAULT_OUT = os.path.join(CINDER_HOME, "builds")
OWN_MAP_PATH = os.path.join(CINDER_HOME, "own-map.json")   # own_map.save; the installer reads it too
MAPS_DIR = os.path.join(CINDER_HOME, "maps")   # signed patch maps from the server, kept for the next build
LOG_PATH = os.path.join(CINDER_HOME, "launcher.log")
REDIRECT_LOG = os.path.join(CINDER_HOME, "redirect.log")   # the redirect watcher (LaunchAgent)
PROGRESS_PATH = os.path.join(CINDER_HOME, "progress.txt")   # "<percent>\t<text>", read by the installer
DETAIL_PATH = os.path.join(CINDER_HOME, progress_text.DETAIL_FILE)   # per-function records, for install.sh
RESULT_PATH = os.path.join(CINDER_HOME, "build-result.txt")  # "<ok|failed|blocked|nodiscord>\t<text>", same
SAVED_STATE = os.path.join(HOME, "Library", "Saved Application State", "com.hnc.Discord.savedState")
if FROZEN:   # Cinder.app/Contents/MacOS/Cinder; the runtime and the UI helper ship in the bundle
    CONTENTS = os.path.dirname(os.path.dirname(sys.executable))
    DEFAULT_RUNTIME = os.path.join(CONTENTS, "Resources", "libcinder.dylib")
    UI_HELPER = os.path.join(CONTENTS, "MacOS", "CinderUI")
else:
    DEFAULT_RUNTIME = os.path.join(REPO, "runtime", "out", "mac", "libcinder.dylib")
    UI_HELPER = os.path.join(REPO, "installer", "out", "mac", "CinderUI")

APP = "Discord.app"
BINARY = os.path.join("Contents", "MacOS", "Discord")
KEEP = 2
# The map finders: a change to any of them makes every build stale. mac_ui_symbols is optional.
MAP_FILES = buildinfo.MAC_FINDERS
# What decides whether a signed patch map is good: a change makes the builds from one stale (a map may be revoked).
MAP_RULES = ("mapapply.py", "map_pubkey.py", "ed25519.py")
# Bump when the build steps below change in a way old builds lack.
BUILD_RECIPE = 2   # 2: LSEnvironment in the copy's Info.plist
# Without these the runtime cannot run safely (crash reports would stay on) or does nothing: the
# symbols declared required on mac (patcher/cinder_symbols.py).
REQUIRED = tuple(cinder_symbols.required("m"))

log = logging.getLogger("cinder")


class Blocked(Exception):
    """macOS refuses to let this app read Discord's folder (privacy: "data from other apps")."""


# Same wording as installer/mac/CinderInstaller.swift (blockedText). macOS 27 never prompts for this
# (Apple's XProtect app-protection rules cover Discord's folder; tccd logs "does not allow
# prompting; recording denied"). The denied attempt lists Cinder under Files & Folders, with a
# switch for Discord's data; Full Disk Access covers it too.
BLOCKED_TEXT = ("macOS needs your OK before Cinder can read Discord.\n\nClick Open Settings, then turn on "
                "Discord under Cinder. Not listed? Drag Cinder from the Finder window (Applications in your "
                "home folder) into Full Disk Access.\n\nCinder goes on by itself.")
PRIVACY_URL = "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_FilesAndFolders"
WAIT_TEXT = "Waiting for your OK in System Settings"
WAIT_CANCEL_PATH = os.path.join(CINDER_HOME, "wait-cancel")   # the installer writes it to stop the wait
WAIT_SECONDS = 600
# install/install.sh: "paused" holds the Discord build (a.b.c) Cinder waits for a release to support
# on its first line (stock Discord starts for it meanwhile); it is the only record of a pause (install.sh
# read_paused). install.sh is its saved copy, run with --check-update when a Discord build appears that
# Cinder has not built yet.
PAUSED_PATH = os.path.join(CINDER_HOME, "paused")
INSTALL_SH = os.path.join(CINDER_HOME, "install.sh")


def paused_build(path=None):
    with open(path or PAUSED_PATH, encoding="utf-8") as f:
        v = f.readline().strip()   # Linux writes the binary's stat on line 2
    return buildinfo.folder_name(v) if v else None


def is_paused(name, path=None):
    try:
        return name is not None and paused_build(path) == name
    except OSError:
        return False


def check_update(script=None, runner=subprocess.run):
    """install.sh --check-update --gui: when no Cinder release supports the new Discord build it asks
    (a dialog) whether to pause Cinder, skip the update or uninstall. Best effort."""
    script = script or INSTALL_SH
    if not os.path.isfile(script) or os.environ.get("CINDERLAUNCH_CHECKED"):
        return
    log.info("new Discord build: %s --check-update --gui", script)
    try:
        r = runner(["/bin/sh", script, "--check-update", "--gui"], stdin=subprocess.DEVNULL,
                   capture_output=True, text=True, timeout=3600,
                   env=dict(os.environ, CINDERLAUNCH_CHECKED="1"))
        for line in (r.stdout + r.stderr).splitlines()[-20:]:
            log.info("check-update: %s", line)
    except (OSError, subprocess.SubprocessError) as e:
        log.error("check-update failed: %s", e)
BLOCKED_EXIT = 3


def report_result(code, text=""):
    """For the installer: how the last --build-only run ended."""
    with contextlib.suppress(OSError):
        os.makedirs(CINDER_HOME, exist_ok=True)
        with open(RESULT_PATH, "w", encoding="utf-8") as f:
            f.write(f"{code}\t{text}")


def report_progress(pct, text):
    """Best effort: a missed update only means the installer shows the previous step a bit longer."""
    try:
        tmp = PROGRESS_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(f"{int(pct)}\t{text}")
        os.replace(tmp, PROGRESS_PATH)
    except OSError:
        pass


# ---------------------------------------------------------------- decisions (unit tested)

def plist_version(app):
    try:
        with open(os.path.join(app, "Contents", "Info.plist"), "rb") as f:
            return str(plistlib.load(f).get("CFBundleShortVersionString") or "")
    except (OSError, ValueError, plistlib.InvalidFileException):
        return ""


def find_source(source=DEFAULT_SOURCE, standalone=STOCK_HOSTS):
    """(folder name 'phoenix-<ver>', path of its Discord.app), or (None, None).

    Discord's own layout first (install-state's current build when complete, else the newest).
    Failing that, a standalone Phoenix Discord.app (version 2 or later; the 0.0.x Electron host
    is not Phoenix). Raises Blocked when macOS privacy protection refuses the reads (stat still
    works there, listing and reading do not)."""
    vs = []
    try:
        names = os.listdir(source)
    except PermissionError as e:
        raise Blocked(str(e))
    except OSError:
        names = []
    for name in names:
        v = buildinfo.parse_version(name)
        if v and os.path.isfile(os.path.join(source, name, APP, BINARY)):
            vs.append((v, name))
    if vs:
        vs.sort()
        names = {n for _, n in vs}
        try:
            with open(os.path.join(source, "install-state", "phoenix.toml"), "rb"):
                pass
        except PermissionError as e:
            raise Blocked(str(e))
        except OSError:
            pass
        c = buildinfo.committed_version(source)
        name = buildinfo.folder_name(c) if c and buildinfo.folder_name(c) in names else vs[-1][1]
        return name, os.path.join(source, name, APP)
    for app in standalone:
        ver = plist_version(app)
        v = buildinfo.parse_version("phoenix-" + ver)
        if v and v[0] >= 2 and os.path.isfile(os.path.join(app, BINARY)):
            return "phoenix-" + ver, app
    return None, None


def rules_hash(root=PATCHER_DIR):
    """One hash over MAP_RULES, for the builds that come from a patch map."""
    return buildinfo.patcher_hash(root, MAP_RULES)


def map_hash(root=PATCHER_DIR):
    """One hash over the map finders (and the build recipe): a change means builds are stale."""
    h = hashlib.sha256(f"recipe {BUILD_RECIPE}\0".encode())
    for name in MAP_FILES:
        p = os.path.join(root, name)
        if os.path.isfile(p):
            h.update(name.encode() + b"\0")
            with open(p, "rb") as f:
                h.update(f.read())
    return h.hexdigest()


def check_build(build_dir, src_app, *, runtime, patcher_hash, own_sha=None):
    """None if build_dir is a usable, current build of src_app; else why it must be rebuilt.
    own_sha: the SHA-256 of the user's own patch map it must come from, None for a normal build."""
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
    if info.get("version") != os.path.basename(build_dir):
        return f"build.json is for {info.get('version')}"
    for f in (os.path.join(APP, BINARY), "libcinder.dylib", "vp-symbols.json"):
        if not os.path.isfile(os.path.join(build_dir, f)):
            return f"{f} missing from build"
    if info.get("patcher_sha256") != patcher_hash:
        return "symbol finders changed"
    if info.get("own_map") != own_sha:
        return "another patch map is to be used"
    if (info.get("patch_map") or own_sha) and info.get("map_rules_sha256") != rules_hash():
        return "what Cinder accepts as a patch map changed"
    if os.path.isfile(runtime) and info.get("runtime_sha256") != buildinfo.sha256_file(runtime):
        return "libcinder.dylib changed"
    if info.get("source") != src_app:
        return "official Discord moved"
    if info.get("source_sha256") != buildinfo.sha256_file(os.path.join(src_app, BINARY)):
        return "official Discord binary changed"
    return None


def builds_to_prune(out, keep=KEEP, protect=()):
    """Folders under out to delete: all but the newest `keep` builds, plus leftovers
    (phoenix-<ver>.partial / .old-<n>). Only folders with our build.json count as builds."""
    try:
        names = os.listdir(out)
    except OSError:
        return []
    leftover = re.compile(r"phoenix-\d+\.\d+\.\d+\.(partial|old-\d+)")
    builds, junk, protected = [], [], 0
    for name in names:
        path = os.path.join(out, name)
        if not os.path.isdir(path):
            continue
        is_build = buildinfo.parse_version(name) and os.path.isfile(os.path.join(path, "build.json"))
        if name in protect:
            protected += bool(is_build)
            continue
        if leftover.fullmatch(name):
            junk.append(path)
        elif is_build:
            builds.append((buildinfo.parse_version(name), path))
    builds.sort(reverse=True)
    return [p for _, p in builds[max(keep - protected, 0):]] + sorted(junk)


def missing_required(symbols):
    return [n for n in REQUIRED if n not in symbols]


def expected_symbol_names():
    """What the scan looks for: mac_symbols' finders and mac_ui_symbols' (when present)."""
    import mac_symbols
    names = mac_symbols.symbol_names()
    try:
        import mac_ui_symbols
        names += [n for n in mac_ui_symbols.SYMBOLS if n not in names]
    except ImportError:
        pass
    return names


def report_scan(report, symbols, problems):
    """The mac finders return the whole map at once: each function found or not goes to the
    report (install.sh's list, the log) afterwards. Returns build.json's "scan"."""
    for name in expected_symbol_names() + sorted(symbols):
        v = symbols.get(name)
        if isinstance(v, dict) and "rva" in v:
            report.hit(name, int(v["rva"]))
    why = {}
    for p in problems:
        n, _, rest = str(p).partition(": ")
        why.setdefault(n, rest)
    for name in expected_symbol_names():
        if name not in symbols and not name.startswith("crash_reports_gate_branch_"):
            report.miss(name, why.get(name, "not found"), optional=name not in REQUIRED)
    for name in REQUIRED:
        if name not in symbols:
            report.miss(name, why.get(name, "not found"), optional=False)
    # the count is what was found or missed: crash_reports_gate_branch_N exist in some builds only
    report.total = len(report.found) + len(report.missing)
    return report.done()


def can_read(path, runner=subprocess.run):
    """True if a NEW process of this app may list `path`. A short-lived child, not os.listdir here:
    the child is attributed to Cinder too, and a fresh process sees a permission given after this
    one started (a running process may keep the old answer)."""
    try:
        return runner(["/bin/ls", path], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                      stderr=subprocess.DEVNULL).returncode == 0
    except OSError:
        return False


def wait_for_access(probe, *, stop=lambda: False, interval=2.0, timeout=WAIT_SECONDS,
                    sleep=None, clock=None):
    """Poll probe() every `interval` s. True once it passes; False on stop() or after `timeout` s."""
    sleep, clock = sleep or time.sleep, clock or time.monotonic
    end = clock() + timeout
    while True:
        if probe():
            return True
        if stop() or clock() >= end:
            return False
        sleep(interval)


def relaunch_command(argv, frozen=FROZEN, exe=sys.executable, script=os.path.abspath(__file__)):
    """This launcher again, as a new process (it then sees the new permission)."""
    return [exe, *argv] if frozen else [exe, script, *argv]


def launch_command(app, dylib, env, discord_args=(), urls=()):
    """The `open` command that starts the patched copy. Only CINDER_* variables are passed on.
    discord:// URLs go last, as Phoenix's positional argument."""
    cmd = ["/usr/bin/open", "-n", "--env", f"DYLD_INSERT_LIBRARIES={dylib}"]
    for k in sorted(env):
        if k.startswith("CINDER_"):
            cmd += ["--env", f"{k}={env[k]}"]
    return cmd + [app, "--args", "-ApplePersistenceIgnoreState", "YES", *discord_args, *urls]


def activate_command(app, urls=()):
    """A copy already runs: bring it to the front, and hand it the URLs (LaunchServices sends them
    to the running instance of that app; no second instance)."""
    return ["/usr/bin/open", "-a", app, *urls]


def copy_environment(info, dylib):
    """The copy's Info.plist with LSEnvironment DYLD_INSERT_LIBRARIES: LaunchServices sets it on
    every start of the copy (a kept Dock tile, a notification), not only on Cinder's."""
    info = dict(info)
    env = dict(info.get("LSEnvironment") or {})
    env["DYLD_INSERT_LIBRARIES"] = dylib
    info["LSEnvironment"] = env
    return info


def app_of(binary):
    """.../X.app/Contents/MacOS/Discord -> .../X.app"""
    suffix = "/Contents/MacOS/Discord"
    return binary[:-len(suffix)] if binary.endswith(suffix) else None


# ---------------------------------------------------------------- side effects

def setup_logging(path=LOG_PATH):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    log.setLevel(logging.INFO)
    if sys.stderr is not None and sys.stderr.isatty():
        log.addHandler(logging.StreamHandler(sys.stderr))
    buildinfo.log_to(log, *os.path.split(path))


@contextlib.contextmanager
def single_instance(path, timeout=900):
    """Serialise launchers (a second start while building waits, then just starts)."""
    import fcntl
    os.makedirs(os.path.dirname(path), exist_ok=True)
    f = open(path, "a+")
    deadline = time.monotonic() + timeout
    while True:
        try:
            fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            break
        except OSError:
            if time.monotonic() > deadline:
                f.close()
                raise TimeoutError("another Cinder launcher is still running")
            time.sleep(0.5)
    try:
        yield
    finally:
        f.close()


def run(cmd, **kw):
    log.info("run: %s", " ".join(cmd))
    r = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True, **kw)
    for line in (r.stdout + r.stderr).splitlines()[:20]:
        log.info("  %s", line)
    return r


def ask(text, ok=None, cancel=None, error=False):
    """A dialog. With `ok` and `cancel`: True if the user picked `ok`. Never raises."""
    buttons = [b for b in (ok or "OK", cancel) if b]
    try:
        if os.access(UI_HELPER, os.X_OK):
            cmd = [UI_HELPER, "--alert", "--text", text, "--ok", buttons[0]]
            if cancel:
                cmd += ["--cancel", cancel]
            if error:
                cmd += ["--error"]
            return subprocess.run(cmd, stdin=subprocess.DEVNULL).returncode == 0
        script = ('on run argv\n display dialog (item 1 of argv) with title "Cinder" buttons '
                  + ("{(item 3 of argv), (item 2 of argv)}" if cancel else "{(item 2 of argv)}")
                  + " default button (item 2 of argv)" + (" with icon caution" if error else "")
                  + "\n return button returned of result\nend run")
        r = subprocess.run(["/usr/bin/osascript", "-e", script, text, buttons[0], *(buttons[1:])],
                           stdin=subprocess.DEVNULL, capture_output=True, text=True)
        return r.returncode == 0 and r.stdout.strip() == buttons[0]
    except Exception:
        print(text, file=sys.stderr or sys.__stderr__)
        return False


def with_progress(text, fn):
    """Run fn() while the Cinder UI helper shows a progress window (it reads progress.txt)."""
    with contextlib.suppress(OSError):
        os.remove(PROGRESS_PATH)
    ui = None
    if os.access(UI_HELPER, os.X_OK):
        with contextlib.suppress(OSError):
            ui = subprocess.Popen([UI_HELPER, "--progress", "--pid", str(os.getpid()), "--text", text],
                                  stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        return fn()
    finally:
        if ui:
            ui.terminate()


def clone_tree(src, dst):
    """APFS clone (copy-on-write: instant, no extra space) when possible, else a real copy."""
    if run(["/bin/cp", "-cR", src, dst]).returncode == 0:
        return "clone"
    shutil.rmtree(dst, ignore_errors=True)
    r = run(["/usr/bin/ditto", src, dst])
    if r.returncode != 0:
        raise RuntimeError(f"could not copy Discord.app: {r.stderr.strip()[:300]}")
    return "copy"


def build_symbol_map(app, progress=None, on_found=None):
    """(map dict, problems). mac_ui_symbols (UI finders, optional) is merged when present.
    progress(done, total, name), if given, is called before each symbol is looked up, counting
    over both finders."""
    import mac_symbols
    try:
        import mac_ui_symbols
    except ImportError:
        mac_ui_symbols = None
    n_ui = len(getattr(mac_ui_symbols, "SYMBOLS", None) or ())
    n_core = [0]

    def core(i, n, name):
        n_core[0] = n
        progress(i, n + n_ui, name)

    def ui(i, n, name):
        progress(n_core[0] + i, n_core[0] + n, name)
    kw = {"on_found": on_found} if on_found else {}
    m, problems = mac_symbols.build_map(app, progress=core, **kw) if progress else mac_symbols.build_map(app, **kw)
    if mac_ui_symbols is None:
        return m, problems
    try:
        fn = getattr(mac_ui_symbols, "build_map", None)
        res = (fn(app, progress=ui) if progress else fn(app)) if fn else None
        extra, more = (res if isinstance(res, tuple) else (res, []))
        extra = extra or {}
        syms = extra.get("symbols", extra) if isinstance(extra, dict) else {}
        img = None
        for name, v in syms.items():
            if name in m["symbols"] or name in ("version", "fields"):
                continue
            if isinstance(v, int):   # a bare rva: add the head bytes the runtime checks
                if img is None:
                    import macho
                    img = macho.MachOImage(os.path.join(app, BINARY))
                off = img.rva_to_off(v)
                v = {"rva": int(v), "head": bytes(img.data[off:off + mac_symbols.HEAD]).hex()}
            if isinstance(v, dict) and "rva" in v and "head" in v:
                m["symbols"][name] = v
        if isinstance(extra, dict) and isinstance(extra.get("fields"), dict):
            for k, v in extra["fields"].items():
                m["fields"].setdefault(k, v)
        problems += [f"ui: {p}" for p in (more or [])]
    except Exception as e:   # the UI map is extra: never let it break the build
        log.error("mac_ui_symbols failed:\n%s", traceback.format_exc())
        problems.append(f"ui map failed: {type(e).__name__}: {e}")
    return m, problems


def signed_map(name, exe_sha, **kw):
    """(map, where, SHA-256 of its file) for the signed patch map that fits this Discord program, else
    (None, None, None): then Cinder scans. Checked as on Windows and Linux (mapapply.find_map). A Mac map must
    also come from the finders this Cinder has: made by others it could know less than the scan finds. The log
    says why a map was passed over. kw: for find_map (tests)."""
    import mapapply
    expect = {"build": name.split("-", 1)[1], "platform": "osx", "arch": "arm64", "channel": "stable"}
    program = "/".join((APP, *BINARY.split(os.sep)))

    def accept(m):
        if {rel: h.get("stock_sha256") for rel, h in m["files"].items()} != {program: exe_sha}:
            raise mapapply.MapError(f"not for this Discord program (sha256 {exe_sha[:12]})")
        if m.get("edits"):
            raise mapapply.MapError("a Mac map changes no files")
        theirs, ours = buildinfo.map_finders(m), buildinfo.mac_finders_hash(PATCHER_DIR)
        if theirs != ours:
            raise mapapply.MapError("made by other Mac finders than this Cinder's, so it may lack something ("
                                    f"{theirs[:12] if theirs else 'it does not say which'}, here {ours[:12]})")
        miss = missing_required(m["symbols"])
        if miss:
            raise mapapply.MapError(f"it lacks {', '.join(miss)}")
        try:                             # here, where a fault means the next map or a scan, and no failed build
            map_symbols(m, "", "")
        except Exception as e:
            raise mapapply.MapError(f"its symbols can't be read ({type(e).__name__}: {e})") from None
    try:
        m, where, why = mapapply.find_map(expect, [MAPS_DIR], accept=accept, hosted=True, cache_dir=MAPS_DIR, **kw)
    except Exception as e:   # whatever is wrong with maps: the scan needs none
        log.error("looking for a signed patch map failed:\n%s", traceback.format_exc())
        m, where, why = None, None, [f"{type(e).__name__}: {e}"]
    for w in why:
        log.info("signed patch map passed over: %s", w)
    if m is None:
        return None, None, None
    return m, where, map_file_sha(m, where)


def map_file_sha(m, where):
    """The SHA-256 of the file a map came from. A map from the server is read from the copy in MAPS_DIR; when
    that isn't there, it is the hash of what the signature covers."""
    import mapapply
    for path in (where, os.path.join(MAPS_DIR, mapapply.map_name(m["discord"]))):
        with contextlib.suppress(OSError, ValueError):
            with open(path, "rb") as f:
                raw = f.read()
            if json.loads(raw) == m:
                return hashlib.sha256(raw).hexdigest()
    return hashlib.sha256(mapapply.signing_bytes(m)).hexdigest()


def scan_symbols(app):
    """(symbol map, problems, build.json's "scan"): Cinder's own search through Discord's program."""
    report = progress_text.ScanReport(DETAIL_PATH, log=lambda line: log.info("scan: %s", line))
    report_progress(45, report.start(expected_symbol_names()))
    m, problems = build_symbol_map(
        app, lambda i, n, sym: (report.look(i, n, sym),
                                report_progress(45 + 40 * i // max(n, 1), progress_text.locating(sym, i, n))),
        on_found=report.hit)
    for p in problems:
        log.info("map: %s", p)
    return m, problems, report_scan(report, m["symbols"], problems)


def map_symbols(m, where, sha):
    """(symbol map, what build.json says about it) from a patch map, instead of a scan."""
    import mapapply
    version = "mac-" + m["discord"]["build"]     # as the scan calls it (mac_symbols.version_of)
    record = mapapply.build_record(m, where)["patch_map"]
    return mapapply.symbol_map(m, version), {"patch_map": {**record, "sha256": sha}, "map_rules_sha256": rules_hash()}


def own_symbols(own):
    """map_symbols for the user's own map. The runtime puts "own_map" into its log and the settings."""
    import mapapply
    return ({**mapapply.symbol_map(own.m, "mac-" + own.version), "own_map": own.sha256},
            {"own_map": own.sha256, "map_rules_sha256": rules_hash()})


def drop_own_map():
    """Takes the kept patch map of the user's own out. Returns whether it is gone; a fault never stops a start."""
    try:
        os.remove(OWN_MAP_PATH)
        log.info("your own patch map was taken out")
    except FileNotFoundError:
        pass
    except OSError as e:
        log.error("%s can't be removed: %s", OWN_MAP_PATH, e)
        return False
    return True


def choose_own_map(a, name, src_app):
    """(the user's own patch map to use, or None for normal; whether the kept one is to go). --map-file: the
    chosen file, which raises own_map.Refused when it can't be used. Otherwise the one that was kept."""
    version, program = name.split("-", 1)[1], os.path.join(src_app, BINARY)
    if a.map_file:
        report_progress(1, "Checking your patch map")
        own = own_map.check(own_map.same(own_map.read(a.map_file), a.map_sha256), version, buildinfo.sha256_file(program), program, REQUIRED)
        log.info("your own patch map fits: %s, sha256 %s (experimental, not signed)", a.map_file, own.sha256)
        _, where, sha = signed_map(name, own.program_sha256)
        if where:
            log.info("it is used instead of the signed patch map %s, sha256 %s", where, sha)
        return own._replace(replaces=where), False
    try:
        return own_map.kept(OWN_MAP_PATH, version, lambda: buildinfo.sha256_file(program)), False
    except own_map.Refused as e:
        log.warning("your own patch map isn't used any more, Cinder goes back to normal: %s", e)
        return None, True


def symbols_from(build_dir):
    """For the log: where the symbols of this build come from."""
    with contextlib.suppress(OSError, ValueError, AttributeError, TypeError):
        with open(os.path.join(build_dir, "build.json"), encoding="utf-8") as f:
            info = json.load(f)
        if info.get("own_map"):
            return f"your own patch map (experimental, not signed), sha256 {info['own_map']}"
        if info.get("patch_map"):
            return f"the signed patch map {info['patch_map']['from']}, sha256 {info['patch_map']['sha256']}"
    return "Cinder's own scan"


def build(name, src_app, out, runtime, phash, own=None):
    """Builds out/<name> atomically. Returns (ok, short reason). Never raises.
    own: the user's own patch map (own_map.check has passed it): then there is no signed map and no scan."""
    final = os.path.join(out, name)
    partial = final + ".partial"
    try:
        if not os.path.isfile(runtime):
            return False, f"libcinder.dylib missing ({runtime})"
        os.makedirs(out, exist_ok=True)
        shutil.rmtree(partial, ignore_errors=True)
        os.makedirs(partial)
        app = os.path.join(partial, APP)
        report_progress(3, "Copying Discord (the original stays untouched)")
        how = clone_tree(src_app, app)
        report_progress(15, "Clearing the copy's downloaded-file warning")
        run(["/usr/bin/xattr", "-dr", "com.apple.quarantine", app])
        # Of the copy, before anything changes it: Discord may update the original meanwhile.
        exe_sha = buildinfo.sha256_file(os.path.join(app, BINARY))
        # LaunchServices starts of the copy load Cinder too (the path is the final one, after the rename).
        report_progress(17, "Telling the copy to load Cinder when it starts")
        plist = os.path.join(app, "Contents", "Info.plist")
        with open(plist, "rb") as f:
            raw = f.read()
        fmt = plistlib.FMT_BINARY if raw.startswith(b"bplist") else plistlib.FMT_XML
        with open(plist, "wb") as f:
            plistlib.dump(copy_environment(plistlib.loads(raw), os.path.join(final, "libcinder.dylib")), f, fmt=fmt)
        report_progress(20, "Re-signing Discord so macOS accepts it")
        # Ad-hoc signature, no --options runtime and no entitlements: the official restricted
        # entitlements (team id, keychain groups) cannot be kept without Discord's certificate,
        # and without the hardened runtime dyld honours DYLD_INSERT_LIBRARIES.
        r = run(["/usr/bin/codesign", "--force", "--deep", "--sign", "-", app])
        if r.returncode != 0:
            return False, f"codesign failed: {(r.stderr or r.stdout).strip()[:300]}"
        if own and own.program_sha256 != exe_sha:
            return False, "Discord changed while Cinder was working. Try again"
        report_progress(40, "Reading your patch map" if own else "Looking for a signed patch map for this Discord")
        pm, where, sha = (None, None, None) if own else signed_map(name, exe_sha)
        if own:
            m, record = own_symbols(own)
            problems, scan = [f"{n}: not in the patch map" for n in own.m["missing"]], None
            progress_text.ScanReport(DETAIL_PATH)
            log.info("symbols: from your own patch map (experimental, not signed), sha256 %s; no scan", own.sha256)
        elif pm is not None:
            m, record = map_symbols(pm, where, sha)
            problems, scan = [f"{n}: not in the patch map" for n in pm.get("missing") or []], None
            progress_text.ScanReport(DETAIL_PATH)      # (empties the last scan's list)
            log.info("symbols: from the signed patch map %s (%s), sha256 %s; no scan", where, pm["status"], sha)
        else:
            m, problems, scan = scan_symbols(app)
            record = {}
            log.info("symbols: from Cinder's own scan, no patch map")
        miss = missing_required(m["symbols"])
        if miss:
            return False, ("this Discord version is not supported yet: could not find "
                           + ", ".join(miss))
        report_progress(85, "Saving the list of functions Cinder found")
        with open(os.path.join(partial, "vp-symbols.json"), "w") as f:
            json.dump(m, f, indent=2)
        report_progress(88, "Adding Cinder next to Discord (libcinder.dylib)")
        shutil.copy2(runtime, os.path.join(partial, "libcinder.dylib"))
        info = {"version": name, "status": "ok", "source": src_app,
                "source_version": plist_version(src_app),
                "source_sha256": exe_sha,
                "runtime_sha256": buildinfo.sha256_file(runtime), "patcher_sha256": phash,
                "copy": how, "symbols": len(m["symbols"]), "map_problems": problems, "scan": scan, **record,
                "built": time.strftime("%Y-%m-%dT%H:%M:%S")}
        report_progress(92, "Saving the build details")
        with open(os.path.join(partial, "build.json"), "w") as f:
            json.dump(info, f, indent=2)
        report_progress(95, "Switching to the new build")
        if os.path.exists(final):
            old = f"{final}.old-{int(time.time())}"
            os.rename(final, old)
            shutil.rmtree(old, ignore_errors=True)
        os.rename(partial, final)
        report_progress(98, "Telling macOS about the new build")
        run([takeover.LSREGISTER, "-f", os.path.join(final, APP)])   # LaunchServices reads the new Info.plist
        log.info("built %s (%s, %d symbols, %d map problems)", final, how, len(m["symbols"]), len(problems))
        report_progress(100, "Done")
        return True, ""
    except Exception as e:
        log.error("build crashed:\n%s", traceback.format_exc())
        return False, f"{type(e).__name__}: {e}"
    finally:
        if os.path.exists(partial):
            shutil.rmtree(partial, ignore_errors=True)


def prune(out, keep, protect):
    for path in builds_to_prune(out, keep, protect):
        log.info("removing old build %s", path)
        shutil.rmtree(path, ignore_errors=True)


def running_copy_list(out):
    """[(pid, binary path)] of patched Discord processes (any build under `out`) owned by this user."""
    prefix = os.path.realpath(out) + "/"
    r = subprocess.run(["/bin/ps", "-axo", "pid=,uid=,comm="], capture_output=True, text=True)
    found = []
    for line in r.stdout.splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) == 3 and parts[1] == str(os.getuid()) and parts[2].startswith(prefix) \
                and parts[2].endswith("/" + BINARY):
            found.append((int(parts[0]), parts[2]))
    return found


def start_patched(build_dir, discord_args, urls=()):
    app = os.path.join(build_dir, APP)
    dylib = os.path.join(build_dir, "libcinder.dylib")
    running = running_copy_list(os.path.dirname(build_dir))
    if running:
        # One Discord: the copy that runs comes to the front (no second instance).
        cmd = activate_command(app_of(running[0][1]) or app, urls)
    else:
        # Window state from an earlier run: Phoenix restores it badly when started this way.
        shutil.rmtree(SAVED_STATE, ignore_errors=True)
        cmd = launch_command(app, dylib, os.environ, discord_args, urls)
    r = run(cmd)
    if r.returncode != 0:
        raise RuntimeError(f"open failed: {(r.stderr or r.stdout).strip()[:300]}")


def start_stock(urls=()):
    """Stock Discord, on purpose: the redirect watcher lets this start through."""
    host = next((a for a in STOCK_HOSTS if os.path.isdir(a)), None)
    if host:
        takeover.allow_stock()
        run(["/usr/bin/open", "-a", host, *urls] if urls else ["/usr/bin/open", host])


# ---------------------------------------------------------------- main flow

def launch(a):
    """Returns the process exit code. Never starts a build that check_build rejects."""
    try:
        return launch_checked(a)
    except Blocked as e:
        # Not "Discord is missing": the folder is there, macOS refuses the reads. Only the user can
        # allow it (System Settings); Cinder does not work around the protection. main() waits for it.
        log.error("blocked by macOS privacy protection: %s", e)
        report_result("blocked", BLOCKED_TEXT)
        report_progress(0, WAIT_TEXT)
        return BLOCKED_EXIT


def open_settings():
    """The Files & Folders pane, and Cinder.app selected in Finder (to drag into Full Disk Access)."""
    if FROZEN:
        run(["/usr/bin/open", "-R", os.path.dirname(CONTENTS)])
    run(["/usr/bin/open", PRIVACY_URL])   # last, so Settings is in front


def wait_blocked(a, argv):
    """After a blocked start: wait (outside the launcher lock) until the user allows Cinder in System
    Settings, then run the launcher again as a new process. Returns the exit code."""
    with contextlib.suppress(OSError):
        os.remove(WAIT_CANCEL_PATH)
    probe = lambda: can_read(a.source)
    if a.build_only:   # the installer shows the message and the button; it stops us via WAIT_CANCEL_PATH
        ok = wait_for_access(probe, stop=lambda: os.path.exists(WAIT_CANCEL_PATH))
    elif os.access(UI_HELPER, os.X_OK):
        ui = subprocess.Popen([UI_HELPER, "--wait-access", "--text", BLOCKED_TEXT, "--ok", "Open Settings",
                               "--url", PRIVACY_URL] + (["--reveal", os.path.dirname(CONTENTS)] if FROZEN else []),
                              stdin=subprocess.DEVNULL)
        ok = wait_for_access(probe, stop=lambda: ui.poll() is not None)
        if ui.poll() is None:
            ui.terminate()
    elif ask(BLOCKED_TEXT, ok="Open Settings", cancel="Cancel", error=True):
        open_settings()
        ok = wait_for_access(probe)
    else:
        ok = False
    if not ok:
        log.info("still blocked; stopped waiting")
        return BLOCKED_EXIT
    log.info("access allowed; starting again")
    with contextlib.suppress(OSError):
        os.remove(RESULT_PATH)
    report_progress(1, "Allowed")
    env = dict(os.environ, CINDERLAUNCH_RETRY="1")   # not CINDER_*: those go on to Discord
    return subprocess.run(relaunch_command(argv), stdin=subprocess.DEVNULL, env=env).returncode


def launch_checked(a):
    gui = not a.build_only
    # Before everything that can end this early or fail: whatever comes of the build, the map is out.
    if a.no_map_file and not drop_own_map():
        report_result("mapfile", f"{OWN_MAP_PATH} can't be removed, so your own patch map stays in use")
        return 1
    if gui and (a.stock or takeover.option_key_held()):
        log.info("stock Discord asked for (%s)", "--stock" if a.stock else "Option key held")
        start_stock(a.urls)
        return 0
    name, src_app = find_source(a.source)
    if not name:
        host = next((h for h in STOCK_HOSTS if os.path.isdir(h)), None)
        msg = ("Discord has not set up its new app for this Mac user yet.\n\nOpen Discord once, wait until "
               "it has started, then start Cinder again." if host else
               "Discord is not installed.\n\nInstall Discord from discord.com, open it once, then start Cinder.")
        log.error(msg.replace("\n", " "))
        report_result("nodiscord", msg)
        if gui:
            if host and ask(msg, ok="Open Discord", cancel="Cancel"):
                start_stock(a.urls)
            elif not host:
                ask(msg, error=True)
        return 1
    dst = os.path.join(a.out, name)
    if not os.path.isdir(dst) and not is_paused(name) and not a.map_file:
        check_update()   # a Discord build Cinder has not seen: is there a Cinder release for it?
    if is_paused(name) and a.map_file:
        report_result("mapfile", "Cinder is paused for this Discord version until a release supports it")
        return 1
    if is_paused(name):
        log.info("Cinder is paused for %s until a release supports it: starting stock Discord", name)
        report_result("paused", name)
        if gui:
            start_stock(a.urls)
        return 0
    phash = map_hash()
    current = lambda: check_build(dst, src_app, runtime=a.runtime, patcher_hash=phash, own_sha=own and own.sha256)
    try:
        own, forget = choose_own_map(a, name, src_app)
        reason = "--force" if a.force else current()
        if reason and own and not own.m:      # kept from before: this Cinder may see it differently
            try:
                own = own_map.check(own.raw, own.version, own.program_sha256, os.path.join(src_app, BINARY),
                                    REQUIRED)._replace(replaces=own.replaces)
            except own_map.Refused as e:
                log.warning("your own patch map isn't used any more, Cinder goes back to normal: %s", e)
                own, forget = None, True
                reason = current()
    except own_map.Refused as e:
        log.error("your patch map isn't used: %s. Nothing was changed", e)
        report_result("mapfile", str(e))
        return 1
    except PermissionError as e:
        raise Blocked(str(e))
    log.info("current Phoenix: %s (%s); build %s: %s; finders: %s", name, src_app, dst, reason or "up to date",
             ", ".join(f for f in MAP_FILES if os.path.isfile(os.path.join(PATCHER_DIR, f))) or "NONE FOUND")

    if reason:
        ver = name[len("phoenix-"):]
        job = lambda: build(name, src_app, a.out, a.runtime, phash, own)
        res = with_progress(f"Preparing Discord {ver} for Cinder", job) if gui else job()
        ok, why = res or (False, "the build did not finish")
        if ok:   # re-check with the same rules: never start something the checker would reject
            why = current()
            ok = why is None
            why = why and f"the new build is not usable: {why}"
        if not ok:
            log.error("build of %s failed: %s", name, why)
            report_result("failed", why)
            if gui and ask(f"Cinder could not prepare Discord {ver}.\n\n{why}\n\nThe modded client was not "
                           f"started. Start Discord without Cinder instead?\n\nDetails: {LOG_PATH}",
                           ok="Start Discord", cancel="Cancel", error=True):
                start_stock(a.urls)
            return 1
        prune(a.out, a.keep, protect=(name,))

    # Only now that the build is there: a choice that didn't work out changes nothing.
    if a.map_file:
        own_map.save(OWN_MAP_PATH, own)
    elif forget:
        drop_own_map()       # when that fails, the next start refuses it again
    log.info("symbols in use: from %s", symbols_from(dst))
    report_result("ok", name)
    if a.build_only:
        return 0
    start_patched(dst, a.discord_args, a.urls)
    return 0


def doctor_report(a):
    """Read local state only. The shared formatter is the sole source of public text."""
    try:
        name, _ = find_source(a.source, STOCK_HOSTS)
        found = bool(name)
    except (Blocked, OSError, ValueError, AttributeError):
        name, found = None, None
    try:
        version = plist_version(os.path.dirname(CONTENTS) if FROZEN else a.app)
    except (ValueError, TypeError, AttributeError, OSError):
        version = None
    active = prepared = None
    if name:
        prepared = os.path.isfile(os.path.join(a.out, name, APP, BINARY))
        try:
            paused = paused_build()
            if paused and buildinfo.parse_version(paused):
                active = paused != name
        except FileNotFoundError:
            active = True
        except (OSError, ValueError):
            pass
    checks = {
        "Discord found": found,
        "Runtime found": os.path.isfile(a.runtime),
        "Prepared copy present": prepared,
        "Launcher active": active,
    }
    import support_report
    report = support_report.render(CINDER_HOME, "macOS", checks=checks, version=version,
                                   build=name.removeprefix("phoenix-") if name else None)
    if not a.share:
        report += (f"\nCinder folder: {CINDER_HOME}\nDiscord folder: {a.source}\nBuilds: {a.out}"
                   f"\nRuntime: {a.runtime}\nLauncher log: {LOG_PATH}"
                   "\nRun Cinder with --doctor --share to preview a report without paths or plugin names. Nothing is sent.")
    return report


def doctor_output(text, status=0):
    try:
        if sys.stdout is None:   # A windowed launcher may still inherit the terminal's fd 1.
            os.write(1, (text.rstrip() + "\n").encode("utf-8"))
        else:
            print(text.rstrip())
    except (OSError, ValueError):
        return 1
    return status


def parse_args(argv):
    argv = list(argv)
    extra = []
    if "--" in argv:
        i = argv.index("--")
        argv, extra = argv[:i], argv[i + 1:]
    # LaunchServices may add -psn_0_12345 when starting the app from Finder.
    argv = [x for x in argv if not x.startswith("-psn_")]
    argv, urls = takeover.split_urls(argv)   # from Cinder Link or the redirect watcher
    diagnostic = any(x.partition("=")[0] in ("--doctor", "--share") for x in argv)
    # Help includes local paths, and standard argparse errors can quote private arguments.
    ap = argparse.ArgumentParser(prog="cinder", description="Start Discord Phoenix with Cinder.",
                                 epilog="Use --doctor for local diagnostics or --doctor --share for a support report.",
                                 add_help=not diagnostic, allow_abbrev=not diagnostic, exit_on_error=not diagnostic)
    if diagnostic:
        ap.add_argument("--doctor", action="store_true")
        ap.add_argument("--share", action="store_true")
    ap.add_argument("--source", default=DEFAULT_SOURCE, help="Discord's per-user folder (read only)")
    ap.add_argument("--out", default=DEFAULT_OUT, help=f"where patched builds live (default {DEFAULT_OUT})")
    ap.add_argument("--runtime", default=DEFAULT_RUNTIME, help="libcinder.dylib to bundle")
    ap.add_argument("--keep", type=int, default=KEEP, help="builds to keep (default 2)")
    ap.add_argument("--force", action="store_true", help="rebuild even if the build looks current")
    ap.add_argument("--build-only", action="store_true", help="build if needed, do not start Discord, no dialogs")
    ap.add_argument("--map-file", metavar="FILE", help="with --build-only: use this patch map for this Discord version "
                    "(experimental, not signed: only one from somebody you trust)")
    ap.add_argument("--map-sha256", metavar="HEX", help="with --map-file: refuse the file when it has another SHA-256")
    ap.add_argument("--no-map-file", action="store_true", help="with --build-only: use the normal patch map again")
    ap.add_argument("--stock", action="store_true", help="start stock Discord (also: hold Option while starting Cinder)")
    ap.add_argument("--takeover", choices=("on", "off", "status"),
                    help="Open Cinder when Discord opens: switch on / off, or show what is set")
    ap.add_argument("--redirect-watch", action="store_true", help=argparse.SUPPRESS)   # the LaunchAgent
    ap.add_argument("--app", default=takeover.INSTALLED_APP, help=argparse.SUPPRESS)   # Cinder.app (tests)
    if diagnostic:
        a, unknown = ap.parse_known_args(argv)
        if unknown or not a.doctor:
            raise argparse.ArgumentError(None, "invalid diagnostic arguments")
    else:
        a = ap.parse_args(argv)
        # Only the installer's window and tests choose a map. A start by a link, the Dock or the login item is
        # never --build-only, so nothing that comes with one can.
        if a.map_sha256 is not None and not a.map_file:
            ap.error("--map-sha256 goes with --map-file")
        if (a.map_file or a.no_map_file) and (not a.build_only or urls or extra or a.map_file and a.no_map_file):
            ap.error("--map-file and --no-map-file go with --build-only, one at a time, and not with a link")
        a.doctor = a.share = False
    a.discord_args = extra
    a.urls = urls
    return a


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    try:
        a = parse_args(argv)
    except argparse.ArgumentError:
        return doctor_output("Usage: cinder --doctor [--share]", 2)
    if a.doctor:
        try:
            return doctor_output(doctor_report(a))
        except Exception:
            return doctor_output("Cinder could not prepare a diagnostic report.", 1)
    if a.redirect_watch:
        setup_logging(REDIRECT_LOG)
        try:
            return takeover.watch(a.app, a.source)
        except Exception:
            log.error("redirect watcher crashed:\n%s", traceback.format_exc())
            return 1
    setup_logging()
    if a.takeover:
        log.info("takeover %s (%s)", a.takeover, a.app)
        if a.takeover == "status":
            lines, ok = takeover.takeover_status(), True
        else:
            try:
                ok, lines = (takeover.takeover_on(a.app) if a.takeover == "on" else
                             takeover.takeover_off(None if a.app == takeover.INSTALLED_APP else a.app))
            except OSError as e:   # the record or a backup could not be written: it stopped there
                ok, lines = False, [f"! stopped halfway: {e}. Fix that, then do it again"]
        for line in lines:
            log.info("  %s", line)
            print(line)
        return 0 if ok else 1
    log.info("cinder launcher (macOS): %s", " ".join(argv))
    passed = sorted(k for k in os.environ if k.startswith("CINDER_"))
    if passed:
        log.info("passing on to Discord: %s", ", ".join(f"{k}={os.environ[k]}" for k in passed))
    try:
        with single_instance(os.path.join(CINDER_HOME, "launcher.lock")):
            code = launch(a)
        # Once only: a relaunch that is still blocked just reports it (no endless loop).
        if code == BLOCKED_EXIT and not os.environ.get("CINDERLAUNCH_RETRY"):
            code = wait_blocked(a, argv)
        elif code == BLOCKED_EXIT and not a.build_only:
            ask("Cinder still can't read Discord. Start Cinder again.", error=True)
        return code
    except Exception as e:
        log.error("launcher crashed:\n%s", traceback.format_exc())
        if not a.build_only:
            ask(f"Cinder launcher error:\n\n{type(e).__name__}: {e}\n\nDetails: {LOG_PATH}", error=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
