"""The Linux launcher's crash-at-start fallback, failed-scan memo and discord:// takeback
(docs/updater.md "When Cinder cannot run a Discord build"), in temp folders: linux.py's decisions
(--exited, scan_failed, --relink) everywhere, and the shell launcher itself with a stand-in Phoenix
on Linux (its stamp is `stat -L`'s, which only matches Python's there). Nothing of a real install is
touched and no notification is shown.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_crash.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib, io, json, os, shutil, signal, subprocess, sys, tempfile, time, types, unittest
from typing import Any
from unittest import mock

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402
import linux_crash  # noqa: E402

KEY = "100 1700000000 42|200 1700000000 43"   # a stamp as the shell launcher writes it


@contextlib.contextmanager
def temp_root():
    saved = dict(os.environ)
    with tempfile.TemporaryDirectory() as t:
        os.environ["HOME"] = os.environ["USERPROFILE"] = t
        os.environ.pop("XDG_DATA_HOME", None)
        os.environ.pop("XDG_CONFIG_HOME", None)
        root = os.path.join(t, "data")
        os.makedirs(root, mode=0o700)   # (a custom folder has to be private)
        os.environ["CINDER_DATA_DIR"] = root
        try:
            yield types.SimpleNamespace(home=t, root=root)
        finally:
            os.environ.clear()
            os.environ.update(saved)


def state(root) -> Any:
    try:
        return json.load(open(os.path.join(root, linux.STATE)))
    except OSError:
        return None


def told():
    calls = []
    return calls, lambda title, body: calls.append((title, body))


def test_exit_kinds():
    for rc in (128 + 11, 128 + 6, 128 + 7, 128 + 4, 128 + 8, 128 + 5, 128 + 31, 101):
        assert linux.exit_kind(rc) == "crash", rc
    for rc in (128 + 15, 128 + 9, 128 + 2, 128 + 1):
        assert linux.exit_kind(rc) == "killed", rc
    for rc in (0, 1, 3, 127, 128 + 13, 255):
        assert linux.exit_kind(rc) == "exit", rc


def test_what_a_start_leads_to():
    """linux_crash.decide as a table: how the start ended, the crashes in a row before it, plugins off, a new
    release on trial -> what to do and the count after it."""
    keep, fine, count, safe, stock, undo = (getattr(linux_crash, n) for n in ("KEEP", "FINE", "COUNT", "SAFE", "STOCK", "UNDO"))
    assert linux_crash.CRASH_LIMIT == 2
    for kind, before, plugins_off, trial, want in (
            # ended from outside: says nothing, whatever was before
            ("handed", 1, False, False, (keep, 1)), ("handed", 2, True, True, (keep, 2)),
            ("killed", 0, False, False, (keep, 0)), ("killed", 1, False, True, (keep, 1)), ("killed", 2, True, False, (keep, 2)),
            # it lasted, or ended by itself
            ("good", 0, False, False, (fine, 0)), ("good", 1, False, True, (fine, 0)), ("exit", 1, False, False, (fine, 0)),
            # ... with plugins off: with them on again, one crash is enough
            ("good", 2, True, False, (fine, 1)), ("exit", 2, True, False, (fine, 1)), ("good", 0, True, False, (fine, 0)),
            # crashes
            ("crash", 0, False, False, (count, 1)), ("crash", 1, False, False, (safe, 2)),
            ("crash", 2, True, False, (stock, 3)), ("crash", 0, True, False, (count, 1)), ("crash", 1, True, False, (stock, 2)),
            ("crash", 3, False, False, (safe, 4)),   # --safe after "without Cinder", then an ordinary start
            # ... of a release that has just gone in
            ("crash", 0, False, True, (count, 1)), ("crash", 1, False, True, (undo, 2)), ("crash", 1, True, True, (undo, 2))):
        got = linux_crash.decide(kind, before, safe=plugins_off, trial=trial)
        assert got == want, (kind, before, plugins_off, trial, got)


def test_two_crashes_turn_plugins_off_and_a_third_turns_cinder_off():
    with temp_root() as h:
        calls, tell = told()
        assert linux.exited(h.root, KEY, 139, 3, tell) == 0
        assert state(h.root)["crashes"][KEY]["count"] == 1 and linux.read_stock(h.root) is None and not calls
        assert linux.exited(h.root, KEY, 134, 5, tell) == linux.EXIT_SAFE
        assert linux.read_stock(h.root) is None and len(calls) == 1 and "plugins and themes are off this time" in calls[0][0], calls
        assert "closed 2 times right after starting with Cinder" in calls[0][1] and "turn off" in calls[0][1]
        assert linux.exited(h.root, KEY, 134, 5, tell, safe=True) == linux.EXIT_STOCK
        key, why = linux.read_stock(h.root)
        assert key == KEY and "closed 3 times right after starting with Cinder, also with plugins off" in why, why
        assert len(calls) == 2 and f"To try now: run {linux.cinder_command()} --retry (or right-click its icon" in calls[1][1], calls
        # the launcher says it once: told is fresh, so its next start does not notify again
        assert os.path.isfile(os.path.join(h.root, "runtime", "told"))


def test_a_full_disk_still_gets_the_start_that_follows_a_crash():
    """What is counted can't be written: the start after this one is the right one all the same."""
    def full(*_, **__):
        raise OSError(28, "No space left on device")
    with temp_root() as h:
        calls, tell = told()
        linux.save_state(h.root, {"crashes": {KEY: {"count": 1}}})
        saved = linux.save_state, linux.write_stock
        linux.save_state = linux.write_stock = full
        try:
            assert linux.exited(h.root, KEY, 139, 3, tell) == linux.EXIT_SAFE
            assert linux.exited(h.root, KEY, 139, 3, tell, safe=True) == linux.EXIT_STOCK and len(calls) == 2
        finally:
            linux.save_state, linux.write_stock = saved


def test_a_first_crash_that_can_not_be_noted_counts_as_the_last_one():
    def full(*_, **__):
        raise OSError(28, "No space left on device")
    with temp_root() as h, mock.patch.object(linux, "save_state", full), mock.patch.object(linux, "write_stock", full):
        calls, tell = told()
        assert linux.exited(h.root, KEY, 139, 3, tell) == linux.EXIT_SAFE
        assert linux.exited(h.root, KEY, 139, 3, tell, safe=True) == linux.EXIT_STOCK and len(calls) == 2


def test_a_start_that_lasts_or_ends_plainly_clears_the_count():
    for rc, secs in ((139, linux.CRASH_SECS), (0, 4), (1, 2), (3, 40), (143, linux.CRASH_SECS + 5)):
        with temp_root() as h:
            linux.exited(h.root, KEY, 139, 1, told()[1])
            assert linux.exited(h.root, KEY, rc, secs, told()[1]) == 0
            assert state(h.root) is None, (rc, secs)   # nothing left: the file goes


def test_a_kill_from_outside_leaves_the_count():
    with temp_root() as h:
        calls, tell = told()
        linux.exited(h.root, KEY, 139, 1, tell)
        for rc in (128 + 15, 128 + 9, 128 + 2, 128 + 1):
            assert linux.exited(h.root, KEY, rc, 4, tell) == 0
        assert state(h.root)["crashes"][KEY]["count"] == 1 and not calls
        assert linux.exited(h.root, KEY, 139, 1, tell) == linux.EXIT_SAFE   # still in a row


