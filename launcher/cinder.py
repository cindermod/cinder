"""Cinder launcher: start Discord Phoenix with Cinder, re-patching after Discord updates.

1. Find the current official Phoenix install (%LOCALAPPDATA%\\Discord\\phoenix-<ver>,
   read only, never modified).
2. If %LOCALAPPDATA%\\Cinder\\builds\\phoenix-<ver> is missing, failed or stale
   (official Discord.exe, cindercore.dll, patcher or app-access setting changed),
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
(paused, fallback), so that start takes discord:// back from stock Discord too.

Usage (pythonw for no console; launcher\\Cinder.cmd does that):
  pythonw launcher\\cinder.py [--out DIR] [--force] [--build-only] [-- discord args]
  python  launcher\\cinder.py --install-shortcut      # Start Menu entry "Cinder"
  --app-access  also apply the app-access patch (Discord's access gate); fails where it is not ported.
  --gate-only   Discord with only its access gate opened: no Cinder runtime, no plugins
                (a separate build under <out>\\gate; for when Cinder does not support a build yet).
  --doctor      show local diagnostics and exit. Add --share to omit private details.
  --set-app-access on|off   write launcher.json's app_access first (CinderInstaller.exe's checkbox).
  --stock       start stock Discord Phoenix.
  --retry       forget remembered build failures and crashes, then start with Cinder.
  --map-check VERSION   exit 0 when a signed patch map fits that installed Discord exactly, else 1.
                install.ps1 -CheckUpdate asks this for a Discord the release's list doesn't have.
  Cinder.exe --expand-brotli IN OUT   decompress a brotli file (Discord's .distro package) and exit:
                0 when done, else non-zero and a message on stderr. install.ps1 uses it on a
                Windows PowerShell 5.1 with no other brotli decoder (no pwsh, brotli or node).
  Cinder.exe --fetch-installer ...    CinderInstaller.exe asks its own copy for the newest one (newest.py).

launcher.json (%LOCALAPPDATA%\\Cinder, written by install/install.ps1; every key optional):
  source        the Phoenix folder to use instead of %LOCALAPPDATA%\\Discord (a Phoenix the
                installer downloaded into a folder of Cinder's own)
  own_app       true: this PC has Discord's own app, and the one in %LOCALAPPDATA%\\Cinder\\phoenix only stands in
                for it, because it got too old (renewed_source). source stays unset
  app_access    true: open Discord's access gate where Cinder's patch is ported (a build it is
                not ported to still builds and starts, with the gate as Discord has it)
  pin           "phoenix-<ver>": keep using this build while it is installed ("skip this Discord
                update"), even when a newer one is
  paused        "<ver>": Cinder waits for a release that supports this Discord build; until then
                the launcher starts stock Discord for it
  check_update  install.ps1 to run (-CheckUpdate -Gui) when the watcher sees a new Discord build
  allowed       {Discord version: why Cinder may patch it}; one that isn't here waits for that check
  url_handler   Replace mode: the discord:// command install.ps1 set (Cinder.exe); url_icon its icon.
                Discord registers discord:// to its own exe each time it starts, which for Cinder is
                the patched copy under builds\\; each start of Cinder puts its handler back.
"""
import argparse, contextlib, gc, io, json, logging, ntpath, os, re, shutil, stat, subprocess, sys, tempfile, threading, time, traceback
from typing import Any, NamedTuple

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
if not getattr(sys, "frozen", False):
    sys.path.insert(0, os.path.join(REPO, "patcher"))
import buildinfo  # noqa: E402  (light: no numpy/pefile)
import discord_end  # noqa: E402  (when a Discord stops working)
import inherited  # noqa: E402  (settings of an open Discord)
import keep  # noqa: E402  (backups: written once, never over another)
import shortcut  # noqa: E402  (Windows' .lnk files)
import updater  # noqa: E402  (Cinder's own updates, docs/updater.md)

LOCAL = os.environ.get("LOCALAPPDATA") or os.path.expanduser(r"~\AppData\Local")
if os.name == "nt" and not re.match(r"([A-Za-z]:[\\/]|\\\\)[^\\/]", LOCAL):   # everything below starts here: never in the current folder
    sys.exit("Windows does not say where your app data is (LOCALAPPDATA)")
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
LINK_SECS = 15      # seconds that Discord may take to register discord:// after its start (after_stock)
LINK_LOOKS = (5, 15, 30)   # seconds after a start with Cinder: Discord has discord:// soon, and a restart of Windows must not find it there
CONFIRM_SECS = 90   # a Discord that runs this long counts as a good start
SETTLE_SECS = 1     # a Discord that ends sooner was not opened (open_discord)
SLOW_CHECK = 2      # seconds that the look at the build may take before a window says that Discord is starting (usually 1 to 1.5, right after Windows started 4)
SLOW_START = 3      # seconds that Windows may take to start Discord's process before a window says so (open_discord)
HANG_SECS = 300     # after this long another click may open Discord although that start still hangs (starting_now)
SHOW_SECS = 60      # and that window waits at most this long for Discord's own one after that
READY_SECS = 3      # a Discord opened less long ago may not take a link yet (just_opened)
CRASH_LIMIT = 2     # crashes at start in a row before Discord starts without Cinder
ABORTED = 0xC0000409    # how Discord sometimes ends right after its start,
AGAIN_SECS = 90         # and within so many seconds of it: Cinder then opens it again (closed_early). The first start of a new build
                        # is slow: there it closed after 22 and 33 seconds. No more than CONFIRM_SECS, nobody looks after that,
AGAIN_TIMES = 3         # at most so often for one click: the next try can end the same way
GONE_SECS = 3           # Windows can list the one that closed for a moment longer: so long Cinder waits for that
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


class Unread(dict):
    """The settings when launcher.json is there but can't be read: empty, and nobody knows what they say. So Cinder may be
    paused for this Discord, or not have checked it: nothing new is patched then (may_build)."""


def load_config(path=None):
    """launcher.json as a dict: {} when missing or malformed (the launcher then works as before; updater.Damaged says that
    it was malformed), Unread when Windows refuses to have it read, also after some tries."""
    cfg, known = _read_json(path or CONFIG_PATH, "utf-8-sig")
    return cfg if known else Unread()


def source_of(cfg):
    """The folder of the Discord to use: launcher.json's, else Discord's own. Settings that can't be read may name another one:
    then it is the one that install.json names, or that Cinder downloaded, as long as there is a Discord in it."""
    source = cfg.get("source")
    if isinstance(source, str) and source:
        return source
    if isinstance(cfg, Unread):
        for folder in (load_config(RECORD_PATH).get("phoenix"), os.path.join(CINDER_HOME, "phoenix")):
            try:
                if isinstance(folder, str) and os.path.isabs(folder) and buildinfo.pick_version(folder):
                    return folder
            except ValueError:
                pass    # no path at all (a NUL in it)
        return DISCORD_SOURCE
    return renewed_source(cfg) or DISCORD_SOURCE


def settings_read(a, cfg):
    """The settings can be read now. What parse_args had to guess without them comes from them."""
    if getattr(a, "unread", False) and not isinstance(cfg, Unread):
        a.unread = False
        if not a.source_given:
            a.source = source_of(cfg)
        if a.app_access is not True:    # (that is --app-access or --gate-only)
            a.app_access = config_app_access(cfg)


RENEWED = ".cinder-renewed"     # in Cinder\phoenix, next to .cinder-phoenix: that Discord stands in for Discord's own app


def renewed_source(cfg):
    """Discord's own app only updates itself while it is open without Cinder. So before Cinder's copy of it stops working, install.ps1
    gets the new version into Cinder\\phoenix. That folder, while it is newer than Discord's own app, or Cinder can't use that one;
    else None. Discord's own folder is never changed."""
    folder = os.path.join(CINDER_HOME, "phoenix")
    if not os.path.isfile(os.path.join(folder, RENEWED)):
        return None
    new, own = buildinfo.pick_version(folder), buildinfo.pick_version(DISCORD_SOURCE)
    if not new or is_paused(cfg, new) or not may_build(cfg, new, os.path.join(DEFAULT_OUT, new)):
        return None
    if own and (buildinfo.parse_version(own) or ()) >= (buildinfo.parse_version(new) or ()) \
            and not is_paused(cfg, own) and may_build(cfg, own, os.path.join(DEFAULT_OUT, own)):
        return None
    return folder


def mark_renewed(cfg):
    """After install.ps1 got a newer Discord for one that was made from Discord's own app, and all of it is there: from now on
    Cinder uses it (renewed_source)."""
    folder = os.path.join(CINDER_HOME, "phoenix")
    if isinstance(cfg, Unread) or cfg.get("source") or cfg.get("own_app") is not True or os.path.exists(os.path.join(folder, RENEWED)) \
            or not os.path.isfile(os.path.join(folder, ".cinder-phoenix")) or os.path.exists(os.path.join(DISCORD_SOURCE, ".cinder-phoenix")):
        return
    new = buildinfo.pick_version(folder)
    if new and may_build(cfg, new, os.path.join(DEFAULT_OUT, new)):
        updater.write_json(os.path.join(folder, RENEWED), {"instead_of": buildinfo.pick_version(DISCORD_SOURCE)})
        log.info("Discord %s stands in for Discord's own app from now on", new)


def renews_own(a, cfg=None):
    """Whether a.source is that folder."""
    folder = os.path.join(CINDER_HOME, "phoenix")
    return os.path.normcase(os.path.abspath(a.source)) == os.path.normcase(folder) and os.path.isfile(os.path.join(folder, RENEWED)) \
        and not (load_config() if cfg is None else cfg).get("source")


def stock_folder(a, src):
    """The Discord that opens without Cinder, for src (a phoenix-<version> of a.source): Discord's own app while there is one. The
    copy that renews it is only there for Cinder, and nothing updates it without Cinder."""
    if os.path.normcase(os.path.dirname(src)) == os.path.normcase(a.source) and renews_own(a):
        name = buildinfo.pick_version(DISCORD_SOURCE)
        if name:
            return os.path.join(DISCORD_SOURCE, name)
    return src


def stock_roots(a):
    return [a.source, *([DISCORD_SOURCE] if renews_own(a) else [])]


def follow_source(a, cfg):
    """The Discord to use can be another one by now: a renewed one, or Discord's own app again."""
    if getattr(a, "source_given", True) or isinstance(cfg, Unread):
        return
    source = source_of(cfg)
    if source != a.source:
        log.info("Discord is used from %s now", source)
        a.source = source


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


def allowed_by(cfg, name):
    """Why Cinder may patch this Discord build (launcher.json "allowed", {version: why}), or None: "list"
    (the release's list has it), "map" (a signed patch map fits it; then only with one), "try" (the user
    said so), "install" (an installer that the user ran)."""
    v = cfg.get("allowed")
    return v.get(name.removeprefix("phoenix-")) if isinstance(v, dict) else None


def may_build(cfg, name, dst):
    """Whether Cinder may patch this Discord build now. Where install.ps1 checks new ones (check_update),
    only after a check that said so, or when Cinder ran on this Discord before. Never when the settings can't be read."""
    if isinstance(cfg, Unread):
        return False
    if not cfg.get("check_update") or allowed_by(cfg, name):
        return True
    try:
        with open(os.path.join(dst, "build.json"), encoding="utf-8") as f:
            return json.load(f).get("status") == "ok"
    except (OSError, ValueError, AttributeError):
        return False


def change_config(fn):
    """fn(settings) changes launcher.json. Raises OSError or ValueError when it can't be read or saved:
    a file that is there but broken is never written over."""
    try:
        cfg = updater.read_patiently(CONFIG_PATH)
    except FileNotFoundError:
        cfg = {}
    if not isinstance(cfg, dict):
        raise ValueError("launcher.json holds no settings")
    fn(cfg)
    updater.write_json(CONFIG_PATH, cfg)


def pause(name):
    """Turn Cinder off for this Discord build, as install.ps1 -CheckUpdate does."""
    ver = name.removeprefix("phoenix-")

    def change(cfg):
        cfg["paused"] = ver
        if cfg.get("pin") == name:
            del cfg["pin"]
        if isinstance(cfg.get("allowed"), dict):
            cfg["allowed"].pop(ver, None)
    change_config(change)


def report_progress(pct, text):
    """Best effort: a missed update only means the installer shows the previous step a bit longer."""
    try:
        tmp = PROGRESS_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(f"{int(pct)}\t{text}")
        os.replace(tmp, PROGRESS_PATH)
    except OSError:
        pass


_refused = set()        # the files (state, settings) that could not be read for a whole second: asked only once from then on


def _read_json(path, encoding="utf-8"):
    """(what this file holds, whether that is known, so it may be written over). A missing or malformed one is {} and may
    (a malformed one as updater.Damaged, which says so).
    Windows can refuse the read while another start just puts a new file there, or while a scanner has it: tried again for a
    second. After that it is {} too, because Discord has to start, but what the file holds must stay."""
    for more in range(1 if path in _refused else 20)[::-1]:
        try:
            with open(path, encoding=encoding) as f:
                st = json.load(f)
        except FileNotFoundError:
            st = {}
        except ValueError:
            st = updater.Damaged()
        except PermissionError as e:
            if more:
                time.sleep(0.05)
                continue
            if path not in _refused:
                log.warning("could not read %s: %s", path, e)
            _refused.add(path)
            return {}, False
        except OSError as e:
            log.warning("could not read %s: %s", path, e)
            return {}, False
        _refused.discard(path)
        return st if isinstance(st, dict) else updater.Damaged(), True
    return {}, False


def load_state(path=None):
    """launcher-state.json: {"failed": {build dir: {"key", "stock"}}, "crashes": {key: {"count", ...}},
    "stock_started": {"at", "pid", "born"}, "told": session, "opened_at", "starting_at" and "stock_wish": seconds, "links": [[time, args]]
    (leave_link), "update_click": pid (only_waits), "applier": pid, "applier_at" and "update_wish": seconds, or "none"
    (update_opens), "update_visible": an explicit open, "update_start": {version, at, visible_pid if clicked},
    "applier_says": pid (after_install)}. Anything malformed is dropped: a broken file must never keep Discord from starting."""
    return _whole_state(_read_json(path or STATE_PATH)[0])


def _whole_state(st):
    """st with "failed", "crashes" and "told" in the shape the rest of this file counts on."""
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
            f.flush()
            os.fsync(f.fileno())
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


_UNCHANGED = object()


def update_state(fn, path=None):
    """Read, change with fn(state), write, under a small lock (launchers and the watcher share the
    file). Returns fn's result. Without the lock in 10 s it goes on anyway: losing a count is
    better than not starting Discord. A file that is there but can't be read stays as it is: only this change is lost."""
    path = path or STATE_PATH
    with contextlib.ExitStack() as held:
        try:
            held.enter_context(single_instance(path + ".lock", timeout=10))
        except (TimeoutError, OSError) as e:
            log.warning("%s.lock: %s; going on without it", path, e)
        st, known = _read_json(path)
        r = fn(_whole_state(st))
        if r is _UNCHANGED:
            return r
        if known:
            save_state(st, path)
        else:
            log.warning("%s could not be read, so it is not changed", path)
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

# What tells the watcher that Discord.exe is still the file it has read: reading its 500 MB again at every
# look is steady work for nothing. It misses a file that was written in place, at the same size, and got its
# old times back. That is fine: only the watcher goes by it. The next start of Cinder, every build and
# --doctor read the whole file, so that start finds the change and builds then.
def file_key(path):
    """The file's size, times and id, or None when they can't be read or the drive has no file ids."""
    try:
        st = os.stat(path)
    except OSError:
        return None
    return (st.st_size, st.st_mtime_ns, st.st_ctime_ns, st.st_ino, st.st_dev) if st.st_ino else None


def check_build(build_dir, src_dir, *, runtime, app_access, patcher_hash, with_runtime=True, seen=None):
    """None if build_dir is a usable, current build of src_dir; else why it must be rebuilt.
    with_runtime=False checks a --gate-only build (patches only, no cindercore.dll).
    seen: a dict that the watcher keeps, so an unchanged Discord.exe is read only once. Only a file
    that is the one in build.json is remembered, never one that differs or changed while it was read."""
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
    for f in (exe, buildinfo.RUNTIME_DLL, "vp-symbols.json") if with_runtime else (exe,):
        if not os.path.isfile(os.path.join(build_dir, f)):
            return f"{f} missing from build"
    if "runtime_sha256" not in info or "patcher_sha256" not in info:
        return "built by an older patcher"
    if info["patcher_sha256"] != patcher_hash:
        return "patcher changed"
    if with_runtime and os.path.isfile(runtime) and info["runtime_sha256"] != buildinfo.sha256_file(runtime):
        return f"{buildinfo.RUNTIME_DLL} changed"
    recorded = (info.get("sources") or {}).get(exe)
    path = os.path.join(src_dir, exe)
    key = file_key(path) if seen is not None else None
    if recorded and key and seen.get(path) == (key, recorded):
        return None
    if not recorded or recorded != buildinfo.sha256_file(path):
        return f"official {exe} changed"
    if key and key == file_key(path):
        seen[path] = (key, recorded)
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
    still a working pair: it brings its own runtime, and was patched for that. So this asks only what
    makes it usable: is it whole, for this Discord, and with the access setting as it is now?
    build_dir itself, else a backup swap_in could not put back (phoenix-<ver>.old-...), newest first."""
    try:
        backups = backups_of(build_dir)
    except OSError:
        return None
    folders = [build_dir] + (backups if only_a_record(build_dir) else [])
    for folder in folders:
        why = why_not_previous(folder, src_dir, app_access, with_runtime, build_dir)
        if why is None:
            return folder
        log.info("%s can't be used instead: %s", folder, why)
    return None


def backups_of(build_dir):
    """What swap_in moved aside and could not put back (phoenix-<ver>.old-...), newest first. Raises OSError."""
    parent, name = os.path.split(build_dir)
    found = [(tuple(int(x) for x in n.rsplit(".old-", 1)[1].split("-")), n) for n in os.listdir(parent)
             if os.path.normcase(n).startswith(os.path.normcase(name) + ".old-") and LEFTOVER_RE.fullmatch(n)]
    return [os.path.join(parent, n) for _, n in sorted(found, reverse=True)]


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
        for f in (exe, os.path.basename(buildinfo.runtime_in(folder)), "vp-symbols.json") if with_runtime else (exe,):
            if not os.path.isfile(os.path.join(folder, f)):     # (the runtime can still have its old name there)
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
    Raises OSError; the record is where it was then."""
    failed = None
    if os.path.isdir(build_dir):       # only_a_record
        record = os.path.join(build_dir, "build.json")
        with open(record, "rb") as f:
            failed = f.read()
        os.remove(record)
    try:
        if failed is not None:
            os.rmdir(build_dir)
        for i in range(20):     # a virus scanner may be looking at it
            try:
                os.rename(backup, build_dir)
                break
            except PermissionError:
                if i == 19:
                    raise
                time.sleep(0.05)
    except OSError:
        if failed is not None:
            try:
                os.makedirs(build_dir, exist_ok=True)
                with open(record, "xb") as f:
                    f.write(failed)
            except OSError as e:
                log.warning("the failed build is tried again at the next start: %s", e)
        raise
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
    """Whether launcher.log is written."""
    path = path or LOG_PATH
    os.makedirs(os.path.dirname(path), exist_ok=True)
    log.setLevel(logging.INFO)
    if sys.stderr is not None:  # None under pythonw
        log.addHandler(logging.StreamHandler(sys.stderr))
    home = os.path.join(LOCAL, "Cinder") if path == LOG_PATH else os.path.dirname(path)
    return buildinfo.log_to(log, home, os.path.relpath(path, home).replace("\\", "/"))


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


answers_a_start = False     # whether this launcher's messages answer the user's own start of Discord (main)


