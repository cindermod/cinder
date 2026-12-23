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
// Uninstall removes the shortcuts, the Apps & Features entry, Cinder\app, Cinder\builds and the files
// the launcher and the installers keep (kOurDirs, kOurFiles). Settings, plugin data, themes and logs
// stay unless "also delete all data" is ticked. An install made by install.ps1 is undone by that
// script first: only it knows how Discord's own shortcuts and links were. Nothing is deleted before
// Discord has them back.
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
#include <regex>
#include <string>
#include <tuple>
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
    std::wstring status, installed, version;
    std::wstring phoenix, phoenix_dir;   // "2.0.7 (Cinder's own copy)", empty: none; and its folder
    bool status_error = false, status_ok = false;
    int tick = 0;   // progress animation frame while busy
    int pct = -1;   // known progress (0..100) while busy, -1: animated bar
    int channel = 0;                  // kChannelId index
    bool registered = false;          // in Windows' settings: also after an uninstall that something stopped halfway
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
// A full path (C:\... or \\server\...) to a folder. Without it every path below would start at the drive.
bool home_known() {
    std::wstring p = local_app();
    if (p.size() < 4 || !((p[1] == L':' && p[2] == L'\\') || (p[0] == L'\\' && p[1] == L'\\'))) return false;
    DWORD a = GetFileAttributesW(p.c_str());
    return a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY);
}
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

bool write_file(const std::wstring& path, const uint8_t* data, size_t size, bool flush = false) {
    HANDLE f = CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (f == INVALID_HANDLE_VALUE) return false;
    bool ok = true;
    while (size && ok) {
        DWORD chunk = (DWORD)std::min<size_t>(size, 1 << 24), wrote = 0;
        ok = WriteFile(f, data, chunk, &wrote, nullptr) && wrote == chunk;
        data += chunk;
        size -= chunk;
    }
    if (flush && ok) ok = FlushFileBuffers(f) != 0;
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

bool make_shortcut(const std::wstring& lnk, const std::wstring& target, const std::wstring& dir, const std::wstring& desc,
                   const std::wstring& args = L"", const std::wstring& icon = L"") {
    IShellLinkW* sl = nullptr;
    if (FAILED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&sl)))) return false;
    sl->SetPath(target.c_str());
    sl->SetWorkingDirectory(dir.c_str());
    sl->SetDescription(desc.c_str());
    sl->SetArguments(args.c_str());
    sl->SetIconLocation((icon.empty() ? target : icon).c_str(), 0);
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
// Whether one was stopped.
bool stop_cinder_watcher() {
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
            stopped = TerminateProcess(p, 0) || stopped;
            WaitForSingleObject(p, 5000);
        }
        CloseHandle(p);
    }
    CloseHandle(snap);
    return stopped;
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
// One JSON object, written by install.ps1 and the launcher. This installer needs a few strings of it
// and changes one, so everything else in the file stays as it is. A file that is not whole (cut off)
// is one the launcher reads as empty: it is never edited, but replaced by a complete one (change_settings).
// ok: whether nothing went wrong with reading it (a missing file, or one that is in use, is not an empty one).
// all: whether that is the whole file. At most kReadMax of it is read.
constexpr size_t kReadMax = 1u << 20;
std::string read_text(const std::wstring& path, bool* ok = nullptr, bool* all = nullptr) {
    std::string s;
    if (ok) *ok = false;
    if (all) *all = false;
    HANDLE f = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
    if (f == INVALID_HANDLE_VALUE) return s;
    char buf[4096];
    DWORD n = 0;
    BOOL read = TRUE;
    // (one byte more than kReadMax: only then it is known whether the file ends there)
    while (s.size() <= kReadMax && (read = ReadFile(f, buf, sizeof buf, &n, nullptr)) && n > 0) s.append(buf, n);
    if (ok) *ok = read != FALSE;
    if (all) *all = read != FALSE && s.size() <= kReadMax;
    if (s.size() > kReadMax) s.resize(kReadMax);
    CloseHandle(f);
    return s;
}

std::wstring json_unescape(const std::string& text);

// A strict JSON reader: s is one whole object, as Python's json reads it. member (optional) gets the
// text of the value of a member of that object; the last one counts when a name is there twice.
struct JsonReader {
    const std::string& s;
    std::string name;
    size_t i = 0, at = 0, from = 0, to = 0;   // (at: where the member's name starts)
    bool found = false;

    void space() { while (i < s.size() && (s[i] == ' ' || s[i] == '\t' || s[i] == '\r' || s[i] == '\n')) i++; }
    bool eat(char c) { space(); return i < s.size() && s[i] == c ? (i++, true) : false; }
    bool word(const char* w) { size_t n = strlen(w); return s.compare(i, n, w) == 0 ? (i += n, true) : false; }
    bool digits() { size_t at = i; while (i < s.size() && s[i] >= '0' && s[i] <= '9') i++; return i > at; }
    bool string() {   // i after the opening quote
        for (; i < s.size(); i++) {
            unsigned char c = (unsigned char)s[i];
            if (c == '"') { i++; return true; }
            if (c < 0x20) return false;
            if (c != '\\') continue;
            if (++i >= s.size()) return false;
            if (s[i] == 'u') {
                for (int k = 0; k < 4; k++) if (++i >= s.size() || !isxdigit((unsigned char)s[i])) return false;
            } else if (!memchr("\"\\/bfnrt", s[i], 8)) return false;
        }
        return false;
    }
    bool number() {
        if (s[i] == '-') i++;
        if (i < s.size() && s[i] == '0') i++;
        else if (!digits()) return false;
        if (i < s.size() && s[i] == '.') { i++; if (!digits()) return false; }
        if (i < s.size() && (s[i] == 'e' || s[i] == 'E')) {
            i++;
            if (i < s.size() && (s[i] == '+' || s[i] == '-')) i++;
            return digits();
        }
        return true;
    }
    bool value(int depth) {
        space();
        if (i >= s.size() || depth > 50) return false;
        char c = s[i];
        if (c == '"') { i++; return string(); }
        if (c == '{') { i++; return object(depth); }
        if (c == '[') {
            i++;
            if (eat(']')) return true;
            do { if (!value(depth + 1)) return false; } while (eat(','));
            return eat(']');
        }
        return word("true") || word("false") || word("null") || number();
    }
    bool object(int depth) {   // i after the opening brace
        if (eat('}')) return true;
        do {
            if (!eat('"')) return false;
            size_t k = i;
            if (!string()) return false;
            std::string key = s.substr(k, i - k - 1);
            if (!eat(':')) return false;
            space();
            size_t v = i;
            if (!value(depth + 1)) return false;
            if (depth == 0 && (key == name || (key.find('\\') != std::string::npos && json_unescape(key) == widen(name)))) { at = k - 1; from = v; to = i; found = true; }
        } while (eat(','));
        return eat('}');
    }
    bool whole() {
        if (!s.empty() && !MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s.data(), (int)s.size(), nullptr, 0)) return false;
        i = 0;
        if (!eat('{') || !object(0)) return false;
        space();
        return i == s.size();
    }
};

bool json_whole(const std::string& s) { return JsonReader{s, {}}.whole(); }

bool json_member(const std::string& s, const std::string& name, size_t* from, size_t* to) {
    JsonReader r{s, name};
    if (!r.whole() || !r.found) return false;
    *from = r.from;
    *to = r.to;
    return true;
}

std::wstring json_string(const std::string& s, const std::string& name) {   // "" when it is not there or no string
    size_t a, b;
    if (!json_member(s, name, &a, &b) || b - a < 2 || s[a] != '"') return {};
    return json_unescape(s.substr(a + 1, b - a - 2));
}
std::wstring json_unescape(const std::string& text) {   // what is between the quotes
    std::wstring raw = widen(text), out;
    for (size_t i = 0; i < raw.size(); i++) {
        if (raw[i] != L'\\' || i + 1 >= raw.size()) { out += raw[i]; continue; }
        wchar_t c = raw[++i];
        if (c == L'u' && i + 4 < raw.size()) { out += (wchar_t)wcstoul(raw.substr(i + 1, 4).c_str(), nullptr, 16); i += 4; }
        else out += c == L'n' ? L'\n' : c == L't' ? L'\t' : c == L'r' ? L'\r' : c == L'b' ? L'\b' : c == L'f' ? L'\f' : c;
    }
    return out;
}

