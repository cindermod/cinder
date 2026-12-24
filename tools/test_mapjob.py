"""tools/mapjob.py, the scheduled map job, with a fake fetch (no network, no scan)."""
import ast
import json
import os
import sys
from typing import Any

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import mapjob  # noqa: E402
import mapapply  # noqa: E402


@pytest.fixture(autouse=True)
def a_user_without_the_key(tmp_path, monkeypatch):
    monkeypatch.setattr(mapjob.mapkey, "default_path", lambda: str(tmp_path / "no-key-here"))
    for name in ("CREDENTIALS_DIRECTORY", "CINDER_MAP_SIGNING_KEY"):
        monkeypatch.delenv(name, raising=False)


def a_map(build, status, channel="stable"):
    return {"format": 1, "status": status,
            "discord": {"build": build, "platform": "win", "arch": "x64", "channel": channel},
            "cinder_min": "0.39.0", "files": {"Discord.exe": {"stock_sha256": "ab" * 32, "patched_sha256": "cd" * 32}},
            "edits": [], "symbols": {}, "fields": {}, "missing": [], "checks": {}, "signature": None}


def fake_fetch(made, calls=None):
    """A fetch that 'builds' the given maps unless out has them, as mappipeline.fetch does."""
    def fetch(out, work, channels, cinder_min, **kw):
        if calls is not None:
            calls.append(kw)
        done = []
        for m in made:
            name = mapapply.map_name(m["discord"])
            if os.path.isfile(os.path.join(out, name)):
                done.append((name, "has a map already"))
                continue
            with open(os.path.join(out, name), "w") as f:
                json.dump(m, f)
            done.append((name, m["status"]))
        done.append(("stable-win-arm64-2.0.1.json", "not scannable: win arm64"))
        return done
    return fetch


def run_with_a_linux_build(root, monkeypatch, arch):
    """The job with the real fetch, on a feed with one Linux build and a host without cinder-scan:
    its exit code and what it says about each target."""
    import mappipeline as mp
    import mapplatforms as mpl
    monkeypatch.setattr(mpl.Linux, "native", lambda self: (None, "no cinder-scan here"))
    build = {"channel": "stable", "platform": "linux", "arch": arch, "build": "2.0.1", "url": "x", "deltas": []}

    def fetch(out, work, channels, cinder_min, **kw):
        def download(b, folder):
            raise AssertionError("nothing to download for a target that can't be scanned")
        return mp.fetch(out, work, channels, cinder_min, poll=lambda c, p, a: ([build], []), download=download, **kw)
    ran: tuple[int, Any] = mapjob.run(str(root), "0.39.0", platforms=("linux",), fetch=fetch)
    code, state = ran
    return code, state["targets"]


def test_a_supported_target_without_its_scanner_fails_the_job(tmp_path, monkeypatch):
    code, targets = run_with_a_linux_build(tmp_path / "job", monkeypatch, "x64")
    what = targets["stable-linux-x64-2.0.1.json"]
    assert code == 1 and what.startswith("failed: linux: needs cinder-scan (no cinder-scan here")
    # one that has its map needs no scan, so nothing is wrong
    linux = a_map("2.0.1", "verified-static")
    linux["discord"]["platform"] = "linux"
    (tmp_path / "job" / "maps" / "stable-linux-x64-2.0.1.json").write_text(json.dumps(linux))
    _, targets = run_with_a_linux_build(tmp_path / "job", monkeypatch, "x64")
    assert targets["stable-linux-x64-2.0.1.json"] == "has a map already"


def test_an_unsupported_arch_is_still_only_skipped(tmp_path, monkeypatch):
    code, targets = run_with_a_linux_build(tmp_path / "job", monkeypatch, "arm64")
    assert code == 0 and targets["stable-linux-arm64-2.0.1.json"].startswith("not scannable: linux arm64")


def last_run(root):
    with open(os.path.join(root, "last-run.json")) as f:
        return json.load(f)


