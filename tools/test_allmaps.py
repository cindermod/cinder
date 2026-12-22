"""tools/allmaps.py, hostinfo.py and mapimpact.py with a made-up feed, downloads and scans: no network
and no Discord files. python -m pytest tools/test_allmaps.py"""
import hashlib
import json
import os
import sys
import time

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import allmaps as am  # noqa: E402
import hostinfo  # noqa: E402
import mapimpact as mi  # noqa: E402

CORE = {"gateway_peek": {"rva": "0x10", "head": "90" * 16}}
PINS = {"dm_sort_key": {"rva": "0x20", "head": "91" * 16}}


def a_map(t, symbols=None, status="verified-static", missing=(), **more):
    return {"format": 1, "status": status, "discord": {k: t[k] for k in ("build", "platform", "arch", "channel")},
            "cinder_min": "0.39.0", "files": {"Discord.exe": {"stock_sha256": "ab" * 32, "patched_sha256": "cd" * 32}},
            "edits": [], "symbols": CORE | PINS if symbols is None else symbols, "fields": {}, "missing": list(missing),
            "made": int(time.time()), "checks": {"static": "gate"}, "signature": None} | more


class Feed:
    """Discord's feed: {(channel, platform, arch): build number}, and how the other targets fail."""

    def __init__(self, builds, down=()):
        self.builds, self.down, self.package = dict(builds), set(down), "a"

    def __call__(self, channels, platforms, arches):
        k = (channels[0], platforms[0], arches[0])
        if k in self.down:
            raise OSError("no network")
        if k not in self.builds:
            return [], [dict(zip(("channel", "platform", "arch"), k), http=500)]
        b = self.builds[k]
        sha = hashlib.sha256(f"{k}{b}{self.package}".encode()).hexdigest()
        return [dict(zip(("channel", "platform", "arch"), k), build=b, package_sha256=sha, size=3,
                     url=f"https://{k[0]}.dl2.discordapp.net/x/full.distro", deltas=[])], []


class World:
    """A run's stand-ins: scan(t) gives the worker's answer for a target."""

    def __init__(self, tmp_path, monkeypatch, builds, scan=None, hosted=None, down=()):
        self.path, self.root, self.feed, self.scans, self.log = tmp_path / "root", str(tmp_path / "root"), Feed(builds, down), [], []
        self.scan, self.hosted, self.finders = scan or (lambda t: {"found": a_map(t)}), hosted or {}, "finders 1"
        for p in am.mapplatforms.PLATFORMS.values():
            monkeypatch.setattr(type(p), "finders", lambda _p: self.finders)
            monkeypatch.setattr(type(p), "available", lambda _p: (True, ""))
        monkeypatch.setattr(am, "ON_REQUEST", ())
        monkeypatch.setattr(am, "make", self.make)

    def make(self, t, root, args, download, run_worker):
        self.scans.append(am.mp.map_name(t))
        return {"seconds": 1.0, "peak_mb": 7, "phases": {}} | self.scan(t)

    def run(self, *argv, **kw):
        self.log = []
        args = am.parser().parse_args([argv[0] if argv[:1] == ("check",) else "run", "--root", self.root,
                                       *(argv[1:] if argv[:1] == ("check",) else argv)])
        return am.run(args, log=self.log.append, poll=self.feed, get_hosted=lambda: self.hosted, **kw)

    def maps(self, folder="maps"):
        d = os.path.join(self.root, folder)
        return sorted(f for f in os.listdir(d) if f != "index.json") if os.path.isdir(d) else []

    def read(self, name, folder="maps"):
        with open(os.path.join(self.root, folder, name), encoding="utf-8") as f:
            return json.load(f)


def results(report):
    return {(t["channel"], t["platform"], t["arch"]): t["result"] for t in report["targets"]}


WIN, LINUX, MAC = ("stable", "win", "x64"), ("stable", "linux", "x64"), ("stable", "osx", "arm64")