std::string json_quote(const std::wstring& w) {
    int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), nullptr, 0, nullptr, nullptr);
    std::string u(n, 0), r = "\"";
    WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), u.data(), n, nullptr, nullptr);
    for (char c : u) { if (c == '\\' || c == '"') r += '\\'; r += c; }   // (paths and commands: no control characters)
    return r + "\"";
}

// s, a whole object, with this member set.
std::string json_set(std::string s, const std::string& name, const std::string& value) {
    size_t a, b;
    if (json_member(s, name, &a, &b)) return s.replace(a, b - a, value);
    size_t open = s.find('{'), next = s.find_first_not_of(" \t\r\n", open + 1);
    return s.insert(open + 1, "\"" + name + "\": " + value + (s[next] == '}' ? "" : ", "));
}

// s, a whole object, without this member, however often it has it.
std::string json_remove(std::string s, const std::string& name) {
    for (;;) {
        JsonReader r{s, name};
        if (!r.whole() || !r.found) return s;
        size_t from = r.at, to = s.find_first_not_of(" \t\r\n", r.to);
        if (s[to] == ',') to = s.find_first_not_of(" \t\r\n", to + 1);
        else {   // the last one: the comma before it goes
            to = r.to;
            size_t before = s.find_last_not_of(" \t\r\n", from - 1);
            if (s[before] == ',') from = before;
        }
        s.erase(from, to - from);
    }
}

std::wstring launcher_json(int ch) { return cinder_home(ch) + L"\\launcher.json"; }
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

// Longer than what is read here: whether it is whole is not known, so it is never taken for a broken one.
bool too_big(const std::wstring& path) {
    WIN32_FILE_ATTRIBUTE_DATA a;
    return GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &a) && !(a.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) &&
           (a.nFileSizeHigh || a.nFileSizeLow > kReadMax);
}

// launcher.json, read once: what is decided and written comes from this one read.
// known: it was read to its end, or it is not there. Without it nobody knows what is in it.
struct Launcher { bool known = false, there = false, whole = false, big = false; std::string raw, text; };
Launcher read_launcher(int ch) {
    Launcher r;
    std::wstring path = launcher_json(ch);
    bool ok, all;
    r.raw = read_text(path, &ok, &all);
    DWORD why = ok || GetFileAttributesW(path.c_str()) != INVALID_FILE_ATTRIBUTES ? ERROR_SUCCESS : GetLastError();
    r.there = why != ERROR_FILE_NOT_FOUND && why != ERROR_PATH_NOT_FOUND;
    r.known = ok || !r.there;
    r.big = r.there && ((ok && !all) || too_big(path));
    r.text = r.raw.compare(0, 3, "\xEF\xBB\xBF") == 0 ? r.raw.substr(3) : r.raw;   // (a byte order mark: the launcher reads past it)
    r.whole = all && json_whole(r.text);   // (the start of a file says nothing about its end)
    return r;
}

// The settings in it, always a whole object. Of a broken or missing one, what install.ps1 wrote there
// (Register-Cinder), by its own record install.json, or empty for an install made by this exe: the
// launcher's defaults. *known: false when install.json is needed, and there, but can't be read.
std::string settings_of(int ch, const Launcher& now, bool* known = nullptr) {
    if (known) *known = true;
    if (now.whole) return now.text;
    std::wstring record = cinder_home(ch) + L"\\install.json";
    bool ok, all;
    std::string rec = read_text(record, &ok, &all), s = "{}";
    if (known) *known = ok || !exists(record);
    if (rec.compare(0, 3, "\xEF\xBB\xBF") == 0) rec.erase(0, 3);
    if (!all || !json_whole(rec)) return s;
    std::wstring phoenix = json_string(rec, "phoenix"), script = cinder_home(ch) + L"\\install.ps1";
    std::wstring exe = L"\"" + cinder_home(ch) + L"\\app\\Cinder.exe\"";
    if (ch == 0 && json_string(rec, "mode") == L"Replace") {
        s = json_set(s, "url_icon", json_quote(exe + L",0"));
        s = json_set(s, "url_handler", json_quote(exe + L" -- --url -- \"%1\""));
    }
    if (exists(script)) s = json_set(s, "check_update", json_quote(script));
    s = json_set(s, "app_access", json_string(rec, "gate") == L"Open" ? "true" : "false");
    if (!phoenix.empty() && !same_folder(phoenix, discord_dir(ch))) s = json_set(s, "source", json_quote(phoenix));
    return s;
}
std::string settings(int ch, bool* as_is = nullptr) {   // only to look at: what is written comes from change_settings
    Launcher now = read_launcher(ch);
    if (as_is) *as_is = now.whole;
    return settings_of(ch, now);
}

// Both files whole, byte by byte, whatever their size. False as well when a read fails: then nobody knows.
bool same_content(const std::wstring& a, const std::wstring& b) {
    HANDLE f[2];
    const std::wstring* path[2] = {&a, &b};
    for (int i = 0; i < 2; i++)
        f[i] = CreateFileW(path[i]->c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
    bool same = f[0] != INVALID_HANDLE_VALUE && f[1] != INVALID_HANDLE_VALUE;
    std::vector<char> buf[2] = {std::vector<char>(1 << 16), std::vector<char>(1 << 16)};
    while (same) {
        DWORD n[2] = {};
        for (int i = 0; i < 2; i++) same = same && ReadFile(f[i], buf[i].data(), (DWORD)buf[i].size(), &n[i], nullptr);
        if (!same || (n[0] == 0 && n[1] == 0)) break;
        same = n[0] == n[1] && memcmp(buf[0].data(), buf[1].data(), n[0]) == 0;
    }
    for (HANDLE h : f)
        if (h != INVALID_HANDLE_VALUE) CloseHandle(h);
    return same;
}

// Saves a file before something takes its place, as patcher/keep.py: a backup is written once, read back, and
// never written over. As to, or to-1, to-2, ... beside it. False: not saved, and the caller changes nothing.
bool keep_once(const std::wstring& src, const std::wstring& to) {
    for (int n = 0; n < 1000; n++) {
        std::wstring copy = to + (n ? L"-" + std::to_wstring(n) : L"");
        if (CopyFileW(src.c_str(), copy.c_str(), TRUE)) {
            if (same_content(copy, src)) return true;
            DeleteFileW(copy.c_str());   // this run's own
            return false;
        }
        if (GetLastError() != ERROR_FILE_EXISTS && GetLastError() != ERROR_ALREADY_EXISTS && !exists(copy)) return false;
        if (same_content(copy, src)) return true;     // saved before
    }
    return false;
}

// Puts s in the place of launcher.json as it was read (was): the file is always a whole one, and a broken one is kept
// beside it. False: nothing was replaced (it is another one than was read, so s is not made from it, or something has it
// open), or somebody wrote it right after.
bool save_settings(int ch, const Launcher& was, const std::string& s) {
    std::wstring path = launcher_json(ch), tmp = path + L".new";
    make_dirs(cinder_home(ch));
    if (was.there && !was.whole && !keep_once(path, path + L".broken")) return false;
    bool ok = write_file(tmp, (const uint8_t*)s.data(), s.size(), true);
    if (ok) {   // right before: the launcher, or the user, can have written it since
        Launcher now = read_launcher(ch);
        // (one that was not there is not replaced either)
        ok = now.known && now.there == was.there && now.raw == was.raw && MoveFileExW(tmp.c_str(), path.c_str(), (was.there ? MOVEFILE_REPLACE_EXISTING : 0) | MOVEFILE_WRITE_THROUGH);
    }
    if (!ok) {
        DeleteFileW(tmp.c_str());
        return false;
    }
    Launcher now = read_launcher(ch);
    return !now.known || now.raw == s;   // (it is in place, also when something has it open again already)
}

// Changes launcher.json: change gets the settings and returns them as they should be. A broken one is replaced, and so is
// a missing one that install.ps1 had written. A file that can't be read or replaced now (a scanner or a backup has it), or
// that somebody writes meanwhile, is read again a moment later, and may be right by then. False when it could not be
// saved: then nothing was changed.
// *big: it is longer than what is read here, or would be. Then it is never written: whether it is whole isn't known, and
// the next start would take it for broken. look: says what is wrong already, and writes nothing.
template <class Change> bool change_settings(int ch, Change change, bool* big = nullptr, bool look = false) {
    if (big) *big = false;
    for (int n = 0; n < 4; n++) {
        if (n) Sleep(200);
        Launcher was = read_launcher(ch);
        bool known;
        std::string s = settings_of(ch, was, &known);
        if (!was.big && (!was.known || !known)) continue;
        std::string want = change(s);
        if (was.big || want.size() > kReadMax) {
            if (big) *big = true;
            return false;
        }
        if (look || (want == s && (was.whole || (!was.there && s == "{}")))) return true;
        if (n < 3 && save_settings(ch, was, want)) return true;   // (the last time it only looks)
    }
    return false;
}

// ---- Phoenix --------------------------------------------------------------------------------
bool is_file(const std::wstring& p) {
    DWORD a = GetFileAttributesW(p.c_str());
    return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY);
}

