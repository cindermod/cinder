"""An icon that Windows changed to app.prev opens app again after each install and way back, and app.prev is deleted only once no icon may still open it.
Nothing real starts, and no real shortcut is looked at. The folders are the test's own."""
import contextlib, os, sys, threading
from types import SimpleNamespace

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder  # noqa: E402
import shortcut  # noqa: E402
import updater  # noqa: E402

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows only")     # (the updater, whose locks are Windows')
LEFT = [("Discord.lnk", "Access is denied")]


@pytest.fixture
def pc(tmp_path, monkeypatch):
    """did: what happened, in its order. left: what open_app_again gives back, or raises. during: while it looks."""
    class PC:
        did: list
        logged: list
        paths: updater.Paths
        start: object
        left, refuse, open, during = [], False, False, staticmethod(lambda: None)
    pc = PC()
    pc.did, pc.logged, pc.paths = [], [], updater.Paths(str(tmp_path / "Home"))
    for folder in (pc.paths.app, pc.paths.prev, pc.paths.app + ".failed"):
        os.makedirs(folder)

    def icons(home):
        pc.did.append(f"icons, app there {os.path.isdir(pc.paths.app)}")
        assert home == pc.paths.home
        pc.during()
        if isinstance(pc.left, Exception):
            raise pc.left
        return pc.left

    def start(exe, args=()):
        pc.did.append(" ".join(args) or "Discord")
        if pc.refuse and not args:
            raise PermissionError(13, "made up")
    pc.start = start
    for on, name, value in ((sys, "platform", "win32"), (shortcut, "open_app_again", icons), (updater, "_apply", lambda *a: (0, pc.open)), (updater, "_finish_rollback", lambda *a: 1),
                            (updater, "file_lock", lambda *a, **k: contextlib.nullcontext()), (updater, "busy", lambda *a, **k: False),
                            (updater.time, "sleep", lambda s: None), (updater, "_warn", lambda text, *a: pc.logged.append(text % a)),
                            (updater, "_set_aside_later", lambda paths, folder: pc.did.append("deletes " + os.path.basename(folder))),
                            (updater, "installed_build", lambda paths: "2.0.0"), (updater, "read_json", lambda path: {}),
                            (updater, "update_state", lambda paths, fn: fn({"confirm": True, "state": "idle", "last": {"result": "ok", "version": "2.0.0"}}))):
        monkeypatch.setattr(on, name, value)
    return pc


ICONS = "icons, app there True"
ways = pytest.mark.parametrize("way", ["install", "way back", "app is there"])


def end(pc, monkeypatch, way, window=lambda fn: fn(), box=lambda: None):
    """Cinder.exe --apply-update, as the copy in updates\\ runs it. window: what is around the install. box: while the message is open."""
    def with_window(fn, *a, **k):
        try:
            return window(fn)
        finally:
            pc.did.append("window gone")
    for name, value in (("CINDER_HOME", pc.paths.home), ("STATE_PATH", os.path.join(pc.paths.home, "launcher-state.json")), ("start_detached", pc.start), ("updater_paths", lambda a, build=None: pc.paths),
                        ("with_window", with_window), ("message_box", lambda *a, **k: (pc.did.append("message"), box())), ("installers", lambda paths: ([os.getpid()], "the copy"))):
        monkeypatch.setattr(cinder, name, value)
    monkeypatch.setattr(updater, "wait_pid", lambda pid: None)
    return cinder.apply_update(SimpleNamespace(apply_update="2.0.0", wait_pid=1, restart=True, discord_build="2.0.7", roll_back=way == "way back", if_missing=way == "app is there", log_details="", discord_args=[]))


@ways
def test_the_icons_are_put_right_after_everything_else(pc, monkeypatch, way):
    end(pc, monkeypatch, way)
    assert pc.did == (["--watch", "Discord", "window gone"] if way != "app is there" else ["Discord"]) + [ICONS] and not pc.logged


@ways
@pytest.mark.parametrize("left", [LEFT, OSError("made up"), RuntimeError("made up")])
def test_one_that_cant_be_put_right_is_only_logged(pc, monkeypatch, way, left):
    pc.left = left
    assert end(pc, monkeypatch, way) == (1 if way == "way back" else 0)
    assert pc.did[-1] == ICONS and "Discord" in pc.did and len(pc.logged) == 1 and ("Discord.lnk" in pc.logged[0]) == (left is LEFT)