def test_a_second_click_does_not_end_a_row_of_crashes():
    """The second Discord hands over to the first one and ends well. Then the first one crashes, as before."""
    with temp_root() as h:
        said = []
        for rc, secs, safe in ((139, 8, False), (0, 1, False), (139, 8, False), (0, 1, False), (139, 8, True)):
            said.append(linux.exited(h.root, KEY, rc, secs, told()[1], safe=safe))
        assert said == [0, 0, linux.EXIT_SAFE, 0, linux.EXIT_STOCK], said
    import linux_update
    with temp_root() as h, mock.patch.object(linux_update, "take_back", lambda *a, **k: "1.0.0+abc"):
        on_trial(h.root)
        assert [linux.exited(h.root, KEY, rc, 2, told()[1]) for rc in (139, 0, 139)] == [0, 0, linux.EXIT_RELAUNCH]


@contextlib.contextmanager
def open_discord(h, lock="app.lock", ours=True):
    """A stand-in Discord that is open and holds this file. Not ours: another one than Cinder's install has."""
    exe = os.path.join(h.home, "discord" if ours else "discord-ptb")
    if not os.path.exists(exe):
        shutil.copy2(os.path.realpath("/bin/sh"), exe)
    linux.save_conf(h.root, {"phoenix": os.path.join(h.home, "discord")})
    with open(os.path.join(h.home, lock), "w") as f, subprocess.Popen([exe, "-c", "read line"], stdin=subprocess.PIPE, stdout=f) as p:
        try:
            yield p
        finally:
            p.kill()


@unittest.skipUnless(sys.platform == "linux", "it looks in /proc")
def test_a_slow_second_start_is_told_from_a_quick_quit():
    def after(h, secs):
        linux.save_state(h.root, {"crashes": {KEY: {"count": 1}}})
        assert linux.exited(h.root, KEY, 0, secs, told()[1]) == 0
        return bool(state(h.root))
    with temp_root() as h:
        with open_discord(h):
            time.sleep(2.5)   # it has been open for a moment
            assert after(h, 3)           # began after it: handed over
            assert not after(h, 30)      # began before it, as at a restart with Ctrl+R: that one ended by itself
        assert not after(h, 3)           # none is open: closed by the user
        with open_discord(h, lock="another"):   # a helper program of Discord's that is still there
            time.sleep(2.5)
            assert not after(h, 3)
        with open_discord(h, ours=False):   # Discord PTB, or a Discord without Cinder from somewhere else
            time.sleep(2.5)
            assert not after(h, 3)


@unittest.skipUnless(sys.platform == "linux", "it looks in /proc")
def test_a_slow_second_start_changes_nothing_with_plugins_off_or_on_trial():
    with temp_root() as h, open_discord(h):
        time.sleep(2.5)
        for safe, count in ((False, 1), (True, 2)):
            on_trial(h.root)
            linux.save_state(h.root, {**state(h.root), "crashes": {KEY: {"count": count}}})
            before = state(h.root)
            assert linux.exited(h.root, KEY, 0, 3, told()[1], safe=safe) == 0
            assert state(h.root) == before, (safe, state(h.root))


def test_after_a_start_with_plugins_off_one_crash_is_enough():
    with temp_root() as h:
        for rc in (139, 139):
            linux.exited(h.root, KEY, rc, 1, told()[1])
        assert linux.exited(h.root, KEY, 0, 30, told()[1], safe=True) == 0   # looked at, then closed
        assert state(h.root)["crashes"][KEY]["count"] == 1
        assert linux.exited(h.root, KEY, 139, 1, told()[1]) == linux.EXIT_SAFE
        linux.exited(h.root, KEY, 0, 30, told()[1], safe=True)
        assert linux.exited(h.root, KEY, 0, 30, told()[1]) == 0 and state(h.root) is None   # the plugin is off now
    with temp_root() as h:   # asked for (--safe) with nothing counted: nothing to remember
        assert linux.exited(h.root, KEY, 0, 30, told()[1], safe=True) == 0 and state(h.root) is None


TRIAL = {"key": KEY, "version": "1.1.0", "build": "1.1.0+def", "from": "1.0.0+abc"}


def on_trial(root, **more):
    linux.save_state(root, {"trial": {**TRIAL, **more}})


def test_a_new_release_is_on_trial_until_a_start_has_lasted():
    with temp_root() as h:
        for rc, secs, safe, still in ((0, 3, False, True), (143, 500, True, True), (143, 3, False, True), (139, 3, False, True),
                                      (0, linux.CRASH_SECS, True, True), (143, linux.CRASH_SECS, False, False)):
            on_trial(h.root)
            linux.exited(h.root, KEY, rc, secs, told()[1], safe=safe)
            assert bool((state(h.root) or {}).get("trial")) == still, (rc, secs, safe)
        on_trial(h.root)   # another Discord, or another Cinder: not its first starts any more
        linux.exited(h.root, "101 1700000001 44|200 1700000000 43", 139, 1, told()[1])
        assert "trial" not in state(h.root)
        on_trial(h.root)   # a scan that fails says nothing about it
        linux.scan_failed(h.root, KEY, "x")
        assert state(h.root)["trial"] == TRIAL


def test_the_first_crash_after_an_update_is_said_once():
    with temp_root() as h:
        calls, tell = told()
        on_trial(h.root)
        for rc in (0, 128 + 15, 128 + 9, 1):                                 # closed by the user, or from outside
            assert linux.exited(h.root, KEY, rc, 2, tell) == 0 and not calls, rc
        assert linux.exited(h.root, KEY, 139, 2, tell) == 0 and len(calls) == 1, calls
        assert calls[0][0] == "Discord closed right after Cinder's update" and "Open Discord again" in calls[0][1]
        linux.exited(h.root, KEY, 0, 20, tell)                                # closed, and one more that is the first of a row
        assert linux.exited(h.root, KEY, 139, 2, tell) == 0 and len(calls) == 1
        on_trial(h.root)                                                      # the next update
        assert linux.exited(h.root, KEY, 139, 2, tell) == 0 and len(calls) == 2
        # not for a patch map on trial, another Discord or a start without an update before it
        for trial in ({"trial": {"key": KEY, "map": "ab" * 32, "since": 1}}, {"trial": {**TRIAL, "key": "another"}}, {}):
            linux.save_state(h.root, trial)
            assert linux.exited(h.root, KEY, 139, 2, tell) == 0 and len(calls) == 2, trial


def test_a_release_that_cannot_be_taken_back_goes_on_with_plugins_off():
    import linux_update
    with temp_root() as h:
        asked, saved = [], linux_update.take_back
        linux_update.take_back = lambda *a, **k: asked.append(a[2:]) or None
        try:
            on_trial(h.root)
            assert linux.exited(h.root, KEY, 139, 1, told()[1]) == 0 and not asked
            assert linux.exited(h.root, KEY, 139, 1, told()[1]) == linux.EXIT_SAFE
            assert asked == [({**TRIAL, "told": True}, "Discord closed 2 times right after starting with it")]
            assert linux.exited(h.root, KEY, 139, 1, told()[1], safe=True) == linux.EXIT_STOCK and len(asked) == 2
            def fails(*a, **k):
                raise PermissionError("app.prev")
            on_trial(h.root)
            linux.exited(h.root, KEY, 139, 1, told()[1])
            linux_update.take_back = fails
            assert linux.exited(h.root, KEY, 139, 1, told()[1]) == linux.EXIT_SAFE   # still a Discord that opens
            linux_update.take_back = lambda *a, **k: "1.0.0+abc"
            assert linux.exited(h.root, KEY, 139, 1, told()[1]) == linux.EXIT_RELAUNCH and state(h.root) is None
        finally:
            linux_update.take_back = saved


