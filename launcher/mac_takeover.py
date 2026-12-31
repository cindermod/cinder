"""Open Cinder when Discord opens (macOS): one Discord to click.

What starts "Discord" on a Mac, and how each start ends up in Cinder:

  Dock tile, Spotlight, Launchpad, Finder, Discord's login item, a notification click while
  nothing runs, a discord:// link: LaunchServices resolves all of these to /Applications/Discord.app
  (com.hnc.Discord and the discord scheme both resolve there). That app is Discord's small Rust
  launcher; it runs `/usr/bin/open` on ~/Library/Application Support/discord/phoenix-<ver>/Discord.app
  and exits.

Cinder never changes Discord's app bundles (Discord's own launcher is owned by whoever installed it,
is replaced by Discord's host updates, and Phoenix's folder is the read-only source of every build).
Instead:

  1. Fast paths, no stock window at all:
     - discord:// goes to "Cinder Link" (a tiny helper app inside Cinder.app), which hands the URL to
       Cinder; the previous handler is saved and put back on uninstall.
     - The Dock tile for Discord becomes Cinder, in the same place (saved; put back on uninstall).
     - Discord's own login item (a LaunchAgent plist Phoenix writes, label com.discord.launcher...)
       is pointed at Cinder.app instead of Discord's launcher (backed up; put back on uninstall).
  2. A backstop for everything else (Spotlight, Launchpad, Finder, notification clicks): a small
     LaunchAgent (`Cinder --redirect-watch`) sees a stock Phoenix process start, stops it before it
     shows a window and opens Cinder (with the URL / --start-minimized it was given).
     It only acts on this user's processes running exactly
     ~/Library/Application Support/discord/phoenix-<ver>/Discord.app/Contents/MacOS/Discord that
     started in the last MAX_AGE seconds, never on a Discord that was already running, never while
     Cinder allowed stock Discord (BYPASS_PATH, written when Cinder itself opens stock Discord) and at
     most LOOP_MAX times per LOOP_WINDOW seconds.
  3. Cinder's own copies carry LSEnvironment (DYLD_INSERT_LIBRARIES) in their Info.plist (see
     cinder_mac.build), so even a direct LaunchServices start of a copy (a Dock tile the user kept
     for the running copy) runs with Cinder.

None of this needs a permission prompt: no TCC service covers process listing, signals to one's
own processes, LaunchAgents in ~/Library/LaunchAgents, the Dock's preferences or URL handlers. macOS
shows a "Background Items Added" notice for the LaunchAgent (and lists it, switchable, under
Login Items & Extensions).
"""
import contextlib, ctypes, ctypes.util, json, logging, os, plistlib, re, signal, subprocess, tempfile, time
import posixpath, sys, urllib.parse

if not getattr(sys, "frozen", False):
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "patcher"))
import keep  # noqa: E402  (backups: written once, never over another)

HOME = os.path.expanduser("~")
CINDER_HOME = os.path.join(HOME, "Library", "Application Support", "Cinder")
STATE_PATH = os.path.join(CINDER_HOME, "takeover.json")
BACKUP_DIR = os.path.join(CINDER_HOME, "takeover")
BYPASS_PATH = os.path.join(CINDER_HOME, "stock-allowed")   # "<epoch until>": stock Discord may start
INSTALLED_APP = os.path.join(HOME, "Applications", "Cinder.app")
LINK_REL = os.path.join("Contents", "Helpers", "Cinder Link.app")
LINK_ID = "dev.inimi.cinder.link"
CINDER_ID = "dev.inimi.cinder"
DISCORD_ID = "com.hnc.Discord"
SCHEME = "discord"
DISCORD_SOURCE = os.path.join(HOME, "Library", "Application Support", "discord")
STOCK_HOSTS = ("/Applications/Discord.app", os.path.join(HOME, "Applications", "Discord.app"))
LAUNCH_AGENTS = os.path.join(HOME, "Library", "LaunchAgents")
AGENT_LABEL = "dev.inimi.cinder.redirect"
AGENT_PATH = os.path.join(LAUNCH_AGENTS, AGENT_LABEL + ".plist")
DISCORD_AGENT_PREFIX = "com.discord.launcher"
LSREGISTER = ("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework"
              "/Support/lsregister")

MAX_AGE = 20.0          # s: only a stock Phoenix younger than this is redirected
BYPASS_SECONDS = 90.0   # s: how long "stock Discord allowed" lasts after Cinder opens it
LOOP_WINDOW, LOOP_MAX = 60.0, 3
POLL = 0.25             # s between process scans
HOUSEKEEP = 60.0        # s between state / login item checks
STOP_WAIT = 2.0         # s for a stopped Phoenix to exit after SIGTERM before SIGKILL

log = logging.getLogger("cinder")
# Not on Windows, where the unit tests also run.
SIGSTOP, SIGCONT = getattr(signal, "SIGSTOP", 17), getattr(signal, "SIGCONT", 19)
SIGKILL, SIGTERM = getattr(signal, "SIGKILL", 9), signal.SIGTERM
_PHOENIX_BIN = re.compile(r"phoenix-\d+\.\d+\.\d+/Discord\.app/Contents/MacOS/Discord")