def test_a_run_makes_what_is_missing_and_the_next_one_nothing(tmp_path, monkeypatch):
    w = World(tmp_path, monkeypatch, {WIN: "2.0.9", MAC: "2.0.9", ("canary", "win", "arm64"): "2.0.11"})
    code, r = w.run("--channels", "stable,canary")
    got = results(r)
    assert got[WIN] == got[MAC] == "made" and got[("canary", "win", "arm64")] == "not yet"
    assert got[("stable", "linux", "arm64")] == "not offered"
    assert got[LINUX] == "feed" and code == 1            # Discord ships it, so an error there is a problem
    assert w.maps() == ["stable-osx-arm64-2.0.9.json", "stable-win-x64-2.0.9.json"]
    assert all(w.read(n)["signature"] is None for n in w.maps())
    assert r["unsigned"] == 2 and "sign --all" in r["sign"]
    assert r["headline"].startswith("stable moved to 2.0.9, which had no map. Made now: Windows x64, Mac arm64.")
    assert json.loads((tmp_path / "root" / "report.json").read_text())["exit"] == 1
    md = (tmp_path / "root" / "report.md").read_text()
    assert "| Windows x64 | stable | 2.0.9 | new map, not signed | yes | 1 s | 7 MB |" in md
    w.feed.builds |= {LINUX: "2.0.9", ("stable", "win", "arm64"): "2.0.9", ("stable", "osx", "x64"): "2.0.9"}
    w.scans.clear()
    code, r = w.run("--channels", "stable")
    assert code == 0 and w.scans == ["stable-linux-x64-2.0.9.json"]
    assert r["headline"] == "stable 2.0.9. Made now: Linux x64."
    code, r = w.run("--channels", "stable")
    assert code == 0 and r["headline"] == "No new builds." and len(w.scans) == 1


def test_changed_finders_make_the_map_again_and_an_equal_one_keeps_its_signature(tmp_path, monkeypatch):
    w = World(tmp_path, monkeypatch, {WIN: "2.0.9"}, scan=lambda t: {"found": a_map(t, w.symbols)})
    w.symbols = CORE | PINS
    only = ("--channels", "stable", "--platforms", "win", "--arches", "x64")
    w.run(*only)
    name = "stable-win-x64-2.0.9.json"
    signed = w.read(name) | {"signature": "ed25519:AAAA"}
    with open(os.path.join(w.root, "maps", name), "w") as f:
        json.dump(signed, f)
    w.finders = "finders 2"
    assert results(w.run(*only)[1]) == {WIN: "same"}
    assert w.read(name) == signed and w.run(*only)[1]["targets"][0]["result"] == "current"
    w.finders, w.symbols = "finders 3", CORE                # now it differs: the signed one is kept aside
    _, r = w.run(*only)
    assert r["targets"][0]["result"] == "made" and w.read(name)["signature"] is None
    assert [w.read(n, "replaced") for n in w.maps("replaced")] == [signed]
    assert any("PinDMs" in x for x in r["targets"][0]["notes"]) and "1 things lost" in am.table(r["targets"])[1][3]
    assert any("needs a signature" in x for x in r["targets"][0]["notes"])
    w.feed.package = "b"                                    # the same build number with other files
    assert results(w.run(*only)[1]) == {WIN: "same"}


