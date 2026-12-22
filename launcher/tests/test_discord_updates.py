"""Discord's own updates in place: the lock with real processes on a made-up installer.db, the policy, and
the watcher's rounds in the made-up world of test_inplace_mode.py. No Discord, no network."""
import os
import shutil
import sqlite3
import subprocess
import sys
import time

import pytest

import real_home  # noqa: F401  (before cinder)
from test_inplace_mode import BUILD, World, exe_of
import cinder
import discord_updates as du
import inplace_mode as im
import test_inplace as T
import updater

DAY, NOW, NEW = du.DAY, 1_800_000_000, "2.0.102000"
HERE = "2.0.101989"

# As Discord's updater opens its database, by the text in its program: exclusive mode, exclusive transaction
UPDATER = """
import sqlite3, sys
c = sqlite3.connect(sys.argv[1], timeout=0.3, isolation_level=None)
try:
    c.execute("PRAGMA locking_mode = EXCLUSIVE"); c.execute("BEGIN EXCLUSIVE TRANSACTION"); c.execute("COMMIT"); print("works")
except sqlite3.OperationalError as e: print("waits")
"""
HOLDER = """
import sys, time
sys.path[:0] = sys.argv[2:]
import discord_updates
h = discord_updates.Hold(sys.argv[1]); print(h.take(), flush=True); time.sleep(60)
"""


@pytest.fixture
def w(tmp_path, monkeypatch):
    return World(tmp_path, monkeypatch)


def updater_says(w):
    return subprocess.run([sys.executable, "-c", UPDATER, os.path.join(w.source, "installer.db")], capture_output=True, text=True).stdout.strip()


@pytest.mark.parametrize("journal", ["DELETE", "WAL"])
def test_discords_updater_waits_while_everybody_can_read(w, journal):
    db = os.path.join(w.source, "installer.db")
    c = sqlite3.connect(db)
    c.execute(f"PRAGMA journal_mode={journal}")
    c.close()
    before, h = T.read(db), du.Hold(w.source)
    assert updater_says(w) == "works"
    assert h.take() and h.take() and h.held
    assert updater_says(w) == "waits"
    assert set(im.stock_hashes(w.source, "stable", HERE)) >= set(T.STOCK)       # Cinder's own reads, and Discord's
    h.release()
    assert not h.held and updater_says(w) == "works" and T.read(db) == before


def test_the_lock_is_gone_with_the_watcher(w):
    """However it ends: nobody stays on an old Discord because of a Cinder that isn't there any more."""
    p = subprocess.Popen([sys.executable, "-c", HOLDER, w.source, os.path.dirname(du.__file__), os.path.dirname(sys.modules["buildinfo"].__file__)],
                         stdout=subprocess.PIPE, text=True)
    try:
        assert p.stdout.readline().strip() == "True" and updater_says(w) == "waits"
    finally:
        p.kill()
        p.wait(20)
    assert updater_says(w) == "works"


def test_the_lock_when_the_updater_is_at_work_or_has_no_records(w):
    db = os.path.join(w.source, "installer.db")
    c = sqlite3.connect(db, isolation_level=None)
    c.execute("BEGIN EXCLUSIVE")
    h = du.Hold(w.source)
    assert not h.take() and not h.held
    c.execute("ROLLBACK")
    c.close()
    assert h.take()
    h.release()
    os.remove(db)
    assert not h.take() and not os.path.exists(db)      # never made by Cinder
    T.write(db, b"not a database" * 100)
    assert not h.take()


def test_a_reinstalled_discord_gets_a_new_lock(w):
    h, db = du.Hold(w.source), os.path.join(w.source, "installer.db")
    assert h.take()
    h.release()
    shutil.copyfile(db, db + ".new")
    assert h.take()
    was = h.file
    h._id = lambda: (0, 0)      # another file under the name
    assert h.take() and h.file == (0, 0) != was


# --- the policy

ASKING = {"checked": NOW, "build": NEW, "supported": False}


