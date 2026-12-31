"""Several starts at once, and the way out of the progress window (#336). Each start is a process of
its own that runs main() with the real locks, real windows that are never shown and a made-up Discord
that really runs: like the real one, only one of it stays, and a second one passes its arguments on."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import json
import os
import shutil
import subprocess
import sys
import time

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cinder  # noqa: E402
import one_start  # noqa: E402
import test_launcher as T  # noqa: E402

CSC = os.path.join(os.environ.get("SystemRoot", ""), "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe")
pytestmark = pytest.mark.skipif(sys.platform != "win32" or not os.path.isfile(CSC),
                                reason="Windows: the launcher's locks, windows and a made-up Discord.exe")
LINK = "discord://-/channels/1/2"
NO = 7
SLOW = one_start.SLOW
LOCKED = 3      # seconds that a start waits for open.lock, instead of 15, where a test never lets go of it (World.times)
HELD = 1        # seconds instead of cinder.SLOW_START once a test holds the start of Discord: slow is certain then
ROUNDS = int(os.environ.get("CINDER_TEST_ROUNDS", "3"))     # of many starts at the same moment
# Writes "open" (it is the one) or "handed" into $FAKE_DIR/seen/, with its folder and arguments. Needs a
# moment before others can hand over to it, as the real one does. $FAKE_DIR/crash: ends at once.
DISCORD = r"""
using System; using System.IO; using System.Threading;
class P { static void Note(string d, string what, string[] a) {
    string f = Path.Combine(d, "seen", DateTime.UtcNow.Ticks + "-" + System.Diagnostics.Process.GetCurrentProcess().Id);
    File.WriteAllText(f + ".tmp", what + "|" + AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\') + "|" + string.Join(" ", a));
    File.Move(f + ".tmp", f + ".txt"); }
  static int Main(string[] a) {
    string d = Environment.GetEnvironmentVariable("FAKE_DIR");
    if (File.Exists(Path.Combine(d, "crash"))) { Note(d, "crash", a); return unchecked((int)0xC0000005); }
    Thread.Sleep(300);
    bool first; var m = new Mutex(true, "Local\\cinder-test-" + Math.Abs(d.GetHashCode()), out first);
    Note(d, first ? "open" : "handed", a);
    for (int i = 0; first && i < 2400 && !File.Exists(Path.Combine(d, "quit")); i++) Thread.Sleep(50);
    GC.KeepAlive(m); return 0; } }
"""


# ---------------------------------------------------------------- the tests

def read_text(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


@pytest.fixture(scope="module")
def fake_discord(tmp_path_factory):
    d = tmp_path_factory.mktemp("fake")
    (d / "discord.cs").write_text(DISCORD)
    subprocess.run([CSC, "/nologo", "/target:winexe", f"/out:{d / 'fake.exe'}", str(d / "discord.cs")], check=True, capture_output=True)
    return str(d / "fake.exe")


class World:
    """A stock Discord without a Cinder build. The patcher goes on once go() was called."""

    def __init__(self, tmp, exe):
        self.dir, self.env, self.exe, self.kids, self.times = str(tmp), T.Env(tmp), exe, [], {}
        self.stock, self.cinder = self.env.src_dir, self.env.build
        shutil.copy(exe, os.path.join(self.stock, "Discord.exe"))
        os.mkdir(os.path.join(self.dir, "seen"))

    def start(self, *args, ok=True, real_times=False, **c):
        """real_times: with the launcher's own SLOW_START, although the start of Discord is held."""
        if c.get("slow_start") and not real_times:
            self.times["slow"] = HELD           # (for the clicks after it too)
        made = os.path.join(self.dir, "made", str(len(self.kids)))      # what the patcher will have made
        T.make_build(made, self.stock, self.env.runtime, phash=cinder.buildinfo.patcher_hash(),
                     status="ok" if ok else "failed", errors=[{"patch": "x", "error": "boom"}])
        shutil.copy(self.exe, os.path.join(made, "Discord.exe"))
        c = {"dir": self.dir, "made": made, "ok": ok, "answer": NO, **self.times, **c,
             "args": ["--source", self.env.source, "--out", self.env.out, "--runtime", self.env.runtime, *args]}
        p = subprocess.Popen([sys.executable, one_start.__file__, json.dumps(c)], stderr=subprocess.PIPE,
                             text=True, env={**os.environ, "LOCALAPPDATA": self.dir, "FAKE_DIR": self.dir})
        self.kids.append(p)
        return p

    def first(self, *args, **c):
        p = self.start(*args, **c)
        self.until("busy")
        if "--build-only" not in args and not c.get("no_windows"):
            self.until("windows")
        return p

    def unchecked(self):
        """No check has said yet that Cinder may run on this Discord, and no watcher is there to do it."""
        T.write(os.path.join(self.dir, "Cinder", "launcher.json"), json.dumps({"check_update": "install.ps1"}))

