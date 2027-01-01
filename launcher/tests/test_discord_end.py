"""When a Discord that runs from Cinder's folders stops working: the date, what the page in Discord is told, and getting the new one.
The clock is a parameter, and Discord, its server, install.ps1 and every window are stand-ins, so this is fine on any PC."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import json
import os
import sys
import time
from pathlib import Path
from types import ModuleType, SimpleNamespace

import pytest

if sys.platform != "win32":     # cinder.py locks its state file with msvcrt: elsewhere the lock is always free (as in test_launcher.py)
    vars(sys.modules.setdefault("msvcrt", ModuleType("msvcrt"))).update(LK_NBLCK=2, LK_UNLCK=0, locking=lambda fd, mode, n: None)

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "launcher"), str(ROOT / "patcher")]
import cinder  # noqa: E402
import discord_end  # noqa: E402

DAY = 86400
MADE = 1797900000       # when the Discord in here was made (December 2026)
END = MADE + 14 * DAY
OLD, NEW, NEWER = "2.0.7", "2.0.9", "2.0.10"
REAL = b"discord-desktop-phoenix@2.0.20261217224052.109+gcab35521797979568489cab3552e72bd47927880ab928fda93347c2683f01797978028"
DEV = b"discord-desktop-phoenix@2.0.20261217224052.105+gc0d81041797554159490c0d81041bf775f11344619a0a49b349730ca8673"


def program(made=MADE):
    commit = b"cab3552e72bd47927880ab928fda93347c2683f0"
    return b"\0" * 5000 + b"discord-desktop-phoenix@2.0.1.109+gcab3552%d000%s%d\0" % (made + 1500, commit, made)


def discord(folder, version, data=b"MZ", marker=None):
    d = Path(folder, "phoenix-" + version)
    d.mkdir(parents=True, exist_ok=True)
    (d / "Discord.exe").write_bytes(data)
    if marker:
        Path(folder, ".cinder-phoenix").write_text(f"{version}\n{marker}\n")
    return d


@pytest.fixture
def pc(tmp_path, monkeypatch):
    """Discord's own app at OLD in tmp_path/Discord, Cinder in tmp_path/Cinder. server: what Discord's server offers (None: offline).
    supported: what install.ps1 may use. brings: whether its download works. looks: what it was asked."""
    p = SimpleNamespace(home=tmp_path / "Cinder", own=tmp_path / "Discord", server=(2, 0, 9), supported={OLD, NEW, NEWER}, brings=True, looks=[], windows=[],
                        answer=True, opened=[], runs={})
    p.home.mkdir()
    p.script = tmp_path / "install.ps1"
    p.script.write_text("#")
    p.config = p.home / "launcher.json"
    p.config.write_text(json.dumps({"check_update": str(p.script), "allowed": {OLD: "list"}}))
    p.stand_in = p.home / "phoenix"

    def install_ps1(path, look=None, **kw):     # (Do-CheckUpdate and Renew-Discord, as far as the launcher sees them)
        if callable(path) and not path():
            return None
        p.looks.append(look)
        new = ".".join(map(str, p.server))
        if new not in p.supported:
            return 0
        cfg = json.loads(p.config.read_text())
        cfg["own_app"] = True
        p.config.write_text(json.dumps(cfg))
        if not p.brings:
            return cinder.CHECK_FAILED
        discord(p.stand_in, new, program(p.made), "stable")
        cfg["allowed"][new] = "map"
        p.config.write_text(json.dumps(cfg))
        return 0

    def server(channel, arm):
        if p.server is None:
            raise OSError("offline")
        return p.server
    p.made = MADE + 9 * DAY
    for name, value in {"CINDER_HOME": str(p.home), "DEFAULT_OUT": str(p.home / "builds"), "CONFIG_PATH": str(p.config), "STATE_PATH": str(p.home / "launcher-state.json"),
                        "RECORD_PATH": str(p.home / "install.json"), "DISCORD_SOURCE": str(p.own), "discord_out": server, "run_check_update": install_ps1,
                        "signed_at": lambda exe, downloaded: MADE + 13 * 3600, "discord_procs": lambda a: p.runs,
                        "ask_window": lambda *a, **k: p.windows.append(a[1]) or p.answer, "stock_now": lambda src, a: p.opened.append(src) or True}.items():
        monkeypatch.setattr(cinder, name, value)
    discord(p.own, OLD, program())
    p.a = SimpleNamespace(source=str(p.own), source_given=False, out=str(p.home / "builds"), stock=False, gate_only=False)
    p.cfg = cinder.load_config
    p.state = lambda: cinder.load_state().get("newer_discord", {})
    monkeypatch.setattr(cinder.time, "time", lambda: p.now)
    p.now = MADE + DAY

    def round(at=None, asked=False):
        """One look of the watcher; at: seconds before (-) or after the end."""
        if at is not None:
            p.now = END + at
        cfg = cinder.load_config()
        cinder.follow_source(p.a, cfg)
        look = cinder.look_for_discord(p.a, cfg, 1000, asked)
        if look:
            cinder.get_new_discord(p.a, cfg, look)
        return look
    p.round = round
    return p


def running(pc, version):
    d = discord(pc.home / "builds", version, program(MADE if version == OLD else pc.made))
    pc.runs = {5: str(d / "Discord.exe")}


# ---- the date

def test_the_date_in_the_program(tmp_path):
    def of(data):
        (tmp_path / "Discord.exe").write_bytes(data)
        return discord_end.build_time(str(tmp_path / "Discord.exe"))
    assert of(b"x" * 99 + REAL + b"\0") == 1797978028                              # 22 December 2026, 22:20:28 UTC
    assert of(b"x" * 99 + DEV + b"\0") == 0                                        # (it isn't in there)
    assert of(program()) == MADE
    assert of(b"") == of(b"MZ" * 4000) == of(program(1)) == 0
    assert discord_end.build_time(str(tmp_path / "gone.exe")) == 0


def test_cached_start_defers_date_readers():
    # The test runner already imports these modules. Check the launcher source
    # instead of relying on the contents of sys.modules at this point.
    import ast

    for module in (cinder, discord_end):
        filename = module.__file__
        assert filename
        tree = ast.parse(Path(filename).read_text(encoding="utf-8"))
        imports = {alias.name for node in tree.body if isinstance(node, ast.Import) for alias in node.names}
        imports.update(node.module for node in tree.body if isinstance(node, ast.ImportFrom) and node.module is not None)
        assert not {"calendar", "mmap"} & imports


def test_windows_and_linux_read_the_same_date():
    import linux_discord
    assert (discord_end.RELEASE.pattern, discord_end.DEV.pattern) == (linux_discord.RELEASE.pattern, linux_discord.DEV.pattern)


def test_the_day_is_written_as_the_user_has_it():
    day, at = discord_end.words(END)
    assert str(time.localtime(END).tm_mday) in day and str(time.localtime(END).tm_min) in at


def test_a_discord_without_a_date_goes_by_its_signature(pc):
    (pc.own / "phoenix-2.0.7" / "Discord.exe").write_bytes(b"MZ")
    aged = cinder.discord_age(pc.a, pc.cfg(), END, read=True)
    assert aged.end == MADE + 13 * 3600 + 13 * DAY and aged.late        # (a day earlier, as it was signed later than it was made)


def test_a_start_reads_the_program_only_when_the_end_may_be_here(pc, monkeypatch):
    read = []
    monkeypatch.setattr(discord_end, "build_time", lambda exe: read.append(exe) or MADE)
    assert not cinder.discord_age(pc.a, pc.cfg(), END - 3 * DAY).late and not read
    aged = cinder.discord_age(pc.a, pc.cfg(), END - 3600)
    assert aged.end == END and aged.old and not aged.late and len(read) == 1


# ---- getting the new one

def test_nothing_is_downloaded_while_there_is_time(pc):
    assert pc.round(-6 * DAY) is None and pc.state()["new"] == NEW and not pc.looks


def test_from_five_days_before_the_new_one_comes_in_the_background(pc):
    assert pc.round(-5 * DAY + 60) == "quiet"
    assert cinder.pick_build(pc.a.source, pc.cfg()) == "phoenix-" + NEW and pc.a.source == str(pc.stand_in)
    assert (pc.stand_in / ".cinder-renewed").is_file() and "source" not in pc.cfg()
    assert sorted(os.listdir(pc.own)) == ["phoenix-2.0.7"]              # Discord's own folder is as it was
    assert cinder.source_of(pc.cfg()) == str(pc.stand_in)               # the next start too
    assert pc.round(-4 * DAY) is None                                   # that one has time


def test_asked_for_it_comes_at_once(pc):
    assert pc.round(-10 * DAY, asked=True) == "now" and pc.a.source == str(pc.stand_in)


def test_updates_off_change_nothing(pc):
    pc.config.write_text(json.dumps({**pc.cfg(), "updates": "off"}))
    assert pc.round(-DAY) == "quiet" and pc.a.source == str(pc.stand_in) and pc.cfg()["updates"] == "off"


def test_a_failed_download_is_tried_again_hours_later(pc):
    pc.brings = False                                                   # (a full disk, a line that breaks, a stopped download)
    waits = []
    for _ in range(4):
        assert pc.round() == "quiet" if waits else pc.round(-4 * DAY) == "quiet"
        waits.append(pc.state()["next"] - pc.now)
        assert pc.a.source == str(pc.own) and cinder.no_newer(pc.state()) == "failed" and pc.round() is None
        pc.now = pc.state()["next"] + 1
    assert waits == [6 * 3600, 6 * 3600, DAY, DAY]
    pc.brings = True
    assert pc.round() == "quiet" and pc.a.source == str(pc.stand_in)


def test_a_power_cut_after_the_download(pc):
    """The files are there, and the launcher didn't get to note it: Discord's own app is used until the next look."""
    discord(pc.stand_in, NEW, program(pc.made), "stable")
    pc.config.write_text(json.dumps({**pc.cfg(), "own_app": True}))
    assert cinder.source_of(pc.cfg()) == str(pc.own)
    assert pc.round(-4 * DAY) == "quiet" and pc.a.source == str(pc.stand_in)


def test_a_power_cut_in_the_middle_of_the_download(pc):
    pc.stand_in.mkdir()
    (pc.stand_in / ".cinder-phoenix").write_text(f"{NEW}\nstable\n")
    discord(pc.stand_in, NEW + ".partial")
    pc.config.write_text(json.dumps({**pc.cfg(), "own_app": True}))
    cinder.mark_renewed(pc.cfg())
    assert not (pc.stand_in / ".cinder-renewed").exists() and cinder.source_of(pc.cfg()) == str(pc.own)


def test_offline(pc):
    pc.server = None
    assert pc.round(-DAY) is None and cinder.no_newer(pc.state()) == "offline"
    assert 0 < pc.state()["next"] - pc.now <= cinder.LIST_RETRY and not pc.looks


@pytest.mark.parametrize("server, why", [((2, 0, 7), "none"), ((2, 0, 11), "unsupported")])
def test_no_new_one_for_cinder_is_no_loop(pc, server, why):
    pc.server = server
    for hour in range(48):
        pc.round(hour * 3660 + 1)
    assert cinder.no_newer(pc.state()) == why and pc.a.source == str(pc.own)
    assert len(pc.looks) == (48 if why == "unsupported" else 0) and not pc.stand_in.exists()     # (a look: nothing is downloaded)


def test_a_clock_that_is_a_year_ahead(pc):
    """The new one is too old by that clock as well: it is not downloaded again and again."""
    assert pc.round(365 * DAY) == "late" and pc.a.source == str(pc.stand_in)
    for hour in range(1, 30):
        pc.round(365 * DAY + hour * 3600 + 60 * hour)
    assert pc.looks == ["late"]


@pytest.fixture
def click(pc, monkeypatch):
    """A click on Discord's icon: "stock" when it opened Discord without Cinder, else the version that opens with Cinder."""
    for name, value in {"with_progress": lambda title, text, fn, **k: fn(), "opened_meanwhile": lambda a: False}.items():
        monkeypatch.setattr(cinder, name, value)
    monkeypatch.setattr(cinder.updater, "lock_held", lambda path: False)

    def click():
        a = SimpleNamespace(**{**vars(pc.a), "build_only": False, "force": False})
        a.source = cinder.source_of(pc.cfg())
        return "stock" if cinder.check_before_start(a) else str(cinder.pick_build(a.source, pc.cfg())).removeprefix("phoenix-")
    return click


