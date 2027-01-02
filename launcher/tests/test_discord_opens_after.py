"""After an install or a way back that a click waited for, Discord opens; when Windows refuses that start again and again, a message says so.
Nothing real starts: the starts, the clock and the message are made up. The folders are the test's own, and nothing is deleted."""
import contextlib, os, sys
from types import SimpleNamespace

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder  # noqa: E402
import updater  # noqa: E402

WATCH, OPEN = ["--watch"], []


@pytest.fixture
def pc(tmp_path, monkeypatch):
    """An install that has just ended. refuse: which starts Windows refuses, by their arguments, and how often."""
    home = tmp_path / "Home"
    (home / "app").mkdir(parents=True)
    pc = SimpleNamespace(paths=updater.Paths(str(home)), started=[], refused=[], naps=[], boxes=[], logged=[], refuse={}, open=False, during=lambda: None)

    def start(exe, args=()):
        assert os.path.normcase(exe) == os.path.normcase(os.path.join(pc.paths.app, "Cinder.exe"))
        if pc.refuse.get(tuple(args), 0) > 0:
            pc.refuse[tuple(args)] -= 1
            pc.refused.append(list(args))
            raise PermissionError(13, "made up")
        pc.started.append(list(args))

    def box(text, flags, timeout=None):
        pc.boxes.append((text, flags, timeout))
        pc.during()
        return 1
    pc.start = start
    for on, name, value in ((cinder, "CINDER_HOME", str(home)), (cinder, "STATE_PATH", str(home / "launcher-state.json")), (cinder, "start_detached", start), (cinder, "message_box", box),
                            (cinder, "updater_paths", lambda a, build=None: pc.paths), (cinder, "with_window", lambda fn, *a, **k: fn()), (cinder, "single_instance", lambda *a, **k: contextlib.nullcontext()),
                            (updater, "wait_pid", lambda pid: None), (updater, "_apply", lambda *a: (0, pc.open)), (updater.time, "sleep", pc.naps.append),
                            (updater, "_warn", lambda text, *a: pc.logged.append(text % a)), (updater, "icons_back", lambda paths: [])):
        monkeypatch.setattr(on, name, value)
    return pc


def args(restart=True, **k):
    return SimpleNamespace(**{"apply_update": "2.0.0", "wait_pid": 1, "restart": restart, "discord_build": "2.0.7", "roll_back": False, "if_missing": False,
                              "log_details": "\n\nDetails: launcher.log", "discord_args": [], **k})


# an install; a way back at a click, and by then app\ is there again
both = pytest.mark.parametrize("how", [{}, {"if_missing": True}], ids=["install", "way back"])


def test_nothing_refused(pc):
    assert cinder.apply_update(args()) == 0
    assert pc.started == [WATCH, OPEN] and not pc.naps and not pc.boxes and not pc.logged


def test_a_watcher_that_is_refused_doesnt_keep_discord_closed(pc):
    pc.refuse[tuple(WATCH)] = 99
    assert cinder.apply_update(args()) == 0
    assert pc.started == [OPEN] and pc.refused == [WATCH] and not pc.naps and not pc.boxes and "to watch" in pc.logged[0]


@both
@pytest.mark.parametrize("times", [1, 3])
def test_a_refusal_that_passes_is_not_seen(pc, how, times):
    pc.refuse[tuple(OPEN)] = times
    assert cinder.apply_update(args(**how)) == 0
    assert pc.started.count(OPEN) == 1 and pc.naps == list(updater.START_AGAIN[:times]) and not pc.boxes


@both
def test_one_that_stays_is_said_once(pc, how):
    """A few seconds at most. The reason is for the log, and the message says what to do."""
    pc.refuse[tuple(OPEN)] = 99
    assert cinder.apply_update(args(**how)) == 0      # (the install itself went well)
    assert OPEN not in pc.started and len(pc.refused) == 4 and pc.naps == [0.5, 1, 2]
    assert pc.boxes == [("Discord didn't open. Please click its icon again.\n\nDetails: launcher.log", cinder.MB_OK | cinder.MB_ICONERROR, 600)]
    assert len(pc.logged) == 4 and all("Windows refused" in x and "PermissionError" in x and "made up" in x for x in pc.logged) and "try 4 of 4" in pc.logged[-1]


