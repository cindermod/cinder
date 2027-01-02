"""CinderInstaller.exe's uninstall when one of its last steps fails: what Windows' settings start next is still there
and finishes it, in a new process. And that it only removes what is Cinder's under discord:// and in the folder of a
downloaded Discord. Runs the real do_uninstall, with the registry, the known folders and LOCALAPPDATA of its own.
The registry is a file in the test's folder (T_HIVE). Each program loads it and puts it in the place of its own
HKEY_CURRENT_USER, so the user's real one is never written. It tries for about 5 seconds: right after a program was
killed, Windows can still hold the file.

It really deletes, so it runs only where only_vm.py allows it, and not on a PC with
files that matter.
"""
import contextlib, ctypes, json, os, re, shutil, stat, subprocess, sys, tempfile, time, uuid
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "installer"), str(ROOT / "launcher" / "tests")]
import build  # noqa: E402
import only_vm  # noqa: E402

pytestmark = only_vm.mark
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
// T_DIE=<n>: the program ends at its n-th step that changes something, as when it is killed or the power goes
static void step() {
    static int left = [] { wchar_t n[16]; return GetEnvironmentVariableW(L"T_DIE", n, 16) ? _wtoi(n) : -1; }();
    if (left > 0 && --left == 0) TerminateProcess(GetCurrentProcess(), 77);
}
template <class F, class... A> static auto stepped(F f, A... a) { step(); return f(a...); }
#define DeleteFileW(...) stepped(::DeleteFileW, __VA_ARGS__)
#define RemoveDirectoryW(...) stepped(::RemoveDirectoryW, __VA_ARGS__)
#define SetFileInformationByHandle(...) stepped(::SetFileInformationByHandle, __VA_ARGS__)
static std::wstring var(const wchar_t* name) { wchar_t v[1024]; DWORD n = GetEnvironmentVariableW(name, v, 1024); return n < 1024 ? std::wstring(v, n) : std::wstring(); }
// T_SWAP=<folder>, T_TO=<other>, T_AT=<n>: right before the program opens the folder for the n-th time, that is moved to
// T_ASIDE and a link to the other one is in its place. T_HELD=<folder>: when the first thing in it is opened, the same is tried.
static std::wstring held_said;
static HANDLE opened(LPCWSTR p, DWORD access, DWORD share, LPSECURITY_ATTRIBUTES s, DWORD how, DWORD flags, HANDLE t) {
    static const std::wstring swap = var(L"T_SWAP"), held = var(L"T_HELD"), aside = var(L"T_ASIDE");
    static int left = _wtoi(var(L"T_AT").c_str());
    if (!swap.empty() && p == L"\\\\?\\" + swap && left > 0 && --left == 0) {
        std::wstring link = L"mklink /J \"" + swap + L"\" \"" + var(L"T_TO") + L"\" >nul";
        if (!::MoveFileExW(swap.c_str(), aside.c_str(), 0) || _wsystem(link.c_str())) ExitProcess(8);
    }
    if (!held.empty() && held_said.empty() && std::wstring(p).rfind(L"\\\\?\\" + held + L"\\", 0) == 0)
        held_said = ::MoveFileExW(held.c_str(), aside.c_str(), 0) ? L"moved" : L"refused";
    return ::CreateFileW(p, access, share, s, how, flags, t);
}
#define CreateFileW(...) opened(__VA_ARGS__)
#define MoveFileExW(...) stepped(::MoveFileExW, __VA_ARGS__)
#define ReplaceFileW(...) stepped(::ReplaceFileW, __VA_ARGS__)
#define CopyFileW(...) stepped(::CopyFileW, __VA_ARGS__)
#define RegDeleteKeyW(...) stepped(::RegDeleteKeyW, __VA_ARGS__)
#define wWinMain unused_main
#include "installer.cpp"
// as the window does it: the question names the Discord that goes too
static std::wstring uninstall(bool purge) { return do_uninstall(purge, purge && kept::goes(kept::downloaded(cinder_home()), cinder_home())); }
int wmain(int argc, wchar_t** argv) {
    wchar_t hive[MAX_PATH], reg[256], purge[8];
    HKEY h, k;
    DWORD n = GetEnvironmentVariableW(L"T_HIVE", hive, MAX_PATH);
    if (!n || n >= MAX_PATH) return 9;
    for (int more = 50; RegLoadAppKeyW(hive, &h, KEY_ALL_ACCESS, 0, 0); Sleep(100))
        if (!more--) return 9;
    if (RegOverridePredefKey(HKEY_CURRENT_USER, h)) return 9;
    if (argc < 2 || !GetEnvironmentVariableW(L"T_REG", reg, 256) || RegOpenKeyExW(HKEY_CURRENT_USER, reg, 0, KEY_ALL_ACCESS, &k) ||
        RegOverridePredefKey(HKEY_CURRENT_USER, k)) return 9;
    std::wstring self = self_path(), moved = cinder_home() + L"\\CinderInstaller.removing.exe";
    // as a repair in the same window leaves it: this program under the other name, a new copy in its place
    if (GetEnvironmentVariableW(L"T_REPAIRED", purge, 8) && (!MoveFileW(self.c_str(), moved.c_str()) || !CopyFileW(moved.c_str(), self.c_str(), TRUE))) return 9;
    if (std::wstring(argv[1]) == L"button" || std::wstring(argv[1]) == L"twice") {
        std::wstring say;
        if (argv[1][0] == L't') {   // an uninstall, and what an install in the same window then copies
            std::wstring said = do_uninstall(false, false);
            if (said[0] != L'+') say = said;
            else if (CopyFileW(running.c_str(), (moved + L".copy").c_str(), TRUE)) say = L", and a copy for the next install";
        }
        refresh();
        fwprintf(stdout, L"%ls%ls\n", enabled(kUninstall) ? L"on" : L"off", say.c_str());
        return 0;
    }
    if (std::wstring(argv[1]) == L"aside") {   // what an install does with an old copy of app before the swap
        bool done = set_aside(OpenFolder(cinder_home()), L"app.old");
        fwprintf(stdout, L"%ls%ls %ls\n", done ? L"done" : L"stays", kept_files.empty() ? L"" : L", kept", kept_why.c_str());
        return 0;
    }
    if (std::wstring(argv[1]) == L"after") {   // and with all of them after it, with what it says then
        OpenFolder home(cinder_home());
        for (const wchar_t* d : {L"app.old", L"app.prev", L"app.failed", L"app.new-2"}) old_copy_goes(home, d);
        fwprintf(stdout, L"done%ls\n", kept_text().c_str());
        return 0;
    }
    // (this harness has no Cinder in it to unpack: an install gets as far as that, or is refused before)
    std::wstring said = std::wstring(argv[1]) == L"install" ? do_install(false) : std::wstring(argv[1]) == L"--uninstall" ? uninstall(GetEnvironmentVariableW(L"T_PURGE", purge, 8) != 0) : L"links" + give_back();
    fwprintf(stdout, L"%ls%ls\n", said.c_str(), held_said.empty() ? L"" : (L" [" + held_said + L"]").c_str());
}
"""
# What each of the scripts below needs, made once for all of them, because each test starts one or more: the functions and lists of
# install.ps1 as they are written there, in one text, and the two calls into Windows, compiled.
PARTS = r"""
$ErrorActionPreference = 'Stop'; Set-StrictMode -Version 2
Add-Type -Namespace Test -Name Hive -OutputAssembly "$env:T_PARTS\hive.dll" -MemberDefinition '[DllImport("advapi32.dll", CharSet = CharSet.Unicode)] public static extern int RegLoadAppKeyW(string file, out IntPtr key, uint access, uint options, uint zero);
[DllImport("advapi32.dll")] public static extern int RegOverridePredefKey(IntPtr key, IntPtr to);'
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:T_SCRIPT, [ref]$null, [ref]$null)
$all = @($ast.FindAll({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)) + @($ast.FindAll({ param($x) $x -is [System.Management.Automation.Language.AssignmentStatementAst] -and $x.Left.Extent.Text -cmatch '^\$(Cinder(Dirs|Files|Data|DataFolders|Left|Unfinished|App[a-zA-Z]*)|DiscordLnks)$' }, $true))
[IO.File]::WriteAllText("$env:T_PARTS\install-parts.txt", (($all | ForEach-Object { $_.Extent.Text }) -join "`n"))
"""
# install.ps1's own steps of an uninstall that delete, one after another as in Do-Uninstall, on the test's folders and keys.
SCRIPT = r"""
# (knows .cinder-keep)
param([switch]$Uninstall, [switch]$Yes, [switch]$KeepPhoenix, [string]$Channel)
$ErrorActionPreference = 'Stop'; Set-StrictMode -Version 2
# as in install.ps1: without this the first command that is in a module takes most of a minute on Windows on ARM
foreach ($m in 'Management', 'Utility') {
    if (Get-Module "Microsoft.PowerShell.$m") { continue }
    try { Import-Module "$PSHOME\Modules\Microsoft.PowerShell.$m\Microsoft.PowerShell.$m.psd1" -Global -NoClobber -Verbose:$false -ErrorAction Stop } catch { }
}
trap { "$_" | Out-File "$PSScriptRoot\..\script-failed.txt" -Encoding ascii; exit 1 }
if (-not $env:LOCALAPPDATA -or $PSScriptRoot -ne "$env:LOCALAPPDATA\Cinder" -or -not $env:T_REG) { throw 'not in the test''s folder' }
# the test's registry in the place of this process's HKCU: (Environment is in every user's real one)
Add-Type -Path "$env:T_PARTS\hive.dll"
$hive = [IntPtr]::Zero
if (-not $env:T_HIVE) { throw 'no file for the test''s registry' }
for ($more = 50; $failed = [Test.Hive]::RegLoadAppKeyW($env:T_HIVE, [ref]$hive, 0xF003F, 0, 0); $more--) {
    if (-not $more) { throw "the test's registry could not be loaded: $failed" }
    Start-Sleep -Milliseconds 100
}
if ([Test.Hive]::RegOverridePredefKey([IntPtr](-2147483647), $hive) -or (Test-Path -LiteralPath 'HKCU:\Environment')) { throw 'this is the user''s own registry' }
. ([scriptblock]::Create([IO.File]::ReadAllText("$env:T_PARTS\install-parts.txt")))
function Act([string]$What, [scriptblock]$Do, [string]$Real) { & $Do }
function Get-RegValue([string]$Key, [string]$Name) { try { (Get-ItemProperty -LiteralPath $Key -Name $Name -ErrorAction Stop).$Name } catch { $null } }
$DryRun = $false; $Purge = $false; $script:Side = 'stable'; $script:AppExe = 'Discord.exe'; $script:DiscordDir = "$env:LOCALAPPDATA\Discord"; $script:LnkName = 'Cinder'; $script:KeptPhoenix = @(); $script:StayedBehind = $script:StayedInPhoenix = ''
$script:CinderHome = $PSScriptRoot; $script:RecordPath = "$PSScriptRoot\install.json"; $script:ProgramsDir = $script:DesktopDir = $script:TaskbarDir = "$PSScriptRoot\..\none"
$script:RunKey = $script:RunOnceKey = "HKCU:\$env:T_REG\none"; $script:UninstallKey = "HKCU:\$env:T_REG\Software\Microsoft\Windows\CurrentVersion\Uninstall\Cinder"
$script:PhxOwned = $env:T_OWNED; $script:Phx = ''; $script:Record = @{ phoenix_owned = $env:T_OWNED }
if (-not (Test-Path -LiteralPath $env:T_OWNED)) { throw 'no such download' }
Remove-Cinder
if (-not $KeepPhoenix -and (Test-Path -LiteralPath "$env:T_OWNED\.cinder-phoenix" -PathType Leaf)) { Remove-OwnedPhoenix $env:T_OWNED }
Remove-UninstallEntry
exit 0
"""
# Single steps of install.ps1, in a PowerShell session of their own: T_DO runs with all its functions there.
STEPS = SCRIPT[:SCRIPT.index("$DryRun = $false")].replace("-or $PSScriptRoot -ne \"$env:LOCALAPPDATA\\Cinder\" ", "").replace("\\..\\script-failed", "\\script-failed") + r"""
$DryRun = $Purge = $KeepPhoenix = $CheckUpdate = $false; $TestHome = $Dir = $Phoenix = ''; $CinderDefaultBase = $CinderBaseUrl = 'https://example.com'
$script:Side = 'stable'; $script:AppExe = 'Discord.exe'; $script:DiscordDir = "$env:LOCALAPPDATA\Discord"; $script:LnkName = 'Cinder'; $script:KeptPhoenix = @(); $script:StayedBehind = $script:StayedInPhoenix = $script:StayedInApp = ''; $script:KeptFiles = $script:KeptStill = @(); $script:OldApp = $null
$script:Away = $script:OwnDir = $null; $script:PhxOwned = $script:Phx = $null; $script:Record = @{}; $script:LCfg = @{}
$script:LocalAppData = $env:LOCALAPPDATA; $script:CinderHome = "$env:LOCALAPPDATA\Cinder"; $script:AppDir = "$script:CinderHome\app"
$script:RecordPath = "$script:CinderHome\install.json"; $script:LauncherCfg = "$script:CinderHome\launcher.json"
$script:Work = "$PSScriptRoot\work"; $script:ProgramsDir = $script:DesktopDir = $script:TaskbarDir = "$PSScriptRoot\none"
$script:RunKey = $script:RunOnceKey = $script:UninstallKey = "HKCU:\$env:T_REG\none"
$script:ReleaseBuild = '9.9.9'; $script:Logged = @()
function Log([string]$Text) { $script:Logged += $Text }
function Stage-App([string]$Zip) { return "$PSScriptRoot\stage" }
function Expand-Brotli($From, $To) { Copy-Item -LiteralPath $From $To }
function Wait-Process-Ticking($Process) { $Process.WaitForExit() }
function Link([string]$At, [string]$To) { if (Test-Path -LiteralPath $At) { [IO.Directory]::Delete($At) }; New-Item -ItemType Junction -Path $At -Value $To | Out-Null }
$said = 'done'
try { Start-Remover; . ([scriptblock]::Create($env:T_DO)) | Out-Null } catch { $said = "stopped: $_" }
$said
exit 0
"""
# What Pc asks of the test's registry, in a process of its own: only there HKEY_CURRENT_USER is the file, and never without it.
REGISTRY = r"""
import ctypes, json, sys, time, winreg
from ctypes import wintypes
HKCU, api, hive = winreg.HKEY_CURRENT_USER, ctypes.WinDLL("advapi32"), wintypes.HKEY()
api.RegLoadAppKeyW.argtypes = [wintypes.LPCWSTR, ctypes.POINTER(wintypes.HKEY), wintypes.DWORD, wintypes.DWORD, wintypes.DWORD]
api.RegOverridePredefKey.argtypes = [wintypes.HKEY, wintypes.HKEY]
for more in range(50)[::-1]:
    failed = api.RegLoadAppKeyW(sys.argv[1], ctypes.byref(hive), winreg.KEY_ALL_ACCESS, 0, 0)
    if not failed:
        break
    if more:
        time.sleep(0.1)
failed = failed or api.RegOverridePredefKey(wintypes.HKEY(0x80000001 - (1 << 32)), hive)    # (HKEY_CURRENT_USER itself)
if failed:
    sys.exit(f"the test's registry could not be loaded: {failed}")
try:
    winreg.OpenKey(HKCU, "Environment").Close()     # (every user's real one has it)
except FileNotFoundError:
    pass
else:
    sys.exit("this is the user's own registry")


def put(key, values):
    with winreg.CreateKey(HKCU, key) as k:
        for name, value in values.items():
            kind = winreg.REG_DWORD if isinstance(value, int) else winreg.REG_BINARY if isinstance(value, list) else winreg.REG_SZ
            winreg.SetValueEx(k, name, 0, kind, bytes(value) if isinstance(value, list) else value)


def values(key):
    try:
        with winreg.OpenKey(HKCU, key) as k:
            return {n: v for n, v, _ in (winreg.EnumValue(k, i) for i in range(winreg.QueryInfoKey(k)[1]))}
    except FileNotFoundError:
        return None


def keys(key):
    try:
        with winreg.OpenKey(HKCU, key) as k:
            names = [winreg.EnumKey(k, i) for i in range(winreg.QueryInfoKey(k)[0])]
    except FileNotFoundError:
        return None
    return [p for n in names for p in [n, *(n + "\\" + s for s in keys(key + "\\" + n))]]


def delete(key):
    for n in keys(key)[::-1]:
        winreg.DeleteKey(HKCU, key + "\\" + n)
    winreg.DeleteKey(HKCU, key)


print(json.dumps({"put": put, "values": values, "keys": keys, "delete": delete}[sys.argv[2]](*json.loads(sys.argv[3]))))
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
    Path(d, "parts.ps1").write_text(PARTS, encoding="ascii")
    r = subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", os.path.join(d, "parts.ps1")], capture_output=True, text=True, errors="replace",
                       timeout=120, env=dict(os.environ, T_PARTS=d, T_SCRIPT=str(ROOT / "install" / "install.ps1")))
    assert (r.returncode, r.stderr) == (0, "") and "function Remove-Cinder" in Path(d, "install-parts.txt").read_text(encoding="utf-8"), r.stdout + r.stderr
    yield os.path.join(d, "last.exe")
    shutil.rmtree(d)