def started_by_user(a):
    """Whether somebody opened Discord just now, and so waits for what this launcher has to say: not in Cinder's background part, and not
    at the sign-in to Windows. (Discord's own entry there says so with an argument, unless Discord is set to open its window then.)"""
    return not (a.watch or a.build_only or a.apply_update or any(x in ("--start-minimized", "--start-inactive") for x in a.discord_args or ()))


def lift_message(thread, done):
    """Put the message of this thread above the other windows once, when it is there. It doesn't stay above them, and it isn't
    made the active window: somebody may be typing elsewhere by now, and a key must not answer it."""
    try:
        import ctypes
        from ctypes import wintypes
        user32, found = ctypes.windll.user32, []  # pyright: ignore[reportAttributeAccessIssue]

        @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)  # pyright: ignore[reportAttributeAccessIssue]
        def look(hwnd, _):
            name = ctypes.create_unicode_buffer(16)
            user32.GetClassNameW(wintypes.HWND(hwnd), name, 16)
            if name.value == "#32770" and user32.IsWindowVisible(wintypes.HWND(hwnd)):
                found.append(hwnd)
            return True
        end = time.monotonic() + 5
        while not found and time.monotonic() < end and not done.wait(0.05):
            user32.EnumThreadWindows(wintypes.DWORD(thread), look, wintypes.LPARAM(0))
        for hwnd in found:
            for place in (-1, -2):      # HWND_TOPMOST, then HWND_NOTOPMOST: above all that aren't kept on top
                user32.SetWindowPos(wintypes.HWND(hwnd), wintypes.HWND(place), 0, 0, 0, 0, 0x13)   # SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE
    except Exception as e:
        log.info("the message could not be put in front: %s: %s", type(e).__name__, e)


def message_box(text, flags, timeout=None):
    """A message box; with timeout (seconds) it closes by itself (MessageBoxTimeoutW). One that answers a start of the user's comes
    in front of the other windows (lift_message): by then Windows often keeps it behind the window that was clicked."""
    done = threading.Event()
    try:
        import ctypes
        if answers_a_start:
            threading.Thread(target=lift_message, args=(ctypes.windll.kernel32.GetCurrentThreadId(), done), daemon=True).start()
        else:
            flags |= MB_SETFOREGROUND
        if timeout:
            return ctypes.windll.user32.MessageBoxTimeoutW(None, text, "Cinder", flags, 0, int(timeout * 1000))
        return ctypes.windll.user32.MessageBoxW(None, text, "Cinder", flags)
    except Exception:
        print(text, file=sys.stderr or sys.__stderr__)
        return 0
    finally:
        done.set()


def start_detached(exe, args=()):
    """Start exe on its own (it outlives the launcher). Returns the Popen, for confirm_start."""
    flags = 0x00000008 | 0x00000200  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    log.info("starting %s %s", exe, " ".join(args))
    return subprocess.Popen([exe, *args], cwd=os.path.dirname(exe), creationflags=flags, close_fds=True,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


# A new code needs a number that no other one has, also not in patcher/update.py: test_every_result_has_a_number_of_its_own.
EXIT_PAUSED = 3   # --build-only --allow-build: nothing was built, Cinder is paused (updater.EXIT_REPORTED is 2, EXIT_IN_USE 8)
NO_MAP = "no signed patch map fits this Discord now"   # run_patcher's reason for a build that needs one


class InUse(str):
    """Why a build failed, when that was only because a program (Discord) ran from the old one: worth another try as it is."""


def run_patcher(source, out, name, runtime, app_access, no_runtime=False, maps_only=False):
    """Run update.build in-process. Returns (ok, short reason; an InUse when Discord was in the way). Never raises."""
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
                              detail=DETAIL_PATH, **({"maps_only": True} if maps_only else {}))
    except Exception as e:
        log.error("patcher crashed:\n%s", traceback.format_exc())
        return False, f"{type(e).__name__}: {e}"
    finally:
        for line in buf.getvalue().splitlines():
            log.info("patcher: %s", line)
    if maps_only and rc == update.NO_MAP:
        return False, NO_MAP
    if rc != 0:
        said = [l for l in buf.getvalue().splitlines() if not l.startswith("no signed patch map")]   # (that only means a scan)
        failed = [l for l in said if "FAILED" in l] or [l for l in said if l.startswith("no ")]
        why = "\n".join(failed[:6]) or f"patcher exited with {rc}"
        return False, InUse(why) if rc == buildinfo.IN_USE else why
    return True, ""


def with_progress(title, text, fn, stock=None, opened=None, quiet=None, then=None, calm=False):
    """Run fn() in a worker thread while a small window says what is happening. stock: what the
    window's "Open Discord without Cinder now" does; the window then closes and fn() goes on. It also
    closes when opened() says that Discord was opened some other way; then() is called once it has,
    while fn() still goes on. quiet: fn() has no steps to show
    and can ask something in a window of its own, in the middle of the screen: this one comes only when
    fn() takes longer than that many seconds, and above the middle. calm: not on top of other windows, and closing
    it hides it; fn() goes on either way."""
    result = {}

    def work():
        result["v"] = fn()

    t = threading.Thread(target=work, daemon=True)
    if quiet is not None:
        t.start()
        t.join(quiet)
        if not t.is_alive():
            return result.get("v")
    try:
        import tkinter as tk
        from tkinter import ttk
        root = tk.Tk()
    except Exception:
        if quiet is None:
            t.start()
        t.join()
        return result.get("v")
    asked, looks, there = [], [], []
    root.title(title)
    root.resizable(False, False)
    root.attributes("-topmost", not calm)
    root.protocol("WM_DELETE_WINDOW", root.withdraw if calm else lambda: None)
    tk.Label(root, text=text, justify="left", padx=16, pady=12).pack()
    bar = ttk.Progressbar(root, mode="determinate" if quiet is None else "indeterminate", maximum=100, length=360)
    bar.pack(padx=16, pady=(0, 0 if quiet is None else 16))
    if quiet is None:
        step = tk.Label(root, text="Starting...", justify="left", anchor="w", width=52, padx=16, pady=8)
        step.pack(pady=(0, 8))
        with contextlib.suppress(OSError):
            os.remove(PROGRESS_PATH)
    else:
        bar.start(20)
    if stock:
        tk.Label(root, text=STOCK_HELP, wraplength=360, padx=16, pady=6).pack()
        tk.Button(root, text=STOCK_BUTTON, command=lambda: (asked.append(1), root.destroy())).pack(pady=(0, 12))
    root.update_idletasks()
    w, h = root.winfo_reqwidth(), root.winfo_reqheight()
    y = (root.winfo_screenheight() - h) // 2 if quiet is None else max(0, root.winfo_screenheight() // 2 - h - 180)
    root.geometry(f"+{(root.winfo_screenwidth() - w) // 2}+{y}")

    def poll():
        if quiet is None:       # (else the steps there are another start's)
            with contextlib.suppress(OSError, ValueError):
                pct, msg = open(PROGRESS_PATH, encoding="utf-8").read().split("\t", 1)
                bar["value"] = int(pct)
                step["text"] = msg
        looks.append(1)
        if opened and t.is_alive() and len(looks) % 5 == 0 and opened():
            there.append(1)
        if t.is_alive() and not there:
            root.after(200, poll)
        else:
            root.destroy()

    if quiet is None:
        t.start()
    root.after(200, poll)
    root.mainloop()
    if asked:
        stock()     # (never raises: the start goes on either way)
    elif there and then:
        then()
    t.join()
    return result.get("v")


STOCK_BUTTON = "Open Discord without Cinder now"
STOCK_HELP = 'If Discord shows "No Access", open discord.com/app in your browser.'
WAIT_TITLE = "Cinder: one moment"     # the one waiting window (wait_for_turn)


def show_window(title, hidden=False, exe=None):
    """Bring the windows with this title that other Cinder starts opened to the front. hidden: also one that was closed
    and only hidden (with_progress, calm). exe: the program they belong to, when it is not this one. Never raises."""
    try:
        import ctypes
        from ctypes import wintypes
        user32, found = ctypes.windll.user32, []
        paths = {pid: os.path.normcase(p) for pid, p in updater.process_paths().items() if pid != os.getpid()}

        @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        def look(hwnd, _):
            text, pid = ctypes.create_unicode_buffer(64), wintypes.DWORD()
            user32.GetWindowTextW(wintypes.HWND(hwnd), text, 64)
            if text.value == title and (hidden or user32.IsWindowVisible(wintypes.HWND(hwnd))):
                user32.GetWindowThreadProcessId(wintypes.HWND(hwnd), ctypes.byref(pid))
                if paths.get(pid.value) == os.path.normcase(exe or sys.executable):
                    found.append(hwnd)
            return True
        user32.EnumWindows(look, 0)
        for hwnd in found:
            if hidden:
                user32.ShowWindow(wintypes.HWND(hwnd), 5)   # SW_SHOW
            if user32.IsIconic(wintypes.HWND(hwnd)):
                user32.ShowWindow(wintypes.HWND(hwnd), 9)   # SW_RESTORE
            user32.SetForegroundWindow(wintypes.HWND(hwnd))
        return len(found)
    except Exception as e:
        log.info("could not look for another Cinder window: %s: %s", type(e).__name__, e)
        return 0


def has_window(pids):
    """Whether one of these processes shows a window. True as well when nobody can tell: nothing waits for it then."""
    try:
        import ctypes
        from ctypes import wintypes
        user32, found = ctypes.windll.user32, []

        @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        def look(hwnd, _):
            pid, r = wintypes.DWORD(), wintypes.RECT()
            user32.GetWindowThreadProcessId(wintypes.HWND(hwnd), ctypes.byref(pid))
            if pid.value in pids and user32.IsWindowVisible(wintypes.HWND(hwnd)):
                user32.GetWindowRect(wintypes.HWND(hwnd), ctypes.byref(r))
                if r.right - r.left > 50 and r.bottom - r.top > 50:
                    found.append(hwnd)
            return True
        user32.EnumWindows(look, 0)
        return bool(found)
    except Exception as e:
        log.info("could not look for Discord's window: %s: %s", type(e).__name__, e)
        return True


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
        tk.Label(root, text=STOCK_HELP, wraplength=360, padx=16, pady=6).pack()
        tk.Button(root, text=STOCK_BUTTON, command=lambda: end("stock")).pack(pady=(0, 12))
    root.update_idletasks()
    w, h = root.winfo_reqwidth(), root.winfo_reqheight()   # below the centre, where the other window is
    screen = root.winfo_screenheight()
    y = max(0, min(screen // 2 + h, screen - h - 64))
    root.geometry(f"+{(root.winfo_screenwidth() - w) // 2}+{y}")
    root.after(100, poll)
    root.mainloop()
    return done[0]


def wait_for_turn(a, take):
    """Another start of Cinder has launcher.lock: it is getting Discord ready, or one of its windows
    waits for an answer. One window for all the starts that find it so says that at once, and offers
    Discord without Cinder: the first of them has it (waiting.lock), the others bring it to the front,
    leave their link with it (leave_link) and end. take(): try for launcher.lock. True once it is ours;
    False when this start is over."""
    if being_opened(a):     # its window says so already, and it passes the link on (open_discord)
        log.info("another start is opening Discord, and Windows takes its time: nothing to do here")
        leave_link(a)
        show_window(OPENING_TITLE, hidden=True)
        return False
    name = pick_build(a.source, load_config())
    src = os.path.join(a.source, name) if name else None
    if discord_exe(a):     # this click is for the Discord that is open
        if a.discord_args or not just_opened():
            send_links(a, [a.discord_args], show=True)
        return False
    if a.stock and src:     # asked for already, and it needs nothing the other start is doing
        start_stock(src, a, "--stock, while another start is busy")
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
        late = expired(a)
        what = wait_here(a, None if late and not late.mine else src, take)     # (without the button for one that only says it is too old)
    if what == "closed":
        take_links()            # what was clicked for that window goes with it
    elif what == "opening":
        leave_link(a)
    elif what != "turn":
        send_own_link(a)
        pass_on_links(a)
    return what == "turn"


def wait_here(a, src, take):
    """wait_for_turn for the start that has the window: "turn", "opened", "opening" (being_opened) or "closed"."""
    since = []
    text = "Cinder is already getting Discord ready. Discord opens when that is done."

    def look():
        if opened_meanwhile(a):
            return "opened"
        if updater.lock_held(open_lock()) and starting_now():
            since.append(time.monotonic())
            if since[-1] - since[0] >= SLOW_START:
                return "opening"    # (the button here would be for a second Discord)
        else:
            since.clear()
        try:
            return "turn" if take() else None
        except OSError as e:
            log.info("launcher.lock: %s", e)     # tried again
    windows = show_window("Cinder")
    log.info("another start is busy: %d Cinder window(s) brought to the front", windows)
    if windows:
        text += "\n\nAnother Cinder window may be waiting for your answer."
    while True:
        what = look() or wait_window(text, bool(src), look)
        gc.collect()   # Tcl aborts the process when a window's remains are freed on the patcher's thread
        if what is None:
            if src and message_box(f"{text}\n\nOpen Discord without Cinder now? (No: keep waiting)\n\n{STOCK_HELP}",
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


def prune(out, keep, protect, source=None):
    if source and buildinfo.overlap(source, out):
        log.warning("no old build is removed: %s and %s are the same folder, or one is in the other", out, source)
        return
    for path in builds_to_prune(out, keep, protect):
        found = buildinfo.discord_in(path)
        if found:   # (put there with install.ps1 -Dir)
            log.warning("the old build %s stays: a copy of Discord's app is in %s", path, found)
            continue
        running = buildinfo.running_from(path, unsure=True)
        if running:
            log.info("%s may still run from %s: removed another time", running, path)
            continue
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
    return shortcut.known_folder(shortcut.PROGRAMS) or os.path.join(
        os.environ.get("APPDATA") or os.path.expanduser(r"~\AppData\Roaming"), "Microsoft", "Windows", "Start Menu", "Programs")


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


def discord_procs(a):
    """{pid: exe} of this Discord's app (stock, or a build of Cinder's) that is running now."""
    roots = [os.path.normcase(os.path.realpath(d)) + os.sep for d in (*stock_roots(a), a.out)]
    names, found = {n.lower() for n in buildinfo.CHANNEL_EXES.values()}, {}
    try:
        for pid, p in updater.process_paths().items():
            if os.path.basename(p).lower() in names:
                folder = os.path.dirname(os.path.normcase(os.path.realpath(p)))
                if buildinfo.parse_version(os.path.basename(folder)) and any(folder.startswith(r) for r in roots):
                    found[pid] = p
    except (OSError, AttributeError) as e:      # (AttributeError: not on Windows)
        log.debug("processes not listed: %s", e)
    return found


def discord_exe(a):
    return next(iter(discord_procs(a).values()), None)


def is_stock(a, exe):
    return any(os.path.normcase(os.path.realpath(exe)).startswith(os.path.normcase(os.path.realpath(d)) + os.sep) for d in stock_roots(a))


REGULAR_TITLE = "Cinder: Discord is open"
REGULAR_TEXT = "Discord is open without Cinder. Close it and open it with Cinder?"
CLOSE_SECS = 5      # how long a Discord that was asked to close may take, and one that was ended
UPDATER_SECS = 30   # how long Discord's own updater may take before Cinder gives up
HANDOVER_SECS = 10  # with Cinder's Discord open already, one that still runs after so long didn't hand over to it


def regular_roots(a):
    """The folders of the Discord of this channel that isn't Cinder's: Discord's own, or one the user chose."""
    return {os.path.normcase(os.path.realpath(d)) for d in (DISCORD_SOURCE, a.source)
            if not os.path.exists(os.path.join(d, ".cinder-phoenix"))}      # (install.ps1 downloaded that one for Cinder)


def session_of(pid):
    """The Windows session a process runs in, or None. Two people who are signed in have one each."""
    try:
        import ctypes
        from ctypes import wintypes
        n = wintypes.DWORD()
        return n.value if ctypes.windll.kernel32.ProcessIdToSessionId(pid, ctypes.byref(n)) else None  # pyright: ignore[reportAttributeAccessIssue]
    except AttributeError:      # (not on Windows)
        return None


def regular_procs(a, *, fallback=None, initial=False):
    """{pid: exe} of the Discord of this channel that is open in this session and isn't Cinder's: the classic app or the
    new one. A stock Discord that Cinder started is Cinder's."""
    roots, here = regular_roots(a), session_of(os.getpid())
    names, found, new = {n.lower() for n in buildinfo.CHANNEL_EXES.values()}, {}, {}
    try:
        try:
            paths = updater.process_paths(strict=True) if initial or fallback is not None else updater.process_paths()
        except OSError:
            if not initial:
                raise
            # A partial list may still identify an open Discord. Never reuse a negative result from it.
            paths = updater.process_paths()
            initial = False
        candidate = False
        for pid, p in paths.items():
            # Resolving junctions opens files on Windows. Do it only for Discord.
            if os.path.basename(p).lower() not in names:
                continue
            candidate = True
            folder = os.path.dirname(os.path.normcase(os.path.realpath(p)))
            if os.path.dirname(folder) in roots and session_of(pid) == here:
                if re.fullmatch(r"app-[0-9.]+", os.path.basename(folder)):
                    found[pid] = p
                elif buildinfo.parse_version(os.path.basename(folder)):
                    new[pid] = p
        # The very next question on a cold Replace start is whether any Discord is already open.
        # Both checks use CHANNEL_EXES. If there was a candidate or a prompt, always look again.
        if initial and paths and not candidate:
            a.was_open = False
    except (OSError, AttributeError) as e:      # (AttributeError: not on Windows)
        log.debug("processes not listed: %s", e)
        if fallback is not None:
            return fallback
    return found if not new or marked_runs(load_state().get("stock_started"), new) else {**found, **new}


def ask_window(title, text, yes, no, obsolete=None):
    """A question with these two buttons. True only for a click on yes, or Enter or Space on it; False for no, Esc, the X and a
    window that went wrong. None when the question no longer applies. The keyboard starts on no: the window comes up by itself, and somebody may be typing."""
    try:
        import tkinter as tk
        root = tk.Tk()
    except Exception:
        return message_box(f"{text}\n\nYes: {yes}\nNo: {no}", MB_YESNO | MB_ICONINFORMATION | MB_DEFBUTTON2) == IDYES
    said = []

    def end(what):
        said.append(what)
        root.destroy()
    try:
        root.title(title)
        root.resizable(False, False)
        root.attributes("-topmost", True)
        root.protocol("WM_DELETE_WINDOW", lambda: end(False))
        root.bind("<Escape>", lambda _: end(False))
        tk.Label(root, text=text, justify="left", padx=16, pady=16).pack()
        row = tk.Frame(root, padx=16)
        row.pack(anchor="e", pady=(0, 12))
        for label, what in ((yes, True), (no, False)):
            b = tk.Button(row, text=label, padx=8, command=lambda what=what: end(what), default="active" if what else "normal")
            b.bind("<Return>", lambda _, what=what: end(what))
            b.pack(side="left", padx=(8, 0))
        root.update_idletasks()
        root.geometry(f"+{(root.winfo_screenwidth() - root.winfo_reqwidth()) // 2}+{(root.winfo_screenheight() - root.winfo_reqheight()) // 2}")
        if obsolete is not None:
            def check():
                if said:
                    return
                if obsolete():
                    end(None)
                else:
                    root.after(1000, check)
            root.after(1000, check)
        b.focus_force()   # (no)
        root.mainloop()
    except Exception as e:
        log.warning("the question's window: %s: %s", type(e).__name__, e)
        with contextlib.suppress(Exception):
            root.destroy()
        return False
    return None if said == [None] else said == [True]


def to_front(pids):
    """Bring a window of these processes to the front. False when they show none, as in the tray."""
    try:
        import ctypes
        from ctypes import wintypes
        user32, found = ctypes.windll.user32, []  # pyright: ignore[reportAttributeAccessIssue]

        @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)  # pyright: ignore[reportAttributeAccessIssue]
        def look(hwnd, _):
            pid, r = wintypes.DWORD(), wintypes.RECT()
            user32.GetWindowThreadProcessId(wintypes.HWND(hwnd), ctypes.byref(pid))
            if pid.value in pids and user32.IsWindowVisible(wintypes.HWND(hwnd)):
                small = user32.IsIconic(wintypes.HWND(hwnd))
                user32.GetWindowRect(wintypes.HWND(hwnd), ctypes.byref(r))
                if small or r.right - r.left > 50 and r.bottom - r.top > 50:
                    found.append((hwnd, small))
            return True
        user32.EnumWindows(look, 0)
        for hwnd, small in found[:1]:
            if small:
                user32.ShowWindow(wintypes.HWND(hwnd), 9)   # SW_RESTORE
            user32.SetForegroundWindow(wintypes.HWND(hwnd))
        return bool(found)
    except Exception as e:
        log.info("could not look for Discord's window: %s: %s", type(e).__name__, e)
        return False


def ask_to_close(pids):
    """Ask these programs to close, as Windows' Restart Manager does for an installer: whether they can, that they shall, and
    WM_CLOSE for a window that is still there. Nothing is ended by force here."""
    import ctypes
    from ctypes import wintypes
    user32, windows = ctypes.windll.user32, []  # pyright: ignore[reportAttributeAccessIssue]
    send = user32.SendMessageTimeoutW
    send.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM, wintypes.UINT, wintypes.UINT, ctypes.c_void_p]

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)  # pyright: ignore[reportAttributeAccessIssue]
    def look(hwnd, _):
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(wintypes.HWND(hwnd), ctypes.byref(pid))
        if pid.value in pids:
            windows.append(hwnd)
        return True
    user32.EnumWindows(look, 0)     # (also hidden ones: in the tray it has no other)
    for hwnd in windows:
        can = ctypes.c_size_t(1)
        if send(hwnd, 0x0011, 0, 1, 0x2, 2000, ctypes.byref(can)) and not can.value:    # WM_QUERYENDSESSION, ENDSESSION_CLOSEAPP
            log.info("Discord says that it can't close now")
            return
    for hwnd in windows:
        send(hwnd, 0x0016, 1, 1, 0x2, 2000, None)       # WM_ENDSESSION
    for hwnd in windows:
        if user32.IsWindowVisible(wintypes.HWND(hwnd)):
            user32.PostMessageW(wintypes.HWND(hwnd), 0x0010, 0, 0)      # WM_CLOSE


