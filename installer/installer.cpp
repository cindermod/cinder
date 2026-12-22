// Cinder installer: a small native window that installs, repairs or removes Cinder for the
// current user. Nothing needs admin rights; everything lives under %LOCALAPPDATA%\Cinder.
//
// Install / Repair:
//   1. closes a running Cinder-patched Discord (after asking),
//   2. unpacks the payload (Cinder.exe launcher, vpcore.dll, ...) into Cinder\app
//      (via app.new, swapped in at the end so a failed install leaves the old one working),
//   3. copies itself to Cinder\app\CinderInstaller.exe and registers that in Apps & Features,
//   4. creates the Start Menu (and optionally desktop) shortcut "Cinder",
//   5. runs "Cinder.exe --build-only" once, so the first start does not have to patch.
// Uninstall removes the shortcuts, the Apps & Features entry, Cinder\app and Cinder\builds.
// Settings, plugin data and themes stay unless "Also delete my settings" is ticked.
// The official Discord install is never touched.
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
// RCDATA id 2 holds the version text.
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
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <string>
#include <utility>
#include <vector>

#pragma comment(lib, "user32.lib")
#pragma comment(lib, "gdi32.lib")
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "advapi32.lib")
#pragma comment(lib, "dwmapi.lib")
#pragma comment(lib, "cabinet.lib")
#pragma comment(lib, "gdiplus.lib")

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

enum Btn { kInstall, kUninstall, kLaunch, kDesktop, kPurge, kChStable, kChPtb, kChCanary, kBtnCount };

// Discord's channels, as install.ps1 -Channel: stable, ptb, canary (index = Btn - kChStable).
constexpr int kChannels = 3;
constexpr const wchar_t* kChannelId[kChannels] = {L"stable", L"ptb", L"canary"};
constexpr const wchar_t* kChannelLabel[kChannels] = {L"Stable", L"PTB", L"Canary"};
constexpr const wchar_t* kChannelSuffix[kChannels] = {L"", L" PTB", L" Canary"};   // "Cinder PTB"
constexpr const wchar_t* kDiscordDir[kChannels] = {L"Discord", L"DiscordPTB", L"DiscordCanary"};
constexpr const wchar_t* kDiscordExe[kChannels] = {L"Discord.exe", L"DiscordPTB.exe", L"DiscordCanary.exe"};

// Said before anything is installed: Discord opens its new desktop app to some accounts only, and
// on most versions of Discord Cinder cannot change that (this installer does not look the version
// up, so it does not promise either way). It leaves Discord's own shortcuts and links alone.
constexpr wchar_t kGateNote[] =
    L"Good to know: Cinder runs on Discord's new desktop app, which Discord has opened to some accounts only. "
    L"If yours isn't one of them yet, Discord shows \"No Access\" after you log in. Cinder may not change "
    L"that; a regular Discord, if you have one, keeps working.";


