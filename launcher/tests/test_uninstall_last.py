"""CinderInstaller.exe's uninstall when one of its last steps fails: what Windows' settings start next is still there
and finishes it, in a new process. And that it only removes what is Cinder's under discord:// and in the folder of a
downloaded Discord. Runs the real do_uninstall, with the registry, the known folders and LOCALAPPDATA of its own.

It really deletes, so it runs on CI, or with CINDER_TEST_VM=1 in a VM or the Windows Sandbox, and not on a PC with
files that matter.
"""
import os, shutil, subprocess, sys, tempfile, time, uuid
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "installer"))
import build  # noqa: E402

pytestmark = [pytest.mark.skipif(os.name != "nt", reason="Windows only"),
              pytest.mark.skipif(not (os.environ.get("CI") or os.environ.get("CINDER_TEST_VM")), reason="only on CI or in a VM")]
# The installer, with HKEY_CURRENT_USER and the known folders moved: "--uninstall" as the entry starts it, or "links".
CPP = r"""
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shlobj.h>
#include <string>
static HRESULT test_folder(REFKNOWNFOLDERID id, DWORD, HANDLE, PWSTR* out) {
    wchar_t top[MAX_PATH], name[16];
    if (!GetEnvironmentVariableW(L"T_KNOWN", top, MAX_PATH)) ExitProcess(9);
    swprintf_s(name, L"\\%08lx", id.Data1);
    std::wstring path = std::wstring(top) + name;
    *out = (PWSTR)CoTaskMemAlloc((path.size() + 1) * sizeof(wchar_t));
    wcscpy_s(*out, path.size() + 1, path.c_str());
    return S_OK;
}
#define SHGetKnownFolderPath test_folder
#define wWinMain unused_main
#include "installer.cpp"
int wmain(int argc, wchar_t** argv) {
    wchar_t reg[256], purge[8];
    HKEY k;
    if (argc < 2 || !GetEnvironmentVariableW(L"T_REG", reg, 256) || RegOpenKeyExW(HKEY_CURRENT_USER, reg, 0, KEY_ALL_ACCESS, &k) ||
        RegOverridePredefKey(HKEY_CURRENT_USER, k)) return 9;
    std::wstring said = std::wstring(argv[1]) == L"--uninstall" ? do_uninstall(GetEnvironmentVariableW(L"T_PURGE", purge, 8) != 0) : L"links" + give_back();
    fwprintf(stdout, L"%ls\n", said.c_str());
}
"""
UNINSTALL = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Cinder"
LINK = r"Software\Classes\discord"


@pytest.fixture(scope="module")
def exe():
    if not os.path.isfile(build.VCVARS):
        pytest.skip("no C++ compiler")
    d = tempfile.mkdtemp(prefix="cinder-last-test-")
    Path(d, "last.cpp").write_text(CPP, encoding="ascii")
    Path(d, "last.cmd").write_text(f'@echo off\ncall "{build.VCVARS}" >nul || exit /b 1\ncd /d "%~dp0"\n'
        f'cl /nologo /MT /EHsc /std:c++20 /DUNICODE /D_UNICODE /I"{ROOT / "installer"}" last.cpp /Fe:last.exe /link /SUBSYSTEM:CONSOLE\n')
    r = subprocess.run(["cmd", "/c", os.path.join(d, "last.cmd")], capture_output=True, text=True, errors="replace")
    assert r.returncode == 0, r.stdout[-3000:]
    yield os.path.join(d, "last.exe")
    shutil.rmtree(d)


