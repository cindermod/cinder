"""The guard itself: a launcher test can't reach the real Cinder and Discord folders."""
import os
import sqlite3

import pytest

import real_home
import cinder


def test_cinders_paths_are_in_the_temp_home():
    for ch in ("ptb", "canary", "stable"):
        cinder.use_channel(ch)
        for name in ("CINDER_HOME", "CONFIG_PATH", "STATE_PATH", "RECORD_PATH", "DEFAULT_OUT", "DISCORD_SOURCE", "LOG_PATH"):
            assert getattr(cinder, name).startswith(real_home.HOME + os.sep), (ch, name)


@pytest.mark.parametrize("name", ["Cinder", "Discord", "discordCANARY"])
def test_the_real_folders_are_refused(name, tmp_path):
    mine = tmp_path / "mine.txt"
    mine.write_text("fine")
    real = os.path.join(real_home.REAL, name, "cinder-test-never-written.txt")
    for use in (lambda: open(real, "w"), lambda: open(real), lambda: os.replace(mine, real), lambda: os.remove(real),
                lambda: os.listdir(os.path.dirname(real)), lambda: os.open(real, os.O_CREAT | os.O_WRONLY),
                lambda: os.mkdir(real), lambda: sqlite3.connect(real)):
        with pytest.raises(real_home.RealHome):
            use()


def test_other_folders_are_not(tmp_path):
    (tmp_path / "Discord").mkdir()
    (tmp_path / "Discord" / "x").write_text("fine")
    assert not real_home.guarded(os.path.join(real_home.REAL, "Temp", "Discord", "x"))
    assert not real_home.guarded(os.path.join(real_home.REAL, "DiscordGames"))
