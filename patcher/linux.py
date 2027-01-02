"""Run Discord's native Phoenix client on Linux with Cinder loaded.

Nothing in the Phoenix install is modified. Cinder is loaded with LD_PRELOAD:
libcinder.so's constructor checks CINDER_TARGET against /proc/self/exe, so the
helper processes Phoenix spawns stay unmodded, and removes itself from the
environment they inherit.

This script uses a Phoenix install the user already has; it never downloads Phoenix and never
touches Discord's access gate. install/install.sh (the one-line installer) can download Phoenix
from Discord into a folder of its own first, then runs this script with --phoenix and --runtime.
What install.sh adds besides (a `discord` command, a Cinder menu entry) is listed in
<data>/installer-undo, which --uninstall works through, so `cinder --uninstall` puts it back too.
For such an install (<data>/install.sh saved, no checkout in linux.json) `cinder --uninstall` and
`cinder --update` hand off to that install.sh, which also knows the Phoenix it downloaded.

Install (from a checkout, after runtime/build.sh and a cargo build of ../scanner; ../install-linux.sh does all):
  python3 linux.py --install [--phoenix PATH] [--dev]
The install is self-contained: libcinder.so, cinder-scan and this patcher are copied to
$CINDER_DATA_DIR/app (default ~/.local/share/cinder/app), so it keeps working if
the checkout moves or is deleted. --dev instead loads runtime/out/libcinder.so
and this patcher straight from the checkout (a rebuild applies at the next start).
It writes ~/.local/bin/cinder, the Discord menu entry and the discord:// handler under Phoenix's
desktop id (com.discord.libdiscord; --desktop-id ID for another, --desktop-id none to leave the
menu alone). Entries they replace are kept and restored by --uninstall. With --desktop-id none
discord:// links stay with whoever has them, unless --links on is given.

The commands of the `cinder` launcher are in HELP below; `cinder ARGS...` starts Discord with Cinder and gives it ARGS.

A release install (the one-line installer's) updates itself (linux_update.py, docs/updater.md):
the launcher checks for a new release in the background every 6 hours, and a release that is
downloaded (mode auto, or asked for) is installed before Discord starts, with the old one kept and
put back if it fails.

Discord's builds stop connecting 14 days after they were made. The launcher warns before, and renews
the copy the one-line installer downloaded, by itself or after a yes, as --updates says (linux_discord.py,
docs/updater.md).

At each start the launcher compares Phoenix and the runtime with the last scan (a stamp file) and
starts Discord right away when nothing changed. After a Discord update it scans the new binary once
(cinder-scan, the Rust scanner in ../scanner; a few seconds, with a notification) and caches the
result per binary hash. Discord runs as the launcher's child: if it crashes within CRASH_SECS of
the start CRASH_LIMIT times in a row, it starts again with plugins and themes off (or, right after a
Cinder update, with the release before it). If it crashes like that too, or the scan fails in itself
FAIL_LIMIT times in a row, later starts go without Cinder (with one notification a day) until Discord
or Cinder changes.

PATH (--phoenix) is the Phoenix folder (the one with discord-packaging.json) or any executable in
it. Without it: $CINDER_PHOENIX, then the install chosen last time, then the one that Discord's own
package keeps up to date (linux_official.py), then the folder install.sh downloads Phoenix to, then a
search of the usual places (~/Applications, ~/.local/share, ~/.local/opt, ~/opt, /opt, ~/Downloads, ~),
the newest binary first. install.sh picks by the same rules. What only the search found is not used
before somebody says so: it is named, with the command that takes it (--phoenix; install.sh asks).
The copy install.sh downloaded is the one that its record names (install.conf phoenix_owned).
When the chosen install is gone, the launcher goes by itself only to the copy install.sh downloaded
or to Discord's own package, and rewrites itself. It does the same when Discord has updated that
package's Phoenix, which is a new folder each time.
"""
import argparse, contextlib, errno, filecmp, fnmatch, glob, hashlib, html, json, os, re, shlex, shutil, signal, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import buildinfo  # noqa: E402  (light: hashing shared with the Windows and macOS launchers)
import keep  # noqa: E402  (backups: written once, never over another)
import linux_crash  # noqa: E402  (what a crash at start leads to: a small table)
import linux_desktop  # noqa: E402  (Cinder's icon, and who opens discord:// links)
import linux_official  # noqa: E402  (the Phoenix of Discord's own package)
import linux_start  # noqa: E402  (what the launcher needs of the system)
from keep import drop_left  # noqa: E402
from buildinfo import mounted_in, sha256_file  # noqa: E402
SCANNER = "cinder-scan"   # the Rust scanner (../scanner), next to patcher/ in the app and the bundle
# The modules here that only the Windows and macOS scans, or work in the repo, use. They are not part
# of the Linux app: not in the bundle (install/make_manifest.py), not copied into <data>/app, and not
# in modules_hash, so changing a Windows finder does not rescan every Linux install. A list of what to
# leave out, so that a new module is in by default (patcher/tests/test_linux_modules.py checks it).
NOT_LINUX = frozenset(name + ".py" for name in (
    "anchor_rules", "check", "elf_arm64", "fields", "gen_native_patterns", "look_elements", "mac_symbols", "mac_ui_symbols", "macho",
    "map_notes", "native_anchors", "native_fields", "native_patterns", "pe_arm64", "phxpatch", "port_symbols",
    "update", "winarm64_patch", "winarm64_symbols"))
# The scan runs before Discord starts and takes a few seconds: one that hangs is stopped after this
# long and fails like any other scan (Discord starts without Cinder; the reason is in launcher.log).
SCAN_TIMEOUT = 120
NOTIFY_SECS = 5   # how long a notification may take
START_WAIT = 30   # and how long a second start waits for the one that is getting Cinder ready
# Phoenix's desktop id (Vendicated builds; --desktop-id for another, "none" to leave menu entries alone).
DEFAULT_DESKTOP_ID = "com.discord.libdiscord"
MARK = "X-Cinder=true"
PHOENIX_LOG = os.path.join(os.environ.get("XDG_STATE_HOME") or os.path.expanduser("~/.local/state"),
                           "discord-phoenix/logs/discord-desktop.log")
EXIT_RELOCATED = 3   # --scan-only: the launcher was rewritten for a moved Phoenix; run it again
EXIT_SCAN_FAILED = 4   # --scan-only: cinder-scan ran and failed on this Discord build (ScanFailed)
EXIT_STOCK = 5         # --exited: Discord crashed at start once too often; start it without Cinder now
EXIT_SAFE = 7          # --exited: start it again now with plugins and themes off
EXIT_FOUND = 8         # --scan-only: Discord is gone, and the search found one that nobody has chosen
EXIT_LOOK = 9          # --exited-without: this Discord doesn't open at all; look for another one now
# What `cinder --help` says to people who installed Cinder; main() adds the options for developers.
HELP = """\
Cinder adds plugins and themes to Discord's new app.

Commands:
  cinder                       open Discord with Cinder
  cinder --status              show what is installed and if Discord starts with Cinder
  cinder --version             print Cinder's version
  cinder --doctor              check what Discord and Cinder need on this computer
  cinder --doctor --share      print a report for a bug report, without paths or names
  cinder --safe                open Discord with plugins and themes off, this once
  cinder --stock               open Discord without Cinder, this once
  cinder --retry               try again with Cinder after crashes or a failed scan
  cinder --phoenix FOLDER      use the Discord in this folder from now on, and open it
  cinder --update              install the newest Cinder (in a source checkout: pull and rebuild)
  cinder --update-now          download the newest Cinder; it goes in at the next start
  cinder --updates MODE        new versions: auto (the default: install), notify (only say) or off
  cinder --links on            open discord:// links with Cinder (off: no longer)
  cinder --app-access off      leave Discord's "No Access" page as it is (on: Cinder lets you in)
  cinder --uninstall           remove Cinder and keep your settings
  cinder --uninstall --purge   remove Cinder, your settings, themes and own plugins

Quit Discord completely before --safe and --stock. Anything else after cinder, such as a
discord:// link, goes to Discord."""
# A signal to the launcher goes on to Discord when that still runs this many seconds later (it closes in about one).
QUIT_SECS = 3
OPENS_SECS = 10   # a Discord that crashed again and again and now runs this long without Cinder has started
# Crash at start (docs/updater.md "Crash loop"): the launcher runs Discord as its child and reports
# how it ended (--exited). Gone within CRASH_SECS by a crash counts one crash for the stamp (this
# Phoenix and this runtime); linux_crash.py says what CRASH_LIMIT in a row lead to. In the end Discord
# starts without Cinder until either changes or `cinder --retry`. A scan that fails in itself the same way
# FAIL_LIMIT times in a row is remembered the same way, so the next start does not scan for up to
# SCAN_TIMEOUT to fail again.
CRASH_SECS = 90
CRASH_LIMIT = linux_crash.CRASH_LIMIT
FAIL_LIMIT = 2
STATE = "launcher-state.json"   # {"crashes": {stamp: {"count"}}, "failed": {stamp: {"count", "why"}}, "trial": linux_crash.py}
STOCK = "stock"                 # <data>/runtime/stock: "stamp\nwhy\n", read by the shell launcher
SCAN_FAILED = "The scan failed on this Discord build"   # how that why begins after a failed scan (else it is about crashes)
RUST_PANIC = 101                # a Rust panic's exit status (Phoenix is Rust)
CRASH_SIGNALS = (4, 5, 6, 7, 8, 11, 31)   # SIGILL, SIGTRAP, SIGABRT, SIGBUS, SIGFPE, SIGSEGV, SIGSYS
KILL_SIGNALS = (1, 2, 9, 15)              # SIGHUP, SIGINT, SIGKILL, SIGTERM: ended from outside
RELINK_SECS = 120   # how long after a stock start --relink keeps Cinder's discord:// handler in place
EXIT_RELAUNCH = 6    # --apply-staged: a new Cinder release is in (linux_update.EXIT_RELAUNCH); --discord-start, --exited: another Discord is
CHECK_EVERY = 6 * 3600   # the launcher's background release check (linux_update.CHECK_EVERY)
LOOK_EVERY = 1800        # how often the launcher sees whether that check is due while Discord runs
# What a self-update keeps besides app/ (linux_update.py): a fresh install or an uninstall removes it.
SELF_UPDATE_FILES = ("update.json", "update.json.lock", "update-request.json", "update.lock", "update-check.lock",
                     "update-stage.lock", "linux.json.prev")
DISCORD_FILES = ("discord.json", "discord.lock")   # linux_discord.py's; a fresh install keeps them


def data_dir():
    d = os.environ.get("CINDER_DATA_DIR")
    if not d:
        # An install that was started with that set, or in a terminal with another XDG_DATA_HOME: its `cinder` command says
        # where it is (install.sh's detect_system looks there too).
        d, used = default_data_dir(), launcher_value(launcher_path(), "data") or ""
        there = os.path.isabs(used) and os.path.isfile(os.path.join(used, "linux.json"))
        return used if there and not os.path.isfile(os.path.join(d, "linux.json")) else d
    while len(d) > 1 and d.endswith(("/", "/.")):   # ("link/" would hide that it is a link)
        d = d[:-1]
    return d


NOT_USED = "Cinder doesn't use that: it is the folder of one app, or not a full path. It uses ~/.local/share."


def default_data_dir():
    return os.path.join(linux_desktop.data_home(), "cinder")


def apps_dir():
    return os.path.join(linux_desktop.data_home(), "applications")


def apps_dirs(root, conf):
    """Where menu entries of this install can be. First the folder that it put them in, as this can be a terminal with another
    XDG_DATA_HOME: linux.json says which (not when that folder is gone, as after a new user name), else it can be the one
    beside the data folder. Then that one (an install that was cut short), this terminal's and the usual one."""
    beside, known = os.path.join(os.path.dirname(root), "applications"), str(conf.get("applications") or "")
    first = known if os.path.isabs(known) and os.path.isdir(known) else beside if our_entries(beside) else apps_dir()
    return list(dict.fromkeys([first, beside, apps_dir(), os.path.expanduser("~/.local/share/applications")]))


def app_dir(root):
    return os.path.join(root, "app")


def default_runtime():
    """The installed copy when this script runs from it (<app>/patcher/linux.py), else the
    checkout's build."""
    installed = os.path.join(REPO, "libcinder.so")
    if os.path.isfile(installed) and os.path.isfile(os.path.join(REPO, "VERSION")):
        return installed
    return os.path.join(REPO, "runtime", "out", "libcinder.so")


def log(msg):
    try:
        print(f"cinder: {msg}", file=sys.stderr)
    except OSError:   # (the launcher sends this to a file, and the disk is full)
        sys.stderr = open(os.devnull, "w")   # else Python fails once more at the end, and this exit status is lost


def notify(title, body):
    if shutil.which("notify-send"):
        # (many desktops read the text as markup. A start waits for this, and nothing may show notifications yet at a login.)
        with contextlib.suppress(OSError, subprocess.TimeoutExpired):
            subprocess.call(["notify-send", "-a", "Cinder", "-i", linux_desktop.NAME, title, html.escape(body, quote=False)], stderr=subprocess.DEVNULL, timeout=NOTIFY_SECS)


@contextlib.contextmanager
def usual_sigpipe():
    """Around each exec of a shell script. Python ignores SIGPIPE, and so would the script and all it starts: in a pipe whose
    last part ends early, the first one then says "Broken pipe" in the user's terminal."""
    was = signal.signal(signal.SIGPIPE, signal.SIG_DFL) if hasattr(signal, "SIGPIPE") else None
    try:
        yield
    finally:   # (nothing was started)
        if was is not None:
            signal.signal(signal.SIGPIPE, was)


def load_conf(root):
    try:
        c = json.load(open(os.path.join(root, "linux.json")))
        return c if isinstance(c, dict) else {}
    except (OSError, ValueError):
        return {}


def folder_advice(root, owned, linked=False):
    """Explain how to repair a dedicated folder without changing a shared directory."""
    if not owned:
        return "Choose a private folder you own for CINDER_DATA_DIR and reinstall Cinder."
    if linked:   # (no command to copy: it would change whatever the link leads to)
        return (f"Cinder needs a private data folder, and {root} is a link to a folder that others can open. If only "
                "Cinder uses that folder, allow only yourself in it (mode 700) and restart Discord. If it is shared, "
                "choose a new folder for CINDER_DATA_DIR and reinstall Cinder.")
    return ("Cinder needs a private data folder. If only Cinder uses this folder, run\n"
            f"chmod 700 -- {shlex.quote(root)}\nthen restart Discord. If it is shared, choose a new "
            "folder for CINDER_DATA_DIR and reinstall Cinder.")


def home_folders():
    """The user's home folder as $HOME says, and as the system has it (HOME can be missing or wrong)."""
    homes = [os.path.expanduser("~")]
    with contextlib.suppress(ImportError, KeyError, OSError, AttributeError):
        import pwd
        homes.append(pwd.getpwuid(os.getuid()).pw_dir)
    return [os.path.realpath(h) for h in homes if h]


def unsafe_base(root):
    """Why root can never be Cinder's folder, or None. Everything Cinder writes and deletes is named from
    it, and a relative one is another folder in every working directory."""
    if not os.path.isabs(root):
        return f"CINDER_DATA_DIR has to be a full path, not {root!r}."
    real = os.path.realpath(root)
    if os.path.dirname(real) == real or any((home + os.sep).startswith(real + os.sep) for home in home_folders()):
        return f"CINDER_DATA_DIR has to be a folder of its own, not {root} (your home folder or one above it)."
    return None


def not_utf8(*folders):
    """Why Cinder can't run with these folders, or None. Any bytes can be a name on Linux, but the launcher, the menu entries
    and the runtime have these paths as text. platform_linux.cpp's data_dir() and install.sh's check_state_dir agree."""
    for folder in folders:
        try:
            os.fsencode(folder).decode("utf-8")
        except UnicodeDecodeError:
            return f"Cinder needs the paths of its data folder (CINDER_DATA_DIR) and of your home folder in UTF-8, and {folder!r} is not."
    return None


def link_gone_advice(root):
    return (f"Cinder's data folder {root} is a link to a folder that is not there. Is its disk connected? "
            "Otherwise remove the link and reinstall Cinder.")


def roots_advice(root):
    """The folder is root's: an install with sudo can have made it so (install.sh says the same). The command only for
    one that is surely Cinder's: CINDER_DATA_DIR can name a folder of the system's, and a link can lead to a whole disk."""
    try:
        sure = not os.path.islink(root) and (os.path.normpath(root) == os.path.normpath(default_data_dir()) or proof(root))
    except OSError:   # (closed to everybody else)
        sure = False
    if not sure:
        return folder_advice(root, False)
    return (f"{root} belongs to root. If Cinder was installed with sudo, make the folder yours again, then try again:\n"
            f"sudo chown -R -- {os.getuid()}:{os.getgid()} {shlex.quote(os.path.realpath(root))}\n"
            "Otherwise choose a private folder you own for CINDER_DATA_DIR.")


def folder_problem(root):
    """Why Cinder must not keep its files in root, or None. A link is fine when the user made it and it
    leads to a private folder of theirs. platform_linux.cpp's data_dir() and the launcher agree."""
    if os.name != "posix" or not os.path.lexists(root):
        return None
    linked = os.path.islink(root)
    try:
        st = os.stat(root)
    except FileNotFoundError:
        return link_gone_advice(root)
    if not os.path.isdir(root):
        return f"Cinder's data folder {root} is not a folder."
    me = os.geteuid()
    if st.st_uid != me or os.lstat(root).st_uid != me:
        return folder_advice(root, False) if st.st_uid else roots_advice(root)
    return folder_advice(root, True, linked) if st.st_mode & 0o077 else None


# What install.sh may have put there before linux.py --install runs.
INSTALLER_FILES = {"install.log", "install.log.1", "install.conf", "progress.txt", "progress-detail.txt", "paused", ".brotli-venv"}


MARKER = ".cinder-folder"   # says that a data folder is Cinder's, also when only settings are left (install.sh knows it too)


def only_cinders(root):
    return set(os.listdir(root)) <= INSTALLER_FILES or proof(root)


def same_folder(a, b):
    return os.path.realpath(a) == os.path.realpath(b)


def content(path, most=1 << 20):
    """The start of a file as text. "" for a link, a folder or what cannot be read."""
    try:
        if not os.path.isfile(path) or os.path.islink(path):
            return ""
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read(most)
    except OSError:
        return ""


def parsed(path):
    try:
        c = json.loads(content(path))
    except (ValueError, RecursionError):
        return {}
    return c if isinstance(c, dict) else {}


def is_record(conf):
    """Has it what every install of Cinder's ever wrote to linux.json? Other programs use that name too."""
    return all(isinstance(conf.get(k), str) and conf[k] for k in ("phoenix", "python", "cli", "runtime"))


def cinders_record(root):
    """Is linux.json Cinder's, and about this folder? (A --dev install runs from a checkout, so there it says so itself.)"""
    conf, ours = parsed(os.path.join(root, "linux.json")), os.path.join(os.sep, "app", "patcher", "linux.py")
    if not is_record(conf):
        return False
    if conf.get("dev") is True:
        folder = conf.get("folder", root)   # (not in older ones)
        return isinstance(folder, str) and same_folder(folder, root) and \
            conf["cli"].endswith(os.path.join(os.sep, "patcher", "linux.py")) and os.path.basename(conf["runtime"]) == "libcinder.so"
    return conf["cli"].endswith(ours) and same_folder(conf["cli"][:-len(ours)], root)


def older_cinders(root):
    """What a Cinder from before the marker leaves in the default folder, by what is in the files."""
    if os.path.normpath(root) != os.path.normpath(default_data_dir()):
        return False
    # (the log's names before and since 1.0.0; a log that was started again has only its first line)
    logs = [content(os.path.join(root, n)) for n in ("vpcore.log", "cindercore.log")]
    if "\n# Cinder installer for Linux" in content(os.path.join(root, "install.sh"), 400) or \
            any(x.startswith("Cinder's log (") or "vpcore loaded: pid=" in x for x in logs):
        return True
    # (The self-update's state, after a check. A Cinder from before the self-update doesn't know that file, so its
    # uninstall leaves it there when a newer one had been installed.)
    state = parsed(os.path.join(root, "update.json"))
    if type(state.get("schema")) is int and isinstance(state.get("state"), str) and {"mode", "current", "checked_at"} <= set(state):
        return True
    # (Cinder's own settings, from the welcome window and the loading quotes. The first settings.json is only
    # {"plugins": {}}, which could be anybody's.)
    plugins = parsed(os.path.join(root, "settings.json")).get("plugins")
    own = plugins.get("Cinder") if isinstance(plugins, dict) else None
    return isinstance(own, dict) and (own.get("welcomeSeen") is True or isinstance(own.get("loadingQuotes"), dict))


def proof(root):
    """Does something prove that this data folder is Cinder's? A name that other programs use too (settings.json,
    themes, linux.json) proves nothing without its content. install.sh's cinders_proof agrees."""
    def has(*names):
        return any(os.path.isfile(os.path.join(root, *n.split("/"))) for n in names)
    if any(os.path.isfile(p) and not os.path.islink(p) for p in (os.path.join(root, n) for n in (MARKER, "installer-undo"))):
        return True
    for d in APP_FOLDERS:   # (libcinder.so is also the name of a C++ library)
        if has(*(f"{d}/{n}" for n in APP_LAST if n != "libcinder.so")) or \
                has(f"{d}/libcinder.so") and (has(f"{d}/VERSION") or os.path.isdir(os.path.join(root, d, "patcher"))):
            return True
    if has("runtime/check-failed", "runtime/patch-source.txt", "runtime/vp-symbols.json") or os.path.isdir(os.path.join(root, "venv" + REMOVING)):
        return True
    with contextlib.suppress(OSError):   # a downloaded release
        if any(os.path.isfile(os.path.join(p, "bundle", "patcher", "linux.py")) for p in stages(root)):
            return True
    if "discord_build" in install_conf(root, bounded=True) or cinders_record(root) or older_cinders(root):
        return True
    folder = launcher_value(os.path.expanduser("~/.local/bin/cinder"), "data")
    if folder and same_folder(folder, root):   # (installed into this folder)
        return True
    try:
        return any(fnmatch.fnmatchcase(n, CUT_SHORT) for n in os.listdir(root))
    except OSError:
        return False


def is_cinders(root):
    """May Cinder use and delete its files in this data folder? With a proof, or when there is nothing to lose in it.
    install.sh's cinders_folder agrees."""
    return not os.path.isdir(root) or proof(root) or only_folders(root)


def only_folders(root, but=None):
    """Is nothing in root but empty folders, and the file called but? What cannot be read counts as something."""
    blind = []
    for d, dirs, files in os.walk(root, onerror=blind.append):
        if [n for n in files if d != root or n != but] or any(os.path.islink(os.path.join(d, n)) for n in dirs):
            return False
    return not blind


def mark(root):
    """Leaves the proof in the folder. Without it (a full disk) a later --purge deletes nothing, and says so."""
    path = os.path.join(root, MARKER)
    with contextlib.suppress(OSError):
        if not os.path.lexists(path):
            with open(path, "x", encoding="utf-8") as f:
                f.write("This folder is Cinder's. `cinder --purge` deletes settings, themes and user plugins only next to this file.\n")


def mark_advice(root):
    """What to do about a folder without a proof. install.sh's says the same."""
    if not os.access(root, os.R_OK | os.X_OK):
        return "It cannot be read. Allow yourself to read it, then try again."
    return ("If it is Cinder's, such as settings that an older Cinder left there, run this and try again. It only makes an "
            "empty file, but after that Cinder treats settings.json, themes and userplugins there as its own, and --purge "
            f"deletes them:\ntouch -- {shlex.quote(os.path.join(root, MARKER))}")


def refuse_foreign(root):
    """Stops before anything is changed in a folder that holds something else. The default one too: another program
    can be called cinder."""
    if not set(os.listdir(root)) <= INSTALLER_FILES and not is_cinders(root):
        sys.exit(f"cinder: {root} holds other files, and nothing in it shows that it is Cinder's. Nothing was changed. "
                 f"Set CINDER_DATA_DIR to a new or empty folder to use that one. {mark_advice(root)}")


def refuse_sudo(install):
    """Cinder is one user's: as root it would leave files in their home that they cannot change. In root's own home it
    is root's: nothing new goes there with sudo, but what an earlier one put there can be removed."""
    if os.name != "posix" or os.geteuid() != 0:
        return
    home = os.path.expanduser("~")
    by = os.environ.get("SUDO_USER") or os.environ.get("DOAS_USER") or os.environ.get("PKEXEC_UID") or "root"
    if install and by != "root" or os.path.isdir(home) and os.stat(home).st_uid != 0:
        sys.exit("cinder: run this as yourself, without sudo. Nothing was changed.")


def private_root(root):
    """The data folder, made private to the user, or a clear message instead of using a shared one.
    Only the default folder's mode is changed, and only when Cinder's files are there or nothing is."""
    try:
        if os.path.islink(root) and not os.path.exists(root):
            sys.exit("cinder: " + link_gone_advice(root))
        os.makedirs(root, mode=0o700, exist_ok=True)
        if os.name != "posix":  # portable installer tests
            return
        linked = os.path.islink(root)
        fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | (0 if linked else os.O_NOFOLLOW))
        try:
            st = os.fstat(fd)
            if st.st_mode & 0o077 and st.st_uid == os.geteuid() and root == default_data_dir():
                if not linked:
                    refuse_foreign(root)
                if not linked or os.lstat(root).st_uid == os.geteuid() and only_cinders(root):
                    os.fchmod(fd, 0o700)
        finally:
            os.close(fd)
        problem = folder_problem(root)
    except OSError as e:
        problem = None
        with contextlib.suppress(OSError):
            problem = folder_problem(root) if isinstance(e, PermissionError) else None   # (another user's, mode 700)
        if not problem:
            sys.exit(f"cinder: cannot use the data folder: {e}")
    if problem:
        sys.exit(f"cinder: {problem}")


