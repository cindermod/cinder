"""install.sh and a Discord that it only found by searching: used after a yes in the terminal, which is remembered, and
else Cinder downloads a copy of its own. Runs the script's own functions as a dry run in a made-up home, up to the point
where it would begin to install. Nothing is downloaded, installed or removed.
(--window and the runs without a terminal: run_sh.sh too.)  python3 -m pytest install/tests/test_found_discord.py
"""
import glob
import json
import os
import re
import select
import shutil
import signal
import subprocess
import sys
import time

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from make_fixtures import elf  # noqa: E402

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "install.sh")
pytestmark = pytest.mark.skipif(os.name != "posix" or not shutil.which("sh"), reason="needs a Unix sh")
LIMIT = 60   # seconds a run may take (it needs one or two)
QUESTION = rb"\(arrows, Enter\)|\[Y/n\]|\[y/N\]"
USE, INSTALL = "Use it?", "Install Cinder?"
ELF = b"\x7fELF" + b"\0" * 60
# install.sh picks the download address from uname before detect_system runs.
# The fixture selects Linux for discovery, but macOS still serves the shared script at /dl.
BASE = "https://cinder.inimi.dev/dl" if sys.platform == "darwin" else "https://cinder.inimi.dev/dl/linux"
AGAIN = f"{'curl -fsSL' if shutil.which('curl') else 'wget -qO-'} {BASE}/install.sh | sh -s --"
THERE = f"""a Discord is there already, perhaps from an earlier Cinder. Nothing was changed.
  To use it and have Cinder keep it up to date again: {AGAIN} --phoenix ~/'.local/opt/cinder-phoenix'
  To download one to another folder: {AGAIN} --dir ~/'.local/opt/cinder-phoenix-2'
"""
LATE = 4_000_000_000    # newer than any Discord in this computer's own /opt, which is searched too

# Everything is decided at draw_plan; a real run would go on.
STUBS = r"""
work=$HOME/work log=$HOME/work/log man=$HOME/work/man dry_run=1
mode= phoenix_arg= channel= dir_arg= yes= verbose= purge= keep_phoenix= gui= win=
release=0.9.0 release_build=0.9.0+new
for f in banner load_manifest linux_preflight phoenix_room script_asset gate_note ask_notes; do eval "$f() { :; }"; done
older_release() { return 1; }
maybe_newer() { return 1; }
asset() { a_size=1; }
choose_phoenix() { want_phoenix=1 pick_version=2.0.200 pick_size=5; }
draw_plan() { echo "uses=[${want_phoenix:+a download}${want_phoenix:-$phx}]"; exit 0; }
discord_needs() { :; }   # (what this computer lacks is another question)
run_sudo() { echo "sudo: $1" | tee "$HOME/work/sudo"; exit 99; }   # sh() fails the test then
"""


def discord(folder, program="bin/discord-phoenix", late=0, **packaging):
    exe = os.path.join(folder, program)
    os.makedirs(os.path.dirname(exe), exist_ok=True)
    with open(exe, "wb") as f:
        f.write(ELF)
    os.utime(exe, (LATE + late, LATE + late))
    with open(os.path.join(folder, "discord-packaging.json"), "w") as f:
        json.dump(packaging, f)
    return exe


def running(home):
    """The programs that belong to this home, for a run that hangs: a line each, with what decides if a signal reaches them."""
    lines = []
    for p in glob.glob("/proc/[0-9]*"):
        try:
            with open(p + "/cmdline", "rb") as f:
                command = f.read().replace(b"\0", b" ").decode(errors="replace")
            if str(home) in command:
                with open(p + "/status", encoding="utf-8") as f:
                    lines.append(p[6:] + " " + command + " ".join(re.findall(r"^(?:State|PPid|Sig(?:Pnd|Blk|Ign|Cgt)):.*", f.read(), re.M)))
        except OSError:   # (it has just ended)
            continue
    return "\n".join(lines)


