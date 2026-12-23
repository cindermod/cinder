"""Discord for Windows on ARM: known by its program, and never copied, scanned or built from an x64 map.

Run with `python -m pytest patcher/tests/test_arm_discord.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import json, os, sys

import pytest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [PATCHER, os.path.join(os.path.dirname(PATCHER), "launcher")]
import buildinfo  # noqa: E402
import update  # noqa: E402

NAME = "phoenix-2.0.9"
ARM, X64 = b"\x64\xaa", b"\x64\x86"


def program(machine, at=0x80):
    return b"MZ" + bytes(0x3a) + at.to_bytes(4, "little") + bytes(at - 0x40) + b"PE\0\0" + machine + bytes(200)


class Looked(Exception):
    """The real build would start: here it never does, whatever is wrong in the code under test."""


@pytest.fixture
def pc(tmp_path, monkeypatch):
    def look(*a, **k):
        raise Looked
    monkeypatch.setattr(update, "try_map", look)
    monkeypatch.setattr(update.phxpatch, "Image", look)
    for name in ("rmtree", "copytree"):
        monkeypatch.setattr(update.shutil, name, look)

    class PC:
        source, out, runtime = tmp_path / "Discord", tmp_path / "builds", tmp_path / "cindercore.dll"

        def discord(self, data):
            (self.source / NAME).mkdir(parents=True, exist_ok=True)
            (self.source / NAME / "Discord.exe").write_bytes(data)

        def build(self, **k):
            return update.build(source=str(self.source), out=str(self.out), version=NAME, force=True, runtime=str(self.runtime), **k)
    PC.runtime.write_bytes(b"runtime")
    return PC()


def test_the_program_says_which_discord_it_is(pc):
    whole = program(ARM)
    cases = {"arm": (whole, True), "x64": (program(X64), False), "cut": (whole[:0x85], False), "cut early": (b"MZ", False), "empty": (b"", False),
             "far": (whole[:0x3c] + b"\xff\xff\xff\xff" + whole[0x40:], False), "not a program": (b"XX" + whole[2:], False)}
    for what, (data, want) in cases.items():
        pc.discord(data)
        assert buildinfo.is_arm64(str(pc.source / NAME)) is want, what
    assert buildinfo.is_arm64(str(pc.source / "phoenix-2.0.10")) is False


def test_nothing_is_looked_for_in_it(pc, capsys):
    pc.discord(program(X64))
    with pytest.raises(Looked):
        pc.build()
    pc.discord(program(ARM))
    assert pc.build(maps_only=True) == update.NO_MAP and not pc.out.exists()
    assert pc.build(app_access="auto") == 1 and "FAILED: Cinder doesn't support Windows on ARM yet" in capsys.readouterr().out
    assert os.listdir(pc.out / NAME) == ["build.json"]   # (only why, not a copy)


@pytest.mark.parametrize("no_runtime", (False, True))
def test_the_launcher_knows_the_answer_next_time(pc, no_runtime):
    """It isn't tried again at each start. A build of the x64 one that is there stays as it is."""
    import cinder
    pc.discord(program(ARM))
    good = pc.out / NAME / "build.json"
    good.parent.mkdir(parents=True)
    good.write_text(json.dumps({"status": "ok"}))
    assert pc.build(app_access="auto", no_runtime=no_runtime) == 1 and json.loads(good.read_text()) == {"status": "ok"}
    known = cinder.reported_failure(str(good.parent), str(pc.source / NAME), str(pc.runtime), buildinfo.patcher_hash(), "auto", not no_runtime)
    assert known and "Windows on ARM" in known["why"]