def test_a_run_leaves_unsigned_maps(tmp_path):
    root, calls = tmp_path / "job", []
    made = [a_map("2.0.1", "verified-static"), a_map("2.0.9", "experimental", "canary")]
    code, s = mapjob.run(str(root), "0.39.0", platforms=("win",), fetch=fake_fetch(made, calls))
    assert code == 1                                         # the experimental canary map needs a finder fix
    assert calls == [{"platforms": ("win",)}]
    assert s["waiting"] == ["stable-win-x64-2.0.1.json"] == last_run(root)["waiting"]
    assert sorted(os.listdir(root)) == ["experimental", "job.lock", "last-run.json", "maps", "work"]      # nothing published
    assert os.listdir(root / "experimental") == ["canary-win-x64-2.0.9.json"]
    assert json.loads((root / "maps" / "stable-win-x64-2.0.1.json").read_text())["signature"] is None
    assert last_run(root)["exit"] == 1
    # the next run: the map is kept, the experimental one is tried again. Maps that wait are no problem.
    made[1] = a_map("2.0.9", "verified-static", "canary")
    code, s = mapjob.run(str(root), "0.39.0", fetch=fake_fetch(made))
    assert code == 0 and s["targets"]["stable-win-x64-2.0.1.json"] == "has a map already"
    assert len(s["waiting"]) == 2 and s["problems"] == []


def test_it_does_not_run_as_somebody_with_the_key(tmp_path, monkeypatch):
    root, key, logged = str(tmp_path / "job"), tmp_path / "key", []
    fetch = lambda *a, **k: 1 / 0                            # noqa: E731
    key.write_text("never read")
    monkeypatch.setattr(mapjob.mapkey, "default_path", lambda: str(key))
    monkeypatch.setattr(mapjob.mapkey, "load", lambda *a, **k: 1 / 0)
    assert mapjob.run(root, "0.39.0", fetch=fetch, log=logged.append)[0] == 2
    assert "has the map signing key" in logged[0] and "never read" not in logged[0] and not os.path.exists(root)
    key.unlink()
    monkeypatch.setenv("CINDER_MAP_SIGNING_KEY", "c2VlZA==")
    assert mapjob.run(root, "0.39.0", fetch=fetch, log=logged.append)[0] == 2 and "c2VlZA" not in logged[1]
    monkeypatch.delenv("CINDER_MAP_SIGNING_KEY")
    (tmp_path / mapjob.mapkey.CREDENTIAL).write_text("x")
    monkeypatch.setenv("CREDENTIALS_DIRECTORY", str(tmp_path))
    assert mapjob.run(root, "0.39.0", fetch=fetch, log=logged.append)[0] == 2


def test_it_cannot_sign_or_publish():
    """Nothing in the job calls what signs, opens a key or uploads, and the schedules don't ask for it."""
    with open(os.path.join(HERE, "mapjob.py"), encoding="utf-8") as f:
        tree = ast.parse(f.read())
    used = {n.attr for n in ast.walk(tree) if isinstance(n, ast.Attribute)} | {n.id for n in ast.walk(tree) if isinstance(n, ast.Name)}
    assert not used & {"load", "sign", "sign_all", "sign_file", "sign_with_seed", "publish", "upload", "mappublish", "mapsign", "ed25519"}
    for name in os.listdir(os.path.join(HERE, "schedule")):
        with open(os.path.join(HERE, "schedule", name), encoding="utf-8") as f:
            text = f.read()
        assert not any(x in text for x in ("--key-store", "--to ", "'--to'", "LoadCredential", "mapsign")), name


@pytest.mark.parametrize("old", (["--key-store"], ["--key-store", "k"], ["--to", "maps@host:/x"]))
def test_a_schedule_from_before_says_what_to_do(tmp_path, old, capsys):
    assert mapjob.main(["--root", str(tmp_path / "job"), "--cinder-min", "0.39.0", *old]) == 2
    assert "doesn't sign or publish any more" in capsys.readouterr().err and not (tmp_path / "job").exists()


def test_a_fetch_that_raises_is_recorded(tmp_path):
    # the run used to write exit 0 / no problems to last-run.json and leave the
    # exception to whoever reads the log
    root = str(tmp_path / "job")

    def fetch(*a, **k):
        raise OSError(f"discord.com: name resolution failed, {root}{os.sep}work")
    logged = []
    code, s = mapjob.run(root, "0.39.0", fetch=fetch, log=logged.append)
    assert code == 4
    last = last_run(root)
    assert last["exit"] == 4 and any("name resolution failed" in p for p in last["problems"])
    mapjob.Lock(os.path.join(root, "job.lock")).release()                   # free again
    assert any("Traceback" in line for line in logged)
    assert not any(str(tmp_path) in text for text in (json.dumps(last).replace("\\\\", "\\"), *logged))      # no real folders


