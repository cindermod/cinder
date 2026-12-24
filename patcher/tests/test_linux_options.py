"""The options of the `cinder` command on Linux: what the launcher script answers, hands to linux.py or gives to Discord, a
slip of the hand, safe mode, and a Python that is gone. The real script, with a stand-in for Discord, in a temp folder.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_linux_options.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, subprocess, sys, tempfile, unittest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402
from test_linux_crash import LATE, shell_home, start, state, temp_root  # noqa: E402
from test_linux_tell import in_terminal  # noqa: E402


def edit(s, old, new):
    with open(s.launcher) as f:
        text = f.read()
    assert text.count(old) == 1, old
    with open(s.launcher, "w") as f:
        f.write(text.replace(old, new))


def run(s, *args):
    r = subprocess.run([s.launcher, *args], env=s.env, capture_output=True, text=True, timeout=60)
    return r.returncode, r.stdout, r.stderr


def runs(s):
    path = os.path.join(s.t, "runs")
    if not os.path.exists(path):
        return []
    with open(path) as f:
        lines = f.read().splitlines()
    os.remove(path)
    return lines


def test_only_a_slip_of_the_hand_is_taken_for_an_option():
    for word, meant in (("--updtae", "--update"), ("status", "--status"), ("--Doctor", "--doctor"), ("--unistall", "--uninstall"),
                        ("uninstall", "--uninstall"), ("--updates-now", "--update-now"), ("--saef", "--safe"), ("--mod=replace", "--mode")):
        assert linux.near_option(word) == meant, (word, linux.near_option(word))
    # Discord's own, and what a menu entry or another program may pass
    for word in ("--start-minimized", "--url", "--url=discord://x", "--no-sandbox", "--ozone-platform=wayland", "--multi-instance",
                 "-v", "/channels/@me", "--enable-features=UseOzonePlatform", "--phoenix-linux-relaunch"):
        assert linux.near_option(word) is None, (word, linux.near_option(word))


def test_a_typo_in_a_terminal_is_said_and_everything_else_goes_to_discord():
    with tempfile.TemporaryDirectory(**LATE) as t:
        s = shell_home(t)
        rc, said = in_terminal([s.launcher, "--updtae"], s.env)
        assert rc == 2 and "Did you mean" in said and " --update?" in said and not runs(s), said
        rc, said = in_terminal([s.launcher, "--start-minimized"], s.env)
        assert rc == 0 and "Discord gets it" in said and runs(s)[0].endswith("args=--start-minimized"), said
        for args in (("--", "--updtae"), ("discord://-/channels/1",)):
            rc, said = in_terminal([s.launcher, *args], s.env)
            assert rc == 0 and "cinder:" not in said and runs(s)[0].endswith("args=" + " ".join(args)), said
        # from a menu entry or at sign-in nobody reads it: Discord starts, whatever the word is
        assert run(s, "--updtae")[0] == 0 and runs(s)[0].endswith("args=--updtae")


def test_the_version_needs_no_python():
    with tempfile.TemporaryDirectory(**LATE) as t:
        s = shell_home(t)
        conf = {"launcher": s.launcher, "python": "/nowhere/python3", "cli": "/nowhere/linux.py", "phoenix": os.path.join(t, "discord"),
                "runtime": os.path.join(t, "libcinder.so"), "desktop_id": "none", "version": "0.14.0+abc1234 (dev)"}
        linux.write_launcher(conf, s.root)
        rc, out, err = run(s, "--version")
        assert (rc, out) == (0, "Cinder 0.14.0+abc1234 (dev)\n") and not runs(s), err


def test_help_is_short_and_for_users():
    for args, want in ((["--help"], linux.HELP + "\n"), (["-h"], linux.HELP + "\n")):
        out = subprocess.run([sys.executable, os.path.join(PATCHER, "linux.py"), *args], capture_output=True, text=True, timeout=60)
        assert out.returncode == 0 and out.stdout == want, out
    assert len(linux.HELP.splitlines()) < 30 and max(map(len, linux.HELP.splitlines())) <= 80 and "LD_PRELOAD" not in linux.HELP
    dev = subprocess.run([sys.executable, os.path.join(PATCHER, "linux.py"), "--help-dev"], capture_output=True, text=True, timeout=60)
    assert dev.returncode == 0 and "LD_PRELOAD" in dev.stdout and "--phoenix" in dev.stdout
    for name in linux.OPTIONS:      # each is in the text, and the script knows it
        assert name in linux.HELP, name
        assert name + "|" in linux.LAUNCHER or name + ")" in linux.LAUNCHER, name


def test_repair_mode_and_channel_go_to_the_installer():
    if os.name != "posix":
        raise unittest.SkipTest("runs sh")
    with tempfile.TemporaryDirectory(**LATE) as t:
        s = shell_home(t)
        with open(os.path.join(s.root, "install.sh"), "w") as f:
            f.write('echo "install.sh $*"\n')
        for args, want in ((["--repair"], "--repair"), (["--update"], "--update"), (["--mode", "alongside"], "--repair --mode alongside"),
                           (["--mode=replace"], "--repair --mode replace"), (["--channel", "ptb"], "--update --channel ptb"),
                           (["--repair", "--channel", "stable"], "--repair --channel stable"),
                           (["--uninstall", "--keep-phoenix"], "--uninstall --keep-phoenix"),
                           (["--purge", "--keep-phoenix"], "--uninstall --purge --keep-phoenix")):
            rc, out, err = run(s, *args)
            assert (rc, out) == (0, f"install.sh {want}\n"), (args, out, err)
        rc, out, err = run(s, "--mode", "both")
        assert rc == 2 and "invalid choice" in err and not runs(s)


def test_keep_phoenix_alone_does_not_start_discord():
    with tempfile.TemporaryDirectory(**LATE) as t:
        s = shell_home(t)
        linux.save_conf(s.root, {"phoenix": os.path.join(t, "discord"), "runtime": os.path.join(t, "libcinder.so")})
        rc, out, err = run(s, "--keep-phoenix")
        assert rc == 1 and "goes with --uninstall" in err and not runs(s), (rc, err)


def test_an_install_that_is_not_complete_names_the_installer():
    with temp_root() as h:
        try:
            linux.update(h.root)
        except SystemExit as e:
            assert "not complete" in str(e.code) and linux.ONE_LINE in str(e.code), e.code
        else:
            raise AssertionError("it has nothing to run")


def test_safe_mode_is_for_one_start_and_counts_for_nothing():
    with tempfile.TemporaryDirectory(**LATE) as t:
        s = shell_home(t)
        discord = os.path.join(t, "discord")
        with open(discord) as f:
            text = f.read()
        with open(discord, "w") as f:
            f.write(text.replace("args=$*", "safe=${CINDER_SAFE:-no}${CINDERLAUNCH_SAFE:+ left over} args=$*"))
        key = linux.stamp(discord, os.path.join(t, "libcinder.so"))
        with open(os.path.join(s.root, "runtime", "stamp"), "w") as f:
            f.write(key)
        linux.write_stock(s.root, key, "Discord closed 2 times")
        rc, said = start(s, "ok", "--safe", "link")
        assert rc == 0 and len(said) == 1 and "preload=none" not in said[0] and said[0].endswith("safe=1 args=link"), said
        assert linux.read_stock(s.root)     # the next start is as it was
        rc, said = start(s, "ok")
        assert said == ["ran preload=none safe=no args="], said
        os.remove(os.path.join(s.root, "runtime", "stock"))
        s.env["CINDER_SAFE"] = "1"          # left over from a Discord that restarted itself
        rc, said = start(s, "ok")
        assert said[0].endswith("safe=no args=") and "preload=none" not in said[0], said
        # a crash there isn't the plugins' fault: Discord without Cinder, and no count
        rc, said = start(s, "segv", "--safe")
        assert rc == 0 and len(said) == 2 and said[1] == "ran preload=none safe=no args=", said
        assert state(s.root) is None and linux.read_stock(s.root) is None


def test_safe_mode_outlives_an_update_of_cinder_before_the_start():
    with tempfile.TemporaryDirectory(**LATE) as t:
        s = shell_home(t)
        discord = os.path.join(t, "discord")
        with open(discord) as f:
            text = f.read()
        with open(discord, "w") as f:
            f.write(text.replace("args=$*", "safe=${CINDER_SAFE:-no} args=$*"))
        with open(os.path.join(s.root, "runtime", "stamp"), "w") as f:
            f.write(linux.stamp(discord, os.path.join(t, "libcinder.so")))
        update = os.path.join(s.root, "update.json")
        with open(update, "w") as f:
            f.write('{"state": "staged"}')
        cli = os.path.join(t, "cli.py")     # the new release goes in, and the launcher starts again
        with open(cli, "w") as f:
            f.write(f"import os, sys\nif '--apply-staged' in sys.argv:\n    os.remove({update!r})\n    sys.exit({linux.EXIT_RELAUNCH})\n"
                    "sys.exit(1)\n")
        edit(s, f"cli={os.path.join(PATCHER, 'linux.py')}\n", f"cli={cli}\n")
        rc, said = start(s, "ok", "--safe", "link")
        assert rc == 0 and not os.path.exists(update) and said[0].endswith("safe=1 args=link"), said


def test_safe_mode_while_discord_is_open_would_change_nothing():
    with tempfile.TemporaryDirectory(**LATE) as t:
        s = shell_home(t)
        cli = os.path.join(t, "cli.py")
        with open(cli, "w") as f:
            f.write("import sys\nsys.exit(0 if '--running' in sys.argv else 1)\n")
        edit(s, f"cli={os.path.join(PATCHER, 'linux.py')}\n", f"cli={cli}\n")
        rc, said = start(s, "ok", "--safe")
        assert rc == 1 and not said


def test_another_python_takes_over_when_the_first_is_gone():
    with tempfile.TemporaryDirectory(**LATE) as t:
        s = shell_home(t)
        edit(s, f"py={sys.executable}\n", "py=/gone/venv/bin/python3\n")
        tools = os.path.join(t, "tools")
        os.makedirs(tools)

        def python(name, text):
            with open(os.path.join(tools, name), "w") as f:
                f.write("#!/bin/sh\n" + text)
            os.chmod(os.path.join(tools, name), 0o755)
        s.env["PATH"] = tools + ":/usr/bin:/bin"
        for name in ("python3", *(f"python3.{n}" for n in range(9, 15))):
            python(name, "exit 1\n")        # too old
        rc, out, err = run(s, "--status")
        assert rc == 1 and "Python 3.9 or newer" in err and not out, (rc, out, err)
        rc, said = start(s, "ok")           # a start with nothing to prepare never needed one
        assert rc == 0 and "preload=none" not in said[0]
        python("python3.12", f'exec {sys.executable} "$@"\n')
        rc, out, err = run(s, "--help")
        assert rc == 0 and out == linux.HELP + "\n", err


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print("ok  ", name)
            except unittest.SkipTest as e:
                print("skip", name, e)
