"""CinderInstaller.exe swaps Cinder's app folder by giving folders other names. The part of install_app that does it, taken out of
installer.cpp and run with real renames in the test's own folder. What deletes, starts or stops something is replaced: what
would be deleted gets the name gone-<n> instead. So this is fine on any PC."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import json, os, subprocess, sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "launcher/tests"), str(ROOT / "installer")]
import test_uninstall_lists as lists  # noqa: E402

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
BEFORE = r"""
#include <windows.h>
#include <cstdio>
#include <string>
std::wstring var(const wchar_t* name) { wchar_t v[1024]; DWORD n = GetEnvironmentVariableW(name, v, 1024); return n < 1024 ? std::wstring(v, n) : std::wstring(); }
const std::wstring top = var(L"T_TOP");
void say(const std::wstring& what) { printf("%ls\n", what.c_str()); fflush(stdout); }
// T_DIE=<n>: the power goes right before the n-th rename (or what stands for a deleted folder)
BOOL renamed(LPCWSTR from, LPCWSTR to, DWORD flags) {
    static int left = _wtoi(var(L"T_DIE").c_str());
    if (left > 0 && --left == 0) TerminateProcess(GetCurrentProcess(), 77);
    return ::MoveFileExW(from, to, flags);
}
// Windows' own scanner can hold a folder for a moment: what stands for deleting waits for it, like the real one
BOOL again(const std::wstring& from, const std::wstring& to) {
    for (int i = 0; i < 20; i++, ::Sleep(50))
        if (::MoveFileExW(from.c_str(), to.c_str(), 0)) return TRUE;
    return FALSE;
}
// T_HOLD=<file>: a program has it open from the start, and T_FREE=<n>: until the n-th time that setup waits.
// T_LATER=<file>: a program opens it when setup waits for the third time.
HANDLE held = INVALID_HANDLE_VALUE, later = INVALID_HANDLE_VALUE;
HANDLE hold(const std::wstring& name) { return CreateFileW((top + L"\\" + name).c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr); }
void slept(DWORD ms) {
    static int n = 0;
    if (++n > 100 || ms != 250) ExitProcess(9);
    if (n == 3 && !var(L"T_LATER").empty()) later = hold(var(L"T_LATER"));
    if (n == _wtoi(var(L"T_FREE").c_str())) CloseHandle(held);
}
#define MoveFileExW renamed   // (from here on)
#define Sleep slept
struct Entry { std::wstring name; bool folder() const { return true; } DWORD attributes = 0; bool link() const { return (attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0; } };
struct OpenFolder {
    std::wstring path, real;
    OpenFolder(const std::wstring& p) : path(p), real(p) {}
    OpenFolder(const OpenFolder& in, const Entry& e, bool) : OpenFolder(in.path + L"\\" + e.name) {}
    bool open() const { return true; }
    Entry find(const std::wstring& name) const { DWORD a = GetFileAttributesW((path + L"\\" + name).c_str()); return a == INVALID_FILE_ATTRIBUTES ? Entry{} : Entry{name, a}; }
};
struct { int channel = 0; } S;
std::wstring running = var(L"T_RUNNING"), kept_why;
bool uninstalled = true;
std::wstring cinder_home() { return top; }
std::wstring launcher_json(int) { return L"launcher.json"; }
bool remember_phoenix(bool* big) { *big = false; return var(L"T_FAIL") != L"settings"; }
bool gone(const std::wstring& name) {
    say(L"goes: " + name);
    if (var(L"T_FAIL") == name) return false;
    auto there = [](const std::wstring& at) { return GetFileAttributesW((top + L"\\" + at).c_str()) != INVALID_FILE_ATTRIBUTES; };
    int n = 1;
    while (n < 100 && there(L"gone-" + std::to_wstring(n))) n++;
    const std::wstring from = top + L"\\" + name, to = top + L"\\gone-" + std::to_wstring(n);
    return !there(name) || MoveFileExW(from.c_str(), to.c_str(), 0) || again(from, to);
}
bool set_aside(const OpenFolder&, const std::wstring& name) { return gone(name); }
void old_copy_goes(const OpenFolder&, const std::wstring& name) { gone(name); }
bool erase(const OpenFolder& in, const Entry& e) { return e.name.empty() || gone(in.path.substr(top.size() + 1) + L"\\" + e.name); }
void remove_ours(const OpenFolder&, const Entry& e, std::wstring*) { gone(e.name); }
bool start_watcher(const std::wstring& exe, const std::wstring&) { say(L"starts: " + exe.substr(top.size() + 1)); return true; }
std::wstring app_version(const std::wstring& app) {
    FILE* f = _wfopen((app + L"\\version.txt").c_str(), L"rb");
    char b[64] = "";
    if (f) { fread(b, 1, 63, f); fclose(f); }
    return std::wstring(b, b + strlen(b));
}
std::wstring installed_version(int) { return app_version(top + L"\\app"); }
std::wstring app_dir() { return top + L"\\app"; }
bool stop_cinder_watcher() { say(L"stops"); return true; }
std::wstring uninstall_key() { return L""; }
#define RegGetValueW(...) 1L   // (no line in Windows' list of apps: nothing here looks at the registry)
#define RegSetKeyValueW(...) ExitProcess(9)
std::wstring widen(const std::string& s) { return std::wstring(s.begin(), s.end()); }
std::string file(const std::wstring& path) {
    std::string s;
    if (FILE* f = _wfopen(path.c_str(), L"rb")) { for (int c; (c = fgetc(f)) != EOF;) s += (char)c; fclose(f); }
    return s;
}
// T_FAIL=read or record: launcher.json or install.json can't be read right after the swap
struct Launcher { bool known, big; std::string text; };
Launcher read_launcher(int) { const bool ok = var(L"T_FAIL") != L"read"; return {ok, false, ok ? file(top + L"\\launcher.json") : "{}"}; }
std::string settings_of(int, const Launcher& now, bool* known) { *known = true; return now.text; }
std::string read_text(const std::wstring& path, bool* ok, bool* all = nullptr) {
    static int n = 0;
    const bool read = GetFileAttributesW(path.c_str()) != INVALID_FILE_ATTRIBUTES && (n++ || var(L"T_FAIL") != L"record");
    if (ok) *ok = read;
    if (all) *all = read;
    return read ? file(path) : "";
}
bool write_file(const std::wstring& path, const uint8_t* data, size_t size, bool) {
    FILE* f = _wfopen(path.c_str(), L"wb");
    return f && fwrite(data, 1, size, f) == size && fclose(f) == 0;
}
template <class Change> bool change_settings(int, Change change) {
    const std::string s = change(file(top + L"\\launcher.json"));
    FILE* f = _wfopen((top + L"\\launcher.json").c_str(), L"wb");
    return f && fwrite(s.data(), 1, s.size(), f) == s.size() && fclose(f) == 0;
}
namespace newest { std::wstring too_old(const std::wstring& own, const std::wstring& there) { return there > own ? L"newer: " + there : L""; } }
"""
RUN = r"""
std::wstring swap_app() {
    const OpenFolder home{top};
    const bool watched = true;
    std::wstring app = top + L"\\app", fresh = app + L".setup", old = app + L".old", prev = app + L".prev", version = L"2.0", wrong;
    auto clear = [&](const wchar_t* name) { return gone(name); };
    auto watch_again = [&] { if (exists(app + L"\\Cinder.exe")) start_watcher(app + L"\\Cinder.exe", app); };
    SETTINGS
    auto discord_in_app = [&]() -> std::wstring { return var(L"T_FAIL") == L"discord" ? untouched() + L": Discord" : L""; };
    SWAP
    // what the new Cinder's first run changes, and then how it ended (T_END)
    if (exists(top + L"\\launcher.json")) change_settings(0, [](const std::string&) { return std::string("{\"mine\": 2, \"app_access\": false, \"allowed\": {\"2.0.9\": \"install\"}, \"check_update\": \"new\"}"); });
    if (exists(top + L"\\install.json")) { const std::string s = "{\"mode\": \"Replace\", \"gate\": \"Open\", \"mine\": 2}"; write_file(top + L"\\install.json", (const uint8_t*)s.data(), s.size(), false); }
    if (var(L"T_LATE") == L"held") later = hold(L"app.old\\Cinder.exe");
    if (var(L"T_LATE") == L"finished") { gone(L"app\\install-unfinished"); gone(L"app.old"); }   // (another installer)
    if (var(L"T_LATE") == L"no Cinder") gone(L"app.old\\Cinder.exe");
    if (var(L"T_END") == L"failed") return way_back(previous, L"!the reason");
    if (var(L"T_END") == L"stopped") return L"stopped";
    install_done(previous);
    return L"done";
}
int wmain() {
    if (!var(L"T_HOLD").empty()) held = hold(var(L"T_HOLD"));
    say(swap_app());
    say(L"runs: " + running);
}
"""


@pytest.fixture(scope="module")
def program(tmp_path_factory):
    import build
    if not os.path.isfile(build.VCVARS):
        pytest.skip("no C++ compiler")
    cpp, at = lists.CPP, tmp_path_factory.mktemp("swap")
    does = lists.body(cpp, "std::wstring install_app(bool desktop) {")
    settings = does[does.index("    bool big, healed = false;"):does.index("    if (!remember_phoenix(&big, true))")]
    swap = does[does.index("    // An app that was put in place, but not finished"):does.index("    Entry update = home.find(")]
    assert "previous.there" in swap and "::" not in swap.replace("std::", "").replace("newest::", "")   # (nothing in there goes past what is replaced)
    assert not lists.re.findall(r"\b(?:Delete|Remove|Create|Replace|Copy|SetFile)\w*\(", swap)
    absolute, same_name, exists = (lists.re.search(rf"(?m)^bool {f}\(.*\}}.*$", cpp)[0] + "\n" for f in ("absolute", "same_name", "exists"))
    narrow, raw, rename_in = (lists.body(cpp, f) + "\n}\n" for f in ("std::string narrow(", "std::wstring raw(", "bool rename_in("))
    assert rename_in.count("MoveFileExW(") == 1 and rename_in.count(".c_str(), 0)) return true;") == 1   # (it never replaces or copies)
    json = cpp[cpp.index("std::wstring json_unescape("):cpp.index("std::string json_remove(")] + lists.body(cpp, "std::string json_remove(") + "\n}\n"
    ways = [lists.body(cpp, f) + "\n}\n" for f in ("Previous kept_from(", "bool swap_back(", "void install_done(", "std::string member_back(", "bool record_back(", "bool settings_back(", "std::wstring way_back(")]
    assert not lists.re.findall(r"\b(?:Delete|Remove|Create|Replace|SetFile)\w*\(", "".join(ways))
    kept = lists.re.findall(r"(?s)struct Previous \{.*?\n\};\n", cpp)[0] + lists.re.findall(r"const wchar_t kUnfinished\[\].*\n", cpp)[0]
    parts = [absolute, narrow, raw, same_name, exists, rename_in, json, kept, *ways]
    (at / "swap.cpp").write_text(BEFORE + "".join(parts) + RUN.replace("SETTINGS", settings).replace("SWAP", swap), encoding="utf-8")
    (at / "swap.cmd").write_text(f'@echo off\ncall "{build.VCVARS}" >nul || exit /b 1\ncd /d "%~dp0"\ncl /nologo /W3 /MT /EHsc /std:c++20 /utf-8 /DUNICODE /D_UNICODE /D_CRT_SECURE_NO_WARNINGS swap.cpp /Fe:swap.exe\n')
    r = subprocess.run(["cmd", "/c", str(at / "swap.cmd")], capture_output=True, text=True, errors="replace", timeout=300)
    assert r.returncode == 0, r.stdout[-3000:]
    return at / "swap.exe"


@pytest.fixture
def pc(program, tmp_path):
    class PC:
        home = tmp_path / "Cinder"

        def put(self, folder, version, *names):
            for n in ("version.txt", *names):
                p = self.home / folder / n
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(version)

        def install(self, code=(0,), **env):
            if not (self.home / "app.setup").exists():
                self.put("app.setup", "2.0", *NEW, MARK)
            r = subprocess.run([str(program)], capture_output=True, text=True, timeout=60, env={**os.environ, "T_TOP": str(self.home), **env})
            assert r.returncode in code, r.stdout + r.stderr
            return r.stdout.replace(str(self.home) + "\\", "").splitlines()

        def has(self):
            """{folder: (version, its files)}, without what is gone."""
            return {d.name: sorted(f"{p.relative_to(d).as_posix()} {p.read_text()}" for p in d.rglob("*") if p.is_file())
                    for d in self.home.iterdir() if not d.name.startswith("gone-") and d.is_dir()}
    return PC()


MARK = "install-unfinished"
NEW = ("Cinder.exe", "CinderInstaller.exe", "_internal/a.dll")
DONE = {"app": sorted(f"{n} 2.0" for n in (*NEW, "version.txt"))}


def test_a_new_app_takes_the_place_of_the_old_one(pc):
    pc.put("app", "1.0", *NEW)
    pc.put("app.old", "0.9", "Cinder.exe")
    said = pc.install()
    assert "done" in said and pc.has() == DONE and said[0] == "goes: app.old"


def test_a_first_install(pc):
    assert "done" in pc.install() and pc.has() == DONE


@pytest.mark.parametrize("name", ["app/Cinder.exe", "app.setup/Cinder.exe"])
def test_a_file_that_is_open_for_a_moment_only_takes_time(pc, name):
    pc.put("app", "1.0", *NEW)
    pc.put("app.setup", "2.0", *NEW, MARK)
    assert "done" in pc.install(T_HOLD=name, T_FREE="19") and pc.has() == DONE


@pytest.mark.parametrize("name, why", [("app/_internal/a.dll", "!Setup could not replace Cinder's files."), ("app.setup/Cinder.exe", "!Setup could not move Cinder's files into place.")])
def test_a_file_that_stays_open_leaves_the_old_app(pc, name, why):
    pc.put("app", "1.0", *NEW)
    pc.put("app.setup", "2.0", *NEW, MARK)
    was = pc.has()["app"]
    said = pc.install(T_HOLD=name, T_RUNNING=str(pc.home / "app/CinderInstaller.exe"))
    assert any(line.startswith(why) for line in said) and pc.has()["app"] == was and "app.old" not in pc.has(), said
    assert "starts: app\\Cinder.exe" in said and "runs: app\\CinderInstaller.exe" in said


def test_a_blocked_way_back_is_told_and_the_next_setup_goes_on(pc):
    pc.put("app", "1.0", *NEW)
    pc.put("app.setup", "2.0", *NEW, MARK)
    was = pc.has()["app"]
    said = pc.install(T_HOLD="app.setup/Cinder.exe", T_LATER="app.old/Cinder.exe", T_RUNNING=str(pc.home / "app/CinderInstaller.exe"))
    told = next(line for line in said if line.startswith("!"))
    assert "is in app.old now, and it could not be moved back to app." in told and "run setup again" in told and "changed" not in told
    assert pc.has()["app.old"] == was and "app" not in pc.has() and "runs: app.old\\CinderInstaller.exe" in said
    assert not any(line.startswith("starts:") for line in said)
    assert "done" in pc.install() and pc.has() == DONE


def test_an_app_that_is_only_in_app_old_gets_its_name_back_first(pc):
    pc.put("app.old", "1.0", *NEW)
    was = pc.has()["app.old"]
    said = pc.install(T_FAIL="settings")   # (stops before anything is replaced)
    assert pc.has() == {"app": was} and "goes: app.old" not in said and "starts: app\\Cinder.exe" in said
    assert said[-2].startswith("!The Cinder from before is back in its place, but it was not repaired: ")
    said = pc.install(T_FAIL="discord")
    assert pc.has() == {"app": was} and said[-2] == "!Nothing was changed: Discord"
    assert "done" in pc.install() and pc.has() == DONE


@pytest.mark.parametrize("name", ["app.old", "app.prev"])
def test_a_newer_app_that_is_only_there_stays(pc, name):
    pc.put(name, "3.0", *NEW)
    was = pc.has()[name]
    said = pc.install()
    assert "!newer: 3.0" in said and "starts: app\\Cinder.exe" in said and pc.has() == {"app": was}


@pytest.mark.parametrize("fail", ["", "settings"])
def test_app_old_that_cant_get_its_name_back_is_left_alone(pc, fail):
    pc.put("app.old", "1.0", *NEW)
    pc.put("app.failed", "0.9", "Cinder.exe")
    was = pc.has()
    said = pc.install(T_HOLD="app.old/_internal/a.dll", T_FAIL=fail)
    assert pc.has() == was and said[0] == "goes: app.setup" and len(said) == 3
    assert said[1].startswith("!Setup stopped: the Cinder from before is in app.old, and it could not be moved back to app.")


@pytest.mark.parametrize("which", ["app", "app.old", "app.old without a Cinder"])
def test_nothing_is_done_with_a_link(pc, which):
    name = which.split()[0]
    pc.put("elsewhere", "1.0", *(["notes.txt"] if name == "app" or "without" in which else NEW))
    if name == "app":
        pc.put("app.old", "1.0", *NEW)
    subprocess.run(["cmd", "/c", "mklink", "/J", str(pc.home / name), str(pc.home / "elsewhere")], check=True, capture_output=True)
    was = pc.has()
    said = pc.install()
    os.rmdir(pc.home / name)   # (the link only)
    assert said[0] == "goes: app.setup" and f"and {name} is a link to another folder. Setup left both alone." in said[1] and len(said) == 3
    assert {**was, name: []} == {**pc.has(), name: []}


HALF = ("CinderInstaller.exe", "a.txt"), ("Cinder.exe", "_internal/a.dll")   # (in app, in app.old)


def test_the_rest_of_a_half_moved_app_stays_until_the_new_one_is_in(pc):
    pc.put("app", "1.0", *HALF[0])
    pc.put("app.old", "1.0", *HALF[1])
    pc.put("app.failed", "0.9", "Cinder.exe")
    was = pc.has()
    said = pc.install(T_HOLD="app.setup/Cinder.exe")
    now = pc.has()
    assert "goes: app.old" not in said and (now["app"], now["app.old"]) == (was["app"], was["app.old"])
    assert "done" in pc.install() and pc.has() == DONE


def test_a_half_moved_newer_app_is_not_replaced(pc):
    pc.put("app", "", "a.txt")   # (its version.txt says nothing)
    pc.put("app.old", "3.0", *HALF[1])
    was = pc.has()
    assert "!newer: 3.0" in pc.install() and {n: f for n, f in pc.has().items() if n != "app.setup"} == was


def test_a_name_that_cant_be_made_free_stops_it(pc):
    pc.put("app", "1.0", *HALF[0])
    pc.put("app.old", "1.0", *HALF[1])
    pc.put("app.failed", "0.9", "Cinder.exe")
    was = pc.has()
    said = pc.install(T_FAIL="app.failed")
    assert any(line.startswith("!Cinder was not changed: app.failed is left") for line in said) and pc.has() == was


@pytest.mark.parametrize("state", ["whole", "only app.old", "half", "only app.prev"])
def test_the_power_can_go_at_any_time(pc, state):
    """Cinder is still in one of the folders then, or the new one is in, and the next setup gives a whole one."""
    renames = 0
    for n in range(1, 20):
        for folder, names in {"whole": {"app": NEW}, "only app.old": {"app.old": NEW}, "half": {"app": HALF[0], "app.old": HALF[1]}, "only app.prev": {"app.prev": NEW}}[state].items():
            pc.put(folder, "1.0", *names)
        pc.put("app.setup", "2.0", *NEW, MARK)
        if "done" in pc.install(code=(0, 77), T_DIE=str(n)):
            break
        renames += 1
        has = pc.has()
        old = [f"{d}/{x}" for d in has for x in has[d] if x == "Cinder.exe 1.0"]
        assert (len(old) == 1 or [f for f in has["app"] if not f.startswith(MARK)] == DONE["app"]) and "done" in pc.install() and pc.has() == DONE, (n, has)
        pc.home = pc.home.with_name(f"Cinder{n}")
    assert renames == {"whole": 4, "only app.old": 5, "half": 5, "only app.prev": 3}[state]   # (with what is deleted after them)


CFG, NOW = '{"mine": 1, "paused": "2.0.8", "app_access": true}', "launcher.json"


@pytest.mark.parametrize("state", ["whole", "only app.old", "failed before"])
def test_a_new_cinder_that_does_not_get_ready_gives_the_place_back(pc, state):
    """Whatever setup found: the Cinder that worked is in app again, with its settings, and its watcher runs."""
    pc.put("app.old" if state != "whole" else "app", "1.0", *NEW)
    if state == "failed before":
        pc.put("app", "1.5", *NEW, MARK)
    (pc.home / NOW).write_text(CFG)
    (pc.home / "install.json").write_text('{"mode": "Replace", "gate": "Leave"}')
    said = pc.install(T_END="failed")
    assert pc.has() == {"app": sorted(f"{n} 1.0" for n in (*NEW, "version.txt"))}, said
    assert "!The new Cinder didn't get ready, so the one from before is back in its place." in said and "What went wrong: the reason" in said
    assert "starts: app\\Cinder.exe" in said[said.index("stops"):]
    assert json.loads((pc.home / NOW).read_text()) == {"mine": 2, "paused": "2.0.8", "app_access": True}   # (what this setup changed, and nothing else)
    assert json.loads((pc.home / "install.json").read_text()) == {"mode": "Replace", "gate": "Leave", "mine": 2}
    assert "done" in pc.install() and pc.has() == DONE


@pytest.mark.parametrize("fail, settings, record", [
    ("read", {"mine": 2, "app_access": False, "allowed": {"2.0.9": "install"}, "check_update": "new"}, {"mode": "Replace", "mine": 2}),
    ("record", {"mine": 2, "paused": "2.0.8", "app_access": True}, {"mode": "Replace", "gate": "Open", "mine": 2})])
def test_settings_that_could_not_be_read_are_left_alone(pc, fail, settings, record):
    """Nobody knows what they were, so none of them is removed or changed on the way back, and it is said."""
    pc.put("app", "1.0", *NEW)
    (pc.home / NOW).write_text(CFG)
    (pc.home / "install.json").write_text('{"mode": "Replace"}')
    said = pc.install(T_END="failed", T_FAIL=fail)
    assert any(line.endswith("back in its place. Not all of its settings could be put back.") for line in said), said
    assert (json.loads((pc.home / NOW).read_text()), json.loads((pc.home / "install.json").read_text())) == (settings, record)
    assert "Cinder.exe 1.0" in pc.has()["app"]


def test_an_unfinished_app_without_its_cinder_exe(pc):
    """app.old is the whole one that worked: it goes back before anything else, and isn't deleted before the new one has run."""
    pc.put("app", "2.0", "CinderInstaller.exe", "_internal/a.dll", MARK)
    pc.put("app.old", "1.0", *NEW)
    was = pc.has()["app.old"]
    assert "stopped" in pc.install(T_END="stopped") and pc.has()["app.old"] == was
    pc.home = pc.home.with_name("another")
    pc.put("app", "2.0", MARK)
    pc.put("app.old", "1.0", *NEW)
    said = pc.install(T_END="failed")
    assert pc.has() == {"app": was}, said


@pytest.mark.parametrize("newer", ["app", "app.old"])
def test_an_older_setup_over_an_unfinished_newer_cinder_changes_nothing(pc, newer):
    """It can have worked for weeks. The newer of the two counts, and before one takes the other's place."""
    pc.put("app", "3.0" if newer == "app" else "1.0", *NEW, MARK)
    pc.put("app.old", "3.0" if newer == "app.old" else "1.0", *NEW)
    was = pc.has()
    said = pc.install()
    assert "!newer: 3.0" in said and "starts: app\\Cinder.exe" in said and pc.has() == was


@pytest.mark.parametrize("held", ["app/_internal/a.dll", "app.old/_internal/a.dll"])
def test_a_blocked_way_back_leaves_the_program_that_runs_in_app(pc, held):
    pc.put("app", "2.0", *NEW, MARK)
    pc.put("app.old", "1.0", *NEW)
    was = pc.has()
    said = pc.install(T_HOLD=held, T_RUNNING=str(pc.home / "app/CinderInstaller.exe"))
    assert any(line.startswith("!Setup stopped: the last install didn't finish.") for line in said) and pc.has() == was, said
    assert "runs: app\\CinderInstaller.exe" in said and "starts: app\\Cinder.exe" in said and not (pc.home / "CinderInstaller.removing.exe").exists()


def test_a_first_install_that_does_not_get_ready_has_nothing_to_go_back_to(pc):
    said = pc.install(T_END="failed")
    assert "!the reason" in said and "stops" not in said and MARK + " 2.0" in pc.has()["app"]
    said = pc.install(T_END="failed")   # (nor is that one a Cinder that worked)
    assert "!the reason" in said and "app.old" not in pc.has()
    assert "done" in pc.install() and pc.has() == DONE


def test_the_way_back_is_blocked_and_the_next_setup_does_it(pc):
    pc.put("app", "1.0", *NEW)
    was = pc.has()["app"]
    said = pc.install(T_END="failed", T_LATE="held")
    assert "!the reason" in said and any(line.startswith("The Cinder from before is in app.old, and it could not be moved back.") for line in said)
    assert pc.has()["app.old"] == was and MARK + " 2.0" in pc.has()["app"]
    # still blocked: setup stops before it touches anything
    said = pc.install(T_HOLD="app.old/Cinder.exe")
    assert any(line.startswith("!Setup stopped: the last install didn't finish.") for line in said) and pc.has()["app.old"] == was
    said = pc.install(T_FAIL="settings")   # (it goes back first, whatever happens then)
    assert pc.has()["app"] == was and "app.old" not in pc.has(), said
    assert "done" in pc.install() and pc.has() == DONE


@pytest.mark.parametrize("late", ["finished", "no Cinder"])
def test_there_is_only_a_way_back_to_a_cinder_that_is_still_there(pc, late):
    """Another installer can have finished in between, and app.old is gone. Then only the reason is told."""
    pc.put("app", "1.0", *NEW)
    said = pc.install(T_END="failed", T_LATE=late)
    assert said[-2] == "!the reason" and "stops" not in said and "app.failed" not in pc.has(), said
    assert "Cinder.exe 2.0" in pc.has()["app"] and ("app.old" in pc.has()) == (late == "no Cinder")


def test_a_setup_that_was_stopped_keeps_both(pc):
    pc.put("app", "1.0", *NEW)
    was = pc.has()["app"]
    assert "stopped" in pc.install(T_END="stopped") and pc.has()["app.old"] == was
    said = pc.install(T_END="failed")
    assert pc.has() == {"app": was}, said


def test_the_program_that_runs_from_app_stays_an_uninstaller(pc):
    pc.put("app", "1.0", *NEW)
    pc.install(T_END="failed", T_RUNNING=str(pc.home / "app/CinderInstaller.exe"))
    assert "CinderInstaller.exe 1.0" in pc.has()["app"]
