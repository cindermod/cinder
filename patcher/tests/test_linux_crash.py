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

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402

KEY = "100 1700000000 42|200 1700000000 43"   # a stamp as the shell launcher writes it


# a helper of the launcher can still be writing when the test is over
LATE = {"ignore_cleanup_errors": True} if sys.version_info >= (3, 10) else {}


@contextlib.contextmanager
def temp_root():
    saved = dict(os.environ)
    with tempfile.TemporaryDirectory(**LATE) as t:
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


def test_two_crashes_in_a_row_start_discord_without_cinder():
    with temp_root() as h:
        calls, tell = told()
        assert linux.exited(h.root, KEY, 139, 3, tell) == 0
        assert state(h.root)["crashes"][KEY]["count"] == 1 and linux.read_stock(h.root) is None and not calls
        assert linux.exited(h.root, KEY, 134, 5, tell) == linux.EXIT_STOCK
        key, why = linux.read_stock(h.root)
        assert key == KEY and "closed 2 times right after starting with Cinder" in why, why
        assert len(calls) == 1 and f"now: {linux.cinder_command()} --retry" in calls[0][1], calls
        # the launcher says it once: told is fresh, so its next start does not notify again
        assert os.path.isfile(os.path.join(h.root, "runtime", "told"))


def test_a_start_that_lasts_or_ends_plainly_clears_the_count():
    for rc, secs in ((139, linux.CRASH_SECS), (0, 2), (1, 2), (3, 40), (143, linux.CRASH_SECS + 5)):
        with temp_root() as h:
            linux.exited(h.root, KEY, 139, 1, told()[1])
            assert linux.exited(h.root, KEY, rc, secs, told()[1]) == 0
            assert state(h.root) is None, (rc, secs)   # nothing left: the file goes


def test_a_kill_from_outside_leaves_the_count():
    with temp_root() as h:
        calls, tell = told()
        linux.exited(h.root, KEY, 139, 1, tell)
        for rc in (128 + 15, 128 + 2, 128 + 1):
            assert linux.exited(h.root, KEY, rc, 4, tell) == 0
        assert state(h.root)["crashes"][KEY]["count"] == 1 and not calls
        assert linux.exited(h.root, KEY, 139, 1, tell) == linux.EXIT_STOCK   # still in a row


def test_a_discord_that_hangs_and_is_killed_three_times_starts_without_cinder():
    """"Force quit" is SIGKILL. The third one in a row is enough, but no Discord is started right after it."""
    with temp_root() as h:
        calls, tell = told()
        for n in (1, 2):
            assert linux.exited(h.root, KEY, 137, 20, tell) == 0
            assert state(h.root)["crashes"][KEY]["kills"] == n and linux.read_stock(h.root) is None
        assert linux.exited(h.root, KEY, 143, 5, tell) == 0     # logging out says nothing about it
        assert linux.exited(h.root, KEY, 137, 20, tell) == 0
        key, why = linux.read_stock(h.root) or ("", "")
        assert key == KEY and "force-closed 3 times right after starting with Cinder" in why, why
        assert [t for t, _ in calls] == ["Discord will start without Cinder"], calls
    with temp_root() as h:      # one that ran long, or a good start in between, doesn't count
        for rc, secs in ((137, 20), (137, 20), (137, linux.CRASH_SECS), (137, 20), (137, 20), (0, 200), (137, 20)):
            linux.exited(h.root, KEY, rc, secs, told()[1])
        assert state(h.root)["crashes"][KEY]["kills"] == 1 and linux.read_stock(h.root) is None


def test_a_crash_that_cannot_be_remembered_is_enough():
    """A full or read-only disk (here: folders where the files would be): the count would never get to its limit."""
    with temp_root() as h:
        os.makedirs(os.path.join(h.root, linux.STATE + ".new"))
        calls, tell = told()
        assert linux.exited(h.root, KEY, 139, 3, tell) == linux.EXIT_STOCK
        assert len(calls) == 1 and "disk is full" in calls[0][1], calls
        for rc in (137, 143, 0):
            assert linux.exited(h.root, KEY, rc, 3, tell) == 0      # nothing to say, and no error
    with temp_root() as h:      # the count can be written, runtime/stock can't
        os.makedirs(os.path.join(h.root, "runtime", linux.STOCK + ".new"))
        linux.exited(h.root, KEY, 139, 3, told()[1])
        assert linux.exited(h.root, KEY, 139, 3, told()[1]) == linux.EXIT_STOCK


