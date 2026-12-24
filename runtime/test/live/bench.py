#!/usr/bin/env python3
"""What Cinder costs in the real Linux client, against the made-up Discord of run.py (docs/benchmarks.md).

    bench.py --phoenix DIR --folder DIR [--runs 10] [--only start,use,traffic]
    bench.py --folder DIR --show

Three sides take turns: Discord alone, Cinder as it is installed, and Cinder with every plugin on. Every sample is a
client of its own. `start` and `use` run one client at a time, `traffic` one of each side at once. --folder keeps
the homes and every sample (bench.json); a second call adds to it. Besides what run.py needs: gnome-keyring, so the
login is kept, libX11 and libXtst (xdotool brings both). The display belongs to the benchmark: don't touch the mouse
of the machine if you name your own.

Two clocks: the client's own log (its startup milestones, and how long each frame took to draw), and the screen,
of which a strip is read every few milliseconds, so what Discord doesn't say about itself is seen from outside.
"""
import argparse
import calendar
import ctypes
import glob
import http.client
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
sys.path.insert(0, os.path.dirname(HERE))
from bench_compare import compare, number, percentile  # noqa: E402

SIDES = ("alone", "cinder", "all")
NAMES = {"alone": "Discord alone", "cinder": "Cinder, as installed", "all": "Cinder, all plugins on"}
GROUPS = ("start", "use", "traffic")
LOG = ".local/state/discord-phoenix/logs/discord-desktop.log"
FRAMES = "warn,startup=info,discord_desktop::logging=info,discord_desktop::perf::frame_detail=trace"
# points on run.py's display of 1400 by 900, where the client's window of 1280 by 800 is at 60, 50

CHAT, BOX = (507, 130, 260, 640), (505, 772, 560, 54)      # the strip with the messages' text; the message box, which grows upwards
GENERAL, WELCOME, NEWS, MIDDLE, INPUT = (201, 438), (207, 370), (230, 404), (800, 450), (700, 813)
SAID = ["nothing happens here", "did anybody hear that? :eyes:", "I have **opinions** about tabs, and none about `spaces`", "it was the duck https://example.com/duck",
        "carry on", "the build is green\nsuspicious", "hello <@{me}>, still there?", "a somewhat longer message, that goes on for a while, so the line breaks in a window of this size and the row gets higher"]


class Image(ctypes.Structure):
    _fields_ = [(n, ctypes.c_int) for n in ("width", "height", "xoffset", "format")] + [("data", ctypes.c_void_p)] + [
        (n, ctypes.c_int) for n in ("byte_order", "bitmap_unit", "bitmap_bit_order", "bitmap_pad", "depth", "bytes_per_line")]


class Screen:
    """Mouse, keys and pixels of the display, from this process: a program per click would cost more than what is measured."""

    def __init__(self, name):
        self.x, self.tst = ctypes.CDLL("libX11.so.6"), ctypes.CDLL("libXtst.so.6")
        self.x.XOpenDisplay.restype = ctypes.c_void_p
        self.x.XDefaultRootWindow.argtypes = self.x.XFlush.argtypes = self.x.XCloseDisplay.argtypes = [ctypes.c_void_p]
        self.x.XDefaultRootWindow.restype = self.x.XStringToKeysym.restype = ctypes.c_ulong
        self.x.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
        self.x.XGetImage.restype = ctypes.POINTER(Image)
        self.x.XGetImage.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_int, ctypes.c_uint, ctypes.c_uint, ctypes.c_ulong, ctypes.c_int]
        self.x.XDestroyImage.argtypes = [ctypes.c_void_p]
        self.tst.XTestFakeMotionEvent.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_ulong]
        self.tst.XTestFakeButtonEvent.argtypes = self.tst.XTestFakeKeyEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
        self.d = self.x.XOpenDisplay(name.encode()) or sys.exit(f"bench: no display {name}")
        # the display goes when its client ends by itself, and Xlib would end this process then
        self.lost = ctypes.CFUNCTYPE(None, ctypes.c_void_p, ctypes.c_void_p)(lambda *_: None)
        self.x.XSetIOErrorExitHandler.argtypes = [ctypes.c_void_p, type(self.lost), ctypes.c_void_p]
        self.x.XSetIOErrorExitHandler(self.d, self.lost, None)
        self.x.XSetIOErrorHandler(self.lost)
        self.root = self.x.XDefaultRootWindow(self.d)

    def close(self):
        self.x.XCloseDisplay(self.d)

    def move(self, at):
        self.tst.XTestFakeMotionEvent(self.d, -1, *at, 0)
        self.x.XFlush(self.d)

    def button(self, n=1):
        for down in (1, 0):
            self.tst.XTestFakeButtonEvent(self.d, n, down, 0)
        self.x.XFlush(self.d)

    def key(self, *names):
        codes = [self.x.XKeysymToKeycode(self.d, self.x.XStringToKeysym(n.encode())) for n in names]
        for code, down in [(c, 1) for c in codes] + [(c, 0) for c in reversed(codes)]:
            self.tst.XTestFakeKeyEvent(self.d, code, down, 0)
        self.x.XFlush(self.d)

    def pixels(self, place):
        i = self.x.XGetImage(self.d, self.root, *place, ctypes.c_ulong(-1).value, 2)
        data = ctypes.string_at(i.contents.data, i.contents.bytes_per_line * i.contents.height)
        self.x.XDestroyImage(i)
        return data

    def watch(self, place, secs, every=0.002):
        """[(time, picture)] for each change in `secs`, the first entry being how it looked."""
        end, out = time.time() + secs, [(time.time(), self.pixels(place))]
        while time.time() < end:
            time.sleep(every)
            p = self.pixels(place)
            if p != out[-1][1]:
                out.append((time.time(), p))
        return out


