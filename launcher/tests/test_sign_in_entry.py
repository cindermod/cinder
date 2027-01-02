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


HOME = EXE.removesuffix(r"\app\Cinder.exe")
BUILD = HOME + r"\builds\phoenix-2.0.102170\Discord.exe"


def reassert(values, exe: Optional[str] = EXE, fails=None):
    """(whether Discord's entry was changed, what is there then)"""
    left = dict(values)

    @contextlib.contextmanager
    def open_key(root, key, *_):
        assert (root, key) == ("HKCU", RUN)
        yield left

    def query(k, n):
        if n not in k:
            raise FileNotFoundError(n)
        return k[n], 1

    def write(k, n, _, kind, value):
        if fails:
            raise fails
        assert kind == 1
        k[n] = value
    reg = SimpleNamespace(HKEY_CURRENT_USER="HKCU", KEY_QUERY_VALUE=1, KEY_SET_VALUE=2, REG_SZ=1, OpenKey=open_key, QueryValueEx=query, SetValueEx=write)
    with mock.patch.dict(sys.modules, winreg=reg), mock.patch.object(sys, "platform", "win32"):
        return cinder.reassert_sign_in(exe, HOME), left


@pytest.mark.parametrize("flag", ["", "--start-inactive", "--start-minimized"])
def test_discords_new_entry_opens_cinder_not_a_build(flag):
    others = {"Discord": f'"{BUILD}"', "Other": "x"}
    want = f'"{EXE}" -- {flag}' if flag else f'"{EXE}"'
    for build in (f'"{BUILD}"', f'"{BUILD.upper()}"', BUILD):
        assert reassert({"Discord (GPUI)": f"{build} {flag}".strip(), **others}) == (True, {"Discord (GPUI)": want, **others})
    assert reassert({"Discord (GPUI)": want}) == (False, {"Discord (GPUI)": want})


@pytest.mark.parametrize("value", [
    r'"C:\Users\you\AppData\Local\Discord\phoenix-2.0.102170\Discord.exe" --start-inactive',     # Discord's own
    f'"{HOME}\\ptb\\builds\\phoenix-2.0.1\\DiscordPTB.exe" --start-inactive',     # another channel's Cinder: one name for all
    f'"{BUILD}" --start-inactive --other', f'"{BUILD}" --url', f'"{HOME}\\builds\\Discord.exe"', "", 7])
def test_any_other_entry_of_that_name_stays(value):
    assert reassert({"Discord (GPUI)": value}) == (False, {"Discord (GPUI)": value})


def test_discords_new_entry_is_never_made_and_a_failure_is_none_of_the_start():
    assert reassert({"Discord": f'"{BUILD}"'}) == (False, {"Discord": f'"{BUILD}"'})
    there = {"Discord (GPUI)": f'"{BUILD}"'}
    assert reassert(there, fails=PermissionError("no")) == (False, there)
    with mock.patch.object(cinder.buildinfo, "FROZEN", False):
        assert reassert(there, exe=None) == (False, there)


def test_the_watcher_and_each_start_look_at_it():
    source = (ROOT / "launcher" / "cinder.py").read_text(encoding="utf-8")
    for name in ("watch_rounds", "take_links_back"):
        assert "    reassert_sign_in()\n" in source.split(f"\ndef {name}(", 1)[1].split("\ndef ", 1)[0], name
    assert re.search(r"reassert_sign_in\(\).*\n +prune\(", source)      # (an old build goes only after that)


def test_no_installer_creates_a_watcher_at_sign_in():
    ps = (ROOT / "install" / "install.ps1").read_text(encoding="utf-8")
    cpp = (ROOT / "installer" / "installer.cpp").read_text(encoding="utf-8")
    writes = [line.strip() for line in ps.splitlines() if "Set-ItemProperty" in line and "RunKey" in line]
    update = "Set-ItemProperty -LiteralPath $script:RunKey -Name $Name -Value $next -ErrorAction Stop"
    assert writes == [
        "if ($null -ne $Was.run) { Set-ItemProperty -LiteralPath $script:RunKey -Name $script:LnkName -Value $Was.run }",  # Undo-Install
        update,
    ]
    # Only an existing Discord setting can change. Respect removal or an edit during setup.
    startup = ps.split("function Set-OneStartup(", 1)[1].split("\n}", 1)[0]
    steps = ["$now = Get-RegValue $script:RunKey $Name", "if ($now -isnot [string] -or -not $now) { return }",
             "$next = Discord-StartupCommand $now", "if (-not $next) { return }",
             "if ((Get-RegValue $script:RunKey $Name) -ceq $now) {", update]
    positions = [startup.index(step) for step in steps]
    assert positions == sorted(positions)
    assert re.findall(r"(\w+)\(HKEY_CURRENT_USER, kRunKey", cpp) == ["RegGetValueW", "RegDeleteKeyValueW", "RegGetValueW", "RegDeleteKeyValueW", "RegDeleteKeyValueW"]
    assert "--gate-only'" not in ps and not [line for line in cpp.splitlines() if "make_shortcut(" in line and "gate" in line]