@pytest.mark.parametrize("st, hold, ask", [
    ({}, False, None),                                                          # the feed never answered yet
    ({"checked": NOW, "build": HERE}, True, None),                              # nothing new: the next one is found here first
    ({"checked": NOW - 3 * DAY, "build": HERE}, True, None),
    ({"checked": NOW - 3 * DAY - 1, "build": HERE}, False, None),               # no feed for days
    ({"checked": NOW + 60, "build": HERE}, False, None),                        # the clock was set back
    ({**ASKING, "supported": True}, False, None),
    ({**ASKING, "supported": True, "choice": "skip", "at": NOW}, False, None),  # supported by now: a skip is over
    (ASKING, True, "ask"),
    ({**ASKING, "asked": NOW - 60, "shown": NOW - 60}, True, None),
    ({**ASKING, "asked": NOW - 2 * DAY, "shown": NOW - DAY}, True, "ask"),       # closed without an answer: again a day later
    ({**ASKING, "asked": NOW - 3 * DAY, "shown": NOW - DAY}, False, "say"),      # no answer is not a skip
    ({**ASKING, "choice": "now", "at": NOW - 90 * DAY}, False, None),
    ({**ASKING, "choice": "uninstall", "at": NOW}, False, None),
    ({**ASKING, "choice": "skip", "at": NOW - 14 * DAY + 1, "asked": NOW - 14 * DAY, "shown": NOW - 14 * DAY}, True, None),
    ({**ASKING, "choice": "skip", "at": NOW - 14 * DAY, "asked": NOW - 14 * DAY, "shown": NOW - 14 * DAY}, True, "ask"),
    ({**ASKING, "choice": "skip", "at": NOW + 5}, True, "ask"),                  # a time that can't be
    ({**ASKING, "choice": "skip", "at": "yesterday"}, True, "ask"),
    ({**ASKING, "build": "nonsense"}, True, None),
    ({**ASKING, "build": 5}, True, None),
])
def test_when_discords_updater_has_to_wait(st, hold, ask):
    assert du.decide(st, HERE, NOW)[:2] == (hold, ask)


def test_a_skip_is_never_for_ever():
    """Every day for a year, with nobody ever answering again."""
    st, t, free = du.chosen({**ASKING}, NEW, "skip", NOW), NOW, None
    for day in range(1, 366):
        t = NOW + day * DAY
        st = du.found(st, NEW, False, t)
        hold, ask, _ = du.decide(st, HERE, t)
        if not hold:
            free = day
            break
        if ask:
            st = du.asked(st, t)
    assert free == 17          # 14 days skipped, then 3 without an answer


def test_a_newer_build_is_a_new_question():
    st = du.chosen(du.asked(ASKING, NOW), NEW, "skip", NOW)
    st = du.found(st, "2.0.102001", False, NOW + 60)
    assert "choice" not in st and du.decide(st, HERE, NOW + 60)[:2] == (True, "ask")
    assert du.chosen(st, NEW, "now", NOW + 90) == st                            # the old window, answered late
    assert du.chosen(st, "2.0.102001", "format c:", NOW) == st


def test_what_people_are_told():
    assert du.status({"checked": NOW, "build": HERE}, HERE, NOW) is None
    skipped = du.status(du.chosen(ASKING, NEW, "skip", NOW), HERE, NOW + DAY)
    assert NEW in skipped and "skipped on 2027-" in skipped and "asked again on 2027-" in skipped
    assert "doesn't support it yet" in du.status(ASKING, HERE, NOW)
    assert "installs it by itself" in du.status({**ASKING, "supported": True}, HERE, NOW)


# --- the watcher

class Rounds:
    """The watcher's DiscordUpdates with a feed and a clock of its own."""

    def __init__(self, w):
        self.w, self.t, self.feed, self.asked = w, int(time.time()), HERE, []       # (an answer gets the real time)
        self.u = cinder.DiscordUpdates()
        self.a = cinder.parse_args(["--watch", "--source", w.source, "--out", w.out, "--runtime", w.runtime])
        w.mp.setattr(du, "newest", self.newest)
        w.mp.setattr(cinder, "start_detached", lambda exe, args=(): self.asked.append(list(args)[-2:]))
        self.maps, self.looks = set(), 0
        real = im.Build.signed_map

        def signed_map(b, **kw):
            if b.number == HERE:
                return real(b, **kw)
            self.looks += 1
            return ({"files": {}}, "a map") if b.number in self.maps else (None, None)
        w.mp.setattr(im.Build, "signed_map", signed_map)

    def newest(self, channel, *a):
        if self.feed is None:
            raise OSError("no network")
        return self.feed

    def go(self, seconds=900):
        self.t += seconds
        self.u.round(self.a, cinder.load_config(), now=self.t)
        return updater_says(self.w)