def sh(home, tail, *args, keys=None, **given):
    """(exit code, what it said) of the script's functions with these variables, then tail. keys: typed in a terminal, each as
    (words of the question it is for, answer). Any other question fails the test, and so does an answer that nobody asked for."""
    with open(SCRIPT, encoding="utf-8") as f:
        lines = f.read().rstrip("\n").split("\n")
    assert re.match(r"main\b", lines[-1])       # the call that starts it
    os.makedirs(home / "work", exist_ok=True)
    (home / "work" / "man").write_text("")
    (home / "work" / "install.sh.new").write_text("")   # (a real run has downloaded it by the time save_record keeps it)
    (home / "work" / "run.sh").write_text("\n".join(lines[:-1]) + STUBS + "".join(f"{k}='{v}'\n" for k, v in given.items()) +
                                          "ui_setup\ndetect_system\n" + tail + "\n", newline="\n")
    env = {"HOME": str(home), "PATH": os.environ["PATH"], "TERM": "dumb", "CINDER_TEST_HOME": str(home), "CINDER_TEST_OS": "linux", "CINDER_TEST_ARCH": "x86_64"}
    command = ["sh", str(home / "work" / "run.sh"), *args]
    if keys is None:
        r = subprocess.run(command, env=env, cwd=home, capture_output=True, text=True, timeout=LIMIT, stdin=subprocess.DEVNULL, start_new_session=True)
        return no_sudo(home, r.returncode, r.stdout + r.stderr)
    import pty
    pid, fd = pty.fork()
    if pid == 0:
        try:
            os.chdir(home)
            os.execvpe("sh", command, env)
        finally:
            os._exit(127)
    out, asked, keys, wrong = b"", 0, list(keys), ""
    end = time.monotonic() + LIMIT
    try:
        while True:
            if not select.select([fd], [], [], max(0, end - time.monotonic()))[0]:
                wrong = f"not done after {LIMIT} seconds"
                break
            part = os.read(fd, 4096)
            if not part:
                break
            out += part
            if re.search(QUESTION, out[asked:]):     # (from the last answer on: a question can come in two parts)
                if not keys or keys[0][0] not in out[asked:].decode(errors="replace"):
                    wrong = "a question that has no answer here"
                    break
                asked = len(out)
                os.write(fd, keys.pop(0)[1])
    except OSError:     # Linux: the other end is closed
        pass
    still = running(home) if wrong else ""
    if wrong:
        os.killpg(pid, signal.SIGKILL)   # (pty.fork gave it a session of its own)
    os.close(fd)
    code, said = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]), out.decode(errors="replace")
    assert not wrong, f"{wrong}. Answers left: {keys}. It said:\n{said}\nstill running:\n{still}"
    assert not keys, f"nobody asked for {keys}. It said:\n{said}"
    return no_sudo(home, code, said)


def no_sudo(home, code, said):
    assert not (home / "work" / "sudo").exists(), f"it would have run this as root: {(home / 'work' / 'sudo').read_text()}"
    return code, said


def record(home, phoenix):
    data = home / ".local" / "share" / "cinder"
    data.mkdir(parents=True)
    (data / "linux.json").write_text(json.dumps({"phoenix": str(phoenix), "version": "0.9.0+new"}, indent=2))
    (data / "install.conf").write_text("version=0.9.0+new\nmode=replace\n")


def test_a_yes_in_the_terminal(tmp_path):
    exe = discord(tmp_path / "Downloads" / "phx")
    code, said = sh(tmp_path, "do_install", action="install", keys=[(USE, b"\r"), (INSTALL, b"y\r")])
    assert code == 0 and "found Discord's new app in ~/Downloads/phx. Use it?" in said, said
    plan = said[said.index("Cinder will"):]
    assert "use the Discord in ~/Downloads/phx" in plan and f"uses=[{exe}]" in plan and "download Discord" not in plan, said


def test_a_no_in_the_terminal(tmp_path):
    discord(tmp_path / "Downloads" / "phx")
    code, said = sh(tmp_path, "do_install", action="install", keys=[(USE, b"2\n"), (INSTALL, b"y\r")])
    plan = said[said.index("Cinder will"):]
    assert code == 0 and "download Discord's new desktop app (2.0.200)" in plan and "uses=[a download" in plan, said
    assert "Downloads/phx" not in plan, said


@pytest.mark.parametrize("yes", ["1", ""])
def test_nobody_to_ask(tmp_path, yes):
    """--yes, and no terminal without it."""
    discord(tmp_path / "Downloads" / "phx")
    code, said = sh(tmp_path, "do_install", action="install", yes=yes)
    assert code == 0 and "uses=[a download" in said and "Use it?" not in said, said
    assert "~/Downloads/phx and doesn't use it without asking" in said and "--phoenix ~/'Downloads/phx'" in said, said


def test_a_folder_like_discords_own(tmp_path):
    """Discord's own package has its builds beside install-state, in ~/.config. One with that layout elsewhere is only found."""
    folder = tmp_path / "Downloads" / "copy" / "phoenix-2.0.101989"
    exe = discord(folder)
    (folder.parent / "install-state").mkdir()
    code, said = sh(tmp_path, "do_install", action="install", yes="1")
    assert code == 0 and "uses=[a download" in said and "phoenix-2.0.101989 and doesn't use it without asking" in said, said
    code, said = sh(tmp_path, "do_install", action="install", keys=[(USE, b"\r"), (INSTALL, b"y\r")])
    assert code == 0 and "phoenix-2.0.101989. Use it?" in said and f"uses=[{exe}]" in said, said