def test_a_failed_write_leaves_no_half_state_file():
    with temp_root() as h:
        real, os.replace = os.replace, lambda *a: (_ for _ in ()).throw(OSError(28, "No space left on device"))
        try:
            assert linux.exited(h.root, KEY, 139, 3, told()[1]) == linux.EXIT_STOCK
        finally:
            os.replace = real
        assert os.listdir(h.root) == []


def test_a_crash_with_a_damaged_copy_makes_the_next_start_copy_it_again():
    with temp_root() as h:
        ph, so, rt = os.path.join(h.home, "discord"), os.path.join(h.home, "libcinder.so"), os.path.join(h.root, "runtime")
        os.makedirs(rt)
        for p, text in ((ph, ""), (so, "good"), (os.path.join(rt, "libcinder.so"), "good"), (os.path.join(rt, "stamp"), "x")):
            with open(p, "w") as f:
                f.write(text)
        linux.save_conf(h.root, {"phoenix": ph, "runtime": so})
        key = linux.stamp(ph, so)
        linux.exited(h.root, key, 135, 3, told()[1])
        assert os.path.exists(os.path.join(rt, "stamp"))
        with open(os.path.join(rt, "libcinder.so"), "w") as f:
            f.write("bad!")
        linux.exited(h.root, "another", 135, 3, told()[1])      # another Discord's: says nothing about this copy
        assert os.path.exists(os.path.join(rt, "stamp"))
        linux.exited(h.root, key, 135, 3, told()[1])
        assert not os.path.exists(os.path.join(rt, "stamp"))


def test_a_new_discord_or_cinder_starts_counting_again():
    with temp_root() as h:
        linux.exited(h.root, KEY, 139, 1, told()[1])
        other = "101 1700000001 44|200 1700000000 43"
        assert linux.exited(h.root, other, 139, 1, told()[1]) == 0
        assert state(h.root)["crashes"] == {other: state(h.root)["crashes"][other]}
        assert state(h.root)["crashes"][other]["count"] == 1


def test_a_broken_state_file_reads_as_empty():
    with temp_root() as h:
        for text in ("{", "[]", '{"crashes": [1], "failed": {"k": {"count": "x"}}}', '{"crashes": {"k": 3}}'):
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
                assert "exited with 3); Discord starts without Cinder" in err.getvalue().splitlines()[-1]   # the line install.sh shows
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
            for want in (0, linux.EXIT_STOCK):
                sys.argv = ["linux.py", "--exited", KEY, "139", "2"]
                with contextlib.redirect_stderr(io.StringIO()):
                    assert linux.main() == want
            sys.argv = ["linux.py", "--exited", KEY, "x", "2"]   # garbage from a hand-edited launcher: ignored
            assert linux.main() == 0
        finally:
            sys.argv, linux.notify = saved, linux_notify
        assert len(sent) == 1


def handler_home(h, desktop_id="com.discord.libdiscord"):
    conf = {"launcher": os.path.join(h.home, ".local", "bin", "cinder"), "desktop_id": desktop_id}
    linux.save_conf(h.root, conf)
    os.makedirs(os.path.dirname(conf["launcher"]), exist_ok=True)
    open(conf["launcher"], "w").close()
    apps = linux.apps_dir()
    os.makedirs(apps, exist_ok=True)
    path = os.path.join(apps, f"{desktop_id}.url-handler.desktop")
    return conf, path


STOCK_HANDLER = "[Desktop Entry]\nType=Application\nName=Discord URL Handler\nExec=/opt/discord %u\n"


def test_relink_puts_cinders_handler_back_while_stock_discord_starts():
    with temp_root() as h:
        conf, path = handler_home(h)
        want = linux.URL_HANDLER.format(launcher=conf["launcher"], id=conf["desktop_id"])
        with open(path, "w") as f:
            f.write(STOCK_HANDLER)
        t = [0.0]
        writes = []

        def sleep(s):   # stock Discord rewrites it once more, a few seconds in
            t[0] += s
            if t[0] == 4.0:
                with open(path, "w") as f:
                    f.write(STOCK_HANDLER)
            writes.append(open(path).read() == want)
        with contextlib.redirect_stderr(io.StringIO()) as err:
            assert linux.relink(h.root, secs=10, poll=2.0, sleep=sleep, clock=lambda: t[0]) == 0
        assert open(path).read() == want
        assert err.getvalue().count("pointed back") == 2, err.getvalue()
        assert t[0] == 10.0 and not os.path.exists(path + ".cinder")