@pytest.fixture
def r(w):
    r = Rounds(w)
    yield r
    r.u.end()


def test_a_supported_update_goes_on_by_itself(r):
    assert r.go() == "waits" and r.asked == []
    r.feed, r.maps = NEW, {NEW}
    assert r.go() == "works" and r.asked == []
    # installed: from now on the next one waits again
    new = os.path.join(r.w.source, "phoenix-" + NEW)
    shutil.copytree(r.w.src, new)
    T.write(os.path.join(r.w.source, "install-state", "phoenix.toml"), f'next = "{NEW}"\n'.encode())
    assert r.go() == "waits"


def test_an_unsupported_update_waits_and_is_asked_about(r):
    r.go()
    r.feed = NEW
    assert r.go() == "waits" and r.asked == [["--ask-discord-update", NEW]]
    assert r.go() == "waits" and len(r.asked) == 1
    assert cinder.choose_discord_update(NEW, "skip")
    assert r.go() == "waits"
    r.maps = {NEW}                              # Cinder supports it now
    assert r.go(3600) == "works" and len(r.asked) == 1


def test_no_answer_lets_go_and_says_so_once(r, monkeypatch):
    said = []
    monkeypatch.setattr(cinder, "say", said.append)
    r.feed = NEW
    days = []
    for _ in range(5):
        days.append(r.go(DAY - 900 if days else 900))
        r.go(900)
    assert days == ["waits", "waits", "waits", "works", "works"] and len(r.asked) == 3
    assert len(said) == 1 and NEW in said[0]


def test_update_now(r):
    r.feed = NEW
    r.go()
    assert not cinder.choose_discord_update("2.0.1", "now")
    assert r.go() == "waits"
    assert cinder.main(["--discord-update", "now"]) == 0        # Cinder's Updater page, later
    assert r.go(5) == "works"


def test_a_new_watcher_holds_before_it_asks_the_network(r):
    """At sign-in Discord looks for updates at once, and a slow feed must not give it the time."""
    r.go()
    r.u.end()                                   # signed out; the state stays
    r.u, during, real = cinder.DiscordUpdates(), [], r.newest
    r.w.mp.setattr(du, "newest", lambda *a: during.append(updater_says(r.w)) or real(*a))
    r.go(DAY)
    assert during == ["waits"]


def test_the_map_server_is_asked_once_an_hour(r):
    r.feed = NEW
    for _ in range(8):
        r.go(900)
    assert r.looks == 2


def test_no_feed_for_days_lets_go(r):
    assert r.go() == "waits"
    r.feed = None
    assert r.go(3 * DAY - 900) == "waits"
    assert r.go(1800) == "works"
    r.feed = HERE
    assert r.go() == "waits"


@pytest.mark.parametrize("program", [r"C:\Users\x\Downloads\DiscordSetup.exe", r"C:\Users\x\Downloads\DiscordSetup (1).exe", "Update.exe",
                                     "updater_bootstrap.exe"])
def test_discords_own_setup_goes_first(r, program):
    """Reinstalling, repairing and removing Discord needs the same lock."""
    path = program if ":" in program else os.path.join(r.w.source, program)
    assert r.go() == "waits"
    changed = cinder.discord_changed(r.a)
    r.w.procs = {9: path}
    assert changed() and r.go(5) == "works"
    r.w.procs = {9: r"C:\Program Files\Other\Update.exe"}
    assert r.go(5) == "waits"


def test_no_discord_no_lock(r):
    assert r.go() == "waits"
    os.rename(r.w.src, r.w.src + "-gone")
    r.go(5)
    assert not r.u.hold.held


def test_in_place_off_lets_go(r):
    assert r.go() == "waits"
    r.w.config()
    assert r.go() == "works" and r.u.hold is None


def test_the_answer_in_the_window(w, monkeypatch):
    cinder.update_state(lambda st: st.__setitem__("discord_update", dict(ASKING)))
    for picked, want in ((None, None), ("skip", "skip"), ("now", "now")):
        monkeypatch.setattr(cinder, "three_choices", lambda build, p=picked: p)
        assert cinder.main(["--ask-discord-update", NEW]) == 0
        assert cinder.load_state()["discord_update"].get("choice") == want


