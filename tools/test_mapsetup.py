"""tools/mapsetup.py and allmaps' scans side by side, on made-up machines. python -m pytest tools/test_mapsetup.py"""
import concurrent.futures
import json
import os
import re
import subprocess
import sys
import threading
import time
from unittest.mock import MagicMock

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import allmaps as am  # noqa: E402
import mapsetup as ms  # noqa: E402
from test_allmaps import World, a_map  # noqa: E402

WIN = {"platform": "win", "arch": "x64"}


@pytest.fixture
def machine(monkeypatch):
    """A machine where everything is there; the test takes things away."""
    here = {"packages": set(ms.PACKAGES), "native": "/x/cinder-scan", "cargo": "/x/cargo", "memory": (16000, 9000), "disk": 90000}
    monkeypatch.setattr(ms, "packages", lambda names=None: {n: n in here["packages"] for n in ms.PACKAGES})
    monkeypatch.setattr(ms, "native", lambda: here["native"])
    monkeypatch.setattr(ms, "other_scanner", lambda: here.get("other", ""))
    monkeypatch.setattr(ms.mapfix, "cargo", lambda: here["cargo"])
    monkeypatch.setattr(ms.hostinfo, "memory", lambda: here["memory"])
    monkeypatch.setattr(ms.hostinfo, "disk_free", lambda path: here["disk"])
    return here


def problems(found):
    return [what for ok, what, _ in found if ok is False]


def test_the_doctor(machine):
    targets = [WIN, {"platform": "linux", "arch": "x64"}]
    assert problems(ms.look("x", targets)) == [] and "NO" not in ms.text(ms.look("x", targets))
    machine |= {"packages": {"brotli", "numpy", "truststore"}, "native": None, "cargo": None, "memory": (16000, 1200), "disk": 1500}

    def down():
        raise OSError("no network")
    found = ms.look("x", targets, feed=down)
    assert problems(found) == ["Python package capstone", "Python package pefile", "cinder-scan", "Memory: 1200 MB free of 16000 MB", "Disk: 1 GB free", "Discord's build list"]
    text = ms.text(found)
    assert "Windows builds can't be scanned" in text and "Linux maps can't be made. Get Rust from https://rustup.rs" in text and "it will be slow" in text and "no network" in text
    assert dict((what, ok) for ok, what, _ in ms.look("x", [WIN]))["cinder-scan"] is None         # no Linux map is wanted
    machine["memory"] = (None, None)
    assert "doesn't say" in ms.text(ms.look("x", targets))


def test_install_asks_for_each_and_never_for_admin_rights(machine, monkeypatch):
    ran, said, asked = [], [], []

    def run(cmd, **kw):
        ran.append(cmd)
        if "build" in cmd and code[0] == 0 and works[0]:
            assert kw["env"]["CARGO_TARGET_DIR"].startswith(kw["cwd"])
            machine["native"] = "/x/cinder-scan"
        if "pip" in cmd and code[0] == 0 and works[0]:
            machine["packages"] |= {re.match("[a-z]+", part).group() for part in cmd[4:] if not part.startswith("-")}
        return subprocess.CompletedProcess(cmd, code[0], "", err[0])
    code, err, works = [0], [""], [True]
    assert ms.install(lambda text: 1 / 0, said.append, run) and ran == []          # nothing is missing, nothing is asked
    machine |= {"packages": {"brotli", "truststore"}, "native": None}
    monkeypatch.setattr(ms.sys, "prefix", ms.sys.base_prefix)
    assert ms.install(lambda text: asked.append(text), said.append, run) and ran == [] and len(asked) == 2       # two times no
    assert "numpy, capstone, pefile" in asked[0] and "--user" in asked[0] and "cinder-scan" in asked[1]
    assert ms.install(lambda text: True, said.append, run)
    assert ran[0] == [sys.executable, "-m", "pip", "install", "--user", "numpy", "capstone", "pefile"] and ran[1][:3] == ["/x/cargo", "build", "--release"]
    assert not any("sudo" in part or "runas" in part for cmd in ran for part in cmd)
    machine |= {"packages": {"brotli"}, "native": None}
    works[0] = False                                                               # pip is content, and nothing came of it
    assert not ms.install(lambda text: True, said.append, run) and "still doesn't find numpy" in " ".join(said)
    assert "isn't where it is looked for" in said[-1]
    monkeypatch.setattr(ms.sys, "prefix", "/a/venv")
    assert "--user" not in ms.pip_command(["x"])
    ms.install(lambda text: asked.append(text), said.append, run)
    assert "into this virtual environment" in asked[2]
    code[0], err[0] = 1, "error: externally-managed-environment\n..."
    assert not ms.install(lambda text: True, said.append, run) and any("python3 -m venv" in line for line in said)
    machine["cargo"] = None
    ran.clear()
    ms.install(lambda text: "cinder-scan" not in text or 1 / 0, said.append, run)  # without Rust it isn't even offered
    assert len(ran) == 1