def test_the_job_lists_stale_maps(tmp_path):
    import cinder_symbols
    root, names = tmp_path / "job", cinder_symbols.declared("w")
    code, s = mapjob.run(str(root), "0.39.0", fetch=fake_fetch([{**a_map("2.0.1", "verified-static"), "missing": names[1:]}]))
    assert code == 0 and s["stale"] == {"stable-win-x64-2.0.1.json": names[:1]} == last_run(root)["stale"]


def test_the_lock_goes_even_if_last_run_cannot_be_written(tmp_path):
    root = tmp_path / "job"
    (root / "last-run.json").mkdir(parents=True)          # can't be replaced by a file
    (root / "last-run.json.part").write_text("somebody's")
    logged = []
    code, s = mapjob.run(str(root), "0.39.0", fetch=lambda *a, **k: [], log=logged.append)
    assert code == 4 and s["exit"] == 4                     # the summary said exit 0
    assert any("last-run.json not written" in p for p in s["problems"])
    assert sorted(n for n in os.listdir(root) if n.startswith("last-run")) == ["last-run.json", "last-run.json.part"]
    assert (root / "last-run.json.part").read_text() == "somebody's"
    (root / "last-run.json").rmdir()                        # and when it can be written
    code, _ = mapjob.run(str(root), "0.39.0", fetch=lambda *a, **k: [])
    assert code == 0 and last_run(root)["exit"] == 0 and (root / "last-run.json.part").read_text() == "somebody's"
    mapjob.Lock(str(root / "job.lock")).release()
    assert any("last-run.json not written" in line for line in logged)


def test_one_run_at_a_time(tmp_path):
    root = tmp_path / "job"
    root.mkdir()
    with mapjob.Lock(str(root / "job.lock")):
        os.utime(root / "job.lock", (0, 0))                 # a run that takes long still has it
        code, _ = mapjob.run(str(root), "0.39.0", fetch=lambda *a, **k: 1 / 0)
        assert code == 3
    code, _ = mapjob.run(str(root), "0.39.0", fetch=lambda *a, **k: [])
    assert code == 0                                        # what is left of an earlier run is only a file
    # a fetch by hand is unpacking: nothing is made or cleaned beside it, and the job says so
    with mapjob.Lock(str(root / "work" / "work.lock")):
        for kw in ({}, {"fetch": lambda *a, **k: [], "clean_older_than": 0}):
            code, s = mapjob.run(str(root), "0.39.0", **kw)
            assert code == 3 and "work.lock" in s["problems"][0]


def test_the_job_deletes_only_old_run_folders_and_only_when_told(tmp_path):
    work = tmp_path / "job" / "work"
    (work / "stock" / "win-x64" / "Discord" / "phoenix-2.0.9").mkdir(parents=True)       # from before, or somebody's
    (work / "stock" / "win-x64" / "Discord" / "phoenix-2.0.9" / "Discord.exe").write_text("x")
    old, new = (mapjob.ownfolder.new_run(str(work), "run") for _ in range(2))
    marker = os.path.join(old, mapjob.ownfolder.RUN_MARKER)
    with open(marker) as f:
        about = json.load(f)
    with open(marker, "w") as f:
        json.dump(about | {"when": about["when"] - 8 * 86400}, f)
    kw = dict(fetch=lambda *a, **k: [])
    code, s = mapjob.run(str(tmp_path / "job"), "0.39.0", **kw)
    assert code == 0 and os.path.exists(old) and "cleaned" not in s
    code, s = mapjob.run(str(tmp_path / "job"), "0.39.0", clean_older_than=mapjob.ownfolder.age("7d"), **kw)
    assert code == 0 and s["cleaned"] == 1 and not os.path.exists(old) and os.path.exists(new)
    assert (work / "stock" / "win-x64" / "Discord" / "phoenix-2.0.9" / "Discord.exe").read_text() == "x"
