"""An update waits for a Cinder.exe that is still starting before it swaps the program's folder (launcher/updater.py starts_end).
Made-up processes and a made-up clock. The folders are real and empty but for one file each; nothing is deleted and nothing starts."""
import contextlib, inspect, os, sys
from types import SimpleNamespace

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder  # noqa: E402
import updater  # noqa: E402

START, OTHER = 4242, 77


class World:
    """app\\ and app.prev, a clock that only sleep() moves, and {pid: (path, when it ends)}."""
    def __init__(self, tmp_path):
        self.paths = updater.Paths(str(tmp_path / "Cinder"))
        self.now, self.procs, self.renames, self.asked = 1000.0, {OTHER: (r"C:\Windows\explorer.exe", None)}, [], 0
        self.armed = []     # (when the way back was written down)
        for d in (self.paths.app, self.paths.prev, os.path.join(self.paths.stage("0.15.0"), "app")):
            os.makedirs(d)
            self.write(d, os.path.basename(d) if d != self.paths.app else "old")

    @staticmethod
    def write(folder, text):
        with open(os.path.join(folder, "Cinder.exe"), "w") as f:
            f.write(text)

    def start(self, folder, secs=None, pid=START):
        self.procs[pid] = (os.path.join(folder, "Cinder.exe"), None if secs is None else self.now + secs)

    def running(self):
        self.asked += 1
        return {pid: p for pid, (p, end) in self.procs.items() if end is None or self.now < end}

    def sleep(self, secs):
        self.now += secs

    def rename(self, src, dst, tries=20):
        self.renames.append((os.path.basename(src), os.path.basename(dst), round(self.now - 1000, 1), os.path.isdir(self.paths.app)))
        os.replace(src, dst)

    def app(self):
        with open(os.path.join(self.paths.app, "Cinder.exe")) as f:
            return f.read()


@pytest.fixture
def w(tmp_path, monkeypatch):
    w = World(tmp_path)

    @contextlib.contextmanager
    def way_back(paths):
        w.armed.append(w.now)
        yield

    def copy(src, dst):
        w.sleep(3)      # (the clicks of these seconds are the ones that busy() never saw)
        os.mkdir(dst)
        w.write(dst, "new")

    def aside(paths, folder):
        if os.path.isdir(folder):
            os.replace(folder, folder + ".gone")
    for name, value in {"process_paths": w.running, "_rename": w.rename, "way_back": way_back, "_copy_tree": copy, "set_aside": aside,
                        "_set_aside_later": aside, "_discord_in": lambda d: None, "_log": lambda *a: None, "_warn": lambda *a: None,
                        "shutil": SimpleNamespace(rmtree=lambda *a, **k: None),
                        "time": SimpleNamespace(monotonic=lambda: w.now, sleep=w.sleep, time=lambda: w.now)}.items():
        monkeypatch.setattr(updater, name, value)
    return w


def back(w):
    """app\\ is the release that failed, app.prev the one from before."""
    w.write(w.paths.app, "new")
    w.write(w.paths.prev, "old")
    return updater.roll_back


def missing(w):
    """Cut off between the two renames."""
    os.replace(w.paths.app, w.paths.app + ".gone")
    w.write(w.paths.prev, "old")
    return updater.recover


def missing_back(w):
    """The same, when the way back itself finds it so."""
    missing(w)
    return updater.roll_back


def limit(way):
    """With app\\ missing, a click waits for it."""
    return updater.NO_APP_ENDS if way in (missing, missing_back) else updater.LAUNCHER_ENDS


def swap(w):
    return lambda paths, clicks=lambda: (): updater.swap_in(paths, "0.15.0", clicks=clicks)


WAYS = [(swap, "app", "new", 3.0), (back, "app", "old", 0.0), (back, "prev", "old", 0.0), (missing, "prev", "old", 0.0), (missing_back, "prev", "old", 0.0)]
ways = pytest.mark.parametrize("way,folder,ends_as,begins", WAYS, ids=["swap", "way back", "way back, from app.prev", "after a cut", "way back after a cut"])


@ways
def test_nobody_there_no_waiting(w, way, folder, ends_as, begins):
    do = way(w)
    assert do(w.paths) and w.app() == ends_as
    assert w.renames[0][2] == begins and w.asked == 1


@ways
def test_a_start_that_ends_in_time_is_waited_for(w, way, folder, ends_as, begins):
    do = way(w)
    w.start(getattr(w.paths, folder), begins + 1.5)
    assert do(w.paths) and w.app() == ends_as
    assert w.renames[0][2] == pytest.approx(begins + 1.5, abs=0.11)


@ways
def test_a_program_that_stays_holds_it_up_only_so_long(w, way, folder, ends_as, begins):
    do = way(w)
    w.start(getattr(w.paths, folder))
    assert do(w.paths) and w.app() == ends_as
    assert w.renames[0][2] == pytest.approx(begins + limit(way), abs=0.11)


