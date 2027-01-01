"""install.sh never replaces or deletes the folder of a Discord that is open: it asks, closes Discord and opens it again, or it
stops before anything is changed. Runs the script's own functions in a made-up home. Discord is a small program made here, and
the release, the scan and the download are stand-ins.  python3 -m pytest install/tests/test_open_discord.py
"""
import json
import os
import shutil
import subprocess
import sys
import time

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_found_discord import INSTALL, record, running, sh  # noqa: E402

PATCHER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "patcher")
pytestmark = pytest.mark.skipif(sys.platform != "linux" or not shutil.which("cc"), reason="needs Linux and cc")
STOP = "Discord is open. Quit Discord completely (also in the tray), then run this again. Nothing was changed."
ASKS = "Discord is open. Close it, and open it again when this is done? If you are in a call, it ends. [y/N]"
CLOSE, FORCE, OURS, UNUSED = "Discord is open. Close it", "End it by force?", "Cinder downloaded Discord's new app (", "no longer uses it"

# Its main program saves at a SIGTERM and ends. The helper program it starts ends with it, and writes down when it was told to.
PROGRAM = r"""
#include <fcntl.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
static const char *file;
static void told(int sig) { (void)sig; close(open(file, O_CREAT | O_WRONLY, 0600)); if (strstr(file, "/saved")) _exit(0); }
int main(int argc, char **argv) {
    static char path[4096];
    if (argc < 2) return 2;
    int helper = fork() == 0, stubborn = argc > 2;
    pid_t parent = getppid();
    strcat(strcpy(path, argv[1]), helper ? "/helper-told" : "/saved");
    file = path;
    signal(SIGTERM, stubborn ? SIG_IGN : told);
    if (!helper) close(open(strcat(strcpy(malloc(4096), argv[1]), "/runs"), O_CREAT | O_WRONLY, 0600));
    for (int i = 0; i < 1200 && (!helper || getppid() == parent); i++) usleep(50000);
    return 0;
}
"""

# A real run up to its end. What a release brings, and how Discord comes, are stand-ins.
RUN = r"""
trap cleanup EXIT
dry_run=
draw_plan() { plan_title=$1; echo "plan: $1"; }
download() { echo "downloads $2" >>"$HOME/downloads"; }
unpack_phoenix() { mkdir -p "$2/bin"; printf '\177ELF' >"$2/bin/discord-phoenix"; echo '{}' >"$2/discord-packaging.json"; echo new >"$2/new"; }
linux_unpack() { :; }
linux_install() { :; }
linux_mode() { :; }
save_record() { :; }
script_asset() { a_size=1 a_url=script a_sha=x; }
"""
NEWER = "maybe_newer() { return 0; }\n"


@pytest.fixture(scope="module")
def program(tmp_path_factory):
    d = tmp_path_factory.mktemp("program")
    (d / "discord.c").write_text(PROGRAM)
    subprocess.run(["cc", "-o", str(d / "discord"), str(d / "discord.c")], check=True, timeout=60)
    return d / "discord"


class Home:
    """A home with Cinder and the Discord it downloaded."""
    def __init__(self, home, program):
        self.home, self.program, self.began = home, program, []
        self.own = home / ".local" / "opt" / "cinder-phoenix"
        self.exe = self.copy(self.own)
        time.sleep(0.05)   # (the marker is the last file of an install: clearly later than the others, however coarse the clock)
        (self.own / ".cinder-phoenix").write_text("2.0.100\npinned\n")
        time.sleep(0.05)
        record(home, self.exe)
        self.data = home / ".local" / "share" / "cinder"
        with open(self.data / "install.conf", "a") as f:
            f.write(f"phoenix_owned={self.own}\ndiscord_build=2.0.100\n")
        bin = home / ".local" / "bin"
        bin.mkdir(parents=True)
        (bin / "cinder").write_text(f"#!/bin/sh\n# Discord (Phoenix) with Cinder 1. Written by `linux.py --install`\ndata={self.data}\necho cinder >>'{home}/opened'\n")
        (bin / "cinder").chmod(0o755)

    def copy(self, folder):
        exe = folder / "bin" / "discord-phoenix"
        exe.parent.mkdir(parents=True)
        shutil.copy(self.program, exe)
        (folder / "discord-packaging.json").write_text("{}")
        return exe

    def open(self, exe=None, *more):
        (self.home / "runs").unlink(missing_ok=True)
        p = subprocess.Popen([str(exe or self.exe), str(self.home), *more], env={"HOME": str(self.home), "PATH": "/usr/bin:/bin"})
        self.began.append(p)
        self.wait("runs")
        return p

    def wait(self, name):
        end = time.monotonic() + 20
        while not (self.home / name).exists():
            assert time.monotonic() < end, f"no {name}"
            time.sleep(0.02)

    def run(self, tail="do_install", keys=None, **how):
        return sh(self.home, RUN + tail, keys=keys, **{"action": "update", "DISPLAY": ":9", **how})

    def there(self, name):
        return (self.home / name).exists()

    def new(self):
        return (self.own / "new").exists()