@both
def test_nobody_is_told_without_a_click(pc, how):
    """At a sign-in nobody asked for Discord."""
    pc.refuse.update({tuple(WATCH): 99, tuple(OPEN): 99})
    cinder.apply_update(args(restart=False, **how))
    assert OPEN not in pc.refused and not pc.boxes and not pc.naps


def test_a_click_during_the_install_is_told_too(pc, monkeypatch):
    pc.refuse[tuple(OPEN)] = 99

    def install(*a):
        cinder.update_state(lambda st: st.__setitem__("update_wish", 1.0))
        return 1, False
    monkeypatch.setattr(updater, "_apply", install)
    assert cinder.apply_update(args(restart=False)) == 1 and len(pc.boxes) == 1


def test_a_discord_that_is_open_is_left_alone(pc):
    pc.open = True
    assert cinder.apply_update(args()) == 0 and pc.started == [WATCH] and not pc.boxes


@pytest.mark.parametrize("times", [0, 99])
def test_an_error_of_the_install_itself_is_not_lost(pc, monkeypatch, times):
    """Discord opens all the same, or the message comes, and the caller gets the error."""
    pc.refuse[tuple(OPEN)] = times
    def install(*a):
        raise RuntimeError("made up")
    monkeypatch.setattr(updater, "_apply", install)
    with pytest.raises(RuntimeError):
        cinder.apply_update(args())
    assert pc.started == [WATCH, OPEN][:1 if times else 2] and len(pc.boxes) == (1 if times else 0)
    assert "applier_says" not in cinder.load_state()


@both
def test_a_click_while_the_message_is_open_doesnt_wait_for_it(pc, monkeypatch, how):
    """The message asks for a new click, and its program is still the copy that installs updates: that click must not wait for its end."""
    here, answers = str(pc.paths.home) + "/updates/2.0.0/app/Cinder.exe", []
    monkeypatch.setattr(cinder, "installers", lambda paths: ([os.getpid()], here))
    pc.during = lambda: answers.append((cinder.update_opens(args(), pc.paths), list(pc.naps)))
    pc.refuse[tuple(OPEN)] = 99
    cinder.apply_update(args(**how))
    assert answers == [(None, [0.5, 1, 2])]      # (no wait of its own)
    assert not {"applier", "applier_says", "update_wish"} & set(cinder.load_state())


def test_another_install_meanwhile_is_waited_for(pc, monkeypatch):
    """The message of an old one is still open, and a second one installs now: the click goes to that one."""
    cinder.update_state(lambda st: st.update(applier_says=11, applier=12, applier_at=cinder.time.time()))
    monkeypatch.setattr(cinder, "installers", lambda paths: ([11, 12], "it"))
    assert cinder.update_opens(args(), pc.paths) == "it" and cinder.load_state()["update_wish"] != "none"


FLAGS = "--start-minimized", "--start-inactive", "--start-inactive --start-minimized"     # Discord's older sign-in entry and the one of its new app


@pytest.mark.parametrize("flag", FLAGS)
@pytest.mark.parametrize("rc", [0, 1])
@pytest.mark.parametrize("later", ["none", "click", "link", "same", "open", "cancel"])
def test_minimized_start_through_an_update(pc, flag, monkeypatch, rc, later):
    """The first launch needs the flag. Sending it after opening a normal window is too late."""
    startup = flag.split()
    link = ["discord://-/channels/1"]
    now = cinder.time.time()
    # The previous launcher records this before handing over to the staged release.
    cinder.update_state(lambda st: st.update(update_start={"version": "2.0.0", "at": int(now)}))

    def install(*a):
        cinder.leave_link(args(discord_args=startup))
        if later == "cancel":
            cinder.update_state(lambda st: st.update(update_wish="none"))
        if later in ("click", "link", "same"):
            monkeypatch.setattr(cinder, "installers", lambda paths: ([os.getpid()], "Cinder.exe"))
            which = {"click": [], "link": link, "same": startup}[later]
            assert cinder.update_opens(args(discord_args=which), pc.paths)
        return rc, later == "open"

    monkeypatch.setattr(updater, "_apply", install)
    assert cinder.apply_update(args()) == rc
    expected = ["--", *startup] if later in ("none", "same") else OPEN
    assert pc.started == ([WATCH] if later in ("open", "cancel") else [WATCH, expected])
    assert cinder.take_links() == ([link] if later == "link" else [])
    assert not pc.boxes


