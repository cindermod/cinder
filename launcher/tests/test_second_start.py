"""A second start while another one is busy, and the way out of the progress window (#336). Each start
is a process of its own that runs main() with the real lock and real windows that are never shown;
Discord and the patcher are made up, and nothing is started."""
import json
import os
import subprocess
import sys
import time

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cinder  # noqa: E402
import test_launcher as T  # noqa: E402

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows: the launcher's lock and windows")
LINK = "discord://-/channels/1/2"
NO, CLOSED = 7, "closed"


# ---------------------------------------------------------------- one start (a child process)

def child(c):
    """main() with everything around it replaced; what happens is written to c["dir"]."""
    note = lambda what, *v: open(os.path.join(c["dir"], what), "a", encoding="utf-8").write(json.dumps(v) + "\n")

    def wait_for(name):
        end = time.monotonic() + 40
        while not os.path.exists(os.path.join(c["dir"], name)):
            assert time.monotonic() < end
            time.sleep(0.02)

    def patch(source, out, name, runtime, app_access):
        note("busy")
        wait_for("go")
        src = os.path.join(source, name)
        T.make_build(os.path.join(out, name), src, runtime, phash=cinder.buildinfo.patcher_hash(),
                     status="ok" if c["ok"] else "failed", errors=[{"patch": "x", "error": "boom"}])
        return c["ok"], "" if c["ok"] else "boom"

    def box(text, flags, timeout=None):
        note("boxes", text)
        if c.get("slow_answer"):
            wait_for("answer")
        return c["answer"]
    cinder.LOCAL = c["dir"]         # main() works out every path from it
    cinder.SECOND_START_WAIT = 0.2
    cinder.setup_logging = lambda: None
    cinder.confirm_start = lambda started, a: None
    cinder.show_busy_window = lambda: note("windows", "front") or 1
    cinder.run_patcher = patch
    cinder.start_detached = lambda exe, args=(): note("started", os.path.dirname(exe), list(args))
    cinder.message_box = box
    import tkinter as tk

    class Hidden(tk.Tk):
        def __init__(self):
            if c.get("no_windows"):
                raise tk.TclError("no display")
            super().__init__()
            self.withdraw()

        def mainloop(self, n=0):
            note("windows", c["name"])
            kids = self.winfo_children()
            if c.get("press") == "stock":
                self.after(50, next(k for k in kids if isinstance(k, tk.Button)).invoke)
            elif c.get("press") == "close":
                self.after(50, lambda: self.tk.call(self.protocol("WM_DELETE_WINDOW")))
            super().mainloop(n)
    real, tk.Tk = tk.Tk, Hidden
    try:
        return cinder.main(c["args"])
    finally:
        tk.Tk = real


# ---------------------------------------------------------------- the tests

class World:
    """A stock Discord without a Cinder build. The patcher goes on once go() was called."""

    def __init__(self, tmp):
        self.dir, self.env, self.kids = str(tmp), T.Env(tmp), []
        self.stock, self.cinder = self.env.src_dir, self.env.build

    def start(self, *args, name="second", **c):
        c = {"dir": self.dir, "name": name, "ok": True, "answer": NO, **c,
             "args": ["--source", self.env.source, "--out", self.env.out, "--runtime", self.env.runtime, *args]}
        p = subprocess.Popen([sys.executable, os.path.abspath(__file__), json.dumps(c)], stderr=subprocess.PIPE,
                             text=True, env={**os.environ, "LOCALAPPDATA": self.dir})
        self.kids.append(p)
        return p

    def first(self, *args, **c):
        p = self.start(*args, name="first", **c)
        self.until("busy")
        return p

    def done(self, *ps):
        for p in ps:
            err = p.communicate(timeout=30)[1]
            assert p.returncode in (0, 1) and "Traceback" not in err, err
        return ps[-1].returncode

    def notes(self, what):
        try:
            with open(os.path.join(self.dir, what), encoding="utf-8") as f:
                return [json.loads(x) for x in f.read().splitlines()]
        except FileNotFoundError:
            return []

    def until(self, what, n=1):
        end = time.monotonic() + 30
        while len(self.notes(what)) < n:
            assert time.monotonic() < end, f"no {what}"
            time.sleep(0.02)

    def go(self, what="go"):
        T.write(os.path.join(self.dir, what))

    @property
    def started(self):
        return [tuple(x) for x in self.notes("started")]