class Pc:
    """A user's folders and registry, both made here."""

    def __init__(self, exe):
        self.exe = exe
        self.top = tempfile.mkdtemp(prefix="cinder-last-test-")
        self.key = r"Software\cinder-last-test-" + uuid.uuid4().hex[:8]
        self.home = os.path.join(self.top, "local", "Cinder")
        self.app_exe = os.path.join(self.home, "app", "CinderInstaller.exe")
        self.env = {k: v for k, v in os.environ.items() if k != "T_PURGE"}
        self.env.update(LOCALAPPDATA=os.path.join(self.top, "local"), T_REG=self.key, T_KNOWN=os.path.join(self.top, "known"),
                        T_HIVE=os.path.join(self.top, "registry.dat"), T_PARTS=os.path.dirname(exe))
        self.registry("put", "", {})

    def registry(self, do, key, *more):
        r = subprocess.run([sys.executable, "-c", REGISTRY, self.env["T_HIVE"], do, json.dumps([self.path(key), *more])], capture_output=True, text=True, timeout=120)
        assert r.returncode == 0, r.stderr
        return json.loads(r.stdout)

    def path(self, key):
        return self.key + ("\\" + key if key else "")

    def put(self, name, text="x"):
        p = Path(self.home, name)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)
        return str(p)

    def install(self, starts):
        """An install whose entry in Windows' settings starts STARTS."""
        for n in ("app/Cinder.exe", "launcher.json"):
            self.put(n)
        self.put("install.json", '{"mode": "Alongside"}')   # (as install.ps1 writes it: CinderInstaller.exe starts the script for it)
        self.put("install.ps1", "exit 0   # .cinder-keep\n")   # (its own uninstall, which CinderInstaller.exe starts first, does nothing here)
        shutil.copy(self.exe, self.app_exe)
        self.registry("put", UNINSTALL, {"DisplayName": "Cinder", "NoModify": 1, "UninstallString": starts})

    def set(self, key, name, value):
        self.registry("put", key, {name: value})

    def values(self, key):
        """{name: value} of a key, None without it."""
        return self.registry("values", key)

    def keys(self, key):
        """Every key below it, parents first; None without it."""
        return self.registry("keys", key)

    def delete(self, key):
        self.registry("delete", key)

    def start(self, command, cwd=None, **env):
        r = subprocess.run(command, env=dict(self.env, **env), capture_output=True, text=True, errors="replace", timeout=120, cwd=cwd or self.top)
        assert r.returncode == 0 and r.stdout.strip(), (r.returncode, r.stdout, r.stderr)
        return r.stdout.strip()

    def steps(self, do, **env):
        """What DO, some of install.ps1's own steps, ends with: "done" or "stopped: ..."."""
        Path(self.top, "steps.ps1").write_text(STEPS, encoding="ascii")
        return self.start(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", os.path.join(self.top, "steps.ps1")],
                          T_DO=do, T_TOP=self.top, **env)

    def finish(self):
        """What the entry starts, from the disk and in a new process: afterwards nothing of the install is there."""
        assert self.start(self.values(UNINSTALL)["UninstallString"]).startswith("+")
        assert self.values(UNINSTALL) is None
        for _ in range(100):   # (the running file goes once its process has ended)
            left = [n for n in ("app", "install.json", "install.ps1", "launcher.json", "CinderInstaller.removing.exe") if os.path.exists(os.path.join(self.home, n))]
            if not left:
                return
            time.sleep(0.2)
        raise AssertionError(why_left(*(os.path.join(self.home, n) for n in left)))


@pytest.fixture
def pc(exe):
    p = Pc(exe)
    yield p
    for more in range(50)[::-1]:   # (Windows lets go of the registry's file a moment after the last program with it has ended)
        try:
            os.remove(p.env["T_HIVE"])
            break
        except PermissionError:
            if not more:
                raise
            time.sleep(0.1)
    for more in range(50)[::-1]:   # (the uninstall's last step may still be taking Cinder's own folder away, in here)
        try:
            shutil.rmtree(raw(p.top))
            break
        except OSError as e:
            if not more:
                raise AssertionError(why_left(e.filename or p.home)) from None
            time.sleep(0.1)


# The helper that deletes the last file, and the uninstaller itself. Only names, ages and times: a command line shows folders.
RUNNING = r"""
$now = Get-Date
foreach ($p in Get-CimInstance Win32_Process) {
    $helper = $p.Name -eq 'powershell.exe' -and $p.ProcessId -ne $PID -and "$($p.CommandLine)" -like '*WaitForExit*CinderInstaller.removing.exe*'
    if (-not $helper -and $p.Name -notlike 'CinderInstaller*' -and $p.Name -ne 'last.exe') { continue }
    $says = if ($helper) { 'the helper' } else { $p.Name }
    $of = if ($helper) { if ("$($p.CommandLine)".Contains($env:T_TOP)) { ' of this test' } else { ' of an earlier test' } } else { '' }
    '{0}{1}: started {2:0.0} s ago, {3:0.0} s of processor time' -f $says, $of, ($now - $p.CreationDate).TotalSeconds, (($p.KernelModeTime + $p.UserModeTime) / 1e7)
}
"""


def running(top):
    try:
        r = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", RUNNING], env=dict(os.environ, T_TOP=top), capture_output=True, text=True, errors="replace", timeout=120)
    except subprocess.TimeoutExpired:
        return ["PowerShell did not say it within 120 s"]
    return r.stdout.splitlines() or ["neither the helper nor the uninstaller" if not r.returncode else "PowerShell could not say it"]