@pytest.fixture
def h(tmp_path, program):
    home = Home(tmp_path, program)
    yield home
    for p in home.began:
        p.kill()
        p.wait()


def test_nobody_to_ask(h):
    """It stops before the download, also with --yes."""
    p = h.open()
    for how in ({}, {"yes": "1"}, {"action": "install", "yes": "1", "channel": "stable"}):
        code, said = h.run(NEWER + "do_install", **how)
        assert code == 1 and STOP in said and not h.there("downloads") and not h.new() and p.poll() is None, said
    assert not h.there("saved") and not h.there("opened")


def test_a_yes_closes_it_and_opens_it_again(h):
    p = h.open()
    code, said = h.run(NEWER + "do_install", keys=[(CLOSE, b"y\r")])
    assert code == 0 and ASKS in said and "Close Discord" in said, said
    assert p.wait(5) == 0 and h.there("saved") and not h.there("helper-told"), said     # (only its main program was told)
    assert h.new() and "Discord opens again now, with Cinder." in said and "as always" not in said, said
    h.wait("opened")
    assert (h.home / "opened").read_text() == "cinder\n"
    assert sorted(d.name for d in h.own.parent.iterdir()) == [".cinder-phoenix.cinder-old", "cinder-phoenix"]     # (until the new one has run)


def test_a_no_changes_nothing(h):
    p = h.open()
    code, said = h.run(NEWER + "do_install", keys=[(CLOSE, b"\r")])
    assert code == 1 and ASKS in said and "cancelled" in said and p.poll() is None, said
    assert not h.there("downloads") and not h.new() and not h.there("opened")


def test_without_a_desktop_it_promises_no_opening(h):
    h.open()
    code, said = h.run(NEWER + "do_install", keys=[(CLOSE, b"y\r")], DISPLAY="", WAYLAND_DISPLAY="")
    assert code == 0 and "Discord is open. Close it to go on?" in said and "Open Discord from your app menu." in said, said
    time.sleep(0.3)
    assert h.new() and not h.there("opened")


def test_opened_again_during_the_download(h):
    """Closed for the update, and then the user opened it again: the last look, right before the two renames."""
    h.open()
    again = f"""unpack_phoenix() {{ mkdir -p "$2/bin"; printf '\\177ELF' >"$2/bin/discord-phoenix"; rm "$HOME/runs"
'{h.exe}' "$HOME" >/dev/null 2>&1 & while [ ! -e "$HOME/runs" ]; do sleep 0.1; done; }}
"""
    code, said = h.run(NEWER + again + "do_install", keys=[(CLOSE, b"y\r")])
    try:
        assert code == 1 and STOP in said and not h.new() and h.exe.exists(), said
        assert list(h.own.parent.iterdir()) == [h.own]
    finally:
        sh(h.home, f"dry_run=; for p in $(programs_in '{h.own}'); do kill -KILL $p; done")


def test_opened_during_the_download_and_somebody_to_ask(h):
    """Not open at first, so the question comes after the download. The new one is only put in after a yes."""
    opens = f"""download() {{ [ -e "$HOME/runs" ] || {{ '{h.exe}' "$HOME" >/dev/null 2>&1 & while [ ! -e "$HOME/runs" ]; do sleep 0.1; done; }}; }}\n"""
    code, said = h.run(NEWER + opens + "do_install", keys=[(CLOSE, b"y\r")])
    assert code == 0 and ASKS in said and h.there("saved") and h.new(), said


