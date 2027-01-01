"""Replace, and the regular Discord is open already (Cinder.exe asks whether to close it), and an install that was cut short.
Processes, windows and Discord are stand-ins; the only programs that are closed or ended are small windows of this
test's own. So this is fine on any PC."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib
import gc
import json
import subprocess
import sys
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "launcher"), str(ROOT / "patcher")]
import cinder  # noqa: E402
import updater  # noqa: E402

LINK = ["--url", "--", "discord://-/channels/1/2"]


@pytest.fixture
def pc(tmp_path, monkeypatch):
    """Replace, with the classic app open. answer: the button; closes: whether it closes when asked; ends: whether it can
    be ended."""
    own, builds = tmp_path / "Discord", tmp_path / "Cinder/builds"
    p = SimpleNamespace(home=tmp_path, classic=str(own / "app-1.0.9/Discord.exe"), stock=str(own / "phoenix-2.0.7/Discord.exe"),
                        cinder=str(builds / "phoenix-2.0.7/Discord.exe"), procs={}, answer=True, closes=True, ends=True, busy=False,
                        asked=[], closed=[], ended=[], started=[], window=False, boxes=[], shown=[], launched=[], elsewhere=())
    p.procs = {11: p.classic, 12: p.classic}
    p.args = ["--source", str(own), "--out", str(builds)]
    (own / "phoenix-2.0.7").mkdir(parents=True)
    Path(p.stock).write_text("")
    (tmp_path / "install.json").write_text('{"mode": "Replace"}')

    @contextlib.contextmanager
    def lock(path, timeout=900):
        if p.busy and path.endswith("waiting.lock"):
            raise TimeoutError(path)
        yield

    def ask(title, text, yes, no, obsolete):
        said = (title, text, yes, no)
        p.asked.append(said)
        return p.answer

    def close(pids):
        p.closed.append(pids)
        if p.closes:
            p.procs = {k: v for k, v in p.procs.items() if k not in pids}

    def end(pid, exe, born):
        p.ended.append((pid, exe, born))
        return bool(p.ends and p.procs.pop(pid, None))

    def launch(a):
        p.launched.append((a.was_open, a.discord_args))
        a.started = None
        return 0
    for name, value in {"CINDER_HOME": str(tmp_path), "RECORD_PATH": str(tmp_path / "install.json"), "CONFIG_PATH": str(tmp_path / "launcher.json"),
                        "STATE_PATH": str(tmp_path / "launcher-state.json"), "DISCORD_SOURCE": str(own), "CLOSE_SECS": 0, "UPDATER_SECS": 0, "end_process": end,
                        "session_of": lambda pid: 2 if pid in p.elsewhere else 1,
                        "use_channel": lambda ch: None, "setup_logging": lambda: None, "single_instance": lock, "ask_window": ask,
                        "ask_to_close": close, "to_front": lambda pids: pids == {11, 12} and p.window, "launch": launch, "check_before_start": lambda a: False, "installing_now": lambda a: False,
                        "start_detached": lambda exe, args=(): p.started.append((exe, list(args))),
                        "message_box": lambda text, *a, **k: p.boxes.append(text), "show_window": lambda title, **k: p.shown.append(title) or 1,
                        "with_window": lambda fn, *a: fn()}.items():
        monkeypatch.setattr(cinder, name, value)
    monkeypatch.setattr(updater, "process_paths", lambda **kw: dict(p.procs))
    monkeypatch.setattr(updater, "process_born", lambda pid: 1)
    p.run = lambda *extra, link=(): cinder.main([*p.args, *extra, *(["--", *link] if link else [])])
    p.state = lambda: json.loads((tmp_path / "launcher-state.json").read_text())
    return p


@pytest.mark.parametrize("link", [[], LINK])
@pytest.mark.parametrize("which", ["classic", "stock"])
def test_yes_closes_it_and_starts_as_always(pc, which, link):
    """was_open is only looked at afterwards, so an update that waits goes in too."""
    pc.procs = {11: getattr(pc, which)}
    assert pc.run(link=link) == 0
    assert pc.asked == [(cinder.REGULAR_TITLE, cinder.REGULAR_TEXT, "Open with Cinder", "Keep it open")]
    assert pc.closed == [{11}] and not pc.ended and pc.launched == [(False, link)] and not pc.started and not pc.boxes


def test_all_of_its_processes_are_asked_and_nobody_elses(pc):
    others = {21: str(pc.home / "DiscordPTB/app-1.0.9/DiscordPTB.exe"), 22: str(pc.home / "elsewhere/app-1.0.9/Discord.exe"),
              23: str(pc.home / "Discord2/app-1.0.9/Discord.exe"), 24: str(pc.home / "Discord/app-1.0.9/other.exe"), 25: str(pc.home / "Discord/Update.exe")}
    pc.procs.update(others)
    pc.run()
    assert pc.closed == [{11, 12}] and pc.procs == others


@pytest.mark.parametrize("window", [True, False])
@pytest.mark.parametrize("link", [[], LINK])
def test_no_brings_it_to_the_front(pc, link, window):
    """Its window, or its own exe when it has none (the tray) or there is a link."""
    pc.answer, pc.window = False, window
    assert pc.run(link=link) == 0
    assert not pc.ended and pc.started == ([] if window and not link else [(pc.classic, link)]) and not pc.closed and not pc.launched and not pc.boxes


@pytest.mark.parametrize("link", [[], LINK])
def test_one_that_does_not_close_is_ended(pc, link, caplog):
    """As with "minimize to tray". Only the processes that were open at the click."""
    pc.closes = False
    with caplog.at_level("INFO", "cinder"):
        assert pc.run(link=link) == 0
    assert pc.closed == [{11, 12}] and pc.ended == [(11, pc.classic, 1), (12, pc.classic, 1)]
    assert pc.launched == [(False, link)] and not pc.boxes and not pc.started
    assert "Cinder ended it" in caplog.text and "chose to open it with Cinder" in caplog.text


@pytest.mark.parametrize("which", ["app-1.0.9/updater_bootstrap.exe", "Update.exe"])
def test_nothing_is_ended_while_its_updater_runs(pc, which):
    pc.closes = False
    pc.procs[14] = str(pc.home / "Discord" / which)
    pc.run()
    assert not pc.ended and not pc.launched and "still open" in pc.boxes[0]


def test_it_is_ended_once_its_updater_is_done(pc, monkeypatch):
    """Another Discord's updater doesn't matter."""
    pc.closes = False
    pc.procs.update({14: str(pc.home / "Discord/Update.exe"), 15: str(pc.home / "DiscordPTB/Update.exe")})
    monkeypatch.setattr(cinder, "UPDATER_SECS", 30)
    monkeypatch.setattr(cinder.time, "sleep", lambda secs: pc.procs.pop(14, None))
    pc.run()
    assert [e[0] for e in pc.ended] == [11, 12] and len(pc.launched) == 1 and set(pc.procs) == {15}


def test_one_that_was_opened_after_the_click_is_not_ended(pc, monkeypatch):
    pc.closes = False
    monkeypatch.setattr(cinder, "ask_to_close", lambda pids: pc.procs.update({16: pc.classic}))
    pc.run()
    assert [e[0] for e in pc.ended] == [11, 12] and not pc.launched and "still open" in pc.boxes[0]


def test_one_in_another_session_is_left_alone(pc):
    pc.elsewhere, pc.closes = (12,), False
    pc.run()
    assert pc.closed == [{11}] and [e[0] for e in pc.ended] == [11] and len(pc.launched) == 1


@pytest.mark.parametrize("link", [[], LINK])
def test_one_that_cannot_be_ended_is_left_alone(pc, link):
    pc.closes = pc.ends = False
    assert pc.run(link=link) == 0
    assert not pc.launched and "still open" in pc.boxes[0] and pc.started == ([(pc.classic, link)] if link else [])


@pytest.mark.parametrize("answer", [True, False])
def test_it_was_closed_by_hand_while_the_question_was_there(pc, monkeypatch, answer):
    monkeypatch.setattr(cinder, "ask_window", lambda *a: pc.procs.clear() or answer)
    pc.run(link=LINK)
    assert not pc.closed and not pc.started and pc.launched == ([(False, LINK)] if answer else [])


def test_one_that_closes_at_the_last_moment_is_not_missed(pc, monkeypatch):
    monkeypatch.setattr(cinder, "close_regular", lambda a: pc.procs.clear() or False)
    pc.run(link=LINK)
    assert pc.launched == [(False, LINK)] and not pc.boxes and not pc.started


def test_a_second_click_shows_the_question_and_leaves_its_link(pc):
    pc.busy = True
    pc.run(link=LINK)
    assert pc.shown == [cinder.REGULAR_TITLE] and not pc.asked and not pc.launched and pc.state()["links"][0][1] == LINK
    pc.busy, pc.answer = False, False       # the first one's answer
    pc.run()
    assert pc.started == [(pc.classic, LINK)] and "links" not in pc.state()


@pytest.mark.parametrize("why", ["--stock", "--gate-only", "--build-only", "Alongside", "no record", "paused", "not open", "Cinder's is open",
                                 "Cinder started it", "Cinder's download"])
def test_when_nobody_is_asked(pc, monkeypatch, why):
    if why == "Alongside":
        Path(cinder.RECORD_PATH).write_text('{"mode": "Alongside"}')
    elif why == "no record":
        Path(cinder.RECORD_PATH).unlink()
    elif why == "paused":
        Path(cinder.CONFIG_PATH).write_text('{"paused": "2.0.7"}')
    elif why == "not open":
        pc.procs = {}
    elif why == "Cinder's is open":
        pc.procs[13] = pc.cinder
    elif why == "Cinder started it":
        pc.procs = {11: pc.stock}
        Path(cinder.STATE_PATH).write_text('{"stock_started": {"pid": 11, "born": 1}}')
    elif why == "Cinder's download":
        pc.procs = {11: pc.stock}
        (pc.home / "Discord/.cinder-phoenix").write_text("")
    pc.run(*([why] if why.startswith("--") else []))
    assert not pc.asked and not pc.closed and len(pc.launched) == 1


def test_the_regular_one_beside_a_stock_one_of_cinders_counts(pc):
    pc.procs[13] = pc.stock
    Path(cinder.STATE_PATH).write_text('{"stock_started": {"pid": 13, "born": 1}}')
    a = SimpleNamespace(source=str(pc.home / "Discord"), out=pc.args[3])
    assert set(cinder.regular_procs(a)) == {11, 12}


@pytest.mark.parametrize("ends, open_, state, counts", [(None, False, "applying", True), (None, True, "applying", True), (0, True, "applying", False),
                                                        (0, False, "applying", False), (None, False, "idle", False)])
def test_only_a_discord_that_runs_itself_finishes_an_install(pc, monkeypatch, ends, open_, state, counts):
    waited = []

    def wait(timeout):
        waited.append(timeout)
        if ends is None:
            raise cinder.subprocess.TimeoutExpired("Discord", timeout)
        return ends
    monkeypatch.setattr(updater, "load_state", lambda paths: {"state": state})
    pc.procs = {}
    a = SimpleNamespace(source=str(pc.home / "Discord"), out=pc.args[3], was_open=open_, started=(SimpleNamespace(wait=wait),))
    assert cinder.finishes_install(a) == counts
    assert waited == ([] if state == "idle" else [cinder.HANDOVER_SECS if open_ else 0])


def test_stale_question_continues_the_click_without_closing_anything(pc, monkeypatch):
    def ask(title, text, yes, no, obsolete):
        assert not obsolete()
        pc.procs.clear()
        assert obsolete()
        return None

    monkeypatch.setattr(cinder, "ask_window", ask)
    assert pc.run(link=LINK) == 0
    assert pc.launched == [(False, LINK)] and not pc.closed and not pc.ended


def test_stale_question_stays_if_the_process_list_is_unavailable(pc, monkeypatch):
    def unavailable(**kw):
        raise OSError("process list unavailable")

    def ask(title, text, yes, no, obsolete):
        with monkeypatch.context() as m:
            m.setattr(updater, "process_paths", unavailable)
            assert not obsolete()
        return False

    monkeypatch.setattr(cinder, "ask_window", ask)
    assert pc.run(link=LINK) == 0
    assert pc.started and not pc.launched and not pc.closed and not pc.ended


def test_stale_question_dismisses_itself(monkeypatch):
    callbacks, closed = [], []
    def tick(buttons, root):
        callbacks.pop()()
        assert not closed
        callbacks.pop()()
        assert closed == [True] and not callbacks

    Tk.made, Tk.focus, Tk.does = [], [], staticmethod(tick)
    monkeypatch.setattr(Tk, "after", lambda self, delay, fn: callbacks.append(fn), raising=False)
    monkeypatch.setattr(Tk, "destroy", lambda self: closed.append(True), raising=False)
    monkeypatch.setitem(sys.modules, "tkinter", SimpleNamespace(Tk=Tk, Label=Tk, Frame=Tk, Button=Tk))
    assert cinder.ask_window("title", "text", "Yes", "No", iter([False, True]).__next__) is None


def test_a_window_that_goes_wrong_is_no_yes(monkeypatch):
    def broken(b, root):
        b["Yes"].kw["command"]()
        raise RuntimeError("boom")
    Tk.made, Tk.focus, Tk.does = [], [], staticmethod(broken)
    monkeypatch.setitem(sys.modules, "tkinter", SimpleNamespace(Tk=Tk, Label=Tk, Frame=Tk, Button=Tk))
    assert cinder.ask_window("title", "text", "Yes", "No") is False


class Tk:
    """A window without a screen. does: what the user does in it."""
    made: list = []
    focus: list = []
    does: Any = None

    def __init__(self, parent=None, **kw):
        self.kw, self.binds = kw, {}
        Tk.made.append(self)

    def bind(self, key, fn):
        self.binds[key] = fn

    def protocol(self, name, fn):
        self.binds["X"] = fn

    def mainloop(self):
        Tk.does({w.kw["text"]: w for w in Tk.made if "command" in w.kw}, self)

    def __getattr__(self, name):
        if name.startswith("winfo"):
            return lambda: 100
        return lambda *a, **k: Tk.focus.append(self.kw["text"]) if name == "focus_force" else None


@pytest.mark.parametrize("does, answer", [(lambda b, root: b["Yes"].kw["command"](), True), (lambda b, root: b["No"].kw["command"](), False),
                                          (lambda b, root: b["Yes"].binds["<Return>"](None), True), (lambda b, root: b["No"].binds["<Return>"](None), False),
                                          (lambda b, root: b[Tk.focus[-1]].binds["<Return>"](None), False),   # Enter, and nothing chosen before
                                          (lambda b, root: b[Tk.focus[-1]].kw["command"](), False),           # Space, the same
                                          (lambda b, root: root.binds["X"](), False), (lambda b, root: root.binds["<Escape>"](None), False)])
def test_the_question(monkeypatch, does, answer):
    Tk.made, Tk.focus, Tk.does = [], [], staticmethod(does)
    monkeypatch.setitem(sys.modules, "tkinter", SimpleNamespace(Tk=Tk, Label=Tk, Frame=Tk, Button=Tk))
    assert cinder.ask_window("title", "text", "Yes", "No") is answer and Tk.focus == ["No"]


def test_without_a_window_of_its_own_enter_is_no_too(monkeypatch):
    boxes = []
    monkeypatch.setitem(sys.modules, "tkinter", None)
    monkeypatch.setattr(cinder, "message_box", lambda text, flags: boxes.append(flags) or 7)
    assert cinder.ask_window("title", "text", "Yes", "No") is False and boxes[0] & cinder.MB_DEFBUTTON2


def test_a_windows_remains_are_freed_on_the_thread_that_had_it(pc, monkeypatch):
    """Tcl ends the process when that happens on the patcher's thread."""
    monkeypatch.undo()
    freed, go = [], threading.Event()

    class Window:
        def __init__(self):
            self.me = self      # (only gc frees it)

        def __del__(self):
            freed.append(threading.current_thread())

    def progress(title, text, fn, **kw):
        Window()
        go.set()
        fn()
    monkeypatch.setattr(cinder, "with_progress", progress)
    gc.disable()
    try:
        cinder.with_window(lambda: go.wait(30), "title", "text", 0)
        assert freed == [threading.current_thread()]
    finally:
        gc.enable()