def test_the_doctor_knows_every_package_the_scans_need():
    with open(os.path.join(ms.REPO, "patcher", "requirements-scan.txt"), encoding="utf-8") as f:
        lines = [line.strip() for line in f if line.strip() and not line.startswith("#")]
    for line in lines:
        name = re.match(r"[a-z0-9_-]+", line).group()
        assert name in ms.PACKAGES or "win32" in line and sys.platform != "win32", line
        assert f"{name}>={ms.OLDEST[name]}" in line if name in ms.OLDEST else ">=" not in line, line


def test_an_old_package_counts_as_missing_until_a_newer_one_is_there(tmp_path, monkeypatch):
    """Made-up packages, looked at by a real new interpreter, also when this one has imported the old one."""
    def put(name, version, code):
        (tmp_path / f"{name}.py").write_text(code)
        for old in tmp_path.glob(f"{name}-*.dist-info"):
            (old / "METADATA").unlink()
            old.rmdir()
        info = tmp_path / f"{name}-{version}.dist-info"
        info.mkdir()
        (info / "METADATA").write_text(f"Metadata-Version: 2.1\nName: {name}\nVersion: {version}\n")
    monkeypatch.setenv("PYTHONPATH", str(tmp_path))
    monkeypatch.setenv("PYTHONDONTWRITEBYTECODE", "1")
    names = ["brotli", "truststore", "not_there_at_all"]
    old, new = "class Decompressor: pass\n", "class Decompressor:\n    def can_accept_more_data(self): pass\n"
    put("brotli", "1.1.0", old)
    put("truststore", "0.9.2", "")
    monkeypatch.syspath_prepend(str(tmp_path))
    monkeypatch.delitem(sys.modules, "truststore", raising=False)
    import truststore  # noqa: F401  (this interpreter keeps the old one)
    assert ms.packages(names) == dict.fromkeys(names, False)
    put("brotli", "1.2.0", new)
    put("truststore", "0.10.5", "print('packages:{')\n")                           # what it prints doesn't matter
    assert ms.packages(names) == {"brotli": True, "truststore": True, "not_there_at_all": False}
    put("truststore", "0.10.10", "")
    put("brotli", "1.2.0", "raise ImportError('half of it is missing')\n")
    assert ms.packages(names) == {"brotli": False, "truststore": True, "not_there_at_all": False}
    monkeypatch.delitem(sys.modules, "truststore", raising=False)
    assert ms.pip_command(["brotli", "numpy"])[-2:] == ["brotli>=1.2", "numpy"]


def test_what_a_scan_needs():
    linux = {"platform": "linux", "arch": "x64"}
    assert ms.needs(WIN) == ms.NEEDS[("win", "x64")] and ms.needs(linux) == 800 and ms.needs({"platform": "win", "arch": "arm64"}) == ms.OTHER
    state = {"targets": {"stable-win-x64-2.0.1.json": {"peak_mb": 1000, "scanner": "python"}, "ptb-win-x64-2.0.2.json": {"peak_mb": 2000, "scanner": "python"},
                         "stable-win-arm64-2.0.1.json": {"peak_mb": None, "scanner": "python"}, "stable-linux-x64-2.0.1.json": {"peak_mb": 700, "scanner": "cinder-scan"},
                         "ptb-linux-x64-2.0.1.json": {"peak_mb": 2300, "scanner": "python"}}}
    assert ms.needs(WIN, state) == 2300 and ms.needs({"platform": "win", "arch": "arm64"}, state) == ms.OTHER
    assert ms.needs(linux, state) == 805                                           # what the old Python scan took says nothing about cinder-scan


