"""The sign-in entry of a Cinder before 1.0 (launcher/cinder.py drop_sign_in_entry). The registry here is a dict."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib
import re
import sys
from pathlib import Path
from typing import Optional
from types import SimpleNamespace
from unittest import mock

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "launcher"), str(ROOT / "patcher")]
import cinder  # noqa: E402

EXE = r"C:\Users\you\AppData\Local\Cinder\app\Cinder.exe"
RUN = r"Software\Microsoft\Windows\CurrentVersion\Run"


def drop(values, exe: Optional[str] = EXE, name="Cinder", fails=None):
    """(whether it went, what is left, the keys that were opened)"""
    left, opened = dict(values), []

    @contextlib.contextmanager
    def open_key(root, key, *_):
        opened.append((root, key))
        yield left

    def delete(k, n):
        if fails:
            raise fails
        del k[n]

    def query(k, n):
        if n not in k:
            raise FileNotFoundError(n)
        return k[n], 1
    reg = SimpleNamespace(HKEY_CURRENT_USER="HKCU", KEY_QUERY_VALUE=1, KEY_SET_VALUE=2, OpenKey=open_key, QueryValueEx=query, DeleteValue=delete)
    with mock.patch.dict(sys.modules, winreg=reg), mock.patch.object(sys, "platform", "win32"), mock.patch.object(cinder, "LNK_NAME", name):
        return cinder.drop_sign_in_entry(exe), left, opened


def test_its_own_entry_goes_and_nothing_else():
    others = {"Discord": "theirs", "Cinder PTB": f'"{EXE}" --watch'}
    assert drop({"Cinder": f'"{EXE}" --watch', **others}) == (True, others, [("HKCU", RUN)])
    assert drop({"Cinder": f'"{EXE.lower()}" --watch'})[:2] == (True, {})


@pytest.mark.parametrize("value", ['"C:\\Other\\Cinder.exe" --watch', f'"{EXE}"', f'"{EXE}" --watch --more', 7])
def test_one_that_is_something_else_stays(value):
    assert drop({"Cinder": value})[:2] == (False, {"Cinder": value})


def test_none_there_or_no_right_to_remove_it_is_no_failure():
    assert drop({})[0] is False
    assert drop({"Cinder": f'"{EXE}" --watch'}, fails=PermissionError("no"))[0] is False


def test_only_an_installed_cinder_looks():
    with mock.patch.object(cinder.buildinfo, "FROZEN", False):
        assert drop({"Cinder": f'"{sys.executable}" --watch'}, exe=None)[2] == []


def test_a_watcher_removes_it_even_when_another_one_runs():
    @contextlib.contextmanager
    def held(path, timeout):
        raise TimeoutError(path)
        yield
    with mock.patch.object(cinder, "drop_sign_in_entry") as went, mock.patch.object(cinder, "single_instance", held):
        assert cinder.watch(SimpleNamespace(interval=1)) == 0
    went.assert_called_once_with()


def test_no_installer_creates_a_watcher_at_sign_in():
    ps = (ROOT / "install" / "install.ps1").read_text(encoding="utf-8")
    cpp = (ROOT / "installer" / "installer.cpp").read_text(encoding="utf-8")
    writes = [line.strip() for line in ps.splitlines() if "Set-ItemProperty" in line and "RunKey" in line]
    update = "Set-ItemProperty -LiteralPath $script:RunKey -Name Discord -Value $next -ErrorAction Stop"
    assert writes == [
        "if ($null -ne $Was.run) { Set-ItemProperty -LiteralPath $script:RunKey -Name $script:LnkName -Value $Was.run }",  # Undo-Install
        update,
    ]
    # Only an existing Discord setting can change. Respect removal or an edit during setup.
    startup = ps.split("function Set-DiscordStartup(", 1)[1].split("\n}", 1)[0]
    steps = ["$now = Get-RegValue $script:RunKey 'Discord'", "if ($now -isnot [string] -or -not $now) { return }",
             "$next = Discord-StartupCommand $now", "if (-not $next) { return }",
             "if ((Get-RegValue $script:RunKey 'Discord') -ceq $now) {", update]
    positions = [startup.index(step) for step in steps]
    assert positions == sorted(positions)
    assert re.findall(r"(\w+)\(HKEY_CURRENT_USER, kRunKey", cpp) == ["RegGetValueW", "RegDeleteKeyValueW", "RegDeleteKeyValueW"]
    assert "--gate-only'" not in ps and not [line for line in cpp.splitlines() if "make_shortcut(" in line and "gate" in line]