def test_update_and_uninstall(w, monkeypatch):
    script = w.path("install.ps1")
    T.write(script, b"")
    w.config(in_place=True, check_update=script)
    w.run()
    a, began = cinder.parse_args(["--watch", "--source", w.source, "--out", w.out, "--runtime", w.runtime]), []
    monkeypatch.setattr(cinder, "start_detached", lambda exe, args=(): began.append([exe, *args]))
    cinder.update_state(lambda st: st.__setitem__("discord_update", {**ASKING, "choice": "uninstall", "at": NOW}))
    w.procs = {1: exe_of(w)}
    assert not cinder.uninstall_as_chosen(a, cinder.load_config()) and w.kind() == "patched"      # Discord is open
    w.procs = {}
    assert cinder.uninstall_as_chosen(a, cinder.load_config())
    assert w.kind() == "stock" and began[0][0] == "powershell" and "-Uninstall" in began[0] and script in began[0]
    assert not cinder.uninstall_as_chosen(a, cinder.load_config()) and len(began) == 1


def test_uninstall_stops_when_discords_files_cant_go_back(w, monkeypatch):
    w.run()
    w.damage("a dll changed")
    said = []
    monkeypatch.setattr(cinder, "say", said.append)
    monkeypatch.setattr(cinder, "start_detached", lambda *x: pytest.fail("uninstalled anyway"))
    cinder.update_state(lambda st: st.__setitem__("discord_update", {**ASKING, "choice": "uninstall", "at": NOW}))
    a = cinder.parse_args(["--watch", "--source", w.source, "--out", w.out, "--runtime", w.runtime])
    assert not cinder.uninstall_as_chosen(a, cinder.load_config()) and "did not uninstall itself" in said[0]


def test_a_new_build_is_patched_as_soon_as_discord_is_closed(w):
    a = cinder.parse_args(["--watch", "--source", w.source, "--out", w.out, "--runtime", w.runtime])
    w.procs = {1: exe_of(w)}
    changed = cinder.discord_changed(a)
    assert not changed()
    T.write(os.path.join(w.source, "install-state", "phoenix.toml"), b'next = "2.0.101989"\n# installed\n')
    assert changed()                                            # Discord installed something
    changed = cinder.discord_changed(a)
    w.procs = {}
    assert changed()                                            # closed
    changed = cinder.discord_changed(a)
    w.procs = {1: exe_of(w)}
    assert not changed()                                        # opened: nothing to do
    cinder.update_state(lambda st: st.__setitem__("discord_update", {"choice": "now", "at": 1}))
    assert changed()                                            # answered
    assert cinder.idle(60, lambda: True, step=0.01) == "discord"


@pytest.mark.parametrize("to_patch", [True, False])
def test_restart_with_cinder(w, monkeypatch, to_patch):
    """Asked for in Discord, which then quits: it is patched if it has to be, and opens again, once."""
    class Stop(Exception):
        pass
    rounds, began = [], []
    if not to_patch:
        w.run()

    def idle(*_):
        rounds.append(len(began))
        if len(rounds) == 2:
            w.procs = {}                                        # Discord has quit
        if len(rounds) == 5:
            raise Stop
    monkeypatch.setattr(cinder, "idle", idle)
    monkeypatch.setattr(cinder, "refresh_map", lambda *a: None)
    monkeypatch.setattr(cinder, "start_detached", lambda exe, args=(): began.append(([exe, *args], w.kind())))
    monkeypatch.setattr(cinder.subprocess, "call", lambda cmd, **k: w.run("--build-only"))
    updater.write_json(updater.Paths(w.home).request, {"action": "discord-restart"})
    w.procs = {1: exe_of(w)}
    with pytest.raises(Stop):
        cinder.watch(cinder.parse_args(["--watch", "--source", w.source, "--out", w.out, "--runtime", w.runtime]))
    assert rounds == [0, 0, 1, 1, 1] and began == [(cinder.self_command(), "patched")]
    assert not os.path.exists(updater.Paths(w.home).request)