struct State {
    HWND wnd = nullptr;
    UINT dpi = 96;
    HFONT title = nullptr, body = nullptr, note = nullptr, button = nullptr;
    RECT btn[kBtnCount]{};
    int hot = -1, down = -1;
    bool busy = false, desktop = false, purge = false, uninstall_mode = false;
    std::wstring status, installed, version;
    std::wstring phoenix, phoenix_dir;   // "2.0.7 (Cinder's own copy)", empty: none; and its folder
    bool status_error = false, status_ok = false;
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
bool unpack(const std::wstring& dir, std::wstring* err) {
    const uint8_t* d;
    size_t n;
    std::vector<uint8_t> buf;
    if (!resource(1, &d, &n)) { *err = L"this installer has no Cinder files in it"; return false; }
    if (!inflate(d, n, &buf)) { *err = L"the installer's files are damaged"; return false; }
    d = buf.data();
    n = buf.size();
    if (n < 8 || memcmp(d, "CNDRPAK1", 8) != 0) { *err = L"the installer's files are damaged"; return false; }
    size_t at = 8;
    for (;;) {
        if (at + 4 > n) { *err = L"the installer's files are damaged"; return false; }
        uint32_t len;
        memcpy(&len, d + at, 4);
        at += 4;
        if (!len) return true;
        if (len > 1024 || at + len + 8 > n) { *err = L"the installer's files are damaged"; return false; }
        std::wstring rel = widen(std::string((const char*)d + at, len));
        at += len;
        uint64_t size;
        memcpy(&size, d + at, 8);
        at += 8;
        if (size > n - at || rel.find(L"..") != std::wstring::npos || rel.find(L':') != std::wstring::npos || rel[0] == L'\\' || rel[0] == L'/') {
            *err = L"the installer's files are damaged";
            return false;
        }
        for (auto& c : rel) if (c == L'/') c = L'\\';
        std::wstring path = dir + L"\\" + rel;
        make_dirs(path.substr(0, path.find_last_of(L'\\')));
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

std::wstring installed_version(int ch) {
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
    if (MessageBoxW(S.wnd, (std::wstring(L"Discord") + kChannelSuffix[S.channel] + L" is running with Cinder. It has to be closed to continue.\n\nClose it now?").c_str(),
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
void stop_cinder_watcher() {
    std::wstring exe = app_dir() + L"\\Cinder.exe";
    std::wstring updates = cinder_home() + L"\\updates\\";
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == INVALID_HANDLE_VALUE) return;
    PROCESSENTRY32W pe{sizeof pe};
    for (BOOL ok = Process32FirstW(snap, &pe); ok; ok = Process32NextW(snap, &pe)) {
        if (_wcsicmp(pe.szExeFile, L"Cinder.exe") != 0) continue;
        HANDLE p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | SYNCHRONIZE, FALSE, pe.th32ProcessID);
        if (!p) continue;
        wchar_t path[MAX_PATH];
        DWORD n = MAX_PATH;
        if (QueryFullProcessImageNameW(p, 0, path, &n) &&
            (_wcsicmp(path, exe.c_str()) == 0 || _wcsnicmp(path, updates.c_str(), updates.size()) == 0)) {
            TerminateProcess(p, 0);
            WaitForSingleObject(p, 5000);
        }
        CloseHandle(p);
    }
    CloseHandle(snap);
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

// ---- launcher.json --------------------------------------------------------------------------
// One JSON object, written by install.ps1 and the launcher. This installer needs three strings of it
// and changes one, so everything else in the file stays as it is.
std::string read_text(const std::wstring& path) {
    std::string s;
    HANDLE f = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
    if (f == INVALID_HANDLE_VALUE) return s;
    char buf[4096];
    DWORD n = 0;
    while (s.size() < (1u << 20) && ReadFile(f, buf, sizeof buf, &n, nullptr) && n > 0) s.append(buf, n);
    CloseHandle(f);
    return s.compare(0, 3, "\xEF\xBB\xBF") == 0 ? s.substr(3) : s;
}

// The text of the value of a member of the outermost object: s[from, to). The last one counts when a
// name is there twice, as in Python.
bool json_member(const std::string& s, const std::string& name, size_t* from, size_t* to) {
    auto space = [&](size_t i) { while (i < s.size() && strchr(" \t\r\n", s[i])) i++; return i; };
    auto after_string = [&](size_t i) {   // i at the opening quote
        for (i++; i < s.size() && s[i] != '"'; i++) if (s[i] == '\\') i++;
        return std::min(i + 1, s.size());
    };
    bool found = false;
    size_t i = space(0);
    if (i >= s.size() || s[i] != '{') return false;
    for (i = space(i + 1); i < s.size() && s[i] == '"'; i = space(i + 1)) {
        size_t end = after_string(i);
        std::string key = s.substr(i + 1, end - i - 2);
        i = space(end);
        if (i >= s.size() || s[i] != ':') return found;
        size_t value = i = space(i + 1), last = i;
        for (int depth = 0; i < s.size() && (depth || (s[i] != ',' && s[i] != '}'));) {
            if (s[i] == '"') { last = i = after_string(i); continue; }
            if (s[i] == '{' || s[i] == '[') depth++;
            if (s[i] == '}' || s[i] == ']') depth--;
            if (!strchr(" \t\r\n", s[i++])) last = i;
        }
        if (i >= s.size()) return false;   // cut off
        if (key == name) { *from = value; *to = last; found = true; }
        if (s[i] != ',') break;
    }
    return found;
}

std::wstring json_string(const std::string& s, const std::string& name) {
    size_t a, b;
    if (!json_member(s, name, &a, &b) || b - a < 2 || s[a] != '"') return {};
    std::wstring raw = widen(s.substr(a + 1, b - a - 2)), out;
    for (size_t i = 0; i < raw.size(); i++) {
        if (raw[i] != L'\\' || i + 1 >= raw.size()) { out += raw[i]; continue; }
        wchar_t c = raw[++i];
        if (c == L'u' && i + 4 < raw.size()) { out += (wchar_t)wcstoul(raw.substr(i + 1, 4).c_str(), nullptr, 16); i += 4; }
        else out += c == L'n' ? L'\n' : c == L't' ? L'\t' : c == L'r' ? L'\r' : c == L'b' ? L'\b' : c == L'f' ? L'\f' : c;
    }
    return out;
}

std::wstring launcher_json(int ch) { return cinder_home(ch) + L"\\launcher.json"; }

// "source": the Phoenix folder the launcher uses, when it is not Discord's own.
bool set_launcher_source(int ch, const std::wstring& dir) {
    std::string s = read_text(launcher_json(ch)), v = "\"";
    if (s.empty() && !exists(launcher_json(ch))) s = "{}";
    int n = WideCharToMultiByte(CP_UTF8, 0, dir.data(), (int)dir.size(), nullptr, 0, nullptr, nullptr);
    std::string d(n, 0);
    WideCharToMultiByte(CP_UTF8, 0, dir.data(), (int)dir.size(), d.data(), n, nullptr, nullptr);
    for (char c : d) { if (c == '\\') v += c; v += c; }   // a path has no quotes or control characters
    v += '"';
    size_t a, b;
    if (json_member(s, "source", &a, &b)) s.replace(a, b - a, v);
    else {
        size_t open = s.find_first_not_of(" \t\r\n");
        if (open == std::string::npos || s[open] != '{') return false;   // not an object: left alone
        size_t next = s.find_first_not_of(" \t\r\n", open + 1);
        s.insert(open + 1, "\"source\": " + v + (next != std::string::npos && s[next] == '}' ? "" : ", "));
    }
    std::wstring tmp = launcher_json(ch) + L".new";
    make_dirs(cinder_home(ch));
    return write_file(tmp, (const uint8_t*)s.data(), s.size()) && MoveFileExW(tmp.c_str(), launcher_json(ch).c_str(), MOVEFILE_REPLACE_EXISTING);
}

// ---- Phoenix --------------------------------------------------------------------------------
std::wstring discord_dir(int ch) { return local_app() + L"\\" + kDiscordDir[ch]; }

bool same_folder(const std::wstring& a, const std::wstring& b) {
    auto full = [](const std::wstring& p) {
        wchar_t out[MAX_PATH * 2];
        DWORD n = GetFullPathNameW(p.c_str(), MAX_PATH * 2, out, nullptr);
        std::wstring r = n && n < MAX_PATH * 2 ? std::wstring(out, n) : p;
        while (!r.empty() && (r.back() == L'\\' || r.back() == L'/')) r.pop_back();
        return r;
    };
    return _wcsicmp(full(a).c_str(), full(b).c_str()) == 0;
}

// Newest complete Phoenix in a folder (phoenix-<a.b.c> with Discord.exe, DiscordPTB.exe, ...), as "a.b.c".
std::wstring newest_phoenix(std::wstring dir, int ch) {
    if (dir.empty()) return {};
    dir += L"\\";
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

// The Phoenix the launcher will use, and its folder: the one launcher.json names while it is there,
// else Discord's own, else the copy install.ps1 downloaded into Cinder's folder (its marker file says
// so). Never a folder that only happens to be called phoenix.
struct Phoenix { std::wstring version, dir, whose; };
Phoenix find_phoenix(int ch) {
    std::wstring named = json_string(read_text(launcher_json(ch)), "source"), own = cinder_home(ch) + L"\\phoenix";
    auto marked = [](const std::wstring& dir) { return exists(dir + L"\\.cinder-phoenix"); };
    for (const std::wstring& dir : {named, discord_dir(ch), own}) {
        std::wstring v = newest_phoenix(dir, ch);
        if (v.empty()) continue;
        if (same_folder(dir, discord_dir(ch))) return {v, dir, L"installed by Discord"};
        if (marked(dir)) return {v, dir, L"Cinder's own copy"};
        if (dir == named) return {v, dir, L"in " + dir};
    }
    return {};
}

// The launcher looks in Discord's own folder unless launcher.json names another: make sure it uses the
// one shown here (Cinder's own copy, after launcher.json went away; Discord's, when the folder
// launcher.json names is gone).
void remember_phoenix() {
    if (S.phoenix_dir.empty()) return;
    std::wstring named = json_string(read_text(launcher_json(S.channel)), "source");
    if (!same_folder(named.empty() ? discord_dir(S.channel) : named, S.phoenix_dir)) set_launcher_source(S.channel, S.phoenix_dir);
}

// An install.ps1 install that opens Discord's links in Cinder (launcher.json url_handler): Discord
// points discord:// at its own exe each time it starts, which is Cinder's build. The watcher puts it
// back every round (launcher/cinder.py reassert_url_handler), but it is stopped here and starts again
// only after the patch. As there: only over a value that points into Cinder's folder.
void restore_url_handler() {
    std::string cfg = read_text(launcher_json(S.channel));
    std::wstring home = cinder_home() + L"\\";
    for (auto [name, sub] : {std::pair{"url_handler", L"Software\\Classes\\discord\\shell\\open\\command"},
                             std::pair{"url_icon", L"Software\\Classes\\discord\\DefaultIcon"}}) {
        std::wstring want = json_string(cfg, name);
        wchar_t now[2048];
        DWORD n = sizeof now;
        if (want.empty() || RegGetValueW(HKEY_CURRENT_USER, sub, nullptr, RRF_RT_REG_SZ, nullptr, now, &n) != ERROR_SUCCESS) continue;
        std::wstring is = now;
        bool ours = std::search(is.begin(), is.end(), home.begin(), home.end(),
                                [](wchar_t a, wchar_t b) { return towlower(a) == towlower(b); }) != is.end();
        if (want != is && ours)
            RegSetKeyValueW(HKEY_CURRENT_USER, sub, nullptr, REG_SZ, want.c_str(), (DWORD)((want.size() + 1) * sizeof(wchar_t)));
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
        return L"Some of Cinder's features are off on this version of Discord " + counts + L". Details: " +
               cinder_home() + L"\\launcher.log";
    return L"Cinder works with this version of Discord " + counts + L".";
}

// Result text: prefix "!" marks an error, "+" a success.
std::wstring do_install(bool desktop) {
    std::wstring app = app_dir(), fresh = app + L".new", old = app + L".old";
    post_status(L"Unpacking Cinder...");
    remove_tree(fresh);
    if (!make_dirs(fresh)) return L"!Could not create " + fresh;
    std::wstring err;
    if (!unpack(fresh, &err)) { remove_tree(fresh); return L"!Install failed: " + err; }
    std::wstring version = payload_version();
    std::string v8(version.begin(), version.end());
    write_file(fresh + L"\\version.txt", (const uint8_t*)v8.data(), v8.size());
    if (!CopyFileW(self_path().c_str(), (fresh + L"\\CinderInstaller.exe").c_str(), FALSE) &&
        _wcsicmp(self_path().c_str(), (app + L"\\CinderInstaller.exe").c_str()) != 0) {
        remove_tree(fresh);
        return L"!Could not copy the installer";
    }
    post_status(L"Replacing the old version...");
    stop_cinder_watcher();
    remove_tree(old);
    if (exists(app) && !MoveFileExW(app.c_str(), old.c_str(), 0)) {
        remove_tree(fresh);
        return L"!Could not replace the installed Cinder (is something using its files?)";
    }
    if (!MoveFileExW(fresh.c_str(), app.c_str(), 0)) {
        if (exists(old)) MoveFileExW(old.c_str(), app.c_str(), 0);
        return L"!Could not move the new files into place";
    }
    if (!remove_tree(old)) MoveFileExW(old.c_str(), nullptr, MOVEFILE_DELAY_UNTIL_REBOOT);
    // A fresh app: the self-update's way back (app.prev) and its state (an "applying" left by an
    // applier stopped above) belong to the old one; the next watcher must not roll this one back.
    for (const wchar_t* d : {L"app.prev", L"app.new", L"app.failed"}) remove_tree(cinder_home() + L"\\" + d);
    DeleteFileW((cinder_home() + L"\\update.json").c_str());
    remember_phoenix();
    restore_url_handler();

    post_status(L"Adding Cinder to the Start Menu...");
    CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    std::wstring exe = app + L"\\Cinder.exe";
    std::wstring desc = std::wstring(L"Discord") + kChannelSuffix[S.channel] + L" with Cinder";
    make_shortcut(start_menu_lnk(), exe, app, desc);
    if (desktop) make_shortcut(desktop_lnk(), exe, app, desc);
    else DeleteFileW(desktop_lnk().c_str());
    CoUninitialize();
    register_uninstall(app + L"\\CinderInstaller.exe", version);

    post_status(L"Getting Cinder ready for your Discord (about 2 minutes)...");
    DeleteFileW((cinder_home() + L"\\progress.txt").c_str());
    DeleteFileW((cinder_home() + L"\\progress-detail.txt").c_str());
    STARTUPINFOW si{sizeof si};
    PROCESS_INFORMATION pi{};
    std::wstring cmd = L"\"" + exe + L"\" --build-only";
    if (!CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, app.c_str(), &si, &pi))
        return L"+Cinder is installed. Open \"" + lnk_name() + L"\" from the Start Menu; the first time, it takes about 2 minutes to get ready.";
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
            post_status(L"Getting Cinder ready for your Discord (about 2 minutes): " + t + L" (" + std::to_wstring(pct) + L"%)");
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
        return L"!Cinder is installed, but it could not get ready for this version of Discord. Details: " + cinder_home() + L"\\launcher.log";
    std::wstring scan = scan_result();
    return L"+Cinder is ready. Open \"" + lnk_name() + L"\" from the Start Menu." + (scan.empty() ? L"" : L"\n" + scan);
}

std::wstring do_uninstall(bool purge) {
    post_status(L"Removing Cinder...");
    RegDeleteKeyValueW(HKEY_CURRENT_USER, kRunKey, lnk_name().c_str());
    stop_cinder_watcher();
    DeleteFileW(start_menu_lnk().c_str());
    DeleteFileW(desktop_lnk().c_str());
    RegDeleteKeyW(HKEY_CURRENT_USER, uninstall_key().c_str());
    remove_tree(builds_dir());
    // The launcher's self-update (launcher/updater.py): stages, the previous app, its state files.
    for (const wchar_t* d : {L"updates", L"app.prev", L"app.new", L"app.failed"}) remove_tree(cinder_home() + L"\\" + d);
    for (const wchar_t* f : {L"update.json", L"update.json.lock", L"update-request.json", L"update.lock"})
        DeleteFileW((cinder_home() + L"\\" + f).c_str());
    std::wstring app = app_dir();
    bool running_from_app = _wcsnicmp(self_path().c_str(), (app + L"\\").c_str(), app.size() + 1) == 0;
    if (!running_from_app) remove_tree(app);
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
                if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) remove_tree(p);
                else DeleteFileW(p.c_str());
            } while (FindNextFileW(h, &fd));
            FindClose(h);
        }
    }
    if (running_from_app) {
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
    return L"+" + lnk_name() + L" is uninstalled. Discord itself was not changed.";
}

struct Job { bool install; bool flag; };

DWORD WINAPI worker(LPVOID p) {
    Job j = *(Job*)p;
    delete (Job*)p;
    std::wstring r = j.install ? do_install(j.flag) : do_uninstall(j.flag);
    PostMessageW(S.wnd, kMsgDone, 0, (LPARAM) new std::wstring(r));
    return 0;
}

void refresh() {
    // Offer the channels whose Discord is installed, and any with a Cinder to repair or remove.
    for (int c = 0; c < kChannels; c++) S.offered[c] = !find_phoenix(c).version.empty() || !installed_version(c).empty();
    if (!S.offered[S.channel]) {   // the default (stable) when nothing else is: the "not installed" message
        int first = 0;
        while (first < kChannels && !S.offered[first]) first++;
        S.channel = first < kChannels ? first : 0;
        S.offered[S.channel] = true;
    }
    Phoenix p = find_phoenix(S.channel);
    S.phoenix = p.version.empty() ? L"" : p.version + L" (" + p.whose + L")";
    S.phoenix_dir = p.dir;
    S.installed = installed_version(S.channel);
    S.version = payload_version();
}

void start(bool install) {
    if (S.busy) return;
    if (install && S.phoenix.empty()) {
        S.status = S.channel == 0
                       ? L"Discord's new desktop app isn't installed for this Windows user yet. Install it, open it once, then run this again."
                       : std::wstring(L"Discord") + kChannelSuffix[S.channel] + L"'s new desktop app isn't installed for this Windows user yet. Install it, open it once, then run this again.";
        S.status_error = true;
        InvalidateRect(S.wnd, nullptr, FALSE);
        return;
    }
    std::wstring ask = S.channel == 0 ? (S.purge ? L"Uninstall Cinder and delete its settings and plugin data?"
                                                 : L"Uninstall Cinder? Your settings are kept.")
                                      : L"Uninstall " + lnk_name() + (S.purge ? L" and delete its own files" : L"") +
                                            L"? Settings and plugins are shared with Cinder and are kept.";
    if (!install && MessageBoxW(S.wnd, ask.c_str(), L"Cinder", MB_OKCANCEL | MB_ICONQUESTION) != IDOK)
        return;
    if (!close_cinder_discord()) return;
    S.busy = true;
    S.pct = -1;
    S.status_error = S.status_ok = false;
    SetTimer(S.wnd, kAnimTimer, 30, nullptr);
    HANDLE t = CreateThread(nullptr, 0, worker, new Job{install, install ? S.desktop : S.purge}, 0, nullptr);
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
    if (b >= kChStable && b <= kChCanary) return S.offered[b - kChStable];
    if (b == kUninstall || b == kLaunch || b == kPurge) return !S.installed.empty();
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
        row(L"Discord's new app", S.phoenix.empty() ? L"not installed" : S.phoenix, S.phoenix.empty() ? kDangerHot : kText);
        row(L"Installed Cinder", S.installed.empty() ? L"not installed" : display_version(S.installed), kText);
        row(L"This installer", display_version(S.version), kText);
        y = card.bottom + px(20);

        int bw = (rc.right - 2 * m - px(24)) / 3, bh = px(38);
        S.btn[kInstall] = {m, y, m + bw, y + bh};
        S.btn[kUninstall] = {m + bw + px(12), y, m + 2 * bw + px(12), y + bh};
        S.btn[kLaunch] = {m + 2 * bw + px(24), y, rc.right - m, y + bh};
        draw_button(g, dc, kInstall, S.installed.empty() ? L"Install" : L"Repair / Update", kAccent, kAccentHot);
        draw_button(g, dc, kUninstall, L"Uninstall", kDanger, kDangerHot);
        draw_button(g, dc, kLaunch, L"Start Cinder", kButton, kButtonHot);
        y += bh + px(14);
        S.btn[kDesktop] = {m, y, m + px(260), y + px(26)};
        draw_check(g, dc, kDesktop, S.desktop, L"Desktop shortcut");
        S.btn[kPurge] = {m + px(270), y, rc.right - m, y + px(26)};
        draw_check(g, dc, kPurge, S.purge, L"Uninstall: also delete my settings");
        y += px(42);

        COLORREF sc = S.status_error ? kDangerHot : S.status_ok ? kOk : kText;
        std::wstring st = S.busy ? S.status + L"" : S.status;
        if (st.empty())
            st = S.uninstall_mode ? L"Click Uninstall to remove Cinder. Discord itself is never changed."
                                  : kGateNote;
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
    case kInstall: start(true); break;
    case kUninstall: start(false); break;
    case kLaunch: launch(); break;
    case kDesktop: S.desktop = !S.desktop; break;
    case kPurge: S.purge = !S.purge; break;
    case kChStable: case kChPtb: case kChCanary:
        if (S.channel != b - kChStable) {
            S.channel = b - kChStable;
            S.status.clear();
            S.status_error = S.status_ok = false;
            refresh();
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
    HANDLE mutex = CreateMutexW(nullptr, TRUE, L"Local\\CinderInstaller");
    if (GetLastError() == ERROR_ALREADY_EXISTS) {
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
    RECT r{0, 0, px(600), px(464)};
    AdjustWindowRectExForDpi(&r, style, FALSE, 0, S.dpi);
    MONITORINFO mi{sizeof mi};
    GetMonitorInfoW(MonitorFromWindow(S.wnd, MONITOR_DEFAULTTOPRIMARY), &mi);
    int ww = r.right - r.left, wh = r.bottom - r.top;
    SetWindowPos(S.wnd, nullptr, mi.rcWork.left + (mi.rcWork.right - mi.rcWork.left - ww) / 2,
                 mi.rcWork.top + (mi.rcWork.bottom - mi.rcWork.top - wh) / 2, ww, wh, SWP_NOZORDER);
    ShowWindow(S.wnd, SW_SHOW);

    MSG msg;
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    Gdiplus::GdiplusShutdown(gdiplus);
    if (mutex) CloseHandle(mutex);
    return 0;
}
