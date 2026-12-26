"""The last lines of install.sh on Linux name a command that works in the user's terminal. Runs only the
functions that print them; nothing is installed.  python3 -m pytest install/tests/test_ready_message.py
"""
import os
import re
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
              "phx_owned": "", "data_home": "/none", "CINDER_SETUP_VERSION": "", "win_result": ""} | given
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
    assert "Cinder updates itself. " in out and "To be asked first: cinder --updates notify " in out and "To remove Cinder: cinder --uninstall " in out


def test_the_full_path_when_it_is_not_and_it_works(tmp_path):
    out, home = ready(tmp_path, [])
    assert "To be asked first: ~/.local/bin/cinder --updates notify " in out and "To remove Cinder: ~/.local/bin/cinder --uninstall " in out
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
        assert ("Cinder updates itself" in out, "To update Cinder: cinder --update " in out,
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
    assert "To be asked first: ~/.local/bin/cinder --updates notify " in out


def test_also_with_verbose_and_in_the_window(tmp_path):
    out, _ = ready(tmp_path, [], verbose="1", win="1")
    assert "Start:     ~/.local/bin/cinder (or Cinder in your app menu)" in out
    assert "To remove Cinder later, run ~/.local/bin/cinder --uninstall in a terminal." in out
    assert "Plugins:   some don't work on Linux yet. Cinder's Plugins page shows which" in out
    assert "Some plugins don't work on Linux yet. Cinder's Plugins page shows which.\n\nTo remove" in out


@pytest.mark.parametrize("given", [{"mode": "replace"}, {"want_phoenix": "1", "dry_run": "1"}, {"installed_version": "0.8.0"}])
def test_the_box_fits_80_columns(tmp_path, given):
    out, _ = ready(tmp_path, [], then="cinders_discord_open() { true; }\nsummary_install", **given)
    box = [line for line in out.splitlines() if line[:1] in "+:"]
    assert len(box) >= 6 and max(map(len, box)) <= 80, out
    assert "as always" not in out


def test_the_log_in_is_said_until_the_new_app_was_opened(tmp_path):
    """The first run downloaded the app and stopped, the second one has nothing to download."""
    login = "Log in once in Discord's new app to start using Cinder."
    data = tmp_path / "data"
    assert login in ready(tmp_path / "1", [], phx_owned="/x", data_home=data)[0]
    assert login not in ready(tmp_path / "2", [], data_home=data)[0]                            # (their own app)
    assert login not in ready(tmp_path / "3", [], phx_owned="/x", data_home=data, action="update")[0]
    (data / "discord-phoenix").mkdir(parents=True)
    assert login not in ready(tmp_path / "4", [], phx_owned="/x", want_phoenix="1", data_home=data)[0]


def test_a_failed_download_says_what_to_do(tmp_path):
    for i, (code, by, want) in enumerate(((6, "", ". Check your internet connection, then run this again."), (4, "", ". Check your"),
                                          (22, "", ". The server did not send it. Run this again later."), (8, "", ". The server"),
                                          (28, "99", " (within 9 s; Discord starts without this check)"))):
        then = f"net_by={by} CHECK_NET_SECS=9 log=$HOME/log work=$HOME keeps_log() {{ false; }}\nCINDER_BASE_URL=https://x.example fetch_small() {{ return {code}; }}\n(load_manifest) 2>&1"
        out, _ = ready(tmp_path / str(i), [], then=then.replace(" keeps", "\nkeeps").replace(" fetch", "\nfetch") + "; :")
        assert "could not download the Cinder manifest from https://x.example/manifest.txt" + want in out, out



@pytest.mark.parametrize("folders,command", [([], "~/.local/bin/cinder"), (["HOME/.local/bin"], "cinder")])
def test_an_update_that_was_not_wanted_names_it_too(tmp_path, folders, command):
    then = "ask_update() { return 1; }\ntarget=2.0.200 offered= cp_cinder=\ncheck_run_update"
    out, _ = ready(tmp_path, folders, then=then, installed_version="0.8.0+old")
    assert out == f"Not updated. To update: {command} --update\n"


def test_discord_cannot_be_asked_for_its_app(tmp_path):
    for i, (code, want) in enumerate(((6, "could not ask Discord for its new app. Check your internet connection, then run this again."), (22, "no Phoenix build for linux-x86_64 found"))):
        then = f"""work=$HOME man=$HOME/man log=$HOME/log osarch=linux-x86_64 arch=x86_64 channel= phx= phx_channel= prev_channel= prev_phoenix=
: >"$man"; keeps_log() {{ false; }}
fetch() {{ return {code}; }}
(choose_phoenix) 2>&1; :"""
        out, _ = ready(tmp_path / str(i), [], then=then)
        assert want in out, out


def test_the_plan_names_the_discord_that_is_updated_too(tmp_path):
    for i, (given, said) in enumerate((({}, "itself, and put"), ({"want_phoenix": "1", "phx_owned": "/x"}, "itself and of this app, and put"),
                                       ({"phx_owned": "/x"}, "itself and of the Discord app it downloaded, and put"))):
        out, _ = ready(tmp_path / str(i), [], then="remove_owned= links= pick_size=\nplain_plan", **given)
        assert f"look for new versions of {said} them in when Discord starts" in out, out


@pytest.mark.parametrize("tenths,said", [(3, "0.3s"), (599, "59.9s"), (600, "1 min 0 s"), (20569, "34 min 16 s")])
def test_a_long_step_says_its_minutes(tmp_path, tenths, said):
    out, _ = ready(tmp_path, [], then=f"now10() {{ echo $((5 + {tenths})); }}; echo; elapsed 5; echo; os=macos; elapsed 5")
    assert out.splitlines()[-2:] == [said, f"{tenths // 10}.{tenths % 10}s"], out


def test_no_colour_codes_in_the_log(tmp_path):
    then = ("work=$HOME log=$HOME/run.log c_warn=$(printf '\\033[38;5;179m') c_reset=$(printf '\\033[0m'); mkdir \"$state_dir\"; "
            "fact Discord \"${c_warn}not found$c_reset\"; keep_run_log 0; dry_run=1 CINDER_TEST_LOG=$HOME/dry.log; keep_run_log 0")
    _, home = ready(tmp_path, [], then=then)
    for name in ("data/install.log", "dry.log"):
        text = (home / name).read_text()
        assert "Discord          not found\n" in text and "\033" not in text, text


def test_an_uninstall_says_that_settings_stay_only_when_there_is_a_folder(tmp_path):
    out, _ = ready(tmp_path, [], then="purge=\ndata_note\nmkdir \"$state_dir\"\ndata_note")
    assert out.splitlines() == ["There were no settings to keep.", "Settings and plugins stay in ~/data"]


@pytest.mark.parametrize("done, code, said, noise", [
    ("133\\t137\\ta,b\\t-", 0, "Cinder works with this version of Discord.\n", False),
    ("133\\t137\\ta,b\\t-", 3, "Cinder works with this version of Discord.\n", False),
    ("133\\t137\\ta\\tb", 0, "Some of Cinder's features are off on this version of Discord. Details: ~/.local/bin/cinder --status\n", False),
    ("133\\t137\\ta,b\\t-", 4, "! Cinder could not get ready for this version of Discord.", True)])
def test_a_check_by_hand_keeps_the_scans_lines_for_the_log(tmp_path, done, code, said, noise):
    then = f"""mkdir -p "$state_dir"
log=$HOME/run.log
printf 'scan\\t137\\ndone\\t{done}\\n' >"$state_dir/progress-detail.txt"
printf '#!/bin/sh\\necho "  found x at 0x1" >&2\\nexit {code}\\n' >"$bindir/cinder"
chmod +x "$bindir/cinder"
c_warn= CINDERLAUNCH_CHECKED=
repatch 2>&1"""
    out, home = ready(tmp_path, [], then=then)
    assert said in out and ("found x at 0x1" in out) == noise and "found x at 0x1" in (home / "run.log").read_text(), out


def test_help_names_every_option(tmp_path):
    with open(SCRIPT, encoding="utf-8") as f:
        text = f.read()
    options = set(re.findall(r"^         (?:-h \| )?(--[a-z-]+)[ )]", text, re.M))
    out, _ = ready(tmp_path, [], then="usage")
    assert len(options) > 15 and not [o for o in options if o not in out], out
    assert "(now: https://cinder.inimi.dev/dl)" in out and max(map(len, out.splitlines())) <= 112


def test_a_mac_keeps_its_own_lines(tmp_path):
    out, _ = ready(tmp_path, [], os="macos")
    assert "install.sh' --update (or --uninstall)" in out and ".local/bin" not in out