def same_user(process):
    """Whether this process (a handle) runs as the user that Cinder runs as."""
    import ctypes
    from ctypes import wintypes as w
    k, adv = ctypes.WinDLL("kernel32"), ctypes.WinDLL("advapi32")  # pyright: ignore[reportAttributeAccessIssue]
    k.GetCurrentProcess.restype, k.CloseHandle.argtypes = w.HANDLE, [w.HANDLE]
    adv.OpenProcessToken.argtypes = [w.HANDLE, w.DWORD, ctypes.POINTER(w.HANDLE)]
    adv.GetTokenInformation.argtypes = [w.HANDLE, ctypes.c_int, w.LPVOID, w.DWORD, ctypes.POINTER(w.DWORD)]
    adv.EqualSid.argtypes = [w.LPVOID, w.LPVOID]
    users = []
    for h in (process, k.GetCurrentProcess()):
        token, user, n = w.HANDLE(), ctypes.create_string_buffer(256), w.DWORD()
        if not adv.OpenProcessToken(h, 8, ctypes.byref(token)):     # TOKEN_QUERY
            return False
        got = adv.GetTokenInformation(token, 1, user, len(user), ctypes.byref(n))      # TokenUser
        k.CloseHandle(token)
        if not got:
            return False
        users.append(user)
    return bool(adv.EqualSid(*(ctypes.cast(u, ctypes.POINTER(w.LPVOID))[0] for u in users)))


def end_process(pid, exe, born):
    """End this process by force. Only when it is still the one that was meant: the same program, started at the same time (its
    id can be another's by now), in this session and this user's. All of that is asked of the handle that ends it."""
    import ctypes
    from ctypes import wintypes as w
    k = ctypes.WinDLL("kernel32")  # pyright: ignore[reportAttributeAccessIssue]
    k.OpenProcess.restype, k.OpenProcess.argtypes = w.HANDLE, [w.DWORD, w.BOOL, w.DWORD]
    k.QueryFullProcessImageNameW.argtypes = [w.HANDLE, w.DWORD, w.LPWSTR, ctypes.POINTER(w.DWORD)]
    k.GetProcessTimes.argtypes = [w.HANDLE] + [ctypes.POINTER(w.FILETIME)] * 4
    k.TerminateProcess.argtypes, k.CloseHandle.argtypes = [w.HANDLE, w.UINT], [w.HANDLE]
    h = k.OpenProcess(0x1001, False, pid)       # PROCESS_TERMINATE, PROCESS_QUERY_LIMITED_INFORMATION
    if not h:
        return False
    try:
        path, n, times = ctypes.create_unicode_buffer(1024), w.DWORD(1024), [w.FILETIME() for _ in range(4)]
        if not k.QueryFullProcessImageNameW(h, 0, path, ctypes.byref(n)) or not k.GetProcessTimes(h, *(ctypes.byref(t) for t in times)):
            return False
        if os.path.normcase(path.value) != os.path.normcase(exe) or (times[0].dwHighDateTime << 32 | times[0].dwLowDateTime) != born:
            return False
        if session_of(pid) != session_of(os.getpid()) or not same_user(h):
            return False
        return bool(k.TerminateProcess(h, 0))
    finally:
        k.CloseHandle(h)


def regular_updating(a):
    """Whether the updater of the Discord that isn't Cinder's runs: Update.exe, updater_bootstrap.exe or updater_launcher.exe."""
    roots = tuple(d + os.sep for d in regular_roots(a))
    return any(os.path.basename(p).lower().startswith("update") and os.path.normcase(os.path.realpath(p)).startswith(roots)
               for p in updater.process_paths().values())


def wait_until(done, secs):
    end = time.monotonic() + secs
    while not done():
        if time.monotonic() >= end:
            return False
        time.sleep(0.25)
    return True


def close_regular(a):
    """Close the Discord that isn't Cinder's, after the user said so. It is asked first; one that stays, as with "minimize to
    tray", is ended, but never while its updater runs. Whether none is open any more."""
    def gone():
        return not regular_procs(a)
    procs = {pid: (exe, updater.process_born(pid)) for pid, exe in regular_procs(a).items()}
    if not procs:       # (closed by hand while the question was there)
        return True
    try:
        ask_to_close(set(procs))
    except Exception as e:
        log.info("could not ask Discord to close: %s: %s", type(e).__name__, e)
    if wait_until(gone, CLOSE_SECS):
        log.info("the Discord without Cinder closed when it was asked to")
        return True
    if not wait_until(lambda: gone() or not regular_updating(a), UPDATER_SECS):
        log.warning("the Discord without Cinder is still open: its updater is running, so it wasn't ended")
        return False
    ended = [pid for pid, (exe, born) in procs.items() if born and end_process(pid, exe, born)]
    if wait_until(gone, CLOSE_SECS):
        log.info("the Discord without Cinder didn't close when it was asked to: %s", "Cinder ended it" if ended else "it closed later")
        return True
    log.warning("the Discord without Cinder is still open: %d of its %d processes could be ended", len(ended), len(procs))
    return False


def regular_open(a):
    """In Replace, Discord's own icon opens Cinder, and a regular Discord that is open already (in the tray, say) would stay
    open beside Cinder's. So the user is asked, as a call may be running in it. True when this start is over."""
    if a.stock or a.gate_only or a.build_only or load_config(RECORD_PATH).get("mode") != "Replace":
        return False
    cfg = load_config()
    name = pick_build(a.source, cfg)
    if not name or is_paused(cfg, name):
        return False
    regular = regular_procs(a, initial=True)
    if not regular or set(discord_procs(a)) - set(regular):    # (Cinder's own is open too)
        return False
    with contextlib.ExitStack() as held:
        try:
            held.enter_context(single_instance(os.path.join(os.path.dirname(STATE_PATH), "waiting.lock"), timeout=0))
        except TimeoutError:        # another start asks this already, or has the waiting window: it passes the link on
            leave_link(a)
            if not show_window(REGULAR_TITLE):
                show_window(WAIT_TITLE)
            return True
        except OSError as e:
            log.info("waiting.lock: %s", e)     # (asked without it)
        # A failed or truncated process listing is no evidence that Discord closed.
        def gone():
            return not regular_procs(a, fallback=regular)

        yes = ask_window(REGULAR_TITLE, REGULAR_TEXT, "Open with Cinder", "Keep it open", gone)
        gc.collect()   # (that window's remains, as in wait_here)
        if yes is None:
            log.info("Discord closed while the question was open")
            if gone():
                return False    # continue the original click, including any waiting update
            yes = False         # another Discord appeared: never close it without asking
        else:
            log.info("Discord is open without Cinder: the user was asked, and chose to %s", "open it with Cinder" if yes else "keep it open")
        if yes and with_window(lambda: close_regular(a), "Cinder", "Discord is closing. It opens with Cinder in a moment.", 1):
            return False
        regular = regular_procs(a)
        if not regular:     # it has closed by now
            if yes:
                return False
            leave_link(a)
            return True
        links = [args for args in (a.discord_args, *take_links()) if args]
        if not links and not yes and not to_front(set(regular)):
            links = [[]]
        for args in links:      # its own exe, started again: Discord takes the link, or shows itself (from the tray)
            start_detached(next(iter(regular.values())), args)
    if yes:
        message_box("Discord is still open, so Cinder didn't open a second one.\n\nQuit Discord with its icon next to the clock, "
                    "then open it again.", MB_OK | MB_ICONINFORMATION)
    return True


def finishes_install(a):
    """Whether an install was cut short, and the Discord with Cinder that this start opened shows that it works: it runs, and
    didn't only hand over to one that was open."""
    proc = a.started[0]
    try:
        if updater.load_state(updater.Paths(CINDER_HOME)).get("state") not in updater.UNFINISHED:
            return False
    except updater.StateUnreadable:
        return False
    try:
        proc.wait(timeout=HANDOVER_SECS if a.was_open else 0)
        return False
    except subprocess.TimeoutExpired:
        return True


def marked_runs(mark, procs):
    """Whether the stock Discord that "stock_started" names is among procs (discord_procs): the same
    process, not another one that got its id later. A mark that doesn't say when it started names none."""
    pid, born = (mark.get("pid"), mark.get("born")) if isinstance(mark, dict) else (None, None)
    if type(pid) is not int or type(born) is not int:      # (launcher-state.json can hold anything)
        return False
    return pid in procs and updater.process_born(pid) == born


def watched_discord(a):
    """Whether a Discord is open that the watcher lives with: one with Cinder, or stock Discord that Cinder started
    (while it is paused, say). One that the user opened without Cinder doesn't count."""
    procs = discord_procs(a)
    stock = {pid: exe for pid, exe in procs.items() if is_stock(a, exe)}
    return len(stock) < len(procs) or marked_runs(load_state().get("stock_started"), stock)


def start_watcher(a):
    """The watcher is there while Discord is open (watch), so each start of Discord starts it, unless one runs already."""
    if not buildinfo.FROZEN or not watched_discord(a) or updater.lock_held(os.path.join(CINDER_HOME, "watch.lock")):
        return
    try:
        start_detached(sys.executable, ["--watch"])
    except OSError as e:    # (the runtime starts one too: updater_native.cpp)
        log.warning("the watcher could not be started: %s", e)


def after_stock(a):
    """After a start that opened Discord without Cinder: discord:// back. Discord takes it while it starts, so this waits a
    while, but not longer than that Discord runs, and only LINK_SECS when an update needs this process gone."""
    proc, end = getattr(a, "stock_proc", None), time.monotonic() + CONFIRM_SECS
    while (left := end - time.monotonic()) > 0 and not (buildinfo.FROZEN and left < CONFIRM_SECS - LINK_SECS and update_waits(a)):
        if proc is not None and hasattr(proc, "wait"):
            with contextlib.suppress(subprocess.TimeoutExpired):
                proc.wait(timeout=min(left, 2))
                break
        else:
            time.sleep(min(left, 2))
    take_links_back(a, load_config())


def take_links_back(a, cfg):
    """reassert_url_handler, once after each start of Discord. A stock Discord that Cinder started took discord:// too. That
    one is the only stock Discord it is taken back from: one the user started keeps it."""
    if isinstance(cfg, Unread):     # (nobody knows Cinder's handler now: "stock_started" stays for the next start)
        return
    mark = load_state().get("stock_started")
    if not mark:
        reassert_url_handler(cfg)
        return
    procs = {pid: exe for pid, exe in discord_procs(a).items() if is_stock(a, exe)}
    runs = marked_runs(mark, procs)
    # It ended since the last look: once more, unless the user has started another one since
    reassert_url_handler(cfg, stock_dirs=stock_roots(a) if runs or not procs else ())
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


def open_lock():
    return os.path.join(os.path.dirname(STATE_PATH), "open.lock")


@contextlib.contextmanager
def opening():
    """open.lock: held while a launcher starts Discord, until it is known whether that worked. False when another one
    holds it all the time."""
    with contextlib.ExitStack() as held:
        ours = True
        try:
            held.enter_context(single_instance(open_lock(), timeout=15))
        except (TimeoutError, OSError) as e:
            log.warning("open.lock: %s; going on without it", e)
            ours = not isinstance(e, TimeoutError)
        yield ours


def starting_now():
    """Whether the start that holds open.lock began less than HANG_SECS ago ("starting_at"). After that, and when the time is
    missing or can't be right, it counts as hanging: then nobody waits for it, and Discord can be opened without it."""
    at = load_state().get("starting_at")
    try:
        return isinstance(at, (int, float)) and 0 <= time.time() - at < HANG_SECS
    except OverflowError:   # (the file can hold any number)
        return False


def being_opened(a):
    """True when another launcher has been starting Discord for SLOW_START seconds and there is no process yet. Not when
    that start hangs (starting_now)."""
    end = time.monotonic() + SLOW_START
    while updater.lock_held(open_lock()) and starting_now() and discord_exe(a) is None:
        if time.monotonic() >= end:
            return True
        time.sleep(0.2)
    return False


OPENING_TITLE = "Cinder: opening Discord"     # (not "Cinder": wait_here takes a window with that title for a question)
STAYED: Any = object()  # open_discord: first() said no
SLOW_TEXT = ("Discord is starting. The first time, Windows may check it before it opens.\n"
             "This can take a few minutes. You don't have to do anything.")


def open_discord(a, exe, first=None):
    """_open_discord in a thread of its own: Windows can hold the start of a new Discord.exe for minutes (it checks the
    file), and nothing is visible meanwhile. After SLOW_START seconds in that call a window says so, until Discord shows
    its own or ends. The window only watches: without it, or when it fails, the start is the same.
    first(): what comes before it in that thread, the look at the build. When it takes longer than SLOW_CHECK seconds the
    window comes then, and it is the same one until the end. Unless it returns True, Discord isn't opened (STAYED). It must
    not open a window or ask anything: that is for the main thread, after this."""
    if threading.current_thread() is not threading.main_thread():
        return STAYED if first and not first() else _open_discord(a, exe)
    result, called, made = {}, threading.Event(), threading.Event()

    def work():
        try:
            result["p"] = STAYED if first and not first() else _open_discord(a, exe, called, made)
        except BaseException as e:
            result["error"] = e
        finally:
            called.set()
            made.set()

    def shown():
        t.join()
        p, begun, looks = result.get("p"), time.monotonic(), [*LINK_LOOKS]
        while p and p is not STAYED and p.poll() is None and time.monotonic() - begun < SHOW_SECS and not has_window({p.pid, *discord_procs(a)}):
            if looks and time.monotonic() - begun >= looks[0]:      # as in wait_with_links, which only begins after this
                looks.pop(0)
                try:
                    if not is_stock(a, exe):    # (that one's link: take_links_back)
                        reassert_url_handler(load_config())
                except Exception as e:      # (the window stays until Discord's is there)
                    log.warning("discord:// was not looked at: %s: %s", type(e).__name__, e)
            time.sleep(0.2)
    gc.collect()   # (an earlier window's remains, as in wait_here: not on that thread)
    t = threading.Thread(target=work, daemon=True)
    t.start()
    slow = first is not None and not called.wait(SLOW_CHECK)
    if slow:
        log.info("the look at the build takes its time: a window says that Discord is starting")
    else:
        called.wait()
        slow = not made.wait(SLOW_START)
        if slow:
            log.info("Windows takes its time to start Discord: a window says so")
    if slow:
        try:
            with_progress(OPENING_TITLE, SLOW_TEXT, shown, quiet=0, calm=True)
        except Exception as e:
            log.warning("no window for the slow start: %s: %s", type(e).__name__, e)
    t.join()
    if slow:
        gc.collect()
    if "error" in result:
        raise result["error"]
    if slow and result["p"] is not STAYED:
        log.info("Discord's process is there")
        with contextlib.suppress(OSError):
            pass_on_links(a)    # of the clicks meanwhile (being_opened)
    return result["p"]


def plugin_note():
    """The runtime's note of the user's own plugins that run or started in the last 30 seconds (runtime/core/user_plugins.h,
    "user-plugins-running.json"). It is beside settings.json, in one folder for all channels."""
    return os.path.join(os.environ.get("CINDER_DATA_DIR") or os.path.join(LOCAL, "Cinder"), "user-plugins-running.json")


def blame_nobody(a):
    """Before Discord is opened again after an end that isn't counted (closed_early): the next start would switch off every plugin
    in that note. Taken away only when no plugin's code was running, it is from this start, and no other Discord with Cinder is
    open, whose note it could be. Anything else, or a failure, leaves it there, and never keeps Discord from opening."""
    path = plugin_note()
    try:
        there = os.lstat(path)
        if not stat.S_ISREG(there.st_mode) or there.st_size > 1 << 20 or there.st_mtime < a.asked_at:
            return
        with open(path, encoding="utf-8") as f:
            note = json.load(f)
        if not isinstance(note, dict) or note.get("running") != "" or not isinstance(note.get("recent"), list) or not note["recent"]:
            return
        names = {n.lower() for n in buildinfo.CHANNEL_EXES.values()}
        if any(os.path.basename(p).lower() in names and os.path.exists(os.path.join(os.path.dirname(p), "cindercore.dll"))
               for p in updater.process_paths(strict=True).values()):
            log.info("another Discord with Cinder is open: %s stays", os.path.basename(path))
            return
        os.remove(path)
        log.info("no plugin is blamed for it")
    except FileNotFoundError:
        pass
    except (OSError, ValueError, AttributeError, RecursionError) as e:
        log.warning("%s stays: %s: %s", os.path.basename(path), type(e).__name__, e)


