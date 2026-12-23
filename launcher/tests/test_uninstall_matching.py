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
OURS = ["settings.json", "SETTINGS.json", "launcher.json", "launcher.json.ab_d3fgh.tmp", "launcher.json.broken-999", ".log-" + HEX, "vpcore.log.1",
        f"update-request.json.1700000000.{HEX}.taking", "settings.json.damaged-1700000000123-0", "settings.json.damaged-1700000000123-99", "datastore.json.bad-1700000000",
        "watch.lock", "userplugins"]
THEIRS = ["sett\u0130ngs.json", "sett\u0131ngs.json", "\u017fettings.json", "watch.loc\u212a", "launcher.json.bro\u212aen", "launcher.json.ab_d3fg\u212a.tmp",
          "launcher.json.broken-\u0661", "settings.json.damaged-170000000012\u0663-0", "settings.json\u00a0", "\u00fcserplugins",
          "settings.json.bak", "my settings.json", "launcher.json.AB_D3FGH.tmp", "launcher.json.broken-0", "launcher.json.broken-1000", ".log-notes.txt", "vpcore.log.10",
          "settings.json.damaged-1700000000123-07", "settings.json.damaged-1700000000123-100", "datastore.json.bad-17000000001"]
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
