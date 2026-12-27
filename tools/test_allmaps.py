"""tools/allmaps.py, hostinfo.py and mapimpact.py with a made-up feed, downloads and scans: no network
and no Discord files. python -m pytest tools/test_allmaps.py"""
import base64
import hashlib
import io
import json
import os
import subprocess
import sys
import tarfile
import time

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import allmaps as am  # noqa: E402
import hostinfo  # noqa: E402
import mapimpact as mi  # noqa: E402

SEED = bytes(range(32))                                     # a made-up key


def sign(m, seed=SEED):
    return m | {"signature": am.mp.pm.SIG_PREFIX + base64.b64encode(am.mp.ed25519.sign(seed, am.mp.pm.signing_bytes(m))).decode()}


def use_key(monkeypatch, seed=SEED):
    import map_pubkey
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", base64.b64encode(am.mp.ed25519.public_key(seed)).decode())


CORE = {"gateway_peek": {"rva": "0x10", "head": "90" * 16}}
PINS = {"dm_sort_key": {"rva": "0x20", "head": "91" * 16}}


def mac_checks(finders=None, **more):
    return {"static": "gate", "scanner": f"python mac finders patcher:x finders:{finders or am.buildinfo.mac_finders_hash()}"} | more


def a_map(t, symbols=None, status="verified-static", missing=(), **more):
    return {"format": 1, "status": status, "discord": {k: t[k] for k in ("build", "platform", "arch", "channel")},
            "cinder_min": "0.39.0", "files": {"Discord.exe": {"stock_sha256": "ab" * 32, "patched_sha256": "cd" * 32}},
            "edits": [], "symbols": CORE | PINS if symbols is None else symbols, "fields": {}, "missing": list(missing),
            "made": int(time.time()), "checks": mac_checks() if t["platform"] == "osx" else {"static": "gate"},
            "signature": None} | more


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
        # What can be scanned is made up as well, so a system Cinder learns later changes nothing here
        monkeypatch.setattr(am.mapplatforms, "ARCH_PLATFORMS", {})
        for name, arch in (("win", "x64"), ("linux", "x64"), ("osx", "arm64")):
            monkeypatch.setattr(type(am.mapplatforms.PLATFORMS[name]), "arches", (arch,))
        monkeypatch.setattr(am, "ON_REQUEST", ())
        monkeypatch.setattr(am, "make", self.make)

    def make(self, t, root, run, args, download, run_worker):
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
    assert r["unsigned"] == 2 and r["sign"].startswith("2 map(s) wait for a signature. Cinder's team does that")
    assert "mappipeline" not in r["sign"]                # most people who read it can't sign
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
    use_key(monkeypatch)
    only = ("--channels", "stable", "--platforms", "win", "--arches", "x64")
    w.run(*only)
    name = "stable-win-x64-2.0.9.json"
    signed = sign(w.read(name))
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


def test_the_maps_say_which_finders_made_them(tmp_path, monkeypatch):
    """maps/finders.txt, which the check before a release reads. A scan with somebody's fix in it says nothing."""
    w = World(tmp_path, monkeypatch, {WIN: "2.0.9"}, scan=lambda t: {"found": a_map(t, w.symbols), "made_by": w.made_by})
    only, name = ("--channels", "stable", "--platforms", "win", "--arches", "x64"), "stable-win-x64-2.0.9.json"
    w.symbols, w.made_by = CORE | PINS, "a" * 64
    folder = os.path.join(w.root, "maps")
    w.run(*only)
    assert am.mapbehind.records(folder) == {name: ("a" * 64, am.mapbehind.says(w.read(name)))}
    monkeypatch.setattr(am.mapbehind, "finders", lambda platform: w.made_by)
    good, bad = am.mapbehind.fresh([folder])
    assert list(good) == [name] and bad == []
    w.finders, w.made_by = "finders 2", "b" * 64                # newer finders say the same: that map counts for them, too
    assert results(w.run(*only)[1]) == {WIN: "same"} and am.mapbehind.records(folder)[name][0] == "b" * 64
    assert list(am.mapbehind.fresh([folder])[0]) == [name] and w.maps("replaced") == []
    w.finders, w.symbols, w.made_by = "finders 3", CORE, None   # another map, by finders with a fix in them
    assert results(w.run(*only)[1]) == {WIN: "made"} and am.mapbehind.records(folder) == {}