def test_only_discords_own_folder_is_followed_to_a_newer_build(tmp_path):
    """The layout of Discord's own package in another folder: the recorded build stays, and the search names the newest
    one like any other (linux.py: test_linux_found.py). A program that leads out of its build's folder is left out."""
    old, new = "2.0.99999", "2.0.101989"

    def builds(root):
        for late, version in enumerate((old, new)):
            exe = discord(root / f"phoenix-{version}", late=late)
            with open(exe, "wb") as f:
                f.write(elf(version))
            os.utime(exe, (LATE + late, LATE + late))
        (root / "install-state").mkdir()
        (root / "install-state" / "phoenix.toml").write_text(f'next = "{new}"\n')
        return [f"{root}/phoenix-{v}/bin/discord-phoenix" for v in (old, new)]
    for place, want in (("Downloads/copy", 0), (".config/discord", 1)):
        home = tmp_path / place.replace("/", "-")
        exes = builds(home / place)
        record(home, exes[0])
        code, said = sh(home, "do_install", action="repair")
        assert code == 0 and f"uses=[{exes[want]}]" in said and "found Discord's new app" not in said, said
    home = tmp_path / "searched"
    exes = builds(home / "Downloads" / "copy")
    code, said = sh(home, "do_install", action="install", keys=[(USE, b"\r"), (INSTALL, b"y\r")])
    assert code == 0 and f"~/Downloads/copy/phoenix-{new}. Use it?" in said and f"uses=[{exes[1]}]" in said, said
    own = tmp_path / ".config-discord" / ".config" / "discord"
    os.symlink((own / f"phoenix-{new}" / "bin" / "discord-phoenix").rename(tmp_path / "away"), own / f"phoenix-{new}" / "bin" / "discord-phoenix")
    assert sh(own.parents[1], 'linux_official "$1"', str(own)) == (0, f"{own}/phoenix-{old}/bin/discord-phoenix")


def test_a_link_is_named_by_the_folder_it_leads_to(tmp_path):
    """What the question, the plan and the messages name is what is used and recorded, also when the link is another one later."""
    exe = discord(tmp_path / "disk" / "apps" / "phx")
    (tmp_path / "Downloads").mkdir()
    link = tmp_path / "Downloads" / "phx"
    link.symlink_to(tmp_path / "disk" / "apps" / "phx")
    code, said = sh(tmp_path, f"draw_plan() {{ rm '{link}'; dry_run= phx_version=1; save_record; exit 0; }}\ndo_install", action="install",
                    keys=[(USE, b"\r"), (INSTALL, b"y\r")])
    assert code == 0 and "app in ~/disk/apps/phx. Use it?" in said and "use the Discord in ~/disk/apps/phx" in said and "Downloads" not in said, said
    assert f"phoenix={exe}\n" in (tmp_path / ".local" / "share" / "cinder" / "install.conf").read_text()
    link.symlink_to(tmp_path / "disk" / "apps" / "phx")
    (tmp_path / ".local" / "share" / "cinder" / "install.conf").write_text("version=0.9.0+new\nmode=replace\nphoenix=/gone/x\n")
    for how in ({"action": "repair"}, {"action": "install", "yes": "1"}):
        code, said = sh(tmp_path, "do_install", **how)
        assert "app in ~/disk/apps/phx and " in said and "--phoenix ~/'disk/apps/phx'" in said and "Downloads" not in said, said
    code, said = sh(tmp_path, "do_check_update", action="check", gui="1")
    assert f"Found one in ~/disk/apps/phx. To use it, run {AGAIN} --phoenix ~/'disk/apps/phx'" in said, said