def test_a_map_that_came_in_while_discord_ran_is_not_blamed_for_that_start():
    import linux_maps
    with temp_root() as h:
        dropped, saved = [], linux_maps.drop
        linux_maps.drop = lambda lx, root, which: dropped.append(which) or True
        try:
            now = int(time.time())
            new = {"key": KEY, "map": "ab" * 32, "since": now}
            linux.save_state(h.root, {"trial": new, "crashes": {KEY: {"count": 1}}})
            assert linux.exited(h.root, KEY, 139, 30, told()[1]) == linux.EXIT_SAFE and not dropped   # began before it
            linux.save_state(h.root, {"trial": new})
            linux.exited(h.root, KEY, 0, 5000, told()[1])
            assert state(h.root)["trial"] == new                              # nor does that start prove it good
            linux.save_state(h.root, {"trial": {**new, "since": now + 10**6}})   # the clock was set back: it isn't kept for ever
            linux.exited(h.root, KEY, 0, 5000, told()[1])
            assert state(h.root) is None
            linux.save_state(h.root, {"trial": {**new, "since": now - 60}, "crashes": {KEY: {"count": 1}}})
            assert linux.exited(h.root, KEY, 139, 5, told()[1]) == linux.EXIT_RELAUNCH and dropped == ["ab" * 32]
        finally:
            linux_maps.drop = saved


def test_a_new_discord_or_cinder_starts_counting_again():
    with temp_root() as h:
        linux.exited(h.root, KEY, 139, 1, told()[1])
        other = "101 1700000001 44|200 1700000000 43"
        assert linux.exited(h.root, other, 139, 1, told()[1]) == 0
        assert state(h.root)["crashes"] == {other: state(h.root)["crashes"][other]}
        assert state(h.root)["crashes"][other]["count"] == 1


def test_a_broken_state_file_reads_as_empty():
    with temp_root() as h:
        for text in ("{", "[]", '{"crashes": [1], "failed": {"k": {"count": "x"}}}', '{"crashes": {"k": 3}}',
                     '{"trial": 1}', '{"trial": {"key": "k", "version": "1.0.0"}}', '{"trial": {"key": "k", "map": "x", "since": "y"}}'):
            with open(os.path.join(h.root, linux.STATE), "w") as f:
                f.write(text)
            assert linux.load_state(h.root) == {"crashes": {}, "failed": {}}, text
            assert linux.exited(h.root, KEY, 139, 1, told()[1]) == 0


def test_a_scan_that_fails_in_itself_twice_is_remembered():
    with temp_root() as h:
        assert linux.scan_failed(h.root, KEY, "the scan failed (cinder-scan exited with 3)") == 1
        assert linux.read_stock(h.root) is None   # the next start scans again
        assert linux.scan_failed(h.root, KEY, "the scan failed (cinder-scan exited with 3)") == 2
        key, why = linux.read_stock(h.root)
        assert key == KEY and "cinder-scan exited with 3" in why
        assert linux.scan_failed(h.root, "another", "x") == 1   # another Discord build: counted anew
        assert list(state(h.root)["failed"]) == ["another"]


def test_a_start_with_cinder_clears_a_failed_scan():
    with temp_root() as h:
        linux.scan_failed(h.root, KEY, "the scan failed (cinder-scan exited with 3)")
        assert linux.exited(h.root, KEY, 0, 200, told()[1]) == 0
        assert state(h.root) is None   # so the launcher stops running linux.py after each exit


def test_scan_failed_still_exits_with_its_message():
    """For callers that do not remember it (install), ScanFailed is a plain exit with a message."""
    e = linux.ScanFailed("the scan took over 120 s and was stopped (cinder-scan hung)")
    assert isinstance(e, SystemExit) and e.code.startswith("cinder: the scan took over") and "without Cinder" in e.code


def test_scan_only_remembers_a_failed_scan_and_says_so():
    with temp_root() as h:
        saved = linux.choose_phoenix, linux.prepare, linux.stamp, sys.argv
        runtime = os.path.join(h.home, "libcinder.so")
        open(runtime, "w").close()

        def fail(*a, **k):
            raise linux.ScanFailed("the scan failed (cinder-scan exited with 3)")
        linux.choose_phoenix, linux.prepare, linux.stamp = (lambda arg, root: ("/x/discord", "test")), fail, (lambda p, r: KEY)
        try:
            for n in (1, 2):
                sys.argv = ["linux.py", "--scan-only", "--runtime", runtime]
                err = io.StringIO()
                with contextlib.redirect_stderr(err):
                    assert linux.main() == linux.EXIT_SCAN_FAILED
                assert "exited with 3); Discord starts without Cinder" in err.getvalue()
                assert ("remembered" in err.getvalue()) == (n == 2), err.getvalue()
            assert linux.read_stock(h.root)[0] == KEY
        finally:
            linux.choose_phoenix, linux.prepare, linux.stamp, sys.argv = saved


def test_exited_from_the_command_line():
    with temp_root() as h:
        saved, sent = sys.argv, []
        linux_notify = linux.notify
        linux.notify = lambda *a: sent.append(a)
        try:
            for want, *how in ((0,), (linux.EXIT_SAFE,), (linux.EXIT_STOCK, "crashed")):
                sys.argv = ["linux.py", "--exited", KEY, "139", "2", *how]
                with contextlib.redirect_stderr(io.StringIO()):
                    assert linux.main() == want
            sys.argv = ["linux.py", "--exited", KEY, "x", "2"]   # garbage from a hand-edited launcher: ignored
            assert linux.main() == 0
        finally:
            sys.argv, linux.notify = saved, linux_notify
        assert len(sent) == 2


def handler_home(h, desktop_id="com.discord.libdiscord"):
    conf = {"launcher": os.path.join(h.home, ".local", "bin", "cinder"), "desktop_id": desktop_id,
            "python": "python3", "cli": "/x/linux.py", "phoenix": "/x/discord", "runtime": "/x/libcinder.so"}
    linux.save_conf(h.root, conf)
    linux.write_launcher(conf, h.root)
    apps = linux.apps_dir()
    os.makedirs(apps, exist_ok=True)
    path = os.path.join(apps, f"{desktop_id}.url-handler.desktop")
    return conf, path


STOCK_HANDLER = "[Desktop Entry]\nType=Application\nName=Discord URL Handler\nExec=/opt/discord %u\n"


