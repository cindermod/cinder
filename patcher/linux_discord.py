"""The end of a Discord build, and a new Discord in its place, on Linux (docs/updater.md).

Discord's new app stops connecting 14 days after it was built, unless it lies in Discord's own
install, which updates it (in_discords_install). This file reads when that is, warns from WARN
seconds before, and renews the copy that install/install.sh downloaded (install.conf phoenix_owned
with its .cinder-phoenix marker). Any other Discord belongs to somebody else: it only gets the
warning. The mode is Cinder's own updates' (launcher.json "updates", linux_update.mode_now):
auto, the default, doesn't ask, notify asks before it downloads, off downloads nothing and only warns.

1. refresh(), in the background (linux.py --update-check, which the launcher script runs every 6
   hours, also while Discord runs, and at every start once the build has ended): picks a build,
   downloads it next to the app, checks its SHA-256, unpacks it there and scans it. The installed app
   isn't touched. A build a Cinder release was tested with (the signed manifest's compat list) is
   taken as soon as there is one, or, when nobody is asked, once the installed one has EARLY seconds
   or less left; the newest one Discord offers only when the installed one has WARN seconds or less
   left, and only when the scan finds everything Cinder needs. Once the installed one has ended, a build
   that is only missing some of that is taken too, and the user is told what is off in it (less). The
   package is about 340 MB, so there is a pause before a build is downloaded whole again (AGAIN).
2. start(), before Discord starts (linux.py --discord-start): two renames, only while no program runs
   from the app's folder. The old app stays aside (.<folder>.cinder-old) until the new one has run for a while.
3. ran(), after Discord ended (linux.py --exited): the new one crashing at its start CRASH_LIMIT times
   puts the old one back. When there is none that still works, and it crashed with plugins off too, the next look
   gets another build as soon as there is one ("crashed" in the state; install.sh --update reads it too).
   A cut in the middle of the way back is no harm: start() finishes it.

install.sh (swap_note) writes the state for a Discord that somebody put in by hand, so 2 and 3 count for that one too.

<data>/discord.json is the state. "state" in it: "" (nothing waits), "ready" (unpacked and scanned),
"swapping" (between the renames: start() finishes it or puts the old app back; without "ready" it is the way back that
is not finished), "trial" (the new one is in, the old one still there)."""
import calendar, contextlib, errno, glob, hashlib, html, itertools, json, os, re, shutil, signal, subprocess, sys, tarfile, time
import urllib.error
import urllib.request

import buildinfo
import linux_desktop
import linux_update as LU
import net
from linux_update import U

LIFE = 14 * 86400            # seconds from a build's own date until Discord refuses it
WARN = 3 * 86400             # before the end: warn, and take a build no Cinder release was tested with
EARLY = 7 * 86400            # before the end: from here on a tested build is downloaded without a question (each is about 340 MB)
CHECK_EVERY = LU.CHECK_EVERY
RETRY_EVERY = 1800           # after a failed look or download
SAY_EVERY = 20 * 3600        # the same warning or question again
SAY_ENDED = 600              # and once the build has ended
ASK_SECS = 3600              # how long a question stays open
AGAIN = (0, 86400, 3 * 86400)   # the pause before a build is downloaded whole a second, a third and any further time
LET_START = 60               # a download that nobody asked for begins once Discord has run this long
NOTIFY_SECS = 5              # how long a notification may take
API = "https://discord.com/api/updates/distributions/phoenix/manifests/latest"
# Discord's package servers, as install.sh discord_url_ok (tools/test_package_address.py compares them)
PACKAGE = re.compile(r"https://(?:[a-z0-9-]+\.dl2|dl)\.discordapp\.net/distro/phoenix/(?!.*\.\.)[A-Za-z0-9._/-]+")
VERSION = re.compile(r"\d{1,9}(?:\.\d{1,9}){1,3}")
MAX_PACKAGE = 3 << 30
UNPACKED = 4                 # the room a download needs: the package and the app, about three times its size
KEY = "-".join(LU.OS_ARCH)
STATE = "discord.json"
LOCK = "discord.lock"
END = "discord-end"          # <data>/runtime/: when the installed build ends (epoch), for the launcher script
MARKER = ".cinder-phoenix"   # install.sh's: version, channel
FILES = ".cinder-phoenix-files"   # and what the download put into the folder (contents)
READY, SWAPPING, TRIAL = "ready", "swapping", "trial"
NO_NEWER = "there is no newer Discord yet"
CLOCK = ", or this computer's clock is wrong"
CRASHED = "it closed right after its start"
QUIT_HUNG = 142              # 128 + SIGALRM: Discord was quitting and got stuck in it, so runtime/platform/linux/exit.cpp ended it
BEFORE = " with another Cinder. It is tried again in the background, where the old one can come back"
WONT_DO = "doesn't work with this Cinder"
WAITS = "looks for another one and tells you when it is there"
USER_AGENT = "curl/8.5.0"    # what install.sh's downloads of the same files say (Discord refuses Python's own)

_log = LU._log


# ---------------------------------------------------------------- when a build ends

# What Discord's build leaves in the binary: the release name, when it was packaged (ms), the commit, and the build's
# date in seconds. The app compares that last number with the clock.
RELEASE = re.compile(rb"discord-desktop-phoenix@[0-9A-Za-z.+-]{5,80}?g([0-9a-f]{7})(?:\+integrated)?([0-9]{13})(\1[0-9a-f]{33})([0-9]{10})?")
DEV = re.compile(rb"-dev\.([0-9]{14})\.g([0-9a-f]{7})")   # the same date as text, UTC