def test_control_characters_in_a_folders_name(tmp_path):
    """The search leaves such a folder out. A named one is used, and shown with \\x1b for that character."""
    for i, name in enumerate(("a\033[1mb", "a\nb", "a\tb", "a\x7fb", "a\x9bb")):
        home = tmp_path / str(i)
        exe = discord(home / "Downloads" / name / "phx", late=9)
        code, said = sh(home, "do_install", action="install", yes="1")
        assert code == 0 and "uses=[a download" in said and "found Discord's new app" not in said, said
        (home / "opt").mkdir()
        (home / "opt" / "link").symlink_to(home / "Downloads" / name / "phx")   # (by where it leads to)
        seen = discord(home / "Applications" / "Büro (1)")
        code, said = sh(home, "do_install", action="install", keys=[(USE, b"\r"), (INSTALL, b"y\r")])
        assert code == 0 and "app in ~/Applications/Büro (1). Use it?" in said and f"uses=[{seen}]" in said, said
        # a real run writes only to the made-up install.conf: one line for each key
        code, said = sh(home, 'draw_plan() { dry_run= phx_version=1; save_record; printf "%s" "$phx" >"$HOME/used"; exit 0; }\nload_manifest() { act echo "$phoenix_arg"; }\ndo_install',
                        action="install", yes="1", verbose="1", phoenix_arg=home / "Downloads" / name / "phx")
        shown = "Downloads/a" + ("\\x%02x" % ord(name[1])) + name[2:] + "/phx"
        assert code == 0 and (home / "used").read_text() == exe and shown in said and name not in said.replace("\r", ""), said
        assert name not in (home / "work" / "log").read_text()
        conf = (home / ".local" / "share" / "cinder" / "install.conf").read_text().split("\n")
        assert ("phoenix=" if "\n" in name else f"phoenix={exe}") in conf and all("=" in line for line in conf[:-1]), conf
        code, said = sh(home, "do_install", action="install", yes="1", phoenix_arg=home / name)
        assert code == 1 and f"no Phoenix executable in {home}/a" + ("\\x%02x" % ord(name[1])) in said and name not in said, said


def test_a_notifications_text(tmp_path):
    """Many desktops read it as markup."""
    tools = tmp_path / "tools"
    tools.mkdir()
    (tools / "notify-send").write_text('#!/bin/sh\nprintf "%s\\n" "$6" >"$HOME/said"; echo "$*" >"$HOME/args"\n')
    (tools / "notify-send").chmod(0o755)
    assert sh(tmp_path, 'dry_run=; gui_note "a <b>b</b> & c"', PATH=f"{tools}:{os.environ['PATH']}")[0] == 0
    assert (tmp_path / "said").read_text() == "a &lt;b&gt;b&lt;/b&gt; &amp; c\n"
    assert (tmp_path / "args").read_text().startswith("-a Cinder -i dev.inimi.Cinder Cinder ")


def test_named_is_a_yes(tmp_path):
    named = tmp_path / "Downloads" / "phx"
    exe = discord(named)
    discord(tmp_path / "opt" / "newer", late=9)
    for how in ({"phoenix_arg": named}, {"CINDER_PHOENIX": named}):
        code, said = sh(tmp_path, "do_install", action="install", yes="1", **how)
        assert code == 0 and f"uses=[{exe}]" in said and "without asking" not in said, said


def test_an_app_above_the_download_folder(tmp_path):
    """--dir names a folder to download to, not the app that lies in a folder above it."""
    discord(tmp_path / "apps")
    into = tmp_path / "apps" / "new"
    into.mkdir()
    code, said = sh(tmp_path, "do_install", action="install", yes="1", dir_arg=into)
    assert code == 0 and "uses=[a download" in said and "~/apps and doesn't use it without asking" in said, said
    exe = discord(into)
    code, said = sh(tmp_path, "do_install", action="install", yes="1", dir_arg=into)
    assert code == 0 and f"uses=[{exe}]" in said and "without asking" not in said, said


def test_a_channel_is_a_download(tmp_path):
    discord(tmp_path / "Downloads" / "phx")
    code, said = sh(tmp_path, "do_install", action="install", channel="stable", keys=[(INSTALL, b"y\r")])
    assert code == 0 and "uses=[a download" in said and "Use it?" not in said, said


def test_the_recorded_one_stays_without_a_question(tmp_path):
    """Any folder, any letters in it, and newer ones in the searched folders."""
    for i, name in enumerate(("Downloads/phx", "Téléchargements/a \"b\"/phx")):
        home = tmp_path / str(i)
        exe = discord(home / name)
        discord(home / "opt" / "newer", late=9)
        record(home, exe)
        code, said = sh(home, "do_install", action="repair")
        assert code == 0 and f"uses=[{exe}]" in said and "found Discord's new app" not in said, said
        code, said = sh(home, "do_install", action="update")
        assert code == 0 and "Up to date" in said and "uses=" not in said, said


