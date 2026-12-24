"""What the Linux launcher tells the user: a notification also without notify-send, in a terminal the text itself, and that
a Discord build has expired. The real shell script and linux.py with stand-ins for Discord, notify-send, gdbus, kdialog and
zenity, in a temp folder.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_tell.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib, io, os, subprocess, sys, tempfile, time, unittest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402
from test_linux_crash import LATE, shell_home, temp_root  # noqa: E402

TITLE, TEXT = "Cinder's \"title\"", "A back\\slash, 'quotes' and $HOME"


def tools(t, **scripts):
    """A PATH with these programs and without the real ones of that kind."""
    d = os.path.join(t, "tools")
    os.makedirs(d, exist_ok=True)
    for n in ("sh", "sed", "stat", "cat", "date", "find", "grep", "tail", "sleep", "rm", "mktemp", "mkdir", "id", "nice", "true", "touch", "cmp"):
        for real in ("/usr/bin/" + n, "/bin/" + n):
            if os.path.exists(real) and not os.path.lexists(os.path.join(d, n)):
                os.symlink(real, os.path.join(d, n))
    for name, text in scripts.items():
        with open(os.path.join(d, name.replace("_", "-")), "w") as f:
            f.write("#!/bin/sh\n" + text + "\n")
        os.chmod(os.path.join(d, name.replace("_", "-")), 0o755)
    return d


def wait_for(path, secs=10):
    end = time.time() + secs
    while time.time() < end:
        with contextlib.suppress(OSError):
            with open(path) as f:
                text = f.read()
            if text.endswith("\n"):
                return text
        time.sleep(0.05)
    return ""


NOTE = 'printf "%s|" "$(basename "$0")" "$@" >"$T/said.new"; echo >>"$T/said.new"; mv "$T/said.new" "$T/said"'


def test_a_notification_takes_the_first_way_that_works():
    if not sys.platform.startswith("linux"):
        raise unittest.SkipTest("Linux")
    bus, screen = {"DBUS_SESSION_BUS_ADDRESS": "unix:path=/x"}, {"DISPLAY": ":9"}
    quoted = "'Cinder\\'s \"title\"'|'A back\\\\slash, \\'quotes\\' and $HOME'|"
    for scripts, env, want in (
            ({"notify_send": NOTE, "gdbus": NOTE}, bus, f"notify-send|-a|Cinder|{TITLE}|{TEXT}|"),
            ({"notify_send": "exit 1", "gdbus": NOTE, "kdialog": NOTE}, {**bus, **screen}, quoted),     # nobody shows it
            ({"gdbus": NOTE}, bus, quoted),
            ({"gdbus": NOTE, "kdialog": NOTE, "zenity": NOTE}, screen, f"kdialog|--title|{TITLE}|--passivepopup|{TEXT}|15|"),
            ({"gdbus": "exit 1", "zenity": NOTE}, {**bus, **screen}, f"zenity|--info|--title={TITLE}|--text={TEXT}|"),
            ({"gdbus": NOTE, "zenity": NOTE}, {}, "")):     # neither a bus nor a screen
        with tempfile.TemporaryDirectory(**LATE) as t:
            d = tools(t, mv='exec /bin/mv "$@"', basename='exec /usr/bin/basename "$@"', **scripts)
            subprocess.run(["sh", "-c", linux.NOTIFY, "sh", TITLE, TEXT], env={"PATH": d, "T": t, **env}, capture_output=True, timeout=20)
            said = open(os.path.join(t, "said")).read() if os.path.exists(os.path.join(t, "said")) else ""
            assert want in said and bool(want) == bool(said), (scripts, said)


def test_python_and_the_launcher_say_it_the_same_way_and_wait_for_nobody():
    if not sys.platform.startswith("linux"):
        raise unittest.SkipTest("Linux")
    with tempfile.TemporaryDirectory(**LATE) as t:
        saved = dict(os.environ)
        os.environ.update(PATH=tools(t, notify_send="sleep 4; echo x >\"$T/said\""), T=t)
        try:
            t0 = time.monotonic()
            linux.notify(TITLE, TEXT)
            assert time.monotonic() - t0 < 3.5
            assert wait_for(os.path.join(t, "said")) == "x\n"
        finally:
            os.environ.clear()
            os.environ.update(saved)
    with tempfile.TemporaryDirectory(**LATE) as t:
        s = shell_home(t)
        linux.write_stock(s.root, s.key, "the reason")
        os.remove(os.path.join(s.root, "runtime", "told"))
        s.env["PATH"] = tools(t, notify_send="sleep 30")
        t0 = time.monotonic()
        subprocess.run([s.launcher], env=s.env, timeout=60)
        assert time.monotonic() - t0 < 20 and open(os.path.join(t, "runs")).read() == "ran preload=none args=\n"


def in_terminal(cmd, env):
    """(exit status, what the program printed), run in a terminal."""
    import pty
    me, its = pty.openpty()
    try:
        p = subprocess.Popen(cmd, env=env, stdin=its, stdout=its, stderr=its, start_new_session=True)
        os.close(its)
        out = b""
        with contextlib.suppress(OSError):      # EIO: the last one with the terminal is gone
            while chunk := os.read(me, 4096):
                out += chunk
        return p.wait(timeout=60), out.decode().replace("\r\n", "\n")
    finally:
        os.close(me)


def test_in_a_terminal_the_reason_is_printed():
    with tempfile.TemporaryDirectory(**LATE) as t:
        s = shell_home(t)
        linux.write_stock(s.root, s.key, "Discord closed 2 times")
        os.remove(os.path.join(s.root, "runtime", "told"))
        rc, said = in_terminal([s.launcher], s.env)
        assert rc == 0 and "cinder: Discord started without Cinder: Discord closed 2 times. " in said, said


# ---- an expired Discord

def expired_home(t, owned):
    s = shell_home(t)
    log = os.path.join(t, "discord-desktop.log")
    with open(log, "w") as f:
        f.write('{"step":"logging"}\n{"msg":"This build has expired"}\n')
    folder = os.path.join(t, "phoenix")
    os.makedirs(folder)
    if owned:
        for path, text in ((os.path.join(folder, ".cinder-phoenix"), "2.0.1\nstable\n"),
                           (os.path.join(s.root, "install.conf"), f"phoenix_owned={folder}\n"),
                           (os.path.join(s.root, "install.sh"), 'echo "$@" >>"$T/checks"; rm -f "$CINDER_DATA_DIR/runtime/check-failed"\n')):
            with open(path, "w") as f:
                f.write(text)
        with open(os.path.join(s.root, "update.json"), "w") as f:
            f.write("{}")
    saved = linux.PHOENIX_LOG, linux.CHECK_DELAY
    linux.PHOENIX_LOG, linux.CHECK_DELAY = log, 1
    try:
        s.launcher = linux.write_launcher({**CONF(s, t), "desktop_id": "none"}, s.root)
    finally:
        linux.PHOENIX_LOG, linux.CHECK_DELAY = saved
    linux.save_conf(s.root, CONF(s, t))
    s.log = log
    return s


def CONF(s, t):
    # (linux.py looks for Discord's log in HOME, and the launcher where it was told)
    return {"launcher": os.path.join(t, "cinder"), "python": sys.executable, "cli": os.path.join(PATCHER, "linux.py"),
            "phoenix": os.path.join(t, "discord"), "runtime": os.path.join(t, "libcinder.so"), "desktop_id": "none"}


def test_an_expired_discord_is_said_once_and_the_next_start_asks_for_a_new_one():
    with temp_root() as h:
        os.makedirs(os.path.join(h.home, "x"))
        s = expired_home(os.path.join(h.home, "x"), owned=True)
        saved, linux.PHOENIX_LOG = linux.PHOENIX_LOG, s.log
        calls = []
        try:
            with contextlib.redirect_stderr(io.StringIO()):
                for _ in range(2):
                    linux.tell_expired(s.root, lambda *a: calls.append(a))
            assert len(calls) == 1 and "--update-discord" in calls[0][1] and "open it again" in calls[0][1], calls
            old = time.time() - 20 * 3600
            os.utime(os.path.join(s.root, "runtime", "expired"), (old, old))
            with contextlib.redirect_stderr(io.StringIO()):
                linux.tell_expired(s.root, lambda *a: calls.append(a))
            assert len(calls) == 2       # still expired a day later
        finally:
            linux.PHOENIX_LOG = saved
        checks = os.path.join(s.t, "checks")
        assert not os.path.exists(checks)
        for n in (1, 2):    # at every start, until it is another Discord
            subprocess.run([s.launcher], env=s.env, timeout=60)
            assert open(checks).read().splitlines() == ["--check-update --gui"] * n
        # not while Discord is open: that start only hands it a link
        with open(s.launcher) as f:
            text = f.read()
        cli = os.path.join(s.t, "cli.py")
        with open(cli, "w") as f:
            f.write("import sys\nsys.exit('--running' not in sys.argv)\n")
        with open(s.launcher, "w") as f:
            f.write(text.replace(f"cli={os.path.join(PATCHER, 'linux.py')}", f"cli={cli}"))
        subprocess.run([s.launcher, "link"], env=s.env, timeout=60)
        assert len(open(checks).read().splitlines()) == 2
        with open(s.launcher, "w") as f:
            f.write(text)
        with open(os.path.join(s.t, "discord"), "a") as f:
            f.write("# another build\n")
        with open(os.path.join(s.root, "runtime", "stamp"), "w") as f:
            f.write(linux.stamp(os.path.join(s.t, "discord"), os.path.join(s.t, "libcinder.so")))
        subprocess.run([s.launcher], env=s.env, timeout=60)
        assert len(open(checks).read().splitlines()) == 2 and not os.path.exists(os.path.join(s.root, "runtime", "expired"))


def test_the_launcher_looks_once_discord_is_up():
    with tempfile.TemporaryDirectory(**LATE) as t:
        s = expired_home(t, owned=False)
        cli = os.path.join(t, "cli.py")
        with open(cli, "w") as f:
            f.write('import os, sys; open(os.environ["T"] + "/calls", "a").write(" ".join(sys.argv[1:]) + "\\n")\n')
        with open(s.launcher) as f:
            text = f.read()
        with open(s.launcher, "w") as f:
            f.write(text.replace(f"cli={os.path.join(PATCHER, 'linux.py')}", f"cli={cli}"))
        subprocess.run([s.launcher], env=s.env, timeout=60)     # (Discord is closed by then: the user gave up)
        assert wait_for(os.path.join(t, "calls")) == "--expired\n"
        os.remove(os.path.join(t, "calls"))
        with open(s.log, "w") as f:
            f.write('{"step":"logging"}\nall is well\n')
        subprocess.run([s.launcher], env=s.env, timeout=60)
        time.sleep(1.5)
        assert not os.path.exists(os.path.join(t, "calls"))


def test_a_discord_cinder_did_not_download_is_the_users_to_update():
    with temp_root() as h:
        t = os.path.join(h.home, "x")
        os.makedirs(t)
        s = expired_home(t, owned=False)
        advice = linux.expiry_advice(s.root)
        assert "the way you installed it" in advice and "--update-discord" not in advice
        with contextlib.suppress(SystemExit):
            linux.update_discord(s.root)
            raise AssertionError("it has nothing to run")
        saved, linux.PHOENIX_LOG = linux.PHOENIX_LOG, s.log
        try:
            with contextlib.redirect_stderr(io.StringIO()):
                linux.tell_expired(s.root, lambda *a: None)
        finally:
            linux.PHOENIX_LOG = saved
        assert open(os.path.join(s.root, "runtime", "expired")).read().split("\n")[1] == ""     # no check at the next start


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print("ok  ", name)
            except unittest.SkipTest as e:
                print("skip", name, e)
