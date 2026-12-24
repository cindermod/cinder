"""The names that an uninstall takes for Cinder's: Is-CinderName of install.ps1 and matches() of installer.cpp, each run
with the same list. Both only look at names: nothing is installed or deleted, so this is fine on any PC."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, re, subprocess, sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "runtime/tools"), str(ROOT / "launcher/tests"), str(ROOT / "installer")]
import test_uninstall_lists as lists  # noqa: E402

HEX = "0123456789abcdef" * 2
OURS = ["settings.json", "SETTINGS.json", "launcher.json", "launcher.json.ab_d3fgh.tmp", "launcher.json.broken-999", ".log-" + HEX, "vpcore.log.1", "cindercore.log.1",
        f"update-request.json.1700000000.{HEX}.taking", "settings.json.damaged-1700000000123-0", "settings.json.damaged-1700000000123-99", "datastore.json.bad-1700000000",
        "cinder-settings-before-import-1700000000.json", "cinder-settings-before-import-1700000000-7.json.tmp", "cinder-settings-before-import-1700000000.json.tmp",
        "watch.lock", "userplugins", "plugin-dev.log", "starts.txt", "starts-canary.txt"]
THEIRS = ["sett\u0130ngs.json", "sett\u0131ngs.json", "\u017fettings.json", "watch.loc\u212a", "launcher.json.bro\u212aen", "launcher.json.ab_d3fg\u212a.tmp",
          "launcher.json.broken-\u0661", "settings.json.damaged-170000000012\u0663-0", "settings.json\u00a0", "\u00fcserplugins",
          "settings.json.bak", "my settings.json", "plugin-dev.log.1", "starts-mine.txt", "launcher.json.AB_D3FGH.tmp", "launcher.json.broken-0", "launcher.json.broken-1000", ".log-notes.txt", "cindercore.log.10", "cindercore.log.user", "vpcore.log.10",
          "settings.json.damaged-1700000000123-07", "settings.json.damaged-1700000000123-100", "datastore.json.bad-17000000001",
          "cinder-settings-before-import-mine.json", "cinder-settings-before-import-mine.json.tmp", "cinder-settings-before-import-1700000000.json.tmp.bak",
          "cinder-settings-before-import-1700000000-07.json.tmp", "cinder-settings-before-import-1700000000-100.json.tmp", "cinder-settings-before-import-1700000000.tmp"]
RUN_PS = r"""
$ErrorActionPreference = 'Stop'; Set-StrictMode -Version 2
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:T_SCRIPT, [ref]$null, [ref]$null)
. (Join-Path (Split-Path $env:T_SCRIPT) 'tests\copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($n in '$CinderFiles', '$CinderData') {
    . ([scriptblock]::Create($ast.Find({ param($x) $x -is [System.Management.Automation.Language.AssignmentStatementAst] -and $x.Left.Extent.Text -eq $n }, $true).Extent.Text))
}
. ([scriptblock]::Create($ast.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq 'Is-CinderName' }, $true).Extent.Text))
$i = 0
foreach ($n in [IO.File]::ReadAllLines($env:T_NAMES)) { if (Is-CinderName $n ($CinderFiles + $CinderData)) { "$i" }; $i++ }
"""
RECORDED = r"""
$ErrorActionPreference = 'Stop'; Set-StrictMode -Version 2
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:T_SCRIPT, [ref]$null, [ref]$null)
. (Join-Path (Split-Path $env:T_SCRIPT) 'tests\copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))
foreach ($n in 'Is-Recorded', 'Folder-Times', 'Raw-Path', 'Real-Path', 'Load-Remover') {
    . ([scriptblock]::Create($ast.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq $n }, $true).Extent.Text))
}
${function:Real-Path2} = ${function:Real-Path}; ${function:Folder-Times2} = ${function:Folder-Times}
# What there is an answer for: P the record's path, F the folder's (asked with \\?\ in front), p and f their times. X: it breaks.
# N: the record's path without a drive letter
function Real-Path([string]$Path) {
    if ($script:Known -clike '*X*') { throw 'made up' }
    if ($Path.StartsWith('\\?\')) { if ($script:Known -clike '*F*') { return (Real-Path2 $Path) }; return '' }
    if ($script:Known -clike '*N*') { return '\\?\GLOBALROOT\Device\HarddiskVolume3' + (Real-Path2 $Path).Substring(6) }
    if ($script:Known -clike '*P*') { return (Real-Path2 $Path) }; return ''
}
function Folder-Times([string]$Path) { if ($script:Known -clike $(if ($Path.StartsWith('\\?\')) { '*f*' } else { '*p*' })) { return (Folder-Times2 $Path) }; return '' }
$t = $env:T_TOP; $same = [DateTime]::UtcNow
foreach ($d in 'rec', 'twin', 'other') { [void][IO.Directory]::CreateDirectory("$t\$d") }
foreach ($d in 'rec', 'twin') { [IO.Directory]::SetCreationTimeUtc("$t\$d", $same); [IO.Directory]::SetLastWriteTimeUtc("$t\$d", $same) }
[IO.Directory]::SetCreationTimeUtc("$t\other", $same.AddDays(-1))
New-Item -ItemType Junction -Path "$t\link" -Value "$t\rec" | Out-Null
$script:PhxOwned = $script:Phx = $null
foreach ($rec in 'rec', 'link', 'gone') { foreach ($script:Known in 'PFpf', 'Fpf', 'Ppf', 'pf', 'NFpf', 'Pf', 'Fp', 'p', 'f', '', 'X') {
    $script:Record = @{ phoenix_owned = "$t\$rec" }
    "$rec '$script:Known' " + (@('rec', 'twin', 'other' | Where-Object { Is-Recorded "$t\$_" }) -join ' ')
} }
"none: '$(Folder-Times2 "$t\gone")' '$(Folder-Times2 "$t\link")'"
[IO.Directory]::Delete("$t\link")   # (the link only)
"""
RUN_CPP = r"""
int wmain(int argc, wchar_t** argv) {
    std::ifstream in(argv[1], std::ios::binary);
    std::string line;
    for (int i = 0; std::getline(in, line); i++) {
        wchar_t name[300] = L"";
        MultiByteToWideChar(CP_UTF8, 0, line.c_str(), -1, name, 300);
        bool ours = false;
        for (const wchar_t* p : kOurFiles) ours = ours || matches(p, name);
        for (const wchar_t* p : kOurData) ours = ours || matches(p, name);
        if (ours) printf("%d\n", i);
    }
}
"""


@pytest.fixture
def names(tmp_path):
    f = tmp_path / "names.txt"
    f.write_text("\n".join(OURS + THEIRS) + "\n", encoding="utf-8", newline="\n")
    return f


def taken(out):
    return [(OURS + THEIRS)[int(x)] for x in out.split()]


@pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
def test_the_script_takes_only_cinders_names(names, tmp_path):
    (tmp_path / "run.ps1").write_text(RUN_PS, encoding="ascii")
    r = subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(tmp_path / "run.ps1")], capture_output=True, text=True,
                       env={**os.environ, "T_SCRIPT": str(ROOT / "install/install.ps1"), "T_NAMES": str(names)})
    assert r.returncode == 0 and taken(r.stdout) == OURS, r.stdout + r.stderr


@pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
def test_in_doubt_a_folder_is_the_recorded_one(tmp_path):
    """The Discord that the record names. Both paths known: only those count. Else the times do, and without them every folder is kept."""
    (tmp_path / "run.ps1").write_text(RECORDED, encoding="ascii")
    r = subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(tmp_path / "run.ps1")], capture_output=True, text=True,
                       env={**os.environ, "T_SCRIPT": str(ROOT / "install/install.ps1"), "T_TOP": str(tmp_path)})
    every, times = "rec twin other", "rec twin"
    known = ("PFpf", "Fpf", "Ppf", "pf", "NFpf", "Pf", "Fp", "p", "f", "", "X")
    want = [f"rec '{k}' {'rec' if k == 'PFpf' else times if k in known[1:5] else every}" for k in known]
    want += [f"link '{k}' {'rec' if k == 'PFpf' else every}" for k in known]   # (a link's own times say nothing about where it leads)
    want += [f"gone '{k}' " for k in known] + ["none: '' ''"]
    assert r.returncode == 0 and r.stdout.splitlines() == want, r.stdout + r.stderr


@pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
def test_the_exe_takes_only_cinders_names(names, tmp_path):
    import build
    if not os.path.isfile(build.VCVARS):
        pytest.skip("no C++ compiler")
    parts = [re.search(rf"constexpr const wchar_t\* {n}\[\] = \{{.*?\}};", lists.CPP, re.S)[0] for n in ("kOurFiles", "kOurData")]
    parts.append(lists.body(lists.CPP, "bool matches(const wchar_t* pattern") + "\n}\n")
    (tmp_path / "names.cpp").write_text("#include <windows.h>\n#include <cwctype>\n#include <cstdio>\n#include <fstream>\n#include <string>\n" + "\n".join(parts) + RUN_CPP, encoding="utf-8")
    (tmp_path / "names.cmd").write_text(f'@echo off\ncall "{build.VCVARS}" >nul || exit /b 1\ncd /d "%~dp0"\ncl /nologo /MT /EHsc /std:c++20 /utf-8 names.cpp /Fe:names.exe\n')
    r = subprocess.run(["cmd", "/c", str(tmp_path / "names.cmd")], capture_output=True, text=True, errors="replace")
    assert r.returncode == 0, r.stdout[-3000:]
    r = subprocess.run([str(tmp_path / "names.exe"), str(names)], capture_output=True, text=True)
    assert r.returncode == 0 and taken(r.stdout) == OURS, r.stdout + r.stderr
