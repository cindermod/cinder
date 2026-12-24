"""Which Discord build `install.sh --update` takes: only one of the user's own channel. Runs the script's
own functions up to the point where it would begin to install, with made-up answers from Discord.
Nothing is downloaded, installed or removed.  python3 -m pytest install/tests/test_update_channel.py
"""
import os
import re
import shutil
import subprocess

import pytest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "install.sh")
pytestmark = pytest.mark.skipif(os.name != "posix" or not shutil.which("sh"), reason="needs a Unix sh")

STUBS = r"""
work=$(pwd) log=$(pwd)/log man=$(pwd)/man conf=$(pwd)/none state_dir=$(pwd)/none home=$(pwd)/none data_home=$(pwd)/none
mode= phoenix_arg= channel= dir_arg= yes=1 verbose= dry_run= purge= keep_phoenix= gui= win= net_by= tty_in= tty_out=
prev_mode=replace prev_phoenix= prev_owned= prev_channel= other_install= paused_build= skipped_build= seen_build=
c_bold= c_dim= c_reset= c_warn= c_ok= c_bad= g_ok= g_bad= release=0.9.0 release_build=0.9.0+new installed_version=0.8.0+old
arch=x86_64 bindir=$(pwd)/none phx=/x/discord phx_owned=/x phx_foreign= phx_how=found
for f in banner load_manifest discord_can_run phoenix_leftovers arch_from_phoenix show_facts dsection vlog; do eval "$f() { :; }"; done
find_phoenix() { :; }
section() { echo "$1"; }
say() { :; }
die() { echo "stopped: $*"; exit 1; }
fetch() {
   ch=${1#*channel=} ch=${ch%%&*}
   echo "$ch" >>asked
   cp "latest-of-$ch" "$2" 2>/dev/null
}
# Everything is decided here; a real run would go on.
gate_note() { echo "${want_phoenix:+${pick_version} ${pick_channel:-pinned}}"; exit 0; }
"""


def url(channel, version):
    return f"https://{channel}.dl2.discordapp.net/distro/phoenix/{channel}/linux/x64/{version}/full.distro"


def build(tmp_path, stopped=False, wrong=None, action="update", os_="linux", pin="2.0.200", latest=None, unlisted="try", tail="do_install", **given):
    """What the script would download ("" for nothing), and the channels it asked Discord about."""
    key = "linux-x86_64" if os_ == "linux" else "macos-arm64"
    (tmp_path / "man").write_text("".join("\t".join(row) + "\n" for row in (
        ["unlisted", key, unlisted], ["compat", key, pin, "ok", "0.1.0"],
        ["phoenix", key, pin, "5", "0" * 64, url("stable", pin), "1"])), newline="\n")
    for channel, version in (latest or {}).items():
        numbers = ", ".join(version.split("."))
        (tmp_path / f"latest-of-{channel}").write_text(
            f'{{"full": {{"host_version": [{numbers}], "package_sha256": "{"1" * 64}", "url": "{url((wrong or {}).get(channel, channel), version)}"}}}}', newline="\n")
    with open(SCRIPT, encoding="utf-8") as f:
        lines = f.read().rstrip("\n").split("\n")
    assert re.match(r"main\b", lines[-1])       # the call that starts it
    values = {"action": action, "os": os_, "osarch": key, "phx_version": "2.0.100", "phx_channel": "stable"} | given
    (tmp_path / "run.sh").write_text("\n".join(lines[:-1]) + STUBS + "\n".join(f"{k}='{v}'" for k, v in values.items())
                                     + "\nhead_size() { echo 5; }\nunbrotli_cmd() { :; }\nowned_default=$(pwd)/none\n" + tail + "\n", newline="\n")
    r = subprocess.run(["sh", "run.sh"], cwd=tmp_path, capture_output=True, text=True, timeout=60)
    assert (r.returncode, r.stderr) == (1 if stopped else 0, ""), r.stdout + r.stderr
    asked = tmp_path / "asked"
    return r.stdout.strip(), asked.read_text().split() if asked.exists() else []


NEWER = {"stable": "2.0.150", "ptb": "2.0.300", "canary": "2.0.400"}


@pytest.mark.parametrize("os_", ["linux", "macos"])
@pytest.mark.parametrize("had", ["stable", "pinned", ""])
def test_a_stable_user_gets_the_tested_build_not_a_newer_ptb_or_canary(tmp_path, os_, had):
    assert build(tmp_path, os_=os_, latest=NEWER, phx_channel=had) == ("2.0.200 pinned", ["stable"])


def test_an_untested_build_of_the_own_channel_stays_allowed(tmp_path):
    assert build(tmp_path, latest=NEWER | {"stable": "2.0.250"})[0] == "2.0.250 stable"


def test_but_not_where_untested_builds_wait(tmp_path):
    assert build(tmp_path, latest=NEWER | {"stable": "2.0.250"}, unlisted="pause")[0] == "2.0.200 pinned"