@ways
def test_a_click_doesnt_wait_for_a_slow_desktop_folder(pc, monkeypatch, way):
    """The program that installs updates is still there then. A click asks it for Discord only while it still installs."""
    answers, looks = [], []
    monkeypatch.setattr(cinder.time, "sleep", looks.append)     # (between two looks at it)
    monkeypatch.setattr(updater, "LAUNCHER_ENDS", 0.3)

    def slow():
        monkeypatch.setattr(cinder, "with_window", lambda fn, *a, **k: fn())     # (the click's own, which only comes after a second)
        answers.append(cinder.update_opens(SimpleNamespace(discord_args=[]), pc.paths))
    pc.during = slow
    end(pc, monkeypatch, way)
    assert answers == [None] and not looks and pc.did[-1] == ICONS
    assert not {"applier", "applier_says", "update_wish"} & set(cinder.load_state())


@ways
def test_the_message_about_discord_doesnt_wait_for_them_nor_they_for_it(pc, monkeypatch, way):
    said, done = threading.Event(), threading.Event()
    pc.refuse = True
    pc.during = lambda: (pc.did.append(f"message there {said.wait(20)}"), done.set())
    end(pc, monkeypatch, way, box=lambda: (said.set(), pc.did.append(f"icons done {done.wait(20)}")))
    assert "message there True" in pc.did and "icons done True" in pc.did


def test_a_folder_that_hangs_doesnt_keep_the_program_forever(pc, monkeypatch):
    go, over = threading.Event(), []
    pc.during = lambda: (go.wait(5), over.append(True))
    monkeypatch.setattr(cinder, "SAYS_SECS", 0.05)
    try:
        assert end(pc, monkeypatch, "install") == 0 and not over and "applier_says" not in cinder.load_state()
    finally:
        go.set()


def test_also_after_an_install_that_ended_with_an_error(pc, monkeypatch):
    def install(*a):
        raise RuntimeError("made up")
    monkeypatch.setattr(updater, "_apply", install)
    with pytest.raises(RuntimeError):
        end(pc, monkeypatch, "install")
    assert pc.did == ["--watch", "Discord", "window gone", ICONS]


def test_also_when_nobody_wanted_discord(pc, monkeypatch):
    pc.open = True
    end(pc, monkeypatch, "install")
    assert pc.did == ["--watch", "window gone", ICONS]


def test_app_prev_goes_when_no_icon_opens_it(pc):
    assert updater.confirmed(pc.paths) and pc.did == [ICONS, "deletes app.prev", "deletes app.failed"]


@pytest.mark.parametrize("left", [LEFT, [("Discord.lnk", "can't be read: made up")], OSError("made up"), RuntimeError("made up")])
def test_app_prev_stays_while_an_icon_may_open_it(pc, left):
    pc.left = left
    assert updater.confirmed(pc.paths) and pc.did == [ICONS, "deletes app.failed"] and len(pc.logged) == 1


def test_an_icon_that_never_gets_right_blocks_no_update(tmp_path, monkeypatch):
    """A damaged file in one of the places is named each time. Each next update still goes in and replaces the app.prev that stayed."""
    paths = updater.Paths(str(tmp_path / "Home"))
    for on, name, value in ((sys, "platform", "win32"), (shortcut, "open_app_again", lambda home: [("Discord.lnk", "can't be read: made up")]),
                            (updater, "way_back", lambda paths: contextlib.nullcontext()), (updater, "starts_end", lambda *a, **k: None),
                            (updater, "_warn", lambda *a: None)):
        monkeypatch.setattr(on, name, value)

    def release(folder, version):
        os.makedirs(folder)
        for name, text in (("Cinder.exe", "Cinder " + version), ("version.txt", version), (updater.APP_LIST, "Cinder.exe\nversion.txt\n")):
            with open(os.path.join(folder, name), "w") as f:
                f.write(text)

    def cinder(folder):
        with open(os.path.join(folder, "Cinder.exe")) as f:
            return f.read()
    release(paths.app, "1.0.0")
    for old, new in (("1.0.0", "1.0.1"), ("1.0.1", "1.0.2"), ("1.0.2", "1.0.3")):
        release(os.path.join(paths.stage(new), "app"), new)
        assert updater.swap_in(paths, new)
        assert (cinder(paths.app), cinder(paths.prev)) == ("Cinder " + new, "Cinder " + old)
        updater.write_json(paths.record, {"version": new})
        updater.write_json(paths.state, {"schema": updater.SCHEMA, "confirm": True, "state": "idle", "last": {"result": "ok", "version": new}})
        assert updater.confirmed(paths) and cinder(paths.prev) == "Cinder " + old
    assert not os.path.exists(os.path.join(paths.home, updater.KEPT)) and "app.new" not in os.listdir(paths.home)


def test_not_on_linux(pc, monkeypatch):
    """Its package has updater.py without shortcut.py."""
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setitem(sys.modules, "shortcut", None)
    assert updater.icons_back(pc.paths) == [] and not pc.logged