def _open_discord(a, exe, called=None, made=None):
    """Every start of Discord goes through here, one at a time over all launchers (open.lock). Opens
    exe, or none when Discord was opened meanwhile (opened_meanwhile) or only just: then False, and
    only the link goes there. Returns the process. OSError when it can't be started, or crashes at
    once without Cinder: nobody then takes it for open, because what counts is a running Discord.
    called and made are set right before and after Windows is asked to start it."""
    with opening() as ours:
        if not ours and starting_now():     # it is still being started there: that one passes the link on
            log.info("another start is still opening Discord: not opening another")
            leave_link(a)
            a.link_sent = True
            return False
        there = opened_meanwhile(a) or just_opened() and discord_exe(a) is not None
        if not there:
            if ours:    # (else the time of the one that hangs stays: it is over for that one)
                update_state(lambda st: st.__setitem__("starting_at", time.time()))
                if getattr(a, "uncounted", False):      # (under the lock: no other launcher opens one meanwhile)
                    blame_nobody(a)
            a.uncounted = False
            if called:
                called.set()
            a.asked_at = time.time()
            try:
                p = start_detached(exe, a.discord_args)
                a.began = time.monotonic()      # (after the call: Windows can hold it for minutes)
            finally:
                if made:
                    made.set()
            rc = None
            if p is not None:
                with contextlib.suppress(subprocess.TimeoutExpired):
                    rc = p.wait(timeout=SETTLE_SECS)     # under the lock: the next one looks at what runs
            stock = is_stock(a, exe)
            if rc is not None and is_crash_exit(rc) and stock:
                raise OSError(f"Discord closed right after it was started (exit 0x{rc & 0xFFFFFFFF:08x})")
            if rc is None:      # (else it handed over to a Discord that was open already, or crashed)
                pid, procs = getattr(p, "pid", None), {i: path for i, path in discord_procs(a).items() if is_stock(a, path)}

                def opened(st):
                    """"stock_started" (take_links_back) names the stock Discord it is about: written once
                    that is open, and only taken away by a Discord with Cinder when that one is gone."""
                    st["opened_at"] = time.time()
                    st.pop("stock_wish", None)
                    if stock:
                        st["stock_started"] = {"at": stamp(), "pid": pid, "born": updater.process_born(pid)}
                    elif not marked_runs(st.get("stock_started"), procs):
                        st.pop("stock_started", None)
                update_state(opened)
            a.link_sent = True
            return p
    log.info("Discord was opened meanwhile: not opening another")
    send_own_link(a)
    return False


def send_links(a, links, *, show=False):
    """Hand these arguments (a link each) to the Discord that is open: its own exe, started again,
    passes them on and ends. With show, an empty argument list brings Discord to the front."""
    links = [args for args in links if args or show]
    if not links:
        return
    with opening() as ours:     # one that is being opened right now counts as just opened then
        if not ours and starting_now():     # its exe would be a second Discord: that start passes them on (open_discord)
            log.info("another start is still opening Discord: the link is kept for it")
            keep_links(links)
            return
        # A Discord seen before open.lock can have crashed or been replaced while we waited.
        exe = discord_exe(a)
        new = exe and just_opened()
    if new:
        time.sleep(READY_SECS)
        exe = discord_exe(a)
    if exe is None:     # starting the old exe would open another Discord nobody watches
        log.warning("Discord closed before it could take the click")
        keep_links(links)
        return
    for args in links:
        start_detached(exe, args)


def leave_link(a):
    """This start ends; the one with the waiting window passes its link on (launcher-state.json)."""
    keep_links([a.discord_args])


def keep_links(links):
    new = [[time.time(), list(args)] for args in links if args]
    if new:
        update_state(lambda st: st.__setitem__("links", [*left_links(st), *new][-10:]))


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


def pass_on_links(a):
    """Give the Discord that is open the links other starts left. Without one they stay where they are: the start that
    has the waiting window goes on when this one failed, and passes them on once Discord is open."""
    if load_state().get("links") and discord_exe(a):
        send_links(a, take_links())


def stock_now(src, a):
    """The "Open Discord without Cinder now" button. True when Discord is open; else the user is told
    and Cinder goes on getting it ready. The click doesn't wait for the start that holds launcher.lock:
    that one may hang, or sit in a question. (Patched in place, it would have to.)"""
    wish_stock()
    try:
        start_stock(src, a, "asked for while Cinder gets it ready")
        return True
    except OSError as e:
        update_state(lambda st: st.pop("stock_wish", None))
        log.error("Discord could not be opened without Cinder: %s", e)
        message_box(f"Discord could not be opened without Cinder.\n\n{e}\n\nCinder goes on getting it ready and opens it then.",
                    MB_OK | MB_ICONWARNING)
        return False


def start_stock(src, a, why, tell=False, retry=False):
    """Discord without Cinder, started by Cinder: noted, so main() takes discord:// back from
    stock Discord too (it registers itself as the handler when it starts). tell: say so once per
    Windows session (after Discord is on its way, and after launcher.lock is released: the message
    is queued in a.notes for main()); retry: offer "Cinder (try again)"."""
    src = stock_folder(a, src)
    log.info("starting Discord %s without Cinder: %s", os.path.basename(src), why)
    p = open_discord(a, app_exe_path(src))
    if p is False:
        return None
    a.stock_opened, a.stock_proc = True, p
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
            text = f"Discord started without Cinder: {why}.{again}\n\n{STOCK_HELP}{a.log_details}"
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


def clear_crash_count(key):
    """Check under the state lock. A normal start usually leaves nothing to clear."""
    return update_state(lambda st: st["crashes"].pop(key, _UNCHANGED)) is not _UNCHANGED


def tidy_state(st):
    """Forget failures and crashes of builds that are gone (Discord or Cinder moved on). A build that is only
    left in a backup isn't gone: previous_build may offer it, unless it crashed."""
    def gone(build_dir):
        try:
            return not os.path.isdir(build_dir) and not backups_of(build_dir)
        except OSError:
            return True
    # A routine launch should not flush a new state file just to remove nothing.
    before = len(st["failed"]) + len(st["crashes"])
    for d in [d for d in st["failed"] if not os.path.isdir(d)]:
        del st["failed"][d]
    for k in [k for k in st["crashes"] if gone(k.split("|", 1)[0])]:
        del st["crashes"][k]
    if len(st["failed"]) + len(st["crashes"]) == before:
        return _UNCHANGED