def fill(room, sizes, hold=0.15):
    """Take the sizes at the same time. Returns the most that was taken at once, and how often it was tight."""
    now, most, tight, lock = [], [0], [0], threading.Lock()

    def one(mb):
        with room.take(mb) as is_tight:
            with lock:
                now.append(mb)
                most[0] = max(most[0], len(now))
                tight[0] += bool(is_tight)
            time.sleep(hold)
            with lock:
                now.remove(mb)
    threads = [threading.Thread(target=one, args=(mb,)) for mb in sizes]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    assert not any(t.is_alive() for t in threads)
    return most[0], tight[0]


def test_room():
    assert fill(ms.Room(8, lambda: 10000), [2000] * 6) == (4, 0)                    # 4 * 2000 + 700 fit into 10000
    assert fill(ms.Room(2, lambda: 10000), [2000] * 5) == (2, 0)                    # --jobs
    assert fill(ms.Room(8, lambda: 1500), [2000] * 3) == (1, 3)                     # too little for any: one at a time, and it says so
    assert fill(ms.Room(8, lambda: None), [2000] * 3) == (1, 0)                     # a system that doesn't say
    free = [10000]
    room = ms.Room(8, lambda: free[0])
    free[0] = 2500                                                                 # something else took it since
    assert fill(room, [2000] * 3) == (1, 0)


def test_scans_side_by_side(tmp_path, monkeypatch):
    now, most, order = [], [0], []

    def scan(t):
        now.append(1)
        most[0] = max(most[0], len(now))
        time.sleep(0.3 if t["platform"] == "win" else 0.05)
        now.pop()
        order.append(am.mp.map_name(t))
        return {"found": a_map(t)} if t["channel"] != "ptb" else {"error": "RuntimeError: x", "reasons": [("symbol:gateway_peek", "no")]}
    builds = {(c, p, a): "2.0.9" for c in ("stable", "ptb", "canary") for p, a in (("win", "x64"), ("linux", "x64"), ("osx", "arm64"))}
    w = World(tmp_path, monkeypatch, builds, scan)
    monkeypatch.setattr(ms.hostinfo, "memory", lambda: (16000, 12000))
    monkeypatch.setattr(ms, "needs", lambda t, state=None: 2000)
    code, r = w.run("--jobs", "3")
    assert most[0] == 3 and len(w.maps()) == 6 and len(order) == 9 and code == 1
    index = json.loads((w.path / "maps" / "index.json").read_text())
    assert [m["name"] for m in index["maps"]] == w.maps()
    assert len(json.loads((w.path / "state.json").read_text())["targets"]) == 9
    assert [t["result"] for t in r["targets"] if t["channel"] == "ptb" and t["result"] != "feed" and t["result"] != "not offered"] == ["failed"] * 3
    order.clear()
    most[0] = 0
    w.finders = "finders 2"
    w.run("--jobs", "1")
    assert most[0] == 1 and len(order) == 9 and order[0].startswith("ptb-win")      # what has no map goes first


def test_jobs_finished_before_the_first_wait_are_returned_once_in_input_order(machine, monkeypatch):
    """The first future finishes before the callback is attached. The two others finish in reverse order."""
    todo = [dict(WIN, name=str(i)) for i in range(3)]

    class Last(concurrent.futures.Future):
        def add_done_callback(self, fn):
            super().add_done_callback(fn)
            self.set_result("last")
            jobs[1].set_result("middle")

    jobs = [concurrent.futures.Future(), concurrent.futures.Future(), Last()]
    jobs[0].set_result("first")
    pool = MagicMock()
    pool.__enter__.return_value.submit.side_effect = jobs
    monkeypatch.setattr(concurrent.futures, "ThreadPoolExecutor", lambda n: pool)
    monkeypatch.setattr(ms, "needs", lambda t, state: 1)
    args = am.parser().parse_args(["run", "--jobs", "1"])
    results = am._side_by_side(todo, None, None, args, {}, None, None, lambda text: None)
    assert list(results) == list(zip(todo, ["first", "middle", "last"]))


