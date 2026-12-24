"""The watcher (Cinder.exe --watch) is there while Discord is open: who starts it, and when it ends. And an update that the power
cut short, up to the next start of Discord. Processes, windows and Discord are stand-ins, and nothing is deleted here, so this
is fine on any PC."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib
import json
import os
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "launcher"), str(ROOT / "patcher")]
import cinder  # noqa: E402
import updater  # noqa: E402


@pytest.fixture
def pc(tmp_path, monkeypatch):
    """A Cinder in tmp_path. discord: what watched_discord says, one answer after the other (the last one stays)."""
    p = SimpleNamespace(home=tmp_path, a=SimpleNamespace(interval=120, source=str(tmp_path / "Discord"), out=str(tmp_path / "builds"), runtime=""),
                        discord=[True], started=[], did=[], free=[True], waits=0)

    @contextlib.contextmanager
    def lock(path, timeout=900):
        if not (p.free.pop(0) if len(p.free) > 1 else p.free[0]):
            raise TimeoutError(path)
        p.did.append("lock")
        yield
        p.did.append("free")

    def idle(seconds, step=5):
        p.waits += 1
        assert p.waits < 20, "the watcher doesn't end"
    for name, value in {"CINDER_HOME": str(tmp_path), "CONFIG_PATH": str(tmp_path / "launcher.json"), "STATE_PATH": str(tmp_path / "launcher-state.json"),
                        "single_instance": lock, "idle": idle, "drop_sign_in_entry": lambda: None, "shutting_down": lambda: False,
                        "watched_discord": lambda a: p.discord.pop(0) if len(p.discord) > 1 else p.discord[0],
                        "start_detached": lambda exe, args=(): p.started.append(args), "update_round": lambda a, cfg, name: p.did.append("round")}.items():
        monkeypatch.setattr(cinder, name, value)
    monkeypatch.setattr(cinder.buildinfo, "FROZEN", True)
    monkeypatch.setattr(updater, "clean_stages", lambda paths: None)
    monkeypatch.setattr(updater, "clear_way_back", lambda paths: None)
    return p


def test_it_ends_after_a_whole_round_without_discord(pc):
    pc.discord = [True, True, False]        # (closed after the second round began)
    assert cinder.watch(pc.a) == 0
    assert pc.did == ["lock", "round", "round", "round", "free"] and pc.waits == 2


def test_a_discord_that_opened_during_the_last_round_keeps_it(pc):
    pc.discord = [False, True, True, False]
    assert cinder.watch(pc.a) == 0
    assert pc.did == ["lock", "round", "round", "round", "free"] and pc.waits == 2


def test_a_discord_that_opened_right_at_the_end_gets_a_watcher(pc):
    """Its own start saw that this one still ran, and started none."""
    pc.discord = [False, False, True, False]
    assert cinder.watch(pc.a) == 0
    assert pc.did == ["lock", "round", "free", "lock", "round", "free"]
    pc.discord, pc.free, pc.did = [False, False, True], [True, False], []       # (or that start did start one)
    assert cinder.watch(pc.a) == 0 and pc.did == ["lock", "round", "free"]


def test_an_update_that_goes_in_ends_it_with_its_lock(pc, monkeypatch):
    monkeypatch.setattr(cinder, "update_round", lambda a, cfg, name: "exit")
    assert cinder.watch(pc.a) == 0 and pc.did == ["lock"]       # (the applier waits for the end of this process)


@pytest.mark.parametrize("name", ["update-question", "old-discord", "bad-version"])
def test_a_window_of_its_own_keeps_it(pc, name):
    pc.discord, answered = [False], threading.Event()
    t = threading.Thread(target=answered.wait, args=(30,), name=name, daemon=True)
    t.start()
    assert not cinder.watch_over(pc.a)
    answered.set()
    t.join(30)
    assert cinder.watch_over(pc.a)


def test_a_request_keeps_it(pc):
    pc.discord = [False]
    Path(updater.Paths(str(pc.home)).request).write_text("{}")
    assert not cinder.watch_over(pc.a)


def test_from_a_checkout_it_never_ends(pc, monkeypatch):
    monkeypatch.setattr(cinder.buildinfo, "FROZEN", False)
    pc.discord = [False]
    with pytest.raises(AssertionError, match="doesn't end"):
        cinder.watch(pc.a)
        raise RuntimeError


@pytest.mark.parametrize("open_, runs, frozen, starts", [(True, False, True, True), (True, True, True, False), (False, False, True, False), (True, False, False, False)])
def test_who_starts_it(pc, monkeypatch, open_, runs, frozen, starts):
    pc.discord = [open_]
    monkeypatch.setattr(cinder.buildinfo, "FROZEN", frozen)
    monkeypatch.setattr(updater, "lock_held", lambda path: runs and path.endswith("watch.lock"))
    cinder.start_watcher(pc.a)
    assert pc.started == ([["--watch"]] if starts else [])


def test_a_watcher_that_cannot_start_stops_nothing(pc, monkeypatch):
    def refused(exe, args=()):
        raise OSError("no")
    monkeypatch.setattr(cinder, "start_detached", refused)
    cinder.start_watcher(pc.a)


def test_which_discord_it_lives_with(tmp_path, monkeypatch):
    a = SimpleNamespace(source=str(tmp_path / "Discord"), out=str(tmp_path / "builds"))
    ours, stock = str(tmp_path / "builds/phoenix-2.0.7/Discord.exe"), str(tmp_path / "Discord/phoenix-2.0.7/Discord.exe")
    monkeypatch.setattr(cinder, "STATE_PATH", str(tmp_path / "launcher-state.json"))
    monkeypatch.setattr(updater, "process_born", lambda pid: 1)
    for procs, mark, lives in (({}, None, False), ({1: ours}, None, True), ({1: stock}, None, False), ({1: stock}, 1, True), ({1: stock}, 2, False), ({1: stock, 2: ours}, None, True)):
        monkeypatch.setattr(cinder, "discord_procs", lambda a, procs=procs: procs)
        Path(cinder.STATE_PATH).write_text(json.dumps({"stock_started": {"pid": mark, "born": 1}} if mark else {}))
        assert cinder.watched_discord(a) == lives, (procs, mark)


def test_no_update_goes_in_while_windows_shuts_down(tmp_path, monkeypatch):
    asked = []
    monkeypatch.setattr(cinder, "CINDER_HOME", str(tmp_path))
    monkeypatch.setattr(updater, "tick", lambda *a, **k: asked.append(1) or "exit")
    monkeypatch.setattr(cinder, "shutting_down", lambda: True)
    a = SimpleNamespace(source=str(tmp_path / "Discord"), out=str(tmp_path / "builds"))
    assert cinder.update_round(a, {}, None) is None and not asked
    monkeypatch.setattr(cinder, "shutting_down", lambda: False)
    assert cinder.update_round(a, {}, None) == "exit" and asked


@pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
def test_windows_is_not_shutting_down_now():
    assert cinder.shutting_down() is False


# ---- what a start does

@pytest.mark.parametrize("gate_only", [False, True])
def test_only_a_discord_with_cinder_finishes_an_install(tmp_path, monkeypatch, gate_only):
    """The gate-only one says nothing about Cinder's runtime."""
    def wait(timeout):
        raise cinder.subprocess.TimeoutExpired("Discord", timeout)
    did = []
    monkeypatch.setattr(cinder, "CINDER_HOME", str(tmp_path))
    monkeypatch.setattr(cinder.buildinfo, "FROZEN", True)
    monkeypatch.setattr(cinder, "update_state", lambda fn: None)
    monkeypatch.setattr(cinder, "retry_shortcut", lambda on: None)
    monkeypatch.setattr(cinder, "install_works", lambda: did.append("finished"))
    monkeypatch.setattr(updater, "confirmed", lambda paths: False)
    assert cinder.confirm_start((SimpleNamespace(wait=wait), "key", "src", "exe"), SimpleNamespace(gate_only=gate_only), secs=0) is None
    assert did == ([] if gate_only else ["finished"])