def test_a_map_signed_with_another_key_is_made_again(tmp_path, monkeypatch):
    """After the map key was replaced: also when nothing else changed and the new map says the same."""
    w = World(tmp_path, monkeypatch, {WIN: "2.0.9"})
    only, name = ("--channels", "stable", "--platforms", "win", "--arches", "x64"), "stable-win-x64-2.0.9.json"
    use_key(monkeypatch)
    w.run(*only)
    old = sign(w.read(name))
    with open(os.path.join(w.root, "maps", name), "w") as f:
        json.dump(old, f)
    r = w.run(*only)[1]
    assert results(r) == {WIN: "current"} and r["targets"][0]["signed"] and r["unsigned"] == 0 and len(w.scans) == 1
    use_key(monkeypatch, bytes(32))
    r = w.run(*only)[1]
    assert results(r) == {WIN: "made"} and not r["targets"][0]["signed"] and r["unsigned"] == 1
    assert w.read(name)["signature"] is None and [w.read(n, "replaced") for n in w.maps("replaced")] == [old]
    assert results(w.run(*only)[1]) == {WIN: "current"} and len(w.scans) == 2          # once


def test_a_failure_stops_nothing_and_is_not_repeated_until_the_finders_change(tmp_path, monkeypatch):
    def scan(t):
        if t["channel"] == "ptb":
            return {"error": "RuntimeError: the scan failed", "reasons": [(f"symbol:{n}", "expected 1, found 0") for n in ("gateway_peek", "icon_names")]}
        if t["channel"] == "canary":
            return {"found": a_map(t, status="experimental")}
        return {"found": a_map(t)}
    w = World(tmp_path, monkeypatch, {(c, "win", "x64"): "2.0.9" for c in ("stable", "ptb", "canary")}, scan)
    only = ("--platforms", "win", "--arches", "x64")
    code, r = w.run(*only)
    assert code == 1 and [t["result"] for t in r["targets"]] == ["made", "failed", "experimental"]
    assert r["targets"][1]["notes"] == ["gateway_peek, icon_names: expected 1, found 0"] and "no map" in r["targets"][1]["why"]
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
    w.run("--channels", "stable,canary", "--jobs", "1")
    assert w.scans == ["stable-linux-x64-2.0.9.json", "canary-osx-arm64-2.0.12.json", "stable-win-x64-2.0.9.json"]


def test_feed_down_and_strange_answers(tmp_path, monkeypatch):
    w = World(tmp_path, monkeypatch, {WIN: "2.0.9"}, down=[MAC])
    real = w.feed

    def feed(channels, platforms, arches):            # a build number that is a path, refused where it is read
        if (channels[0], platforms[0], arches[0]) != LINUX:
            return real(channels, platforms, arches)
        return am.dm.poll(channels, platforms, arches, fetch=lambda url: {"full": {
            "host_version": "x/../../../escaped", "url": "https://ptb.dl2.discordapp.net/a", "package_sha256": "0" * 64, "package_size": 5}})
    w.feed = feed
    code, r = w.run("--channels", "stable", "--arches", "x64,arm64")
    got = results(r)
    assert (got[WIN], got[LINUX], got[MAC]) == ("made", "feed", "feed") and code == 1
    assert "a strange build number" in next(t["why"] for t in r["targets"] if t["platform"] == "linux" and t["arch"] == "x64")