WINDOW = """
import sys, tkinter
root = tkinter.Tk()
root.geometry("200x80+-4000+-4000")
root.protocol("WM_DELETE_WINDOW", root.destroy if sys.argv[1] == "closes" else lambda: None)
root.update()
print("ready", flush=True)
root.after(60000, root.destroy)
root.mainloop()
"""


@pytest.fixture
def child():
    """A small window in a process of this test's own."""
    made = []

    def start(how):
        made.append(subprocess.Popen([sys.executable, "-c", WINDOW, how], stdout=subprocess.PIPE, text=True))
        assert made[0].stdout.readline().strip() == "ready"
        return made[0]
    yield start
    for p in made:
        p.kill()
        p.communicate()


@pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
@pytest.mark.parametrize("how", ["closes", "stays"])
def test_a_real_window_is_asked(child, how):
    p = child(how)
    assert cinder.to_front({p.pid}) and not cinder.to_front({0})
    cinder.ask_to_close({p.pid})
    if how == "closes":
        assert p.wait(timeout=30) == 0
    else:
        with pytest.raises(subprocess.TimeoutExpired):
            p.wait(timeout=2)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
def test_only_the_process_that_was_meant_is_ended(child, monkeypatch):
    p = child("stays")
    exe, born = updater.process_paths()[p.pid], updater.process_born(p.pid)
    assert born is not None
    assert not cinder.end_process(p.pid, exe + "x", born)       # its id is another program's by now
    assert not cinder.end_process(p.pid, exe, born - 1)         # or another run's of the same program
    with monkeypatch.context() as m:
        m.setattr(cinder, "same_user", lambda h: False)
        assert not cinder.end_process(p.pid, exe, born)
    with monkeypatch.context() as m:
        m.setattr(cinder, "session_of", lambda pid: pid)
        assert not cinder.end_process(p.pid, exe, born)
    assert p.poll() is None
    assert cinder.end_process(p.pid, exe, born) and p.wait(timeout=30) == 0
    assert not cinder.end_process(p.pid, exe, born)