@pytest.mark.parametrize("how, waits, back", [("cinder", 0, 1), ("stock", cinder.CONFIRM_SECS, 1), ("none", 0, 0)])
def test_a_start_takes_the_links_back_once_and_starts_the_watcher(tmp_path, monkeypatch, how, waits, back):
    did = []

    def launch(a):
        a.started = ("proc", "key", "src", str(tmp_path / "builds/phoenix-2.0.7/Discord.exe")) if how == "cinder" else None
        if how == "stock":
            a.stock_opened = True
        did.append("launch")
        return 0
    for name, value in {"CINDER_HOME": str(tmp_path), "CONFIG_PATH": str(tmp_path / "launcher.json"), "STATE_PATH": str(tmp_path / "launcher-state.json"),
                        "installing_now": lambda a: False, "check_before_start": lambda a: False, "launch": launch, "message_box": lambda *a, **k: did.append("box"),
                        "single_instance": lambda path, timeout=900: contextlib.nullcontext(), "setup_logging": lambda: None, "discord_exe": lambda a: None,
                        "pass_on_links": lambda a: None, "start_watcher": lambda a: did.append("watcher"), "confirm_start": lambda started, a: did.append("confirm"),
                        "refresh_map": lambda a, name: None, "take_links_back": lambda a, cfg: did.append("links")}.items():
        monkeypatch.setattr(cinder, name, value)
    monkeypatch.setattr(cinder.time, "sleep", lambda s: did.append(s))
    assert cinder.main(["--source", str(tmp_path / "Discord"), "--out", str(tmp_path / "builds")]) == 0
    assert did == ["launch", "watcher", *(["confirm"] if how == "cinder" else []), *([waits] if waits else []), *["links"] * back]