def test_the_recorded_one_has_another_program_name(tmp_path):
    """Discord unpacked again into the same folder, where its program is called something else by now."""
    for i, (was, now) in enumerate((("bin/DiscordDevelopment", "bin/discord-phoenix"), ("usr/bin/old", "bin/discord-phoenix"), ("old", "usr/bin/discord-phoenix"))):
        home = tmp_path / str(i)
        exe = discord(home / "my apps" / "phx", now)
        discord(home / "opt" / "newer", late=9)
        record(home, home / "my apps" / "phx" / was)
        code, said = sh(home, "do_install", action="repair")
        assert code == 0 and f"uses=[{exe}]" in said and "found Discord's new app" not in said, said


def test_naming_the_recorded_one_again(tmp_path):
    """--update --phoenix with the one that is recorded: nothing to write down."""
    exe = discord(tmp_path / "Downloads" / "phx")
    record(tmp_path, exe)
    code, said = sh(tmp_path, "do_install", action="update", phoenix_arg=tmp_path / "Downloads" / "phx")
    assert code == 0 and "Up to date" in said and "uses=" not in said, said


def test_cinders_copy_stays_after_another_was_chosen(tmp_path):
    """`cinder --phoenix` took another one: an update or a repair without a terminal doesn't delete Cinder's own for that."""
    own, other = tmp_path / ".local" / "opt" / "cinder-phoenix", tmp_path / "Downloads" / "phx"
    discord(own)
    (own / ".cinder-phoenix").write_text("2.0.100\npinned\n")
    record(tmp_path, discord(other))
    with open(tmp_path / ".local" / "share" / "cinder" / "install.conf", "a") as f:
        f.write(f"phoenix_owned={own}\n")
    # (a real run records it: conf_set changes only the made-up install.conf)
    code, said = sh(tmp_path, "draw_plan() { dry_run= phx_version=1; save_record; exit 0; }\ndo_install", action="repair")
    assert code == 0 and "no longer uses it: Keep it (default)" in said, said
    conf = (tmp_path / ".local" / "share" / "cinder" / "install.conf").read_text().splitlines()
    assert f"phoenix_owned={own}" in conf and f"phoenix={other}/bin/discord-phoenix" in conf, conf
    code, said = sh(tmp_path, "do_install", action="repair", phoenix_arg=other)
    assert code == 0 and "no longer uses it: Remove it" in said, said


def test_the_recorded_one_is_gone(tmp_path):
    exe = discord(tmp_path / "Applications" / "phx")
    record(tmp_path, "/gone/bin/discord-phoenix")
    for action in ("update", "repair"):
        code, said = sh(tmp_path, "do_install", action=action)
        assert code == 1 and f"Nothing was changed. To use it, run {AGAIN} --{action} --phoenix ~/'Applications/phx'" in said, said
        assert "uses=" not in said, said
    # a `cinder` that can do it is the shorter way
    cinder = tmp_path / ".local" / "bin" / "cinder"
    cinder.parent.mkdir(parents=True)
    cinder.write_text("#!/bin/sh\n   --status|--doctor|--phoenix|--phoenix=*) ;;\n")
    code, said = sh(tmp_path, "do_install", action="update")
    assert code == 1 and "run ~/.local/bin/cinder --phoenix ~/'Applications/phx'" in said, said
    # Asked in a terminal, or named: installed again although this release is in, as that writes it down.
    folder = tmp_path / "Applications" / "phx"
    for how in ({"keys": [(USE, b"\r")]}, {"phoenix_arg": folder}, {"CINDER_PHOENIX": folder}, {"dir_arg": folder}):
        code, said = sh(tmp_path, "do_install", action="update", **how)
        assert code == 0 and f"uses=[{exe}]" in said and "Up to date" not in said, said


def own_copy(home):
    own = home / ".local" / "opt" / "cinder-phoenix"
    exe = discord(own)
    (own / ".cinder-phoenix").write_text("2.0.100\npinned\n")
    return own, exe


def test_cinders_own_folder(tmp_path):
    """The one that install.conf names is Cinder's, also with a newer one elsewhere. Without its marker it is one that was found."""
    own, exe = own_copy(tmp_path)
    discord(tmp_path / "Downloads" / "phx", late=9)
    record(tmp_path, "/gone/bin/discord-phoenix")
    with open(tmp_path / ".local" / "share" / "cinder" / "install.conf", "a") as f:
        f.write(f"phoenix_owned={own}\n")
    code, said = sh(tmp_path, "do_install", action="repair")
    assert code == 0 and f"uses=[{exe}]" in said and "Cinder found" not in said, said
    (own / ".cinder-phoenix").unlink()
    code, said = sh(tmp_path, "do_install", action="repair")
    assert code == 1 and "app in ~/.local/opt/cinder-phoenix and can't ask here" in said, said