def test_a_failure_stops_nothing_and_is_not_repeated_until_the_finders_change(tmp_path, monkeypatch):
    def scan(t):
        if t["channel"] == "ptb":
            return {"error": "RuntimeError: the scan failed", "reasons": [("symbol:gateway_peek", "expected 1, found 0")]}
        if t["channel"] == "canary":
            return {"found": a_map(t, status="experimental")}
        return {"found": a_map(t)}
    w = World(tmp_path, monkeypatch, {(c, "win", "x64"): "2.0.9" for c in ("stable", "ptb", "canary")}, scan)
    only = ("--platforms", "win", "--arches", "x64")
    code, r = w.run(*only)
    assert code == 1 and [t["result"] for t in r["targets"]] == ["made", "failed", "experimental"]
    assert "symbol:gateway_peek: expected 1, found 0" in r["targets"][1]["notes"]
    assert w.maps() == ["stable-win-x64-2.0.9.json"] and w.maps("experimental") == ["canary-win-x64-2.0.9.json"]
    w.scans.clear()
    code, r = w.run(*only)
    assert code == 1 and w.scans == [] and "not tried again" in r["targets"][1]["why"]
    w.scan, w.finders = (lambda t: {"found": a_map(t)}), "finders 2"
    code, r = w.run(*only)
    assert code == 0 and len(w.maps()) == 3


def test_what_can_pass_by_itself_is_tried_again(tmp_path, monkeypatch):
    w = World(tmp_path, monkeypatch, {WIN: "2.0.9"}, lambda t: {"error": "not enough memory", "again": True})
    only = ("--channels", "stable", "--platforms", "win", "--arches", "x64")
    assert w.run(*only)[0] == 1 and w.run(*only)[0] == 1 and len(w.scans) == 2


def test_new_builds_come_first_and_the_public_maps_count(tmp_path, monkeypatch):
    entry = {"name": "stable-win-x64-2.0.9.json", "signed": True,
             "discord": {"channel": "stable", "platform": "win", "arch": "x64", "build": "2.0.9"}}
    builds = {WIN: "2.0.9", LINUX: "2.0.9", ("canary", "osx", "arm64"): "2.0.12"}
    w = World(tmp_path, monkeypatch, builds, hosted={entry["name"]: entry})
    code, r = w.run("check", "--channels", "stable,canary", "--arches", "x64,arm64")
    assert r["headline"] == ("stable 2.0.9 still has no map: Linux x64. canary moved to 2.0.12 and nobody has a map "
                             "for it: Mac arm64. Discord's feed didn't answer for every target, so a new build may be missing here.")
    assert w.scans == [] and not (tmp_path / "root" / "report.json").exists()
    w.run("--channels", "stable,canary")
    assert w.scans == ["stable-linux-x64-2.0.9.json", "canary-osx-arm64-2.0.12.json", "stable-win-x64-2.0.9.json"]


def test_feed_down_and_strange_answers(tmp_path, monkeypatch):
    w = World(tmp_path, monkeypatch, {WIN: "2.0.9", LINUX: "../../x"}, down=[MAC])
    code, r = w.run("--channels", "stable", "--arches", "x64,arm64")
    got = results(r)
    assert (got[WIN], got[LINUX], got[MAC]) == ("made", "feed", "feed") and code == 1
    assert am.official("https://ptb.dl2.discordapp.net/a") and am.official("https://discord.com/x")
    for bad in ("http://discord.com/x", "https://discord.com.evil.net/x", "https://evildiscord.com/", "file:///x", "https://[x"):
        assert not am.official(bad)


def test_the_map_before_is_the_newest_older_one(tmp_path):
    root = am.Root(str(tmp_path / "r"))
    root.make()
    t = {"channel": "stable", "platform": "win", "arch": "x64", "build": "2.0.100", "name": "stable-win-x64-2.0.100.json"}
    assert am.previous(t, root) == (None, "")
    for build in ("2.0.9", "2.0.99", "2.0.101"):
        m = a_map(t | {"build": build})
        (tmp_path / "r" / "maps" / am.mp.map_name(m["discord"])).write_text(json.dumps(m))
    assert am.previous(t, root)[1] == "stable-win-x64-2.0.99.json"
    entry = {"discord": {"channel": "stable", "platform": "win", "arch": "x64", "build": "2.0.99.5"}}
    unsigned = json.dumps(a_map(t | {"build": "2.0.99.5"})).encode()       # the server can't make us trust one
    assert am.previous(t, root, {"stable-win-x64-2.0.99.5.json": entry}, get=lambda *a: unsigned)[1] == "stable-win-x64-2.0.99.json"