def test_a_clock_that_is_a_month_ahead(pc, click):
    """The new version has ended by that clock too. It comes once, and Discord opens with every click."""
    pc.now = MADE + 9 * DAY + 30 * DAY
    assert click() == "stock" and pc.looks == ["late"]
    for hour in range(1, 72):
        pc.now += 3600 + 60
        assert click() == "stock"
        pc.round()
    assert pc.looks == ["late"] and len(pc.windows) == 1
    pc.now = MADE + 12 * DAY                                            # set right
    assert click() == NEW


def test_a_clock_that_is_a_month_behind(pc, click):
    """Discord works by that clock, so nothing is said or downloaded; once it is right, everything goes as usual."""
    pc.now = MADE + 13 * DAY - 30 * DAY
    for _ in range(72):
        pc.now += 3600
        assert click() == OLD and pc.round() is None
    pc.now = MADE + 13 * DAY
    assert not pc.looks and not pc.windows and pc.round() == "quiet" and click() == NEW


def test_three_weeks_without_discord_then_offline_then_online(pc, click):
    pc.now, pc.server, pc.made = MADE + 30 * DAY, None, MADE + 28 * DAY
    assert click() == "stock" and "couldn't get the new one" in pc.windows[0] and not pc.looks
    pc.now += 30
    assert click() == "stock" and len(pc.windows) == 1                  # still offline: not asked again
    pc.now, pc.server = pc.now + 30, (2, 0, 9)
    assert click() == NEW and pc.looks == ["late"] and len(pc.windows) == 1