def milliseconds(seen, since):
    """(until something changed, until it looked as it does at the end), from Screen.watch."""
    if len(seen) < 2:
        return None, None
    last = next(t for t, p in seen if p == seen[-1][1])
    return 1000 * (seen[1][0] - since), 1000 * (last - since)


def log_lines(path, start=0):
    """The JSON lines of the client's log from a byte on; a last one that isn't finished is left out."""
    with open(path, "rb") as f:
        f.seek(start)
        for line in f.read().split(b"\n")[:-1]:
            try:
                yield json.loads(line)
            except ValueError:
                pass


def milestones(lines):
    """The first time of each startup milestone in the last session, in the clock's ms."""
    out, pid = {}, None
    for d in lines:
        f = d.get("fields", {})
        if d.get("message") == "session start":
            out, pid = {}, f["pid"]
        elif d.get("message") == "startup milestone":
            t = time.strptime(f["utc"][:19], "%Y-%m-%dT%H:%M:%S")
            out.setdefault(f["milestone"], 1000 * calendar.timegm(t) + int(f["utc"][20:23]))
    return pid, out


def frames(lines):
    """[(draw ms, present ms)]: drawing is the client's own work, Cinder's hooks in it; presenting is the graphics driver's."""
    return [(d["fields"]["draw_ms"], d["fields"]["present_ms"]) for d in lines if d.get("target") == "discord_desktop::perf::frame_detail"]