def test_the_updater_is_told_which_discord_it_is(pc, monkeypatch, tmp_path):
    """The watcher's round, its look at the list of bad versions, and the copy that installs a release."""
    import cinder
    from types import SimpleNamespace
    seen = []
    monkeypatch.setattr(cinder, "CINDER_HOME", str(tmp_path / "home"))
    monkeypatch.setattr(cinder, "load_state", dict)
    monkeypatch.setattr(cinder, "update_state", lambda change: None)
    for name in ("tick", "apply_update", "known_bad"):
        monkeypatch.setattr(cinder.updater, name, lambda paths, *a, _n=name, **k: seen.append((_n, paths.arm)) or [])
    a = SimpleNamespace(source=str(pc.source), if_missing=False, apply_update="0.15.0", wait_pid=None, restart=False, roll_back=False,
                        discord_build="2.0.9")
    for data, arm in ((program(ARM), True), (program(X64), False)):
        pc.discord(data)
        cinder.update_round(a, {}, NAME)
        assert not cinder.stop_when_bad(a, {}, NAME)
        cinder.apply_update(a)
        assert seen == [("tick", arm), ("known_bad", arm), ("apply_update", arm)]
        seen.clear()
    cinder.update_round(a, {}, None)
    assert seen == [("tick", False)]


SHA = "0" * 64
NOT_YET = "Cinder 0.15.0 does not support Windows on ARM yet."


def release(arm=True):
    """A made-up manifest. The two lists differ: 2.0.8 is only for x64, 2.0.9 is bad there and fine on ARM."""
    def files(arch):
        return [{"name": f"{n}-windows-{arch}.{e}", "os": "windows", "arch": arch, "role": r, "size": 1, "sha256": SHA, "url": f"{n}-windows-{arch}.{e}"}
                for n, e, r in (("cinder", "zip", "app"), ("cindercore", "dll", "runtime"))]
    m = {"version": "0.15.0", "missing": [] if arm else ["windows-aarch64"], "discord": {
        "windows-x86_64": {"unlisted": "pause", "builds": {"2.0.8": {"status": "ok"}, "2.0.9": {"status": "bad"}}}},
        "files": files("x86_64") + [{"name": "install.ps1", "os": "any", "arch": "any", "role": "script", "size": 1, "sha256": SHA, "url": "install.ps1"}]}
    if arm:
        m["files"] += files("aarch64")
        m["discord"]["windows-aarch64"] = {"unlisted": "pause", "builds": {"2.0.9": {"status": "ok"}, "2.0.7": {"status": "bad"}}}
    return m


@pytest.fixture
def look(tmp_path, monkeypatch):
    """What check() says about a release. Nothing is downloaded, and nothing is deleted."""
    from cinder import updater
    paths = updater.Paths(str(tmp_path / "home"))
    os.makedirs(paths.app)
    with open(os.path.join(paths.app, "version.txt"), "w") as f:
        f.write("0.14.0")
    monkeypatch.setattr(updater, "base_of", lambda cfg, record: "https://example.test")

    def check(m, arm, build="2.0.9"):
        paths.arm = arm
        monkeypatch.setattr(updater, "read_manifest", lambda base, opener: (m, base))
        st = updater.check(paths, {}, {}, build)[0]
        assert st["state"] == "available"   # (with an error nothing is asked, downloaded or installed)
        return st["error"]
    check.updater, check.paths = updater, paths
    return check


def test_a_release_with_files_for_arm_supports_it(look):
    unlisted = "Cinder 0.15.0 does not yet list Discord {} as supported."
    assert look(release(), True) is None
    assert look(release(), True, "2.0.8") == unlisted.format("2.0.8")   # (that is x64's list)
    assert look(release(), True, "2.0.7") == unlisted.format("2.0.7")
    assert look.updater.known_bad(look.paths, {}, {}) == ["2.0.7"]
    # a build of the x64 Discord with the same number says nothing about this one
    look.updater.write_json(os.path.join(look.paths.builds, "phoenix-2.0.6", "build.json"), {"status": "ok", "patch_map": {"made": 1}})
    assert look(release(), False, "2.0.6") is None
    assert look(release(), True, "2.0.6") == unlisted.format("2.0.6")