class Pc:
    """A user's folders and registry, both made here."""

    def __init__(self, exe):
        import winreg
        self.reg, self.exe = winreg, exe
        self.top = tempfile.mkdtemp(prefix="cinder-last-test-")
        self.key = r"Software\cinder-last-test-" + uuid.uuid4().hex[:8]
        self.home = os.path.join(self.top, "local", "Cinder")
        self.app_exe = os.path.join(self.home, "app", "CinderInstaller.exe")
        self.env = {k: v for k, v in os.environ.items() if k not in ("PSModulePath", "T_PURGE")}
        self.env.update(LOCALAPPDATA=os.path.join(self.top, "local"), T_REG=self.key, T_KNOWN=os.path.join(self.top, "known"))
        winreg.CreateKey(winreg.HKEY_CURRENT_USER, self.key).Close()

    def path(self, key):
        return self.key + ("\\" + key if key else "")

    def put(self, name, text="x"):
        p = Path(self.home, name)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)
        return str(p)

    def install(self, starts):
        """An install whose entry in Windows' settings starts STARTS."""
        for n in ("app/Cinder.exe", "install.json", "launcher.json"):
            self.put(n)
        self.put("install.ps1", "exit 0\n")   # (its own uninstall, which CinderInstaller.exe starts first, does nothing here)
        shutil.copy(self.exe, self.app_exe)
        self.set(UNINSTALL, "DisplayName", "Cinder")
        self.set(UNINSTALL, "NoModify", 1)
        self.set(UNINSTALL, "UninstallString", starts)

    def set(self, key, name, value):
        with self.reg.CreateKey(self.reg.HKEY_CURRENT_USER, self.path(key)) as k:
            self.reg.SetValueEx(k, name, 0, self.reg.REG_DWORD if isinstance(value, int) else self.reg.REG_SZ, value)

    def values(self, key):
        """{name: value} of a key, None without it."""
        try:
            with self.reg.OpenKey(self.reg.HKEY_CURRENT_USER, self.path(key)) as k:
                return {n: v for n, v, _ in (self.reg.EnumValue(k, i) for i in range(self.reg.QueryInfoKey(k)[1]))}
        except FileNotFoundError:
            return None

    def keys(self, key):
        """Every key below it, parents first; None without it."""
        try:
            with self.reg.OpenKey(self.reg.HKEY_CURRENT_USER, self.path(key)) as k:
                names = [self.reg.EnumKey(k, i) for i in range(self.reg.QueryInfoKey(k)[0])]
        except FileNotFoundError:
            return None
        return [p for n in names for p in [n, *(n + "\\" + s for s in self.keys((key + "\\" if key else "") + n))]]

    def delete(self, key):
        for n in self.keys(key)[::-1]:
            self.reg.DeleteKey(self.reg.HKEY_CURRENT_USER, self.path(key) + "\\" + n)
        self.reg.DeleteKey(self.reg.HKEY_CURRENT_USER, self.path(key))

    def start(self, command, **env):
        r = subprocess.run(command, env=dict(self.env, **env), capture_output=True, text=True, errors="replace", timeout=120, cwd=self.top)
        assert r.returncode == 0 and r.stdout.strip(), (r.returncode, r.stdout, r.stderr)
        return r.stdout.strip()

    def finish(self):
        """What the entry starts, from the disk and in a new process: afterwards nothing of the install is there."""
        assert self.start(self.values(UNINSTALL)["UninstallString"]).startswith("+")
        assert self.values(UNINSTALL) is None
        for _ in range(100):   # (the running file goes once its process has ended)
            left = [n for n in ("app", "install.json", "install.ps1", "launcher.json", "CinderInstaller.removing.exe") if os.path.exists(os.path.join(self.home, n))]
            if not left:
                return
            time.sleep(0.2)
        raise AssertionError(left)


@pytest.fixture
def pc(exe):
    p = Pc(exe)
    yield p
    p.delete("")
    shutil.rmtree(p.top)


def in_use(path):
    """PATH held open the way a program does whose file cannot be deleted (Python shares reading and writing only)."""
    return open(path, "rb")


@pytest.mark.parametrize("from_app", [True, False])
@pytest.mark.parametrize("step", ["install.json", "entry", "install.ps1"])
def test_each_last_step_fails(pc, from_app, step):
    starts = f'"{pc.app_exe}" --uninstall'
    pc.install(starts)
    before = pc.values(UNINSTALL)
    held = None
    if step == "entry":
        pc.set(UNINSTALL + "\\held", "x", "x")   # Windows refuses to delete a key with another one in it
    else:
        held = in_use(os.path.join(pc.home, step))
    said = pc.start(starts if from_app else f'"{pc.exe}" --uninstall')
    assert said.startswith("!"), said
    assert pc.values(UNINSTALL) == before
    assert os.path.isfile(pc.app_exe)
    if held:
        held.close()
    else:
        pc.delete(UNINSTALL + "\\held")
    pc.finish()


