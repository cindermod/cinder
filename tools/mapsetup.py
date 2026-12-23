"""What this machine needs to make patch maps, and how many scans fit at once (docs/all-maps.md).

    python tools/allmaps.py doctor [--install]

look() says what is there and what is missing, each with what can't be done without it. install()
gets only what a user can install for themselves, after a yes for each: Python packages into the
running environment, and cinder-scan built with a Rust that is there already. Nothing here asks for
admin rights, and nothing is downloaded from anywhere but PyPI and crates.io.

Memory decides how many scans run at once. What one needs is what it took on this machine before
(state.json), else NEEDS.
"""
import json
import os
import re
import subprocess
import sys
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import hostinfo  # noqa: E402
import mapfix  # noqa: E402
import mapplatforms  # noqa: E402

PACKAGES = {"brotli": "nothing can be unpacked (1.2 or newer is needed)", "numpy": "no Python scan runs (Windows, Mac)",
            "capstone": "no Python scan runs (Windows, Mac)", "pefile": "Windows builds can't be scanned"}
if sys.platform == "win32":
    PACKAGES["truststore"] = "downloads can fail on a new PC"
OLDEST = {"brotli": "1.2", "truststore": "0.10.5"}                # as in patcher/requirements-scan.txt
NEEDS = {("win", "x64"): 2100, ("linux", "x64"): 2300, ("osx", "arm64"): 2500}    # MB for the Python scans
NATIVE_NEEDS = 800                       # MB for cinder-scan
OTHER = 2500                             # a target nobody has measured
SPARE = 700                              # MB that stay free for everything else on the machine
PACKAGE, WINDOWS_COPY = 360, 350         # MB on disk: a package, and what a Windows scan leaves


_ASK_PYTHON = """
import importlib, importlib.metadata, json, sys
sys.path[:] = [p for p in sys.path if p]                  # not the folder this was started in
out = {}
for name in sys.argv[1:]:
    try:
        module = importlib.import_module(name)
    except Exception:
        continue
    try:
        version = importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        version = getattr(module, "__version__", "")
    # brotlis before 1.2 can't unpack a bit at a time
    whole = name != "brotli" or hasattr(getattr(module, "Decompressor", None), "can_accept_more_data")
    out[name] = [str(version), whole]
print("packages:" + json.dumps(out))
"""


def packages(names=None):
    """{name: whether this Python has that package, and new enough}. Asked in a new interpreter: this one goes on
    with what it has imported already, also after pip has put a newer one there."""
    names = list(PACKAGES if names is None else names)
    r = subprocess.run([sys.executable, "-c", _ASK_PYTHON, *names], stdin=subprocess.DEVNULL, capture_output=True, text=True)
    got = json.loads(r.stdout.rpartition("packages:")[2]) if "packages:" in r.stdout else {}
    return {n: n in got and got[n][1] and _version(got[n][0]) >= _version(OLDEST.get(n, "")) for n in names}


def _version(text):
    return [int(n) for n in re.match(r"[\d.]*", text)[0].split(".") if n]


def other_scanner():
    """Why the cinder-scan that is here isn't used, or ""."""
    why = mapplatforms.PLATFORMS["linux"].native()[1]
    return why if mapplatforms.OTHER_SOURCE in why else ""


def native():
    """The cinder-scan this machine uses, or None."""
    return mapplatforms.PLATFORMS["linux"].native()[0]


def scanner(target):
    """What scans this target here: "cinder-scan" or "python"."""
    return "cinder-scan" if hasattr(mapplatforms.PLATFORMS.get(target["platform"]), "native") and native() else "python"


def needs(target, state=None):
    """MB of memory a target's scan takes: measured here before with the same scanner, else known from elsewhere."""
    with_this = scanner(target)
    seen = [t.get("peak_mb") or 0 for name, t in ((state or {}).get("targets") or {}).items()
            if f"-{target['platform']}-{target['arch']}-" in name and t.get("scanner") == with_this]
    if any(seen):
        return round(max(seen) * 1.15)
    if with_this == "cinder-scan":
        return NATIVE_NEEDS
    return NEEDS.get((target["platform"], target["arch"]), OTHER)


class Closed(Exception):
    """No scan begins any more."""


class Room:
    """Lets scans begin while their memory fits. One is always let in when none runs, because waiting
    wouldn't help it; `with room.take(mb)` then says so by its value. After close(), who waits or comes gets
    Closed."""

    def __init__(self, jobs=None, free=lambda: hostinfo.memory()[1]):
        self.jobs, self.free, self.running, self.change = jobs or (os.cpu_count() or 2), free, [], threading.Condition()
        self.closed = False
        self.start = free()

    def _fits(self, mb):
        if not self.running:
            return True
        if len(self.running) >= self.jobs or self.start is None:
            return False
        # both must hold: what was free before anything ran covers all of them, and enough is free now
        return sum(self.running) + mb + SPARE <= self.start and mb + SPARE <= (self.free() or 0)

    def close(self):
        with self.change:
            self.closed = True
            self.change.notify_all()

    def go_on(self):
        """Between two steps of a scan that has begun: Closed when the next one mustn't begin."""
        if self.closed:
            raise Closed

    def take(self, mb):
        room = self

        class Taken:
            def __enter__(self):
                with room.change:
                    while not room.closed and not room._fits(mb):
                        room.change.wait(5)
                    if room.closed:
                        raise Closed
                    self.tight = not room.running and room.start is not None and mb > (room.free() or 0)
                    room.running.append(mb)
                    return self.tight

            def __exit__(self, *_):
                with room.change:
                    room.running.remove(mb)
                    room.change.notify_all()
        return Taken()


