"""Which Discord build `install.sh --update` takes: only one of the user's own channel. Runs the script's
own functions up to the point where it would begin to install, with made-up answers from Discord.
Nothing is downloaded, installed or removed.  python3 -m pytest install/tests/test_update_channel.py
"""
import json
import os
import re
import shutil
import subprocess
import sys
import typing

import pytest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "install.sh")
pytestmark = pytest.mark.skipif(os.name != "posix" or not shutil.which("sh"), reason="needs a Unix sh")
# Only on Linux does the script look when a Discord ends, with GNU's date. A Mac has another one.
gnu_date = pytest.mark.skipif(sys.platform == "darwin", reason="the script does this on Linux, with GNU's date")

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


MADE = 1_800_000_000          # when Discord made the build that is there, and a day in seconds
DAY = 86400


def dated(tmp_path, days, made=MADE, late="", built: object = "", **given):
    """build() with a Discord made on MADE, on that day plus days."""
    commit = "c0d81041bf775f11344619a0a49b349730ca8673"
    text = f"\0discord-desktop-phoenix@2.0.20270115080000.105+g{commit[:7]}{made}000{commit}" + (f"{made}07e1" if not late else late)
    (tmp_path / "discord").write_bytes(b"\x7fELF" + text.encode() + b"\0")
    if built:
        given["tail"] = 'sed -i "/^phoenix/s/\\$/\t' + str(built) + '/" man\n' + given.get("tail", "do_install")
    values: typing.Dict[str, typing.Any] = {"phx": str(tmp_path / "discord"), "dry_run": "1", "CINDER_TEST_NOW": int(MADE + days * DAY),
                                            "phx_version": "2.0.200", "installed_version": "0.9.0+new", **given}
    return build(tmp_path, **values)


def test_stable_is_looked_for_once_the_app_is_about_to_end(tmp_path):
    new: typing.Dict[str, typing.Any] = {"latest": {"stable": "2.0.250"}}
    assert dated(tmp_path, 10, **new) == ("Up to date", [])
    for days in (11.5, 14.5):
        assert dated(tmp_path, days, **new)[0] == "2.0.250 stable", days
    assert dated(tmp_path, 11.5, latest={"stable": "2.0.200"})[0] == "Up to date"
    # on a Mac Discord isn't asked, and an app of the user's own is left alone
    (tmp_path / "asked").unlink()
    assert dated(tmp_path, 14.5, os_="macos", **new) == ("Up to date", [])
    assert dated(tmp_path, 14.5, phx_owned="", phx_channel="", **new) == ("This Discord no longer connects", [])
    # nor is one that has ended "up to date" when there is no newer one
    assert dated(tmp_path, 14.5, latest={"stable": "2.0.200"})[0] == "No newer Discord found"


def test_stable_is_looked_for_when_the_app_crashes_at_its_start(tmp_path):
    state = tmp_path / "data" / "discord.json"
    state.parent.mkdir()
    new: typing.Dict[str, typing.Any] = {"latest": {"stable": "2.0.250"}, "state_dir": str(state.parent)}
    for text, looks in ((None, False), ('{"state": "trial", "crashed": "2.0.200", "schema": 1}', True), ('{\n "crashed": "2.0.200"\n}', True),
                        ('{"crashed": "2.0.199"}', False), ('{"state": "", "trial": {"version": "2.0.200", "crashes": 1}}', False), ("damaged", False)):
        if text is not None:
            state.write_text(text)
        assert (dated(tmp_path, 1, **new)[0] == "2.0.250 stable") == looks, text
    state.write_text('{"crashed": "2.0.200"}')
    assert dated(tmp_path, 1, phx_owned="", phx_channel="", **new)[0] == "Up to date"
    assert dated(tmp_path, 1, latest={"stable": "2.0.200"}, state_dir=str(state.parent))[0] == "Up to date"


SAYS = 'say() { echo "$1"; }\ndo_install'
PATCHER = os.path.join(os.path.dirname(SCRIPT), "..", "patcher")
DATA = "ä data"   # (a space and more than ASCII)


@pytest.fixture(params=["this Cinder", "one before left_out"])
def installed(request, monkeypatch):
    """The Cinder that is installed: install.sh is newer than it when a release is put over it."""
    monkeypatch.setitem(globals(), "WITHOUT", "" if request.param == "this Cinder" else """
def crashed(st, version, patcher):
    return st.get("crashed") == version and refused(st, version, patcher, False) is not None
del left_out, BEFORE
""")


WITHOUT = ""