def test_relink_puts_cinders_handler_back_while_stock_discord_starts():
    with temp_root() as h:
        conf, path = handler_home(h)
        # (exec_path: quotes a path such as Windows' temporary folder)
        want = linux.URL_HANDLER.format(launcher=conf["launcher"], start=linux.linux_desktop.exec_path(conf["launcher"]), icon=conf["desktop_id"])

        def text():
            with open(path) as f:
                return f.read()

        with open(path, "w") as f:
            f.write(STOCK_HANDLER)
        t = [0.0]
        writes = []

        def sleep(s):   # stock Discord rewrites it once more, a few seconds in
            t[0] += s
            if t[0] == 4.0:
                with open(path, "w") as f:
                    f.write(STOCK_HANDLER)
            writes.append(text() == want)
        with contextlib.redirect_stderr(io.StringIO()) as err:
            assert linux.relink(h.root, secs=10, poll=2.0, sleep=sleep, clock=lambda: t[0]) == 0
        assert text() == want
        assert err.getvalue().count("pointed back") == 2, err.getvalue()
        assert t[0] == 10.0 and not os.path.exists(path + ".cinder")


def test_relink_does_nothing_without_menu_entries():
    with temp_root() as h:
        conf, path = handler_home(h, desktop_id="none")
        assert linux.relink(h.root, secs=0) == 0
        assert not os.listdir(linux.apps_dir())
    with temp_root() as h:   # not installed
        assert linux.relink(h.root, secs=0) == 0


def test_relink_ends_when_cinder_is_gone():
    """Its launcher or linux.json is gone, or that launcher is of a Cinder in another folder."""
    def another(h, conf):
        folder = os.path.join(h.home, "another")
        os.makedirs(folder)
        linux.save_conf(folder, conf)
        linux.write_launcher(conf, folder)
    for gone in (lambda h, conf: os.remove(conf["launcher"]), lambda h, conf: os.remove(os.path.join(h.root, "linux.json")), another):
        with temp_root() as h:
            conf, path = handler_home(h)
            naps = []

            def sleep(s):   # it runs already, and Discord without Cinder writes its own once more
                naps.append(s)
                gone(h, conf)
                with open(path, "w") as f:
                    f.write(STOCK_HANDLER)
            with contextlib.redirect_stderr(io.StringIO()):
                assert linux.relink(h.root, secs=100, sleep=sleep, clock=lambda: float(sum(naps))) == 0
            assert open(path).read() == STOCK_HANDLER and len(naps) == 1


def test_status_says_discord_starts_without_cinder():
    with temp_root() as h:
        ph, so = os.path.join(h.home, "discord"), os.path.join(h.home, "libcinder.so")
        for p in (ph, so):
            open(p, "w").close()
        linux.save_conf(h.root, {"phoenix": ph, "runtime": so, "version": "0.9.0"})
        linux.write_stock(h.root, linux.stamp(ph, so), "Discord closed 2 times right after starting with Cinder")
        saved = linux.phoenix_sha256, linux.phoenix_release, linux.phoenix_expired, linux.discord_running, linux.runtime_load_problem
        linux.phoenix_sha256, linux.phoenix_release = (lambda p, r: "0" * 64), (lambda p: "2.0.1")
        linux.phoenix_expired, linux.discord_running, linux.runtime_load_problem = (lambda p: False), (lambda p: False), (lambda p: None)
        try:
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                linux.status(h.root)
        finally:
            (linux.phoenix_sha256, linux.phoenix_release, linux.phoenix_expired, linux.discord_running,
             linux.runtime_load_problem) = saved
        assert "WITHOUT Cinder: Discord closed 2 times" in out.getvalue() and f"`{linux.cinder_command()} --retry`" in out.getvalue()


def test_launcher_text():
    """The shell launcher: --retry forgets, Discord runs as its child, stock starts relink."""
    conf = {"python": "/usr/bin/python3", "cli": "/a/linux.py", "phoenix": "/p/discord", "runtime": "/a/libcinder.so",
            "launcher": "/tmp/x/cinder", "desktop_id": "com.discord.libdiscord"}
    with tempfile.TemporaryDirectory() as t:
        conf["launcher"] = os.path.join(t, "cinder")
        text = open(linux.write_launcher(conf, t)).read()
    retry = " ".join(text[text.index("   --retry)"):text.index("   # Plugins and themes off for this one start")].split())
    assert retry == ("--retry) shift rm -f \"$rt/stock\" \"$rt/told\" "
                     "grep -q '\"trial\"' \"$data/launcher-state.json\" 2>/dev/null || rm -f \"$data/launcher-state.json\" ;;"), retry
    assert '   "$bin" "$@" &\npid=$!' in text and "exit $rc" in text
    # A signal goes on to Discord from the first moment, and the helper in the background ends with it.
    start = text[text.index('   "$bin" "$@" &\npid=$!'):]
    assert start.splitlines()[2] == "pass_signals" and start.index("look=$!") < start.index("wait_for_discord") < start.index("kill $look")
    assert "trap 'kill -s TERM $pid 2>/dev/null' INT" in text[text.index("pass_signals() {"):].split("\n}")[0]
    # Keep the crash handler's status before logging, then use it to decide whether to restart stock.
    exited = text[text.index('--exited "$want" "$rc" "$secs"'):].splitlines()
    assert [line.strip() for line in exited[1:3]] == ["told=$?", 'say "$said"']
    assert exited[3].strip().startswith(f'[ $told = {linux.EXIT_STOCK} ] && stock "$@"')
    assert exited[4].strip().startswith(f'[ $told = {linux.EXIT_SAFE} ] && [ -f "$0" ] && CINDERLAUNCH_SAFE=crashed exec "$0" "$@"')
    assert exited[5].strip().startswith(f'[ $told = {linux.EXIT_RELAUNCH} ] && [ -f "$0" ] && exec "$0" "$@"')
    assert "--relink" in text and "[ -n com.discord.libdiscord ] && ( { said=" in text
    assert text.count('exec "$bin" "$@"') == 4   # stock(), Cinder uninstalled from the question or while waiting, a folder others can open


def test_the_menu_entries_have_a_way_out_without_a_terminal():
    """Both of them: Discord's own (Replace) and the one install.sh writes beside it."""
    import configparser
    with open(os.path.join(PATCHER, "..", "install", "install.sh"), encoding="utf-8") as f:
        beside = f.read()
    beside = beside[beside.index("[Desktop Entry]\nType=Application\nName=Cinder\n"):]
    beside = beside[:beside.index("--retry\"") + len("--retry")].replace('\\"$launcher\\"', '"/bin/cinder"').replace("$launcher", "/bin/cinder")
    for text in (linux.entry_text("com.discord.libdiscord.desktop", "/bin/cinder", {}), beside):
        entry = configparser.ConfigParser(interpolation=None, strict=True)
        entry.read_string(text)
        assert entry["Desktop Entry"]["Actions"] == "cinder-safe;cinder-retry;" and entry["Desktop Entry"]["X-Cinder"] == "true"
        assert entry["Desktop Action cinder-safe"]["Exec"] == '"/bin/cinder" --safe' and entry["Desktop Action cinder-safe"]["Name"]
        assert entry["Desktop Action cinder-retry"]["Exec"] == '"/bin/cinder" --retry' and entry["Desktop Action cinder-retry"]["Name"]


# ---- the shell launcher itself (Linux)