@ways
def test_new_starts_all_the_time_dont_make_it_longer(w, way, folder, ends_as, begins, monkeypatch):
    do, pids = way(w), iter(range(5000, 9000))

    def sleep(secs):
        w.now += secs
        w.start(getattr(w.paths, folder), 0.3, next(pids))
    w.start(getattr(w.paths, folder), begins + 0.3)
    monkeypatch.setattr(updater.time, "sleep", sleep)
    assert do(w.paths) and w.app() == ends_as and w.renames[0][2] == pytest.approx(begins + limit(way), abs=0.11)


@ways
def test_a_click_that_only_waits_for_the_rename_is_not_waited_for(w, way, folder, ends_as, begins):
    do = way(w)
    w.start(getattr(w.paths, folder))
    assert do(w.paths, clicks=lambda: {START}) and w.app() == ends_as and w.renames[0][2] == begins


@ways
def test_another_start_next_to_that_click_is(w, way, folder, ends_as, begins):
    do = way(w)
    w.start(getattr(w.paths, folder))
    w.start(getattr(w.paths, folder), begins + 2, pid=4243)
    assert do(w.paths, clicks=lambda: {START}) and w.renames[0][2] == pytest.approx(begins + 2, abs=0.11)


@ways
@pytest.mark.parametrize("broken", ["processes", "clicks"])
def test_it_goes_on_when_it_cannot_look(w, way, folder, ends_as, begins, broken, monkeypatch):
    def fails(*a):
        raise (OSError if broken == "processes" else RuntimeError)("made up")
    do = way(w)
    w.start(getattr(w.paths, folder))
    if broken == "processes":
        monkeypatch.setattr(updater, "process_paths", fails)
    assert do(w.paths, clicks=fails if broken == "clicks" else lambda: ()) and w.app() == ends_as and w.renames[0][2] == begins


@ways
def test_nothing_waits_between_the_two_renames(w, way, folder, ends_as, begins):
    """app\\ is missing between them. The wait comes before the first, with app\\ in place, and with the entry for the next sign-in there."""
    do = way(w)
    w.start(w.paths.app)
    w.start(w.paths.prev, pid=4243)
    do(w.paths)
    if way not in (missing, missing_back):
        assert [r[:2] for r in w.renames][-1][1] == "app" and w.renames[0][2] == w.renames[1][2]
        assert w.renames[0][3] and w.armed == [1000 + begins]
    assert os.path.isdir(w.paths.app)


def test_its_own_process_and_other_folders_dont_count(w):
    w.start(w.paths.app, pid=os.getpid())
    w.start(w.paths.app + ".other", pid=1)
    w.start(os.path.join(w.paths.stage("0.15.0"), "app"), pid=2)
    updater.starts_end(w.paths.app, w.paths.prev)
    assert w.now == 1000


# ---- the pair: a click from app.prev waits for app\, and the update for the starts from app.prev

def test_the_click_waits_longer_than_the_update():
    """A release from before only_waits() doesn't say that it waits. The update then goes on first, and that click finds app\\."""
    assert updater.NO_APP_ENDS + 5 < inspect.signature(updater.leave_prev).parameters["wait"].default


@pytest.fixture
def click(tmp_path, monkeypatch):
    """This process as a Cinder.exe that was started from app.prev."""
    home = tmp_path / "Home"
    (home / "app.prev").mkdir(parents=True)
    exe = str(home / "app.prev" / "Cinder.exe")
    procs = {os.getpid(): exe}
    for on, name, value in ((cinder, "CINDER_HOME", str(home)), (cinder, "STATE_PATH", str(home / "launcher-state.json")), (cinder.buildinfo, "FROZEN", True),
                            (cinder.sys, "executable", exe), (updater, "process_paths", lambda: procs)):
        monkeypatch.setattr(on, name, value)
    if os.name != "nt":     # (launcher-state.json's lock is Windows' own. Nobody else has that file here)
        monkeypatch.setattr(cinder, "single_instance", lambda *a, **k: contextlib.nullcontext())
    return SimpleNamespace(procs=procs, a=SimpleNamespace(build_only=False, watch=False))


@pytest.mark.parametrize("how", ["taken over", "not taken over", "breaks"])
def test_a_click_from_app_prev_says_that_it_only_waits(click, monkeypatch, how):
    seen = []

    def leave(*a, **k):
        seen.append(cinder.waiting_clicks())
        if how == "breaks":
            raise OSError("made up")
        return how == "taken over"
    monkeypatch.setattr(updater, "leave_prev", leave)
    with pytest.raises(OSError) if how == "breaks" else contextlib.nullcontext():
        assert cinder.leave_prev(click.a, []) == (how == "taken over")
    assert seen == [{os.getpid()}] and cinder.waiting_clicks() == set() and "update_click" not in cinder.load_state()


def test_what_a_dead_click_left_behind_names_nobody(click):
    cinder.update_state(lambda st: st.__setitem__("update_click", os.getpid()))
    click.procs[os.getpid()] = r"C:\Windows\notepad.exe"      # (Windows gave its number to another program)
    assert cinder.waiting_clicks() == set()
    click.procs.clear()
    assert cinder.waiting_clicks() == set()