// Discord's exe in a phoenix-<a.b.c> folder, as the launcher finds it (patcher/buildinfo.py app_exe): the one that
// discord-packaging.json names, else ch's, else any channel's. Empty when none is there: not a finished build.
std::wstring app_exe(const std::wstring& dir, int ch = 0) {
    bool all;
    std::string s = read_text(dir + L"\\discord-packaging.json", nullptr, &all);
    std::wstring name = all ? json_string(s, "runtime_executable") : L"";
    if (name.size() > 4 && name.find_first_of(L"\\/:") == std::wstring::npos && _wcsicmp(name.c_str() + name.size() - 4, L".exe") == 0 && is_file(dir + L"\\" + name)) return name;
    for (const wchar_t* n : {kDiscordExe[ch], kDiscordExe[0], kDiscordExe[1], kDiscordExe[2]})
        if (is_file(dir + L"\\" + n)) return n;
    return {};
}

// Phoenix in a folder, as "a.b.c": the build Discord's updater finished last (install-state\phoenix.toml
// "next"), else the newest, as the launcher picks it (patcher/buildinfo.py pick_version). Only finished
// builds count: exactly phoenix-<a.b.c>, any digits (not .partial or .old), with Discord's exe in it (app_exe).
// pin: launcher.json's, the build to keep while it is there (launcher/cinder.py pick_build).
std::wstring newest_phoenix(std::wstring dir, const std::wstring& pin) {
    if (dir.empty()) return {};
    dir += L"\\";
    std::string toml = "\n" + read_text(dir + L"install-state\\phoenix.toml");
    std::wstring next;
    for (size_t at = 0; next.empty() && (at = toml.find('\n', at)) != std::string::npos;) {
        at = toml.find_first_not_of(" \t\r\n", at);
        if (at == std::string::npos) break;
        size_t eq = toml.compare(at, 4, "next") == 0 ? toml.find_first_not_of(" \t", at + 4) : std::string::npos;
        if (eq == std::string::npos || toml[eq] != '=') continue;
        size_t q = toml.find_first_not_of(" \t", eq + 1), end = q == std::string::npos ? q : toml.find('"', q + 1);
        if (end != std::string::npos && toml[q] == '"') next = widen(toml.substr(q + 1, end - q - 1));
    }
    if (next.compare(0, 8, L"phoenix-") == 0) next = next.substr(8);
    WIN32_FIND_DATAW fd;
    HANDLE h = FindFirstFileW((dir + L"phoenix-*").c_str(), &fd);
    if (h == INVALID_HANDLE_VALUE) return {};
    std::wstring best;
    // as sorted() in pick_version: by the numbers, then by the name (phoenix-02.0.9 is a build too, before phoenix-2.0.9)
    static const std::wregex re(L"phoenix-([0-9]{1,18})\\.([0-9]{1,18})\\.([0-9]{1,18})");
    std::tuple<unsigned long long, unsigned long long, unsigned long long, std::wstring> best_v;
    bool recorded = false;
    do {
        if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) continue;
        std::wstring name = fd.cFileName;
        std::wsmatch m;
        if (!std::regex_match(name, m, re)) continue;
        if (app_exe(dir + name).empty()) continue;
        if (name == pin) { best = name.substr(8); break; }
        if (name.substr(8) == next) { best = next; recorded = true; continue; }
        auto v = std::make_tuple(std::stoull(m[1]), std::stoull(m[2]), std::stoull(m[3]), name);
        if (!recorded && (best.empty() || v > best_v)) { best_v = v; best = name.substr(8); }
    } while (FindNextFileW(h, &fd));
    FindClose(h);
    return best;
}

// The Phoenix the launcher will use, and its folder: the one launcher.json names while it is there,
// else Discord's own, else the copy install.ps1 downloaded into Cinder's folder (its marker file says
// so). Never a folder that only happens to be called phoenix.
struct Phoenix { std::wstring version, dir, whose; };
Phoenix find_phoenix(int ch, const std::string& cfg) {
    std::wstring named = json_string(cfg, "source"), pin = json_string(cfg, "pin"), own = cinder_home(ch) + L"\\phoenix";
    auto marked = [](const std::wstring& dir) { return exists(dir + L"\\.cinder-phoenix"); };
    for (const std::wstring& dir : {named, discord_dir(ch), own}) {
        std::wstring v = newest_phoenix(dir, pin);
        if (v.empty()) continue;
        if (same_folder(dir, discord_dir(ch))) return {v, dir, L"installed by Discord"};
        if (marked(dir)) return {v, dir, L"Cinder's own copy"};
        if (dir == named) return {v, dir, L"in " + dir};
    }
    return {};
}
Phoenix find_phoenix(int ch) { return find_phoenix(ch, settings(ch)); }

// The launcher looks in Discord's own folder unless launcher.json names another: make sure it uses the
// one found here (Cinder's own copy, after launcher.json went away; Discord's, when the folder
// launcher.json names is gone). It is looked for now, with the settings as they are now: what the window
// shows can be old (a drive that is back since). See change_settings.
bool remember_phoenix(bool* big = nullptr, bool look = false) {
    int ch = S.channel;
    return change_settings(ch, [ch](const std::string& s) {
        std::wstring dir = find_phoenix(ch, s).dir, named = json_string(s, "source");
        return dir.empty() || same_folder(named.empty() ? discord_dir(ch) : named, dir) ? s : json_set(s, "source", json_quote(dir));
    }, big, look);
}

// "paused": Cinder waits for a release that supports this Discord build, and Discord starts without it. install.ps1
// sends people to this installer then, and takes it away too when it installs (Register-Cinder). "pin" stays: a choice.
bool end_pause() {
    return change_settings(S.channel, [](const std::string& s) { return json_remove(s, "paused"); });
}

// An install.ps1 install that opens Discord's links in Cinder (launcher.json url_handler): Discord
// points discord:// at its own exe each time it starts, which is Cinder's build. The watcher puts it
// back every round (launcher/cinder.py reassert_url_handler), but it is stopped here and starts again
// only after the patch. As there: only over a value that points into Cinder's folder.
void restore_url_handler() {
    std::string cfg = settings(S.channel);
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
        return L"Some features are unavailable in this version of Discord " + counts + L". Details: " +
               cinder_home() + L"\\launcher.log";
    return L"Cinder works with this version of Discord " + counts + L".";
}