# ---------------------------------------------------------------- decisions (unit tested)

def is_stock_phoenix(path, source=DISCORD_SOURCE):
    """True for Discord's own Phoenix binary: <source>/phoenix-<ver>/Discord.app/Contents/MacOS/Discord.
    Nothing else: not Discord's launcher, not Cinder's copies, not a copy anywhere else."""
    if not path:
        return False
    prefix = posixpath.realpath(source).rstrip("/") + "/"   # posixpath: the unit tests run on Windows too
    for p in {path, posixpath.realpath(path)}:
        if p.startswith(prefix) and _PHOENIX_BIN.fullmatch(p[len(prefix):]):
            return True
    return False


def decide(path, uid, started, now, *, my_uid, source=DISCORD_SOURCE, bypass_until=0.0, recent=(),
           max_age=MAX_AGE, loop_max=LOOP_MAX, loop_window=LOOP_WINDOW):
    """(redirect?, reason) for one process. `recent`: times of earlier redirects."""
    if uid != my_uid:
        return False, "another user's process"
    if not is_stock_phoenix(path, source):
        return False, "not stock Phoenix"
    if started is None:
        return False, "start time unknown"
    age = now - started
    if age > max_age:
        return False, f"already running for {age:.0f} s"
    if started <= bypass_until:
        return False, "stock Discord allowed by Cinder"
    if sum(1 for t in recent if now - t < loop_window) >= loop_max:
        return False, "loop guard: too many redirects in a row"
    return True, f"started {age:.1f} s ago"


def forward_args(args):
    """What a redirected Phoenix was started with that Cinder passes on: discord:// URLs (also the
    `--url -- URL` form) and --start-minimized (Discord's login item). Nothing else."""
    out = []
    for a in args:
        if a == "--start-minimized" and a not in out:
            out.append(a)
        elif a.lower().startswith(SCHEME + "://") and a not in out:
            out.append(a)
    return out


def split_urls(argv):
    """(other args, discord:// URLs): what LaunchServices / Cinder Link put on Cinder's command line."""
    rest, urls = [], []
    for a in argv:
        (urls if a.lower().startswith(SCHEME + "://") else rest).append(a)
    return rest, urls


def parse_procargs(buf):
    """KERN_PROCARGS2 bytes -> (argv, env dict)."""
    if len(buf) < 4:
        return [], {}
    argc = int.from_bytes(buf[:4], "little")
    pos = buf.find(b"\0", 4)               # end of the exec path
    if pos < 0:
        return [], {}
    while pos < len(buf) and buf[pos] == 0:
        pos += 1
    items = buf[pos:].split(b"\0")
    argv = [x.decode("utf-8", "replace") for x in items[:argc]]
    env = {}
    for x in items[argc:]:
        if not x:
            break
        k, _, v = x.decode("utf-8", "replace").partition("=")
        env[k] = v
    return argv, env


def bypass_until(path=BYPASS_PATH):
    try:
        with open(path, encoding="utf-8") as f:
            return float(f.read().strip() or 0)
    except (OSError, ValueError):
        return 0.0


def app_of_exe(exe):
    """.../Cinder.app/Contents/MacOS/Cinder -> .../Cinder.app"""
    return posixpath.dirname(posixpath.dirname(posixpath.dirname(exe)))


def agent_plist(exe):
    """The LaunchAgent that runs the redirect watcher in the user's GUI session."""
    return {
        "Label": AGENT_LABEL,
        "ProgramArguments": [exe, "--redirect-watch", "--app", app_of_exe(exe)],
        "RunAtLoad": True,
        "KeepAlive": {"SuccessfulExit": False},   # restart after a crash, not after a clean stop
        "ThrottleInterval": 10,
        "ProcessType": "Interactive",             # timers are not coalesced: it must be quick
        "LimitLoadToSessionType": "Aqua",
        "AssociatedBundleIdentifiers": [CINDER_ID],   # Login Items lists it under Cinder
        "StandardOutPath": "/dev/null",
        "StandardErrorPath": "/dev/null",
    }


# Dock: com.apple.dock persistent-apps items

def file_url(path):
    return "file://" + urllib.parse.quote(path.rstrip("/")) + "/"


def dock_item_path(item):
    try:
        s = item["tile-data"]["file-data"]["_CFURLString"]
    except (KeyError, TypeError):
        return None
    if not isinstance(s, str):
        return None
    if s.startswith("file://"):
        s = urllib.parse.unquote(urllib.parse.urlparse(s).path)
    return s.rstrip("/") or None


def dock_tile(app, label="Cinder", bundle_id=CINDER_ID):
    return {"tile-type": "file-tile",
            "tile-data": {"file-label": label, "bundle-identifier": bundle_id,
                          "file-data": {"_CFURLString": file_url(app), "_CFURLStringType": 15}}}