@pytest.mark.parametrize("there_is_a_map", [True, False])
def test_a_session_without_cinder_is_said_once(w, monkeypatch, there_is_a_map):
    said = []
    monkeypatch.setattr(cinder, "say", said.append)
    a = cinder.parse_args(["--watch", "--source", w.source, "--out", w.out, "--runtime", w.runtime])
    note = lambda reason: cinder.note_without_cinder(a, BUILD, reason)
    w.procs = {1: exe_of(w)}
    note(cinder.NOT_PATCHED)
    assert said == []                                           # just switched to in place: that is no update
    cinder.update_state(lambda st: st.__setitem__("discord_update", {"last": "phoenix-2.0.101652"}))
    w.procs = {}
    note(cinder.NOT_PATCHED)
    assert said == []                                           # Discord isn't open
    w.procs = {1: exe_of(w)}
    note("Discord's own files must go back")
    assert said == []                                           # paused, or left alone on purpose
    w.maps = w.maps if there_is_a_map else []
    note(cinder.NOT_PATCHED)
    note(cinder.NOT_PATCHED)
    assert len(said) == 1 and "runs without Cinder for now" in said[0]
    assert ("next time you close Discord" in said[0]) == there_is_a_map != ("doesn't support this version yet" in said[0])
    note(None)
    assert len(said) == 1                                       # left alone on purpose: it isn't ready
    cinder.update_state(lambda st: st["in_place"].__setitem__(w.src, {"patched": True}))
    note(None)
    note(None)
    assert len(said) == 2 and "opens with Cinder again" in said[1]


def test_the_installers_own_question_is_not_asked_as_well(w, monkeypatch):
    class Stop(Exception):
        pass
    script = w.path("install.ps1")
    T.write(script, b"")
    asked = []
    monkeypatch.setattr(cinder, "run_check_update", asked.append)
    monkeypatch.setattr(cinder.subprocess, "call", lambda *a, **k: 0)
    for in_place in (True, False):
        w.config(in_place=in_place, check_update=script)
        monkeypatch.setattr(cinder, "idle", lambda *_: (_ for _ in ()).throw(Stop()))
        with pytest.raises(Stop):
            cinder.watch(cinder.parse_args(["--watch", "--source", w.source, "--out", w.out, "--runtime", w.runtime]))
        assert asked == ([] if in_place else [script])


def test_the_feed(monkeypatch):
    import io
    import json

    class Answer(io.BytesIO):
        url = "https://updates.discord.com/x"

        def geturl(self):
            return self.url

    def feed(body, url=Answer.url):
        def opener(req, timeout):
            a = Answer(json.dumps(body).encode())
            a.url = url
            return a
        return opener
    assert du.newest("stable", feed({"full": {"host_version": [2, 0, 102000]}})) == NEW
    for body in ({}, {"full": {}}, {"full": {"host_version": ["x"]}}, {"full": {"host_version": [2]}}, {"full": None}):
        with pytest.raises(ValueError):
            du.newest("stable", feed(body))
    with pytest.raises(OSError):
        du.newest("stable", feed({"full": {"host_version": [2, 0, 102000]}}, "https://example.com/x"))
    assert updater.CHECK_EVERY >= du.FEED_EVERY


# --- a skipped update with Cinder's copy of Discord

@pytest.fixture
def copy(w, monkeypatch):
    """A copy of 101989 made by Cinder, pinned; Discord has replaced its own by 102000."""
    monkeypatch.setattr(cinder, "run_patcher", lambda *a, **k: (False, "not here"))
    w.config(pin=BUILD)
    w.kept = os.path.join(w.out, BUILD)
    for n in ("Discord.exe", "vpcore.dll", "vp-symbols.json"):
        T.write(os.path.join(w.kept, n), b"{}")
    T.write(os.path.join(w.kept, "build.json"), ('{"status": "ok", "runtime": true, "version": "%s"}' % BUILD).encode())
    os.rename(w.src, os.path.join(w.source, "phoenix-" + NEW))
    T.write(os.path.join(w.source, "install-state", "phoenix.toml"), f'next = "{NEW}"\n'.encode())
    w.maps, w.find_map = [], lambda *a, **k: (None, None, ["no map"])
    w.mp.setattr(im.Build.__init__, "__defaults__", (w.find_map,))
    w.a = cinder.parse_args(["--source", w.source, "--out", w.out, "--runtime", w.runtime])
    return w