FAKE_PHOENIX = """#!/bin/sh
# A stand-in Phoenix: says how it was started; with Cinder loaded it does what $T/mode says.
echo "ran preload=${LD_PRELOAD:-none} args=$*${CINDER_SAFE_MODE:+ safe=$CINDER_SAFE_MODE}${CINDERLAUNCH_SAFE:+ LEFT}" >>"$T/runs"
if [ -n "${LD_PRELOAD:-}" ]; then
   grep -q abort "$CINDER_DATA_DIR/runtime/libcinder.so" && kill -s ABRT $$   # a release whose library aborts
   case "$(cat "$T/mode" 2>/dev/null)" in
      segv) kill -s SEGV $$ ;;
      plugin) [ -n "${CINDER_SAFE_MODE:-}" ] || kill -s SEGV $$; sleep 3 ;;   # a plugin that crashes on start
      used) sleep 3 ;;   # closed a moment later. One that ends at once has only handed over its link.
      exit3 | stays) exit 3 ;;
      sleep) exec sleep 30 ;;   # (one process, as Discord is for the launcher: a signal ends all of it)
      quits) exec "$PY" -c '
import os, signal, time
said = open(os.environ["T"] + "/signals", "a", buffering=1)
def told(sig, _):   # Discord saves for a moment, then ends. A second signal ends it at once.
    said.write(signal.Signals(sig).name + "\\n")
    if told.before: os._exit(9)
    told.before = True
    time.sleep(1)
    said.write("saved\\n")
    os._exit(0)
told.before = False
for sig in (signal.SIGTERM, signal.SIGHUP): signal.signal(sig, told)
said.write("up\\n")
time.sleep(30)' ;;
   esac
fi
case "$(cat "$T/mode" 2>/dev/null)" in never) kill -s SEGV $$ ;; stays) exec sleep 3 ;; esac   # whatever is loaded
exit 0
"""


def shell_home(t):
    if sys.platform != "linux" or not shutil.which("sh"):
        raise unittest.SkipTest("the shell launcher runs on Linux")
    root = os.path.join(t, "data")
    os.makedirs(root, mode=0o700)
    os.makedirs(os.path.join(root, "runtime"))
    phoenix = os.path.join(t, "discord")
    with open(phoenix, "w") as f:
        f.write(FAKE_PHOENIX)
    os.chmod(phoenix, 0o755)
    runtime = os.path.join(t, "libcinder.so")
    with open(runtime, "wb") as f:
        f.write(b"\x7fELF")
    shutil.copy2(runtime, os.path.join(root, "runtime", "libcinder.so"))
    with open(os.path.join(root, "runtime", "vp-symbols.json"), "w") as f:
        f.write("{}")
    with open(os.path.join(root, "runtime", "stamp"), "w") as f:
        f.write(linux.stamp(phoenix, runtime))
    conf = {"launcher": os.path.join(t, "cinder"), "python": sys.executable, "cli": os.path.join(PATCHER, "linux.py"),
            "phoenix": phoenix, "runtime": runtime, "desktop_id": "none"}
    launcher = linux.write_launcher(conf, root)
    env = {k: v for k, v in os.environ.items() if k not in ("LD_PRELOAD", "CINDER_DATA_DIR")}
    env.update(T=t, PY=sys.executable, HOME=t, PATH="/usr/bin:/bin")   # (no notify-send)
    return types.SimpleNamespace(root=root, launcher=launcher, env=env, t=t, key=linux.stamp(phoenix, runtime))


def start(s, mode, *args):
    with open(os.path.join(s.t, "mode"), "w") as f:
        f.write(mode)
    with contextlib.suppress(OSError):
        os.remove(os.path.join(s.t, "runs"))
    r = subprocess.run([s.launcher, *args], env=s.env, capture_output=True, text=True, timeout=60)
    runs = open(os.path.join(s.t, "runs")).read().splitlines() if os.path.exists(os.path.join(s.t, "runs")) else []
    return r.returncode, runs


@contextlib.contextmanager
def running(s):
    """The launcher, started and left running. Afterwards it gets a SIGTERM, and what it started has to end too: its helper in the
    background can still be writing the last line into launcher.log, in the folder that is deleted next."""
    p = subprocess.Popen([s.launcher], env=s.env, start_new_session=True)   # (a process group of its own)
    try:
        yield p
    finally:
        p.send_signal(signal.SIGTERM)
        p.wait(timeout=20)
        deadline = time.time() + 20
        with contextlib.suppress(ProcessLookupError):   # (nobody is left in it)
            while time.time() < deadline:
                os.killpg(p.pid, 0)
                time.sleep(0.02)
            os.killpg(p.pid, signal.SIGKILL)
            raise AssertionError("20 s after the launcher something it started still runs")


def test_shell_crashes_then_stock_then_retry():
    with tempfile.TemporaryDirectory() as t:
        s = shell_home(t)
        rc, runs = start(s, "segv", "discord://-/channels/1")
        assert rc == 128 + signal.SIGSEGV and len(runs) == 1 and "preload=none" not in runs[0], (rc, runs)
        assert state(s.root)["crashes"][s.key]["count"] == 1
        # the second crash in a row: Discord is started again at once, with plugins off, then without Cinder, with the link
        rc, runs = start(s, "segv", "discord://-/channels/1")
        assert rc == 0 and len(runs) == 3 and runs[2] == "ran preload=none args=discord://-/channels/1", runs
        assert "preload=none" not in runs[1] and runs[1].endswith("args=discord://-/channels/1 safe=crashed"), runs
        assert linux.read_stock(s.root)[0] == s.key
        # and so it stays: no scan, no Cinder
        rc, runs = start(s, "segv")
        assert rc == 0 and runs == ["ran preload=none args="], runs
        # --retry forgets: Cinder again (and the crash counts anew)
        rc, runs = start(s, "segv", "--retry")
        assert rc == 128 + signal.SIGSEGV and len(runs) == 1 and "preload=none" not in runs[0], runs
        assert state(s.root)["crashes"][s.key]["count"] == 1 and linux.read_stock(s.root) is None


def test_shell_a_full_disk_still_leads_to_plugins_off_and_then_no_cinder():
    """The real launcher where no file can grow, its helper's output included. Two starts: nothing is remembered."""
    with tempfile.TemporaryDirectory() as t:
        s = shell_home(t)
        with open(os.path.join(t, "discord"), "w") as f:   # (says on the pipe how it was started)
            f.write('#!/bin/sh\necho "preload=${LD_PRELOAD:-none} safe=$CINDER_SAFE_MODE"\n[ -z "$LD_PRELOAD" ] || kill -SEGV $$\n')
        with open(os.path.join(s.root, "runtime", "stamp"), "w") as f:
            f.write(linux.stamp(os.path.join(t, "discord"), os.path.join(t, "libcinder.so")))
        for _ in range(2):
            r = subprocess.run(["sh", "-c", 'trap "" XFSZ; ulimit -f 0; exec "$0"', s.launcher], env=s.env, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL, text=True, timeout=60)
            runs = r.stdout.splitlines()
            assert r.returncode == 0 and len(runs) == 3, (r, os.listdir(s.root))
            assert "safe=crashed" not in runs[0] and runs[1].endswith("safe=crashed") and "preload=none" in runs[2], runs
        assert not os.path.exists(os.path.join(s.root, linux.STATE)) and linux.read_stock(s.root) is None