class RmProcess(ctypes.Structure):
    _fields_ = [("pid", ctypes.c_ulong), ("started", ctypes.c_ulong * 2), ("name", ctypes.c_wchar * 256), ("service", ctypes.c_wchar * 64),
                ("kind", ctypes.c_int), ("status", ctypes.c_ulong), ("session", ctypes.c_ulong), ("restartable", ctypes.c_int)]


def holders(path):
    """Who has the file open, from Windows' Restart Manager: it needs no admin rights, and then leaves out what it may not see."""
    assert sys.platform == "win32"
    rm, session, key = ctypes.WinDLL("rstrtmgr"), ctypes.c_ulong(), ctypes.create_unicode_buffer(33)
    code = rm.RmStartSession(ctypes.byref(session), 0, key)
    if code:
        return f"not known (error {code})"
    try:
        found, room, why, list_ = ctypes.c_uint(), ctypes.c_uint(16), ctypes.c_ulong(), (RmProcess * 16)()
        code = rm.RmRegisterResources(session, 1, ctypes.byref(ctypes.c_wchar_p(path)), 0, None, 0, None) or \
            rm.RmGetList(session, ctypes.byref(found), ctypes.byref(room), list_, ctypes.byref(why))
        if code:
            return f"not known (error {code})"
        return ", ".join(re.split(r"[\\/]", p.service or p.name)[-1] for p in list_[:room.value]) or "nobody that Windows names"
    finally:
        rm.RmEndSession(session)


def error_at(path):
    """What Windows says when this file or folder is to be deleted now. It stays: the mark is taken back before the file is closed."""
    assert sys.platform == "win32"
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateFileW.restype = ctypes.c_void_p
    file = ctypes.c_void_p(k.CreateFileW(ctypes.c_wchar_p(raw(path)), 0x10000, 7, None, 3, 0x02200000, None))   # DELETE; a folder too, and the link itself
    if file.value == ctypes.c_void_p(-1).value:
        return f"error {ctypes.get_last_error()} when it is opened"
    try:
        said = [k.SetFileInformationByHandle(file, 4, ctypes.byref(ctypes.c_ubyte(on)), 1) or f"error {ctypes.get_last_error()}" for on in (1, 0)]
        return "yes" if said[0] == 1 else said[0]
    finally:
        k.CloseHandle(file)


def why_left(*paths):
    """What a test that waited in vain for these to go says: what is left, who holds it, and whether it goes later. Without
    any folder of the user's: the log is public."""
    if not paths:
        return "gone just after the time was over"
    at = Path(paths[0].removeprefix(raw("")))
    top = next((str(p) for p in (at, *at.parents) if p.name.startswith("cinder-last-test-")), "")
    if not top:
        return "something is left"
    names = [os.path.relpath(p.removeprefix(raw("")), top) for p in paths]
    say = ["still there: " + ", ".join(names).replace("\\", "/")]
    say += [f"open in, {n}: {holders(os.path.join(top, n))}" for n in names if os.path.isfile(os.path.join(top, n))]

    def deletable():
        return [f"can {n} be deleted: {error_at(os.path.normpath(os.path.join(top, n)))}" for n in left]

    left, began = names, time.monotonic()
    say += deletable()
    say += ["running: " + line for line in running(top)]
    while left and time.monotonic() - began < 40:   # (longer than the helper tries)
        time.sleep(0.2)
        for n in [n for n in left if not os.path.lexists(raw(os.path.normpath(os.path.join(top, n))))]:
            left.remove(n)
            say.append(f"gone by itself {time.monotonic() - began:.0f} s later: {n}")
    if left:
        say += [f"40 s later still running: {line}" for line in running(top)]
        say += deletable()
    return "\n".join(say)


def raw(path):
    """PATH with every name as it is written: without this Windows drops a space or a dot at the end of the last one."""
    return "\\\\?\\" + str(path)


@contextlib.contextmanager
def junction(at, to):
    """A link at AT to the folder TO, both inside the test's own folder. The link only is gone afterwards."""
    import _winapi
    _winapi.CreateJunction(str(to), raw(at))
    try:
        yield
    finally:
        if os.path.lexists(raw(at)):
            os.rmdir(raw(at))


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


def test_a_read_only_last_file_goes_too(pc):
    pc.install(f'"{pc.app_exe}" --uninstall')
    os.chmod(pc.app_exe, stat.S_IREAD)
    pc.finish()


def test_the_helper_goes_on_when_the_uninstaller_has_already_ended(tmp_path):
    """The helper's own command, as it is in installer.cpp, for a process that is gone before the helper starts."""
    cpp = (ROOT / "installer" / "installer.cpp").read_text(encoding="utf-8")
    ended = subprocess.Popen([sys.executable, "-c", ""])
    ended.wait(60)
    last = tmp_path / "last file's.exe"
    last.write_text("x")
    quoted = "'" + str(last).replace("'", "''") + "'"
    start = cpp.index("std::wstring helper = ")
    parts = re.findall(r'L"([^"]*)"|(std::to_wstring|ps_quote)\(', cpp[start:cpp.index(";\n", start)])
    command = "".join(text or {"": "", "std::to_wstring": str(ended.pid), "ps_quote": quoted}[call] for text, call in parts)
    r = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", command], capture_output=True, text=True, errors="replace", timeout=60)
    assert (r.returncode, r.stdout, r.stderr) == (0, "", "") and not last.exists()


def test_the_last_file_goes_although_something_holds_it_for_a_moment(pc):
    """A virus scanner can have the uninstaller's own copy open just when the helper wants to delete it."""
    starts, last = f'"{pc.app_exe}" --uninstall', os.path.join(pc.home, "CinderInstaller.removing.exe")
    for _ in range(5):
        pc.install(starts)
        assert pc.start(starts, T_PURGE="1").startswith("+")
        try:
            held = in_use(last)
        except OSError:      # the helper was faster: once more
            wait_until_gone(last)
            continue
        with held:
            time.sleep(4)
            assert os.path.exists(last)
        break
    else:
        raise AssertionError("the helper was faster five times")
    wait_until_gone(last)


def test_ended_at_any_step_the_entry_finishes_it(pc):
    """Killed before each step that changes something: what Windows' settings start is there and finishes it. Once the
    entry is gone, at most the installer, its script and the copy it runs from are left, and any installer takes them."""
    starts = f'"{pc.app_exe}" --uninstall'
    for n in range(1, 200):
        pc.install(starts)
        for f in ("builds/phoenix-2.0.7/Discord.exe", "updates/0.15.0/staged.json", "settings.json", "themes/a.css"):
            pc.put(f)
        code = subprocess.run(starts, env=dict(pc.env, T_PURGE="1", T_DIE=str(n)), capture_output=True, timeout=120, cwd=pc.top).returncode
        if code == 0:
            break
        assert code == 77, (n, code)
        if pc.values(UNINSTALL):
            assert os.path.isfile(pc.app_exe), n
            assert pc.start(starts, T_PURGE="1").startswith("+"), n
        else:
            assert set(files(pc.home)) <= {"app/CinderInstaller.exe", "install.ps1", "CinderInstaller.removing.exe"}, n
            assert pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1").startswith("+"), n
        wait_until_gone(pc.app_exe, os.path.join(pc.home, "CinderInstaller.removing.exe"))
        assert files(pc.home) == [] and pc.values(UNINSTALL) is None, n
    assert 15 < n < 199


@pytest.mark.parametrize("ours", [True, False])
def test_only_cinders_own_sign_in_entry_goes(pc, ours):
    """An older Cinder's. Another program can have one with that name."""
    run, starts = r"Software\Microsoft\Windows\CurrentVersion\Run", f'"{pc.app_exe}" --uninstall'
    pc.install(starts)
    value = f'"{pc.home}\\app\\Cinder.exe" --watch' if ours else r'"C:\Games\Cinder.exe" --watch'
    # (Run as the program sees it: under its own HKEY_CURRENT_USER, like UNINSTALL)
    pc.set(run, "Cinder", value)
    pc.set(run, "Other", "x")
    assert pc.start(starts).startswith("+")
    assert pc.values(run) == {"Other": "x", **({} if ours else {"Cinder": value})}


SAME, WRITES = "same", 'Discord.exe" --processStart Discord.exe --process-start-args '


@pytest.mark.parametrize("has, own, to, flag, then, new", [     # what Discord's folder has, its own entry, the new app's: a program in Cinder's folder and its flags; then both
    (["Discord.exe", "Update.exe"], None, "builds\\phoenix-2.0.1\\Discord.exe", " --start-inactive", WRITES + '"--start-inactive"', None),
    (["Discord.exe"], None, "app\\Cinder.exe", " -- --start-inactive --start-minimized", WRITES + '"--start-inactive --start-minimized"', None),
    (["Update.exe"], None, "app\\Cinder.exe", "", 'Update.exe" --processStart Discord.exe', None),
    (["Discord.exe"], "theirs", "app\\Cinder.exe", " -- --start-minimized", SAME, None),
    (["Discord.exe"], "ours", "app\\Cinder.exe", " -- --start-minimized", WRITES + '"--start-inactive"', None),
    (["phoenix-2.0.9\\Discord.exe", "phoenix-2.0.10\\Discord.exe"], None, "app\\Cinder.exe", " -- --start-minimized", None, 'phoenix-2.0.10\\Discord.exe" --start-minimized'),
    ([], None, "app\\Cinder.exe", " -- --start-inactive", None, None), ([], "ours", "builds\\phoenix-2.0.1\\DiscordPTB.exe", "", None, None),
    (["Discord.exe"], None, "app\\Cinder.exe", " --start-inactive", None, SAME), ([], None, "app\\Cinder.exe", " -- --start-inactive --other", None, SAME),
    ([], None, "builds\\phoenix-2.0.1\\Discord.exe", " -- --start-inactive", None, SAME), (["Discord.exe"], None, "builds\\phoenix-2.0.1\\Other.exe", "", None, SAME),
    ([], None, "builds\\a\\b\\Discord.exe", "", None, SAME), ([], None, "tools\\Backup.exe", "", None, SAME), ([], None, "ptb\\app\\Cinder.exe", "", None, SAME)])
def test_discords_sign_in_entries_open_the_discord_there_is(pc, has, own, to, flag, then, new):
    """The choice of the switch in Discord's new app moves to the regular Discord's own entry. Without a Discord both go. Any other program stays."""
    run, starts = r"Software\Microsoft\Windows\CurrentVersion\Run", f'"{pc.app_exe}" --uninstall'
    discord = os.path.join(os.path.dirname(pc.home), "Discord")
    for name in has:
        pc.put(os.path.join(discord, name))
    pc.install(starts)
    before = {"Discord (GPUI)": f'"{pc.home}\\{to}"{flag}', "Other": "x"}
    if own:
        before["Discord"] = own if own == "theirs" else f'"{pc.home}\\app\\Cinder.exe" -- --start-inactive'
    for name, value in before.items():
        pc.set(run, name, value)
    assert pc.start(starts).startswith("+")
    after = {"Other": "x"}
    for name, want in (("Discord", then), ("Discord (GPUI)", new)):
        if want:
            after[name] = before[name] if want == SAME else f'"{discord}\\{want}'
    assert pc.values(run) == after


