// Cinder installer: a small native window that installs, repairs or removes Cinder for the
// current user. Nothing needs admin rights; everything lives under %LOCALAPPDATA%\Cinder.
//
// Install / Repair:
//   1. closes a running Cinder-patched Discord (after asking),
//   2. unpacks the payload (Cinder.exe launcher, vpcore.dll, ...) into Cinder\app
//      (via app.setup, swapped in at the end so a failed install leaves the old one working),
//   3. copies itself to Cinder\app\CinderInstaller.exe and registers that in Apps & Features,
//   4. creates the Start Menu (and optionally desktop) shortcut "Cinder",
//   5. runs "Cinder.exe --build-only" once, so the first start does not have to patch.
// Uninstall removes the shortcuts, the Apps & Features entry, Cinder\app and Cinder\builds.
// Settings, plugin data and themes stay unless "Also delete my settings" is ticked.
// The official Discord install is never touched.
//
// When it opens to install, it looks for a newer release on GitHub and offers that one's installer
// (newest.h). Without one, or without internet, it is the installer it always was.
//
// Channels (as install.ps1 -Channel): Cinder for Discord PTB or Canary is a Cinder of its own beside
// stable's, in Cinder\ptb (or Cinder\canary): app, builds and the launcher's files there, "Cinder PTB"
// shortcuts, sign-in entry and Apps & Features entry (key Cinder-ptb). Cinder.exe there knows its
// channel from its folder. Settings and plugins (Cinder\) are shared. Only installed channels are
// offered; stable is the default. "--channel ptb" (or a copy run from Cinder\ptb) picks one.
//
// The payload is an RCDATA resource (id 1) written by installer/build.py, LZMS-compressed
// (see inflate). Unpacked it is:
//   "CNDRPAK1", then per file: u32 path length, UTF-8 path, u64 size, bytes; a 0 length ends it.
// RCDATA id 2 holds the version text, id 4 whether Cinder can change Discord's "No Access" page:
// "<Discord version> yes|no" per line, from install/compat.json.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <windowsx.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <objbase.h>
#include <tlhelp32.h>
#include <dwmapi.h>
#include <gdiplus.h>
#include <compressapi.h>
#include <winhttp.h>
#include <bcrypt.h>
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

#pragma comment(lib, "user32.lib")
#pragma comment(lib, "gdi32.lib")
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "advapi32.lib")
#pragma comment(lib, "dwmapi.lib")
#pragma comment(lib, "cabinet.lib")
#pragma comment(lib, "gdiplus.lib")
#pragma comment(lib, "winhttp.lib")
#pragma comment(lib, "bcrypt.lib")

namespace {

// ---- palette (Discord dark, Cinder ember accent) ------------------------------------------
constexpr COLORREF kBg = RGB(0x31, 0x33, 0x38), kCard = RGB(0x2b, 0x2d, 0x31), kTitlebar = RGB(0x1e, 0x1f, 0x22),
                   kHeader = RGB(0xf2, 0xf3, 0xf5), kText = RGB(0xdb, 0xde, 0xe1), kMuted = RGB(0x94, 0x9b, 0xa4),
                   kAccent = RGB(0xf2, 0x6b, 0x2a), kAccentHot = RGB(0xff, 0x80, 0x40), kButton = RGB(0x4e, 0x50, 0x58),
                   kButtonHot = RGB(0x6d, 0x6f, 0x78), kDanger = RGB(0xda, 0x37, 0x3c), kDangerHot = RGB(0xf2, 0x3f, 0x43),
                   kDisabled = RGB(0x3f, 0x41, 0x47), kOk = RGB(0x23, 0xa5, 0x59), kBox = RGB(0x1e, 0x1f, 0x22);

constexpr UINT kMsgDone = WM_APP + 1;     // worker finished; lParam: heap std::wstring* result text
constexpr UINT kMsgStatus = WM_APP + 2;   // worker progress; lParam: heap std::wstring*
constexpr UINT kMsgPercent = WM_APP + 3;  // worker progress; wParam: 0..100, or -1 for "unknown"
constexpr UINT kMsgNewest = WM_APP + 4;   // newest.h; wParam: what

enum Btn { kInstall, kUninstall, kLaunch, kDesktop, kPurge, kAccess, kChStable, kChPtb, kChCanary, kThisOne, kBtnCount };

// Discord's channels, as install.ps1 -Channel: stable, ptb, canary (index = Btn - kChStable).
constexpr int kChannels = 3;
constexpr const wchar_t* kChannelId[kChannels] = {L"stable", L"ptb", L"canary"};
constexpr const wchar_t* kChannelLabel[kChannels] = {L"Stable", L"PTB", L"Canary"};
constexpr const wchar_t* kChannelSuffix[kChannels] = {L"", L" PTB", L" Canary"};   // "Cinder PTB"
constexpr const wchar_t* kDiscordDir[kChannels] = {L"Discord", L"DiscordPTB", L"DiscordCanary"};
constexpr const wchar_t* kDiscordExe[kChannels] = {L"Discord.exe", L"DiscordPTB.exe", L"DiscordCanary.exe"};

// Said before anything is installed: Discord opens its new desktop app to some accounts only, and
// on most versions of Discord Cinder cannot change that (where it can, or might, there is a checkbox for it).
// It leaves Discord's own shortcuts and links alone.
constexpr wchar_t kGateNote[] =
    L"Cinder needs Discord's new desktop app. Only some accounts have access. "
    L"If you see \"No Access\" after signing in, Cinder may not be able to "
    L"change that. You can still use your regular Discord app if installed. "
    L"Client mods are against Discord's Terms of Service and can put your account at risk.";


struct State {
    HWND wnd = nullptr;
    UINT dpi = 96;
    HFONT title = nullptr, body = nullptr, note = nullptr, button = nullptr;
    RECT btn[kBtnCount]{};
    int hot = -1, down = -1;
    bool busy = false, desktop = false, purge = false, uninstall_mode = false;
    std::wstring status, phoenix, installed, version;
    bool status_error = false, status_ok = false;
    bool access = true;       // let the user in where Discord shows "No Access" (launcher.json app_access)
    // Whether Cinder can do that on this Discord. There is no checkbox for it on a "no"; the last choice
    // (on when there is none) still counts then. kUnknown: only the patcher can tell, while it builds.
    enum Can { kNo, kYes, kUnknown } can_access = kNo;
    int tick = 0;   // progress animation frame while busy
    int pct = -1;   // known progress (0..100) while busy, -1: animated bar
    int channel = 0;                  // kChannelId index
    bool offered[kChannels] = {};     // shown in the channel row: its Discord (or its Cinder) is installed
} S;
constexpr UINT_PTR kAnimTimer = 1;

int px(int v) { return MulDiv(v, (int)S.dpi, 96); }

// ---- paths ----------------------------------------------------------------------------------
std::wstring env(const wchar_t* name) {
    wchar_t b[MAX_PATH * 2];
    DWORD n = GetEnvironmentVariableW(name, b, MAX_PATH * 2);
    return n && n < MAX_PATH * 2 ? std::wstring(b, n) : std::wstring();
}
std::wstring local_app() { return env(L"LOCALAPPDATA"); }
std::wstring cinder_root() { return local_app() + L"\\Cinder"; }
// The chosen channel's Cinder: stable's is Cinder itself, PTB's Cinder\ptb, canary's Cinder\canary.
std::wstring cinder_home(int ch) { return ch == 0 ? cinder_root() : cinder_root() + L"\\" + kChannelId[ch]; }
std::wstring cinder_home() { return cinder_home(S.channel); }
// "Cinder", "Cinder PTB", "Cinder Canary": Start Menu name, sign-in entry and Apps & Features name.
std::wstring lnk_name() { return std::wstring(L"Cinder") + kChannelSuffix[S.channel]; }
std::wstring app_dir() { return cinder_home() + L"\\app"; }
std::wstring builds_dir() { return cinder_home() + L"\\builds"; }
std::wstring known_folder(REFKNOWNFOLDERID id) {
    PWSTR p = nullptr;
    std::wstring r;
    if (SUCCEEDED(SHGetKnownFolderPath(id, 0, nullptr, &p))) r = p;
    CoTaskMemFree(p);
    return r;
}
std::wstring start_menu_lnk() { return known_folder(FOLDERID_Programs) + L"\\" + lnk_name() + L".lnk"; }
std::wstring desktop_lnk() { return known_folder(FOLDERID_Desktop) + L"\\" + lnk_name() + L".lnk"; }
bool exists(const std::wstring& p) { return GetFileAttributesW(p.c_str()) != INVALID_FILE_ATTRIBUTES; }
std::wstring self_path() {
    wchar_t b[MAX_PATH];
    DWORD n = GetModuleFileNameW(nullptr, b, MAX_PATH);
    return std::wstring(b, n);
}

std::wstring widen(const std::string& s) {
    int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
    std::wstring w(n, 0);
    MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), w.data(), n);
    return w;
}