def test_shell_a_plugin_that_crashes_on_start_leads_to_a_start_with_plugins_off():
    with tempfile.TemporaryDirectory() as t:
        s = shell_home(t)
        assert start(s, "plugin")[0] == 128 + signal.SIGSEGV
        rc, runs = start(s, "plugin")
        assert rc == 0 and len(runs) == 2 and runs[1].endswith("args= safe=crashed"), runs
        assert linux.read_stock(s.root) is None and state(s.root)["crashes"][s.key]["count"] == 1
        # still on: one crash, and plugins are off again
        rc, runs = start(s, "plugin")
        assert rc == 0 and len(runs) == 2 and " safe=" not in runs[0] and runs[1].endswith("safe=crashed"), runs
        # turned off meanwhile: an ordinary start, after one that only hands over to the open Discord
        assert start(s, "ok")[0] == 0 and state(s.root)["crashes"][s.key]["count"] == 1
        rc, runs = start(s, "used")
        assert rc == 0 and len(runs) == 1 and " safe=" not in runs[0] and state(s.root) is None, runs


def test_shell_safe_is_for_one_start_and_also_after_without_cinder():
    with tempfile.TemporaryDirectory() as t:
        s = shell_home(t)
        linux.write_stock(s.root, s.key, "Discord closed 3 times right after starting with Cinder")
        rc, runs = start(s, "plugin", "--safe", "discord://-/channels/1")
        assert rc == 0 and len(runs) == 1 and runs[0].endswith("args=discord://-/channels/1 safe=asked"), runs
        assert "preload=none" not in runs[0] and linux.read_stock(s.root) is None
        rc, runs = start(s, "ok")
        assert len(runs) == 1 and " safe=" not in runs[0] and "preload=none" not in runs[0], runs
        # paused, or a private folder that isn't: without Cinder all the same, and --safe is no argument for Discord
        os.chmod(s.root, 0o755)
        rc, runs = start(s, "ok", "--safe")
        assert runs == ["ran preload=none args="], runs


def test_shell_says_that_discord_still_runs():
    with tempfile.TemporaryDirectory() as t:
        s = shell_home(t)
        sleeper = os.path.join(t, "bin", "sleep")   # (its own name: one program is all of coreutils on some systems)
        os.mkdir(os.path.dirname(sleeper))
        shutil.copy2(shutil.which("sleep") or "/bin/sleep", sleeper)
        conf = {"launcher": s.launcher, "python": sys.executable, "cli": os.path.join(PATCHER, "linux.py"), "phoenix": sleeper,
                "runtime": os.path.join(t, "libcinder.so"), "desktop_id": "none"}
        linux.write_launcher(conf, s.root)
        p = subprocess.Popen([sleeper, "60"])
        try:
            for record in (json.dumps(conf), "{damaged"):   # (the script itself knows which Discord it is)
                with open(os.path.join(s.root, "linux.json"), "w") as f:
                    f.write(record)
                for option in ("--safe", "--stock"):
                    r = subprocess.run([s.launcher, option], env=s.env, capture_output=True, text=True, timeout=60)
                    assert r.returncode == 1 and "Discord is still running" in r.stderr, (record, option, r)
        finally:
            p.kill()
            p.wait()
        assert not os.path.exists(os.path.join(t, "runs"))


def files(root):
    found = {}
    for d, _, names in os.walk(root):
        for n in names:
            with open(os.path.join(d, n), "rb") as f:
                found[os.path.relpath(os.path.join(d, n), root)] = (f.read(), os.stat(f.fileno()).st_mtime_ns)
    return found


def test_shell_stock_is_for_one_start_and_changes_no_record():
    with tempfile.TemporaryDirectory() as t:
        s = shell_home(t)
        linux.save_state(s.root, {"crashes": {s.key: {"count": 1}}})
        # what an ordinary start acts on first: a release that waits, a new Discord that waits, a check that is due
        for name, text in (("update.json", '{"state": "staged"}'), ("discord.json", '{"state": "ready"}'), ("install.sh", "exit 9\n")):
            with open(os.path.join(s.root, name), "w") as f:
                f.write(text)
        before = files(s.root)
        rc, runs = start(s, "segv", "--stock", "discord://-/channels/1", "--", "--share")
        assert rc == 0 and runs == ["ran preload=none args=discord://-/channels/1 -- --share"], (rc, runs)
        assert files(s.root) == before
        for name in ("update.json", "discord.json", "install.sh"):
            os.remove(os.path.join(s.root, name))
        rc, runs = start(s, "ok")
        assert rc == 0 and len(runs) == 1 and "preload=none" not in runs[0], runs


def test_shell_stock_leaves_the_way_back_to_the_launchers_own():
    """discord:// links: linux.py --relink runs beside this start, as beside every one without Cinder."""
    with tempfile.TemporaryDirectory() as t:
        s = shell_home(t)
        cli = os.path.join(t, "cli.py")
        with open(cli, "w") as f:
            f.write('import os, sys\nopen(os.path.join(os.environ["T"], "calls"), "a").write(sys.argv[1] + "\\n")\nsys.exit(1)\n')
        linux.write_launcher({"launcher": s.launcher, "python": sys.executable, "cli": cli, "phoenix": os.path.join(t, "discord"),
                              "runtime": os.path.join(t, "libcinder.so"), "desktop_id": linux.DEFAULT_DESKTOP_ID}, s.root)
        rc, runs = start(s, "ok", "--stock")
        assert rc == 0 and runs == ["ran preload=none args="], runs
        calls, deadline = os.path.join(t, "calls"), time.time() + 20
        while (not os.path.exists(calls) or "--relink" not in open(calls).read()) and time.time() < deadline:
            time.sleep(0.05)
        assert open(calls).read().split() == ["--running", "--relink"]
        while any(n.startswith("say.") for n in os.listdir(os.path.join(s.root, "runtime"))) and time.time() < deadline:
            time.sleep(0.05)   # (it still tidies up, in the folder that is deleted next)


def test_shell_a_discord_that_does_not_open_without_cinder_either():
    """discord.json says that this Discord closes right after its start: "started without Cinder" only comes once it runs."""
    with tempfile.TemporaryDirectory() as t, mock.patch.object(linux, "OPENS_SECS", 1):
        s = shell_home(t)
        os.mkdir(os.path.join(t, "bin"))
        cli, calls, said = (os.path.join(t, n) for n in ("cli.py", "calls", "said"))
        with open(cli, "w") as f:
            f.write(f'import sys\nopen({calls!r}, "a").write(" ".join(sys.argv[1:]) + "\\n")\nsys.exit({linux.EXIT_LOOK} if "--exited-without" in sys.argv else 0)\n')
        with open(os.path.join(t, "bin", "notify-send"), "w") as f:
            f.write(f"#!/bin/sh\necho \"$5\" >>'{said}'\n")
        os.chmod(os.path.join(t, "bin", "notify-send"), 0o755)
        s.env["PATH"] = f"{t}/bin:{s.env['PATH']}"
        linux.write_launcher({"launcher": s.launcher, "python": sys.executable, "cli": cli, "phoenix": os.path.join(t, "discord"),
                              "runtime": os.path.join(t, "libcinder.so"), "desktop_id": "none"}, s.root)
        linux.write_stock(s.root, s.key, "Discord closed 3 times right after starting with Cinder", said=False)

        def lines(path, wanted=None, secs=20.0):
            found, end = [], time.time() + secs
            while time.time() < end:
                found = open(path).read().splitlines() if os.path.exists(path) else []
                if wanted in found:
                    break
                time.sleep(0.05)
            return found

        def broken(yes):
            with open(os.path.join(s.root, "discord.json"), "w") as f:
                f.write('{"crashed": "2.0.200", "state": "trial"}' if yes else "{}")
        broken(True)
        for link in ("discord://a", "discord://b"):                 # each click: a look for another one begins at once
            assert start(s, "never", link) == (128 + signal.SIGSEGV, [f"ran preload=none args={link}"])
            assert [c for c in lines(calls, "--update-check") if c in ("--exited-without 139", "--update-check")] == ["--exited-without 139", "--update-check"]
            os.remove(calls)
        assert not os.path.exists(said)                             # (linux.py says that none opens)
        for _ in range(2):                                          # it does open without Cinder: said, but not each time
            assert start(s, "stays") == (0, ["ran preload=none args="]) and lines(said, "Discord started without Cinder") == ["Discord started without Cinder"]
        assert "--exited-without" not in "".join(lines(calls, secs=0.2))
        os.remove(os.path.join(s.root, "runtime", "told"))
        broken(False)                                               # any other Discord: at once, and this script is out of the way
        assert start(s, "never")[0] == -signal.SIGSEGV and len(lines(said, secs=0.2)) == 2