def test_a_new_entry_isnt_made_for_one_that_windows_has_switched_off(pc):
    run, starts = r"Software\Microsoft\Windows\CurrentVersion\Run", f'"{pc.app_exe}" --uninstall'
    pc.put(os.path.join(os.path.dirname(pc.home), "Discord", "Discord.exe"))
    pc.install(starts)
    pc.set(run, "Discord (GPUI)", f'"{pc.app_exe[:-len("CinderInstaller.exe")]}Cinder.exe"')
    pc.set(r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run", "Discord (GPUI)", [3, 0, 0, 0])
    assert pc.start(starts).startswith("+")
    assert not pc.values(run)


def test_a_copy_left_by_an_older_installer_goes(pc):
    """It was ended after it had moved itself: the entry starts nothing. Any installer finishes it, also that copy itself."""
    moved = os.path.join(pc.home, "CinderInstaller.removing.exe")
    for exe in (pc.exe, moved):
        pc.install(f'"{pc.app_exe}" --uninstall')
        os.replace(pc.app_exe, moved)
        assert pc.start(f'"{exe}" --uninstall', T_PURGE="1").startswith("+")
        wait_until_gone(pc.app_exe, moved)
        assert files(pc.home) == [] and pc.values(UNINSTALL) is None


@pytest.mark.parametrize("stuck", [False, True])
def test_a_script_that_does_not_know_what_to_keep_is_not_started(pc, stuck):
    script = os.path.join(pc.home, "install.ps1")
    pc.install(f'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{script}" -Uninstall')
    pc.put("install.ps1", 'Set-Content "$PSScriptRoot\\..\\started.txt" x\nexit 0\n')
    owned = os.path.join(pc.home, "updates", "mine")
    pc.put("install.json", json.dumps({"phoenix_owned": owned}))
    pc.put("updates/mine/files/Discord.exe")
    held = in_use(pc.put("settings.json")) if stuck else None
    assert pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1").startswith("!" if stuck else "+")
    if stuck:   # and the entry doesn't start it either
        held.close()
        assert pc.values(UNINSTALL)["UninstallString"] == f'"{pc.app_exe}" --uninstall'
        assert pc.start(pc.values(UNINSTALL)["UninstallString"], T_PURGE="1").startswith("+")
        wait_until_gone(pc.app_exe, os.path.join(pc.home, "CinderInstaller.removing.exe"))
    assert not os.path.exists(os.path.join(pc.top, "local", "started.txt"))
    assert files(pc.home) == ["updates/mine/.cinder-keep", "updates/mine/files/Discord.exe"]


@pytest.mark.parametrize("record, starts", [({"discord_build": "2.0.9"}, False), ({"skipped": "2.0.9"}, False), (None, False),
                                            ({"mode": "Replace"}, True), ({"takeover": []}, True), ("{\"mode", True)])
def test_the_script_is_started_only_for_an_install_it_made(pc, record, starts):
    """CinderInstaller.exe brings the script too, for its question about a new Discord, and that leaves a record. A marked
    Discord stays, and is named, either way."""
    pc.install(f'"{pc.app_exe}" --uninstall')
    pc.put("install.ps1", 'Set-Content "$PSScriptRoot\\..\\started.txt" x\nexit 0   # .cinder-keep\n')
    os.remove(os.path.join(pc.home, "install.json"))
    if record is not None:
        pc.put("install.json", record if isinstance(record, str) else json.dumps(record))
    pc.put("builds/mine/.cinder-phoenix")
    said = pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1")
    assert said.startswith("+") and said.count(os.path.join(pc.home, "builds", "mine")) == 1, said
    assert os.path.exists(os.path.join(pc.top, "local", "started.txt")) == starts
    assert files(pc.home) == ["builds/mine/.cinder-phoenix"]


def test_a_script_that_cannot_be_read_stops(pc):
    pc.install(f'"{pc.app_exe}" --uninstall')
    before = files(pc.home)
    with locked(os.path.join(pc.home, "install.ps1")):
        said = pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1")
    assert said.startswith("!") and "install.ps1 could not be read" in said, said
    assert files(pc.home) == before
    pc.finish()


@pytest.mark.parametrize("link", ["userplugins", "userplugins/own/linked", "themes/a", "builds/phoenix-9.9.9", "builds/phoenix-2.0.7/x", "updates/0.15.0", "phoenix/phoenix-2.0.9/x", "builds/maps", "builds/gate",
                                  "app.old", "app.setup", "app.setup/_internal/linked"])
def test_only_the_link_goes(pc, link):
    pc.install(f'"{pc.app_exe}" --uninstall')
    theirs = Path(pc.top, "theirs", "deep")
    theirs.mkdir(parents=True)
    (theirs / "a.txt").write_text("mine")
    pc.put("phoenix/.cinder-phoenix")
    at = Path(pc.home, *link.split("/"))
    at.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["cmd", "/c", "mklink", "/J", str(at), str(theirs.parent)], check=True, stdout=subprocess.DEVNULL)
    try:
        said = pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1")
        assert said.startswith("+") and not os.path.lexists(at), said
        assert (theirs / "a.txt").read_text() == "mine" and files(pc.home) == []
    finally:
        if os.path.lexists(at):
            os.rmdir(at)   # the link only


def test_names_in_another_case(pc):
    pc.install(f'"{pc.app_exe}" --uninstall')
    for n in ("UserPlugins/a.js", "THEMES/a.css", "Settings.json", "Phoenix/.cinder-phoenix", "Phoenix/PHOENIX-2.0.9/Discord.exe", "Phoenix/Install-State/phoenix.toml", "Builds/phoenix-2.0.7/x"):
        pc.put(n)
    said = pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1")
    assert said.startswith("+") and "Left in" not in said, said
    assert files(pc.home) == []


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
            "datastore.json.bad-1700000000", "msglog.jsonl", "msglog.jsonl.old", "cindercore.log.1", "vpcore.log.1", "launcher.log.1")
    theirs = ("launcher.json.mine.tmp", "launcher.json.my-notes.tmp", "launcher.json.AB_D4FGH.tmp", "launcher.json.bak", "launcher.json.broken-mine",
              "launcher.json.broken-0", "launcher.json.broken-1000", "update-request.json.mine.taking", ".log-notes.txt", f".log-{hexes}.txt",
              f".log-{hexes}0", "settings.json.bak", "settings.json.mine", "datastore.json.bad-mine", "datastore.json.bad-17000000001",
              "msglog.jsonl.mine", "msglog.jsonl.old.mine", "cindercore.log.user", "cindercore.log.10", "vpcore.log.mine", "vpcore.log.10")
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
        assert sorted(os.listdir(os.path.join(pc.home, "phoenix"))) == sorted([".cinder-phoenix", "phoenix-2.0.9.txt", "phoenix-3.0.0", *folders])
        assert [f for f in folders if os.listdir(os.path.join(pc.home, "phoenix", f)) != ["a.jpg"]] == []
        assert os.listdir(theirs) == ["a.txt"]
    finally:
        if os.path.lexists(link):
            os.rmdir(link)   # the link only


def files(folder):
    return sorted(os.path.join(d, f)[len(raw(folder)) + 1:].replace("\\", "/") for d, _, names in os.walk(raw(folder)) for f in names)


def someone_elses(pc, *names):
    """A folder outside Cinder's, with a file and what else is asked for."""
    theirs = os.path.join(pc.top, "theirs")
    for n in ("a.txt", "deep/b.txt", *names):
        p = Path(theirs, n)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("mine")
    return theirs


@pytest.mark.parametrize("script", [False, True])
@pytest.mark.parametrize("keep", ["", "beside", "behind"])
@pytest.mark.parametrize("name", ["x ", ".. ", "x.", "x"])
def test_a_link_with_a_name_that_windows_shortens(pc, name, keep, script):
    """"x " beside "x", with something to keep in the same tree, or behind the link: only the link goes."""
    pc.install(f'"{pc.app_exe}" --uninstall')
    tree = "builds/phoenix-2.0.7"
    for n in (f"{tree}/{'y' if name == 'x' else 'x'}/a.dll", "phoenix/.cinder-phoenix", *([f"{tree}/keep/.cinder-keep"] if keep == "beside" else [])):
        pc.put(n)
    env = {"T_PURGE": "1"}
    if script:
        pc.put("install.ps1", SCRIPT)
        env.update(T_OWNED=os.path.join(pc.home, "phoenix"))
    theirs = someone_elses(pc, *([".cinder-keep"] if keep == "behind" else []))
    before = files(theirs)
    at = os.path.join(pc.home, *tree.split("/")) + "\\" + name
    with junction(at, theirs):
        said = pc.start(f'"{pc.exe}" --uninstall', **env)
        assert not os.path.exists(os.path.join(pc.top, "local", "script-failed.txt")), Path(pc.top, "local", "script-failed.txt").read_text(errors="replace")
        assert said.startswith("+") and not os.path.lexists(raw(at)), said
        assert files(theirs) == before
        assert files(pc.home) == ([f"{tree}/keep/.cinder-keep"] if keep == "beside" else [])


@pytest.mark.parametrize("script", [False, True])
def test_a_long_path_and_odd_names_go_and_a_kept_one_stays(pc, script):
    pc.install(f'"{pc.app_exe}" --uninstall')
    pc.put("phoenix/.cinder-phoenix")
    env = {"T_PURGE": "1"}
    if script:
        pc.put("install.ps1", SCRIPT)
        env.update(T_OWNED=os.path.join(pc.home, "phoenix"))
    deep = "\\".join(["a" * 60] * 6)
    ours, kept = ["phoenix-2.0.7\\" + deep, "phoenix-2.0.7\\x ", "phoenix-2.0.7\\x"], ["phoenix-2.0.8\\" + deep, "phoenix-2.0.8\\x "]
    for d in ours + kept:
        os.makedirs(raw(os.path.join(pc.home, "builds", d)))
        for f in ("a.dll", *([".cinder-keep"] if d in kept else [])):
            Path(raw(os.path.join(pc.home, "builds", d) + "\\" + f)).write_text("x")
    assert pc.start(f'"{pc.exe}" --uninstall', **env).startswith("+")
    assert not os.path.exists(os.path.join(pc.top, "local", "script-failed.txt"))
    assert files(pc.home) == sorted(f"builds/{d}/{f}".replace("\\", "/") for d in kept for f in ("a.dll", ".cinder-keep"))


@pytest.mark.parametrize("at", [1, 2])
@pytest.mark.parametrize("where", ["builds/phoenix-2.0.7", "builds/phoenix-2.0.7/sub", "app/_internal", "userplugins/own"])
def test_a_folder_that_becomes_a_link_meanwhile_stops_it(pc, where, at):
    """Between the look and the delete. Nothing behind the link goes, and nothing else after it; a second try finishes."""
    starts = f'"{pc.app_exe}" --uninstall'
    pc.install(starts)
    names = [f"{where}/a.txt", f"{where}/deep/b.txt"]
    for n in names:
        pc.put(n)
    if where.startswith("app/"):
        pc.put("app/cinder-files.txt", "".join(n[4:] + "\n" for n in names))
    theirs = someone_elses(pc)
    folder, aside = os.path.join(pc.home, *where.split("/")), os.path.join(pc.top, "aside")
    try:
        said = pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1", T_SWAP=folder, T_TO=theirs, T_ASIDE=aside, T_AT=str(at))
        assert files(theirs) == ["a.txt", "deep/b.txt"]
        if not os.path.lexists(aside):   # (it is only opened once: then there is no second look)
            assert at == 2 and said.startswith("+"), said
            return
        assert said.startswith("!") and "changed by something else" in said and folder in said, said
        assert files(aside) == ["a.txt", "deep/b.txt"]
        # (builds goes first, so then everything after it is still there)
        assert {"install.json", "install.ps1", *(["launcher.json"] if where.startswith("builds") else [])} <= set(files(pc.home)), files(pc.home)
        assert os.path.exists(pc.app_exe) and pc.values(UNINSTALL)["UninstallString"] == starts
    finally:
        if os.path.lexists(aside) and os.path.lexists(folder):
            os.rmdir(folder)   # the link only
    pc.finish()
    assert files(theirs) == ["a.txt", "deep/b.txt"]