def test_a_skipped_update_holds_after_discord_removed_the_old_build(copy):
    w = copy
    w.run()
    assert w.started[-1][0] == os.path.join(w.kept, "Discord.exe") and w.boxes == []
    assert w.run("--build-only") == 0
    w.run("--stock")
    assert w.started[-1][0] == os.path.join(w.source, "phoenix-" + NEW, "Discord.exe")       # asked for


@pytest.mark.parametrize("damage", ["vpcore.dll", "Discord.exe", "build.json"])
def test_a_copy_that_is_not_complete_is_not_kept(copy, damage):
    os.remove(os.path.join(copy.kept, damage))
    assert cinder.kept_copy(copy.a, cinder.load_config()) is None


def test_a_skip_with_the_copy_ends_after_two_weeks(copy):
    w = copy
    for day in (0, 1, 13):
        assert cinder.end_of_skip(w.a, cinder.load_config(), now=NOW + day * DAY).get("pin") == BUILD
    assert "pin" not in cinder.end_of_skip(w.a, cinder.load_config(), now=NOW + 14 * DAY)
    assert "pin" not in cinder.load_config() and cinder.pick_build(w.source, cinder.load_config()) == "phoenix-" + NEW


def test_a_skip_with_the_copy_ends_when_cinder_supports_the_new_build(copy, monkeypatch):
    w, looks, there = copy, [], [False]
    monkeypatch.setattr(im.Build, "signed_map", lambda b, **k: (looks.append(b.number), ({} if there[0] else None, None))[1])
    for t in (0, *range(0, 7200, 600)):
        assert cinder.end_of_skip(w.a, cinder.load_config(), now=NOW + t).get("pin") == BUILD
    assert looks == [NEW, NEW]                                  # once an hour
    cinder.end_of_skip(w.a, cinder.load_config(), now=NOW + 9000, look=False)
    assert len(looks) == 2                                      # never at a start: that must not wait for a server
    there[0] = True
    assert "pin" not in cinder.end_of_skip(w.a, cinder.load_config(), now=NOW + 9000)


def test_a_skip_that_ends_while_launcher_json_is_in_use(copy, monkeypatch):
    w = copy
    cinder.end_of_skip(w.a, cinder.load_config(), now=NOW)
    monkeypatch.setattr(cinder, "set_config", lambda **k: (_ for _ in ()).throw(PermissionError(13, "in use")))
    assert "pin" not in cinder.end_of_skip(w.a, cinder.load_config(), now=NOW + 15 * DAY)



def test_the_question_comes_again_after_a_skip(copy, monkeypatch):
    class Stop(Exception):
        pass
    """One watcher all the time: it remembers for which build it has asked already."""
    w, asked, rounds = copy, [], []
    script = w.path("install.ps1")
    T.write(script, b"")
    w.config(check_update=script)

    def answer(path):
        asked.append(len(rounds))
        w.config(pin=BUILD, check_update=script)        # skipped

    def idle(*_):
        rounds.append(1)
        if len(rounds) == 2:                            # two weeks later
            cinder.update_state(lambda st: st.__setitem__("skipped", {"pin": BUILD, "at": 1}))
        if len(rounds) == 5:
            raise Stop
    monkeypatch.setattr(cinder, "run_check_update", answer)
    monkeypatch.setattr(cinder, "idle", idle)
    with pytest.raises(Stop):
        cinder.watch(cinder.parse_args(["--watch", "--source", w.source, "--out", w.out, "--runtime", w.runtime]))
    assert asked == [0, 2]


def test_a_skip_with_the_copy_can_be_taken_back(copy):
    assert cinder.main(["--discord-update", "now", "--source", copy.source]) == 0
    assert "pin" not in cinder.load_config()


def test_a_pin_without_a_newer_discord_stays(w):
    w.config(pin=BUILD)
    a = cinder.parse_args(["--source", w.source, "--out", w.out, "--runtime", w.runtime])
    assert cinder.end_of_skip(a, cinder.load_config(), now=NOW + 90 * DAY).get("pin") == BUILD


# --- Cinder's Updater page: discord-update.json and what is clicked there

def page_of(w, now=NOW):
    a = cinder.parse_args(["--watch", "--source", w.source, "--out", w.out, "--runtime", w.runtime])
    cinder.discord_page(a, cinder.load_config(), now=now)
    d = updater.read_json(os.path.join(w.home, "discord-update.json"))
    assert not d or d.pop("written") == now
    return d