def test_relink_ends_with_an_uninstall():
    """It runs for two minutes: a Cinder uninstalled meanwhile must not get its link handler back."""
    with temp_root() as h:
        conf, path = handler_home(h)
        t = [0.0]

        def sleep(s):
            t[0] += s
            for gone in (conf["launcher"], path):
                if os.path.exists(gone):
                    os.remove(gone)
        assert linux.relink(h.root, secs=10, poll=2.0, sleep=sleep, clock=lambda: t[0]) == 0
        assert t[0] == 2.0 and not os.path.exists(path)


def test_relink_does_nothing_without_menu_entries():
    with temp_root() as h:
        conf, path = handler_home(h, desktop_id="none")
        assert linux.relink(h.root, secs=0) == 0
        assert not os.listdir(linux.apps_dir())
    with temp_root() as h:   # not installed
        assert linux.relink(h.root, secs=0) == 0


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
    with tempfile.TemporaryDirectory(**LATE) as t:
        conf["launcher"] = os.path.join(t, "cinder")
        text = open(linux.write_launcher(conf, t)).read()
    assert '\n      rm -f "$rt/stock" "$rt/told" "$data/launcher-state.json"\n' in text
    assert '   "$bin" "$@" &\npid=$!' in text and "exit $rc" in text
    # Keep the crash handler's status before logging, then use it to decide whether to restart stock.
    exited = text[text.index('--exited "$want" "$rc" "$secs"'):].splitlines()
    assert [line.strip() for line in exited[1:3]] == ["told=$?", 'say "$said"']
    assert exited[3].strip().startswith(f'[ $told = {linux.EXIT_STOCK} ] && stock "$@"')
    assert "--relink" in text and "[ -n com.discord.libdiscord ]" in text
    assert text.count('exec "$bin" "$@"') == 4   # stock(), Cinder uninstalled from the question or while waiting, a folder others can open


# ---- the shell launcher itself (Linux)