    def waiting(self, *args, **c):
        n = len(self.notes("windows"))
        p = self.start(*args, **c)
        while len(self.notes("windows")) <= n:
            assert p.poll() is None, (p.returncode, p.communicate()[1], read_text(os.path.join(self.dir, "log"))[-3000:])
            time.sleep(0.02)
        return p

    def done(self, *ps):
        for p in ps:
            err = p.communicate(timeout=SLOW)[1]
            assert p.returncode in (0, 1) and "Traceback" not in err, err
        return ps[-1].returncode

    def notes(self, what):
        try:
            with open(os.path.join(self.dir, what), encoding="utf-8") as f:
                return [json.loads(x)[0] if x.strip() != "[]" else None for x in f.read().splitlines()]
        except FileNotFoundError:
            return []

    def until(self, what, n=1):
        end = time.monotonic() + SLOW
        while len(self.notes(what) if what != "discord" else self.discord()) < n:
            assert time.monotonic() < end, f"no {what}"
            time.sleep(0.02)

    def go(self, what="go"):
        T.write(os.path.join(self.dir, what))

    def began(self, at):
        """The first start of Discord began then (launcher-state.json)."""
        path = os.path.join(self.dir, "Cinder", "launcher-state.json")
        st = json.loads(read_text(path))
        assert 0 <= time.time() - st["starting_at"] < SLOW
        T.write(path, json.dumps({**st, "starting_at": at}))

    def takes_links(self):
        """Discord said that it is open: from now on it is no longer one that was only just opened (cinder.READY_SECS)."""
        path = os.path.join(self.dir, "Cinder", "launcher-state.json")
        end = time.monotonic() + SLOW
        while "opened_at" not in cinder.load_state(path):
            assert time.monotonic() < end, "no launcher said that it opened Discord"
            time.sleep(0.02)
        cinder.update_state(lambda st: st.__setitem__("opened_at", st["opened_at"] - cinder.READY_SECS), path)

    def marker(self):
        """Whether launcher-state.json says that a stock Discord started by Cinder has discord://."""
        try:
            return "stock_started" in json.loads(read_text(os.path.join(self.dir, "Cinder", "launcher-state.json")))
        except FileNotFoundError:
            return False

    def discord(self, *kinds):
        """[(open, handed or crash, folder, arguments)] of every Discord that was started."""
        d, rows = os.path.join(self.dir, "seen"), []
        for n in sorted(x for x in os.listdir(d) if x.endswith(".txt")):
            for more in range(50)[::-1]:    # (Windows opens no file that is just being renamed or closed)
                try:
                    rows.append(tuple(read_text(os.path.join(d, n)).split("|")))
                    break
                except PermissionError:
                    if not more:
                        raise
                    time.sleep(0.05)
        return [r for r in rows if not kinds or r[0] in kinds]

    def settled(self, n=1):
        """At least n Discords were started, and every one has said what it is. A start that has ended opens none anymore: then
        it's enough that no Discord runs that has not said it yet. One that goes on still could, so it gets a moment."""
        self.until("discord", n)
        if any(p.poll() is None for p in self.kids):
            time.sleep(1.5)
        end = time.monotonic() + SLOW
        while self.running() - {int(x.rpartition("-")[2][:-4]) for x in os.listdir(os.path.join(self.dir, "seen")) if x.endswith(".txt")}:
            assert time.monotonic() < end, "a Discord never said what it is"
            time.sleep(0.02)
        return self.discord()

    def running(self):
        """The process ids of the made-up Discords."""
        return {pid for pid, path in cinder.updater.process_paths().items() if path.lower().startswith(self.dir.lower())}

