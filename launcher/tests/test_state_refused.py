"""launcher-state.json and launcher.json when Windows refuses to have them read: for a moment, because another program is
just putting a new file there, or the whole time. An empty file must not be taken from that, and above all not saved: the
settings may say that Cinder is paused for this Discord."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib
import json
import os
import sys
import threading
import time

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cinder  # noqa: E402
import test_launcher as T  # noqa: E402

KEPT = {"failed": {}, "crashes": {"a|b": {"count": 2}}, "links": [[1.0, ["discord://-/channels/1/2"]]], "shortcuts": {"a.lnk": "1"}}


@pytest.fixture
def state(tmp_path, monkeypatch):
    path = tmp_path / "launcher-state.json"
    path.write_text(json.dumps(KEPT), encoding="utf-8")
    monkeypatch.setattr(cinder, "STATE_PATH", str(path))
    monkeypatch.setattr(cinder, "_refused", set())
    if sys.platform != "win32":     # (the lock is Windows' own)
        monkeypatch.setattr(cinder, "single_instance", lambda *a, **k: contextlib.nullcontext())
    return path


@pytest.fixture
def refuse(state, monkeypatch):
    """refuse(n, error, file): the next n reads of it fail with that. Returns [how many reads there were, seconds slept]."""
    def start(n, error=PermissionError, file=state):
        seen = [0, 0.0]

        def opened(path, *a, **k):
            if str(path) == str(file) and "r" in (a[0] if a else "r"):
                seen[0] += 1
                if seen[0] <= n:
                    raise error(13, "made up")
            return open(path, *a, **k)
        for module in (cinder, cinder.updater):
            monkeypatch.setattr(module, "open", opened, raising=False)
        monkeypatch.setattr(cinder.time, "sleep", lambda s: seen.__setitem__(1, seen[1] + s))
        return seen
    return start


def saved(state):
    return json.loads(state.read_text(encoding="utf-8"))


def test_refused_for_a_moment(state, refuse):
    refuse(5)
    assert cinder.load_state() == KEPT
    refuse(5)
    cinder.update_state(lambda st: st.__setitem__("opened_at", 5))
    assert saved(state) == {**KEPT, "opened_at": 5}


@pytest.mark.parametrize("error", [PermissionError, OSError])
def test_refused_the_whole_time(state, refuse, error):
    """The start goes on with an empty state, and is not held up for a second at each look. The file stays as it is."""
    seen = refuse(10 ** 6, error)
    for _ in range(10):
        assert cinder.load_state() == {"failed": {}, "crashes": {}}
        assert cinder.update_state(lambda st: st["crashes"].setdefault("x", {"count": 1})["count"]) == 1
    assert saved(state) == KEPT and seen[1] <= 1
    refuse(0)
    cinder.update_state(lambda st: st.__setitem__("opened_at", 5))      # it can be read again
    assert saved(state) == {**KEPT, "opened_at": 5}
    refuse(5)
    assert cinder.load_state()["links"] == KEPT["links"]                # and is waited for again


@pytest.mark.parametrize("there", [None, b"", b"{", b"[]", b"\xff\xfe"])
def test_a_missing_or_malformed_one_is_replaced(state, there):
    if there is None:
        state.unlink()
    else:
        state.write_bytes(there)
    cinder.update_state(lambda st: st.__setitem__("opened_at", 5))
    assert saved(state) == {"failed": {}, "crashes": {}, "opened_at": 5}


@pytest.mark.skipif(sys.platform != "win32", reason="Windows refuses to open a file that another program doesn't share")
def test_windows_itself_refuses(state):
    import ctypes
    from ctypes import wintypes
    if sys.platform != "win32":     # (said again for pyright, which reads this as for Linux)
        return
    k32 = ctypes.WinDLL("kernel32")
    k32.CreateFileW.restype = wintypes.HANDLE
    k32.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    k32.CloseHandle.argtypes = [wintypes.HANDLE]
    held = k32.CreateFileW(str(state), 0x80000000, 0, None, 3, 0, None)     # GENERIC_READ, shared with nobody, OPEN_EXISTING
    assert held != wintypes.HANDLE(-1).value
    with pytest.raises(PermissionError):
        open(state).close()
    t = threading.Timer(0.3, k32.CloseHandle, [held])
    t.start()
    try:
        assert cinder.load_state() == KEPT
    finally:
        t.join()


@pytest.mark.skipif(sys.platform != "win32", reason="Windows refuses to open a file that is just being replaced")
def test_a_start_that_is_there_is_seen_while_others_write(state):
    """Else its clicks open the waiting window beside the one that Discord's slow start has."""
    cinder.update_state(lambda st: st.__setitem__("starting_at", time.time()))
    end = time.monotonic() + 3

    def write():
        while time.monotonic() < end:
            cinder.save_state(cinder.load_state())
    t = threading.Thread(target=write)
    t.start()
    seen = []
    while time.monotonic() < end:
        seen.append(cinder.starting_now())
    t.join()
    assert len(seen) > 100 and all(seen)


