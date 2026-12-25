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

    def idle(seconds, step=5, closes=None):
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


def test_it_ends_also_when_the_settings_cannot_be_read(pc, monkeypatch):
    """Nothing is done in such a round, but the watcher still doesn't stay without Discord."""
    monkeypatch.setattr(cinder, "load_config", lambda path=None: cinder.Unread())
    pc.discord = [True, True, False]
    assert cinder.watch(pc.a) == 0
    assert pc.did == ["lock", "free"] and pc.waits == 2


def test_discords_links_are_taken_back_later_when_the_settings_cannot_be_read(pc, monkeypatch):
    mark, asked = {"at": 1, "pid": 5, "born": 1}, []
    cinder.save_state({"stock_started": mark})
    monkeypatch.setattr(cinder, "discord_procs", lambda a: {})
    monkeypatch.setattr(cinder, "reassert_url_handler", lambda cfg, stock_dirs=(): asked.append(stock_dirs))
    cinder.take_links_back(pc.a, cinder.Unread())
    assert not asked and cinder.load_state()["stock_started"] == mark
    cinder.take_links_back(pc.a, {})
    assert asked == [[pc.a.source]] and "stock_started" not in cinder.load_state()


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


@pytest.mark.parametrize("name", ["update-question", "bad-version"])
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


# ---- discord://, which each Discord takes when it starts

LINK, ICON = '"C:\\Cinder\\app\\Cinder.exe" -- --url -- "%1"', '"C:\\Cinder\\app\\Cinder.exe",0'
ALONGSIDE = {}
REPLACE = {"url_handler": LINK, "url_icon": ICON}


@pytest.fixture
def links(pc, monkeypatch):
    """A registry in a dict, and a clock that only a wait for Discord moves. writes: (second, key) of what Cinder wrote.
    takes: {second: exe}, when a Discord writes discord:// to that exe. ends: (second, exit code) of Discord."""
    r = SimpleNamespace(now=0, cfg=REPLACE, reg={"shell\\open\\command": LINK, "DefaultIcon": ICON}, writes=[], waits=[], takes={}, ends=None,
                        build=str(pc.home / "builds" / "phoenix-2.0.7" / "Discord.exe"), stock=str(pc.home.parent / "Discord" / "Discord.exe"))

    def takes(exe):
        r.reg.update({"shell\\open\\command": f'"{exe}" --url -- "%1"', "DefaultIcon": f'"{exe}",-1'})

    def wait(timeout):
        r.waits.append(timeout)
        end = min(r.now + timeout, r.ends[0] if r.ends else 1e9)
        for at in sorted(t for t in r.takes if r.now < t <= end):
            takes(r.takes[at])
        r.now += timeout if not r.ends else end - r.now
        if r.ends and r.now == r.ends[0]:
            return r.ends[1]
        raise cinder.subprocess.TimeoutExpired("Discord", timeout)

    def write(sub, value):
        r.writes.append((r.now, sub))
        r.reg[sub] = value
    real = cinder.reassert_url_handler
    monkeypatch.setattr(cinder, "reassert_url_handler", lambda cfg, stock_dirs=(): real(cfg, r.reg.get, write, str(pc.home), stock_dirs))
    monkeypatch.setattr(cinder, "load_config", lambda path=None: r.cfg)
    r.take, r.proc = takes, SimpleNamespace(wait=wait)
    return r


def test_the_links_are_back_soon_after_discord_took_them(links):
    """Not only after 90 seconds: Windows can be restarted before that."""
    links.takes = {3: links.build, 12: links.build}
    with pytest.raises(cinder.subprocess.TimeoutExpired):
        cinder.wait_with_links(links.proc, 90)
    assert links.writes == [(at, sub) for at in (5, 15) for sub in links.reg]
    assert links.reg == {"shell\\open\\command": LINK, "DefaultIcon": ICON}
    assert links.now == 90 and len(links.waits) == len(cinder.LINK_LOOKS) + 1


@pytest.mark.parametrize("who, cfg", [("nobody", REPLACE), ("stock", REPLACE), ("build", ALONGSIDE), ("build", cinder.Unread())])
def test_an_early_look_leaves_other_links_alone(links, who, cfg):
    """The right one, that of the regular Discord, and any of them when Cinder has none of its own or can't read its settings."""
    links.cfg, links.takes = cfg, {} if who == "nobody" else {3: getattr(links, who)}
    with pytest.raises(cinder.subprocess.TimeoutExpired):
        cinder.wait_with_links(links.proc, 90)
    assert links.writes == [] and links.now == 90


def test_a_discord_that_ends_early_is_seen_at_once(links):
    links.takes, links.ends = {3: links.build, 6: links.build}, (7, 5)
    assert cinder.wait_with_links(links.proc, 90) == 5
    assert links.now == 7 and {at for at, _ in links.writes} == {5}     # (main() looks once more after it)