def test_an_entry_that_starts_the_script_keeps_it(pc):
    script = os.path.join(pc.home, "install.ps1")
    starts = f'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{script}" -Uninstall'
    pc.install(starts)
    pc.set(UNINSTALL + "\\held", "x", "x")
    assert pc.start(f'"{pc.exe}" --uninstall').startswith("!")
    assert pc.values(UNINSTALL)["UninstallString"] == starts and os.path.isfile(script)
    pc.delete(UNINSTALL + "\\held")
    assert pc.start(f'"{pc.exe}" --uninstall').startswith("+")
    assert pc.values(UNINSTALL) is None and not os.path.exists(script)


def test_the_script_took_the_entry_and_something_stays(pc):
    """Its uninstall was through before this one found a file in use: there is an entry to try again with."""
    pc.install("x")
    pc.delete(UNINSTALL)
    with in_use(pc.put("settings.json")):
        assert pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1").startswith("!")
    assert pc.values(UNINSTALL)["UninstallString"] == f'"{pc.app_exe}" --uninstall'
    pc.finish()


def test_only_names_that_are_exactly_cinders_are_deleted(pc):
    """Each name that Cinder puts something changing into, and the closest ones somebody could give a file."""
    pc.install(f'"{pc.app_exe}" --uninstall')
    hexes = "0123456789abcdef" * 2
    ours = ("launcher.json.tmp", "launcher.json.ab_d3fgh.tmp", "launcher-state.ab_d3fgh.tmp", f"update-request.json.1700000000.{hexes}.taking",
            f".log-{hexes}", "launcher.json.broken", "install.json.broken-1", "launcher.json.broken-999", "settings.json", "settings.json.tmp",
            "datastore.json.bad-1700000000", "vpcore.log.1", "launcher.log.1")
    theirs = ("launcher.json.mine.tmp", "launcher.json.my-notes.tmp", "launcher.json.AB_D4FGH.tmp", "launcher.json.bak", "launcher.json.broken-mine",
              "launcher.json.broken-0", "launcher.json.broken-1000", "update-request.json.mine.taking", ".log-notes.txt", f".log-{hexes}.txt",
              f".log-{hexes}0", "settings.json.bak", "settings.json.mine", "datastore.json.bad-mine", "datastore.json.bad-17000000001",
              "msglog.jsonl.mine", "vpcore.log.mine", "vpcore.log.10")
    for name in ours + theirs:
        pc.put(name)
    assert pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1").startswith("+")
    assert {n for n in ours + theirs if os.path.exists(os.path.join(pc.home, n))} == set(theirs)


def test_only_the_downloaded_discord_goes(pc):
    pc.install(f'"{pc.app_exe}" --uninstall')
    theirs = os.path.join(pc.top, "theirs")
    os.mkdir(theirs)
    Path(theirs, "a.txt").write_text("mine")
    folders = ["phoenix-2.0.9.old-1", "phoenix-2.0.9.photos", "phoenix-2.0.9.photos-1", "phoenix-my.own.files"]
    for n in ("phoenix-2.0.9/Discord.exe", "phoenix-2.0.10.partial/x", "phoenix-2.0.8.old-1700000000-1/x", "install-state/phoenix.toml",
              ".cinder-phoenix", "phoenix-2.0.9.txt", *(f + "/a.jpg" for f in folders)):
        pc.put("phoenix/" + n)
    link = os.path.join(pc.home, "phoenix", "phoenix-3.0.0")
    subprocess.run(["cmd", "/c", "mklink", "/J", link, theirs], check=True, stdout=subprocess.DEVNULL)
    try:
        assert pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1").startswith("+")
        assert sorted(os.listdir(os.path.join(pc.home, "phoenix"))) == sorted(["phoenix-2.0.9.txt", "phoenix-3.0.0", *folders])
        assert [f for f in folders if os.listdir(os.path.join(pc.home, "phoenix", f)) != ["a.jpg"]] == []
        assert os.listdir(theirs) == ["a.txt"]
    finally:
        if os.path.lexists(link):
            os.rmdir(link)   # the link only