def test_nothing_begins_after_an_early_end(monkeypatch):
    """One result is used, then the caller stops, as after an error or Ctrl+C."""
    for jobs, free in ((1, 90000), (5, 5000)):                                     # the others wait for a place, or for memory
        began, go = [], threading.Event()
        monkeypatch.setattr(ms.hostinfo, "memory", lambda: (16000, free))
        monkeypatch.setattr(ms, "needs", lambda t, state=None: 4000)

        def make(t, *_):
            began.append(t["name"])
            if len(began) > 1:
                go.wait(20)                                                        # the second one is running when the end comes
            return {"error": "x"}
        monkeypatch.setattr(am, "make", make)
        todo = [{"platform": "win", "arch": "x64", "channel": "stable", "build": f"2.0.{n}", "name": str(n), "why": ""} for n in range(5)]
        results = am._side_by_side(todo, None, None, am.parser().parse_args(["run", "--jobs", str(jobs)]), {}, None, None, lambda text: None)
        next(results)
        end = time.monotonic() + 10
        while len(began) < 2 and time.monotonic() < end:
            time.sleep(0.01)
        threading.Timer(0.3, go.set).start()
        results.close()
        assert len(began) == 2 and not [t for t in threading.enumerate() if t.name.startswith("ThreadPoolExecutor") and t.is_alive()]
    room = ms.Room(1, lambda: 90000)
    room.close()
    with pytest.raises(ms.Closed):
        room.take(1).__enter__()


@pytest.mark.parametrize("step", ["download", "unpack"])
def test_no_scan_begins_when_the_end_comes_during_the_step_before(tmp_path, monkeypatch, step):
    """The real make(): the run stops while a package is loaded or unpacked."""
    monkeypatch.setattr(ms.hostinfo, "memory", lambda: (16000, 90000))
    root, scans, unpacks, busy, go = am.Root(str(tmp_path / "root")), [], [], threading.Event(), threading.Event()
    root.make()
    run = am.new_run(root.work, "run")

    def waits():
        busy.set()
        assert go.wait(20)

    def download(b, folder):
        if step == "download" and b["channel"] == "ptb":
            waits()
        return os.path.join(folder, "x")

    def unpack(t, root, run, download, unpacked, samples):
        assert samples == {}
        download(t["feed"], run)
        unpacks.append(t["channel"])
        if step == "unpack" and t["channel"] == "ptb":
            waits()
        return str(tmp_path), {}

    def worker(cmd, log, timeout):
        scans.append(json.load(open(cmd[-1]))["channel"])
        return 1, 5
    monkeypatch.setattr(am, "unpack", unpack)
    todo = [{"platform": "win", "arch": "x64", "channel": c, "build": "2.0.9", "name": f"{c}-win-x64-2.0.9.json", "why": "", "feed": {"channel": c}}
            for c in ("stable", "ptb", "canary")]
    results = am._side_by_side(todo, root, run, am.parser().parse_args(["run", "--jobs", "1"]), {}, download, worker, lambda text: None)
    assert next(results)[0]["channel"] == "stable" and scans == ["stable"] and busy.wait(10)
    threading.Timer(0.3, go.set).start()
    results.close()
    assert scans == ["stable"] and unpacks == (["stable"] if step == "download" else ["stable", "ptb"])


CTRL_C = """
import faulthandler, json, os, signal, sys, threading, time
sys.path.insert(0, sys.argv[1])
import allmaps as am, hostinfo
faulthandler.dump_traceback_later(30)
def ctrl_c(after):
    threading.Timer(after, signal.raise_signal, [signal.SIGINT]).start()
begun, start = [], time.monotonic()
if sys.argv[2] == "scans":
    hostinfo.memory = lambda: (16000, 90000)
    def step(name, seconds, answer):
        if name == "download" and not begun:
            ctrl_c(0.5)
        begun.append(name)
        time.sleep(seconds)
        return answer
    def make(t, root, run, args, download, run_worker):
        download(t, run)
        step("unpack", 1, None)
        run_worker([], None, 60)
        return {}
    am.make = make
    todo = [{"platform": "win", "arch": "x64", "channel": c, "build": "2.0.9", "why": ""} for c in ("stable", "ptb")]
    args = am.parser().parse_args(["run", "--jobs", "1"])
    results = am._side_by_side(todo, None, None, args, {}, lambda *a: step("download", 2, "x"), lambda *a: step("scan", 1, (0, 5)), lambda text: None)
    try:
        for _ in results:
            pass
        begun.append("not noticed")
    except KeyboardInterrupt:
        pass
else:
    ctrl_c(1)
    with open(os.devnull, "wb") as log:
        try:
            hostinfo.run([sys.executable, "-c", "import time; time.sleep(20)"], log, 60)
            begun.append("not noticed")
        except KeyboardInterrupt:
            pass
faulthandler.cancel_dump_traceback_later()
print(json.dumps([begun, time.monotonic() - start]))
"""