# A real run writes down what was decided (only the made-up install.conf); a newer Discord to download is there.
RECORDS = 'draw_plan() { echo "uses=[${want_phoenix:-$phx}]"; dry_run=; save_record; exit 0; }\nmaybe_newer() { return 0; }\ndo_install'


@pytest.mark.parametrize("before", ["version=0.9.0+new\nmode=replace\nphoenix=/gone/bin/discord-phoenix\n", ""])
def test_cinders_own_folder_without_a_record(tmp_path, before):
    """Installed by an earlier Cinder, whose install.conf doesn't name the copy it downloaded, or has gone: asked about once.
    Nothing is downloaded over it unasked. After the answer it is Cinder's own again."""
    own, exe = own_copy(tmp_path)
    conf = tmp_path / ".local" / "share" / "cinder" / "install.conf"
    conf.parent.mkdir(parents=True)

    def start_over():
        conf.write_text(before)
    start_over()
    for action in ("repair", "update"):
        code, said = sh(tmp_path, RECORDS, action=action)
        assert code == 1 and f"Nothing was changed. To use it, run {AGAIN} --{action} --phoenix ~/'.local/opt/cinder-phoenix'" in said, said
    code, said = sh(tmp_path, RECORDS, action="install", yes="1")
    assert code == 1 and THERE in said, said
    code, said = sh(tmp_path, RECORDS, action="install", keys=[(USE, b"2\n")])
    assert code == 1 and THERE in said.replace("\r\n", "\n"), said
    assert "No, change nothing" in said and "download a copy" not in said, said
    assert conf.read_text() == before
    for how in ({"keys": [(USE, b"\r"), (INSTALL, b"y\r")]}, {"phoenix_arg": own, "yes": "1"}, {"CINDER_PHOENIX": own, "yes": "1"}, {"dir_arg": own, "keys": [(INSTALL, b"y\r")]}):
        start_over()
        code, said = sh(tmp_path, RECORDS, action="install", **how)
        assert code == 0 and ("cinder-phoenix. Use it?" in said) == (len(how.get("keys", [])) == 2), said
        assert f"uses=[{exe}]" in said or "dir_arg" in how, said     # (--dir asks for a download)
        assert f"phoenix_owned={own}\n" in conf.read_text() and "no record of downloading" not in said, said
        code, said = sh(tmp_path, RECORDS, action="update")
        assert code == 0 and "uses=[1]" in said and "Cinder found" not in said and "no record of downloading" not in said, said


def test_one_that_is_about_to_end_is_renewed_after_the_answer(tmp_path):
    """Kept by an uninstall some weeks ago: chosen again, it is Cinder's own, and an install brings such a one up to date."""
    own, exe = own_copy(tmp_path)
    how = {"action": "install", "yes": "1", "phoenix_arg": own}
    renews = "maybe_newer() { renews; }\ndo_install"
    code, said = sh(tmp_path, renews, **how)
    assert code == 0 and f"uses=[{exe}]" in said, said
    os.utime(own / ".cinder-phoenix", (1_000_000_000, 1_000_000_000))
    code, said = sh(tmp_path, renews, **how)
    assert code == 0 and "uses=[a download" in said, said
    code, said = sh(tmp_path, renews, action="install", yes="1")
    assert code == 1 and THERE in said, said


def test_the_commands_to_copy(tmp_path):
    """They run the script from where it came, with the answers it was given, and name a folder that is free."""
    own, _ = own_copy(tmp_path)
    (own.parent / "cinder-phoenix-2").mkdir()
    (own.parent / "cinder-phoenix-3").symlink_to("/gone")
    for base, start in (("https://example.org/a b", "'https://example.org/a b/install.sh' | CINDER_BASE_URL='https://example.org/a b' sh -s --"),
                        ("/some/folder", "CINDER_BASE_URL='/some/folder' sh install.sh")):
        code, said = sh(tmp_path, "do_install", action="install", yes="1", given=" --mode alongside --yes", CINDER_BASE_URL=base)
        assert code == 1 and f"{start} --mode alongside --yes --dir ~/'.local/opt/cinder-phoenix-4'\n" in said, said
    (own / ".cinder-phoenix").unlink()      # one that Cinder didn't download
    code, said = sh(tmp_path, "do_install", action="install", yes="1")
    assert code == 1 and "a Discord is there already. Nothing was changed.\n  To use it: " in said, said


