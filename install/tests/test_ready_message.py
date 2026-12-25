"""The last lines of install.sh on Linux name a command that works in the user's terminal. Runs only the
functions that print them; nothing is installed.  python3 -m pytest install/tests/test_ready_message.py
"""
import os
import shutil
import subprocess

import pytest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "install.sh")
pytestmark = pytest.mark.skipif(os.name != "posix" or not shutil.which("sh"), reason="needs a Unix sh")


def ready(tmp_path, folders, then="summary_install", **given):
    """What is printed at the end, with these folders in front of PATH."""
    home = tmp_path / "it's home"
    (home / ".local/bin").mkdir(parents=True)
    with open(SCRIPT, encoding="utf-8") as f:
        text = f.read().rstrip("\n").rsplit("\n", 1)[0]     # (without the call that starts it)
    values = {"os": "linux", "action": "install", "mode": "alongside", "release": "0.9.0", "release_build": "0.9.0+new", "verbose": "",
              "want_phoenix": "", "dry_run": "", "win": "", "phx_version": "2.0.100", "phx_foreign": "", "phx": "/x/discord",
              "CINDER_SETUP_VERSION": "", "win_result": ""} | given
    (tmp_path / "run.sh").write_text(text + "\nhome=$HOME bindir=$HOME/.local/bin state_dir=$HOME/data c_ember= c_reset= c_dim= c_bold=\n"
                                     + "b_tl=+ b_tr=+ b_bl=+ b_br=+ b_h=- b_v=:\nwin_dialog() { echo \"$2\"; return 1; }\n"
                                     + "\n".join(f"{k}='{v}'" for k, v in values.items()) + f"\n{then}\n", newline="\n")
    env = {"HOME": str(home), "PATH": ":".join([str(f).replace("HOME", str(home)) for f in folders] + ["/usr/bin", "/bin"]), "LC_ALL": "C"}
    r = subprocess.run(["sh", "run.sh"], cwd=tmp_path, env=env, capture_output=True, text=True, timeout=60)
    assert (r.returncode, r.stderr) == (0, ""), r.stdout + r.stderr
    return r.stdout, home


def program(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\necho started \"$@\"\n", newline="\n")
    os.chmod(path, 0o755)


def test_the_short_name_when_it_is_on_path(tmp_path):
    out, _ = ready(tmp_path, ["HOME/.local/bin"])
    assert "Cinder updates itself. If it should ask first, run cinder --updates notify." in out and "Run cinder --uninstall to remove it." in out


def test_the_full_path_when_it_is_not_and_it_works(tmp_path):
    out, home = ready(tmp_path, [])
    assert "run ~/.local/bin/cinder --updates notify." in out and "Run ~/.local/bin/cinder --uninstall to remove it." in out
    program(home / ".local/bin/cinder")
    r = subprocess.run(["sh", "-c", "~/.local/bin/cinder --updates notify"], env={"HOME": str(home), "PATH": "/usr/bin:/bin"},
                       capture_output=True, text=True, timeout=60)
    assert r.stdout == "started --updates notify\n"


def test_it_only_says_that_cinder_updates_itself_when_it_does(tmp_path):
    """The user may have chosen before, and a file that says nothing may have been an "off"."""
    for n, (text, auto) in enumerate((("{}", True), ('{"updates": "auto"}', True), ('{"updates": "notify"}', False), ('{"updates": "off"}', False),
                                      ('{"updates": 1}', False), ('{"upd', False), ("", False), ("[]", False))):
        folder = tmp_path / str(n)
        folder.mkdir()
        then = f"mkdir \"$state_dir\"\nprintf '%s' '{text}' >\"$state_dir/launcher.json\"\nsummary_install\nwant_phoenix= remove_owned= links=\nplain_plan"
        out, _ = ready(folder, ["HOME/.local/bin"], then=then)
        assert ("Cinder updates itself" in out, "Run cinder --update to update Cinder or cinder --uninstall to remove it." in out,
                "look for new versions of itself, and put them in when Discord starts" in out) == (auto, not auto, auto), text


def test_it_promises_no_release_that_was_given_up(tmp_path):
    """Each start of a Discord that needs a newer Cinder asks the updater for it, and says so only when it can come."""
    check = """conf=$HOME/conf gui=1 mode= other_install= installed_version=0.8.0+old installed_build= paused_build= skipped_build= phx_owned= phx_how= seen_build=
mkdir -p "$state_dir/app/patcher"; : >"$conf"; : >"$state_dir/app/patcher/linux_update.py"
printf '{\\n "error": "%s"\\n}' "$last_error" >"$state_dir/update.json"
load_manifest() { :; }; older_release() { return 1; }; phoenix_leftovers() { :; }; find_phoenix() { :; }; arch_from_phoenix() { :; }
discord_build_now() { echo 2.0.9; }; supported() { cp_cinder=0.9.0 cp_status=ok; }; pause_for() { :; }; vlog() { :; }
gui_note() { echo "NOTE $1"; }
do_check_update
cat "$state_dir/update-request.json"
"""
    for n, (error, said) in enumerate((("", True), ("could not read the release manifest: timed out", True),
                                       ("Cinder 0.8.1 could not be installed for Discord 2.0.9 here", True),
                                       ("Cinder 0.9.0 could not be installed 3 times (its install exited with 1); waiting", False),
                                       ("Cinder 0.9.0 was taken back: Discord closed 2 times", False))):
        folder = tmp_path / str(n)
        folder.mkdir()
        out, _ = ready(folder, [], then=check, last_error=error)
        assert ("NOTE Your version of Discord needs a newer Cinder." in out) == said and '"build": "0.9.0+new"' in out, (error, out)


def test_the_full_path_when_another_cinder_comes_first(tmp_path):
    program(tmp_path / "other/cinder")
    out, _ = ready(tmp_path, [tmp_path / "other", "HOME/.local/bin"])
    assert "run ~/.local/bin/cinder --update" in out


def test_also_with_verbose_and_in_the_window(tmp_path):
    out, _ = ready(tmp_path, [], verbose="1", win="1")
    assert "Start:     ~/.local/bin/cinder (or Cinder in your app menu)" in out
    assert "To remove Cinder later, run ~/.local/bin/cinder --uninstall in a terminal." in out


@pytest.mark.parametrize("folders,command", [([], "~/.local/bin/cinder"), (["HOME/.local/bin"], "cinder")])
def test_an_update_that_was_not_wanted_names_it_too(tmp_path, folders, command):
    then = "ask_update() { return 1; }\ntarget=2.0.200 offered= cp_cinder=\ncheck_run_update"
    out, _ = ready(tmp_path, folders, then=then, installed_version="0.8.0+old")
    assert out == f"Not updated. To update: {command} --update\n"


def test_a_mac_keeps_its_own_lines(tmp_path):
    out, _ = ready(tmp_path, [], os="macos")
    assert "install.sh' --update (or --uninstall)" in out and ".local/bin" not in out