def with_refusals(tmp_path, *refusals, patcher=None, updates="auto"):
    """The data folder of an installed Cinder whose own code wrote these refusals: (version, why, functions it lacks)."""
    data = tmp_path / DATA
    app = data / "app" / "patcher"
    if not app.exists():
        app.mkdir(parents=True)
        for path in [os.path.join(PATCHER, n) for n in os.listdir(PATCHER) if n.endswith(".py")] + [os.path.join(PATCHER, "..", "launcher", "updater.py")]:
            (app / os.path.basename(path)).symlink_to(os.path.realpath(path))
        if WITHOUT:
            module = app / "linux_discord.py"
            text = module.read_text(encoding="utf-8")
            module.unlink()
            module.write_text(text + WITHOUT, encoding="utf-8")
    code = ("import json, sys\nsys.dont_write_bytecode = True\nsys.path.insert(0, sys.argv[1] + '/app/patcher')\nimport linux, linux_discord as d\nst = {}\n"
            "for v, why, lacks in json.loads(sys.argv[2]): d.refuse(st, v, json.loads(sys.argv[3]) or linux.patcher_hash(), why, lacks)\n"
            "d.save(sys.argv[1], st)")
    subprocess.run([sys.executable, "-I", "-c", code, str(data), json.dumps(refusals), json.dumps(patcher)], check=True)
    (data / "launcher.json").write_text(json.dumps({"updates": updates}))
    return {"state_dir": str(data)}


CRASHED = "it closed right after its start"


@gnu_date
@pytest.mark.usefixtures("installed")
def test_a_discord_that_was_taken_out_again_does_not_come_back(tmp_path):
    """It crashed at its start, and the old one is back: an update keeps that one, says why, and takes the next that comes out."""
    given: typing.Dict[str, typing.Any] = with_refusals(tmp_path, ("2.0.250", CRASHED, []))
    new: typing.Dict[str, typing.Any] = {**given, "latest": {"stable": "2.0.250"}, "tail": SAYS}
    for days in (11.5, 12, 12, 13.9):
        out = dated(tmp_path, days, **new)[0]
        assert out.startswith("Up to date\n") and "2.0.250 stable" not in out, out
        assert f"Discord 2.0.250 is out, but Cinder doesn't take it: {CRASHED}. Discord 2.0.200 stays. This Discord works until" in out, out
    # It no longer connects: one that crashes only with Cinder opens without it, so nothing is left out any more.
    assert dated(tmp_path, 14.5, **new)[0].endswith("2.0.250 stable")
    # the same with a newer Cinder, which goes in, and with an install over it
    for more in ({"installed_version": "0.8.0+old"}, {"action": "install"}, {"action": "install", "verbose": "1", "mode": "replace"}):
        out = dated(tmp_path, 12, **{**new, **more})[0]
        assert "Discord 2.0.200 stays" in out and "2.0.250 stable" not in out and "Up to date" not in out, (more, out)
    assert dated(tmp_path, 12, **{**new, "latest": {"stable": "2.0.251"}})[0] == "2.0.251 stable"
    # one that a release names as tested is no exception, and nothing older comes instead of it
    for action in ("update", "install", "repair"):
        for latest in ("2.0.250", "2.0.200", "2.0.150"):
            out = dated(tmp_path, 1, pin="2.0.250", **{**new, "action": action, "latest": {"stable": latest}})[0]
            assert "Discord 2.0.200 stays" in out and " pinned" not in out and " stable" not in out, (action, latest, out)
        out = dated(tmp_path, 1, pin="2.0.250", **{**new, "action": action, "latest": {"stable": "2.0.251"}})[0]
        assert out.endswith("2.0.251 stable"), (action, out)


@gnu_date
@pytest.mark.usefixtures("installed")
def test_a_refusal_counts_as_long_as_it_does_for_cinder_itself(tmp_path):
    new: typing.Dict[str, typing.Any] = {"latest": {"stable": "2.0.250"}, "state_dir": str(tmp_path / DATA)}
    found = "Cinder doesn't find settings_page in it"
    for why, lacks in ((CRASHED, []), (found, ["settings_page"]), ("Cinder's scan of it failed", []), ("this system lacks something it needs: libx", [])):
        with_refusals(tmp_path, ("2.0.250", why, lacks))
        # (with an old one that can't connect any more, one without Cinder is better, and the installer gets libraries)
        for days, taken in ((12, False), (14.5, True)):
            assert (dated(tmp_path, days, **new)[0] == "2.0.250 stable") == taken, (why, days)
    # Another Cinder: what it finds counts anew. One that crashed is tried in the background, which has the way back; with updates off
    # there is no such look.
    with_refusals(tmp_path, ("2.0.250", found, ["settings_page"]), patcher="of another Cinder")
    assert dated(tmp_path, 12, **new)[0] == "2.0.250 stable"
    for updates, taken in (("auto", False), ("notify", False), ("off", True)):
        with_refusals(tmp_path, ("2.0.250", CRASHED, []), patcher="of another Cinder", updates=updates)
        out = dated(tmp_path, 12, tail=SAYS, **new)[0]
        assert ("2.0.250 stable" in out) == taken and ("with another Cinder. It is tried again in the background" in out) != taken, (updates, out)
    with_refusals(tmp_path, ("2.0.249", CRASHED, []))
    assert dated(tmp_path, 12, **new)[0] == "2.0.250 stable"