def test_an_option_without_its_value(tmp_path):
    for option, needs in (("--dir", "a folder"), ("--phoenix", "a folder"), ("--mode", "replace or alongside"), ("--links", "on or off"),
                          ("--channel", "stable, ptb or canary")):
        for args in ((option,), (option, ""), (option, "--yes"), (option + "=", "--yes")):
            r = subprocess.run(["sh", SCRIPT, "--dry-run", *args], env={"HOME": str(tmp_path), "PATH": os.environ["PATH"]}, cwd=tmp_path,
                               capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL)
            assert (r.returncode, r.stdout, r.stderr) == (2, "", f"{option} needs {needs} (see --help)\n"), args


@pytest.mark.parametrize("starts", [True, False])
def test_no_download_over_a_copy_without_a_record(tmp_path, starts):
    """Cinder uses another Discord, and --channel would download to the usual folder, where one is that install.conf doesn't name."""
    own, exe = own_copy(tmp_path)
    if not starts:
        os.remove(exe)
    record(tmp_path, discord(tmp_path / "Downloads" / "phx"))
    code, said = sh(tmp_path, "do_install", action="update", channel="ptb")
    assert code == 1 and "uses=" not in said and f"""Nothing was changed.
  To let Cinder replace a Discord that it downloaded there: {AGAIN} --update --channel ptb --dir ~/'.local/opt/cinder-phoenix'
  To download it to another folder: {AGAIN} --update --channel ptb --dir ~/'.local/opt/cinder-phoenix-2'
""" in said, said
    for folder in (own, tmp_path / "opt" / "ptb"):
        code, said = sh(tmp_path, "do_install", action="update", channel="ptb", dir_arg=folder)
        assert code == 0 and "uses=[a download" in said, said
    with open(tmp_path / ".local" / "share" / "cinder" / "install.conf", "a") as f:
        f.write(f"phoenix_owned={own}\n")
    code, said = sh(tmp_path, "do_install", action="update", channel="ptb")
    assert code == 0 and "uses=[a download" in said, said


def test_the_recorded_one_in_cinders_own_folder_without_a_record(tmp_path):
    """The same, and linux.json still names the program: no question, no download, and the way to have Cinder look after it."""
    own, exe = own_copy(tmp_path)
    record(tmp_path, exe)
    code, said = sh(tmp_path, RECORDS, action="repair")
    assert code == 0 and f"uses=[{exe}]" in said and "Cinder found" not in said, said
    assert f"Cinder uses Discord's app in ~/.local/opt/cinder-phoenix, but has no record of downloading it, so it doesn't update or remove it. " \
           f"To let Cinder do that: {AGAIN} --repair --dir ~/'.local/opt/cinder-phoenix'" in said, said
    code, said = sh(tmp_path, RECORDS, action="repair", dir_arg=own)
    assert code == 0 and f"phoenix_owned={own}\n" in (tmp_path / ".local" / "share" / "cinder" / "install.conf").read_text(), said
    code, said = sh(tmp_path, RECORDS, action="update")
    assert code == 0 and "uses=[1]" in said and "no record of downloading" not in said, said


def test_a_chosen_copy_is_recorded_when_cinder_is_up_to_date(tmp_path):
    """--update with a folder: this release is in, linux.json names the program, and only phoenix_owned is missing."""
    own, exe = own_copy(tmp_path)
    for how in ("phoenix_arg", "dir_arg"):
        shutil.rmtree(tmp_path / ".local" / "share", ignore_errors=True)
        record(tmp_path, exe)
        code, said = sh(tmp_path, "do_install", action="update")
        assert code == 0 and "Up to date" in said and "uses=" not in said, said
        code, said = sh(tmp_path, RECORDS.replace("return 0", "return 1"), action="update", **{how: own})
        assert code == 0 and f"uses=[{exe}]" in said and "Up to date" not in said, said
        code, said = sh(tmp_path, "do_install", action="update", **{how: own})
        assert code == 0 and "Up to date" in said and "uses=" not in said and "no record of downloading" not in said, said


# Up to the download of Cinder, with the script's own swap. What the download brings is a stand-in.
STOPS = r"""
trap cleanup EXIT
trap 'cleanup 130; exit 130' INT TERM
draw_plan() { dry_run=; }
unpack_phoenix() { mkdir -p "$2/bin"; printf '\177ELF' >"$2/bin/discord-phoenix"; echo '{}' >"$2/discord-packaging.json"; }
download() { [ "$1" = 1 ] || die "the download stopped"; }
"""
REST = f"Run the installer again to finish, or remove what is there with: {AGAIN} --uninstall"