@pytest.mark.parametrize("action", ["repair", "install"])
@pytest.mark.parametrize("had", ["ptb", "canary"])
def test_a_ptb_or_canary_user_is_not_moved_to_the_tested_stable_build(tmp_path, had, action):
    assert build(tmp_path, action=action, latest=NEWER, phx_channel=had) == ("", [])


@pytest.mark.parametrize("os_", ["linux", "macos"])
@pytest.mark.parametrize("cinder", ["0.8.0+old", "0.9.0+new"])
@pytest.mark.parametrize("had", ["ptb", "canary"])
def test_an_update_looks_at_the_channel_that_is_installed(tmp_path, os_, cinder, had):
    new = {"os_": os_, "phx_channel": had, "installed_version": cinder}
    nothing = "Up to date" if cinder == "0.9.0+new" else ""     # (an older Cinder is still updated)
    assert build(tmp_path, latest=NEWER, **new) == (f"{NEWER[had]} {had}", [had])
    # the newest is there already, this release doesn't support it, or Discord doesn't answer: the app stays
    assert build(tmp_path, latest=NEWER, phx_version=NEWER[had], **new)[0] == nothing
    assert build(tmp_path, latest=NEWER, unlisted="pause", **new)[0] == nothing
    (tmp_path / f"latest-of-{had}").unlink()
    assert build(tmp_path, **new)[0] == nothing


def test_an_app_the_user_installed_is_left_alone(tmp_path):
    assert build(tmp_path, latest=NEWER, phx_owned="", phx_channel="", prev_channel="canary", installed_version="0.9.0+new") == ("Up to date", [])


def test_the_channel_of_the_last_install_counts_when_the_app_is_gone(tmp_path):
    assert build(tmp_path, latest=NEWER, phx="", phx_owned="", phx_version="", phx_channel="", prev_channel="canary") == ("2.0.400 canary", ["canary"])


GONE = {"phx": "", "phx_owned": "", "phx_version": "", "phx_channel": "", "prev_channel": "canary"}


@pytest.mark.parametrize("action", ["update", "repair", "install"])
def test_a_canary_app_that_is_gone_never_becomes_another_channel(tmp_path, action):
    # also when Cinder itself is up to date
    new = {"action": action, "latest": NEWER, "installed_version": "0.9.0+new"} | GONE
    assert build(tmp_path, **new)[0] == "2.0.400 canary"
    out = build(tmp_path, stopped=True, unlisted="pause", **new)[0]
    assert "The Discord Canary app that Cinder downloaded is gone" in out and "Nothing was changed." in out
    assert "--channel canary" in out and "--channel stable" in out
    assert build(tmp_path, unlisted="pause", **(new | {"channel": "stable"}))[0] == "2.0.200 pinned"


@pytest.mark.parametrize("had,asked_for,want", [("stable", "canary", "2.0.400 canary"), ("canary", "canary", "2.0.400 canary"),
                                               ("canary", "stable", "2.0.200 pinned")])
def test_a_channel_asked_for_by_name(tmp_path, had, asked_for, want):
    # also when Cinder itself is up to date already
    assert build(tmp_path, latest=NEWER, phx_channel=had, channel=asked_for, installed_version="0.9.0+new") == (want, [asked_for])


NO_APP = {"phx": "", "phx_owned": "", "phx_version": "", "phx_channel": ""}
OWN_DISCORD = {"phx_owned": "", "phx_channel": ""}


@pytest.mark.parametrize("os_", ["linux", "macos"])
@pytest.mark.parametrize("action", ["install", "repair", "update"])
@pytest.mark.parametrize("app", [NO_APP, OWN_DISCORD, {}])
@pytest.mark.parametrize("channel", ["ptb", "canary"])
def test_a_named_channel_without_a_question_is_that_channel_or_a_stop(tmp_path, os_, action, app, channel):
    new = {"os_": os_, "action": action, "channel": channel, "latest": NEWER} | app
    assert build(tmp_path, **new)[0] == f"{NEWER[channel]} {channel}"
    name = {"ptb": "PTB", "canary": "Canary"}[channel]
    out = build(tmp_path, stopped=True, unlisted="pause", **new)[0]
    assert f"Cinder 0.9.0 does not support a current {name} build yet. Nothing was changed." in out and "--channel stable" in out
    (tmp_path / f"latest-of-{channel}").unlink()
    out = build(tmp_path, stopped=True, **(new | {"latest": {}}))[0]
    assert f"Discord named no {name} build" in out


@pytest.mark.parametrize("os_", ["linux", "macos"])
@pytest.mark.parametrize("action", ["repair", "install"])
def test_the_installed_build_stays_when_the_named_channel_has_only_older_ones(tmp_path, os_, action):
    said = "say() { echo \"$1\"; }\ndo_install"
    new = {"os_": os_, "action": action, "channel": "stable", "phx_version": "2.0.300", "latest": {"stable": "2.0.400"}}
    assert build(tmp_path, **new)[0] == ""                                  # supported: it stays, also without the latest one
    assert build(tmp_path, **(new | {"latest": {"stable": "2.0.250"}}))[0] == ""
    assert build(tmp_path, **new, phx_channel="pinned")[0] == ""
    assert build(tmp_path, **(new | {"phx_version": "2.0.200"}))[0] == ""    # the tested one itself
    assert build(tmp_path, **(new | {"phx_version": "2.0.100"}))[0] == "2.0.200 pinned"
    # not supported: said, and it stays all the same
    out = build(tmp_path, unlisted="pause", tail=said, **new)[0]
    assert "does not support Discord 2.0.300 yet. It stays" in out and "--channel stable, without --yes" in out and "2.0.200 pinned" not in out
    # another channel's app is still replaced by the channel that was asked for
    assert build(tmp_path, **new, phx_channel="canary")[0] == "2.0.200 pinned"