class Client:
    """One run of the client on a side's home."""

    def __init__(self, bench, side, traced=False, more=()):
        self.b, self.side, self.more = bench, side, more
        self.folder = bench.home(side)
        self.log = os.path.join(self.folder, "home", LOG)
        self.traced = traced
        self.proc: Any = None
        self.screen: Any = None
        self.pid: Any = None

    def __enter__(self):
        if os.path.exists(self.log):
            os.remove(self.log)
        how = ["--no-cinder"] if self.side == "alone" else ["--installed"]
        env = {k: v for k, v in os.environ.items() if k != "RUST_LOG"}
        with open(os.path.join(self.folder, "run.log"), "w") as out:
            self.proc = subprocess.Popen([sys.executable, os.path.join(HERE, "run.py"), "--phoenix", self.b.phoenix, "--folder", self.folder, "--quiet", "--keyring", *how, *self.more,
                                          *(["--env", f"RUST_LOG={FRAMES}"] if self.traced else [])], stdout=out, stderr=out, env=env)
        return self

    def __exit__(self, *_):
        if self.screen:
            self.screen.close()
        self.proc.terminate()
        self.proc.wait(30)

    def until(self, ready, secs, what):
        end = time.time() + secs
        while not (r := ready()):
            if time.time() > end or self.proc.poll() is not None:
                raise RuntimeError(f"{self.side}: {what} (see {self.folder}/run.log and client.log)")
            time.sleep(0.02)
        return r

    def begin(self, watch=0.0):
        """Waits for the channel. The strip with the messages is watched from the start when `watch` says how long."""
        rig = os.path.join(self.folder, "rig.json")
        began = os.path.join(self.folder, "started")
        t = time.time()
        self.until(lambda: os.path.exists(rig) and os.path.getmtime(rig) > t - 5, 30, "the rig didn't start")
        with open(rig) as f:
            self.rig = json.load(f)
        self.until(lambda: os.path.exists(began) and os.path.getmtime(began) > os.path.getmtime(rig) and os.path.getsize(began) > 10, 30, "the client didn't start")
        with open(began) as f:
            self.began = int(f.read())
        self.screen = Screen(self.rig["display"])
        seen = self.screen.watch(CHAT, watch) if watch else []
        self.until(lambda: os.path.exists(self.log) and "messages_loaded" in milestones(log_lines(self.log))[1], 60, "no channel")
        self.pid, marks = milestones(log_lines(self.log))
        self.marks = {k: v - self.began for k, v in marks.items()}
        if seen:
            self.marks["shown"] = milliseconds(seen, self.began / 1000)[1]
        return self

    def ask(self, path, body=None, connection=None):
        c = connection or http.client.HTTPConnection("127.0.0.1", self.rig["control"], timeout=10)
        c.request("GET" if body is None else "POST", path, None if body is None else json.dumps(body))
        r = c.getresponse()
        data = json.loads(r.read())
        if r.status != 200:
            raise RuntimeError(f"{path}: {data}")
        return data

    def cpu(self):
        """CPU ms so far: of the process with threads that ended, and of its main thread, which draws the window."""
        with open(f"/proc/{self.pid}/task/{self.pid}/schedstat") as f:
            main = int(f.read().split()[0]) / 1e6
        return 1000 * time.clock_gettime((~self.pid << 3) | 2), main

    def memory(self):
        """MB: resident, of that its own (not shared with a file or another process)."""
        with open(f"/proc/{self.pid}/smaps_rollup") as f:
            m = dict(re.findall(r"^(\w+): +(\d+) kB", f.read(), re.M))
        return int(m["Rss"]) / 1024, int(m["Anonymous"]) / 1024

    def phase(self, act):
        """What the client did while act() ran."""
        time.sleep(0.6)
        at, cpu, t = os.path.getsize(self.log), self.cpu(), time.time()
        act()
        took, after = time.time() - t, self.cpu()
        time.sleep(0.6)      # (frames are logged a few at a time)
        f = frames(log_lines(self.log, at))
        out = {"cpu %": (after[0] - cpu[0]) / took / 10, "main %": (after[1] - cpu[1]) / took / 10, "frames/s": len(f) / took, "drawing, ms/s": sum(d for d, _ in f) / took}
        if len(f) > 30:
            draw = [d for d, _ in f]
            out |= {"draw": statistics.median(draw), "draw p95": percentile(draw, .95), "draw p99": percentile(draw, .99), "present": statistics.median(p for _, p in f),
                    "slow": 100 * sum(d + p > 1000 / 60 for d, p in f) / len(f)}
        return out

    def talk(self, rate, secs, channels=("general",)):
        """Made-up people write `rate` messages a second, in turns."""
        c = http.client.HTTPConnection("127.0.0.1", self.rig["control"], timeout=10)
        me, begun = self.ask("/world")["me"], time.time()
        for i in range(int(rate * secs)):
            time.sleep(max(0, begun + i / rate - time.time()))
            self.ask("/message", {"channel": channels[i % len(channels)], "author": None if i % 3 else "Pixel Pancake", "content": SAID[i % len(SAID)].replace("{me}", me)}, c)
            if i % 5 == 0:
                self.ask("/typing", {"channel": channels[0], "author": "Captain Placeholder"}, c)
        time.sleep(max(0, begun + secs - time.time()))
        c.close()