// Newest complete Discord Phoenix folder (%LOCALAPPDATA%\Discord\phoenix-<a.b.c>, DiscordPTB with
// DiscordPTB.exe, ...), as "a.b.c".
std::wstring find_phoenix(int ch) {
    std::wstring dir = local_app() + L"\\" + kDiscordDir[ch] + L"\\";
    WIN32_FIND_DATAW fd;
    HANDLE h = FindFirstFileW((dir + L"phoenix-*").c_str(), &fd);
    if (h == INVALID_HANDLE_VALUE) return {};
    std::wstring best;
    unsigned long long best_v = 0;
    do {
        if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) continue;
        std::wstring name = fd.cFileName;
        unsigned a = 0, b = 0, c = 0;
        if (swscanf_s(name.c_str(), L"phoenix-%u.%u.%u", &a, &b, &c) != 3) continue;
        if (!exists(dir + name + L"\\" + kDiscordExe[ch])) continue;
        unsigned long long v = ((unsigned long long)a << 40) | ((unsigned long long)b << 32) | c;
        if (v >= best_v) { best_v = v; best = name.substr(8); }
    } while (FindNextFileW(h, &fd));
    FindClose(h);
    return best;
}

// ---- payload --------------------------------------------------------------------------------
bool resource(int id, const uint8_t** data, size_t* size) {
    HRSRC r = FindResourceW(nullptr, MAKEINTRESOURCEW(id), RT_RCDATA);
    if (!r) return false;
    HGLOBAL g = LoadResource(nullptr, r);
    *data = g ? (const uint8_t*)LockResource(g) : nullptr;
    *size = SizeofResource(nullptr, r);
    return *data != nullptr;
}

std::wstring payload_version() {
    const uint8_t* d;
    size_t n;
    if (!resource(2, &d, &n)) return L"dev";
    return widen(std::string((const char*)d, n));
}

// Whether Cinder can change the "No Access" page of this Discord version, as far as this installer knows.
State::Can can_change_access(const std::wstring& discord) {
    const uint8_t* d;
    size_t n;
    if (discord.empty()) return State::kNo;
    if (!resource(4, &d, &n)) return State::kUnknown;
    std::wstring list = L"\n" + widen(std::string((const char*)d, n)), key = L"\n" + discord + L" ";
    size_t at = list.find(key);
    if (at == std::wstring::npos) return State::kUnknown;
    return list[at + key.size()] == L'y' ? State::kYes : State::kNo;
}

bool make_dirs(const std::wstring& dir) {
    int r = SHCreateDirectoryExW(nullptr, dir.c_str(), nullptr);
    return r == ERROR_SUCCESS || r == ERROR_ALREADY_EXISTS || r == ERROR_FILE_EXISTS;
}

bool write_file(const std::wstring& path, const uint8_t* data, size_t size) {
    HANDLE f = CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (f == INVALID_HANDLE_VALUE) return false;
    bool ok = true;
    while (size && ok) {
        DWORD chunk = (DWORD)std::min<size_t>(size, 1 << 24), wrote = 0;
        ok = WriteFile(f, data, chunk, &wrote, nullptr) && wrote == chunk;
        data += chunk;
        size -= chunk;
    }
    CloseHandle(f);
    return ok;
}

// The payload resource is "CNDRLZMS", u64 unpacked size, then the pack compressed with Windows'
// LZMS (cabinet.dll Compression API).
bool inflate(const uint8_t* d, size_t n, std::vector<uint8_t>* out) {
    if (n < 16 || memcmp(d, "CNDRLZMS", 8) != 0) return false;
    uint64_t raw;
    memcpy(&raw, d + 8, 8);
    if (raw > (1ull << 32)) return false;
    DECOMPRESSOR_HANDLE h;
    if (!CreateDecompressor(COMPRESS_ALGORITHM_LZMS, nullptr, &h)) return false;
    out->resize((size_t)raw);
    SIZE_T got = 0;
    bool ok = Decompress(h, d + 16, n - 16, out->data(), out->size(), &got) && got == raw;
    CloseDecompressor(h);
    return ok;
}

// Unpacks the payload under dir. Paths are checked: relative, no "..", no drive or colon.
// wrote: gets the path of every file, before it is written.
bool unpack(const std::wstring& dir, std::wstring* err, std::vector<std::wstring>* wrote = nullptr) {
    const uint8_t* d;
    size_t n;
    std::vector<uint8_t> buf;
    if (!resource(1, &d, &n)) { *err = L"Cinder files are missing. Download the installer again."; return false; }
    if (!inflate(d, n, &buf)) { *err = L"the installer is damaged. Download it again."; return false; }
    d = buf.data();
    n = buf.size();
    if (n < 8 || memcmp(d, "CNDRPAK1", 8) != 0) { *err = L"the installer is damaged. Download it again."; return false; }
    size_t at = 8;
    for (;;) {
        if (at + 4 > n) { *err = L"the installer is damaged. Download it again."; return false; }
        uint32_t len;
        memcpy(&len, d + at, 4);
        at += 4;
        if (!len) return true;
        if (len > 1024 || at + len + 8 > n) { *err = L"the installer is damaged. Download it again."; return false; }
        std::wstring rel = widen(std::string((const char*)d + at, len));
        at += len;
        uint64_t size;
        memcpy(&size, d + at, 8);
        at += 8;
        if (size > n - at || rel.find(L"..") != std::wstring::npos || rel.find(L':') != std::wstring::npos || rel[0] == L'\\' || rel[0] == L'/') {
            *err = L"the installer is damaged. Download it again.";
            return false;
        }
        for (auto& c : rel) if (c == L'/') c = L'\\';
        std::wstring path = dir + L"\\" + rel;
        make_dirs(path.substr(0, path.find_last_of(L'\\')));
        if (wrote) wrote->push_back(path);
        if (!write_file(path, d + at, (size_t)size)) { *err = L"could not write " + rel; return false; }
        at += (size_t)size;
    }
}

// ---- file helpers ---------------------------------------------------------------------------
bool remove_tree(const std::wstring& dir) {
    if (!exists(dir)) return true;
    std::wstring from = dir + L'\0';   // double-NUL terminated
    SHFILEOPSTRUCTW op{};
    op.wFunc = FO_DELETE;
    op.pFrom = from.c_str();
    op.fFlags = FOF_NO_UI;
    return SHFileOperationW(&op) == 0 && !exists(dir);
}

