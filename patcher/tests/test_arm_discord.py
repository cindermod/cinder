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


@pytest.fixture
def pc(tmp_path):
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


def test_nothing_is_looked_for_in_it(pc, monkeypatch, capsys):
    class Looked(Exception):
        pass

    def look(*a, **k):
        raise Looked
    monkeypatch.setattr(update, "try_map", look)
    monkeypatch.setattr(update.phxpatch, "Image", look)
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


def test_the_watcher_tells_the_updater(pc, monkeypatch, tmp_path):
    import cinder
    from types import SimpleNamespace
    seen = []
    monkeypatch.setattr(cinder, "CINDER_HOME", str(tmp_path / "home"))
    monkeypatch.setattr(cinder.updater, "tick", lambda paths, *a, **k: seen.append(paths.arm))
    for data in (program(ARM), program(X64)):
        pc.discord(data)
        cinder.update_round(SimpleNamespace(source=str(pc.source)), {}, NAME)
    cinder.update_round(SimpleNamespace(source=str(pc.source)), {}, None)
    assert seen == [True, False, False]


def test_no_release_is_said_to_support_it(tmp_path, monkeypatch):
    """Its version is in the release's list, for x64. (A whole round of the watcher: launcher/tests/test_updater.py.)"""
    from cinder import updater
    paths = updater.Paths(str(tmp_path / "home"))
    os.makedirs(paths.app)
    with open(os.path.join(paths.app, "version.txt"), "w") as f:
        f.write("0.14.0")
    m = {"version": "0.15.0", "discord": {"windows-x86_64": {"unlisted": "try", "builds": {"2.0.9": {"status": "ok"}}}}}
    monkeypatch.setattr(updater, "base_of", lambda cfg, record: "https://example.test")
    monkeypatch.setattr(updater, "read_manifest", lambda base, opener: (m, base))
    staged = {"discord_builds": ["2.0.9"], "discord_bad": [], "unlisted": "try"}
    for arm, error in ((False, None), (True, "Cinder 0.15.0 does not support Windows on ARM yet.")):
        paths.arm = arm
        st = updater.check(paths, {}, {}, "2.0.9")[0]
        assert (st["state"], st["error"]) == ("available", error)   # (with an error nothing is asked, downloaded or installed)
        assert updater.staged_supports(paths, staged, "2.0.9") is not arm
        assert updater.staged_supports(paths, staged, None)   # (only whether the download is whole)