def test_a_start_waits_for_discord_that_way(links, monkeypatch):
    monkeypatch.setattr(cinder, "retry_shortcut", lambda on: None)
    links.takes = {3: links.build}
    assert cinder.confirm_start((links.proc, "key", "src", "exe"), SimpleNamespace(gate_only=False, previous=True)) is None
    assert {at for at, _ in links.writes} == {5} and links.now == cinder.CONFIRM_SECS


@pytest.mark.parametrize("who, cfg, back", [("build", REPLACE, True), ("stock", REPLACE, False), ("build", ALONGSIDE, False), ("build", cinder.Unread(), False)])
def test_the_watcher_takes_the_links_back_too(pc, links, who, cfg, back):
    """A Discord that was started without the launcher. Each whole round looks once and writes only what is wrong."""
    links.cfg, pc.discord = cfg, [True, True, False]
    links.take(getattr(links, who))
    before = dict(links.reg)
    assert cinder.watch(pc.a) == 0 and pc.waits == 2
    assert links.writes == ([(0, sub) for sub in before] if back else [])
    assert links.reg == ({"shell\\open\\command": LINK, "DefaultIcon": ICON} if back else before)


def test_the_watcher_looks_at_the_links_before_anything_slow(pc, links, monkeypatch):
    """A round can wait for a download, a window or a build, and it can fail."""
    links.take(links.build)
    seen = []

    def pick(source, cfg):
        seen.append(dict(links.reg))
        raise OSError("no folder")
    monkeypatch.setattr(cinder, "pick_build", pick)
    pc.discord = [True, False]
    assert cinder.watch(pc.a) == 0
    assert seen and seen[0] == {"shell\\open\\command": LINK, "DefaultIcon": ICON}


# ---- what a start does

@pytest.mark.parametrize("gate_only, previous", [(False, False), (True, False), (False, True)])
def test_only_a_discord_with_cinder_finishes_an_install(tmp_path, monkeypatch, gate_only, previous):
    """The gate-only one says nothing about Cinder's runtime, and the previous build nothing about the Cinder that is installed."""
    def wait(timeout):
        raise cinder.subprocess.TimeoutExpired("Discord", timeout)
    did = []
    monkeypatch.setattr(cinder, "CINDER_HOME", str(tmp_path))
    monkeypatch.setattr(cinder.buildinfo, "FROZEN", True)
    monkeypatch.setattr(cinder, "update_state", lambda fn: None)
    monkeypatch.setattr(cinder, "retry_shortcut", lambda on: None)
    monkeypatch.setattr(cinder, "install_works", lambda: did.append("finished"))
    monkeypatch.setattr(updater, "confirmed", lambda paths: False)
    assert cinder.confirm_start((SimpleNamespace(wait=wait), "key", "src", "exe"), SimpleNamespace(gate_only=gate_only, previous=previous), secs=0) is None
    assert did == ([] if gate_only or previous else ["finished"])


START = {"cinder": ["launch", "in", "watcher", "confirm", "watcher", "links"],
         "crashed": ["launch", "in", "watcher", "confirm", "watcher", "ended", "links"],
         "stock": ["launch", "watcher", "ended", "links"], "none": ["launch", "watcher"], "check": ["check", "watcher", "ended", "links"]}


@pytest.mark.parametrize("how", START)
def test_a_start_takes_the_links_back_once_and_starts_the_watcher(tmp_path, monkeypatch, how):
    """crashed: Discord without Cinder was opened after it. check: the button in the window of the check. And only a Discord
    with Cinder shows that an install which was cut short works ("in")."""
    did = []

    def stock(a):
        a.stock_opened, a.stock_proc = True, SimpleNamespace(wait=lambda timeout: did.append("ended"))
        return True

    def runs(timeout):
        raise cinder.subprocess.TimeoutExpired("Discord", timeout)

    def launch(a):
        a.started = (SimpleNamespace(wait=runs), "key", "src", str(tmp_path / "builds/phoenix-2.0.7/Discord.exe")) if how in ("cinder", "crashed") else None
        did.append("launch")
        if how == "stock":
            stock(a)
        return 0

    def confirm(started, a):
        did.append("confirm")
        if how == "crashed":
            stock(a)
    monkeypatch.setattr(cinder.buildinfo, "FROZEN", True)
    monkeypatch.setattr(updater, "finish_cut_short", lambda paths: did.append("in"))
    monkeypatch.setattr(updater, "load_state", lambda paths: {"state": "applying"})
    monkeypatch.setattr(cinder, "leave_prev", lambda a, argv: False)
    monkeypatch.setattr(cinder, "update_waits", lambda a, st=None: False)
    monkeypatch.setattr(cinder, "watched_discord", lambda a: True)
    for name, value in {"CINDER_HOME": str(tmp_path), "CONFIG_PATH": str(tmp_path / "launcher.json"), "STATE_PATH": str(tmp_path / "launcher-state.json"),
                        "installing_now": lambda a: False, "check_before_start": lambda a: how == "check" and (did.append("check"), stock(a))[1], "launch": launch, "message_box": lambda *a, **k: did.append("box"),
                        "single_instance": lambda path, timeout=900: contextlib.nullcontext(), "setup_logging": lambda: None, "discord_exe": lambda a: None,
                        "pass_on_links": lambda a: None, "start_watcher": lambda a: did.append("watcher"), "confirm_start": confirm,
                        "refresh_map": lambda a, name: None, "take_links_back": lambda a, cfg: did.append("links")}.items():
        monkeypatch.setattr(cinder, name, value)
    assert cinder.main(["--source", str(tmp_path / "Discord"), "--out", str(tmp_path / "builds")]) == 0
    assert did == START[how]


