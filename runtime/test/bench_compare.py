#!/usr/bin/env python3
"""Compares two finished Linux builds of Cinder: what each costs, side by side (docs/benchmarks.md).

    python3 runtime/test/bench_compare.py BEFORE AFTER [--out bench.json] [--runs 15] [--starts 300] [--only launcher,parts,...]

BEFORE and AFTER are checkouts, each with its runtime built (runtime/build.sh) and, for `changed`, its scanner.
Every sample is a process of its own, and the two builds take turns, so what else the machine does hits both.
No Discord: the starts use test/preload_test.cpp, a small stand-in that has what Cinder looks for before
main(), and the rest calls what the hooks call, with made-up data (test/perf_bench.cpp).

--out keeps every sample and adds to what is there, so the groups can run one by one (--only). --show FILE
prints the table of such a file again.
"""
import argparse
import json
import os
import random
import shutil
import socket
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any

HERE = os.path.dirname(os.path.abspath(__file__))
SIDES = ("before", "after")
DISCORD_BYTES = 460 << 20
NOWHERE = "https://127.0.0.1:9"   # what would ask Cinder's server asks this: nothing here goes to the network
GROUPS = ("size", "parts", "launcher", "changed", "check", "crash")

# main() of the stand-in: when it was reached and when the program ended go to files, then preload_test.cpp's own.
STAND_IN = r"""
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <string>
int stand_in_main(int argc, char** argv);
// Discord's binary has its release id near the front, and Cinder looks for it there: without one it would read all of it.
__attribute__((used)) static const char kRelease[] = "discord-desktop-phoenix@2.0.20260101000000.1";
static void say(const char* what) {
    const char* dir = getenv("BENCH_OUT");
    if (!dir) return;
    timespec t;
    clock_gettime(CLOCK_REALTIME, &t);
    if (FILE* f = fopen((std::string(dir) + what).c_str(), "w")) { fprintf(f, "%lld.%09ld\n", (long long)t.tv_sec, t.tv_nsec); fclose(f); }
}
int main(int argc, char** argv) {
    say("/main");
    atexit([] { say("/ended"); });
    if (const char* args = getenv("BENCH_MODE")) {   // (the launcher takes options of its own)
        static char mode[32];
        snprintf(mode, sizeof mode, "%s", args);
        static char zero[] = "0";
        char* own[] = {argv[0], mode, zero, nullptr};
        return stand_in_main(3, own);
    }
    return stand_in_main(argc, argv);
}
"""

# Written with each side's own patcher, in a process of its own: an install as install.sh leaves it.
INSTALL = r"""
import json, os, sys
sys.dont_write_bytecode = True
patcher, launcher, phoenix = sys.argv[1:]
sys.path.insert(0, patcher)
import linux
root = linux.default_data_dir()
conf = {"launcher": launcher, "python": sys.executable, "cli": root + "/app/patcher/linux.py", "phoenix": phoenix,
        "runtime": root + "/app/libcinder.so", "desktop_id": "none", "version": "0.0.1"}
linux.save_conf(root, conf)
linux.write_launcher(conf, root)
open(root + "/runtime/stamp", "w").write(linux.stamp(phoenix, conf["runtime"]))
"""


def sh(*cmd, **kw):
    return subprocess.run(cmd, check=True, capture_output=True, text=True, **kw).stdout


def percentile(v, part):
    v = sorted(v)
    at = (len(v) - 1) * part
    low = int(at)
    return v[low] + (v[min(low + 1, len(v) - 1)] - v[low]) * (at - low)


def compare(before, after, tries=4000):
    """The change of the median in percent, and whether it is more than chance: the 99% interval of the
    difference of the medians (bootstrap) leaves out 0."""
    r = random.Random(1)
    a, b = statistics.median(before), statistics.median(after)
    diff = sorted(statistics.median(r.choices(after, k=len(after))) - statistics.median(r.choices(before, k=len(before)))
                  for _ in range(tries))
    low, high = diff[int(tries * .005)], diff[int(tries * .995)]
    return (100 * (b - a) / a if a else None), (low > 0 or high < 0)