def test_a_clock_that_was_behind(pc):
    """Times from the future don't count."""
    pc.round(-DAY)
    pc.now -= 400 * DAY
    cinder.look_for_discord(pc.a, pc.cfg(), 1000)
    assert pc.state()["next"] - pc.now <= cinder.DISCORD_EVERY


def test_the_next_one_replaces_the_stand_in(pc):
    pc.round(-DAY)
    pc.server = (2, 0, 10)
    pc.now = pc.made + 13 * DAY
    assert pc.round() == "quiet" and cinder.pick_build(pc.a.source, pc.cfg()) == "phoenix-" + NEWER


# ---- Discord's own app

def test_discords_own_app_is_used_again_once_it_is_as_new(pc):
    pc.round(-DAY)
    discord(pc.own, NEW, program(pc.made))
    assert cinder.source_of(pc.cfg()) == str(pc.own)
    pc.round()
    assert pc.a.source == str(pc.own)


def test_but_not_one_that_cinder_does_not_support(pc):
    pc.round(-DAY)
    discord(pc.own, NEWER)
    assert cinder.source_of(pc.cfg()) == str(pc.stand_in)
    pc.config.write_text(json.dumps({**pc.cfg(), "paused": NEW}))       # the stand-in was called bad
    assert cinder.source_of(pc.cfg()) == str(pc.own)