@pytest.mark.parametrize("where", ["", "builds", "builds/phoenix-2.0.7", "builds/phoenix-2.0.7/sub", "app"])
def test_nobody_can_swap_a_folder_that_is_being_emptied(pc, where):
    pc.install(f'"{pc.app_exe}" --uninstall')
    for n in ("builds/phoenix-2.0.7/sub/a.dll", "builds/phoenix-2.0.7/z.dll"):
        pc.put(n)
    said = pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1", T_HELD=os.path.join(pc.home, *filter(None, where.split("/"))), T_ASIDE=os.path.join(pc.top, "aside"))
    assert said.startswith("+") and said.endswith("[refused]"), said
    assert not os.path.exists(os.path.join(pc.top, "aside")) and files(pc.home) == []


@pytest.mark.parametrize("script", [False, True])
@pytest.mark.parametrize("known", ["", "Documents", "above"])
@pytest.mark.parametrize("cinder", [False, True])
def test_cinders_folder_is_a_link(pc, cinder, known, script):
    """To a folder of Cinder's own on another drive: it is emptied, and the link stays. To anywhere else: only the link goes. The Discord
    that Cinder downloaded stays then, and is named: the question before it doesn't name one behind a link (kept.h goes)."""
    there = os.path.join(pc.top, {"": "D", "Documents": r"known\fdd39ad0", "above": "known"}[known])
    os.makedirs(os.path.join(there, "fdd39ad0") if known == "above" else there)
    os.makedirs(os.path.dirname(pc.home))
    Path(there, "notes.txt").write_text("mine")
    with junction(pc.home, there):
        if cinder:
            pc.install(f'"{pc.app_exe}" --uninstall')
            pc.put("settings.json")
            pc.put("builds/phoenix-2.0.7/Discord.exe")
        else:
            pc.set(UNINSTALL, "UninstallString", f'"{pc.app_exe}" --uninstall')
            for n in ("themes/a.css", "install.json", "settings.json"):
                pc.put(n)
        env = {"T_PURGE": "1"}
        if script:
            pc.put("phoenix/.cinder-phoenix")
            pc.put("install.ps1", SCRIPT)
            env.update(T_OWNED=os.path.join(pc.home, "phoenix"))
        before = files(there)
        said = pc.start(f'"{pc.exe}" --uninstall', **env)
        assert not os.path.exists(os.path.join(pc.top, "local", "script-failed.txt")), Path(pc.top, "local", "script-failed.txt").read_text(errors="replace")
        assert said.startswith("+") and pc.values(UNINSTALL) is None, said
        if cinder and not known:
            assert os.path.lexists(pc.home) and files(there) == ["notes.txt", *(["phoenix/.cinder-phoenix"] if script else [])], said
            assert ("Discord's app stays in:\n" + os.path.join(pc.home, "phoenix") in said) == script, said
        else:
            assert not os.path.lexists(pc.home) and files(there) == before and os.path.realpath(there) in said, said


def tree(folder, *names):
    for n in names:
        p = Path(folder, n)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("x")
    return str(folder)


@pytest.mark.parametrize("script", [False, True])
@pytest.mark.parametrize("left, fits", [([], True), (["settings.json", "themes/a.css"], True), (["settings.json", "vpcore.log", "notes.txt"], True),
                                        (["settings.json", "notes.txt"], False), (["themes/a.css", "photos/a.jpg"], False)])
def test_an_install_into_a_linked_folder(pc, left, fits, script):
    """Where an uninstall has left the settings: yes. Where somebody else's things are: nothing is changed."""
    there = tree(os.path.join(pc.top, "D"), *left)
    os.makedirs(there, exist_ok=True)
    tree(os.path.dirname(pc.home), "Discord/phoenix-2.0.9/Discord.exe")   # (without one an install stops before it unpacks)
    with junction(pc.home, there):
        said = pc.steps("Linked-Elsewhere -Install") if script else pc.start(f'"{pc.exe}" install')
        assert said.startswith(("done" if script else "!Install failed: Cinder files are missing") if fits else ("stopped: " if script else "!")), said
        assert ("is a link to" in said and "Nothing was changed" in said) != fits, said
        assert files(there) == sorted(left)


@pytest.mark.parametrize("script", [False, True])
def test_uninstalled_and_installed_again_in_a_linked_folder(pc, script):
    there = os.path.join(pc.top, "D")
    os.makedirs(there)
    tree(os.path.dirname(pc.home), "Discord/phoenix-2.0.9/Discord.exe")   # (without one an install stops before it unpacks)
    with junction(pc.home, there):
        pc.install(f'"{pc.app_exe}" --uninstall')
        for n in ("settings.json", "launcher.log", "userplugins/a.js"):
            pc.put(n)
        assert pc.start(f'"{pc.exe}" --uninstall').startswith("+")
        assert files(there) == ["launcher.log", "settings.json", "userplugins/a.js"]
        said = pc.steps("Linked-Elsewhere -Install") if script else pc.start(f'"{pc.exe}" install')
        assert said == "done" if script else said.startswith("!Install failed: Cinder files are missing"), said


@pytest.mark.parametrize("at", [1, 2, 3, 4])
def test_cinders_link_leads_somewhere_else_meanwhile(pc, at):
    """Cinder's folder is a link, and somebody lets it lead to another folder while the uninstall runs."""
    there, theirs, aside = os.path.join(pc.top, "D"), someone_elses(pc, "settings.json", "builds/phoenix-2.0.7/a.dll", "themes/a.css"), os.path.join(pc.top, "aside")
    os.makedirs(there)
    os.makedirs(os.path.dirname(pc.home))
    before = files(theirs)
    with junction(pc.home, there):
        pc.install(f'"{pc.app_exe}" --uninstall')
        os.remove(os.path.join(pc.home, "install.ps1"))
        for n in ("settings.json", "builds/phoenix-2.0.7/a.dll", "themes/a.css"):
            pc.put(n)
        try:
            pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1", T_SWAP=pc.home, T_TO=theirs, T_ASIDE=aside, T_AT=str(at))
            assert files(theirs) == before
        finally:
            if os.path.lexists(aside):
                os.rmdir(aside)   # the link only


@pytest.mark.parametrize("linked", [False, True])
def test_the_script_deletes_only_in_the_folder_it_looked_at(pc, linked):
    """Another folder is in the place of Cinder's after the look: nothing in either goes, and nothing more in that run. The
    next run in the same PowerShell window starts afresh."""
    there, theirs = os.path.join(pc.top, "D"), someone_elses(pc, "settings.json", "builds/phoenix-2.0.7/a.dll", "launcher.json", "themes/a.css")
    before = files(theirs)
    names = ["app/Cinder.exe", "builds/phoenix-2.0.7/a.dll", "launcher.json", "settings.json", "themes/a.css"]
    tree(there if linked else pc.home, *names)
    os.makedirs(os.path.dirname(pc.home), exist_ok=True)
    swap = "Link $script:CinderHome $env:T_THEIRS" if linked else "Move-Item -LiteralPath $script:CinderHome $env:T_THERE; Link $script:CinderHome $env:T_THEIRS"
    again = "Link $script:CinderHome $env:T_THERE" if linked else "[IO.Directory]::Delete($script:CinderHome); Move-Item -LiteralPath $env:T_THERE $script:CinderHome"
    first = ("Link $script:CinderHome $env:T_THERE; " if linked else "") + "$Purge = $true; if (Linked-Elsewhere) { throw 'not ours' }; " + swap + "; $why = ''; try { Remove-Cinder } catch { $why = \"$_\" }; "
    env, stopped = {"T_THERE": there, "T_THEIRS": theirs}, re.compile(r"stopped: .+\\Cinder was changed by something else")
    try:
        assert stopped.match(pc.steps(first + "throw $why", **env))
        assert files(theirs) == before and files(there) == names
        os.rmdir(pc.home)   # the link only
        if not linked:
            os.rename(there, pc.home)
        assert stopped.match(pc.steps(first + again + "; Remove-Cinder", **env))
        assert files(theirs) == before and files(there if linked else pc.home) == names
        if linked:
            os.rmdir(pc.home)
        assert pc.steps(first + again + "; Start-Remover; if (Linked-Elsewhere) { throw 'not ours' }; Remove-Cinder", **env) == "done"
        assert files(theirs) == before and files(there if linked else pc.home) == []
    finally:
        if os.path.lexists(pc.home) and os.path.realpath(pc.home) != os.path.abspath(pc.home) and linked:
            os.rmdir(pc.home)   # the link only


def test_the_script_is_started_in_app(pc):
    """As Cinder.exe starts it for the question about a new Discord: app is its own current folder too, and still goes."""
    tree(pc.home, "app/Cinder.exe", "app/CinderInstaller.exe", "app/_internal/a.dll", "app/cinder-files.txt", "launcher.json", "check.lock", "settings.json")
    pc.put("app/cinder-files.txt", "_internal/a.dll\n")
    assert pc.steps("Remove-Cinder", cwd=os.path.join(pc.home, "app")) == "done"
    assert files(pc.home) == ["settings.json"] and not os.path.exists(os.path.join(pc.home, "app"))


def test_a_relative_dir_is_powershells(pc):
    """The folder of the process is another one, with the same names in it."""
    names = [".cinder-phoenix", "mine.txt", "phoenix-2.0.9/Discord.exe"]
    ours, other = (tree(os.path.join(pc.top, d, "own"), *names) for d in ("shell", "process"))
    pc.put("install.json", json.dumps({"phoenix_owned": "own"}))
    here = "Set-Location -LiteralPath \"$env:T_TOP\\shell\"; [Environment]::CurrentDirectory = \"$env:T_TOP\\process\"; "
    said = pc.steps(here + "Remove-Ours 'own\\phoenix-2.0.9' 'own'")
    assert said.startswith("stopped: own is not a full path"), said
    assert files(ours) == files(other) == names
    assert pc.steps(here + "Detect-System; if ($script:Record['phoenix_owned'] -ne \"$env:T_TOP\\shell\\own\") { throw $script:Record['phoenix_owned'] }; Remove-OwnedPhoenix $script:Record['phoenix_owned']") == "done"
    assert files(ours) == [".cinder-phoenix", "mine.txt"] and files(other) == names


# (as Complete-Install does it, without the first build between the two)
# (the end as in Complete-Install: the mark of an install that isn't finished goes first, then the old copy)
PUT_APP = "Put-App 'x' \"$env:T_TOP\\new.dll\" \"$env:T_TOP\\new.ps1\"; [IO.File]::Delete((Raw-Path \"$script:AppDir\\$CinderUnfinished\")); if ($script:OldApp) { Clear-OldCopy $script:OldApp }"


def new_app(pc):
    tree(os.path.join(pc.top, "stage"), "Cinder.exe", "_internal/a.dll")
    Path(pc.top, "stage", "Cinder.exe").write_text("new")
    tree(pc.top, "new.dll", "new.ps1")