def save_conf(root, conf):
    import tempfile
    os.makedirs(root, mode=0o700, exist_ok=True)
    f = tempfile.NamedTemporaryFile("w", dir=root, prefix="linux.json.", suffix=".tmp", delete=False)
    try:
        with f:
            json.dump(conf, f, indent=2)
            f.flush()
            os.fsync(f.fileno())   # (as keep.whole)
        os.replace(f.name, os.path.join(root, "linux.json"))
    except BaseException:
        os.unlink(f.name)
        raise


# ------------------------------------------------------------------ finding Phoenix

def is_elf(path):
    try:
        with open(path, "rb") as f:
            return f.read(4) == b"\x7fELF"
    except OSError:
        return False


CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f]")


def shown(path):
    """A path for the screen and the log: control characters as \\x1b (install.sh visible)."""
    return CONTROL.sub(lambda m: f"\\x{ord(m[0]):02x}", path)


def phoenix_root(path):
    """The install folder holding discord-packaging.json, from the folder or a file inside it."""
    p = os.path.realpath(os.path.expanduser(path))
    for _ in range(4):
        if os.path.isfile(os.path.join(p, "discord-packaging.json")):
            return p
        p = os.path.dirname(p)
    return None


def phoenix_binary(path):
    """The Phoenix ELF for a folder or file. Layouts seen: bin/DiscordDevelopment (packaging
    version 1, Dec 2026) and bin/discord-phoenix behind a DiscordDevelopment shell wrapper
    (version 2); an AppImage-extracted tree has usr/bin/discord-phoenix. A program that is somewhere
    else, also through a link, is not this folder's."""
    path = os.path.realpath(os.path.expanduser(path))
    if os.path.isfile(path) and is_elf(path):
        return path
    root = phoenix_root(path) or (path if os.path.isdir(path) else os.path.dirname(path))
    names = []
    try:
        pkg = json.load(open(os.path.join(root, "discord-packaging.json")))
        names.append(pkg.get("runtime_executable") or "")
    except (OSError, ValueError, AttributeError):
        pass
    names += ["bin/discord-phoenix", "bin/DiscordDevelopment", "usr/bin/discord-phoenix", "DiscordDevelopment"]
    for n in names:
        c = os.path.join(root, n) if n else ""
        if c and os.path.isfile(c) and is_elf(c) and os.path.realpath(c).startswith(os.path.join(root, "")):
            return os.path.realpath(c)
    return None


def find_phoenix():
    """Phoenix installs in the usual places (two levels deep), newest first: by the binary's mtime
    in whole seconds, ties by path (bytewise), each once (by its real path). Not one with a control
    character in that path. install.sh linux_phoenix_search orders them the same way."""
    home = os.path.expanduser("~")
    bases = [os.path.join(home, d) for d in ("Applications", ".local/share", ".local/opt", "opt", "Downloads")]
    bases += ["/opt", home]
    found = {}
    for b in bases:
        for pkg in glob.glob(os.path.join(glob.escape(b), "*", "discord-packaging.json")) + \
                   glob.glob(os.path.join(glob.escape(b), "*", "*", "discord-packaging.json")):
            folder = os.path.dirname(pkg)
            exe = linux_official.follow(folder) or phoenix_binary(folder)   # (the build that --phoenix takes there)
            if exe and exe not in found and not CONTROL.search(exe):
                try:
                    found[exe] = int(os.stat(exe).st_mtime)
                except OSError:
                    pass
    return sorted(found, key=lambda p: (-found[p], p))


def existing_phoenix(path):
    """phoenix_binary of a path that exists, else None (install.sh linux_phoenix_binary too)."""
    return phoenix_binary(path) if path and os.path.exists(os.path.expanduser(path)) else None


def last_phoenix(path):
    """existing_phoenix of the program recorded at the last install, or the program of its folder when Discord calls it
    something else there by now (install.sh renamed_program too)."""
    if path and not os.path.exists(path):
        folder = re.sub(r"((/usr)?/bin)?/[^/]*$", "", path)
        path = folder if os.path.isfile(os.path.join(folder, "discord-packaging.json")) else path
    return existing_phoenix(path)


def choose_phoenix(arg, root):
    """(binary, how), in the order install.sh find_phoenix takes too: --phoenix, $CINDER_PHOENIX, the
    last install (linux.json, then the one-line installer's install.conf), the Phoenix of Discord's own
    package, the folder the one-line installer downloads Phoenix to (install.conf phoenix_owned, else
    ~/.local/opt/cinder-phoenix), then a search (find_phoenix: the newest). Any path in the package's
    folder stands for the build that its next start runs (linux_official.follow). A Discord that is "search" is
    not used before somebody chooses it (found_text): also the one in ~/.local/opt/cinder-phoenix when
    install.conf doesn't name it."""
    for cand, how in ((arg, "--phoenix"), (os.environ.get("CINDER_PHOENIX"), "$CINDER_PHOENIX")):
        if cand:
            exe = linux_official.follow(cand) or existing_phoenix(cand)
            if not exe:
                sys.exit(f"cinder: there is no Discord app that Cinder can use in {shown(cand)} ({how})")
            return exe, how
    installer = install_conf(root)
    for last in (load_conf(root).get("phoenix"), installer.get("phoenix")):
        exe = linux_official.follow(last) or last_phoenix(last)
        if exe:
            return exe, "last install"
    exe = linux_official.find()
    if exe:
        return exe, "Discord's own package"
    recorded = owned_phoenix(root)
    for owned in filter(None, (installer.get("phoenix_owned"), default_phoenix())):
        exe = existing_phoenix(owned)   # (in a folder without an app in it, this looks further up)
        if exe and owned == recorded and exe.startswith(os.path.join(os.path.realpath(owned), "")):
            return exe, "the installer's download"
        if exe and not CONTROL.search(exe):
            return exe, "search"
    found = find_phoenix()
    if not found:
        waits = linux_official.unfinished()
        if waits:
            sys.exit(f"cinder: Discord has not finished downloading its new app (there is no complete one in {waits}). "
                     "Start Discord once, wait until it opens, then try again.")
        sys.exit("cinder: Could not find Discord's new desktop app (Phoenix). Checked ~/Applications, ~/.local/share, ~/.local/opt, ~/opt, "
                 "/opt, ~/Downloads and ~. Use --phoenix PATH to select your Phoenix folder.")
    if len(found) > 1:
        log("several Phoenix installs found, the newest first (--phoenix chooses one):")
        for f in found:
            log(f"  {f}")
    return found[0], "search"


def default_phoenix():
    """Where install.sh downloads Phoenix to, unless --dir says something else."""
    return os.path.expanduser("~/.local/opt/cinder-phoenix")


def found_text(phoenix, conf, command=None):
    """What is said about a Discord that only the search found, instead of using it. With ~ for the home folder:
    launcher.log leaves the user's name out of a path, and the command has to work from there too."""
    homes = [h.rstrip("/") + "/" for h in (os.path.expanduser("~"), os.path.realpath(os.path.expanduser("~")))]

    def short(path, quote=lambda p: p):
        home = next((h for h in homes if path.startswith(h)), None)
        return "~/" + quote(path[len(home):]) if home else quote(path)
    folder = phoenix_root(phoenix) or phoenix
    was = conf.get("phoenix")
    return (f"Discord is not where it was ({shown(short(was))}). " if was else "") + \
        f"Found one in {short(folder)}. To use it: {command or cinder_command(conf)} --phoenix {short(folder, shlex.quote)}"


def phoenix_expired(phoenix):
    """True when Phoenix's last run logged that this build has expired (it then never connects).
    Each run starts with a "logging" startup step; a log older than the binary is about a previous one.
    A Discord in Discord's own install never ends: what the log says is about another copy."""
    import linux_discord
    if linux_discord.in_discords_install(phoenix):
        return False
    try:
        if os.path.getmtime(PHOENIX_LOG) < os.path.getmtime(phoenix):
            return False
        with open(PHOENIX_LOG, "rb") as f:
            f.seek(max(0, os.path.getsize(PHOENIX_LOG) - 512 * 1024))
            tail = f.read()
    except OSError:
        return False
    run = tail.rfind(b'"step":"logging')
    return b"This build has expired" in tail[run:] or b'"build expired' in tail[run:]