def test_one_that_does_not_close(h):
    """Nothing is ended by force without a further yes."""
    p = h.open(None, "stubborn")
    quick = NEWER + "QUIT_SECS=1\n"
    code, said = h.run(quick + "do_install", keys=[(CLOSE, b"y\r"), (FORCE, b"\r")])
    assert code == 1 and "Discord is still open. End it by force?" in said and STOP in said and p.poll() is None and not h.new(), said
    code, said = h.run(quick + "do_install", keys=[(CLOSE, b"y\r"), (FORCE, b"y\r")])
    assert code == 0 and p.wait(5) == -9 and h.new(), said


def test_a_run_that_stops_after_it_closed_discord(h):
    p = h.open()
    fails = 'unpack_phoenix() { echo "a full disk"; return 1; }\n'
    code, said = h.run(NEWER + fails + "do_install", keys=[(CLOSE, b"y\r")])
    assert code == 1 and "a full disk" in said and p.wait(5) == 0 and not h.new(), said
    h.wait("opened")


@pytest.mark.parametrize("mode,line", [("replace", "Quit Discord and open it again to use the new version."), ("alongside", "Quit Discord and open Cinder again to use the new version.")])
def test_only_cinder_is_replaced(h, mode, line):
    """Discord stays open, without a question."""
    p = h.open()
    code, said = h.run(action="repair", yes="1", mode=mode)
    assert code == 0 and line in said and "from your app menu" not in said and p.poll() is None and not h.there("opened"), said
    p.kill()
    p.wait()
    code, said = h.run(action="repair", yes="1", mode=mode)
    assert code == 0 and "from your app menu" in said and "Quit Discord" not in said, said


def test_a_first_install_for_a_discord_that_is_open(h):
    shutil.rmtree(h.data)
    mine = h.home / "Downloads" / "phx"
    p = h.open(h.copy(mine))
    code, said = h.run(action="install", yes="1", phoenix_arg=mine)
    assert code == 0 and "Quit Discord first, also in the tray. Open Discord from your app menu." in said and p.poll() is None, said


@pytest.mark.parametrize("answer", ["yes", "no", "none"])
def test_in_a_window(h, answer):
    """From the launcher's check, or --window. Without a program for a window it stops, with a notification."""
    tools = h.home / "tools"
    tools.mkdir()
    (tools / "zenity").write_text('#!/bin/sh\nprintf "%s\\n" "$@" >>"$HOME/zenity"\nexit ' + str(int(answer != "yes")) + "\n")
    (tools / "notify-send").write_text('#!/bin/sh\necho "$6" >>"$HOME/note"\n')
    for f in tools.iterdir():
        f.chmod(0o755)
    p = h.open()
    hide = "" if answer != "none" else 'need() { case $1 in zenity | kdialog) return 1 ;; esac; command -v "$1" >/dev/null 2>&1; }\n'
    code, said = h.run(NEWER + hide + "do_install", gui="1", yes="1", PATH=f"{tools}:{os.environ['PATH']}")
    if answer == "none":
        assert code == 1 and STOP in said and "Quit Discord completely" in (h.home / "note").read_text(), said
    else:
        shown = (h.home / "zenity").read_text()
        assert ASKS[:-6] in shown and "--ok-label=Close Discord\n--cancel-label=Cancel\n--default-cancel\n" in shown, shown
    assert h.new() == (answer == "yes") and (p.poll() is None) == (answer != "yes"), said


def test_the_launchers_check_opens_nothing_itself(h):
    """It runs before the launcher opens Discord."""
    h.open()
    code, said = h.run(NEWER + "do_install", keys=[(CLOSE, b"y\r")], CINDERLAUNCH_CHECKED="1")
    time.sleep(0.3)
    assert code == 0 and h.new() and not h.there("opened"), said


def test_an_unsupported_discord_that_would_be_downloaded(h):
    """--check-update: asked before Cinder is paused for it."""
    p = h.open()
    tail = 'offers=$work/offers; echo "Latest|2.0.200|u|s|5|0|stable" >"$offers"; offered=2.0.200 current=2.0.100; find_phoenix; ask_unsupported 2.0.200'
    code, said = h.run(tail, keys=[("What now?", b"\r"), (CLOSE, b"\r")], action="check")
    assert code == 1 and "cancelled" in said and p.poll() is None and not (h.data / "paused").exists(), said