def dock_takeover(items, hosts, app):
    """Cinder takes the place of Discord's Dock tile. Returns (new items, saved or None);
    saved = {"index": i, "item": Discord's tile} for dock_restore. Without a Discord tile nothing
    changes (the installer's "Add to the Dock" decides then). A second Cinder tile is dropped."""
    hosts = {h.rstrip("/") for h in hosts}
    idx = next((i for i, it in enumerate(items) if dock_item_path(it) in hosts), None)
    if idx is None:
        return list(items), None
    saved = {"index": idx, "item": items[idx]}
    out = []
    for i, it in enumerate(items):
        if i == idx:
            out.append(dock_tile(app))
        elif dock_item_path(it) != app.rstrip("/"):
            out.append(it)
        elif "cinder" not in saved:
            saved["cinder"] = {"index": i, "item": it}   # the user's own Cinder tile: back on restore
    return out, saved


def dock_restore(items, saved, app, hosts):
    """Discord's tile back where Cinder's is (or where it was), and the user's own Cinder tile, if
    takeover dropped one, back where it was (the installer's uninstall removes Cinder's tiles)."""
    if not saved or not isinstance(saved.get("item"), dict):
        return list(items)
    hosts = {h.rstrip("/") for h in hosts}
    if any(dock_item_path(it) in hosts for it in items):
        return list(items)            # the user put Discord back already
    out = list(items)
    idx = next((i for i, it in enumerate(out) if dock_item_path(it) == app.rstrip("/")), None)
    if idx is not None:
        out[idx] = saved["item"]
    else:
        out.insert(min(max(int(saved.get("index", len(out))), 0), len(out)), saved["item"])
    own = saved.get("cinder")
    if isinstance(own, dict) and isinstance(own.get("item"), dict) and \
            not any(dock_item_path(it) == app.rstrip("/") for it in out):
        out.insert(min(max(int(own.get("index", len(out))), 0), len(out)), own["item"])
    return out


# Discord's login item: ~/Library/LaunchAgents/com.discord.launcher...plist

def is_discord_login_item(d, hosts):
    if not isinstance(d, dict):
        return False
    args = d.get("ProgramArguments")
    if not isinstance(args, list):
        return False
    hosts = {h.rstrip("/") for h in hosts}
    label = str(d.get("Label", ""))
    return label.startswith(DISCORD_AGENT_PREFIX) and any(
        isinstance(a, str) and a.rstrip("/") in hosts for a in args)


def login_item_rewrite(d, hosts, app):
    """Discord's login item with Cinder.app in place of Discord's launcher, or None if it is not
    Discord's (or already points at Cinder)."""
    if not is_discord_login_item(d, hosts):
        return None
    hosts = {h.rstrip("/") for h in hosts}
    new = dict(d)
    new["ProgramArguments"] = [app if isinstance(a, str) and a.rstrip("/") in hosts else a
                               for a in d["ProgramArguments"]]
    return new


def points_at(d, app):
    return isinstance(d, dict) and isinstance(d.get("ProgramArguments"), list) and \
        any(isinstance(a, str) and a.rstrip("/") == app.rstrip("/") for a in d["ProgramArguments"])


# ---------------------------------------------------------------- macOS calls (side effects)

class _BsdInfo(ctypes.Structure):   # struct proc_bsdinfo (sys/proc_info.h)
    _fields_ = [("pbi_flags", ctypes.c_uint32), ("pbi_status", ctypes.c_uint32),
                ("pbi_xstatus", ctypes.c_uint32), ("pbi_pid", ctypes.c_uint32),
                ("pbi_ppid", ctypes.c_uint32), ("pbi_uid", ctypes.c_uint32), ("pbi_gid", ctypes.c_uint32),
                ("pbi_ruid", ctypes.c_uint32), ("pbi_rgid", ctypes.c_uint32), ("pbi_svuid", ctypes.c_uint32),
                ("pbi_svgid", ctypes.c_uint32), ("rfu_1", ctypes.c_uint32), ("pbi_comm", ctypes.c_char * 16),
                ("pbi_name", ctypes.c_char * 32), ("pbi_nfiles", ctypes.c_uint32), ("pbi_pgid", ctypes.c_uint32),
                ("pbi_pjobc", ctypes.c_uint32), ("e_tdev", ctypes.c_uint32), ("e_tpgid", ctypes.c_uint32),
                ("pbi_nice", ctypes.c_int32), ("pbi_start_tvsec", ctypes.c_uint64),
                ("pbi_start_tvusec", ctypes.c_uint64)]


_libc = None


def libc():
    global _libc
    if _libc is None:
        _libc = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
        _libc.proc_listallpids.argtypes = [ctypes.c_void_p, ctypes.c_int]
        _libc.proc_pidpath.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]
        _libc.proc_pidinfo.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int]
        _libc.sysctl.argtypes = [ctypes.POINTER(ctypes.c_int), ctypes.c_uint, ctypes.c_void_p,
                                 ctypes.POINTER(ctypes.c_size_t), ctypes.c_void_p, ctypes.c_size_t]
    return _libc


def list_pids():
    lc = libc()
    n = lc.proc_listallpids(None, 0)
    buf = (ctypes.c_int * (max(n, 256) + 256))()
    n = lc.proc_listallpids(buf, ctypes.sizeof(buf))
    return [p for p in buf[:max(n, 0)] if p > 0]