    def quit(self):
        self.go("quit")
        end = time.monotonic() + 20
        while self.running():
            assert time.monotonic() < end
            time.sleep(0.05)
        os.remove(os.path.join(self.dir, "quit"))


@pytest.fixture
def w(tmp_path, fake_discord):
    pytest.importorskip("tkinter")
    w = World(tmp_path, fake_discord)
    yield w
    w.go()
    for p in w.kids:
        if p.poll() is None:
            p.kill()
        if not p.stderr.closed:   # waiting() may already have read the error after a failed start
            p.communicate()
    w.quit()


@pytest.mark.parametrize("ok", [True, False])
def test_the_progress_window_opens_discord_without_cinder_once(w, ok):
    p = w.first("--", LINK, press="stock", ok=ok)
    w.until("discord")
    assert p.poll() is None and w.discord() == [("open", w.stock, LINK)]    # right away, while the patcher works on
    assert w.running()      # (settled() counts on it, and would wait for nothing if it never found any)
    w.go()
    w.done(p)
    assert w.settled() == [("open", w.stock, LINK)] and not w.notes("boxes")       # no second Discord, no question
    if ok:      # what the patcher made is used by the next start
        w.quit()
        w.done(w.start())
        w.until("discord", 2)
        assert w.discord()[1:] == [("open", w.cinder, "")] and len(w.notes("busy")) == 1


def test_five_quick_clicks_give_one_window_and_one_discord(w):
    p = w.first()
    links = [f"discord://-/channels/1/{n}" for n in range(4)]
    window = w.waiting("--", links[0])
    others = [w.start("--", x) for x in links[1:]]
    w.done(*others)         # they end by themselves, while the first is still busy
    assert w.notes("windows") == ["progress", "waiting"] and p.poll() is None and window.poll() is None
    assert w.notes("front").count(cinder.WAIT_TITLE) == 3 and not w.discord()
    w.go()
    w.done(p, window)
    w.until("discord", 5)
    rows = w.settled()
    assert [r for r in rows if r[0] == "open"] == [("open", w.cinder, "")]
    assert sorted(r[2] for r in rows if r[0] == "handed") == links      # each once


def test_a_link_outlives_the_failed_start_before_the_one_that_opens_discord(w):
    """The first start fails and its question is answered with No. Its end is not the end of the link that a third start
    left for the second one: that asks again, and with a Yes it opens Discord."""
    p = w.first(ok=False, slow_answer=True, answer=NO)
    window = w.waiting(answer=cinder.IDYES)
    w.done(w.start("--", LINK))
    w.go()
    w.until("boxes")
    w.go("answer")
    assert w.done(p) == 1
    w.done(window)
    assert w.settled(2) == [("open", w.stock, ""), ("handed", w.stock, LINK)] and len(w.notes("boxes")) == 2
    assert not json.loads(read_text(os.path.join(w.dir, "Cinder", "launcher-state.json"))).get("links")


def test_the_waiting_window_opens_discord_without_cinder(w):
    p = w.first("--", LINK)
    other, third = "discord://-/channels/9/9", "discord://-/channels/3/3"
    window = w.waiting("--", other, press="stock", when="press")
    w.done(w.start("--", third))
    w.go("press")
    assert w.done(window) == 0 and p.poll() is None
    assert w.notes("windows") == ["progress", "waiting"] and w.marker()
    assert w.settled(2) == [("open", w.stock, other), ("handed", w.stock, third)]       # not only when the patch is through
    w.until("closed", 2)        # the progress window doesn't stay on top of that Discord either
    assert p.poll() is None
    w.go()
    w.done(p)
    assert w.settled(3)[2:] == [("handed", w.stock, LINK)] and not w.notes("boxes")


def test_the_waiting_window_goes_when_discord_opens_and_a_click_then_is_for_that_discord(w):
    p = w.first(press="stock", when="press")
    window = w.waiting()
    w.go("press")
    w.done(window)          # long before the patch is through
    assert p.poll() is None and w.settled() == [("open", w.stock, "")]
    w.takes_links()
    w.done(w.start("--", LINK), w.start())
    assert w.notes("windows") == ["progress", "waiting"]
    w.go()
    w.done(p)
    rows = w.settled(3)
    assert rows[0] == ("open", w.stock, "") and sorted(rows[1:]) == [("handed", w.stock, ""), ("handed", w.stock, LINK)]


def test_a_start_that_waits_can_patch_when_the_first_was_killed(w):
    p = w.first()
    second = w.waiting()
    p.kill()
    w.until("busy", 2)
    w.go()
    w.done(second)
    assert w.settled() == [("open", w.cinder, "")]


def test_a_long_check_has_a_window_and_discord_opens_after_it(w):
    w.unchecked()
    p = w.waiting()
    assert w.notes("windows") == ["progress"] and w.notes("checks") == [True] and not w.discord()
    w.go()
    w.go("checked")
    w.done(p)
    assert w.settled() == [("open", w.cinder, "")] and not w.notes("boxes")
    w.quit()
    w.done(w.start())       # nothing to check any more
    assert len(w.notes("checks")) == 1 and w.notes("windows") == ["progress"] * 2      # (the second: the patcher's)


def test_a_quick_check_has_no_window(w):
    w.unchecked()
    w.go("checked")
    p = w.first()
    assert w.notes("checks") == [True] and w.notes("windows") == ["progress"]      # (the patcher's)
    w.go()
    w.done(p)


def test_the_check_goes_on_after_discord_without_cinder(w):
    w.unchecked()
    p = w.waiting("--", LINK, press="stock")
    w.until("discord")
    assert p.poll() is None and w.discord() == [("open", w.stock, LINK)]
    w.settled()
    w.quit()                # closed again before the check is through: it doesn't come back by itself
    w.go("checked")
    assert w.done(p) == 0
    assert w.settled() == [("open", w.stock, LINK)] and not w.notes("busy") and not w.notes("boxes")


def test_more_clicks_during_a_check_get_the_same_choice(w):
    w.unchecked()
    p = w.waiting("--", LINK)
    other, third = "discord://-/channels/9/9", "discord://-/channels/3/3"
    window = w.waiting("--", other, press="stock", when="press")
    w.done(w.start("--", third))
    assert w.notes("windows") == ["progress", "waiting"] and "Cinder" in w.notes("front") and cinder.WAIT_TITLE in w.notes("front")
    w.go("press")
    assert w.done(window) == 0 and p.poll() is None
    links = sorted([("open", w.stock, other), ("handed", w.stock, third), ("handed", w.stock, LINK)])
    w.until("closed", 2)    # the first one's window goes too, and its link is sent then, not only when the check is through
    assert sorted(w.settled(3)) == links and p.poll() is None
    w.go("checked")
    w.done(p)
    assert sorted(w.settled(3)) == links and w.notes("checks") == [True] and not w.notes("busy")    # only once


def test_a_second_click_goes_on_when_the_check_is_through(w):
    w.unchecked()
    p = w.waiting()
    window = w.waiting("--", LINK)
    w.go()
    w.go("checked")
    w.done(p, window)
    rows = w.settled()
    assert [r[:2] for r in rows if r[0] == "open"] == [("open", w.cinder)] and LINK in [r[2] for r in rows]
    assert w.notes("checks") == [True] and len(w.notes("busy")) == 1 and not w.notes("boxes")


@pytest.mark.parametrize("state", ["applying", "rollback-pending"])
def test_a_start_that_waited_leaves_cinder_alone_while_an_update_goes_in(w, state):
    """The update began while it waited, so the look at the start of main() was too early."""
    p = w.first()
    second = w.waiting("--", LINK)
    paths = cinder.updater.Paths(os.path.join(w.dir, "Cinder"))
    T.write(os.path.join(w.dir, "Cinder", "update.json"), json.dumps({"state": state}))
    with cinder.updater.file_lock(paths.lock, timeout=0):
        p.kill()
        assert w.done(second) == 0      # (it never waits for update.lock)
        assert w.settled() == [("open", w.stock, LINK)] and len(w.notes("busy")) == 1
    assert [x for x in w.notes("boxes") if "installing an update" in x]


@pytest.mark.parametrize("holder", ["goes on", "is killed"])
def test_a_click_is_carried_out_when_the_start_it_was_made_in_ends(w, holder):
    """The wish is written down first: here the clicked start died before it opened anything."""
    p = w.first()
    second = w.waiting()
    T.write(os.path.join(w.dir, "Cinder", "launcher-state.json"), json.dumps({"stock_wish": time.time()}))
    if holder == "is killed":
        p.kill()
    else:
        w.go()
        w.done(p)
    w.done(second)
    assert w.settled() == [("open", w.stock, "")] and len(w.notes("busy")) == 1
    assert "stock_wish" not in json.loads(read_text(os.path.join(w.dir, "Cinder", "launcher-state.json")))     # done with


def test_closing_the_waiting_window_only_ends_that_start(w):
    p = w.first()
    assert w.done(w.start("--", LINK, press="close")) == 0 and not w.discord()
    w.go()
    w.done(p)
    assert w.settled() == [("open", w.cinder, "")]


def test_stock_was_asked_for_so_nothing_is_asked(w):
    p = w.first()
    assert w.done(w.start("--stock")) == 0
    assert w.settled() == [("open", w.stock, "")] and w.notes("windows") == ["progress"]
    w.go()
    w.done(p)
    assert w.settled() == [("open", w.stock, "")]


@pytest.mark.parametrize("why", ["broken", "crashes at once"])
@pytest.mark.parametrize("where", ["progress", "waiting"])
def test_a_discord_that_cannot_be_started_is_never_taken_for_open(w, why, where):
    """The button fails: the user is told, and Discord opens with Cinder as soon as that is ready."""
    exe = os.path.join(w.stock, "Discord.exe")
    if why == "broken":
        T.write(exe, b"not a program")
    else:
        w.go("crash")
    # The waiting window must exist before either button can start the short-lived Discord.
    button = {"press": "stock", "when": "press"}
    p = w.first("--", LINK, crash_settle=20, **(button if where == "progress" else {}))
    window = w.waiting(crash_settle=20, **(button if where == "waiting" else {}))
    w.go("press")
    w.until("boxes")
    assert "could not be opened without Cinder" in w.notes("boxes")[0] and not w.discord("open")
    assert not w.marker()       # nothing was opened, so nothing took discord://
    if why != "broken":
        os.remove(os.path.join(w.dir, "crash"))
    w.go()
    w.done(p, window)
    w.until("discord")
    assert [r for r in w.settled() if r[0] != "crash"] == [("open", w.cinder, LINK)]


def test_an_old_question_about_a_failed_build(w):
    p = w.first(ok=False, slow_answer=True, answer=cinder.IDYES)
    w.go()
    w.until("boxes")
    assert w.done(w.start(press="stock")) == 0
    w.go("answer")      # "Yes": Discord is open already
    w.done(p)
    assert w.settled() == [("open", w.stock, "")] and len(w.notes("boxes")) == 1


@pytest.mark.parametrize("asked", ["before starting", "after the crash"])
def test_an_old_question_about_crashes(w, asked):
    """"Start Discord without Cinder?" is open; another start opens Discord; then the answer is No."""
    w.go()
    w.done(w.start(confirm=True))
    w.quit()
    w.go("crash")
    w.done(w.start(confirm=True))
    asker = w.start(confirm=True, slow_answer=True)
    w.until("boxes")
    if asked == "before starting":      # the same question, now from a start that finds the count
        asker.kill()
        asker = w.start(confirm=True, slow_answer=True)
        w.until("boxes", 2)
    os.remove(os.path.join(w.dir, "crash"))
    if asked == "before starting":
        assert w.done(w.start(press="stock")) == 0
    else:
        assert w.done(w.start("--stock")) == 0
    w.go("answer")
    w.done(asker)
    assert [r for r in w.settled(4) if r[0] == "open"] == [("open", w.cinder, ""), ("open", w.stock, "")]
    assert w.marker()           # it is about the stock Discord that is open, whatever was answered here
    w.quit()
    w.done(w.start())
    w.settled(5)
    assert not w.marker()       # and goes with the next Discord with Cinder


def test_a_start_that_only_hands_over_leaves_the_marker(w):
    """Discord with Cinder, started while the stock one is open, hands over and ends."""
    w.go()
    w.done(w.start("--build-only"))
    w.done(w.start("--stock"))
    w.settled()
    w.takes_links()
    w.done(w.start("--", LINK))
    assert [r[0] for r in w.settled(2)] == ["open", "handed"] and w.marker()


def test_without_windows_a_box_asks(w):
    p = w.first()
    assert w.done(w.start(no_windows=True, answer=cinder.IDYES)) == 0
    assert "already getting Discord ready" in w.notes("boxes")[0] and w.settled() == [("open", w.stock, "")]
    w.go()
    w.done(p)


def test_the_watchers_build_shows_no_window(w):
    p, second = w.first("--build-only"), w.start("--build-only")
    window = w.waiting()
    w.go()
    w.done(p, second, window)
    assert w.notes("windows") == ["waiting"] and w.settled() == [("open", w.cinder, "")]


def test_strange_notes_in_the_state_file_never_keep_discord_from_opening(w):
    w.go()
    w.done(w.start("--build-only"))
    for n, (at, links) in enumerate(((None, None), ("x", "x"), (9e12, [1, [2], [9e12, ["a"]], [0, "b"], [0, [3]]]), (time.time(), {}))):
        T.write(os.path.join(w.dir, "Cinder", "launcher-state.json"), json.dumps({"opened_at": at, "stock_wish": at, "links": links}))
        w.done(w.start())
        assert w.settled(n + 1) == [("open", w.cinder, "")] * (n + 1)
        w.quit()


def ready(w):
    """What the patcher makes is there: a start only has to open Discord."""
    w.go()
    w.done(w.start("--build-only"))


@pytest.mark.parametrize("window", [{}, {"no_windows": True}, {"broken_window": True}, {"press": "close"}])
def test_a_slow_start_of_discord_has_a_window_that_only_watches(w, window):
    ready(w)
    p = w.start("--", LINK, slow_start=True, **window)
    if window.get("no_windows"):
        w.until("starting")
        time.sleep(HELD + 1)
    else:
        w.until("windows")
    time.sleep(0.5)
    assert p.poll() is None and not w.discord() and not w.notes("closed")
    w.go("checked by windows")
    assert w.done(p) == 0
    assert w.settled() == [("open", w.cinder, LINK)] and not w.notes("boxes")
    assert w.notes("hidden") == ["progress"] * ("press" in window)
    assert w.notes("windows") == w.notes("closed") + ["broken"] * bool(window.get("broken_window"))
    assert len(w.notes("windows")) == (0 if window.get("no_windows") else 1)


def link_taken(w):
    """Discord took discord:// for the copy in Cinder's folder. Returns the value that belongs there."""
    want = f'"{os.path.join(w.dir, "Cinder", "app", "Cinder.exe")}" -- "%1"'
    T.write(os.path.join(w.dir, "Cinder", "launcher.json"), json.dumps({"url_handler": want}))
    T.write(os.path.join(w.dir, "link"), f'"{os.path.join(w.dir, "Cinder", "builds", "x", "Discord.exe")}" --url -- "%1"')
    return want


def test_the_link_comes_back_while_the_slow_starts_window_is_still_open(w):
    ready(w)
    want = link_taken(w)
    p = w.start(slow_start=True, show=SLOW, looks=[0.3, 0.6])
    w.until("windows")
    time.sleep(1)
    assert not w.notes("looked")        # Discord isn't there yet
    w.go("checked by windows")
    w.until("links")
    assert read_text(os.path.join(w.dir, "link")) == want and p.poll() is None and not w.notes("closed")
    w.until("looked", 2)
    time.sleep(1)
    assert len(w.notes("looked")) == 2 and w.notes("links") == [want] and p.poll() is None and not w.notes("closed")
    w.settled()
    w.quit()        # that Discord ends without a window, and Cinder's goes too
    assert w.done(p) == 0 and w.notes("windows") == w.notes("closed") == ["progress"] and not w.notes("boxes")


@pytest.mark.parametrize("why", ["refused", "other"])
def test_a_look_at_the_link_that_fails_changes_nothing_about_the_window(w, why):
    ready(w)
    link_taken(w)
    w.go("checked by windows")
    p = w.start("--", LINK, slow_start=True, slow=0, show=SLOW, looks=[0.2, 0.4, 0.6], look_fails=why)
    w.until("looked", 3)
    time.sleep(1)
    assert p.poll() is None and not w.notes("closed") and not w.notes("links")
    assert w.settled() == [("open", w.cinder, LINK)]
    w.quit()
    assert w.done(p) == 0 and w.notes("windows") == w.notes("closed") == ["progress"] and not w.notes("boxes")


@pytest.mark.parametrize("how", ["stock", "denied"])
def test_no_look_at_the_link_without_a_discord_with_cinder(w, how):
    ready(w)
    link_taken(w)
    p = w.start(*["--stock"] * (how == "stock"), slow_start="denied" if how == "denied" else True, show=2, looks=[0.2])
    w.until("windows")
    w.go("checked by windows")
    assert w.done(p) == (1 if how == "denied" else 0)
    assert w.notes("windows") == w.notes("closed") == ["progress"] and not w.notes("looked")
    assert w.settled(0) == ([("open", w.stock, "")] if how == "stock" else [])


def test_an_ordinary_start_has_no_window(w):
    ready(w)
    w.go("checked by windows")
    w.done(w.start(slow_start=True, real_times=True))       # (even a busy computer starts it within those)
    assert w.settled() == [("open", w.cinder, "")] and not w.notes("windows")


@pytest.mark.parametrize("window", [{}, {"no_windows": True}, {"broken_window": True}, {"press": "close"}])
def test_one_window_from_a_slow_check_until_discord_is_there(w, window):
    ready(w)
    p = w.start("--", LINK, slow_check=0.5, slow_start=True, **window)
    w.until("checking")
    if window.get("no_windows"):
        time.sleep(1)
    else:
        w.until("windows")          # (Windows was not asked to start Discord yet)
    assert not w.notes("starting") and p.poll() is None
    w.go("looked")
    w.until("starting")
    time.sleep(HELD + 0.5)
    assert p.poll() is None and not w.notes("closed") and not w.discord()
    w.go("checked by windows")
    assert w.done(p) == 0
    assert w.settled() == [("open", w.cinder, LINK)] and not w.notes("boxes")
    assert w.notes("windows") == ([] if window.get("no_windows") else ["broken"] if window.get("broken_window") else ["progress"])
    assert w.notes("titles") == ([] if window.get("no_windows") or window.get("broken_window") else [cinder.OPENING_TITLE])
    assert w.notes("hidden") == ["progress"] * ("press" in window)


def test_a_slow_check_that_wants_a_patch_makes_room_for_its_window(w):
    p = w.start(slow_check=0.5)
    w.until("windows")
    w.go("looked")
    w.until("busy")
    w.until("windows", 2)
    assert w.notes("titles") == [cinder.OPENING_TITLE, "Cinder"] and w.notes("closed") == ["progress"]
    w.go()
    w.done(p)
    assert w.settled() == [("open", w.cinder, "")] and not w.notes("boxes")


def test_an_error_in_a_slow_check_is_told_as_before(w):
    ready(w)
    p = w.start(slow_check=0.5, check_fails=True)
    w.until("windows")
    w.go("looked")
    assert w.done(p) == 1
    assert w.notes("closed") == ["progress"] and not w.discord()
    assert len(w.notes("boxes")) == 1 and "OSError: made up" in w.notes("boxes")[0]


def test_a_click_during_a_slow_check_opens_nothing_more(w):
    ready(w)
    p = w.start(slow_check=0.5)
    w.until("windows")
    second = w.waiting("--", LINK)
    assert p.poll() is None and not w.discord() and w.notes("titles") == [cinder.OPENING_TITLE, cinder.WAIT_TITLE]
    w.go("looked")
    w.done(p, second)
    assert w.settled(2) == [("open", w.cinder, ""), ("handed", w.cinder, LINK)] and not w.notes("boxes")


def test_clicks_during_a_slow_start_open_nothing_more(w):
    ready(w)
    p = w.start(slow_start=True)
    w.until("windows")
    links = [f"discord://-/channels/1/{n}" for n in range(3)]
    w.done(w.start("--", links[0]), w.start("--", links[1]), w.start("--stock", "--", links[2]), w.start())
    assert w.notes("windows") == ["progress"] and w.notes("front") == [cinder.OPENING_TITLE] * 4 and not w.discord() and p.poll() is None
    w.go("checked by windows")
    w.done(p)
    rows = w.settled(4)
    assert rows[0] == ("open", w.cinder, "") and sorted(rows[1:]) == [("handed", w.cinder, x) for x in links]
    assert len(w.notes("starting")) == 4 and not w.notes("boxes")     # (the links go through the same call)


def test_the_waiting_window_goes_when_the_slow_start_begins(w):
    """Its button would open a second Discord."""
    p = w.first(slow_start=True)
    window = w.waiting("--", LINK)
    w.go()
    assert w.done(window) == 0 and p.poll() is None and not w.discord()
    w.until("windows", 3)
    w.go("checked by windows")
    w.done(p)
    assert w.settled(2) == [("open", w.cinder, ""), ("handed", w.cinder, LINK)]


def test_the_button_pressed_right_before_that_opens_no_second_discord(w):
    w.times["open_lock"] = LOCKED
    p = w.first(slow_start=True, real_times=True)       # (time enough to press it before that window goes)
    window = w.waiting("--", LINK, press="stock", when="press")
    w.go()
    w.until("starting")
    w.go("press")
    w.done(window)
    assert not w.discord() and p.poll() is None
    w.go("checked by windows")
    w.done(p)
    assert w.settled(2) == [("open", w.cinder, ""), ("handed", w.cinder, LINK)]


def test_only_the_slow_starts_window_is_not_on_top(w):
    p = w.first(slow_start=True)
    w.go()
    w.until("windows", 2)
    w.go("checked by windows")
    w.done(p)
    assert w.notes("on top") == [True, False]


# The real window, outside every screen. Closed once "close" is there; "seen" says whether its text can be seen.
CLOSED = """
import ctypes, os, sys, threading, tkinter as tk
sys.path.insert(0, sys.argv[1])
import cinder
class Far(tk.Tk):
    def geometry(self, at): super().geometry("+-4000+-4000")
    def mainloop(self):
        def look():
            if os.path.exists("close"):
                os.rename("close", "was closed")
                self.tk.call(self.protocol("WM_DELETE_WINDOW"))
            with open("seen", "w") as f:
                f.write(str(ctypes.windll.user32.IsWindowVisible(self.winfo_children()[0].winfo_id())))
            self.after(50, look)
        look()
        super().mainloop()
tk.Tk = Far
over = threading.Event()
threading.Thread(target=lambda: (sys.stdin.read(), over.set()), daemon=True).start()
cinder.with_progress("Cinder test window", cinder.SLOW_TEXT, over.wait, quiet=0, calm=True)
"""


def test_a_click_brings_the_closed_window_back(tmp_path):
    pytest.importorskip("tkinter")
    p = subprocess.Popen([sys.executable, "-c", CLOSED, os.path.dirname(os.path.dirname(os.path.abspath(__file__)))], cwd=tmp_path,
                         stdin=subprocess.PIPE)