UNINSTALL = """linux_uninstall() { :; }
remove_installer_files() { :; }
do_uninstall"""


def test_an_uninstall_with_the_download(h):
    p = h.open()
    code, said = h.run(UNINSTALL, action="uninstall", keys=[(OURS, b"\r"), (CLOSE, b"\r")])
    assert code == 1 and "Discord is open. Close it to go on?" in said and p.poll() is None and h.exe.exists(), said
    code, said = h.run(UNINSTALL, action="uninstall", keys=[(OURS, b"\r"), (CLOSE, b"y\r")])
    assert code == 0 and p.wait(5) == 0 and h.there("saved") and not h.own.exists() and not h.there("opened"), said


def test_an_uninstall_that_keeps_discord(h):
    """Cinder in it would go on writing its link handler, so it is closed too, where somebody can say yes. It opens again."""
    p = h.open()
    code, said = h.run("do_uninstall", action="uninstall", keep_phoenix="1", keys=[(CLOSE, b"\r")])
    assert code == 1 and ASKS in said and p.poll() is None, said
    code, said = h.run('linux_uninstall() { rm "$bindir/cinder"; }\nopen_detached() { echo "opens $1"; }\nremove_installer_files() { :; }\ndo_uninstall',
                       action="uninstall", keep_phoenix="1", keys=[(CLOSE, b"y\r")])
    assert code == 0 and p.wait(5) == 0 and f"opens {h.exe}" in said, said
    p = h.open()
    code, said = h.run(UNINSTALL, action="uninstall")
    assert code == 0 and p.poll() is None and h.exe.exists(), said


def test_an_uninstall_and_discord_is_opened_again(h):
    """Its folder stays, and so do the record and the script for the next try."""
    opens = f"linux_uninstall() {{ '{h.exe}' \"$HOME\" >/dev/null 2>&1 & while [ ! -e \"$HOME/runs\" ]; do sleep 0.1; done; }}\n"
    code, said = h.run(opens + 'remove_installer_files() { echo "removes the record"; }\ndo_uninstall', action="uninstall", keys=[(OURS, b"\r")])
    try:
        assert code == 1 and "Discord was opened again, so its files are still there." in said and "install.sh' --uninstall" in said, said
        assert h.exe.exists() and "removes the record" not in said, said
    finally:
        sh(h.home, f"dry_run=; for p in $(programs_in '{h.own}'); do kill -KILL $p; done")


def test_another_program_beside_discord(h):
    """--phoenix can name a program that lies among others. Those are no Discord, and nobody closes them."""
    shutil.rmtree(h.data)
    shutil.rmtree(h.own)
    tools = h.home / "tools"
    tools.mkdir()
    for name in ("discord-phoenix", "other"):
        shutil.copy(h.program, tools / name)
    record(h.home, tools / "discord-phoenix")
    other = h.open(tools / "other")
    code, said = h.run(UNINSTALL, action="uninstall", keys=[])
    assert code == 0 and "is open" not in said and other.poll() is None, said
    p = h.open(tools / "discord-phoenix")
    code, said = h.run(UNINSTALL, action="uninstall", keys=[(CLOSE, b"y\r")])
    assert code == 0 and ASKS in said and p.wait(5) == 0 and other.poll() is None, said


def test_a_folder_that_is_not_cinders(h):
    """--dir names one with other things in it. Cinder doesn't touch that, so what runs from there isn't closed either."""
    mine = h.home / "programs"
    p = h.open(h.copy(mine))
    (mine / "discord-packaging.json").unlink()
    code, said = h.run(NEWER + "do_install", action="install", channel="stable", dir_arg=mine, keys=[(UNUSED, b"\r"), (INSTALL, b"\r")])
    assert code == 1 and "has files Cinder did not put there" in said and "is open" not in said and p.poll() is None, said


def test_the_copy_that_is_no_longer_used(h):
    """--phoenix with another one: the old copy is removed, once Discord is closed."""
    p, other = h.open(), h.home / "Downloads" / "phx"
    h.copy(other)
    code, said = h.run(action="repair", yes="1", phoenix_arg=other)
    assert code == 1 and STOP in said and h.exe.exists() and p.poll() is None, said
    code, said = h.run(action="repair", phoenix_arg=other, keys=[(UNUSED, b"\r"), (CLOSE, b"y\r")])
    assert code == 0 and not h.own.exists() and p.wait(5) == 0, said