@pytest.mark.parametrize("ours, late, watcher, looks", [(True, True, False, True), (True, False, False, False), (False, True, False, False), (True, True, True, False)])
def test_an_expired_discord_is_replaced_before_it_opens(tmp_path, monkeypatch, ours, late, watcher, looks):
    """Discord would only say that it is too old. Only one that Cinder downloaded, and not when the watcher does it."""
    a = SimpleNamespace(stock=False, gate_only=False, build_only=False, force=False, source=str(tmp_path / "Discord"), out=str(tmp_path / "builds"))
    checks, said = [], []
    for name, value in {"CINDER_HOME": str(tmp_path), "load_config": lambda path=None: {"check_update": "install.ps1"}, "may_build": lambda *a: True, "is_paused": lambda *a: False,
                        "pick_build": lambda source, cfg: "phoenix-2.0.7", "opened_meanwhile": lambda a: False, "discord_looked": lambda look, rc: checks.append((look, rc)),
                        "discord_age": lambda a, cfg: cinder.Aged("phoenix-2.0.7", (2, 0, 7), "stable", ours, {}, late, late),
                        "look_for_discord": lambda a, cfg, up: "late", "check_update": lambda path, **k: checks.append((path, k)) or 0,
                        "single_instance": lambda path, timeout=900: contextlib.nullcontext()}.items():
        monkeypatch.setattr(cinder, name, value)
    monkeypatch.setattr(cinder, "with_progress", lambda title, text, fn, **k: said.append(text) or fn())
    monkeypatch.setattr(updater, "lock_held", lambda path: watcher)
    assert cinder.check_before_start(a) is False      # (and the start goes on, with the new one)
    assert said == ([cinder.LATE_TEXT] if looks else [])
    assert checks == ([("install.ps1", {"opens": True, "look": "late"}), ("late", 0)] if looks else [])


# ---- an update that the power cut short after the new release was in place

@pytest.fixture
def cut(tmp_path, monkeypatch):
    """app is 2.0.0, app.prev 1.0.0, and update.json still says "applying"."""
    paths = updater.Paths(str(tmp_path / "Cinder"))
    for folder, version in ((paths.app, "2.0.0"), (paths.prev, "1.0.0"), (os.path.join(paths.stage("2.0.0"), "app"), "2.0.0")):
        os.makedirs(folder)
        Path(folder, "version.txt").write_text(version)
        Path(folder, "Cinder.exe").write_text(version)
    Path(paths.state).write_text(json.dumps({"schema": 1, "state": "applying", "latest": "2.0.0", "wanted": True, "attempts": {"2.0.0": 1},
                                             "applying": {"version": "2.0.0", "from": "1.0.0", "at": updater.now_iso(), "swapped": True}}))
    monkeypatch.setattr(updater, "_verified_stage", lambda paths, st, build=None: {"payload": {"install.ps1": "the script"}})
    monkeypatch.setattr(updater, "_save_installer", lambda paths, version, src: None)
    monkeypatch.setattr(updater, "set_display_version", lambda paths, build: None)
    monkeypatch.setattr(updater, "_drop", lambda paths, path: None)
    return paths