@pytest.mark.parametrize("ours, late, watcher, looks", [(True, True, False, True), (True, False, False, False), (False, True, False, True), (True, True, True, False)])
def test_an_expired_discord_is_replaced_before_it_opens(tmp_path, monkeypatch, ours, late, watcher, looks):
    """Discord would only say that it is too old. Not when the watcher does it. ours: Cinder downloaded it, else it is Discord's own app."""
    a = SimpleNamespace(stock=False, gate_only=False, build_only=False, force=False, source=str(tmp_path / "Discord"), out=str(tmp_path / "builds"))
    checks, said, buttons, asked = [], [], [], []
    for name, value in {"CINDER_HOME": str(tmp_path), "load_config": lambda path=None: {"check_update": "install.ps1"}, "may_build": lambda *a: True, "is_paused": lambda *a: False,
                        "pick_build": lambda source, cfg: "phoenix-2.0.7", "opened_meanwhile": lambda a: False, "discord_looked": lambda look, rc: checks.append((look, rc)),
                        "discord_age": lambda a, cfg: cinder.Aged("phoenix-2.0.7", (2, 0, 7), "stable", ours, {}, late, late, not ours),
                        "STATE_PATH": str(tmp_path / "launcher-state.json"), "ask_too_old": lambda a: asked.append(1) or False,
                        "look_for_discord": lambda a, cfg, up: "late", "check_update": lambda path, **k: checks.append((path, k)) or 0,
                        "single_instance": lambda path, timeout=900: contextlib.nullcontext()}.items():
        monkeypatch.setattr(cinder, name, value)
    monkeypatch.setattr(cinder, "with_progress", lambda title, text, fn, **k: said.append(text) or buttons.append(k["stock"]) or fn())
    monkeypatch.setattr(updater, "lock_held", lambda path: watcher)
    assert cinder.check_before_start(a) is False      # (and the start goes on, with the new one)
    assert said == ([cinder.LATE_TEXT] if looks else [])
    assert [b is None for b in buttons] == ([ours] if looks else [])       # (without an own app the button would only open the one that is too old)
    assert len(asked) == (looks and not ours)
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


# ---- an update that waits for Discord to close

DISCORD = "phoenix-2.0.7"


@pytest.fixture
def new(tmp_path, monkeypatch):
    """1.0.0 is installed, and 2.0.0 downloaded and agreed to. applier: what the copy that installs it does."""
    paths = updater.Paths(str(tmp_path / "Cinder"))
    for folder, version in ((paths.app, "1.0.0"), (os.path.join(paths.stage("2.0.0"), "app"), "2.0.0")):
        os.makedirs(folder)
        Path(folder, "version.txt").write_text(version)
        Path(folder, "Cinder.exe").write_text(version)
    n = SimpleNamespace(paths=paths, a=SimpleNamespace(source=str(tmp_path / "Discord"), out=paths.builds, was_open=False, discord_args=[]),
                        cfg={}, started=[], procs={}, dies=False, closing=False,
                        exe=os.path.join(paths.stage("2.0.0"), "app", "Cinder.exe"), app=os.path.join(paths.app, "Cinder.exe"))
    n.state = lambda: updater.load_state(paths)
    updater.write_json(paths.state, {"schema": 1, "state": "staged", "mode": "notify", "latest": "2.0.0", "wanted": True,
                                     "wanted_for": {"version": "2.0.0", "build": "2.0.0", "discord": "2.0.7"}})

    def start(exe, args=()):
        n.started.append((exe, list(args)))
        if not n.dies and exe == n.exe:
            cinder.update_state(lambda st: st.update(applier=5, applier_at=time.time()))
        return SimpleNamespace(pid=5, poll=lambda: 1 if n.dies else None)
    for name, value in {"CINDER_HOME": paths.home, "STATE_PATH": str(tmp_path / "launcher-state.json"), "load_config": lambda path=None: n.cfg,
                        "pick_build": lambda source, cfg: DISCORD, "updater_paths": lambda a, name: paths, "start_detached": start,
                        "shutting_down": lambda: n.closing, "WATCHER_SECS": 0.5, "with_progress": lambda title, text, fn, **k: fn()}.items():
        monkeypatch.setattr(cinder, name, value)
    monkeypatch.setattr(cinder.buildinfo, "FROZEN", True)
    stage = lambda *a, **k: {"version": "2.0.0", "build": "2.0.0", "payload": {"install.ps1": "the script"}}   # noqa: E731
    for name, value in {"staged_latest": stage, "_verified_stage": stage, "staged_supports": lambda *a: True, "process_paths": lambda: n.procs}.items():
        monkeypatch.setattr(updater, name, value)
    return n