def pid_path(pid):
    buf = ctypes.create_string_buffer(4096)
    n = libc().proc_pidpath(pid, buf, 4096)
    return buf.raw[:n].decode("utf-8", "replace") if n > 0 else None


def pid_info(pid):
    """(uid, start time as epoch seconds) or (None, None)."""
    info = _BsdInfo()
    n = libc().proc_pidinfo(pid, 3, 0, ctypes.byref(info), ctypes.sizeof(info))   # PROC_PIDTBSDINFO
    if n != ctypes.sizeof(info):
        return None, None
    return info.pbi_uid, info.pbi_start_tvsec + info.pbi_start_tvusec / 1e6


def pid_args(pid):
    """(argv, env) of one of this user's processes (KERN_PROCARGS2), or ([], {})."""
    lc = libc()
    argmax = ctypes.c_int(0)
    size = ctypes.c_size_t(ctypes.sizeof(argmax))
    mib = (ctypes.c_int * 2)(1, 8)    # CTL_KERN, KERN_ARGMAX
    if lc.sysctl(mib, 2, ctypes.byref(argmax), ctypes.byref(size), None, 0) != 0:
        return [], {}
    buf = ctypes.create_string_buffer(argmax.value)
    size = ctypes.c_size_t(argmax.value)
    mib = (ctypes.c_int * 3)(1, 49, pid)   # CTL_KERN, KERN_PROCARGS2
    if lc.sysctl(mib, 3, buf, ctypes.byref(size), None, 0) != 0:
        return [], {}
    return parse_procargs(buf.raw[:size.value])


def option_key_held():
    """True while the Option key is down (start Cinder with Option held: stock Discord)."""
    try:
        cg = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
        cg.CGEventSourceFlagsState.argtypes = [ctypes.c_int32]
        cg.CGEventSourceFlagsState.restype = ctypes.c_uint64
        return bool(cg.CGEventSourceFlagsState(0) & 0x00080000)   # combined session, kCGEventFlagMaskAlternate
    except (OSError, AttributeError):
        return False


_cf = None


def _cfstr(s):
    return _cf.CFStringCreateWithCString(None, s.encode(), 0x08000100)


def _pystr(ref):
    if not ref:
        return None
    buf = ctypes.create_string_buffer(1024)
    ok = _cf.CFStringGetCString(ref, buf, 1024, 0x08000100)
    _cf.CFRelease(ref)
    return buf.value.decode() if ok else None


def _ls():
    global _cf
    if _cf is None:
        _cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
        _cf.CFStringCreateWithCString.restype = ctypes.c_void_p
        _cf.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]
        _cf.CFStringGetCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_long, ctypes.c_uint32]
        _cf.CFRelease.argtypes = [ctypes.c_void_p]
    cs = ctypes.CDLL("/System/Library/Frameworks/CoreServices.framework/CoreServices")
    cs.LSCopyDefaultHandlerForURLScheme.restype = ctypes.c_void_p
    cs.LSCopyDefaultHandlerForURLScheme.argtypes = [ctypes.c_void_p]
    cs.LSSetDefaultHandlerForURLScheme.restype = ctypes.c_int32
    cs.LSSetDefaultHandlerForURLScheme.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    return cs


def url_handler(scheme=SCHEME):
    """The bundle id set as default handler for scheme, or None (LaunchServices then picks)."""
    cs = _ls()
    s = _cfstr(scheme)
    try:
        return _pystr(cs.LSCopyDefaultHandlerForURLScheme(s))
    finally:
        _cf.CFRelease(s)


def set_url_handler(bundle_id, scheme=SCHEME):
    cs = _ls()
    s, b = _cfstr(scheme), _cfstr(bundle_id)
    try:
        return cs.LSSetDefaultHandlerForURLScheme(s, b)
    finally:
        _cf.CFRelease(s)
        _cf.CFRelease(b)


def _run(cmd, inp=None):
    try:
        r = subprocess.run(cmd, input=inp, capture_output=True, stdin=None if inp is not None else subprocess.DEVNULL)
    except OSError as e:
        log.info("%s: %s", cmd[0], e)
        return 1, b""
    if r.returncode != 0:
        log.info("%s -> %d %s", " ".join(cmd), r.returncode, r.stderr.decode(errors="replace").strip()[:200])
    return r.returncode, r.stdout


def lsregister(app):
    if os.path.isdir(app):
        _run([LSREGISTER, "-f", app])


def dock_read():
    rc, out = _run(["/usr/bin/defaults", "export", "com.apple.dock", "-"])
    if rc != 0:
        return None
    try:
        return plistlib.loads(out)
    except Exception:
        return None


def dock_paths(domain):
    return [dock_item_path(i) for i in (domain or {}).get("persistent-apps") or []]


def dock_write(domain, tries=4, settle=1.5):
    """Write the Dock's preferences and restart it. A Dock that is still starting (from a change
    a moment ago) can write its old tiles back, so check what it kept and write again."""
    want = dock_paths(domain)
    for _ in range(tries):
        rc, _ = _run(["/usr/bin/defaults", "import", "com.apple.dock", "-"], inp=plistlib.dumps(domain))
        if rc != 0:
            return False
        _run(["/usr/bin/killall", "Dock"])
        time.sleep(settle)
        if dock_paths(dock_read()) == want:
            return True
        log.info("Dock wrote its old tiles back; again")
    return False