// Result text: prefix "!" marks an error, "+" a success.
std::wstring do_install(bool desktop) {
    bool big;
    auto unsaved = [&] {
        return L"!Nothing was changed: Cinder's settings could not be saved. " +
               (big ? launcher_json(S.channel) + L" is too big (over 1 MB). Move it away, then try again." : L"Close programs that use " + launcher_json(S.channel) + L", then try again.");
    };
    if (!remember_phoenix(&big, true)) return unsaved();   // (known already: nothing is unpacked or stopped for it)
    bool known;
    Launcher now = read_launcher(S.channel);
    std::string cfg = settings_of(S.channel, now, &known);
    // (only when it is known which folder is meant)
    if (now.known && known && find_phoenix(S.channel, cfg).version.empty()) return L"!Nothing was changed: Discord's new desktop app is not there any more. Open Discord once, then try again.";
    std::wstring app = app_dir(), fresh = app + L".new", old = app + L".old";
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
    bool watched = stop_cinder_watcher();
    auto watch_again = [&] { if (watched && exists(app + L"\\Cinder.exe")) start_watcher(app + L"\\Cinder.exe", app); };   // (nothing was replaced)
    // Before anything is replaced: without it Cinder may not find Discord. And only now: the watcher could write there too.
    if (!remember_phoenix(&big)) {
        remove_tree(fresh);
        watch_again();
        return unsaved();
    }
    remove_tree(old);
    if (exists(app) && !MoveFileExW(app.c_str(), old.c_str(), 0)) {
        remove_tree(fresh);
        watch_again();
        return L"!Setup could not replace Cinder's files. Close any open copies of Cinder and try again.";
    }
    if (!MoveFileExW(fresh.c_str(), app.c_str(), 0)) {
        if (exists(old)) MoveFileExW(old.c_str(), app.c_str(), 0);
        watch_again();
        return L"!Setup could not move Cinder's files into place. Close Cinder and try again.";
    }
    if (!remove_tree(old)) MoveFileExW(old.c_str(), nullptr, MOVEFILE_DELAY_UNTIL_REBOOT);
    // A fresh app: the self-update's way back (app.prev) and its state (an "applying" left by an
    // applier stopped above) belong to the old one; the next watcher must not roll this one back.
    for (const wchar_t* d : {L"app.prev", L"app.new", L"app.failed"}) remove_tree(cinder_home() + L"\\" + d);
    DeleteFileW((cinder_home() + L"\\update.json").c_str());
    restore_url_handler();
    bool awake = end_pause();   // (only now: the old files don't support that Discord)
    const std::wstring paused = L"!Cinder is installed, but it may still be paused, and Discord then starts without it: Cinder's settings could not be saved. Close programs that use " +
                                launcher_json(S.channel) + L", then select Repair / Update.";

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
    std::wstring cmd = L"\"" + exe + L"\" --build-only";
    if (!CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, app.c_str(), &si, &pi))
        return !awake ? paused : L"+Cinder is installed. Open \"" + lnk_name() + L"\" from the Start Menu. The first launch takes about 2 minutes.";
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
    if (!awake) return paused;
    if (code != 0)
        return L"!Cinder is installed, but setup for Discord failed. Select Repair / Update to retry. See " + cinder_home() + L"\\launcher.log";
    std::wstring scan = scan_result();
    return L"+Cinder is ready. Open \"" + lnk_name() + L"\" from the Start Menu." + (scan.empty() ? L"" : L"\n" + scan);
}

// What an uninstall removes from Cinder's folder without "purge", besides app: the same names as
// install.ps1's $CinderDirs and $CinderFiles (launcher/tests/test_uninstall_lists.py compares them).
// Settings, plugins, themes and the logs of the launcher and the runtime stay. takeover goes only when it is
// empty: what is still in it was not given back.
constexpr const wchar_t* kOurDirs[] = {L"builds", L"updates", L"app.prev", L"app.new", L"app.old", L"app.failed"};
constexpr const wchar_t* kOurFiles[] = {
    L"launcher.json", L"launcher-state.json", L"launcher-state.json.lock", L"launcher.lock", L"watch.lock", L"open.lock", L"waiting.lock",
    L"update.json", L"update.json.lock", L"update-request.json", L"update.lock", L"update-stage.lock",
    L"progress.txt", L"progress-detail.txt", L"install.log", L"install.log.1", L"cinder.ico",
    // written beside a file and renamed over it: left behind when that was cut short
    L"launcher.json.tmp", L"launcher.json.<mkstemp>.tmp", L"launcher-state.<mkstemp>.tmp", L"update.json.<mkstemp>.tmp",
    L"update-request.json.tmp", L"update-request.json.<mkstemp>.tmp", L"update-request.json.<seconds>.<guid>.taking",
    L"install.json.<mkstemp>.tmp", L"install.ps1.<mkstemp>.tmp", L"progress.txt.tmp", L"launcher.json.new", L"install.json.new",
    L".log-<guid>",
    // one that could not be read, kept beside the new one
    L"launcher.json.broken", L"launcher.json.broken-<n>", L"install.json.broken", L"install.json.broken-<n>"};
// What the runtime keeps there, removed with "purge": the same names as install.ps1's $CinderData. Anything
// else stays, and the result names it: Cinder's folder also has things that are not Cinder's, like the key
// a developer's PC signs patch maps with (map-signing, tools/mapkey.py).
constexpr const wchar_t* kOurData[] = {
    L"settings.json", L"settings.json.tmp", L"settings.json.damaged-<ms>-0", L"settings.json.damaged-<ms>-<nn>",
    L"settings.json.last-good.json", L"settings.json.last-good.json.tmp", L"datastore.json", L"datastore.json.tmp", L"datastore.json.bad-<seconds>",
    L"msglog.jsonl", L"notification-log.json", L"notification-log.json.tmp", L"health.json", L"health.json.tmp", L"errors.json",
    L"import-vencord.json", L"import-vencord.imported.json", L"vpcore.log", L"vpcore.log.1", L"launcher.log", L"launcher.log.1",
    L"core.lock", L"vp-symbols.json", L"dev-page", L"userplugins", L"themes"};

// Whether name is the one in pattern. (Not Windows' own matching, which also looks at short names.)
// What changes in a name is exactly as Cinder writes it, so that no name somebody gave a file matches: <mkstemp> 8
// characters (Python's tempfile), <guid> 32 hex digits, <seconds> a unix time, <ms> one in milliseconds, <n> a number up to 999,
// <nn> one up to 99 (neither is ever 0). The same rules as
// install.ps1's Is-CinderName. (No file on Windows has a "<" in its name.)
bool matches(const wchar_t* pattern, const wchar_t* name) {
    struct Part { const wchar_t *token, *chars; size_t min, max; };
    static constexpr Part kParts[] = {{L"<mkstemp>", L"0123456789abcdefghijklmnopqrstuvwxyz_", 8, 8}, {L"<guid>", L"0123456789abcdef", 32, 32},
                                      {L"<seconds>", L"0123456789", 10, 10}, {L"<ms>", L"0123456789", 13, 13},
                                      {L"<n>", L"0123456789", 1, 3}, {L"<nn>", L"0123456789", 1, 2}};
    for (; *pattern && *pattern != L'<'; pattern++, name++)
        if (towlower(*pattern) != towlower(*name)) return false;
    if (!*pattern) return !*name;
    for (const Part& p : kParts) {
        size_t len = wcslen(p.token), n = wcsspn(name, p.chars);
        if (wcsncmp(pattern, p.token, len) != 0) continue;
        return n >= p.min && n <= p.max && !(p.min != p.max && *name == L'0') && matches(pattern + len, name + n);
    }
    return false;
}