def test_a_repair_keeps_a_newer_app_the_user_installed(tmp_path):
    new = {"action": "repair", "channel": "stable", "latest": NEWER} | OWN_DISCORD
    assert build(tmp_path, phx_version="2.0.300", **new)[0] == ""
    assert build(tmp_path, phx_version="2.0.100", **new)[0] == "2.0.200 pinned"


def test_an_older_build_can_still_be_chosen(tmp_path):
    tail = "menu() { echo \"starts at $2\"; eval \"$1=1\"; }\ndo_install"
    assert build(tmp_path, action="repair", channel="stable", latest={"stable": "2.0.400"}, phx_version="2.0.300", tty_in="1", yes="",
                 tail=tail)[0] == "starts at 3\n2.0.200 pinned"


@pytest.mark.parametrize("os_", ["linux", "macos"])
@pytest.mark.parametrize("action", ["install", "repair", "update"])
@pytest.mark.parametrize("asked_for,got", [("canary", "stable"), ("canary", "ptb"), ("ptb", "stable")])
def test_a_package_of_another_channel_is_never_taken(tmp_path, os_, action, asked_for, got):
    new = {"os_": os_, "latest": NEWER, "wrong": {asked_for: got}, "stopped": True}
    name = {"ptb": "PTB", "canary": "Canary"}[asked_for]
    want = f"Discord's answer for its {name} channel names a package of another channel. Nothing was changed."
    assert want in build(tmp_path, action=action, channel=asked_for, **new)[0]
    assert want in build(tmp_path, action=action, **new, **(GONE | {"prev_channel": asked_for}))[0]
    if action == "update":
        assert want in build(tmp_path, phx_channel=asked_for, **new)[0]


def test_a_wrong_answer_for_stable_leaves_the_tested_build(tmp_path):
    for given in ({}, {"channel": "stable"}):
        assert build(tmp_path, latest={"stable": "2.0.400"}, wrong={"stable": "canary"}, **given)[0] == "2.0.200 pinned"


def test_an_update_in_a_terminal_asks_nothing_so_it_stops_too(tmp_path):
    out = build(tmp_path, stopped=True, latest=NEWER, unlisted="pause", channel="canary", tty_in="1", yes="")[0]
    assert "does not support a current Canary build yet" in out


def test_another_channel_may_have_the_older_build(tmp_path):
    new = {"latest": NEWER, "phx_version": "2.0.500"}
    assert build(tmp_path, channel="canary", **new)[0] == "2.0.400 canary"
    assert build(tmp_path, channel="stable", phx_channel="canary", **new)[0] == "2.0.200 pinned"


def test_the_menu_starts_at_the_named_channel(tmp_path):
    tail = "menu() { echo \"starts at $2\"; eval \"$1=$2\"; }\ndo_install"
    for channel, want in (("canary", "starts at 2\n2.0.400 canary"), ("stable", "starts at 1\n2.0.200 pinned")):
        assert build(tmp_path, action="install", latest=NEWER, channel=channel, tty_in="1", yes="", mode="replace", tail=tail)[0] == want


def test_nothing_older_and_nothing_when_all_is_new(tmp_path):
    assert build(tmp_path, latest=NEWER, phx_version="2.0.200", installed_version="0.9.0+new") == ("Up to date", [])
    assert build(tmp_path, latest=NEWER, phx_version="2.0.500", phx_channel="canary", channel="canary") == ("", ["canary"])
    (tmp_path / "asked").unlink()
    assert build(tmp_path, latest=NEWER, phx_version="2.0.500", phx_channel="canary", channel="canary", installed_version="0.9.0+new") == ("Up to date", ["canary"])


@pytest.mark.parametrize("had,want", [("pinned", "2.0.250 stable"), ("canary", "2.0.400 canary")])
def test_a_yes_to_the_update_check_takes_the_build_it_offered(tmp_path, had, want):
    """--check-update asks about Discord's latest build; the install after the yes has to take that one."""
    tail = "state_dir=$(pwd)/data conf=$(pwd)/data/install.conf\nmkdir data\n: >$conf\ndiscord_build_now() { echo 2.0.200; }\nask_update() { return 0; }\nfact() { :; }\ndo_check_update"
    out, _ = build(tmp_path, action="check", latest=NEWER | {"stable": "2.0.250"}, phx_channel=had, phx_version="2.0.200",
                   installed_version="0.9.0+new", tail=tail)
    assert out.splitlines()[-1] == want