def test_startup_skips_unrelated_programs(monkeypatch):
    paths = {i: f"apps/program{i}.exe" for i in range(500)}
    paths[501] = "Discord/app-1.0.9/Discord.exe"
    monkeypatch.setattr(updater, "process_paths", lambda: paths)
    monkeypatch.setattr(cinder, "regular_roots", lambda a: {"discord", "Discord"})
    monkeypatch.setattr(cinder, "session_of", lambda pid: 1)
    monkeypatch.setattr(cinder, "load_state", lambda: {})
    looked = []
    with monkeypatch.context() as m:
        m.setattr(cinder.os.path, "realpath", lambda p: looked.append(p) or p)
        found = cinder.regular_procs(None)
    assert found == {501: paths[501]}
    assert looked == [paths[501]]


@pytest.mark.parametrize("gone", [False, True])
def test_startup_state_only_written_after_cleanup(monkeypatch, gone):
    saved = []
    st = {"failed": {"old": {}} if gone else {}, "crashes": {}}
    monkeypatch.setattr(cinder, "single_instance", lambda *args, **kw: contextlib.nullcontext())
    monkeypatch.setattr(cinder, "_read_json", lambda path: (st, True))
    monkeypatch.setattr(cinder, "save_state", lambda data, path: saved.append(data))
    with monkeypatch.context() as m:
        m.setattr(cinder.os.path, "isdir", lambda path: False)
        cinder.update_state(cinder.tidy_state, "test.json")
    assert st["failed"] == {}
    assert len(saved) == int(gone)


