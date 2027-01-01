"""The channel of a Discord on Windows: a signed map is looked up by it, for Discord's own install and for the copy that
Cinder downloads, which is in a folder "phoenix" on every channel. Made-up files and a made-up key, no network."""
import json
import os

import pytest

import buildinfo
import cinder_symbols
import map_pubkey
import mapapply
import update
from test_mapapply import BUILD, EXPECT, PUB, sha
from test_stale_maps import fitting, program

NAME = f"phoenix-{BUILD}"
OWN = {"stable": "Cinder/phoenix", "ptb": "Cinder/ptb/phoenix", "canary": "Cinder/canary/phoenix"}
PLACES = [(ch, where) for ch in buildinfo.CHANNEL_DIRS for where in (buildinfo.CHANNEL_DIRS[ch], OWN[ch])]


@pytest.fixture(autouse=True)
def alone(monkeypatch):
    monkeypatch.setenv("CINDER_MAP_URL", "off")
    monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
    monkeypatch.setattr(update, "map_dirs", lambda out: [os.path.join(out, "maps")])
    monkeypatch.setattr(cinder_symbols, "DECLS", [("gateway_peek", "w", "w")])


def discord(source, ch, packaging=True, marker=None, name=NAME):
    folder = os.path.join(source, name)
    os.makedirs(folder)
    with open(os.path.join(folder, buildinfo.CHANNEL_EXES[ch]), "wb") as f:
        f.write(program())
    if packaging:
        with open(os.path.join(folder, "discord-packaging.json"), "w") as f:
            json.dump({"channel": ch, "runtime_executable": buildinfo.CHANNEL_EXES[ch], "version": 2}, f)
    if marker:
        mark(source, marker)
    return folder


def mark(source, ch):
    os.makedirs(source, exist_ok=True)
    with open(os.path.join(source, ".cinder-phoenix"), "w") as f:
        f.write(f"{BUILD}\n{ch}\n")


def put_map(out, ch):
    exe = buildinfo.CHANNEL_EXES[ch]
    m = fitting(discord={**EXPECT, "channel": ch}, files={exe: {"stock_sha256": sha(program()), "patched_sha256": sha(program())}})
    os.makedirs(os.path.join(out, "maps"), exist_ok=True)
    with open(os.path.join(out, "maps", mapapply.map_name(m["discord"])), "w") as f:
        json.dump(m, f)


@pytest.mark.parametrize("ch, where", PLACES)
def test_the_signed_map_of_each_channel_is_found_in_both_places(tmp_path, capsys, ch, where):
    source, out = str(tmp_path / where), str(tmp_path / "out")
    discord(source, ch, marker=ch if where == OWN[ch] else None)
    put_map(out, ch)
    assert update.map_fits(source, out, NAME), capsys.readouterr().out
    assert buildinfo.win_discord(source, NAME) == {**EXPECT, "channel": ch}


@pytest.mark.parametrize("ch, where", PLACES)
def test_another_channels_map_is_not_taken(tmp_path, ch, where):
    source, out = str(tmp_path / where), str(tmp_path / "out")
    discord(source, ch)
    for other in set(buildinfo.CHANNEL_DIRS) - {ch}:
        put_map(out, other)
    assert not update.map_fits(source, out, NAME)


def test_what_says_the_channel(tmp_path):
    def of(source, name=NAME):
        return buildinfo.channel_of(str(tmp_path / source), name)
    discord(str(tmp_path / "a"), "canary", packaging=False)
    assert of("a") == "canary"                                          # the program's name
    discord(str(tmp_path / "DiscordPTB"), "canary")
    assert of("DiscordPTB") == "canary"                                 # not the folder's
    discord(str(tmp_path / "b"), "ptb", marker="canary")
    assert of("b") == "ptb"                                             # Discord's files before Cinder's note
    for said, ch in (("canary", "canary"), ("ptb", "ptb"), ("stable", "stable"), ("pinned", "stable")):
        mark(str(tmp_path / "c"), said)
        assert of("c") == ch                                            # a build that is still to be downloaded
    assert of("a", "phoenix-2.0.999999") == "canary"                    # ... into Discord's own folder: the builds there


@pytest.mark.parametrize("packaging", ["{not json", "[]", '{"channel": 7}', '{"channel": "beta"}'])
def test_a_channel_nobody_names_is_not_taken_for_stable(tmp_path, capsys, packaging):
    source, out = str(tmp_path / "phoenix"), str(tmp_path / "out")
    folder = os.path.join(source, NAME)
    os.makedirs(folder)
    with open(os.path.join(folder, "discord-packaging.json"), "w") as f:
        f.write(packaging)
    mark(source, "something")
    put_map(out, "stable")
    with pytest.raises(buildinfo.UnknownChannel):
        buildinfo.win_discord(source, NAME)
    assert not update.map_fits(source, out, NAME)
    assert "can't tell if phoenix-" in capsys.readouterr().out


def test_two_channels_in_one_folder_say_nothing(tmp_path):
    folder = discord(str(tmp_path / "x"), "ptb", packaging=False)
    with open(os.path.join(folder, "DiscordCanary.exe"), "wb"):
        pass
    with pytest.raises(buildinfo.UnknownChannel):
        buildinfo.channel_of(str(tmp_path / "x"), NAME)
