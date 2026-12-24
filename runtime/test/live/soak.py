#!/usr/bin/env python3
"""Does the real Linux client stay up with Cinder in it? Against the made-up Discord of run.py.

    soak.py --phoenix DIR --folder DIR --starts 25              starts, four clients at a time
    soak.py --phoenix DIR --folder DIR --minutes 25 [--wayland] a long walk, with every plugin on

The walk switches channels, opens menus and settings pages, switches plugins and themes, resizes and minimises the
window and breaks the connection, while people write all the time. --seed names the steps: the same ones for every
--side, so Discord alone can be compared. Ends with 1 after a crash, a hang or a line in Cinder's log that isn't
expected. --folder keeps the logs, a picture for each finding, and what was measured (soak.json).
Needs what bench.py needs.
"""
import argparse
import json
import os
import random
import re
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from bench import SAID, SIDES, Bench, Client, plugins  # noqa: E402

TROUBLE = re.compile(r"crash\?|js error|js warn|\bfault(ed)?\b|\bfailed\b|\bERROR\b|\brefused\b|, off\b|\boff$|cut off|did not|unexpected|\bstopped after\b|\bnot found\b|\bnot compared\b|panick")
# lines that are right here: the rig has no internet, so what a plugin fetches from elsewhere doesn't come, a request can
# fall into an outage of the walk, and this machine has no voices
EXPECTED = re.compile(r"ShikiCodeblocks: could not load the theme|\[ClearURLs\] could not load the rules|plugin\(s\) loaded, 0 failed|findStore\(GuildAvailabilityStore\)|\[VcNarrator\] SpeechSynthesis|request failed\b|access token Error, status 0")
PANIC = re.compile(r"panicked at|SIG(SEGV|ABRT|BUS|ILL)|fatal runtime error|double free|corrupt")
PAGES = ("Account", "Privacy", "Notifications", "Appearance", "Accessibility", "Voice", "Keybinds", "Language", "Advanced", "Activity", "Cinder", "Plugins")
KEPT = {"Cinder", "Settings"}       # these have no switch
SERVERS, CHANNELS = [(35, y) for y in (228, 276)], [(140, y) for y in range(320, 640, 34)]      # in the window, as all points here
HOME, INPUT, FOUND = (35, 51), (640, 763), (140, 232)
THEMES = """/**
 * @name %s
 */
.theme-dark { --background-primary: %s; --background-secondary: %s; --background-base-lower: %s; }
"""


def trouble(text):
    """The lines of cindercore.log that shouldn't be there, without their time, each with the number of times it came."""
    found = {}
    for line in text.splitlines():
        line = re.sub(r"^\d\d:\d\d:\d\d\.\d+ ", "", line)
        if TROUBLE.search(line) and not EXPECTED.search(line):
            found[line] = found.get(line, 0) + 1
    return found