def gui_domain():
    return f"gui/{os.getuid()}"


def agent_loaded():
    return _run(["/bin/launchctl", "print", f"{gui_domain()}/{AGENT_LABEL}"])[0] == 0


def agent_stop():
    _run(["/bin/launchctl", "bootout", f"{gui_domain()}/{AGENT_LABEL}"])


def agent_start(exe):
    os.makedirs(LAUNCH_AGENTS, exist_ok=True)
    with open(AGENT_PATH, "wb") as f:
        plistlib.dump(agent_plist(exe), f)
    agent_stop()   # a running watcher from an older Cinder build goes; the new one starts
    rc, _ = _run(["/bin/launchctl", "bootstrap", gui_domain(), AGENT_PATH])
    return rc == 0


# ---------------------------------------------------------------- state

def load_state(path=None):
    path = path or STATE_PATH
    try:
        with open(path, encoding="utf-8") as f:
            s = json.load(f)
        return s if isinstance(s, dict) else {}
    except (OSError, ValueError):
        return {}


def save_state(state, path=None):
    path = path or STATE_PATH
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, indent=2)
    os.replace(tmp, path)
    if load_state(path) != json.loads(json.dumps(state)):   # nothing is taken over that the record does not say
        raise OSError(f"{path} does not read back as it was written")


def pack(obj):
    """Plist data (bytes, dates) as a JSON-safe string."""
    import base64
    return base64.b64encode(plistlib.dumps(obj, fmt=plistlib.FMT_BINARY)).decode()


def unpack(s):
    import base64
    try:
        return plistlib.loads(base64.b64decode(s))
    except Exception:
        return None


def allow_stock(seconds=BYPASS_SECONDS, path=BYPASS_PATH):
    """Cinder opens stock Discord on purpose (Option held, a failed build): the watcher lets it be."""
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(f"{time.time() + seconds:.3f}")
    except OSError:
        pass


def _read_plist(path):
    try:
        with open(path, "rb") as f:
            return plistlib.load(f)
    except Exception:
        return None


def login_items_apply(state, app, hosts=STOCK_HOSTS, agents=LAUNCH_AGENTS, backups=BACKUP_DIR,
                      *, already=None, problems=None):
    """Point Discord's login item(s) at Cinder.app. The original is saved first (keep.py: never over an earlier
    one); one that cannot be saved or written stays as it is. Returns names changed. The setup screen
    also needs to distinguish an unchanged item from no item, or one we could not update."""
    changed = []
    if already is None:
        already = []
    if problems is None:
        problems = []
    try:
        names = sorted(os.listdir(agents))
    except FileNotFoundError:
        return changed
    except OSError:
        problems.append("could not check Discord's login items")
        return changed
    rec = state.setdefault("login_items", {})
    for name in names:
        if not (name.startswith(DISCORD_AGENT_PREFIX) and name.endswith(".plist")):
            continue
        path = os.path.join(agents, name)
        try:
            with open(path, "rb") as f:
                raw = f.read()
            d = plistlib.loads(raw)
        except Exception:
            problems.append(f"could not read {name}")
            continue
        if points_at(d, app):
            already.append(name)
            continue
        new = login_item_rewrite(d, hosts, app)
        if new is None:
            continue
        try:
            keep.keep(path, backups, name)
            _write_plist_file(path, plistlib.dumps(new))
        except OSError as e:
            problems.append(f"could not save or change {name}")
            log.warning("login item %s: could not save or change it: %s", name, e)
            continue
        rec[name] = {"backup": os.path.join(backups, name)}
        changed.append(name)
    return changed


def login_items_taken(app, agents=LAUNCH_AGENTS, unreadable=False):
    """Discord's login items that point at Cinder now, whatever the record says; unreadable: those that
    cannot be read too. OSError when the folder is there but cannot be looked into: then it is not known."""
    try:
        names = sorted(os.listdir(agents))
    except FileNotFoundError:
        return []
    found = [(n, _read_plist(os.path.join(agents, n))) for n in names
             if n.startswith(DISCORD_AGENT_PREFIX) and n.endswith(".plist")]
    return [n for n, d in found if points_at(d, app) or (unreadable and d is None)]