@pytest.mark.parametrize("flag", FLAGS)
def test_minimized_click_while_the_watcher_installs(pc, flag, monkeypatch):
    """No requested restart. A sign-in entry arrives while the watcher installs."""
    startup = flag.split()
    pc.refuse[("--", *startup)] = 2
    monkeypatch.setattr(cinder, "installers", lambda paths: ([os.getpid()], "Cinder.exe"))

    def install(*a):
        assert cinder.update_opens(args(discord_args=startup), pc.paths)
        return 0, False
    monkeypatch.setattr(updater, "_apply", install)
    assert cinder.apply_update(args(restart=False)) == 0
    assert pc.started == [WATCH, ["--", *startup]]
    assert pc.refused == [["--", *startup]] * 2 and not pc.boxes and not cinder.take_links()


@pytest.mark.parametrize("other", [["discord://-/channels/1"], ["--start-minimized", "discord://-/channels/1"],
                                   ["--watch"], ["--start-minimized-extra"]])
def test_other_arguments_keep_using_the_normal_link_queue(pc, other):
    cinder.update_state(lambda st: st.update(update_start={"version": "2.0.0", "at": int(cinder.time.time())}))
    cinder.leave_link(args(discord_args=other))
    assert cinder.apply_update(args()) == 0
    assert pc.started == [WATCH, OPEN] and cinder.take_links() == [other]


@pytest.mark.parametrize("flag", FLAGS)
def test_an_old_minimized_request_does_not_change_this_restart(pc, flag):
    startup = flag.split()
    now = cinder.time.time()
    cinder.update_state(lambda st: st.update(update_start={"version": "2.0.0", "at": int(now)}, links=[[now - 60, startup]]))
    assert cinder.apply_update(args()) == 0
    assert pc.started == [WATCH, OPEN] and cinder.take_links() == [startup]


@pytest.mark.parametrize("flag", FLAGS)
@pytest.mark.parametrize("first", [True, False])
@pytest.mark.parametrize("user", [[], ["discord://-/channels/1"]])
@pytest.mark.parametrize("restart", [False, True])
def test_open_and_sign_in_in_either_order(pc, flag, monkeypatch, first, user, restart):
    """A delayed sign-in request cannot hide the window someone just asked for."""
    startup = flag.split()
    monkeypatch.setattr(cinder, "installers", lambda paths: ([os.getpid()], "Cinder.exe"))

    def install(*a):
        for argv in ([user, startup] if first else [startup, user]):
            assert cinder.update_opens(args(discord_args=argv), pc.paths)
        return 0, False

    monkeypatch.setattr(updater, "_apply", install)
    assert cinder.apply_update(args(restart=restart)) == 0
    assert pc.started == [WATCH, OPEN]
    assert cinder.take_links() == ([user] if user else [])
    assert not {"update_visible", "update_wish", "applier"} & cinder.load_state().keys()


@pytest.mark.parametrize("flag", FLAGS)
@pytest.mark.parametrize("original", ["bare", "startup", "legacy", "stale"])
def test_sign_in_after_the_initial_start(pc, flag, monkeypatch, original):
    startup = flag.split()
    a = args()
    mark = {"version": a.apply_update, "at": int(cinder.time.time())}
    if original in ("bare", "stale"):
        mark["visible_pid"] = a.wait_pid + int(original == "stale")
    cinder.update_state(lambda st: st.update(update_start=mark, update_visible=True))
    if original in ("startup", "stale"):
        cinder.leave_link(args(discord_args=startup))
    monkeypatch.setattr(cinder, "installers", lambda paths: ([os.getpid()], "Cinder.exe"))

    def install(*a):
        assert cinder.update_opens(args(discord_args=startup), pc.paths)
        return 0, False

    monkeypatch.setattr(updater, "_apply", install)
    assert cinder.apply_update(a) == 0
    expected = OPEN if original in ("bare", "legacy") else ["--", *startup]
    assert pc.started == [WATCH, expected] and not cinder.take_links()
    assert "update_visible" not in cinder.load_state()
