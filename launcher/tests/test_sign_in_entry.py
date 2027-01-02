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


def reassert(values, exe: Optional[str] = EXE, fails=None, later: Optional[dict] = None, cfg=None):
    """(the build that Discord's entry still names, what is there then). LATER: what the user changes between the look and the write."""
    left, looks = dict(values), []

    @contextlib.contextmanager
    def open_key(root, key, *_):
        assert (root, key) == ("HKCU", RUN)
        looks.append(key)
        if later is not None and len(looks) == 2:
            left.clear()
            left.update(later)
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
    with mock.patch.dict(sys.modules, winreg=reg), mock.patch.object(sys, "platform", "win32"), mock.patch.object(cinder, "load_config", lambda: {} if cfg is None else cfg):
        return cinder.reassert_sign_in(exe, HOME), left


@pytest.mark.parametrize("flag", ["", "--start-inactive", "--start-minimized", "--start-inactive --start-minimized"])
def test_discords_new_entry_opens_cinder_not_a_build(flag):
    others = {"Discord": f'"{BUILD}"', "Other": "x"}
    want = f'"{EXE}" -- {flag}' if flag else f'"{EXE}"'
    for build in (f'"{BUILD}"', f'"{BUILD.upper()}"', BUILD):
        assert reassert({"Discord (GPUI)": f"{build} {flag}".strip(), **others}) == (None, {"Discord (GPUI)": want, **others})
    assert reassert({"Discord (GPUI)": want}) == (None, {"Discord (GPUI)": want})


@pytest.mark.parametrize("value", [
    r'"C:\Users\you\AppData\Local\Discord\phoenix-2.0.102170\Discord.exe" --start-inactive',     # Discord's own
    r'"C:\Users\you\AppData\Local\Discord\Discord.exe" --processStart Discord.exe --process-start-args "--start-inactive"',
    f'"{HOME}\\ptb\\builds\\phoenix-2.0.1\\DiscordPTB.exe" --start-inactive',     # another channel's Cinder: one name for all
    f'"{BUILD}" --start-inactive --other', f'"{BUILD}" --start-minimized --start-inactive', f'"{BUILD}" --url', f'"{BUILD}" -- --start-inactive',
    f'"{HOME}\\tools\\Backup.exe"', f'"{HOME}\\builds\\phoenix-2.0.1\\Other.exe" --start-inactive', f'"{HOME}\\builds\\a\\b\\Discord.exe"',
    f'"{HOME}\\builds\\Discord.exe"', "", 7])
def test_any_other_entry_of_that_name_stays(value):
    assert reassert({"Discord (GPUI)": value}) == (None, {"Discord (GPUI)": value})


def test_discords_new_entry_is_never_made_and_a_failure_is_none_of_the_start():
    assert reassert({"Discord": f'"{BUILD}"'}) == (None, {"Discord": f'"{BUILD}"'})
    there, build = {"Discord (GPUI)": f'"{BUILD.upper()}"'}, "phoenix-2.0.102170"
    assert reassert(there, fails=PermissionError("no")) == (build, there)
    assert reassert(there, cfg=cinder.Unread()) == (build, there)
    with mock.patch.object(cinder.buildinfo, "FROZEN", False):
        assert reassert(there, exe=None) == (None, there)


@pytest.mark.parametrize("later", [{}, {"Discord (GPUI)": "another choice"}])
def test_a_choice_made_meanwhile_stays(later):
    """Switched off, or changed, between the look and the write."""
    assert reassert({"Discord (GPUI)": f'"{BUILD}"'}, later=later)[1] == later


def test_a_build_the_entry_still_names_is_not_removed(tmp_path):
    for n in range(1, 7):
        folder = tmp_path / f"phoenix-2.0.{n}"
        folder.mkdir()
        (folder / "build.json").write_text("{}")
    assert str(tmp_path / "phoenix-2.0.1") in cinder.builds_to_prune(str(tmp_path), 1, (None,))
    assert str(tmp_path / "phoenix-2.0.1") not in cinder.builds_to_prune(str(tmp_path), 1, ("phoenix-2.0.1",))


def test_the_watcher_and_each_start_look_at_it():
    source = (ROOT / "launcher" / "cinder.py").read_text(encoding="utf-8")
    for name in ("watch_rounds", "take_links_back"):
        assert "    reassert_sign_in()\n" in source.split(f"\ndef {name}(", 1)[1].split("\ndef ", 1)[0], name
    assert "prune(os.path.dirname(dst), a.keep, protect=(name, reassert_sign_in()), source=a.source)" in source


def test_no_installer_creates_a_watcher_at_sign_in():
    ps = (ROOT / "install" / "install.ps1").read_text(encoding="utf-8")
    cpp = (ROOT / "installer" / "installer.cpp").read_text(encoding="utf-8")
    writes = [line.strip() for line in ps.splitlines() if "Set-ItemProperty" in line and "RunKey" in line]
    theirs = "Set-ItemProperty -LiteralPath $script:RunKey -Name Discord -Value $next -ErrorAction Stop"
    both = "if ($Next) { Set-ItemProperty -LiteralPath $script:RunKey -Name $Name -Value $Next -ErrorAction Stop }"
    assert writes == [
        "if ($null -ne $Was.run) { Set-ItemProperty -LiteralPath $script:RunKey -Name $script:LnkName -Value $Was.run }",  # Undo-Install
        "if ($w.old) { Set-ItemProperty -LiteralPath $script:RunKey -Name $w.name -Value $w.old } elseif ($w.new) { Remove-ItemProperty -LiteralPath $script:RunKey -Name $w.name }",
        theirs, both,
    ]
    # Only an existing Discord setting can change. Respect removal or an edit during setup.
    startup = ps.split("function Set-DiscordStartup(", 1)[1].split("\n}", 1)[0]
    steps = ["$now = Get-RegValue $script:RunKey 'Discord'", "if ($now -isnot [string] -or -not $now) { return }",
             "$next = Discord-StartupCommand $now", "if (-not $next) { return }",
             "if ((Get-RegValue $script:RunKey 'Discord') -ceq $now) {", theirs]
    positions = [startup.index(step) for step in steps]
    assert positions == sorted(positions)
    # Both of Discord's entries: written in one place, and only for a choice that is there
    change = ps.split("function Set-Startup(", 1)[1].split("\n}", 1)[0]
    assert change.index("if ((Get-RegValue $script:RunKey $Name) -cne $Now) { return }") < change.index(both)
    assert re.findall(r"(\w+)\(HKEY_CURRENT_USER, kRunKey, ([\w.]+)", cpp) == [
        ("RegGetValueW", "lnk_name"), ("RegDeleteKeyValueW", "lnk_name"), ("RegGetValueW", "entry.c_str"), ("RegSetKeyValueW", "name.c_str"), ("RegGetValueW", "name.c_str"),
        ("RegDeleteKeyValueW", "name.c_str"), ("RegSetKeyValueW", "kNew"), ("RegDeleteKeyValueW", "kNew"), ("RegDeleteKeyValueW", "lnk_name")]
    assert "--gate-only'" not in ps and not [line for line in cpp.splitlines() if "make_shortcut(" in line and "gate" in line]