def test_without_cinder_it_is_discords_own_app_that_opens(pc):
    pc.round(-DAY)
    src = os.path.join(pc.a.source, "phoenix-" + NEW)
    assert cinder.stock_folder(pc.a, src) == str(pc.own / "phoenix-2.0.7") and cinder.stock_roots(pc.a) == [str(pc.stand_in), str(pc.own)]
    assert cinder.is_stock(pc.a, str(pc.own / "phoenix-2.0.7" / "Discord.exe"))


def test_a_discord_that_cinder_downloaded_stays_what_it_is(pc):
    discord(pc.stand_in, OLD, program(), "pinned")
    pc.config.write_text(json.dumps({**pc.cfg(), "source": str(pc.stand_in)}))
    pc.a.source = str(pc.stand_in)
    cinder.mark_renewed(pc.cfg())
    aged = cinder.discord_age(pc.a, pc.cfg(), END - DAY, read=True)
    assert not (pc.stand_in / ".cinder-renewed").exists() and aged.ours and not aged.mine and aged.old
    assert cinder.stock_folder(pc.a, str(pc.stand_in / "phoenix-2.0.7")) == str(pc.stand_in / "phoenix-2.0.7")


# ---- a start after the end

def test_after_the_end_discords_own_app_is_offered_once(pc):
    pc.supported = {OLD}
    pc.round(3600)
    assert cinder.ask_too_old(pc.a, pc.now) and pc.opened == [str(pc.own / "phoenix-2.0.7")] and len(pc.windows) == 1
    assert "doesn't support the new one yet" in pc.windows[0] and "date and time" not in pc.windows[0]
    assert "discord.com/app" in pc.windows[0]
    pc.now += 60
    assert cinder.without_cinder(pc.a) and len(pc.windows) == 1         # the next start: no question
    pc.now += 2 * 3600
    assert not cinder.without_cinder(pc.a)                              # time for another look, which finds it
    pc.supported.add(NEW)
    assert pc.round() == "late" and pc.a.source == str(pc.stand_in) and not cinder.ask_too_old(pc.a, pc.now)