def test_the_old_app_that_somebody_still_uses(h):
    """An older installer replaced it under the open Discord: it isn't deleted by the way."""
    old = h.own.parent / ".cinder-phoenix.cinder-old"
    exe = h.copy(old)
    (old / ".cinder-phoenix").write_text("2.0.99\npinned\n")
    p = h.open(exe)
    code, said = h.run("phoenix_leftovers")
    assert code == 0 and exe.exists(), said
    code, said = h.run(NEWER + "do_install", yes="1")
    assert code == 1 and STOP in said and exe.exists(), said
    p.kill()
    p.wait()
    end = time.monotonic() + 20
    while running(h.home):   # (its helper program ends a moment later)
        assert time.monotonic() < end, running(h.home)
        time.sleep(0.02)
    assert h.run("phoenix_leftovers")[0] == 0 and not old.exists()


def test_the_old_app_stays_while_the_new_one_is_tried(h):
    """patcher/linux_discord.py put a new Discord in and needs the old one, should the new one crash. When its state can't be read, it stays too."""
    old, state = h.own.parent / ".cinder-phoenix.cinder-old", h.data / "discord.json"

    def stays(text, tail="phoenix_leftovers", **how):
        if not old.exists():
            h.copy(old)
            (old / ".cinder-phoenix").write_text("2.0.99\npinned\n")
        state.unlink(missing_ok=True)
        if text is not None:
            state.write_bytes(text)
        code, said = h.run(tail, **how)
        assert code == 0 and h.exe.exists(), said
        return old.exists()
    trial = b'{"schema": 1, "state": "trial", "trial": {"version": "2.0.100", "from": "2.0.99", "crashes": 1}}'
    for text in (trial, b"\xef\xbb\xbf" + trial, trial.replace(b": ", b":"), b'{"state": "swapping"}', b"", trial[:40], b"\xff\xfe", b"[]", b"null"):
        assert stays(text) and stays(text, action="check-update") and stays(text, action="install"), text
    for text in (None, b"{}", b'{"state": ""}', b'{"state": "ready", "error": "\\"state\\": \\"trial\\""}', b'{"state": null}'):
        assert not stays(text), text
    # without a Python that works nobody can tell
    assert stays(b'{"state": ""}', "python3() { return 127; }\nphoenix_leftovers")
    # the trial is about the app that Cinder downloaded: not about another folder, nor about one that is none of its own
    assert not stays(trial, f"dir_arg='{h.own}' prev_owned=$HOME/other\nphoenix_leftovers")
    assert not stays(trial, "prev_owned=\nphoenix_leftovers")


# (0: the whole run, which has a session of its own)
CUT = "cut=0\nmv() { case $2 in */opt/cinder-phoenix | *.cinder-old | *.cinder-failed) cut=$((cut + 1)); [ $cut != %d ] || kill -9 0 ;; esac; command mv \"$@\"; }\n"
GO_ON = "phoenix_leftovers\n" + NEWER + "do_install"


def one_aside(h, version="2.0.99", state="trial", **more):
    """The Discord that is in was tried since, and the one before it lies aside."""
    old = h.own.parent / ".cinder-phoenix.cinder-old"
    h.copy(old)
    (old / ".cinder-phoenix").write_text(f"{version}\npinned\n")
    (h.data / "discord.json").write_text(json.dumps({"state": state, "trial": {"version": "2.0.100", "from": version, "crashes": 0}, **more}))


def apps(h):
    """{name of the folder: version} of what lies there."""
    return {d.name: (d / ".cinder-phoenix").read_text().split("\n")[0] for d in h.own.parent.iterdir() if (d / ".cinder-phoenix").exists()}


def state(h):
    return json.loads((h.data / "discord.json").read_text())


def discord(h, call):
    """What the launcher script asks of the Cinder in this repository."""
    code = "import sys, linux, linux_discord as d\nd.tell = lambda *a: None\nsys.exit(" + call + ")"
    r = subprocess.run([sys.executable, "-c", code, str(h.data)], cwd=PATCHER, env={"HOME": str(h.home), "PATH": os.environ["PATH"], "PYTHONDONTWRITEBYTECODE": "1"},
                       capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL)
    return r.returncode, r.stderr