def test_cold_replace_uses_one_initial_process_list(pc, monkeypatch):
    queries = []

    def processes(**kw):
        queries.append(kw)
        return {i: f"apps/program{i}.exe" for i in range(500)}

    monkeypatch.setattr(updater, "process_paths", processes)
    assert pc.run() == 0
    assert queries == [{"strict": True}]
    assert pc.launched == [(False, [])] and not pc.asked


@pytest.mark.parametrize("first", ["empty", "partial", "candidate"])
def test_uncertain_or_busy_starts_look_again(pc, monkeypatch, first):
    queries = []

    def processes(**kw):
        queries.append(kw)
        if len(queries) == 1:
            if first == "partial":
                raise OSError("process list may be incomplete")
            return {} if first == "empty" else {11: pc.cinder}
        if first == "partial" and len(queries) == 2:
            return {17: "apps/other.exe"}
        return {11: pc.cinder}

    monkeypatch.setattr(updater, "process_paths", processes)
    assert pc.run() == 0
    assert len(queries) >= 2 and pc.launched == [(True, [])] and not pc.asked


def test_discord_can_appear_after_the_first_list(pc, monkeypatch):
    pc.procs = {17: "apps/other.exe"}
    observed = []

    def launch(a):
        pc.procs[18] = pc.cinder
        observed.append((a.was_open, cinder.opened_meanwhile(a)))
        a.started = None
        return 0

    monkeypatch.setattr(cinder, "launch", launch)
    assert pc.run() == 0
    assert observed == [(False, True)] and not pc.started and not pc.asked