def test_what_gets_passed_on_has_no_folder_names(tmp_path, monkeypatch):
    home = tmp_path / "Users" / "Some Body"
    home.mkdir(parents=True)
    monkeypatch.setattr(os.path, "expanduser", lambda p: str(home) if p == "~" else p)
    root = home / "cinder-maps"
    hide = lambda text: am.hide(text, str(root))      # noqa: E731
    s = os.sep
    assert hide(f'open "{root}{s}maps{s}a.json", then {home}{s}x and {home}.') == f'open "<root>{s}maps{s}a.json", then ~{s}x and ~.'
    assert hide(repr(f"{root}{s}work")) == repr(f"<root>{s}work")                 # with doubled backslashes
    assert hide(str(home).replace("\\", "/") + "/y") == "~/y"
    assert am.hide({f"{home}{s}k": [f"{root}{s}v"], 3: None}, str(root)) == {f"~{s}k": [f"<root>{s}v"], 3: None}        # names too
    assert hide(f"{home}2{s}x") == f"{home}2{s}x" and hide(7) == 7                 # somebody else's, and no text
    assert hide(os.path.join(am.HERE, "allmaps.py")) == f"<cinder>{s}tools{s}allmaps.py"
    w = World(tmp_path, monkeypatch, {WIN: "2.0.9", LINUX: "2.0.9"},
              scan=lambda t: {"found": a_map(t)} if t["platform"] == "win" else {"error": f"OSError: no such file: {root}{s}work{s}q and {home}{s}z"})
    w.root = str(root)
    w.run("--channels", "stable", "--arches", "x64")
    for name in ("report.json", "report.md", "state.json"):
        text = (root / name).read_text(encoding="utf-8")
        assert "Some Body" not in text and "<root>" in text, name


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


def a_package(name="Discord.exe", data=b"the exe"):
    brotli = pytest.importorskip("brotli")
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w", format=tarfile.GNU_FORMAT) as t:
        info = tarfile.TarInfo("files/" + name)
        info.size = len(data)
        t.addfile(info, io.BytesIO(data))
    return brotli.compress(buf.getvalue())


def test_make_unpacks_runs_the_worker_and_gives_the_space_back(tmp_path):
    root = am.Root(str(tmp_path / "r"))
    root.make()
    run, whole, asked = am.new_run(root.work, "run"), a_package(data=os.urandom(5000)), []
    feed = {"channel": "stable", "platform": "win", "arch": "x64", "build": "2.0.9", "package_sha256": hashlib.sha256(whole).hexdigest()}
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
        spec, job = json.load(open(cmd[-1])), os.path.dirname(cmd[-1])
        assert os.path.basename(spec["stock"]) == "phoenix-2.0.9" and timeout == 60
        exe = os.path.join(spec["stock"], "Discord.exe")
        code = "import shutil, sys; shutil.copy2(sys.argv[1], sys.argv[2]); print(len(open(sys.argv[1], 'rb').read()))"
        out = subprocess.run([sys.executable, "-c", code, exe, os.path.join(job, "copy")], capture_output=True, text=True, check=True)
        assert out.stdout.strip() == "5000"                    # another process can read and copy what we hold open
        os.makedirs(spec["out"])
        path = os.path.join(spec["out"], "m.json")
        json.dump(a_map(t), open(path, "w"))
        am.mapbehind.record(spec["out"], t["name"], a_map(t), "c" * 64)
        json.dump({"map": path, "phases": {"scan": 2}, "sampled_private_mb": {"scan": 98}}, open(os.path.join(job, "answer.json"), "w"))
        return 0, 123

    a = am.make(t, root, run, args, lambda b, f: download(b, f, 500), works)
    assert a["again"] and "cut off" in a["error"] and len(am.runs(root.work, "package")) == 1
    a = am.make(t, root, run, args, download, works)            # goes on from a copy, in a folder of its own
    assert isinstance(a["found"], dict) and isinstance(a["phases"], dict)
    assert isinstance(a["sampled_private_mb"], dict)
    assert a["found"]["discord"]["build"] == "2.0.9" and a["peak_mb"] == 123 and a["phases"]["scan"] == 2 and asked == [0, 500]
    assert a["sampled_private_mb"]["scan"] == 98
    assert a["made_by"] == "c" * 64

    def scans(cmd, log, timeout):
        out = json.load(open(cmd[-1]))["out"]
        os.makedirs(out)
        json.dump(a_map(t), open(os.path.join(out, "m.json"), "w"))
        am.mapbehind.record(out, t["name"], a_map(t), "c" * 64)
        json.dump({"map": os.path.join(out, "m.json")}, open(os.path.join(os.path.dirname(cmd[-1]), "answer.json"), "w"))
        return 0, 1
    for fix, by in (({}, "c" * 64), ({"edits": [{}]}, None), ({"given": {"x": 1}}, None)):
        assert am.scan(t, root, run, args, a["stock"], scans, **fix).get("made_by") == by        # with a fix, not these finders alone
    exe = os.path.join(run, "stable-win-x64-2.0.9", "stock", "Discord", "phoenix-2.0.9", "Discord.exe")
    assert os.path.getsize(exe) == 0 and os.path.getsize(os.path.join(run, "stable-win-x64-2.0.9-scan", "copy")) == 5000
    # the next run uses the package that is there, and says why a worker gave no answer
    for code, says in ((None, "longer than 1 minutes"), (9, "exit code 9")):
        def dies(cmd, log, timeout):
            log.write(b"half a sentence")
            return code, 5
        a = am.make(t, root, am.new_run(root.work, "run"), args, download, dies)
        assert says in a["error"] and a["again"] and asked == [0, 500]
    assert open(os.path.join(root.logs, "stable-win-x64-2.0.9.log")).read() == "half a sentence"
    package = next(p for p, _ in am.runs(root.work, "package") if os.path.exists(os.path.join(p, "stable-win-x64-2.0.9.distro")))
    with open(os.path.join(package, "stable-win-x64-2.0.9.distro"), "ab") as f:
        f.write(b"!")                                           # not what Discord ships any more: not used, and left
    assert am.make(t, root, am.new_run(root.work, "run"), args, download, works)["found"]
    assert open(os.path.join(package, "stable-win-x64-2.0.9.distro"), "rb").read() == whole + b"!"