def built_access(build_dir):
    """The app-access setting this build was made with."""
    try:
        with open(os.path.join(build_dir, "build.json"), encoding="utf-8") as f:
            made = json.load(f).get("app_access")
    except (OSError, ValueError, AttributeError):
        return False
    return made if made in (True, "auto") else False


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
        update_state(lambda st: (st["failed"].clear(), st["crashes"].clear()))
    update_state(tidy_state)
    cfg = load_config()
    settings_read(a, cfg)
    name = pick_build(a.source, cfg)
    if not name:
        msg = f"Cinder could not find Discord Phoenix in this folder.\n{a.source}\n\nInstall Discord Phoenix, then open Cinder again."
        log.error(msg.replace("\n", " "))
        if gui:
            message_box(msg, MB_OK | MB_ICONERROR)
        return 1
    src, dst = os.path.join(a.source, name), os.path.join(a.out, name)
    ver = name.removeprefix("phoenix-")
    if gui and opened_without_cinder(a, src):   # while this start waited: nothing to patch before
        return 0
    paused_why = f"Cinder is paused for Discord {ver}. It will turn back on when you install a compatible Cinder update"
    if a.stock or (is_paused(cfg, name) and not a.gate_only):
        if not a.build_only:
            if a.stock:
                start_stock(src, a, "--stock")
            else:
                start_stock(src, a, paused_why, tell=True)
        return 0
    if a.allow_build:
        try:
            change_config(lambda c: c.update(allowed={**(c["allowed"] if isinstance(c.get("allowed"), dict) else {}),
                                                      ver: allowed_by(c, name) or "install"}))
            cfg = load_config()
        except (OSError, ValueError) as e:   # it is built now; a later build waits for the check
            log.warning("launcher.json: %s", e)
    with_runtime = not a.gate_only
    unread = isinstance(cfg, Unread)
    if unread:
        log.warning("launcher.json can't be read: only a build that is ready is started, and nothing is patched")
        a.app_access = a.app_access or built_access(dst)    # (the build that is there is as the setting was)
    if a.gate_only:   # Discord with only its access gate opened, in a folder of its own
        dst = os.path.join(a.out, "gate", name)
    phash = buildinfo.patcher_hash()
    check = lambda: check_build(dst, src, runtime=a.runtime, app_access=a.app_access, patcher_hash=phash,
                                with_runtime=with_runtime)
    reported = lambda: reported_failure(dst, src, a.runtime, phash, a.app_access, with_runtime)
    exe, reason = os.path.join(dst, buildinfo.app_exe(src)), None

    def crashed():
        """What is known about this build when it closed CRASH_LIMIT times right after its start, else None."""
        crash = load_state()["crashes"].get(run_key(dst))
        return crash if crash and crash["count"] >= CRASH_LIMIT and not a.force else None

    def looked():
        """Whether the build is as it should be, and Discord can be opened with nothing to do or ask before."""
        nonlocal reason
        reason = "--force" if a.force else check()
        log.info("current Phoenix: %s; build %s: %s", name, dst, reason or "up to date")
        if a.app_access:
            log.warning("app-access patch requested")
        return not reason and who_opens(a) == "cinder" and not crashed()
    if not gui:
        looked()
    elif (p := open_discord(a, exe, looked)) is not STAYED:
        a.started = None if p is False else (p, run_key(dst), src, exe)
        return 0

    if reason and with_runtime and unread and not (a.force or a.allow_build):
        if not a.build_only:
            start_stock(src, a, f"Cinder could not read its settings, so it did not prepare Discord {ver}. It tries again at the next "
                                "start. If this stays, restart Windows", tell=True)
        return updater.EXIT_IN_USE if a.build_only else 0   # (nothing was built: an update must not count as done)

    if reason and with_runtime and not (a.force or a.allow_build or may_build(cfg, name, dst)):
        log.info("%s is not patched before install.ps1 has checked that Cinder may run on it", name)
        if not a.build_only:
            start_stock(src, a, f"Cinder has not checked yet whether it works with Discord {ver}. It does that by itself when it "
                                "can reach its server. Then close Discord completely and open it again", tell=True)
        return 0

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
            if with_runtime and not a.force and allowed_by(cfg, name) == "map":
                gate["maps_only"] = True
            job = lambda: run_patcher(a.source, os.path.dirname(dst), name, a.runtime, a.app_access, **gate)
            if gui:
                res = with_progress("Cinder", f"Patching Discord {ver} for Cinder...\n({reason})", job,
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
                # None: files in use, an exception... retried next start
                known = None if isinstance(why, InUse) else reported()
        if not ok and why == NO_MAP:   # never a scan instead: install.ps1 asks, or a new map ends the pause
            log.warning("%s: %s: Cinder is paused for it", name, why)
            pause(name)
            if not a.build_only:
                start_stock(src, a, paused_why, tell=True)
            return EXIT_PAUSED if a.build_only and a.allow_build else 0   # an installer says so
        if ok:
            update_state(lambda st: st["failed"].pop(dst, None))
        else:
            log.error("build of %s failed%s: %s", name, "" if known else " (no patcher record: retried next start)", why)
            if not gui:
                # 2: the patcher's own record for these inputs (the self-update gives a release up
                # only for that); 8: Discord ran from the old build (the watcher tries again at its
                # next look); 1: anything else, worth another try
                if isinstance(why, InUse):
                    return updater.EXIT_IN_USE
                return updater.EXIT_REPORTED if known else 1
            if opened_without_cinder(a, src):   # nothing to ask: the next start tries again, or says why
                return 1
            if with_runtime and undo_update():
                return 1
            memo = load_state()["failed"].get(dst) or {}
            if known and memo.get("key") == known["key"] and memo.get("stock"):
                start_stock(src, a, f"Cinder could not prepare Discord {ver} to run with plugins", tell=True, retry=True)
                return 1
            before = None if made else previous_build(dst, src, app_access=a.app_access, with_runtime=with_runtime)
            if before:
                use = known and memo.get("key") == known["key"] and memo.get("previous")
                ans = IDYES if use else ask_previous(a, ver, why, known)
                if ans == IDYES:
                    start_previous(a, src, before, dst, retry=bool(known))
                elif ans == IDNO:
                    start_stock(src, a, "the build failed", retry=bool(known))
                if known and not use and ans in (IDYES, IDNO):
                    remember = {"key": known["key"], "previous" if ans == IDYES else "stock": True, "at": stamp()}
                    update_state(lambda st: st["failed"].__setitem__(dst, remember))
                return 1
            later = ("If you choose Yes, Discord will open without Cinder until either app updates." if known
                     else "Cinder will try again at the next start.")
            ans = message_box(
                f"Cinder could not prepare Discord {ver} to run with plugins.\n\n{why}\n\n"
                f"Start Discord without Cinder using the original (stock) app?\n"
                f"{later}\n\n{STOCK_HELP}{a.log_details}", MB_YESNO | MB_ICONWARNING)
            if ans == IDYES:
                if known:
                    update_state(lambda st: st["failed"].__setitem__(dst, {"key": known["key"], "stock": True, "at": stamp()}))
                start_stock(src, a, "the build failed", retry=bool(known))
            return 1
        if reason:
            log.info("built %s", dst)
            prune(os.path.dirname(dst), a.keep, protect=(name,), source=a.source)

    if a.build_only or opened_without_cinder(a, src):
        return 0
    key = run_key(dst)
    if crash := crashed():
        why = f"Discord {ver} closed {crash['count']} times right after starting with Cinder"
        if crash.get("stock"):
            start_stock(src, a, why, tell=True, retry=True)
            return 0
        if ask_crash_fallback(a, ver, crash["count"]):
            update_state(lambda st: st["crashes"].get(key, {}).__setitem__("stock", True))
            start_stock(src, a, why, retry=True)
            return 0
        log.info("crashed %d times at start, trying with Cinder again (asked)", crash["count"])
        clear_crash_count(key)
    p = open_discord(a, exe)
    a.started = None if p is False else (p, key, src, exe)
    return 0


def ask_previous(a, ver, why, known):
    """A new build can't be made and the previous one is still there: IDYES (that one), IDNO (Discord
    without Cinder) or anything else (don't open Discord)."""
    later = ("Your choice is kept until either app updates. To retry sooner, open the Start menu and select Cinder (try again)."
             if known else "Cinder will try again at the next start.")
    return message_box(
        f"Cinder could not prepare Discord {ver} to run with plugins.\n\n{why}\n\n"
        f"The Cinder you used before is still there, and was made for this same Discord.\n\n"
        f"Yes: open Discord with the Cinder you used before\n"
        f"No: open Discord without Cinder (no plugins or themes)\n"
        f"Cancel: don't open Discord\n\n"
        f"{later}\n\n{STOCK_HELP}{a.log_details}", MB_YESNOCANCEL | MB_ICONWARNING)


def undo_update():
    """An update that was cut short (the power went) had this release already in place, and now it can't prepare Discord:
    the one from before goes back at once and opens Discord (updater.handoff_rollback). Returns whether that has begun."""
    if not buildinfo.FROZEN:
        return False
    try:
        return updater.handoff_rollback(updater.Paths(CINDER_HOME), start_detached, os.getpid(), wait=1, restart=True)
    except OSError as e:
        log.warning("update: %s", e)
        return False


def install_works():
    """An installer leaves a file in app until it is done (install.ps1 $CinderUnfinished), and while it is there, the next one
    puts the Cinder from before back. This one has opened Discord, so the file goes, should an install have left it."""
    path = os.path.join(os.path.dirname(os.path.abspath(sys.executable)), "install-unfinished")
    try:
        os.remove(path)
        log.info("the install of this Cinder was not finished, but it works: %s is removed", path)
    except FileNotFoundError:
        pass
    except OSError as e:
        log.warning("%s could not be removed: %s", path, e)


def ask_crash_fallback(a, ver, count):
    """True: start Discord without Cinder (and keep doing so until Discord or Cinder updates)."""
    return message_box(
        f"Discord {ver} closed {count} times right after starting with Cinder.\n\n"
        f"Start Discord without Cinder?\n\n"
        f"Choose Yes to leave Cinder off until either app updates. To retry sooner, open the Start menu and select Cinder (try again).\n"
        f"Choose No to try again with Cinder now.\n\n{STOCK_HELP}{a.log_details}", MB_YESNO | MB_ICONWARNING) == IDYES


def wait_with_links(proc, secs) -> int:
    """proc.wait(timeout=secs), with discord:// put back at LINK_LOOKS on the way (main() does it once more at the end)."""
    waited = 0
    for at in (t for t in LINK_LOOKS if t < secs):
        with contextlib.suppress(subprocess.TimeoutExpired):
            return proc.wait(timeout=at - waited)
        waited = at
        reassert_url_handler(load_config())     # (settings that can't be read name no handler: nothing is done)
    return proc.wait(timeout=secs - waited)


def another_open(a, exe):
    """Whether another Discord of this build is open. Windows can list the one that closed for a moment longer (GONE_SECS)."""
    same, ended = lambda path: os.path.normcase(os.path.realpath(path)), time.monotonic()
    while same(exe) in map(same, discord_procs(a).values()):
        if time.monotonic() - ended >= GONE_SECS:
            return True
        time.sleep(0.2)
    return False


def closed_early(a, rc, exe):
    """True AGAIN_TIMES times in a launcher's life: Discord ended by itself right after its start, in the way it sometimes
    does, and no other Discord of this build is open."""
    began, again = getattr(a, "began", None), getattr(a, "opened_again", 0)
    if rc & 0xFFFFFFFF != ABORTED or again >= AGAIN_TIMES or began is None or time.monotonic() - began > AGAIN_SECS:
        return False
    if another_open(a, exe):
        log.info("another Discord of this build is open: not opening it again")
        return False
    a.opened_again = again + 1
    return True


STAYS_CLOSED = ("Discord closed several times right after it started, so Cinder stopped opening it. Please open Discord again.\n\n"
                "If it keeps happening, Cinder will offer to start Discord without Cinder.")


def confirm_start(started, a, secs=CONFIRM_SECS):
    """Watch the Discord launch() started, outside the launcher lock. Still running after `secs`:
    a good start. Gone without a crash code: an ordinary exit. Both clear the crash count (a kill,
    KILLED_EXITS, leaves it as it is). Gone in the way of closed_early: opened again, which
    counts for nothing yet. Gone with a crash code: one more crash in a row for this
    build and runtime. When it was opened again AGAIN_TIMES times before that, the user is told that
    it stays closed. At CRASH_LIMIT the user is asked right away: Yes starts Discord without
    Cinder, No clears the count and starts the Cinder build again (watched the same way). Returns
    the last exit code, or None for a good start."""
    proc, key, src, exe = started
    rc = None
    while proc is not None:
        try:
            rc = wait_with_links(proc, secs)
        except subprocess.TimeoutExpired:
            if clear_crash_count(key):
                log.info("Discord with Cinder is still running after %d s following an earlier crash", secs)
            if getattr(a, "previous", False):   # says nothing about the Cinder that is installed now
                return None
            retry_shortcut(False)
            if buildinfo.FROZEN and not a.gate_only:   # (that Discord runs without Cinder's runtime)
                install_works()
            if buildinfo.FROZEN and updater.confirmed(updater.Paths(CINDER_HOME)):
                stays = os.path.isdir(updater.Paths(CINDER_HOME).prev)
                log.info("the new Cinder release started Discord: the previous one (app.prev) %s", "stays for now" if stays else "is removed")
            return None
        if (rc & 0xFFFFFFFF) in KILLED_EXITS:
            log.info("Discord was ended (exit 0x%08x) within %d s; crash count unchanged", rc & 0xFFFFFFFF, secs)
            return rc
        if not is_crash_exit(rc):
            clear_crash_count(key)
            log.info("Discord exited with %d within %d s (handed over to a running Discord?)", rc, secs)
            return rc
        if closed_early(a, rc, exe):
            log.warning("Discord closed right after its start (exit 0x%08x): opening it again (%d of %d), not counted",
                        rc & 0xFFFFFFFF, a.opened_again, AGAIN_TIMES)
            a.link_sent = False     # (it went to the Discord that closed)
            a.uncounted = True
            proc = open_discord(a, exe) or None     # (None when another start opened it meanwhile)
            continue

        def bump(st):
            c = st["crashes"].setdefault(key, {"count": 0})
            c["count"] += 1
            c["last"], c["code"] = stamp(), f"0x{rc & 0xFFFFFFFF:08x}"
            return c["count"]
        n = update_state(bump)
        log.error("Discord with Cinder crashed at start (exit 0x%08x, %d of %d); see cindercore.log", rc & 0xFFFFFFFF, n, CRASH_LIMIT)
        if n < CRASH_LIMIT:
            # (Another click can have opened it by now: then there is nothing to say.)
            if rc & 0xFFFFFFFF == ABORTED and getattr(a, "opened_again", 0) >= AGAIN_TIMES and not another_open(a, exe):
                log.warning("Discord was opened again %d times and closed each time: it stays closed, and the user is told", AGAIN_TIMES)
                message_box(STAYS_CLOSED + a.log_details, MB_OK | MB_ICONWARNING)
            return rc
        ver = os.path.basename(src).removeprefix("phoenix-")
        if ask_crash_fallback(a, ver, n):
            update_state(lambda st: st["crashes"].get(key, {}).__setitem__("stock", True))
            start_stock(src, a, f"Discord {ver} closed {n} times right after starting with Cinder", retry=True)
            return rc
        log.info("crashed %d times at start, trying with Cinder again (asked)", n)
        clear_crash_count(key)
        a.link_sent = False     # (it went to the Discord that crashed)
        proc = open_discord(a, exe) or None     # (None too when another start opened it meanwhile)
    return rc


def refresh_map(a, name, now=None):
    """Every few hours, look for a newer signed patch map than the one the build came from, or for the
    first one when Cinder scanned this Discord itself, and put it into the build for Discord's next start
    (mapapply.refresh_build). Quick when there is nothing to do; never raises."""
    try:
        import mapapply
        dst, now = os.path.join(a.out, name), time.time() if now is None else now
        with open(os.path.join(dst, "build.json"), encoding="utf-8") as f:
            info = json.load(f)
        if info.get("patcher_sha256") != buildinfo.patcher_hash():
            return   # (a build by another patcher is about to be made anew)
        last = load_state().get("map_checked")
        if isinstance(last, (int, float)) and 0 <= now - last < mapapply.REFRESH_EVERY:
            return
        update_state(lambda st: st.__setitem__("map_checked", int(now)))
        try:
            expect = buildinfo.win_discord(a.source, name)
        except buildinfo.UnknownChannel as e:     # (a build from a map knows it anyway)
            expect = None
            log.info("looking for a newer patch map: %s", e)
        gained, why = mapapply.refresh_build(
            dst, os.path.join(a.out, "maps"), expect=expect,
            lock=lambda: single_instance(os.path.join(CINDER_HOME, "launcher.lock"), timeout=30))
        if why:
            log.info("%s keeps its patch map: %s", name, why)
        elif gained is not None:
            log.info("%s has a newer patch map now, used from Discord's next start. New in it: %s", name,
                     ", ".join(gained) or "no more functions than before")
    except Exception as e:
        log.warning("refreshing the patch map of %s: %s: %s", name, type(e).__name__, e)


def map_check(source, out, version):
    """--map-check: the exit code (update.map_fits). Never raises; the log says why not."""
    buf = io.StringIO()
    try:
        name = buildinfo.folder_name(version)
        with contextlib.redirect_stdout(buf):
            import update
            fits = bool(buildinfo.parse_version(name)) and update.map_fits(source, out, name)
    except Exception as e:
        log.warning("looking for a patch map for Discord %s: %s: %s", version, type(e).__name__, e)
        fits = False
    for line in buf.getvalue().splitlines():
        log.info("map check: %s", line)
    log.info("Discord %s: %s", version, "a signed patch map fits it" if fits else "no signed patch map fits it")
    return 0 if fits else 1


def map_for_paused(a, name, now=None):
    """Whether a signed patch map fits the Discord build Cinder is paused for: looked for every few
    hours, in a child, as the check needs the patcher and reads all of Discord's files."""
    import mapapply
    now = time.time() if now is None else now
    last = load_state().get("paused_checked")
    if isinstance(last, dict) and last.get("name") == name and isinstance(last.get("at"), (int, float)) \
            and 0 <= now - last["at"] < mapapply.REFRESH_EVERY:
        return False
    update_state(lambda st: st.__setitem__("paused_checked", {"name": name, "at": int(now)}))
    args = ["--map-check", name.removeprefix("phoenix-"), "--source", a.source, "--out", a.out]
    return subprocess.call(self_command(*args), creationflags=0x08004000,   # no window, below normal priority
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) == 0


def stop_when_bad(a, cfg, name, now=None):
    """Every few hours, look whether the release's list says by now that this Discord build doesn't work
    with Cinder, also when Cinder runs on it already. Then Cinder is paused for it, and says so. Returns
    whether it is."""
    import mapapply
    now = time.time() if now is None else now
    last = load_state().get("list_checked")
    if isinstance(last, dict) and last.get("name") == name and isinstance(last.get("next"), (int, float)) \
            and 0 <= last["next"] - now <= mapapply.REFRESH_EVERY:
        return False
    ver, wait = name.removeprefix("phoenix-"), mapapply.REFRESH_EVERY
    try:
        bad = ver in updater.known_bad(updater_paths(a, name), cfg, load_config(RECORD_PATH))
    except Exception as e:   # (offline, a server that is down)
        log.info("watch: the list of Discord versions can't be read: %s: %s", type(e).__name__, str(e))
        bad, wait = False, LIST_RETRY
    if bad:
        pause(name)
    update_state(lambda st: st.pop("list_checked", None) if bad
                 else st.__setitem__("list_checked", {"name": name, "next": int(now + wait)}))
    if bad:
        log.warning("watch: Discord %s doesn't work with Cinder yet: paused", ver)
        text = (f"Discord {ver} does not work with Cinder yet, so Cinder is paused for it.\n\nFrom its next start, Discord "
                f"opens without Cinder. Cinder turns back on once it works with your version of Discord.\n\n{STOCK_HELP}")
        threading.Thread(target=message_box, args=(text, MB_OK | MB_ICONINFORMATION), name="bad-version", daemon=True).start()
    return bad


def check_before_start(a):
    """The watcher checks a new Discord build (install.ps1 -CheckUpdate). When none runs, do it here, or
    Discord would start without Cinder for good. That can take minutes, so a window says so and offers Discord
    without Cinder; the check then goes on. A second start meanwhile has the waiting window (wait_for_turn) until
    that check's answer. Returns True when this start is over: Discord was opened, or its window was closed.
    Not while Discord is open: that click is for the Discord there is."""
    if a.stock or a.gate_only or a.build_only or a.force or getattr(a, "was_open", False):
        return False
    if updater.lock_held(os.path.join(CINDER_HOME, "watch.lock")):
        return False
    late = expired(a)
    if late and late.mine and without_cinder(a):     # (the user chose that, and there is still no newer one for Cinder)
        return True

    def script():
        cfg = load_config()
        name = pick_build(a.source, cfg)
        return None if not name or isinstance(cfg, Unread) or is_paused(cfg, name) or may_build(cfg, name, os.path.join(a.out, name)) else cfg["check_update"]
    if not late and not script():
        return False
    over, busy, name = [], object(), pick_build(a.source, load_config())

    def stock():        # (which Discord is asked only now: the check can have brought another one)
        if stock_now(os.path.join(a.source, pick_build(a.source, load_config()) or name), a):
            over.append(1)

    def opened():       # (the window's timer asks: it only notes it, as sending a link can wait for seconds)
        if opened_meanwhile(a):
            over.append(1)
        return bool(over)

    def link():         # (the check goes on, whatever happens to the link)
        try:
            send_own_link(a)
        except OSError as e:
            log.warning("the link could not be sent: %s", e)

    def check():
        cfg = load_config()
        look = look_for_discord(a, cfg, 0) if late else None
        if look:
            rc = get_new_discord(a, cfg, look, busy=busy, opens=True)
            if rc is busy:
                return busy
        return run_check_update(script, busy=busy, opens=True)
    said = with_progress("Cinder", LATE_TEXT if late else CHECK_TEXT, check,
                         stock=None if late and not late.mine else stock, opened=opened, quiet=CHECK_QUIET, then=link)
    gc.collect()   # (that window's remains, as in wait_here)
    if said is busy:
        with contextlib.ExitStack() as held:
            def take():
                try:
                    held.enter_context(single_instance(os.path.join(CINDER_HOME, "check.lock"), timeout=0))
                    return True
                except TimeoutError:
                    return False
            return not wait_for_turn(a, take)
    if opened():        # also when that Discord was closed again since: this click has had its Discord
        link()          # (when there was no window; it is sent only once)
        pass_on_links(a)
        return True
    return bool(late and late.mine) and ask_too_old(a)


# A Discord that runs from Cinder's folders doesn't update itself, and stops working 14 days after Discord made it.
DISCORD_LASTS = discord_end.LASTS
DISCORD_SOON = discord_end.SOON     # so long before its end: time to get the new one, and to say something
DISCORD_SPARE = 86400       # Discord signs a build some hours after it made it: by that date its end is counted a day earlier
DISCORD_OLD = 7 * 86400     # the same without that date: so long after the download (it wasn't new any more then)
DISCORD_OUT = 3 * 86400     # a newer one has been out for so long, as far as this PC knows, before anything is said
DISCORD_EVERY = 6 * 3600    # seconds between looks for a newer Discord
DISCORD_LATE = 3600         # the same once the one here may have stopped working, whatever happened before
DISCORD_FAILED = 86400      # the same after the third download in a row that failed
DISCORD_FIRST = 300         # seconds after the watcher's start until the first one: Discord may be starting then too
DISCORD_LATEST = "https://discord.com/api/updates/distributions/phoenix/manifests/latest"


def discord_out(channel, arm):
    """The newest Discord version of this channel, from Discord's server, as (2, 0, 7). Raises when it can't be told."""
    r, _ = updater.open_url(f"{DISCORD_LATEST}?channel={channel}&platform=win&arch={'arm64' if arm else 'x64'}", timeout=20)
    with r:
        v = json.loads(r.read(1 << 20))["full"]["host_version"]
    found = buildinfo.parse_version("phoenix-" + ".".join(map(str, v)))
    if not found:
        raise ValueError(f"not a version: {str(v)[:60]}")
    return found


def signed_at(exe, downloaded):
    """When Discord signed this Discord.exe (its own file, not Cinder's copy), as a time, or 0 when it can't be told. Only for
    when to look, ask and tell. The signature itself is not checked, so this says nothing about whether to trust the file."""
    try:
        with open(exe, "rb") as f:
            head = f.read(4096)
            pe = int.from_bytes(head[0x3c:0x40], "little")
            if head[:2] != b"MZ" or head[pe:pe + 4] != b"PE\0\0" or head[pe + 24:pe + 26] != b"\x0b\x02":     # (64 bit)
                return 0
            at, size = (int.from_bytes(head[pe + n:pe + n + 4], "little") for n in (168, 172))      # the certificate table
            if not 0 < size <= 1 << 20 or at + size > os.fstat(f.fileno()).st_size:
                return 0
            f.seek(at)
            table = f.read(size)
        # signingTime (1.2.840.113549.1.9.5): a set with one UTCTime, YYMMDDhhmmssZ
        found = re.findall(rb"\x06\x09\x2a\x86\x48\x86\xf7\x0d\x01\x09\x05\x31\x0f\x17\x0d([0-9]{12})Z", table)
        import calendar  # only when the signing date is missing from launcher state
        times = [calendar.timegm(time.strptime("20" + t.decode(), "%Y%m%d%H%M%S")) for t in found]
    except (OSError, ValueError, OverflowError):
        return 0
    # It was signed before it was downloaded (an hour for clocks that differ), and not months before
    return min(times) if times and downloaded - 60 * 86400 <= min(times) and max(times) <= min(downloaded + 3600, time.time()) else 0


class Aged(NamedTuple):
    """The Discord that is here (discord_age)."""
    have: str           # phoenix-2.0.7
    here: tuple         # (2, 0, 7)
    channel: str
    ours: bool          # Cinder downloaded it
    st: dict            # launcher-state.json "newer_discord"
    old: bool           # it stops working in a few days
    late: bool          # it may have stopped working already
    mine: bool = False  # this PC has Discord's own app: Cinder runs a copy of it, or one that renews that copy
    end: int = 0        # when it stops working, or 0


made_of = {}    # (Discord.exe, its size and time) -> when_made


def when_made(name, exe, read=True):
    """When this Discord (phoenix-<version>) was made, by the date in its program, or 0. The program has some 570 MB, so it is read
    once for each version, and launcher-state.json keeps the date. read=False: only what is known already."""
    kept = load_state().get("discord_made")
    known = kept.get(name) if isinstance(kept, dict) else None
    if isinstance(known, int) and known > 0:
        return known
    key = exe, file_key(exe)
    if key not in made_of:
        if not read:
            return 0
        made_of[key] = made = discord_end.build_time(exe)

        def keep(st):
            old = st.get("discord_made")
            st["discord_made"] = {**(dict(list(old.items())[-3:]) if isinstance(old, dict) else {}), name: made}
        if made:
            update_state(keep)
    return made_of[key]


def discord_age(a, cfg, now=None, read=False):
    """The Discord here, when Cinder looks for newer ones (look_for_discord). Asks nobody. read: the date in the program may be
    looked up. That takes some seconds, so a start only does it when the signature's date says that the end may be here."""
    have, now = pick_build(a.source, cfg), time.time() if now is None else now
    here = buildinfo.parse_version(have) if have else None
    if not have or not here:
        return None
    channel, marker = CHANNEL, os.path.join(a.source, ".cinder-phoenix")
    ours = os.path.isfile(marker)
    if not cfg.get("check_update") or not os.path.isfile(cfg["check_update"]):
        return None
    exe = app_exe_path(os.path.join(a.source, have))
    if ours:
        try:
            with open(marker, encoding="utf-8", errors="replace") as f:
                said = f.read(200).split("\n")[1:2]
            downloaded = os.path.getmtime(marker)
        except OSError as e:
            log.info("watch: %s can't be read: %s", marker, e)
            return None
        if said and said[0].strip() in ("ptb", "canary"):     # (else "pinned" or "stable")
            channel = said[0].strip()
    elif is_paused(cfg, have) or os.path.normcase(os.path.abspath(a.source)) != os.path.normcase(os.path.abspath(DISCORD_SOURCE)):
        return None     # (paused: Discord's own app is the one that opens)
    else:
        try:
            downloaded = os.path.getctime(exe)      # (when it came to this PC)
        except OSError:
            return None
    kept = load_state().get("newer_discord")
    st: dict = kept if isinstance(kept, dict) and kept.get("have") == have else {"have": have}
    if not isinstance(st.get("signed"), int):
        st["signed"] = signed_at(exe, downloaded)
    by_signing = st["signed"] and st["signed"] + DISCORD_LASTS - DISCORD_SPARE
    made = when_made(have, exe, read or (by_signing or downloaded + DISCORD_LASTS) <= now)
    end = made + DISCORD_LASTS if made else by_signing
    old, late = bool(end) and now >= end - DISCORD_SOON, bool(end) and now >= end
    if not end and ours:    # an estimate: Discord made it some days before the download, so it stops working earlier
        old, late = now >= downloaded + DISCORD_OLD, now >= downloaded + DISCORD_LASTS
    return Aged(have, here, channel, ours, st, old, late, not ours or renews_own(a, cfg), end)


def expired(a):
    """The Discord that Cinder uses (Aged) when it is so old that it would only say so, else None. When Cinder downloaded it and
    there is no app of Discord's own, "Open Discord without Cinder now" would open the same one: no such button then."""
    aged = discord_age(a, load_config())
    return aged if aged and aged.late else None


def look_for_discord(a, cfg, up, asked=False, now=None):
    """Every few hours: whether Discord's server has a newer Discord than the one here. up: seconds this watcher runs. asked: the
    user clicked "Update now". Returns how install.ps1 -CheckUpdate has to look at it (check_update's look), or None.
    Who has Discord's own app gets that one from Discord, so Cinder only steps in shortly before the end (renews_own), and asks
    nothing: the page in Discord says it (tell_end)."""
    now = time.time() if now is None else now
    aged = discord_age(a, cfg, now, read=True)
    if not aged:
        return None
    have, here, channel, ours, st, old, late, mine, end = aged
    since = lambda k: now - st[k] if isinstance(st.get(k), (int, float)) and st[k] <= now else None
    most = DISCORD_LATE if late else DISCORD_FAILED     # (a "next" from before the one here ended doesn't hold it up)
    again = late and mine and not up and st.get("offline")      # (a start: the PC may be online again)
    if not asked and not again and (up < DISCORD_FIRST and not late or isinstance(st.get("next"), (int, float)) and 0 <= st["next"] - now <= most):
        return None
    st["next"], st["late"] = int(now + LIST_RETRY), late
    try:
        new = discord_out(channel, buildinfo.is_arm64(os.path.join(a.source, have)))
        if new <= here:
            st.pop("since", None)
        elif since("since") is None:
            st["since"] = int(now)
        offered = ".".join(map(str, new)) if new > here else ""
        if offered != st.get("new"):
            st.pop("why", None)   # the result belonged to a different download
        st["new"], st["offline"] = offered, False
        if mine and not end:    # (no date: a newer one that has been out for days says that this one is old)
            old = "since" in st and now - st["since"] >= DISCORD_OUT
        if mine and not (old or late or asked) or "since" not in st:
            st["next"] = int(now + min(DISCORD_EVERY, most))       # (else discord_looked says when)
    except Exception as e:      # (offline, or an answer that makes no sense)
        log.info("watch: Discord's newest version can't be read: %s: %s", type(e).__name__, e)
        new, st["offline"] = None, True
    out, told = since("since"), since("told")
    say = not mine and new and out is not None and (late or out >= DISCORD_OUT and old) and (told is None or told >= 86400)
    if say:         # before the question: nobody may answer it, or the PC goes off meanwhile
        st["told"] = int(now)
    update_state(lambda s: s.__setitem__("newer_discord", st))
    if not new or out is None:
        return None
    log.info("watch: Discord %s is out, and %s is here", ".".join(map(str, new)), have)
    if asked:
        return "now"
    if mine:
        return "late" if late else "quiet" if old else None
    return ("late" if late else "ask") if say else "quiet"


def get_new_discord(a, cfg, look, **kw):
    """Lets install.ps1 get the Discord that look_for_discord found. What run_check_update returns. Afterwards a.source is the
    folder of the Discord to use, and the state says whether it is another one (no_newer)."""
    was = pick_build(a.source, cfg)
    rc = run_check_update(cfg["check_update"], look=look, **kw)
    if rc is not None and rc is kw.get("busy"):
        discord_looked(look, None)
        return rc
    discord_looked(look, rc)
    mark_renewed(load_config())
    follow_source(a, load_config())
    if rc in (0, CHECK_ASKED, CHECK_FAILED) and pick_build(a.source, load_config()) == was:
        def stays(st):
            s = st.get("newer_discord")
            if isinstance(s, dict) and s.get("have") == was:
                s["why"] = "unsupported" if rc == 0 else "failed"
        update_state(stays)
    return rc


def no_newer(st):
    """Why there is no newer Discord yet, or an empty string until a download has been tried."""
    return "offline" if st.get("offline") else "none" if not st.get("new") else st.get("why") or ""


TOO_OLD = {"unsupported": "This version of Discord has stopped working, and Cinder doesn't support the new one yet.",
           "none": "This version of Discord has stopped working, and Discord hasn't released a new one yet.",
           "": "This version of Discord has stopped working, and Cinder couldn't get the new one."}
CLOCK_WRONG = "\n\nIf that can't be right, check the date and time of this PC."


def without_cinder(a):
    """The user chose Discord without Cinder until Cinder has a newer one, and nothing has changed since: opens it. Whether it did.
    When it's time for another look, that comes first, and so it does when the PC was offline."""
    st = load_state().get("newer_discord")
    if not isinstance(st, dict) or st.get("chose") != "stock" or st.get("offline") or st.get("have") != pick_build(a.source, load_config()):
        return False
    if not isinstance(st.get("next"), (int, float)) or not 0 <= st["next"] - time.time() <= DISCORD_LATE:
        return False
    return bool(stock_now(os.path.join(a.source, st["have"]), a))


def ask_too_old(a, now=None):
    """Discord with Cinder would only say that it is too old, there is no newer one for Cinder, and this PC has Discord's own app:
    so that one is offered. True when it was opened. Asked once a day when the answer is no."""
    now, aged = time.time() if now is None else now, expired(a)
    if not aged or not aged.mine:       # (it worked: the new one is here)
        return False
    st = aged.st
    if isinstance(st.get("kept_at"), (int, float)) and 0 <= now - st["kept_at"] < 86400:
        return False
    stock = st.get("chose") == "stock"
    if not stock:
        text = TOO_OLD.get(no_newer(st), TOO_OLD[""]) + "\n\nOpen Discord without Cinder for now? Cinder comes back by itself."
        if aged.end and now - aged.end > 30 * 86400:
            text += CLOCK_WRONG
        stock = ask_window("Cinder", f"{text}\n\n{STOCK_HELP}", "Open without Cinder", "Open it anyway")
        gc.collect()   # (that window's remains, as in wait_here)

    def answered(s):
        d = s.get("newer_discord")
        if not isinstance(d, dict) or d.get("have") != aged.have:       # (a new one came since, and it is too old as well)
            d = s["newer_discord"] = dict(st)
        d.pop("chose", None)
        d.update({"chose": "stock"} if stock else {"kept_at": int(now)})
    update_state(answered)
    return bool(stock and stock_now(os.path.join(a.source, aged.have), a))


def running_build(a):
    """(version, exe) of the Discord with Cinder that is open, or None."""
    for exe in discord_procs(a).values():
        name = os.path.basename(os.path.dirname(exe))
        if not is_stock(a, exe) and buildinfo.parse_version(name):
            return name, exe
    return None


def tell_end(a, cfg, usable, now=None, go=0, tried=0):
    """What the page in Discord says about the end of the Discord that is open (runtime/plugins/updater): discord-end.json.
    usable(name): "ready", "getting" or "" for a build. go: the runtime may close Discord, as the new one opens after it. tried:
    when a newer Discord that the user asked for was looked for."""
    now, run = time.time() if now is None else now, running_build(a)
    if not run:
        return None
    name, exe = run
    kept = load_state().get("newer_discord")
    # After a switch the last check can still describe the previous build.
    st: dict = kept if isinstance(kept, dict) and kept.get("have") == name else {}
    made = when_made(name, exe)
    end = made + DISCORD_LASTS if made else 0
    if not end and st.get("signed"):
        end = st["signed"] + DISCORD_LASTS - DISCORD_SPARE
    if not end:
        discord_end.say(CINDER_HOME, None)
        return None
    pick = pick_build(a.source, cfg)
    newer = bool(pick) and (buildinfo.parse_version(pick) or ()) > (buildinfo.parse_version(name) or ())
    can = usable(pick) if newer else ""
    day, at = discord_end.words(end)
    what = {"version": name.removeprefix("phoenix-"), "end": end, "day": day, "time": at,
            "ready": pick.removeprefix("phoenix-") if pick and can == "ready" else "", "getting": can == "getting",
            "why": "" if can or not newer and "next" not in st else "unsupported" if newer else no_newer(st), "go": go, "tried": tried}
    discord_end.say(CINDER_HOME, what)
    return what


RESTART_SECS = 60       # how long Discord may take to close for the new version


def restart_discord(a, cfg, usable):
    """The user wants the new Discord now: the runtime closes Discord once this says that it may, and Cinder opens it again."""
    what = tell_end(a, cfg, usable, go=int(time.time()))
    if not what or not what["ready"]:
        log.info("watch: the new Discord isn't ready, so Discord isn't restarted")
        tell_end(a, cfg, usable)
        return False
    end = time.monotonic() + RESTART_SECS
    while running_build(a):
        if time.monotonic() >= end:
            log.warning("watch: Discord did not close, so it isn't restarted")
            tell_end(a, cfg, usable)
            return False
        time.sleep(0.5)
    log.info("watch: opening Discord %s", what["ready"])
    cmd = self_command()
    start_detached(cmd[0], cmd[1:])
    return True


def discord_looked(look, rc):
    """After the check that look_for_discord asked for: when the next one is. A download that failed (some 230 MB) has
    time while the one here works, but not once that has ended ("late"). And when the check didn't get to its question, the
    user wasn't asked."""
    def change(st):
        s = st.get("newer_discord")
        if not isinstance(s, dict):
            return
        wait = DISCORD_EVERY
        if rc == 0:
            s.pop("fails", None)
        elif rc in (CHECK_ASKED, CHECK_FAILED, CHECK_STOPPED):
            s["fails"] = (s["fails"] if isinstance(s.get("fails"), int) else 0) + 1
            wait = DISCORD_EVERY if s["fails"] < 3 else DISCORD_FAILED
        else:       # (offline, or another check was running: nothing was downloaded)
            wait = LIST_RETRY
        if s.get("late"):
            wait = min(wait, DISCORD_LATE)
        s["next"] = int(time.time() + wait)
        if look != "quiet" and rc not in (0, CHECK_ASKED, CHECK_STOPPED):
            s.pop("told", None)
        log.info("watch: the next look for a newer Discord is in %d minutes", wait // 60)
    update_state(change)


CHECK_QUIET = 1.5      # seconds a check before a start may take before a window says so
CHECK_TEXT = ("Cinder is checking whether it works with this version of Discord.\n"
              "This can take a few minutes. Discord opens when it is done.")


LATE_TEXT = ("This version of Discord is too old, so Cinder is getting the new one.\n"
             "This can take a few minutes. Discord opens when it is done.")


LIST_RETRY = 900       # seconds until the list of Discord versions is asked for again after a failure
WATCH_INTERVAL = 120   # seconds between looks at the Discord folder


def self_command(*args):
    """The command line that runs this launcher again (installed Cinder.exe or cinder.py)."""
    if buildinfo.FROZEN:   # its folder says the channel
        return [sys.executable, *args]
    return [sys.executable, os.path.join(HERE, "cinder.py"), *(["--channel", CHANNEL] if CHANNEL != "stable" else []), *args]


def drop_sign_in_entry(exe=None):
    """A Cinder before 1.0 started this watcher at every sign-in. Its entry goes, when it is the one for this
    Cinder.exe. Returns whether it did."""
    if sys.platform != "win32" or not (exe or buildinfo.FROZEN):
        return False
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Run", 0,
                            winreg.KEY_QUERY_VALUE | winreg.KEY_SET_VALUE) as k:
            now = winreg.QueryValueEx(k, LNK_NAME)[0]
            if not isinstance(now, str) or now.lower() != f'"{exe or sys.executable}" --watch'.lower():
                return False
            winreg.DeleteValue(k, LNK_NAME)
    except FileNotFoundError:
        return False
    except OSError as e:
        log.warning("the old sign-in entry stays: %s", e)
        return False
    log.info("removed the old sign-in entry")
    return True


def watch(a):
    """Background mode: Discord updates itself, which installs a new
    phoenix-<ver> next to the old one and never touches Cinder's builds. Patch each new build as
    soon as it appears, so the next start of Cinder is instant and never falls back to stock.
    Each build runs in a child launcher (--build-only, below normal priority), so the patcher's
    memory is returned as soon as it is done. A build that failed is retried only when the
    Discord build, the runtime or the patcher changes. One watcher per user.
    The installed one is there while Discord is open (watched_discord): it starts with Discord, and ends once Discord is
    closed and a round without it is done, with the update that waited for that. From a checkout it runs until it is stopped."""
    drop_sign_in_entry()     # (also when another watcher runs already)
    while True:
        lock = single_instance(os.path.join(CINDER_HOME, "watch.lock"), timeout=0)
        try:
            lock.__enter__()
        except TimeoutError:
            log.info("watch: another watcher is running")
            return 0
        if watch_rounds(a) == "update":     # (watch.lock goes with this process: the update waits for its end)
            log.info("watch: the update runs from its own copy; this watcher stops")
            return 0
        lock.__exit__(None, None, None)
        # Another start may have seen this one still hold watch.lock, and so have started none.
        if not watched_discord(a):
            log.info("watch: Discord is closed, and nothing is left to do: this watcher ends")
            return 0


def watch_over(a):
    """Whether the installed watcher has nothing left to do, after a round that began without Discord."""
    if any(t.name in ("update-question", "bad-version") for t in threading.enumerate()):
        return False    # a window of its own is still open
    return not os.path.exists(updater.Paths(CINDER_HOME).request) and not watched_discord(a)


def watch_rounds(a):
    """The rounds of watch(). "update": one goes in now; "over": watch_over."""
    log.info("watch: started, every %d s", a.interval)
    failed = {}   # build name -> (patcher hash, runtime mtime) it failed with
    held = None    # the build that waits for Discord to close
    began = time.monotonic()
    asked = set()  # builds install.ps1 -CheckUpdate already ran for, without an error
    next_at = {}   # build name -> when it is checked again after CHECK_ASKED or CHECK_FAILED (monotonic: a changed clock doesn't matter)
    downloads = {}  # build name -> how often its check ended with CHECK_FAILED
    seen = {}      # Discord.exe files that were read and are the ones of their builds (check_build)
    if buildinfo.FROZEN:
        with contextlib.suppress(OSError):
            paths = updater.Paths(CINDER_HOME)
            updater.clean_stages(paths)
            if not updater.lock_held(paths.lock):   # this runs from app\: nothing to put back any more
                updater.clear_way_back(paths)
    def wait_after(name, rc):
        """After a check that ended with CHECK_ASKED or CHECK_FAILED: seconds until the next one."""
        wait = ASK_AGAIN
        if rc == CHECK_FAILED:
            downloads[name] = downloads.get(name, 0) + 1
            wait = DOWNLOAD_AGAIN[min(downloads[name], len(DOWNLOAD_AGAIN)) - 1]
        next_at[name] = time.monotonic() + wait
        log.info("watch: %s; the next check is in %d minutes",
                 "what the user chose didn't work" if rc == CHECK_ASKED else "the download failed", wait // 60)
        return wait

    def usable(cfg):
        """For tell_end: "ready" when Cinder can open that build of Discord now, "getting" when it still has to prepare it, "" when
        it doesn't support it."""
        def of(name):
            src, dst = os.path.join(a.source, name), os.path.join(a.out, name)
            if is_paused(cfg, name) or not may_build(cfg, name, dst):
                return ""
            phash = buildinfo.patcher_hash()
            if check_build(dst, src, runtime=a.runtime, app_access=config_app_access(cfg), patcher_hash=phash, seen=seen) is None:
                return "ready"
            return "" if failed.get(name, (None,))[0] == phash else "getting"
        return of
    tried = 0       # when the newer Discord that the user asked for was looked for
    woke, closes = None, (lambda st: closed_for_update(a, st)) if buildinfo.FROZEN else None
    while True:
        closed = buildinfo.FROZEN and not watched_discord(a)
        try:
            cfg = load_config()
            if isinstance(cfg, Unread):     # Cinder may be paused, or its updates off: the next round reads them again
                log.warning("watch: launcher.json can't be read, so nothing is done now")
                if closed and watch_over(a):
                    return "over"
                woke = idle(a.interval, closes=closes)
                continue
            settings_read(a, cfg)
            follow_source(a, cfg)
            reassert_url_handler(cfg)   # (a Discord that was started without the launcher took discord:// too)
            wanted = discord_end.asked(CINDER_HOME) if buildinfo.FROZEN else None
            if wanted == "restart":
                restart_discord(a, cfg, usable(cfg))
            if woke in ("restart", "closed"):   # only the update: Discord is about to close or has closed, nothing else changed
                again, woke = woke == "restart", None
                if buildinfo.FROZEN and update_round(a, cfg, pick_build(a.source, cfg)) == "exit":
                    return "update"
                woke = idle(a.interval, closes=closes if again else None)   # (once: the next one is a whole round)
                continue
            icons_again(a)
            name = pick_build(a.source, cfg)
            waits = time.monotonic() < next_at.get(name, 0)
            if name and name not in asked and not waits and cfg.get("check_update") and \
                    check_build(os.path.join(a.out, name), os.path.join(a.source, name), runtime=a.runtime,
                                app_access=config_app_access(cfg), patcher_hash=buildinfo.patcher_hash(), seen=seen):
                # A Discord build Cinder has not built yet: let the installer check that a Cinder
                # release supports it, and ask what to do when none does (it may pause Cinder).
                checked = name
                rc = run_check_update(cfg["check_update"])
                if rc == 0:
                    asked.add(name)
                elif rc in (CHECK_ASKED, CHECK_FAILED):
                    wait_after(name, rc)
                cfg = load_config()
                name = pick_build(a.source, cfg)
                if name != checked:   # it brought another Discord, or went back to one: that one's turn is next round
                    log.info("watch: the current Discord is %s now; looking at it next round", name)
                    woke = idle(a.interval, closes=closes)
                    continue
            elif name and not waits and is_paused(cfg, name) and cfg.get("check_update") and map_for_paused(a, name):
                # A patch map for it is out: install.ps1 lifts the pause, unless its list says no.
                run_check_update(cfg["check_update"])
                failed.pop(name, None)
                cfg = load_config()
            elif name and (not waits or wanted == "get") and (look := look_for_discord(a, cfg, time.monotonic() - began, wanted == "get")):
                get_new_discord(a, cfg, look)
                cfg = load_config()
                if pick_build(a.source, cfg) != name:   # it is there: checked and built at once, not a round later
                    continue
            if name and cfg.get("check_update") and not is_paused(cfg, name) and stop_when_bad(a, cfg, name):
                cfg = load_config()
            current = name   # the update check wants it even while Cinder is paused for it
            if name and is_paused(cfg, name):
                name = None
            if name:
                src, dst = os.path.join(a.source, name), os.path.join(a.out, name)
                phash = buildinfo.patcher_hash()
                key = (phash, os.path.getmtime(a.runtime) if os.path.isfile(a.runtime) else 0)
                reason = check_build(dst, src, runtime=a.runtime, app_access=config_app_access(cfg), patcher_hash=phash, seen=seen)
                running = reason and failed.get(name) != key and may_build(cfg, name, dst) and buildinfo.running_from(dst)
                if reason and not may_build(cfg, name, dst):
                    log.info("watch: %s is not patched yet: no check has said that Cinder may run on it", name)
                elif running:   # not a failure: a later round builds it
                    if held != name:
                        log.info("watch: %s needs a build (%s), but %s runs from the old one: waiting until it is closed", name, reason, running)
                    held = name
                elif reason and failed.get(name) != key:
                    held = None
                    log.info("watch: %s needs a build (%s)", name, reason)
                    args = ["--build-only", "--source", a.source, "--out", a.out, "--runtime", a.runtime]
                    BELOW_NORMAL = 0x00004000
                    rc = subprocess.call(self_command(*args), creationflags=BELOW_NORMAL | 0x08000000,
                                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    if rc == 0:
                        paused = is_paused(load_config(), name)
                        log.info("watch: %s %s", "paused for" if paused else "built", name)
                        failed.pop(name, None)
                    elif rc == updater.EXIT_IN_USE:   # (it may be closed again by now: only the child saw it)
                        log.info("watch: %s was not built, a file it needs was in use: trying again at the next look", name)
                        held = name
                    elif rc != updater.EXIT_REPORTED and (running := buildinfo.running_from(dst)):
                        # Discord was started while it was building, so the new build could not take the old one's place
                        log.info("watch: %s was not built (exit %d), %s runs from the old one: waiting until it is closed", name, rc, running)
                        held = name
                    else:
                        log.error("watch: build of %s failed (exit %d)", name, rc)
                        failed[name] = key
                elif not reason:
                    held = None
                    refresh_map(a, name)
            if wanted == "get":
                tried = int(time.time())
            if buildinfo.FROZEN and not isinstance(cfg, Unread):
                tell_end(a, cfg, usable(cfg), tried=tried)
                if update_round(a, cfg, current) == "exit":
                    return "update"
        except Exception:
            log.error("watch: %s", traceback.format_exc())
        if closed and watch_over(a):
            return "over"
        woke = idle(a.interval, closes=closes)


def update_waits(a, st=None):
    """Whether a release waits for Discord to close (updater.waiting)."""
    cfg = load_config()
    if isinstance(cfg, Unread):     # (Cinder may be paused, or its updates off)
        return False
    settings_read(a, cfg)
    name = pick_build(a.source, cfg)
    paths = updater.Paths(CINDER_HOME)
    with contextlib.suppress(OSError):   # (StateUnreadable too)
        return bool(updater.waiting(paths, cfg, st or updater.load_state(paths), name.removeprefix("phoenix-") if name else None))
    return False


def closed_for_update(a, st):
    """Whether a release waited for Discord to close, and it is closed now."""
    return update_waits(a, st) and not updater.busy(updater.Paths(CINDER_HOME), ignore={os.getpid(), *waiting_clicks()})


def waiting_clicks():
    """The start of Cinder that only waits for an update (wait_for_watcher, leave_prev): its pid, or nothing."""
    pid = load_state().get("update_click")
    path = updater.process_paths().get(pid) if isinstance(pid, int) else None
    exes = [os.path.join(CINDER_HOME, d, "Cinder.exe") for d in ("app", "app.prev")]
    return {pid} if path and os.path.normcase(path) in map(os.path.normcase, exes) else set()


@contextlib.contextmanager
def only_waits():
    """In here this start does nothing but wait for the update, which therefore doesn't wait for it (waiting_clicks). The state
    has room for one: with two of them the update waits its seconds, as it does for a release from before this."""
    update_state(lambda st: st.__setitem__("update_click", os.getpid()))
    try:
        yield
    finally:
        update_state(lambda st: st.get("update_click") == os.getpid() and st.pop("update_click"))


def idle(seconds, step=5, closes=None):
    """Sleep until the next round. Returns early: "request" when the runtime asks for something
    (update-request.json), "discord" when it asks for a new Discord (discord_end.asked), "restart" when a staged release waits for Discord to close for a
    restart the user asked for (then every few seconds, update round only), "closed" when closes(update.json) says that
    Discord is closed and a release waited for it; None at the end."""
    paths = updater.Paths(CINDER_HOME)
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        time.sleep(min(step, max(end - time.monotonic(), 0.1)))
        try:
            st = updater.load_state(paths)
        except updater.StateUnreadable:   # a round could do nothing now, not even with a request: it stays
            continue
        if os.path.exists(paths.request):
            return "request"
        if discord_end.waits(paths.home):
            return "discord"
        if st.get("restart") and st.get("state") == "staged" and updater.staged_latest(paths, st):
            return "restart"
        if closes and closes(st):
            return "closed"
    return None


def ask_paused_update(approval):
    """updater.tick's ask(): while Cinder is paused for this Discord build, stock Discord runs and
    has no Updater page, so a window asks whether to install the release that supports it. On its
    own thread, so the watcher keeps going. Yes writes an "install" request naming the release
    (version and build) and the Discord build that were shown: tick counts it only for those.
    (Nothing installs without this yes, also with a valid signature, unless the user chose "auto".)"""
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


def updater_paths(a, name):
    """updater.Paths, which also knows whether the Discord there is now is the one for Windows on ARM."""
    paths = updater.Paths(CINDER_HOME)
    paths.arm = bool(name) and buildinfo.is_arm64(os.path.join(a.source, buildinfo.folder_name(name)))
    return paths


def update_round(a, cfg, name):
    """The watcher's update round (installed Cinder.exe only): check, stage, start the applier. Not while Windows shuts
    down: Discord is closed by that too, and nothing would be left of the time an install takes."""
    if shutting_down():
        log.info("update: Windows is shutting down: not now")
        return None
    paths = updater_paths(a, name)
    record = load_config(paths.record)
    discord = name.removeprefix("phoenix-") if name else None
    try:
        return updater.tick(paths, cfg, record, discord, start=start_detached, my_pid=os.getpid(),
                            ask=ask_paused_update, runs=applier_runs, clicks=waiting_clicks)
    except updater.StateUnreadable as e:   # nothing was changed: the next round reads it again
        log.warning("update: %s; trying again later", e)
        return None


def applier_runs(proc):
    """Whether this copy, which was started to install an update, has said that it does (apply_update)."""
    return load_state().get("applier") == proc.pid


def shutting_down():
    import ctypes
    return sys.platform == "win32" and bool(ctypes.windll.user32.GetSystemMetrics(0x2000))   # SM_SHUTTINGDOWN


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
    Cinder's back, but only over a value that points into this Cinder's folder: that of the Cinder for PTB
    or Canary (Cinder\\ptb, Cinder\\canary) stays, and so does one written by Discord's own install,
    unless stock_dirs names it (stock Discord that Cinder itself started, while a build is paused or
    falls back: Cinder.exe starts stock for links then too). Returns the subkeys it rewrote."""
    # folder paths ending in a separator: "...\\Discord\\" must not match "...\\DiscordPTB\\"
    ours = [os.path.normcase(os.path.abspath(d)).lower().rstrip("\\/") + "\\" for d in [home or CINDER_HOME, *stock_dirs] if d]
    others = [ours[0] + ch + "\\" for ch in ("ptb", "canary")]
    done = []
    for sub, want in (("shell\\open\\command", cfg.get("url_handler")), ("DefaultIcon", cfg.get("url_icon"))):
        if not isinstance(want, str) or not want:
            continue
        try:
            now = read(sub)
            if isinstance(now, str) and now != want and any(d in now.lower() for d in ours) and not any(d in now.lower() for d in others):
                write(sub, want)
                done.append(sub)
        except OSError as e:
            log.warning("discord:// %s: %s", sub, e)
    if done:
        log.info("discord:// pointed at a Cinder build again: set back to %s", cfg.get("url_handler"))
    return done


MENU_SAVED = "start-menu.lnk"


def menu_icon():
    """Discord's icon in the Start menu, where install.ps1 looks for it (Menu-Icon)."""
    return os.path.join(os.environ.get("APPDATA") or "", "Microsoft", "Windows", "Start Menu", "Programs", "Discord.lnk")


def taken_shortcuts(record):
    """[(Discord.lnk path, where Discord's is saved)] for a Replace install: what it took over (install.json "takeover"), and the one
    in the Start menu, which Discord makes when it starts and there is none. Discord can do that after the install, or write over the one
    that Cinder made; then the record has no backup of it. install.ps1 (Restore-EntryPoints) gives it back by the name MENU_SAVED, but only
    looks in %APPDATA%'s Start menu: a redirected one is left alone."""
    if record.get("mode") != "Replace" or not isinstance(record.get("takeover"), list) or not record["takeover"]:
        return []
    out = [(t["path"], t["backup"]) for t in record["takeover"] if isinstance(t, dict) and t.get("kind") == "shortcut"
           and isinstance(t.get("path"), str) and isinstance(t.get("backup"), str) and t["backup"]]
    menu = os.path.join(programs_dir(), "Discord.lnk")
    if CHANNEL == "stable" and ntpath.normcase(menu) == ntpath.normcase(menu_icon()) and ntpath.normcase(menu) not in [ntpath.normcase(path) for path, _ in out]:
        out.append((menu, os.path.join(CINDER_HOME, "takeover", MENU_SAVED)))
    return out


def _file_sha(path):
    try:
        return buildinfo.sha256_file(path)
    except OSError:
        return None


def _read_lnk(path):
    """{"target", "args", "icon"} of a .lnk, or None: it can't be read, or it names no file."""
    try:
        info = shortcut.read(path)
    except OSError:
        return None
    return info if info["target"] else None


_LNK_RETRY = {}   # path -> (file SHA-256, failed tries, next try): a shortcut that cannot be read or written


def _lnk_failed(path, digest, now):
    """Back off: 2 minutes, doubling up to 6 hours, for this file (a changed file is tried at once)."""
    r = _LNK_RETRY.get(path)
    n = r[1] + 1 if r and r[0] == digest else 1
    _LNK_RETRY[path] = (digest, n, now + min(120 * 2 ** (n - 1), 6 * 3600))


def retake_shortcuts(record, exe, stock_dirs, read=_read_lnk, write=shortcut.change, sha=_file_sha, state_path=None, now=None):
    """Replace: the regular Discord writes its Discord.lnk again when it starts, and the user's usual icon then opens Discord
    without Cinder. Each one of taken_shortcuts (record(): install.json now) is looked at when its file changed since
    Cinder last saw it. One that starts Discord itself (a target in stock_dirs) opens Cinder again and keeps its icon. Discord's
    file is saved first, beside the original that the uninstall puts back; without that nothing is changed. The new icon is made
    in that folder too and then put in place as a whole, so a Cinder that is ended halfway leaves Discord's. One that points
    anywhere else is the user's and stays. Returns the paths taken back. The paths are Windows' (ntpath) whatever runs this."""
    entries = taken_shortcuts(record())
    if not entries:
        return []

    def inside(folders):
        return tuple(ntpath.normcase(ntpath.abspath(d)).rstrip("\\/") + "\\" for d in folders if d)

    dirs, own = inside(stock_dirs), inside([DISCORD_SOURCE])
    # (the installer makes Discord's icon in the Start menu read-only, so that Discord doesn't change it, and notes that)
    locked = {ntpath.normcase(t["path"]) for t in record().get("takeover") or [] if isinstance(t, dict) and t.get("locked") is True and isinstance(t.get("path"), str)}
    locked.add(ntpath.normcase(menu_icon()))
    seen = load_state(state_path).get("shortcuts")
    seen = dict(seen) if isinstance(seen, dict) else {}
    done, before = [], dict(seen)
    now = time.time() if now is None else now
    for path, backup in entries:
        digest = sha(path)
        failed = _LNK_RETRY.get(path)
        if digest is None or seen.get(path) == digest or failed and failed[0] == digest and now < failed[2]:
            continue
        log.info("%s is new or changed: looking at what it opens", path)     # (first: if Windows' own code ends Cinder here, this is the last line)
        info = read(path)
        if not info or not info.get("target"):      # (locked or half-written: not seen, so it is looked at again)
            _lnk_failed(path, digest, now)
            continue
        _LNK_RETRY.pop(path, None)
        # (the uninstall gives the one that no backup is recorded for to the Discord in its usual folder: only that one's is taken)
        roots = own if os.path.basename(backup) == MENU_SAVED else dirs
        target = ntpath.normcase(ntpath.abspath(info["target"]))
        relative = next((target[len(root):] for root in roots if target.startswith(root)), "")
        args = info.get("args") or ""
        # Only repair a stock launch. Leave custom commands and sign-in flags intact.
        direct = not args and re.fullmatch(r"(?:(?:app|phoenix)-[0-9.]+\\)?discord\.exe", relative)
        updater = relative == "update.exe" and re.fullmatch(r'--processStart (?:Discord\.exe|"Discord\.exe")', args, re.I)
        if not (direct or updater):
            seen[path] = digest
            continue

        def ours():
            """Reading took a while: an installer or uninstaller, another Cinder or the user can have been there since."""
            return sha(path) == digest and os.path.isfile(exe) and \
                not os.path.exists(os.path.join(os.path.dirname(exe), "install-unfinished")) and \
                (path, backup) in taken_shortcuts(record())
        seen.pop(path, None)    # (the next look reads the file that is there then, and notes that)
        folder, name = os.path.split(backup)
        new = os.path.join(folder, f"{name}.new-{os.getpid()}")     # (install.ps1 Remove-Later knows these names and keep's)
        icon = info.get("icon") or ""
        try:
            if not ours():
                continue
            try:
                os.makedirs(folder, exist_ok=True)
                shutil.copyfile(path, new)
                if sha(new) != digest:      # (somebody was quicker: that one isn't Discord's, so it isn't saved as Discord's)
                    continue
                keep.keep(new, folder, name)
                write(new, exe, os.path.dirname(exe), "Discord with Cinder", f"{info['target']},0" if not icon or icon.startswith(",") else icon)
                if not ours():
                    continue
                shortcut.put(new, path, ours)
                if ntpath.normcase(path) in locked:
                    with contextlib.suppress(OSError):
                        os.chmod(path, stat.S_IREAD)
            finally:
                if os.path.lexists(new):
                    os.remove(new)
        except OSError as e:      # (no right to write there, say: not every round)
            _lnk_failed(path, digest, now)
            log.warning("could not take %s back: %s", path, e)
            continue
        log.info("%s opened Discord without Cinder: it opens Cinder again", path)
        done.append(path)
    if seen != before:
        update_state(lambda st: st.__setitem__("shortcuts", seen), state_path)
    return done


def icons_again(a):
    """retake_shortcuts for the installed Cinder. Whatever goes wrong with an icon stops nothing else."""
    if not buildinfo.FROZEN:
        return
    try:
        exe = os.path.join(CINDER_HOME, "app", "Cinder.exe")     # (this one can run from app.prev, which an update deletes)
        if os.path.isfile(exe):
            retake_shortcuts(lambda: load_config(RECORD_PATH), exe, [a.source, DISCORD_SOURCE])
    except Exception:
        log.warning("Discord's shortcuts: %s", traceback.format_exc())


def installing_now(a):
    """While a new Cinder release goes in (update.lock held, update.json "applying"), app\\ is being
    swapped and patched: this launcher must not wait inside it. Starts Discord without Cinder, says
    why, and returns True. When Cinder's own updater is at work, Discord opens after it, with Cinder, and its window says so."""
    paths = updater.Paths(CINDER_HOME)
    # (who asks for Discord without Cinder, or with its access only, gets that)
    if exe := None if getattr(a, "stock", False) or getattr(a, "gate_only", False) else update_opens(a, paths):
        log.info("a Cinder update is being installed, and opens Discord when it is done")
        show_window(UPDATE_TITLE, exe=exe)
        return True
    try:
        unfinished = updater.load_state(paths).get("state") in updater.UNFINISHED
    except updater.StateUnreadable:   # then the lock alone says it
        unfinished = True
    if not unfinished or not updater.lock_held(paths.lock):
        return False   # update.lock is held only by an applier (install or rollback)
    name = buildinfo.pick_version(a.source)
    log.info("a Cinder update is being installed: starting Discord %s without Cinder this time", name)
    if name:
        # (it is open then: an install that ends after all opens no second one)
        update_state(lambda st: "applier" in st and st.__setitem__("update_wish", "none"))
        open_discord(a, app_exe_path(stock_folder(a, os.path.join(a.source, name))))
    # This process runs from app\, which the applier swaps: the note closes by itself.
    message_box("Cinder is installing an update, so Discord started without Cinder this time.\n\n"
                f"Wait a minute, then quit and reopen Discord to use Cinder.\n\n{STOCK_HELP}", MB_OK | MB_ICONINFORMATION, timeout=5)
    return True


UPDATE_TITLE = "Cinder update"
UPDATE_TEXT = "Cinder is putting in its update. Discord opens when it is done."
WATCHER_SECS = 8     # how long a click right after Discord was closed waits for the watcher to begin the install (it looks every 5 s)
UPDATE_QUIET = 0.5   # seconds an install before Discord opens may take before a window says so (the start before it took 1 or 2)


def installers(paths):
    """The copy of Cinder.exe that installs the release that waits: (its pids, its path), or None when none runs."""
    version = updater.load_state(paths).get("latest")
    if not version:
        return None
    exe = os.path.join(paths.stage(version), "app", "Cinder.exe")
    pids = [pid for pid, p in updater.process_paths().items() if os.path.normcase(p) == os.path.normcase(exe)]
    return (pids, exe) if pids else None


def update_opens(a, paths):
    """The program that installs an update now, asked to open Discord after it (with this start's link), or None. It says in
    launcher-state.json that it can be asked ("applier"), from its beginning until it looks for that wish at its end
    (apply_update). When it runs and doesn't say so, it is just starting or ending: then it is looked at for a moment. One that
    runs for HANG_SECS already may hang, and nobody waits for that. When that look takes longer, a window says why. A start
    that has waited for it in vain only looks once after that."""
    pids = []

    def wish(st):
        if st.get("applier") not in pids:
            return False
        now = st["update_wish"] = time.time()
        if list(a.discord_args or ()) != ["--start-minimized"]:
            st["update_visible"] = True
        if a.discord_args:
            st["links"] = [*left_links(st), [now, list(a.discord_args)]][-10:]
        return True

    def look():
        nonlocal pids
        end = time.monotonic() + (0 if getattr(a, "update_silent", False) else updater.LAUNCHER_ENDS)
        while found := installers(paths):
            pids, exe = found
            st = load_state()
            if pids == [st.get("applier_says")]:     # (it is done, and only its message is still open, or it looks at the icons)
                return None
            if st.get("applier") in pids and not 0 <= time.time() - (st.get("applier_at") or 0) < HANG_SECS:
                log.warning("the update has been going in for more than %d minutes: not waiting for it", HANG_SECS // 60)
                return None
            if st.get("applier") in pids and update_state(wish):
                st = load_state()   # (it may not have been saved; without an applier in it, the wish was taken already)
                return exe if "applier" not in st or st.get("update_wish", "none") != "none" else None
            if time.monotonic() >= end:
                a.update_silent = True      # (main() asks again after the check for a new Discord)
                break
            time.sleep(0.1)
        return None
    try:
        if installers(paths):
            return with_window(look, UPDATE_TITLE, UPDATE_TEXT, 1)
    except (OSError, ValueError, AttributeError) as e:   # (AttributeError: not on Windows)
        log.info("could not look for a running update: %s", e)
    return None


def install_before_start(a, argv):
    """Before Discord is opened: a release that the user agreed to and that waits for Discord to be closed goes in now
    (updater.before_start). True when it does; Discord opens after it, also when it fails. One try for each release in
    half an hour, whatever became of it, so this never goes round in circles."""
    watch_lock = os.path.join(CINDER_HOME, "watch.lock")
    if not buildinfo.FROZEN or argv and argv[0] != "--" or a.was_open or shutting_down():
        return False
    try:
        if updater.lock_held(watch_lock):   # the watcher does it itself, a few seconds after Discord was closed
            if wait_for_watcher(a, watch_lock) and installing_now(a):
                return True
            if updater.lock_held(watch_lock):
                return False
        updater.forget_restart(updater.Paths(CINDER_HOME))     # (no applier runs: installing_now looked for one)
        cfg = load_config()
        name = pick_build(a.source, cfg)
        if not name or isinstance(cfg, Unread) or is_paused(cfg, name) or not update_waits(a):
            return False
        paths = updater_paths(a, name)
        with single_instance(os.path.join(CINDER_HOME, "launcher.lock"), timeout=0):     # (not two starts at once)
            now, last = time.time(), load_state().get("update_start")
            mark = {"version": updater.load_state(paths).get("latest"), "at": int(now)}
            if isinstance(last, dict) and last.get("version") == mark["version"] and isinstance(last.get("at"), (int, float)) \
                    and 0 <= now - last["at"] < updater.RETRY_EVERY:
                return False
            if list(a.discord_args or ()) != ["--start-minimized"]:
                mark["visible_pid"] = os.getpid()
            update_state(lambda st: st.__setitem__("update_start", mark))
            if load_state().get("update_start") != mark:
                return False
            if not updater.before_start(paths, cfg, name.removeprefix("phoenix-"), start=start_detached, my_pid=os.getpid(),
                                        runs=applier_runs):
                return False
    except OSError as e:     # (another start is busy, or a file can't be read: Discord opens as always)
        log.info("the update waits: %s", e)
        return False
    leave_link(a)
    log.info("the update goes in first, and opens Discord")
    return True


def wait_for_watcher(a, watch_lock):
    """Discord was closed a moment ago, and the watcher is about to put in the update that waited for that: it looks every 5
    seconds. Waits for it, so that this start doesn't open the Cinder from before. True once it goes in."""
    cfg = load_config()
    if is_paused(cfg, pick_build(a.source, cfg)) or not update_waits(a):
        return False
    paths = updater.Paths(CINDER_HOME)

    def look():
        end = time.monotonic() + WATCHER_SECS
        while time.monotonic() < end and updater.lock_held(watch_lock):
            if installers(paths):
                return True
            time.sleep(0.25)
        return bool(installers(paths))
    with only_waits():   # (else this program keeps the watcher from it)
        return with_window(look, UPDATE_TITLE, UPDATE_TEXT, 1)


def with_window(fn, title, text, quiet, wanted=lambda: True):
    """fn() in a thread of its own; a window with text once it takes longer than quiet seconds and wanted() says so. Without a
    window it is the same."""
    result = {}

    def work():
        try:
            result["v"] = fn()
        except BaseException as e:
            result["error"] = e
    t = threading.Thread(target=work, daemon=True)
    t.start()
    t.join(quiet)
    while t.is_alive() and not wanted():
        t.join(0.3)
    if t.is_alive():
        try:
            with_progress(title, text, t.join, quiet=0)
        except Exception as e:
            log.warning("no window for it: %s: %s", type(e).__name__, e)
        t.join()
        gc.collect()   # (that window's remains, as in wait_here)
    if "error" in result:
        raise result["error"]
    return result["v"]


def leave_prev(a, argv):
    """True when this Cinder.exe was started from app.prev (updater.leave_prev) and another took over."""
    paths = updater.Paths(CINDER_HOME)
    if not buildinfo.FROZEN or a.build_only or \
            os.path.normcase(os.path.dirname(os.path.abspath(sys.executable))) != os.path.normcase(os.path.abspath(paths.prev)):
        return False
    log.info("started from app.prev")
    with only_waits():   # (the update waits for the starts from app.prev, and this one for the update)
        return updater.leave_prev(paths, start_detached, os.getpid(), argv, restart=not a.watch)


NOT_OPENED = "Discord didn't open. Please click its icon again."
SAYS_SECS = 600     # that message closes by itself after this long, and the icons get no longer: this program is the copy that installs updates


def after_install(a, paths, refused):
    """After an install or a way back, with its window gone and Discord started: the icons are put right (updater.icons_back), and
    beside that a message says so when Windows refused Discord's start. A new click waits for neither (update_opens)."""
    update_state(lambda st: st.__setitem__("applier_says", os.getpid()))
    try:
        icons = threading.Thread(target=updater.icons_back, args=(paths,), daemon=True)
        icons.start()
        if refused:
            message_box(NOT_OPENED + a.log_details, MB_OK | MB_ICONERROR, timeout=SAYS_SECS)
        icons.join(SAYS_SECS)
    finally:
        update_state(lambda st: st.get("applier_says") == os.getpid() and st.pop("applier_says"))


def take_start_minimized(st, a):
    """Use a queued sign-in flag on the first launch, before Discord can show its window.
    The previous launcher can have left it while handing over this update (install_before_start).
    A click during installation has its own timestamp in update_wish. Never promote other arguments."""
    started = st.get("applier_at")
    if not isinstance(started, (float, int)):
        return False
    mark = st.get("update_start")
    visible = st.get("update_visible")
    if a.restart and isinstance(mark, dict) and mark.get("version") == a.apply_update:
        at = mark.get("at")
        if isinstance(at, (int, float)) and 0 <= started - at <= updater.LAUNCHER_ENDS:
            started = at
            visible = visible or mark.get("visible_pid") == a.wait_pid and a.wait_pid is not None
    links = left_links(st)
    flags = [e for e in links if e[0] >= started and e[1] == ["--start-minimized"]]
    if not flags:
        return False
    st["links"] = [e for e in links if e not in flags]
    if not st["links"]:
        st.pop("links")
    # A user opening the app or following a link should still get a visible window.
    if visible or len(links) != len(flags):
        return False
    if "update_wish" in st:
        # A legacy bare start leaves no link. A single flag for a later request cannot hide it.
        return (not a.restart or len(flags) > 1) and any(e[0] == st["update_wish"] for e in flags)
    return a.restart


def apply_update(a):
    """Cinder.exe --apply-update VERSION, run from updates\\<version>\\app by the watcher (with
    --if-missing: by the RunOnce entry of a swap that was cut short)."""
    paths = updater_paths(a, a.discord_build)
    refused = []
    if a.if_missing:
        try:
            return updater.put_back(paths, a.apply_update, start=start_detached, restart=a.restart,
                                    wait=lambda: updater.wait_pid(a.wait_pid), clicks=waiting_clicks,
                                    not_opened=lambda: refused.append(True))
        finally:
            after_install(a, paths, refused)
    run = lambda cmd: subprocess.call(cmd, creationflags=0x00004000 | 0x08000000, stdin=subprocess.DEVNULL,
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                      timeout=updater.BUILD_TIMEOUT)   # killed and counted as a failure
    # A click meanwhile can ask for Discord (update_opens), until the end takes that wish: both under the state's lock, so
    # that none is lost.
    def wished(st):
        return st.get("update_wish", "none") != "none"

    minimized = False

    def start(exe, args):
        # The watcher keeps its own arguments. A refused start retries with the same flag.
        return start_detached(exe, ["--", "--start-minimized"] if minimized and not args else args)

    def opens():
        def take(st):
            nonlocal minimized
            minimized = take_start_minimized(st, a)
            asked = wished(st) or a.restart and st.get("update_wish") != "none"
            for k in ("applier", "applier_at", "update_wish", "update_visible"):
                st.pop(k, None)
            return asked
        return update_state(take)

    def starts(st):
        for k in ("update_wish", "update_visible", "applier_says"):   # (from before: of another install)
            st.pop(k, None)
        st.update(applier=os.getpid(), applier_at=time.time())
    update_state(starts)
    try:
        return with_window(lambda: updater.apply_update(paths, a.apply_update, run=run, start=start,
                                                        wait=lambda: updater.wait_pid(a.wait_pid), restart=opens,
                                                        discord_build=a.discord_build, roll_back_only=a.roll_back, clicks=waiting_clicks,
                                                        not_opened=lambda: refused.append(True)),
                           UPDATE_TITLE, UPDATE_TEXT, UPDATE_QUIET, wanted=lambda: a.restart or wished(load_state()))
    finally:
        after_install(a, paths, refused)     # (once the window is gone, and also when the install itself failed with an error)


def config_app_access(cfg):
    """launcher.json's app_access as update.build takes it: "auto" (where ported) or False."""
    return "auto" if cfg.get("app_access") is True else False


def save_app_access(on):
    """The installer window's choice: launcher.json's app_access, and install.json's "gate" where
    install.ps1 wrote one (its updates and repairs go by that). Every other key stays. Raises OSError
    when it can't be saved: a file that is there but can't be opened is never written over."""
    for path, key, value in ((RECORD_PATH, "gate", "Open" if on else "Leave"), (CONFIG_PATH, "app_access", on)):
        try:
            with open(path, encoding="utf-8-sig") as f:
                cfg = json.load(f)
        except FileNotFoundError:
            cfg = {}
        except ValueError:
            cfg = None
        if path == RECORD_PATH and not (cfg and isinstance(cfg, dict)):
            continue   # not an install.ps1 install, or a record nothing can read
        if not isinstance(cfg, dict):   # the launcher takes a broken file as empty; keep it beside the new one
            shutil.copyfile(path, path + ".broken")
            cfg = {"updates": "notify"}     # (it may have said that, or "off": not automatic because it is lost)
        if cfg.get(key) != value:
            cfg[key] = value
            updater.write_json(path, cfg)


CHECK_TIMEOUT = 3600   # seconds an install.ps1 -CheckUpdate may take, with its question
CHECK_ASKED = 4        # its exit code when the user answered, but what they chose failed (a download, a full disk)
ASK_AGAIN = 3600       # seconds until the watcher checks again after that, and so asks again
CHECK_FAILED = 5       # its exit code when a download or the unpacking failed without a question, also when it took too long
CHECK_STOPPED = 12     # not from the script: it was stopped after its question, which perhaps nobody answered (patient_call)
CHECK_LONGEST = 12 * 3600       # seconds after which it is stopped in any case
CHECK_SILENT = 1200    # seconds without news from a download, after which it is stopped (CHECK_TIMEOUT is over by then)
DOWNLOAD_AGAIN = 300, 900, 3600   # seconds until the watcher tries that again: the first time, the second, every later one


def run_check_update(script, busy=None, opens=False, look=None):
    """check_update(script), one at a time, or the user would be asked twice. script: its path, or a
    function that says it (None: no check is needed any more) once no other check runs. While another
    one runs, this starts none and returns busy. opens, look: see check_update.
    Without a lock that can be opened it checks all the same: a question asked twice is better than none."""
    path = os.path.join(CINDER_HOME, "check.lock")
    with contextlib.ExitStack() as held:
        try:
            held.enter_context(single_instance(path, timeout=0))
        except TimeoutError:         # (an OSError too, so it comes first)
            log.info("another check of Discord's version is running")
            return busy
        except OSError as e:
            log.warning("checking Discord's version without %s: %s", path, e)
        script = script() if callable(script) else script
        return check_update(script, **({"opens": True} if opens else {}), **({"look": look} if look else {})) if script else None


def patient_call(cmd, env):
    """The check for look_for_discord. Its download may take longer than CHECK_TIMEOUT, as long as something still arrives:
    a slow line would start from zero for ever. install.ps1 (Send-News) says so in a file, and there whether it has asked
    the user. Returns the exit code, CHECK_ASKED for any failure after the question, and CHECK_STOPPED or CHECK_FAILED when it
    was stopped."""
    fd, news = tempfile.mkstemp(prefix="cinder-check-")
    os.close(fd)

    def asked():
        with contextlib.suppress(OSError), open(news, encoding="utf-8", errors="replace") as f:
            return f.read(20).startswith("asked")
        return False
    try:
        p = subprocess.Popen(cmd, creationflags=0x08000000, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, env={**env, "CINDER_CHECK_NEWS": news})
        began = moved = time.monotonic()
        last = None
        while True:
            with contextlib.suppress(subprocess.TimeoutExpired):
                rc = p.wait(30)
                return CHECK_ASKED if rc and asked() else rc
            now = time.monotonic()
            with contextlib.suppress(OSError):
                at = os.stat(news).st_mtime_ns
                if at != last:
                    last, moved = at, now
            if now - began >= CHECK_LONGEST or now - began >= CHECK_TIMEOUT and now - moved >= CHECK_SILENT:
                break
        p.kill()
        p.wait()
        after = asked()
        log.error("watch: update check stopped%s after %d minutes, the last %d without news", ", its question was shown," if after else "",
                  (now - began) // 60, (now - moved) // 60)
        return CHECK_STOPPED if after else CHECK_FAILED
    finally:
        with contextlib.suppress(OSError):
            os.remove(news)


def check_update(script, opens=False, look=None):
    """install.ps1 -CheckUpdate -Gui: asks with a window when no Cinder release supports the new build.
    Returns its exit code: 0 when the check worked, whatever it said; None when it didn't run.
    opens: Discord is to open after it. The script does that itself when the user chooses to uninstall Cinder in its
    window, as the uninstall ends this process.
    look: the Discord here works, and this is only about a newer one (look_for_discord). "quiet": no question. "ask": this
    one is getting old, so it may ask. "late": it may have stopped working already, so an earlier "skip" doesn't count.
    "now": the user asked for it, so neither."""
    if not os.path.isfile(script):
        log.info("watch: %s is gone; not checking Discord updates", script)
        return
    cmd = ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-CheckUpdate", "-Gui",
           *(["-Channel", CHANNEL] if CHANNEL != "stable" else [])]
    log.info("watch: %s", " ".join(cmd))
    try:
        if look:
            rc = patient_call(cmd, {**os.environ, "CINDER_NEWER_DISCORD": look, **({"CINDER_OPENS_DISCORD": "1"} if opens else {})})
            log.info("watch: update check exited %d", rc)
            return rc
        rc = subprocess.call(cmd, creationflags=0x08000000, stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=CHECK_TIMEOUT,
                             env={**os.environ, "CINDER_OPENS_DISCORD": "1"} if opens else None)
        log.info("watch: update check exited %d", rc)
        return rc
    except subprocess.TimeoutExpired as e:      # (it was stopped, perhaps in the middle of a slow download)
        log.error("watch: update check failed: %s", e)
        return CHECK_FAILED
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
    ap.add_argument("--channel", default=CHANNEL, choices=tuple(buildinfo.CHANNEL_DIRS),
                    help="Discord's channel (stable, ptb, canary): PTB and canary get their own files "
                         "under %%LOCALAPPDATA%%\\Cinder\\<channel>")
    ap.add_argument("--source", help="official Discord folder (read only)")
    ap.add_argument("--out", default=DEFAULT_OUT, help=f"where patched builds live (default {DEFAULT_OUT})")
    ap.add_argument("--runtime", default=buildinfo.DEFAULT_RUNTIME, help="cindercore.dll to bundle")
    ap.add_argument("--keep", type=int, default=KEEP, help="builds to keep (default 2)")
    ap.add_argument("--force", action="store_true", help="rebuild even if the build looks current")
    # an installer the user ran: this Discord may be patched, no check has to come first
    ap.add_argument("--allow-build", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--map-check", metavar="VERSION", help=argparse.SUPPRESS)   # install.ps1 -CheckUpdate
    ap.add_argument("--build-only", action="store_true", help="build if needed, do not start Discord, no dialogs")
    ap.add_argument("--install-shortcut", action="store_true", help='create Start Menu shortcut "Cinder" and exit')
    ap.add_argument("--watch", action="store_true",
                    help="stay running and patch each new Discord build as soon as Discord installs it")
    ap.add_argument("--interval", type=int, default=WATCH_INTERVAL, help=argparse.SUPPRESS)
    ap.add_argument("--app-access", action="store_true",
                    help="also apply the app-access patch (Discord's access gate); fails where it is not ported")
    ap.add_argument("--gate-only", action="store_true",
                    help="Discord with only its access gate opened (no Cinder runtime, no plugins)")
    ap.add_argument("--set-app-access", choices=("on", "off"), help=argparse.SUPPRESS)   # CinderInstaller.exe
    ap.add_argument("--stock", action="store_true", help="start stock Discord Phoenix")
    ap.add_argument("--retry", action="store_true",
                    help="forget remembered build failures and crashes, then start with Cinder")
    # the watcher starts a staged release's own Cinder.exe with these (launcher/updater.py)
    ap.add_argument("--apply-update", metavar="VERSION", help=argparse.SUPPRESS)
    ap.add_argument("--wait-pid", type=int, default=0, help=argparse.SUPPRESS)
    ap.add_argument("--restart", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--discord-build", default=None, help=argparse.SUPPRESS)
    ap.add_argument("--roll-back", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--if-missing", action="store_true", help=argparse.SUPPRESS)
    if diagnostic:
        a, unknown = ap.parse_known_args(argv)
        if unknown or not a.doctor:
            raise argparse.ArgumentError(None, "invalid diagnostic arguments")
        a.config, a.config_readable = cfg, readable
    else:
        a = ap.parse_args(argv)
    a.source_given = a.source is not None
    a.source = a.source if a.source_given else source_of(cfg)
    a.discord_args = extra
    a.log_details = f"\n\nDetails: {LOG_PATH}"
    # --app-access: the patch must apply. launcher.json's app_access: where it is ported ("auto").
    a.app_access = True if (a.app_access or a.gate_only) else config_app_access(cfg)
    a.unread = isinstance(cfg, Unread)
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


def storage_failure(a, path, error):
    """Offer the official build without needing a log, lock, or launcher-state write. It is still opened like every
    other start (open_discord): one at a time as far as open.lock can be had, and not beside a Discord that is open."""
    if a.build_only or a.watch or a.install_shortcut:
        return 1
    if not hasattr(a, "was_open"):      # (before the question: another start can open Discord meanwhile)
        a.was_open = discord_exe(a) is not None
    if not a.stock:
        reason = error.strerror or str(error) or type(error).__name__
        text = (f"Cinder can't start right now. It couldn't open this file for writing.\n"
                f"{error.filename or path}\n{reason}\n\n"
                "Your settings and plugins are still there. Once the file is writable, "
                f"open Cinder again.\n\nOpen Discord without Cinder this time?\n\n{STOCK_HELP}")
        if message_box(text, MB_YESNO | MB_ICONWARNING) != IDYES:
            return 1
    try:
        name = pick_build(a.source, load_config())
        if not name:
            message_box(f"Cinder could not find Discord under\n{a.source}\n\nCheck your Discord installation.",
                        MB_OK | MB_ICONERROR)
            return 1
        open_discord(a, app_exe_path(stock_folder(a, os.path.join(a.source, name))))
    except (OSError, ValueError) as e:
        message_box(f"Cinder could not start Discord.\n\n{e}", MB_OK | MB_ICONERROR)
        return 1
    return 0 if a.stock else 1   # the requested Cinder launch failed


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    options = argv[:argv.index("--")] if "--" in argv else argv
    diagnostic = _diagnostic_options(options)
    if not diagnostic and argv and argv[0] == "--expand-brotli":
        return expand_brotli_cli(argv[1:])
    if not diagnostic and argv and argv[0] == "--fetch-installer":
        import newest
        return newest.main(argv[1:])
    ch = channel_from(argv, sys.executable if buildinfo.FROZEN else None)
    use_channel(ch if ch in buildinfo.CHANNEL_DIRS else "stable")   # a wrong --channel: argparse says so
    if diagnostic:
        return doctor_cli(options)
    dropped = inherited.drop_settings(os.environ, LOCAL, os.environ.get("APPDATA") or "", buildinfo.CHANNEL_DIRS.values())
    a = parse_args(argv)
    global answers_a_start
    answers_a_start = started_by_user(a)
    try:
        if setup_logging() is False:
            a.log_details = ""      # it goes on without a log, and no message names one
    except OSError as e:            # not even its folder can be made
        if a.stock or a.install_shortcut:
            return storage_failure(a, LOG_PATH, e)
        # A log failure should not stop startup, the watcher, its background builds or an update.
        # Each still needs its usual lock.
        a.log_details = ""
    log.info("cinder launcher: %s", " ".join(argv))
    if dropped:
        log.info("Discord's data settings came from an open Discord: not passed on")
    try:
        if a.map_check:
            return map_check(a.source, a.out, a.map_check)
        if a.install_shortcut:
            lnk = install_shortcut(a.source, a.out)
            print(f"created {lnk}")
            return 0
        if a.apply_update:
            return apply_update(a)
        if leave_prev(a, argv):
            return 0
        a.runtime = buildinfo.rename_old_runtime(a.runtime, os.path.join(CINDER_HOME, "app"))
        if a.watch:
            return watch(a)
        if regular_open(a):
            icons_again(a)      # (Discord is there: this click has had its answer)
            return 0
        if not hasattr(a, "was_open"):
            a.was_open = discord_exe(a) is not None
        a.began = time.time()
        if not a.build_only and installing_now(a):
            return 0
        if install_before_start(a, argv):
            return 0
        if check_before_start(a):
            start_watcher(a)
            if getattr(a, "stock_opened", False):
                after_stock(a)
            return 0
        if not a.build_only and installing_now(a):   # (that check can take minutes)
            pass_on_links(a)
            return 0
        with contextlib.ExitStack() as held:
            def take(timeout=0):
                try:
                    held.enter_context(single_instance(os.path.join(CINDER_HOME, "launcher.lock"), timeout=timeout))
                    return True
                except TimeoutError:
                    return False
            try:
                if a.build_only:   # the watcher's: nobody waits for a window
                    held.enter_context(single_instance(os.path.join(CINDER_HOME, "launcher.lock")))
                    ours = True
                else:
                    ours = take()
            except TimeoutError:
                raise   # another launcher is running, not a storage error
            except OSError as e:
                log.error("could not open launcher.lock: %s", e)
                return storage_failure(a, os.path.join(CINDER_HOME, "launcher.lock"), e)
            if not ours:
                if not wait_for_turn(a, take):
                    if getattr(a, "stock_opened", False):
                        start_watcher(a)
                        after_stock(a)
                    return 0
                # Asked again: an update that was cut short can be going back in since. (Only a look: nobody who has
                # launcher.lock ever waits for update.lock, as the one that installs waits for launcher.lock.)
                if installing_now(a):
                    pass_on_links(a)
                    return 0
            if a.set_app_access:
                save_app_access(a.set_app_access == "on")
                a.app_access = config_app_access(load_config())
            rc = launch(a)
        if not a.build_only:
            if rc == 0 and buildinfo.FROZEN and a.started and not a.gate_only and finishes_install(a):     # (a Discord without Cinder proves nothing)
                updater.finish_cut_short(updater_paths(a, pick_build(a.source, load_config())))   # (before a watcher looks)
            start_watcher(a)
            pass_on_links(a)     # of the starts that ended while this one waited for its turn
        show_notes(a)
        if a.started and not a.build_only:
            confirm_start(a.started, a)   # outside the lock: a second start is not held up
            start_watcher(a)     # (the same: that one's watcher can have ended with the first Discord)
            pass_on_links(a)     # (when the first Discord crashed and another one was opened)
            if not getattr(a, "previous", False):   # (that build keeps what it was made with)
                refresh_map(a, os.path.basename(a.started[2]))
        elif not getattr(a, "stock_opened", False):
            return rc
        if getattr(a, "stock_opened", False):
            after_stock(a)
        else:
            take_links_back(a, load_config())   # (Discord took discord:// while it started)
        return rc
    except Exception as e:
        log.error("launcher crashed:\n%s", traceback.format_exc())
        # Nobody asked for Discord, or (an update that closed it) updater.apply_update has opened it
        # again already: a question here would be a second start, and the watcher waits for this process.
        if a.build_only or a.watch or a.apply_update:
            return 1
        if getattr(a, "started", None):   # Discord is already on its way
            message_box(f"Cinder ran into a problem while opening Discord.\n\n{type(e).__name__}: {e}{a.log_details}", MB_OK | MB_ICONERROR)
        else:
            # Never no Discord: offer it without Cinder.
            if message_box(f"Cinder ran into a problem while opening Discord.\n\n{type(e).__name__}: {e}\n\n"
                           f"Start Discord without Cinder?\n\n{STOCK_HELP}{a.log_details}", MB_YESNO | MB_ICONERROR) == IDYES:
                try:
                    name = buildinfo.pick_version(a.source)
                    if not name:
                        raise FileNotFoundError(f"There is no Discord in {a.source}")
                    open_discord(a, app_exe_path(stock_folder(a, os.path.join(a.source, name))))
                except Exception as again:
                    log.error("Discord could not be started without Cinder either:\n%s", traceback.format_exc())
                    message_box(f"Discord could not be started.\n\n{again}{a.log_details}", MB_OK | MB_ICONERROR)
                else:
                    with contextlib.suppress(Exception):
                        pass_on_links(a)
        return 1


if __name__ == "__main__":
    sys.exit(main())
