"""Replace, and the regular Discord is open already (Cinder.exe asks whether to close it), and an install that was cut short.
Processes, windows and Discord are stand-ins; the only program that is closed is a small window of this test's own. So this is
fine on any PC."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib
import gc
import json
import subprocess
import sys
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "launcher"), str(ROOT / "patcher")]
import cinder  # noqa: E402
import updater  # noqa: E402

LINK = ["--url", "--", "discord://-/channels/1/2"]


@pytest.fixture
def pc(tmp_path, monkeypatch):
    """Replace, with the classic app open. answer: the button; closes: whether it closes when asked."""
    own, builds = tmp_path / "Discord", tmp_path / "Cinder/builds"
    p = SimpleNamespace(home=tmp_path, classic=str(own / "app-1.0.9/Discord.exe"), stock=str(own / "phoenix-2.0.7/Discord.exe"),
                        cinder=str(builds / "phoenix-2.0.7/Discord.exe"), procs={}, answer=True, closes=True, busy=False,
                        asked=[], closed=[], started=[], window=False, boxes=[], shown=[], launched=[])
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

    def ask(*said):
        p.asked.append(said)
        return p.answer

    def close(pids):
        p.closed.append(pids)
        if p.closes:
            p.procs = {k: v for k, v in p.procs.items() if k not in pids}

    def launch(a):
        p.launched.append((a.was_open, a.discord_args))
        a.started = None
        return 0
    for name, value in {"CINDER_HOME": str(tmp_path), "RECORD_PATH": str(tmp_path / "install.json"), "CONFIG_PATH": str(tmp_path / "launcher.json"),
                        "STATE_PATH": str(tmp_path / "launcher-state.json"), "DISCORD_SOURCE": str(own), "CLOSE_SECS": 0,
                        "use_channel": lambda ch: None, "setup_logging": lambda: None, "single_instance": lock, "ask_window": ask,
                        "ask_to_close": close, "to_front": lambda pids: pids == {11, 12} and p.window, "launch": launch, "check_before_start": lambda a: False, "installing_now": lambda a: False,
                        "start_detached": lambda exe, args=(): p.started.append((exe, list(args))),
                        "message_box": lambda text, *a, **k: p.boxes.append(text), "show_window": lambda title, **k: p.shown.append(title) or 1,
                        "with_window": lambda fn, *a: fn()}.items():
        monkeypatch.setattr(cinder, name, value)
    monkeypatch.setattr(updater, "process_paths", lambda: dict(p.procs))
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
    assert pc.closed == [{11}] and pc.launched == [(False, link)] and not pc.started and not pc.boxes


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
    assert pc.started == ([] if window and not link else [(pc.classic, link)]) and not pc.closed and not pc.launched and not pc.boxes


@pytest.mark.parametrize("link", [[], LINK])
def test_one_that_does_not_close_is_left_alone(pc, link):
    pc.closes = False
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


class Tk:
    """A window without a screen. does: what the user does in it."""
    does = None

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
        return lambda *a, **k: Tk.focus.append(self.kw["text"]) if name == "focus_set" else None


@pytest.mark.parametrize("does, answer", [(lambda b, root: b["Yes"].kw["command"](), True), (lambda b, root: b["No"].kw["command"](), False),
                                          (lambda b, root: b["Yes"].binds["<Return>"](None), True), (lambda b, root: b["No"].binds["<Return>"](None), False),
                                          (lambda b, root: root.binds["X"](), False), (lambda b, root: root.binds["<Escape>"](None), False)])
def test_the_question(monkeypatch, does, answer):
    Tk.made, Tk.focus, Tk.does = [], [], staticmethod(does)
    monkeypatch.setitem(sys.modules, "tkinter", SimpleNamespace(Tk=Tk, Label=Tk, Frame=Tk, Button=Tk))
    assert cinder.ask_window("title", "text", "Yes", "No") is answer and Tk.focus == ["Yes"]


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


@pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
@pytest.mark.parametrize("how", ["closes", "stays"])
def test_a_real_window_is_asked_and_never_ended_by_force(how):
    p = subprocess.Popen([sys.executable, "-c", WINDOW, how], stdout=subprocess.PIPE, text=True)
    try:
        assert p.stdout.readline().strip() == "ready"
        assert cinder.to_front({p.pid}) and not cinder.to_front({0})
        cinder.ask_to_close({p.pid})
        if how == "closes":
            assert p.wait(timeout=30) == 0
        else:
            with pytest.raises(subprocess.TimeoutExpired):
                p.wait(timeout=2)
    finally:
        p.kill()
        p.communicate()
