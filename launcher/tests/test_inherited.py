"""The data settings of an open Discord never reach the Discord that Cinder starts. Nothing is started but this Python, once."""
import json
import os
import subprocess
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.dirname(HERE), os.path.join(os.path.dirname(os.path.dirname(HERE)), "patcher")]
import buildinfo  # noqa: E402
import inherited  # noqa: E402

DATA, ROAMING = inherited.SETTINGS
FOLDERS = list(buildinfo.CHANNEL_DIRS.values())
pytestmark = pytest.mark.skipif(os.name != "nt", reason="Windows only")


@pytest.mark.parametrize("folder", FOLDERS)
@pytest.mark.parametrize("which", [(DATA, ROAMING), (DATA,), (ROAMING,)])
def test_those_of_an_installed_discord_go(folder, which):
    values = dict(zip(inherited.SETTINGS, inherited.data_folders(r"C:\L", r"C:\R", folder), strict=True))
    env = {"PATH": "x", **{k: values[k].upper() for k in which}}
    assert inherited.drop_settings(env, r"C:\L", r"C:\R", FOLDERS) and env == {"PATH": "x"}


@pytest.mark.parametrize("env", [{}, {DATA: ""}, {DATA: r"D:\mine"}, {ROAMING: r"D:\mine"}, {DATA: r"C:\L\Discord\phoenix", ROAMING: r"D:\mine"},
                                 {DATA: r"C:\L\Discord\phoenix", ROAMING: r"C:\R\discordptb\phoenix"}])
def test_somebodys_own_stay(env):
    was = dict(env)
    assert not inherited.drop_settings(env, r"C:\L", r"C:\R", FOLDERS) and env == was


def test_a_program_started_afterwards_has_none(monkeypatch):
    """The real environment, and a real child of it: os.environ and what Windows hands on are the same thing."""
    for k, v in zip(inherited.SETTINGS, inherited.data_folders(r"C:\L", r"C:\R"), strict=True):
        monkeypatch.setenv(k, v)

    def child():
        code = f"import json, os; print(json.dumps([k in os.environ for k in {inherited.SETTINGS!r}]))"
        return json.loads(subprocess.run([sys.executable, "-I", "-c", code], capture_output=True, text=True, check=True, timeout=60, creationflags=0x08000000).stdout)
    assert child() == [True, True]
    assert inherited.drop_settings(os.environ, r"C:\L", r"C:\R", FOLDERS)
    assert child() == [False, False]


def test_the_launcher_does_it_before_anything_else():
    """Read, not run: before the arguments are looked at, so before every place that can start a program."""
    with open(os.path.join(os.path.dirname(HERE), "cinder.py"), encoding="utf-8") as f:
        main = f.read().split("\ndef main(argv=None):", 1)[1]
    assert main.index("inherited.drop_settings(os.environ, LOCAL,") < main.index("a = parse_args(argv)")