def build_time(binary):
    """When this Discord was built (epoch), or None when the file doesn't say: never a guess."""
    import mmap
    try:
        with open(binary, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as m:
            hit = RELEASE.search(m)
            if not hit:
                return None
            if hit[4]:
                return _date(int(hit[4]))
            for dev in DEV.finditer(m):
                if dev[2] == hit[1]:
                    with contextlib.suppress(ValueError):
                        return _date(calendar.timegm(time.strptime(dev[1].decode(), "%Y%m%d%H%M%S")))
    except (OSError, ValueError):
        pass
    return None


# Discord's own install: <discord, discordptb or discordcanary>/phoenix-<version>/. A build there never ends; it is
# how the app itself decides (it looks at the folders its program is in). A copy elsewhere is never moved into one.
OWN_INSTALL = re.compile(r"/(?i:discord|discordptb|discordcanary)/(?:phoenix|app)-[0-9]+\.[0-9]+\.[0-9]+/")


def in_discords_install(binary):
    return bool(OWN_INSTALL.search(os.path.realpath(binary)))


def _date(secs):
    return secs if 1_700_000_000 < secs < 4_000_000_000 else None


def _stat_key(path):
    st = os.stat(path)
    return [os.path.realpath(path), st.st_size, st.st_mtime_ns, st.st_ino]


def end_of(binary, st, look=True):
    """When this Discord stops connecting (epoch), or None: not known, or never. Read once per file (st["binary"]).
    look=False: only if it was read before."""
    if in_discords_install(binary):
        return None
    try:
        key = _stat_key(binary)
    except OSError:
        return None
    known = st.get("binary")
    if not isinstance(known, dict) or known.get("stat") != key or not isinstance(known.get("built"), int):
        if not look:
            return None
        known = st["binary"] = {"stat": key, "built": build_time(binary) or 0}
    return known["built"] + LIFE if known["built"] else None


def day(t):
    return time.strftime("%d %B %Y", time.localtime(t)).lstrip("0")


def in_days(left):
    n = int(-(-left // 86400))
    return "today" if n <= 1 and left < 43200 else "in a day" if n <= 1 else f"in {n} days"


# ---------------------------------------------------------------- state

def state_path(root):
    return os.path.join(root, STATE)


def load(root):
    st = U.read_json(state_path(root))
    for k in ("ready", "trial", "asked", "refused", "skip", "whole"):
        if not isinstance(st.get(k), dict):
            st.pop(k, None)
    build = LU.installed_build(root)
    for r in (st.get("refused") or {}).values():   # (a crash can be the runtime's fault, which patcher_hash doesn't cover)
        if isinstance(r, dict) and r.get("cinder", build) != build:
            r["patcher"] = ""
    return st


def save(root, st):
    st["schema"] = 1
    U.write_json(state_path(root), st)


def lock(root, timeout=0):
    return U.file_lock(os.path.join(root, LOCK), timeout=timeout)


def _lately(at, now, secs):
    """Said or asked less than secs ago. A time that is still to come is from a clock that was wrong: it doesn't count."""
    return 0 <= now - (at or 0) < secs


def _again_in(root, secs):
    """The launcher script looks at the state file's age: make it due again in secs."""
    with contextlib.suppress(OSError):
        t = time.time() - CHECK_EVERY + secs
        os.utime(state_path(root), (t, t))


# ---------------------------------------------------------------- the copy Cinder downloaded

def marker(folder):
    """(version, channel) from the marker of a folder Cinder downloaded, or None."""
    path = os.path.join(folder, MARKER)
    try:
        if os.path.islink(folder) or os.path.islink(path) or os.stat(folder).st_uid != os.geteuid():
            return None
        with open(path, encoding="utf-8", errors="replace") as f:
            version, channel = (f.read(200).split("\n") + ["", ""])[:2]
    except OSError:
        return None
    if not VERSION.fullmatch(version):
        return None
    return version, channel if channel in ("ptb", "canary") else "stable"


def downloaded(binary):
    """The version of the Discord that Cinder downloaded, when binary is that program: the list of the download (contents) has its
    name and size. "" when it is another one in that folder, or there is no list; None for a folder without a marker."""
    program = os.path.realpath(binary)
    folder = os.path.dirname(os.path.dirname(program))
    if not os.path.lexists(os.path.join(folder, MARKER)):
        return None
    found = marker(folder)
    try:
        line = f" {os.stat(program).st_size} ./{os.path.relpath(program, folder)}\n"
        with open(os.path.join(folder, FILES), "rb") as f:
            return found[0] if found and os.fsencode(line) in f.read(1 << 20) else ""
    except OSError:
        return ""


def own_folder(root, lx, binary):
    """The folder of the Discord that Cinder starts, when Cinder downloaded it; else None."""
    folder = lx.install_conf(root).get("phoenix_owned")
    if not folder or not binary or not os.path.isabs(folder) or not marker(folder):
        return None
    return folder if os.path.realpath(binary).startswith(os.path.realpath(folder) + os.sep) else None


def beside(folder, end=""):
    """.<name>.cinder-next<end> next to the app: on its disk, and hidden from every search for Discord."""
    d, name = os.path.split(folder)
    return os.path.join(d, f".{name}.cinder-next{end}")


def aside(folder):
    """The old app's name while the new one is tried, install.sh's phoenix_aside. (<folder>.old may be the user's own copy.)"""
    d, name = os.path.split(folder)
    return os.path.join(d, f".{name}.cinder-old")


def failed(folder):
    """The names that apps which crashed get once the old one is back, until clear_failed() is through with them. (Not one of
    beside()'s, which drop() deletes whole: the person's own files can be in it.) The first Cinder for Linux used was_failed()."""
    d, name = os.path.split(folder)
    first = os.path.join(d, f".{name}.cinder-failed")
    yield first
    for n in itertools.count(2):
        yield f"{first}-{n}"


def was_failed(folder):
    return beside(folder, ".bad")


def _same_name(a, b):
    """For two paths in one folder. (The folder itself can be written in two ways: glob turns // into /.)"""
    return os.path.basename(a) == os.path.basename(b)


def in_use(*folders):
    """A program runs from one of these folders."""
    tops = tuple(os.path.realpath(f) + os.sep for f in folders)
    for pid in os.listdir("/proc"):
        if pid.isdigit():
            with contextlib.suppress(OSError):
                if os.readlink(f"/proc/{pid}/exe").startswith(tops):
                    return True
    return False


def running_for(folder):
    """How many seconds the oldest program from this folder has been running, or 0."""
    top, oldest = os.path.realpath(folder) + os.sep, 0
    with contextlib.suppress(OSError, ValueError, IndexError):
        with open("/proc/uptime") as f:
            up = float(f.read().split()[0])
        for pid in os.listdir("/proc"):
            if pid.isdigit():
                with contextlib.suppress(OSError, ValueError, IndexError):
                    if os.readlink(f"/proc/{pid}/exe").startswith(top):
                        with open(f"/proc/{pid}/stat") as f:
                            began = int(f.read().rpartition(")")[2].split()[19]) / os.sysconf("SC_CLK_TCK")
                        oldest = max(oldest, up - began)
    return oldest


def drop(folder, keep=None):
    """What a download left next to the app, except the package of the build keep."""
    for path in glob.glob(glob.escape(beside(folder)) + "*"):
        if keep and path == package_path(folder, keep) or _same_name(path, was_failed(folder)):
            continue
        if os.path.islink(path) or not os.path.isdir(path):
            with contextlib.suppress(OSError):
                os.remove(path)
        elif not buildinfo.mounted_in(path):
            shutil.rmtree(path, ignore_errors=True)


# install.sh's phoenix_list: a line for each file with its checksum, each link with its target, each folder.
CONTENTS = r"""cd "$1" && find . -type f ! -path ./.cinder-phoenix ! -path ./.cinder-phoenix-files -exec cksum '{}' + &&
find . -type l -exec sh -c 'for l; do t=$(readlink "$l") && printf "link %s\t%s\n" "$l" "$t" || exit 1; done' sh '{}' + &&
find . -type d ! -name . -exec printf 'dir %s\n' '{}' + &&
find . ! -type f ! -type l ! -type d -exec printf 'other %s\n' '{}' +"""


def contents(folder):
    """What is in this app's folder, without Cinder's own two files: a set of lines (bytes)."""
    p = subprocess.run(["sh", "-c", CONTENTS, "sh", folder], env={**os.environ, "LC_ALL": "C"}, stdin=subprocess.DEVNULL,
                       stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if p.returncode != 0:
        raise OSError(f"could not read everything in {folder}")
    return {line + b"\n" for line in p.stdout.split(b"\n") if line}


def _untouched(folder):
    """A download from before there was a list: nothing in it is newer than its marker, the last file of an install."""
    then = os.stat(os.path.join(folder, MARKER)).st_mtime_ns
    return then <= time.time_ns() and all(os.lstat(os.path.join(d, n)).st_ctime_ns <= then
                                          for d, dirs, files in os.walk(folder) for n in dirs + files if n != MARKER)


def clear(root, folder, path):
    """An app at path that isn't used any more goes, as far as Cinder's download put it there (install.sh clear_old). What
    else is in it is the person's: that stays, in <folder>.kept. Returns that folder, or None."""
    if not marker(path):
        return None
    if buildinfo.mounted_in(path):
        raise OSError(f"left {path} alone: another disk is (or may be) mounted in it")
    now, listed = contents(path), os.path.join(path, FILES)
    if os.path.isfile(listed) and not os.path.islink(listed):
        with open(listed, "rb") as f:
            was = set(f)
    else:
        was = now if _untouched(path) else set()
    if now <= was:
        away = beside(folder, ".old")   # (renamed first, so one that is cut short is never taken for an app)
        shutil.rmtree(away, ignore_errors=True)
        os.rename(path, away)
        shutil.rmtree(away, ignore_errors=True)
        return None
    top, dirs = os.fsencode(path), []
    for line in now & was:
        kind, _, name = line.rstrip(b"\n").partition(b" ")
        if kind == b"dir":
            dirs.append(name)
        elif kind != b"other":
            name = name.partition(b"\t")[0] if kind == b"link" else name.partition(b" ")[2]
            if name.startswith(b"./"):
                os.remove(os.path.join(top, name))
    for name in sorted(dirs, reverse=True):
        with contextlib.suppress(OSError):   # (something of the person's is in it)
            os.rmdir(os.path.join(top, name))
    n, kept = 1, folder + ".kept"
    while os.path.lexists(kept):
        n += 1
        kept = f"{folder}.kept-{n}"
    os.rename(path, kept)
    if os.path.realpath(kept).startswith(os.path.realpath(root) + os.sep):   # (as install.sh kept_phoenix: --purge deletes themes and userplugins)
        with open(os.path.join(kept, ".cinder-keep"), "w") as f:
            f.write("Discord's app was in this folder. Cinder left what else is in it, and never deletes it.\n")
    for name in (MARKER, FILES):
        with contextlib.suppress(FileNotFoundError):
            os.remove(os.path.join(kept, name))
    return kept


def _clear_old(root, folder, path, say, what="the old Discord's folder"):
    kept = clear(root, folder, path)
    if kept:
        _log(f"kept {kept}: not everything in {what} was Cinder's")
        say(f"Cinder kept files from {what}", f"Cinder did not put them there, or they were changed: {kept}. Look "
            "through it, then move or delete it yourself.")


def clear_failed(root, st, folder, say, again=False):
    """What is left of apps that crashed goes, but for the person's files. What can't be moved now waits for the next look.
    again: this is that look, so what still can't be moved is said, once ("stuck" in the state)."""
    folder = os.path.normpath(folder)
    first, said = next(failed(folder)), st.get("stuck") if isinstance(st.get("stuck"), list) else []
    stuck = []
    ours = [path for path in sorted(glob.glob(glob.escape(first) + "*"))   # (else another app's, called <folder>.cinder-failed)
            if re.fullmatch(r"(-\d+)?", path[len(first):])] + [was_failed(folder)]
    for path in ours:
        if not os.path.lexists(path) or in_use(path):
            continue
        try:
            if not marker(path):   # (nothing says what in it is Cinder's: only an empty one goes)
                os.rmdir(path)
            _clear_old(root, folder, path, say, "the folder of the Discord that crashed")
        except OSError as e:
            _log(f"{path} is still there: {e}")
            if again and path not in said:
                say("Files from the Discord that crashed are still there", f"Cinder could not clear this folder: {path}. If you put files "
                    "into Discord's folder, they are in it. Look through it, then move or delete it yourself.")
            if again or path in said:
                stuck.append(path)
    st.pop("stuck", None)
    if stuck:
        st["stuck"] = stuck


def package_path(folder, offer):
    return beside(folder, f".{offer['sha256'][:12]}.distro")


# ---------------------------------------------------------------- which build

def release_info(root):
    """What the newest Cinder release says about Discord builds (linux_update.py keeps it from the signed manifest)."""
    d = U.read_json(os.path.join(root, "update.json")).get("discord")
    return d if isinstance(d, dict) else {}


def _builds(info):
    b = info.get("builds")
    return {v: e for v, e in b.items() if VERSION.fullmatch(v) and isinstance(e, dict)} if isinstance(b, dict) else {}


def names_of(root, lx, info, binary, folder):
    """What a compat entry may call this Discord: its version, which only a copy Cinder downloaded tells, and the id
    install.sh linux_phoenix_build reads from the binary."""
    found = marker(folder) if folder else None
    names = [found[0]] if found else []
    names.append(lx.phoenix_release(binary))
    if any(str(e.get("release")).startswith("sha256-") for e in _builds(info).values()):
        names.append("sha256-" + lx.phoenix_sha256(binary, root)[:12])
    return [n for n in names if n]


def status_of(info, names):
    """The compat entry of a build, by its version or by the release id its binary carries, or {}."""
    for v, e in _builds(info).items():
        if v in names or (e.get("release") and e["release"] in names):
            return e
    return {}


def _version(v):
    return tuple(int(x) for x in v.split("."))


def ask_discord(channel, opener):
    """The newest build Discord offers on this channel. ValueError or OSError without a usable answer."""
    with contextlib.closing(opener(f"{API}?channel={channel}&platform=linux&arch=x64")) as r:
        answer = json.loads(r.read(1 << 20))
    try:
        full = answer["full"]
        version, url, sha = ".".join(str(n) for n in full["host_version"]), str(full["url"]), str(full["package_sha256"]).lower()
    except (KeyError, TypeError):
        raise ValueError("Discord's answer names no build")
    if not VERSION.fullmatch(version) or not re.fullmatch(r"[0-9a-f]{64}", sha):
        raise ValueError("Discord's answer names no build")
    if not PACKAGE.fullmatch(url) or f"/distro/phoenix/{channel}/" not in url:
        raise ValueError(f"Discord's answer names an address that isn't its {channel} packages': {url[:200]}")
    return {"version": version, "url": url, "sha256": sha, "channel": channel}


def refused(st, version, patcher, ended):
    """Why this Cinder doesn't take that build, or None. ended: the installed one no longer connects."""
    r = (st.get("refused") or {}).get(version)
    return str(r.get("why")) if isinstance(r, dict) and r.get("patcher") == patcher and not (ended and r.get("less")) else None


def refuse(st, version, patcher, why, lacks=(), **crash):
    """Remembers it for this Cinder. lacks: the functions it doesn't find in that build, when that is all there is against it.
    crash: cinder=its release, for one that crashed: load ends that with another release."""
    st.setdefault("refused", {})[version] = {"why": why, "patcher": patcher, **({"less": less(lacks)} if lacks else {}), **crash}


def left_out(root, lx, binary, version, now):
    """{version: why}: the builds that install.sh (discord_refused) doesn't put in place of this Discord by itself. None once it
    has ended: then any is better, as one that crashes only with Cinder opens without it. When this one crashes too, only others that do.
    One that crashed with another Cinder is left to refresh(), which can put the old one back: the installer can't."""
    st, patcher, end = load(root), lx.patcher_hash(), end_of(binary, {})
    if end and end <= now:
        return {}
    broken, looks = crashed(st, version, patcher), LU.mode_now(LU.config(U.Paths(root))) != "off"
    out = {}
    for v, r in (st.get("refused") or {}).items():
        why = refused(st, v, patcher, False)
        if not why and looks and not broken and isinstance(r, dict) and r.get("why") == CRASHED:
            why = CRASHED + BEFORE
        if why and (not broken or why == CRASHED):
            out[v] = why
    return out


def stuck(st, error, ended):
    """`cinder --update` can't get a new one now either: there is none, or it leaves that one out too (left_out)."""
    return error.startswith(NO_NEWER) or WONT_DO in error and not ended and (not st.get("crashed") or CRASHED in error)


def crashed(st, version, patcher):
    """Whether that build, the installed one, crashes at its start with this Cinder: nothing could go back in for it, or a
    person put it in again."""
    return refused(st, version, patcher, False) == CRASHED


def skipped(st, now):
    """The builds not to download again for now: {version: why}. One that has ended by this computer's clock, until the
    clock says otherwise, and one that would have to be downloaded whole again, for CHECK_EVERY or its pause. Forgets the others."""
    st["skip"] = {v: e for v, e in (st.get("skip") or {}).items() if isinstance(e, dict)
                  and (0 < e.get("end", 0) <= now or _lately(e.get("at"), now, e.get("for") or CHECK_EVERY))}
    return {v: str(e.get("why")) for v, e in st["skip"].items()}


def pick(root, st, now, current, channel, due, ended, bad, patcher, opener):
    """The build to put in place of current, or None. due: the installed one ends soon, has ended or doesn't work (bad)."""
    info, have = release_info(root), U.parse_version(LU.installed_build(root)) or (0, 0, 0)
    skip = skipped(st, now)

    def fits(v):
        return v != current and v not in skip and refused(st, v, patcher, ended) is None and (bad or _version(v) > _version(current))

    tested = []
    for v, e in _builds(info).items():
        url, built = str(e.get("url")), e.get("built")
        if e.get("status") in ("ok", "partial") and (U.parse_version(e.get("cinder")) or (9**9,)) <= have \
                and fits(v) and PACKAGE.fullmatch(url) and f"/distro/phoenix/{channel}/" in url \
                and isinstance(built, int) and built + LIFE - now > WARN and re.fullmatch(r"[0-9a-f]{64}", str(e.get("sha256"))):
            tested.append({"version": v, "url": url, "sha256": e["sha256"], "channel": channel, "tested": True})
    if tested:
        return max(tested, key=lambda o: _version(o["version"]))
    if not due:
        return None
    offer = ask_discord(channel, opener)
    e = status_of(info, (offer["version"],))
    if not fits(offer["version"]) or e.get("status") == "bad":
        return None
    if not e and info.get("unlisted", "try") != "try":
        raise ValueError(f"this Cinder doesn't support Discord {offer['version']} yet")
    if e and (U.parse_version(e.get("cinder")) or (0,)) > have:
        raise ValueError(f"Discord {offer['version']} needs Cinder {e.get('cinder')} or newer")
    return offer


# ---------------------------------------------------------------- download, unpack, scan

class _DiscordOnly(net.HttpsOnly):
    """Redirects only to an address of Discord's package servers."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not PACKAGE.fullmatch(newurl):
            raise urllib.error.URLError(f"redirected to {newurl[:200]} (not Discord's package servers)")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def open_url(url, start=0, timeout=60):
    if not (PACKAGE.fullmatch(url) or url.startswith(API + "?")):
        raise ValueError(f"refusing {url[:200]} (not Discord's)")
    headers = {"User-Agent": USER_AGENT}
    if start:
        headers["Range"] = f"bytes={start}-"
    return net.build_opener(_DiscordOnly()).open(urllib.request.Request(url, headers=headers), timeout=timeout)


class NoRoom(OSError):
    pass


class BadPackage(ValueError):
    """The package itself is at fault: the same one again would do no better."""


class Ended(Exception):
    """The new build has ended too, by this computer's clock."""

    def __init__(self, end):
        super().__init__(NO_NEWER + CLOCK)
        self.end = end


class Later(OSError):
    """This build was downloaded whole before, and nothing came of it: not again yet."""


def pause(st, version, now):
    """How long until this build may be downloaded whole again, in seconds."""
    w = st.get("whole") or {}
    n = w.get("times", 0) if w.get("version") == version else 0
    wait = AGAIN[min(n, len(AGAIN)) - 1] if n else 0
    return max(0, w.get("at", 0) + wait - now) if _lately(w.get("at"), now, wait) else 0


def note_whole(root, st, version, now):
    """The download of a whole package begins. Written down first, so that one that is cut short counts as well."""
    if pause(st, version, now):
        raise Later("it was downloaded before, and Cinder waits before it does that again")
    w = st.get("whole") or {}
    st["whole"] = {"version": version, "times": (w.get("times", 0) if w.get("version") == version else 0) + 1, "at": now}
    save(root, st)


class Gone(Exception):
    """The app this is for was uninstalled or changed meanwhile."""


class TurnedOff(Gone):
    """The person turned the updates off meanwhile."""


def need_room(folder, size, have=0):
    d = os.path.dirname(folder)
    need, free = size * UNPACKED - have, shutil.disk_usage(d).free
    if free < need:
        needs, there = f"{need / 1e9:.1f} GB", f"{free / 1e9:.1f} GB"   # (never the same number twice)
        raise NoRoom(f"not enough free space for a new Discord in {d}: it needs {needs}, "
                     + (f"{there} is free" if there != needs else f"and {max((need - free) / 1e6, 1):.0f} MB of that is missing"))


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def fetch(folder, offer, opener, begins=lambda whole: None, goes_on=lambda: None):
    """Discord's package next to the app, whole and checked. One that was cut short goes on where it stopped. begins(whole)
    before the first byte of it, or of its rest, is loaded: a try that gets no answer or finds no room doesn't count.
    goes_on() after each MB: it raises when nobody wants the rest."""
    path = package_path(folder, offer)
    have = os.path.getsize(path) if os.path.isfile(path) and not os.path.islink(path) else 0
    if have and _sha256(path) == offer["sha256"]:   # (from a look that failed after the download)
        return path
    resumed = have > 0
    if not have:
        with contextlib.suppress(OSError):
            os.remove(path)
    try:
        r = opener(offer["url"], have)
    except urllib.error.HTTPError as e:
        if not have or e.code != 416:   # (416: nothing is left to get, or it is another file)
            raise
        r, size = None, have
    if r is not None:
        with contextlib.closing(r):
            if have and getattr(r, "status", 200) != 206:
                have = 0
            size = have + int(r.headers.get("Content-Length") or 0)
            if not have < size <= MAX_PACKAGE:
                raise ValueError("Discord's server doesn't say how big the package is")
            need_room(folder, size, have)
            begins(not have)
            try:
                with open(path, "ab" if have else "wb") as out:
                    while chunk := r.read(1 << 20):
                        have += len(chunk)
                        if have > size:
                            break
                        out.write(chunk)
                        goes_on()
                    out.flush()
                    os.fsync(out.fileno())
            except OSError as e:
                if _disk_full(e):   # (kept for the next try otherwise)
                    with contextlib.suppress(OSError):
                        os.remove(path)
                raise
        if have < size:
            raise OSError(f"the download stopped at {have} of {size} bytes")
    if _sha256(path) != offer["sha256"]:
        os.remove(path)
        if resumed:   # (the half that was here can be what is wrong, after a power cut)
            return fetch(folder, offer, opener, begins, goes_on)
        raise BadPackage("the package Discord's server sent has the wrong SHA-256")
    return path


# (not from the folder Cinder was started in, where -c looks first; -I would miss a module of `pip install --user`)
IMPORT_BROTLI = "import sys; sys.path[:] = [p for p in sys.path if p]; import brotli"
PY_UNBROTLI = IMPORT_BROTLI + """
d = brotli.Decompressor()
while b := sys.stdin.buffer.read(1 << 20):
    sys.stdout.buffer.write(d.process(b))
sys.exit(0 if d.is_finished() else "the brotli stream ends early")"""
NODE_UNBROTLI = "process.stdin.pipe(require('zlib').createBrotliDecompress()).pipe(process.stdout)"

# The one version of the module that is taken from PyPI, as pip's requirements file: brotli's own wheels for x86-64 and
# Python 3.9 to 3.15, in this order. install.sh has the same.
BROTLI = r"""brotli==1.2.1 \
    --hash=sha256:ddc832886517c5009863209a4a292c4353967cd304ba55822d533e0d59eb6a60 \
    --hash=sha256:f760d9a9c441bfc87eee720ddb0946d3e19995b20983ae14038e033f1664efcb \
    --hash=sha256:6b3c3d5794212a54434b4856f808f7bdf7ad48eacadaadb5b2346fc9a639365a \
    --hash=sha256:4b9dd0173ca5e01d1eb307d3c184fe8c09bdc168ede560889b1018d216d38c61 \
    --hash=sha256:264fd5b200f6f6170cb551a4b9fcaabf8aa846ddaefe72db4d5f49f9d3743df9 \
    --hash=sha256:a998857af4fcd19920bdf5f30f0f1a23f38472a703d33e49168cd4fd32438377 \
    --hash=sha256:f00ff4b56caf151365c77988eb85a4a71eb26fe63047d4084d5614e06d65e3cf"""


def _quiet(cmd, timeout=None):
    return subprocess.call(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=timeout)


def decoder(folder):
    """The command that undoes brotli, as install.sh picks it; last a Python venv with the brotli module (from PyPI)."""
    if shutil.which("brotli"):
        return ["brotli", "-dc"]
    if shutil.which("node"):
        return ["node", "-e", NODE_UNBROTLI]
    if _quiet([sys.executable, "-c", IMPORT_BROTLI]) == 0:
        return [sys.executable, "-c", PY_UNBROTLI]
    venv = beside(folder, ".venv")
    py = os.path.join(venv, "bin", "python")
    wants = os.path.join(venv, "brotli.txt")
    made = _quiet([sys.executable, "-I", "-m", "venv", venv]) == 0
    if made:
        with open(wants, "w") as f:
            f.write(BROTLI + "\n")
    if not made or _quiet([py, "-I", "-m", "pip", "install", "--quiet", "--disable-pip-version-check", "--no-cache-dir", "--only-binary", ":all:", "--require-hashes",
                           "--no-deps", "-r", wants]) != 0:
        raise OSError("Discord's package can't be unpacked: install the program brotli")
    return [py, "-c", PY_UNBROTLI]


def _place(dest, name):
    """Where a name of the package's files/ goes below dest. ValueError for one that would leave it."""
    parts = [p for p in name.split("/") if p not in ("", ".")]
    if name.startswith("/") or ".." in parts or not parts:
        raise BadPackage(f"Discord's package has an entry outside its folder: {name[:200]}")
    return os.path.join(dest, *parts)


def _inside(dest, path):
    """Whether path is in dest, with the links on the way followed as the system would."""
    real = os.path.realpath(dest)
    return os.path.commonpath([real, os.path.realpath(path)]) == real


def unpack(package, decode, dest):
    """The package's files/ into dest: a brotli-compressed tar, which the command decode undoes. Plain files, folders and
    links inside it only."""
    os.makedirs(dest)
    limit = os.path.getsize(package) * 3 * UNPACKED
    with open(package, "rb") as f:
        p = subprocess.Popen(decode, stdin=f, stdout=subprocess.PIPE)
    tar = p.stdout
    assert tar
    links = []
    try:
        with tarfile.open(fileobj=tar, mode="r|") as t:
            for m in t:
                name = m.name[2:] if m.name.startswith("./") else m.name
                if not name.startswith("files/") or not name[6:].strip("/"):
                    continue
                path = _place(dest, name[6:])
                if not _inside(dest, os.path.dirname(path)):   # (by the links that are unpacked already)
                    raise BadPackage(f"Discord's package has an entry outside its folder: {name[:200]}")
                os.makedirs(os.path.dirname(path), exist_ok=True)
                if m.isdir():
                    os.makedirs(path, exist_ok=True)
                elif m.isfile():
                    limit -= m.size
                    if limit < 0:
                        raise BadPackage("Discord's package unpacks to far more than it should")
                    src = t.extractfile(m)
                    assert src
                    with src, open(path, "xb") as out:
                        shutil.copyfileobj(src, out, 1 << 20)
                        out.flush()
                        os.fsync(out.fileno())
                    os.chmod(path, m.mode & 0o755 | 0o600)
                elif m.issym():
                    _place(dest, os.path.normpath(os.path.join(os.path.dirname(name[6:]), m.linkname)))
                    os.symlink(m.linkname, path)
                    links.append((path, name))
                else:
                    raise BadPackage(f"Discord's package has something that is no file: {name[:200]}")
        for path, name in links:   # (at the end: a later link can change where an earlier one leads)
            if not _inside(dest, path):
                raise BadPackage(f"Discord's package has a link that leads out of its folder: {name[:200]}")
        while tar.read(1 << 20):   # (what tar doesn't read, or the decoder would stop on a closed pipe)
            pass
    except tarfile.TarError as e:
        with contextlib.suppress(subprocess.TimeoutExpired):   # (before the pipe is closed, which ends the decoder too)
            _decoder_lived(p.wait(5))
        raise BadPackage(f"Discord's package can't be read ({e})")
    finally:
        tar.close()
        rc = p.wait()
    _decoder_lived(rc)
    if rc != 0:
        raise BadPackage(f"Discord's package can't be read (the decoder ended with {rc})")


def _decoder_lived(rc):
    if rc < 0:   # (says nothing about the package)
        raise OSError(f"the program that unpacks Discord's package was killed (signal {-rc})")


# What is off without the functions that Cinder requires (cinder_symbols.required), by how their names begin. The other
# gateway_* ones only help the scan to find these.
PARTS = ((("gateway_utf8_", "gateway_decode_text", "gateway_on_message"), "plugins that use messages and other events"),
         (("settings_",), "Cinder's pages in Discord's settings"), (("icon_names",), "icons that plugins put into menus"))


def less(lacks):
    """What the user gets with a Discord in which Cinder doesn't find these functions."""
    if any(n.startswith("crash_reports_gate_") for n in lacks):   # (core/vpcore.cpp: Discord's crash reports would name Cinder)
        return "Cinder stays off in it until a Cinder update."
    parts = ", ".join(text for starts, text in PARTS if any(n.startswith(starts) for n in lacks))
    return f"Off in it until a Cinder update: {parts or 'parts of Cinder, perhaps'}."


def not_found(lacks):
    return f"Cinder doesn't find {', '.join(lacks[:5])} in it"


def scan_problem(root, lx, binary, old=None):
    """(why this Discord won't do with Cinder, or None, and the functions that Cinder requires and doesn't find in it).
    Its scan is kept, so the start with it needs none."""
    import cinder_symbols
    try:
        m, errors = lx.symbol_map(binary, os.path.join(root, "symbols-cache.json"), quiet=True)
    except lx.ScanFailed as e:
        return e.why, []
    except SystemExit as e:   # (no scanner, or it was killed: says nothing about this Discord)
        raise OSError(str(e.code))
    if lx.internal_errors(errors):
        return "Cinder's scan of it failed", []
    libs = lx.runtime_load_problem(binary)
    if libs and not (old and lx.runtime_load_problem(old)):
        return f"this system lacks something it needs: {libs}", []
    return None, [n for n in cinder_symbols.required("l") if n not in m["symbols"]]


def fetch_and_scan(root, lx, folder, offer, opener, binary, now, there, ended, begins=lambda whole: None,
                   goes_on=lambda: None):
    """The build of offer, ready next to the app, whose marker says there. ("", end, lacks) or (why it is refused, None, lacks);
    lacks: scan_problem. Raises when a try later may help: the package stays for it, unless it is at fault itself or the disk is full."""
    drop(folder, keep=offer)
    part = beside(folder, ".part")
    try:
        decode = decoder(folder)   # (first: without one the download is for nothing)
        package = fetch(folder, offer, opener, begins, goes_on)
        unpack(package, decode, part)
        new = lx.phoenix_binary(part)
        if not new or not new.startswith(os.path.realpath(part) + os.sep) or not os.access(new, os.X_OK):
            raise BadPackage("Discord's package has no Discord in it")
        built = build_time(new)
        if built and built + LIFE <= now:
            raise Ended(built + LIFE)
        why, lacks = scan_problem(root, lx, new, binary)
        if why or lacks and not ended:
            drop(folder)
            return why or not_found(lacks), None, lacks
        try:
            lines = sorted(contents(part))
            with open(os.path.join(part, FILES), "wb") as f:
                f.writelines(lines)
        except OSError as e:   # (without it, _untouched tells)
            if _disk_full(e):
                raise
            _log(f"could not write down what is in the new Discord: {e}")
        # Last: a folder with a marker is complete.
        with open(os.path.join(part, MARKER), "w") as f:
            f.write(f"{offer['version']}\n{offer['channel'] if offer['channel'] != 'stable' or not offer.get('tested') else 'pinned'}\n")
            f.flush()
            os.fsync(f.fileno())
        if marker(folder) != there:
            raise Gone
        os.rename(part, beside(folder))
    except Exception as e:
        drop(folder, keep=None if isinstance(e, (BadPackage, Ended, Gone)) or _disk_full(e) else offer)
        raise
    drop_all_but_ready(folder)
    return "", built + LIFE if built else 0, lacks


def _disk_full(e):
    return isinstance(e, OSError) and e.errno in (errno.ENOSPC, errno.EDQUOT)


def drop_all_but_ready(folder):
    for path in glob.glob(glob.escape(beside(folder)) + ".*"):
        if _same_name(path, was_failed(folder)):
            continue
        if os.path.isdir(path) and not os.path.islink(path):
            shutil.rmtree(path, ignore_errors=True)
        else:
            with contextlib.suppress(OSError):
                os.remove(path)


# ---------------------------------------------------------------- what the user sees

def _screen():
    return bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))


READY_TITLE, ENDED_TITLE = "A new Discord is ready", "This Discord no longer connects"


def close_windows(*titles):
    """Closes the user's windows of tell() that have one of these titles: what they say is no longer so, or is said again."""
    for pid in filter(str.isdigit, os.listdir("/proc")):
        with contextlib.suppress(OSError):
            if os.stat(f"/proc/{pid}").st_uid != os.getuid():
                continue
            with open(f"/proc/{pid}/cmdline", "rb") as f:
                args = f.read().decode(errors="replace").split("\0")[:-1]
            text = args[-1].removeprefix("--text=") if "--info" in args or "--msgbox" in args else ""
            if ("--title=Cinder" in args or "Cinder" in args) and text.startswith(tuple(t + "\n\n" for t in titles)):
                os.kill(int(pid), signal.SIGTERM)


def tell(title, body, window=False):
    """A notification. window, or no notify-send that works: a window that nobody has to answer."""
    said = False
    if shutil.which("notify-send"):
        with contextlib.suppress(OSError, subprocess.TimeoutExpired):   # (a start can wait for this)
            said = subprocess.call(["notify-send", "-a", "Cinder", "-i", linux_desktop.NAME, title, html.escape(body, quote=False)], stderr=subprocess.DEVNULL,
                                   timeout=NOTIFY_SECS) == 0
    if (said and not window) or not _screen():
        return
    close_windows(title)
    for cmd in (["zenity", "--info", "--title=Cinder", "--width=420", "--no-markup", f"--timeout={ASK_SECS}", f"--text={title}\n\n{body}"],
                ["kdialog", "--title", "Cinder", "--msgbox", f"{title}\n\n{body}"]):
        if shutil.which(cmd[0]):
            subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
            return


def ask(title, body, yes):
    """True for a yes, False for a no or no answer, None when there is nothing to ask with."""
    if not _screen():
        return None
    text = f"{title}\n\n{body}"
    for cmd in (["zenity", "--question", "--title=Cinder", "--width=420", "--no-markup", f"--ok-label={yes}",
                 "--cancel-label=Not now", f"--timeout={ASK_SECS}", f"--text={text}"],
                ["kdialog", "--title", "Cinder", "--yes-label", yes, "--no-label", "Not now", "--yesno", text]):
        if shutil.which(cmd[0]):
            with contextlib.suppress(OSError):
                try:
                    rc = _quiet(cmd, ASK_SECS + 60)
                except subprocess.TimeoutExpired:
                    return False
                if rc in (0, 1, 5):   # (yes, no, no answer in time; anything else: the window never opened)
                    return rc == 0
    return None


def _warning(end, now):
    if end <= now:
        return ENDED_TITLE, f"Discord stops every version 14 days after it was made. Yours ended on {day(end)}."
    return (f"Discord stops connecting {in_days(end - now)}",
            f"Discord stops every version 14 days after it was made. Yours ends on {day(end)}.")


# ---------------------------------------------------------------- the background look

def refresh(root, lx, opener=None, now=None, say=None, question=None):
    """--update-check: what the top of this file says under 1. Never touches the installed app."""
    now = time.time() if now is None else now
    try:
        return _refresh(root, lx, opener or open_url, now, say or tell, question or ask)
    except TimeoutError:      # another one is at it
        return 0
    except OSError as e:      # (a full disk, say: the state can't be saved either)
        _log(f"could not look after Discord's end: {e}")
        return 1


def _refresh(root, lx, opener, now, say, question):
    with lock(root):
        st = load(root)
        if st.get("state") == SWAPPING:   # the next start finishes it
            return 0
        binary = lx.load_conf(root).get("phoenix")
        if not binary or not os.path.isfile(binary):
            save(root, st)
            return 0
        end = end_of(binary, st)
        write_end(root, end)
        folder = own_folder(root, lx, binary)
        there = marker(folder) if folder else None
        info, mode = release_info(root), LU.mode_now(LU.config(U.Paths(root)))
        owned = lx.install_conf(root).get("phoenix_owned")
        if owned and os.path.isabs(owned):
            clear_failed(root, st, owned, say, again=True)
        mind_pause(root, lx, info, binary, folder, say)
        if st.get("state") == TRIAL and folder and running_for(folder) >= lx.CRASH_SECS:
            settle(root, st, folder, say)
        st.update(checked_at=now, error=None)
        left = end - now if end else None
        patcher = lx.patcher_hash()
        broken = bool(there) and crashed(st, there[0], patcher)
        installed = there or marker(lx.install_conf(root).get("phoenix_owned") or "")   # (also while `cinder --phoenix` took another one)
        st.pop("crashed", None)   # (another Discord or another Cinder may be here since)
        if installed and crashed(st, installed[0], patcher):
            st["crashed"] = installed[0]
        if st.get("state") == TRIAL and folder and left is not None and left > WARN and not broken:   # (the old one is still needed)
            save(root, st)
            return 0
        if not folder or not there or mode == "off":
            _forget(st, folder or lx.install_conf(root).get("phoenix_owned"))   # (Cinder starts another Discord by now)
            if left is not None and left <= WARN:
                _warn(root, lx, st, end, now, say, bool(folder))
            save(root, st)
            return 0
        current, channel = there
        bad = broken or status_of(info, (current,)).get("status") == "bad"
        if left is None:   # its end is unknown: go by when it was downloaded
            left = os.path.getmtime(os.path.join(folder, MARKER)) + LIFE - now
        due, ended = left <= WARN or bad, left <= 0
        if st.get("state") == READY:
            if _still_ready(root, lx, st, folder, current, now, patcher):
                if left <= 0 and in_use(folder):   # (else this very start puts it in)
                    _say_ready(st, say, window=True)
                save(root, st)
                return 0
            _forget(st, folder)
        try:
            offer = pick(root, st, now, current, channel, due, ended, bad, patcher, opener)
        except Exception as e:   # (the network, the answer, the disk)
            return _failed(root, lx, st, end, now, say, due, f"could not look for a new Discord: {e}")
        if offer is None:
            drop(folder)
            skip = skipped(st, now)
            if not skip:   # (else a yes still counts)
                st.pop("wanted", None)
            if due:
                why = next(filter(None, (refused(st, v, patcher, ended) for v in st.get("refused") or {} if _version(v) > _version(current))), None)
                return _failed(root, lx, st, end, now, say, due, f"the new Discord {WONT_DO} ({why})" if why else
                               next(iter(skip.values()), NO_NEWER + ("" if left > 0 else CLOCK)), every=CHECK_EVERY)
            save(root, st)
            return 0
        agreed = st.get("wanted") == offer["version"]
        known = (st.get("refused") or {}).get(offer["version"]) or {}
        off = known.get("less") if known.get("patcher") == patcher else None
        if mode == "auto" and not agreed and not bad and left > EARLY:
            save(root, st)
            return 0
        if mode == "notify" and not agreed:
            asked = st.get("asked") or {}
            if asked.get("version") == offer["version"] and (not due or _lately(asked.get("at"), now, SAY_EVERY if left > 0 else SAY_ENDED)):
                save(root, st)
                return 0
            st["asked"] = {"version": offer["version"], "at": now}
            save(root, st)
        else:
            question = None
            if mode == "auto":
                save(root, st)
    if question:
        if not _wanted(root, lx, offer, end, now, bad, say, question, off):
            return 0
        say("Downloading a new Discord", "This takes a few minutes. You can go on using Discord meanwhile.")
    elif left > 0 and (not broken or in_use(folder)):   # (else no Discord opens that it could slow down)
        time.sleep(max(0, LET_START - running_for(folder)))

    def ours():   # (an uninstall can leave this Discord where it is)
        return own_folder(root, lx, lx.load_conf(root).get("phoenix")) == folder and marker(folder) == (current, channel)
    if not ours():   # (before the lock, which would make the data folder again)
        return 0
    with lock(root, timeout=60):   # (a yes isn't lost to another look, which takes a moment)
        st = load(root)
        if st.get("state") in (READY, SWAPPING) or not ours():   # changed while the question was open
            return 0
        if LU.mode_now(LU.config(U.Paths(root))) != mode:   # (another choice by now: the next look goes by that)
            return 0
        if question:   # (without one nobody said yes, and a later "notify" asks)
            st["wanted"] = offer["version"]
        save(root, st)

        def begins(whole):
            if not ours():   # (uninstalled meanwhile: the state isn't written again)
                raise Gone
            if whole:
                note_whole(root, st, offer["version"], now)
            if mode == "auto" and end and left <= 0 and not _lately(st.get("told_at"), now, SAY_ENDED):
                st["told_at"] = now    # (the person sees a Discord that can't connect)
                say(_warning(end, now)[0], "Cinder downloads a new one now, which takes a few minutes. It tells you when it is ready.")

        def goes_on():
            if not ours():
                raise Gone
            if LU.mode_now(LU.config(U.Paths(root))) == "off":
                raise TurnedOff
        try:
            why, new_end, lacks = fetch_and_scan(root, lx, folder, offer, opener, binary, now, (current, channel), ended, begins, goes_on)
        except TurnedOff:
            st.pop("wanted", None)
            save(root, st)
            _log(f"the download of Discord {offer['version']} was stopped: the updates are off now")
            return 0
        except Exception as e:   # (the network, the answer, the disk)
            if isinstance(e, Gone) or not ours():   # uninstalled: nothing of ours may come back
                drop(folder)
                return 0
            if isinstance(e, Ended):
                st.setdefault("skip", {})[offer["version"]] = {"why": str(e), "end": e.end}
                return _failed(root, lx, st, end, now, say, due, str(e), every=CHECK_EVERY)
            error = f"could not get Discord {offer['version']}: {e}"
            half = os.path.exists(package_path(folder, offer))
            wait = pause(st, offer["version"], now) if not half or isinstance(e, Later) else 0
            if isinstance(e, BadPackage) or wait:   # (skipped, so that Discord's newest gets its turn)
                st.setdefault("skip", {})[offer["version"]] = {"why": error, "at": now, "for": max(CHECK_EVERY, wait)}
            # (soon again only when that doesn't mean the whole download again)
            soon = not wait and (half or isinstance(e, (NoRoom, urllib.error.URLError)))
            return _failed(root, lx, st, end, now, say, due, error,
                           RETRY_EVERY if soon else CHECK_EVERY, room=isinstance(e, NoRoom))
        if not ours():
            drop(folder)
            return 0
        st.pop("wanted", None)
        st.pop("whole", None)
        if why:
            refuse(st, offer["version"], patcher, why, lacks)
            return _failed(root, lx, st, end, now, say, due, f"Discord {offer['version']} {WONT_DO} ({why})",
                           every=CHECK_EVERY)
        (st.get("refused") or {}).pop(offer["version"], None)
        st.update(state=READY, error=None, ready={"version": offer["version"], "from": current, "end": new_end, "patcher": patcher, "old_end": end or 0,
                                                  **({"less": less(lacks)} if lacks else {})})
        save(root, st)
        _log(f"Discord {offer['version']} is downloaded and scanned; it goes in at the next start of Discord"
             + (f". {not_found(lacks)}, and the installed one has ended. {less(lacks)}" if lacks else ""))
        _say_ready(st, say, window=left <= 0,
                   how=None if question or mode != "auto" else (LU.command(root, lx), "yours doesn't work with Cinder" if bad else
                                                               f"yours stops connecting on {day(end)}" if end else "yours is old"))
    return 0


def _wanted(root, lx, offer, end, now, bad, say, question, off):
    """off: what is off in this build (less), when an earlier look found that."""
    title, why = _warning(end, now) if end and end - now <= WARN else ("A new Discord is available", "")
    if bad:
        title, why = "This Discord doesn't work with Cinder", ""
    about = off or ("Cinder was tested with it." if offer.get("tested") else "Cinder wasn't tested with it yet and checks it first.")
    answer = question(title, f"{why} Download Discord {offer['version']} now (about 340 MB)? {about} It goes in the next time "
                             "Discord starts.".lstrip(), "Download")
    if answer is None:
        say(title, f"{why} To get a new one, quit Discord and run {LU.command(root, lx)} --update in a terminal.".lstrip())
    return answer is True


def _say_ready(st, say, window=False, how=None):
    """how: Cinder did it by itself, and yours still connects: (Cinder's command, why it did)."""
    version = st["ready"]["version"]
    say(READY_TITLE, f"Cinder downloaded Discord {version}, because {how[1]}. It goes in the next time Discord starts. "
        f"To be asked before the next download, run `{how[0]} --updates notify`." if how and not window else
        " ".join(filter(None, (f"Quit Discord and open it again to get Discord {version}.", st["ready"].get("less")))), window)


def _failed(root, lx, st, end, now, say, due, why, every=RETRY_EVERY, room=False):
    """Nothing changed: remember why, and warn when the installed one ends soon."""
    _log(why)
    st["error"] = why
    if due and end and end - now <= WARN:
        _warn(root, lx, st, end, now, say, True, why)
    elif room and not _lately(st.get("warned_at"), now, SAY_EVERY):
        st["warned_at"] = now
        say("No room for a new Discord", why[0].upper() + why[1:] + ".")
    save(root, st)
    _again_in(root, every)
    return 0


def _warn(root, lx, st, end, now, say, own, why=None):
    if _lately(st.get("warned_at"), now, SAY_EVERY if end > now else SAY_ENDED):
        return
    st["warned_at"] = now
    title, body = _warning(end, now)
    no_way = bool(why) and stuck(st, why, end <= now)
    how = "" if no_way else \
        f"To get a new one{' now' if why else ''}, quit Discord and run {LU.command(root, lx)} --update in a terminal." if own else \
        "Cinder didn't install it and doesn't replace it: get a newer one where you got this one."
    say(title, " ".join(x for x in (body, f"Cinder tried: {why}. It {WAITS if no_way and WONT_DO in why else 'tries again later'}." if why else "",
                                 how) if x), end <= now)


def _still_ready(root, lx, st, folder, current, now, patcher):
    r, new = st.get("ready") or {}, beside(folder)
    found = marker(new)
    if not found or found[0] != r.get("version") or r.get("from") != current or (r.get("end") and r["end"] <= now):
        return False
    if r.get("patcher") == patcher:
        return True
    why, lacks = scan_problem(root, lx, lx.phoenix_binary(new), lx.phoenix_binary(folder))   # another Cinder is here since
    ended = bool(r.pop("less", None)) or 0 < (r.get("old_end") or 0) <= now   # (less: only taken because the old one has)
    if why or lacks and not ended:
        refuse(st, r["version"], patcher, why or not_found(lacks), lacks)
        return False
    r["patcher"] = patcher
    if lacks:
        r["less"] = less(lacks)
    return True


def _forget(st, folder):
    """Nothing waits any more: the download goes."""
    if st.get("state") == READY:
        st["state"] = ""
    st.pop("ready", None)
    if folder:
        drop(folder)


def write_end(root, end):
    path = os.path.join(root, "runtime", END)
    with contextlib.suppress(OSError):
        if not end:
            os.remove(path)
        elif os.path.isdir(os.path.dirname(path)):
            with open(path + ".new", "w") as f:
                f.write(f"{end}\n")
            os.replace(path + ".new", path)


def mind_pause(root, lx, info, binary, folder, say):
    """A Discord the newest release calls bad starts without Cinder (<data>/paused, as install.sh writes it), until a
    release takes that back."""
    path = os.path.join(root, "paused")
    names = names_of(root, lx, info, binary, folder)
    e = status_of(info, names)
    try:
        with open(path) as f:
            build, for_file = (f.read().split("\n") + ["", ""])[:2]
    except OSError:
        build = for_file = None
    now_file = lx.stamp(binary, binary).split("|")[0]
    if e.get("status") == "bad":
        if for_file != now_file:
            with open(path + ".new", "w") as f:
                f.write(f"{names[0]}\n{now_file}\n")
            os.replace(path + ".new", path)
            say("Cinder doesn't work with this Discord", "Discord starts without Cinder until a Cinder or Discord update fixes it.")
    elif build in names and ((U.parse_version(e.get("cinder")) or (0,)) <= (U.parse_version(LU.installed_build(root)) or (0,)) if e
                             else info.get("unlisted") == "try"):   # (as install.sh supported)
        os.remove(path)
        _log(f"Discord {build} works with this Cinder: no longer paused")


# ---------------------------------------------------------------- the swap, at a start

def start(root, lx, now=None, say=None):
    """--discord-start: puts a Discord that is ready in place of the old one, or finishes a swap that was cut short.
    EXIT_RELAUNCH when the app changed. Whatever goes wrong, an app is there afterwards."""
    try:
        with lock(root, timeout=15):
            return _start(root, lx, time.time() if now is None else now, say or tell)
    except (TimeoutError, OSError, ValueError) as e:
        _log(f"the new Discord was not put in: {e}")
        return 0


def _start(root, lx, now, say):
    st = load(root)
    folder = lx.install_conf(root).get("phoenix_owned")
    if not folder or not os.path.isabs(folder):
        return 0
    old, new, r = aside(folder), beside(folder), st.get("ready") or {}
    if not os.path.lexists(folder) and marker(old):   # (cut short between two renames, whatever the state says)
        os.rename(old, folder)
    if st.get("state") not in (READY, SWAPPING):
        return 0
    if st["state"] == READY and LU.mode_now(LU.config(U.Paths(root))) == "off":   # (the next look deletes it)
        return 0
    if st["state"] == SWAPPING:
        if not r:
            return lx.EXIT_RELAUNCH if _go_back(root, lx, st, folder, say) else 0
        have = marker(folder)
        if have and have[0] == r.get("version"):
            return _swapped(root, lx, st, folder, now, say)
        tried = have and have[0] == (st.get("trial") or {}).get("version") and marker(old)   # (install.sh had not begun yet)
        st["state"] = READY if marker(new) else TRIAL if tried else ""
        save(root, st)
    binary = lx.load_conf(root).get("phoenix")
    there = marker(folder)
    if not there or not own_folder(root, lx, binary) or in_use(folder, old):
        return 0
    if not _still_ready(root, lx, st, folder, there[0], now, lx.patcher_hash()):
        _forget(st, folder)
        save(root, st)
        return 0
    _clear_old(root, folder, old, say)
    if os.path.lexists(old):
        raise OSError(f"{old} is in the way")
    st["state"] = SWAPPING
    save(root, st)
    try:
        os.rename(folder, old)
        os.rename(new, folder)
    except OSError:
        if not os.path.lexists(folder):
            os.rename(old, folder)
        st["state"] = READY
        save(root, st)
        raise
    return _swapped(root, lx, st, folder, now, say)


def _swapped(root, lx, st, folder, now, say):
    r = st.pop("ready")
    st.update(state=TRIAL, trial={"version": r["version"], "from": r.get("from"), "old_end": r.get("old_end") or 0, "crashes": 0}, error=None)
    st.pop("warned_at", None)
    st.pop("crashed", None)
    if own_folder(root, lx, lx.load_conf(root).get("phoenix")):   # (else `cinder --phoenix` took another one since install.sh put it in)
        _point_at(root, lx, folder)
    save(root, st)
    drop(folder)   # (what waited while install.sh put in this one)
    write_end(root, r.get("end"))
    _log(f"Discord {r['version']} is in (it was {r.get('from')})")
    close_windows(READY_TITLE, ENDED_TITLE)
    if not r.get("patcher"):   # (install.sh put it in, so the person knows)
        return lx.EXIT_RELAUNCH
    end = r.get("old_end") or 0
    say("You have a new Discord", f"Cinder put Discord {r['version']} in place of {r.get('from')}"
        + (f", which {'stopped' if end <= now else 'stops'} connecting on {day(end)}." if end else ".") + (" " + r["less"] if r.get("less") else ""))
    return lx.EXIT_RELAUNCH


def _point_at(root, lx, folder):
    """linux.json, install.conf and the launcher name the binary that is in folder now."""
    binary, conf, found = lx.phoenix_binary(folder), lx.load_conf(root), marker(folder)
    if not binary or not found:
        raise OSError(f"no Discord in {folder}")
    with open(os.path.join(folder, MARKER)) as f:
        channel = (f.read(200).split("\n") + ["", ""])[1]
    LU.set_install_conf(root, phoenix=binary, discord_build=found[0], channel=channel, skipped="")
    if conf.get("phoenix") != binary:
        conf["phoenix"] = binary
        lx.save_conf(root, conf)
        lx.write_launcher(conf, root)
    lx.carry_trial(root)


def settle(root, st, folder, say):
    """The new Discord works: the old one goes."""
    try:
        _clear_old(root, folder, aside(folder), say)
    except OSError as e:
        _log(f"the old Discord is still there: {e}")
    st.pop("trial", None)
    st["state"] = ""
    _log("the new Discord runs: the old one is deleted")


def _whole(lx, path):
    """An app that can go back in: a delete that was cut short leaves a part of it, with the marker."""
    return bool(marker(path) and lx.phoenix_binary(path))


def closes_at_start(root, lx):
    """The version of the Discord that Cinder starts, when that closes right after its start and none was there to go back to. Else ""."""
    folder = own_folder(root, lx, lx.load_conf(root).get("phoenix"))
    here = (marker(folder) or ("",))[0] if folder else ""
    return here if here and load(root).get("crashed") == here else ""


def no_better(root, lx, rc, say=None):
    """linux.py --exited-without: a broken Discord closed right after its start without Cinder too, so none opens. True: look for
    another one now."""
    here = closes_at_start(root, lx)
    if not here or lx.exit_kind(rc) == "killed":
        return False
    looks = LU.mode_now(LU.config(U.Paths(root))) != "off"
    _log(f"Discord {here} closed right after its start without Cinder too")
    (say or tell)("This Discord doesn't work", f"Discord {here} closes right after its start, also without Cinder. "
                  + (f"Cinder {WAITS}." if looks else f"To get another one, run {LU.command(root, lx)} --update in a terminal."))
    return looks


def _way_back(lx, st, trial, folder, patcher, now):
    """Whether the Discord from before the trial could go back in and works."""
    return _whole(lx, aside(folder)) and not 0 < trial.get("old_end", 0) <= now and not refused(st, trial.get("from"), patcher, False)


def first_crash(root, lx, rc, now=None):
    """(title, text) once a new Discord has closed right after its start for the first time, with the code rc (linux.py exited), else None."""
    st = load(root)
    t, folder = st.get("trial") or {}, lx.install_conf(root).get("phoenix_owned")
    if st.get("state") != TRIAL or t.get("crashes") != 1 or not folder or rc in (0, QUIT_HUNG):
        return None
    back = _way_back(lx, st, t, folder, lx.patcher_hash(), time.time() if now is None else now)
    return ("The new Discord closed right after its start", "Open Discord again. If that happens once more, "
            + ("Cinder puts the old one back." if back else "Cinder tries it with your plugins and themes off." if lx.exit_kind(rc) == "crash"
               else f"run {LU.command(root, lx)} --update in a terminal to look for another one."))


def _go_back(root, lx, st, folder, say):
    """The old Discord comes back for the one on trial, which crashes. What this does is saved before the first rename (see
    "swapping"), so that start() can finish it wherever it is cut short. True when the old one is in."""
    t, old, here = st.get("trial") or {}, aside(folder), (marker(folder) or ("",))[0]
    if here and here == t.get("version") and _whole(lx, old):
        if in_use(folder, old):
            return False
        refuse(st, here, lx.patcher_hash(), CRASHED, cinder=LU.installed_build(root))
        st.update(state=SWAPPING, error=f"Discord {here} {WONT_DO} ({CRASHED})")
        st.pop("ready", None)
        save(root, st)
        bad = next(path for path in failed(folder) if not os.path.lexists(path))
        try:
            os.rename(folder, bad)
            os.rename(old, folder)
        except OSError:   # (the next crash tries it again)
            if not os.path.lexists(folder):
                os.rename(bad, folder)
            st["refused"].pop(here)
            st.update(state=TRIAL, error=None)
            save(root, st)
            raise
    elif not here or here != t.get("from"):   # (the old one is gone, or somebody put another one in)
        st.pop("trial", None)
        st["state"] = ""
        save(root, st)
        return False
    _point_at(root, lx, folder)
    st.pop("trial")
    st["state"] = ""
    save(root, st)
    write_end(root, t.get("old_end"))
    clear_failed(root, st, folder, say)
    drop(folder)
    _log(f"Discord {t['version']} closed {t.get('crashes')} times right after its start: Discord {t['from']} is back")
    say("The old Discord is back", f"Discord {t['version']} closed right after it started, so Cinder put Discord {t['from']} back.")
    return True


def _note_crash(root, lx, st, version):
    """The installed Discord crashes at its start, and no older one can go back in: the next look gets another one."""
    patcher = lx.patcher_hash()
    if st.get("crashed") == version and crashed(st, version, patcher):   # (else it was noted for another Cinder)
        return
    refuse(st, version, patcher, CRASHED, cinder=LU.installed_build(root))
    st["crashed"] = version
    save(root, st)
    _again_in(root, 0)
    _log(f"Discord {version} closes right after its start, and there is no older one that works: the next look gets another one")


def crashes(root, lx):
    """--exited: Discord crashed with plugins off too, also when it isn't on trial. `cinder --update` takes a newer one then."""
    try:
        folder = own_folder(root, lx, lx.load_conf(root).get("phoenix"))
        found = marker(folder) if folder else None
        if found:
            with lock(root, timeout=15):
                _note_crash(root, lx, load(root), found[0])
    except (TimeoutError, OSError, ValueError) as e:
        _log(f"could not note that Discord crashes: {e}")


def ran(root, lx, rc, secs, now=None, say=None):
    """--exited, while a new Discord is on trial. True when the old one is back: start again."""
    now = time.time() if now is None else now
    st, good = load(root), secs >= lx.CRASH_SECS
    try:
        mine = own_folder(root, lx, lx.load_conf(root).get("phoenix"))   # (None after `cinder --phoenix`: another one ran)
        here = (marker(mine) or ("",))[0] if mine else ""
        works = good and (st.get("crashed") == here or crashed(st, here, lx.patcher_hash()))   # (after all)
        if st.get("state") != TRIAL and not works:   # (without the lock, which a download may hold for minutes)
            return False
        with lock(root, timeout=15):
            st = load(root)
            if works:
                (st.get("refused") or {}).pop(here, None)
                st.pop("crashed", None)
                save(root, st)
            t, folder = st.get("trial"), lx.install_conf(root).get("phoenix_owned")
            if st.get("state") != TRIAL or not t or not folder or lx.exit_kind(rc) == "killed":
                return False
            if not mine:
                return False
            have = marker(folder)
            if not have or have[0] != t.get("version") or good:
                settle(root, st, folder, say or tell)
                save(root, st)
                return False
            if rc in (0, QUIT_HUNG):   # (a second Discord that handed its link to the first; a quit)
                return False
            t["crashes"] = t.get("crashes", 0) + 1
            save(root, st)
            patcher = lx.patcher_hash()
            if t["crashes"] < lx.CRASH_LIMIT:
                return False
            if not _way_back(lx, st, t, folder, patcher, now):
                # Nothing works that could go back in. (The start after CRASH_LIMIT crashes has plugins off: they may be at fault.)
                if t["crashes"] > lx.CRASH_LIMIT:
                    _note_crash(root, lx, st, t["version"])
                return False
            return _go_back(root, lx, st, folder, say or tell)
    except (TimeoutError, OSError, ValueError) as e:
        _log(f"could not look after the new Discord: {e}")
        return False


# ---------------------------------------------------------------- cinder --status, cinder --doctor

def describe(root, lx, binary, now=None):
    """(True when this Discord ends within WARN, has ended or crashes at its start, lines about its end and its replacement)."""
    now = time.time() if now is None else now
    st = load(root)
    end, folder = end_of(binary, st), own_folder(root, lx, binary)
    lines = []
    broken = bool(folder) and st.get("crashed") == (marker(folder) or ("",))[0]
    soon = broken or bool(end) and end - now <= WARN
    if end:
        lines.append(f"ENDED on {day(end)}: it no longer connects" if end <= now else f"works until {day(end)} ({in_days(end - now)} it stops connecting)")
    if broken:
        lines.append("it closes right after its start")
    if folder and st.get("state") == READY:
        r = st.get("ready") or {}
        lines.append(f"Discord {r.get('version')} is ready: it goes in the next time Discord starts" + (f". {r['less'][:-1]}" if r.get("less") else ""))
    elif folder and st.get("error"):
        lines.append(str(st["error"])[:200])
    if soon and not (folder and st.get("state") == READY):
        lines.append("Cinder didn't install this Discord: get a newer one where you got it" if not folder else f"Cinder {WAITS}"
                     if stuck(st, str(st.get("error") or ""), bool(end) and end <= now) and LU.mode_now(LU.config(U.Paths(root))) != "off" else
                     f"get a new one: quit Discord, then {LU.command(root, lx)} --update")
    return soon, lines


if __name__ == "__main__":   # python3 linux_discord.py BINARY: what install/compat.json wants to know of a build
    import linux
    made = build_time(sys.argv[1])
    print(f"built {made}, release {linux.phoenix_release(sys.argv[1]) or None}, "
          + (f"stops connecting on {time.strftime('%Y-%m-%d %H:%M:%S UTC', time.gmtime(made + LIFE))}" if made else "end unknown"))