@pytest.mark.parametrize("what", ["scans", "child"])
def test_ctrl_c_is_noticed_while_something_runs(what):
    """In a process of its own, so that the signal is a real one. On Windows a wait without a time limit sees it
    only at its end: the unpack and the scan had begun by then."""
    try:
        r = subprocess.run([sys.executable, "-c", CTRL_C, os.path.dirname(os.path.abspath(__file__)), what], capture_output=True, text=True, timeout=60)
    except subprocess.TimeoutExpired as e:
        trace = e.stderr.decode("utf-8", "replace") if isinstance(e.stderr, bytes) else e.stderr or ""
        pytest.fail(f"{what} did not stop after Ctrl+C. Worker stacks at 30 seconds:\n{trace}")
    assert r.returncode == 0, r.stderr
    begun, seconds = json.loads(r.stdout.splitlines()[-1])
    assert begun == (["download"] if what == "scans" else []) and seconds < 12, r.stderr


def test_the_doctor_says_when_cinder_scan_is_from_other_source(machine):
    machine |= {"native": None, "other": f"/x/cinder-scan {ms.mapplatforms.OTHER_SOURCE}"}
    [line] = [detail for _, what, detail in ms.look("x") if what == "cinder-scan"]
    assert line.startswith("/x/cinder-scan was built from other source than this checkout's: Linux maps can't be made. Build it with") and "rustup" not in line


def test_what_was_measured_is_kept_with_the_scanner(tmp_path, monkeypatch):
    w = World(tmp_path, monkeypatch, {("stable", "win", "x64"): "2.0.9", ("stable", "linux", "x64"): "2.0.9"})
    seen = []
    monkeypatch.setattr(ms.hostinfo, "memory", lambda: (16000, 12000))
    real = ms.needs
    monkeypatch.setattr(ms, "needs", lambda t, state=None: seen.append(threading.current_thread() is threading.main_thread()) or real(t, state))
    w.run()
    kept = json.loads((w.path / "state.json").read_text())["targets"]
    assert kept["stable-win-x64-2.0.9.json"]["scanner"] == "python" and kept["stable-linux-x64-2.0.9.json"]["scanner"] == "cinder-scan"
    assert seen == [True, True]                                                    # asked before anything ran, not by the scans' threads


@pytest.mark.parametrize("jobs", ["0", "-1", "x", "1.5", ""])
def test_jobs_is_a_number_from_one_on(jobs, capsys):
    with pytest.raises(SystemExit):
        am.parser().parse_args(["run", f"--jobs={jobs}"])
    assert "from 1 on" in capsys.readouterr().err and am.parser().parse_args(["run", "--jobs", "12"]).jobs == 12


def test_the_doctor_command(tmp_path, machine, monkeypatch, capsys):
    answer = [[{"build": "2.0.1"}], []]
    monkeypatch.setattr(am.dm, "poll", lambda *a: answer)
    monkeypatch.setattr(am.mapplatforms, "adapter", lambda platform, arch, need_scan=True: None)
    assert am.main(["doctor", "--root", str(tmp_path / "r")]) == 0 and not (tmp_path / "r").exists()
    assert "Everything is here" in capsys.readouterr().out
    # cinder-scan can't be built here
    machine["native"] = None
    monkeypatch.setattr(ms.subprocess, "run", lambda cmd, **kw: subprocess.CompletedProcess(cmd, 101, "", "error: no linker"))
    monkeypatch.setattr(ms.install, "__defaults__", (print, ms.subprocess.run))
    assert am.main(["doctor", "--install", "--yes", "--root", str(tmp_path / "r")]) == 1
    out = capsys.readouterr().out
    assert "no linker" in out and "didn't work: see above" in out and "NO    cinder-scan: not here: Linux maps can't be made." in out
    monkeypatch.setattr(am, "_ask", lambda text, stop=None: False)                   # a no is no failure, but Linux maps can't be made
    assert am.main(["doctor", "--install", "--root", str(tmp_path / "r")]) == 1
    out = capsys.readouterr().out
    assert "didn't work" not in out and "Not everything is here." in out
    machine["native"] = "/x/cinder-scan"
    answer[:] = [], [{"error": "bad manifest: a strange build number"}]              # it answers, with something that isn't used
    assert am.main(["doctor", "--root", str(tmp_path / "r")]) == 1 and "a strange build number" in capsys.readouterr().out
    answer[:] = [[{"build": "2.0.1"}], []]
    machine["packages"].clear()
    assert am.main(["doctor", "--root", str(tmp_path / "r")]) == 1 and "doctor --install" in capsys.readouterr().out