START, AGAIN = "d.start(sys.argv[1], linux)", 6
CRASH, RAN = "linux.exited(sys.argv[1], 'key', 139, 2)", "linux.exited(sys.argv[1], 'key', 0, 100)"


def test_the_one_before_stays_until_the_new_one_has_run(h):
    """The state says what patcher/linux_discord.py start() needs to have the new one on trial."""
    (h.own / "notes").write_text("mine")
    code, said = h.run(GO_ON, yes="1")
    assert code == 0 and h.new() and apps(h) == {"cinder-phoenix": "2.0.200", ".cinder-phoenix.cinder-old": "2.0.100"}, said
    assert state(h)["state"] == "swapping" and state(h)["ready"] == {"version": "2.0.200", "from": "2.0.100", "end": 0, "old_end": 0}, state(h)
    assert discord(h, START)[0] == AGAIN and state(h)["state"] == "trial" and state(h)["trial"]["version"] == "2.0.200"
    assert discord(h, CRASH)[0] == 0 and h.new()
    code, said = discord(h, CRASH)
    assert code == AGAIN and apps(h) == {"cinder-phoenix": "2.0.100"} and "2.0.200" in state(h)["refused"], said
    assert (h.own / "notes").read_text() == "mine"


def test_the_one_before_goes_once_the_new_one_has_run(h):
    assert h.run(GO_ON, yes="1")[0] == 0 and discord(h, START)[0] == AGAIN
    code, said = discord(h, RAN)
    assert code == 0 and h.new() and list(h.own.parent.iterdir()) == [h.own], said


def test_the_one_that_worked_stays_and_not_the_one_that_is_tried(h):
    one_aside(h)
    code, said = h.run(GO_ON, yes="1")
    assert code == 0 and h.new() and apps(h) == {"cinder-phoenix": "2.0.200", ".cinder-phoenix.cinder-old": "2.0.99"}, said
    assert state(h)["ready"]["from"] == "2.0.99" and len(list(h.own.parent.iterdir())) == 2, said


@pytest.mark.parametrize("n", [0, 1, 2])
def test_the_one_that_worked_is_put_in_again(h, n):
    """By hand, because of the one that is tried: also cut short, the copy that worked is not lost to a new one of the same build."""
    one_aside(h)
    code, said = h.run("choose_phoenix() { want_phoenix=1 pick_version=2.0.99 pick_size=5; }\n" + CUT % n + GO_ON, yes="1")
    assert apps(h)[".cinder-phoenix.cinder-old"] == "2.0.99" and (code == 0) == h.new() == (n == 0), (apps(h), said)
    discord(h, START)
    assert apps(h)["cinder-phoenix"] == ("2.0.100" if n == 1 else "2.0.99") and state(h)["state"] == "trial" and h.exe.exists(), state(h)


@pytest.mark.parametrize("n", [1, 2])
def test_the_next_start_after_an_install_that_was_ended(h, n):
    h.run(CUT % n + GO_ON, yes="1")
    code, said = discord(h, START)
    assert code == 0 and apps(h)["cinder-phoenix"] == "2.0.100" and state(h)["state"] == "" and "ready" not in state(h), said


def test_two_installs_without_a_start_between_them(h):
    """Should the second be cut short, the next start still has the first one's Discord to try."""
    assert h.run(GO_ON, yes="1")[0] == 0
    code, said = h.run("choose_phoenix() { want_phoenix=1 pick_version=2.0.201 pick_size=5; }\n" + CUT % 1 + GO_ON, yes="1")
    assert code != 0 and apps(h)["cinder-phoenix"] == "2.0.200" and apps(h)[".cinder-phoenix.cinder-old"] == "2.0.100", (apps(h), said)
    assert state(h)["ready"]["version"] == "2.0.201" and state(h)["trial"]["version"] == "2.0.200" and state(h)["trial"]["from"] == "2.0.100"