bool make_shortcut(const std::wstring& lnk, const std::wstring& target, const std::wstring& dir, const std::wstring& desc) {
    IShellLinkW* sl = nullptr;
    if (FAILED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&sl)))) return false;
    sl->SetPath(target.c_str());
    sl->SetWorkingDirectory(dir.c_str());
    sl->SetDescription(desc.c_str());
    sl->SetIconLocation(target.c_str(), 0);
    IPersistFile* pf = nullptr;
    bool ok = SUCCEEDED(sl->QueryInterface(IID_PPV_ARGS(&pf))) && SUCCEEDED(pf->Save(lnk.c_str(), TRUE));
    if (pf) pf->Release();
    sl->Release();
    return ok;
}

// Apps & Features: ...\Uninstall\Cinder, ...\Cinder-ptb, ...\Cinder-canary (as install.ps1).
std::wstring uninstall_key(int ch) {
    std::wstring k = L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Cinder";
    return ch == 0 ? k : k + L"-" + kChannelId[ch];
}
std::wstring uninstall_key() { return uninstall_key(S.channel); }

void reg_str(HKEY k, const wchar_t* name, const std::wstring& v) {
    RegSetValueExW(k, name, 0, REG_SZ, (const BYTE*)v.c_str(), (DWORD)((v.size() + 1) * sizeof(wchar_t)));
}
void reg_dword(HKEY k, const wchar_t* name, DWORD v) { RegSetValueExW(k, name, 0, REG_DWORD, (const BYTE*)&v, sizeof v); }

bool register_uninstall(const std::wstring& installer, const std::wstring& version) {
    HKEY k;
    if (RegCreateKeyExW(HKEY_CURRENT_USER, uninstall_key().c_str(), 0, nullptr, 0, KEY_WRITE, nullptr, &k, nullptr) != ERROR_SUCCESS) return false;
    reg_str(k, L"DisplayName", lnk_name());
    reg_str(k, L"DisplayVersion", version);
    reg_str(k, L"Publisher", L"Cinder");
    reg_str(k, L"DisplayIcon", app_dir() + L"\\Cinder.exe");
    reg_str(k, L"InstallLocation", app_dir());
    reg_str(k, L"UninstallString", L"\"" + installer + L"\" --uninstall" + (S.channel ? std::wstring(L" --channel ") + kChannelId[S.channel] : L""));
    reg_dword(k, L"NoModify", 1);
    reg_dword(k, L"NoRepair", 1);
    RegCloseKey(k);
    return true;
}

// "0.3.1+1a2b3c4" (as built) -> "Cinder 0.3.1 (1a2b3c4)", the same text as Discord's settings footer.
std::wstring display_version(const std::wstring& v) {
    if (v.empty() || v == L"dev") return v;
    size_t plus = v.find(L'+');
    return L"Cinder " + (plus == std::wstring::npos ? v : v.substr(0, plus) + L" (" + v.substr(plus + 1) + L")");
}

// The version in an app folder's version.txt, which every installer and update puts there with the files.
// Empty without one, or when it doesn't begin like a version.
std::wstring app_version(const std::wstring& app) {
    HANDLE f = CreateFileW((app + L"\\version.txt").c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
    if (f == INVALID_HANDLE_VALUE) return {};
    char b[128];
    DWORD n = 0;
    if (!ReadFile(f, b, sizeof b, &n, nullptr)) n = 0;
    CloseHandle(f);
    std::string s(b, n);
    if (s.rfind("\xEF\xBB\xBF", 0) == 0) s.erase(0, 3);
    size_t from = s.find_first_not_of(" \t\r\n"), to = s.find_last_not_of(" \t\r\n");
    if (from == std::string::npos || s[from] < '0' || s[from] > '9') return {};
    return widen(s.substr(from, to - from + 1));
}

// version.txt first, as the updater: an update writes DisplayVersion only after Discord is patched, about
// 2 minutes after its files are in place. It counts without a Cinder.exe too, so a broken install is known.
std::wstring installed_version(int ch) {
    std::wstring v = app_version(cinder_home(ch) + L"\\app");
    if (!v.empty()) return v;
    wchar_t b[128];
    DWORD n = sizeof b;
    if (RegGetValueW(HKEY_CURRENT_USER, uninstall_key(ch).c_str(), L"DisplayVersion", RRF_RT_REG_SZ, nullptr, b, &n) != ERROR_SUCCESS) return {};
    return exists(cinder_home(ch) + L"\\app\\Cinder.exe") ? std::wstring(b) : std::wstring();
}

// Patched Discord processes are the ones running from Cinder\builds.
std::vector<DWORD> cinder_discord_pids() {
    std::vector<DWORD> out;
    std::wstring prefix = builds_dir() + L"\\";
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == INVALID_HANDLE_VALUE) return out;
    PROCESSENTRY32W pe{sizeof pe};
    for (BOOL ok = Process32FirstW(snap, &pe); ok; ok = Process32NextW(snap, &pe)) {
        if (_wcsicmp(pe.szExeFile, kDiscordExe[S.channel]) != 0) continue;
        HANDLE p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pe.th32ProcessID);
        if (!p) continue;
        wchar_t path[MAX_PATH];
        DWORD n = MAX_PATH;
        if (QueryFullProcessImageNameW(p, 0, path, &n) && _wcsnicmp(path, prefix.c_str(), prefix.size()) == 0)
            out.push_back(pe.th32ProcessID);
        CloseHandle(p);
    }
    CloseHandle(snap);
    return out;
}

bool close_cinder_discord() {
    auto pids = cinder_discord_pids();
    if (pids.empty()) return true;
    if (MessageBoxW(S.wnd, (std::wstring(L"Discord") + kChannelSuffix[S.channel] + L" is running with Cinder. Save your work before continuing.\n\nSelect OK to close Discord and continue, or Cancel to stop setup.").c_str(),
                    L"Cinder", MB_OKCANCEL | MB_ICONQUESTION) != IDOK)
        return false;
    for (DWORD pid : pids)
        if (HANDLE p = OpenProcess(PROCESS_TERMINATE | SYNCHRONIZE, FALSE, pid)) {
            TerminateProcess(p, 0);
            WaitForSingleObject(p, 5000);
            CloseHandle(p);
        }
    return cinder_discord_pids().empty();
}

// The background watcher ("Cinder.exe --watch", started at sign-in) keeps Cinder\app\Cinder.exe
// open: stop it (it holds no state) before the app folder is replaced or removed. Also a
// self-update's applier (launcher/updater.py), which runs from Cinder\updates\<version>\app.
// True when it stopped one.
bool stop_cinder_processes() {
    bool stopped = false;
    std::wstring exe = app_dir() + L"\\Cinder.exe";
    std::wstring updates = cinder_home() + L"\\updates\\";
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == INVALID_HANDLE_VALUE) return false;
    PROCESSENTRY32W pe{sizeof pe};
    for (BOOL ok = Process32FirstW(snap, &pe); ok; ok = Process32NextW(snap, &pe)) {
        if (_wcsicmp(pe.szExeFile, L"Cinder.exe") != 0) continue;
        HANDLE p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | SYNCHRONIZE, FALSE, pe.th32ProcessID);
        if (!p) continue;
        wchar_t path[MAX_PATH];
        DWORD n = MAX_PATH;
        if (QueryFullProcessImageNameW(p, 0, path, &n) &&
            (_wcsicmp(path, exe.c_str()) == 0 || _wcsnicmp(path, updates.c_str(), updates.size()) == 0)) {
            stopped |= TerminateProcess(p, 0) != 0;
            WaitForSingleObject(p, 5000);
        }
        CloseHandle(p);
    }
    CloseHandle(snap);
    return stopped;
}

// Again until there is none left: the watcher may have started an applier while the list was made.
void stop_cinder_watcher() {
    for (int i = 0; i < 5 && stop_cinder_processes(); i++) {}
}