# ---------------------------------------------------------------- launcher.json

FOREVER = 10 ** 6


@pytest.fixture
def pc(tmp_path, monkeypatch, state):
    """A Discord without a build of Cinder's (test_launcher.py), and nothing of the real computer's."""
    e = T.Env(tmp_path / "pc")
    monkeypatch.setattr(cinder, "CINDER_HOME", str(tmp_path / "pc"))
    monkeypatch.setattr(cinder, "discord_procs", lambda a: {})
    return e


def ready(e, **how):
    T.make_build(e.build, e.src_dir, e.runtime, phash=cinder.buildinfo.patcher_hash(), **how)


def test_paused_and_refused_for_a_moment_is_still_paused(pc, refuse):
    pc.configure(paused="2.0.7")
    refuse(5, file=pc.config)
    assert pc.run() == 0
    assert pc.patcher_calls == [] and pc.started == [pc.stock] and "paused" in pc.boxes[0]


@pytest.mark.parametrize("cfg", [{"paused": "2.0.7"}, {"check_update": "install.ps1"}, {}])
@pytest.mark.parametrize("build", [None, "old"])
def test_refused_the_whole_time_nothing_is_patched(pc, refuse, cfg, build):
    pc.configure(**cfg)
    if build:
        ready(pc, patcher_sha256="another")
    refuse(FOREVER, file=pc.config)
    assert pc.run() == 0
    assert pc.patcher_calls == [] and pc.started == [pc.stock] and "could not read its settings" in pc.boxes[0]
    assert pc.run("--build-only") == cinder.updater.EXIT_IN_USE and pc.patcher_calls == [] and len(pc.started) == 1
    assert json.loads(open(pc.config).read()) == cfg


@pytest.mark.parametrize("access", [False, "auto"])
def test_refused_the_whole_time_a_build_that_is_ready_starts(pc, refuse, access):
    pc.configure(app_access=bool(access))
    ready(pc, app_access=access)
    refuse(FOREVER, file=pc.config)
    assert pc.run() == 0
    assert pc.patcher_calls == [] and pc.started == [pc.cinder] and pc.boxes == []


def test_refused_only_when_the_start_begins(pc, refuse):
    """The arguments' defaults come from the settings too. Once those can be read, they count."""
    pc.configure(app_access=True)
    ready(pc, patcher_sha256="another")
    refuse(20, file=pc.config)
    assert pc.run() == 0
    assert pc.patcher_calls == [("phoenix-2.0.7", "auto")] and pc.started == [pc.cinder] and not pc.last.unread


@pytest.fixture
def elsewhere(pc, tmp_path, monkeypatch):
    """That Discord is not in Discord's own folder, and only the settings say so. args(): a start's, without --source."""
    own = tmp_path / "own"
    monkeypatch.setattr(cinder, "DISCORD_SOURCE", str(own))
    monkeypatch.setattr(cinder, "CONFIG_PATH", pc.config)
    monkeypatch.setattr(cinder, "RECORD_PATH", str(tmp_path / "pc" / "install.json"))
    pc.configure(source=pc.source)
    pc.args = lambda *extra: cinder.parse_args(["--out", pc.out, "--runtime", pc.runtime, *extra])
    return own


def test_without_the_settings_the_installed_discord_is_found(pc, elsewhere, refuse):
    T.write(cinder.RECORD_PATH, json.dumps({"phoenix": pc.source}))
    T.make_install(str(elsewhere), "2.0.9")
    ready(pc)
    refuse(FOREVER, file=pc.config)
    assert pc.run() == 0
    assert pc.started == [pc.cinder] and pc.boxes == [] and pc.patcher_calls == []