def test_once_it_has_opened_discord_it_is_in(cut):
    assert updater.finish_cut_short(cut)
    st = updater.load_state(cut)
    assert (st["state"], st["current"], st["last"]["result"], st["last"]["from"], st["confirm"]) == ("idle", "2.0.0", "ok", "1.0.0", True)
    assert not {"applying", "wanted", "attempts"} & set(st) and os.path.isdir(cut.prev)       # (app.prev goes once Discord ran for a while)
    assert not updater.finish_cut_short(cut)      # (only once)
    assert not updater.handoff_rollback(cut, lambda *a: pytest.fail("rolled back"), 1, wait=0, procs={})


@pytest.mark.parametrize("why", ["already back", "another version", "an install runs"])
def test_what_is_not_in_is_not_recorded_so(cut, why):
    if why != "an install runs":
        Path(cut.app, "version.txt").write_text("1.0.0" if why == "already back" else "3.0.0")
    before = Path(cut.state).read_text()
    with updater.file_lock(cut.lock) if why == "an install runs" else contextlib.nullcontext():
        assert not updater.finish_cut_short(cut)
    assert Path(cut.state).read_text() == before


def test_it_is_never_rolled_back_while_discord_runs(cut):
    """The watcher's first round before, during and after the first start."""
    started, me = [], os.getpid()
    run = lambda procs: updater.handoff_rollback(cut, lambda exe, args: started.append(args), me, wait=0, procs=procs)   # noqa: E731
    discord, launcher = os.path.join(cut.builds, "phoenix-2.0.7", "Discord.exe"), os.path.join(cut.app, "Cinder.exe")
    before = Path(cut.state).read_text()
    assert not run({me: launcher, 7: launcher}) and not run({me: launcher, 8: discord})       # another start prepares it; it runs
    assert started == [] and Path(cut.state).read_text() == before
    assert run({me: launcher}) and started == [["--apply-update", "2.0.0", "--wait-pid", str(me), "--roll-back"]]


def test_a_release_that_cannot_prepare_discord_goes_back_at_once_and_discord_opens(cut, monkeypatch):
    started = []
    monkeypatch.setattr(cinder, "CINDER_HOME", cut.home)
    monkeypatch.setattr(cinder.buildinfo, "FROZEN", True)
    monkeypatch.setattr(cinder, "start_detached", lambda exe, args: started.append((exe, args)))
    monkeypatch.setattr(updater, "process_paths", dict)
    assert cinder.undo_update()
    assert started == [(os.path.join(cut.stage("2.0.0"), "app", "Cinder.exe"), ["--apply-update", "2.0.0", "--wait-pid", str(os.getpid()), "--roll-back", "--restart"])]
    updater.write_json(cut.state, {"state": "idle"})
    assert not cinder.undo_update() and len(started) == 1       # (no update was cut short: the start says what failed)


def test_the_applier_puts_nothing_back_under_a_discord_that_runs(cut):
    before = Path(cut.state).read_text()
    rc = updater.apply_update(cut, "2.0.0", run=lambda *a, **k: 0, start=lambda *a, **k: None, wait=0, roll_back_only=True,
                              procs={7: os.path.join(cut.builds, "phoenix-2.0.7", "Discord.exe")})
    assert rc == 1 and Path(cut.app, "version.txt").read_text() == "2.0.0" and Path(cut.state).read_text() == before


def test_nothing_is_tried_again_within_half_an_hour(cut, monkeypatch):
    """Rolled back after the cut: the user is not asked again, and it goes in at a close later."""
    monkeypatch.setattr(updater, "staged", lambda paths, version: True)
    st, now = updater.load_state(cut), time.time()
    updater.rolled_back(cut, st, "2.0.0", st["applying"])
    st = updater.load_state(cut)
    assert st["state"] == "staged" and st.get("wanted") and 1700 < float(st["retry_after"]) - now <= 1810, st