def login_items_restore(state, app, agents=LAUNCH_AGENTS, backups=BACKUP_DIR, hosts=STOCK_HOSTS):
    """Put Discord's login items back, only where they still point at Cinder (if Discord removed
    or rewrote one meanwhile, that stays): those in the record and any other that points there.
    Without its backup an item is pointed at Discord again, or removed when Discord is not installed.
    A backup is used only when it is whole and that very login item of Discord's, and goes once it was used.
    Any other file in the folder stays.
    Returns (names restored, what could not be done); an item that could not be restored stays in
    state, for the next try."""
    restored, problems, left = [], [], {}
    rec = state.get("login_items")
    known = {n for n in rec if _login_item_name(n)} if isinstance(rec, dict) else set()   # (names from a file: never a path)
    names = set(known)
    try:
        names |= set(login_items_taken(app, agents, unreadable=bool(state.get("lost"))))
    except OSError as e:
        problems.append(f"login items: cannot look into {agents} ({e}): allow it, then try again")
    for name in sorted(names):
        path, backup = os.path.join(agents, name), os.path.join(backups, name)
        r = {"backup": backup}
        d = _read_plist(path) if os.path.lexists(path) else {}
        old = None if os.path.islink(backup) else _read_plist(backup)
        good = _login_item_backup(old, d, app, hosts)
        if d is not None and not points_at(d, app):
            continue   # changed or removed since: that stays, and the original in the backup folder too
        try:
            if d is None:
                raise OSError(f"{path} cannot be read or is something else: " +
                              (f"put {backup} in its place" if good else "move it away"))
            if good:
                with open(backup, "rb") as f:
                    _write_plist_file(path, f.read())
                _remove_quietly(backup)
            else:
                host = next((h for h in hosts if os.path.isdir(h)), None)
                if host is None:
                    os.remove(path)
                    continue
                old = dict(d, ProgramArguments=[host if isinstance(a, str) and a.rstrip("/") == app.rstrip("/") else a
                                                for a in d["ProgramArguments"]])
                _write_plist_file(path, plistlib.dumps(old))
            restored.append(name)
        except OSError as e:
            problems.append(f"login item {name}: {e}")
            left[name] = r
    if left:
        state["login_items"] = left
    else:
        state.pop("login_items", None)
    return restored, problems


def _login_item_name(name):
    return isinstance(name, str) and name.startswith(DISCORD_AGENT_PREFIX) and name.endswith(".plist") and \
        not any(c in name for c in "/\\\0")


def _login_item_backup(old, now, app, hosts):
    """old is the original of the login item now: whole, Discord's own, the same Label, not Cinder's."""
    return is_discord_login_item(old, hosts) and all(isinstance(a, str) for a in old["ProgramArguments"]) and \
        isinstance(now, dict) and old.get("Label") == now.get("Label") and not points_at(old, app)


def _remove_quietly(path):
    """A backup that did its work, and its folder when that is empty now."""
    try:
        os.remove(path)
        os.rmdir(os.path.dirname(path))
    except OSError:
        pass


def _write_plist_file(path, data):
    """data at path: a new file renamed over it, or, in a folder that takes no new files, the file itself."""
    tmp = None
    try:
        # (a name nobody has yet; launchd only looks at *.plist)
        fd, tmp = tempfile.mkstemp(prefix=f".{os.path.basename(path)}.", suffix=".cinder-new", dir=os.path.dirname(path))
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.chmod(tmp, os.stat(path).st_mode & 0o777 if os.path.isfile(path) else 0o644)
        os.replace(tmp, path)
    except OSError:
        if tmp:
            with contextlib.suppress(OSError):
                os.remove(tmp)
        old = None
        if os.path.isfile(path):
            with open(path, "rb") as f:
                old = f.read()
        try:
            with open(path, "wb") as f:
                f.write(data)
        except OSError:
            if old is not None:   # never half of it: what was there again, as far as that works
                try:
                    with open(path, "wb") as f:
                        f.write(old)
                except OSError:
                    pass
            raise


# ---------------------------------------------------------------- on / off / status

def takeover_on(app=INSTALLED_APP, *, start_agent=True):
    """Make every Discord start a Cinder start. Returns (ok, lines). Safe to run again."""
    app = app.rstrip("/")
    lines, ok = [], True
    state = load_state()
    exe = os.path.join(app, "Contents", "MacOS", "Cinder")
    if not os.path.isfile(exe):
        return False, [f"Cinder is not at {app}"]
    # Saved before and after every step: whatever happens, takeover_off knows what to undo.
    if not state and os.path.isfile(STATE_PATH):
        _set_aside(STATE_PATH)   # (one that cannot be read)
    state.update({"enabled": True, "app": app})
    save_state(state)

    link = os.path.join(app, LINK_REL)
    if os.path.isdir(link):
        lsregister(app)
        lsregister(link)
        prev = url_handler()
        if prev and prev.lower() != LINK_ID and "url_prev" not in state:
            state["url_prev"] = prev
        state.setdefault("url_prev", None)
        save_state(state)
        rc = set_url_handler(LINK_ID)
        now = url_handler()
        if rc == 0 and (now or "").lower() == LINK_ID:
            lines.append("discord:// links: Cinder")
        else:
            ok = False
            lines.append(f"discord:// links: could not set Cinder (status {rc}, handler {now})")
        save_state(state)
    else:
        lines.append("discord:// links: unchanged (this Cinder has no Cinder Link helper)")

    domain = dock_read()
    if domain is not None:
        items = domain.get("persistent-apps") or []
        new, saved = dock_takeover(items, STOCK_HOSTS, app)
        if saved:
            domain["persistent-apps"] = new
            state.setdefault("dock", pack(saved))   # Dock items hold binary data: kept as a plist. The first is the original
            save_state(state)
            if dock_write(domain):
                lines.append("Dock: Discord's tile now opens Cinder")
            else:
                ok = False
                lines.append("Dock: could not change it")
        else:
            lines.append("Dock: no Discord tile")

    already, problems = [], []
    changed = login_items_apply(state, app, already=already, problems=problems)
    save_state(state)
    if changed:
        lines.append("login item: " + ", ".join(changed) + " now opens Cinder")
    if already:
        lines.append("login item: " + ", ".join(already) + " already opens Cinder")
    if problems:
        ok = False
        lines.extend("login item: " + problem for problem in problems)
    elif not changed and not already:
        lines.append("login item: Discord has none")
    if start_agent:
        if agent_start(exe):
            lines.append("redirect watcher: running")
        else:
            ok = False
            lines.append("redirect watcher: could not start it (Login Items & Extensions: is Cinder allowed "
                         "in the background?)")
    return ok, lines


