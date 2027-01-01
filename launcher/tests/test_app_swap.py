"""install.ps1 swaps Cinder's app folder by giving folders other names, each in one step: with a file in one of them open, everything
is as it was. And what an older install.ps1 left half moved becomes one folder again. All in the test's own folder. What deletes is
replaced here (test_uninstall_last.py and test_swap_recovery.ps1 have the real ones), so this is fine on any PC."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, shutil, subprocess, sys
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[2]
pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
RUN = r"""
$ErrorActionPreference = 'Stop'; Set-StrictMode -Version 2
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:T_SCRIPT, [ref]$null, [ref]$null)
. (Join-Path (Split-Path $env:T_SCRIPT) 'tests\copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
$all = @{}; foreach ($f in $ast.FindAll({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)) { if (-not $all[$f.Name]) { $all[$f.Name] = $f } }
foreach ($n in 'Move-Whole', 'Held-File', 'Files-In', 'Raw-Path', 'Is-There', 'Is-Link', 'App-Leftovers', 'Join-Halves', 'Only-In', 'Lock-Held', 'Put-App',
        'Is-Unfinished', 'Restore-OldApp', 'Swap-OldApp') {
    . ([scriptblock]::Create($all[$n].Extent.Text))
}
function Act([string]$What, [scriptblock]$Do, [string]$Real) { & $Do }
function Log([string]$Text) { "log: $Text" | Out-Host }
function Start-Sleep { }   # (it tries as often, only faster)
function Remove-Hollow([string]$Folder) { }
function Remove-Unused([string]$Path) { "goes: $(Split-Path -Leaf $Path)" | Out-Host }
function Remove-Whole([string]$Path) { if (Is-There $Path) { throw "$Path is still there" } }
function Set-Aside([string]$Folder) { if ($env:T_HOLD -and $Folder.EndsWith('.old') -and -not $script:Held) { $script:Held = [IO.File]::Open("$env:T_HOLD", 'Open', 'Read', 'Read') } }
function Assert-NoDiscord { }
function Linked-Elsewhere([switch]$Install) { }
function Stage-App([string]$Zip) { return "$env:T_TOP\stage" }
$CinderAppDll = 'cindercore.dll'; $CinderUnfinished = 'install-unfinished'; $Uninstall = $CheckUpdate = $false
function Clear-OldCopy([string]$Folder) { "goes: $(Split-Path -Leaf $Folder)" | Out-Host }
$script:ReleaseBuild = '9.9.9'; $script:Held = $null
$script:Away = $null; $script:CinderHome = "$env:T_TOP\Cinder"; $script:AppDir = "$env:T_TOP\Cinder\app"
try { . ([scriptblock]::Create($env:T_DO)); 'done' } catch { "stopped: $_" }
"""


@pytest.fixture(params=["powershell.exe", "pwsh.exe"])
def run(request, tmp_path):
    shell = shutil.which(request.param)
    if not shell:
        pytest.skip("not here")
    (tmp_path / "run.ps1").write_text(RUN, encoding="ascii")

    def do(what, **env):
        r = subprocess.run([shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(tmp_path / "run.ps1")], capture_output=True, text=True, timeout=120,
                           env={**os.environ, "T_SCRIPT": str(ROOT / "install/install.ps1"), "T_TOP": str(tmp_path), "T_DO": what, **env})
        assert r.returncode == 0, r.stdout + r.stderr
        return r.stdout
    return do


def put(folder, *names):
    for n in names:
        p = Path(folder, n)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(f"{Path(folder).name}: {n}")


def tree(folder):
    """{path: text}, a folder with nothing in it as None."""
    out = {}
    for d, dirs, names in os.walk(folder):
        at = os.path.relpath(d, folder).replace("\\", "/")
        out.update({f"{at}/{n}".removeprefix("./"): Path(d, n).read_text() for n in names})
        if not dirs and not names:
            out[at] = None
    return out


APP = ("Cinder.exe", "_internal/a.dll", "_internal/b.dll", "cinder-files.txt", "mine.txt", "zz.txt")


@pytest.mark.parametrize("name", ["Cinder.exe", "mine.txt", "_internal/b.dll"])
def test_a_folder_with_an_open_file_stays_as_it_is(run, tmp_path, name):
    home = tmp_path / "Cinder"
    put(home / "app", *APP)
    before = tree(home)
    with open(home / "app" / name):
        said = run('Move-Whole "$script:AppDir" "$script:AppDir.old"')
        assert f"stopped: a program has {home / 'app' / name.replace('/', os.sep)} open" in said, said
        assert tree(home) == before
    assert "done" in run('Move-Whole "$script:AppDir" "$script:AppDir.old"')
    assert tree(home / "app.old") == tree_of(before) and os.listdir(home) == ["app.old"]


def tree_of(before):
    return {n.split("/", 1)[1]: t for n, t in before.items()}


def test_never_into_or_over_a_folder_that_is_there(run, tmp_path):
    home = tmp_path / "Cinder"
    put(home / "app", "a.txt")
    (home / "app.old").mkdir()
    before = tree(home)
    assert "is already there" in run('Move-Whole "$script:AppDir" "$script:AppDir.old"')
    assert "is not in the same folder as" in run('Move-Whole "$script:AppDir" "$env:T_TOP\\app"')
    assert "stopped: " in run('Move-Whole "$script:AppDir.none" "$script:AppDir.new"')
    assert tree(home) == before and not (tmp_path / "app").exists()


def test_of_a_link_only_the_link_gets_the_name(run, tmp_path):
    import _winapi
    home, theirs = tmp_path / "Cinder", tmp_path / "theirs"
    put(theirs, "a.txt", "deep/b.txt")
    home.mkdir()
    before = tree(theirs)
    _winapi.CreateJunction(str(theirs), str(home / "app"))
    assert "done" in run('Move-Whole "$script:AppDir" "$script:AppDir.old"')
    assert os.listdir(home) == ["app.old"] and os.path.samefile(home / "app.old", theirs) and tree(theirs) == before
    os.rmdir(home / "app.old")   # (the link)
    assert tree(theirs) == before


@pytest.mark.parametrize("held", ["app", "app.new"])
def test_an_install_that_cannot_swap_leaves_the_old_cinder(run, tmp_path, held):
    """A file open in the installed Cinder, or (a virus scanner) in the new one."""
    home = tmp_path / "Cinder"
    put(home / "app", *APP)
    put(tmp_path / "stage", "Cinder.exe", "_internal/a.dll")
    put(tmp_path, "new.dll", "new.ps1")
    before = tree(home)
    said = run("Put-App 'x' \"$env:T_TOP\\new.dll\" \"$env:T_TOP\\new.ps1\"", T_HOLD=str(home / held / "_internal" / "a.dll"))
    assert "stopped: " in said and f"a program has {home / held / '_internal' / 'a.dll'} open" in said and "goes: app.new" in said, said
    assert ("so Cinder was not changed" if held == "app" else "so nothing was changed") in said
    assert {n: t for n, t in tree(home).items() if not n.startswith("app.new/")} == before and not (home / "app.old").exists()


PUT = "Put-App 'x' \"$env:T_TOP\\new.dll\" \"$env:T_TOP\\new.ps1\""
MARK = "install-unfinished"


def unfinished(home, *more):
    put(home / "app", "Cinder.exe", "version.txt", MARK, *more)
    put(home / "app.old", "Cinder.exe", "mine.txt")
    return tree(home / "app"), tree(home / "app.old")


@pytest.mark.parametrize("do", ["App-Leftovers", "Restore-OldApp"])
def test_the_cinder_that_worked_comes_back_after_an_install_that_was_stopped(run, tmp_path, do):
    """At the start of a run only when nothing in app can start: the others wait for Put-App."""
    home = tmp_path / "Cinder"
    new, old = unfinished(home)
    if do == "App-Leftovers":
        before = tree(home)
        assert "goes: " not in run(do) and tree(home) == before
        (home / "app" / "Cinder.exe").unlink()
        new = tree(home / "app")
    assert "goes: app.failed" in run(do)
    assert tree(home / "app") == old and tree(home / "app.failed") == new and not (home / "app.old").exists()


@pytest.mark.parametrize("why", ["it was finished", "the old one wasn't either", "no Cinder.exe in it", "an uninstall", "a check"])
def test_otherwise_both_stay(run, tmp_path, why):
    home = tmp_path / "Cinder"
    unfinished(home)
    if why in ("an uninstall", "a check"):
        (home / "app" / "Cinder.exe").unlink()
    if why == "it was finished":
        (home / "app" / MARK).unlink()
    if why == "the old one wasn't either":
        put(home / "app.old", MARK)
    if why == "no Cinder.exe in it":
        (home / "app.old" / "Cinder.exe").unlink()
    before = tree(home)
    run({"an uninstall": "$Uninstall = $true; ", "a check": "$CheckUpdate = $true; "}.get(why, "") + "App-Leftovers")
    assert tree(home) == before


@pytest.mark.parametrize("held", ["app", "app.old"])
def test_one_that_cannot_move_is_never_deleted(run, tmp_path, held):
    home = tmp_path / "Cinder"
    unfinished(home)
    put(tmp_path / "stage", "Cinder.exe")
    put(tmp_path, "new.dll", "new.ps1")
    before = tree(home)
    with open(home / held / "Cinder.exe"):
        assert "done" in run("App-Leftovers") and tree(home) == before
        said = run(PUT)
        assert "stopped: The Cinder from before is still in" in said and f"a program has {home / held / 'Cinder.exe'} open" in said
        assert {n: t for n, t in tree(home).items() if not n.startswith("app.new/")} == before


def test_an_install_marks_the_new_cinder_and_keeps_the_one_that_worked(run, tmp_path):
    home = tmp_path / "Cinder"
    _, old = unfinished(home)
    put(tmp_path / "stage", "Cinder.exe")
    put(tmp_path, "new.dll", "new.ps1")
    assert "done" in run("function Remove-Whole { }; " + PUT)
    assert tree(home / "app.old") == old and (home / "app" / MARK).exists() and (home / "app" / "Cinder.exe").read_text() == "stage: Cinder.exe"


def test_a_move_that_stopped_halfway_is_put_together(run, tmp_path):
    """The real thing: what Move-Item leaves when it meets an open file."""
    home = tmp_path / "Cinder"
    put(home / "app", *APP)
    before = tree(home)
    with open(home / "app" / "mine.txt"):
        assert "stopped: " in run('Move-Item -LiteralPath "$script:AppDir" "$script:AppDir.old"')
    if (home / "app" / "Cinder.exe").exists():
        pytest.skip("this PowerShell moves nothing then")
    assert tree(home) != before and (home / "app.old" / "Cinder.exe").exists()
    said = run("App-Leftovers")
    assert "a move was cut short" in said and "done" in said
    assert {n: t for n, t in tree(home).items() if t is not None} == before


def test_two_halves_with_folders_in_both(run, tmp_path):
    home = tmp_path / "Cinder"
    put(home / "app.old", "Cinder.exe", "_internal/a.dll", "_internal/x/1", "notes/a.txt")
    put(home / "app", "_internal/b.dll", "_internal/x/2", "mine.txt")
    both = {**tree(home / "app.old"), **tree(home / "app")}
    run("App-Leftovers")
    assert tree(home / "app") == both and [t for t in tree(home / "app.old").values() if t is not None] == []


@pytest.mark.parametrize("what", ["the same file", "Cinder.exe in app", "none in app.old", "a link", "a file and a folder", "an update runs"])
def test_what_is_not_two_halves_stays(run, tmp_path, what):
    import _winapi
    home = tmp_path / "Cinder"
    put(home / "app.old", *([] if what == "none in app.old" else ["Cinder.exe"]), "_internal/a.dll", "z.txt")
    put(home / "app", "_internal/b.dll", *{"the same file": ["z.txt"], "Cinder.exe in app": ["Cinder.exe"], "a file and a folder": ["z.txt/x"]}.get(what, []))
    if what == "a link":
        put(tmp_path / "theirs", "a.txt")
        put(home / "app.old", "linked/x")
        _winapi.CreateJunction(str(tmp_path / "theirs"), str(home / "app" / "linked"))
    before = tree(home)
    lock = "$l = [IO.File]::Open(\"$script:CinderHome\\update.lock\", 'OpenOrCreate', 'ReadWrite', 'ReadWrite, Delete'); $l.Lock(0, 1); " if what == "an update runs" else ""
    assert "done" in run(lock + "App-Leftovers")
    (home / "update.lock").unlink(missing_ok=True)
    assert tree(home) == before
    if what == "a link":
        os.rmdir(home / "app" / "linked")


PHOENIX = r"""
function Expand-Brotli { }; function Remove-OldBuilds { }; function App-Exe { 'Discord.exe' }; function Discord-Runs { $false }
function Get-Place { New-Object IO.MemoryStream }
function Invoke-Decoder { [IO.File]::WriteAllText("$env:T_TOP\work\phoenix-unpacked\Discord.exe", 'new') }
$DryRun = $false; $script:Work = "$env:T_TOP\work"; $script:OwnDir = "$env:T_TOP\Discord"; $script:PickPhx = @{ Version = '2.0.9'; Channel = 'stable' }
. ([scriptblock]::Create($ast.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq 'Install-Phoenix' }, $true).Extent.Text))
function Remove-Whole([string]$Path) { if (Is-There $Path) { [IO.Directory]::Move($Path, "$env:T_TOP\gone") } }
"""


def test_a_first_download_that_was_cut_off_is_no_reason_to_stop(run, tmp_path):
    """Without the marker, what it left counts as somebody's, and every next run stops at it."""
    said = run(PHOENIX + "function Move-Whole { [Environment]::Exit(0) }; Install-Phoenix x")   # (as when the power goes)
    assert "done" not in said and sorted(os.listdir(tmp_path / "Discord")) == [".cinder-phoenix", "phoenix-2.0.9.partial"], said
    said = run(PHOENIX + "Install-Phoenix x")
    assert "done" in said, said
    assert tree(tmp_path / "Discord") == {".cinder-phoenix": "2.0.9\nstable\n", "install-state/phoenix.toml": 'next = "2.0.9"\n', "phoenix-2.0.9/Discord.exe": "new"}


