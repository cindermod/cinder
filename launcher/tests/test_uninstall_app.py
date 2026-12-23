"""What an uninstall removes from Cinder's app folder on Windows: only the files Cinder put there. Runs the real
Remove-App of install.ps1, and remove_app of installer.cpp where the C++ compiler is, on folders made here. It really
deletes, so it runs only where only_vm.py allows it.
"""
import os, shutil, subprocess, sys, tempfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "install"), str(ROOT / "installer"), str(ROOT / "launcher" / "tests")]
import build  # noqa: E402
import only_vm  # noqa: E402
import make_manifest  # noqa: E402

pytestmark = only_vm.mark
OURS = ["Cinder.exe", "cindercore.dll", "vpcore.dll", "version.txt", "CinderInstaller.exe", "_internal/base_library.zip", "_internal/a/b/c.pyd", "_internal/a/d.dll"]
PS = """
Set-StrictMode -Version 2; $ErrorActionPreference = 'Stop'
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:T_PS1, [ref]$null, [ref]$null)
. (Join-Path (Split-Path $env:T_PS1) 'tests\\copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($n in 'Is-Link', 'App-Names', 'Files-In', 'Remove-App', 'Remove-Ours', 'Load-Remover', 'Raw-Path', 'Is-There', 'Copies-In', 'Is-Phoenix', 'Is-Marked', 'Is-Recorded', 'Folder-Times', 'Real-Path') {
    . ([scriptblock]::Create($ast.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq $n }, $true).Extent.Text)) }
$a = $ast.Find({ param($x) $x -is [System.Management.Automation.Language.AssignmentStatementAst] -and $x.Left.Extent.Text -eq '$CinderAppFiles' }, $true)
. ([scriptblock]::Create($a.Extent.Text))
$script:StayedInApp = ''; $script:KeptPhoenix = @(); $script:CinderHome = Split-Path $env:T_APP; $script:Record = @{}; $script:PhxOwned = $script:Phx = $null
try { Remove-App $env:T_APP } catch { "STUCK $_"; exit }
"LEFT $($script:StayedInApp)$($script:KeptPhoenix | ForEach-Object { " DISCORD $_" })"
"""
CPP = """
#define wWinMain unused_main
#include "installer.cpp"
int wmain(int, wchar_t** argv) {
    std::wstring app = argv[1], stayed, discords;
    OpenFolder home(app.substr(0, app.find_last_of(L'\\\\')));
    std::wstring stuck = !home.open() ? L"not open" : remove_app(home, path_leaf(app), argv[2], &stayed, &discords);
    wprintf(L"%ls %ls\\n", stuck.empty() ? L"LEFT" : L"STUCK", stuck.empty() ? stayed.c_str() : stuck.c_str());
    for (size_t at = 0; (at = discords.find(L'\\n')) != std::wstring::npos;) discords.replace(at, 1, L" DISCORD ");
    wprintf(L"%ls\\n", discords.c_str());
}
"""


@pytest.fixture(scope="module")
def top():
    d = tempfile.mkdtemp(prefix="cinder-app-test-")
    yield d
    shutil.rmtree(d)


@pytest.fixture(scope="module", params=["install.ps1", "installer.cpp"])
def remove(request, top):
    env = {k: v for k, v in os.environ.items() if k != "PSModulePath"}
    if request.param == "install.ps1":
        script = os.path.join(top, "remove.ps1")
        Path(script).write_text(PS, encoding="ascii")
        cmd = lambda app, running: ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script]  # noqa: E731
    else:
        if not os.path.isfile(build.VCVARS):
            pytest.skip("no C++ compiler")
        Path(top, "remove.cpp").write_text(CPP, encoding="ascii")
        Path(top, "remove.cmd").write_text(f'@echo off\ncall "{build.VCVARS}" >nul || exit /b 1\ncd /d "%~dp0"\n'
            f'cl /nologo /MT /EHsc /std:c++20 /DUNICODE /D_UNICODE /I"{ROOT / "installer"}" remove.cpp /Fe:remove.exe /link /SUBSYSTEM:CONSOLE\n')
        r = subprocess.run(["cmd", "/c", os.path.join(top, "remove.cmd")], capture_output=True, text=True, errors="replace")
        assert r.returncode == 0, r.stdout[-3000:]
        cmd = lambda app, running: [os.path.join(top, "remove.exe"), app, running]  # noqa: E731

    def run(app, running=""):
        assert os.path.normcase(app).startswith(os.path.normcase(top) + os.sep)
        r = subprocess.run(cmd(app, running), env=dict(env, T_APP=app, T_PS1=str(ROOT / "install/install.ps1")), capture_output=True,
                           text=True, errors="replace", timeout=60)
        assert r.returncode == 0 and r.stdout.strip(), r.stdout + r.stderr
        said = r.stdout.strip().replace(app, "APP")
        if said.startswith("LEFT APP: ") and " more" not in said:   # (Windows' own order of names isn't Python's)
            said = "LEFT APP: " + ", ".join(sorted(said[len("LEFT APP: "):].split(", ")))
        return said
    run.exe = request.param == "installer.cpp"
    return run


def home(top, extra=(), names=OURS):
    d = tempfile.mkdtemp(dir=top)
    app = os.path.join(d, "app")
    for n in [*OURS, *extra]:
        put(app, n)
    if names is not None:
        put(app, make_manifest.APP_LIST, make_manifest.app_list(names))
    return app