def goes_in(n):
    return [args[:2] for exe, args in n.started if exe == n.exe] == [["--apply-update", "2.0.0"]]


def test_shut_down_with_discord_open_sign_in_click(new):
    """Nothing went in at the shutdown, and no watcher runs now: the click puts it in, and Discord opens after it."""
    new.closing = True
    assert cinder.update_round(new.a, {}, DISCORD) is None and not cinder.install_before_start(new.a, []) and not new.started
    new.closing, new.a.discord_args = False, ["discord://-/channels/1"]
    assert cinder.install_before_start(new.a, ["--", *new.a.discord_args])
    assert new.started == [(new.exe, ["--apply-update", "2.0.0", "--wait-pid", str(os.getpid()), "--restart", "--discord-build", "2.0.7"])]
    assert cinder.take_links() == [["discord://-/channels/1"]]        # (for the Discord that opens then)


@pytest.mark.parametrize("why", ["not agreed", "for another Discord", "held off", "3 tries", "updates are off", "paused", "the settings can't be read",
                                 "Discord is open",
                                 "Discord with Cinder is open", "a watcher runs", "another start is busy", "another install runs", "--gate-only"])
def test_what_does_not_go_in_before_a_start(new, monkeypatch, why):
    st = new.state()
    change = {"not agreed": {"wanted": False}, "for another Discord": {"wanted_for": {"version": "2.0.0", "build": "2.0.0", "discord": "2.0.6"}},
              "held off": {"retry_after": time.time() + 60, "retry_for": "2.0.0"}, "3 tries": {"attempts": {"version": "2.0.0", "count": 3}}}
    updater.write_json(new.paths.state, {**st, **change.get(why, {})})
    new.cfg = {"updates are off": {"updates": "off"}, "paused": {"paused": DISCORD}, "the settings can't be read": cinder.Unread()}.get(why, {})
    new.a.was_open = why == "Discord is open"
    if why == "Discord with Cinder is open":
        new.procs = {7: os.path.join(new.paths.builds, DISCORD, "Discord.exe")}
    lock = {"a watcher runs": "watch.lock", "another start is busy": "launcher.lock"}.get(why)
    held = cinder.single_instance(os.path.join(new.paths.home, lock), timeout=0) if lock else \
        updater.file_lock(new.paths.lock) if why == "another install runs" else contextlib.nullcontext()
    if not isinstance(new.cfg, cinder.Unread):
        new.cfg = {"updates": "notify", **new.cfg}
    with held:
        assert not cinder.install_before_start(new.a, ["--gate-only"] if why == "--gate-only" else [])
    assert not new.started


@pytest.mark.parametrize("cfg", [{}, {"updates": "auto"}])
def test_with_automatic_updates_nobody_is_asked(new, cfg):
    updater.write_json(new.paths.state, {**new.state(), "wanted": False, "wanted_for": None})
    new.cfg = cfg
    assert cinder.install_before_start(new.a, []) and goes_in(new)


@pytest.mark.parametrize("why", ["held off", "3 tries", "paused", "the settings can't be read", "the settings are damaged", "a mode nobody knows",
                                 "Discord is open", "Discord with Cinder is open"])
def test_what_an_automatic_update_waits_for_before_a_start(new, why):
    st = {**new.state(), "wanted": False, "wanted_for": None}
    st.update({"held off": {"retry_after": time.time() + 60, "retry_for": "2.0.0"}, "3 tries": {"attempts": {"version": "2.0.0", "count": 3}}}.get(why, {}))
    updater.write_json(new.paths.state, st)
    new.cfg = {"paused": {"paused": DISCORD}, "the settings can't be read": cinder.Unread(), "the settings are damaged": updater.Damaged(),
               "a mode nobody knows": {"updates": "automatic"}}.get(why, {})
    new.a.was_open = why == "Discord is open"
    if why == "Discord with Cinder is open":
        new.procs = {7: os.path.join(new.paths.builds, DISCORD, "Discord.exe")}
    assert not cinder.install_before_start(new.a, []) and not new.started


def test_settings_that_are_damaged_are_not_the_same_as_none(tmp_path):
    path = tmp_path / "launcher.json"
    assert cinder.load_config(str(path)) == {} and updater.mode_now(cinder.load_config(str(path)), "2.0.7") == "auto"
    for text in ("", '{"updates": "off"', "[]", "null", '"off"', "\0" * 40):
        path.write_text(text)
        cfg = cinder.load_config(str(path))
        assert cfg == {} and not isinstance(cfg, cinder.Unread) and updater.mode_now(cfg, "2.0.7") == "notify", text
    path.write_text('{"source": "x"}')
    assert updater.mode_now(cinder.load_config(str(path)), "2.0.7") == "auto"