// Sign-in entry for the watcher, which patches each Discord update as soon as Discord installs
// it (so starting Cinder after an update never waits for the patcher, or falls back to stock).
const wchar_t kRunKey[] = L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";   // value: lnk_name()

void set_watcher_autostart(const std::wstring& exe) {
    std::wstring cmd = L"\"" + exe + L"\" --watch";
    RegSetKeyValueW(HKEY_CURRENT_USER, kRunKey, lnk_name().c_str(), REG_SZ, cmd.c_str(), (DWORD)((cmd.size() + 1) * sizeof(wchar_t)));
}

void start_watcher(const std::wstring& exe, const std::wstring& dir) {
    STARTUPINFOW si{sizeof si};
    PROCESS_INFORMATION pi{};
    std::wstring cmd = L"\"" + exe + L"\" --watch";
    if (CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS,
                       nullptr, dir.c_str(), &si, &pi)) {
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
    }
}

// ---- work (runs on a worker thread) ---------------------------------------------------------
void post_status(const std::wstring& s) { PostMessageW(S.wnd, kMsgStatus, 0, (LPARAM) new std::wstring(s)); }
void post_percent(int pct) { PostMessageW(S.wnd, kMsgPercent, (WPARAM)pct, 0); }

// The launcher writes "<percent>\t<step>" (UTF-8) to progress.txt while it patches.
bool read_progress(int& pct, std::wstring& text) {
    HANDLE f = CreateFileW((cinder_home() + L"\\progress.txt").c_str(), GENERIC_READ,
                           FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
    if (f == INVALID_HANDLE_VALUE) return false;
    char buf[512];
    DWORD n = 0;
    BOOL ok = ReadFile(f, buf, sizeof buf - 1, &n, nullptr);
    CloseHandle(f);
    if (!ok || n == 0) return false;
    std::string s(buf, n);
    size_t tab = s.find('\t');
    if (tab == std::string::npos) return false;
    pct = std::clamp(atoi(s.substr(0, tab).c_str()), 0, 100);
    std::string t = s.substr(tab + 1);
    int w = MultiByteToWideChar(CP_UTF8, 0, t.data(), (int)t.size(), nullptr, 0);
    text.assign(w, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, t.data(), (int)t.size(), text.data(), w);
    return true;
}

// The scan's result in one plain line, from the done record the patcher writes to
// progress-detail.txt ("done\t<found>\t<total>\t<optional ids>\t<required ids>", "-" when empty).
// Empty when there is none (a build reused from before writes no new record).
std::wstring scan_result() {
    HANDLE f = CreateFileW((cinder_home() + L"\\progress-detail.txt").c_str(), GENERIC_READ,
                           FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
    if (f == INVALID_HANDLE_VALUE) return {};
    std::string s;
    char buf[65536];
    DWORD n = 0;
    while (s.size() < (8u << 20) && ReadFile(f, buf, sizeof buf, &n, nullptr) && n > 0) s.append(buf, n);
    CloseHandle(f);
    // the last "done" record: "done\t" at the start of a line
    size_t at = s.rfind("done\t");
    while (at != std::string::npos && at > 0 && s[at - 1] != '\n') at = s.rfind("done\t", at - 1);
    if (at == std::string::npos) return {};

    std::string line = s.substr(at, s.find('\n', at) == std::string::npos ? std::string::npos : s.find('\n', at) - at);
    std::vector<std::string> field;
    for (size_t i = 0, j; i <= line.size(); i = j + 1) {
        j = line.find('\t', i);
        if (j == std::string::npos) j = line.size();
        field.push_back(line.substr(i, j - i));
    }
    while (!field.empty() && !field.back().empty() && field.back().back() == '\r') field.back().pop_back();
    if (field.size() < 3) return {};
    std::wstring counts = L"(found " + widen(field[1]) + L" of " + widen(field[2]) + L" functions)";
    bool req_missing = field.size() > 4 && !field[4].empty() && field[4] != "-";
    if (req_missing)
        return L"Some features are unavailable in this version of Discord " + counts + L". Details: " +
               cinder_home() + L"\\launcher.log";
    return L"Cinder works with this version of Discord " + counts + L".";
}

// The start of a small text file ("" when it can't be read).
std::string file_text(const std::wstring& path) {
    HANDLE f = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
    if (f == INVALID_HANDLE_VALUE) return {};
    std::string s(1 << 16, '\0');
    DWORD n = 0;
    if (!ReadFile(f, s.data(), (DWORD)s.size(), &n, nullptr)) n = 0;
    CloseHandle(f);
    s.resize(n);
    return s;
}

// Whether a JSON file Cinder wrote says false for key (at its top; not a general reader).
bool says_false(const std::wstring& path, const char* key) {
    std::string s = file_text(path), k = std::string("\"") + key + "\"";
    size_t at = s.find(k);
    if (at == std::string::npos) return false;
    at = s.find_first_not_of(" \t\r\n:", at + k.size());
    return at != std::string::npos && s.compare(at, 5, "false") == 0;
}

// The "No Access" checkbox: the chosen channel's last choice, on when there is none.
void read_access() { S.access = !says_false(cinder_home() + L"\\launcher.json", "app_access"); }

namespace newest { std::wstring too_old(const std::wstring& own, const std::wstring& installed); }   // newest.h

// Result text: prefix "!" marks an error, "+" a success.
std::wstring do_install(bool desktop) {
    // Not app.new: an update that goes in meanwhile puts its own files there.
    std::wstring app = app_dir(), fresh = app + L".setup", old = app + L".old", prev = app + L".prev";
    post_status(L"Unpacking Cinder...");
    remove_tree(fresh);
    if (!make_dirs(fresh)) return L"!Setup could not create the folder " + fresh;
    std::wstring err;
    if (!unpack(fresh, &err)) { remove_tree(fresh); return L"!Install failed: " + err; }
    std::wstring version = payload_version();
    std::string v8(version.begin(), version.end());
    write_file(fresh + L"\\version.txt", (const uint8_t*)v8.data(), v8.size());
    if (!CopyFileW(self_path().c_str(), (fresh + L"\\CinderInstaller.exe").c_str(), FALSE) &&
        _wcsicmp(self_path().c_str(), (app + L"\\CinderInstaller.exe").c_str()) != 0) {
        remove_tree(fresh);
        return L"!Setup could not copy the installer. Check your free disk space and try again.";
    }
    post_status(L"Installing Cinder files...");
    stop_cinder_watcher();
    // Discord was closed for this, which is what a waiting update waits for: it may have gone in meanwhile.
    // Nobody can put one in from here on. (No app: it was stopped between its two renames, and prev is the Cinder.)
    std::wstring why = newest::too_old(version, exists(app) ? installed_version(S.channel) : app_version(prev));
    if (!why.empty()) {
        remove_tree(fresh);
        if (!exists(app)) MoveFileExW(prev.c_str(), app.c_str(), 0);
        start_watcher(app + L"\\Cinder.exe", app);   // it finishes or undoes an update that was stopped here
        return L"!" + why;
    }
    remove_tree(old);
    if (exists(app) && !MoveFileExW(app.c_str(), old.c_str(), 0)) {
        remove_tree(fresh);
        return L"!Setup could not replace Cinder's files. Close any open copies of Cinder and try again.";
    }
    if (!MoveFileExW(fresh.c_str(), app.c_str(), 0)) {
        if (exists(old)) MoveFileExW(old.c_str(), app.c_str(), 0);
        return L"!Setup could not move Cinder's files into place. Close Cinder and try again.";
    }
    if (!remove_tree(old)) MoveFileExW(old.c_str(), nullptr, MOVEFILE_DELAY_UNTIL_REBOOT);
    // A fresh app: the self-update's way back (app.prev) and its state (an "applying" left by an
    // applier stopped above) belong to the old one; the next watcher must not roll this one back.
    for (const wchar_t* d : {L"app.prev", L"app.new", L"app.failed"}) remove_tree(cinder_home() + L"\\" + d);
    DeleteFileW((cinder_home() + L"\\update.json").c_str());

    post_status(L"Adding Cinder to the Start Menu...");
    CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    std::wstring exe = app + L"\\Cinder.exe";
    std::wstring desc = std::wstring(L"Discord") + kChannelSuffix[S.channel] + L" with Cinder";
    make_shortcut(start_menu_lnk(), exe, app, desc);
    if (desktop) make_shortcut(desktop_lnk(), exe, app, desc);
    else DeleteFileW(desktop_lnk().c_str());
    CoUninitialize();
    register_uninstall(app + L"\\CinderInstaller.exe", version);

    post_status(L"Setting up Cinder for Discord (about 2 minutes)...");
    DeleteFileW((cinder_home() + L"\\progress.txt").c_str());
    DeleteFileW((cinder_home() + L"\\progress-detail.txt").c_str());
    STARTUPINFOW si{sizeof si};
    PROCESS_INFORMATION pi{};
    std::wstring cmd = L"\"" + exe + L"\" --build-only --set-app-access " + (S.access ? L"on" : L"off");
    if (!CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, app.c_str(), &si, &pi))
        return L"+Cinder is installed. Open \"" + lnk_name() + L"\" from the Start Menu. The first launch takes about 2 minutes.";
    // Show each step of the patch as the launcher reports it, so the window never looks stuck.
    int last_pct = -2;
    std::wstring last_text;
    for (ULONGLONG start = GetTickCount64(); GetTickCount64() - start < 15 * 60 * 1000;) {
        if (WaitForSingleObject(pi.hProcess, 300) == WAIT_OBJECT_0) break;
        int pct;
        std::wstring t;
        if (read_progress(pct, t) && (pct != last_pct || t != last_text)) {
            last_pct = pct;
            last_text = t;
            post_percent(pct);
            post_status(L"Setting up Cinder for Discord (about 2 minutes). " + t + L" (" + std::to_wstring(pct) + L"%)");
        }
    }
    post_percent(-1);
    DWORD code = 1;
    GetExitCodeProcess(pi.hProcess, &code);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    set_watcher_autostart(exe);
    start_watcher(exe, app);
    if (code != 0)
        return L"!Cinder is installed, but setup for Discord failed. Select Repair / Update to retry. See " + cinder_home() + L"\\launcher.log";
    std::wstring scan = scan_result();
    // The patcher's own word on this version of Discord (nothing is said where it left no record)
    if (S.access && says_false(builds_dir() + L"\\phoenix-" + S.phoenix + L"\\build.json", "gate_open"))
        scan += (scan.empty() ? L"" : L"\n") + std::wstring(L"If you see \"No Access\": Cinder can't change that on this version of Discord.");
    return L"+Cinder is ready. Open \"" + lnk_name() + L"\" from the Start Menu." + (scan.empty() ? L"" : L"\n" + scan);
}

#include "kept.h"

// purge: also delete the local data. discord_goes: the question named the Discord that Cinder downloaded, so it goes
// with them; otherwise no folder that contains it, or might, is deleted.
std::wstring do_uninstall(bool purge, bool discord_goes) {
    const kept::Discord discord = kept::downloaded(cinder_home());   // before install.json is deleted
    std::wstring left;
    auto spared = [&](const std::wstring& dir, bool own) {   // own: Cinder's folders, kept only when it is certainly in there
        if (discord_goes) return false;
        if (own ? discord.folder.empty() || kept::in(discord.folder, dir) != kept::kYes : !kept::holds(dir, discord)) return false;
        if (left.find(dir) == std::wstring::npos) left += L"\n" + dir;
        return true;
    };
    auto drop = [&](const std::wstring& dir) { if (!spared(dir, true)) remove_tree(dir); };
    post_status(L"Removing Cinder...");
    RegDeleteKeyValueW(HKEY_CURRENT_USER, kRunKey, lnk_name().c_str());
    stop_cinder_watcher();
    DeleteFileW(start_menu_lnk().c_str());
    DeleteFileW(desktop_lnk().c_str());
    RegDeleteKeyW(HKEY_CURRENT_USER, uninstall_key().c_str());
    drop(builds_dir());
    // The launcher's self-update (launcher/updater.py): stages, the previous app, its state files. app.setup and
    // app.old: a setup that was cut off.
    for (const wchar_t* d : {L"updates", L"app.prev", L"app.new", L"app.setup", L"app.old", L"app.failed"}) drop(cinder_home() + L"\\" + d);
    for (const wchar_t* f : {L"update.json", L"update.json.lock", L"update-request.json", L"update.lock"})
        DeleteFileW((cinder_home() + L"\\" + f).c_str());
    std::wstring app = app_dir();
    bool running_from_app = _wcsnicmp(self_path().c_str(), (app + L"\\").c_str(), app.size() + 1) == 0;
    const bool app_stays = spared(app, true);
    if (!running_from_app && !app_stays) remove_tree(app);
    DeleteFileW((app + L"\\version.txt").c_str());   // what is left of the folder is no Cinder any more
    if (purge) {
        // Settings, DataStore, plugin and theme folders: everything else under Cinder.
        WIN32_FIND_DATAW fd;
        HANDLE h = FindFirstFileW((cinder_home() + L"\\*").c_str(), &fd);
        if (h != INVALID_HANDLE_VALUE) {
            do {
                std::wstring name = fd.cFileName;
                if (name == L"." || name == L".." || _wcsicmp(name.c_str(), L"app") == 0) continue;
                // Cinder\ptb and Cinder\canary are their own Cinder installs, not stable's settings.
                if (S.channel == 0 && (_wcsicmp(name.c_str(), L"ptb") == 0 || _wcsicmp(name.c_str(), L"canary") == 0)) continue;
                std::wstring p = cinder_home() + L"\\" + name;
                if ((fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) && spared(p, false)) continue;
                if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) remove_tree(p);
                else DeleteFileW(p.c_str());
            } while (FindNextFileW(h, &fd));
            FindClose(h);
        }
    }
    if (running_from_app && !app_stays) {
        // This installer lives in Cinder\app: remove that folder once this process has exited. The
        // helper waits on its pid (a fixed delay lost the race whenever the window stayed open), then
        // removes app; with purge also the then empty Cinder folder (not recursive).
        auto ps_quote = [](const std::wstring& s) {   // a PowerShell '...' literal: double every quote
            std::wstring r = L"'";
            for (wchar_t c : s) {
                r += c;
                if (c == L'\'' || c == 0x2018 || c == 0x2019 || c == 0x201A || c == 0x201B) r += c;
            }
            return r + L"'";
        };
        std::wstring script = L"Wait-Process -Id " + std::to_wstring(GetCurrentProcessId()) +
                              L" -ErrorAction SilentlyContinue; Remove-Item -LiteralPath " + ps_quote(app) +
                              L" -Recurse -Force -ErrorAction SilentlyContinue";
        if (purge) script += L"; try { [IO.Directory]::Delete(" + ps_quote(cinder_home()) + L") } catch {}";
        std::wstring cmd = L"\"" + env(L"SystemRoot") + L"\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \"" +
                           script + L"\"";
        STARTUPINFOW si{sizeof si};
        PROCESS_INFORMATION pi{};
        // CREATE_NO_WINDOW, not DETACHED_PROCESS: powershell.exe without a console exits at once.
        if (CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi)) {
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
        }
    } else if (purge) {
        RemoveDirectoryW(cinder_home().c_str());
    }
    return L"+" + lnk_name() + L" is uninstalled. Discord itself was not changed." +
           (left.empty() ? L"" : L"\nNot deleted, because the Discord that Cinder downloaded is, or may be, in there:" + left);
}