class Bench:
    def __init__(self, a):
        self.phoenix, self.folder, self.minutes = os.path.abspath(a.phoenix), a.folder, a.minutes
        self.out = os.path.join(a.folder, "bench.json")
        self.data = read(self.out)
        self.lock = threading.Lock()

    def home(self, side):
        return os.path.join(self.folder, side)

    def add(self, group, side, values):
        with self.lock:
            for k, v in values.items():
                if v is not None:
                    self.data["samples"].setdefault(f"{group}: {k}", {}).setdefault(side, []).append(round(v, 3))
            with open(self.out + ".new", "w") as f:
                json.dump(self.data, f, indent=1)
            os.replace(self.out + ".new", self.out)

    def prepare(self):
        """The homes: Cinder installed as the installer does it, logged in once, caches and shaders filled."""
        with open("/proc/cpuinfo") as f:
            cpu = re.search(r"model name\s*: (.*)", f.read())
        self.data["machine"] = {"cores": os.cpu_count(), "cpu": cpu and cpu[1], "kernel": os.uname().release}
        self.data["commit"] = subprocess.run(["git", "-C", REPO, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
        for side in SIDES:
            self.install(side)
            for i in range(2):
                with Client(self, side) as c:
                    c.begin()
                    for at in (WELCOME, NEWS, GENERAL):
                        time.sleep(1.5)
                        c.screen.move(at)
                        c.screen.button()
                    time.sleep(1.5)
                    subprocess.run(["import", "-display", c.rig["display"], "-window", "root", os.path.join(self.folder, f"{side}.png")])

    def install(self, side):
        """The side's home, with Cinder in it as the installer puts it there."""
        built, lib = os.path.join(REPO, "runtime/out/libcinder.so"), os.path.join(self.folder, "libcinder.so")
        home = os.path.join(self.home(side), "home")
        root = os.path.join(home, ".local/share/cinder")
        os.makedirs(self.home(side), mode=0o700, exist_ok=True)
        if side == "alone":
            return
        subprocess.run(["sh", os.path.join(REPO, "runtime/tools/strip_lib.sh"), built, lib], check=True)
        os.makedirs(root, mode=0o700, exist_ok=True)
        on = {"Cinder": {"welcomeSeen": True}}
        if side == "all":
            on |= {n: {"enabled": True} for n in plugins()}
        with open(os.path.join(root, "settings.json"), "w") as f:
            json.dump({"plugins": on}, f)
        env = {"PATH": os.environ["PATH"], "HOME": home, "LANG": "C.UTF-8", "CINDER_MAP_URL": "https://127.0.0.1:9", "CINDER_BASE_URL": "https://127.0.0.1:9"}
        r = subprocess.run([sys.executable, os.path.join(REPO, "patcher/linux.py"), "--install", "--phoenix", self.phoenix, "--runtime", lib], env=env, capture_output=True, text=True)
        if r.returncode:
            sys.exit(f"bench: Cinder's install: {r.stderr[-2000:]}")

    # ---- the groups
    def start(self, side):
        with Client(self, side) as c:
            c.begin(watch=2.5)
            time.sleep(6)
            cpu, memory = c.cpu(), c.memory()
            self.add("start", side, {"to the first frame, ms": c.marks["first_frame"], "to the messages being there, ms": c.marks["messages_loaded"], "to the channel on the screen, ms": c.marks["shown"],
                                     "CPU of the first 8 s, ms": cpu[0], "of that the main thread, ms": cpu[1], "memory (RSS), MB": memory[0], "of that its own, MB": memory[1]})

    def use(self, side):
        with Client(self, side, traced=True) as c:
            c.begin()
            s = c.screen
            time.sleep(4)
            c.ask("/history", {"channel": "general", "count": 4000})
            s.move(MIDDLE)
            time.sleep(1)
            said = c.phase(lambda: time.sleep(8))
            self.add("nothing happens", side, {k: said[k] for k in ("cpu %", "main %", "frames/s")})

            def scroll():
                begun = time.time()
                for i in range(600):
                    time.sleep(max(0, begun + i / 60 - time.time()))
                    s.button(4)
            self.add("scrolling up", side, c.phase(scroll))
            s.key("Escape")
            time.sleep(1.5)
            s.key("Escape")
            time.sleep(1.5)
            self.add("20 messages a second", side, c.phase(lambda: c.talk(20, 15)))

            first, whole = [], []
            for i in range(24):
                to = (WELCOME, GENERAL, NEWS, GENERAL)[i % 4]
                s.move(to)
                time.sleep(0.35)
                before = time.time()
                s.button()
                a, b = milliseconds(s.watch(CHAT, 0.6), before)
                if i >= 4 and a is not None:
                    first.append(a)
                    whole.append(b)
            self.add("another channel", side, {"until something changes, ms": statistics.median(first), "until all is there, ms": statistics.median(whole), "seen": len(first)})

            s.move(INPUT)
            s.button()
            time.sleep(0.5)
            keys = []
            for i in range(60):
                before = time.time()
                s.key("abcdefgh"[i % 8])
                a, _ = milliseconds(s.watch(BOX, 0.12, 0.001), before)
                if i >= 5 and a is not None:
                    keys.append(a)
            self.add("typing", side, {"key to the letter, ms": statistics.median(keys), "the same, p95": percentile(keys, .95), "seen": len(keys)})
            subprocess.run(["import", "-display", c.rig["display"], "-window", "root", os.path.join(self.folder, f"{side}-typed.png")])
            s.key("Control_L", "a")
            s.key("BackSpace")
            time.sleep(0.5)

    def traffic(self, side):
        with Client(self, side) as c:
            c.begin()
            time.sleep(15)
            before, cpu = c.memory(), c.cpu()
            c.talk(4, 60 * self.minutes, ("general", "general", "lounge-chat", "showcase"))
            after, done = c.memory(), c.cpu()
            self.add(f"{self.minutes:g} minutes of 4 messages a second", side, {
                "CPU, s": (done[0] - cpu[0]) / 1000, "of that the main thread, s": (done[1] - cpu[1]) / 1000, "memory (RSS) before, MB": before[0], "memory after, MB": after[0],
                "its own before, MB": before[1], "its own after, MB": after[1]})

    def run(self, groups, runs):
        for group in groups:
            for i in range(runs):
                turn = SIDES[i % 3:] + SIDES[:i % 3]
                turn = turn if i % 2 else turn[::-1]        # nobody always goes first, or always follows the same one
                print(f"bench: {group} {i + 1} of {runs}", flush=True)
                if group == "traffic":
                    with ThreadPoolExecutor(3) as pool:
                        jobs = [pool.submit(self.tried, group, s) for s in turn if not time.sleep(1)]
                    [j.result() for j in jobs]
                else:
                    for s in turn:
                        self.tried(group, s)

    def tried(self, group, side):
        """A run that fails is counted and said, not hidden; the next one goes on."""
        try:
            getattr(self, group)(side)
        except (RuntimeError, OSError, statistics.StatisticsError) as e:
            print(f"bench: {group}, {NAMES[side]}: {e}", flush=True)
            self.data["failed"].append(f"{group}, {side}: {e}")


def plugins():
    names = set()
    for path in glob.glob(os.path.join(REPO, "runtime/plugins/*/index.ts*")):
        with open(path, encoding="utf-8") as f:
            names.update(re.findall(r'definePlugin\(\{\s*name: "([^"]+)"', f.read()))
    return sorted(names)


def read(path):
    try:
        with open(path) as f:
            return json.load(f)
    except OSError:
        return {"samples": {}, "failed": []}


def table(data):
    out = ["| What | " + " | ".join(NAMES[s] for s in SIDES) + " | Change | With all |", "|---|---|---|---|---|---|"]
    for name, s in data["samples"].items():
        if any(len(s.get(side, [])) < 2 for side in SIDES):
            continue
        cells = [f"{number(statistics.median(s[side]))} ({number(percentile(s[side], .1))} to {number(percentile(s[side], .9))})" for side in SIDES]
        for side in SIDES[1:]:
            change, real = compare(s["alone"], s[side])
            how = "" if change is None else f"{change:+.0f}%"
            cells.append(how if real else (how + " (noise)").strip())
        out.append(f"| {name} | " + " | ".join(cells) + " |")
    runs = [len(v) for s in data["samples"].values() for v in s.values()]
    return "\n".join([*out, "", f"Median, 10th and 90th percentile; {min(runs, default=0)} to {max(runs, default=0)} runs each.", *(f"Failed: {f}" for f in data["failed"])])


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--phoenix", help="the Phoenix folder; it is only read")
    ap.add_argument("--folder", required=True)
    ap.add_argument("--runs", type=int, default=10)
    ap.add_argument("--minutes", type=float, default=5, help="of traffic")
    ap.add_argument("--only", default=",".join(GROUPS), help="of " + ",".join(GROUPS))
    ap.add_argument("--show", action="store_true", help="the table of what is in the folder")
    a = ap.parse_args()
    a.folder = os.path.abspath(a.folder)
    if a.show:
        return print(table(read(os.path.join(a.folder, "bench.json"))))
    if not a.phoenix or set(a.only.split(",")) - set(GROUPS):
        ap.error("needs --phoenix, and groups of " + ",".join(GROUPS))
    if not shutil.which("gnome-keyring-daemon"):
        sys.exit("bench: needs gnome-keyring: without it the client forgets the login at each start")
    os.makedirs(a.folder, mode=0o700, exist_ok=True)
    b = Bench(a)
    b.prepare()
    b.run(a.only.split(","), a.runs)
    print(table(b.data))

if __name__ == "__main__":
    main()