def test_shell_stock_with_a_damaged_cinder():
    with tempfile.TemporaryDirectory() as t:
        s = shell_home(t)
        for name in ("linux.json", linux.STATE):
            with open(os.path.join(s.root, name), "w") as f:
                f.write("{damaged")
        os.remove(os.path.join(t, "libcinder.so"))
        shutil.rmtree(os.path.join(s.root, "runtime"))
        assert start(s, "ok", "--stock", "link") == (0, ["ran preload=none args=link"])
        # its Python part is gone as well
        conf = {"launcher": s.launcher, "python": os.path.join(t, "gone"), "cli": os.path.join(t, "gone.py"),
                "phoenix": os.path.join(t, "discord"), "runtime": os.path.join(t, "libcinder.so"), "desktop_id": "none"}
        linux.write_launcher(conf, s.root)
        assert start(s, "ok", "--stock", "link") == (0, ["ran preload=none args=link"])
        # a folder that others can open: said, and Discord opens without the word
        os.chmod(s.root, 0o755)
        assert start(s, "ok", "--stock", "link") == (0, ["ran preload=none args=link"])
        os.chmod(s.root, 0o700)
        # no Discord there any more
        os.remove(os.path.join(t, "discord"))
        r = subprocess.run([s.launcher, "--stock"], env=s.env, capture_output=True, text=True, timeout=60)
        assert r.returncode == 1 and "it looks for Discord" in r.stderr, r


def test_shell_a_start_that_lasts_clears_the_count_while_discord_runs():
    with tempfile.TemporaryDirectory() as t:
        secs, linux.CRASH_SECS = linux.CRASH_SECS, linux.linux_start.HANDED_SECS
        try:
            s = shell_home(t)
        finally:
            linux.CRASH_SECS = secs
        linux.save_state(s.root, {"crashes": {s.key: {"count": 1}}})
        with open(os.path.join(s.t, "mode"), "w") as f:
            f.write("sleep")
        with running(s) as p:
            deadline = time.time() + 20
            while state(s.root) is not None and time.time() < deadline:
                time.sleep(0.1)
            assert state(s.root) is None and p.poll() is None   # a logout that ends both without a word changes nothing now


# An installed release: its linux.py is this checkout's, but for the scan (its answer is the stamp).
RELEASE = """import os, shutil, sys
sys.path.insert(0, {patcher!r})
import linux
root, app = os.environ["CINDER_DATA_DIR"], os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
with open(os.path.join(os.environ["T"], "calls"), "a") as f:
    f.write({name!r} + " " + sys.argv[1] + "\\n")
if sys.argv[1] == "--scan-only":
    so = os.path.join(app, "libcinder.so")
    shutil.copy2(so, os.path.join(root, "runtime", "libcinder.so"))
    with open(os.path.join(root, "runtime", "vp-symbols.json"), "w") as f:
        f.write("{{}}")
    with open(os.path.join(root, "runtime", "stamp"), "w") as f:
        f.write(linux.stamp(os.path.join(os.environ["T"], "discord"), so))
    sys.exit(0)
sys.exit(linux.main())
"""


def release_home(t, lib="abort"):
    """shell_home with release 1.1.0 (its library: lib) just installed by itself over 1.0.0."""
    s = shell_home(t)
    for folder, version, so in (("app.prev", "1.0.0+abc", "fine"), ("app", "1.1.0+def", lib)):
        os.makedirs(os.path.join(s.root, folder, "patcher"))
        for name, text in (("VERSION", version + "\n"), ("libcinder.so", so),
                           ("patcher/linux.py", RELEASE.format(patcher=PATCHER, name=version[:5])),
                           ("patcher/buildinfo.py", "")):
            with open(os.path.join(s.root, folder, name), "w") as f:
                f.write(text)
    app = os.path.join(s.root, "app")
    conf = {"launcher": s.launcher, "python": sys.executable, "cli": os.path.join(app, "patcher", "linux.py"), "version": "1.1.0+def",
            "phoenix": os.path.join(t, "discord"), "runtime": os.path.join(app, "libcinder.so"), "desktop_id": "none"}
    linux.save_conf(s.root, conf)
    linux.write_launcher(conf, s.root)
    for name, text in (("install.sh", "exit 0\n"), ("install.conf", "version=1.1.0+def\ndiscord_build=2.0.5\n"),
                       ("launcher.json", '{"updates": "off"}'), ("update.json", '{"schema": 1, "state": "idle", "latest": "1.1.0", "current": "1.1.0+def"}'),
                       ("runtime/libcinder.so", lib), ("runtime/vp-symbols.json", "{}")):
        with open(os.path.join(s.root, name), "w") as f:
            f.write(text)
    s.key = linux.stamp(conf["phoenix"], conf["runtime"])
    with open(os.path.join(s.root, "runtime", "stamp"), "w") as f:
        f.write(s.key)
    linux.save_state(s.root, {"trial": {**TRIAL, "key": s.key}})
    return s


def test_shell_a_release_whose_library_aborts_is_taken_back():
    with tempfile.TemporaryDirectory() as t:
        s = release_home(t)
        rc, runs = start(s, "ok")
        assert rc == 128 + signal.SIGABRT and len(runs) == 1, runs
        rc, runs = start(s, "ok", "discord://-/channels/1")
        assert rc == 0 and len(runs) == 2 and "preload=none" not in runs[1] and runs[1].endswith("args=discord://-/channels/1"), runs
        read = lambda *p: open(os.path.join(s.root, *p)).read()   # noqa: E731
        assert read("app", "VERSION") == "1.0.0+abc\n" and read("runtime", "libcinder.so") == "fine"
        assert not os.path.exists(os.path.join(s.root, "app.prev")) and not os.path.exists(os.path.join(s.root, "app.failed"))
        assert linux.load_conf(s.root)["version"] == "1.0.0+abc" and "version=1.0.0+abc" in read("install.conf")
        assert "with Cinder 1.0.0+abc" in open(s.launcher).read()
        upd = json.loads(read("update.json"))
        assert upd["state"] == "idle" and "applying" not in upd and "Cinder 1.1.0 was taken back: Discord closed 2 times" in upd["error"], upd
        assert upd["last"]["result"] == "rolled-back" and upd["last"]["version"] == "1.1.0" and upd["last"]["discord"] == "2.0.5", upd
        calls = open(os.path.join(t, "calls")).read()
        assert "1.0.0 --write-launcher" in calls and "1.0.0 --scan-only" in calls, calls
        assert state(s.root) is None
        # and from then on it is an ordinary release: two crashes don't change releases again
        rc, runs = start(s, "segv")
        rc, runs = start(s, "segv")
        assert rc == 0 and len(runs) == 3 and "safe=crashed" in runs[1] and "preload=none" in runs[2], runs
        assert read("app", "VERSION") == "1.0.0+abc\n"


