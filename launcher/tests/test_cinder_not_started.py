"""What CinderInstaller.exe and the updater say when Windows doesn't start Cinder.exe, or when it is gone right after. The end of
install_app is taken out of installer.cpp and run on a folder of the test's own; Cinder.exe there is a text file, missing, or a
small program made here. Nothing is installed or deleted: what is to be gone gets another name. So this is fine on any PC."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, re, shutil, subprocess, sys
from pathlib import Path
from unittest import mock

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "launcher/tests"), str(ROOT / "installer"), str(ROOT / "launcher"), str(ROOT / "patcher")]
import buildinfo  # noqa: E402
import test_uninstall_lists as lists  # noqa: E402
import updater  # noqa: E402

windows = pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
BEFORE = r"""
#define NOMINMAX
#include <windows.h>
#include <cstdio>
#include <string>
#include <vector>
#include "wait.h"
#include "../runtime/core/log_file.h"
std::wstring var(const wchar_t* name) { wchar_t v[1024]; DWORD n = GetEnvironmentVariableW(name, v, 1024); return n < 1024 ? std::wstring(v, n) : std::wstring(); }
const std::wstring top = var(L"T_TOP");
void say(const std::wstring& what) { printf("%ls\n", what.c_str()); fflush(stdout); }
struct { int channel = 0; bool access = true; } S;
struct Previous { bool there = true, watched = true; } previous;
struct Choice { bool script = false; } wants;
struct Setup { int id = 0; HANDLE process = nullptr; DWORD code = 1; int channel = 0; std::wstring exe, app, kept; bool awake = true, asks = true; Previous before; Choice wants; } still_runs;
void install_done(const Previous&) { say(L"done"); }
std::wstring way_back(const Previous&, const std::wstring& why) { say(L"way back"); return why; }
bool exists(const std::wstring& p) { return GetFileAttributesW(p.c_str()) != INVALID_FILE_ATTRIBUTES; }
std::wstring cinder_home() { return top; }
std::wstring app_dir() { return top + L"\\app"; }
std::wstring lnk_name() { return L"Cinder"; }
std::wstring still_paused() { return L"!paused"; }
int set_icons(const Choice&, bool) { say(L"icons"); return 0; }
std::wstring setup_said(DWORD code, bool, bool, bool, int = 0) { return code ? L"!failed" : L"+ready"; }
std::string setup_news() { return ""; }
std::string file_text(const std::wstring&) { return ""; }
bool read_progress(int&, std::wstring&) { return false; }
void post_percent(int) {}
void post_status(const std::wstring&) {}
void add_entries(const std::wstring& exe, const std::wstring&, bool, const std::wstring& version) { say(L"entries: " + version + (exists(exe) ? L"" : L", but no Cinder")); }
"""
RUN = r"""
std::wstring finish() {
    const std::wstring app = app_dir(), exe = app + L"\\Cinder.exe", version = L"2.0.0";
    const bool desktop = false;
    bool awake = var(L"T_ASLEEP").empty(), asks = true;
    END
}
int wmain() {
    SetErrorMode(SEM_FAILCRITICALERRORS);
    say(finish());
}
"""
CINDER = r"""
#include <windows.h>
#include <string>
int wmain(int argc, wchar_t** argv) {
    wchar_t self[1024], to[1024], what[16];
    GetModuleFileNameW(nullptr, self, 1024);
    if (argc < 2 || !GetEnvironmentVariableW(L"T_DO", what, 16)) return 0;
    if (what[0] == L'g' && std::wstring(argv[1]) == L"--build-only" && (!GetEnvironmentVariableW(L"T_ASIDE", to, 1024) || !MoveFileExW(self, to, 0))) return 9;
    return what[1] - L'0';
}
"""


@pytest.fixture(scope="module")
def programs(tmp_path_factory):
    import build
    if not os.path.isfile(build.VCVARS):
        pytest.skip("no C++ compiler")
    cpp, at = lists.CPP, tmp_path_factory.mktemp("start")
    does = lists.body(cpp, "std::wstring install_app(bool desktop) {")
    end = does[does.index("    STARTUPINFOW si{sizeof si};"):]
    assert end.count("CreateProcessW(") == 1 and not re.findall(r"\b(?:Delete|Remove|Move|Copy|Terminate)\w*\(", end)
    parts = [lists.body(cpp, f) + "\n}\n" for f in ("bool lock_held(const wchar_t* name) {", "bool start_watcher(", "std::wstring not_started(")]
    parts.append(re.findall(r"(?m)^bool is_ready\(.*\n", cpp)[0])
    (at / "end.cpp").write_text(BEFORE + "".join(parts) + RUN.replace("END", end), encoding="utf-8")
    (at / "cinder.cpp").write_text(CINDER, encoding="utf-8")
    (at / "end.cmd").write_text(f'@echo off\ncall "{build.VCVARS}" >nul || exit /b 1\ncd /d "%~dp0"\n'
                                f'cl /nologo /W3 /MT /EHsc /std:c++20 /utf-8 /DUNICODE /D_UNICODE /D_CRT_SECURE_NO_WARNINGS /I"{ROOT / "installer"}" end.cpp /Fe:end.exe || exit /b 1\n'
                                'cl /nologo /MT /EHsc /DUNICODE /D_UNICODE cinder.cpp /Fe:cinder.exe\n')
    r = subprocess.run(["cmd", "/c", str(at / "end.cmd")], capture_output=True, text=True, errors="replace", timeout=300)
    assert r.returncode == 0, r.stdout[-3000:]
    return at


@pytest.fixture
def pc(programs, tmp_path):
    class PC:
        exe, log = tmp_path / "app" / "Cinder.exe", tmp_path / "launcher.log"

        def finish(self, **env):
            r = subprocess.run([str(programs / "end.exe")], capture_output=True, text=True, timeout=60,
                               env={**os.environ, "T_TOP": str(tmp_path), "T_ASIDE": str(tmp_path / "taken.exe"), **env})
            assert r.returncode == 0, r.stdout + r.stderr
            *before, said = r.stdout.splitlines()
            assert before in (["way back"], ["done", "entries: 2.0.0", "icons"])   # (the Cinder from before is kept until there are entries for this one)
            return before[0] == "done", said
    PC.exe.parent.mkdir()
    PC.real = lambda self: shutil.copy(programs / "cinder.exe", self.exe)
    return PC()


@windows
@pytest.mark.parametrize("env", [{}, {"T_ASLEEP": "1"}])
def test_not_a_program(pc, env):
    pc.exe.write_text("not a program")
    entries, said = pc.finish(**env)
    number = re.search(r"\(Windows error (\d+)\)", said)[1]
    assert said.startswith("!Cinder's files are installed, but Windows doesn't start Cinder.exe") and "discord.gg/" in said
    assert not entries
    first, line = pc.log.read_text(encoding="utf-8").splitlines()
    assert first == buildinfo.LOG_FIRST.strip() and buildinfo._LAUNCHER.match(line) and line.endswith(f"can't be started, Windows error {number}")


@windows
def test_missing(pc):
    entries, said = pc.finish()
    assert said.startswith("!Cinder isn't installed completely: Cinder.exe is gone from") and "(Windows error 2)" in said and not entries
    assert pc.log.read_text(encoding="utf-8").splitlines()[1].endswith("Cinder.exe is not in app any more, Windows error 2")


@windows
@pytest.mark.parametrize("code", [0, 1])
def test_gone_while_it_ran(pc, code):
    """Whatever its first run ended with: nothing says that Cinder is ready."""
    pc.real()
    entries, said = pc.finish(T_DO=f"g{code}")
    assert said.startswith("!Cinder isn't installed completely") and not entries and not pc.exe.exists()


@windows
@pytest.mark.parametrize("code, says", [(0, "+ready"), (3, "!failed"), (8, "!failed"), (1, "!failed"), (2, "!failed")])
def test_only_one_that_is_ready_gets_shortcuts_and_entries(pc, code, says):
    """Paused (3) and an open Discord (8) are no failure. (setup_said is made up here: it only knows 0.)"""
    pc.real()
    assert pc.finish(T_DO=f"s{code}") == (code in (0, 3, 8), says) and not pc.log.exists()


def test_nothing_opens_cinder_before_its_first_run():
    does = lists.body(lists.CPP, "std::wstring install_app(bool desktop) {")
    first = does.index("--build-only --allow-build")
    assert does.count("add_entries(") == 2 and does.index("add_entries(") > first
    assert not re.search(r"make_shortcut\(|register_uninstall\(|set_watcher_autostart\(|_lnk\(\)|RegSet", does)
    # the one for a setup that goes on by itself, and the one after it has ended
    assert does.index("Now::kBackground) {") < does.index("add_entries(") < does.index("CloseHandle(pi.hProcess);") < does.rindex("add_entries(")


def test_the_words_ask_nobody_to_turn_protection_off():
    text = lists.body(lists.CPP, "std::wstring not_started(").lower()
    assert "may" in text and not re.search(r"turn off|switch off|disable|exclu|exception|allow", text)


@pytest.mark.parametrize("there", [True, False])
def test_an_update_whose_cinder_is_gone_goes_back(tmp_path, there):
    """--build-only ended well, and then Cinder.exe isn't there: the release before comes back, and nothing says "installed"."""
    home = tmp_path / "Cinder"
    (home / "app").mkdir(parents=True)
    paths, st, back, says = updater.Paths(str(home)), {"state": "staged"}, [], []

    def run(cmd):
        if there:
            Path(cmd[0]).write_text("x")
        return 0
    stay = {n: mock.DEFAULT for n in ("recover", "swap_in", "_drop", "_save_installer", "save_state", "_warn", "_log", "repause", "unpause")}
    with mock.patch.multiple(updater, load_state=lambda p: st, installed_build=lambda p: "0.15.0", _ready_to_install=lambda *a: {"payload": {"install.ps1": ""}},
                             busy=lambda *a: False, record_saved=lambda *a: True, _replaced_during_rollback=lambda *a: False, _remember=lambda s: False,
                             roll_back=lambda p, clicks: back.append(p) or True, set_installed=lambda p, v: says.append(v), **stay):
        rc, _ = updater._apply(paths, "0.16.0", run, {}, "2.0.7")
    assert (rc, len(back), says) == ((0, 0, ["0.16.0"]) if there else (1, 1, []))
    assert st["last"]["result"] == ("ok" if there else "retry") and st["state"] == ("idle" if there else "staged")