@pytest.mark.parametrize("where", ["", "app.old", "app.new", "app.prev", "app.old/deep", "app.new/deep", "app/deep"])
def test_an_install_deletes_nothing_behind_a_link(pc, where):
    """A link in app or app.old is no file of Cinder's: the link itself is in kept-files afterwards."""
    new_app(pc)
    for n in ("app/Cinder.exe", "app.old/Cinder.exe", "app.new/Cinder.exe", "app.prev/Cinder.exe", "update.json"):
        if not where or not n.startswith(where + "/"):
            pc.put(n)
    theirs = someone_elses(pc, ".cinder-phoenix", ".cinder-keep")
    before = files(theirs)
    at = os.path.join(pc.home, *where.split("/")) if where else os.path.join(pc.top, "link")
    with junction(at, theirs):
        said = pc.steps(PUT_APP)
        assert said == "done" and files(theirs) == before, said
        if where in ("app.old/deep", "app/deep"):
            day, = os.listdir(os.path.join(pc.home, "kept-files"))
            assert os.listdir(os.path.join(pc.home, "kept-files", day)) == ["deep"]
            link = os.path.join(pc.home, "kept-files", day, "deep")
            assert os.path.isjunction(link) and os.path.samefile(link, theirs)
            os.rmdir(link)   # (the link only)
            assert files(theirs) == before
        assert files(pc.home) == ["app/Cinder.exe", "app/_internal/a.dll", "app/cindercore.dll", "app/version.txt", "install.ps1"]
        assert Path(pc.home, "app", "Cinder.exe").read_text() == "new"


@pytest.mark.parametrize("where", ["app.old", "app.new"])
def test_an_install_puts_nothing_into_a_folder_that_stays(pc, where):
    """A copy of Discord's app is in it, so it isn't deleted: the install stops, and the installed Cinder is as it was."""
    new_app(pc)
    theirs = [f"{where}/own/{n}" for n in ("files/Discord.exe", "install-state/phoenix.toml", "mine.txt")]
    for n in ["app/Cinder.exe", *theirs]:
        pc.put(n)
    said = pc.steps(PUT_APP)
    assert said.startswith("stopped: ") and f"may be, in {os.path.join(pc.home, where)} or a folder in there" in said and "was not changed" in said, said
    assert [n for n in ["app/Cinder.exe", *theirs] if n not in files(pc.home)] == []
    assert Path(pc.home, "app", "Cinder.exe").read_text() == "x" and not os.path.exists(os.path.join(pc.home, where, "app.new"))


@pytest.mark.parametrize("listed", [True, False])
def test_an_install_keeps_what_is_not_cinders_in_app(pc, listed):
    new_app(pc)
    for d in ("app", "app.prev"):
        for n in ("Cinder.exe", "_internal/old.dll", "_internal/mine.txt", "notes/a.txt"):
            pc.put(f"{d}/{n}", f"{d}/{n}")
        if listed:
            pc.put(f"{d}/cinder-files.txt", "Cinder.exe\n_internal/old.dll\n")
    said = pc.steps(PUT_APP)
    assert said == "done", said
    kept = os.path.join(pc.home, "kept-files")
    assert len(os.listdir(kept)) == 2
    for d in os.listdir(kept):
        assert files(os.path.join(kept, d)) == ["_internal/mine.txt", *([] if listed else ["_internal/old.dll"]), "notes/a.txt"]
    assert {Path(kept, d, "notes", "a.txt").read_text() for d in os.listdir(kept)} == {"app/notes/a.txt", "app.prev/notes/a.txt"}
    assert [n for n in files(pc.home) if not n.startswith("kept-files/")] == ["app/Cinder.exe", "app/_internal/a.dll", "app/cindercore.dll", "app/version.txt", "install.ps1"]


@pytest.mark.parametrize("script", [False, True])
@pytest.mark.parametrize("what, said, kept", [
    ("listed", "done", ["_internal/mine.txt"]), ("no list", "done", ["_internal/mine.txt", "_internal/old.dll"]), ("only Cinder's", "done", None),
    ("not readable", "done", ["Cinder.exe", "_internal/mine.txt", "_internal/old.dll", "cinder-files.txt/x"]), ("in use", "stays", None), ("a Discord", "stays", None)])
def test_an_old_copy_of_app_makes_room(pc, what, said, kept, script):
    """CinderInstaller.exe and install.ps1 the same: Cinder's files go, the rest is in kept-files afterwards, or stays where it was."""
    for n in ("Cinder.exe", "_internal/old.dll", *(["_internal/mine.txt"] if what != "only Cinder's" else [])):
        pc.put("app.old/" + n)
    if what == "not readable":
        pc.put("app.old/cinder-files.txt/x")   # (a folder of that name)
    elif what != "no list":
        pc.put("app.old/cinder-files.txt", "Cinder.exe\n_internal/old.dll\n")
    if what == "a Discord":
        tree(os.path.join(pc.home, "app.old", "mine"), "phoenix-2.0.9/Discord.exe", ".cinder-phoenix")
    before = files(pc.home)
    with open(os.path.join(pc.home, "app.old", "Cinder.exe")) if what == "in use" else contextlib.nullcontext():
        got = pc.steps("Set-Aside \"$script:CinderHome\\app.old\"") if script else pc.start(f'"{pc.exe}" aside')
    assert got.startswith("done") if said == "done" else got.startswith("stopped: " if script else "stays"), got
    if what == "a Discord":
        assert files(pc.home) == before
    elif said == "stays":
        assert os.path.exists(os.path.join(pc.home, "app.old", "_internal", "mine.txt")) and not os.path.exists(os.path.join(pc.home, "kept-files"))
    elif kept is None:
        assert files(pc.home) == [] and not os.path.exists(os.path.join(pc.home, "app.old"))
    else:
        day, = os.listdir(os.path.join(pc.home, "kept-files"))
        assert re.fullmatch(r"\d{4}-\d\d-\d\d", day) and files(os.path.join(pc.home, "kept-files", day)) == kept
        assert not os.path.exists(os.path.join(pc.home, "app.old"))


KEPT_LINES = "; throw ('said ' + ((Kept-Lines) -join ' '))"


def test_a_repair_while_a_file_of_ones_own_in_app_is_open(pc):
    """Windows moves no folder with an open file in it: nothing changes, and the message says which folder. Closed: it works."""
    new_app(pc)
    pc.put("app/Cinder.exe", "old")
    mine = pc.put("app/mine.txt", "mine")
    pc.put("app/cinder-files.txt", "Cinder.exe\n")
    pc.put("app/_internal/old.dll")
    before = {n: Path(pc.home, n).read_bytes() for n in files(pc.home)}
    with open(mine):
        said = pc.steps(PUT_APP)
        assert said.startswith("stopped: ") and "Close programs that use a file in it" in said and f"a program has {mine} open" in said, said
        assert {n: Path(pc.home, n).read_bytes() for n in files(pc.home)} == before and sorted(os.listdir(pc.home)) == ["app"]
    os.remove(os.path.join(pc.home, "app", "_internal", "old.dll"))
    said = pc.steps(PUT_APP + KEPT_LINES)
    day, = os.listdir(os.path.join(pc.home, "kept-files"))
    assert os.path.join("kept-files", day) in said and "still in" not in said, said
    assert Path(pc.home, "kept-files", day, "mine.txt").read_text() == "mine" and Path(pc.home, "app", "Cinder.exe").read_text() == "new"


def test_a_repair_after_a_move_that_stopped_halfway(pc):
    """As an older install.ps1 left it: some of app is in app.old, with Cinder.exe. An install brings it together and loses nothing."""
    new_app(pc)
    for n in ("app.old/Cinder.exe", "app.old/a mine.txt", "app.old/_internal/old.dll", "app/_internal/mine.txt", "app/z mine.txt"):
        pc.put(n, n)
    pc.put("app/cinder-files.txt", "Cinder.exe\n_internal/old.dll\n")
    said = pc.steps("App-Leftovers")
    assert said == "done" and files(pc.home) == ["app/Cinder.exe", "app/_internal/mine.txt", "app/_internal/old.dll", "app/a mine.txt", "app/cinder-files.txt", "app/z mine.txt"], said
    assert os.listdir(pc.home) == ["app"]
    said = pc.steps(PUT_APP)
    day, = os.listdir(os.path.join(pc.home, "kept-files"))
    assert said == "done" and files(os.path.join(pc.home, "kept-files", day)) == ["_internal/mine.txt", "a mine.txt", "z mine.txt"], said
    assert Path(pc.home, "app", "Cinder.exe").read_text() == "new"


@pytest.mark.parametrize("script", [False, True])
def test_a_repair_while_a_file_of_ones_own_in_an_older_copy_is_open(pc, script):
    """app.prev, which nothing waits for: the install goes on and says where the file still is. The next one moves it."""
    new_app(pc)
    Path(pc.top, "stage", "cinder-files.txt").write_text("Cinder.exe\n_internal/a.dll\n")   # (a release has it: else its files count as somebody's in the next install)
    pc.put("app/Cinder.exe", "old")
    pc.put("app.prev/Cinder.exe", "older")
    mine = pc.put("app.prev/mine.txt", "mine")
    run = (lambda: pc.steps(PUT_APP + KEPT_LINES)) if script else (lambda: pc.start(f'"{pc.exe}" after'))
    with open(mine):
        said = run()
        assert "Some files of yours are still in" in said and "app.prev" in said and Path(mine).read_text() == "mine", said
        assert not script or Path(pc.home, "app", "Cinder.exe").read_text() == "new"
    said = run()
    day, = os.listdir(os.path.join(pc.home, "kept-files"))
    assert "still in" not in said and os.path.join("kept-files", day) in said, said
    assert files(os.path.join(pc.home, "kept-files", day)) == ["mine.txt"] and not os.path.exists(os.path.join(pc.home, "app.prev"))


@pytest.mark.parametrize("script", [False, True])
@pytest.mark.parametrize("what", ["Cinder's", "with a file of one's own", "a Discord in it", "a link"])
def test_a_repair_cleans_up_the_second_copy(pc, script, what):
    """app.new-2, which launcher/updater.py copy_back leaves when the power goes."""
    new_app(pc)
    pc.put("app/Cinder.exe", "old")
    at = os.path.join(pc.home, "app.new-2")
    run = (lambda: pc.steps(PUT_APP + KEPT_LINES)) if script else (lambda: pc.start(f'"{pc.exe}" after'))
    if what == "a link":
        theirs = someone_elses(pc, "Cinder.exe", "a.txt")
        before = files(theirs)
        with junction(at, theirs):
            run()
            assert files(theirs) == before and not os.path.lexists(at)
        return
    pc.put("app.new-2/_internal/a.dll")
    pc.put("app.new-2/cinder-files.txt", "_internal/a.dll\n_internal/b.dll\n")
    if what == "a Discord in it":
        pc.put("app.new-2/mine/.cinder-phoenix")
    elif what != "Cinder's":
        pc.put("app.new-2/mine.txt", "mine")
    before = files(at)
    said = run()
    if what == "a Discord in it":
        assert files(at) == before and "app.new-2" in said, said
        return
    assert not os.path.exists(at), said
    kept = os.path.join(pc.home, "kept-files")
    assert files(kept) == ([] if what == "Cinder's" else [os.listdir(kept)[0] + "/mine.txt"])