def test_shell_trying_again_does_not_end_the_trial():
    """Discord vanishes once after an update, and the person takes "Try again with Cinder" in the app menu."""
    with tempfile.TemporaryDirectory() as t:
        s = release_home(t)
        assert start(s, "ok")[0] == 128 + signal.SIGABRT
        rc, runs = start(s, "ok", "--retry")
        assert rc == 0 and len(runs) == 2 and "preload=none" not in runs[1], runs
        assert open(os.path.join(s.root, "app", "VERSION")).read() == "1.0.0+abc\n"


def test_shell_a_good_release_stays():
    with tempfile.TemporaryDirectory() as t:
        s = release_home(t, lib="fine")
        for _ in range(3):
            assert start(s, "ok")[0] == 0
        assert open(os.path.join(s.root, "app", "VERSION")).read() == "1.1.0+def\n" and state(s.root)["trial"]["key"] == s.key


def test_shell_passes_the_exit_status_and_clears_the_count():
    with tempfile.TemporaryDirectory() as t:
        s = shell_home(t)
        start(s, "segv")
        rc, runs = start(s, "exit3")
        assert rc == 3 and len(runs) == 1 and state(s.root) is None
        rc, runs = start(s, "ok")   # nothing to report: linux.py is not run at all
        assert rc == 0 and not os.path.exists(os.path.join(s.root, "launcher.log")) or "exited" not in open(
            os.path.join(s.root, "launcher.log")).read()


def test_shell_forwards_sigterm_and_keeps_the_count():
    with tempfile.TemporaryDirectory() as t:
        s = shell_home(t)
        start(s, "segv")
        with open(os.path.join(s.t, "mode"), "w") as f:
            f.write("sleep")
        runs = os.path.join(s.t, "runs")
        os.remove(runs)   # (the start before this one wrote it)
        with running(s) as p:
            deadline = time.time() + 20
            while not os.path.exists(runs) and time.time() < deadline:
                time.sleep(0.1)
            assert os.path.exists(runs), "Discord was not started within 20 s"
            time.sleep(0.5)   # (the launcher sets its traps right after it has started Discord)
        assert p.returncode == 128 + signal.SIGTERM
        assert state(s.root)["crashes"][s.key]["count"] == 1   # neither a crash nor a good run


def test_shell_a_logout_tells_discord_once():
    """At a logout, or when a terminal closes, every process gets the signal, often both. Discord drops what it hasn't saved at the
    second one, so the launcher's own must not come on top. One for the launcher alone still reaches Discord."""
    if sys.platform == "win32":
        raise unittest.SkipTest("the shell launcher runs on Linux")
    term, hup = signal.SIGTERM, signal.SIGHUP
    for everybody, sent, want in ((True, (term,), ["SIGTERM"]), (True, (hup,), ["SIGHUP"]), (False, (term,), ["SIGTERM"]),
                                  (False, (hup,), ["SIGHUP"]), (False, (term, hup, term), ["SIGTERM"])):
        with tempfile.TemporaryDirectory() as t:
            s = shell_home(t)
            with open(os.path.join(t, "mode"), "w") as f:
                f.write("quits")
            signals = os.path.join(t, "signals")
            said = list[str]()
            with running(s) as p:
                deadline = time.time() + 20
                while said != ["up"] and time.time() < deadline:
                    time.sleep(0.05)
                    said = open(signals).read().split() if os.path.exists(signals) else []
                assert said == ["up"], "Discord was not started within 20 s"
                time.sleep(0.5)   # (the launcher sets its traps right after it has started Discord)
                for sig in sent:
                    (os.killpg if everybody else os.kill)(p.pid, sig)
                    time.sleep(0.1)
                p.wait(timeout=20)
            assert open(signals).read().split() == ["up", *want, "saved"] and p.returncode == 0, (everybody, sent, open(signals).read())


ROUNDS = """
note() { echo /dev/null; }
say() { :; }
check_due() { false; }
stand_in() { n=$((round %% 50 * 20)); while [ $n -gt 0 ]; do n=$((n - 1)); done; }   # a Discord that ends at once, or a little later
bin=stand_in data=$T lib='' pre='' safe='' round=0
while [ $round -lt 400 ]; do
%s
   round=$((round + 1))
done
echo "all $round"
"""


def test_shell_a_discord_that_ends_at_once_leaves_nothing_behind():
    """The part of the launcher from Discord's start to its end, many times, in each sh it can run in. The helper in the background is
    told to end while it still starts, and has to end with its sleep of half an hour."""
    if sys.platform != "linux" or not shutil.which("sh"):
        raise unittest.SkipTest("the shell launcher runs on Linux")
    left = {}
    for name in filter(shutil.which, ("sh", "dash", "bash", "busybox")):
        with tempfile.TemporaryDirectory() as t:
            text = open(shell_home(t).launcher).read()
            part = text[text.rindex("t0=$(date +%s)"):text.index("# linux.py counts it")]
            helpers = "".join(name + text.split(name, 1)[1].split("\n}", 1)[0] + "\n}\n" for name in ("pass_signals() {", "wait_for_discord() {"))
            assert "kill $look" in part
            with open(os.path.join(t, "rounds"), "w") as f:
                f.write(helpers + ROUNDS % part)
            # (Started as sh, which is what bash and busybox go by. And in a group of its own.)
            p = subprocess.Popen(["sh", f.name], executable=shutil.which(name), env={"T": t, "HOME": t, "PATH": "/usr/bin:/bin"}, text=True,
                                 stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, start_new_session=True)
            try:
                assert p.communicate(timeout=60)[0] == "all 400\n", name
                deadline = time.time() + 10
                while (rest := in_group(p.pid)) and time.time() < deadline:
                    time.sleep(0.05)
                if rest:
                    left[name] = len(rest), sorted(set(rest))
            finally:
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(p.pid, signal.SIGKILL)
    assert not left, left


def in_group(pgid):
    """What still runs in this process group."""
    out = subprocess.run(["ps", "-eo", "pgid=,stat=,args="], capture_output=True, text=True).stdout
    rows = [line.split(None, 2) for line in out.splitlines()]
    return [row[2] for row in rows if row[0] == str(pgid) and not row[1].startswith("Z")]


def test_shell_a_stock_marker_for_another_stamp_is_ignored():
    with tempfile.TemporaryDirectory() as t:
        s = shell_home(t)
        linux.write_stock(s.root, "something older", "old")
        rc, runs = start(s, "ok")
        assert rc == 0 and len(runs) == 1 and "preload=none" not in runs[0], runs


if __name__ == "__main__":  # minimal runner when pytest is not installed
    failed = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"ok    {name}")
            except unittest.SkipTest as e:
                print(f"skip  {name}: {e}")
            except AssertionError as e:
                failed += 1
                print(f"FAIL  {name}: {e}")
    sys.exit(1 if failed else 0)