def put(folder, name, text="mine"):
    p = Path(folder, name)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text)


def left(app):
    return sorted(p.relative_to(app).as_posix() for p in Path(app).rglob("*") if p.is_file())


def test_foreign_files_a_junction_and_read_only_files(top, remove):
    """The first one to run: everything at once, and the folder outside is the same afterwards."""
    app = home(top, ["notes.txt", "my/x.txt", "_internal/mine.dll", "my/locked.txt"])
    outside = tempfile.mkdtemp(dir=top)
    for n in ("Cinder.exe", "cindercore.dll", "_internal/base_library.zip", "photos/a.jpg", "locked.txt"):
        put(outside, n, "outside " + n)
    locked = [os.path.join(outside, "locked.txt"), os.path.join(app, "my", "locked.txt")]
    for p in [*locked, os.path.join(app, "cindercore.dll")]:
        os.chmod(p, 0o444)

    def state():
        return {p.relative_to(outside).as_posix(): (p.is_dir() or p.read_bytes(), p.stat().st_mode, p.stat().st_mtime_ns)
                for p in [Path(outside), *Path(outside).rglob("*")]}
    before = state()
    link = os.path.join(app, "link")
    subprocess.run(["cmd", "/c", "mklink", "/J", link, outside], check=True, stdout=subprocess.DEVNULL)
    try:
        for _ in 1, 2:   # an uninstall, and a second one
            assert remove(app) == "LEFT APP: " + ", ".join(sorted(["_internal\\mine.dll", "link", "my\\locked.txt", "my\\x.txt", "notes.txt"]))
            assert state() == before and os.path.isdir(link)
    finally:
        os.rmdir(link)   # the link only
        for p in locked:
            if os.path.exists(p):
                os.chmod(p, 0o666)
    assert left(app) == ["_internal/mine.dll", "my/locked.txt", "my/x.txt", "notes.txt"] and len(before) == 8


def test_nothing_else_in_it(top, remove):
    app = home(top)
    os.chmod(os.path.join(app, "cindercore.dll"), 0o444)
    assert remove(app) == "LEFT" and not os.path.exists(app)


def test_files_of_the_user_stay_and_are_named(top, remove):
    app = home(top, ["notes.txt", "_internal/a/mine.txt", "my/x.txt"])
    said = remove(app)
    assert left(app) == ["_internal/a/mine.txt", "my/x.txt", "notes.txt"]
    assert said == "LEFT APP: _internal\\a\\mine.txt, my\\x.txt, notes.txt"
    assert remove(app) == said and len(left(app)) == 3
    for i in range(12):
        put(app, f"n{i:02}.txt")
    assert remove(app).endswith(" and 5 more")


def test_without_a_list_only_the_known_names_go(top, remove):
    app = home(top, ["notes.txt"], names=None)
    assert "notes.txt" in remove(app)
    assert left(app) == sorted(n for n in [*OURS, "notes.txt"] if n.startswith("_internal") or n == "notes.txt")


def test_the_list_only_reaches_files_in_app(top, remove):
    app = home(top)
    outside = os.path.join(os.path.dirname(app), "beside.txt")
    put(os.path.dirname(app), "beside.txt")
    put(app, "sub/mine.txt")
    put(app, make_manifest.APP_LIST, "\n".join(["../beside.txt", "_internal/../../beside.txt", outside, outside.replace("\\", "/"), "*", "sub/*",
                                                "sub", "sub/", "/beside.txt", ".. /beside.txt", ".", "", *OURS]))
    remove(app)
    assert os.path.isfile(outside) and left(app) == ["sub/mine.txt"]


def test_never_through_a_link(top, remove):
    app = home(top)
    other = tempfile.mkdtemp(dir=top)
    put(other, "c.pyd")
    b = os.path.join(app, "_internal", "a", "b")
    os.remove(os.path.join(b, "c.pyd"))
    os.rmdir(b)
    subprocess.run(["cmd", "/c", "mklink", "/J", b, other], check=True, stdout=subprocess.DEVNULL)
    try:
        assert remove(app) == "LEFT APP: _internal\\a\\b"
        assert left(other) == ["c.pyd"]
    finally:
        os.rmdir(b)


def test_a_file_in_use_keeps_the_list_for_the_second_try(top, remove):
    app = home(top, ["notes.txt"])
    with open(os.path.join(app, "_internal", "a", "d.dll")):
        assert remove(app).startswith("STUCK")
        assert make_manifest.APP_LIST in left(app)
    assert remove(app) == "LEFT APP: notes.txt" and left(app) == ["notes.txt"]


def test_the_running_installer_stays_until_it_ends(top, remove):
    if not remove.exe:
        pytest.skip("only the exe runs from there")
    app = home(top)
    assert remove(app, os.path.join(app, "CinderInstaller.exe")) == "LEFT" and left(app) == ["CinderInstaller.exe"]


@pytest.mark.parametrize("name", ["app.prev", "app.old", "app.failed", "app.new-2"])
def test_only_the_folder_it_runs_from_waits_for_the_installer(top, remove, name):
    app = home(top)
    old = os.path.join(os.path.dirname(app), name)
    shutil.copytree(app, old)
    assert remove(old, os.path.join(app, "CinderInstaller.exe")) == "LEFT" and not os.path.exists(old)
    assert left(app) == sorted([*OURS, make_manifest.APP_LIST])
