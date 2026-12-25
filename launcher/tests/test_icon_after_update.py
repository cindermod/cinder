"""An icon that Windows changed to app.prev opens app again after each install and way back, and app.prev is deleted only once no icon may still open it.
Nothing real starts, and no real shortcut is looked at. The folders are the test's own."""
import contextlib, os, sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import shortcut  # noqa: E402
import updater  # noqa: E402

LEFT = [("Discord.lnk", "Access is denied")]


@pytest.fixture
def pc(tmp_path, monkeypatch):
    """did: what happened, in its order. left: what open_app_again gives back, or raises."""
    class PC:
        left, refuse, open = [], False, False
    pc = PC()
    pc.did, pc.logged, pc.paths = [], [], updater.Paths(str(tmp_path / "Home"))
    for folder in (pc.paths.app, pc.paths.prev, pc.paths.app + ".failed"):
        os.makedirs(folder)

    def icons(home):
        pc.did.append(f"icons, app there {os.path.isdir(pc.paths.app)}")
        assert home == pc.paths.home
        if isinstance(pc.left, Exception):
            raise pc.left
        return pc.left

    def start(exe, args=()):
        pc.did.append(" ".join(args) or "Discord")
        if pc.refuse:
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


def end(pc, way, **k):
    said = lambda: pc.did.append("message")
    if way == "app is there":
        return updater.put_back(pc.paths, "2.0.0", start=pc.start, restart=True, not_opened=said, **k)
    return updater.apply_update(pc.paths, "2.0.0", run=None, start=pc.start, restart=True, roll_back_only=way == "way back", not_opened=said, **k)


@ways
def test_the_icons_are_put_right_after_discord_was_started(pc, way):
    end(pc, way)
    assert pc.did == (["--watch"] if way != "app is there" else []) + ["Discord", ICONS] and not pc.logged


@ways
@pytest.mark.parametrize("left", [LEFT, OSError("made up"), RuntimeError("made up")])
def test_one_that_cant_be_put_right_is_only_logged(pc, way, left):
    pc.left = left
    assert end(pc, way) == (1 if way == "way back" else 0)
    assert pc.did[-2:] == ["Discord", ICONS] and len(pc.logged) == 1 and ("Discord.lnk" in pc.logged[0]) == (left is LEFT)


@ways
def test_the_message_about_discord_waits_for_them(pc, way):
    """It can be open for minutes, and it asks for a click on that icon."""
    pc.refuse = True
    end(pc, way)
    assert pc.did[-2:] == [ICONS, "message"]


def test_also_when_nobody_wanted_discord(pc):
    pc.open = True
    end(pc, "install")
    assert pc.did == ["--watch", ICONS]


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