FAKE_PHOENIX = """#!/bin/sh
# A stand-in Phoenix: says how it was started; with Cinder loaded it does what $T/mode says.
echo "ran preload=${LD_PRELOAD:-none} args=$*" >>"$T/runs"
if [ -n "${LD_PRELOAD:-}" ]; then
   case "$(cat "$T/mode" 2>/dev/null)" in
      segv) kill -s SEGV $$ ;;
      exit3) exit 3 ;;
      sleep) sleep 30 ;;
   esac
fi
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
    with open(os.path.join(root, "runtime", "stamp"), "w") as f:
        f.write(linux.stamp(phoenix, runtime))
    conf = {"launcher": os.path.join(t, "cinder"), "python": sys.executable, "cli": os.path.join(PATCHER, "linux.py"),
            "phoenix": phoenix, "runtime": runtime, "desktop_id": "none"}
    launcher = linux.write_launcher(conf, root)
    env = {k: v for k, v in os.environ.items() if k not in ("LD_PRELOAD", "CINDER_DATA_DIR")}
    for k in ("DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "DISPLAY", "WAYLAND_DISPLAY"):   # (no notification)
        env.pop(k, None)
    env.update(T=t, HOME=t, PATH="/usr/bin:/bin")
    return types.SimpleNamespace(root=root, launcher=launcher, env=env, t=t, key=linux.stamp(phoenix, runtime))


def start(s, mode, *args):
    with open(os.path.join(s.t, "mode"), "w") as f:
        f.write(mode)
    with contextlib.suppress(OSError):
        os.remove(os.path.join(s.t, "runs"))
    r = subprocess.run([s.launcher, *args], env=s.env, capture_output=True, text=True, timeout=60)
    runs = open(os.path.join(s.t, "runs")).read().splitlines() if os.path.exists(os.path.join(s.t, "runs")) else []
    return r.returncode, runs


def test_shell_crashes_then_stock_then_retry():
    with tempfile.TemporaryDirectory(**LATE) as t:
        s = shell_home(t)
        rc, runs = start(s, "segv", "discord://-/channels/1")
        assert rc == 128 + signal.SIGSEGV and len(runs) == 1 and "preload=none" not in runs[0], (rc, runs)
        assert state(s.root)["crashes"][s.key]["count"] == 1
        # the second crash in a row: Discord is started again at once, without Cinder, with the link
        rc, runs = start(s, "segv", "discord://-/channels/1")
        assert rc == 0 and len(runs) == 2 and runs[1] == "ran preload=none args=discord://-/channels/1", runs
        assert linux.read_stock(s.root)[0] == s.key
        # and so it stays: no scan, no Cinder
        rc, runs = start(s, "segv")
        assert rc == 0 and runs == ["ran preload=none args="], runs
        # --retry forgets: Cinder again (and the crash counts anew)
        rc, runs = start(s, "segv", "--retry")
        assert rc == 128 + signal.SIGSEGV and len(runs) == 1 and "preload=none" not in runs[0], runs
        assert state(s.root)["crashes"][s.key]["count"] == 1 and linux.read_stock(s.root) is None


def test_shell_discord_opens_in_every_fallback_on_a_disk_that_cannot_be_written():
    """Folders where the launcher writes its files: every write fails, as on a read-only or full disk (also for root)."""
    with tempfile.TemporaryDirectory(**LATE) as t:
        s = shell_home(t)
        rt = os.path.join(s.root, "runtime")
        linux.write_stock(s.root, s.key, "why")
        os.remove(os.path.join(rt, "told"))
        os.makedirs(os.path.join(rt, "told"))
        old = time.time() - 100 * 3600
        os.utime(os.path.join(rt, "told"), (old, old))
        rc, runs = start(s, "ok", "link")
        assert rc == 0 and runs == ["ran preload=none args=link"], (rc, runs)
    with tempfile.TemporaryDirectory(**LATE) as t:    # the first crash can't be counted: Discord opens without Cinder
        s = shell_home(t)
        os.makedirs(os.path.join(s.root, linux.STATE + ".new"))
        for _ in range(2):
            rc, runs = start(s, "segv", "link")
            assert rc == 0 and len(runs) == 2 and runs[1] == "ran preload=none args=link", (rc, runs)
    with tempfile.TemporaryDirectory(**LATE) as t:    # nor when the report fails altogether
        s = shell_home(t)
        text = open(s.launcher).read()
        with open(s.launcher, "w") as f:
            f.write(text.replace(f"py={sys.executable}", "py=/bin/false"))
        rc, runs = start(s, "segv", "link")
        assert rc == 0 and len(runs) == 2 and runs[1] == "ran preload=none args=link", (rc, runs)
        rc, runs = start(s, "exit3")            # not a crash: its status comes back as ever
        assert rc == 3 and len(runs) == 1, (rc, runs)


def test_shell_retry_copies_a_damaged_runtime_again():
    with tempfile.TemporaryDirectory(**LATE) as t:
        s = shell_home(t)
        copy, stamp = (os.path.join(s.root, "runtime", n) for n in ("libcinder.so", "stamp"))
        start(s, "ok", "--retry")
        assert os.path.exists(stamp)
        with open(copy, "wb") as f:
            f.write(b"\x7fELG")      # as long as the good one
        start(s, "ok", "--retry")
        assert not os.path.exists(stamp)


def test_shell_passes_the_exit_status_and_clears_the_count():
    with tempfile.TemporaryDirectory(**LATE) as t:
        s = shell_home(t)
        start(s, "segv")
        rc, runs = start(s, "exit3")
        assert rc == 3 and len(runs) == 1 and state(s.root) is None
        rc, runs = start(s, "ok")   # nothing to report: linux.py is not run at all
        assert rc == 0 and not os.path.exists(os.path.join(s.root, "launcher.log")) or "exited" not in open(
            os.path.join(s.root, "launcher.log")).read()


def test_shell_forwards_sigterm_and_keeps_the_count():
    with tempfile.TemporaryDirectory(**LATE) as t:
        s = shell_home(t)
        start(s, "segv")
        with open(os.path.join(s.t, "mode"), "w") as f:
            f.write("sleep")
        p = subprocess.Popen([s.launcher], env=s.env)
        deadline = time.time() + 20
        while not os.path.exists(os.path.join(s.t, "runs")) and time.time() < deadline:
            time.sleep(0.1)
        time.sleep(0.5)
        p.send_signal(signal.SIGTERM)
        assert p.wait(timeout=20) == 128 + signal.SIGTERM
        assert state(s.root)["crashes"][s.key]["count"] == 1   # neither a crash nor a good run


def test_shell_a_stock_marker_for_another_stamp_is_ignored():
    with tempfile.TemporaryDirectory(**LATE) as t:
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