@pytest.fixture
def w(tmp_path):
    pytest.importorskip("tkinter")
    w = World(tmp_path)
    yield w
    for p in w.kids:
        if p.poll() is None:
            p.kill()
            p.communicate()


@pytest.mark.parametrize("ok", [True, False])
def test_the_progress_window_opens_discord_without_cinder_once(w, ok):
    p = w.first("--", LINK, press="stock", ok=ok)
    w.until("started")
    assert p.poll() is None and w.started == [(w.stock, [LINK])]    # right away, while the patcher works on
    w.go()
    w.done(p)
    assert w.started == [(w.stock, [LINK])] and not w.notes("boxes")        # no second Discord, no question
    if ok:      # what the patcher made is used by the next start
        w.done(w.start())
        assert w.started[-1] == (w.cinder, []) and len(w.notes("busy")) == 1


def test_a_second_start_says_so_and_opens_discord_without_cinder(w):
    p = w.first()
    assert w.done(w.start("--", LINK, press="stock")) == 0 and p.poll() is None
    assert w.notes("windows") == [["first"], ["front"], ["second"]] and w.started == [(w.stock, [LINK])]
    w.go()
    w.done(p)
    assert w.started == [(w.stock, [LINK])] and not w.notes("boxes")


def test_the_link_of_the_busy_start_is_not_lost(w):
    p = w.first("--", LINK)
    w.done(w.start(press="stock"))
    w.go()
    w.done(p)
    assert w.started == [(w.stock, []), (w.stock, [LINK])]          # handed to the Discord that is open


def test_a_second_start_that_waits_gets_its_turn(w):
    p, second = w.first(), w.start("--", LINK)
    w.until("windows", 3)
    w.go()
    w.done(p, second)
    assert w.started == [(w.cinder, []), (w.cinder, [LINK])] and len(w.notes("busy")) == 1


def test_a_second_start_can_patch_when_the_first_was_killed(w):
    p, second = w.first(), w.start()
    w.until("windows", 3)
    p.kill()
    w.until("busy", 2)
    w.go()
    w.done(second)
    assert w.started == [(w.cinder, [])]


def test_closing_the_second_window_only_ends_that_start(w):
    p = w.first()
    assert w.done(w.start(press="close")) == 0 and w.started == []
    w.go()
    w.done(p)
    assert w.started == [(w.cinder, [])]


def test_stock_was_asked_for_so_nothing_is_asked(w):
    p = w.first()
    assert w.done(w.start("--stock")) == 0
    assert w.started == [(w.stock, [])] and w.notes("windows") == [["first"]]
    w.go()
    w.done(p)
    assert w.started == [(w.stock, [])]


def test_an_open_question_holds_nobody_up(w):
    """The first start asks what to do about a failed build; meanwhile a second one opens Discord."""
    p = w.first(ok=False, slow_answer=True, answer=cinder.IDYES)
    w.go()
    w.until("boxes")
    assert w.done(w.start(press="stock")) == 0
    w.go("answer")      # "Yes" to the old question: Discord is open already
    w.done(p)
    assert w.started == [(w.stock, [])] and len(w.notes("boxes")) == 1


def test_without_windows_a_box_asks(w):
    p = w.first()
    assert w.done(w.start(no_windows=True, answer=cinder.IDYES)) == 0
    assert "already getting Discord ready" in w.notes("boxes")[0][0] and w.started == [(w.stock, [])]
    w.go()
    w.done(p)


def test_the_watchers_build_shows_no_window(w):
    p, second = w.first(), w.start("--build-only")
    time.sleep(1.5)
    w.go()
    w.done(p, second)
    assert w.notes("windows") == [["first"]] and w.started == [(w.cinder, [])]


def test_a_strange_time_in_the_state_file_never_keeps_discord_from_opening(w):
    w.go()
    for n, at in enumerate((None, "x", 0, 9e12)):
        T.write(os.path.join(w.dir, "Cinder", "launcher-state.json"), json.dumps({"stock_at": at}))
        w.done(w.start())
        assert w.started == [(w.cinder, [])] * (n + 1)


if __name__ == "__main__":
    sys.exit(child(json.loads(sys.argv[1])))