def test_one_that_dies_at_once_lets_this_start_open_discord(new):
    new.dies = True
    assert not cinder.install_before_start(new.a, []) and goes_in(new)       # (and starts nothing else)
    st = new.state()
    assert st["attempts"]["count"] == 1 and st["retry_after"] > time.time() and "restart" not in st
    assert not cinder.install_before_start(new.a, []) and len(new.started) == 1


@pytest.mark.parametrize("why", ["Discord opens", "held off", "a watcher runs"])
def test_a_wish_whose_applier_was_killed_is_forgotten(new, why):
    """Else Discord would open by itself after a later install. A watcher that runs may still carry it out."""
    updater.write_json(new.paths.state, {**new.state(), "restart": True, "retry_after": time.time() + 60, "retry_for": "2.0.0"})
    new.a.was_open = why == "Discord opens"
    held = cinder.single_instance(os.path.join(new.paths.home, "watch.lock"), timeout=0) if why == "a watcher runs" else contextlib.nullcontext()
    with held:
        assert not cinder.install_before_start(new.a, []) and not new.started
    assert ("restart" in new.state()) == (why != "held off")


@pytest.mark.parametrize("after, secs, ok", [(0.3, 2, True), (None, 3, True), ("dies", 0.7, False)])
def test_a_start_goes_on_as_soon_as_the_applier_shows_that_it_runs(after, secs, ok):
    began = time.monotonic()
    age = lambda: time.monotonic() - began   # noqa: E731
    proc = SimpleNamespace(poll=lambda: 1 if after == "dies" and age() > 0.4 else None)
    assert updater.handed_off(proc, 3, lambda p: isinstance(after, float) and age() > after) == ok
    assert age() < secs + 0.8 and (after is not None or age() >= 2.9)


def test_never_a_loop(new):
    """Not even when nothing of the first try was written down in update.json."""
    before = Path(new.paths.state).read_text()
    assert cinder.install_before_start(new.a, [])
    Path(new.paths.state).write_text(before)
    assert not cinder.install_before_start(new.a, []) and len(new.started) == 1


def test_without_a_record_of_the_try_there_is_none(new, monkeypatch):
    monkeypatch.setattr(cinder, "save_state", lambda st, path=None: None)
    assert not cinder.install_before_start(new.a, []) and not new.started


def test_a_second_click_shows_the_window_and_starts_nothing(new, monkeypatch):
    shown = []
    monkeypatch.setattr(cinder, "show_window", lambda title, exe=None: shown.append((title, exe)))
    monkeypatch.setattr(cinder, "message_box", lambda *a, **k: pytest.fail("a message"))
    assert not cinder.installing_now(new.a)
    assert cinder.install_before_start(new.a, [])
    new.procs = {5: new.exe}
    assert cinder.installing_now(new.a)
    assert shown == [(cinder.UPDATE_TITLE, new.exe)] and len(new.started) == 1
    new.procs = {}                                   # (it has ended: the start it made opens Discord)
    assert not cinder.installing_now(new.a)


@pytest.mark.parametrize("secs, window", [(0, False), (0.5, True)])
def test_the_window_is_only_for_an_install_that_takes_a_while(monkeypatch, secs, window):
    said = []
    monkeypatch.setattr(cinder, "with_progress", lambda title, text, fn, **k: said.append(text) or fn())
    assert cinder.with_window(lambda: time.sleep(secs) or 7, "title", "text", 0.1) == 7
    assert said == (["text"] if window else [])


def test_an_install_ends_as_it_does_without_its_window(monkeypatch):
    def broken(*a, **k):
        raise RuntimeError("no window")

    def fails():
        time.sleep(0.3)
        raise KeyError("why")
    monkeypatch.setattr(cinder, "with_progress", broken)
    assert cinder.with_window(lambda: time.sleep(0.3) or 7, "title", "text", 0.05) == 7
    with pytest.raises(KeyError):
        cinder.with_window(fails, "title", "text", 0.05)