@gnu_date
def test_without_a_list_of_refusals_nothing_changes(tmp_path):
    state = tmp_path / DATA / "discord.json"
    new: typing.Dict[str, typing.Any] = {**with_refusals(tmp_path), "latest": {"stable": "2.0.250"}}
    for text in (None, "", "{}", "[]", '{"refused": ', '{"refused": []}', '{"refused": {"2.0.250": 1}}', '{"refused": {"2.0.250": {"why": 1}}}', '"refused"'):
        state.unlink(missing_ok=True)
        if text is not None:
            state.write_text(text)
        assert dated(tmp_path, 12, **new)[0] == "2.0.250 stable", text
    with_refusals(tmp_path, ("2.0.250", CRASHED, []))
    shutil.rmtree(tmp_path / DATA / "app")           # (nobody can tell for which Cinder it is)
    assert dated(tmp_path, 12, **new)[0] == "2.0.250 stable"


@gnu_date
@pytest.mark.usefixtures("installed")
def test_a_refused_one_can_still_be_chosen(tmp_path):
    """The menu lists it and doesn't start at it. With no Discord there, there is none to keep."""
    given: typing.Dict[str, typing.Any] = with_refusals(tmp_path, ("2.0.250", CRASHED, []))
    new: typing.Dict[str, typing.Any] = {**given, "action": "install", "channel": "stable", "latest": {"stable": "2.0.250"}, "tty_in": "1", "yes": "", "mode": "replace"}
    menu = "menu() { echo \"starts at $2\"; shift 3; printf '%s\\n' \"$@\"; pick=2; }\ndo_install"
    out = dated(tmp_path, 12, tail=menu, **new)[0].splitlines()
    assert out[0] == "starts at 3" and out[2] == "Download Latest stable: Phoenix 2.0.250 (didn't work with this Cinder)" and out[-1] == "2.0.250 stable", out
    assert dated(tmp_path, 12, **given, latest={"stable": "2.0.250"}, pin="2.0.1", phx_owned="", phx_version="", phx_channel="", tail="phx=; do_install")[0] == "2.0.250 stable"


@gnu_date
@pytest.mark.usefixtures("installed")
def test_somebody_who_has_the_refused_one_gets_the_next(tmp_path):
    given: typing.Dict[str, typing.Any] = with_refusals(tmp_path, ("2.0.200", CRASHED, []))
    assert dated(tmp_path, 1, latest={"stable": "2.0.250"}, **given)[0] == "2.0.250 stable"
    out = dated(tmp_path, 1, latest={"stable": "2.0.200"}, tail=SAYS, **given)[0]
    assert "no newer Discord build for it was found" in out and "stays" not in out, out
    # and one that only lacks something is better than one that crashes
    both: typing.Dict[str, typing.Any] = with_refusals(tmp_path, ("2.0.200", CRASHED, []), ("2.0.250", "Cinder's scan of it failed", []))
    assert dated(tmp_path, 1, latest={"stable": "2.0.250"}, **both)[0] == "2.0.250 stable"
    both = with_refusals(tmp_path, ("2.0.200", CRASHED, []), ("2.0.250", CRASHED, []))
    assert "2.0.250 stable" not in dated(tmp_path, 1, latest={"stable": "2.0.250"}, **both)[0]
    # one that starts and only lacks something is no reason to look before its end
    with_refusals(tmp_path, ("2.0.200", "Cinder doesn't find settings_page in it", ["settings_page"]))
    assert dated(tmp_path, 1, latest={"stable": "2.0.250"}, **given)[0] == "Up to date"


@gnu_date
def test_the_date_can_also_be_there_only_as_text(tmp_path):
    new: typing.Dict[str, typing.Any] = {"latest": {"stable": "2.0.250"}, "late": " -dev.20270115080000.gc0d8104"}
    assert dated(tmp_path, 11.5, **new)[0] == "2.0.250 stable" and dated(tmp_path, 10, **new)[0] == "Up to date"