class Bench:
    def __init__(self, sides, tmp, out, runs, starts):
        self.trees = dict(zip(SIDES, sides))
        self.tmp, self.out, self.runs, self.starts = tmp, out, runs, starts
        self.data: "dict[str, Any]" = {"samples": {}, "crashes": {}, "load": {}}
        if out and os.path.exists(out):
            with open(out) as f:
                self.data = json.load(f)
        self.data["commits"] = {s: sh("git", "-C", t, "rev-parse", "HEAD").strip() for s, t in self.trees.items()}
        self.data["machine"] = {"cores": os.cpu_count(), "kernel": os.uname().release,
                                "compiler": sh(os.environ.get("CXX", "g++"), "--version").splitlines()[0]}

    def runtime(self, side):
        return os.path.join(self.trees[side], "runtime")

    def add(self, name, side, value):
        self.data["samples"].setdefault(name, {s: [] for s in SIDES})[side].append(round(value, 4))

    def save(self, group):
        self.data["load"][group] = os.getloadavg()
        if self.out:
            with open(self.out, "w") as f:
                json.dump(self.data, f, indent=1)

    def turns(self, n):
        """before, after, after, before, ...: neither is always the first of its pair."""
        for i in range(n):
            yield from ((s, i) for s in (SIDES if i % 2 == 0 else SIDES[::-1]))

    # ---- the library as it is released: BEFORE and AFTER each by their own rule
    def lib(self, side):
        built, strip = os.path.join(self.runtime(side), "out/libcinder.so"), os.path.join(self.runtime(side), "tools/strip_lib.sh")
        out = os.path.join(self.tmp, side + "-lib", "libcinder.so")
        if not os.path.exists(out):
            os.makedirs(os.path.dirname(out), exist_ok=True)
            if os.path.exists(strip):
                sh("sh", strip, built, out)
            else:
                shutil.copy(built, out)
        return out

    def scanner(self, side):
        return os.path.join(self.trees[side], "scanner/target/release/cinder-scan")

    def size(self):
        self.data["size"] = {}
        for side in SIDES:
            lib, d = self.lib(side), os.path.join(self.tmp, side + "-bundle")
            shutil.copytree(os.path.join(self.trees[side], "patcher"), d + "/patcher", ignore=shutil.ignore_patterns("tests", "__pycache__"))
            shutil.copy(lib, d)
            out = {"library_bytes": os.path.getsize(lib), "exports": len(sh("nm", "-D", "--defined-only", lib).splitlines()),
                   "loaded_bytes": sum(int(n) for n in sh("size", lib).splitlines()[1].split()[:3])}
            if os.path.exists(self.scanner(side)):
                shutil.copy(self.scanner(side), d)
                out["scanner_bytes"] = os.path.getsize(self.scanner(side))
            sh("tar", "-czf", d + ".tar.gz", "-C", d, ".")
            out["bundle_tar_gz_bytes"] = os.path.getsize(d + ".tar.gz")
            self.data["size"][side] = out

    # ---- test/perf_bench.cpp, one part at a time
    def parts(self):
        for side in SIDES:
            objects = [o for o in open(self.runtime(side) + "/out/obj/link").read().split() if o.endswith(".o")]
            sh(os.environ.get("CXX", "g++"), "-std=c++20", "-O2", "-pthread", "-I.", "-Iplatform/linux/include", "-Ithird_party/json",
               HERE + "/perf_bench.cpp", *objects, "-ldl", "-lm", "-o", f"{self.tmp}/{side}-parts", cwd=self.runtime(side))
        both = set.intersection(*(set(os.listdir(self.runtime(s) + "/plugins")) for s in SIDES))
        names = set()
        for d in both:   # the names that both builds have, as definePlugin declares them
            for f in ("index.ts", "index.tsx"):
                p = os.path.join(self.runtime("after"), "plugins", d, f)
                if os.path.exists(p):
                    text = open(p, encoding="utf-8").read()
                    at = text.find("definePlugin(")
                    name = text[at:].split('name: "', 1)
                    if at >= 0 and len(name) == 2:
                        names.add(name[1].split('"', 1)[0])
        on = {"enabled": True}
        settings = {"default": None, "logger": {"MessageLogger": on}, "fakenitro": {"MessageLogger": on, "FakeNitro": on},
                    "all plugins": {n: on for n in sorted(names)}}
        self.data["all_plugins"] = len(names)
        plan = [("init", "default"), ("init", "all plugins"), ("history", "default"), ("history", "logger"), ("history", "all plugins"),
                ("menu", "logger"), ("menu", "all plugins"), ("cache", "logger"),
                *((p, s) for p in ("ready_3_6", "ready_12") for s in ("default", "logger", "fakenitro", "all plugins"))]
        only = os.environ.get("BENCH_PARTS")
        for part, which in plan:
            if only and part not in only.split(","):
                continue
            env = dict(os.environ)
            env.pop("CINDER_BENCH_SETTINGS", None)
            env.update(dict.fromkeys(("http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"), "http://127.0.0.1:9"))   # (no plugin's requests)
            if settings[which] is not None:
                env["CINDER_BENCH_SETTINGS"] = self.tmp + "/settings.json"
                with open(self.tmp + "/settings.json", "w") as f:
                    json.dump({"plugins": settings[which]}, f)
            for side, _ in self.turns(self.runs):
                for k, v in json.loads(sh(f"{self.tmp}/{side}-parts", "part", part, env=env)).items():
                    self.add(f"{k} [{which}]", side, v)
            print("done:", part, which, file=sys.stderr, flush=True)

    # ---- starts of the stand-in
    def install(self, side, name=""):
        """A home with Cinder installed for the stand-in as a release is; returns its environment."""
        home = os.path.join(self.tmp, side + "-home" + name)
        if os.path.exists(home):
            return self.env(home)
        root, tools = home + "/.local/share/cinder", home + "/tools"
        os.makedirs(home + "/.local/bin")
        os.makedirs(tools)
        os.makedirs(root + "/runtime", mode=0o700)
        os.chmod(root, 0o700)
        shutil.copytree(os.path.join(self.trees[side], "patcher"), root + "/app/patcher", ignore=shutil.ignore_patterns("tests", "__pycache__"))
        shutil.copy(os.path.join(self.trees[side], "launcher/updater.py"), root + "/app/patcher/")
        shutil.copy(self.lib(side), root + "/app/libcinder.so")
        shutil.copy(self.lib(side), root + "/runtime/libcinder.so")
        if os.path.exists(self.scanner(side)):
            shutil.copy(self.scanner(side), root + "/app/")
        with open(root + "/app/VERSION", "w") as f:
            f.write("0.0.1\n")
        shutil.copy(os.path.join(self.trees[side], "install/install.sh"), root + "/install.sh")
        for tool in ("notify-send", "gdbus", "kdialog", "zenity", "xdg-mime", "systemd-notify"):
            with open(f"{tools}/{tool}", "w") as f:
                f.write("#!/bin/sh\nexit 0\n")
            os.chmod(f"{tools}/{tool}", 0o755)
        main, phoenix = self.tmp + "/stand_in.cpp", home + "/discord"
        with open(main, "w") as f:
            f.write(STAND_IN)
        if not os.path.exists(self.tmp + "/phoenix"):
            runtime = os.path.dirname(HERE)
            cxx = [os.environ.get("CXX", "g++"), "-std=c++20", "-O1", "-I" + runtime, "-I" + runtime + "/third_party/json"]
            sh(*cxx, "-Dmain=stand_in_main", "-c", HERE + "/preload_test.cpp", "-o", self.tmp + "/preload_test.o")
            sh(*cxx, main, self.tmp + "/preload_test.o", "-o", self.tmp + "/phoenix", "-ldl", "-pthread")
        shutil.copy(self.tmp + "/phoenix", phoenix)
        with open(root + "/runtime/vp-symbols.json", "w") as f:
            f.write(sh(phoenix, "map"))
        with open(root + "/install.conf", "w") as f:
            f.write(f"mode=install\nversion=0.0.1\nphoenix={phoenix}\ndiscord_build=2.0.1\nbase_url={NOWHERE}\n")
        env = self.env(home)
        sh(sys.executable, "-c", INSTALL, root + "/app/patcher", home + "/.local/bin/cinder", phoenix, env=env)
        self.checked(home)
        return env

    @staticmethod
    def env(home):
        return {"HOME": home, "PATH": f"{home}/tools:{home}/.local/bin:/usr/bin:/bin", "LANG": "C.UTF-8", "BENCH_OUT": home, "BENCH_MODE": "exit",
                "CINDER_BASE_URL": NOWHERE, "CINDER_MAP_URL": NOWHERE}

    @staticmethod
    def checked(home, ago=0):
        """The last look for an update of Cinder was `ago` seconds ago."""
        p = home + "/.local/share/cinder/update.json"
        t = time.time() - ago
        with open(p, "w") as f:
            json.dump({"state": "idle", "checked_at": t}, f)
        os.utime(p, (t, t))

    @staticmethod
    def start(cmd, env):
        """(ms to main(), ms to the end, exit status); None for what it never reached."""
        for f in ("main", "ended"):
            if os.path.exists(f"{env['BENCH_OUT']}/{f}"):
                os.remove(f"{env['BENCH_OUT']}/{f}")
        for name in ("cindercore.log", "vpcore.log"):   # ("loaded" waits for a line in it; vpcore.log: its name before 1.0.0)
            if os.path.exists(f"{env['HOME']}/.local/share/cinder/{name}"):
                os.remove(f"{env['HOME']}/.local/share/cinder/{name}")
        t = time.time()
        rc = subprocess.run(cmd, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=110).returncode
        out = []
        for f in ("main", "ended"):
            p = f"{env['BENCH_OUT']}/{f}"
            out.append((float(open(p).read()) - t) * 1000 if os.path.exists(p) else None)
        return out[0], out[1], rc

    @staticmethod
    def count(c, reached, rc):
        c["starts"] += 1
        if rc:
            c["after main()" if reached else "before main()"] += 1
            c["how"][str(rc)] = c["how"].get(str(rc), 0) + 1

    def launcher(self):
        crashed = self.data["crashes"]["through the launcher"] = {s: {"starts": 0, "before main()": 0, "after main()": 0, "how": {}} for s in SIDES}

        def one(name, side, cmd, env, end=False):
            for _ in range(20):   # (one that crashed before main() has no time)
                for f in ("launcher-state.json", "runtime/stock"):   # (after two crashes the launcher leaves Cinder out)
                    if os.path.exists(f"{env['HOME']}/.local/share/cinder/{f}"):
                        os.remove(f"{env['HOME']}/.local/share/cinder/{f}")
                main, ended, rc = self.start(cmd, env)
                if cmd[0].endswith("cinder"):
                    self.count(crashed[side], main is not None, rc)
                if (ended if end else main) is not None:
                    self.add(name, side, ended if end else main)
                    return
            raise RuntimeError(f"{name}, {side}: 20 starts without a time")
        for side, i in self.turns(self.runs * 2 + 1):
            env = self.install(side)
            home = env["HOME"]
            cinder, discord = [home + "/.local/bin/cinder"], [home + "/discord"]
            root = home + "/.local/share/cinder"
            loaded = dict(env, BENCH_MODE="loaded")
            preload = {"CINDER_DATA_DIR": root, "CINDER_TARGET": discord[0], "LD_PRELOAD": root + "/runtime/libcinder.so"}
            if i == 0:   # (warms up)
                self.start(cinder, env)
                continue
            one("start: Discord alone, to main() ms", side, discord, env)
            one("start: library alone, to main() ms", side, discord, dict(env, **preload))
            one("start: launcher, to main() ms", side, cinder, env)
            one("start: launcher, to plugins started ms", side, cinder, loaded, end=True)
            self.checked(home, 7 * 3600)
            one("start: launcher with an update check due, to main() ms", side, cinder, env)
            # An older launcher checks while Discord starts; the next sample must not run beside that.
            for _ in range(200):
                if not subprocess.run(["pgrep", "-f", root + "/app/patcher"], capture_output=True).stdout:
                    break
                time.sleep(.02)
            self.checked(home)

    def changed(self):
        """The first start after Discord changed: the release check and the scan, on a stand-in as big as Discord
        (reading all of it costs). A server that never answers, and a network that refuses at once."""
        silent = socket.socket()
        silent.bind(("127.0.0.1", 0))
        silent.listen(200)
        kept = []

        def accept():
            while True:
                kept.append(silent.accept())
        threading.Thread(target=accept, daemon=True).start()
        for what, port in (("network refuses", 9), ("network silent", silent.getsockname()[1])):
            url = f"https://127.0.0.1:{port}"
            for side, _ in self.turns(self.runs):
                env = dict(self.install(side, "-changed"), CINDER_BASE_URL=url, CINDER_MAP_URL=url)
                home = env["HOME"]
                root = home + "/.local/share/cinder"
                if os.path.getsize(home + "/discord") < DISCORD_BYTES:
                    os.truncate(home + "/discord", DISCORD_BYTES)
                for f in ("runtime/stamp", "runtime/stamp.retry", "runtime/stock", "runtime/told", "runtime/check-failed", "launcher-state.json",
                          "symbols-cache.json", "phoenix-hash.json", "paused"):
                    if os.path.exists(f"{root}/{f}"):
                        os.remove(f"{root}/{f}")
                main, _ended, _rc = self.start([home + "/.local/bin/cinder"], env)
                if main is None:
                    raise RuntimeError(f"changed, {side}: Discord never started")
                self.add(f"start after a Discord update, {what}, to main() ms", side, main)

    def check(self):
        """linux.py --update-check that finds nothing new, from a local release folder: the CPU it takes."""
        release = self.tmp + "/release"
        os.makedirs(release, exist_ok=True)
        with open(release + "/manifest.json", "w") as f:
            json.dump({"schema": 1, "name": "cinder", "version": "0.0.1", "build": "0.0.1", "files": []}, f)
        for side, _ in self.turns(self.runs + 1):
            env = dict(self.install(side, "-check"), CINDER_ALLOW_LOCAL="1")
            home = env["HOME"]
            root = home + "/.local/share/cinder"
            with open(root + "/install.conf", "a") as f:
                f.write(f"base_url={release}\n")
            self.checked(home, 7 * 3600)
            before, t = os.times(), time.time()
            subprocess.run([sys.executable, root + "/app/patcher/linux.py", "--update-check"], env=dict(env, CINDER_DATA_DIR=root), check=True, capture_output=True)
            took, now = (time.time() - t) * 1000, os.times()
            with open(root + "/update.json") as f:
                state = json.load(f)
            if state.get("state") != "idle" or state.get("error"):
                raise RuntimeError(f"check, {side}: {state}")
            self.add("update check, CPU ms", side, 1000 * (now.children_user + now.children_system - before.children_user - before.children_system))
            self.add("update check, wall ms", side, took)
            self.checked(home)

    def crash(self):
        """Many starts until the plugins run: those that never reached main(), and those that ended badly later."""
        for load, beside in (("idle", 1), ("busy", 8)):
            busy = [subprocess.Popen(["sh", "-c", "while :; do :; done"]) for _ in range((os.cpu_count() or 1) if beside > 1 else 0)]
            try:
                counts = {s: {"starts": 0, "before main()": 0, "after main()": 0, "how": {}} for s in SIDES}

                def one(job):
                    side, i, slot = job
                    base = self.install(side)
                    d = f"{self.tmp}/crash-{side}-{slot}"
                    shutil.rmtree(d, ignore_errors=True)
                    os.makedirs(d + "/data", mode=0o700)
                    discord = base["HOME"] + "/discord"
                    env = dict(base, HOME=d, BENCH_OUT=d, BENCH_MODE="loaded", CINDER_DATA_DIR=d + "/data", CINDER_TARGET=discord,
                               LD_PRELOAD=base["HOME"] + "/.local/share/cinder/runtime/libcinder.so")
                    main, _ended, rc = self.start([discord], env)
                    return side, main is not None, rc
                for side in SIDES:
                    self.install(side)
                jobs = list(self.turns(self.starts))
                for at in range(0, len(jobs), beside):
                    batch = [(s, i, k) for k, (s, i) in enumerate(jobs[at:at + beside])]
                    with ThreadPoolExecutor(beside) as pool:
                        for side, reached, rc in pool.map(one, batch):
                            self.count(counts[side], reached, rc)
                self.data["crashes"][load] = counts
            finally:
                for p in busy:
                    p.kill()
                    p.wait()