@pytest.mark.parametrize("record", [None, {}, {"phoenix": 5}, {"phoenix": "C:\\nothing here"}, {"phoenix": "phoenix"},
                                    {"phoenix": "C:\\no\0path"}])
def test_without_the_settings_the_folder_is_never_one_without_discord(pc, elsewhere, refuse, tmp_path, record):
    downloaded = str(tmp_path / "pc" / "phoenix")
    if record is not None:
        T.write(cinder.RECORD_PATH, json.dumps(record))
    refuse(FOREVER, file=pc.config)
    assert pc.args().source == str(elsewhere)           # Discord's own
    T.make_install(downloaded, "2.0.7")
    assert pc.args().source == downloaded               # the one Cinder downloaded
    assert pc.args("--source", pc.source).source == pc.source


def test_the_folder_comes_from_the_settings_once_they_can_be_read(pc, elsewhere, refuse, monkeypatch):
    ready(pc)
    refuse(20, file=pc.config)
    assert pc.run() == 0                                # refused only when the start began
    assert pc.started == [pc.cinder] and pc.boxes == []


def test_the_watcher_reads_the_folder_again(pc, elsewhere, refuse, monkeypatch):
    class Done(BaseException):
        pass
    seen = []

    def idle(seconds, closes=None):
        seen.append(a.source)
        if len(seen) == 2:
            raise Done
        refuse(0, file=pc.config)
    monkeypatch.setattr(cinder, "take_links_back", lambda a, cfg: None)
    monkeypatch.setattr(cinder, "pick_build", lambda source, cfg: None)
    monkeypatch.setattr(cinder, "idle", idle)
    refuse(FOREVER, file=pc.config)
    a = pc.args("--watch")
    with pytest.raises(Done):
        cinder.watch(a)
    assert seen == [str(elsewhere), pc.source]


def test_a_change_of_the_settings_waits_and_never_guesses(pc, refuse, monkeypatch):
    monkeypatch.setattr(cinder, "CONFIG_PATH", pc.config)
    pc.configure(source="x")
    refuse(5, file=pc.config)
    cinder.pause("phoenix-2.0.7")
    assert json.loads(open(pc.config).read()) == {"source": "x", "paused": "2.0.7"}
    refuse(FOREVER, file=pc.config)
    with pytest.raises(OSError):
        cinder.pause("phoenix-2.0.8")
    assert json.loads(open(pc.config).read()) == {"source": "x", "paused": "2.0.7"}


@pytest.mark.parametrize("there", [None, b"{", b"[]"])
def test_missing_or_malformed_settings_are_as_before(pc, there):
    if there is not None:
        T.write(pc.config, there)
    assert pc.run() == 0
    assert pc.patcher_calls == [("phoenix-2.0.7", False)] and pc.started == [pc.cinder]


def test_no_check_before_the_start_without_the_settings(pc, refuse, monkeypatch):
    pc.configure(check_update="install.ps1")
    monkeypatch.setattr(cinder, "CONFIG_PATH", pc.config)
    refuse(FOREVER, file=pc.config)
    assert not cinder.check_before_start(pc.args())


def test_the_watcher_does_nothing_in_a_round_without_the_settings(pc, refuse, monkeypatch):
    class Done(BaseException):
        pass

    def idle(seconds, closes=None):
        raise Done
    pc.configure(paused="2.0.7")
    monkeypatch.setattr(cinder, "CONFIG_PATH", pc.config)
    for name in ("take_links_back", "check_build", "look_for_discord", "update_round", "run_check_update"):
        monkeypatch.setattr(cinder, name, lambda *a, **k: pytest.fail("something was done"))
    monkeypatch.setattr(cinder, "idle", idle)
    a = pc.args("--watch")
    refuse(FOREVER, file=pc.config)
    with pytest.raises(Done):
        cinder.watch(a)


def test_an_update_ends_the_pause_or_goes_back(pc, refuse):
    paths = cinder.updater.Paths(str(pc.config).rsplit(os.sep, 1)[0])
    listed = {"discord_builds": ["2.0.7"]}
    pc.configure(paused="2.0.7")
    refuse(FOREVER, file=paths.config)
    with pytest.raises(PermissionError):
        cinder.updater.unpause(paths, listed, {"applying": {}})
    refuse(5, file=paths.config)
    assert cinder.updater.unpause(paths, listed, {"applying": {}}) == "2.0.7"
    assert json.loads(open(pc.config).read()) == {"allowed": {"2.0.7": "list"}}