    def until(seen):
        end = time.monotonic() + SLOW
        while not (tmp_path / "seen").exists() or (tmp_path / "seen").read_text() != seen:
            assert p.poll() is None and time.monotonic() < end
            time.sleep(0.05)
    try:
        until("1")
        T.write(str(tmp_path / "close"))
        until("0")
        assert cinder.show_window("Cinder test window") == 0       # (the other places leave a hidden one alone)
        assert cinder.show_window("Cinder test window", hidden=True) == 1
        until("1")
        p.stdin.close()
        assert p.wait(SLOW) == 0
    finally:
        p.kill()
        p.wait()


@pytest.mark.parametrize("stock", [False, True])
def test_a_first_start_that_never_comes_back_locks_nobody_out(w, stock):
    if stock:           # (the other one waits as long as the launcher really does)
        w.times["open_lock"] = LOCKED
    ready(w)
    p = w.start(slow_start=True)
    w.until("windows")
    w.began(time.time() - cinder.HANG_SECS - 1)
    if stock:
        w.done(w.start("--stock", "--", LINK))
    else:
        w.done(w.waiting("--", LINK, press="stock"))
    assert w.settled() == [("open", w.stock, LINK)] and p.poll() is None
    w.takes_links()
    w.done(w.start("--", LINK))     # and links reach that Discord, although the first one still hangs
    assert w.settled(2)[1:] == [("handed", w.stock, LINK)] and p.poll() is None and not w.notes("boxes")


@pytest.mark.parametrize("at", ["x", None])
def test_a_start_time_that_is_no_time_locks_nobody_out(w, at):
    ready(w)
    p = w.start(slow_start=True)
    w.until("windows")
    w.began(at)
    w.waiting()
    assert w.notes("windows") == ["progress", "waiting"] and p.poll() is None


def test_a_process_that_is_listed_during_the_slow_start_is_not_started_again(w):
    w.times["open_lock"] = LOCKED
    ready(w)
    p = w.start(slow_start="listed")
    w.until("discord")
    w.done(w.start("--", LINK), w.start())
    assert w.settled() == [("open", w.cinder, "")] and p.poll() is None and len(w.notes("starting")) == 1
    w.go("checked by windows")
    w.done(p)
    assert w.settled(2) == [("open", w.cinder, ""), ("handed", w.cinder, LINK)] and not w.notes("boxes")


@pytest.mark.parametrize("at, held_up", [("now", True), (-5, True), (-299, True), (-301, False), (60, False), (None, False), ("x", False),
                                         ([1], False), (float("nan"), False), (float("inf"), False), (10 ** 400, False)])
def test_when_a_start_counts_as_hanging(tmp_path, monkeypatch, at, held_up):
    state = tmp_path / "launcher-state.json"
    monkeypatch.setattr(cinder, "STATE_PATH", str(state))
    assert not cinder.starting_now()        # (no file)
    state.write_text("{")
    assert not cinder.starting_now()
    at = time.time() + (0 if at == "now" else at) if at == "now" or type(at) is int and abs(at) < 1000 else at
    state.write_text(json.dumps({"starting_at": at}))
    assert cinder.starting_now() == held_up


def test_the_look_for_discords_window():
    tk = pytest.importorskip("tkinter")
    root = tk.Tk()
    try:
        root.withdraw()
        root.update()
        assert not cinder.has_window({os.getpid()})
        root.geometry("200x200+-4000+-4000")        # (outside every screen)
        root.deiconify()
        root.update()
        assert cinder.has_window({os.getpid()}) and not cinder.has_window({0}) and not cinder.has_window(set())
    finally:
        root.destroy()


@pytest.mark.parametrize("how", ["denied", "crash"])
def test_a_slow_start_that_fails_closes_the_window(w, how):
    ready(w)
    if how == "crash":
        w.go("crash")
    p = w.start(slow_start="denied" if how == "denied" else True)
    w.until("windows")
    w.go("checked by windows")
    assert w.done(p) == (1 if how == "denied" else 0)
    assert w.notes("windows") == w.notes("closed") == ["progress"] and not w.discord("open")
    assert len(w.notes("boxes")) == (1 if how == "denied" else 0)


def test_many_starts_at_the_same_moment(w):
    """Whatever comes first: one Discord, and every link arrives once."""
    w.go()
    w.done(w.start("--build-only"))
    os.remove(os.path.join(w.dir, "go"))
    for n in range(ROUNDS):
        for f in ("Cinder", "seen"):    # a fresh start; the last round's are kept
            os.rename(os.path.join(w.dir, f), os.path.join(w.dir, f"{f}-{n}"))
        os.mkdir(os.path.join(w.dir, "seen"))
        for f in ("press", "go", "windows", "busy"):
            if os.path.exists(os.path.join(w.dir, f)):
                os.remove(os.path.join(w.dir, f))
        kind = ("ready", "buttons", "stock")[n % 3]
        links = [f"discord://-/channels/{n}/{i}" for i in range(4)]
        if kind == "ready":         # nothing to patch: five clicks
            ps = [w.start(), *(w.start("--", x) for x in links)]
        else:                       # a patch is on its way; then both buttons, or --stock five times, at once
            os.remove(os.path.join(w.cinder, "build.json"))
            ps = [w.first(press="stock", when="press"), w.waiting(press="stock", when="press")]
            ps += [w.start("--", x) for x in links] if kind == "buttons" else [w.start("--stock", "--", x) for x in links]
            w.go("press")       # (the two with the buttons have no link: a second Discord would show as one without)
            w.until("discord")
            time.sleep(0.3)
            w.go()
        w.done(*ps)
        end = time.monotonic() + SLOW
        while not set(links) <= {x for r in w.discord() for x in r[2].split()} and time.monotonic() < end:
            time.sleep(0.05)        # (a busy computer: the last one can be seconds behind)
        rows = w.settled(4)
        assert len([r for r in rows if r[0] == "open"]) == 1, (n, kind, rows, read_text(os.path.join(w.dir, "log"))[-6000:])
        assert sorted(x for r in rows for x in r[2].split()) == links, (n, kind, rows, read_text(os.path.join(w.dir, "log"))[-6000:])
        assert kind == "ready" or all(r[2] for r in rows if r[0] == "handed"), (n, kind, rows)     # none without a link
        w.quit()