struct Job { bool install; bool flag; bool discord_goes; };

DWORD WINAPI worker(LPVOID p) {
    Job j = *(Job*)p;
    delete (Job*)p;
    std::wstring r = j.install ? do_install(j.flag) : do_uninstall(j.flag, j.discord_goes);
    PostMessageW(S.wnd, kMsgDone, 0, (LPARAM) new std::wstring(r));
    return 0;
}

void refresh() {
    // Offer the channels whose Discord is installed, and any with a Cinder to repair or remove.
    for (int c = 0; c < kChannels; c++) S.offered[c] = !find_phoenix(c).empty() || !installed_version(c).empty();
    if (!S.offered[S.channel]) {   // the default (stable) when nothing else is: the "not installed" message
        int first = 0;
        while (first < kChannels && !S.offered[first]) first++;
        S.channel = first < kChannels ? first : 0;
        S.offered[S.channel] = true;
    }
    S.phoenix = find_phoenix(S.channel);
    S.can_access = can_change_access(S.phoenix);
    S.installed = installed_version(S.channel);
    S.version = payload_version();
}

#include "newest.h"

void start(bool install) {
    if (S.busy) return;
    if (install) {
        S.installed = installed_version(S.channel);   // Cinder may have updated itself since this window opened
        std::wstring why = newest::too_old(S.version, S.installed);
        if (!why.empty()) {
            S.status = why;
            S.status_error = true;
            S.status_ok = false;
            InvalidateRect(S.wnd, nullptr, FALSE);
            return;
        }
    }
    if (install && S.phoenix.empty()) {
        S.status = S.channel == 0
                       ? L"Discord's new desktop app was not found. Install it for this Windows account, open it once, then restart this installer."
                       : std::wstring(L"Discord") + kChannelSuffix[S.channel] + L"'s new desktop app was not found. Install it for this Windows account, open it once, then restart this installer.";
        S.status_error = true;
        InvalidateRect(S.wnd, nullptr, FALSE);
        return;
    }
    std::wstring ask = S.channel == 0 ? (S.purge ? L"Uninstall Cinder and delete its settings, plugins, plugin data and themes? This also deletes the data shared with Cinder PTB and Canary."
                                                 : L"Uninstall Cinder? Your settings, plugins, plugin data and themes will stay on this PC.")
                                      : L"Uninstall " + lnk_name() + (S.purge ? L" and delete its remaining local files" : L"") +
                                            L"? Shared settings and plugins will stay on this PC.";
    bool discord_goes = false;
    if (!install && S.purge) {   // the Discord that Cinder downloaded is named, whether it goes too or stays
        kept::Discord d = kept::downloaded(cinder_home());
        discord_goes = kept::goes(d, cinder_home());
        if (discord_goes) ask += L"\n\nThis also deletes the Discord app that Cinder downloaded:\n" + d.folder + L"\nYour Discord login and data stay.";
        else if (!d.folder.empty()) ask += L"\n\nThe Discord app that Cinder downloaded stays:\n" + d.folder;
    }
    if (!install && MessageBoxW(S.wnd, ask.c_str(), L"Cinder", MB_OKCANCEL | MB_ICONQUESTION) != IDOK)
        return;
    if (!close_cinder_discord()) return;
    S.busy = true;
    S.pct = -1;
    S.status_error = S.status_ok = false;
    SetTimer(S.wnd, kAnimTimer, 30, nullptr);
    HANDLE t = CreateThread(nullptr, 0, worker, new Job{install, install ? S.desktop : S.purge, discord_goes}, 0, nullptr);
    if (t) CloseHandle(t);
    else S.busy = false;
    InvalidateRect(S.wnd, nullptr, FALSE);
}