def growth(samples, skip=0.33):
    """MB a minute, the middle of all slopes between two samples, without the first part, in which caches fill."""
    s = samples[int(len(samples) * skip):]
    slopes = sorted((b[1] - a[1]) / (b[0] - a[0]) * 60 for i, a in enumerate(s) for b in s[i + 1:] if b[0] > a[0])
    return slopes[len(slopes) // 2] if slopes else 0.0


class Gone(Exception):
    pass


class Walk:
    """One client: what a person does to it, and whether it is still well."""

    def __init__(self, client, rng, wayland):
        self.c, self.s, self.rng, self.wayland = client, client.screen, rng, wayland
        self.at = (0, 0) if wayland else (60, 50)
        self.found, self.did, self.off = [], [], None
        self.env = dict(os.environ, DISPLAY=client.rig["display"])

    # ---- hands
    def x(self, *args):
        return subprocess.run(["xdotool", *map(str, args)], env=self.env, capture_output=True, text=True).stdout

    def move(self, p):
        self.s.move((p[0] + self.at[0], p[1] + self.at[1]))

    def click(self, p, n=1, then=0.25):
        self.move(p)
        time.sleep(0.06)
        self.s.button(n)
        time.sleep(then)

    def type(self, text):
        self.x("type", "--delay", "12", text)

    def escape(self):
        for _ in range(2):
            self.s.key("Escape")
            time.sleep(0.12)

    def page(self, name, row=FOUND):
        """A settings page by the search of the settings."""
        self.s.key("Control_L", "comma")
        time.sleep(0.9)
        self.click((167, 149))
        self.s.key("Control_L", "a")
        self.type(name)
        time.sleep(0.6)
        if row == FOUND:        # (a page of the first group has no heading over it)
            self.click((140, 196), then=0.4)
        self.click(row, then=0.9)

    # ---- what a person does
    def channels(self):
        self.click(self.rng.choice(SERVERS))
        for _ in range(12):
            self.click(self.rng.choice(CHANNELS), then=self.rng.choice((0.05, 0.2, 0.6)))

    def friends(self):
        self.click(HOME)
        for _ in range(6):
            self.click((self.rng.randrange(100, 250), self.rng.randrange(170, 420)), then=self.rng.choice((0.1, 0.5)))

    def general(self):
        """#general by its name: how far down it is in the lists depends on who wrote to us."""
        self.s.key("Control_L", "k")
        time.sleep(0.4)
        self.type("general")
        time.sleep(0.5)
        self.s.key("Return")
        time.sleep(0.6)

    def scroll(self):
        self.move((640, 400))
        for n in (4, 4, 5, 4, 5, 5):
            for _ in range(15):
                self.s.button(n)
                time.sleep(0.012)

    def hover(self):
        for _ in range(25):
            self.move((self.rng.randrange(400, 1200), self.rng.randrange(120, 700)))
            time.sleep(0.04)

    def menus(self):
        for p in ((640, self.rng.randrange(250, 690)), (460, self.rng.randrange(250, 690)), self.rng.choice(CHANNELS), self.rng.choice(SERVERS), (1150, self.rng.randrange(150, 600)), (90, 763)):
            self.click(p, 3, 0.4)
            for dy in range(20, 260, 40):
                self.move((min(p[0] + 60, 1200), min(p[1] + dy, 780)))
                time.sleep(0.03)
            self.escape()

    def box(self):
        """The message box: the + menu, the pickers, a command, a message sent and edited."""
        self.general()
        for x in (411, 1123, 1163, 1203):
            self.click((x, 763), then=0.7)
            self.escape()
        self.click(INPUT)
        self.type("/shr")
        time.sleep(0.3)
        self.s.key("Control_L", "a")
        self.type(self.rng.choice(["hello there, ", "**bold** ", ":thonk: "]) + str(self.rng.randrange(1000)))
        self.s.key("Return")
        time.sleep(0.5)
        self.s.key("Up")
        time.sleep(0.3)
        self.type(" and more")
        self.s.key("Return")
        time.sleep(0.2)
        self.escape()

    def settings(self):
        for name in self.rng.sample(PAGES, 3):
            self.page(name)
            self.move((640, 500))
            for _ in range(12):
                self.s.button(5)
                time.sleep(0.02)
            self.escape()

    def plugin(self):
        """A plugin off, or the one that is off on again. `off` only changes when Cinder's log says so."""
        name = self.rng.choice([p for p in plugins() if p not in KEPT])       # (drawn in any case, so every side goes on alike)
        name = self.off or name
        if self.c.side == "alone":
            return self.page("Account") or self.escape()
        before = self.log().count(f"native page: {name} enabled -> ")
        self.page("Plugins")
        self.click((766, 335))
        self.s.key("Control_L", "a")
        self.type(name)
        time.sleep(0.7)
        self.click((723, 495), then=0.8)
        self.s.key("Escape")        # (a plugin that wants a restart asks)
        time.sleep(0.2)
        self.escape()
        if self.log().count(f"native page: {name} enabled -> ") > before:
            self.off = None if self.off else name
        else:
            self.did[-1] += f" (no switch of {name})"

    def theme(self):
        self.page("Appearance")
        for x in self.rng.sample((441, 497, 553, 609), 2):
            self.click((x, 367), then=0.7)
        self.click((497, 367), then=0.4)
        self.escape()
        if self.c.side != "alone":
            self.page("Themes", (140, 566))
            self.click((951, 345), then=0.5)
            for _ in range(2):
                self.click((723, 425), then=0.6)
            self.escape()

    def window(self):
        if self.wayland:            # (weston's kiosk shell has one size)
            return
        w = self.x("search", "--onlyvisible", "--name", "^(Discord|.* [|-] Discord|Discord [|-] .*)$").split()[-1:]
        if not w:
            raise Gone("no window")
        for _ in range(12):
            self.x("windowsize", w[0], self.rng.randrange(940, 1390), self.rng.randrange(500, 890))
            time.sleep(self.rng.choice((0.02, 0.15)))
        self.x("windowminimize", w[0])
        time.sleep(self.rng.choice((0.5, 4)))
        self.x("windowmap", w[0], "windowactivate", w[0], "windowsize", w[0], 1280, 800, "windowmove", w[0], *self.at)
        time.sleep(0.8)

    def reconnect(self):
        self.c.ask("/reconnect", {"fresh": self.rng.random() < 0.5})
        self.channels()

    def outage(self):
        self.c.ask("/down", {"seconds": self.rng.choice((3, 8, 20)), "forget": self.rng.random() < 0.5})
        self.channels()
        self.scroll()
        end = time.time() + 90
        while not self.c.ask("/state")["loggedIn"]:
            if time.time() > end:
                self.note("it didn't come back 90 s after the server did")
                break
            time.sleep(0.5)

    # ---- is it well?
    def log(self):
        try:
            with open(os.path.join(self.c.folder, "home/.local/share/cinder/cindercore.log"), encoding="utf-8", errors="replace") as f:
                return f.read()
        except OSError:
            return ""

    def note(self, what):
        self.found.append(what)
        print(f"soak: {self.c.side}: {what}; it did: {', '.join(self.did[-4:])}", flush=True)
        name = f"finding-{len(self.found)}"
        subprocess.run(["import", "-window", "root", os.path.join(self.c.folder, name + ".png")], env=self.env, capture_output=True)
        if os.path.exists(f"/proc/{self.c.pid}"):
            with open(os.path.join(self.c.folder, name + ".txt"), "w") as f:
                subprocess.run(["gdb", "-p", str(self.c.pid), "-batch", "-ex", "thread apply all bt 30"], stdout=f, stderr=f)

    def alive(self):
        """The quick switcher answers to its keys, so the main thread is there."""
        if self.c.proc.poll() is not None or not os.path.exists(f"/proc/{self.c.pid}"):
            raise Gone("the client ended by itself")
        middle = (400 + self.at[0], 150 + self.at[1], 480, 400)
        for wait in (3, 8):
            self.escape()
            before, end = self.s.pixels(middle), time.time() + wait
            self.s.key("Control_L", "k")
            while time.time() < end:
                time.sleep(0.03)
                if self.s.pixels(middle) != before:
                    return self.escape()
        raise Gone("it hangs: no quick switcher in 8 s")

    def steps(self):
        """All there is to do, in an order of its own each time."""
        kinds = ["channels", "channels", "friends", "scroll", "hover", "menus", "box", "settings", "plugin", "plugin", "theme", "window", "reconnect", "outage"]
        self.rng.shuffle(kinds)
        return kinds


def traffic(client, stop, rate, seed):
    """People write, edit, delete, react, type, come online and go, join voice channels: `rate` things a second."""
    rng, sent = random.Random(seed), []
    world = client.ask("/world")
    people = list(world["users"])
    while not stop.wait(1 / rate):
        channel, who, kind = rng.choice(("general", "general", "lounge-chat", "showcase", "announcements")), rng.choice(people[:12]), rng.random()
        try:
            if kind < 0.45 or not sent:
                sent.append(client.ask("/message", {"channel": channel, "author": who, "content": rng.choice(SAID).replace("{me}", world["me"])}))
                del sent[:-200]
            elif kind < 0.60:
                client.ask("/typing", {"channel": channel, "author": who})
            elif kind < 0.75:
                m = rng.choice(sent[-20:])
                client.ask("/reaction", {"channel": m["channel_id"], "message": m["id"], "author": who, "emoji": rng.choice("👍🎉👀"), "remove": rng.random() < 0.3})
            elif kind < 0.83:
                m = rng.choice(sent[-20:])
                client.ask("/event", {"t": "MESSAGE_UPDATE", "d": {**m, "content": m["content"] + " (edited)", "edited_timestamp": "2026-12-24T12:00:00.000000+00:00"}})
            elif kind < 0.88:
                m = sent.pop(rng.randrange(len(sent)))
                client.ask("/event", {"t": "MESSAGE_DELETE", "d": {k: m[k] for k in ("id", "channel_id", "guild_id") if k in m}})
            elif kind < 0.95:
                client.ask("/presence", {"user": who, "status": rng.choice(("online", "idle", "dnd", "offline"))})
            else:
                client.ask("/voice", {"user": who, "channel": rng.choice(("Voice Lounge", "Gaming", None)), "self_mute": rng.random() < 0.5})
        except (RuntimeError, OSError, ValueError) as e:
            if not stop.is_set():
                print(f"soak: traffic: {type(e).__name__}: {e}", flush=True)
                time.sleep(1)


class Soak(Bench):
    def __init__(self, a, folder):
        super().__init__(argparse.Namespace(phoenix=a.phoenix, folder=folder, minutes=a.minutes))
        self.a = a
        self.more = ["--wayland", "--size", "1280x800"] if a.wayland else []

    def errors(self, walk):
        """What the logs say; [] is good."""
        out = [f"cindercore.log: {line} ({n} times)" for line, n in trouble(walk.log()).items()]
        with open(os.path.join(walk.c.folder, "client.log"), encoding="utf-8", errors="replace") as f:
            return out + [f"client.log: {line.strip()[:300]}" for line in f if PANIC.search(line)]

    def begin(self, side):
        log = os.path.join(self.home(side), "home/.local/share/cinder/cindercore.log")
        if os.path.exists(log):
            os.remove(log)
        # Discord starts minimised after a run that was ended by a signal while it was: the window starts as in a new home
        prefs = os.path.join(self.home(side), "home/.local/share/discord-phoenix/device_prefs.json")
        if os.path.exists(prefs):
            with open(prefs) as f:
                kept = {k: v for k, v in json.load(f).items() if k != "desktop.window_state"}
            with open(prefs, "w") as f:
                json.dump(kept, f)
        return Client(self, side, more=self.more)

    def one_start(self, side, n):
        found, marks = [], {}
        try:
            with self.begin(side) as c:
                c.begin()
                w = Walk(c, random.Random(self.a.seed + n), self.a.wayland)
                w.did.append(f"start {n}")
                time.sleep(3)
                w.alive()
                w.channels()
                w.alive()
                if side != "alone" and "plugin(s) loaded, 0 failed" not in w.log():
                    w.note("the plugins aren't loaded")
                found, marks = w.found + self.errors(w), c.marks
                # an end as a person ends it, half of the time while the channel is still filling
                if n % 2:
                    w.click(CHANNELS[1], then=0)
                w.s.key("Control_L", "q")
                w.s.close()         # (the display goes with the client)
                c.screen = None
                try:
                    c.proc.wait(20)
                except subprocess.TimeoutExpired:
                    found.append("Ctrl+Q didn't end it in 20 s")
                with open(os.path.join(c.folder, "run.log")) as f:
                    end = re.search(r"the client ended with (-?\d+)", f.read())
                if end and end[1] != "0":
                    found.append(f"it ended with {end[1]}")
                found += [e for e in self.errors(w) if e not in found]
        except (Gone, RuntimeError, OSError, ValueError) as e:       # (ValueError: no pixels, the display went)
            found.append(str(e))
        for f in found:
            print(f"soak: start {n}, {side}: {f}", flush=True)
        if found:
            keep = os.path.join(self.folder, f"failed-{n}")
            os.makedirs(keep, exist_ok=True)
            for name in ("client.log", "run.log", "home/.local/share/cinder/cindercore.log"):
                if os.path.exists(os.path.join(self.home(side), name)):
                    subprocess.run(["cp", os.path.join(self.home(side), name), keep])
        return {"start": n, "side": side, "found": found, "marks": marks}

    def walk(self, side):
        themes = os.path.join(self.home(side), "home/.local/share/cinder/themes")
        if side != "alone":
            os.makedirs(themes, exist_ok=True)
            with open(os.path.join(themes, "Green.theme.css"), "w") as f:
                f.write(THEMES % ("Green", "#103010", "#0c280c", "#123512"))
        samples, found, steps = [], [], []
        with self.begin(side) as c:
            c.begin()
            w = Walk(c, random.Random(self.a.seed), self.a.wayland)
            steps, stop, begun = w.did, threading.Event(), time.time()
            people = threading.Thread(target=traffic, args=(c, stop, self.a.rate, self.a.seed), daemon=True)
            time.sleep(4)
            people.start()
            told = set()
            try:
                while time.time() - begun < 60 * self.a.minutes:
                    for kind in w.steps():
                        w.did.append(kind)
                        w.escape()
                        getattr(w, kind)()
                        w.alive()
                        rss, own = c.memory()
                        samples.append((time.time() - begun, own, rss, c.cpu()[0] / 1000))
                        for e in self.errors(w):
                            if (line := e.rsplit(" (", 1)[0]) not in told:
                                told.add(line)
                                w.note(e)
                        if time.time() - begun > 60 * self.a.minutes:
                            break
                    print(f"soak: {side}: {samples[-1][0] / 60:.1f} min, {len(w.did)} steps, own {samples[-1][1]:.0f} MB, RSS {samples[-1][2]:.0f} MB, {len(w.found)} findings", flush=True)
                # what is left when nothing happens any more
                stop.set()
                w.escape()
                time.sleep(20)
                rss, own = c.memory()
                samples.append((time.time() - begun, own, rss, c.cpu()[0] / 1000))
                subprocess.run(["import", "-window", "root", os.path.join(c.folder, "end.png")], env=w.env)
            except (Gone, RuntimeError, OSError, ValueError) as e:
                time.sleep(1)
                w.note("the client ended by itself" if c.proc.poll() is not None else str(e))
            finally:
                stop.set()
                found = w.found
        return {"side": side, "seed": self.a.seed, "steps": steps, "found": found, "samples": samples}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--phoenix", required=True, help="the Phoenix folder; it is only read")
    ap.add_argument("--folder", required=True)
    ap.add_argument("--starts", type=int, default=0)
    ap.add_argument("--at-once", type=int, default=4, help="clients at a time, for --starts")
    ap.add_argument("--minutes", type=float, default=0, help="of the walk")
    ap.add_argument("--side", choices=SIDES, default="all", help="for the walk; default: all, every plugin on")
    ap.add_argument("--rate", type=float, default=10, help="things other people do in a second")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--wayland", action="store_true")
    a = ap.parse_args()
    a.folder = os.path.abspath(a.folder)
    results = []
    if a.starts:
        slots = [Soak(a, os.path.join(a.folder, f"slot{i}")) for i in range(a.at_once)]
        for s in slots:
            os.makedirs(s.folder, mode=0o700, exist_ok=True)
            for side in SIDES[1:]:
                s.install(side)

        def slot(i):
            time.sleep(1.5 * i)
            return [slots[i].one_start(SIDES[1 + (n // a.at_once) % 2], n) for n in range(i, a.starts, a.at_once)]
        with ThreadPoolExecutor(a.at_once) as pool:
            results += [r for rs in pool.map(slot, range(a.at_once)) for r in rs]
        bad = sum(bool(r["found"]) for r in results)
        print(f"soak: {a.starts} starts, {bad} with a finding")
    if a.minutes:
        s = Soak(a, a.folder)
        os.makedirs(a.folder, mode=0o700, exist_ok=True)
        s.install(a.side)
        r = s.walk(a.side)
        results.append(r)
        print(f"soak: {a.side}: {len(r['steps'])} steps, {len(r['found'])} findings; " + (
            f"its own memory {r['samples'][0][1]:.0f} to {r['samples'][-1][1]:.0f} MB, {growth([x[:2] for x in r['samples']]):+.2f} MB a minute after the first third" if r["samples"] else "no step was whole"))
    with open(os.path.join(a.folder, "soak.json"), "w") as f:
        json.dump(results, f, indent=1)
    return 1 if any(r["found"] for r in results) else 0


if __name__ == "__main__":
    sys.exit(main())