@pytest.mark.parametrize("script", [False, True])
def test_two_repairs_with_a_link_called_kept_files(pc, script):
    """Nothing goes through the link. The first repair works and says where the file still is, the second one says what is wrong."""
    new_app(pc)
    pc.put("app/Cinder.exe", "old")
    mine = pc.put("app.old/mine.txt" if not script else "app/mine.txt", "mine")
    theirs = someone_elses(pc, "a.txt")
    before = files(theirs)
    with junction(os.path.join(pc.home, "kept-files"), theirs):
        first = pc.steps(PUT_APP + KEPT_LINES) if script else pc.start(f'"{pc.exe}" after')
        assert "Some files of yours are still in" in first and "app.old" in first and files(theirs) == before, first
        second = pc.steps(PUT_APP) if script else pc.start(f'"{pc.exe}" aside')
        assert second.startswith("stopped: " if script else "stays") and "kept-files is a link or a file" in second, second
        assert files(theirs) == before and Path(pc.home, "app.old", "mine.txt").read_text() == "mine"
        assert not script or Path(pc.home, "app", "Cinder.exe").read_text() == "new"
    assert mine


def test_an_install_into_somebody_elses_folder_stops_first(pc):
    new_app(pc)
    theirs = someone_elses(pc, "app.old/a.txt", "app.new/a.txt", "app/a.txt")
    before = files(theirs)
    os.makedirs(os.path.dirname(pc.home))
    with junction(pc.home, theirs):
        said = pc.steps(PUT_APP)
        assert said.startswith("stopped: ") and "is a link to" in said and files(theirs) == before, said


@pytest.mark.parametrize("stays", [False, True])
def test_the_scripts_new_discord(pc, stays):
    """Into the folder it made: older builds go, one in use can stay, of a link only the link goes. A build of the same
    version that isn't deleted stops it: the new one doesn't end up in there."""
    import io, tarfile
    own = tree(os.path.join(pc.top, "own"), ".cinder-phoenix", "mine.txt", "phoenix-2.0.8/Discord.exe", "phoenix-2.0.7/Discord.exe", "phoenix-2.0.6/Discord.exe")
    theirs = someone_elses(pc, "Discord.exe", ".cinder-phoenix")
    before = files(theirs)
    with tarfile.open(os.path.join(pc.top, "new.distro"), "w") as t:
        info = tarfile.TarInfo("files/Discord.exe")
        info.size = 3
        t.addfile(info, io.BytesIO(b"new"))
    os.mkdir(os.path.join(pc.top, "work"))
    do = "$script:AppExe = 'Discord.exe'; $script:OwnDir = \"$env:T_TOP\\own\"; $script:PickPhx = [pscustomobject]@{ Version = '2.0.10'; Channel = 'stable' }; Install-Phoenix \"$env:T_TOP\\new.distro\""
    if stays:
        tree(own, "phoenix-2.0.10/.cinder-keep", "phoenix-2.0.10/mine.txt")
        said = pc.steps(do)
        assert said.startswith("stopped: ") and "phoenix-2.0.10 is still there" in said, said
        assert files(os.path.join(own, "phoenix-2.0.10")) == [".cinder-keep", "mine.txt"] and os.path.exists(os.path.join(own, "phoenix-2.0.8"))
        return
    with junction(os.path.join(own, "phoenix-2.0.10"), theirs), junction(os.path.join(own, "phoenix-2.0.9"), theirs), \
            junction(os.path.join(own, "phoenix-2.0.8", "deep"), theirs), in_use(os.path.join(own, "phoenix-2.0.7", "Discord.exe")):
        assert pc.steps(do) == "done"
        assert files(theirs) == before
        assert files(own) == [".cinder-phoenix", "install-state/phoenix.toml", "mine.txt", "phoenix-2.0.10/Discord.exe", "phoenix-2.0.7/Discord.exe"]
        assert Path(own, "phoenix-2.0.10", "Discord.exe").read_text() == "new"
        shutil.rmtree(os.path.join(own, "phoenix-2.0.10"))   # (the test's own new build, so that junction() finds nothing there)


@pytest.mark.parametrize("script", [False, True])
@pytest.mark.parametrize("symbolic", [False, True])
@pytest.mark.parametrize("where", ["userplugins/mine", "userplugins/a/b/mine", "themes/mine", "builds/phoenix-2.0.7/mine", "updates/0.15.0/mine", "app.setup/_internal/linked"])
def test_a_link_to_a_folder_that_has_everything_to_keep(pc, where, symbolic, script):
    """As a plugin developer has one in userplugins. Whatever is behind it, a copy of Discord's app too: only the link goes."""
    pc.install(f'"{pc.app_exe}" --uninstall')
    theirs = someone_elses(pc, ".cinder-phoenix", ".cinder-keep", "install-state/phoenix.toml", "phoenix-2.0.9/Discord.exe")
    before, at = files(theirs), os.path.join(pc.home, *where.split("/"))
    pc.put(where + ".txt")
    if symbolic:
        try:
            os.symlink(theirs, at, target_is_directory=True)
        except OSError:
            pytest.skip("this account can't make a symbolic link")
    with contextlib.nullcontext() if symbolic else junction(at, theirs):
        try:
            said = pc.steps("$Purge = $true; Remove-Cinder; if ($script:KeptPhoenix) { throw \"kept $script:KeptPhoenix\" }") if script else pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1")
            assert said == "done" if script else said.startswith("+") and "stays in" not in said, said
            assert not os.path.lexists(at) and files(theirs) == before
            assert [n for n in files(pc.home) if n not in ("install.json", "install.ps1")] == []
        finally:
            if os.path.lexists(at):
                os.rmdir(at)   # the link only


@pytest.mark.parametrize("script", [False, True])
def test_a_file_with_a_second_name_somewhere_else(pc, script):
    """A hard link: Cinder's name of the file goes, the other one is there with the same content, and read-only as before."""
    pc.install(f'"{pc.app_exe}" --uninstall')
    theirs = Path(someone_elses(pc))
    names = {"a.txt": "userplugins/a.js", "deep/b.txt": "builds/phoenix-2.0.7/b.dll"}
    os.chmod(theirs / "deep" / "b.txt", stat.S_IREAD)
    for mine, at in names.items():
        p = Path(pc.home, at)
        p.parent.mkdir(parents=True, exist_ok=True)
        os.link(theirs / mine, p)
    try:
        said = pc.steps("$Purge = $true; Remove-Cinder") if script else pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1")
        assert said == "done" if script else said.startswith("+"), said
        assert [n for n in names.values() if os.path.lexists(os.path.join(pc.home, n))] == []
        assert files(theirs) == ["a.txt", "deep/b.txt"] and {(theirs / n).read_text() for n in names} == {"mine"}
        assert not os.stat(theirs / "deep" / "b.txt").st_mode & stat.S_IWRITE
    finally:
        os.chmod(theirs / "deep" / "b.txt", stat.S_IREAD | stat.S_IWRITE)


def test_the_copy_is_not_written_through_a_link(pc):
    pc.install(f'"{pc.app_exe}" --uninstall')
    theirs = os.path.join(someone_elses(pc), "a.txt")
    try:
        os.symlink(theirs, os.path.join(pc.home, "CinderInstaller.removing.exe.new"))
    except OSError:
        pytest.skip("this account can't make a link to a file")
    assert pc.start(f'"{pc.app_exe}" --uninstall', T_PURGE="1").startswith("+")
    wait_until_gone(pc.app_exe, os.path.join(pc.home, "CinderInstaller.removing.exe"))
    assert Path(theirs).read_text() == "mine" and files(pc.home) == []


def test_only_the_last_files_are_left_and_the_button_is_on(pc):
    """And it is off again once this window has uninstalled, although its own file is still there until it closes."""
    assert pc.start(f'"{pc.exe}" button') == "off"
    for n in ("install.ps1", "CinderInstaller.removing.exe", "app/CinderInstaller.exe"):
        p = pc.put(n)
        assert pc.start(f'"{pc.exe}" button') == "on", n
        os.remove(p)
    pc.install(f'"{pc.app_exe}" --uninstall')
    assert pc.start(f'"{pc.app_exe}" twice') == "off, and a copy for the next install"


@pytest.mark.parametrize("stuck", [False, True])
@pytest.mark.parametrize("where", ["builds/custom/Phoenix", "app/Phoenix", "phoenix"])
def test_the_scripts_uninstall_and_then_this_one(pc, where, stuck):
    """The download goes when the question names it, but not a file of the user in there. This one runs right after the script, and once
    more in a new process when something was in use."""
    pc.install(f'"{pc.app_exe}" --uninstall')
    pc.put("install.ps1", SCRIPT)
    for n in ("phoenix-2.0.9/Discord.exe", "install-state/phoenix.toml", ".cinder-phoenix", "mine.txt", "my films/a.mkv"):
        pc.put(f"{where}/{n}")
    pc.put("builds/phoenix-2.0.7/Discord.exe")
    env = {"T_PURGE": "1", "T_OWNED": os.path.join(pc.home, *where.split("/"))}
    held = in_use(pc.put("settings.json")) if stuck else None
    said = pc.start(f'"{pc.exe}" --uninstall', **env)
    assert not os.path.exists(os.path.join(pc.top, "local", "script-failed.txt")), Path(pc.top, "local", "script-failed.txt").read_text(errors="replace")
    assert said.startswith("!" if stuck else "+"), said
    # (only the one in Cinder's own phoenix folder goes, which the question names)
    gone = ("phoenix-2.0.9/Discord.exe", "install-state/phoenix.toml") if where == "phoenix" else ()
    want = sorted(f"{where}/{n}" for n in ("phoenix-2.0.9/Discord.exe", "install-state/phoenix.toml", ".cinder-phoenix", "mine.txt", "my films/a.mkv") if n not in gone)
    if stuck:
        assert [n for n in want if n not in files(pc.home)] == []
        held.close()
        assert pc.start(pc.values(UNINSTALL)["UninstallString"], T_PURGE="1").startswith("+")
        wait_until_gone(pc.app_exe, os.path.join(pc.home, "CinderInstaller.removing.exe"))
    assert files(pc.home) == want


@pytest.mark.parametrize("purge", [False, True])
@pytest.mark.parametrize("script", [True, False])
@pytest.mark.parametrize("where", ["updates/only in the record", "updates/1.2.3", "builds/linked", "app/x", "app.new/x", "userplugins/a long name", "phoenix"])
def test_a_download_that_only_the_record_knows_stays(pc, where, script, purge):
    """No marker, no state, no build. The script takes the record away, then this one goes on, and once more in a new
    process: the user's files are there every time."""
    pc.install(f'"{pc.app_exe}" --uninstall')
    owned = os.path.join(pc.home, *where.split("/"))
    pc.put("install.json", json.dumps({"mode": "Alongside", "phoenix_owned": owned.upper() + "\\"}))
    if script:
        pc.put("install.ps1", SCRIPT)
    theirs = [f"{where}/{n}" for n in ("files/Discord.exe", "mine.txt")]
    for n in [*theirs, "builds/phoenix-2.0.7/Discord.exe", "updates/0.15.0/staged.json"]:
        pc.put(n)
    env = {"T_OWNED": owned, **({"T_PURGE": "1"} if purge else {})}
    want = sorted([*theirs, where + "/.cinder-keep"])
    for again in range(3):
        said = pc.start(f'"{pc.exe}" --uninstall', **env)
        assert not os.path.exists(os.path.join(pc.top, "local", "script-failed.txt")), Path(pc.top, "local", "script-failed.txt").read_text(errors="replace")
        assert said.startswith("+"), said
        assert files(pc.home) == want, again
        assert not os.path.exists(os.path.join(pc.home, "install.json"))