void launch() {
    std::wstring exe = app_dir() + L"\\Cinder.exe";
    ShellExecuteW(S.wnd, L"open", exe.c_str(), nullptr, app_dir().c_str(), SW_SHOWNORMAL);
    PostMessageW(S.wnd, WM_CLOSE, 0, 0);
}

// ---- drawing ----------------------------------------------------------------------------------
void make_fonts() {
    for (HFONT f : {S.title, S.body, S.note, S.button}) if (f) DeleteObject(f);
    auto font = [](int size, int weight) {
        return CreateFontW(-px(size), 0, 0, 0, weight, 0, 0, 0, DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, L"Segoe UI");
    };
    S.title = font(28, FW_BOLD);
    S.body = font(14, FW_NORMAL);
    S.note = font(12, FW_NORMAL);
    S.button = font(14, FW_SEMIBOLD);
}

void text(HDC dc, HFONT f, COLORREF c, const std::wstring& s, RECT r, UINT flags = DT_WORDBREAK) {
    SelectObject(dc, f);
    SetTextColor(dc, c);
    SetBkMode(dc, TRANSPARENT);
    DrawTextW(dc, s.c_str(), -1, &r, flags | DT_NOPREFIX);
}

void round_rect(Gdiplus::Graphics& g, COLORREF c, RECT r, int rad) {
    Gdiplus::GraphicsPath p;
    int d = rad * 2, x = r.left, y = r.top, w = r.right - r.left, h = r.bottom - r.top;
    p.AddArc(x, y, d, d, 180, 90);
    p.AddArc(x + w - d, y, d, d, 270, 90);
    p.AddArc(x + w - d, y + h - d, d, d, 0, 90);
    p.AddArc(x, y + h - d, d, d, 90, 90);
    p.CloseFigure();
    Gdiplus::SolidBrush b(Gdiplus::Color(255, GetRValue(c), GetGValue(c), GetBValue(c)));
    g.FillPath(&b, &p);
}

// The Cinder mark: an ember drop (flame) in the accent colour.
void draw_mark(Gdiplus::Graphics& g, int cx, int cy, int s) {
    Gdiplus::GraphicsPath p;
    float x = (float)cx, y = (float)cy, f = (float)s;
    p.AddBezier(x, y - f, x + f * 0.9f, y - f * 0.1f, x + f * 0.8f, y + f * 0.75f, x, y + f * 0.8f);
    p.AddBezier(x, y + f * 0.8f, x - f * 0.8f, y + f * 0.75f, x - f * 0.9f, y - f * 0.1f, x, y - f);
    Gdiplus::LinearGradientBrush b(Gdiplus::Point(cx, cy - s), Gdiplus::Point(cx, cy + s), Gdiplus::Color(255, 255, 190, 90),
                                   Gdiplus::Color(255, GetRValue(kAccent), GetGValue(kAccent), GetBValue(kAccent)));
    g.FillPath(&b, &p);
    Gdiplus::GraphicsPath q;
    float t = s * 0.45f;
    q.AddBezier((float)cx, cy - t * 0.2f, cx + t * 0.7f, cy + t * 0.5f, cx + t * 0.5f, cy + t * 1.5f, (float)cx, cy + t * 1.5f);
    q.AddBezier((float)cx, cy + t * 1.5f, cx - t * 0.5f, cy + t * 1.5f, cx - t * 0.7f, cy + t * 0.5f, (float)cx, cy - t * 0.2f);
    Gdiplus::SolidBrush in(Gdiplus::Color(255, 255, 228, 160));
    g.FillPath(&in, &q);
}

bool enabled(int b) {
    if (S.busy) return false;
    if (b == kAccess) return S.can_access != State::kNo;
    if (b >= kChStable && b <= kChCanary) return S.offered[b - kChStable];
    if (b == kLaunch) return !S.installed.empty() && exists(app_dir() + L"\\Cinder.exe");
    if (b == kUninstall || b == kPurge) return !S.installed.empty();
    return true;
}

