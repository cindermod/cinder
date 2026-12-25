"""install.ps1 loads the two PowerShell modules it needs before it uses a command in them: otherwise PowerShell first looks
through every module that is installed. Only the script's first lines run here, so nothing is installed.
python -m pytest install/tests/test_script_modules.py
"""
import os
import re
import shutil
import subprocess
import sys

import pytest

SCRIPT = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "install.ps1"), encoding="ascii").read()
OPENS = "New-Module -Name CinderInstall -ReturnResult -ArgumentList $CinderInstallArgs -ScriptBlock {\n"
LOADS = SCRIPT[SCRIPT.index("foreach ($m in 'Management', 'Utility') {"):SCRIPT.index("foreach ($n in 'Update', ")]
SHELLS = [s for s in ("powershell", "pwsh") if sys.platform == "win32" and shutil.which(s)]
windows = pytest.mark.skipif(sys.platform != "win32", reason="install.ps1 is for Windows")


def commands(text):
    return re.findall(r"(?<![\w$-])[A-Z][a-z]+-[A-Z]\w+", re.sub(r"(?m)^\s*#.*$", "", text))


def test_the_modules_are_loaded_before_the_first_command_in_one():
    before = SCRIPT[:SCRIPT.index(LOADS)]
    assert commands(before) == ["New-Module"]       # (which PowerShell always has)
    assert before.count(OPENS) == 1 and re.sub(r"(?m)^#.*\n", "", before.split(OPENS)[1]) == "param($Bound)\n"
    assert commands(LOADS) == ["Get-Module", "Import-Module"]     # (PowerShell always has these too)
    assert commands(SCRIPT.split(LOADS)[1])[0] == "Set-Variable"


def start(shell, tmp_path, script, how="-File", modules=None):
    env = {k: v for k, v in os.environ.items() if k != "PSMODULEPATH"}      # (Python has every name in capitals)
    if modules:
        env["PSModulePath"] = str(modules)
    (tmp_path / "start.ps1").write_text(script, encoding="ascii")
    what = ["-File", str(tmp_path / "start.ps1")] if how == "-File" else \
        ["-Command", f"[IO.File]::ReadAllText('{tmp_path / 'start.ps1'}') | iex; 'left: ' + (Get-Variable m, n, CinderInstallArgs -ErrorAction SilentlyContinue).Count"]
    r = subprocess.run([shell, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", *what], env=env, cwd=tmp_path, capture_output=True, text=True, timeout=120)
    assert (r.returncode, r.stderr) == (0, ""), r.stdout + r.stderr
    return r.stdout.split("\n")[:-1]


def first_lines(then, **changed):
    """The script up to there, then THEN, then its end."""
    head = SCRIPT[:SCRIPT.index(LOADS)] + LOADS
    for old, new in changed.items():
        assert old in head
        head = head.replace(old, new)
    return head + then + "\n}\n$CinderInstallRc\nRemove-Variable CinderInstallArgs, CinderInstallRc\n"


LOADED = "(Get-Module Microsoft.PowerShell.Management, Microsoft.PowerShell.Utility | ForEach-Object { [string]$_.Path.StartsWith($PSHOME, 'OrdinalIgnoreCase') }) -join ' '"


@windows
@pytest.mark.parametrize("shell", SHELLS)
@pytest.mark.parametrize("how", ["-File", "iex"])
def test_they_are_powershells_own_and_nothing_stays_behind(tmp_path, shell, how):
    """Also when another module has such a name and comes first."""
    for name in ("Management", "Utility"):
        other = tmp_path / "modules" / f"Microsoft.PowerShell.{name}"
        other.mkdir(parents=True)
        (other / f"{other.name}.psm1").write_text("'the wrong one'\n")
    said = start(shell, tmp_path, first_lines(LOADED), how, tmp_path / "modules")
    assert said == ["True True"] + (["left: 0"] if how == "iex" else [])


# What somebody can have in their session: names of their own that these modules have too
MINE = "function global:Get-FileHash { 'my function' }; ${alias:gin} = 'Get-Command'; "
SAYS = " [Console]::WriteLine((Get-FileHash) + ', ' + ${alias:gin})\n"


@windows
@pytest.mark.parametrize("shell", SHELLS)
@pytest.mark.parametrize("loaded", ["", "$null = Split-Path 'a'; $null = Get-Random; "], ids=["not loaded yet", "loaded before"])
def test_the_users_own_commands_stay(tmp_path, shell, loaded):
    script = first_lines(LOADED).replace("$CinderInstallArgs = [hashtable]", loaded + MINE + "\n$CinderInstallArgs = [hashtable]") + SAYS
    assert start(shell, tmp_path, script) == ["True True", "my function, Get-Command"]


@windows
@pytest.mark.parametrize("shell", SHELLS)
def test_nothing_is_said_about_it_with_verbose_messages_on(tmp_path, shell):
    script = first_lines("$global:VerbosePreference = 'SilentlyContinue'; " + LOADED)
    assert start(shell, tmp_path, script.replace("$CinderInstallArgs = [hashtable]", "$global:VerbosePreference = 'Continue'\n$CinderInstallArgs = [hashtable]")) == ["True True"]


@windows
@pytest.mark.parametrize("shell", SHELLS)
def test_without_them_the_script_goes_on_as_before(tmp_path, shell):
    script = first_lines("Set-Variable x 'goes on'; Join-Path $x 'here'", PSHOME="CinderInstallRc\\nowhere")
    assert start(shell, tmp_path, script) == ["goes on\\here"]