@pytest.mark.parametrize("record", ["", "{", "[]", '{"phoenix_owned": null}', '{"phoenix_owned": "nowhere"}', '{"phoenix_owned": "C:\\\\cut of'])
def test_what_has_no_name_of_cinders_stays_whatever_the_record_says(pc, record):
    pc.install(f'"{pc.app_exe}" --uninstall')
    pc.put("install.json", record)
    theirs = ["updates/my notes/a.txt", "updates/a.txt", "builds/photos/a.jpg", "builds/phoenix-2.0.7.bak/a.jpg",
              *(f"{d}/{n}" for d in ("app", "app.prev", "app.new", "app.new-2", "app.setup", "app.old", "app.failed") for n in ("mine/a.txt", "a.txt"))]
    for n in [*theirs, "builds/phoenix-2.0.7/Discord.exe", "updates/.new-0.15.0/files/x", "app.prev/_internal/a.dll", "app.old/licenses/a.txt", "app.new/Cinder.exe", "app.setup/_internal/a.dll"]:
        pc.put(n)
    pc.put("app.prev/cinder-files.txt", "_internal/a.dll\n")   # (the list that a release has of its files)
    pc.put("app.old/cinder-files.txt", "licenses/a.txt\n")
    pc.put("app.new-2/_internal/a.dll")
    pc.put("app.new-2/cinder-files.txt", "_internal/a.dll\n")
    for _ in range(2):
        said = pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1")
        assert said.startswith("+") and "my notes" in said and "photos" in said, said
        assert files(pc.home) == sorted(theirs)


@pytest.mark.parametrize("script", [False, True])
@pytest.mark.parametrize("mine", [False, True])
def test_what_the_patcher_keeps_beside_the_builds(pc, mine, script):
    """The cache of a scan and the patch maps from the server. What somebody put there, or gave such a name as a folder, stays."""
    pc.install(f'"{pc.app_exe}" --uninstall')
    for n in ("builds/phoenix-2.0.7/Discord.exe", "builds/symbols-cache.json.4242.tmp", "builds/maps/stable-win-x64-2.0.7.json", "builds/maps/ptb-win-x64-2.0.8.json",
              "builds/maps/tmpab_12xyz", "builds/gate/phoenix-2.0.7/Discord.exe", "builds/gate/symbols-cache.json", "builds/gate/maps/stable-win-x64-2.0.7.json", "update-request.json.new", *([] if mine else ["builds/symbols-cache.json"])):
        pc.put(n)
    theirs = ["builds/symbols-cache.json/a.txt", "builds/symbols-cache.json.bak", "builds/maps/notes.json", "builds/maps/stable-win-x64-2.0.9.json/a.txt",
              "builds/maps/Phoenix/.cinder-phoenix", "builds/maps/Phoenix/phoenix-2.0.9/Discord.exe", "builds/gate/a.txt",
              "builds/gate/gate/a.txt", "builds/gate/Phoenix/.cinder-phoenix", "builds/gate/Phoenix/phoenix-2.0.9/Discord.exe", "symbols-cache.json", "maps/stable-win-x64-2.0.7.json"] if mine else []
    for n in theirs:
        pc.put(n)
    for _ in range(2):
        said = pc.steps("$Purge = $true; Remove-Cinder") if script else pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1")
        assert said == "done" if script else said.startswith("+") and ("notes.json" in said) == mine and (mine or "These stay" not in said and "Left in" not in said), said
        assert [n for n in files(pc.home) if n not in ("install.json", "install.ps1")] == sorted(theirs)


def test_a_record_that_cannot_be_read_stops_first(pc):
    starts = f'"{pc.app_exe}" --uninstall'
    pc.install(starts)
    before = files(pc.home)
    with locked(os.path.join(pc.home, "install.json")):
        said = pc.start(starts, T_PURGE="1")
    assert said.startswith("!") and "Nothing was changed" in said, said
    assert files(pc.home) == before
    pc.finish()


@contextlib.contextmanager
def locked(path):
    """PATH open in another program that lets nobody else read it."""
    import ctypes
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateFileW.restype = ctypes.c_void_p
    k.CreateFileW.argtypes = [ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p]
    k.CloseHandle.argtypes = [ctypes.c_void_p]
    h = k.CreateFileW(path, 0x80000000, 0, None, 3, 0, None)
    assert h not in (None, ctypes.c_void_p(-1).value), ctypes.get_last_error()
    try:
        yield
    finally:
        k.CloseHandle(h)


def wait_until_gone(*paths):
    for _ in range(200):   # (the running file goes once its process has ended)
        if not any(map(os.path.exists, paths)):
            return
        time.sleep(0.2)
    raise AssertionError(why_left(*(p for p in paths if os.path.exists(p))))


def test_the_installer_cannot_be_moved(pc):
    """Something has the file open that it moves itself to: nothing is changed, and the same entry works afterwards."""
    starts = f'"{pc.app_exe}" --uninstall'
    pc.install(starts)
    theirs = [f"app/Phoenix/{n}" for n in ("phoenix-2.0.9/Discord.exe", "install-state/phoenix.toml", ".cinder-phoenix", "mine.txt")]
    for n in theirs:
        pc.put(n)
    moved = pc.put("CinderInstaller.removing.exe")
    before, entry = files(pc.home), pc.values(UNINSTALL)
    with in_use(moved):
        said = pc.start(starts, T_PURGE="1")
    time.sleep(3)   # (nothing may go later either, once that process has ended)
    assert said.startswith("!") and "Nothing was changed" in said, said
    assert files(pc.home) == before and pc.values(UNINSTALL) == entry
    assert pc.start(starts, T_PURGE="1").startswith("+")
    wait_until_gone(pc.app_exe, moved)
    assert files(pc.home) == sorted(theirs) and pc.values(UNINSTALL) is None


def test_after_a_repair_in_the_same_window(pc):
    """This program is already under the name it would move itself to: that is no reason to stop."""
    pc.install(f'"{pc.app_exe}" --uninstall')
    assert pc.start(f'"{pc.app_exe}" --uninstall', T_REPAIRED="1").startswith("+")
    wait_until_gone(pc.app_exe, os.path.join(pc.home, "CinderInstaller.removing.exe"))
    assert files(pc.home) == [] and pc.values(UNINSTALL) is None


def test_a_discord_deep_in_cinders_folder_stays(pc):
    """install.ps1 -Dir can be any folder. The copy and the way to it stay, what is Cinder's beside it goes."""
    pc.install(f'"{pc.exe}" --uninstall')
    copies = ["custom/Phoenix", "themes/own/Phoenix", "builds/a/b/Phoenix", "updates/Phoenix", "app/Phoenix"]
    theirs = [f"{c}/{f}" for c in copies for f in ("phoenix-2.0.9/Discord.exe", "mine.txt", "install-state/phoenix.toml")]
    theirs += [c + "/.cinder-phoenix" for c in copies[:3]] + ["updates/cut off/phoenix-2.0.9.partial/Discord.exe", "builds/a/x.dll"]
    for n in [*theirs, "builds/phoenix-2.0.6.partial/x.dll", "builds/phoenix-2.0.7/Discord.exe", "themes/own/a.css", "updates/0.15.0/staged.json"]:
        pc.put(n)
    os.chmod(os.path.join(pc.home, "builds", "phoenix-2.0.6.partial", "x.dll"), 0o444)
    said = pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1")
    assert said.startswith("+") and "Discord's app stays in:" in said, said
    assert files(pc.home) == sorted(theirs)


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


@pytest.mark.parametrize("script", [False, True])
def test_app_old_as_a_link(pc, script):
    """app.old.txt beside it has no name of Cinder's, so it stays too."""
    pc.install(f'"{pc.app_exe}" --uninstall')
    theirs = someone_elses(pc, ".cinder-phoenix", "Cinder.exe", "cinder-files.txt")
    before, at = files(theirs), os.path.join(pc.home, "app.old")
    pc.put("app.old.txt")
    with junction(at, theirs):
        said = pc.steps("$Purge = $true; Remove-Cinder; if ($script:KeptPhoenix) { throw \"kept $script:KeptPhoenix\" }") if script else pc.start(f'"{pc.exe}" --uninstall', T_PURGE="1")
        assert said == "done" if script else said.startswith("+") and "stays in" not in said, said
        assert not os.path.lexists(at) and files(theirs) == before and "app.old.txt" in files(pc.home)


def uninstall_and_names(pc, script, purge):
    """(the folders it names as a copy of Discord's app that stays, everything else it says)"""
    if script:
        do = "$Purge = $%s; Remove-Cinder; throw (@($script:KeptPhoenix) -join '|') + '#' + $script:StayedInApp + ($script:NotOurs -join '|') + $script:StayedBehind"
        named, rest = pc.steps(do % str(purge).lower()).removeprefix("stopped: ").split("#")
        return sorted(named.split("|")), rest
    said = pc.start(f'"{pc.exe}" --uninstall', **({"T_PURGE": "1"} if purge else {}))
    assert said.startswith("+") and said.count("Discord's app stays in:") == 1, said
    rest, named = said.split("\nDiscord's app stays in:\n")
    return sorted(named.splitlines()), rest


@pytest.mark.parametrize("purge", [False, True])
@pytest.mark.parametrize("script", [False, True])
def test_a_second_discord_that_the_record_does_not_name(pc, script, purge):
    pc.install(f'"{pc.app_exe}" --uninstall')
    pc.put("install.json", json.dumps({"phoenix_owned": os.path.join(pc.home, "phoenix") + "\\"}))
    theirs = [f"{d}/{n}" for d in ("builds/mine", "phoenix") for n in (".cinder-phoenix", "phoenix-2.0.9/Discord.exe")]
    for n in [*theirs, "builds/phoenix-2.0.7/Discord.exe"]:
        pc.put(n)
    named, rest = uninstall_and_names(pc, script, purge)
    assert named == [os.path.join(pc.home, "builds", "mine"), *([os.path.join(pc.home, "phoenix")] if purge else [])]
    assert "mine" not in rest and "phoenix" not in rest and "builds" not in rest, rest
    assert [n for n in files(pc.home) if n not in ("install.json", "install.ps1")] == sorted(theirs)


@pytest.mark.parametrize("purge", [False, True])
@pytest.mark.parametrize("script", [False, True])
@pytest.mark.parametrize("listed", [False, True])
def test_a_discord_in_app(pc, listed, script, purge):
    """It stays with everything in it, also with names that the list of Cinder's files has, and app is no installed Cinder."""
    pc.install(f'"{pc.app_exe}" --uninstall')
    theirs = [f"{d}/mine/{n}" for d in ("app", "app.prev") for n in (".cinder-phoenix", "a.dll", "a.txt")]
    for n in [*theirs, "app/version.txt", "app.prev/version.txt"]:
        pc.put(n)
    if listed:
        for d in ("app", "app.prev"):
            pc.put(f"{d}/cinder-files.txt", "Cinder.exe\nversion.txt\nmine/a.dll\n")
    named, rest = uninstall_and_names(pc, script, purge)
    assert named == sorted(os.path.join(pc.home, d, "mine") for d in ("app", "app.prev"))
    assert "mine" not in rest and "app.prev" not in rest, rest
    assert [n for n in files(pc.home) if n not in ("install.json", "install.ps1")] == sorted(theirs)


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