// The names in dir, without "." and "..".
std::vector<std::pair<std::wstring, bool>> entries(const std::wstring& dir) {   // (name, it is a folder)
    std::vector<std::pair<std::wstring, bool>> out;
    WIN32_FIND_DATAW fd;
    HANDLE h = FindFirstFileW((dir + L"\\*").c_str(), &fd);
    if (h == INVALID_HANDLE_VALUE) return out;
    do {
        std::wstring name = fd.cFileName;
        if (name != L"." && name != L"..") out.push_back({name, (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0});
    } while (FindNextFileW(h, &fd));
    FindClose(h);
    return out;
}

std::wstring path_leaf(const std::wstring& p) { return p.substr(p.find_last_of(L'\\') + 1); }

// Deletes the files (not folders) in dir that match name, as matches() has it. Returns those it could not, one per line.
std::wstring delete_files(const std::wstring& dir, const std::wstring& name) {
    std::wstring stuck;
    for (const auto& [entry, folder] : entries(dir)) {
        std::wstring path = dir + L"\\" + entry;
        if (!folder && matches(name.c_str(), entry.c_str()) && !DeleteFileW(path.c_str()) && exists(path)) stuck += L"\n" + path;
    }
    return stuck;
}

// install.ps1 -Uninstall, for an install that script made: it gives Discord its shortcuts and
// discord:// back from the record in install.json, which goes away below. Returns its exit code: 0 when it
// finished; with anything else nothing more is deleted (3: something could not be put back). "purge" is done here afterwards (the script could not delete this running program); it only
// tells the script to take along a copy of Discord's app that it downloaded.
DWORD undo_script_install(bool purge) {
    std::wstring cmd = L"\"" + env(L"SystemRoot") + L"\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" +
                       cinder_home() + L"\\install.ps1\" -Uninstall -Yes" + (purge ? L"" : L" -KeepPhoenix") +
                       (S.channel ? std::wstring(L" -Channel ") + kChannelId[S.channel] : L"");
    STARTUPINFOW si{sizeof si};
    PROCESS_INFORMATION pi{};
    if (!CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, cinder_root().c_str(), &si, &pi)) return 1;
    DWORD code = 1;
    if (WaitForSingleObject(pi.hProcess, 5 * 60 * 1000) != WAIT_OBJECT_0) TerminateProcess(pi.hProcess, 1);
    else GetExitCodeProcess(pi.hProcess, &code);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return code;
}

// What starts Discord itself, as install.ps1 Discord-Own; target empty: Discord is not installed.
struct Own { std::wstring target, args, dir, icon; };
Own discord_own() {
    auto file = [](const std::wstring& p) {
        DWORD a = GetFileAttributesW(p.c_str());
        return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY);
    };
    std::wstring dir = local_app() + L"\\" + kDiscordDir[S.channel], exe = kDiscordExe[S.channel], ico = dir + L"\\app.ico";
    if (!file(ico)) ico.clear();
    if (file(dir + L"\\" + exe)) return {dir + L"\\" + exe, L"", dir, ico};
    if (file(dir + L"\\Update.exe")) return {dir + L"\\Update.exe", L"--processStart " + exe, dir, ico};
    std::wstring v = newest_phoenix(dir, L""), build = dir + L"\\phoenix-" + v;
    return !v.empty() ? Own{build + L"\\" + app_exe(build, S.channel), L"", build, ico} : Own{};   // (it has one: newest_phoenix)
}

// Discord's own shortcuts that open Cinder now, whatever install.json says (it can be broken or gone).
std::vector<std::wstring> taken_shortcuts() {
    std::vector<std::wstring> out;
    if (S.channel != 0) return out;   // a PTB/canary Cinder takes over nothing
    std::wstring programs = known_folder(FOLDERID_Programs), exe = app_dir() + L"\\Cinder.exe";
    for (const std::wstring& dir : {programs, programs + L"\\Discord Inc", known_folder(FOLDERID_Desktop),
                                    known_folder(FOLDERID_RoamingAppData) + L"\\Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar"}) {
        std::wstring lnk = dir + L"\\Discord.lnk";
        IShellLinkW* sl = nullptr;
        IPersistFile* pf = nullptr;
        wchar_t to[MAX_PATH * 2] = L"";
        if (exists(lnk) && SUCCEEDED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&sl))) &&
            SUCCEEDED(sl->QueryInterface(IID_PPV_ARGS(&pf))) && SUCCEEDED(pf->Load(lnk.c_str(), STGM_READ)) &&
            sl->GetPath(to, MAX_PATH * 2, nullptr, SLGP_RAWPATH) == S_OK && _wcsicmp(to, exe.c_str()) == 0)
            out.push_back(lnk);
        if (pf) pf->Release();
        if (sl) sl->Release();
    }
    return out;
}

bool contains(const std::wstring& in, const std::wstring& what) {   // in any case
    return std::search(in.begin(), in.end(), what.begin(), what.end(), [](wchar_t a, wchar_t b) { return towlower(a) == towlower(b); }) != in.end();
}

// discord:// opens something in this Cinder's folder (Cinder.exe, or a build: Discord registers itself), or has its
// icon from there. Either can be somebody else's by now, so each is looked at, and changed, on its own.
const std::wstring kLink = L"Software\\Classes\\discord", kLinkCommand = kLink + L"\\shell\\open\\command", kLinkIcon = kLink + L"\\DefaultIcon";
bool link_taken(const std::wstring& key) {
    wchar_t now[2048];
    DWORD n = sizeof now;
    if (RegGetValueW(HKEY_CURRENT_USER, key.c_str(), nullptr, RRF_RT_REG_SZ, nullptr, now, &n) != ERROR_SUCCESS) return false;
    auto has = [&](const std::wstring& what) { return contains(now, what); };
    return has(cinder_home() + L"\\") && !(S.channel == 0 && (has(cinder_home() + L"\\ptb\\") || has(cinder_home() + L"\\canary\\")));
}

// How many keys are in a key, and values other than these; -1 without the key.
int reg_left(const std::wstring& key, std::initializer_list<const wchar_t*> but = {}) {
    HKEY k;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, key.c_str(), 0, KEY_READ, &k) != ERROR_SUCCESS) return -1;
    DWORD keys = 0, values = 0;
    RegQueryInfoKeyW(k, nullptr, nullptr, nullptr, &keys, nullptr, nullptr, &values, nullptr, nullptr, nullptr, nullptr);
    for (const wchar_t* n : but)
        if (values && RegQueryValueExW(k, n, nullptr, nullptr, nullptr, nullptr) == ERROR_SUCCESS) values--;
    RegCloseKey(k);
    return (int)(keys + values);
}

// Removes the default value of a key under discord://, and the keys above it as far as nothing else is in them.
void remove_link(std::wstring key) {
    RegDeleteKeyValueW(HKEY_CURRENT_USER, key.c_str(), L"");
    for (; key.size() > kLink.size() && reg_left(key) == 0; key.resize(key.rfind(L'\\')))
        if (RegDeleteKeyW(HKEY_CURRENT_USER, key.c_str()) != ERROR_SUCCESS) return;
    // (what is left then only says "a link", and opens nothing)
    if (reg_left(kLink, {L"", L"URL Protocol"}) == 0) RegDeleteKeyW(HKEY_CURRENT_USER, kLink.c_str());
}

// Gives Discord whatever still opens Cinder: its shortcuts start its own exe again, and so does
// discord:// (without Discord Cinder's part of it goes). Returns what could not be done, one line each.
std::wstring give_back() {
    std::wstring left;
    Own own = discord_own();
    for (const std::wstring& lnk : taken_shortcuts()) {
        if (own.target.empty()) { left += L"\n" + lnk + L": install Discord, or delete this shortcut."; continue; }
        make_shortcut(lnk, own.target, own.dir, L"Discord", own.args, own.icon);
    }
    if (!own.target.empty()) for (const std::wstring& lnk : taken_shortcuts()) left += L"\n" + lnk + L": could not be changed. Is it write-protected?";
    for (const std::wstring& key : {kLinkCommand, kLinkIcon}) {
        if (!link_taken(key)) continue;
        if (own.target.empty() || !own.args.empty()) remove_link(key);   // Discord registers it again when it starts
        else {
            std::wstring to = L"\"" + own.target + (key == kLinkCommand ? L"\" --url -- \"%1\"" : L"\",0");
            RegSetKeyValueW(HKEY_CURRENT_USER, key.c_str(), nullptr, REG_SZ, to.c_str(), (DWORD)((to.size() + 1) * sizeof(wchar_t)));
        }
        if (link_taken(key)) left += L"\ndiscord:// links still open Cinder: they could not be changed.";
    }
    return left;
}