def test_make_runs_the_worker_and_cleans_up(tmp_path):
    root = am.Root(str(tmp_path / "r"))
    root.make()
    whole, asked = b"a package" * 1000, []
    feed = {"channel": "stable", "platform": "win", "arch": "x64", "build": "2.0.9",
            "package_sha256": hashlib.sha256(whole).hexdigest()}
    t = {"channel": "stable", "platform": "win", "arch": "x64", "build": "2.0.9", "name": "stable-win-x64-2.0.9.json", "feed": feed}
    args = am.parser().parse_args(["run", "--timeout", "60"])

    def download(b, folder, stop=None):
        path = os.path.join(folder, "stable-win-x64-2.0.9.distro")
        have = os.path.getsize(path + ".part") if os.path.exists(path + ".part") else 0
        asked.append(have)
        with open(path + ".part", "ab") as f:
            f.write(whole[have:stop])
        if stop:
            raise ConnectionError("cut off")
        os.replace(path + ".part", path)
        return path

    def works(cmd, log, timeout):
        spec, job = json.load(open(cmd[-1])), am.Made.load(os.path.dirname(cmd[-1]))
        assert os.path.basename(spec["stock"]) == "phoenix-2.0.9" and timeout == 60
        with job.recording():
            os.makedirs(spec["out"])
            path = os.path.join(spec["out"], "m.json")
            with open(path, "w") as f:
                json.dump(a_map(t), f)
            with open(os.path.join(job.path, "answer.json"), "w") as f:
                json.dump({"map": path, "phases": {"scan": 2}}, f)
        return 0, 123

    a = am.make(t, root, args, download, works)
    assert a["found"]["discord"]["build"] == "2.0.9" and a["peak_mb"] == 123 and a["phases"]["scan"] == 2
    assert os.listdir(root.work) == [] and a["left"] == []     # nothing is needed any more
    a = am.make(t, root, args, download, lambda *x: (None, 5))
    assert "longer than 1 minutes" in a["error"] and a["again"] and asked == [0, 0]

    def dies(cmd, log, timeout):
        log.write(b"half a sentence")
        return 9, 5
    assert "exit code 9" in am.make(t, root, args, download, dies)["error"]
    assert asked == [0, 0] and len(os.listdir(root.work)) == 1  # the package is kept for the next try, and was used
    assert open(os.path.join(root.logs, "stable-win-x64-2.0.9.log")).read() == "half a sentence"
    assert root.clean(set()) == [] and os.listdir(root.work) == []

    a = am.make(t, root, args, lambda b, f: download(b, f, 500), works)
    assert a["again"] and "cut off" in a["error"]
    assert root.clean({"stable-win-x64-2.0.9.distro"}) == [] and len(os.listdir(root.work)) == 1
    assert am.make(t, root, args, download, works)["found"] and asked[-2:] == [0, 500] and os.listdir(root.work) == []