def test_a_discord_deep_in_cinders_folder_stays(pc):
    """install.ps1 -Dir can be any folder. The copy and the way to it stay, what is Cinder's beside it goes."""
    pc.install(f'"{pc.exe}" --uninstall')
    copies = ["custom/Phoenix", "themes/own/Phoenix", "builds/a/b/Phoenix", "updates/Phoenix", "app/Phoenix"]
    theirs = [f"{c}/{f}" for c in copies for f in ("phoenix-2.0.9/Discord.exe", "mine.txt", "install-state/phoenix.toml")]
    theirs += [c + "/.cinder-phoenix" for c in copies[:3]]
    for n in [*theirs, "builds/a/x.dll", "builds/phoenix-2.0.7/Discord.exe", "themes/own/a.css", "updates/0.15.0/staged.json"]:
        pc.put(n)
    os.chmod(os.path.join(pc.home, "builds", "a", "x.dll"), 0o444)
    said = pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1")
    assert said.startswith("+") and "Discord's app stays in:" in said, said
    left = [os.path.relpath(os.path.join(d, f), pc.home).replace("\\", "/") for d, _, files in os.walk(pc.home) for f in files]
    assert sorted(left) == sorted(theirs)


@pytest.mark.parametrize("name, folder", [("install-state", False), (".cinder-phoenix", True)])
def test_a_name_of_the_wrong_kind_stays(pc, name, folder):
    pc.install(f'"{pc.app_exe}" --uninstall')
    pc.put("phoenix/phoenix-2.0.9/Discord.exe")
    pc.put("phoenix/" + name + ("/x" if folder else ""))
    if not folder:
        pc.put("phoenix/.cinder-phoenix")
    assert pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1").startswith("+")
    assert name in os.listdir(os.path.join(pc.home, "phoenix"))
    assert os.path.exists(os.path.join(pc.home, "phoenix", "phoenix-2.0.9")) == folder   # (without its marker it isn't Cinder's)


def test_a_linked_download_folder_stays(pc):
    pc.install(f'"{pc.app_exe}" --uninstall')
    theirs = os.path.join(pc.top, "theirs")
    for n in ("phoenix-2.0.9/Discord.exe", ".cinder-phoenix"):
        p = Path(theirs, n)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("x")
    link = os.path.join(pc.home, "phoenix")
    subprocess.run(["cmd", "/c", "mklink", "/J", link, theirs], check=True, stdout=subprocess.DEVNULL)
    try:
        assert pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1").startswith("+")
        assert sorted(os.listdir(theirs)) == [".cinder-phoenix", "phoenix-2.0.9"]
    finally:
        if os.path.lexists(link):
            os.rmdir(link)   # the link only


def set_link(pc, command, icon, beside=None):
    pc.set(LINK, "", "URL:discord")
    pc.set(LINK, "URL Protocol", "")
    pc.set(LINK + r"\shell\open\command", "", command)
    pc.set(LINK + r"\DefaultIcon", "", icon)
    if beside:
        pc.set(LINK + "\\" + beside, "", "x")


@pytest.mark.parametrize("discord", [False, True])
def test_only_our_part_of_the_links_changes(pc, discord):
    mine, other, icon = f'"{pc.home}\\app\\Cinder.exe"', r'"C:\x\Other.exe" "%1"', r"C:\x\their.ico"
    own = os.path.join(pc.top, "local", "Discord", "Discord.exe")
    if discord:
        os.makedirs(os.path.dirname(own))
        Path(own).write_text("x")

    def now():
        return [(pc.values(LINK + "\\" + k) or {}).get("") for k in (r"shell\open\command", "DefaultIcon")]
    back = [f'"{own}" --url -- "%1"', f'"{own}",0'] if discord else [None, None]

    set_link(pc, other, mine)
    assert pc.start(f'"{pc.exe}" links') == "links" and now() == [other, back[1]]
    set_link(pc, mine, icon)
    assert pc.start(f'"{pc.exe}" links') == "links" and now() == [back[0], icon]
    set_link(pc, mine, mine, r"shell\theirs")
    assert pc.start(f'"{pc.exe}" links') == "links" and now() == back and r"shell\theirs" in pc.keys(LINK)
    pc.delete(LINK)
    set_link(pc, mine, mine)
    assert pc.start(f'"{pc.exe}" links') == "links" and now() == back and (pc.keys(LINK) is None) == (not discord)