@pytest.mark.parametrize("rc", [0, 1])
@pytest.mark.parametrize("click", ["none", "early", "during", "with a link", "at the end", "Discord is open"])
def test_discord_closed_and_opened_again_at_once(new, monkeypatch, click, rc):
    """The watcher's install began when Discord closed. Who clicks meanwhile sees its window, and gets Discord with Cinder
    after it, also when it fails."""
    monkeypatch.setattr(cinder, "message_box", lambda *a, **k: pytest.fail("a message"))
    monkeypatch.setattr(cinder, "open_discord", lambda *a, **k: pytest.fail("Discord without Cinder"))
    monkeypatch.setattr(updater, "LAUNCHER_ENDS", 0.3)
    monkeypatch.setattr(updater, "wait_pid", lambda pid: click == "early" and clicks())
    shown, answers, windows = [], [], []
    monkeypatch.setattr(cinder, "show_window", lambda title, exe=None: shown.append(exe))
    monkeypatch.setattr(cinder, "with_progress", lambda title, text, fn, **k: windows.append(text) or fn())
    monkeypatch.setattr(cinder, "UPDATE_QUIET", 0)
    new.procs = {os.getpid(): new.exe}
    if click == "with a link":
        new.a.discord_args = ["discord://-/channels/1"]

    def clicks():
        answers.append(cinder.installing_now(new.a))

    def install(*a):
        if click not in ("none", "early", "at the end"):
            clicks()
        end = time.monotonic() + 5
        while click not in ("none", "at the end") and not windows and time.monotonic() < end:
            time.sleep(0.01)
        return rc, click == "Discord is open"

    def start(exe, args=()):
        new.started.append((exe, list(args)))
        if click == "at the end" and not args:
            clicks()
    monkeypatch.setattr(updater, "_apply", install)
    monkeypatch.setattr(cinder, "start_detached", start)
    a = SimpleNamespace(apply_update="2.0.0", wait_pid=1, restart=click == "at the end", discord_build="2.0.7", roll_back=False, if_missing=False)
    assert cinder.apply_update(a) == rc
    asked = click in ("early", "during", "with a link", "Discord is open")
    assert answers == ([] if click == "none" else [asked]) and shown == [new.exe] * asked        # (at the end: a normal start)
    assert windows == ([] if click == "none" else [cinder.UPDATE_TEXT]) or click == "at the end"
    opens = click not in ("none", "Discord is open")
    assert new.started == [(new.app, ["--watch"]), *([(new.app, [])] if opens else [])]
    assert cinder.take_links() == ([["discord://-/channels/1"]] if click == "with a link" else [])
    assert not {"applier", "update_wish"} & set(cinder.load_state())


@pytest.mark.parametrize("asked", [False, True])
def test_nobody_waits_for_an_install_that_hangs(new, monkeypatch, asked):
    """Discord opens without Cinder then, with its note, and not once more when the install ends after all. asked: somebody
    had asked it for Discord before."""
    note, stock = [], []
    monkeypatch.setattr(cinder, "message_box", lambda text, *a, **k: note.append(text))
    monkeypatch.setattr(cinder, "open_discord", lambda a, exe: stock.append(exe))
    monkeypatch.setattr(cinder, "show_window", lambda *a, **k: None)
    monkeypatch.setattr(cinder, "with_progress", lambda title, text, fn, **k: fn())
    monkeypatch.setattr(cinder.buildinfo, "pick_version", lambda source: DISCORD)
    monkeypatch.setattr(updater, "wait_pid", lambda pid: None)
    new.procs = {os.getpid(): new.exe}

    def install(*a):
        updater.write_json(new.paths.state, {**new.state(), "state": "applying"})
        assert not asked or cinder.installing_now(new.a) and not stock
        cinder.update_state(lambda st: st.__setitem__("applier_at", st["applier_at"] - cinder.HANG_SECS))
        assert cinder.installing_now(new.a) and len(stock) == len(note) == 1 and "without Cinder this time" in note[0]
        return 0, False
    monkeypatch.setattr(updater, "_apply", install)
    cinder.apply_update(SimpleNamespace(apply_update="2.0.0", wait_pid=1, restart=asked, discord_build="2.0.7", roll_back=False, if_missing=False))
    assert stock and new.started == [(new.app, ["--watch"])] and not {"applier", "applier_at", "update_wish"} & set(cinder.load_state())


@pytest.mark.parametrize("says", ["soon", "late", "never", "no install"])
def test_a_click_sees_a_window_while_the_install_is_still_starting(new, monkeypatch, says):
    """Right after Windows started, that copy can take ten seconds until it says that it can be asked."""
    windows, began = [], time.monotonic()
    monkeypatch.setattr(updater, "LAUNCHER_ENDS", 2)
    monkeypatch.setattr(cinder, "with_progress", lambda title, text, fn, **k: windows.append((title, text)) or fn())
    monkeypatch.setattr(cinder, "show_window", lambda *a, **k: None)
    after = {"soon": 0.2, "late": 1.3}.get(says, 99)

    def running():
        if time.monotonic() - began > after:
            cinder.update_state(lambda st: st.update(applier=5, applier_at=time.time()))
        return {} if says == "no install" else {5: new.exe}
    monkeypatch.setattr(updater, "process_paths", running)
    if says == "no install":     # (each normal start)
        monkeypatch.setattr(cinder, "with_window", lambda *a: pytest.fail("a thread for nothing"))
    assert cinder.update_opens(new.a, new.paths) == (new.exe if after < 99 else None)
    assert windows == ([(cinder.UPDATE_TITLE, cinder.UPDATE_TEXT)] if says in ("late", "never") else [])