def test_clean(tmp_path, monkeypatch, capsys):
    w = World(tmp_path, monkeypatch, {WIN: "2.0.9"})
    assert am.main(["clean", "--root", w.root]) == 0 and not w.path.exists()
    code, r = w.run("--channels", "stable", "--platforms", "win", "--arches", "x64")
    assert "clean --root" in r["work"] and "has 1 folders" in r["work"]
    (w.path / "work" / "notes").mkdir()
    assert am.main(["clean", "--root", w.root]) == 0 and "add --yes" in capsys.readouterr().out
    before = sorted(os.listdir(w.path / "work"))
    assert am.main(["clean", "--root", w.root, "--yes", "--older-than", "7d"]) == 0 and "Nothing to clean up" in capsys.readouterr().out
    assert sorted(os.listdir(w.path / "work")) == before
    with am.Lock(str(w.path / "work" / "work.lock")):
        assert am.main(["clean", "--root", w.root, "--yes"]) == 3
    assert am.main(["clean", "--root", w.root, "--yes"]) == 0 and "Deleted 1 of 1" in capsys.readouterr().out
    assert sorted(os.listdir(w.path / "work")) == ["notes", "work.lock"] and w.maps() == ["stable-win-x64-2.0.9.json"]
    with pytest.raises(SystemExit):
        am.main(["clean", "--older-than", "soon"])