def broken():
    """Releases without a whole, sound entry for ARM."""
    def change(what):
        m = release()
        what(m)
        return m
    arm = lambda m: next(f for f in m["files"] if f["arch"] == "aarch64")
    discord = lambda m: m["discord"]
    yield "none", release(arm=False)
    yield "no program", change(lambda m: m["files"].remove(arm(m)))
    yield "no runtime", change(lambda m: m["files"].pop())
    yield "no list", change(lambda m: discord(m).pop("windows-aarch64"))
    yield "no checksum", change(lambda m: arm(m).pop("sha256"))
    yield "no address", change(lambda m: arm(m).pop("url"))
    yield "no name", change(lambda m: arm(m).pop("name"))
    yield "a folder in the name", change(lambda m: arm(m).update(name="../x"))
    yield "said to be missing", change(lambda m: m.update(missing=["windows-aarch64"]))
    yield "an odd list", change(lambda m: discord(m).update({"windows-aarch64": ["2.0.9"]}))
    yield "odd versions", change(lambda m: discord(m)["windows-aarch64"].update(builds=["2.0.9"]))
    yield "an odd version", change(lambda m: discord(m)["windows-aarch64"].update(builds={"2.0.9": "ok"}))


@pytest.mark.parametrize("what, m", list(broken()), ids=lambda v: v if isinstance(v, str) else "")
def test_a_release_without_a_whole_entry_for_arm_does_not(look, what, m):
    for build in ("2.0.8", "2.0.9", None):
        assert look(m, True, build) == NOT_YET
    assert look.updater.known_bad(look.paths, {}, {}) == []
    assert look(m, False, "2.0.8") is None   # and for x64 nothing changes


def test_the_x64_discord_is_as_before(look):
    for arm in (False, True):
        assert look(release(arm), False, "2.0.8") is None and look(release(arm), False, None) is None
        assert look(release(arm), False, "2.0.9") == "Cinder 0.15.0 does not yet list Discord 2.0.9 as supported."
        assert look.updater.known_bad(look.paths, {}, {}) == ["2.0.9"]


def test_the_download_is_the_one_for_that_discord(look, monkeypatch, tmp_path):
    """With stand-ins for the download and for everything that deletes."""
    import contextlib, shutil, zipfile
    from types import SimpleNamespace
    updater, paths, got = look.updater, look.paths, []
    here = tmp_path / "stage"

    def download(url, dest, size, sha, opener=None, progress=None):
        got.append(url.rsplit("/", 1)[1])
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        if dest.endswith(".zip"):
            with zipfile.ZipFile(dest, "w") as z:
                z.writestr("Cinder.exe", b"MZ")
        else:
            with open(dest, "wb") as f:
                f.write(b"MZ")
    monkeypatch.setattr(updater, "download", download)
    monkeypatch.setattr(updater, "new_stage", lambda paths, version, receipt: contextlib.nullcontext(str(here / paths.os_arch[1])))
    monkeypatch.setattr(updater, "_payload", lambda *a: {})
    monkeypatch.setattr(updater, "shutil", SimpleNamespace(**{**vars(shutil), "rmtree": lambda *a, **k: None}))
    for arm, arch, listed, bad in ((True, "aarch64", "2.0.9", "2.0.7"), (False, "x86_64", "2.0.8", "2.0.9")):
        paths.arm = arm
        updater.stage(paths, release(), "https://example.test")
        assert got == [f"cinder-windows-{arch}.zip", f"cindercore-windows-{arch}.dll", "install.ps1"]
        got.clear()
        s = json.loads((here / arch / "staged.json").read_text())
        assert (s["arch"], s["discord_builds"], s["discord_bad"]) == (arch, [listed], [bad])
        assert updater.staged_supports(paths, s, listed) and updater.staged_supports(paths, s, None) and not updater.staged_supports(paths, s, bad)
        paths.arm = not arm   # another Discord took its place meanwhile
        assert not updater.staged_supports(paths, s, listed)
    old = {"discord_builds": ["2.0.9"], "discord_bad": [], "unlisted": "try"}   # (one from before "arch" is for x64)
    for arm in (False, True):
        paths.arm = arm
        assert updater.staged_supports(paths, old, "2.0.9") is not arm