@pytest.mark.parametrize("then", ["silent", "says it", "another start"])
def test_a_start_waits_in_vain_only_once(new, monkeypatch, then):
    """main() asks before and after the check for a new Discord. The second time is one look, which still sees an answer."""
    windows, naps, now = [], [], [1000.0]

    def sleep(secs):
        naps.append(secs)
        now[0] += secs
    monkeypatch.setattr(cinder, "time", SimpleNamespace(monotonic=lambda: now[0], time=time.time, sleep=sleep))
    monkeypatch.setattr(cinder, "with_window", lambda fn, *a: windows.append(1) or fn())
    new.procs = {5: new.exe}
    assert cinder.update_opens(new.a, new.paths) is None
    assert now[0] - 1000 == pytest.approx(updater.LAUNCHER_ENDS, abs=0.11) and windows == [1]
    naps.clear()
    if then == "says it":
        cinder.update_state(lambda st: st.update(applier=5, applier_at=time.time()))
    again = SimpleNamespace(discord_args=[]) if then == "another start" else new.a
    assert cinder.update_opens(again, new.paths) == (new.exe if then == "says it" else None)
    assert bool(naps) == (then == "another start")


@pytest.mark.parametrize("what", ["--stock", "--gate-only", "the state can't be saved", "not on the PC any more"])
def test_who_does_not_wait_for_an_install(new, monkeypatch, what):
    """Discord without Cinder opens as asked for; and a wish that can't be written down is none, so that start goes on."""
    monkeypatch.setattr(cinder, "show_window", lambda *a, **k: pytest.fail("a window"))
    new.procs = {5: new.exe} if what != "not on the PC any more" else {}
    cinder.update_state(lambda st: st.update(applier=5, applier_at=time.time()))
    new.a.stock, new.a.gate_only = what == "--stock", what == "--gate-only"
    if what == "the state can't be saved":
        monkeypatch.setattr(cinder, "save_state", lambda st, path=None: None)
    assert not cinder.installing_now(new.a) and "update_wish" not in cinder.load_state()


def test_a_wish_that_was_taken_at_once_is_one(new, monkeypatch):
    shown, save = [], cinder.save_state
    monkeypatch.setattr(cinder, "show_window", lambda *a, **k: shown.append(1))
    new.procs = {5: new.exe}
    cinder.update_state(lambda st: st.update(applier=5, applier_at=time.time()))
    monkeypatch.setattr(cinder, "save_state", lambda st, path=None: save({k: v for k, v in st.items() if k not in ("applier", "update_wish")}, path))
    assert cinder.installing_now(new.a) and shown


def test_the_watcher_ends_as_soon_as_the_install_runs(new, monkeypatch):
    monkeypatch.setattr(cinder, "ask_paused_update", lambda *a: pytest.fail("a question"))
    began = time.monotonic()
    assert cinder.update_round(new.a, {}, DISCORD) == "exit" and goes_in(new) and time.monotonic() - began < 5


@pytest.mark.parametrize("why", ["agreed", "held off", "Discord is open again"])
def test_a_click_right_after_closing_waits_for_the_watcher(new, monkeypatch, why):
    """The watcher looks every 5 seconds. A click before that gets the new Cinder too, and nobody else waits."""
    click, watcher, did, shown = 8, 77, [], []
    monkeypatch.setattr(cinder, "WATCHER_SECS", 6)
    monkeypatch.setattr(cinder, "show_window", lambda title, exe=None: shown.append(exe))
    new.procs = {click: new.app, watcher: new.app}
    if why == "held off":
        updater.write_json(new.paths.state, {**new.state(), "retry_after": time.time() + 60, "retry_for": "2.0.0"})
    new.a.was_open = why == "Discord is open again"
    ready = threading.Event()

    def watch():
        with cinder.single_instance(os.path.join(new.paths.home, "watch.lock"), timeout=0):
            did.append(cinder.closed_for_update(new.a, new.state()))   # (the click is a Cinder.exe like any other so far)
            ready.set()
            time.sleep(1.5)
            did.append(cinder.closed_for_update(new.a, new.state()))
            if did[-1]:
                did.append(cinder.update_round(new.a, {}, DISCORD))
                new.procs = {click: new.app, 5: new.exe}
    t = threading.Thread(target=watch, daemon=True)
    monkeypatch.setattr(cinder.os, "getpid", lambda: watcher if threading.current_thread() is t else click)
    t.start()
    assert ready.wait(5)
    began = time.monotonic()
    goes = cinder.install_before_start(new.a, [])
    took = time.monotonic() - began
    t.join(10)
    if why == "agreed":
        assert goes and did == [False, True, "exit"] and shown == [new.exe] and goes_in(new) and 1 < took < 6
    else:
        assert not goes and not new.started and not shown and took < 1
    assert "update_click" not in cinder.load_state()


def test_a_wish_from_an_install_that_was_killed_opens_nothing_later(new, monkeypatch):
    cinder.update_state(lambda st: st.update(update_wish=time.time() + 60, applier=7))     # (the clock was set back since)
    monkeypatch.setattr(updater, "_apply", lambda *a: (0, False))
    monkeypatch.setattr(updater, "wait_pid", lambda pid: None)
    monkeypatch.setattr(cinder, "with_progress", lambda *a, **k: pytest.fail("a window"))
    cinder.apply_update(SimpleNamespace(apply_update="2.0.0", wait_pid=1, restart=False, discord_build="2.0.7", roll_back=False, if_missing=False))
    assert new.started == [(new.app, ["--watch"])]


