"""tools/mapsetup.py and allmaps' scans side by side, on made-up machines. python -m pytest tools/test_mapsetup.py"""
import json
import os
import re
import subprocess
import sys
import threading
import time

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
    monkeypatch.setattr(ms.importlib.util, "find_spec", lambda name: object() if name in here["packages"] or name not in ms.PACKAGES else None)
    monkeypatch.setattr(ms, "native", lambda: here["native"])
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
    assert problems(found) == ["Python package capstone", "Python package pefile", "Memory: 1200 MB free of 16000 MB", "Disk: 1 GB free", "Discord's build list"]
    text = ms.text(found)
    assert "Windows builds can't be scanned" in text and "rustup.rs" in text and "it will be slow" in text and "no network" in text
    machine["memory"] = (None, None)
    assert "doesn't say" in ms.text(ms.look("x", targets))


def test_install_asks_for_each_and_never_for_admin_rights(machine, monkeypatch):
    ran, said, asked = [], [], []

    def run(cmd, **kw):
        ran.append(cmd)
        return subprocess.CompletedProcess(cmd, code[0], "", err[0])
    code, err = [0], [""]
    assert ms.install(lambda text: 1 / 0, said.append, run) and ran == []          # nothing is missing, nothing is asked
    machine |= {"packages": {"brotli", "truststore"}, "native": None}
    monkeypatch.setattr(ms.sys, "prefix", ms.sys.base_prefix)
    assert ms.install(lambda text: asked.append(text), said.append, run) and ran == [] and len(asked) == 2       # two times no
    assert "numpy, capstone, pefile" in asked[0] and "--user" in asked[0] and "cinder-scan" in asked[1]
    assert ms.install(lambda text: True, said.append, run)
    assert ran[0] == [sys.executable, "-m", "pip", "install", "--user", "numpy", "capstone", "pefile"] and ran[1][:3] == ["/x/cargo", "build", "--release"]
    assert not any("sudo" in part or "runas" in part for cmd in ran for part in cmd)
    monkeypatch.setattr(ms.sys, "prefix", "/a/venv")
    assert "--user" not in ms.pip_command(["x"])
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


def test_an_old_brotli_counts_as_missing(machine, monkeypatch):
    brotli = pytest.importorskip("brotli")
    assert ms.has("brotli")
    monkeypatch.setattr(brotli, "Decompressor", object)
    assert problems(ms.look("x")) == ["Python package brotli"] and ms.missing_packages() == ["brotli"]
    assert ms.pip_command(["brotli", "numpy"])[-2:] == ["brotli>=1.2", "numpy"]


def test_what_a_scan_needs(machine):
    assert ms.needs(WIN) == ms.NEEDS[("win", "x64")] and ms.needs({"platform": "linux", "arch": "x64"}) == ms.NATIVE_NEEDS
    machine["native"] = None
    assert ms.needs({"platform": "linux", "arch": "x64"}) == ms.NEEDS[("linux", "x64")] and ms.needs({"platform": "win", "arch": "arm64"}) == ms.OTHER
    state = {"targets": {"stable-win-x64-2.0.1.json": {"peak_mb": 1000}, "ptb-win-x64-2.0.2.json": {"peak_mb": 2000}, "stable-win-arm64-2.0.1.json": {"peak_mb": None}}}
    assert ms.needs(WIN, state) == 2300 and ms.needs({"platform": "win", "arch": "arm64"}, state) == ms.OTHER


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


def test_the_doctor_command(tmp_path, machine, monkeypatch, capsys):
    answer = [[{"build": "2.0.1"}], []]
    monkeypatch.setattr(am.dm, "poll", lambda *a: answer)
    monkeypatch.setattr(am.mapplatforms, "adapter", lambda platform, arch, need_scan=True: None)
    assert am.main(["doctor", "--root", str(tmp_path / "r")]) == 0 and not (tmp_path / "r").exists()
    assert "Everything is here" in capsys.readouterr().out
    answer[:] = [], [{"error": "bad manifest: a strange build number"}]              # it answers, with something that isn't used
    assert am.main(["doctor", "--root", str(tmp_path / "r")]) == 1 and "a strange build number" in capsys.readouterr().out
    answer[:] = [[{"build": "2.0.1"}], []]
    machine["packages"].clear()
    assert am.main(["doctor", "--root", str(tmp_path / "r")]) == 1 and "doctor --install" in capsys.readouterr().out