def test_after_a_no_it_is_asked_once_a_day(pc):
    pc.answer, pc.supported = False, {OLD}
    pc.round(3600)
    assert not cinder.ask_too_old(pc.a, pc.now) and not cinder.ask_too_old(pc.a, pc.now + 3600) and len(pc.windows) == 1
    assert not cinder.ask_too_old(pc.a, pc.now + DAY + 1) and len(pc.windows) == 2 and not pc.opened


def test_a_wrong_clock_is_named(pc):
    pc.server = (2, 0, 7)
    pc.round(200 * DAY)
    cinder.ask_too_old(pc.a, pc.now)
    assert "check the date and time" in pc.windows[0]


# ---- what the page in Discord is told

def told(pc):
    f = pc.home / discord_end.FILE
    return json.loads(f.read_text()) if f.exists() else {}


def test_only_a_failed_attempt_is_shown_as_failed(pc):
    running(pc, OLD)

    def why():
        status = cinder.tell_end(pc.a, pc.cfg(), lambda n: "")
        assert status is not None
        return status["why"]

    assert pc.round(-6 * DAY) is None and not pc.looks
    assert why() == ""
    pc.brings = False
    assert pc.round(-4 * DAY) == "quiet"
    assert why() == "failed"
    pc.server = None
    pc.round(-3 * DAY)
    assert why() == "offline"
    pc.server, pc.brings = (2, 0, 9), True
    assert pc.round(-2 * DAY) == "quiet"
    running(pc, NEW)
    assert why() == ""   # before the first check on the new version


@pytest.mark.parametrize("rc", [None, 1, cinder.CHECK_STOPPED])
def test_no_download_failure_for_a_skipped_or_unanswered_check(pc, monkeypatch, rc):
    running(pc, OLD)
    monkeypatch.setattr(cinder, "run_check_update", lambda *args, **kw: rc)
    assert pc.round(-4 * DAY) == "quiet"
    assert pc.state()["new"] == NEW
    status = cinder.tell_end(pc.a, pc.cfg(), lambda n: "")
    assert status is not None
    assert status["why"] == ""


def test_a_different_offer_has_no_failure_yet(pc):
    running(pc, OLD)
    pc.brings = False
    assert pc.round(-9 * DAY, asked=True) == "now"
    assert cinder.no_newer(pc.state()) == "failed"
    pc.server = (2, 0, 10)
    assert pc.round(-7 * DAY) is None
    assert pc.state()["new"] == NEWER and cinder.no_newer(pc.state()) == ""


def test_what_the_page_is_told(pc):
    running(pc, OLD)
    can = {"phoenix-" + NEW: "getting"}
    pc.server = (2, 0, 7)
    pc.round(-3 * DAY)
    cinder.tell_end(pc.a, pc.cfg(), can.get)
    day, at = discord_end.words(END)
    assert told(pc) == {"version": OLD, "end": END, "day": day, "time": at, "ready": "", "getting": False, "why": "none", "go": 0, "tried": 0}
    pc.server, pc.now = (2, 0, 9), pc.now + DAY
    pc.round()
    cinder.tell_end(pc.a, pc.cfg(), can.get)
    assert (told(pc)["getting"], told(pc)["ready"], told(pc)["why"]) == (True, "", "")
    can["phoenix-" + NEW] = "ready"
    cinder.tell_end(pc.a, pc.cfg(), can.get)
    assert (told(pc)["getting"], told(pc)["ready"], told(pc)["version"]) == (False, NEW, OLD)
    can["phoenix-" + NEW] = ""
    cinder.tell_end(pc.a, pc.cfg(), can.get)
    assert (told(pc)["getting"], told(pc)["ready"], told(pc)["why"]) == (False, "", "unsupported")