def test_foreign_files_survive_whole_runs(tmp_path, monkeypatch):
    w = World(tmp_path, monkeypatch, {WIN: "2.0.9"})
    only = ("--channels", "stable", "--platforms", "win", "--arches", "x64")
    w.run(*only)
    name, theirs = "stable-win-x64-2.0.9.json", {}
    for rel in ("notes.txt", "work/run-0123456789abcdef/mine.txt", "maps/mine.json", "maps/sub/x.txt", "work/unrelated/notes.txt", "work/readme.txt",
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
    assert am.main(["clean", "--root", w.root, "--yes"]) == 0
    assert {p: p.read_text() for p in theirs} == theirs


def test_a_failed_move_changes_nothing_and_the_next_run_mends_it(tmp_path, monkeypatch):
    """A full or broken disk while the map or its copy is moved into place, and an index that doesn't fit."""
    w = World(tmp_path, monkeypatch, {WIN: "2.0.9"}, lambda t: {"found": a_map(t), "debug": "one"})
    only = ("--channels", "stable", "--platforms", "win", "--arches", "x64")
    w.run(*only)
    maps, name = w.path / "maps", "stable-win-x64-2.0.9.json"
    before = {p.name: p.read_bytes() for p in maps.iterdir()}
    w.finders, w.scan, real = "finders 2", lambda t: {"found": a_map(t, CORE), "debug": "two"}, os.rename
    for n in range(4):                                          # old copy aside, new copy, old map aside, new map
        left = [n]

        def broken(src, dst):
            left[0] -= 1
            if left[0] == -1:
                raise OSError("disk full")
            return real(src, dst)
        with monkeypatch.context() as m:
            m.setattr(os, "rename", broken)
            code, r = w.run(*only)
        assert left[0] < 0 and code == 1 and "disk full. Everything is as it was" in r["targets"][0]["why"]
        assert {p.name: p.read_bytes() for p in maps.iterdir()} == before and w.maps("replaced") == []
    # the index can't be written: the map counts, and the next run writes the index even with nothing new
    write = am.write_own

    def no_index(path, *a):
        if path.endswith("index.json") and w.read(name)["symbols"] == CORE:
            raise OSError("disk full")
        return write(path, *a)
    with monkeypatch.context() as m:
        m.setattr(am, "write_own", no_index)
        code, r = w.run(*only)
    assert code == 0 and "index.json isn't up to date" in r["targets"][0]["notes"][-1] and len(w.maps("replaced")) == 2
    sha = hashlib.sha256((maps / name).read_bytes()).hexdigest()
    assert sha not in (maps / "index.json").read_text()
    assert w.run(*only)[1]["targets"][0]["result"] == "current" and sha in (maps / "index.json").read_text()
    for damaged in (b'{"format": 1, "maps": [\xc3', b"", b"\xff\xfe"):  # cut in the middle of a character, empty, not text
        (maps / "index.json").write_bytes(damaged)
        (w.path / "state.json").write_bytes(damaged)
        (w.path / "report.md").write_bytes(damaged)
        assert w.run(*only)[0] == 0 and sha in (maps / "index.json").read_text()
        aside = [(w.path / "replaced" / n).read_bytes() for n in os.listdir(w.path / "replaced")]
        assert aside.count(damaged) == 2                       # what they were is kept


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
    spec = {"platform": "win", "arch": "x64", "name": "n", "stock": str(tmp_path / "stock"),
            "channel": "stable", "cinder_min": "1", "out": str(tmp_path / "out"), "scratch": str(tmp_path / "scan"), "before": ["maps", "waiting"]}
    spec_path = str(tmp_path / "spec.json")
    (tmp_path / "spec.json").write_text(json.dumps(spec))
    win = type(am.mapplatforms.PLATFORMS["win"])
    monkeypatch.setattr(win, "available", lambda self: (True, ""))

    def scan(*a, **kw):
        assert kw["before"] == ["maps", "waiting"]        # the maps this one replaces: what they remove stays removed
        os.makedirs(tmp_path / "scan" / "phoenix-2.0.9")
        (tmp_path / "scan" / "phoenix-2.0.9" / "build.json").write_text(
            json.dumps({"errors": [{"patch": "symbol:x", "error": "expected 1, found 2"}]}))
        raise RuntimeError("the scan failed")
    monkeypatch.setattr(am.mp, "make_map", scan)
    assert am.main(["_worker", spec_path]) == 0
    a = json.loads((tmp_path / "answer.json").read_text())
    assert a["reasons"] == [["symbol:x", "expected 1, found 2"]] and a["again"] is False
    (tmp_path / "answer.json").unlink()

    def full(*a, **kw):
        raise OSError("disk full")
    monkeypatch.setattr(am.mp, "make_map", full)
    (tmp_path / "scan" / "phoenix-2.0.9" / "build.json").unlink()
    am.main(["_worker", spec_path])
    assert json.loads((tmp_path / "answer.json").read_text())["again"] is True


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
    with am.Lock(str(root / "work" / "work.lock")):
        os.utime(root / "work" / "work.lock", (0, 0))                     # a run that takes days still has it
        assert am.main(["--root", str(root)]) == 3
    assert am.main(["--root", str(root)]) == 0

    def broken(args):
        raise RuntimeError("x")
    monkeypatch.setattr(am, "run", broken)
    assert am.main(["--root", str(root)]) == 4 and am.Lock(str(root / "work" / "work.lock")).release() is None
    with pytest.raises(SystemExit):
        am.main(["--channels", "nightly"])


def test_run_measures_and_stops_a_child(tmp_path):
    ours = b"1" * (150 << 20)                                   # what this process uses isn't the child's (Linux counts it in)
    with open(tmp_path / "log", "wb") as log:
        code, small = hostinfo.run([sys.executable, "-c", "print('hi'); raise SystemExit(3)"], log, 60)
        assert code == 3 and small < 60 and len(ours) == 150 << 20
        code, big = hostinfo.run([sys.executable, "-c", "x = bytearray(80 << 20); x[::4096] = b'1' * len(x[::4096])"], log, 60)
        assert code == 0 and big > small + 60
        t = time.monotonic()
        # the child's own child is stopped with it
        nested = "import subprocess, sys; subprocess.run([sys.executable, '-c', 'import time; time.sleep(60)'])"
        assert hostinfo.run([sys.executable, "-c", nested], log, 1)[0] is None and time.monotonic() - t < 30
    assert b"hi" in (tmp_path / "log").read_bytes()
    total, free = hostinfo.memory()
    assert total > free > 0 and hostinfo.disk_free(str(tmp_path / "not" / "there")) > 0


def test_build_jobs(monkeypatch):
    monkeypatch.setattr(hostinfo.os, "cpu_count", lambda: 8)
    for free, jobs in ((0, 1), (699, 1), (1500, 2), (90000, 8), (None, 5)):       # nothing free isn't "not known"
        monkeypatch.setattr(hostinfo, "memory", lambda: (None if free is None else 16000, free))
        assert hostinfo.build_jobs() == jobs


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


def test_mac_maps_from_other_finders_are_not_the_same():
    """A Mac passes over a map from other finders than its own, so one that says the same must not stay in its place."""
    at = {"build": "2", "platform": "osx", "arch": "arm64", "channel": "stable"}
    by = lambda n, **o: a_map({**at, **o}, CORE) | {"checks": {"scanner": f"python mac finders patcher:{'0' * 64}" + n}}
    one, two = f" finders:{'1' * 64}", f" finders:{'2' * 64}"
    assert mi.same(by(one), by(one)) and not mi.same(by(one), by(two)) and not mi.same(by(one), by("")) and not mi.same(by(""), by(one))
    assert mi.same(by(one, platform="ios"), by(two, platform="ios"))


def test_every_shared_part_still_has_its_group():
    headings = [h for h, _ in mi.cinder_symbols.GROUPS]
    assert [k for k in mi.USES if not any(h.startswith(k) for h in headings)] == []


def test_a_package_that_ends_in_the_middle(tmp_path):
    brotli = pytest.importorskip("brotli")
    packed = brotli.compress(os.urandom(100000))
    (tmp_path / "x.distro").write_bytes(packed[:len(packed) // 2])
    with pytest.raises(ValueError, match="ends in the middle"):
        am.mapplatforms._Unbrotli(open(tmp_path / "x.distro", "rb"), am.mapplatforms._Limit(100000)).read(100000)


def test_without_cinder_scan_an_old_linux_map_is_not_called_good(tmp_path, monkeypatch):
    """The old Python finders made it and never looked for some symbols, so Cinder passes it over."""
    w = World(tmp_path, monkeypatch, {LINUX: "2.0.9", ("ptb", "linux", "x64"): "2.0.10"}, scan=lambda t: {"found": a_map(t, missing=(
        am.mapapply.not_looked_for(a_map(t)) if t["channel"] == "stable" else ()))})
    only = ("--channels", "stable,ptb", "--platforms", "linux", "--arches", "x64")
    assert w.run(*only)[0] == 0
    linux = am.mapplatforms.PLATFORMS["linux"]
    why = f"{am.mapplatforms.NO_SCANNER} (no cinder-scan here)"
    monkeypatch.setattr(type(linux), "available", lambda self: (False, why))
    code, r = w.run(*only)
    assert [(t["result"], t["why"]) for t in r["targets"]] == [("current", ""), ("setup", why)] and code == 1


ONLY_MAC = ("--channels", "stable", "--platforms", "osx", "--arches", "arm64")


@pytest.mark.parametrize("scanner", ["python mac finders patcher:x", "python mac finders patcher:x finders:" + "1" * 64])
def test_a_mac_map_from_other_finders_is_made_again(tmp_path, monkeypatch, scanner):
    """Nothing else changed since that map: the same state, the same finders by allmaps' own count."""
    w = World(tmp_path, monkeypatch, {MAC: "2.0.9"})
    name = "stable-osx-arm64-2.0.9.json"
    assert w.run(*ONLY_MAC)[1]["targets"][0]["result"] == "made"
    path = tmp_path / "root" / "maps" / name
    good = path.read_text()
    assert w.run(*ONLY_MAC)[1]["targets"][0]["result"] == "current" and len(w.scans) == 1
    path.write_text(json.dumps(json.loads(good) | {"checks": {"static": "gate", "scanner": scanner}}))
    t = w.run("check", *ONLY_MAC)[1]["targets"][0]
    assert (t["result"], t["why"]) == ("todo", "other Mac finders made it") and len(w.scans) == 1
    assert w.run(*ONLY_MAC)[1]["targets"][0]["result"] == "made" and len(w.scans) == 2
    assert am.buildinfo.map_finders(w.read(name)) == am.buildinfo.mac_finders_hash()
    assert w.run(*ONLY_MAC)[1]["targets"][0]["result"] == "current" and len(w.scans) == 2


def test_a_mac_map_with_an_ais_patch_is_not_made_again_on_every_run(tmp_path, monkeypatch):
    fix = {"ai": {"answer": "approved", "by": "x", "when": "2026-01-01T00:00:00", "reason": "y", "fix": "finder patch 12 for modal_open"}}
    w = World(tmp_path, monkeypatch, {MAC: "2.0.9"}, scan=lambda t: {"found": a_map(t, checks=mac_checks("1" * 64, **fix))})
    t = w.run(*ONLY_MAC)[1]["targets"][0]
    assert t["result"] == "made" and "only once that patch is in the repository" in " ".join(t["notes"])
    t = w.run(*ONLY_MAC)[1]["targets"][0]
    assert t["result"] == "current" and "only once that patch is in the repository" in t["why"] and len(w.scans) == 1
    assert "only once that patch" in (tmp_path / "root" / "report.md").read_text()
    # An address by hand is no patch, and a patched one from before the hash can't be told apart: both once more.
    path = tmp_path / "root" / "maps" / "stable-osx-arm64-2.0.9.json"
    m = json.loads(path.read_text())
    for checks in (mac_checks("1" * 64, ai=fix["ai"] | {"fix": "addresses by hand for modal_open"}), {"static": "gate", **fix}):
        path.write_text(json.dumps(m | {"checks": checks}))
        assert w.run("check", *ONLY_MAC)[1]["targets"][0]["why"] == "other Mac finders made it"


@pytest.mark.parametrize("finders, result", [(None, "waiting"), ("1" * 64, "todo"), ("", "todo")])
def test_a_waiting_mac_map_from_other_finders_is_made_again(tmp_path, monkeypatch, finders, result):
    w = World(tmp_path, monkeypatch, {MAC: "2.0.9"})
    w.run(*ONLY_MAC)
    root, name = tmp_path / "root", "stable-osx-arm64-2.0.9.json"
    m = w.read(name) | {"checks": {"static": "gate"} if finders == "" else mac_checks(finders)}
    (root / "maps" / name).unlink()
    (root / "waiting").mkdir(exist_ok=True)
    (root / "waiting" / name).write_text(json.dumps(m))
    sha = Feed({MAC: "2.0.9"})(("stable",), ("osx",), ("arm64",))[0][0]["package_sha256"]
    (root / "waiting" / am._review_name(name)).write_text(json.dumps(
        {"finders": "finders 1", "package": sha, "edits": [], "fix": "", "answer": {}, "map": am._whole_sha256(m)}))
    t = w.run("check", *ONLY_MAC)[1]["targets"][0]
    assert t["result"] == result and (result == "waiting" or t["why"] == "other Mac finders made it")