def phoenix_release(phoenix):
    """Discord's release id of a Phoenix binary (discord-desktop-phoenix@2.0.<date>.<n>, e.g.
    2.0.20261217224052.105 for stable 989), as install.sh linux_phoenix_build reads it, or "".
    discord-packaging.json's "version" is that file's format (always 2), not Discord's; older
    builds say 0.1.0 in the id, which this skips."""
    import mmap
    try:
        with open(phoenix, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as m:
            hit = re.search(rb"discord-desktop-phoenix@([0-9]+\.[0-9]+\.[0-9]{8,}[0-9.]*)", m)
            return hit.group(1).decode().rstrip(".") if hit else ""
    except (OSError, ValueError):
        return ""


# ------------------------------------------------------------------ the system, its packages and the scanner

def distro():
    """(id, ids it is like) from /etc/os-release."""
    info = {}
    try:
        for line in open("/etc/os-release"):
            k, _, v = line.strip().partition("=")
            info[k] = v.strip('"')
    except OSError:
        pass
    return info.get("ID", ""), info.get("ID_LIKE", "").split()


# What to install per package manager: feature -> package (None: none has it). install/install.sh (pkg_names,
# pkg_cmd: python, tar, dialog, brotli) and install-linux.sh (pkgs_for: the build's cxx, node,
# npm, python, cargo, git) carry the same names in shell; patcher/tests/test_pkg_hints.py compares them.
PKGS = {
    "apt":    {"python": "python3", "tar": "tar", "brotli": "brotli", "cxx": "g++",
               "node": "nodejs", "npm": "npm", "git": "git", "cargo": None, "notify": "libnotify-bin",
               "dialog": "zenity", "open": "xdg-utils",
               "curl": "libcurl4"},
    "pacman": {"python": "python", "tar": "tar", "brotli": "brotli", "cxx": "gcc",
               "node": "nodejs", "npm": "npm", "git": "git", "cargo": "rust", "notify": "libnotify",
               "dialog": "zenity", "open": "xdg-utils",
               "curl": "curl"},
    "dnf":    {"python": "python3", "tar": "tar", "brotli": "brotli", "cxx": "gcc-c++",
               "node": "nodejs", "npm": "npm", "git": "git", "cargo": "cargo", "notify": "libnotify",
               "dialog": "zenity", "open": "xdg-utils",
               "curl": "libcurl"},
    "zypper": {"python": "python3", "tar": "tar", "brotli": "brotli", "cxx": "gcc-c++",
               "node": "nodejs", "npm": "npm", "git": "git", "cargo": "cargo", "notify": "libnotify-tools",
               "dialog": "zenity", "open": "xdg-utils",
               "curl": "libcurl4"},
}
INSTALL_CMD = {"apt": "sudo apt install", "pacman": "sudo pacman -S --needed", "dnf": "sudo dnf install",
               "zypper": "sudo zypper install"}


def package_manager():
    for pm, exe in (("apt", "apt-get"), ("pacman", "pacman"), ("dnf", "dnf"), ("zypper", "zypper")):
        if shutil.which(exe):
            return pm
    return None


def install_hint(features):
    """'sudo apt install a b' for these features (PKGS, or linux_needs.PKGS) on this system, or None."""
    import linux_needs
    pm = package_manager()
    if not pm:
        return None
    pkgs = [p for f in features for p in ([PKGS[pm][f]] if f in PKGS[pm] else linux_needs.packages(pm, f)) if p]
    names, fixed = " ".join(dict.fromkeys(pkgs)), linux_needs.fixed_system()
    if names and fixed:   # (the same words as install.sh's pkg_line)
        return f"rpm-ostree install {names}, then restart the computer" if fixed == "ostree" else \
            f"{names} (this system's own files are read-only: its documentation says how to add packages)"
    return f"{INSTALL_CMD[pm]} {names}" if names else None


def scanner_binary(env=True):
    """The cinder-scan file: $CINDER_SCAN (unless env is False), else the one next to patcher/ (an installed app or a
    release bundle), else a build in the checkout (cargo's target/release, as install-linux.sh
    builds it, then scanner/out from build_release.sh). None when there is none. Only that the file
    is there: a bundle unpacked on a noexec /tmp has it but cannot run it, and install copies it
    into <data>/app, where it runs (require_scanner checks that)."""
    named = os.environ.get("CINDER_SCAN") if env else None
    cands = [os.path.abspath(named) if named else None, os.path.join(REPO, SCANNER),
             os.path.join(REPO, "scanner", "target", "release", SCANNER),
             os.path.join(REPO, "scanner", "out", SCANNER)]
    return next((c for c in cands if c and os.path.isfile(c)), None)


def cannot_run(path):
    return (f"cinder: {path} cannot be run: it is not executable, or its folder is on a filesystem "
            "mounted noexec")


def require_scanner(conf=None):
    """The scanner to run: there and executable."""
    path = scanner_binary()
    if not path and os.path.isfile(os.path.join(REPO, "install-linux.sh")):   # a checkout
        sys.exit(f"cinder: {SCANNER} (the scanner) is missing: build it with "
                 "`cargo build --release --manifest-path scanner/Cargo.toml` (./install-linux.sh does)")
    if not path:   # an installed app or a release bundle
        sys.exit(f"cinder: {SCANNER} (the scanner) is missing from {REPO}: reinstall Cinder "
                 f"({cinder_command(conf)} --update, or the one-line installer)")
    if not os.access(path, os.X_OK):
        sys.exit(cannot_run(path))
    return path


# ------------------------------------------------------------------ the symbol map


HASH_CACHE = "phoenix-hash.json"


def phoenix_sha256(path, root):
    """sha256 of the Phoenix binary, reused from <root>/phoenix-hash.json while the file keeps the
    same size, mtime and inode (what the launcher's stamp trusts too): hashing ~460 MB takes 1-2 s,
    which made every `cinder --status` slow."""
    try:
        st = os.stat(path)
    except OSError:
        return sha256_file(path)   # raises as before for a missing file
    key = [os.path.realpath(path), st.st_size, st.st_mtime_ns, st.st_ino]
    cache = os.path.join(root, HASH_CACHE)
    try:
        with open(cache) as f:
            saved = json.load(f)
        if saved.get("stat") == key and isinstance(saved.get("sha256"), str):
            return saved["sha256"]
    except (OSError, ValueError, AttributeError):
        pass
    sha = sha256_file(path)
    try:
        os.makedirs(root, exist_ok=True)
        keep.put(cache, json.dumps({"stat": key, "sha256": sha}))
    except OSError:
        pass
    return sha


def patcher_hash():
    """The app's patcher modules and the scanner binary: a change to either rescans."""
    # buildinfo's hash over app_modules, for symbols-cache.json. The Windows and macOS builds
    # (build.json) hash buildinfo.PATCHER_FILES instead: the modules their scan runs, which the frozen
    # Cinder.exe ships. Each list keys its own cache; making them one would rescan or rebuild every
    # install once for nothing. The scanner's hash joins it: a new cinder-scan rescans.
    h = modules_hash()
    scanner = scanner_binary()
    return hashlib.sha256(f"{h}\0{sha256_file(scanner)}".encode()).hexdigest() if scanner else h


# How cinder-scan words a finder that panicked or failed in itself (scanner/src/finders/mod.rs,
# guarded): "<name>: internal error in cinder-scan: <what>". Its map is partial for a reason that has
# nothing to do with the Discord build: it is used for this start but never cached (symbol_map), and
# the next start scans once more (prepare).
INTERNAL_ERROR = "internal error in cinder-scan"


def internal_errors(errors):
    return [name for name, why in errors if INTERNAL_ERROR in why]


def app_modules(folder=HERE):
    """The names of the patcher modules the Linux app is made of, sorted."""
    return sorted(n for n in os.listdir(folder) if n.endswith(".py") and n not in NOT_LINUX)


def modules_hash():
    return buildinfo.patcher_hash(HERE, app_modules())


class ScanFailed(SystemExit):
    """cinder-scan ran on this Discord build and failed in itself: it hung, exited with an error or
    wrote something unreadable. The same scan fails the same way next time, so main() remembers it
    (scan_failed). What may pass (the scanner killed, missing, not runnable; a runtime this system
    cannot load) exits plainly and is tried again at every start. Exits like those for any other
    caller (the message is the exit code)."""

    def __init__(self, why):
        super().__init__(f"cinder: {why}; Discord starts without Cinder")
        self.why = why


def run_scanner(scanner, phoenix, exe_sha, report):
    """Runs cinder-scan on phoenix: (map, errors, names). The map is what vp-symbols.json holds
    ({"version": "linux-<sha12>", "symbols", "fields"}); errors are [name, why] in scan order, the
    fields' as "fields". Progress lines go to report as they come; the scanner's own log line goes to
    stderr (the launcher's log)."""
    import tempfile, threading
    with tempfile.TemporaryDirectory(prefix="cinder-scan-") as tmp:
        out, errs = os.path.join(tmp, "map.json"), os.path.join(tmp, "errors.json")
        names, started = [], False
        try:
            p = subprocess.Popen([scanner, "scan", phoenix, "--out", out, "--errors", errs, "--progress",
                                  "--sha256", exe_sha], stdout=subprocess.PIPE, text=True)
        except OSError as e:   # not a program for this system (ENOEXEC), not allowed to run (EACCES)
            sys.exit(f"cinder: could not run {scanner} ({e.strerror or e}); Discord starts without Cinder")
        # A watchdog, not p.wait(timeout): reading the progress lines blocks until the scanner ends.
        hung = threading.Event()
        watchdog = threading.Timer(SCAN_TIMEOUT, lambda: (hung.set(), p.kill()))
        watchdog.daemon = True
        watchdog.start()
        try:
            for line in p.stdout:
                try:   # a line that is not one of these is skipped: the files below are what counts
                    ev = json.loads(line)
                    if "names" in ev:
                        names = [str(n) for n in ev["names"]]
                        report.start(names)
                        started = True
                    elif "look" in ev and started:
                        report.look(*ev["look"])
                    elif "hit" in ev and started:
                        report.hit(ev["hit"][0], int(ev["hit"][1]))
                except (ValueError, TypeError, KeyError, IndexError):
                    continue
            rc = p.wait()
        finally:
            watchdog.cancel()
        if hung.is_set() and rc != 0:   # (not a scan that ended as the watchdog fired)
            raise ScanFailed(f"the scan took over {SCAN_TIMEOUT} s and was stopped ({SCANNER} hung)")
        if rc != 0 or not os.path.isfile(out):
            how = f"exited with {rc}"
            if rc < 0:
                try:
                    how = f"was killed by {signal.Signals(-rc).name}"
                except ValueError:
                    how = f"was killed by signal {-rc}"
                # Killed (out of memory, by the user): nothing to remember, the next start scans again.
                sys.exit(f"cinder: the scan failed ({SCANNER} {how}); Discord starts without Cinder")
            raise ScanFailed(f"the scan failed ({SCANNER} {how})")
        try:
            m, errors = read_scan(out, errs)
        except (OSError, ValueError) as e:
            raise ScanFailed(f"the scan's output is unreadable ({e})")
    return m, errors, names


def read_scan(out, errs):
    """The map and the errors cinder-scan wrote, checked for the shape the rest of this file reads:
    {"version": str, "symbols": {name: {"rva": int, ...}}, "fields": {...}} and [[name, why], ...]."""
    with open(out) as f:
        m = json.load(f)
    with open(errs) as f:
        errors = json.load(f)
    if not (isinstance(m, dict) and isinstance(m.get("version"), str) and isinstance(m.get("fields"), dict)
            and isinstance(m.get("symbols"), dict)
            and all(isinstance(v, dict) and isinstance(v.get("rva"), int) for v in m["symbols"].values())):
        raise ValueError(f"{out} is not a symbol map")
    if not (isinstance(errors, list)
            and all(isinstance(e, list) and len(e) == 2 and all(isinstance(x, str) for x in e) for e in errors)):
        raise ValueError(f"{errs} is not a list of [name, reason]")
    return m, errors


FROM_MAP, FROM_SCAN = "Cinder used the signed patch map", "Cinder scanned this Discord build itself"   # (linux_report.py reads them)
NO_MAP = "it found no signed patch map for it, so some features may be off"
STALE_USED = "It is older than this Cinder"   # (doctor warns about it)
LATE_MAP = "its signed patch map came later, and Cinder leaves out what the map says a scan gets wrong"
# How the last symbol_map() got its map, for install.sh (<root>/runtime/patch-source.txt).
PATCH_SOURCE = []
# <root>/runtime/map-refresh: there while symbols-cache.json has this Discord's symbols; its age is the time
# since the last look at the server's maps (linux_maps.py, LAUNCHER).
MAP_REFRESH = "map-refresh"


def signed_map(phoenix, exe_sha, root, to_use=True, **kw):
    """A signed patch map for this exact binary (its sha256 is the map's stock_sha256 for the binary,
    with no edits: on Linux the binary is never patched), or None. Looked for in $CINDER_MAP_URL, the
    release's maps/ folder, <root>/maps, then the hosted map tree (a few seconds at most; a map from
    it is cached in <root>/maps; docs/patch-maps.md). to_use: False only to read it. kw: for mapapply.find_map."""
    sys.path.insert(0, HERE)
    import platform
    import linux_maps
    import mapapply
    arch = {"x86_64": "x64", "amd64": "x64", "aarch64": "arm64", "arm64": "arm64"}.get(platform.machine().lower())
    expect = {"build": None, "platform": "linux", "arch": arch, "channel": None}
    name = os.path.basename(phoenix)

    def fits(m):
        files = {os.path.basename(k): v for k, v in m.get("files", {}).items()}
        if (files.get(name) or {}).get("stock_sha256") != exe_sha:
            raise mapapply.MapError(f"not for this {name} (sha256 {exe_sha[:12]})")
        if m.get("edits"):
            raise mapapply.MapError("a Linux map has no edits")
        if linux_maps.map_id(m) in linux_maps.refused(root):
            raise mapapply.MapError("Discord crashed right after starting with it")

    found, where, why = mapapply.find_map(expect, [os.path.join(os.path.dirname(HERE), "maps"),
                                                   os.path.join(root, "maps")], accept=fits,
                                          hosted=True, cache_dir=os.path.join(root, "maps"),
                                          files_hint={name: exe_sha}, **kw)
    for w in why:
        log(f"patch map refused: {w}")
    if found is None:
        PATCH_SOURCE[:] = [f"{FROM_SCAN} ({NO_MAP})"]
        return None
    if not to_use:
        return found
    lacks = len(mapapply.not_looked_for(found))
    log(f"the signed patch map {where} ({found.get('status')}) is older than this Cinder: it lacks {lacks} functions"
        if lacks else f"using the signed patch map {where} ({found.get('status')}); no scan")
    PATCH_SOURCE[:] = [f"{FROM_MAP} for this Discord build ({found.get('status')})"]
    return found


def map_symbols(phoenix, exe_sha, root):
    """{"version", "symbols", "fields"} from signed_map's map, or None."""
    found = signed_map(phoenix, exe_sha, root)
    if found is None:
        return None
    import mapapply
    return mapapply.symbol_map(found, f"linux-{exe_sha[:12]}")


def scanner_runnable():
    scanner = scanner_binary()
    return bool(scanner) and os.access(scanner, os.X_OK)


def map_entry(signed, exe_sha):
    """The symbols-cache.json entry for a signed map's symbols. Keyed by the modules alone: they owe nothing
    to the scanner (cache_fresh). For a stale map (not_looked_for) it is also what a scan falls back on, so
    it keeps what the map says that scans get wrong here ("removed")."""
    import cinder_symbols, linux_maps, mapapply
    m, stale = mapapply.symbol_map(signed, f"linux-{exe_sha[:12]}"), mapapply.not_looked_for(signed)
    return {"modules": modules_hash(), "map": m, "errors": [[n, mapapply.NOT_LOOKED_FOR] for n in stale],
            "scanned": int(time.time()), "seconds": 0, "names": sorted(m["symbols"]) + stale,
            "optional": stale, "patch_map": True, "id": linux_maps.map_id(signed), "made": mapapply.made(signed), "not_looked_for": stale,
            "status": signed.get("status"), "removed": sorted(set(signed.get("removed") or ()) - set(cinder_symbols.required("l"))),
            "chosen": mapapply.map_source()[0] in ("map", "path")}


def scan_due(hit, runnable):
    """Whether a signed map's entry is to give way to a scan of this Discord: the map is stale and the
    scanner can run. Not when the user named the map (CINDER_MAP_URL), and not once this scanner has
    failed on this Discord FAIL_LIMIT times in a row."""
    if not runnable or not hit.get("not_looked_for") or hit.get("chosen"):
        return False
    failed = hit.get("scan_failed") or {}
    try:
        return failed.get("patcher") != patcher_hash() or failed.get("count", 0) < FAIL_LIMIT
    except OSError:   # a scanner that cannot be read
        return False


def map_line(hit, runnable, how):
    """PATCH_SOURCE for a signed map's entry. For a stale map also why no scan took its place."""
    line, n = f"{FROM_MAP} for this Discord build ({how})", len(hit.get("not_looked_for") or ())
    if not n:
        return line
    why = "CINDER_MAP_URL named the map to use" if hit.get("chosen") else \
        runnable and (hit.get("scan_failed") or {}).get("why") or f"{SCANNER} is missing or cannot run"
    return f"{line}. {STALE_USED} and lacks {n} functions, so some features are off. No scan was used instead: {why}"


def save_entry(cache_path, cache, exe_sha, entry):
    """entry as this binary's in symbols-cache.json (None: none), beside the last two others."""
    cache = dict([(k, v) for k, v in cache.items() if k != exe_sha][-2:])
    if entry:
        cache[exe_sha] = entry
    os.makedirs(os.path.dirname(cache_path), exist_ok=True)
    keep.put(cache_path, json.dumps(cache))   # (a scan in the background and a start can both be here)


def without_removed(m, errors, removed, report):
    """Takes out of a scan's map what the signed map says that scans get wrong in this Discord build. Returns the errors, with those."""
    why = "the signed patch map says that a scan gets it wrong in this Discord build"
    for kind in ("symbols", "fields"):
        for name in [n for n in removed if n in m[kind]]:
            del m[kind][name]
            report.found.pop(name, None)
            errors = errors + [[name, why] if kind == "symbols" else ["fields", f"{name}: {why}"]]
    return errors


def cache_fresh(hit, runnable):
    """Whether a symbols-cache.json entry still holds: made by this patcher and scanner; or, from the
    same patcher modules, a signed map's symbols (the scanner played no part) unless a scan is to take
    their place (scan_due), or any entry while no scanner can run (better the last scan than no Cinder)."""
    if not hit:
        return False
    if hit.get("patch_map"):   # a complete map holds without the scanner, readable or not: it is never read
        return hit.get("modules") == modules_hash() and not scan_due(hit, runnable)
    if not runnable and hit.get("modules") == modules_hash():
        return True
    try:
        return hit.get("patcher") == patcher_hash()
    except OSError:   # a scanner that cannot be read: its scans are not this one's
        return False


def symbol_map(phoenix, cache_path, rescan=False, maps=True, quiet=False):
    """{"version", "symbols", "fields"} for this binary, from the cache or a fresh scan. maps: a signed
    map saves the scan (not when linux_maps.py wants one). quiet: no notification."""
    exe_sha = phoenix_sha256(phoenix, os.path.dirname(os.path.abspath(cache_path)))
    try:
        cache = json.load(open(cache_path))
    except (OSError, ValueError):
        cache = {}
    hit = cache.get(exe_sha)
    sys.path.insert(0, HERE)
    import linux_maps
    import progress_text   # plain data
    if hit and hit.get("patch_map") and hit.get("id") in linux_maps.refused(os.path.dirname(os.path.abspath(cache_path))):
        hit = None   # (signed_map doesn't take this map again either)
    # Each function looked for, found or not, for install.sh's live list (progress-detail.txt
    # next to the cache); a fresh scan also logs each one (stderr: the launcher's log).
    detail = os.path.join(os.path.dirname(os.path.abspath(cache_path)), progress_text.DETAIL_FILE)
    # A reused scan reports the same functions as the scan that made it (the names it looked for,
    # kept in the cache), so the totals match: "found 77 of 83" both times.
    # With no scanner that can run (gone from the app folder, or on a noexec mount) the scan of this
    # build from the same patcher is used rather than nothing: Cinder stays on, and says why.
    # A signed map's symbols do not depend on the scanner, so its entry holds while the modules do.
    runnable = scanner_runnable()
    if hit and cache_fresh(hit, runnable) and "names" in hit and not rescan:
        if not runnable and not hit.get("patch_map"):
            log(f"{SCANNER} is missing or cannot run: using this Discord build's last scan "
                "(reinstall Cinder to fix it)")
        report = progress_text.ScanReport(detail)
        syms = hit["map"].get("symbols", {})
        names, optional = hit["names"], set(hit.get("optional", []))
        why = {e[0]: e[1] for e in hit["errors"]}
        report.start(names, reused=True)
        for name in names:
            if name in syms:
                report.hit(name, int(syms[name]["rva"]))
        for name in names:
            if name not in syms:
                report.miss(name, why.get(name, "not in this Discord build"), optional=name in optional)
        report.done()
        PATCH_SOURCE[:] = [map_line(hit, runnable, "saved earlier") if hit.get("patch_map") else
                           f"{FROM_SCAN} ({hit.get('why_scan', NO_MAP)}; saved earlier)"]
        return hit["map"], hit["errors"]
    report = progress_text.ScanReport(detail, log=lambda line: print(f"  {line}", file=sys.stderr))

    # A signed map that lacks nothing this Cinder looks for saves the scan. A stale one is only what is left when
    # the scan fails, or misses a function Cinder can't do without that the map has. It is then used whole: nobody
    # has checked a mix of two finders' answers.
    # A stale map's entry that waits for its scan is that map already: no request for it, so this works offline.
    # Without maps (Discord crashed with this one, or it was withdrawn) there is nothing to fall back on.
    entry = hit if maps and not rescan and hit and hit.get("patch_map") and hit.get("modules") == modules_hash() else None
    if maps and entry is None:
        signed = signed_map(phoenix, exe_sha, os.path.dirname(os.path.abspath(cache_path)))
        entry = map_entry(signed, exe_sha) if signed is not None else None
        if entry and not rescan and hit and hit.get("scan_failed"):   # another map does not make this scanner work
            entry["scan_failed"] = hit["scan_failed"]
        if entry and not scan_due(entry, runnable):
            save_entry(cache_path, cache, exe_sha, entry)
            PATCH_SOURCE[:] = [map_line(entry, runnable, entry["status"])]
            return entry["map"], entry["errors"]

    scanner = require_scanner(load_conf(os.path.dirname(os.path.abspath(cache_path))))
    import cinder_symbols   # plain data: which symbols the runtime can do without
    log(f"scanning {shown(phoenix)} (once per Discord update)...")
    if maps and not quiet:
        notify("Cinder is getting ready", "Cinder is checking your version of Discord. "
               "This usually takes a few seconds and runs once per update.")
    t0 = time.time()
    try:
        m, errors, names = run_scanner(scanner, phoenix, exe_sha, report)
        if entry:
            errors = without_removed(m, errors, entry["removed"], report)
            lost = [n for n in cinder_symbols.required("l") if n in entry["map"]["symbols"] and n not in m["symbols"]]
            if lost:
                raise ScanFailed(f"the scan did not find {', '.join(lost)}, which Cinder needs and the map has")
    except (SystemExit, OSError) as e:
        if not entry:
            raise
        # The map is there: Cinder starts with it. The failed try is remembered as main() remembers one without
        # a map: FAIL_LIMIT in a row, then no scan until Cinder or Discord changes (scan_due, prepare).
        why = " ".join((e.why if isinstance(e, ScanFailed) else str(e)).split())
        why = why.removeprefix("cinder: ").removesuffix("; Discord starts without Cinder")
        failed = entry.get("scan_failed") or {}
        n = failed.get("count", 0) if failed.get("patcher") == patcher_hash() else 0
        entry = {**entry, "scan_failed": {"patcher": patcher_hash(), "count": n + 1, "why": why}}
        log(f"{why}: using the signed patch map instead")
        save_entry(cache_path, cache, exe_sha, entry)
        PATCH_SOURCE[:] = [map_line(entry, runnable, entry["status"])]
        return entry["map"], entry["errors"]
    why_scan = "its signed patch map is not used any more" if not maps else \
        "its signed patch map is older than this Cinder" if entry else NO_MAP
    PATCH_SOURCE[:] = [f"{FROM_SCAN} ({why_scan})"]
    optional = {n for n in names if cinder_symbols.is_declared(n) and n not in cinder_symbols.required("l")} | set(cinder_symbols.LINUX_EXTRA_FIELDS)
    syms = m["symbols"]
    for name in names:   # each found one has had its hit line; this only guards the list's totals
        if name in syms:
            report.hit(name, int(syms[name]["rva"]))
    for name, why in errors:
        if name != "fields":
            report.miss(name, why, optional=name in optional)
    for name in names:
        if name not in syms:
            report.miss(name, "not in this Discord build", optional=name in optional)
    report.done()
    if internal_errors(errors):
        log(f"{SCANNER} failed in itself on {', '.join(internal_errors(errors))}: this start uses what it "
            "found (the scan is not cached)")
        if entry:   # this start does not use the stale map
            save_entry(cache_path, cache, exe_sha, None)
        return m, errors
    save_entry(cache_path, cache, exe_sha, {
        "patcher": patcher_hash(), "modules": modules_hash(), "map": m, "errors": errors, "scanned": int(time.time()),
        "seconds": round(time.time() - t0), "names": list(names), "optional": sorted(optional), "why_scan": why_scan})
    return m, errors


def stamp(phoenix, runtime):
    """What the shell launcher compares before its fast path: `stat -Lc '%s %Y %i'` of both, and for the
    Phoenix of Discord's own package which build is next (linux_official.stamp)."""
    def one(p):
        st = os.stat(p)
        return f"{st.st_size} {int(st.st_mtime)} {st.st_ino}"
    return f"{one(phoenix)}|{one(runtime)}{linux_official.stamp(phoenix)}"


def runtime_load_problem(so):
    """Why this system's dynamic loader would refuse the runtime (a library or symbol version it
    lacks, e.g. a build for a newer glibc: `version `GLIBC_2.44' not found`), or None. Phoenix would
    then not start at all, so the scan fails instead and the launcher starts Discord without Cinder.
    ldd only maps the libraries; no code of the runtime runs. Without ldd nothing is checked."""
    ldd = shutil.which("ldd")
    if not ldd:
        return None
    try:
        r = subprocess.run([ldd, so], capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return None
    # "/path/libcinder.so: /usr/lib/.../libm.so.6: version `GLIBC_2.44' not found (required by ...)"
    # or "libfoo.so.1 => not found": keep the library's name and what it lacks.
    bad = []
    for line in (r.stdout + r.stderr).splitlines():
        if "not found" in line:
            line = re.sub(r"\s*\(required by .*\)$", "", line.strip())
            bad.append(os.path.basename(line.split(": ", 1)[1]) if line.startswith(so + ": ") else line)
    return "; ".join(list(dict.fromkeys(bad))[:3]) or None


def write_preload(rt, so):
    """<rt>/preload: what the launcher puts before libcinder.so in LD_PRELOAD. A runtime built with
    CINDER_SANITIZE=address needs libasan (it is in its NEEDED list); ASan stops the process unless
    its runtime is the first library loaded. ldd gives its path; for a plain build the file goes."""
    path = os.path.join(rt, "preload")
    try:
        out = subprocess.run(["ldd", so], capture_output=True, text=True, timeout=20).stdout
    except (OSError, subprocess.TimeoutExpired):
        out = ""
    m = re.search(r"^\s*libasan\.so[\w.]*\s+=>\s+(/\S+)", out, re.M)
    if m:
        keep.put(path, m.group(1) + ":\n")
        log(f"the runtime is built with AddressSanitizer: {m.group(1)} is preloaded first")
    elif os.path.exists(path):
        os.remove(path)


def for_runtime(m, phoenix):
    """vp-symbols.json: the map, and "not_found", what this Cinder looks for on Linux and the map doesn't have. A function
    in neither is one that Cinder has nothing for on Linux yet (runtime/core/symbols.cpp, core/features.h). "release" is
    Discord's version number, left out when it can't be read; "version" stays the hash's, which names the map."""
    import cinder_symbols   # plain data
    release = phoenix_release(phoenix)
    return {**m, "not_found": sorted(set(cinder_symbols.declared("l")) - set(m["symbols"])),
            **({"release": release} if release else {})}


def prepare(phoenix, runtime, root, rescan=False, quiet=False):
    """Symbol map, loaded copy of the runtime and the stamp in <root>/runtime. Returns the copy.
    quiet: no notification that Cinder is getting ready."""
    why = runtime_load_problem(runtime)
    if why:
        # No stamp is written, so the launcher checks again at the next start (a fixed runtime is
        # picked up without a reinstall).
        sys.exit(f"cinder: this system cannot load Cinder's runtime ({why}); Discord starts without "
                 f"Cinder. A Cinder release built for this system fixes it ({cinder_command(load_conf(root))} --update).")
    rt = os.path.join(root, "runtime")
    os.makedirs(rt, exist_ok=True)
    m, errors = symbol_map(phoenix, os.path.join(root, "symbols-cache.json"), rescan, quiet=quiet)
    for name, err in errors:
        if name == "crash_reports_gate_branch":
            log(f"WARNING: Phoenix's crash reporting could not be turned off on this build ({err}); "
                "Cinder stays inactive (no hooks), so no crash report can include it")
        else:
            log(f"[{name}] not found, feature off: {err}")
    # Copy, don't link: rebuilding or updating the runtime while Discord runs must not swap the
    # loaded file. `cinder --rescan` and a start can be here at once, and Discord must never load half a file.
    so = os.path.join(rt, "libcinder.so")
    keep.copy(runtime, so)
    write_preload(rt, so)
    with keep.whole(os.path.join(rt, "vp-symbols.json")) as f:
        json.dump(for_runtime(m, phoenix), f, indent=2)
    import linux_maps   # (symbol_map put this folder on sys.path)
    import mapapply
    if any(err == mapapply.NOT_LOOKED_FOR for _, err in errors):
        log("the patch map is older than this Cinder: the features above stay off until a refreshed map is "
            "there (Cinder looks for one by itself)")
    linux_maps.watch(root, phoenix_sha256(phoenix, root), os.path.join(rt, MAP_REFRESH))
    if PATCH_SOURCE:   # where this start's symbols came from (install.sh, --status)
        with open(os.path.join(rt, "patch-source.txt"), "w") as f:
            f.write(PATCH_SOURCE[0] + "\n")
    # A scan that failed in itself (internal_errors) is not stamped the first time, so the launcher
    # scans once more at the next start (a fault that passes). The same again for this Phoenix and
    # runtime is stamped: a finder that panics on a build does so every time, and a scan at every
    # start would cost seconds, a release check and the "Cinder is adapting" notice each time. A new
    # Cinder or Discord changes the stamp and scans again; the map is never cached. A failed scan that a
    # stale signed map stood in for is tried again the same way (scan_due counts those).
    now, retry = stamp(phoenix, runtime), os.path.join(rt, "stamp.retry")
    try:
        retried = open(retry).read() == now
    except OSError:
        retried = False
    due = False   # a failed scan left a stale map in use, and one more is to be tried
    if any(err == mapapply.NOT_LOOKED_FOR for _, err in errors):
        with contextlib.suppress(OSError, ValueError, KeyError), open(os.path.join(root, "symbols-cache.json")) as f:
            due = scan_due(json.load(f)[phoenix_sha256(phoenix, root)], scanner_runnable())
    if due or internal_errors(errors) and not retried:
        with open(retry, "w") as f:
            f.write(now)
        if os.path.exists(os.path.join(rt, "stamp")):
            os.remove(os.path.join(rt, "stamp"))
        log("the next start scans once more")
    else:
        if internal_errors(errors):
            log("the same in the second scan: kept as it is until Cinder or Discord changes")
        with open(os.path.join(rt, "stamp"), "w") as f:
            f.write(now)
        if os.path.exists(retry):
            os.remove(retry)
    log(f"{len(m['symbols'])} symbols, runtime in {rt}")
    return so


# ------------------------------------------------------------------ crashes at start, failed scans

def load_state(root):
    """launcher-state.json ({"crashes": {stamp: {"count"}}, "failed": {stamp: {"count", "why"}}}, and "trial"
    after an update: linux_crash.py).
    Anything malformed reads as empty: a broken file is never a reason not to start Discord."""
    try:
        with open(os.path.join(root, STATE)) as f:
            st = json.load(f)
    except (OSError, ValueError):
        st = {}
    st = st if isinstance(st, dict) else {}
    for k in ("crashes", "failed"):
        v = st.get(k)
        st[k] = {str(key): e for key, e in v.items() if isinstance(e, dict) and type(e.get("count")) is int} \
            if isinstance(v, dict) else {}
    t = st.get("trial")
    if not linux_crash.is_trial(t):
        st.pop("trial", None)
    return st


def save_state(root, st):
    """Written atomically; removed when it holds nothing (the shell launcher then skips --exited)."""
    path = os.path.join(root, STATE)
    if not any(st.get(k) for k in ("crashes", "failed", "trial")):
        with contextlib.suppress(OSError):
            os.remove(path)
        return
    os.makedirs(root, exist_ok=True)
    keep.put(path, json.dumps({"crashes": st.get("crashes", {}), "failed": st.get("failed", {}),
                               **({"trial": st["trial"]} if st.get("trial") else {})}, indent=2))


def carry_trial(root):
    """Cinder has put another Discord in (linux_discord.py): a release that is on trial stays on it."""
    st, conf = load_state(root), load_conf(root)
    if "version" in st.get("trial", {}) and conf.get("phoenix") and conf.get("runtime"):
        st["trial"]["key"] = stamp(conf["phoenix"], conf["runtime"])
        save_state(root, st)


def write_stock(root, key, why, said=True):
    """<root>/runtime/stock: the shell launcher starts Discord without Cinder while the stamp is key.
    told is touched too: whoever wrote this has just said so. (Else the shell launcher does.)"""
    rt = os.path.join(root, "runtime")
    os.makedirs(rt, exist_ok=True)
    keep.put(os.path.join(rt, STOCK), f"{key}\n{' '.join(why.split())}\n")
    told = os.path.join(rt, "told")
    if said:
        with open(told, "w"):
            pass
    elif os.path.lexists(told):
        os.remove(told)


def read_stock(root):
    """(stamp, why) of <root>/runtime/stock, or None."""
    try:
        with open(os.path.join(root, "runtime", STOCK)) as f:
            key, why = (f.read().split("\n") + ["", ""])[:2]
    except OSError:
        return None
    return (key, why) if key else None


def exit_kind(rc):
    """How Discord ended, from the shell's $?: "crash" (a crash signal, 128 + its number, or a Rust
    panic's 101), "killed" (ended from outside: SIGHUP, SIGINT, SIGKILL, SIGTERM; neither a crash nor
    a good run) or "exit" (anything else, 0 included)."""
    if rc == RUST_PANIC or (rc > 128 and rc - 128 in CRASH_SIGNALS):
        return "crash"
    if rc > 128 and rc - 128 in KILL_SIGNALS:
        return "killed"
    return "exit"


def exited(root, key, rc, secs, tell=None, safe=False):
    """--exited: the shell launcher's report on the Discord with Cinder it started (stamp key, exit
    status rc, after secs seconds; safe: with plugins and themes off). Ended within CRASH_SECS by a crash:
    one more crash in a row for key; linux_crash.decide says what follows. EXIT_SAFE and EXIT_STOCK ask
    for another start now, with plugins off or without Cinder (runtime/stock then keeps later starts so);
    EXIT_RELAUNCH: the release before this one is back, or while a new Discord is on trial (linux_discord.py,
    asked first) the old Discord. A run of CRASH_SECS or more, or any other exit, ends the count; a kill
    leaves it, and so does a second Discord that only hands over to the open one. Counts of other stamps
    (an older Discord or Cinder) are dropped."""
    new_discord = broken = None
    if os.path.isfile(os.path.join(root, DISCORD_FILES[0])):
        import linux_discord
        if linux_discord.ran(root, sys.modules[__name__], rc, secs):
            return EXIT_RELAUNCH
        new_discord = linux_discord.first_crash(root, sys.modules[__name__], rc)
        broken = linux_discord.closes_at_start(root, sys.modules[__name__])
    st = load_state(root)
    kind = "good" if secs >= CRASH_SECS else exit_kind(rc)
    if kind == "exit" and rc == 0 and linux_start.handed_over(load_conf(root).get("phoenix") or "", secs):
        kind = "handed"
    old = st["crashes"].get(key, {}).get("count", 0)
    trial = st.pop("trial", {})
    trial = trial if trial.get("key") == key else {}
    now, since = time.time(), trial.get("since", 0)
    ours = bool(trial) and not now - secs < since <= now   # (a map can come in while Discord runs)
    act, n = linux_crash.decide(kind, old, safe=safe, trial=ours)
    first = act == linux_crash.COUNT and ours and "version" in trial and not trial.get("told")   # the first crash after an update of Cinder
    if first:
        trial["told"] = True
    st["crashes"] = {key: {"count": n, **({"at": int(time.time())} if kind == "crash" else {})}} if n else {}
    st["failed"] = {}   # Discord started with Cinder for key: its scan worked
    if trial and not (ours and kind == "good" and not safe):   # (a start that lasts, plugins and all, is what it waits for)
        st["trial"] = trial
    try:
        save_state(root, st)
        saved = True
    except OSError as e:   # (a full disk: this start is still followed by the right one, only later ones know nothing of it)
        saved = False
        log(f"could not note how Discord ended ({e})")
    if act == linux_crash.KEEP:
        log(f"Discord was {'open already' if kind == 'handed' else f'ended from outside (exit {rc}) after {secs} s'}; crash count unchanged")
        return 0
    if act == linux_crash.FINE:
        if old:
            log(f"Discord with Cinder{' (plugins off)' if safe else ''} ran {secs} s (exit {rc}): "
                + ("one more crash turns plugins off again" if n else "crash count cleared"))
        if new_discord and kind == "exit":   # (an error, such as a library that is missing)
            (tell or notify)(*new_discord)
        return 0
    log(f"Discord with Cinder{' (plugins off)' if safe else ''} crashed at start (exit {rc} after {secs} s, "
        f"{n} in a row); see cindercore.log")
    if act == linux_crash.COUNT and not saved:   # (every later crash would be the first one again)
        act = linux_crash.STOCK if safe else linux_crash.SAFE
    tell = tell or notify
    if act == linux_crash.COUNT:
        if first:   # (a new Discord on trial goes first: linux_discord.ran. "The version before" is true for both)
            tell("Discord closed right after Cinder's update",
                 "Open Discord again. If that happens once more, Cinder goes back to the version before, and Discord opens with that.")
        elif new_discord:
            tell(*new_discord)
        return 0
    why = f"Discord closed {n} times right after starting with Cinder"
    if act == linux_crash.UNDO:
        me, back = sys.modules[__name__], None
        try:
            if "map" in trial:
                import linux_maps
                log(f"{why}, and its patch map is new: scanning Discord instead")
                tell("Cinder is getting ready", "Discord closed right after starting, so Cinder checks your version of Discord again. "
                     "Discord opens in a moment.")
                back = linux_maps.drop(me, root, trial["map"])
            else:
                import linux_update
                back = linux_update.take_back(root, me, trial, f"Discord closed {n} times right after starting with it", tell=tell)
        except (Exception, SystemExit) as e:   # (a release half back: the next start finishes it, linux_update.finish_interrupted)
            log(f"what came in last could not be undone ({type(e).__name__}: {e})")
        if back:
            save_state(root, {})
            return EXIT_RELAUNCH
        act, _ = linux_crash.decide(kind, old, safe=safe)   # it can't be undone now: go on as without an update
    if act == linux_crash.SAFE:
        log(f"{why}: it starts again with plugins and themes off")
        tell("Cinder's plugins and themes are off this time",
             f"{why}. In Cinder's settings, turn off what you added or changed last, then restart Discord.")
        return EXIT_SAFE
    if safe:
        why += ", also with plugins off"
        import linux_discord
        linux_discord.crashes(root, sys.modules[__name__])
        broken = linux_discord.closes_at_start(root, sys.modules[__name__])   # (also one that was never on trial)
    try:
        write_stock(root, key, why, said=not broken)
    except OSError as e:
        log(f"could not note that Discord starts without Cinder ({e})")
    retry = cinder_command(load_conf(root)) + " --retry"
    log(f"{why}: it starts without Cinder until Discord or Cinder updates ({retry} to try again)")
    if broken:   # (it may be no better without Cinder: the shell launcher sees that, and says one or the other)
        return EXIT_STOCK
    tell("Discord started without Cinder", f"{why}. It tries again when Discord or Cinder updates. To try now: run {retry} "
         "(or right-click its icon in the app menu, if your desktop has it there)")
    return EXIT_STOCK


def scan_failed(root, key, why):
    """A ScanFailed for stamp key. The FAIL_LIMIT-th in a row is remembered (runtime/stock), so later
    starts go without Cinder at once instead of scanning to fail the same way. Returns the count."""
    st = load_state(root)
    n = st["failed"].get(key, {}).get("count", 0) + 1
    st["failed"] = {key: {"count": n, "why": why, "at": int(time.time())}}
    st["crashes"] = {k: v for k, v in st["crashes"].items() if k == key}
    save_state(root, st)
    if n >= FAIL_LIMIT:
        write_stock(root, key, f"{SCAN_FAILED} ({why})")
    return n


@contextlib.contextmanager
def entries_lock(root):
    """--relink and an uninstall wait for each other: an entry written just after the uninstall has deleted it would stay.
    The lock is on the data folder itself, because an uninstall deletes the files in it."""
    fd = None
    with contextlib.suppress(ImportError, OSError):   # (another system, no such folder, or no locks on this file system)
        import fcntl
        fd = os.open(root, os.O_RDONLY)
        fcntl.flock(fd, fcntl.LOCK_EX)
    try:
        yield
    finally:
        if fd is not None:
            os.close(fd)


def relink(root, secs=RELINK_SECS, poll=2.0, sleep=time.sleep, clock=time.monotonic):
    """--relink, run by the shell launcher when it starts Discord without Cinder: Phoenix points
    discord:// at itself at every start (its URL handler entry, the file the runtime keeps as
    Cinder's while Cinder runs). For secs, Cinder's entry is put back whenever it changes, so links
    keep going through the launcher, which starts Discord with Cinder again once it can. The same for
    the entry that opens Discord at login. It ends early once Cinder is gone, or its launcher is another Cinder's."""
    end = clock() + secs
    while True:
        with entries_lock(root):
            conf = load_conf(root)   # (each time: --links off or an uninstall can come meanwhile)
            if not conf or not desktop_id(conf) or not is_launcher_of(launcher_path(conf), root, recorded=True):
                return 0
            apps = apps_dir()
            name = links_handler(conf) or "" if links_kept(conf) == "on" else ""
            path = os.path.join(apps, name)
            want = entry_text(name, launcher_path(conf), conf)
            try:
                with open(path) as f:
                    have = f.read()
            except OSError:
                have = None
            if name and have != want and os.path.isdir(apps):
                put_file(path, want)   # (two starts without Cinder can both be here)
                log(f"links: discord:// handler pointed back at {launcher_path(conf)} (Discord without Cinder had taken it)")
                if shutil.which("update-desktop-database"):
                    subprocess.call(["update-desktop-database", apps], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            for entry in take_autostart(conf):
                log(f"{entry} opens Discord with Cinder at login again")
        if clock() >= end:
            return 0
        sleep(poll)


# ------------------------------------------------------------------ install

LAUNCHER = """#!/bin/sh
# Discord (Phoenix) with Cinder {version}. Written by `linux.py --install`{mode}; `cinder --help`.
data={data}
py={python}
[ -x "$py" ] || py={system_python}   # (that one is gone, with a venv or a Homebrew update for example)
[ -x "$py" ] || py=$(command -v python3) || echo "cinder: Python 3 is gone, and Cinder needs it. Install python3 with your distribution's package manager." >&2
cli={cli}
clean={clean}
bin={phoenix}
so={runtime}
official={official}   # Discord's folder when its own package keeps this Phoenix up to date (linux_official.py)
package={package}   # and that package's command
cinder={command}   # how the user starts this script, for the texts below
rt="$data/runtime"
# As root this would start Discord as root, and leave files here that the user cannot change.
[ ! -e "$data" ] || [ -O "$data" ] || [ "$(id -u)" != 0 ] || {{ echo "cinder: run this as yourself, without sudo. Nothing was changed." >&2; exit 1; }}
export CINDER_DATA_DIR="$data"   # for install.sh too: this folder may not be the default one
# tell TITLE TEXT: a notification (many desktops read its text as markup).
tell() {{ notify-send -a Cinder -i {icon} "$1" "$(printf '%s' "$2" | sed 's/&/\\&amp;/g; s/</\\&lt;/g; s/>/\\&gt;/g')" 2>/dev/null; }}
# What a helper says goes into launcher.log when it is done, in whole lines and without what nobody should share: people
# send that log when they ask for help. buildinfo.py opens it, because >> would write through a link.
note() {{ mktemp "$rt/say.XXXXXX" 2>/dev/null || echo /dev/null; }}
# (It can be gone: with an uninstall chosen in the update window, or a clock that jumped by a day, drop_cut_short.)
say() {{ [ ! -f "$1" ] || {{ "$py" "$clean" "$data" <"$1"; rm -f "$1"; }} 2>/dev/null; }}
check() {{ said=$(note); CINDER_DATA_DIR="$data" "$py" "$cli" --update-check </dev/null >"$said" 2>&1; say "$said"; }}
# Handle sharing before any update, scan or launch. Arguments after -- belong to Discord.
for arg in "$@"; do
   case "$arg" in
      --) break ;;
      --share|--share=*) exec "$py" "$cli" "$@" ;;
   esac
done
# Give help before using any files under a custom or linked folder, even on a cache hit.
advice=
if [ -L "$data" ] && [ ! -d "$data" ]; then
   advice={gone}
elif [ -L "$data" ] || {{ [ "{custom}" = yes ] && [ -d "$data" ]; }}; then
   advice={new_folder}
   me=$(id -u)
   # the link's (or folder's) own owner, then the owner and mode of the folder it leads to
   case "$(stat -c '%u' -- "$data" 2>/dev/null) $(stat -Lc '%u:%a' -- "$data" 2>/dev/null)" in
      "$me $me":*00) advice= ;;
      "$me $me":*) if [ -L "$data" ]; then advice={linked}; else advice={repair}; fi ;;
   esac
fi
if [ -n "$advice" ]; then
   printf '%s\\n' "$advice" >&2
   case "${{1:-}}" in
      --status|--version|--doctor|--phoenix|--phoenix=*|--rescan|--scan-only|--update|--update-now|--updates|--updates=*|--links|--links=*|--app-access|--app-access=*|--uninstall|--purge|--help|-h|--retry) exit 1 ;;
      --safe | --stock) shift ;;
   esac
   tell "Starting Discord without Cinder" "Run $cinder --status for help with your private data folder."
   [ -x "$bin" ] || [ -z "$package" ] || bin=$package   # Discord has deleted that build, and this script stays as it is
   unset CINDERLAUNCH_CHECKED
   exec "$bin" "$@" 9>&-   # (the lock below, when this script is here again)
fi
[ -d "$rt" ] || (umask 077 && mkdir -p "$rt") 2>/dev/null
not_open() {{   # (linux.json can be damaged: this script still knows which Discord it is)
   CINDER_DATA_DIR="$data" "$py" "$cli" --running --phoenix "$bin" </dev/null 2>/dev/null || return 0
   echo "cinder: Discord is still running. Quit it completely, then try again." >&2
   tell "Discord is still running" "$1"
   exit 1
}}
without=
case "${{1:-}}" in
   --status|--version|--doctor|--phoenix|--phoenix=*|--rescan|--scan-only|--update|--update-now|--updates|--updates=*|--links|--links=*|--app-access|--app-access=*|--uninstall|--purge|--help|-h) CINDER_DATA_DIR="$data" exec "$py" "$cli" "$@" ;;
   # Forget crashes at start and failed scans (launcher-state.json, runtime/stock), then start with Cinder.
   # (Not while a release is on trial: a crash more still has to bring the one before it back, linux_crash.py.)
   --retry)
      shift
      rm -f "$rt/stock" "$rt/told"
      grep -q '"trial"' "$data/launcher-state.json" 2>/dev/null || rm -f "$data/launcher-state.json" ;;
   # Plugins and themes off for this one start (CINDER_SAFE_MODE: runtime/core/safe_mode.h). CINDERLAUNCH_SAFE stays
   # over this script's own exec, until unlock. The crashes counted so far stay: another one now means without Cinder.
   --safe)
      shift
      not_open "Quit it completely, then start it with plugins off again."
      rm -f "$rt/stock" "$rt/told"
      export CINDERLAUNCH_SAFE=asked ;;
   # Discord without Cinder for this one start (stock, below). It changes no record, and nothing is checked or scanned first:
   # it works with a damaged Cinder too, and the next start is as if this one had not been.
   --stock)
      shift
      not_open "Quit it completely, then start it without Cinder again."
      without=asked ;;
esac
# The lock of a start that gets Cinder ready (below) is this script's fd 9;
# it stays held over its own exec (CINDERLAUNCH_LOCK is then this process), until unlock or its end.
unlock() {{   # unlock without-cinder: this start goes on without Cinder; those that waited for it don't try again
   [ "${{CINDERLAUNCH_LOCK:-}}" = $$ ] && [ -n "${{1:-}}" ] && {{ printf '%s' "$want" >"$rt/start.stock"; }} 2>/dev/null
   exec 9>&-
   safe="${{CINDERLAUNCH_SAFE:-}}"
   unset CINDERLAUNCH_LOCK CINDERLAUNCH_MOVED CINDERLAUNCH_SAFE CINDERLAUNCH_CHECKED   # (this check was for this start only)
}}
# While Discord runs as this script's child $pid.
# At a logout, or when the terminal closes, Discord gets the signal itself too. It takes a second one as "stop at once" and
# drops a text that was typed last. So it gets this script's only when it still runs {quit_secs} s later.
pass_on() {{
   [ -z "$passed" ] || return 0
   passed=1
   ( n={quit_secs}; while [ $n -gt 0 ]; do sleep 1; kill -0 $pid 2>/dev/null || exit 0; n=$((n - 1)); done
     kill -s $1 $pid ) </dev/null >/dev/null 2>&1 &
}}
pass_signals() {{
   passed=
   trap 'pass_on TERM' TERM
   trap 'pass_on HUP' HUP
   trap 'kill -s TERM $pid 2>/dev/null' INT
}}
wait_for_discord() {{   # rc: how it ended
   while :; do
      wait $pid
      rc=$?
      kill -0 $pid 2>/dev/null || break   # (a trapped signal ends the wait, not Discord)
   done
   trap - TERM HUP INT
}}
# Remembered (linux.py --exited, a failed scan): why Discord starts without Cinder. Said at most once in 18 hours.
say_without() {{
   [ -z "$(find "$rt/told" -mmin -1080 2>/dev/null)" ] || return 0
   tell "Discord started without Cinder" "$(sed -n 2p "$rt/stock"). It tries again when Discord or Cinder updates. To try now: run $cinder --retry (or right-click its icon in the app menu, if your desktop has it there)"
   : >"$rt/told"
}}
# The Discord that Cinder downloaded closed right after each start, and there is none to go back to (linux_discord.py). It may be
# no better without Cinder, so nothing says that it started until it has.
broken() {{ grep -q '"crashed": *"' "$data/discord.json" 2>/dev/null; }}
# Discord without Cinder: asked for (--stock), or by Cinder's choice (paused, a failed scan, crashes at start). Discord then
# points discord:// at itself; `linux.py --relink` points it back at this script while it starts,
# so links keep coming here (and get Cinder again once Cinder can run).
stock() {{
   if [ ! -x "$bin" ]; then   # moved: linux.py may have written this script anew, for where Discord is now
      [ -z "${{CINDERLAUNCH_MOVED:-}}" ] && [ -f "$0" ] && [ "$self" != "$(stat -Lc '%s %Y %i' "$0" 2>/dev/null)" ] &&
         CINDERLAUNCH_MOVED=1 exec "$0" "$@"
      unlock
      [ -n "$package" ] && [ -x "$package" ] && exec "$package" "$@"   # no build is left: this downloads one and starts it
      exit 1
   fi
   unlock without-cinder
   [ -n {desktop_id} ] && ( {{ said=$(note); CINDER_DATA_DIR="$data" "$py" "$cli" --relink </dev/null >"$said" 2>&1; say "$said"; }} >/dev/null 2>&1 & )
   broken || exec "$bin" "$@"
   t0=$(date +%s)
   "$bin" "$@" &
   pid=$!
   pass_signals
   [ -n "$without" ] || [ "$(sed -n 1p "$rt/stock" 2>/dev/null)" != "$want" ] || ( sleep {opens_secs}; ! kill -0 $pid 2>/dev/null || say_without ) </dev/null >/dev/null 2>&1 &
   wait_for_discord
   secs=$(($(date +%s) - t0))
   if [ "$rc" != 0 ] && [ "$secs" -lt {crash_secs} ]; then
      said=$(note)
      CINDER_DATA_DIR="$data" "$py" "$cli" --exited-without "$rc" </dev/null >"$said" 2>&1
      told=$?
      say "$said"
      [ $told != {look} ] || ( check >/dev/null 2>&1 & )   # for another one: at once, as nothing works
   fi
   exit $rc
}}
self="$(stat -Lc '%s %Y %i' "$0" 2>/dev/null)"
if [ -n "$without" ]; then
   if [ ! -x "$bin" ] && [ -z "$package" ]; then
      echo "cinder: Discord is not in $bin any more. Run $cinder: it looks for Discord." >&2
      tell "Discord wasn't found" "Start it with Cinder once: Cinder looks for it."
   fi
   stock "$@"
fi
# A GNOME session starts this script in the systemd service of its shell, or at a login in that of gnome-session, and moves it
# into a scope of its own a moment later. What this script started before that stays in the service, and when the system ends
# it for lack of memory, systemd ends the service too, and with it the session. So Discord, and what may scan it (that takes
# as much memory), wait for the move: half a second at most in one start.
in_gnomes() {{
   while read -r group; do
      case "$group" in */org.gnome.Shell@*.service | */gnome-session-manager@*.service) return 0 ;; esac
   done 2>/dev/null </proc/self/cgroup
   return 1
}}
naps=0
wait_for_gnome() {{ while [ $naps -lt 10 ] && in_gnomes; do naps=$((naps + 1)); sleep 0.05; done; }}
# Cinder's own updates (linux_update.py): a release downloaded and asked for goes in now, before
# Discord starts (then this script, rewritten, starts again); every 6 hours, or when the Updater page
# asks, a check runs in the background. (9>&-: this script may be here again with the lock below, which is not for them.)
if [ -f "$data/update.json" ] && grep -Eq '"state": *"(staged|applying|rollback-pending)"' "$data/update.json" 2>/dev/null; then
   # A crash just after app/ moved aside leaves the updater itself in app.prev/.
   # Only this recovery call may use it. Scans, checks and user commands keep the configured CLI.
   apply_cli="$cli"
   if [ "$cli" = "$data/app/patcher/linux.py" ] && [ -f "$data/install.sh" ] &&
      [ ! -e "$data/app" ] && [ ! -L "$data/app" ] &&
      [ ! -L "$data/app.prev" ] && [ ! -L "$data/app.prev/patcher" ] &&
      [ -f "$data/app.prev/patcher/linux.py" ] && [ ! -L "$data/app.prev/patcher/linux.py" ] &&
      grep -Eq '"state": *"(applying|rollback-pending)"' "$data/update.json" 2>/dev/null; then
      apply_cli="$data/app.prev/patcher/linux.py"
   fi
   wait_for_gnome
   said=$(note)
   CINDER_DATA_DIR="$data" "$py" "$apply_cli" --apply-staged </dev/null >"$said" 2>&1 9>&-
   rc=$?
   say "$said"
   [ $rc = {relaunch} ] && [ -f "$0" ] && exec "$0" "$@"
fi
# The same check looks after Discord's own end (linux_discord.py): also at every start once this build has ended.
# (A file from the future was written while the clock was wrong: not fresh.)
fresh() {{ age=$(($(date +%s) - $(stat -Lc %Y "$data/$1" 2>/dev/null || echo 0))); [ $age -ge 0 ] && [ $age -lt {check_every} ]; }}
check_due() {{
   {{ [ -f "$data/install.sh" ] && {{ [ -f "$data/update-request.json" ] || ! fresh update.json; }}; }} || ! fresh discord.json
}}
if check_due || [ "$(date +%s)" -ge "$(cat "$rt/discord-end" 2>/dev/null || echo 9999999999)" ] 2>/dev/null; then
   wait_for_gnome
   ( check >/dev/null 2>&1 9>&- & )
fi
# A new Discord is downloaded and scanned: it goes in now, unless one runs. Or a swap, or the way back, was cut short: that is
# finished. (Without Discord's program it was cut between two renames.)
if grep -Eq '"state": *"(ready|swapping)"' "$data/discord.json" 2>/dev/null || {{ [ ! -x "$bin" ] && [ -f "$data/install.conf" ]; }}; then
   wait_for_gnome
   said=$(note)
   CINDER_DATA_DIR="$data" "$py" "$cli" --discord-start </dev/null >"$said" 2>&1 9>&-
   rc=$?
   say "$said"
   [ $rc = {relaunch} ] && [ -f "$0" ] && exec "$0" "$@"
fi
# Fast path: Phoenix and the runtime are unchanged since the last scan, so start straight away.
want="$(stat -Lc '%s %Y %i' "$bin" 2>/dev/null)|$(stat -Lc '%s %Y %i' "$so" 2>/dev/null)"
if [ -n "$official" ]; then   # the build Discord runs next, as linux_official.stamp has it: another one after an update
   next=$(LC_ALL=C sed -n '/{next}/{{s//\\1/p;q;}}' "$official/install-state/phoenix.toml" 2>/dev/null)
   want="$want|$next|$(stat -Lc '%s %Y %i' "$official/phoenix-$next/bin/discord-phoenix" 2>/dev/null)"
fi
made() {{ [ -f "$rt/libcinder.so" ] && [ -s "$rt/vp-symbols.json" ]; }}   # both are what the scan leaves: without its map Cinder does nothing
# One start at a time gets Cinder ready (the check and the scan below).
waited="${{CINDERLAUNCH_WAITED:-}}" ready=
unset CINDERLAUNCH_WAITED
if {{ [ "$want" != "$(cat "$rt/stamp" 2>/dev/null)" ] || ! made; }} && [ "${{CINDERLAUNCH_LOCK:-}}" != $$ ] &&
   command -v flock >/dev/null 2>&1 && mkdir -p "$rt" 2>/dev/null && (: >>"$rt/start.lock") 2>/dev/null; then
   exec 9>>"$rt/start.lock"
   n=0
   while flock -n 9 2>/dev/null; rc=$?; [ $rc = 1 ] && [ $n -lt {start_wait} ]; do n=$((n + 1)); sleep 1; done
   if [ $rc = 1 ]; then   # (another code: no locks on this file system; it goes on without)
      exec 9>&-
      said=$(note)
      echo "cinder: another start is still getting Cinder ready after {start_wait} s: Discord starts without it" >"$said"
      say "$said"
      tell "Cinder is still getting ready" "Discord opens without it this time."
      stock "$@"
   fi
   export CINDERLAUNCH_LOCK=$$
   if [ $n != 0 ]; then   # the other start is done, and may have written this script anew
      [ -f "$0" ] && CINDERLAUNCH_WAITED=1 exec "$0" "$@"
      unlock
      exec "$bin" "$@"
   fi
   rm -f "$rt/start.stock" "$rt/start.ready"
fi
if [ -n "$waited" ]; then   # what the other start left
   if [ "$(cat "$rt/start.stock" 2>/dev/null)" = "$want" ]; then
      unlock
      [ $# = 0 ] && exit 0   # it opened Discord without Cinder; only a link still has to go there
      stock "$@"
   fi
   # It went on with Cinder, but a part of its scan is tried again: by the next start, not by those that waited.
   [ "$(cat "$rt/start.ready" 2>/dev/null)" = "$want" ] && made && ready=1
   rm -f "$rt/start.stock"
fi
# A Phoenix or runtime Cinder has not scanned yet: the one-line installer's saved copy checks that a
# Cinder release supports this Discord build (install.sh --check-update; it may pause Cinder for it).
if [ -z "$ready" ] && [ "$want" != "$(cat "$rt/stamp" 2>/dev/null)" ] && [ -f "$data/install.sh" ] && [ -z "${{CINDERLAUNCH_CHECKED:-}}" ]; then
   wait_for_gnome
   said=$(note)
   CINDERLAUNCH_CHECKED=1 sh "$data/install.sh" --check-update --gui >"$said" 2>&1 9>&-
   say "$said"
   [ -f "$0" ] && CINDERLAUNCH_CHECKED=1 exec "$0" "$@"
   unlock
   exec "$bin" "$@"   # Cinder was uninstalled from the question
fi
# Paused (install.sh --check-update): no Cinder release supports this Discord build yet, so it starts
# without Cinder. The file names the build and the binary it was paused for.
if [ -f "$data/paused" ] && [ "$(sed -n 2p "$data/paused")" = "$(stat -Lc '%s %Y %i' "$bin" 2>/dev/null)" ]; then
   stock "$@"
fi
# Remembered (linux.py --exited, a failed scan): Discord crashed right after starting with Cinder, or
# the scan failed in itself, too often for this Phoenix and runtime.
if [ -f "$rt/stock" ] && [ "$(sed -n 1p "$rt/stock")" = "$want" ]; then
   broken || say_without
   stock "$@"
fi
if [ -z "$ready" ] && {{ [ "$want" != "$(cat "$rt/stamp" 2>/dev/null)" ] || ! made; }}; then
   wait_for_gnome
   said=$(note)
   CINDER_DATA_DIR="$data" "$py" "$cli" --scan-only >"$said" 2>&1
   rc=$?
   [ $rc != {found} ] || cat "$said" >&2
   say "$said"
   case $rc in
      0) [ "${{CINDERLAUNCH_LOCK:-}}" != $$ ] || [ "$want" = "$(cat "$rt/stamp" 2>/dev/null)" ] ||
            {{ printf '%s' "$want" >"$rt/start.ready"; }} 2>/dev/null ;;
      {relocated}) exec "$0" "$@" ;;   # Phoenix moved: this script was rewritten for it
      {found}) stock "$@" ;;   # another one was found, and linux.py has said how to use it
      *) tell "Cinder could not start" "Starting Discord without it. Details: $cinder --status"
         stock "$@" ;;
   esac
fi
unlock
# What the signed maps say about this Discord now: a look now and then, in the background, for the next start
# (linux_maps.py). A time in the future means that the clock was set back.
if [ -n "$(find "$rt/map-refresh" \\( -mmin +360 -o -mmin -0 \\) 2>/dev/null)" ]; then
   ( {{ said=$(note); CINDER_DATA_DIR="$data" "$py" "$cli" --refresh-map </dev/null >"$said" 2>&1; say "$said"; }} >/dev/null 2>&1 & )
fi
# A runtime built with CINDER_SANITIZE=address: libasan goes first in LD_PRELOAD (write_preload; read after
# the scan above, which rewrites it).
pre=
[ -f "$rt/preload" ] && read -r pre <"$rt/preload"
# LD_PRELOAD is cut at spaces and colons: with one in the path, the library is named through a link (linux_start.py).
lib="$rt/libcinder.so"
case "$lib" in *" "* | *:*)
   said=$(note)
   lib=$(CINDER_DATA_DIR="$data" "$py" "$cli" --preload-path 2>"$said")
   say "$said"
   if [ -z "$lib" ]; then
      notify-send -a Cinder -i {icon} "Cinder could not start" "Starting Discord without it. The path of Cinder's folder has a space or a colon in it: $data" 2>/dev/null
      stock "$@"
   fi ;;
esac
wait_for_gnome
# Discord runs as this script's child (not exec'd) so that a crash right after the start is seen
# (docs/updater.md "Crash loop"); signals to this script reach it, and its exit status comes back.
# (A child started with & ignores SIGINT, as sh does for background jobs: Ctrl+C becomes a SIGTERM.)
t0=$(date +%s)
CINDER_DATA_DIR="$data" LD_PRELOAD="$pre$lib${{LD_PRELOAD:+:$LD_PRELOAD}}" CINDER_TARGET="$bin" CINDER_LAUNCHER="$0" CINDER_DESKTOP_ID={desktop_id} CINDER_DESKTOP_ICON={desktop_icon} CINDER_LINKS={links} CINDER_SAFE_MODE="$safe" \\
   "$bin" "$@" &
pid=$!
pass_signals
# While Discord runs: once it has lasted {crash_secs} s, that is reported right then (a logout or a power cut can end this
# script without a word): it ends the crash count and what is on trial. And the checks above, when they are due.
(
   # sh can lose a signal that comes before the trap is set. This script sends its own once Discord is gone, so that is looked at
   # too. A sleep that only just starts can lose a TERM as well, but not a -9. (Before the first one, $! is Discord or so.)
   slept=$!
   trap '[ $! = $slept ] || kill -9 $! 2>/dev/null; exit 0' TERM
   kill -0 $pid 2>/dev/null || exit 0
   wait_for={look_every}
   {{ [ -f "$data/launcher-state.json" ] || grep -Eq '"state": *"trial"' "$data/discord.json" 2>/dev/null; }} && wait_for={crash_secs}
   while :; do
      sleep $((wait_for + 5)) &
      wait $!
      slept=$!
      kill -0 $pid 2>/dev/null || exit 0
      if [ $wait_for = {crash_secs} ]; then
         said=$(note); CINDER_DATA_DIR="$data" "$py" "$cli" --exited "$want" 0 {crash_secs} $safe >"$said" 2>&1; say "$said"
      elif check_due; then check; fi
      wait_for={look_every}
   done
) </dev/null >/dev/null 2>&1 &
look=$!
wait_for_discord
kill $look 2>/dev/null
# linux.py counts it (launcher-state.json): only after a start that ended within {crash_secs} s with
# something other than 0 (0: a second Discord handed its link to the first), or to clear a count.
secs=$(($(date +%s) - t0))
if {{ [ "$rc" != 0 ] && [ "$secs" -lt {crash_secs} ]; }} || [ -f "$data/launcher-state.json" ]; then
   said=$(note)
   CINDER_DATA_DIR="$data" "$py" "$cli" --exited "$want" "$rc" "$secs" $safe </dev/null >"$said" 2>&1
   told=$?
   say "$said"
   [ $told = {exit_stock} ] && stock "$@"   # the crash limit: Discord without Cinder now
   [ $told = {exit_safe} ] && [ -f "$0" ] && CINDERLAUNCH_SAFE=crashed exec "$0" "$@"   # before that: plugins and themes off
   [ $told = {relaunch} ] && [ -f "$0" ] && exec "$0" "$@"   # the release or the Discord before this one is back
fi
if [ "$rc" = 0 ] && [ "$secs" -lt 20 ]; then
   said=$(note)
   CINDER_DATA_DIR="$data" "$py" "$cli" --handed-over </dev/null >"$said" 2>&1
   say "$said"
fi
exit $rc
"""

DESKTOP = """[Desktop Entry]
Type=Application
Name=Discord
Comment=Discord with Cinder
Exec="{launcher}" %U
TryExec={launcher}
Icon={icon}
Categories=Network;InstantMessaging;
StartupWMClass={window}
{mime}Terminal=false
""" + linux_desktop.ACTIONS + MARK + "\n" + linux_desktop.ACTION_GROUPS
# Byte for byte what the runtime writes back while Discord runs (platform/linux/os.cpp
# restore_url_handler), since Phoenix rewrites this file at every start.
URL_HANDLER = """[Desktop Entry]
Type=Application
Name=Discord URL Handler
NoDisplay=true
Exec={start} %u
TryExec={launcher}
Icon={icon}
MimeType=x-scheme-handler/discord;
Terminal=false
X-Discord-Phoenix-Url-Handler=true
""" + MARK + "\n"


def launcher_path(conf=None):
    return (conf or {}).get("launcher") or os.path.expanduser("~/.local/bin/cinder")


def cinder_command(conf=None):
    """What starts Cinder in the user's terminal: `cinder`, or its full path when its folder is not on PATH or
    another program of that name comes first (install.sh's cinder_cmd)."""
    launcher = launcher_path(conf)
    if shutil.which("cinder") == launcher:
        return "cinder"
    home = os.path.expanduser("~") + "/"
    if launcher.startswith(home):
        return "~/" + shlex.quote(launcher[len(home):])
    return shlex.quote(launcher)


def git_version(src):
    """X.Y.Z+hash from the commit titles (tools/version.py), else git describe. A release bundle
    (install.sh's cinder-linux-<arch>.tar.gz) carries it in VERSION instead."""
    try:
        with open(os.path.join(src, "VERSION")) as f:
            v = f.read().strip()
        if v and not os.path.isdir(os.path.join(src, ".git")):
            return v
    except OSError:
        pass
    tool = os.path.join(src, "tools", "version.py")
    if os.path.isfile(tool):
        try:
            out = subprocess.run([sys.executable, tool, "--full"], capture_output=True, text=True, timeout=30)
            if out.returncode == 0 and out.stdout.strip():
                return out.stdout.strip()
        except (OSError, subprocess.SubprocessError):
            pass
    try:
        out = subprocess.run(["git", "-C", src, "describe", "--always", "--dirty", "--tags"], capture_output=True,
                             text=True, timeout=10)
        return out.stdout.strip() or "unknown"
    except (OSError, subprocess.SubprocessError):
        return "unknown"


def copy_app(root, runtime, scanner):
    """libcinder.so, cinder-scan and the patcher (app_modules) into <root>/app, replaced as a whole. A file in the
    old one that isn't Cinder's is kept (take_apart)."""
    app = app_dir(root)
    new = app + ".new"
    try:
        for name in ("app.new", "app.old", "app"):   # before anything changes
            remove_empty(root, name)
            if not app_is_ours(root, name):
                raise not_cinders(root, name)
        take_apart(root, "app.new")   # (left by an install that was cut short)
        take_apart(root, "app.old")
    except OSError as e:
        sys.exit(f"cinder: Cinder was not installed. {e.filename}: {e.strerror}")
    os.makedirs(os.path.join(new, "patcher"))
    modules = [os.path.join(HERE, name) for name in app_modules()]
    # linux_update.py's shared half: next to it in a bundle, in launcher/ of a checkout (where
    # linux_update.py finds it)
    shared = os.path.join(os.path.dirname(HERE), "launcher", "updater.py")
    if not os.path.isfile(os.path.join(HERE, "updater.py")) and os.path.isfile(shared):
        modules.append(shared)
    # What may be deleted there later (our_modules). Before the modules, so a copy cut short has it too.
    with open(os.path.join(new, MODULE_LIST), "w") as f:
        f.write("".join(os.path.basename(p) + "\n" for p in modules))
    for path in modules:
        shutil.copy2(path, os.path.join(new, "patcher"))
    shutil.copy2(runtime, os.path.join(new, "libcinder.so"))
    # The source may have no x bit (a bundle unpacked on a noexec /tmp, or by a tar that drops it):
    # the copy gets one, and must run where it is, or the app is not swapped in.
    shutil.copy2(scanner, os.path.join(new, SCANNER))
    os.chmod(os.path.join(new, SCANNER), 0o755)
    if not os.access(os.path.join(new, SCANNER), os.X_OK):
        with contextlib.suppress(OSError):
            delete_tree(new)
        sys.exit(cannot_run(os.path.join(app, SCANNER)) + f" ({root} has to allow running programs)")
    with open(os.path.join(new, "VERSION"), "w") as f:
        f.write(git_version(REPO) + "\n")
    if os.path.lexists(app):
        os.replace(app, app + ".old")
    os.replace(new, app)
    tidy_up(root, "app.old")
    return app


def is_our_launcher(path):
    """A file that starts as LAUNCHER does, and always did. (A script of the user's that installs Cinder has
    `linux.py --install` in it too.)"""
    try:
        with open(path, encoding="utf-8") as f:
            first, second = f.readline(), f.readline()
        return not os.path.islink(path) and first == "#!/bin/sh\n" and \
            second.startswith("# Discord (Phoenix) with Cinder ") and "linux.py --install" in second
    except (OSError, UnicodeError):
        return False


def launcher_folder(path):
    """The data folder a `cinder` command of Cinder's is for (its data= line; install.sh reads it too), or None."""
    with contextlib.suppress(OSError, ValueError):   # (UnicodeError is a ValueError)
        with open(path, encoding="utf-8") as f:
            line = next((x for x in f if x.startswith("data=")), "")
        value = shlex.split(line[len("data="):])
        return value[0] if len(value) == 1 else None
    return None


def is_launcher_of(path, root, recorded=False):
    """Is it the `cinder` command of the install in root? There can be another Cinder, with a data folder of its own.
    recorded: root's linux.json names this file. Then it also is when no other install uses it (root was moved), nor
    can one on a disk that isn't connected. install.sh's launcher_of agrees."""
    if not is_our_launcher(path):
        return False
    folder = launcher_folder(path)
    if folder and os.path.realpath(folder) == os.path.realpath(root):
        return True
    return recorded and not (folder and (disk_away(folder) or any(
        os.path.isfile(os.path.join(folder, *n)) for n in (("linux.json",), ("app", "patcher", "linux.py")))))


def lost_launcher(root):
    """The `cinder` command of an install whose linux.json, the record of where it is (--bindir), is lost: in its usual
    place, else in a folder of PATH. A file from PATH is only this install's when it says so itself. (install.sh's own_command)"""
    folders = [d for d in os.environ.get("PATH", "").split(os.pathsep) if os.path.isabs(d)]
    usual = launcher_path()
    return next((p for p in (usual, *(os.path.join(d, "cinder") for d in folders)) if is_launcher_of(p, root)), usual)


def own_backup(root, sub):
    """<root>/backup/<sub>, where the user's own files wait. OSError when it or backup is a link: Cinder makes folders,
    so what is behind a link is somebody else's, and nothing is written, moved or deleted there."""
    path = os.path.join(root, "backup")
    for p in (path, os.path.join(path, sub)):
        if os.path.islink(p):
            raise OSError(f"{p} is a link, and Cinder only uses a folder of its own there: put the folder itself in its place")
    return os.path.join(path, sub)


def launcher_value(path, name):
    """data (the data folder) or cli (its linux.py) of the `cinder` command at path. None: it isn't Cinder's, or doesn't say."""
    if not is_our_launcher(path):
        return None
    line = next((x for x in content(path).splitlines() if x.startswith(name + "=")), "")
    try:
        return next(iter(shlex.split(line[len(name) + 1:])), None)
    except ValueError:
        return None


def disk_away(folder):
    """Could this folder be on a disk that isn't connected? A broken link, or its parent is gone or empty."""
    try:
        if os.path.isdir(folder):
            return False
        parent = os.path.dirname(folder)
        return os.path.islink(folder) or not os.path.isdir(parent) or not os.listdir(parent)
    except OSError:
        return False


def other_install(root, conf):
    """Why an uninstall must not start: a menu entry that it would remove belongs to a Cinder in another folder, one that
    is still there or whose disk may be away. Else None. The `cinder` command of another one is no reason: an uninstall
    leaves it alone (is_launcher_of). install.sh's other_install agrees."""
    apps, names = apps_dirs(root, conf), [*desktop_files(conf), *saved_entries(root)]   # (as remove_desktop takes them)
    paths = [os.path.join(d, n) for d in apps for n in [*names, *([] if conf else our_entries(d))]]
    q = shlex.quote
    for path in dict.fromkeys(paths):
        m = is_ours(path) and re.search(r'^Exec="?([^"\n]+/cinder)"? ', content(path), re.M)
        launcher = m[1] if m else ""
        folder, cli = launcher_value(launcher, "data"), launcher_value(launcher, "cli")
        if not folder or same_folder(folder, root):
            continue
        if cli and os.path.isfile(cli) and os.path.isdir(folder):
            script = os.path.join(root, "install.sh")
            again = f"sh {q(script)}" if os.path.isfile(script) else f"python3 {q(os.path.join(root, 'app', 'patcher', 'linux.py'))}"
            return (f"{path} belongs to the Cinder in {folder}, not to the one in {root}. Nothing was changed. Uninstall that one "
                    f"first, then this one:\n{q(launcher)} --uninstall\nCINDER_DATA_DIR={q(root)} {again} --uninstall")
        if disk_away(folder):
            return (f"{path} belongs to the Cinder in {folder}, and that folder is not there. Is its disk connected? Nothing was "
                    f"changed. Connect it and uninstall that one first. If it is gone for good, delete {launcher} yourself, then try again.")
    return None


def write_launcher(conf, root):
    launcher = launcher_path(conf)
    os.makedirs(os.path.dirname(launcher), exist_ok=True)
    # shlex.quote, not repr: Python's quoting is not the shell's (a path with a quote or a `$` would
    # be cut or run).
    q = shlex.quote
    body = LAUNCHER.format(start_wait=START_WAIT, version=conf.get("version", ""), mode=" --dev" if conf.get("dev") else "",
                           icon=linux_desktop.NAME,
                           custom="yes" if root != default_data_dir() else "no",
                           new_folder=q(folder_advice(root, False)), repair=q(folder_advice(root, True)),
                           linked=q(folder_advice(root, True, True)), gone=q(link_gone_advice(root)),
                           data=q(root), python=q(conf["python"]), system_python=linux_start.SYSTEM_PYTHON, cli=q(conf["cli"]), clean=q(os.path.join(os.path.dirname(conf["cli"]), "buildinfo.py")), phoenix=q(conf["phoenix"]),
                           official=q(linux_official.root_of(conf["phoenix"])), package=q(linux_official.program(conf["phoenix"])),
                           next=linux_official.NEXT_SED, runtime=q(conf["runtime"]), command=q(cinder_command(conf)), relocated=EXIT_RELOCATED, found=EXIT_FOUND, desktop_id=q(desktop_id(conf)),
                           desktop_icon=q(entry_icon(conf)), links=links_kept(conf),
                           crash_secs=CRASH_SECS, quit_secs=QUIT_SECS, exit_stock=EXIT_STOCK, exit_safe=EXIT_SAFE, look=EXIT_LOOK, opens_secs=OPENS_SECS,
                           relaunch=EXIT_RELAUNCH, check_every=CHECK_EVERY, look_every=LOOK_EVERY)
    if os.path.lexists(launcher) and not is_our_launcher(launcher):   # a program of the user's with that name
        log(f"saved your own {launcher} as {keep.keep(launcher, own_backup(root, 'bin'), 'cinder')}")
    put_file(launcher, body, 0o755)
    return launcher


def watches_another(conf):
    """Whether the launcher looks into another folder of Discord's than linux_official.stamp for the next build. It was
    written with another XDG_CONFIG_HOME than now then, and would never find its stamp."""
    try:
        with open(launcher_path(conf)) as f:
            text = f.read()
    except (OSError, ValueError):
        return False
    return "\nofficial=" in text and f"\nofficial={shlex.quote(linux_official.root_of(conf.get('phoenix')))} " not in text


def put_file(path, text, mode=0o644):
    """The whole file, or what was there before. Written beside it under a name nobody has yet."""
    keep.put(path, text, mode)


def same_file(a, b):
    """The same content, or links with the same text."""
    if os.path.islink(a) or os.path.islink(b):
        return os.path.islink(a) and os.path.islink(b) and os.readlink(a) == os.readlink(b)
    return os.path.isfile(a) and os.path.isfile(b) and filecmp.cmp(a, b, shallow=False)


def give_back(saved, path, what):
    """The user's own file from its backup to where it was. The backup goes only with that."""
    if not os.path.islink(saved) and not os.path.isfile(saved):   # (Cinder saves files and links)
        raise OSError(f"its backup {saved} is not a file: look at it, and move it away")
    if os.path.lexists(path):
        if not same_file(saved, path):
            raise OSError(f"something else is {what} now: move it away to get your own back, or delete {saved} to keep it")
        os.remove(saved)   # (it was saved, but nothing took its place)
        return
    os.makedirs(os.path.dirname(path), exist_ok=True)
    try:
        os.rename(saved, path)
    except OSError as e:
        if e.errno != errno.EXDEV:
            raise
        # (another disk: whole there, in a new folder of its own, before the backup goes)
        with tempfile.TemporaryDirectory(prefix=".cinder-", dir=os.path.dirname(path)) as t:
            new = os.path.join(t, os.path.basename(path))
            shutil.copy2(saved, new, follow_symlinks=False)
            if not same_file(saved, new):
                raise OSError(f"{new} does not read back as it was written")
            os.rename(new, path)
        os.remove(saved)
    log(f"restored {path}")


def is_ours(path, by_name=True):
    """A menu entry Cinder wrote. A link is not (Cinder writes files), nor is what cannot be read. by_name: it has
    one of the names Cinder writes. Another entry that starts some program called cinder is somebody else's."""
    if os.path.islink(path):
        return False
    try:
        with open(path, encoding="utf-8") as f:
            text = f.read()
    except (OSError, UnicodeError):
        return False
    # Entries from installers before the mark said only "Discord with Cinder".
    if MARK in text or "Comment=Discord with Cinder\n" in text:
        return True
    # Written by an older runtime: Exec is a Cinder launcher.
    if not by_name:
        return any(line.startswith(f'Exec="{launcher_path()}" ') for line in text.splitlines())
    return re.search(r'^Exec="?[^"\n]*/cinder"? ', text, re.M) is not None


def desktop_id(conf):
    """The desktop id, empty for none. One with a "/" is no file name and counts as none: its entries could be anywhere."""
    v = str(conf.get("desktop_id", DEFAULT_DESKTOP_ID))
    return "" if v in ("", "none") or "/" in v or os.sep in v else v


def takes_links(conf):
    """Do discord:// links open in Discord with Cinder? What the user said (--links), else as Cinder took
    Discord's menu entry or not."""
    return bool(conf.get("links", desktop_id(conf)))


def links_handler(conf):
    """The file name of Cinder's discord:// handler, or None when Cinder leaves the links alone."""
    i = desktop_id(conf)
    return (f"{i}.url-handler.desktop" if i else linux_desktop.HANDLER) if takes_links(conf) else None


def desktop_files(conf):
    """The file names of the menu entry (none with --desktop-id none) and the discord:// handler. Discord's own package has
    a menu entry already: Cinder's gets the same name then (install), so there is one "Discord" in the menu, with Cinder."""
    return tuple(n for n in (menu_name(conf), links_handler(conf) or package_handler(conf)) if n)


def package_handler(conf):
    """With the links off, the entry of Discord's own package would still be the one that opens discord:// links, and
    Cinder's menu entry covers it. So its links get an entry of their own, which starts the package's command. The
    file name of that one, else None."""
    menu = menu_name(conf)
    return f"{menu[:-len('.desktop')]}.url-handler.desktop" if menu and menu == conf.get("menu_entry") and not takes_links(conf) else None


def links_kept(conf):
    """"on" when the runtime and --relink put Cinder's discord:// handler back over the one that Discord writes at its
    start, else "off": also next to another Discord, as Discord never writes the handler that Cinder has there."""
    return "on" if desktop_id(conf) and links_handler(conf) else "off"


def menu_name(conf):
    """The file name of the menu entry that takes Discord's place, or "" with --desktop-id none."""
    i, menu = desktop_id(conf), str(conf.get("menu_entry") or "")
    return (menu if re.fullmatch(r"[\w.-]+\.desktop", menu) else f"{i}.desktop") if i else ""


def entry_icon(conf):
    """The icon of Cinder's entries, chosen when they are installed: the runtime and --relink write the handler too."""
    return (desktop_id(conf) and conf.get("menu_icon")) or conf.get("entry_icon") or desktop_id(conf)


def entry_text(name, launcher, conf):
    """What one of desktop_files holds."""
    icon, start = entry_icon(conf), linux_desktop.exec_path(launcher)
    if name == linux_desktop.HANDLER:
        return linux_desktop.LINKS_ENTRY.format(launcher=launcher, start=start, icon=linux_desktop.NAME)
    if name == package_handler(conf):
        program = linux_official.command(name.removesuffix(".url-handler.desktop"))
        return linux_desktop.PACKAGE_LINKS.format(launcher=program, start=linux_desktop.exec_path(program), icon=icon)
    if "url-handler" in name:
        return URL_HANDLER.format(launcher=launcher, start=start, icon=icon)
    return DESKTOP.format(launcher=launcher, window=conf.get("menu_class") or desktop_id(conf), icon=icon,
                          mime=f"MimeType={linux_desktop.SCHEME};\n" if takes_links(conf) else "")


def our_entries(apps):
    """The names of Cinder's own entries in this folder."""
    return [os.path.basename(p) for p in sorted(glob.glob(os.path.join(glob.escape(apps), "*.desktop"))) if is_ours(p, by_name=False)]


def entries_of_another(root, apps):
    """The names in this folder that the Cinder beside it uses, when that is another one than root's and still there: two
    installs with their own XDG_DATA_HOME. The `cinder` command that its entries start can be root's by now."""
    beside = os.path.join(os.path.dirname(apps), "cinder")
    conf = {} if same_folder(beside, root) else load_conf(beside)
    if not is_record(conf) or not os.path.isfile(str(conf.get("cli") or "")):
        return ()
    return desktop_files(conf) if same_folder(str(conf.get("applications") or apps), apps) else ()


def starts_another(path, root):
    """Does this entry, of the menu or for the login, start the `cinder` command of an install in another folder than root
    that is still there?"""
    m = re.search(r"""(?m)^Exec=(?:/bin/sh -c "\[ -x '([^'\n]*)'|"([^"\n]*)"|(\S+))""", content(os.path.realpath(path)))
    return is_anothers((m[1] or m[2] or m[3] or "") if m else "", root)


def is_anothers(launcher, root):
    """Is it the `cinder` command of an install in another folder than root that is still there?"""
    folder, cli = launcher_value(launcher, "data"), launcher_value(launcher, "cli")
    return bool(folder and cli and not same_folder(folder, root) and os.path.isfile(cli) and os.path.isdir(folder))


def anothers_entries(root, names, folders):
    """Where a Cinder in another folder has entries with these names. Its `cinder` command can become root's in an install:
    look before."""
    return {p for p in (os.path.join(d, n) for d in folders for n in names) if is_ours(p) and starts_another(p, root)}


def autostart_entries():
    """The entries of the programs that open at login."""
    return glob.glob(os.path.join(glob.escape(linux_desktop.config_dir()), "autostart", "*.desktop"))


def remove_desktop(root, names, conf_lost=False, folders=None, uninstalling=False, anothers=None):
    """Cinder's entries with these names go; the ones they replaced come back. conf_lost: linux.json,
    which knows the names, is gone or broken; then every one of Cinder's entries counts. uninstalling: the `cinder`
    command goes too, and with it what another Cinder's entries start (other_install stopped when it is that one's).
    anothers: files that stay, another Cinder's (None: those it has now, anothers_entries).
    Returns the entries that could not be put back (their backup stays)."""
    apps, *others = folders = folders or apps_dirs(root, load_conf(root))
    names, left = list(names), []
    if anothers is None:
        anothers = () if uninstalling else anothers_entries(root, names, folders)
    for folder in others:
        for name in {*names, *(our_entries(folder) if conf_lost else [])}.difference(() if uninstalling else entries_of_another(root, folder)):
            path = os.path.join(folder, name)
            with contextlib.suppress(OSError):
                if path not in anothers and is_ours(path):
                    os.remove(path)
    names += [n for n in our_entries(apps) if n not in names] if conf_lost else []
    for name in names:
        path, saved = os.path.join(apps, name), os.path.join(root, "backup", "applications", name)
        if path in anothers:
            continue
        drop_left(path, None)
        try:
            if is_ours(path):
                os.remove(path)
            if os.path.lexists(saved):   # (a link too, dangling or not: it was the user's)
                own_backup(root, "applications")
                give_back(saved, path, "there")
        except OSError as e:
            log(f"could not put back {path}: {e}")   # (is_ours reads a file it cannot open as not ours)
            left.append(name)
    if names and shutil.which("update-desktop-database"):
        subprocess.call(["update-desktop-database", apps], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return left


def write_desktop(root, launcher, conf):
    """The menu entry and the discord:// handler under Phoenix's own desktop id, so they replace
    Phoenix's; files Cinder did not write are saved in <root>/backup first (keep.py): the first one is what
    --uninstall puts back, a later one stays beside it. OSError when one cannot be saved: nothing is written."""
    names = desktop_files(conf)
    if not names:
        return
    apps = apps_dirs(root, conf)[0]
    os.makedirs(apps, exist_ok=True)
    for name in names:
        path = os.path.join(apps, name)
        if os.path.lexists(path) and not is_ours(path):
            keep.keep(path, own_backup(root, "applications"), name)
    for name in names:
        put_file(os.path.join(apps, name), entry_text(name, launcher, conf))
    subprocess.call(["update-desktop-database", apps], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) \
        if shutil.which("update-desktop-database") else None
    if links_handler(conf):
        linux_desktop.set_default(links_handler(conf))
    take_autostart(conf)


def is_cinders_handler(conf, name):
    """Is this menu entry one Cinder wrote (not a file of the user's own with that name)?"""
    return any(is_ours(os.path.join(d, name)) for d in apps_dirs(conf.get("folder") or data_dir(), conf))


def give_links_back(conf, names):
    """discord:// links go to who had them before those of names that are handlers of Cinder's. Never a reason to stop."""
    for name in names:
        if name.endswith(".url-handler.desktop") and not is_cinders_handler(conf, name):
            try:
                linux_desktop.give_back(conf, name, apps_dirs(conf.get("folder") or data_dir(), conf)[0], put_file)
            except OSError as e:
                log(f"could not give discord:// links back: {e}. Choose the app for them in your desktop's settings.")


def hand_over(root, conf, gone, folders=None, anothers=None):
    """The entries called gone are not Cinder's any more: they go, and who has discord:// links now is settled. While
    Cinder keeps the links under another name, who had them before stays noted. Returns what remove_desktop does.
    anothers: what another Cinder had before this install (None: has now); that stays."""
    if links_handler(conf):
        linux_desktop.note_default(conf, lambda name: is_cinders_handler(conf, name))   # (before: a file that is gone is nobody's)
    left = remove_desktop(root, gone, folders=folders, anothers=anothers)
    if not links_handler(conf):
        give_links_back(conf, gone)
        return left
    for name in gone:
        if name.endswith(".url-handler.desktop") and not os.path.lexists(os.path.join(apps_dirs(root, conf)[0], name)):
            with contextlib.suppress(OSError):
                linux_desktop.drop(name, put_file)
    return left


def late_handler(root, conf):
    """Cinder's handler with the links off: a Discord that ran while they were turned off has put it back."""
    name = links_handler({**conf, "links": True}) if conf and not links_handler(conf) else None
    paths = [os.path.join(d, name) for d in apps_dirs(root, conf)] if name and is_launcher_of(launcher_path(conf), root) else []
    return [name] if any(is_ours(p) and f"TryExec={launcher_path(conf)}\n" in content(p) for p in paths) else []


def package_links(conf):
    """After write_desktop: discord:// links that the entry of Discord's package has go to package_handler."""
    name = package_handler(conf)
    now = linux_desktop.default_handler() if name else ""
    if name and now in (conf["menu_entry"], name):
        conf["links_before"] = conf["menu_entry"]
        if now != name:
            linux_desktop.set_default(name)


def set_links(root, on) -> int:
    """cinder --links on|off"""
    if os.path.isfile(os.path.join(root, "update.json")):   # (a release that goes in now would save the old answer over this one)
        import linux_update
        linux_update.installing_elsewhere(linux_update.U.Paths(root))
    conf = load_conf(root)
    if not conf.get("cli"):
        sys.exit("cinder: Cinder is not installed, so there is nothing to open links with.")
    if on and not shutil.which("xdg-mime"):
        sys.exit("cinder: this needs xdg-mime (xdg-utils). Install it with " + (install_hint(["open"]) or "your distribution's package manager"))
    conf["links"] = on
    if on:
        linux_desktop.note_default(conf, lambda name: is_cinders_handler(conf, name))
    save_conf(root, conf)
    # (the other answer's, also when it is this one already: a try that was cut off is finished)
    left = hand_over(root, conf, [n for n in desktop_files({**conf, "links": not on}) if n not in desktop_files(conf)])
    try:
        write_desktop(root, write_launcher(conf, root), conf)
    except OSError as e:
        sys.exit(f"cinder: could not save or write a menu entry: {e}")
    package_links(conf)
    save_conf(root, conf)
    now = linux_desktop.default_handler()
    if on and now != links_handler(conf):
        log(f"your desktop still opens discord:// links with {now or 'nothing'}. Choose Cinder for them in its settings.")
        return 1
    if left:
        return 1
    print("discord:// links open in Discord with Cinder now." if on else
          f"Cinder leaves discord:// links alone now. They open with {now or 'nothing (no other app is set up for them)'}.")
    if not on and desktop_id(conf) and conf.get("phoenix") and discord_running(conf["phoenix"]):
        print("Discord is running and still gives them to Cinder: quit it and start it again.")
    return 0


# What Phoenix calls the entry that opens it at login (runtime/platform/linux/autostart.cpp kNames).
AUTOSTART = [n + ".desktop" for n in ("com.discord.libdiscord", "discord", "discord-ptb", "discord-canary", "discord-development")]


def exec_parts(line):
    """The program an Exec= value starts, and what follows it."""
    m = re.match(r'"([^"]*)"?|([^ ]*)', line)
    return (m[1] if m[1] is not None else m[2], line[m.end():]) if m else ("", "")


def exec_with_cinder(launcher, line):
    """Discord's Exec= value with Cinder's launcher in it, letter by letter as autostart.cpp with_cinder writes it: Discord
    opens by itself when the launcher is gone."""
    discord, rest = exec_parts(line)
    if re.search(r"[^A-Za-z0-9 /._+@:,=\x80-\U0010ffff-]", launcher + discord + rest):
        return f'"{launcher}"{rest}'
    return f"""/bin/sh -c "[ -x '{launcher}' ] && exec '{launcher}'{rest}; exec '{discord}'{rest}\""""


def cinders_autostart(text, conf):
    """Discord's entry for the login with Cinder's launcher in it when it opens this Discord, by the rules of autostart.cpp. A
    line that somebody changed since stays, but not one of Cinder's whose launcher is gone (Cinder is in another folder now)."""
    line, kept = re.search(r"(?m)^Exec=(.*)$", text), re.search(r"(?m)^X-Cinder-Exec=(.*)\n?", text)
    launcher = launcher_path(conf)
    if not line or re.search(r'[%"\\\n]', launcher):   # (a path that not every desktop reads right from an entry)
        return text
    was = kept[1] if kept else line[1]
    if kept and line[1] != exec_with_cinder(launcher, was):
        old = re.match(r"""/bin/sh -c "\[ -x '([^']*)'|"([^"]*)\"""", line[1])
        old = old and (old[1] or old[2])
        if not old or line[1] != exec_with_cinder(old, was) or os.path.lexists(old):
            return text
    program = exec_parts(was)[0]
    ours = linux_official.starts(program, conf["phoenix"])
    if not ours and (not kept or not os.path.exists(program)):   # (one that is gone: Discord was moved, and its next start writes the entry)
        return text
    plain = text[:kept.start()] + text[kept.end():] if kept else text
    want = f"{exec_with_cinder(launcher, was)}\nX-Cinder-Exec={was}" if ours else was
    return re.sub(r"(?m)^Exec=.*$", lambda _: "Exec=" + want, plain, count=1)


def take_autostart(conf, look=False):
    """Discord opened at login has Cinder too. While Cinder runs, the runtime keeps it so (autostart.cpp); this is for an entry
    from before Cinder, and for a start without it. An entry is never made: that Discord opens at login is its own setting.
    Only the file Phoenix writes is changed, no link and no other name. Returns those it changes. look: only which."""
    changed = []
    for name in AUTOSTART if conf.get("phoenix") and desktop_id(conf) else ():
        path = os.path.join(linux_desktop.config_dir(), "autostart", name)
        if os.path.islink(path) or not os.path.isfile(path):
            continue
        try:
            with open(path, encoding="utf-8") as f:
                text = f.read()
            new = cinders_autostart(text, conf)
            if new != text:
                if not look:
                    put_file(path, new, os.stat(path).st_mode & 0o777)
                changed.append(path)
        except (OSError, ValueError) as e:   # (ValueError: not UTF-8)
            log(f"could not change {path}: {e}. Opening Discord at login can be turned off in Discord's settings")
    return changed


def restore_autostart(launcher, anothers=()):
    """Discord's own program again in the entries that open Discord at login (runtime/platform/linux/autostart.cpp).
    An Exec= that somebody changed since, so that it no longer starts Cinder's launcher, stays. anothers: entries
    that stay as they are, as they start another Cinder."""
    for path in autostart_entries():
        if path in anothers:
            continue
        try:
            with open(path, encoding="utf-8") as f:
                text = f.read()
            kept = re.search(r"(?m)^X-Cinder-Exec=(.*)\n?", text)
            if kept:
                text = text[:kept.start()] + text[kept.end():]
                text = re.sub(r"(?m)^Exec=.*$", lambda now: "Exec=" + kept[1] if launcher in now[0] else now[0], text, count=1)
                put_file(os.path.realpath(path), text, os.stat(path).st_mode & 0o777)
        except (OSError, ValueError) as e:   # (ValueError: not UTF-8)
            log(f"could not change {path} back: {e}. It opens Cinder's launcher at login: turn that off in Discord's settings")


def is_old_scanner_venv(venv):
    """<data>/venv as the Python scanner left it: a venv (pyvenv.cfg) with its numpy and capstone.
    A folder of that name that is anything else is not Cinder's to delete."""
    if os.path.islink(venv) or not os.path.isfile(os.path.join(venv, "pyvenv.cfg")):
        return False
    return any(os.path.isdir(os.path.join(site, "numpy")) and os.path.isdir(os.path.join(site, "capstone"))
               for site in glob.glob(os.path.join(venv, "lib*", "python3*", "site-packages")))


def choose_for_install(arg, root):
    phoenix, how = choose_phoenix(arg, root)
    if how == "search":
        script = os.path.join(REPO, "install-linux.sh")
        command = shlex.quote(script) if os.path.isfile(script) else f"python3 {shlex.quote(os.path.abspath(__file__))} --install"
        sys.exit("cinder: " + found_text(phoenix, load_conf(root), command))
    return phoenix, how


def install(a, root):
    runtime = os.path.abspath(a.runtime or default_runtime())
    if not os.path.isfile(runtime):
        sys.exit(f"cinder: missing {runtime}: build it first (runtime/build.sh, or ./install-linux.sh)")
    phoenix, how = choose_for_install(a.phoenix, root)
    # The bundle's or the checkout's scanner, checked by its ELF header: copy_app makes the copy in
    # <data>/app executable and checks it runs. With --dev the checkout's build (or $CINDER_SCAN)
    # runs where it is; a release install never copies whatever $CINDER_SCAN names.
    scanner = scanner_binary(env=bool(a.dev))
    if a.dev or not scanner:
        scanner = require_scanner()
    if not is_elf(scanner):
        sys.exit(f"cinder: {scanner} is not a Linux program (an incomplete download or build?)")
    private_root(root)
    refuse_foreign(root)
    python = linux_start.lasting_python()   # linux.py needs only the standard library (the scanner is cinder-scan)
    conf = load_conf(root)
    if not is_record(conf):   # (cut off, or not Cinder's)
        conf = {}
    old_desktop, had_id = desktop_files(conf), bool(desktop_id(conf))
    old_apps = apps_dirs(root, conf)[0] if conf else apps_dir()
    # (before the `cinder` command is written: another Cinder's entries can start the one that becomes this install's)
    anothers = anothers_entries(root, old_desktop, [old_apps, *apps_dirs(root, conf)])
    anothers |= {p for p in autostart_entries() if starts_another(p, root)}
    # (an update that goes in when `cinder` starts Discord leaves them: that terminal's XDG_DATA_HOME can be one the desktop doesn't know)
    conf["applications"] = old_apps if os.environ.get("CINDER_SELF_UPDATE") else apps_dir()
    conf.update({"phoenix": phoenix, "python": python, "dev": bool(a.dev), "folder": root, "installed": int(time.time())})
    if a.desktop_id is not None:
        if "/" in a.desktop_id:
            sys.exit(f"cinder: --desktop-id is a name such as {DEFAULT_DESKTOP_ID}, not a path: {a.desktop_id}")
        conf["desktop_id"] = a.desktop_id
    if getattr(a, "links", None):
        conf["links"] = a.links == "on"
    elif had_id != bool(desktop_id(conf)):   # the other mode: its own default, not the answer for this one
        conf.pop("links", None)
    conf["menu_entry"], conf["menu_icon"], conf["menu_class"] = linux_official.menu_entry(phoenix) or ("", "", "")
    conf["entry_icon"] = linux_desktop.entry_icon(desktop_id(conf))
    if a.bindir:
        conf["launcher"] = os.path.join(os.path.abspath(os.path.expanduser(a.bindir)), "cinder")
    if os.path.isdir(launcher_path(conf)) and not os.path.islink(launcher_path(conf)):   # (before anything is replaced)
        sys.exit(f"cinder: {launcher_path(conf)} is a folder, and Cinder's command needs that name. Nothing was installed. "
                 "Move the folder, or choose another place for the command with --bindir.")
    mark(root)   # (first: an install that is cut short leaves a folder the next one knows)
    if os.path.isfile(os.path.join(REPO, "install-linux.sh")):
        conf["source"] = REPO   # for `cinder --update`
        # A checkout install takes over from the one-line installer (install.sh): its saved copy
        # would make the launcher check for a release at the next Discord or runtime change (and
        # install it over this one), and its pause would keep Cinder off. install.conf stays: it is
        # the only record of a Phoenix that script downloaded (its --uninstall offers to remove it).
        # They go once this install is saved (below): an install that fails before leaves them.
    else:
        # From a release bundle (install.sh): `cinder --update` goes to install.sh, not a checkout.
        conf.pop("source", None)
    if a.dev:
        conf.update({"runtime": runtime, "cli": os.path.abspath(__file__), "version": git_version(REPO) + " (dev)"})
    else:
        app = copy_app(root, runtime, scanner)
        conf.update({"runtime": os.path.join(app, "libcinder.so"), "cli": os.path.join(app, "patcher", "linux.py"),
                     "version": open(os.path.join(app, "VERSION")).read().strip()})
    save_conf(root, conf)
    if not os.environ.get("CINDER_SELF_UPDATE"):
        # A fresh install (or install.sh --update): no earlier self-update to finish or roll back
        # to. The self-update's own install of a new release (linux_update.py) keeps them.
        remove_folder(root, "updates", [])
        for d in ("app.prev", "app.failed"):
            tidy_up(root, d)
        for f in SELF_UPDATE_FILES:
            with contextlib.suppress(OSError):
                os.remove(os.path.join(root, f))
    launcher = write_launcher(conf, root)
    close_discords_windows()
    # The old Python scanner's packages (numpy, capstone, ...): nothing uses <data>/venv any more
    # (the scanner is cinder-scan; install.sh makes its brotli venv beside Discord's app and deletes it after use).
    venv = os.path.join(root, "venv")
    if is_old_scanner_venv(venv):
        stay = []
        with contextlib.suppress(OSError):
            stay = delete_tree(venv, root)
        if stay:
            pass   # (delete_tree said so)
        elif os.path.exists(venv):
            log(f"could not remove {venv} (the old scanner's Python packages, unused now)")
        else:
            log(f"removed {venv} (the old scanner's Python packages; the scanner is cinder-scan now)")
    if conf.get("source"):
        for f in ("install.sh", "paused"):
            if os.path.isfile(os.path.join(root, f)):
                os.remove(os.path.join(root, f))
                log(f"removed {os.path.join(root, f)} (the one-line installer's; this checkout is installed now)")
    if old_apps != conf["applications"]:
        hand_over(root, conf, old_desktop, folders=[old_apps], anothers=anothers)
    else:
        hand_over(root, conf, [n for n in old_desktop if n not in desktop_files(conf)], anothers=anothers)
    if had_id and not desktop_id(conf):
        restore_autostart(launcher, anothers)
    try:
        apps = apps_dirs(root, conf)[0]   # (the icon is where the entries are)
        if conf.get("icon") and conf["icon"] != linux_desktop.icon_path(os.path.dirname(apps)):
            linux_desktop.remove_icon(conf)
        conf["icon"] = linux_desktop.put_icon(put_file, os.path.dirname(apps))
        linux_desktop.renew_entry(put_file, apps)
    except OSError as e:
        log(f"could not write Cinder's icon: {e}")   # (an entry without its picture works all the same)
    save_conf(root, conf)   # (before the entries: an uninstall needs these notes)
    try:
        write_desktop(root, launcher, conf)
    except OSError as e:
        sys.exit(f"cinder: could not save or write a menu entry ({e}): your own entries were not changed. "
                 f"`{launcher}` works all the same; install again once that is fixed.")
    if package_handler(conf):
        package_links(conf)
        save_conf(root, conf)
    if linux_desktop.unusable_data_home() and not root.startswith(linux_desktop.unusable_data_home() + "/"):   # (one from before this rule stays there)
        log(f"XDG_DATA_HOME is {linux_desktop.unusable_data_home()} here. {NOT_USED}")
    log(f"Phoenix: {shown(phoenix)} ({how})")
    for line in linux_official.notes(phoenix):
        log(line)
    log(f"installed Cinder {conf['version']}: {launcher}"
        + (f", the Discord menu entry{' and discord:// links' if takes_links(conf) else ''} ({desktop_id(conf)})" if desktop_id(conf) else
           f" (Discord's menu entries left alone: --desktop-id none{'; discord:// links open with Cinder' if takes_links(conf) else ''})"))
    command = "cinder"
    if os.path.dirname(launcher) not in os.environ.get("PATH", "").split(":"):
        command = shlex.quote(launcher)
        log(f"The directory {os.path.dirname(launcher)} is not on PATH. Add it to run cinder by name in a terminal.")
    # Scan now, so the first start is instant.
    rc = subprocess.call([python, conf["cli"], "--scan-only"], env=dict(os.environ, CINDER_DATA_DIR=root))
    if rc == 0:
        log(f"Cinder is ready. Run `{command}` or use the Discord menu entry if enabled. `{command} --doctor` checks optional tools.")
    return rc


def proc_exes():
    """The programs that run now, by path. One that was deleted since (an old build after an update) counts too."""
    exes = set()
    for pid in filter(str.isdigit, os.listdir("/proc") if os.path.isdir("/proc") else ()):
        with contextlib.suppress(OSError):
            exes.add(os.readlink(f"/proc/{pid}/exe").removesuffix(" (deleted)"))
    return exes


def discord_running(phoenix):
    """The Phoenix of this install that runs now (linux_official.running: maybe another build than `phoenix`), or None."""
    return linux_official.running(phoenix, proc_exes())


def has_terminal():
    """Whether somebody can be asked, as install.sh finds out."""
    try:
        os.close(os.open("/dev/tty", os.O_RDWR | os.O_CLOEXEC))
    except OSError:
        return False
    return True


def say_without_cinder(root):
    """--handed-over, run by the shell launcher when Discord ended at once: a second one only hands over to the one that is
    open. Without Cinder in that one nothing else says why Cinder is missing. Once for each such Discord."""
    phoenix, told = load_conf(root).get("phoenix"), os.path.join(root, "runtime", "open-without")
    which = linux_start.open_without_cinder(phoenix, os.getppid()) if phoenix else ""
    if which and content(told) != which:
        with contextlib.suppress(OSError):
            put_file(told, which)
        log("Discord was open already, without Cinder")
        notify("Discord was open already, without Cinder", "Quit Discord completely, also in the tray, then open it again.")
    return 0


def undo_installer_extras(root):
    """Works through <root>/installer-undo (written by install/install.sh), last line first:
      remove<TAB>path<TAB>marker     delete path if it is still ours: a file that contains marker (a link is
                                     not the installer's, which writes files: it stays, and so does one
                                     that starts a Cinder in another folder)
      restore<TAB>backup<TAB>path    move the saved original back. Something else there now (a link
                                     counts, dangling or not), also another Cinder's, or no backup any
                                     more: that fails
    install.sh undo_extras follows the same rules when it uninstalls.
    A remove that fails fails the restores of its path too (linux_mode writes the restore of the
    user's own file before the remove of Cinder's): Cinder's file is still there, and the user's
    would otherwise only be left in backup/ with no line pointing at it.
    A line that fails stays in the file (the rest go), so its backup is not lost with the list;
    returns those lines.
    The list can be missing or cut off: what the installer writes is looked for itself too."""
    path = os.path.join(root, "installer-undo")
    lines = undo_lines(root, path)
    if not lines:
        return remove_undo_list(path)
    failed, not_removed = [], set()
    for line in reversed(lines):
        parts = line.split("\t")
        try:
            if not undo_line_ok(root, parts):
                raise OSError("not a line the installer writes: look at it yourself, then delete it")
            if parts[0] == "remove" and len(parts) == 3:
                target, marker = parts[1], parts[2]
                if not os.path.islink(target) and os.path.isfile(target) and marker in open(target, errors="replace").read() \
                        and not installers_for_another(target, root):
                    os.remove(target)
                    log(f"removed {target}")
            elif parts[0] == "restore" and len(parts) == 3:
                backup, target = parts[1], parts[2]
                if parts[2] in not_removed:
                    raise OSError(f"{target} could not be removed, so {backup} cannot go back there")
                if not os.path.lexists(backup) and not os.path.lexists(target):
                    raise OSError(f"the backup of {target} is gone ({backup}): put it back yourself")
                if os.path.lexists(backup):
                    own_backup(root, "bin")
                    if not os.path.islink(target) and installers_for_another(target, root):
                        raise OSError(f"another Cinder uses {target} now, so that stays, and your own is kept as {backup}. "
                                      "Uninstall that Cinder first, or move yours back later yourself")
                    give_back(backup, target, f"at {target}")
        except OSError as e:
            log(f"could not undo {line!r}: {e}")
            failed.insert(0, line)
            if parts[0] == "remove" and len(parts) == 3:
                not_removed.add(parts[1])
    if failed:
        put_file(path, "".join(line + "\n" for line in failed))
    else:
        failed = remove_undo_list(path)
    return failed


def remove_undo_list(path):
    """[] when it is gone, else what is left to do."""
    try:
        if os.path.lexists(path):
            os.remove(path)
    except OSError as e:
        log(f"everything in {path} is undone, but the list could not be removed: {e}")
        return [path]
    return []


def installers_for_another(path, root):
    """Does this `discord` or menu entry of install.sh start another Cinder that is still there? (install.sh for_another)"""
    line = re.search(r"(?m)^exec ('.*') \"\$@\"$", content(path))
    with contextlib.suppress(ValueError):
        if line and is_anothers(next(iter(shlex.split(line[1])), ""), root):
            return True
    return starts_another(path, root)


def undo_line_ok(root, parts):
    """The installer writes only these: remove of its `discord` or its menu entry, each with its mark, and restore of
    the user's own `discord`. A damaged or foreign line must not delete or move anything else."""
    if len(parts) != 3 or not all(os.path.isabs(p) for p in parts[1:2] + (parts[2:] if parts[0] == "restore" else [])):
        return False
    if parts[0] == "remove":
        return (os.path.basename(parts[1]), parts[2]) in (("discord", "cinder-install"), ("dev.inimi.Cinder.desktop", "X-Cinder=true"))
    return parts[0] == "restore" and os.path.basename(parts[2]) == "discord" and \
        os.path.abspath(parts[1]) == os.path.join(os.path.abspath(root), "backup", "bin", "discord")


def undo_lines(root, path):
    """installer-undo's whole lines (a last one without its line end was cut off), and those that belong
    there by what linux_mode of install.sh makes: its `discord` command, the user's own in backup/ (which
    goes back after Cinder's is removed: first in the list) and the "Cinder" menu entry."""
    try:
        with open(path, errors="replace") as f:
            text = f.read()
    except OSError:
        text = ""
    lines = [line for line in text[:text.rfind("\n") + 1].splitlines() if line.strip()]
    cmd = os.path.expanduser("~/.local/bin/discord")
    saved = os.path.join(root, "backup", "bin", "discord")
    if os.path.lexists(saved) and not any(line.startswith(f"restore\t{saved}\t") for line in lines):
        lines.insert(0, f"restore\t{saved}\t{cmd}")
    entries = [os.path.join(d, "dev.inimi.Cinder.desktop") for d in apps_dirs(root, load_conf(root))]
    for target, marker in ((cmd, "cinder-install"), *((e, "X-Cinder=true") for e in entries)):
        try:
            with open(target, errors="replace") as f:
                ours = not os.path.islink(target) and marker in f.read()
        except OSError:
            continue
        if ours and not any(line.startswith(f"remove\t{target}\t") for line in lines):
            lines.append(f"remove\t{target}\t{marker}")
    return lines


# What Cinder itself makes in its data folder. Nothing else is ever deleted there, also not with --purge:
# the folder can be shared (CINDER_DATA_DIR), and what Cinder does not know is somebody's.
# The parts of a name that change, exactly as Cinder writes them, so that no name somebody gave a file matches:
SIX = "[0-9A-Za-z]" * 6      # mktemp, in install.sh
EIGHT = "[0-9a-z_]" * 8      # tempfile.mkstemp, in updater.py write_json
SECONDS = "[0-9]" * 10       # a unix time
CUT_SHORT = f"linux.json.{EIGHT}.tmp"   # save_conf: the name tempfile makes, and no other
MILLIS = "[0-9]" * 13        # one in milliseconds
OURS_FILES = {"symbols-cache.json", HASH_CACHE, "linux.json", "linux.json.new", "launcher.log", "install.sh", "install.conf",
              "paused", "launcher.json", STATE, *SELF_UPDATE_FILES, *DISCORD_FILES, f"discord.json.{EIGHT}.tmp", "paused.new",
              # beside a file and renamed over it, or taken by a round of the update: left when that was cut short
              "installer-undo.new", f".installer-undo.{EIGHT}.cinder-new",   # (install.sh undo_extras; put_file)
              "install.sh.new", "install.sh.tmp", "install.conf.new", "install.conf.tmp", "symbols-cache.json.new", HASH_CACHE + ".new",
              STATE + ".new", "launcher.json.tmp", "update-request.json.tmp", f"launcher.json.tmp.{SIX}", f"update-request.json.tmp.{SIX}",
              CUT_SHORT, f"launcher.json.{EIGHT}.tmp", f"update.json.{EIGHT}.tmp",
              f"update-request.json.{EIGHT}.tmp", f"update-request.json.{SECONDS}." + "[0-9a-f]" * 32 + ".taking",
              f".log.{SIX}", f".update-request.json.{SIX}",
              *(f".{n}.{EIGHT}{keep.NEW}" for n in ("symbols-cache.json", HASH_CACHE, STATE, "install.conf", "install.sh", "linux.json.prev")),   # (keep.whole)
              f".install.conf.{SIX}", f".install.sh.{SIX}"}   # (install.sh put_whole)
REMOVING = ".cinder-removing"   # remove_folder, for a venv; install.sh linux_uninstall knows it too
SECOND_TRY = {"linux.json", "install.sh", "install.conf"}   # these go last, once nothing else is in the way
DATA_NAMES = ("settings.json", "settings.json.tmp", f"settings.json.damaged-{MILLIS}-[0-9]", f"settings.json.damaged-{MILLIS}-[1-9][0-9]",
              "settings.json.last-good.json", "settings.json.last-good.json.tmp", "datastore.json", "datastore.json.tmp", f"datastore.json.bad-{SECONDS}",
              "msglog.jsonl", "msglog.jsonl.old", "notification-log.json", "notification-log.json.tmp", "health.json", "health.json.tmp",
              "login-picture.bin", "login-picture.bin.tmp", "errors.json", "user-plugins.json", "user-plugins.json.tmp", "user-plugins-running.json", "import-vencord.json", "import-vencord.imported.json",
              "import-vencord.read.json", *(f"cinder-settings-before-import-{SECONDS}{n}.json{tmp}" for n in ("", "-[1-9]", "-[1-9][0-9]") for tmp in ("", ".tmp", f".tmp.{SIX}")),
              "cindercore.log", "cindercore.log.1", "vpcore.log", "vpcore.log.1", "launcher.log.1",
              "install.log", "install.log.1",
              *(f"{n}.tmp.{SIX}" for n in ("settings.json", "datastore.json", "notification-log.json", "health.json", "user-plugins.json", "login-picture.bin")),
              "core.lock", "cinder.lock", "vp-symbols.json", "dev-page", "progress-detail.txt")
DATA_FOLDERS = ("userplugins", "themes", "plugin-types", "plugin-builds", "plugin-data", "userplugins-removed")


def is_menu_entry(path):
    """What write_desktop saves: a menu entry, or a link (the user's own could be one, also to nothing)."""
    if os.path.islink(path):
        return True
    if not os.path.isfile(path):
        return False
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return any(line.strip() == "[Desktop Entry]" for line in f)
    except OSError:
        return False


def saved_entries(root):
    """The user's menu entries kept in backup/, whatever linux.json says: after a change of the desktop id
    one of an older id can still be there. Nothing else in there is Cinder's to move. (Those added beside a first
    one stay there.)"""
    try:
        folder = own_backup(root, "applications")
        return sorted(n for n in os.listdir(folder)
                      if n.endswith(".desktop") and keep.is_original(n) and is_menu_entry(os.path.join(folder, n)))
    except OSError:
        return []


def still_in_backup(root):
    """The files and links left in backup/: Cinder moved and deleted none of them."""
    top = os.path.join(root, "backup")
    if os.path.islink(top):
        return ["backup"]
    return sorted(os.path.relpath(os.path.join(d, n), root) for d, dirs, files in os.walk(top)
                  for n in files + [x for x in dirs if os.path.islink(os.path.join(d, x))])


def discord_places(root):
    """The real folders of the Discord apps that are written down in root: the downloaded one and the one Cinder starts."""
    conf, installer = load_conf(root), install_conf(root)
    found = set()
    for path in (installer.get("phoenix_owned"), installer.get("phoenix"), conf.get("phoenix")):
        if isinstance(path, str) and os.path.isabs(path) and "\0" not in path and os.path.lexists(path):
            found.add(phoenix_root(path) or os.path.realpath(path))
    return found


def marked_discords(path):
    """The real folders in path, or path itself, with the installer's marker of a downloaded Discord, or of what was
    left of one (.cinder-keep). One that an earlier uninstall kept is written down nowhere else: its records went. OSError when not all of path can be read."""
    def fail(e):
        raise e
    found = set()
    for folder, below, files in os.walk(path, onerror=fail):
        if {".cinder-phoenix", ".cinder-keep"} & set(files):
            found.add(os.path.realpath(folder))
            below.clear()
    return found


def discords_in(path, root):
    """The real folders of the Discord apps in path, or path itself: written down in root, or marked by the installer."""
    real = os.path.realpath(path)
    return {p for p in discord_places(root) | marked_discords(path) if p == real or p.startswith(real + os.sep)}


def delete_tree(path, root=None):
    """A folder of Cinder's with everything in it, but never another disk's files. With root, a Discord app (discords_in)
    that is in there stays, with the whole file or folder in path that holds it. Returns what stayed."""
    if mounted_in(path):
        raise OSError(errno.EBUSY, "another disk or folder is mounted in it, or that cannot be found out", path)
    real = os.path.realpath(path)
    apps = {os.path.relpath(p, real).split(os.sep)[0] for p in (discords_in(path, root) if root else ())}
    if not apps:
        shutil.rmtree(path)
        return []
    stay = [path] if os.curdir in apps else [os.path.join(path, n) for n in sorted(apps)]
    log(f"left {', '.join(stay)}: Discord's app is in there")
    for name in sorted(os.listdir(path)) if os.curdir not in apps else ():
        entry = os.path.join(path, name)
        if name not in apps:
            shutil.rmtree(entry) if is_folder(entry) else os.remove(entry)
    return stay


def remove_ours(root, names, left, folders=False):
    """Deletes these files of root, or with folders these folders. What is the other kind is not Cinder's and stays.
    A link goes itself, never what it points at. left gets what stayed of Cinder's."""
    for name in sorted(names):
        path = os.path.join(root, name)
        try:
            if os.path.islink(path) or (not folders and os.path.isfile(path)):
                os.remove(path)
            elif folders and os.path.isdir(path):
                delete_tree(path, root)
        except OSError as e:
            log(f"could not remove {path}: {e}")
            left.append(name)


# What Cinder itself makes in app (copy_app) and runtime (prepare, write_stock, the launcher). In the order an
# uninstall deletes them: the ones a folder is known by last, so what is left after a failure is still known.
MODULE_LIST = "cinder-modules.txt"   # <app>: the modules copy_app put into patcher/
APP_LAST = ("patcher/linux.py", "patcher/keep.py", "patcher/buildinfo.py", "patcher/linux_crash.py", "patcher/linux_desktop.py",
            "patcher/linux_official.py", "patcher/linux_start.py", "libcinder.so", MODULE_LIST)   # (what linux.py starts with; the list last: a second try needs it)
# For an app without that list: every module a release had until then (test_linux_steps.py compares it).
MODULES = frozenset("""anchor_rules buildinfo check cinder_symbols ed25519 elf_arm64 fields gen_native_patterns keep linux
    linux_access linux_crash linux_desktop linux_discord linux_features linux_maps linux_needs linux_official linux_report linux_start linux_update look_elements mac_symbols mac_ui_symbols macho map_notes map_pubkey mapapply native_anchors native_fields native_patterns
    net pe_arm64 phxpatch port_symbols progress_text support_report update updater winarm64_patch winarm64_symbols""".split())
RUNTIME_FILES = ("libcinder.so.new", "vp-symbols.json.new", "preload", "preload.new", "map-refresh", "map-refused", "stamp", "stamp.retry",
                 "stock", "stock.new", "told", "open-without", "start.lock", "start.stock", "start.ready", "check-failed", "discord-end", "discord-end.new", "patch-source.txt", "vp-symbols.json", "libcinder.so")
START_MARKS = ("start.lock", "start.stock", "start.ready")   # all there is in runtime when the first start of all failed
# What a helper of the launcher said (mktemp), when it was killed before it was logged, and what keep.whole left when it was cut short
RUNTIME_SAID = re.compile(r"say\.[0-9A-Za-z]{6}|\.(?:libcinder\.so|vp-symbols\.json|preload|stock)\.[0-9a-z_]{8}\.cinder-new", re.A)


APP_FOLDERS = ("app", "app.new", "app.old", "app.prev", "app.failed")   # copy_app; the update keeps the old one as app.prev
STAGE = re.compile(r"(?:\.(?:new|old)-)?\d+\.\d+\.\d+(?:[+-][0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\.(?:new|old))?", re.A)   # updates/<version> (install.sh's is_stage)


def stages(root):
    """The downloaded releases in updates (linux_update.py): folders called like a version."""
    d = os.path.join(root, "updates")
    if os.path.islink(d) or not os.path.isdir(d):
        return []
    return [p for p in (os.path.join(d, n) for n in sorted(os.listdir(d)) if STAGE.fullmatch(n))
            if os.path.isdir(p) and not os.path.islink(p)]


def is_folder(path):
    return os.path.isdir(path) and not os.path.islink(path)


def our_folders(root):
    """app (and the update's copies of it), updates, runtime and venv, each only when it holds what Cinder puts
    there, and what is left of a venv that an earlier uninstall could not delete completely."""
    def has(d, *names):
        return any(os.path.isfile(os.path.join(root, d, *n.split("/"))) for n in names)
    try:
        updates = bool(stages(root))
    except OSError:
        updates = True   # (it cannot be read: remove_folder says so)
    # (names anybody could give a file: they only count beside an install)
    installed = has(".", "linux.json") or has("app", *APP_LAST)
    return {d for d in APP_FOLDERS if has(d, *APP_LAST)} | \
        ({"updates"} if updates else set()) | \
        ({"runtime"} if has("runtime", *RUNTIME_FILES[-4:]) or (has("runtime", *START_MARKS) and installed) else set()) | \
        ({"venv"} if is_old_scanner_venv(os.path.join(root, "venv")) else set()) | \
        ({"venv" + REMOVING} if is_folder(os.path.join(root, "venv" + REMOVING)) else set())


def our_modules(app):
    """The names (without .py) of the modules Cinder put into <app>/patcher: by its list, else those it ever had."""
    try:
        with open(os.path.join(app, MODULE_LIST), encoding="ascii") as f:
            listed = {line[:-3] for line in f.read().splitlines() if re.fullmatch(r"\w+\.py", line, re.A)}
    except (OSError, ValueError):
        listed = set()
    return listed or MODULES


def our_files(folder):
    """What Cinder put into its app (or a copy of it) or runtime folder. Whatever else is in there is somebody's."""
    if os.path.basename(folder) == "runtime":
        names = list(RUNTIME_FILES)
        if os.path.isdir(folder) and not os.path.islink(folder):
            names = [n for n in sorted(os.listdir(folder)) if RUNTIME_SAID.fullmatch(n)] + names
    else:
        names = [SCANNER, "VERSION"]
        modules, cache = our_modules(folder), os.path.join(folder, "patcher", "__pycache__")
        names += [f"patcher/{m}.py" for m in sorted(modules)]
        if os.path.isdir(cache) and not os.path.islink(cache):
            names += [f"patcher/__pycache__/{n}" for n in sorted(os.listdir(cache))
                      if re.fullmatch(r"(\w+)\.cpython-3\d{1,2}t?(\.opt-[12])?\.pyc", n, re.A) and n.split(".")[0] in modules]
        if os.path.islink(os.path.join(folder, "patcher")):
            names = [n for n in names if "/" not in n]
        names = [n for n in names if n not in APP_LAST] + \
            [n for n in APP_LAST if "/" not in n or not os.path.islink(os.path.join(folder, "patcher"))]
    return [p for p in (os.path.join(folder, *n.split("/")) for n in names) if os.path.isfile(p) or os.path.islink(p)]


MAP_NAME = re.compile(r"(?:[a-z0-9][a-z0-9._]{0,63}-){3}[a-z0-9][a-z0-9._]{0,63}\.json", re.A)   # mapapply.map_name
MAP_CUT_SHORT = re.compile(r"tmp[a-z0-9_]{8}", re.A)   # mapapply._write_atomic: the name tempfile makes


def remove_maps(root, left):
    """The maps Cinder downloaded (signed_map), by the names only it gives them. The folder goes when it is empty then."""
    folder = os.path.join(root, "maps")
    if not is_folder(folder):
        return
    try:
        for n in sorted(os.listdir(folder)):
            path = os.path.join(folder, n)
            if (MAP_NAME.fullmatch(n) or MAP_CUT_SHORT.fullmatch(n)) and os.path.isfile(path) and not os.path.islink(path):
                os.remove(path)
    except OSError as e:
        log(f"could not remove the maps in {folder}: {e}")
        left.append("maps")
        return
    remove_empty(root, "maps")


def drop_cut_short(root):
    """What was written beside a file and never got its name, because the run was killed or the power went: each time under
    another name, so nothing else would ever delete it. Only by the names Cinder gives, and only a day later (keep.LEFT):
    until then somebody can still be writing it."""
    ends, runtime = (".new", ".tmp", ".taking", keep.NEW, SIX), os.path.join(root, "runtime")
    names = [p for p in OURS_FILES if p.endswith(ends)]
    for folder, ours in ((root, lambda n: any(fnmatch.fnmatchcase(n, p) for p in names)),
                         (runtime, lambda n: RUNTIME_SAID.fullmatch(n) or n in RUNTIME_FILES and n.endswith(".new")),
                         (os.path.join(root, "maps"), MAP_CUT_SHORT.fullmatch)):
        if folder != root and not is_folder(folder):
            continue
        with contextlib.suppress(OSError):
            for n in os.listdir(folder):
                path = os.path.join(folder, n)
                with contextlib.suppress(OSError):
                    if ours(n) and os.path.isfile(path) and not os.path.islink(path) and time.time() - os.stat(path).st_ctime > keep.LEFT:
                        os.remove(path)


def not_ours(root):
    """What is left in Cinder's folders (files, links, empty folders), which Cinder did not put there. Only a
    report: a folder that cannot be read is named as such, one that is gone by now is not."""
    found = []

    def unreadable(e):
        if not isinstance(e, (FileNotFoundError, NotADirectoryError)):
            found.append(f"{os.path.relpath(e.filename, root)} (could not look into it)")
    kept = [os.path.basename(p) for p in sorted(glob.glob(os.path.join(glob.escape(root), KEPT + "*")))]
    for f in (*APP_FOLDERS, "runtime", "updates", "maps", *kept):
        top = os.path.join(root, f)
        if os.path.islink(top):
            continue
        for d, dirs, files in os.walk(top, onerror=unreadable):
            here = files + [x for x in dirs if os.path.islink(os.path.join(d, x))]
            found += [os.path.relpath(os.path.join(d, n), root) for n in sorted(here)]
            if not files and not dirs and d != top:
                found.append(os.path.relpath(d, root))
    return found


def remove_folder(root, name, left):
    """One of our_folders. From app (its copies too) and runtime only Cinder's own files go, from updates only the
    releases, and the folders when they are empty then: a file of the user's stays where it is. A venv is not Cinder's file by file: it gets a name only
    Cinder uses before it is deleted, so the next try knows what is left of it. left gets what stayed of Cinder's."""
    path = os.path.join(root, name)
    if name == "updates" and os.path.islink(path):   # (the user's: Cinder makes a folder, see stages)
        return
    if name in (*APP_FOLDERS, "runtime", "updates") and not os.path.islink(path):
        f = path
        try:
            for f in stages(root) if name == "updates" else our_files(path):
                delete_tree(f, root) if name == "updates" else os.remove(f)
        except OSError as e:
            log(f"could not remove {f}: {e}")
            left.append(os.path.relpath(f, root))
            return
        remove_empty(root, name)
        return
    if name == "venv" and not os.path.islink(path):
        try:
            if os.path.lexists(path + REMOVING) and delete_tree(path + REMOVING, root) or discords_in(path, root):
                delete_tree(path, root)   # (Discord's app is in one of them, and keeps its path)
                return
            os.rename(path, path + REMOVING)
        except OSError as e:
            log(f"could not remove {path}: {e}")
            left.append(name)
            return
        name += REMOVING
    remove_ours(root, {name}, left, folders=True)


KEPT = "app.kept"   # take_apart: a user's files from a replaced app. Nothing of Cinder's ever deletes it.


def app_is_ours(root, name):
    """Is this copy of app (one of APP_FOLDERS) Cinder's, by what is in it, or not there at all?"""
    return name in our_folders(root) or not os.path.lexists(os.path.join(root, name))


def not_cinders(root, name):
    path = os.path.join(root, name)
    return FileExistsError(errno.EEXIST, "Cinder needs this name, but what is in there isn't Cinder's, so it was left alone. "
                           f"To keep it and go on, move it with this command, then try again:\n"
                           f"mv -- {shlex.quote(path)} {shlex.quote(free_kept(root))}", path)


def free_kept(root):
    n, kept = 1, os.path.join(root, KEPT)
    while os.path.lexists(kept):
        n += 1
        kept = os.path.join(root, f"{KEPT}-{n}")
    return kept


def take_apart(root, name):
    """Makes the name free that a copy of app (one of APP_FOLDERS) has: Cinder's files in it are deleted, and
    when something else is in there, that is kept in a folder called app.kept. A folder that isn't Cinder's is
    neither changed nor moved. Raises OSError when the name is not free afterwards."""
    path, left = os.path.join(root, name), []
    remove_empty(root, name)
    if not app_is_ours(root, name):
        raise not_cinders(root, name)
    if os.path.isdir(path) and not os.path.islink(path):   # (a link is set aside as it is, never followed)
        remove_folder(root, name, left)
    if left:   # (what a folder is known by goes last, so the next try still knows it)
        raise OSError(errno.EBUSY, f"could not delete {', '.join(left)} (see why above, then try again)", path)
    if not os.path.lexists(path):
        return
    kept = free_kept(root)
    os.rename(path, kept)
    log(f"kept what was in {os.path.join(root, 'app')} and isn't Cinder's: it is in {kept} now")


def tidy_up(root, name):
    """take_apart where the work is done already: what cannot go is only named."""
    try:
        take_apart(root, name)
    except OSError as e:
        log(f"left {e.filename}: {e.strerror}")


# The folders Cinder itself makes in its data folder, inner ones first. Only these are ever removed for being empty.
FOLDERS = ("backup/applications", "backup/bin", "backup", "runtime", "updates", "maps",
           *(d + sub for d in APP_FOLDERS for sub in ("/patcher/__pycache__", "/patcher", "")))


def remove_empty(root, name=""):
    """Those of FOLDERS that are empty, with name only that one and those in it. Never through a link."""
    for folder in FOLDERS:
        path = os.path.join(root, *folder.split("/"))
        top = os.path.join(root, folder.split("/")[0])
        if (not name or folder.split("/")[0] == name) and not os.path.islink(top) and not os.path.islink(os.path.dirname(path)):
            with contextlib.suppress(OSError):   # something is in it, or it isn't there
                os.rmdir(path)


def remove_parts(root, entries):
    """Copies that keep.py or install.sh's keep_once began and never finished: only under the names those two
    use, for these menu entries and the two commands. Never through a link."""
    for folder, names in ("applications", [n for n in entries if n.endswith(".desktop")]), ("bin", ["cinder", "discord"]):
        for n in names:
            with contextlib.suppress(OSError):   # (behind a link)
                keep.drop_parts(own_backup(root, folder), n)


def keep_discord_record(root, owned):
    """install.conf goes on saying which Discord Cinder downloaded, as long as that is there: install.sh asks about it then, and
    deletes only what it put there. Nothing else of an install stays in it."""
    try:
        keep.put(os.path.join(root, "install.conf"), f"phoenix_owned={owned}\n")
        return True
    except OSError as e:
        log(f"could not note in {root} which Discord Cinder downloaded: {e}")
        return False


def installer_uninstall(root):
    """The command that takes away what this program leaves to install.sh."""
    get, shell = INSTALL_COMMAND.rsplit("| ", 1)
    where = "" if root == default_data_dir() else f"CINDER_DATA_DIR={shlex.quote(root)} "
    return f"{get}| {where}{shell} -s -- --uninstall"


def close_discords_windows():
    """What an open window says about a new Discord can be over after an install or an uninstall."""
    with contextlib.suppress(Exception):   # (a damaged Cinder is uninstalled all the same)
        import linux_discord
        linux_discord.close_windows(linux_discord.READY_TITLE, linux_discord.ENDED_TITLE)


def uninstall(root, purge, force):
    problem = unsafe_base(root)
    if problem:
        sys.exit(f"cinder: nothing was deleted. {problem}")
    if purge and os.path.islink(root):
        sys.exit(f"cinder: {root} is a link to {os.path.realpath(root)}, and --purge does not delete through a link. "
                 "Nothing was removed. Run cinder --uninstall (it keeps settings, themes, user plugins and logs), then "
                 "look into that folder: it can hold other files too. Remove only what you know is Cinder's, and the link.")
    if not is_cinders(root):   # (before anything changes: also what backup/ holds is somebody else's then)
        log(f"nothing in {root} shows that it is Cinder's, so nothing in it was deleted, and nothing else was changed. {mark_advice(root)}")
        return 1
    conf, proven = load_conf(root), os.path.isdir(root) and proof(root)   # (not proven: nothing is in it)
    other = other_install(root, conf)
    if other:
        sys.exit(f"cinder: {other}")
    one_line = os.path.join(root, "install.sh")
    hand_over = proven and not conf.get("source") and os.path.isfile(one_line) and not os.environ.get("CINDER_INSTALLER")
    # (in a terminal install.sh asks whether to close it)
    if not force and not (hand_over and has_terminal()) and conf.get("phoenix") and discord_running(conf["phoenix"]):
        sys.exit("cinder: Discord is open. Quit it completely, also in the tray, then run this again. (--force removes Cinder anyway.)")
    # Installed by the one-line installer: its --uninstall does it all, also the Phoenix it downloaded
    # (install.conf, the only record of that, would go below with nothing left to find it by).
    # CINDER_INSTALLER: install.sh runs this itself, so its call does the work here.
    if hand_over:
        with usual_sigpipe():
            os.execvpe("sh", ["sh", one_line, "--uninstall"] + (["--purge"] if purge else []),
                       dict(os.environ, CINDER_INSTALLER="1", CINDER_DATA_DIR=root))
    close_discords_windows()
    by_installer = bool(os.environ.get("CINDER_INSTALLER"))
    owned = owned_phoenix(root)
    # What could not be undone keeps its line in installer-undo and its backup (the user's own
    # files the installer moved aside), and the script that can try again, also with --purge.
    keep = {"installer-undo", "backup", "install.sh", "install.conf"} if undo_installer_extras(root) else set()
    if keep:
        log(f"could not put back everything the installer changed: see {os.path.join(root, 'installer-undo')} "
            f"(the originals are in {os.path.join(root, 'backup')})")
    names = list(dict.fromkeys([*desktop_files(conf), *late_handler(root, conf), *saved_entries(root)]))
    if remove_desktop(root, names, conf_lost=not conf, uninstalling=True):   # only this program can: it stays
        sys.exit("cinder: not uninstalled yet: a menu entry of Discord's could not be put back (above). "
                 "Then uninstall again. Settings, backups and Cinder itself were not deleted.")
    others = (DEFAULT_DESKTOP_ID, *(p for _, p in linux_official.CHANNELS))
    give_links_back(conf, list(dict.fromkeys([*names, *(f"{n}.url-handler.desktop" for n in others), linux_desktop.HANDLER])))
    left = []
    try:
        linux_desktop.remove_icon(conf)
    except OSError as e:
        log(f"could not remove Cinder's icon: {e}")
        left.append(linux_desktop.icon_path())
    here = set(os.listdir(root)) if os.path.isdir(root) else set()
    mine, ours = here, our_folders(root)
    if proven:
        mark(root)   # before the other proofs go: a later --purge, or a second try, needs one
    for name in sorted(ours - {"app"}):
        remove_folder(root, name, left)
    remove_maps(root, left)
    remove_ours(root, {n for n in mine if any(fnmatch.fnmatchcase(n, p) for p in OURS_FILES)} - keep - SECOND_TRY, left)
    if purge:
        remove_ours(root, {n for n in mine if any(fnmatch.fnmatchcase(n, p) for p in DATA_NAMES)} - keep, left)
        remove_ours(root, set(DATA_FOLDERS), left, folders=True)
    if not left and "app" in ours:
        remove_folder(root, "app", left)
    # (without this program in app the `cinder` command cannot try again: then the rest goes too, and it says what stayed)
    if left and not ("app" in ours and not os.path.lexists(os.path.join(root, "app", "patcher", "linux.py"))):
        log(f"not completely uninstalled: {', '.join(left)} in {root} could not be removed. Look at why, then uninstall again.")
        return 1
    # Last what a second try starts from. The installer's own files are the installer's to remove, after its last step.
    launcher = launcher_path(conf) if conf else lost_launcher(root)
    own = os.path.join(root, "backup", "bin", "cinder")   # (write_launcher)
    others = False
    try:
        if is_launcher_of(launcher, root, recorded=bool(conf)):
            os.remove(launcher)
            drop_left(launcher, None)
            log(f"removed {launcher}")
        elif is_our_launcher(launcher):
            others = True
            log(f"left where it is: {launcher} starts the Cinder in {launcher_folder(launcher) or 'another folder'}")
        if os.path.lexists(own):
            own_backup(root, "bin")
            give_back(own, launcher, f"at {launcher}")
    except OSError as e:
        log(f"could not remove {launcher} or put your own back there: {e}")
        left.append(launcher)
    linux_start.drop_preload_links(os.path.join(root, "runtime"))
    if not others:   # (else Discord opens at login with that other Cinder)
        restore_autostart(launcher, {p for p in autostart_entries() if starts_another(p, root)})   # (after the launcher: a Discord that still runs, with --force, points the entry at it as long as it is there)
    if proven:
        mark(root)   # (linux.json goes now, and the first try to write it can have failed)
    recorded = bool(owned) and not by_installer and (bool(keep) or keep_discord_record(root, owned))
    remove_ours(root, (SECOND_TRY & mine) - keep - ({"install.sh", "install.conf"} if by_installer else {"install.conf"} if recorded else set()), left)
    remove_parts(root, names)
    remove_empty(root)   # what is still in them is the user's
    # The proof goes last, and only when no file is left. With one of the user's still there, a second uninstall or a new
    # install would otherwise take the folder for another program's.
    if not left and only_folders(root, MARKER):
        remove_ours(root, {MARKER}, left)
    # (also a folder with the name of one of Cinder's files: it isn't one)
    theirs = not_ours(root) + sorted(n for n in here if os.path.isdir(os.path.join(root, n)) and
                                     any(fnmatch.fnmatchcase(n, p) for p in (*OURS_FILES, *DATA_NAMES))) if not left else []
    if theirs:
        log(f"left where they are, as they are not Cinder's (in {root}): {', '.join(theirs[:10])}"
            + (f" and {len(theirs) - 10} more" if len(theirs) > 10 else ""))
    kept = still_in_backup(root)
    if kept:
        log(f"still in {root}, as they are yours: {', '.join(kept[:10])}" + (f" and {len(kept) - 10} more" if len(kept) > 10 else ""))
    if left:
        log(f"Cinder is uninstalled, but this could not be removed or put back (in {root}): {', '.join(left)}. "
            "Do that yourself.")
        return 1
    if not purge:
        log(f"kept your settings, themes and user plugins in {root} (--purge removes them)")
    else:
        try:
            os.rmdir(root)
        except OSError:
            pass
        try:
            rest = sorted(os.listdir(root))
        except OSError:   # gone, as it should be
            rest = []
        log(f"removed Cinder's files in {root} (settings, themes, user plugins, logs)"
            + (f"; left there, not Cinder's or still needed: {', '.join(rest)}" if rest else ""))
    log("uninstalled; Discord itself was never modified" if not keep else
        "Cinder is removed, but not everything it changed was put back (above); Discord itself was never modified")
    if owned:
        log(f"the copy of Discord's app that Cinder downloaded stays in {owned}. "
            + ("To remove that too: " + installer_uninstall(root) if recorded else "Delete that folder to remove it."))
    return 1 if keep and not by_installer else 0   # (install.sh says itself what its list still holds)


def install_conf(root, *, bounded=False):
    """install.sh's install.conf (key=value lines; the last of a key counts, as its conf_get reads it)."""
    conf = {}
    try:
        path = os.path.join(root, "install.conf")
        if bounded:
            import stat
            info = os.lstat(path)
            if not stat.S_ISREG(info.st_mode) or info.st_size > 65536:
                return {}
        with open(path, errors="replace") as f:
            for line in f:
                k, sep, v = line.rstrip("\n").partition("=")
                if sep:
                    conf[k] = v
    except OSError:
        pass
    return conf


def owned_phoenix(root):
    """The Phoenix folder install.sh downloaded (install.conf phoenix_owned, with its marker), or None."""
    d = install_conf(root).get("phoenix_owned")
    return d if d and os.path.isfile(os.path.join(d, ".cinder-phoenix")) else None


def discord_version(ph, recorded=""):
    """Discord's version ("2.0.102204"), from the folder of this Phoenix: one of Discord's own, or one that Cinder downloaded.
    recorded for another: only the program tells what that is (phoenix_release). "" for one that somebody put into the folder
    of Cinder's download. The line in User Settings goes by the same (runtime/platform/linux/phoenix_folder.h)."""
    import linux_discord
    if not isinstance(ph, str) or not ph:
        return recorded
    own = linux_discord.downloaded(ph)
    return linux_official.version(ph) or recorded if own is None else own


RELEASES = "https://cinder.inimi.dev/dl/linux"      # as install.sh has it. (/dl is for Windows and macOS)
INSTALL_COMMAND = f"curl -fsSL {RELEASES}/install.sh | sh"


def how_to_install():
    """For a missing install: this script may come from a checkout, or from a release, which has no install-linux.sh."""
    script = os.path.join(REPO, "install-linux.sh")
    return f"To install Cinder: {shlex.quote(script)}" if os.path.isfile(script) else f"To install Cinder: {INSTALL_COMMAND}"


def update(root):
    src = load_conf(root).get("source")
    script = os.path.join(src or "", "install-linux.sh")
    one_line = os.path.join(root, "install.sh")   # saved by install/install.sh (release installs)
    if not src and os.path.isfile(one_line):
        if not is_cinders(root):   # (it could be another program's install.sh)
            sys.exit(f"cinder: nothing in {root} shows that it is Cinder's, so its install.sh was not started. {mark_advice(root)}")
        with usual_sigpipe():
            os.execvp("sh", ["sh", one_line, "--update"])
    if not src or not os.path.isfile(script):
        sys.exit(f"cinder: the checkout Cinder was installed from is gone. {how_to_install()}")
    if subprocess.call(["git", "-C", src, "pull", "--ff-only"]) != 0:
        log("git pull failed; installing the checkout as it is")
    with usual_sigpipe():
        os.execvp("sh", ["sh", script] + (["--dev"] if load_conf(root).get("dev") else []))


# ------------------------------------------------------------------ status and doctor

def share_hint(conf):
    return f"Run {cinder_command(conf)} --doctor --share to preview a report without paths or plugin names. Nothing is sent."


def last_source(root):
    """Where the last start's symbols came from, and why (prepare), or ""."""
    try:
        with open(os.path.join(root, "runtime", "patch-source.txt"), errors="replace") as f:
            return f.readline().strip()
    except OSError:
        return ""


def status(root):
    if root != default_data_dir() or os.path.islink(root):   # (the default folder is made private by itself)
        problem = folder_problem(root)
        if problem:
            print(problem)
            return 1
    conf = load_conf(root)
    if not conf:
        print(f"Cinder is not installed. {how_to_install()}")
        print(share_hint(conf))
        return 1
    print(f"Cinder {conf.get('version', '?')}{'  [dev: loads the checkout build]' if conf.get('dev') else ''}")
    print(f"  launcher   {launcher_path(conf)}")
    print(f"  data       {root}")
    ph = conf.get("phoenix", "")
    ok = os.path.isfile(ph)
    print(f"  Discord    {shown(ph)}{'' if ok else '  (missing: the next start searches for it)'}")
    for line in linux_official.notes(ph):
        print(f"             {line}")
    runs = discord_running(ph) if ph else None
    if ok:
        ph_hash = phoenix_sha256(ph, root)
        # A build without a release id (older ones say 0.1.0): the short hash names it, as in install.sh.
        rel = phoenix_release(ph) or "sha256-" + ph_hash[:12]
        number = discord_version(ph)
        print(f"             Discord build {f'{number} ({rel})' if number else rel}")
        import linux_discord
        soon, lines = linux_discord.describe(root, sys.modules[__name__], ph)
        for line in lines:
            print(f"             {line}")
        if not soon and phoenix_expired(ph):
            print("             EXPIRED: Discord says this build has expired and no longer connects; "
                  + new_discord(root))
        try:
            cache = json.load(open(os.path.join(root, "symbols-cache.json")))
            hit = cache.get(ph_hash)
        except (OSError, ValueError):
            hit = None
        if hit:
            m = hit["map"]
            when = time.strftime("%Y-%m-%d %H:%M", time.localtime(hit.get("scanned", 0))) if hit.get("scanned") else "?"
            how = "from the signed patch map" if hit.get("patch_map") else "scanned"
            again = " (older than this Cinder: a scan is to take its place)" if hit.get("patch_map") and hit.get("modules") == modules_hash() \
                else " (patcher changed: rescans at next start)"
            print(f"  scan       {m['version']}: {len(m['symbols'])} symbols, {len(m.get('fields', {}))} fields, "
                  f"{how} {when}{'' if cache_fresh(hit, scanner_runnable()) else again}")
            for name, err in hit.get("errors", []):
                print(f"             off: {name}: {str(err)[:100]}")
            if last_source(root):
                print(f"  source     {last_source(root)}")
        else:
            print("  scan       not yet for this Discord build (happens at the next start)")
    try:   # the check before the last start that needed one (install.sh do_check_update)
        with open(os.path.join(root, "runtime", "check-failed"), errors="replace") as f:
            print(f"  check      {f.readline().strip()[:200]}")
    except OSError:
        pass
    so = conf.get("runtime", "")
    why = runtime_load_problem(so) if os.path.isfile(so) else None
    if why:
        print(f"  runtime    CANNOT LOAD on this system, so Discord starts without Cinder: {why[:160]}")
        print(f"             a Cinder release built for this system fixes it: {cinder_command(conf)} --update")
    st, marker = load_state(root), read_stock(root)
    if marker and ok and os.path.isfile(so) and marker[0] == stamp(ph, so):
        print(f"  stock      Discord starts WITHOUT Cinder: {marker[1]}")
        print(f"             until Discord or Cinder updates; `{cinder_command(conf)} --retry` tries again now")
    for e in st["crashes"].values():
        print(f"  crashes    {e['count']} right after the start (cleared by a start that lasts {CRASH_SECS} s); {CRASH_LIMIT} in a row: "
              + (f"back to Cinder {st['trial']['from']}" if "from" in st.get("trial", {}) else "Discord starts with plugins and themes off, then without Cinder"))
    for e in st["failed"].values():
        print(f"  scan       failed {e['count']} time(s) in a row: {str(e.get('why', ''))[:120]}")
    upd = os.path.join(root, "update.json")
    if os.path.isfile(upd):
        try:
            u = json.load(open(upd))
        except (OSError, ValueError):
            u = {}
        if isinstance(u, dict) and u:
            import linux_update
            mode = linux_update.mode_now(linux_update.config(linux_update.U.Paths(root)))
            goes_in = linux_update.lets_in(mode, u)
            line = {"idle": "up to date", "available": f"Cinder {u.get('latest')} is available ({cinder_command(conf)} --update-now)",
                    "staged": f"Cinder {u.get('latest')} is downloaded" + (": it goes in at the next start" if goes_in else
                              f" ({cinder_command(conf)} --update-now installs it)" if mode != "off" else ", and updates are off"),
                    "failed": "the last check failed"}.get(u.get("state"), u.get("state"))
            when = f", checked {u.get('checked')}" if u.get("checked") else ""
            last = u.get("last")
            last = last if isinstance(last, dict) else {}
            error, undone = str(u.get("error") or ""), str(last.get("why") or "") if last.get("result") in ("retry", "rolled-back") else ""
            if u.get("state") == "staged" and goes_in and linux_update.U.held_off(u, u.get("latest"), time.time()):
                line = f"Cinder {u.get('latest')} is tried again at the first start after {time.strftime('%H:%M', time.localtime(float(u['retry_after'])))}"
            if undone and undone in error and last.get("result") == "retry":
                error = ""   # (the line below says it)
            elif error and u.get("state") == "idle":   # (up to date it is not)
                line, error = error[:200], ""
            print(f"  updates    {mode}: {line}{when}{'; ' + error[:140] if error else ''}")
            if undone and undone not in line:
                print(f"             {'' if last.get('crashed') else 'the install of '}Cinder {last.get('version')} was "
                      f"{'taken' if last.get('crashed') else 'rolled'} back: {undone}")
    yes = "yes"
    with contextlib.suppress(OSError):   # (no /proc)
        if runs and linux_start.open_without_cinder(ph, os.getpid()):
            yes = "yes, without Cinder"
    if runs and ok and runs != os.path.realpath(ph):
        print(f"  running    {yes}, still Discord {linux_official.version(runs)}: close Discord to go to {linux_official.version(ph)}")
    else:
        print(f"  running    {yes if runs else 'no'}")
    import linux_access
    print(f"  no access  {linux_access.status_line(root)}")
    print_health(root)
    print(f"  logs       {os.path.join(root, 'cindercore.log')}, {os.path.join(root, 'launcher.log')}")
    print(share_hint(conf))
    return 0


# cindercore.log lines that say a part of Cinder is off on this build (their wording is kept stable).
_OFF_LINE = re.compile(r"\boff\b|not found on this build|not in the symbol map|do not match this build")


def print_health(root):
    """What the last start of Discord set up: health.json (written by the runtime, core/health.cpp) for hooks, failed
    lookups and the plugins that can't do all of their work. From a runtime that doesn't say that, or when its hooks
    stayed out: the lines of the last start's log that turn a part off."""
    import linux_access
    when = ""
    try:
        h = json.load(open(os.path.join(root, "health.json")))
        when = time.strftime("%Y-%m-%d %H:%M", time.localtime(os.path.getmtime(os.path.join(root, "health.json"))))
    except (OSError, ValueError):
        h = None
    if h:
        hooks = [e for e in h.get("entries", []) if e.get("kind") == "hook"]
        bad = [e for e in h.get("entries", []) if not e.get("ok") and e.get("kind") != linux_access.KIND]   # (it has a line of its own)
        print(f"  health     last start with Cinder {when} on {h.get('release') or h.get('build') or '?'}: "
              f"{sum(1 for e in hooks if e.get('ok'))} of {len(hooks)} hooks on, {len(bad)} lookups or hooks failed")
        for e in bad[:30]:
            print(f"             off: {e.get('kind')} {e.get('name')}: {e.get('why', '')}")
        if len(bad) > 30:
            print(f"             ... {len(bad) - 30} more in {os.path.join(root, 'health.json')}")
    else:
        print("  health     no report yet (written when Discord starts with Cinder)")
    import linux_features
    said = linux_features.status_lines(h)
    if said is not None:   # in place of the log's lines, which name no plugin
        for i, line in enumerate(said):
            print(f"  {'' if i else 'plugins':<10} {line}")
        return
    lines = []
    # vpcore.log: what Cinder called it before 1.0.0. An update leaves it there; it is read while there is no new one.
    core_log = "vpcore.log" if not os.path.lexists(os.path.join(root, "cindercore.log")) and os.path.lexists(os.path.join(root, "vpcore.log")) else "cindercore.log"
    try:
        for line in buildinfo.read_log(root, core_log).splitlines():
            if "vpcore loaded:" in line:
                lines = []
            elif (_OFF_LINE.search(line) and "crash reports off" not in line   # (that one is Cinder's choice)
                  and not line[13:].startswith(("symbol ", "field ", "hook "))):
                lines.append(line[13:].rstrip())
    except buildinfo.NotALog as e:
        print(f"  log        {core_log} isn't written: {e}")
        return
    except OSError:
        return
    if lines:
        print(f"  off        {len(lines)} parts off at the last start ({core_log}):")
        for line in dict.fromkeys(lines):
            print(f"             {line[:140]}")


def portal_dialogs():
    """Whether a desktop portal here has file dialogs (its .portal file names the interface)."""
    for d in (os.environ.get("XDG_DATA_DIRS") or "/usr/local/share:/usr/share").split(":"):
        folder = os.path.join(d, "xdg-desktop-portal", "portals")
        try:
            for name in os.listdir(folder):
                with open(os.path.join(folder, name), encoding="utf-8", errors="replace") as f:
                    if "org.freedesktop.impl.portal.FileChooser" in f.read(65536):
                        return True
        except OSError:
            pass
    return False


def doctor_helpers():
    return [
        ("Notifications", "notify", "notes from the launcher, such as why Discord started without Cinder", ["notify-send"]),
        ("Dialogs", "dialog", "file pickers (backup import/export, uploads)",
         [] if portal_dialogs() else ["zenity", "kdialog"]),   # none: the desktop has its own
        ("Open links", "open", "opening links and folders", ["xdg-open"]),
    ]


def share_report(root):
    """Read-only checks. Avoid status and doctor, which print paths and logs and run helpers."""
    import linux_report
    from support_report import read_record, render

    def found(path):
        return isinstance(path, str) and os.path.isfile(path)

    conf = read_record(root, "linux.json")
    checks = {
        "Launcher": found(launcher_path(conf)),
        "Discord found": found(conf.get("phoenix")),
        "Runtime found": found(conf.get("runtime")),
        "Scanner": scanner_runnable(),
    }
    for label, _, _, programs in doctor_helpers():
        checks[label] = not programs or any(shutil.which(p) for p in programs)
    # A checkout can leave a stale install.conf. Never open a configured executable to
    # infer its version for a share report.
    record = {} if conf.get("source") else install_conf(root, bounded=True)
    # The record is from the last install or renewal: Discord's own package has moved on since, or `cinder --phoenix` chose
    # another Discord, which the record says nothing about.
    ph = conf.get("phoenix")
    # (install.sh writes the path down as it was given, so also one through a link)
    another = record.get("phoenix") and isinstance(ph, str) and os.path.realpath(record["phoenix"]) != os.path.realpath(ph)
    build = discord_version(ph, "" if another else record.get("discord_build") or "")
    version = conf.get("version") or record.get("version")
    if isinstance(version, str) and version.endswith(" (dev)"):
        version = version[:-6]
    return render(root, "Linux", checks=checks, version=version, build=build,
                  facts=linux_report.facts(root, conf, sys.modules[__name__]))


def new_discord(root):
    """How the user gets another Discord build."""
    return f"get a new one: quit Discord, then {cinder_command(load_conf(root))} --update" if owned_phoenix(root) else \
        "get a newer one where you got this one"


def doctor(root):
    """What Discord's app needs, each optional helper, what it is for, and how to get it."""
    import ctypes.util
    import linux_needs
    print("Cinder doctor")
    conf = load_conf(root)
    ph = conf.get("phoenix", "")
    here = os.path.isfile(ph)
    rows, missing = linux_needs.needs(ph if here else None)
    where = [("Cinder's folder", root)] + ([("Discord's folder", os.path.dirname(ph))] if here else [])
    print(" Discord's app needs:")
    for state, text in [*linux_needs.system(), *linux_needs.folders(where), *rows]:
        print(f"  {state:<4}  {shown(text)}")
    print(" Cinder uses:")
    for _, feature, what, progs in doctor_helpers():
        have = next((p for p in progs if shutil.which(p)), None) if progs else "the desktop's own"
        print(f"  {'ok  ' if have else 'MISS'}  {what}: {have or ' or '.join(progs)}")
        if not have:
            missing.append(feature)
    curl = ctypes.util.find_library("curl")
    print(f"  {'ok  ' if curl else 'MISS'}  web requests from plugins (fetch): {curl or 'libcurl'}")
    if not curl:
        missing.append("curl")
    scanner = scanner_binary()
    runs = bool(scanner) and os.access(scanner, os.X_OK)
    print(f"  {'ok  ' if runs else 'MISS'}  the scanner: {scanner or SCANNER}"
          + ("" if runs else " (cannot be run: on a noexec mount?)" if scanner else " (reinstall Cinder)"))
    source = last_source(root)
    if source:
        print(f"  {'warn' if STALE_USED in source else 'ok  '}  Discord's functions: {source}")
    if not here:
        print(f"  MISS  Discord (Phoenix): {shown(ph) or 'none'} not found. {how_to_install()}")
    else:
        import linux_discord
        soon, lines = linux_discord.describe(root, sys.modules[__name__], ph)
        expired = phoenix_expired(ph)
        if expired and not soon:   # (else the lines say it, and whether there is a newer one)
            print(f"  MISS  Discord (Phoenix): Discord says this build has expired; {new_discord(root)}")
        else:
            print(f"  {'MISS' if expired else 'warn' if soon else 'ok  '}  Discord (Phoenix): {shown(ph)}{''.join('; ' + line for line in lines)}")
    for line in linux_official.notes(ph):
        print(f"  --    {line}")
    launcher = launcher_path(conf)
    print(f"  {'ok  ' if os.path.isfile(launcher) else 'MISS'}  launcher {launcher}")
    handler = linux_desktop.default_handler()
    if links_handler(conf):
        ours = handler == links_handler(conf) and is_cinders_handler(conf, handler)
        print(f"  {'ok  ' if ours else 'warn'}  discord:// links: {handler or 'no handler'}"
              + ("" if ours else f" (`{cinder_command(conf)} --links on` gives them to Cinder)"))
    else:
        print(f"  --    discord:// links: left alone (`{cinder_command(conf)} --links on` opens them with Cinder): {handler or 'no handler'}")
    for path in take_autostart(conf, look=True):
        print(f"  warn  at login Discord opens without Cinder ({path}). Quit Discord and open it with Cinder once: that changes it")
    if missing:
        hint = install_hint(missing)
        print(f"\nInstall what is missing with:\n  {hint}" if hint else
              "\nInstall what is missing with your distribution's package manager.")
    else:
        print("\nNothing that a package could add is missing.")
    print(share_hint(conf))
    return 0


# ------------------------------------------------------------------ main

def main():
    # argparse errors include argv. Dispatch exact share requests before parsing or acting on
    # any other option, even for malformed invocations containing private paths.
    args = sys.argv[1:]
    options = args[:args.index("--")] if "--" in args else args
    if any(arg == "--share" or arg.startswith("--share=") for arg in options):
        if len(options) != 2 or set(options) not in ({"--doctor", "--share"}, {"--status", "--share"}):
            print("Use cinder --doctor --share or cinder --status --share.", file=sys.stderr)
            return 2
        try:
            print(share_report(data_dir()))
        except Exception:
            # Even an I/O error or malformed local data can carry private values.
            print("Cinder could not prepare the support summary.", file=sys.stderr)
            return 1
        return 0

    hidden = argparse.SUPPRESS
    ap = argparse.ArgumentParser(prog="cinder", usage="cinder [COMMAND]", description=HELP, add_help=False,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-h", "--help", action="help", help=hidden)
    for option in ("--status", "--version", "--doctor", "--update", "--update-now", "--uninstall", "--purge"):   # (in HELP)
        ap.add_argument(option, action="store_true", help=hidden)
    ap.add_argument("--phoenix", help=hidden)
    ap.add_argument("--links", choices=("on", "off"), help=hidden)
    ap.add_argument("--app-access", choices=("on", "off"), help=hidden)
    ap.add_argument("--updates", nargs="?", const=True, choices=("auto", "notify", "off"), help=hidden)
    ap.add_argument("args", nargs="*", help=hidden)   # passed to Phoenix (after --)

    dev = ap.add_argument_group("For developers")
    dev.add_argument("--install", action="store_true", help="install Cinder for this user, from a checkout or a release's files "
                     "(--phoenix: with this Discord)")
    dev.add_argument("--dev", action="store_true", help="with --install: load the checkout's build directly")
    dev.add_argument("--runtime", metavar="FILE", help="libcinder.so to install or load (default: the installed one, else "
                     "runtime/out/libcinder.so of this checkout)")
    dev.add_argument("--desktop-id", metavar="ID", help="with --install: the desktop id whose menu entry and discord:// handler "
                     f"Cinder takes over (default {DEFAULT_DESKTOP_ID}; 'none': leave them alone, and the links too unless "
                     "--links on is given)")
    dev.add_argument("--bindir", metavar="FOLDER", help="with --install: where the `cinder` launcher goes (default ~/.local/bin)")
    dev.add_argument("--force", action="store_true", help="with --uninstall: even while Discord runs")
    dev.add_argument("--scan-only", action="store_true", help="write the symbol map, don't start Discord")
    dev.add_argument("--rescan", action="store_true", help="scan Discord again and ignore the symbol cache")

    # Only the launcher script and Cinder's other programs use these.
    ap.add_argument("--check-phoenix", action="store_true", help=hidden)   # install-linux.sh, before the build
    ap.add_argument("--refresh-map", action="store_true", help=hidden)     # the launcher's background look
    ap.add_argument("--exited", nargs="+", metavar="STAMP RC SECS [SAFE]", help=hidden)
    ap.add_argument("--running", action="store_true", help=hidden)         # 0 while Discord runs
    ap.add_argument("--write-launcher", action="store_true", help=hidden)  # linux_update.take_back
    ap.add_argument("--exited-without", type=int, metavar="RC", help=hidden)
    ap.add_argument("--handed-over", action="store_true", help=hidden)
    ap.add_argument("--preload-path", action="store_true", help=hidden)
    ap.add_argument("--relink", action="store_true", help=hidden)
    ap.add_argument("--update-check", action="store_true", help=hidden)    # in the background
    ap.add_argument("--discord-start", action="store_true", help=hidden)   # before Discord
    ap.add_argument("--apply-staged", action="store_true", help=hidden)    # before Discord
    ap.add_argument("--after-pid", type=int, help=hidden)                  # with --apply-staged: wait for it
    ap.add_argument("--restart-for", nargs=2, metavar=("VERSION", "BUILD"), help=hidden)   # and: Restart was for this
    a = ap.parse_args()
    if a.purge:
        a.uninstall = True

    root = data_dir()
    problem = unsafe_base(root)   # before anything is written or deleted
    if not problem and not a.uninstall:
        problem = not_utf8(root, *([os.path.expanduser("~")] if a.install else []))
    if problem:
        sys.exit(f"cinder: {problem}")
    if a.check_phoenix:
        choose_for_install(a.phoenix, root)
        return 0
    if a.install or a.uninstall:
        refuse_sudo(a.install)
    if a.install:
        return install(a, root)
    if a.uninstall:
        private_root(root)
        with entries_lock(root):
            return uninstall(root, a.purge, a.force)
    if a.status:
        return status(root)
    if a.version:
        print(f"Cinder {load_conf(root).get('version') or git_version(REPO)}")
        return 0
    if a.doctor:
        return doctor(root)
    private_root(root)
    if a.links:
        return set_links(root, a.links == "on")
    if a.app_access:
        import linux_access
        return linux_access.choose(root, a.app_access == "on", sys.modules[__name__])
    if a.update:
        return update(root)
    if a.exited:
        try:
            rc, secs = int(a.exited[1]), int(a.exited[2])
        except (IndexError, ValueError):
            return 0
        return exited(root, a.exited[0], rc, secs, safe=len(a.exited) > 3)
    if a.exited_without is not None:
        import linux_discord
        return EXIT_LOOK if linux_discord.no_better(root, sys.modules[__name__], a.exited_without) else 0
    if a.running:
        ph = load_conf(root).get("phoenix") or a.phoenix
        return 0 if ph and discord_running(ph) else 1
    if a.write_launcher:
        conf = load_conf(root)
        write_desktop(root, write_launcher(conf, root), conf)
        return 0
    if a.relink:
        return relink(root)
    if a.handed_over:
        return say_without_cinder(root)
    if a.preload_path:
        print(linux_start.preload_path(os.path.join(root, "runtime", "libcinder.so")) or "", end="")
        return 0
    if a.discord_start:
        import linux_discord
        return linux_discord.start(root, sys.modules[__name__])
    if a.update_check or a.apply_staged or a.update_now or a.updates:
        import linux_update   # (the release check and install: only for these, the fast path stays light)
        me = sys.modules[__name__]
        if a.updates:   # (True: without a word after it)
            return linux_update.show_mode(root, me) if a.updates is True else linux_update.set_mode(root, a.updates)
        if a.update_now:
            return linux_update.want(root, me)
        if a.update_check:
            import linux_discord
            os.nice(10)   # (in the background, a new Discord unpacked and scanned included)
            drop_cut_short(root)
            rc = linux_update.tick(root, me) if os.path.isfile(os.path.join(root, "install.sh")) else 0
            return linux_discord.refresh(root, me) or rc
        return linux_update.apply_staged(root, me, after_pid=a.after_pid, restart_for=a.restart_for)

    conf = load_conf(root)
    phoenix, how = choose_phoenix(a.phoenix, root)
    if how == "search":
        text = found_text(phoenix, conf, None if conf else f"python3 {shlex.quote(os.path.abspath(__file__))}")
        log(text)
        if a.scan_only:
            notify("Which Discord should Cinder use?", text)   # (when it was Discord's own package, its launcher opens now)
        return EXIT_FOUND
    if how == "--phoenix" and is_record(conf) and not (a.runtime or a.scan_only or a.rescan or a.refresh_map):
        # `cinder --phoenix`: remembered, then started as always.
        conf["phoenix"] = phoenix
        save_conf(root, conf)
        launcher = write_launcher(conf, root)
        folder = phoenix_root(phoenix) or phoenix
        if folder == os.path.realpath(default_phoenix()) and os.path.isfile(os.path.join(folder, ".cinder-phoenix")) and \
                os.path.isfile(os.path.join(root, "install.conf")) and not owned_phoenix(root):
            import linux_update   # the copy install.sh downloaded before it kept a record of that: it looks after it again
            linux_update.set_install_conf(root, phoenix_owned=folder)
        log(f"Cinder uses the Discord in {shown(folder)} from now on")
        with usual_sigpipe():
            os.execv(launcher, [launcher] + a.args)
    runtime = a.runtime or conf.get("runtime") or default_runtime()
    if not os.path.isfile(runtime):
        sys.exit(f"cinder: missing {runtime}. {how_to_install()}")
    if a.refresh_map:
        import linux_maps
        linux_maps.look(sys.modules[__name__], phoenix, runtime, root)
        return 0
    relocated = False
    # Another build in the same folder of Discord's is an update, also when $CINDER_PHOENIX names that folder.
    updated = linux_official.root_of(phoenix) and linux_official.root_of(phoenix) == linux_official.root_of(conf.get("phoenix"))
    moved = conf.get("phoenix") != phoenix and (updated or how not in ("--phoenix", "$CINDER_PHOENIX"))
    if conf.get("python") and (moved or watches_another(conf)):
        if moved:
            log(f"Discord updated itself: now {linux_official.version(phoenix)} ({phoenix})" if updated else f"Phoenix moved: now {shown(phoenix)}")
            conf["phoenix"] = phoenix
            save_conf(root, conf)
        write_launcher(conf, root)
        relocated = True
        if a.scan_only and not a.rescan:
            # The launcher runs again as it is now. Only then does it see a pause for this build, and a paused
            # build is never scanned.
            return EXIT_RELOCATED
    try:
        so = prepare(phoenix, runtime, root, a.rescan)
    except ScanFailed as e:
        print(e.code, file=sys.stderr)
        if scan_failed(root, stamp(phoenix, runtime), e.why) >= FAIL_LIMIT:
            log("the same as at the last start: remembered, Discord starts without Cinder until Discord or Cinder "
                f"changes ({cinder_command(load_conf(root))} --retry scans again)")
        else:
            log("the next start scans again")
        return EXIT_SCAN_FAILED
    if a.scan_only or a.rescan:
        return EXIT_RELOCATED if relocated else 0

    so = linux_start.preload_path(so)
    if not so:
        sys.exit(f"cinder: there is a space or a colon in the path of Cinder's folder, so it cannot be loaded from there: {root}")
    env = dict(os.environ)
    env["LD_PRELOAD"] = ":".join(p for p in [so, env.get("LD_PRELOAD", "")] if p)
    env["CINDER_TARGET"] = phoenix
    env["CINDER_DATA_DIR"] = root
    env.setdefault("CINDER_LAUNCHER", launcher_path(conf))
    env.update(CINDER_DESKTOP_ID=desktop_id(conf), CINDER_DESKTOP_ICON=entry_icon(conf), CINDER_LINKS=links_kept(conf))
    os.execve(phoenix, [phoenix] + a.args, env)


if __name__ == "__main__":
    sys.exit(main())