// The last of an uninstall: the record, the entry in Windows' settings, and install.ps1, which that entry starts for an
// install made by it. Never an entry without what it starts: when install.ps1 stays, its entry comes back.
std::wstring remove_entry(const std::wstring& home) {
    std::wstring stuck = delete_files(home, L"install.json"), key = uninstall_key();
    if (!stuck.empty()) return stuck;
    struct Value { std::wstring name; DWORD type; std::vector<BYTE> data; };
    std::vector<Value> values;
    HKEY k;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, key.c_str(), 0, KEY_READ, &k) == ERROR_SUCCESS) {
        wchar_t name[256];
        std::vector<BYTE> data(65536);
        for (DWORD i = 0;; i++) {
            DWORD n = 256, size = (DWORD)data.size(), type = 0;
            LSTATUS rc = RegEnumValueW(k, i, name, &n, nullptr, &type, data.data(), &size);
            if (rc == ERROR_NO_MORE_ITEMS) break;
            if (rc == ERROR_SUCCESS) values.push_back({name, type, {data.begin(), data.begin() + size}});
            else if (rc != ERROR_MORE_DATA) break;
        }
        RegCloseKey(k);
    }
    LSTATUS entry = RegDeleteKeyW(HKEY_CURRENT_USER, key.c_str());
    if (entry != ERROR_SUCCESS && entry != ERROR_FILE_NOT_FOUND) return L"\nits line in Windows' apps list";
    stuck = delete_files(home, L"install.ps1");
    if (!stuck.empty() && entry == ERROR_SUCCESS)
        for (const Value& v : values) RegSetKeyValueW(HKEY_CURRENT_USER, key.c_str(), v.name.c_str(), v.type, v.data.data(), (DWORD)v.data.size());
    return stuck;
}

// install.ps1 -Dir puts Discord's app into any folder, also one deep in Cinder's own. So before a folder of Cinder's goes
// as a whole: is a copy of Discord's app in it, at any depth? Known by what every copy has in it, so it doesn't matter how a
// record writes its path. What can't be read counts: nobody knows then. Links are not followed. (As install.ps1's Has-Phoenix.)
// Without its marker and state (a cut-off download) it is known by a build in it: Cinder's own are only in builds.
bool is_build_name(const std::wstring& name);
bool list_folder(const std::wstring& dir, std::vector<WIN32_FIND_DATAW>* in);
bool is_marked(const std::wstring& dir) {
    for (const wchar_t* f : {L"\\.cinder-phoenix", L"\\install-state\\phoenix.toml", L"\\.cinder-keep"}) {
        DWORD a = GetFileAttributesW((dir + f).c_str());
        if (a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY)) return true;
    }
    return false;
}
bool is_phoenix(const std::wstring& dir) {
    if (is_marked(dir)) return true;
    std::vector<WIN32_FIND_DATAW> in;
    if (_wcsicmp(dir.c_str(), builds_dir().c_str()) == 0 || !list_folder(dir, &in)) return false;
    return std::any_of(in.begin(), in.end(), [](const auto& e) { return (e.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) && is_build_name(e.cFileName); });
}
// what is in a folder; false when it can't be read
bool list_folder(const std::wstring& dir, std::vector<WIN32_FIND_DATAW>* in) {
    WIN32_FIND_DATAW fd;
    HANDLE h = FindFirstFileW((dir + L"\\*").c_str(), &fd);
    if (h == INVALID_HANDLE_VALUE) return false;
    do {
        if (wcscmp(fd.cFileName, L".") && wcscmp(fd.cFileName, L"..")) in->push_back(fd);
    } while (FindNextFileW(h, &fd));
    bool all = GetLastError() == ERROR_NO_MORE_FILES;
    FindClose(h);
    return all;
}
bool has_phoenix(const std::wstring& dir) {
    DWORD a = GetFileAttributesW(dir.c_str());
    if (a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_REPARSE_POINT)) return false;
    if (is_phoenix(dir)) return true;
    std::vector<WIN32_FIND_DATAW> in;
    if (!list_folder(dir, &in)) return true;
    for (const auto& e : in)
        if ((e.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) && !(e.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) && has_phoenix(dir + L"\\" + e.cFileName)) return true;
    return false;
}
// Deletes a folder of Cinder's, but not a copy of Discord's app in it, nor the folders on the way there: those are added to
// *kept. False when something of Cinder's is still there.
bool remove_ours(const std::wstring& dir, std::wstring* kept) {
    if (!exists(dir)) return true;
    if (!has_phoenix(dir)) return remove_tree(dir);
    if (is_phoenix(dir)) { *kept += L"\n" + dir; return true; }
    std::vector<WIN32_FIND_DATAW> in;
    bool all = list_folder(dir, &in);
    for (const auto& e : in) {
        std::wstring p = dir + L"\\" + e.cFileName;
        if (e.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) all = remove_ours(p, kept) && all;
        else if (!DeleteFileW(p.c_str())) {
            SetFileAttributesW(p.c_str(), FILE_ATTRIBUTE_NORMAL);   // (read-only, which remove_tree deletes too)
            all = DeleteFileW(p.c_str()) && all;
        }
    }
    return all;
}

// A build's folder: "phoenix-2.0.9", or with an ending that Cinder gives it, .partial, .old-<seconds> and .old-<seconds>-<n>
// (patcher/update.py). No other ending: that is a folder of the user's. The same rule as install.ps1's Remove-OwnedPhoenix.
bool is_build_name(const std::wstring& name) {
    static const std::wregex re(LR"(phoenix-[0-9]+\.[0-9]+\.[0-9]+(\.partial|\.old-[0-9]{10}(-[0-9]+)?)?)", std::regex::icase);
    return std::regex_match(name, re);
}