def test_an_install_over_an_app_that_is_about_to_end_gets_a_new_one(tmp_path):
    def again(days, action="install", latest="2.0.250", **kw):
        return dated(tmp_path, days, action=action, latest={"stable": latest, "ptb": "2.0.300"}, **kw)[0]
    assert "2.0.250 stable" in again(14.5) and "2.0.250 stable" in again(11.5)
    assert "2.0.300 ptb" in again(14.5, phx_channel="ptb")
    for kept in (again(10), again(14.5, latest="2.0.200"), again(14.5, latest="2.0.150"), again(14.5, action="repair"),
                 again(14.5, phx_owned="", phx_channel="")):
        assert "2.0." not in kept, kept


@gnu_date
def test_it_says_until_when_the_app_works(tmp_path):
    out = dated(tmp_path, 1, tail='say() { echo "$1"; }\ndo_install')[0]
    assert "and Discord 2.0.200 is a tested build. This Discord works until 29 January 2027." in out or "until 28 January 2027." in out, out
    out = dated(tmp_path, 15, phx_owned="", phx_channel="", tail='say() { echo "$1"; }\ndo_install')[0]
    assert "no longer connects" in out and "where you got this one" in out


@gnu_date
@pytest.mark.parametrize("folder,ends", [("discord/phoenix-2.0.200", False), ("DiscordCanary/phoenix-2.0.200", False), ("discordptb/app-2.0.200", False),
                                         ("opt/cinder-phoenix", True), ("discord/phoenix", True), ("mydiscord/phoenix-2.0.200", True)])
def test_a_discord_in_discords_own_install_never_ends(tmp_path, folder, ends):
    there = tmp_path / "config" / folder / "bin"
    there.mkdir(parents=True)
    tail = f'mv "$phx" "{there}/x"; phx="{there}/x"; say() {{ echo "$1"; }}\ndo_install'
    out = dated(tmp_path, 15, phx_owned="", phx_channel="", tail=tail)[0]
    assert "is installed" in out and ("no longer connects" in out) == ends, out


@gnu_date      # (and dated(built=...) needs GNU's sed)
def test_a_new_install_never_gets_a_build_that_is_about_to_end(tmp_path):
    first: typing.Dict[str, typing.Any] = {"action": "install", "phx_owned": "", "phx_version": "", "phx_channel": "",
                                           "latest": {"stable": "2.0.250", "ptb": "2.0.300"}, "tail": "phx=; do_install"}
    for days, want in ((1, "2.0.200 pinned"), (11.5, "2.0.250 stable"), (15, "2.0.250 stable")):
        assert dated(tmp_path, days, built=MADE, **first)[0] == want, days
    (tmp_path / "latest-of-stable").unlink()                      # Discord doesn't answer for stable: the pin while it works
    first["latest"] = {"ptb": "2.0.300"}
    assert dated(tmp_path, 11.5, built=MADE, **first)[0] == "2.0.200 pinned"
    assert "named no stable build" in dated(tmp_path, 15, built=MADE, stopped=True, **first)[0]      # not PTB instead


RID = "2.0.20270115080000.105"


@pytest.mark.parametrize("name", ["2.0.200", RID])
def test_a_bad_build_is_not_supported_by_whichever_name(tmp_path, name):
    ask = ('printf "unlisted\tlinux-x86_64\ttry\ncompat\tlinux-x86_64\t2.0.200\t%s\t%s\t0\t' + RID + '\n" $status $min >man\n'
           f'supported "{name}" && echo yes || echo no')
    for status, min_, want in (("bad", "-", "no"), ("ok", "0.9.0", "yes"), ("ok", "0.9.1", "no")):
        assert build(tmp_path, status=status, min=min_, tail=ask)[0] == want, (status, min_)
    # other builds aren't it, and an older manifest has no such field
    assert build(tmp_path, status="bad", min="-", tail=ask.replace(f'"{name}"', '"2.0.1"'))[0] == "yes"
    assert build(tmp_path, status="bad", min="-", tail=ask.replace("\t0\t" + RID, "\t0").replace(f'"{name}"', f'"{RID}"'))[0] == "yes"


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


@pytest.mark.usefixtures("installed")
def test_the_update_check_does_not_offer_a_refused_one(tmp_path):
    tail = "state_dir=$(pwd)/'" + DATA + "'\nconf=$state_dir/install.conf\n: >\"$conf\"\ndiscord_build_now() { echo 2.0.200; }\nask_update() { echo \"asked: $1\"; return 1; }\nfact() { :; }\nrepatch() { :; }\ndo_check_update"
    new: typing.Dict[str, typing.Any] = {"action": "check", "latest": {"stable": "2.0.250"}, "phx_version": "2.0.200", "installed_version": "0.9.0+new", "tail": tail}
    with_refusals(tmp_path)
    assert "asked: Update Cinder to 0.9.0 (Phoenix 2.0.250)" in build(tmp_path, **new)[0]
    with_refusals(tmp_path, ("2.0.250", CRASHED, []))
    assert "2.0.250" not in build(tmp_path, **new)[0]
