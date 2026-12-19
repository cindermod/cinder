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

Install (from a checkout, after runtime/build.sh; ../install-linux.sh does both):
  python3 linux.py --install [--phoenix PATH] [--dev]
The install is self-contained: libcinder.so and this patcher are copied to
$CINDER_DATA_DIR/app (default ~/.local/share/cinder/app), so it keeps working if
the checkout moves or is deleted. --dev instead loads runtime/out/libcinder.so
and this patcher straight from the checkout (a rebuild applies at the next start).
It writes ~/.local/bin/cinder, the Discord menu entry and the discord:// handler under Phoenix's
desktop id (com.discord.libdiscord; --desktop-id ID for another, --desktop-id none to leave the
menu alone). Entries they replace are kept and restored by --uninstall.

The `cinder` launcher:
  cinder [ARGS...]     start Discord with Cinder (ARGS, e.g. a discord:// link, go to Discord)
  cinder --status      what is installed, for which Discord build, what was found
  cinder --doctor      check the helper programs Cinder uses and say how to install missing ones
  cinder --rescan      scan Discord again (normally automatic after a Discord update)
  cinder --update      rebuild and reinstall from the checkout it was installed from
  cinder --uninstall   remove the launcher and menu entries (settings stay; --purge removes them)

At each start the launcher compares Phoenix and the runtime with the last scan (a stamp file) and
execs Discord right away when nothing changed. After a Discord update it scans the new binary once
(phxpatch; a couple of minutes, with a notification) and caches the result per binary hash.

PATH (--phoenix) is the Phoenix folder (the one with discord-packaging.json) or any executable in
it. Without it: $CINDER_PHOENIX, then the install chosen last time, then the folder install.sh
downloads Phoenix to, then a search of the usual places (~/Applications, ~/.local/share, ~/.local/opt,
~/opt, /opt, ~/Downloads, ~) and of the official Discord install, the newest binary first. install.sh
picks by the same rules. When the chosen install is gone (moved or replaced), the launcher finds it
again and rewrites itself.

The official Discord app (/usr/bin/discord) keeps Phoenix per user, a folder per build:
  ~/.config/discord/phoenix-<ver>/bin/discord-phoenix
  ~/.config/discord/install-state/phoenix.toml   (next = "<ver>": the build for the next start)
  ~/.config/discord/launcher_settings.toml       (distribution = "phoenix", else it runs Electron)
Cinder follows phoenix.toml: after an update the launcher moves to the new build by itself, at the
next start; the old build keeps running until Discord fully restarts, and its folder stays. These
files are only read. Without distribution = "phoenix" the install stops and says so.
"""
import argparse, glob, json, os, re, shlex, shutil, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import buildinfo  # noqa: E402  (light: hashing shared with the Windows and macOS launchers)
from buildinfo import sha256_file  # noqa: E402
# The scanner's packages: requirements-scan.txt, next to this file (copy_app and the release bundle
# copy it along). Its names, without version specifiers, are also the modules checked for.
SCAN_REQUIREMENTS = os.path.join(HERE, "requirements-scan.txt")
with open(SCAN_REQUIREMENTS) as _f:
    SCAN_PACKAGES = [re.split(r"[<>=!~;\[ ]", line.strip(), maxsplit=1)[0] for line in _f
                     if line.strip() and not line.lstrip().startswith(("#", "-"))]
SCAN_IMPORTS = "import " + ", ".join(SCAN_PACKAGES)
# Phoenix's desktop id (Vendicated builds; --desktop-id for another, "none" to leave menu entries alone).
DEFAULT_DESKTOP_ID = "com.discord.libdiscord"
MARK = "X-Cinder=true"
PHOENIX_LOG = os.path.expanduser("~/.local/state/discord-phoenix/logs/discord-desktop.log")
EXIT_RELOCATED = 3   # --scan-only: the launcher was rewritten for a moved Phoenix; run it again


def data_dir():
    d = os.environ.get("CINDER_DATA_DIR")
    if d:
        return d
    xdg = os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share")
    return os.path.join(xdg, "cinder")


def apps_dir():
    return os.path.join(os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share"), "applications")


def config_dir():
    """Where xdg-mime keeps mimeapps.list."""
    return os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config")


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
    print(f"cinder: {msg}", file=sys.stderr)


def notify(title, body):
    if shutil.which("notify-send"):
        subprocess.call(["notify-send", "-a", "Cinder", title, body], stderr=subprocess.DEVNULL)


def load_conf(root):
    try:
        c = json.load(open(os.path.join(root, "linux.json")))
        return c if isinstance(c, dict) else {}
    except (OSError, ValueError):
        return {}


def save_conf(root, conf):
    os.makedirs(root, exist_ok=True)
    tmp = os.path.join(root, "linux.json.new")
    with open(tmp, "w") as f:
        json.dump(conf, f, indent=2)
    os.replace(tmp, os.path.join(root, "linux.json"))


# ------------------------------------------------------------------ finding Phoenix

def is_elf(path):
    try:
        with open(path, "rb") as f:
            return f.read(4) == b"\x7fELF"
    except OSError:
        return False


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
    (version 2); an AppImage-extracted tree has usr/bin/discord-phoenix."""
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
        if c and os.path.isfile(c) and is_elf(c):
            return os.path.realpath(c)
    return None


def find_phoenix():
    """Phoenix installs in the usual places (two levels deep) and the official app's current build
    (official_phoenix, only while launcher_settings.toml selects Phoenix), newest first: by the
    binary's mtime in whole seconds, ties by path (bytewise), each once (by its real path).
    install.sh linux_phoenix_search orders them the same way."""
    home = os.path.expanduser("~")
    bases = [os.path.join(home, d) for d in ("Applications", ".local/share", ".local/opt", "opt", "Downloads")]
    bases += ["/opt", home]
    found = {}
    exes = [phoenix_binary(os.path.dirname(pkg)) for b in bases
            for pkg in glob.glob(os.path.join(glob.escape(b), "*", "discord-packaging.json")) +
                       glob.glob(os.path.join(glob.escape(b), "*", "*", "discord-packaging.json"))]
    if official_selected():
        exes.append(official_phoenix())
    for exe in exes:
        if exe and exe not in found:
            try:
                found[exe] = int(os.stat(exe).st_mtime)
            except OSError:
                pass
    return sorted(found, key=lambda p: (-found[p], p))


def existing_phoenix(path):
    """phoenix_binary of a path that exists, else None (install.sh linux_phoenix_binary too)."""
    return phoenix_binary(path) if path and os.path.exists(os.path.expanduser(path)) else None


# ------------------------------------------------------------------ the official Discord app
# Discord's own Linux app (Arch's `discord` package 1:1.0.174 and later): /usr/bin/discord runs a
# launcher (/usr/share/discord/discord) that starts either the Electron app (app-<ver>/Discord) or
# Phoenix, by ~/.config/discord/launcher_settings.toml (distribution = "phoenix"). Phoenix lives per
# user, one folder per build:
#   ~/.config/discord/phoenix-<ver>/bin/discord-phoenix    the binary (Discord next to it: a sh wrapper)
#   ~/.config/discord/install-state/phoenix.toml           next = "<ver>": the build the NEXT start runs
#   ~/.config/discord/phoenix/                             data, shared by every build (app.lock)
# An update unpacks phoenix-<new> next to the old folder (which stays) and rewrites phoenix.toml; it
# applies at the next real start only. Until Discord fully restarts the old build keeps running, and
# starts in between hand off to it (single instance). Cinder only reads these files.

def official_dir():
    """Where the official app keeps its per-user Phoenix builds ($XDG_CONFIG_HOME/discord)."""
    return os.path.join(config_dir(), "discord")


def official_state():
    return os.path.join(official_dir(), "install-state", "phoenix.toml")


def official_settings():
    return os.path.join(official_dir(), "launcher_settings.toml")


def official_present():
    """True when the official app's launcher has set up this user (install-state or its settings);
    a plain ~/.config/discord is just the Electron app's data."""
    return os.path.isdir(os.path.join(official_dir(), "install-state")) or os.path.isfile(official_settings())


def official_selected():
    """True when launcher_settings.toml says distribution = "phoenix". Without that line (or the file)
    the official launcher starts the Electron app."""
    try:
        with open(official_settings(), encoding="utf-8", errors="replace") as f:
            text = f.read()
    except OSError:
        return False
    return re.search(r'^\s*distribution\s*=\s*["\']phoenix["\']\s*(#.*)?$', text, re.M) is not None


def official_version(phoenix):
    """"2.0.101989" for a binary in the official app's phoenix-2.0.101989 folder, else ""."""
    base = os.path.realpath(official_dir()) + os.sep
    p = os.path.realpath(phoenix or "")
    if not p.startswith(base):
        return ""
    folder = p[len(base):].split(os.sep)[0]
    return folder[len("phoenix-"):] if buildinfo.parse_version(folder) and os.sep in p[len(base):] else ""


def is_official(phoenix):
    """True for a path inside one of the official app's phoenix-<ver> folders."""
    return bool(official_version(phoenix))


def phoenix_watch(phoenix):
    """A file whose change means another Phoenix build may be current (the official app's
    phoenix.toml), or "" when the binary itself is all there is to watch."""
    return official_state() if is_official(phoenix) else ""


def official_builds():
    """[(version tuple, binary)] of the official app's complete phoenix-<ver> folders, newest first."""
    base = official_dir()
    out = []
    try:
        names = os.listdir(base)
    except OSError:
        return []
    for name in names:
        v = buildinfo.parse_version(name)
        exe = v and phoenix_binary(os.path.join(base, name))
        if exe and official_version(exe):
            out.append((v, exe))
    return sorted(out, reverse=True)


def official_phoenix():
    """The official app's Phoenix for the next start: the build install-state/phoenix.toml names
    (`next`) when its folder holds the binary, else the newest complete phoenix-<ver>. None without
    one. install.sh linux_official_phoenix picks the same."""
    want = buildinfo.committed_version(official_dir())
    if want and buildinfo.parse_version(buildinfo.folder_name(want)):
        exe = phoenix_binary(os.path.join(official_dir(), buildinfo.folder_name(want)))
        if exe and official_version(exe):
            return exe
    builds = official_builds()
    return builds[0][1] if builds else None


def official_electron_message():
    return (f"the official Discord app is set to the Electron client; Cinder needs Phoenix. "
            f"{official_settings()} does not say distribution = \"phoenix\" (Cinder only reads that file). "
            "Switch the official app to Phoenix there, start Discord once so it installs Phoenix, and install "
            "Cinder again; or pass --phoenix PATH to another Phoenix install.")


def choose_phoenix(arg, root):
    """(binary, how), in the order install.sh find_phoenix takes too: --phoenix, $CINDER_PHOENIX, the
    last install (linux.json, then the one-line installer's install.conf), the folder the one-line
    installer downloads Phoenix to (install.conf phoenix_owned, else ~/.local/opt/cinder-phoenix),
    then a search (find_phoenix: the newest). A build of the official app is followed to the one its
    phoenix.toml names for the next start (official_phoenix): an update keeps the old folder."""
    for cand, how in ((arg, "--phoenix"), (os.environ.get("CINDER_PHOENIX"), "$CINDER_PHOENIX")):
        if cand:
            exe = existing_phoenix(cand)
            if not exe:
                sys.exit(f"cinder: no Phoenix executable in {cand} ({how})")
            return (official_phoenix() or exe) if is_official(exe) else exe, how
    installer = install_conf(root)
    for last in (load_conf(root).get("phoenix"), installer.get("phoenix")):
        if last and is_official(last):
            exe = official_phoenix()
            if exe:
                return exe, "official" if os.path.realpath(last) != exe else "last install"
        exe = existing_phoenix(last)
        if exe:
            return exe, "last install"
    exe = existing_phoenix(installer.get("phoenix_owned") or os.path.expanduser("~/.local/opt/cinder-phoenix"))
    if exe:
        return exe, "the installer's download"
    found = find_phoenix()
    if not found:
        if official_present() and not official_selected():
            sys.exit(f"cinder: {official_electron_message()}")
        sys.exit("cinder: no Phoenix install found (looked in ~/Applications, ~/.local/share, ~/.local/opt, ~/opt, "
                 f"/opt, ~/Downloads, ~ and the official app's {official_dir()}). Pass --phoenix PATH to your Phoenix folder.")
    if len(found) > 1:
        log("several Phoenix installs found, using the newest (pass --phoenix to choose):")
        for f in found:
            log(f"  {f}")
    return found[0], "search"


def phoenix_expired(phoenix):
    """True when Phoenix's last run logged that this build has expired (it then never connects).
    Each run starts with a "logging" startup step; a log older than the binary is about a previous one."""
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


# ------------------------------------------------------------------ the scanner's Python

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


# What to install per package manager: feature -> package (None: the program comes with the base;
# python's venv module comes with python3 except on Debian/Ubuntu). install/install.sh (pkg_names,
# pkg_cmd: python, venv, tar, dialog, brotli) and install-linux.sh (pkgs_for: the build's cxx, node,
# npm, python, venv, git) carry the same names in shell; patcher/tests/test_pkg_hints.py compares them.
PKGS = {
    "apt":    {"python": "python3", "venv": "python3-venv", "tar": "tar", "brotli": "brotli", "cxx": "g++",
               "node": "nodejs", "npm": "npm", "git": "git", "notify": "libnotify-bin",
               "wayland-clip": "wl-clipboard", "x11-clip": "xclip", "dialog": "zenity", "open": "xdg-utils",
               "curl": "libcurl4"},
    "pacman": {"python": "python", "venv": None, "tar": "tar", "brotli": "brotli", "cxx": "gcc",
               "node": "nodejs", "npm": "npm", "git": "git", "notify": "libnotify",
               "wayland-clip": "wl-clipboard", "x11-clip": "xclip", "dialog": "zenity", "open": "xdg-utils",
               "curl": "curl"},
    "dnf":    {"python": "python3", "venv": None, "tar": "tar", "brotli": "brotli", "cxx": "gcc-c++",
               "node": "nodejs", "npm": "npm", "git": "git", "notify": "libnotify",
               "wayland-clip": "wl-clipboard", "x11-clip": "xclip", "dialog": "zenity", "open": "xdg-utils",
               "curl": "libcurl"},
    "zypper": {"python": "python3", "venv": None, "tar": "tar", "brotli": "brotli", "cxx": "gcc-c++",
               "node": "nodejs", "npm": "npm", "git": "git", "notify": "libnotify-tools",
               "wayland-clip": "wl-clipboard", "x11-clip": "xclip", "dialog": "zenity", "open": "xdg-utils",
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
    """'sudo apt install a b' for these features on this system, or None."""
    pm = package_manager()
    if not pm:
        return None
    pkgs = [PKGS[pm].get(f) for f in features]
    pkgs = [p for p in pkgs if p]
    return f"{INSTALL_CMD[pm]} {' '.join(dict.fromkeys(pkgs))}" if pkgs else None


def ensure_scan_python(root):
    """A Python that can import the scanner's packages: this one, or a venv in the data dir."""
    if subprocess.call([sys.executable, "-c", SCAN_IMPORTS], stderr=subprocess.DEVNULL) == 0:
        return sys.executable
    venv = os.path.join(root, "venv")
    py = os.path.join(venv, "bin", "python")
    if not os.path.isfile(py):
        log(f"setting up the scanner's Python packages in {venv} (once)")
        if subprocess.call([sys.executable, "-m", "venv", venv]) != 0:
            hint = install_hint(["venv"])
            sys.exit("cinder: could not create a Python venv" + (f"; install it with: {hint}" if hint else ""))
    if subprocess.call([py, "-c", SCAN_IMPORTS], stderr=subprocess.DEVNULL) != 0:
        if subprocess.call([py, "-m", "pip", "install", "--quiet", "--disable-pip-version-check", "-r", SCAN_REQUIREMENTS]) != 0:
            sys.exit(f"cinder: installing {' '.join(SCAN_PACKAGES)} into {venv} failed (needs internet once)")
    return py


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
        with open(cache + ".new", "w") as f:
            json.dump({"stat": key, "sha256": sha}, f)
        os.replace(cache + ".new", cache)
    except OSError:
        pass
    return sha


def patcher_hash():
    """Every patcher module: a finder change anywhere rescans."""
    # buildinfo's hash over every module here, for symbols-cache.json. The Windows and macOS builds
    # (build.json) hash buildinfo.PATCHER_FILES instead: the modules their scan runs, which the frozen
    # Cinder.exe ships. Each list keys its own cache; making them one would rescan or rebuild every
    # install once for nothing.
    return buildinfo.patcher_hash(HERE, sorted(os.path.basename(p) for p in glob.glob(os.path.join(HERE, "*.py"))))


def symbol_map(phoenix, cache_path, rescan=False):
    """{"version", "symbols", "fields"} for this binary, from the cache or a fresh scan."""
    exe_sha = phoenix_sha256(phoenix, os.path.dirname(os.path.abspath(cache_path)))
    try:
        cache = json.load(open(cache_path))
    except (OSError, ValueError):
        cache = {}
    hit = cache.get(exe_sha)
    sys.path.insert(0, HERE)
    import progress_text   # plain data
    # Each function looked for, found or not, for install.sh's live list (progress-detail.txt
    # next to the cache); a fresh scan also logs each one (stderr: the launcher's log).
    detail = os.path.join(os.path.dirname(os.path.abspath(cache_path)), progress_text.DETAIL_FILE)
    # A reused scan reports the same functions as the scan that made it (the names it looked for,
    # kept in the cache), so the totals match: "found 77 of 83" both times.
    if hit and hit.get("patcher") == patcher_hash() and "names" in hit and not rescan:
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
        return hit["map"], hit["errors"]
    report = progress_text.ScanReport(detail, log=lambda line: print(f"  {line}", file=sys.stderr))

    import phxpatch   # requirements-scan.txt's packages: only needed for a scan
    log(f"scanning {phoenix} (once per Discord update)...")
    notify("Cinder is getting ready", "Discord was updated: Cinder is adapting to the new version. "
           "This takes a couple of minutes, once per update.")
    t0 = time.time()
    img = phxpatch.open_image(phoenix)
    names = phxpatch.symbol_names(img)
    report.start(names)
    syms, errors = phxpatch.symbols(img, report.look, found=report.hit)
    for name, why in errors:
        report.miss(name, why, optional=name in phxpatch.LINUX_OPTIONAL_SYMBOLS)
    for name in names:
        if name not in syms:
            report.miss(name, "not in this Discord build", optional=name in phxpatch.LINUX_OPTIONAL_SYMBOLS)
    report.done()
    # No version string ships with the Linux build: the binary's hash names it. It is never the
    # Windows baseline, so the runtime keeps its fixed-offset parts off.
    fields, ferrors = phxpatch.linux_fields(img)
    m = {"version": f"linux-{exe_sha[:12]}", "symbols": syms, "fields": fields}
    errors = [list(e) for e in errors + ferrors]
    cache = {k: v for k, v in cache.items() if k != exe_sha}
    cache = dict(list(cache.items())[-2:])
    cache[exe_sha] = {"patcher": patcher_hash(), "map": m, "errors": errors, "scanned": int(time.time()),
                      "seconds": round(time.time() - t0), "names": list(names),
                      "optional": sorted(set(names) & set(phxpatch.LINUX_OPTIONAL_SYMBOLS))}
    os.makedirs(os.path.dirname(cache_path), exist_ok=True)
    tmp = cache_path + ".new"
    json.dump(cache, open(tmp, "w"))
    os.replace(tmp, cache_path)
    return m, errors


def stamp(phoenix, runtime):
    """What the shell launcher compares before its fast path: `stat -Lc '%s %Y %i'` of both, and
    of phoenix_watch() too, so an update of the official app leaves the fast path."""
    def one(p):
        try:
            st = os.stat(p)
        except OSError:
            return ""
        return f"{st.st_size} {int(st.st_mtime)} {st.st_ino}"
    s = f"{one(phoenix)}|{one(runtime)}"
    watch = phoenix_watch(phoenix)
    return s + f"|{one(watch)}" if watch else s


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
        with open(path + ".new", "w") as f:
            f.write(m.group(1) + ":\n")
        os.replace(path + ".new", path)
        log(f"the runtime is built with AddressSanitizer: {m.group(1)} is preloaded first")
    elif os.path.exists(path):
        os.remove(path)


def prepare(phoenix, runtime, root, rescan=False):
    """Symbol map, loaded copy of the runtime and the stamp in <root>/runtime. Returns the copy."""
    why = runtime_load_problem(runtime)
    if why:
        # No stamp is written, so the launcher checks again at the next start (a fixed runtime is
        # picked up without a reinstall).
        sys.exit(f"cinder: this system cannot load Cinder's runtime ({why}); Discord starts without "
                 "Cinder. A Cinder release built for this system fixes it (cinder --update).")
    rt = os.path.join(root, "runtime")
    os.makedirs(rt, exist_ok=True)
    m, errors = symbol_map(phoenix, os.path.join(root, "symbols-cache.json"), rescan)
    for name, err in errors:
        if name == "crash_reports_gate_branch":
            log(f"WARNING: Phoenix's crash reporting could not be turned off on this build ({err}); "
                "Cinder stays inactive (no hooks), so no crash report can include it")
        else:
            log(f"[{name}] not found, feature off: {err}")
    # Copy, don't link: rebuilding or updating the runtime while Discord runs must not swap the
    # loaded file.
    so = os.path.join(rt, "libcinder.so")
    shutil.copy2(runtime, so + ".new")
    os.replace(so + ".new", so)
    write_preload(rt, so)
    with open(os.path.join(rt, "vp-symbols.json.new"), "w") as f:
        json.dump(m, f, indent=2)
    os.replace(os.path.join(rt, "vp-symbols.json.new"), os.path.join(rt, "vp-symbols.json"))
    with open(os.path.join(rt, "stamp"), "w") as f:
        f.write(stamp(phoenix, runtime))
    log(f"{len(m['symbols'])} symbols, runtime in {rt}")
    return so


# ------------------------------------------------------------------ install

LAUNCHER = """#!/bin/sh
# Discord (Phoenix) with Cinder {version}. Written by `linux.py --install`{mode}; `cinder --help`.
data={data}
py={python}
cli={cli}
bin={phoenix}
so={runtime}
state={state}
rt="$data/runtime"
case "${{1:-}}" in
   --status|--doctor|--rescan|--update|--uninstall|--purge|--help|-h) CINDER_DATA_DIR="$data" exec "$py" "$cli" "$@" ;;
esac
# Fast path: Phoenix and the runtime are unchanged since the last scan, so exec straight away.
want="$(stat -Lc '%s %Y %i' "$bin" 2>/dev/null)|$(stat -Lc '%s %Y %i' "$so" 2>/dev/null)"
[ -n "$state" ] && want="$want|$(stat -Lc '%s %Y %i' "$state" 2>/dev/null)"   # the official app's phoenix.toml
# A Phoenix or runtime Cinder has not scanned yet: the one-line installer's saved copy checks that a
# Cinder release supports this Discord build (install.sh --check-update; it may pause Cinder for it).
if [ "$want" != "$(cat "$rt/stamp" 2>/dev/null)" ] && [ -f "$data/install.sh" ] && [ -z "${{CINDERLAUNCH_CHECKED:-}}" ]; then
   CINDERLAUNCH_CHECKED=1 sh "$data/install.sh" --check-update --gui >>"$data/launcher.log" 2>&1
   [ -f "$0" ] && CINDERLAUNCH_CHECKED=1 exec "$0" "$@"
   exec "$bin" "$@"   # Cinder was uninstalled from the question
fi
# Paused (install.sh --check-update): no Cinder release supports this Discord build yet, so it starts
# without Cinder. The file names the build and the binary it was paused for.
if [ -f "$data/paused" ] && [ "$(sed -n 2p "$data/paused")" = "$(stat -Lc '%s %Y %i' "$bin" 2>/dev/null)" ]; then
   exec "$bin" "$@"
fi
if [ "$want" != "$(cat "$rt/stamp" 2>/dev/null)" ] || [ ! -f "$rt/libcinder.so" ]; then
   CINDER_DATA_DIR="$data" "$py" "$cli" --scan-only >>"$data/launcher.log" 2>&1
   case $? in
      0) ;;
      {relocated}) exec "$0" "$@" ;;   # Phoenix moved: this script was rewritten for it
      *) notify-send -a Cinder "Cinder could not start" "Starting Discord without it. Details: cinder --status" 2>/dev/null
         [ -x "$bin" ] && exec "$bin" "$@"
         exit 1 ;;
   esac
fi
# A runtime built with CINDER_SANITIZE=address: libasan goes first in LD_PRELOAD (write_preload; read after
# the scan above, which rewrites it).
pre=
[ -f "$rt/preload" ] && read -r pre <"$rt/preload"
CINDER_DATA_DIR="$data" LD_PRELOAD="$pre$rt/libcinder.so${{LD_PRELOAD:+:$LD_PRELOAD}}" CINDER_TARGET="$bin" CINDER_LAUNCHER="$0" CINDER_DESKTOP_ID={desktop_id} \\
   exec "$bin" "$@"
"""

DESKTOP = """[Desktop Entry]
Type=Application
Name=Discord
Comment=Discord with Cinder
Exec="{launcher}" %U
TryExec={launcher}
Icon={id}
Categories=Network;InstantMessaging;
StartupWMClass={id}
MimeType=x-scheme-handler/discord;
Terminal=false
""" + MARK + "\n"
# Byte for byte what the runtime writes back while Discord runs (platform/linux/os.cpp
# restore_url_handler), since Phoenix rewrites this file at every start.
URL_HANDLER = """[Desktop Entry]
Type=Application
Name=Discord URL Handler
NoDisplay=true
Exec="{launcher}" %u
TryExec={launcher}
Icon={id}
MimeType=x-scheme-handler/discord;
Terminal=false
X-Discord-Phoenix-Url-Handler=true
""" + MARK + "\n"


def launcher_path(conf=None):
    return (conf or {}).get("launcher") or os.path.expanduser("~/.local/bin/cinder")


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


def copy_app(root, runtime):
    """libcinder.so and every patcher module into <root>/app, replaced as a whole."""
    app = app_dir(root)
    new = app + ".new"
    shutil.rmtree(new, ignore_errors=True)
    os.makedirs(os.path.join(new, "patcher"))
    for path in glob.glob(os.path.join(HERE, "*.py")) + [SCAN_REQUIREMENTS]:
        shutil.copy2(path, os.path.join(new, "patcher"))
    shutil.copy2(runtime, os.path.join(new, "libcinder.so"))
    with open(os.path.join(new, "VERSION"), "w") as f:
        f.write(git_version(REPO) + "\n")
    old = app + ".old"
    shutil.rmtree(old, ignore_errors=True)
    if os.path.isdir(app):
        os.replace(app, old)
    os.replace(new, app)
    shutil.rmtree(old, ignore_errors=True)
    return app


def write_launcher(conf, root):
    launcher = launcher_path(conf)
    os.makedirs(os.path.dirname(launcher), exist_ok=True)
    # shlex.quote, not repr: Python's quoting is not the shell's (a path with a quote or a `$` would
    # be cut or run).
    q = shlex.quote
    body = LAUNCHER.format(version=conf.get("version", ""), mode=" --dev" if conf.get("dev") else "",
                           data=q(root), python=q(conf["python"]), cli=q(conf["cli"]), phoenix=q(conf["phoenix"]),
                           runtime=q(conf["runtime"]), relocated=EXIT_RELOCATED, desktop_id=q(desktop_id(conf)),
                           state=q(phoenix_watch(conf["phoenix"])))
    with open(launcher + ".new", "w") as f:
        f.write(body)
    os.chmod(launcher + ".new", 0o755)
    os.replace(launcher + ".new", launcher)
    return launcher


def is_ours(path):
    try:
        text = open(path).read()
    except OSError:
        return False
    # Entries from installers before the mark said only "Discord with Cinder".
    if MARK in text or "Comment=Discord with Cinder\n" in text:
        return True
    # Written by an older runtime: Exec is a Cinder launcher.
    return re.search(r'^Exec="?[^"\n]*/cinder"? ', text, re.M) is not None


def desktop_id(conf):
    v = conf.get("desktop_id", DEFAULT_DESKTOP_ID)
    return "" if v in ("", "none") else v


def desktop_files(conf):
    """(menu entry, discord:// handler) file names, or () with --desktop-id none."""
    i = desktop_id(conf)
    return (f"{i}.desktop", f"{i}.url-handler.desktop") if i else ()


def remove_desktop(root, names):
    """Cinder's entries with these names go; the ones they replaced come back."""
    apps = apps_dir()
    backup = os.path.join(root, "backup", "applications")
    for name in names:
        path = os.path.join(apps, name)
        if is_ours(path):
            os.remove(path)
        saved = os.path.join(backup, name)
        if os.path.isfile(saved):
            shutil.move(saved, path)
            log(f"restored {path}")
    if names and shutil.which("update-desktop-database"):
        subprocess.call(["update-desktop-database", apps], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def write_desktop(root, launcher, conf):
    """The menu entry and the discord:// handler under Phoenix's own desktop id, so they replace
    Phoenix's; files Cinder did not write are kept in <root>/backup for --uninstall."""
    names = desktop_files(conf)
    if not names:
        return
    apps = apps_dir()
    backup = os.path.join(root, "backup", "applications")
    os.makedirs(apps, exist_ok=True)
    for name in names:
        path = os.path.join(apps, name)
        if os.path.isfile(path) and not is_ours(path) and not os.path.exists(os.path.join(backup, name)):
            os.makedirs(backup, exist_ok=True)
            shutil.copy2(path, os.path.join(backup, name))
        body = (URL_HANDLER if "url-handler" in name else DESKTOP).format(launcher=launcher, id=desktop_id(conf))
        with open(path + ".new", "w") as f:
            f.write(body)
        os.replace(path + ".new", path)
    subprocess.call(["update-desktop-database", apps], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) \
        if shutil.which("update-desktop-database") else None
    if shutil.which("xdg-mime"):
        # xdg-mime (xdg-utils 1.2.1) writes mimeapps.list.new in the config folder and moves it over
        # mimeapps.list; with no such folder yet it sets nothing and leaves an empty .new behind.
        os.makedirs(config_dir(), exist_ok=True)
        subprocess.call(["xdg-mime", "default", names[1], "x-scheme-handler/discord"],
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def install(a, root):
    runtime = os.path.abspath(a.runtime or default_runtime())
    if not os.path.isfile(runtime):
        sys.exit(f"cinder: missing {runtime}: build it first (runtime/build.sh, or ./install-linux.sh)")
    phoenix, how = choose_phoenix(a.phoenix, root)
    if is_official(phoenix) and not official_selected():
        # The official launcher would start the Electron app and no longer update this build.
        sys.exit(f"cinder: {official_electron_message()}")
    python = ensure_scan_python(root)
    conf = load_conf(root)
    old_desktop = desktop_files(conf)
    conf.update({"phoenix": phoenix, "python": python, "dev": bool(a.dev), "installed": int(time.time())})
    if a.desktop_id is not None:
        conf["desktop_id"] = a.desktop_id
    if a.bindir:
        conf["launcher"] = os.path.join(os.path.abspath(os.path.expanduser(a.bindir)), "cinder")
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
        app = copy_app(root, runtime)
        conf.update({"runtime": os.path.join(app, "libcinder.so"), "cli": os.path.join(app, "patcher", "linux.py"),
                     "version": open(os.path.join(app, "VERSION")).read().strip()})
    save_conf(root, conf)
    launcher = write_launcher(conf, root)
    if conf.get("source"):
        for f in ("install.sh", "paused"):
            if os.path.isfile(os.path.join(root, f)):
                os.remove(os.path.join(root, f))
                log(f"removed {os.path.join(root, f)} (the one-line installer's; this checkout is installed now)")
    if old_desktop != desktop_files(conf):
        remove_desktop(root, [n for n in old_desktop if n not in desktop_files(conf)])
    write_desktop(root, launcher, conf)
    log(f"Phoenix: {phoenix} ({how})")
    running = running_phoenix(phoenix)
    if running and running != os.path.realpath(phoenix):
        log(f"the official app's older build {official_version(running) or running} is still running; "
            "Cinder starts with the build above once Discord fully restarts")
    log(f"installed Cinder {conf['version']}: {launcher}"
        + (f", the Discord menu entry and discord:// links ({desktop_id(conf)})" if desktop_files(conf) else
           " (menu entries left alone: --desktop-id none)"))
    if os.path.dirname(launcher) not in os.environ.get("PATH", "").split(":"):
        log(f"note: {os.path.dirname(launcher)} is not on PATH (the menu entry works regardless)")
    # Scan now, so the first start is instant (with the Python that has the packages).
    rc = subprocess.call([python, conf["cli"], "--scan-only"], env=dict(os.environ, CINDER_DATA_DIR=root))
    if rc == 0:
        log("ready: start Discord from the menu, or run `cinder`. `cinder --doctor` checks optional helpers.")
    return rc


def proc_exes():
    """The executables of running processes (real paths; a deleted file's " (deleted)" cut off)."""
    out = set()
    for pid in os.listdir("/proc"):
        if pid.isdigit():
            try:
                exe = os.readlink(f"/proc/{pid}/exe")
            except OSError:
                continue
            out.add(exe[:-len(" (deleted)")] if exe.endswith(" (deleted)") else exe)
    return out


def running_phoenix(phoenix):
    """The binary of a running Discord for this install, or None: phoenix itself, or for the official
    app any of its builds. After an official update the old build keeps running until Discord fully
    restarts (starts in between hand off to it), while linux.json already names the new one."""
    if not phoenix:
        return None
    mine = os.path.realpath(phoenix)
    want = {mine} | ({exe for _, exe in official_builds()} if is_official(phoenix) else set())
    running = proc_exes() & want
    return mine if mine in running else min(running) if running else None


def discord_running(phoenix):
    return running_phoenix(phoenix) is not None


def build_name(phoenix, root=None):
    """How status and doctor name a Phoenix build: the official app's folder version and Discord's
    release id, or the release id alone, or (root given) the binary's short hash."""
    rel = phoenix_release(phoenix) or (f"sha256-{phoenix_sha256(phoenix, root)[:12]}" if root else "")
    ver = official_version(phoenix)
    return f"{ver} ({rel})" if ver and rel else ver or rel or "?"


def undo_installer_extras(root):
    """Works through <root>/installer-undo (written by install/install.sh), last line first:
      remove<TAB>path<TAB>marker     delete path if it is still ours: a file that contains marker, or a
                                     link whose own text does (a link to a file with the marker is
                                     not the installer's, which writes files: it stays)
      restore<TAB>backup<TAB>path    move the saved original back, unless something else is there now
                                     (a link counts, dangling or not)
    install.sh undo_extras follows the same rules.
    A remove that fails fails the restores of its path too (linux_mode writes the restore of the
    user's own file before the remove of Cinder's): Cinder's file is still there, and the user's
    would otherwise only be left in backup/ with no line pointing at it.
    A line that fails stays in the file (the rest go), so its backup is not lost with the list;
    returns those lines."""
    path = os.path.join(root, "installer-undo")
    try:
        lines = open(path).read().splitlines()
    except OSError:
        return []
    failed, not_removed = [], set()
    for line in reversed(lines):
        parts = line.split("\t")
        try:
            if parts[0] == "remove" and len(parts) == 3:
                target, marker = parts[1], parts[2]
                if os.path.islink(target):
                    if marker in os.readlink(target):
                        os.remove(target)
                        log(f"removed {target}")
                elif os.path.isfile(target) and marker in open(target, errors="replace").read():
                    os.remove(target)
                    log(f"removed {target}")
            elif parts[0] == "restore" and len(parts) == 3:
                backup, target = parts[1], parts[2]
                if os.path.lexists(backup) and not os.path.lexists(target):
                    os.makedirs(os.path.dirname(target), exist_ok=True)
                    shutil.move(backup, target)
                    log(f"restored {target}")
            if parts[0] == "restore" and len(parts) == 3 and parts[2] in not_removed:
                raise OSError(f"{parts[2]} could not be removed, so {parts[1]} cannot go back there")
        except OSError as e:
            log(f"could not undo {line!r}: {e}")
            failed.insert(0, line)
            if parts[0] == "remove" and len(parts) == 3:
                not_removed.add(parts[1])
    if failed:
        with open(path + ".new", "w") as f:
            f.write("".join(line + "\n" for line in failed))
        os.replace(path + ".new", path)
    else:
        os.remove(path)
    return failed


def uninstall(root, purge, force):
    conf = load_conf(root)
    if conf.get("phoenix") and discord_running(conf["phoenix"]) and not force:
        sys.exit("cinder: quit Discord first (Cinder would put its discord:// handler back), or pass --force")
    # Installed by the one-line installer: its --uninstall does it all, also the Phoenix it downloaded
    # (install.conf, the only record of that, would go below with nothing left to find it by).
    # CINDER_INSTALLER: install.sh runs this itself, so its call does the work here.
    one_line = os.path.join(root, "install.sh")
    if not conf.get("source") and os.path.isfile(one_line) and not os.environ.get("CINDER_INSTALLER"):
        os.execvpe("sh", ["sh", one_line, "--uninstall"] + (["--purge"] if purge else []),
                   dict(os.environ, CINDER_INSTALLER="1", CINDER_DATA_DIR=root))
    owned = owned_phoenix(root)
    # What could not be undone keeps its line in installer-undo and its backup (the user's own
    # files the installer moved aside), also with --purge.
    keep = {"installer-undo", "backup"} if undo_installer_extras(root) else set()
    if keep:
        log(f"could not put back everything the installer changed: see {os.path.join(root, 'installer-undo')} "
            f"(the originals are in {os.path.join(root, 'backup')})")
    remove_desktop(root, desktop_files(conf))
    launcher = launcher_path(conf)
    if os.path.isfile(launcher) and "linux.py --install" in open(launcher).read():
        os.remove(launcher)
        log(f"removed {launcher}")
    if purge:
        if keep:
            for e in sorted(set(os.listdir(root)) - keep):
                p = os.path.join(root, e)
                try:
                    if os.path.isdir(p) and not os.path.islink(p):
                        shutil.rmtree(p)
                    else:
                        os.remove(p)
                except OSError as err:
                    log(f"could not remove {p}: {err}")
            left = sorted(os.listdir(root)) if os.path.isdir(root) else []
            log(f"removed {root} (settings, themes, user plugins, logs) except {', '.join(left)}" if left else
                f"removed {root} (settings, themes, user plugins, logs)")
        else:
            shutil.rmtree(root, ignore_errors=True)
            log(f"removed {root} (settings, themes, user plugins, logs)")
    else:
        for d in {"app", "runtime", "venv", "backup"} - keep:
            shutil.rmtree(os.path.join(root, d), ignore_errors=True)
        for f in ("symbols-cache.json", HASH_CACHE, "linux.json", "launcher.log", "install.sh", "install.conf", "paused"):
            try:
                os.remove(os.path.join(root, f))
            except OSError:
                pass
        log(f"kept your settings, themes and user plugins in {root} (--purge removes them)")
    log("uninstalled; Phoenix itself was never modified")
    if owned:
        log(f"the copy of Discord's app the one-line installer downloaded stays in {owned} "
            "(delete that folder to remove it)")
    return 0


def install_conf(root):
    """install.sh's install.conf (key=value lines; the last of a key counts, as its conf_get reads it)."""
    conf = {}
    try:
        for line in open(os.path.join(root, "install.conf"), errors="replace"):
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


def update(root):
    src = load_conf(root).get("source")
    script = os.path.join(src or "", "install-linux.sh")
    one_line = os.path.join(root, "install.sh")   # saved by install/install.sh (release installs)
    if not src and os.path.isfile(one_line):
        os.execvp("sh", ["sh", one_line, "--update"])
    if not src or not os.path.isfile(script):
        sys.exit("cinder: the checkout Cinder was installed from is gone; run install-linux.sh from a new one")
    if subprocess.call(["git", "-C", src, "pull", "--ff-only"]) != 0:
        log("git pull failed; installing the checkout as it is")
    os.execvp("sh", ["sh", script] + (["--dev"] if load_conf(root).get("dev") else []))


# ------------------------------------------------------------------ status and doctor

def status(root):
    conf = load_conf(root)
    if not conf:
        print("Cinder is not installed (run install-linux.sh from a checkout).")
        return 1
    print(f"Cinder {conf.get('version', '?')}{'  [dev: loads the checkout build]' if conf.get('dev') else ''}")
    print(f"  launcher   {launcher_path(conf)}")
    print(f"  data       {root}")
    ph = conf.get("phoenix", "")
    ok = os.path.isfile(ph)
    print(f"  Discord    {ph}{'' if ok else '  (missing: the next start searches for it)'}")
    running = running_phoenix(ph) if ok else None
    if ok:
        ph_hash = phoenix_sha256(ph, root)
        # A build without a release id (older ones say 0.1.0): the short hash names it, as in install.sh.
        later = running and running != os.path.realpath(ph)
        print(f"             Discord build {build_name(ph, root)}{' (from the next start)' if later else ''}")
        for line in official_notes(ph):
            print(f"             {line}")
        if later:
            # Phoenix's log is the running build's: an expiry there is the old build's, which the
            # build above replaces.
            if phoenix_expired(running):
                print("             the running older build says it has expired; the build above replaces it "
                      "when Discord fully restarts")
        elif phoenix_expired(ph):
            print("             EXPIRED: Discord says this build has expired and no longer connects; update your Phoenix install")
        try:
            cache = json.load(open(os.path.join(root, "symbols-cache.json")))
            hit = cache.get(ph_hash)
        except (OSError, ValueError):
            hit = None
        if hit:
            m = hit["map"]
            when = time.strftime("%Y-%m-%d %H:%M", time.localtime(hit.get("scanned", 0))) if hit.get("scanned") else "?"
            print(f"  scan       {m['version']}: {len(m['symbols'])} symbols, {len(m.get('fields', {}))} fields, "
                  f"scanned {when}{'' if hit.get('patcher') == patcher_hash() else ' (patcher changed: rescans at next start)'}")
            for name, err in hit.get("errors", []):
                print(f"             off: {name}: {str(err)[:100]}")
        else:
            print("  scan       not yet for this Discord build (happens at the next start)")
    so = conf.get("runtime", "")
    why = runtime_load_problem(so) if os.path.isfile(so) else None
    if why:
        print(f"  runtime    CANNOT LOAD on this system, so Discord starts without Cinder: {why[:160]}")
        print("             a Cinder release built for this system fixes it: cinder --update")
    if running and running != os.path.realpath(ph):
        # The official app updated while Discord ran: the old build runs on (with the Cinder it started
        # with) until Discord fully restarts.
        print(f"  running    yes, the older build {build_name(running)} ({running}); "
              "the build above starts when Discord fully restarts")
    else:
        print(f"  running    {'yes' if running else 'no'}")
    print_health(root)
    print(f"  logs       {os.path.join(root, 'vpcore.log')}, {os.path.join(root, 'launcher.log')}")
    return 0


def official_notes(ph):
    """status/doctor lines about the official app's Phoenix: Electron selected, an update waiting."""
    if not is_official(ph):
        return []
    out = [f"the official Discord app's Phoenix: follows {official_state()}"]
    if not official_selected():
        out.append("WARNING: " + official_electron_message())
    nxt = official_phoenix()
    if nxt and nxt != os.path.realpath(ph):
        out.append(f"update installed: {build_name(nxt)}; Cinder scans it and moves to it at the next start")
    return out


# vpcore.log lines that say a part of Cinder is off on this build (their wording is kept stable).
_OFF_LINE = re.compile(r"\boff\b|not found on this build|not in the symbol map|do not match this build")


def print_health(root):
    """What the last start of Discord set up: health.json (written by the runtime, core/health.cpp)
    for hooks and failed lookups, and the lines of the last start's log that turn a part off."""
    when = ""
    try:
        h = json.load(open(os.path.join(root, "health.json")))
        when = time.strftime("%Y-%m-%d %H:%M", time.localtime(os.path.getmtime(os.path.join(root, "health.json"))))
    except (OSError, ValueError):
        h = None
    if h:
        hooks = [e for e in h.get("entries", []) if e.get("kind") == "hook"]
        bad = [e for e in h.get("entries", []) if not e.get("ok")]
        print(f"  health     last start {when} on {h.get('build') or '?'}: "
              f"{sum(1 for e in hooks if e.get('ok'))} of {len(hooks)} hooks on, {len(bad)} lookups or hooks failed")
        for e in bad[:30]:
            print(f"             off: {e.get('kind')} {e.get('name')}: {e.get('why', '')}")
        if len(bad) > 30:
            print(f"             ... {len(bad) - 30} more in {os.path.join(root, 'health.json')}")
    else:
        print("  health     no report yet (written when Discord starts with Cinder)")
    lines = []
    try:
        with open(os.path.join(root, "vpcore.log"), errors="replace") as f:
            for line in f:
                if "vpcore loaded:" in line:
                    lines = []
                elif (_OFF_LINE.search(line) and "crash reports off" not in line   # (that one is Cinder's choice)
                      and not line[13:].startswith(("symbol ", "field ", "hook "))):
                    lines.append(line[13:].rstrip())
    except OSError:
        return
    if lines:
        print(f"  off        {len(lines)} parts off at the last start (vpcore.log):")
        for line in dict.fromkeys(lines):
            print(f"             {line[:140]}")


def doctor(root):
    """Each optional helper, what it is for, and how to get it."""
    import ctypes.util
    wayland = bool(os.environ.get("WAYLAND_DISPLAY"))
    checks = [
        ("notify", "notifications from plugins", ["notify-send"]),
        ("wayland-clip" if wayland else "x11-clip", "copying to the clipboard",
         ["wl-copy"] if wayland else ["xclip", "xsel"]),
        ("dialog", "file pickers (backup import/export, uploads)", ["zenity", "kdialog"]),
        ("open", "opening links and folders", ["xdg-open"]),
    ]
    missing = []
    print("Cinder doctor")
    for feature, what, progs in checks:
        have = next((p for p in progs if shutil.which(p)), None)
        print(f"  {'ok  ' if have else 'MISS'}  {what}: {have or ' or '.join(progs)}")
        if not have:
            missing.append(feature)
    curl = ctypes.util.find_library("curl")
    print(f"  {'ok  ' if curl else 'MISS'}  web requests from plugins (fetch): {curl or 'libcurl'}")
    if not curl:
        missing.append("curl")
    py = load_conf(root).get("python") or sys.executable
    scan_ok = subprocess.call([py, "-c", SCAN_IMPORTS], stderr=subprocess.DEVNULL) == 0
    print(f"  {'ok  ' if scan_ok else 'MISS'}  scanner packages ({' '.join(SCAN_PACKAGES)}) in {py}")
    conf = load_conf(root)
    ph = conf.get("phoenix", "")
    running = running_phoenix(ph) if os.path.isfile(ph) else None
    later = running and running != os.path.realpath(ph)   # the official app's old build runs on
    if not os.path.isfile(ph):
        print(f"  MISS  Discord (Phoenix): {ph or 'none'} not found: pass --phoenix PATH to install-linux.sh")
    elif not later and phoenix_expired(ph):
        print(f"  MISS  Discord (Phoenix): Discord says this build has expired; update your Phoenix install")
    else:
        print(f"  ok    Discord (Phoenix): {ph}")
    if os.path.isfile(ph):
        for line in official_notes(ph):
            print(f"  {'warn' if line.startswith('WARNING') else '--  '}  {line}")
        if later:
            print(f"  --    running: the older build {build_name(running)}, until Discord fully restarts"
                  f"{' (it says it has expired)' if phoenix_expired(running) else ''}")
    launcher = launcher_path(conf)
    print(f"  {'ok  ' if os.path.isfile(launcher) else 'MISS'}  launcher {launcher}")
    handler = ""
    if shutil.which("xdg-mime"):
        handler = subprocess.run(["xdg-mime", "query", "default", "x-scheme-handler/discord"],
                                 capture_output=True, text=True).stdout.strip()
    if desktop_files(conf):
        ours = handler in desktop_files(conf) and is_ours(os.path.join(apps_dir(), handler))
        print(f"  {'ok  ' if ours else 'warn'}  discord:// links: {handler or 'no handler'}")
    else:
        print(f"  --    discord:// links: left alone (--desktop-id none): {handler or 'no handler'}")
    if missing:
        hint = install_hint(missing)
        print(f"\nInstall the missing helpers with:\n  {hint}" if hint else
              "\nInstall the missing programs with your distribution's package manager.")
    else:
        print("\nEverything Cinder can use is there.")
    if not scan_ok:
        print("Scanner packages: they are set up at the next `cinder --rescan` (needs internet once).")
    return 0


# ------------------------------------------------------------------ main

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--phoenix", help="the Phoenix folder or an executable in it (default: see above)")
    ap.add_argument("--runtime", help="libcinder.so to install or load (default: the installed one, else "
                    "runtime/out/libcinder.so of this checkout)")
    ap.add_argument("--install", action="store_true", help="install Cinder for this user")
    ap.add_argument("--dev", action="store_true", help="with --install: load the checkout's build directly")
    ap.add_argument("--desktop-id", help="with --install: the desktop id whose menu entry and discord:// handler "
                    f"Cinder takes over (default {DEFAULT_DESKTOP_ID}; 'none': leave them alone)")
    ap.add_argument("--bindir", help="with --install: where the `cinder` launcher goes (default ~/.local/bin)")
    ap.add_argument("--uninstall", action="store_true", help="remove the launcher and menu entries")
    ap.add_argument("--purge", action="store_true", help="with --uninstall: also remove settings and plugins")
    ap.add_argument("--force", action="store_true", help="with --uninstall: even while Discord runs")
    ap.add_argument("--status", action="store_true", help="show what is installed and found")
    ap.add_argument("--doctor", action="store_true", help="check optional helper programs")
    ap.add_argument("--update", action="store_true", help="pull, rebuild and reinstall from the source checkout")
    ap.add_argument("--scan-only", action="store_true", help="write the symbol map, don't start Discord")
    ap.add_argument("--rescan", action="store_true", help="ignore the symbol cache")
    ap.add_argument("args", nargs="*", help="passed to Phoenix (after --)")
    a = ap.parse_args()
    if a.purge:
        a.uninstall = True

    root = data_dir()
    if a.install:
        return install(a, root)
    if a.uninstall:
        return uninstall(root, a.purge, a.force)
    if a.status:
        return status(root)
    if a.doctor:
        return doctor(root)
    if a.update:
        return update(root)

    conf = load_conf(root)
    phoenix, how = choose_phoenix(a.phoenix, root)
    runtime = a.runtime or conf.get("runtime") or default_runtime()
    if not os.path.isfile(runtime):
        sys.exit(f"cinder: missing {runtime} (reinstall: install-linux.sh)")
    relocated = False
    if conf and conf.get("phoenix") != phoenix and how not in ("--phoenix", "$CINDER_PHOENIX") and conf.get("python"):
        log(f"Discord updated (install-state/phoenix.toml): now {phoenix}" if how == "official" else
            f"Phoenix moved: now {phoenix}")
        conf["phoenix"] = phoenix
        save_conf(root, conf)
        write_launcher(conf, root)
        relocated = True
        if a.scan_only and not a.rescan:
            # The launcher runs again, rewritten for this binary, before anything is scanned: its
            # update check and pause then concern this build (after an official update, the paused
            # file names the new binary), and a paused build is never scanned.
            return EXIT_RELOCATED
    if a.rescan:
        ensure_scan_python(root)
    so = prepare(phoenix, runtime, root, a.rescan)
    if a.scan_only or a.rescan:
        return EXIT_RELOCATED if relocated else 0

    env = dict(os.environ)
    env["LD_PRELOAD"] = ":".join(p for p in [so, env.get("LD_PRELOAD", "")] if p)
    env["CINDER_TARGET"] = phoenix
    env["CINDER_DATA_DIR"] = root
    env.setdefault("CINDER_LAUNCHER", launcher_path(conf))
    os.execve(phoenix, [phoenix] + a.args, env)


if __name__ == "__main__":
    sys.exit(main())