// Cinder's own names in one of its folders (kOurDirs, app): the builds, the releases (launcher/updater.py _stage_entry) and
// what a release has in app (installer/build.py). Whatever else is in there is somebody else's. As install.ps1's Is-OursIn.
bool is_ours_in(const std::wstring& in, const std::wstring& name, bool folder) {
    if (in == L"builds") return folder && is_build_name(name);
    if (in == L"updates") {
        static const std::wregex re(LR"((\.new-|\.old-)?[0-9]+\.[0-9]+\.[0-9]+([+-][0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\.new|\.old)?)");
        return folder && std::regex_match(name, re);
    }
    static const std::vector<std::wstring> folders = {L"_internal", L"licenses"},
        files = {L"Cinder.exe", L"vpcore.dll", L"version.txt", L"VERSION", L"CinderInstaller.exe", L"LICENSE", L"THIRD_PARTY_NOTICES.md", L"cinder-files.txt"};
    const auto& names = folder ? folders : files;
    return std::any_of(names.begin(), names.end(), [&](const std::wstring& n) { return _wcsicmp(n.c_str(), name.c_str()) == 0; });
}
// Deletes what is Cinder's in its folder home\in, and the folder when nothing else is in it. The rest is added to *theirs.
// False when something of Cinder's is still there.
bool remove_named(const std::wstring& home, const std::wstring& in, std::wstring* kept, std::wstring* theirs) {
    std::wstring dir = home + L"\\" + in;
    DWORD a = GetFileAttributesW(dir.c_str());
    if (a == INVALID_FILE_ATTRIBUTES || !(a & FILE_ATTRIBUTE_DIRECTORY)) return true;   // (a file of that name is not Cinder's)
    if (a & FILE_ATTRIBUTE_REPARSE_POINT) return RemoveDirectoryW(dir.c_str()) != 0;    // the link only
    if (is_phoenix(dir)) { *kept += L"\n" + dir; return true; }
    std::vector<WIN32_FIND_DATAW> all;
    bool done = list_folder(dir, &all);
    for (const auto& e : all) {
        std::wstring p = dir + L"\\" + e.cFileName;
        bool folder = (e.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
        if (!is_ours_in(in, e.cFileName, folder)) *theirs += L"\n" + p;
        else if (folder) done = remove_ours(p, kept) && done;
        else if (!DeleteFileW(p.c_str())) {
            SetFileAttributesW(p.c_str(), FILE_ATTRIBUTE_NORMAL);
            done = DeleteFileW(p.c_str()) && done;
        }
    }
    RemoveDirectoryW(dir.c_str());   // only when empty
    return done;
}

// Every text that a JSON file has under name, at any depth. False when the file is there and can't be read.
bool json_texts(const std::wstring& path, const std::string& name, std::vector<std::wstring>* out) {
    HANDLE f = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
    if (f == INVALID_HANDLE_VALUE) return !exists(path);
    std::string s;
    char buf[4096];
    DWORD n = 0;
    BOOL ok;
    while ((ok = ReadFile(f, buf, sizeof buf, &n, nullptr)) && n) s.append(buf, n);
    CloseHandle(f);
    const std::string key = "\"" + name + "\"", space = " \t\r\n";
    for (size_t at = s.find(key); at != std::string::npos; at = s.find(key, at + 1)) {
        size_t i = s.find_first_not_of(space, at + key.size());
        if (i == std::string::npos || s[i] != ':') continue;
        i = s.find_first_not_of(space, i + 1);
        if (i == std::string::npos || s[i] != '"') continue;   // (null)
        size_t end = i + 1;
        while (end < s.size() && s[end] != '"') end += s[end] == '\\' ? 2 : 1;
        if (end >= s.size()) continue;
        std::wstring raw = widen(s.substr(i + 1, end - i - 1)), text;
        for (size_t k = 0; k < raw.size(); k++) {
            if (raw[k] != L'\\' || k + 1 >= raw.size()) { text += raw[k]; continue; }
            if (raw[++k] == L'u' && k + 4 < raw.size()) { text += (wchar_t)wcstoul(raw.substr(k + 1, 4).c_str(), nullptr, 16); k += 4; }
            else text += raw[k];   // (a path has no control characters)
        }
        out->push_back(text);
    }
    return ok != FALSE;
}
// A copy of Discord's app that only the records know (no marker, no state) gets a mark of its own before anything is deleted:
// install.ps1 takes the records away before this program goes on, and a second try has none either. Returns what is in the way.
std::wstring mark_recorded(const std::wstring& home) {
    std::vector<std::wstring> paths;
    for (auto [file, name] : {std::pair{L"\\install.json", "phoenix_owned"}, std::pair{L"\\launcher.json", "source"}})
        if (!json_texts(home + file, name, &paths)) return home + file;
    auto real = [](const std::wstring& p) {   // the one way to write it, whatever its case, short names and links
        HANDLE h = CreateFileW(p.c_str(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr);
        if (h == INVALID_HANDLE_VALUE) return std::wstring();
        std::wstring r(32768, L'\0');
        DWORD n = GetFinalPathNameByHandleW(h, r.data(), (DWORD)r.size(), 0);
        CloseHandle(h);
        r.resize(n < r.size() ? n : 0);
        return r;
    };
    for (const std::wstring& p : paths) {
        DWORD a = GetFileAttributesW(p.c_str());
        if (p.size() < 4 || !(p[1] == L':' || p[1] == L'\\') || a == INVALID_FILE_ATTRIBUTES || !(a & FILE_ATTRIBUTE_DIRECTORY)) continue;
        std::wstring at = real(p), top = real(home);
        if (at.empty() || top.empty()) return p;
        if (_wcsnicmp(at.c_str(), (top + L"\\").c_str(), top.size() + 1) != 0 || is_marked(at)) continue;
        static const char why[] = "Discord's app was put into this folder with install.ps1 -Dir. Cinder's uninstall leaves a folder with this file alone.\r\n";
        if (!write_file(at + L"\\.cinder-keep", (const uint8_t*)why, sizeof why - 1)) return p;
    }
    return L"";
}

std::wstring do_uninstall(bool purge) {
    post_status(L"Removing Cinder...");
    // Every path below starts at LOCALAPPDATA: never at a drive's root or in the current folder.
    std::wstring base = local_app();
    if (base.size() < 4 || !((base[1] == L':' && base[2] == L'\\') || (base[0] == L'\\' && base[1] == L'\\')) || !exists(base))
        return L"!Windows does not say where your app data is (LOCALAPPDATA). Nothing was changed.";
    std::wstring app = app_dir(), home = cinder_home(), self = self_path();
    // Apps & Features starts the copy in Cinder\app. A running program can be moved but not deleted:
    // out of the way, so that app can go now. The helper at the end removes the moved file.
    bool in_app = _wcsnicmp(self.c_str(), (app + L"\\").c_str(), app.size() + 1) == 0;
    std::wstring blocked = mark_recorded(home);
    if (!blocked.empty()) return L"!" + lnk_name() + L" is not uninstalled: " + blocked + L" could not be read or written. Nothing was changed. Close programs that use it, then uninstall again.";
    std::wstring last = self;   // what the helper removes: only ever this one file
    if (in_app) {
        SetCurrentDirectoryW(env(L"SystemRoot").c_str());
        std::wstring moved = home + L"\\CinderInstaller.removing.exe";
        if (!MoveFileExW(self.c_str(), moved.c_str(), MOVEFILE_REPLACE_EXISTING)) {
            // After a repair in this window, moved can be this very program, and self the new copy, which nothing runs. Else
            // stop while everything is still there: what is in app could not all go, and the entry starts the next try.
            HANDLE h = CreateFileW(self.c_str(), GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
            bool runs = h == INVALID_HANDLE_VALUE && GetLastError() != ERROR_FILE_NOT_FOUND;
            if (h != INVALID_HANDLE_VALUE) CloseHandle(h);
            if (runs || !exists(moved))
                return L"!" + lnk_name() + L" is not uninstalled: this program could not be moved to " + moved + L". Nothing was changed. Close other Cinder installers, or restart Windows, then uninstall again.";
        }
        last = moved;
    }
    // First give Discord its shortcuts and links back: the script by its record, then whatever still
    // opens Cinder (a record can be broken or missing, or the script gone). When that fails nothing is
    // deleted: the app, the record, the backups and the script are what a second try needs.
    stop_cinder_watcher();   // (it would take them over again)
    HRESULT com = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    DWORD script = 0;   // (0 also without one)
    if (exists(home + L"\\install.ps1") && (exists(home + L"\\install.json") || !taken_shortcuts().empty())) script = undo_script_install(purge);
    std::wstring left = script ? L"\nDetails: " + home + L"\\install.log" : give_back();
    if (SUCCEEDED(com)) CoUninitialize();
    // Back where the uninstall entry in Windows' settings names it, so that it can start a second try. Also when this
    // copy ran from elsewhere and the one in app is gone, or when the script took the entry with it.
    auto back_in_app = [&] {
        std::wstring exe = in_app ? self : app + L"\\CinderInstaller.exe";
        wchar_t starts[2048] = L"";
        DWORD n = sizeof starts;
        bool entry = RegGetValueW(HKEY_CURRENT_USER, uninstall_key().c_str(), L"UninstallString", RRF_RT_REG_SZ, nullptr, starts, &n) == ERROR_SUCCESS;
        if (entry && !in_app && !contains(starts, exe)) return;   // (it starts install.ps1, which is still there)
        if (!exists(exe)) {
            make_dirs(app);
            if (!in_app || !MoveFileExW(last.c_str(), exe.c_str(), 0)) CopyFileW((in_app ? last : self).c_str(), exe.c_str(), TRUE);
        }
        if (!entry) register_uninstall(exe, payload_version());
    };
    if (!left.empty()) {
        back_in_app();
        return L"!" + lnk_name() + L" is not uninstalled yet: Discord's own shortcuts or links could not be given back." +
               (exists(app + L"\\Cinder.exe") ? L" Cinder is still installed." : L"") + left + L"\nThen uninstall again.";
    }
    std::wstring stuck;   // what could not be removed, mostly as something still uses it
    std::wstring discords;   // copies of Discord's app in a folder of Cinder's: they stay
    std::wstring theirs;     // and so does what has none of Cinder's names in there
    auto gone = [&](const std::wstring& path, bool folder) {
        if (folder ? !remove_ours(path, &discords) : (!DeleteFileW(path.c_str()) && exists(path))) stuck += L"\n" + path;
    };
    LSTATUS run = RegDeleteKeyValueW(HKEY_CURRENT_USER, kRunKey, lnk_name().c_str());
    if (run != ERROR_SUCCESS && run != ERROR_FILE_NOT_FOUND) stuck += L"\nthe sign-in entry " + lnk_name() + L" (Task Manager, Startup apps)";
    // left by a self-update cut short between its two renames (launcher/updater.py way_back)
    RegDeleteKeyValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce",
                       (std::wstring(L"CinderUpdate") + (S.channel ? std::wstring(L"-") + kChannelId[S.channel] : L"")).c_str());
    gone(start_menu_lnk(), false);
    gone(desktop_lnk(), false);
    for (const wchar_t* n : {L" (try again)", L" (access gate only)"})
        gone(known_folder(FOLDERID_Programs) + L"\\" + lnk_name() + n + L".lnk", false);
    // really a folder, or a file: not a link to one
    auto is = [](const std::wstring& p, bool folder) {
        DWORD a = GetFileAttributesW(p.c_str());
        return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_REPARSE_POINT) && folder == ((a & FILE_ATTRIBUTE_DIRECTORY) != 0);
    };
    for (const wchar_t* d : kOurDirs)
        if (!remove_named(home, d, &discords, &theirs)) stuck += L"\n" + home + L"\\" + d;
    RemoveDirectoryW((home + L"\\takeover").c_str());   // only when empty
    for (const wchar_t* f : kOurFiles) stuck += delete_files(home, f);
    if (!remove_named(home, L"app", &discords, &theirs)) stuck += L"\n" + app;
    std::wstring stayed = exists(home + L"\\takeover") ? L"takeover" : L"";
    if (purge) {
        stayed.clear();
        for (const auto& [name, folder] : entries(home)) {
            std::wstring path = home + L"\\" + name;
            if (std::any_of(std::begin(kOurData), std::end(kOurData), [&](const wchar_t* p) { return matches(p, name.c_str()); })) {
                // (a folder called settings.json, or a file called themes, is somebody else's)
                if (folder == (name == L"userplugins" || name == L"themes")) gone(path, folder);
            } else if (name == L"phoenix" && is(path, true) && is(path + L"\\.cinder-phoenix", false)) {
                // the copy of Discord's app install.ps1 downloaded: what it and Discord's updater put there (folders,
                // and the marker is a file; anything else with such a name, or a link, is not from them)
                size_t before = stuck.size();
                for (const auto& [part, sub] : entries(path)) {
                    if (is(path + L"\\" + part, true) && (is_build_name(part) || part == L"install-state")) gone(path + L"\\" + part, true);
                }
                // (the marker last, and only when nothing else is left: a second try, and every other look at the folder,
                // knows by it that this isn't a folder of Cinder's to delete as a whole)
                if (stuck.size() == before && entries(path).size() == 1) {
                    gone(path + L"\\.cinder-phoenix", false);
                    RemoveDirectoryW(path.c_str());   // only when empty
                }
            }
        }
        for (const auto& [name, folder] : entries(home))
            if (path_leaf(last) != name && name != L"install.json" && name != L"install.ps1" && name != L"app" && name != L"ptb" && name != L"canary") stayed += (stayed.empty() ? L"" : L", ") + name;
    }
    if (!stayed.empty()) stayed = L"\nLeft in " + home + L", as they are not Cinder's or were not given back: " + stayed;
    if (!theirs.empty()) stayed += L"\nThese stay, as they do not have a name that Cinder gives:" + theirs;
    if (!discords.empty()) stayed += L"\nDiscord's app stays in:" + discords;
    // Last of all what a second try needs: the record, the script and the entry in Windows' settings.
    if (stuck.empty()) stuck = remove_entry(home);
    if (!stuck.empty()) {
        back_in_app();
        return L"!" + lnk_name() + L" is not completely uninstalled. These could not be removed, mostly because a program still uses them. Close it, then uninstall again." + stuck;
    }
    if (in_app) {
        // This installer's own file goes once this process has exited, and nothing else. The helper waits on its pid (a fixed delay lost the race whenever
        // the window stayed open); with purge it also removes the then empty Cinder folder (not
        // recursive).
        auto ps_quote = [](const std::wstring& s) {   // a PowerShell '...' literal: double every quote
            std::wstring r = L"'";
            for (wchar_t c : s) {
                r += c;
                if (c == L'\'' || c == 0x2018 || c == 0x2019 || c == 0x201A || c == 0x201B) r += c;
            }
            return r + L"'";
        };
        std::wstring helper = L"Wait-Process -Id " + std::to_wstring(GetCurrentProcessId()) +
                              L" -ErrorAction SilentlyContinue; Remove-Item -LiteralPath " + ps_quote(last) +
                              L" -Force -ErrorAction SilentlyContinue";
        if (purge) helper += L"; try { [IO.Directory]::Delete(" + ps_quote(cinder_home()) + L") } catch {}";
        std::wstring cmd = L"\"" + env(L"SystemRoot") + L"\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \"" +
                           helper + L"\"";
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
           (in_app ? L" Close this window to delete the last files." : L"") + stayed;
}

struct Job { bool install; bool flag; };

DWORD WINAPI worker(LPVOID p) {
    Job j = *(Job*)p;
    delete (Job*)p;
    std::wstring r = !home_known() ? L"!Windows does not say where your app data is (LOCALAPPDATA). Nothing was changed."
                                   : j.install ? do_install(j.flag) : do_uninstall(j.flag);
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
    S.registered = RegGetValueW(HKEY_CURRENT_USER, uninstall_key().c_str(), L"UninstallString", RRF_RT_REG_SZ, nullptr, nullptr, nullptr) == ERROR_SUCCESS;
    S.version = payload_version();
}

void start(bool install) {
    if (S.busy) return;
    if (install && S.phoenix.empty()) {
        S.status = S.channel == 0
                       ? L"Discord's new desktop app was not found. Install it for this Windows account, open it once, then restart this installer."
                       : std::wstring(L"Discord") + kChannelSuffix[S.channel] + L"'s new desktop app was not found. Install it for this Windows account, open it once, then restart this installer.";
        S.status_error = true;
        InvalidateRect(S.wnd, nullptr, FALSE);
        return;
    }
    // (stable's folder also holds what PTB and Canary share with it; their own folders in it stay)
    std::wstring ask = S.channel == 0 ? (S.purge ? L"Uninstall Cinder and delete all its data?\n\nThis deletes the settings, plugins, themes, plugin data and logs in " + cinder_home() +
                                                       L". Other files of yours in it stay; what is in its folders userplugins and themes goes too."
                                                       L"\n\nCinder PTB and Canary use the same settings, plugins and themes. Their own folders, ptb and canary, stay too."
                                                 : L"Uninstall Cinder? Your settings, plugins, themes and plugin data stay in " + cinder_home() + L".")
                                      : L"Uninstall " + lnk_name() + (S.purge ? L" and delete its own files in " + cinder_home() : L"") +
                                            L"? Settings, plugins and themes are shared with Cinder and stay in " + cinder_root() + L".";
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
    if (b == kUninstall || b == kPurge) return !S.installed.empty() || S.registered;
    if (b == kLaunch) return !S.installed.empty();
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
        draw_check(g, dc, kDesktop, S.desktop, L"Add a desktop shortcut");
        S.btn[kPurge] = {m + px(270), y, rc.right - m, y + px(26)};
        draw_check(g, dc, kPurge, S.purge, S.channel == 0 ? L"Uninstall: also delete all data" : L"Uninstall: also delete its folder");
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
    RECT r{0, 0, px(600), px(500)};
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