void draw_button(Gdiplus::Graphics& g, HDC dc, int b, const std::wstring& label, COLORREF base, COLORREF hot) {
    COLORREF c = !enabled(b) ? kDisabled : (S.hot == b ? hot : base);
    round_rect(g, c, S.btn[b], px(4));
    text(dc, S.button, enabled(b) ? RGB(255, 255, 255) : kMuted, label, S.btn[b], DT_SINGLELINE | DT_CENTER | DT_VCENTER);
}

void draw_check(Gdiplus::Graphics& g, HDC dc, int b, bool on, const std::wstring& label) {
    RECT r = S.btn[b];
    int s = px(18);
    RECT box{r.left, r.top + (r.bottom - r.top - s) / 2, r.left + s, r.top + (r.bottom - r.top + s) / 2};
    round_rect(g, !enabled(b) ? kDisabled : on ? kAccent : kBox, box, px(4));
    if (on) {
        Gdiplus::Pen pen(Gdiplus::Color(255, 255, 255, 255), (float)px(2));
        Gdiplus::Point pts[3] = {{box.left + px(4), box.top + px(9)}, {box.left + px(8), box.top + px(13)}, {box.left + px(14), box.top + px(5)}};
        g.DrawLines(&pen, pts, 3);
    }
    RECT t{box.right + px(10), r.top, r.right, r.bottom};
    text(dc, S.body, enabled(b) ? kText : kMuted, label, t, DT_SINGLELINE | DT_VCENTER);
}

void paint(HWND w) {
    PAINTSTRUCT ps;
    HDC wdc = BeginPaint(w, &ps);
    RECT rc;
    GetClientRect(w, &rc);
    HDC dc = CreateCompatibleDC(wdc);
    HBITMAP bmp = CreateCompatibleBitmap(wdc, rc.right, rc.bottom);
    HGDIOBJ oldb = SelectObject(dc, bmp);
    HBRUSH bg = CreateSolidBrush(kBg);
    FillRect(dc, &rc, bg);
    DeleteObject(bg);
    {
        Gdiplus::Graphics g(dc);
        g.SetSmoothingMode(Gdiplus::SmoothingModeAntiAlias);
        int m = px(32), y = px(28);
        draw_mark(g, m + px(20), y + px(26), px(24));
        text(dc, S.title, kHeader, L"Cinder", {m + px(56), y, rc.right - m, y + px(40)}, DT_SINGLELINE | DT_VCENTER);
        text(dc, S.note, kMuted, L"Plugins for Discord's new desktop app", {m + px(56), y + px(36), rc.right - m, y + px(56)}, DT_SINGLELINE);
        y += px(80);

        // Channel row: a pill per installed Discord (Stable, PTB, Canary), the chosen one in the accent.
        text(dc, S.body, kMuted, L"Discord", {m, y, m + px(100), y + px(30)}, DT_SINGLELINE | DT_VCENTER);
        int cx = m + px(100);
        for (int c = 0; c < kChannels; c++) {
            int b = kChStable + c;
            if (!S.offered[c]) { S.btn[b] = {}; continue; }
            S.btn[b] = {cx, y, cx + px(96), y + px(30)};
            bool on = c == S.channel;
            COLORREF col = on ? (S.busy ? kDisabled : kAccent) : (S.hot == b && enabled(b) ? kButtonHot : kCard);
            round_rect(g, col, S.btn[b], px(15));
            text(dc, S.button, on || enabled(b) ? RGB(255, 255, 255) : kMuted, kChannelLabel[c], S.btn[b],
                 DT_SINGLELINE | DT_CENTER | DT_VCENTER);
            cx += px(96) + px(8);
        }
        y += px(44);

        RECT card{m, y, rc.right - m, y + px(92)};
        round_rect(g, kCard, card, px(8));
        int cy = y + px(14), lx = m + px(16), vx = m + px(170);
        auto row = [&](const std::wstring& k, const std::wstring& v, COLORREF vc) {
            text(dc, S.body, kMuted, k, {lx, cy, vx, cy + px(20)}, DT_SINGLELINE);
            text(dc, S.body, vc, v, {vx, cy, card.right - px(16), cy + px(20)}, DT_SINGLELINE | DT_END_ELLIPSIS);
            cy += px(22);
        };
        row(L"Discord's new app", S.phoenix.empty() ? L"not found in Discord's folder" : S.phoenix, S.phoenix.empty() ? kDangerHot : kText);
        row(L"Cinder on this PC", S.installed.empty() ? L"not installed" : display_version(S.installed), kText);
        row(L"This installer", display_version(S.version), kText);
        S.btn[kThisOne] = {};
        if (newest::offered()) {
            S.btn[kThisOne] = {card.right - px(136), cy - px(25), card.right - px(12), cy + px(1)};
            draw_button(g, dc, kThisOne, L"Install this one", kButton, kButtonHot);
        }
        y = card.bottom + px(20);

        int bw = (rc.right - 2 * m - px(24)) / 3, bh = px(38);
        S.btn[kInstall] = {m, y, m + bw, y + bh};
        S.btn[kUninstall] = {m + bw + px(12), y, m + 2 * bw + px(12), y + bh};
        S.btn[kLaunch] = {m + 2 * bw + px(24), y, rc.right - m, y + bh};
        draw_button(g, dc, kInstall, newest::offered() ? L"Get Cinder " + newest::shown() : S.installed.empty() ? L"Install" : L"Repair / Update", kAccent, kAccentHot);
        draw_button(g, dc, kUninstall, L"Uninstall", kDanger, kDangerHot);
        draw_button(g, dc, kLaunch, L"Start Cinder", kButton, kButtonHot);
        y += bh + px(14);
        S.btn[kDesktop] = {m, y, m + px(260), y + px(26)};
        draw_check(g, dc, kDesktop, S.desktop, L"Add a desktop shortcut");
        S.btn[kPurge] = {m + px(270), y, rc.right - m, y + px(26)};
        draw_check(g, dc, kPurge, S.purge, L"Delete local data on uninstall");
        S.btn[kAccess] = {};
        if (S.can_access != State::kNo) {
            y += px(30);
            S.btn[kAccess] = {m, y, rc.right - m, y + px(26)};
            draw_check(g, dc, kAccess, S.access, S.can_access == State::kYes
                ? L"Let me in where Discord shows \"No Access\""
                : L"Let me in where Discord shows \"No Access\" (if this version allows it)");
        }
        y += px(42);

        COLORREF sc = S.status_error ? kDangerHot : S.status_ok ? kOk : kText;
        std::wstring st = S.busy ? S.status + L"" : S.status;
        if (st.empty())
            st = S.uninstall_mode ? L"Click Uninstall to remove Cinder. Discord itself is never changed."
                                  : newest::offered() ? newest::note() + L" " + kGateNote : kGateNote;
        if (S.busy && S.pct >= 0) {   // known progress: the track fills up
            RECT track{m, y, rc.right - m, y + px(6)};
            round_rect(g, kBox, track, px(3));
            int tw = track.right - track.left;
            RECT bar{track.left, track.top, track.left + std::max(px(6), tw * S.pct / 100), track.bottom};
            round_rect(g, kAccent, bar, px(3));
            y += px(18);
        } else if (S.busy) {   // indeterminate bar: an ember segment sliding along a dark track
            RECT track{m, y, rc.right - m, y + px(6)};
            round_rect(g, kBox, track, px(3));
            int tw = track.right - track.left, seg = tw / 4;
            int pos = (S.tick * px(6)) % (tw + seg) - seg;
            RECT bar{track.left + std::max(pos, 0), track.top, track.left + std::min(pos + seg, tw), track.bottom};
            if (bar.right > bar.left) round_rect(g, kAccent, bar, px(3));
            y += px(18);
        }
        text(dc, S.body, S.status.empty() ? kMuted : sc, st, {m, y, rc.right - m, rc.bottom - px(16)});
    }
    BitBlt(wdc, 0, 0, rc.right, rc.bottom, dc, 0, 0, SRCCOPY);
    SelectObject(dc, oldb);
    DeleteObject(bmp);
    DeleteDC(dc);
    EndPaint(w, &ps);
}