@pytest.mark.parametrize("rc", [0, 1])
def test_discord_opens_after_it_also_when_it_fails(new, monkeypatch, rc):
    monkeypatch.setattr(updater, "_apply", lambda *a: (rc, False))
    assert updater.apply_update(new.paths, "2.0.0", run=None, start=lambda *a: new.started.append(a), restart=True) == rc
    assert new.started == [(new.app, ["--watch"]), (new.app, [])]


@pytest.mark.parametrize("which, opens", [("Cinder", True), ("Discord", False)])
def test_a_program_in_the_way_leaves_no_wish_to_open_discord(new, which, opens):
    """Later it goes in when Discord is closed, and Discord must not open again then."""
    updater.write_json(new.paths.state, {**new.state(), "restart": True})
    procs = {7: new.app if which == "Cinder" else os.path.join(new.paths.builds, DISCORD, "Discord.exe")}
    rc = updater.apply_update(new.paths, "2.0.0", run=None, start=lambda *a: new.started.append(a), restart=True, procs=procs, discord_build="2.0.7")
    assert rc == 1 and "restart" not in new.state() and new.state()["state"] == "staged"
    assert new.started == [(new.app, ["--watch"]), *([(new.app, [])] if opens else [])]


def test_a_second_cinder_that_is_about_to_end_is_waited_for(new, monkeypatch):
    seen = []
    monkeypatch.setattr(updater, "busy", lambda paths, procs=None, ignore=(): seen.append(1) or ([new.app] if len(seen) < 3 else []))
    monkeypatch.setattr(updater, "record_saved", lambda paths, st: False)       # (this test ends right before the first change)
    assert updater._apply(new.paths, "2.0.0", None, None, "2.0.7") == (1, False) and len(seen) == 3


def test_the_watcher_notices_that_discord_closed(new, monkeypatch):
    monkeypatch.setattr(updater, "clean_stages", lambda paths: None)
    monkeypatch.setattr(updater, "clear_way_back", lambda paths: None)
    ours, naps = os.path.join(new.paths.builds, DISCORD, "Discord.exe"), []
    new.procs = {7: ours, os.getpid(): new.app}

    def nap(secs):
        naps.append(secs)
        assert len(naps) < 200
        if len(naps) == 3:
            del new.procs[7]
    monkeypatch.setattr(cinder.time, "sleep", nap)
    closes = lambda st: cinder.update_waits(new.a, st) and not updater.busy(new.paths, ignore={os.getpid()})   # noqa: E731
    assert cinder.idle(3600, closes=closes) == "closed" and len(naps) == 3
    updater.write_json(new.paths.state, {**new.state(), "wanted": False})
    assert closes(new.state())                           # (automatic: it goes in without a yes)
    new.cfg = {"updates": "notify"}
    assert not closes(new.state())


def test_a_closed_discord_gets_an_update_round_once_and_then_a_whole_one(pc, monkeypatch):
    wakes, given = ["closed", None], []

    def idle(seconds, step=5, closes=None):
        given.append(closes is not None)
        return wakes.pop(0)
    monkeypatch.setattr(cinder, "idle", idle)
    pc.discord = [True, False]
    assert cinder.watch(pc.a) == 0
    assert pc.did == ["lock", "round", "round", "round", "free"] and given == [True, False]


@pytest.mark.parametrize("waits, runs, least", [(True, True, 15), (False, True, 90), (False, False, 0)])
def test_how_long_a_start_stays_for_a_discord_without_cinder(monkeypatch, waits, runs, least):
    clock, back = [1000.0], []

    def wait(timeout):
        clock[0] += timeout
        if runs:
            raise cinder.subprocess.TimeoutExpired("Discord", timeout)
    for name, value in {"update_waits": lambda a, st=None: waits, "take_links_back": lambda a, cfg: back.append(1), "load_config": dict}.items():
        monkeypatch.setattr(cinder, name, value)
    monkeypatch.setattr(cinder.buildinfo, "FROZEN", True)
    monkeypatch.setattr(cinder.time, "monotonic", lambda: clock[0])
    cinder.after_stock(SimpleNamespace(stock_proc=SimpleNamespace(wait=wait)))
    assert back == [1] and least <= clock[0] - 1000 <= least + 3


def test_a_rolled_back_install_does_not_open_discord_later(cut, monkeypatch):
    monkeypatch.setattr(updater, "staged", lambda paths, version: True)
    updater.write_json(cut.state, {**updater.load_state(cut), "restart": True})
    st = updater.load_state(cut)
    updater.rolled_back(cut, st, "2.0.0", st["applying"])
    assert "restart" not in updater.load_state(cut)
