"""The guard itself: a launcher test can't reach the real Cinder and Discord folders."""
import os
import sqlite3
import subprocess
import sys

import pytest

import real_home

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))     # also when this file runs alone
import cinder  # noqa: E402


def test_cinders_paths_are_in_the_temp_home():
    for ch in ("ptb", "canary", "stable"):
        cinder.use_channel(ch)
        for name in ("CINDER_HOME", "CONFIG_PATH", "STATE_PATH", "RECORD_PATH", "DEFAULT_OUT", "DISCORD_SOURCE", "LOG_PATH"):
            assert getattr(cinder, name).startswith(real_home.HOME + os.sep), (ch, name)


@pytest.mark.parametrize("name", ["Cinder", "Discord", "discordCANARY"])
def test_the_real_folders_are_refused(name):
    real = os.path.join(real_home.REAL, name, "cinder-test-never-written.txt")
    for use in (lambda: open(real, "w"), lambda: open(real), lambda: os.replace(__file__, real), lambda: os.remove(real),
                lambda: os.listdir(os.path.dirname(real)), lambda: os.open(real, os.O_CREAT | os.O_WRONLY),
                lambda: os.mkdir(real), lambda: sqlite3.connect(real)):
        with pytest.raises(real_home.RealHome):
            use()


def test_the_real_folder_is_guarded_although_the_variable_points_elsewhere():
    """Somebody redirected LOCALAPPDATA for the tests: that must not open the way to the real one."""
    code = "import os, real_home; print(real_home.guarded(os.path.join(os.path.expanduser('~'), 'AppData', 'Local', 'Cinder', 'x')), real_home.guarded(os.path.join(os.environ['WAS'], 'Discord', 'x')))"
    other = os.path.join(real_home.HOME, "elsewhere")
    env = {**os.environ, "LOCALAPPDATA": other, "WAS": other}
    r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env, cwd=os.path.dirname(os.path.abspath(__file__)))
    assert r.stdout.split() == ["True", "True"], r.stderr


def test_other_folders_are_not(tmp_path):
    (tmp_path / "Discord").mkdir()
    (tmp_path / "Discord" / "x").write_text("fine")
    assert not real_home.guarded(os.path.join(real_home.REAL, "Temp", "Discord", "x"))
    assert not real_home.guarded(os.path.join(real_home.REAL, "DiscordGames"))