def test_a_download_that_was_cut_off_with_the_machine(tmp_path):
    root = am.Root(str(tmp_path / "r"))
    root.make()
    whole = os.urandom(5000)
    b = {"channel": "stable", "platform": "win", "arch": "x64", "build": "2.0.9", "package_sha256": hashlib.sha256(whole).hexdigest()}
    name = "stable-win-x64-2.0.9.distro"

    def half(content):
        """What a killed run leaves: the name in the journal, and no word on what the file should be."""
        made = am.Made.new(root.work, name, **{"for": "package", "package": name})
        with open(os.path.join(made.path, "made.jsonl"), "a") as f:
            f.write(json.dumps({"did": "file", "path": name + ".part", "is": None}) + "\n")
        with open(os.path.join(made.path, name + ".part"), "wb") as f:
            f.write(content)
        return made

    def download(b, folder):
        path = os.path.join(folder, name)
        with open(path + ".part", "rb") as f:
            start = f.read()
        with open(path + ".part", "wb") as f:                   # as the real one does when the sha256 is wrong
            f.write(whole)
        os.replace(path + ".part", path)
        starts.append(start)
        return path
    starts, first = [], half(whole[:2000])
    made, path = am.mp.package(root.work, b, download)
    assert starts == [whole[:2000]] and open(path, "rb").read() == whole
    assert not os.path.exists(first.path)                       # its bytes are the package's: nothing is lost with it
    made.drop()
    other = half(b"somebody wrote something else here")
    made, path = am.mp.package(root.work, b, download)
    assert open(path, "rb").read() == whole and os.path.exists(os.path.join(other.path, name + ".part"))
    made.drop()
    assert root.clean(set()) == [other.path] and os.path.exists(os.path.join(other.path, name + ".part"))


def test_foreign_files_survive_whole_runs(tmp_path, monkeypatch):
    w = World(tmp_path, monkeypatch, {WIN: "2.0.9"})
    only = ("--channels", "stable", "--platforms", "win", "--arches", "x64")
    w.run(*only)
    name, theirs = "stable-win-x64-2.0.9.json", {}
    for rel in ("notes.txt", "maps/mine.json", "maps/sub/x.txt", "work/unrelated/notes.txt", "work/readme.txt",
                "logs/old.log", "replaced/keep.txt", "experimental/" + name, "experimental/x.txt"):
        path = w.path / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(f"somebody's {rel}")
        theirs[path] = path.read_text()
    w.finders, w.scan = "finders 2", lambda t: {"found": a_map(t, CORE)}
    w.run(*only)
    assert w.read(name)["symbols"] == CORE and len(w.maps("replaced")) == 2
    assert {p: p.read_text() for p in theirs} == theirs
    # something that isn't a map, where the map goes: a copy of it stays
    (w.path / "maps" / name).write_text("not a map")
    w.run(*only)
    assert w.read(name)["symbols"] == CORE
    assert "not a map" in [(w.path / "replaced" / n).read_text() for n in w.maps("replaced")]


def test_a_failed_write_changes_nothing_and_the_next_run_mends_it(tmp_path, monkeypatch):
    """The map, its copy and the index: a full disk while any of them is written or moved."""
    w = World(tmp_path, monkeypatch, {WIN: "2.0.9"})
    only = ("--channels", "stable", "--platforms", "win", "--arches", "x64")
    w.scan = lambda t: {"found": a_map(t), "debug": "one"}
    w.run(*only)
    maps, name = w.path / "maps", "stable-win-x64-2.0.9.json"
    before = {p.name: p.read_bytes() for p in maps.iterdir()}
    assert len(before) == 3
    w.finders, w.scan, real = "finders 2", lambda t: {"found": a_map(t, CORE), "debug": "two"}, os.replace
    for victim in before:
        def broken(src, dst):
            if dst == str(maps / victim) and os.path.basename(src).startswith(".new") and not broken.hit:
                broken.hit = True
                raise OSError("disk full")
            return real(src, dst)
        broken.hit = False
        with monkeypatch.context() as m:
            m.setattr(os, "replace", broken)
            code, r = w.run(*only)
        assert broken.hit and code == 1 and "disk full" in r["targets"][0]["why"]
        assert {p.name: p.read_bytes() for p in maps.iterdir()} == before and w.maps("replaced") == []
    # an index that doesn't fit the maps, however it came about, is put right even when nothing is new
    assert w.run(*only)[0] == 0 and w.read(name)["symbols"] == CORE and len(w.maps("replaced")) == 2
    good = (maps / "index.json").read_text()
    assert hashlib.sha256((maps / name).read_bytes()).hexdigest() in good
    (maps / "index.json").write_bytes(before["index.json"])
    assert w.run(*only)[1]["targets"][0]["result"] == "current" and (maps / "index.json").read_text() == good