def test_one_that_does_not_work_is_no_way_back(h):
    """It crashes itself, it has ended, or a part of it is gone: nothing of it stays."""
    (h.data / "discord.json").write_text('{"state": "", "crashed": "2.0.100"}')
    code, said = h.run(GO_ON, yes="1")
    assert code == 0 and list(h.own.parent.iterdir()) == [h.own] and state(h)["state"] == "", said
    shutil.rmtree(h.own / "new", ignore_errors=True)
    code, said = h.run("discord_end() { case $1 in *cinder-new*) return 1 ;; esac; echo 1700000000; }\nrenews() { return 0; }\n"
                       "choose_phoenix() { want_phoenix=1 pick_version=2.0.201 pick_size=5; }\n" + GO_ON, yes="1")
    assert code == 0 and apps(h) == {"cinder-phoenix": "2.0.201"} and state(h)["state"] == "", said


def test_a_part_of_the_one_before_is_no_way_back(h):
    one_aside(h)
    (h.own.parent / ".cinder-phoenix.cinder-old" / "bin" / "discord-phoenix").unlink()
    code, said = h.run(GO_ON, yes="1")
    assert code == 0 and apps(h) == {"cinder-phoenix": "2.0.200", ".cinder-phoenix.cinder-old": "2.0.100"}, said


@pytest.mark.parametrize("tried", [False, True])
def test_an_install_that_is_ended_between_its_renames(h, tried):
    """The next run and the next start of Discord find the one that worked, and what they need to know."""
    works = "2.0.100"
    if tried:
        one_aside(h)
        works = "2.0.99"
    for n in (1, 2, 3):
        code, said = h.run(CUT % n + GO_ON, yes="1")
        assert works in apps(h).values(), (n, apps(h), said)
        if n == 2:
            assert code != 0 and not h.own.exists() and state(h)["state"] == "swapping", (apps(h), said)
        code, said = h.run("phoenix_leftovers")
        assert code == 0 and h.exe.exists() and works in apps(h).values() and ".cinder-phoenix.cinder-new" not in apps(h), (n, apps(h), said)


def test_a_dry_run_only_says_it(h):
    p = h.open()
    code, said = h.run("dry_run=1\nact() { echo \"would: $*\"; }\ninstall_phoenix() { :; }\n" + NEWER + "do_install", yes="1")
    assert code == 0 and "Discord is open. A real run would ask whether to close it." in said and p.poll() is None and not h.new(), said


@pytest.mark.parametrize("shell", ["sh", "busybox"])
def test_which_programs_count(h, shell):
    """From that folder, also through a link and once the file is deleted. Not from one whose name only begins like it."""
    beside, spaces = h.own.parent / "cinder-phoenix-2", h.home / "my disk" / "a [b] *"
    first, near, third = h.open(), h.open(h.copy(beside)), h.open(h.copy(spaces))
    link = h.home / "link"
    link.symlink_to(spaces)
    os.remove(h.exe)
    tail = f"printf '[%s]\\n' \"$(programs_in '{h.own}' | tr '\\n' ' ')\" \"$(programs_in '{link}' /nowhere | tr '\\n' ' ')\" \"$(programs_in /nowhere)\""
    if shell == "busybox":
        if not shutil.which("busybox"):
            pytest.skip("no busybox here")
        script = h.home / "work" / "run.sh"
        assert sh(h.home, tail)[0] == 0
        tools = h.home / "small"
        tools.mkdir()
        for t in "sh readlink sed tr cut date dirname basename cat grep sleep mkdir id stat uname head awk env sha256sum find gzip od".split():
            (tools / t).symlink_to(shutil.which("busybox"))
        for t in filter(shutil.which, ("curl", "wget")):
            (tools / t).symlink_to(shutil.which(t))
        r = subprocess.run([str(tools / "sh"), str(script)], env={"HOME": str(h.home), "PATH": str(tools), "CINDER_TEST_HOME": str(h.home), "CINDER_TEST_OS": "linux",
                           "CINDER_TEST_ARCH": "x86_64"}, capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL)
        said = r.stdout + r.stderr
    else:
        said = sh(h.home, tail)[1]
    assert said.count("\n") >= 3, said
    mine, disk, none = [set(line.strip("[]").split()) for line in said.splitlines()[-3:]]
    assert str(first.pid) in mine and len(mine) == 2 and str(near.pid) not in mine, said       # (with its helper program)
    assert str(third.pid) in disk and len(disk) == 2 and not none, said