# --- the doctor

def look(root_path, targets=(), state=None, feed=None):
    """[(ok, what, detail)] about this machine. ok: True, False (something can't be done), or None (only
    good to know). targets: the ones to be made, for the disk and memory they take. feed(): raises
    OSError when Discord's feed can't be reached."""
    out = []

    def say(ok, what, detail=""):
        out.append((ok, what, detail))
    v = sys.version_info
    say(v >= (3, 11), f"Python {v.major}.{v.minor}", "" if v >= (3, 11) else "3.11 or newer is needed")
    here = packages()
    for name, without in PACKAGES.items():
        there = here[name]
        say(there, f"Python package {name}", "" if there else f"missing or too old: {without}")
    helper, cargo = native(), mapfix.cargo()
    other = "" if helper else other_scanner()
    if helper:
        say(True, "cinder-scan", helper)
    else:
        say(None, "cinder-scan", (other or "not here") + ": Linux maps take minutes and over 2 GB instead of seconds and 0.7 GB. "
            + ("It can be built here" if cargo else "Building it needs Rust (https://rustup.rs) and a C compiler"))
    say(True if cargo else None, "Rust", cargo or "not here: only needed to build cinder-scan and for --ai to change Linux finders")
    total, free = hostinfo.memory()
    if total is None:
        say(None, "Memory", "this system doesn't say how much there is")
    else:
        most = max([needs(t, state) for t in targets] or [0])
        say(free >= most if targets else None, f"Memory: {free} MB free of {total} MB",
            f"the largest scan takes about {most} MB" + ("" if free >= most else ": it will be slow. Close something big first") if targets else "")
    disk = hostinfo.disk_free(root_path)
    want = sum(PACKAGE + (WINDOWS_COPY if t["platform"] == "win" else 0) for t in targets)
    if disk is not None:
        say(disk > want + 2000, f"Disk: {disk // 1024} GB free", f"about {want / 1024:.1f} GB for what is to be made" if targets else "")
    if feed:
        try:
            feed()
            say(True, "Discord's build list", "")
        except OSError as e:
            say(False, "Discord's build list", f"can't be reached: {e}")
    return out


def missing_packages():
    return [name for name, there in packages().items() if not there]


def _alone():
    return sys.prefix != sys.base_prefix                        # in a virtual environment packages go there


def pip_command(names):
    """How to get these packages for this user only."""
    return [sys.executable, "-m", "pip", "install", *([] if _alone() else ["--user"]), *(f"{n}>={OLDEST[n]}" if n in OLDEST else n for n in names)]


def install(ask, log=print, run=subprocess.run):
    """Offer what a user can install for themselves. Returns whether everything that was tried worked; a no
    to an offer is no failure."""
    good, names = True, missing_packages()
    if names:
        cmd = pip_command(names)
        if ask(f"Install {', '.join(names)} {'into this virtual environment' if _alone() else 'for your user'}? ({' '.join(cmd[1:])})"):
            r = run(cmd, capture_output=True, text=True)
            still = missing_packages() if r.returncode == 0 else names
            good = not still
            if good:
                log(f"Installed {', '.join(names)}.")
            elif r.returncode == 0:
                log(f"pip says it is done, but this Python still doesn't find {', '.join(still)}, or an older one.")
            elif "externally-managed-environment" in (r.stderr or ""):
                log("This system's Python doesn't take packages. Make one of your own and use it from now on:\n"
                    "  python3 -m venv ~/cinder-maps-python\n  ~/cinder-maps-python/bin/python tools/allmaps.py doctor --install")
            else:
                log(f"That didn't work:\n{(r.stderr or r.stdout or '').strip()[-1500:]}")
    if not native() and mapfix.cargo():
        if ask("Build cinder-scan here? It makes Linux maps fast, and takes from a few minutes to a quarter of an hour."):
            scanner_folder = os.path.join(REPO, "scanner")                    # and its own target/, where native() looks
            r = run([mapfix.cargo(), "build", "--release", "--locked", "--jobs", str(hostinfo.build_jobs())], cwd=scanner_folder,
                    env=os.environ | {"CARGO_TARGET_DIR": os.path.join(scanner_folder, "target")},
                    capture_output=True, text=True, encoding="utf-8", errors="replace")
            built = r.returncode == 0 and native() is not None
            good = good and built
            log("Built it." if built else "It was built, but isn't where it is looked for." if r.returncode == 0 else
                f"That didn't work:\n{(r.stderr or '').strip()[-1500:]}")
    return good


def text(found):
    mark = {True: "ok   ", False: "NO   ", None: "note "}
    return "\n".join(f"{mark[ok]} {what}" + (f": {detail}" if detail else "") for ok, what, detail in found)