def takeover_off(app=None):
    """Undo takeover_on: watcher, discord:// handler, Dock tile, login items. Returns (ok, lines);
    a line for something that could not be undone starts with "! " and says what is left to do.
    What was undone leaves the record, the rest stays in it (with its backups): safe to run again,
    and the uninstaller removes nothing before this is ok (CinderInstaller.swift doUninstall)."""
    lines, bad = [], []
    state = load_state()
    app = str(app or state.get("app") or INSTALLED_APP).rstrip("/")
    if record_lost(state, app):   # then what points at Cinder now is all there is to go by
        state["lost"] = True
    agent_stop()
    try:
        os.remove(AGENT_PATH)
    except FileNotFoundError:
        pass
    except OSError as e:
        bad.append(f"redirect watcher: could not remove {AGENT_PATH}: {e}")
    else:
        lines.append("redirect watcher: removed")

    links = _links_restore(state, lines, bad)
    if links and os.path.isdir(os.path.join(app, LINK_REL)):   # (else they still open Cinder, not nothing)
        _run([LSREGISTER, "-u", os.path.join(app, LINK_REL)])   # no Cinder Link left to pick

    if state.get("dock") or state.get("lost"):
        if _dock_restore_now(state, app, lines):
            state.pop("dock", None)
        else:
            bad.append("Dock: could not put Discord's tile back: drag Discord into the Dock yourself")
    restored, problems = login_items_restore(state, app)
    bad += problems
    if restored:
        lines.append("login item: " + ", ".join(restored) + " opens Discord again")
    # The choice stays recorded ("off" is not "never chosen", which the installer ticks by
    # default). What is left to undo is kept only if something could not be undone.
    state["enabled"] = False
    if state.get("lost") and not load_state() and os.path.isfile(STATE_PATH):
        _set_aside(STATE_PATH)
    save_state(state if bad else {"enabled": False})
    return not bad, lines + ["! " + b for b in bad]


def _set_aside(path):
    """A file that cannot be read keeps its content under a name of its own, never over an earlier one."""
    for n in range(100):
        to = f"{path}.broken" + (f"-{n}" if n else "")
        if not os.path.lexists(to):
            os.rename(path, to)   # (OSError: then nothing is written over it)
            return
    raise OSError(f"{path} cannot be read, and there are too many set aside beside it")


def record_lost(state, app):
    """True when takeover.json does not say what was taken over although something was: it is there but
    cannot be read, or it is missing (or says "never") while a backup, the watcher's plist, a login item
    or the links are still Cinder's. A broken or missing record is never "nothing to do"."""
    if state.get("lost"):
        return True
    if any(k in state for k in ("url_prev", "dock", "login_items")):
        return False
    if not state and os.path.lexists(STATE_PATH):
        return True
    try:
        taken = login_items_taken(app)
    except OSError:
        return True
    if state.get("enabled") is False:
        return bool(taken)
    try:
        linked = (url_handler() or "").lower() == LINK_ID
    except OSError:
        linked = False
    return bool(linked or os.path.lexists(AGENT_PATH) or os.path.isdir(BACKUP_DIR) or taken)


def _links_restore(state, lines, bad):
    """discord:// back to what opened it before Cinder, else to Discord. True when it no longer opens
    Cinder Link."""
    def now():
        try:
            return (url_handler() or "").lower()
        except OSError:
            return LINK_ID if "url_prev" in state or state.get("lost") else ""   # not known: not done
    if now() != LINK_ID:
        state.pop("url_prev", None)
        return True
    rc = None
    for prev in dict.fromkeys((str(state.get("url_prev") or DISCORD_ID), DISCORD_ID)):
        try:
            rc = set_url_handler(prev)
        except OSError as e:
            rc = e
        if rc == 0 and now() != LINK_ID:
            lines.append(f"discord:// links: back to {prev}")
            state.pop("url_prev", None)
            return True
    if not any(os.path.isdir(h) for h in STOCK_HOSTS):
        lines.append("discord:// links: there is no Discord to give them back to")   # they go with Cinder Link
        state.pop("url_prev", None)
        return True
    bad.append(f"discord:// links: could not give them back to Discord (status {rc}): open Discord once, "
               "then try again")
    return False