def click(w, action, build=NEW):
    updater.write_json(updater.Paths(w.home).request, {"action": action, "build": build})
    a = cinder.parse_args(["--watch", "--source", w.source, "--out", w.out, "--runtime", w.runtime])
    return cinder.discord_request(a, cinder.load_config())


@pytest.mark.parametrize("st, want", [
    ({"checked": NOW, "build": HERE}, {}),
    ({**ASKING, "asked": NOW, "shown": NOW}, {"what": "asked", "build": NEW, "supported": False}),
    ({**ASKING, "choice": "skip", "at": NOW - DAY}, {"what": "skipped", "build": NEW, "supported": False, "at": NOW - DAY, "again": NOW + 13 * DAY}),
    ({**ASKING, "choice": "now", "at": NOW}, {"what": "coming", "build": NEW, "supported": False}),
    ({**ASKING, "supported": True, "choice": "skip", "at": NOW}, {"what": "coming", "build": NEW, "supported": True}),
])
def test_the_page_says_what_the_watcher_does(w, st, want):
    assert page_of(w) == {} and not os.path.exists(os.path.join(w.home, "discord-update.json"))     # nothing to say, no file
    cinder.update_state(lambda s: s.__setitem__("discord_update", st))
    assert page_of(w) == ({**want, "restart": False} if want else {})
    if want:
        cinder.update_state(lambda s: s.__setitem__("discord_update", {}))
        assert page_of(w) == {"restart": False}             # over: the old text doesn't stay


@pytest.mark.parametrize("supported", [True, False])
def test_the_page_offers_a_restart_only_when_that_brings_cinder(w, monkeypatch, supported):
    monkeypatch.setattr(cinder, "running_build", lambda a: "phoenix-2.0.101652")
    cinder.update_state(lambda s: s.__setitem__("discord_update", {"checked": NOW, "build": HERE, "supported": supported}))
    assert page_of(w) == ({"what": "installed", "build": HERE, "restart": False} if supported else {})
    if supported:
        assert click(w, "discord-restart")
        assert page_of(w)["restart"] is True                # only now Discord may close: the watcher opens it again


def test_what_is_clicked_on_the_page(w):
    cinder.update_state(lambda s: s.__setitem__("discord_update", dict(ASKING)))
    choice = lambda: cinder.load_state()["discord_update"].get("choice")
    assert click(w, "discord-skip") and choice() == "skip"
    assert click(w, "discord-now", "2.0.1") and choice() == "skip"          # the page showed another build
    assert click(w, "discord-now") and choice() == "now"
    assert not os.path.exists(updater.Paths(w.home).request)
    assert not click(w, "install") and os.path.exists(updater.Paths(w.home).request)       # left for the update round


def test_the_update_round_leaves_a_click_about_discord(w):
    paths = updater.Paths(w.home)
    updater.write_json(paths.request, {"action": "discord-skip", "build": NEW})
    assert updater.take_request(paths) is None
    assert updater.read_json(paths.request) == {"action": "discord-skip", "build": NEW}


def test_a_skip_with_cinders_copy_on_the_page(w):
    w.config(pin="phoenix-2.0.101652")
    cinder.update_state(lambda s: s.__setitem__("skipped", {"pin": "phoenix-2.0.101652", "at": NOW - DAY}))
    assert page_of(w) == {"what": "skipped", "build": HERE, "at": NOW - DAY, "again": NOW + 13 * DAY, "restart": False}
    assert click(w, "discord-now", NEW) and cinder.load_config().get("pin")                 # another build was shown
    assert click(w, "discord-now", HERE)
    cfg = cinder.load_config()
    assert "pin" not in cfg and cinder.is_paused(cfg, BUILD) and "skipped" not in cinder.load_state()     # as the installer's "update now"
    assert page_of(w) == {"restart": False}


def test_not_in_place_for_people_who_need_the_access_gate(w):
    w.config(in_place=True, app_access=True)
    assert not cinder.in_place_on(w.source)                 # its maps don't have that patch: they get a copy
    w.config(in_place=True)
    w.run()
    assert w.kind() == "patched"
    w.config(in_place=True, app_access=True)
    assert cinder.in_place_on(w.source)                     # patched already: not forgotten