def test_a_package_that_is_unpacked_at_once_is_no_failure(run, tmp_path):
    """Windows PowerShell finds no exit code when tar has ended before it gets hold of it."""
    import tarfile
    put(tmp_path / "files", "Discord.exe")
    (tmp_path / "work").mkdir()
    with tarfile.open(tmp_path / "work" / "phoenix.tar", "w") as t:
        t.add(tmp_path / "files", "files")
    late = r"""
function Tick { }
foreach ($n in 'Invoke-Decoder', 'Wait-Process-Ticking') { . ([scriptblock]::Create($all[$n].Extent.Text)) }
$wait = ${function:Wait-Process-Ticking}
function Wait-Process-Ticking { [Threading.Thread]::Sleep(500); & $wait @args }
"""
    said = run(PHOENIX + late + "Install-Phoenix x")
    assert "done" in said and tree(tmp_path / "Discord")["phoenix-2.0.9/Discord.exe"] == "files: Discord.exe", said


def test_a_folder_with_other_files_gets_no_download(run, tmp_path):
    put(tmp_path / "Discord", "mine.txt")
    assert "contains other files" in run(PHOENIX + "Install-Phoenix x") and tree(tmp_path / "Discord") == {"mine.txt": "Discord: mine.txt"}


@pytest.mark.parametrize("runs", ["on", "on, and the file can't be deleted", "1 s", "on, from the source"])
def test_a_cinder_that_opened_discord_is_one_that_works(tmp_path, monkeypatch, caplog, runs):
    """Its install can have been stopped at the very end. With the file still there, the next install would put an older one back."""
    import logging
    sys.path[:0] = [str(ROOT / "launcher"), str(ROOT / "patcher")]
    import cinder, updater
    put(tmp_path / "app", "Cinder.exe", MARK)
    put(tmp_path / "app.old", "Cinder.exe")

    class Discord:
        def wait(self, timeout):
            if runs == "1 s":
                return 0
            raise subprocess.TimeoutExpired("Discord", timeout)

    def in_use(path):
        raise PermissionError(13, "in use", path)
    monkeypatch.setattr(cinder.buildinfo, "FROZEN", runs != "on, from the source")
    monkeypatch.setattr(sys, "executable", str(tmp_path / "app/Cinder.exe"))
    monkeypatch.setattr(cinder, "update_state", lambda change: None)
    monkeypatch.setattr(cinder, "retry_shortcut", lambda there: None)
    monkeypatch.setattr(updater, "confirmed", lambda paths: False)
    if "deleted" in runs:
        monkeypatch.setattr(cinder.os, "remove", in_use)
    with caplog.at_level(logging.INFO):
        assert cinder.confirm_start((Discord(), "key", "src", "exe"), SimpleNamespace(gate_only=False)) == (0 if runs == "1 s" else None)
    assert (tmp_path / "app" / MARK).exists() == (runs != "on") and (tmp_path / "app.old/Cinder.exe").exists()
    assert ("could not be removed" in caplog.text) == ("deleted" in runs)