def test_check_writes_nothing(tmp_path, monkeypatch):
    w = World(tmp_path, monkeypatch, {WIN: "2.0.9"})
    w.run("check", "--channels", "stable")
    assert not w.path.exists()
    (tmp_path / "root").mkdir()
    (tmp_path / "root" / "x.txt").write_text("x")
    for cmd in ("check", "run"):
        with pytest.raises(am.NotOurs):
            w.run(cmd) if cmd == "check" else w.run()
    assert os.listdir(tmp_path / "root") == ["x.txt"]


def test_worker_answers_for_a_scan_that_fails(tmp_path, monkeypatch):
    spec = {"platform": "win", "arch": "x64", "name": "n", "distro": str(tmp_path / "d"), "stock": str(tmp_path / "stock"),
            "channel": "stable", "cinder_min": "1", "out": str(tmp_path / "out"), "scratch": str(tmp_path / "scan")}
    job = am.Made.new(str(tmp_path), "job")
    spec_path = os.path.join(job.path, "spec.json")
    with open(spec_path, "w") as f:
        json.dump(spec, f)
    win = type(am.mapplatforms.PLATFORMS["win"])
    monkeypatch.setattr(win, "available", lambda self: (True, ""))
    monkeypatch.setattr(win, "unpack", lambda self, distro, dest: dest)

    def scan(*a, **kw):
        os.makedirs(tmp_path / "scan" / "phoenix-2.0.9")
        (tmp_path / "scan" / "phoenix-2.0.9" / "build.json").write_text(
            json.dumps({"errors": [{"patch": "symbol:x", "error": "expected 1, found 2"}]}))
        raise RuntimeError("the scan failed")
    monkeypatch.setattr(am.mp, "make_map", scan)
    assert am.main(["_worker", spec_path]) == 0
    a = json.load(open(os.path.join(job.path, "answer.json")))
    assert a["reasons"] == [["symbol:x", "expected 1, found 2"]] and a["again"] is False
    assert job.drop() == ["spec.json"]                          # this test wrote that one, not the worker
    job = am.Made.new(str(tmp_path), "job")
    spec_path = os.path.join(job.path, "spec.json")
    with open(spec_path, "w") as f:
        json.dump(spec, f)

    def full(*a, **kw):
        raise OSError("disk full")
    monkeypatch.setattr(am.mp, "make_map", full)
    (tmp_path / "scan" / "phoenix-2.0.9" / "build.json").unlink()
    am.main(["_worker", spec_path])
    assert json.load(open(os.path.join(job.path, "answer.json")))["again"] is True


def test_a_second_look_sees_each_target_before_its_map_is_put_away(tmp_path, monkeypatch):
    w = World(tmp_path, monkeypatch, {WIN: "2.0.9"})
    seen = []
    w.run("--channels", "stable", "--platforms", "win", "--arches", "x64",
          look_at=lambda t, answer: seen.append((t["result"], answer["found"]["discord"]["build"], w.maps())))
    assert seen == [("made", "2.0.9", [])]


def test_the_root_and_the_lock(tmp_path, monkeypatch, capsys):
    with pytest.raises(am.NotOurs):
        am.Root(os.path.join(am.mapplatforms.REPO, "maps"))
    assert am.main(["--root", os.path.join(am.mapplatforms.REPO, "maps")]) == 4
    (tmp_path / "theirs").mkdir()
    (tmp_path / "theirs" / "x.txt").write_text("x")
    assert am.main(["--root", str(tmp_path / "theirs")]) == 4 and os.listdir(tmp_path / "theirs") == ["x.txt"]
    monkeypatch.setattr(am, "run", lambda args: (0, {}))
    root = tmp_path / "r"
    assert am.main(["--root", str(root)]) == 0
    with am.Lock(str(root / "job.lock")):
        os.utime(root / "job.lock", (0, 0))                     # a run that takes days still has it
        assert am.main(["--root", str(root)]) == 3
    assert am.main(["--root", str(root)]) == 0

    def broken(args):
        raise RuntimeError("x")
    monkeypatch.setattr(am, "run", broken)
    assert am.main(["--root", str(root)]) == 4 and am.Lock(str(root / "job.lock")).release() is None
    with pytest.raises(SystemExit):
        am.main(["--channels", "nightly"])