def number(v):
    return f"{v:,.0f}" if abs(v) >= 100 else f"{v:.1f}" if abs(v) >= 10 else f"{v:.2f}"


def table(data):
    out = ["| What | Before: median (p10 to p90) | After: median (p10 to p90) | Change | Runs |", "|---|---|---|---|---|"]
    for name, s in data["samples"].items():
        if not s["before"] or not s["after"]:
            continue
        change, real = compare(s["before"], s["after"])
        cell = [f"{number(statistics.median(v))} ({number(percentile(v, .1))} to {number(percentile(v, .9))})" for v in (s["before"], s["after"])]
        how = "" if change is None else f"{change:+.0f}%"
        out.append(f"| {name} | {cell[0]} | {cell[1]} | {how if real else (how + ' (noise)').strip()} | {len(s['before'])} + {len(s['after'])} |")
    for load, c in data["crashes"].items():
        out.append(f"| crashed before main(), {load} | " + " | ".join(f"{c[s]['before main()']} of {c[s]['starts']}" for s in SIDES) + " | | |")
        out.append(f"| crashed after main(), {load} | " + " | ".join(f"{c[s]['after main()']} of {c[s]['starts']}" for s in SIDES) + " | | |")
    for k in data.get("size", {}).get("before", {}):
        a, b = (data["size"][s].get(k) for s in SIDES)
        if a and b:
            out.append(f"| {k} | {a:,} | {b:,} | {100 * (b - a) / a:+.0f}% | |")
    return "\n".join(out)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("trees", nargs="*", metavar="BEFORE AFTER")
    ap.add_argument("--out")
    ap.add_argument("--runs", type=int, default=15)
    ap.add_argument("--starts", type=int, default=300, help="for `crash`: of each build, idle and busy")
    ap.add_argument("--only", default=",".join(GROUPS), help="of " + ",".join(GROUPS))
    ap.add_argument("--show", metavar="FILE")
    a = ap.parse_args()
    if a.show:
        with open(a.show) as f:
            print(table(json.load(f)))
        return
    if len(a.trees) != 2 or set(a.only.split(",")) - set(GROUPS):
        ap.error("two checkouts, and groups of " + ",".join(GROUPS))
    with tempfile.TemporaryDirectory(prefix="cinder-bench.") as tmp:
        b = Bench([os.path.abspath(t) for t in a.trees], tmp, a.out, a.runs, a.starts)
        for g in a.only.split(","):
            getattr(b, g)()
            b.save(g)
        print(table(b.data))


if __name__ == "__main__":
    main()