def test_nothing_is_told_without_a_date_or_a_discord(pc, monkeypatch):
    assert cinder.tell_end(pc.a, pc.cfg(), lambda n: "ready") is None and told(pc) == {}
    running(pc, OLD)
    Path(pc.runs[5]).write_bytes(b"MZ")
    assert cinder.tell_end(pc.a, pc.cfg(), lambda n: "ready") is None and told(pc) == {}


def test_the_program_is_read_once(pc, monkeypatch):
    running(pc, OLD)
    read, real = [], discord_end.build_time
    monkeypatch.setattr(discord_end, "build_time", lambda exe: read.append(exe) or real(exe))
    pc.config.write_text(json.dumps({**pc.cfg(), "allowed": {}}))
    cinder.update_state(lambda st: st.update(newer_discord={"have": "phoenix-" + OLD, "next": int(pc.now) + 5 * 3600}))      # (no look is due)
    for watcher in range(2):
        for _ in range(5):
            pc.now += 120
            assert cinder.look_for_discord(pc.a, pc.cfg(), 10) is None
            assert (cinder.tell_end(pc.a, pc.cfg(), lambda n: "") or {})["end"] == END
        monkeypatch.setattr(cinder, "made_of", {})                      # (another watcher, or a start)
    assert len(read) == 1 and cinder.load_state()["discord_made"] == {"phoenix-" + OLD: MADE}


def test_a_program_without_a_date_is_read_once_too(pc, monkeypatch):
    (pc.own / "phoenix-2.0.7" / "Discord.exe").write_bytes(b"MZ")
    read = []
    monkeypatch.setattr(discord_end, "build_time", lambda exe: read.append(exe) or 0)
    for _ in range(5):
        cinder.look_for_discord(pc.a, pc.cfg(), 10)
    assert len(read) == 1


def test_a_paused_discord_is_left_alone(pc):
    pc.config.write_text(json.dumps({**pc.cfg(), "paused": OLD}))
    assert pc.round(-DAY) is None and pc.round(DAY, asked=True) is None and not pc.looks and pc.cfg()["paused"] == OLD


def test_restart_opens_the_new_one_when_discord_has_closed(pc, monkeypatch):
    running(pc, OLD)
    pc.round(-DAY)
    started, slept = [], []
    clock = [0.0]

    def sleep(s):
        slept.append(told(pc)["go"])
        clock[0] += s
        if len(slept) == 3 and closes:
            pc.runs = {}
    monkeypatch.setattr(cinder, "start_detached", lambda exe, args=(): started.append(exe))
    monkeypatch.setattr(cinder.time, "sleep", sleep)
    monkeypatch.setattr(cinder.time, "monotonic", lambda: clock[0])
    closes = False
    assert not cinder.restart_discord(pc.a, pc.cfg(), lambda n: "getting") and not slept and not started     # it isn't ready
    assert not cinder.restart_discord(pc.a, pc.cfg(), lambda n: "ready") and not started                     # it stays open
    assert told(pc)["go"] == 0 and clock[0] == cinder.RESTART_SECS
    slept.clear()
    closes = True
    assert cinder.restart_discord(pc.a, pc.cfg(), lambda n: "ready") and len(started) == 1 and slept == [pc.now] * 3


def test_a_click_counts_once(pc):
    f = pc.home / discord_end.REQUEST
    assert discord_end.asked(str(pc.home)) is None and not discord_end.waits(str(pc.home))
    for text, action in (('{"action": "get"}', "get"), ('{"action": "restart"}', "restart"), ('{"action": "other"}', None), ("[]", None), ("{", None)):
        f.write_text(text)
        assert discord_end.waits(str(pc.home)) and discord_end.asked(str(pc.home)) == action and not f.exists()