def test_run_measures_and_stops_a_child(tmp_path):
    with open(tmp_path / "log", "wb") as log:
        code, small = hostinfo.run([sys.executable, "-c", "print('hi'); raise SystemExit(3)"], log, 60)
        assert code == 3
        code, big = hostinfo.run([sys.executable, "-c", "x = bytearray(80 << 20); x[::4096] = b'1' * len(x[::4096])"], log, 60)
        assert code == 0 and big > small + 60
        t = time.monotonic()
        # the child's own child is stopped with it
        nested = "import subprocess, sys; subprocess.run([sys.executable, '-c', 'import time; time.sleep(60)'])"
        assert hostinfo.run([sys.executable, "-c", nested], log, 1)[0] is None and time.monotonic() - t < 30
    assert b"hi" in (tmp_path / "log").read_bytes()
    total, free = hostinfo.memory()
    assert total > free > 0 and hostinfo.disk_free(str(tmp_path / "not" / "there")) > 0


def test_vm_stat():
    text = ("Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:      1000.\nPages active:    5.\n"
            "Pages inactive:  2000.\nPages speculative: 100.\nPages purgeable:  20.\n\"Translation faults\": 1.\n")
    assert hostinfo._vm_stat_free(text) == 3120 * 16384 >> 20


def test_impact_names_plugins():
    index = mi.index()
    assert len(index) > 100 and "dm_sort_key" in index["PinDMs"][0]
    got = mi.plugins(["dm_sort_key", "modal_open", "theme_builtin", "gateway_utf8_got", "dm_update_changed"], "win", index)
    assert got["plugins"] == {"PinDMs": ["dm_sort_key", "dm_update_changed"]}        # gateway_utf8_got: Linux only
    parts = {p["part"]: p["plugins"] for p in got["parts"]}
    assert "CustomCommands" in parts["pop-up windows"] and parts["themes"] == []
    old, new = a_map({"build": "1", "platform": "win", "arch": "x64", "channel": "stable"}, {**CORE, **PINS, "ui_aux_1": {}}), None
    new = a_map(old["discord"] | {"build": "2"}, {**CORE, "modal_open": {}}, missing=["dm_sort_key", "ui_aux_2"])
    change = mi.compare(new, old)
    assert change == {"build": "1", "lost": ["dm_sort_key"], "gained": ["modal_open"], "fields_lost": [], "fields_gained": []}
    assert mi.missing(new) == ["dm_sort_key"]
    text = " ".join(mi.lines(change, mi.plugins(change["lost"], "win", index)))
    assert "Lost since 1: dm_sort_key" in text and "May not work: PinDMs." in text
    assert mi.same(new, new | {"signature": "x", "made": 5}) and not mi.same(new, old)


def test_every_shared_part_still_has_its_group():
    headings = [h for h, _ in mi.cinder_symbols.GROUPS]
    assert [k for k in mi.USES if not any(h.startswith(k) for h in headings)] == []


def test_a_package_that_ends_in_the_middle(tmp_path):
    brotli = pytest.importorskip("brotli")
    packed = brotli.compress(os.urandom(100000))
    (tmp_path / "x.distro").write_bytes(packed[:len(packed) // 2])
    with pytest.raises(ValueError, match="ends in the middle"):
        am.mapplatforms._Unbrotli(open(tmp_path / "x.distro", "rb")).read(100000)