def _dock_restore_now(state, app, lines):
    """Discord's Dock tile back (or already there). False: not done. Without a readable record of it,
    Cinder's tile becomes Discord's."""
    domain, saved = dock_read(), unpack(state.get("dock") or "")
    if domain is None:
        return False
    items = domain.get("persistent-apps") or []
    if not (isinstance(saved, dict) and isinstance(saved.get("item"), dict)):
        host = next((h for h in STOCK_HOSTS if os.path.isdir(h)), None)
        if host is None or app not in dock_paths(domain):
            return True   # nothing of Cinder's to turn back (the uninstall removes Cinder's own tile)
        saved = {"index": len(items), "item": dock_tile(host, "Discord", DISCORD_ID)}
    new = dock_restore(items, saved, app, STOCK_HOSTS)
    if new == items:   # Discord is there already
        return True
    domain["persistent-apps"] = new
    if not dock_write(domain):
        return False
    lines.append("Dock: Discord's tile is back")
    return True


def takeover_status():
    state = load_state()
    try:
        handler = url_handler()
    except OSError:
        handler = "?"
    return [f"enabled: {bool(state.get('enabled'))}",
            f"app: {state.get('app')}",
            f"discord:// handler: {handler}",
            f"dock tile replaced: {bool(state.get('dock'))}",
            f"login items: {', '.join(state.get('login_items') or {}) or 'none'}",
            f"watcher plist: {os.path.isfile(AGENT_PATH)}, loaded: {agent_loaded()}"]


# ---------------------------------------------------------------- the watcher

def stop_and_read(pid, *, kill=os.kill, read_args=pid_args, alive=None, sleep=time.sleep):
    """Freeze pid at once (no window), read its arguments, end it. Returns its argv."""
    alive = alive or (lambda p: _alive(p, kill))
    try:
        kill(pid, SIGSTOP)
    except ProcessLookupError:
        return []
    argv, _env = read_args(pid)
    try:
        kill(pid, SIGTERM)
        kill(pid, SIGCONT)
    except ProcessLookupError:
        return argv
    end = time.monotonic() + STOP_WAIT
    while alive(pid) and time.monotonic() < end:
        sleep(0.05)
    if alive(pid):
        try:
            kill(pid, SIGKILL)
        except ProcessLookupError:
            pass
    return argv


def _alive(pid, kill=os.kill):
    try:
        kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def open_cinder(app, args):
    cmd = ["/usr/bin/open", "-n", app] + (["--args", *args] if args else [])
    log.info("redirect: %s", " ".join(cmd))
    return _run(cmd)[0] == 0


def watch(app=INSTALLED_APP, source=DISCORD_SOURCE, *, poll=POLL, state_path=STATE_PATH, max_runtime=None,
          require_state=True):
    """The LaunchAgent: redirect each new stock Phoenix start to Cinder. Returns an exit code
    (0: takeover is off or Cinder is gone, so launchd does not restart it)."""
    my_uid = os.getuid()
    seen, recent = set(), []
    t0 = last_house = time.monotonic()
    log.info("redirect watcher: started for %s (source %s)", app, source)
    first = True
    while True:
        now_m = time.monotonic()
        if first or now_m - last_house >= HOUSEKEEP:
            last_house = now_m
            st = load_state(state_path)
            if require_state and not st.get("enabled"):
                log.info("redirect watcher: takeover is off; exiting")
                return 0
            if not os.path.isfile(os.path.join(app, "Contents", "MacOS", "Cinder")):
                # Cinder.app was deleted without uninstalling: stop for good, never kill Discord for
                # a Cinder that cannot start.
                log.info("redirect watcher: %s is gone; removing the watcher", app)
                if app.rstrip("/") == INSTALLED_APP:
                    with _suppress():
                        os.remove(AGENT_PATH)
                return 0
            if require_state and st.get("enabled"):
                with _suppress():
                    if login_items_apply(st, app):   # Discord rewrote its login item
                        save_state(st, state_path)
            first = False
        if max_runtime is not None and now_m - t0 > max_runtime:
            return 0
        try:
            pids = list_pids()
        except OSError:
            pids = []
        live = set(pids)
        seen &= live
        for pid in pids:
            if pid in seen:
                continue
            path = pid_path(pid)
            if not path or path.endswith("/xpcproxy"):
                continue   # launchd's xpcproxy execs the app in this pid next: look again
            seen.add(pid)
            if not path or not path.endswith("/Contents/MacOS/Discord") or not is_stock_phoenix(path, source):
                continue
            uid, started = pid_info(pid)
            now = time.time()
            go, why = decide(path, uid, started, now, my_uid=my_uid, source=source,
                             bypass_until=bypass_until(), recent=recent)
            log.info("redirect watcher: pid %d %s: %s (%s)", pid, path, "redirect" if go else "leave", why)
            if not go:
                continue
            recent = [t for t in recent if now - t < LOOP_WINDOW] + [now]
            argv = stop_and_read(pid)
            open_cinder(app, forward_args(argv[1:]))
        time.sleep(poll)


class _suppress:
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        if exc[0] is not None and issubclass(exc[0], Exception):
            log.info("redirect watcher: housekeeping failed: %s", exc[1])
            return True
        return False