int hit(POINT p) {
    for (int b = 0; b < kBtnCount; b++)
        if (PtInRect(&S.btn[b], p)) return b;
    return -1;
}

void click(int b) {
    if (b < 0 || !enabled(b)) return;
    switch (b) {
    case kInstall: newest::offered() ? newest::get() : start(true); break;
    case kThisOne: start(true); break;
    case kUninstall: start(false); break;
    case kLaunch: launch(); break;
    case kDesktop: S.desktop = !S.desktop; break;
    case kPurge: S.purge = !S.purge; break;
    case kAccess: S.access = !S.access; break;
    case kChStable: case kChPtb: case kChCanary:
        if (S.channel != b - kChStable) {
            S.channel = b - kChStable;
            S.status.clear();
            S.status_error = S.status_ok = false;
            refresh();
            read_access();
        }
        break;
    }
    InvalidateRect(S.wnd, nullptr, FALSE);
}

LRESULT CALLBACK wnd_proc(HWND w, UINT m, WPARAM wp, LPARAM lp) {
    switch (m) {
    case WM_PAINT: paint(w); return 0;
    case WM_TIMER:
        if (wp == kAnimTimer) { S.tick++; InvalidateRect(w, nullptr, FALSE); }
        return 0;
    case WM_ERASEBKGND: return 1;
    case WM_MOUSEMOVE: {
        int h = hit({GET_X_LPARAM(lp), GET_Y_LPARAM(lp)});
        if (h != S.hot) { S.hot = h; InvalidateRect(w, nullptr, FALSE); }
        TRACKMOUSEEVENT t{sizeof t, TME_LEAVE, w, 0};
        TrackMouseEvent(&t);
        return 0;
    }
    case WM_MOUSELEAVE: S.hot = -1; InvalidateRect(w, nullptr, FALSE); return 0;
    case WM_SETCURSOR:
        if (LOWORD(lp) == HTCLIENT) {
            SetCursor(LoadCursorW(nullptr, S.hot >= 0 && enabled(S.hot) ? IDC_HAND : IDC_ARROW));
            return TRUE;
        }
        break;
    case WM_LBUTTONDOWN: S.down = hit({GET_X_LPARAM(lp), GET_Y_LPARAM(lp)}); return 0;
    case WM_LBUTTONUP: {
        int h = hit({GET_X_LPARAM(lp), GET_Y_LPARAM(lp)});
        if (h == S.down) click(h);
        S.down = -1;
        return 0;
    }
    case kMsgStatus: {
        std::wstring* s = (std::wstring*)lp;
        S.status = *s;
        delete s;
        InvalidateRect(w, nullptr, FALSE);
        return 0;
    }
    case kMsgNewest: newest::message(wp, lp); return 0;
    case kMsgPercent:
        S.pct = (int)(INT_PTR)wp;
        InvalidateRect(w, nullptr, FALSE);
        return 0;
    case kMsgDone: {
        std::wstring* s = (std::wstring*)lp;
        S.status_error = !s->empty() && (*s)[0] == L'!';
        S.status_ok = !s->empty() && (*s)[0] == L'+';
        S.status = s->substr(S.status_error || S.status_ok ? 1 : 0);
        delete s;
        S.busy = false;
        KillTimer(w, kAnimTimer);
        refresh();
        InvalidateRect(w, nullptr, FALSE);
        return 0;
    }
    case WM_DPICHANGED: {
        S.dpi = HIWORD(wp);
        make_fonts();
        RECT* r = (RECT*)lp;
        SetWindowPos(w, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top, SWP_NOZORDER | SWP_NOACTIVATE);
        return 0;
    }
    case WM_CLOSE:
        if (newest::stop()) return 0;   // a download: it ends first, then the window closes
        if (S.busy) return 0;   // finish first: a half-done install is worse than waiting
        break;
    case WM_DESTROY: PostQuitMessage(0); return 0;
    }
    return DefWindowProcW(w, m, wp, lp);
}

}  // namespace

int WINAPI wWinMain(HINSTANCE inst, HINSTANCE, PWSTR cmd, int) {
    // The linker restricts startup imports. Apply the same rule to delay loads before using any UI.
    if (!SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32)) return 1;
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    // One installer at a time.
    if (!newest::only_one()) {
        if (HWND other = FindWindowW(L"CinderInstaller", nullptr)) SetForegroundWindow(other);
        return 0;
    }
    S.uninstall_mode = cmd && wcsstr(cmd, L"--uninstall");
    // The channel: "--channel ptb" (Apps & Features' uninstall of Cinder PTB), else the folder this
    // copy runs from (%LOCALAPPDATA%\Cinder\ptb\app\CinderInstaller.exe), else stable.
    for (int c = 1; c < kChannels; c++) {
        std::wstring arg = std::wstring(L"--channel ") + kChannelId[c];
        std::wstring dir = cinder_home(c) + L"\\";
        if ((cmd && wcsstr(cmd, arg.c_str())) || _wcsnicmp(self_path().c_str(), dir.c_str(), dir.size()) == 0) S.channel = c;
    }
    ULONG_PTR gdiplus = 0;
    Gdiplus::GdiplusStartupInput gin;
    Gdiplus::GdiplusStartup(&gdiplus, &gin, nullptr);
    refresh();
    read_access();

    WNDCLASSEXW wc{sizeof wc};
    wc.lpfnWndProc = wnd_proc;
    wc.hInstance = inst;
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hIcon = LoadIconW(inst, MAKEINTRESOURCEW(100));
    wc.hIconSm = wc.hIcon;
    wc.lpszClassName = L"CinderInstaller";
    RegisterClassExW(&wc);

    DWORD style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX;
    S.wnd = CreateWindowExW(0, wc.lpszClassName, L"Cinder Installer", style, CW_USEDEFAULT, CW_USEDEFAULT, 100, 100, nullptr, nullptr, inst, nullptr);
    if (!S.wnd) return 1;
    S.dpi = GetDpiForWindow(S.wnd);
    make_fonts();
    BOOL dark = TRUE;
    DwmSetWindowAttribute(S.wnd, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, &dark, sizeof dark);
    COLORREF caption = kTitlebar;
    DwmSetWindowAttribute(S.wnd, 35 /* DWMWA_CAPTION_COLOR */, &caption, sizeof caption);
    RECT r{0, 0, px(600), px(530)};
    AdjustWindowRectExForDpi(&r, style, FALSE, 0, S.dpi);
    MONITORINFO mi{sizeof mi};
    GetMonitorInfoW(MonitorFromWindow(S.wnd, MONITOR_DEFAULTTOPRIMARY), &mi);
    int ww = r.right - r.left, wh = r.bottom - r.top;
    SetWindowPos(S.wnd, nullptr, mi.rcWork.left + (mi.rcWork.right - mi.rcWork.left - ww) / 2,
                 mi.rcWork.top + (mi.rcWork.bottom - mi.rcWork.top - wh) / 2, ww, wh, SWP_NOZORDER);
    ShowWindow(S.wnd, SW_SHOW);
    if (!S.uninstall_mode) newest::look();

    MSG msg;
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    Gdiplus::GdiplusShutdown(gdiplus);
    newest::finish();
    return 0;
}
