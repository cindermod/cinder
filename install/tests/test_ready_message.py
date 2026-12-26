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
    assert "To update Cinder: cinder --update " in out and "To remove Cinder: cinder --uninstall " in out


def test_the_full_path_when_it_is_not_and_it_works(tmp_path):
    out, home = ready(tmp_path, [])
    assert "To update Cinder: ~/.local/bin/cinder --update " in out and "To remove Cinder: ~/.local/bin/cinder --uninstall " in out
    program(home / ".local/bin/cinder")
    r = subprocess.run(["sh", "-c", "~/.local/bin/cinder --update"], env={"HOME": str(home), "PATH": "/usr/bin:/bin"},
                       capture_output=True, text=True, timeout=60)
    assert r.stdout == "started --update\n"


def test_the_full_path_when_another_cinder_comes_first(tmp_path):
    program(tmp_path / "other/cinder")
    out, _ = ready(tmp_path, [tmp_path / "other", "HOME/.local/bin"])
    assert "To update Cinder: ~/.local/bin/cinder --update " in out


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


def test_a_wait_for_packages_is_said(tmp_path):
    out, _ = ready(tmp_path, [], then="log=$HOME/log; (run_sudo true) 2>/dev/null; :")
    assert "Installing them now. This can take a few minutes." in out


def test_no_colour_codes_in_the_log(tmp_path):
    then = ("work=$HOME log=$HOME/run.log c_warn=$(printf '\\033[38;5;179m') c_reset=$(printf '\\033[0m'); mkdir \"$state_dir\"; "
            "fact Discord \"${c_warn}not found$c_reset\"; keep_run_log 0; dry_run=1 CINDER_TEST_LOG=$HOME/dry.log; keep_run_log 0")
    _, home = ready(tmp_path, [], then=then)
    for name in ("data/install.log", "dry.log"):
        text = (home / name).read_text()
        assert "Discord          not found\n" in text and "\033" not in text, text


def test_a_mac_keeps_its_own_lines(tmp_path):
    out, _ = ready(tmp_path, [], os="macos")
    assert "install.sh' --update (or --uninstall)" in out and ".local/bin" not in out