@pytest.mark.parametrize("how", ["error", "named", "window", "ctrl+c", "ctrl+c in the swap"])
def test_a_run_that_stops_after_discords_download(tmp_path, how):
    """Discord's app is in, and then a later step fails. The message says what to do, and the next run goes on with that copy."""
    own = tmp_path / ("apps/discord" if how == "named" else ".local/opt/cinder-phoenix")
    exe, data = own / "bin" / "discord-phoenix", tmp_path / ".local" / "share" / "cinder"
    given = {"action": "install", "yes": "1", **({"dir_arg": own} if how == "named" else {})}
    more = {"window": 'win_dialog() { echo "window: $*"; }\ndraw_plan() { dry_run= win=1; }\n',
            "ctrl+c": 'download() { [ "$1" = 1 ] || { kill -INT $$; sleep 5; }; }\n',
            "ctrl+c in the swap": 'clear_old() { [ ! -e "$HOME/.local/opt/cinder-phoenix" ] || [ -e "$HOME/once" ] || { : >"$HOME/once"; kill -INT $$; sleep 5; }; }\n'}.get(how, "")
    code, said = sh(tmp_path, STOPS + more + "do_install", **given)
    assert code == (130 if "ctrl" in how else 1) and said.count(REST) == (2 if how == "window" else 1) and exe.exists(), said
    assert how != "window" or f"\n\n{REST[:20]}" in said.replace("Discord's app is downloaded already. ", ""), said
    assert (data / "install.conf").read_text() == f"phoenix_owned={own}\n" and (data / ".cinder-folder").exists()
    code, said = sh(tmp_path, 'conf=$HOME/.local/share/cinder/install.conf\ndo_check_update')     # (nothing takes that for a Cinder)
    assert code == 0 and "not installed by this script" in said, said
    code, said = sh(tmp_path, RECORDS.replace("return 0", "return 1"), **given)
    assert code == 0 and f"uses=[{exe}]" in said and "Cinder found" not in said, said
    assert f"phoenix_owned={own}\n" in (data / "install.conf").read_text()


@pytest.mark.parametrize("keep", [False, True])
def test_an_uninstall_after_such_a_run(tmp_path, keep):
    """It offers to remove the download, and names it when nobody can answer. There is no Cinder yet."""
    own, data = tmp_path / ".local" / "opt" / "cinder-phoenix", tmp_path / ".local" / "share" / "cinder"
    assert sh(tmp_path, STOPS + "do_install", action="install", yes="1")[0] == 1 and own.exists()
    how = {"yes": "1"} if keep else {"keys": [("Cinder downloaded Discord's new app (", b"\r")]}
    code, said = sh(tmp_path, "dry_run=\ndraw_plan() { :; }\ndo_uninstall", action="uninstall", **how)
    assert code == 0 and "Nothing to do" not in said and own.exists() == keep and not data.exists(), said
    assert ("The Discord that Cinder downloaded is still in ~/.local/opt/cinder-phoenix." in said) == keep, said


def test_an_update_that_stops_says_nothing_of_that(tmp_path):
    """Cinder is installed, and stays as it was."""
    own, exe = own_copy(tmp_path)
    record(tmp_path, exe)
    (tmp_path / ".local" / "share" / "cinder" / "install.conf").write_text(f"version=0.8.0\nmode=replace\nphoenix_owned={own}\n")
    code, said = sh(tmp_path, STOPS + "maybe_newer() { return 0; }\ndo_install", action="update", yes="1")
    assert code == 1 and "the download stopped" in said and "Run the installer again" not in said, said


def test_the_program_is_in_its_folder(tmp_path):
    """discord-packaging.json's path, and the usual names, with links resolved (linux.py: test_linux_found.py)."""
    def program(folder):
        return sh(tmp_path, 'linux_phoenix_binary "$1"', str(folder))
    away = discord(tmp_path / "away", "real")
    app = tmp_path / "app"
    for path in ("../away/real", "bin/../../away/real", away):
        app.mkdir(exist_ok=True)
        (app / "discord-packaging.json").write_text(json.dumps({"runtime_executable": path}))
        (app / "bin").mkdir(exist_ok=True)
        assert program(app) == (1, ""), path
    os.symlink(away, app / "bin" / "discord-phoenix")
    for path in ("bin/discord-phoenix", ""):
        (app / "discord-packaging.json").write_text(json.dumps({"runtime_executable": path}))
        assert program(app) == (1, ""), path
    # a link that stays inside is fine, and so is one to the folder itself
    exe = discord(app, "lib/real", runtime_executable="run")
    os.symlink("lib/real", app / "run")
    assert program(app) == (0, f"{app}/run") and os.path.samefile(app / "run", exe)
    os.symlink(app, tmp_path / "link")
    assert program(tmp_path / "link") == (0, f"{tmp_path}/link/run")
