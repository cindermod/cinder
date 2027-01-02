// Cinder installer: a small native window that installs, repairs or removes Cinder for the
// current user. Nothing needs admin rights; everything lives under %LOCALAPPDATA%\Cinder.
//
// Install / Repair:
//   1. closes a running Cinder-patched Discord (after asking),
//   2. unpacks the payload (Cinder.exe launcher, cindercore.dll, ...) into Cinder\app
//      (via app.setup, swapped in at the end so a failed install leaves the old one working),
//   3. copies itself to Cinder\app\CinderInstaller.exe and registers that in Apps & Features,
//   4. runs "Cinder.exe --build-only" once, so the first start does not have to patch,
//   5. creates the shortcuts, once that worked: "Cinder" in the Start Menu (and on the desktop when that is ticked), or, with
//      Replace, Discord's own ones open Cinder and it has none. install.ps1 -OnlyShortcuts does that part, for stable only.
// Uninstall removes the shortcuts, the Apps & Features entry, Cinder\app, Cinder\builds and the files
// the launcher and the installers keep (kOurDirs, kOurFiles). Settings, plugin data, themes and logs
// stay unless "also delete all data" is ticked. An install made by install.ps1 is undone by that
// script first: only it knows how Discord's own shortcuts and links were. Nothing is deleted before
// Discord has them back.
// The official Discord install is never touched.
//
// When it opens to install, it looks for a newer release on GitHub and offers that one's installer
// (newest.h). Without one, or without internet, it is the installer it always was.
//
// Channels (as install.ps1 -Channel): Cinder for Discord PTB or Canary is a Cinder of its own beside
// stable's, in Cinder\ptb (or Cinder\canary): app, builds and the launcher's files there, "Cinder PTB"
// shortcuts and Apps & Features entry (key Cinder-ptb). Cinder.exe there knows its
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
#include <commctrl.h>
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
#include <regex>
#include <set>
#include <string>
#include <tuple>
#include <utility>
#include <vector>
#include "pe.h"
#include "sign_in.h"
#include "wait.h"
#include "../runtime/core/log_file.h"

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

constexpr UINT kMsgDone = WM_APP + 1;     // worker finished; lParam: heap std::wstring* result text; wParam: the id of a setup that still runs, or 0
constexpr UINT kMsgStatus = WM_APP + 2;   // worker progress; lParam: heap std::wstring*
constexpr UINT kMsgPercent = WM_APP + 3;  // worker progress; wParam: 0..100, or -1 for "unknown"
constexpr UINT kMsgNewest = WM_APP + 4;   // newest.h; wParam: what
constexpr UINT kMsgSetup = WM_APP + 5;    // a setup that went on in the background has ended; lParam: heap Setup*; wParam: 1 when it did during another install

enum Btn { kInstall, kUninstall, kLaunch, kDesktop, kPurge, kAccess, kChStable, kChPtb, kChCanary, kThisOne, kBtnCount };

// Discord's channels, as install.ps1 -Channel: stable, ptb, canary (index = Btn - kChStable).
constexpr int kChannels = 3;
constexpr const wchar_t* kChannelId[kChannels] = {L"stable", L"ptb", L"canary"};
constexpr const wchar_t* kChannelLabel[kChannels] = {L"Stable", L"PTB", L"Canary"};
constexpr const wchar_t* kChannelSuffix[kChannels] = {L"", L" PTB", L" Canary"};   // "Cinder PTB"
constexpr const wchar_t* kDiscordDir[kChannels] = {L"Discord", L"DiscordPTB", L"DiscordCanary"};
constexpr const wchar_t* kCopyData[kChannels] = {L"DiscordPhoenix", L"DiscordPhoenixPTB", L"DiscordPhoenixCanary"};   // where Cinder's copy of Discord keeps its data
constexpr const wchar_t* kDiscordExe[kChannels] = {L"Discord.exe", L"DiscordPTB.exe", L"DiscordCanary.exe"};

// Said before anything is installed: Discord opens its new desktop app to some accounts only, and
// on most versions of Discord Cinder cannot change that (where it can, or might, there is a checkbox for it).
constexpr wchar_t kRiskNote[] =   // (first: on a small screen the end is cut off)
    L"Client mods are against Discord's Terms of Service and can put your account at risk. ";
constexpr wchar_t kGateNote[] =
    L"Cinder needs Discord's new desktop app. Only some accounts have access. "
    L"If you see \"No Access\" after signing in, Cinder may not be able to "
    L"change that. You can still use your regular Discord app if installed.";

// Asked once, before the first install. The same words are in install.ps1, install.sh and CinderInstaller.swift
// (tools/test_notes_question.py).
constexpr wchar_t kNotesQuestion[] = L"Do you want to see privacy notes on plugins?";
constexpr wchar_t kNotesText[] = L"Each plugin then says if it contacts another service, sends something about you or keeps data on this computer. You can change this later in Cinder's settings.";

// What opens Cinder, as install.ps1 -Mode: only for stable, as PTB and Canary always have their own icon.
constexpr int kChoiceId[2] = {201, 202};
constexpr const wchar_t* kChoice[2] = {L"Replace (suggested): Use Cinder for standard Discord shortcuts and Windows startup if enabled.",
                                       L"Alongside: Cinder gets its own icon, and Discord's shortcuts stay as they are."};

struct State {
    HWND wnd = nullptr;
    HWND choice[2]{}, focus = nullptr;   // the two radio buttons for kChoice, and which of them had the keyboard
    bool replace = true, picked = false, picked_desktop = false;   // picked: by the user, else it is what is installed
    UINT dpi = 96;
    HFONT title = nullptr, body = nullptr, note = nullptr, button = nullptr;
    RECT btn[kBtnCount]{};
    int hot = -1, down = -1;
    bool busy = false, desktop = false, purge = false, uninstall_mode = false;
    std::wstring status, installed, version;
    std::wstring phoenix, phoenix_dir;   // "2.0.7 (Cinder's own copy)", empty: none; and its folder
    std::wstring phoenix_version;        // "2.0.7"
    std::wstring newer;                  // Discord's own version, when Cinder uses an older copy of its own; else empty
    bool unfinished = false;             // the last setup of Cinder didn't get to its end (kUnfinished)
    bool paused = false;                 // Cinder waits for a release that supports the Discord it would use: that one opens without it
    std::wstring sign_in;                // that Discord will ask for that (sign_in.h), empty: nothing to say
    bool status_error = false, status_ok = false;
    bool access = true;       // let the user in where Discord shows "No Access" (launcher.json app_access)
    bool notes_off = false;   // "No" to kNotesQuestion, for the install that runs
    // Whether Cinder can do that on this Discord. There is no checkbox for it on a "no"; the last choice
    // (on when there is none) still counts then. kUnknown: only the patcher can tell, while it builds.
    enum Can { kNo, kYes, kUnknown } can_access = kNo;
    int tick = 0;   // progress animation frame while busy
    RECT bar{};     // where the moving bar was drawn: all that changes from frame to frame
    int pct = -1;   // known progress (0..100) while busy, -1: animated bar
    int channel = 0;                  // kChannelId index
    int setup[kChannels] = {};        // each channel's install whose setup still runs in the background (0: none)
    bool registered = false;          // in Windows' settings: also after an uninstall that something stopped halfway
    bool leftover = false;            // or only the last files of one are there
    bool offered[kChannels] = {};     // shown in the channel row: its Discord (or its Cinder) is installed
} S;
constexpr UINT_PTR kAnimTimer = 1;
constexpr UINT kAnimEvery = 100;   // ms. Without a graphics card the processor draws every frame, and the setup needs it more.

int px(int v) { return MulDiv(v, (int)S.dpi, 96); }

// ---- paths ----------------------------------------------------------------------------------
std::wstring env(const wchar_t* name) {
    wchar_t b[MAX_PATH * 2];
    DWORD n = GetEnvironmentVariableW(name, b, MAX_PATH * 2);
    return n && n < MAX_PATH * 2 ? std::wstring(b, n) : std::wstring();
}
bool absolute(const std::wstring& p) { return p.size() >= 4 && ((p[1] == L':' && p[2] == L'\\') || (p[0] == L'\\' && p[1] == L'\\')); }
// In the one way to write it (no "..", no "/", no "\" at the end): raw() below needs that.
std::wstring local_app() {
    std::wstring p = env(L"LOCALAPPDATA");
    wchar_t full[MAX_PATH * 2];
    DWORD n = absolute(p) ? GetFullPathNameW(p.c_str(), MAX_PATH * 2, full, nullptr) : 0;
    if (n && n < MAX_PATH * 2) p.assign(full, n);
    while (p.size() > 3 && p.back() == L'\\') p.pop_back();
    return p;
}
// A full path (C:\... or \\server\...) to a folder. Without it every path below would start at the drive.
bool home_known() {
    std::wstring p = local_app();
    if (!absolute(p)) return false;
    DWORD a = GetFileAttributesW(p.c_str());
    return a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY);
}
std::wstring cinder_root() { return local_app() + L"\\Cinder"; }
// The chosen channel's Cinder: stable's is Cinder itself, PTB's Cinder\ptb, canary's Cinder\canary.
std::wstring cinder_home(int ch) { return ch == 0 ? cinder_root() : cinder_root() + L"\\" + kChannelId[ch]; }
std::wstring cinder_home() { return cinder_home(S.channel); }
// "Cinder", "Cinder PTB", "Cinder Canary": Start Menu name and Apps & Features name.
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
// A shortcut in one of Windows' folders; empty when Windows doesn't say where that is (never at a drive's root).
std::wstring lnk_in(REFKNOWNFOLDERID id, const std::wstring& name) {
    std::wstring dir = known_folder(id);
    return absolute(dir) ? dir + L"\\" + name + L".lnk" : L"";
}
std::wstring start_menu_lnk() { return lnk_in(FOLDERID_Programs, lnk_name()); }
std::wstring desktop_lnk() { return lnk_in(FOLDERID_Desktop, lnk_name()); }
// The path for Windows with \\?\ in front: every name is taken as it is written, however long the path. Without it Windows
// drops a space or a dot at the end of the last name, but not of the ones before it, and "x" answers for "x ".
std::wstring raw(const std::wstring& p) {
    if (!absolute(p) || p.rfind(L"\\\\?\\", 0) == 0) return p;
    return p[1] == L':' ? L"\\\\?\\" + p : L"\\\\?\\UNC" + p.substr(1);
}
bool exists(const std::wstring& p) { return GetFileAttributesW(raw(p).c_str()) != INVALID_FILE_ATTRIBUTES; }
std::wstring self_path() {
    std::wstring b(32768, L'\0');
    b.resize(GetModuleFileNameW(nullptr, b.data(), (DWORD)b.size()));
    return b;
}
// Where this program's file is now: an uninstall and a repair move it, and self_path() doesn't change then.
std::wstring running = self_path();
bool uninstalled = false;   // by this window: what is left then is this program's file, which goes when it ends

std::wstring widen(const std::string& s) {
    int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
    std::wstring w(n, 0);
    MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), w.data(), n);
    return w;
}

std::string narrow(const std::wstring& w) {
    int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), nullptr, 0, nullptr, nullptr);
    std::string s(n, 0);
    WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), s.data(), n, nullptr, nullptr);
    return s;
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

bool write_file(const std::wstring& path, const uint8_t* data, size_t size, bool flush = false) {
    DeleteFileW(path.c_str());   // the name only: it can be a link to a file somewhere else, and nothing is written through one
    HANDLE f = CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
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
bool same_name(const std::wstring& a, const std::wstring& b) { return _wcsicmp(a.c_str(), b.c_str()) == 0; }   // as Windows compares them

// Everything that is deleted in Cinder's folder goes through what follows, from the folder down, one name at a time:
//  - what a folder has in it, and whether that is a link, says the folder's own list. A link is never entered.
//  - each folder is held open while things in it go, so nobody can move it, delete it or put another one in its place.
//  - what is opened to be deleted has to be the very thing that was listed, in the very folder that is held.
// When one of these isn't so, something else is changing the folder at the same time: then nothing more is deleted.
std::wstring halted;   // the path where that happened
void halt(const std::wstring& path) { if (halted.empty()) halted = path; }

// Where an open file or folder really is, with every link on the way resolved. Empty when Windows doesn't say.
std::wstring final_path(HANDLE h) {
    std::wstring r(32768, L'\0');
    DWORD n = GetFinalPathNameByHandleW(h, r.data(), (DWORD)r.size(), 0);
    if (!n) n = GetFinalPathNameByHandleW(h, r.data(), (DWORD)r.size(), VOLUME_NAME_NT);   // (a drive without a letter)
    r.resize(n < r.size() ? n : 0);
    return r;
}
std::wstring final_path(const std::wstring& p) {
    HANDLE h = CreateFileW(raw(p).c_str(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr);
    if (h == INVALID_HANDLE_VALUE) return {};
    std::wstring r = final_path(h);
    CloseHandle(h);
    return r;
}

struct Entry {
    std::wstring name;
    DWORD attributes = 0;
    bool folder() const { return (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0; }   // (also a link to one)
    bool link() const { return (attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0; }
};

// Deletes an open file, link or empty folder.
bool dispose(HANDLE h, DWORD attributes) {
    FILE_DISPOSITION_INFO_EX ex{FILE_DISPOSITION_FLAG_DELETE | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS | FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE};
    if (SetFileInformationByHandle(h, FileDispositionInfoEx, &ex, sizeof ex)) return true;
    DWORD why = GetLastError();
    if (why != ERROR_INVALID_PARAMETER && why != ERROR_NOT_SUPPORTED && why != ERROR_INVALID_FUNCTION) return false;
    if (attributes & FILE_ATTRIBUTE_READONLY) {   // (an older Windows, or a drive that isn't NTFS)
        FILE_BASIC_INFO b{};
        b.FileAttributes = attributes & ~FILE_ATTRIBUTE_READONLY ? attributes & ~FILE_ATTRIBUTE_READONLY : FILE_ATTRIBUTE_NORMAL;
        SetFileInformationByHandle(h, FileBasicInfo, &b, sizeof b);
    }
    FILE_DISPOSITION_INFO d{TRUE};
    return SetFileInformationByHandle(h, FileDispositionInfo, &d, sizeof d) != 0;
}

// A folder, held open for as long as this lives.
class OpenFolder {
public:
    std::wstring path, real;
    // Cinder's own: it, or a folder above it, may be a link (check_home() looks where to). Never deleted through this.
    explicit OpenFolder(const std::wstring& at) : path(at) {
        if (!at.empty()) h_ = CreateFileW(raw(at).c_str(), FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr);
        if (open() && ((real = final_path(h_)).empty() || !look() || !(attributes_ & FILE_ATTRIBUTE_DIRECTORY))) close();
    }
    // One in a folder that is held: e is from its list. Not open, and gone(), when e isn't a folder, or is a link.
    OpenFolder(const OpenFolder& in, const Entry& e, bool to_delete = true) : path(in.path + L"\\" + e.name) {
        gone_ = !e.folder() || e.link();
        if (gone_ || !in.open() || !halted.empty()) return;
        for (DWORD access : {(DWORD)(to_delete ? DELETE | FILE_WRITE_ATTRIBUTES : 0), (DWORD)0}) {   // (without it what is in there can still go)
            h_ = CreateFileW(raw(path).c_str(), access | FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING,
                             FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
            deletes_ = access != 0;
            if (open()) break;
            DWORD why = GetLastError();
            if (why == ERROR_FILE_NOT_FOUND || why == ERROR_PATH_NOT_FOUND) { gone_ = true; return; }
        }
        if (!open()) return;
        real = final_path(h_);
        if (real == in.real + L"\\" + e.name && look() && (attributes_ & FILE_ATTRIBUTE_DIRECTORY) && !(attributes_ & FILE_ATTRIBUTE_REPARSE_POINT)) return;
        halt(path);
        close();
    }
    OpenFolder(const OpenFolder&) = delete;
    OpenFolder& operator=(const OpenFolder&) = delete;
    ~OpenFolder() { close(); }
    bool open() const { return h_ != INVALID_HANDLE_VALUE; }
    // Whether the last name of the path is this very folder, and not a link to it.
    bool is_at(const std::wstring& p) const {
        HANDLE h = CreateFileW(raw(p).c_str(), FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
                               FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
        if (h == INVALID_HANDLE_VALUE) return false;
        BY_HANDLE_FILE_INFORMATION a, b;
        bool same = GetFileInformationByHandle(h, &a) && GetFileInformationByHandle(h_, &b) && !(a.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) &&
                    a.dwVolumeSerialNumber == b.dwVolumeSerialNumber && a.nFileIndexHigh == b.nFileIndexHigh && a.nFileIndexLow == b.nFileIndexLow;
        CloseHandle(h);
        return same;
    }
    bool gone() const { return gone_; }
    void close() { if (open()) CloseHandle(h_); h_ = INVALID_HANDLE_VALUE; }
    // What is in it. False when that isn't all.
    bool list(std::vector<Entry>* out) const {
        std::vector<uint64_t> buf(8192);
        for (auto kind = FileFullDirectoryRestartInfo; open(); kind = FileFullDirectoryInfo) {
            if (!GetFileInformationByHandleEx(h_, kind, buf.data(), (DWORD)(buf.size() * sizeof buf[0]))) return GetLastError() == ERROR_NO_MORE_FILES;
            for (const BYTE* p = (const BYTE*)buf.data();;) {
                auto e = (const FILE_FULL_DIR_INFO*)p;
                std::wstring name(e->FileName, e->FileNameLength / sizeof(wchar_t));
                if (name != L"." && name != L"..") out->push_back({name, e->FileAttributes});
                if (!e->NextEntryOffset) break;
                p += e->NextEntryOffset;
            }
        }
        return false;
    }
    std::vector<Entry> all() const { std::vector<Entry> in; list(&in); return in; }
    // The entry with that name, in any case; one without a name (no folder, no link) when there is none.
    Entry find(const std::wstring& name) const {
        for (const Entry& e : all()) if (same_name(e.name, name)) return e;
        return {};
    }
    // Deletes the folder itself, when nothing is in it. False when it is still there.
    bool remove() {
        bool ok = open() && deletes_ && halted.empty() && dispose(h_, attributes_);
        close();
        return ok || gone_;
    }
private:
    bool look() {
        BY_HANDLE_FILE_INFORMATION i;
        if (!GetFileInformationByHandle(h_, &i)) return false;
        attributes_ = i.dwFileAttributes;
        return true;
    }
    HANDLE h_ = INVALID_HANDLE_VALUE;
    DWORD attributes_ = 0;
    bool gone_ = false, deletes_ = false;
};

// Deletes one file, one link (never what it leads to) or one empty folder of the folder in. False when it is still there.
bool erase(const OpenFolder& in, const Entry& e) {
    if (e.name.empty()) return true;
    if (!in.open() || !halted.empty()) return false;
    std::wstring path = in.path + L"\\" + e.name;
    HANDLE h = CreateFileW(raw(path).c_str(), DELETE | FILE_READ_ATTRIBUTES | (e.attributes & FILE_ATTRIBUTE_READONLY ? FILE_WRITE_ATTRIBUTES : 0),
                           FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (h == INVALID_HANDLE_VALUE) return GetLastError() == ERROR_FILE_NOT_FOUND;
    BY_HANDLE_FILE_INFORMATION i;
    bool same = GetFileInformationByHandle(h, &i) && final_path(h) == in.real + L"\\" + e.name && e.folder() == ((i.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) &&
                (!e.folder() || e.link() == ((i.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0));
    if (!same) halt(path);
    bool ok = same && dispose(h, i.dwFileAttributes);
    CloseHandle(h);
    return ok;
}

// Deletes a folder with everything in it. Of a link, at the top or anywhere below, only the link goes. A file or folder that
// can't go doesn't stop the rest. False when something is still there.
bool remove_tree(const OpenFolder& in, const Entry& e);
bool remove_all(OpenFolder& dir) {
    if (!dir.open()) return dir.gone();
    for (const Entry& e : dir.all()) remove_tree(dir, e);   // (what isn't in the list or can't go: then the folder isn't empty, and stays)
    return dir.remove();
}
bool remove_tree(const OpenFolder& in, const Entry& e) {
    if (!e.folder() || e.link()) return erase(in, e);
    OpenFolder dir(in, e);
    return remove_all(dir);
}

// Cinder's folder can be a link that somebody made to have it on another drive. Then what is in there is only Cinder's when
// that is a folder of its own: no drive, nothing that Windows or an account keeps its own things in, nor a folder above one.
bool shared_place(const std::wstring& real) {
    if (real.rfind(L"\\\\?\\", 0) != 0 || real.back() == L'\\') return true;   // (unknown, or the root of a drive)
    if (real.rfind(L"\\\\?\\UNC\\", 0) == 0 && std::count(real.begin() + 8, real.end(), L'\\') < 2) return true;   // (\\server\share)
    for (const KNOWNFOLDERID& id : {FOLDERID_Profile, FOLDERID_UserProfiles, FOLDERID_Public, FOLDERID_LocalAppData, FOLDERID_LocalAppDataLow, FOLDERID_RoamingAppData,
                                    FOLDERID_ProgramData, FOLDERID_Windows, FOLDERID_System, FOLDERID_SystemX86, FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86,
                                    FOLDERID_Desktop, FOLDERID_Documents, FOLDERID_Downloads, FOLDERID_Pictures, FOLDERID_Music, FOLDERID_Videos, FOLDERID_SavedGames,
                                    FOLDERID_SkyDrive, FOLDERID_StartMenu, FOLDERID_Programs, FOLDERID_Startup, FOLDERID_Fonts}) {
        std::wstring known = known_folder(id);
        known = known.empty() ? known : final_path(known);
        if (!known.empty() && _wcsnicmp((known + L"\\").c_str(), (real + L"\\").c_str(), real.size() + 1) == 0) return true;
    }
    std::wstring mine = final_path(local_app());
    return mine.empty() || _wcsnicmp((mine + L"\\").c_str(), (real + L"\\").c_str(), real.size() + 1) == 0;
}
// real: the folder as Windows itself writes it, no link on the way.
bool holds_cinder(const std::wstring& real) {
    for (const wchar_t* f : {L"\\app\\Cinder.exe", L"\\app\\CinderInstaller.exe", L"\\CinderInstaller.removing.exe", L"\\launcher-state.json"})
        if (!real.empty() && exists(real + f)) return true;
    return false;
}
bool holds_settings(const OpenFolder& dir);
// The one check before an install or an uninstall touches anything: what is wrong, or nothing. home is Cinder's folder, held
// open: what is said here is about that very one, and as long as it is held it can't be another one. When it is a link to
// somewhere that isn't Cinder's, an uninstall gets that place in *elsewhere, and removes the link only.
std::wstring check_home(bool install, const OpenFolder& home, std::wstring* elsewhere) {
    if (!home_known()) return L"Windows does not say where your app data is (LOCALAPPDATA).";
    const std::wstring root = cinder_root(), at = cinder_home();
    const bool below = at != root;   // PTB's and canary's are in stable's
    const OpenFolder top(below ? root : L"");
    for (const OpenFolder* dir : {&top, &home}) {
        if (dir == &top && !below) continue;
        const std::wstring& path = dir == &home ? at : root;
        DWORD a = GetFileAttributesW(raw(path).c_str());
        if (dir->open() ? dir->is_at(path) : a == INVALID_FILE_ATTRIBUTES || !(a & FILE_ATTRIBUTE_REPARSE_POINT)) continue;
        std::wstring to = dir->open() ? dir->real : L"";
        if (!shared_place(to) && (holds_cinder(to) || holds_cinder(home.real) || (install && holds_settings(*dir)))) continue;
        to = to.empty() ? L"something that can't be opened" : to.rfind(L"\\\\?\\UNC\\", 0) == 0 ? L"\\" + to.substr(7) : to.rfind(L"\\\\?\\", 0) == 0 ? to.substr(4) : to;
        if (!install && dir == &home) { *elsewhere = to; return L""; }
        return path + L" is a link to " + to + L", and that is not a folder of Cinder's.";
    }
    if (below && home.open() && home.is_at(at) && !same_name(home.real, top.real + at.substr(root.size()))) return root + L" was changed by something else at the same time.";
    return L"";
}
std::wstring halted_text() { return halted + L" was changed by something else at the same time, or is not what it looks like. Nothing more was deleted."; }

bool make_shortcut(const std::wstring& lnk, const std::wstring& target, const std::wstring& dir, const std::wstring& desc,
                   const std::wstring& args = L"", const std::wstring& icon = L"") {
    IShellLinkW* sl = nullptr;
    if (lnk.empty() || FAILED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&sl)))) return false;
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

// The background watcher ("Cinder.exe --watch") keeps Cinder\app\Cinder.exe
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
            stopped |= TerminateProcess(p, 1) != 0;
            WaitForSingleObject(p, 5000);
        }
        CloseHandle(p);
    }
    CloseHandle(snap);
    return stopped;
}

bool lock_held(const wchar_t* name);
bool setup_stopped = false;   // by this install or uninstall (worker): no setup of an earlier one runs any more

// Again until there is none left: the watcher may have started an applier while the list was made. Whether one was stopped.
bool stop_cinder_watcher() {
    bool stopped = false;
    for (int i = 0; i < 5 && stop_cinder_processes(); i++) stopped = true;
    setup_stopped = !lock_held(L"launcher.lock");
    return stopped;
}

// Where a Cinder before 1.0 started its watcher at sign-in (value: lnk_name()). Only to remove it, and only when it is the
// one for this Cinder.exe (as launcher/cinder.py drop_sign_in_entry): any program can have an entry with that name.
const wchar_t kRunKey[] = L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";
bool has_sign_in_entry() {
    wchar_t now[2048];
    DWORD n = sizeof now;
    return RegGetValueW(HKEY_CURRENT_USER, kRunKey, lnk_name().c_str(), RRF_RT_REG_SZ, nullptr, now, &n) == ERROR_SUCCESS &&
           _wcsicmp(now, (L"\"" + app_dir() + L"\\Cinder.exe\" --watch").c_str()) == 0;
}

// Whether a Cinder has this lock of launcher/cinder.py (single_instance).
bool lock_held(const wchar_t* name) {
    HANDLE f = CreateFileW((cinder_home() + L"\\" + name).c_str(), GENERIC_READ | GENERIC_WRITE,
                           FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
    if (f == INVALID_HANDLE_VALUE) return false;
    bool held = !LockFile(f, 0, 0, 1, 0);
    CloseHandle(f);   // (also gives the lock back)
    return held;
}

// look: how long (ms) to see whether it stays. Returns whether a watcher runs then. The new one stops at once when
// another one is there (watch.lock), so the lock is only tried then: trying it must not be what makes the new one stop.
// refused: the Windows error when it can't be started at all.
bool start_watcher(const std::wstring& exe, const std::wstring& dir, DWORD look = 0, DWORD* refused = nullptr) {
    STARTUPINFOW si{sizeof si};
    PROCESS_INFORMATION pi{};
    std::wstring cmd = L"\"" + exe + L"\" --watch";
    if (CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS,
                       nullptr, dir.c_str(), &si, &pi)) {
        bool stays = WaitForSingleObject(pi.hProcess, look) == WAIT_TIMEOUT;
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        if (stays) return true;
    } else if (refused) *refused = GetLastError();
    return look && lock_held(L"watch.lock");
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
    const std::string u = narrow(w);
    std::string r = "\"";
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
    // (what a broken one said about updates is lost: Cinder then asks first, launcher/updater.py mode_of)
    std::string rec = read_text(record, &ok, &all), s = now.there ? "{\"updates\": \"notify\"}" : "{}";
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
    std::wstring gate = json_string(rec, "gate");   // (none: a record of the update check alone, see made_by_script)
    if (!gate.empty()) s = json_set(s, "app_access", gate == L"Open" ? "true" : "false");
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

// Whether the Discord an install would use now is made for Windows on ARM. The one for x64 works there too, so the PC doesn't
// count. A file that can't be read is not a yes.
bool discord_is_arm(int ch) {
    Phoenix p = find_phoenix(ch);
    if (p.version.empty()) return false;
    std::wstring dir = p.dir + L"\\phoenix-" + p.version;
    HANDLE f = CreateFileW((dir + L"\\" + app_exe(dir, ch)).c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
    if (f == INVALID_HANDLE_VALUE) return false;
    uint8_t head[pe::kHead];
    DWORD n = 0;
    bool read = ReadFile(f, head, sizeof head, &n, nullptr);
    CloseHandle(f);
    return read && pe::is_arm64(head, n);
}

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

// The question before Cinder tries a Discord version that no release supports yet (pause, skip or uninstall): the
// watcher starts install.ps1 -CheckUpdate for it, so that script goes into Cinder's folder here too, and
// launcher.json names it, as install.ps1's Register-Cinder does. False: that could not be saved.
bool set_update_check(const uint8_t* script, size_t size) {
    std::wstring path = cinder_home() + L"\\install.ps1", tmp = path + L".cinder00.tmp";
    if (!script || !size) return false;
    make_dirs(cinder_home());
    if (!write_file(tmp, script, size, true) || !MoveFileExW(tmp.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
        DeleteFileW(tmp.c_str());
        return false;
    }
    return change_settings(S.channel, [&](const std::string& s) { return json_set(s, "check_update", json_quote(path)); });
}

// Whether install.ps1 made this install. The script and an install.json alone don't say so: the update check of an
// install made by this exe writes a record too, but only install.ps1 itself writes "mode", and "takeover", what it
// has to give back. A record that can't be read counts as the script's.
bool made_by_script(const std::wstring& home) {
    if (!exists(home + L"\\install.ps1") || !exists(home + L"\\install.json")) return false;
    bool all;
    std::string rec = read_text(home + L"\\install.json", nullptr, &all);
    if (rec.compare(0, 3, "\xEF\xBB\xBF") == 0) rec = rec.substr(3);
    size_t from, to;
    return !all || !json_whole(rec) || !json_string(rec, "mode").empty() || json_member(rec, "takeover", &from, &to);
}

// An install.ps1 install that opens Discord's links in Cinder (launcher.json url_handler): Discord
// points discord:// at its own exe each time it starts, which is Cinder's build. The launcher puts it
// back once Discord runs (launcher/cinder.py take_links_back), but the build it points at can go in this
// setup. As there: only over a value that points into Cinder's folder.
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

// What changes while the setup gets on (setup::Wait): its step, and how much the search for Discord's functions has
// written, which goes on while the step stays the same.
std::string setup_news() {
    std::string s = file_text(cinder_home() + L"\\progress.txt");
    WIN32_FILE_ATTRIBUTE_DATA d{};
    GetFileAttributesExW((cinder_home() + L"\\progress-detail.txt").c_str(), GetFileExInfoStandard, &d);
    for (DWORD v : {d.nFileSizeHigh, d.nFileSizeLow, d.ftLastWriteTime.dwHighDateTime, d.ftLastWriteTime.dwLowDateTime}) s += "|" + std::to_string(v);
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

// The first install, as far as privacy notes go: no Cinder in this channel, and no settings from an earlier one (or the copy that
// the runtime keeps of the last good ones). All channels share that file. False when nobody can know which folder it is in.
std::wstring settings_file() { return cinder_root() + L"\\settings.json"; }
bool notes_unasked() {
    return home_known() && env(L"CINDER_DATA_DIR").empty() && S.installed.empty() && !exists(settings_file()) && !exists(settings_file() + L".last-good.json");
}
// Only a "no" is written: without a setting Cinder shows them. Never over a file that is there by now, and when it can't be
// written they show.
void save_notes_off() {
    if (!S.notes_off) return;
    static const char text[] = "{\"plugins\":{\"Cinder\":{\"privacyNotes\":false}}}\n";
    const std::wstring path = raw(settings_file());
    HANDLE f = CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (f == INVALID_HANDLE_VALUE) return;
    DWORD wrote = 0;
    const bool ok = WriteFile(f, text, sizeof text - 1, &wrote, nullptr) && wrote == sizeof text - 1 && FlushFileBuffers(f);
    CloseHandle(f);
    if (!ok) DeleteFileW(path.c_str());   // (made here just now)
}

namespace newest { std::wstring too_old(const std::wstring& own, const std::wstring& installed); }   // newest.h

// Result text: prefix "!" marks an error, "+" a success.
bool is_phoenix(const OpenFolder& dir);   // (both below)
bool has_phoenix(const OpenFolder& dir);
bool remove_ours(const OpenFolder& in, const Entry& e, std::wstring* discords);
bool set_aside(const OpenFolder& home, const std::wstring& name);
std::wstring kept_files;   // the folders that set_aside made in this install, one per line
std::wstring kept_still;   // the old copies of app that still have files of somebody's in them
std::wstring kept_why;     // why set_aside could not make room, when it is not a program that uses a file
void old_copy_goes(const OpenFolder& home, const std::wstring& name);
std::wstring kept_text();

// The Cinder from before an install, kept in app.old until the new one has shown that it works (way_back, install_done).
struct Choice {
    bool script = false;      // install.ps1 makes the shortcuts, as chosen; else Cinder has its own icon
    bool replace = false, desktop = false;
    bool update = false;      // over another version: a Discord shortcut that somebody deleted stays deleted
} wants;   // of this install

// What became of it.
struct Icons {
    enum How { kOwn, kReplace, kAlongside, kFailed } how = kOwn;   // kFailed: its own icon, although something else was chosen
    std::wstring gone;        // Discord's shortcuts that could not come back, one per line
};

struct Previous {
    std::wstring real;        // where Cinder's folder really is
    bool there = false;       // one to go back to
    bool watched = false;     // its watcher was running
    std::string settings, record;                 // launcher.json and install.json
    bool known = false, record_known = false;     // whether they could be read: else nothing in them goes back
};

// The setup of an install that goes on after the window stopped waiting for it.
struct Setup {
    int id = 0;                 // which one (0: it ended while the window waited)
    HANDLE process = nullptr;
    DWORD code = 1;
    int channel = 0;
    std::wstring exe, app, kept;   // kept: kept_text() of that install
    bool awake = true, asks = true;
    Previous before;
    Choice wants;
} still_runs;   // of the last do_install (worker then waits for it)

std::wstring still_paused() {
    return L"!Cinder is installed, but it may still be paused, and Discord then starts without it: Cinder's settings could not be saved. Close programs that use " +
           launcher_json(S.channel) + L", then select Repair / Update.";
}

// Cinder.exe isn't in app any more, or Windows doesn't start it (why: its error, 0 without one). Said as it is, also in launcher.log.
std::wstring not_started(const std::wstring& exe, DWORD why) {
    const bool there = exists(exe);
    SYSTEMTIME t;
    GetLocalTime(&t);
    char line[200];
    snprintf(line, sizeof line, "%04d-%02d-%02d %02d:%02d:%02d,%03d ERROR installer: Cinder.exe %s, Windows error %lu\n", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute,
             t.wSecond, t.wMilliseconds, there ? "is in app, but can't be started" : "is not in app any more", why);
    std::vector<std::string> refused;
    if (FILE* log = cinder_log_open(cinder_home(), "launcher.log", false, CinderLogUse::beside, &refused)) {
        fputs(line, log);
        fclose(log);
    }
    const std::wstring number = why ? L" (Windows error " + std::to_wstring(why) + L")" : L"";
    return (there ? L"!Cinder's files are installed, but Windows doesn't start Cinder.exe" + number + L". A virus protection may be blocking it."
                  : L"!Cinder isn't installed completely: Cinder.exe is gone from " + app_dir() + number + L". A virus protection may have moved it.") +
           L" Select Repair / Update to install it again, or ask us on our Discord server: discord.gg/qjFwxh7JRA";
}

// A matching filename alone says nothing about who made a shortcut. Keep other channels,
// unreadable files and reparse points intact. Call with COM initialized, without resolving a link.
bool own_icon(const std::wstring& lnk, bool allow_missing = false) {
    if (lnk.empty()) return false;
    DWORD attrs = GetFileAttributesW(lnk.c_str());
    if (attrs == INVALID_FILE_ATTRIBUTES) {
        DWORD why = GetLastError();
        return allow_missing && (why == ERROR_FILE_NOT_FOUND || why == ERROR_PATH_NOT_FOUND);
    }
    if (attrs & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) return false;
    IShellLinkW* sl = nullptr;
    IPersistFile* pf = nullptr;
    wchar_t to[MAX_PATH * 2] = L"";
    bool ours = SUCCEEDED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&sl))) &&
        SUCCEEDED(sl->QueryInterface(IID_PPV_ARGS(&pf))) && SUCCEEDED(pf->Load(lnk.c_str(), STGM_READ)) &&
        sl->GetPath(to, MAX_PATH * 2, nullptr, SLGP_RAWPATH) == S_OK &&
        (same_name(to, app_dir() + L"\\Cinder.exe") || same_name(to, app_dir() + L".prev\\Cinder.exe"));
    if (pf) pf->Release();
    if (sl) sl->Release();
    return ours;
}

std::wstring menu_conflict() {
    HRESULT com = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    bool unavailable = !own_icon(start_menu_lnk());
    if (SUCCEEDED(com)) CoUninitialize();
    return unavailable ? L"The Start Menu shortcut is unavailable. Open " + app_dir() + L"\\Cinder.exe instead." : L"";
}

// What to add when the shortcuts are not the ones that were chosen (install.ps1 -OnlyShortcuts left them as they were).
std::wstring icons_said(const Icons& icons) {
    return (icons.how == Icons::kFailed ? L"\nThe shortcuts could not be set up the way you chose. Select Repair / Update to retry. Details: " +
                                              cinder_home(0) + L"\\install.log" : std::wstring()) +
           (icons.gone.empty() ? L"" : L"\n" + icons.gone);
}

// What a setup that has ended means. Never for one that still runs: it has no exit code yet.
std::wstring setup_said(DWORD code, bool watcher, bool awake, bool asks, const Icons& icons = {}) {
    const auto conflict = icons.how == Icons::kReplace ? std::wstring() : menu_conflict();
    if (!awake) return still_paused() + icons_said(icons);
    if (code == 3)   // launcher/cinder.py EXIT_PAUSED
        return L"!Cinder is installed, but paused for Discord " + S.phoenix_version + L": the patch map it needs doesn't fit this Discord now. Until one fits or a Cinder update supports it, Discord opens without Cinder." + icons_said(icons);
    if (code == 8)   // launcher/updater.py EXIT_IN_USE: Discord runs from the build before this one, nothing is wrong
        return std::wstring(L"Cinder is installed, but Discord was opened during setup. ") +
               (watcher ? std::wstring(L"Close Discord completely. Cinder then finishes by itself in a few minutes.")
                : !conflict.empty() ? L"Close Discord completely. " + conflict
                : icons.how == Icons::kReplace ? L"Close Discord completely, then open it again."
                        : L"Close Discord completely, then open \"" + lnk_name() + L"\" from the Start Menu.") + icons_said(icons);
    if (code != 0)
        return L"!Cinder is installed, but setup for Discord failed. Select Repair / Update to retry. See " + cinder_home() + L"\\launcher.log";
    std::wstring scan = scan_result();
    // The patcher's own word on this version of Discord (nothing is said where it left no record)
    if (S.access && says_false(builds_dir() + L"\\phoenix-" + S.phoenix_version + L"\\build.json", "gate_open"))
        scan += (scan.empty() ? L"" : L"\n") + std::wstring(L"If you see \"No Access\": Cinder can't change that on this version of Discord.");
    return L"+Cinder is ready. " + (!conflict.empty() ? conflict : icons.how == Icons::kReplace ? L"Open Discord as usual." : icons.how == Icons::kAlongside ? L"Open it with its own icon."
                                                                                            : L"Open \"" + lnk_name() + L"\" from the Start Menu.") +
           icons_said(icons) + (scan.empty() ? L"" : L"\n" + scan) +
           (asks ? L"" : L"\nCinder can't ask you before it tries a new version of Discord: that setting could not be saved. Select Repair / Update to retry.");
}

// Gives a folder in Cinder's another name in there: in one step, and never where something is already. A file in it that is
// open for a moment (a scanner reads new programs) stops that, so it tries for about 5 seconds.
bool rename_in(const OpenFolder& home, const std::wstring& from, const std::wstring& to) {
    for (int tries = 1;; tries++) {
        if (MoveFileExW(raw(home.path + L"\\" + from).c_str(), raw(home.path + L"\\" + to).c_str(), 0)) return true;
        DWORD why = GetLastError();
        if (tries == 20 || (why != ERROR_ACCESS_DENIED && why != ERROR_SHARING_VIOLATION && why != ERROR_LOCK_VIOLATION)) return false;
        Sleep(250);
    }
}

// In app until its install is finished, as install.ps1 writes it ($CinderUnfinished). An app.old beside it is the Cinder that worked.
const wchar_t kUnfinished[] = L"install-unfinished";

// Whether a first run that ended with this left Cinder ready: also when it is paused (3), or Discord was opened meanwhile (8).
bool is_ready(DWORD code) { return code == 0 || code == 3 || code == 8; }

// The settings right after the swap, before anything of this install changes them.
Previous kept_from(const std::wstring& real, bool there, bool watched) {
    Previous p{real, there, watched};
    const Launcher now = read_launcher(S.channel);
    p.settings = settings_of(S.channel, now, &p.known);
    p.known = p.known && now.known && !now.big;
    const std::wstring at = cinder_home() + L"\\install.json";
    p.record = read_text(at, nullptr, &p.record_known);
    p.record_known = p.record_known || !exists(at);
    return p;
}

// app.old gets its place back from a Cinder that didn't get ready, which is in app.failed then. When that can't be done, app stays.
bool swap_back(const OpenFolder& home) {
    const std::wstring in_app = home.path + L"\\app\\CinderInstaller.exe", moved = home.path + L"\\CinderInstaller.removing.exe";
    const bool there = !home.find(L"app").name.empty();
    // (this program can be the one in app, and a running program can be moved but not deleted)
    const bool out = same_name(running, in_app) && MoveFileExW(in_app.c_str(), moved.c_str(), MOVEFILE_REPLACE_EXISTING);
    if (out) running = moved;
    auto stays = [&](const wchar_t* name) {
        const std::wstring to = home.path + L"\\" + name + L"\\CinderInstaller.exe";
        if (out && MoveFileExW(moved.c_str(), to.c_str(), 0)) running = to;
        return false;
    };
    if (there && (!set_aside(home, L"app.failed") || !rename_in(home, L"app", L"app.failed"))) return stays(L"app");
    if (!rename_in(home, L"app.old", L"app")) return stays(there && !rename_in(home, L"app.failed", L"app") ? L"app.failed" : L"app");
    if (!exists(in_app)) CopyFileW(running.c_str(), in_app.c_str(), TRUE);   // (without it nothing could uninstall Cinder)
    return true;
}

// The new Cinder is ready: nothing needs the one from before any more.
void install_done(const Previous& before) {
    OpenFolder home(cinder_home());
    if (!home.open() || home.real != before.real) return;
    bool done = false;
    {
        OpenFolder app(home, home.find(L"app"), false);
        done = app.open() && erase(app, app.find(kUnfinished));
    }
    if (done) old_copy_goes(home, L"app.old");   // (with that file, the next install would put back what is left of it)
}

// What an install changed in launcher.json as it was before: the pause, the update check, the access switch, and the versions
// of Discord that Cinder may run on. And the access switch in install.ps1's record (launcher/cinder.py save_app_access).
std::string member_back(const std::string& s, const std::string& was, const char* name) {
    size_t from, to;
    return json_member(was, name, &from, &to) ? json_set(s, name, was.substr(from, to - from)) : json_remove(s, name);
}
bool record_back(const Previous& before) {
    const std::wstring at = cinder_home() + L"\\install.json", tmp = at + L".new";
    auto plain = [](const std::string& s) { return s.compare(0, 3, "\xEF\xBB\xBF") == 0 ? s.substr(3) : s; };
    const std::string was = plain(before.record);
    if (!json_whole(was)) return before.record_known;   // (none, or one that nothing changes: save_app_access)
    bool all;
    const std::string now = plain(read_text(at, nullptr, &all));
    if (!all || !json_whole(now)) return false;
    const std::string want = member_back(now, was, "gate");
    return want == now || (write_file(tmp, (const uint8_t*)want.data(), want.size(), true) && MoveFileExW(tmp.c_str(), at.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH));
}
bool settings_back(const Previous& before) {
    const bool record = record_back(before);
    return before.known && change_settings(S.channel, [&](std::string s) {
        for (const char* name : {"paused", "check_update", "app_access", "allowed"}) s = member_back(s, before.settings, name);
        return s;
    }) && record;
}

// The new Cinder didn't get ready (why). The one from before gets its place and its settings back. Returns what to say.
std::wstring way_back(const Previous& before, const std::wstring& why) {
    const std::wstring app = app_dir();
    // Another installer can have finished its own Cinder in there since then: that one stays, and app.old may be gone.
    const bool finished = exists(app + L"\\Cinder.exe") && !exists(app + L"\\" + kUnfinished);
    if (!before.there || finished || !exists(app + L".old\\Cinder.exe")) return why;
    stop_cinder_watcher();
    bool back = false;
    {
        OpenFolder home(cinder_home());
        back = home.open() && home.real == before.real && swap_back(home);
        if (back) old_copy_goes(home, L"app.failed");
    }
    if (!back) return why + L"\nThe Cinder from before is in " + app + L".old, and it could not be moved back. Close programs that use a file in there, then run setup again.";
    const bool saved = settings_back(before);
    // (its line in Windows' list of apps already has the new version when the setup went on in the background)
    std::wstring version = app_version(app);
    if (!version.empty() && RegGetValueW(HKEY_CURRENT_USER, uninstall_key().c_str(), L"DisplayVersion", RRF_RT_REG_SZ, nullptr, nullptr, nullptr) == ERROR_SUCCESS)
        RegSetKeyValueW(HKEY_CURRENT_USER, uninstall_key().c_str(), L"DisplayVersion", REG_SZ, version.c_str(), (DWORD)((version.size() + 1) * sizeof(wchar_t)));
    if (before.watched) start_watcher(app + L"\\Cinder.exe", app);
    return L"!The new Cinder didn't get ready, so the one from before is back in its place" + std::wstring(saved ? L"." : L". Not all of its settings could be put back.") +
           L"\nWhat went wrong: " + why.substr(1);
}

// What opens Cinder, and its line in Windows' list of apps. Only for one that is ready.
void add_entries(const std::wstring& exe, const std::wstring& app, bool desktop, const std::wstring& version) {
    post_status(L"Adding Cinder to the Start Menu...");
    HRESULT com = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    std::wstring desc = std::wstring(L"Discord") + kChannelSuffix[S.channel] + L" with Cinder";
    const std::wstring menu = start_menu_lnk(), desk = desktop_lnk();
    if (own_icon(menu, true)) make_shortcut(menu, exe, app, desc);
    if (desktop) {
        if (own_icon(desk, true)) make_shortcut(desk, exe, app, desc);
    } else if (own_icon(desk)) DeleteFileW(desk.c_str());
    register_uninstall(app + L"\\CinderInstaller.exe", version);
    // What an older Cinder set and this one doesn't (as install.ps1 Remove-OldEntries). One that stays does no harm.
    if (has_sign_in_entry()) RegDeleteKeyValueW(HKEY_CURRENT_USER, kRunKey, lnk_name().c_str());
    const std::wstring lnk = lnk_in(FOLDERID_Programs, lnk_name() + L" (access gate only)");
    if (own_icon(lnk)) DeleteFileW(lnk.c_str());
    if (SUCCEEDED(com)) CoUninitialize();
}

DWORD run_script(const std::wstring& home, const std::wstring& args, std::wstring* gone);   // (below)

// Makes the shortcuts that were chosen: install.ps1 does it, which records what it changes and can give it back. For a Cinder
// that is installed and ready. When it fails all of them are as add_entries left them. saved: that script is in Cinder's folder.
Icons set_icons(const Choice& c, bool saved) {
    Icons icons;
    if (!c.script) return icons;
    icons.how = saved && !run_script(cinder_home(0), std::wstring(L"-OnlyShortcuts -Yes -Mode ") + (c.replace ? L"Replace" : L"Alongside") + (c.desktop ? L" -Desktop" : L"") +
                                                         (c.update ? L" -Update" : L""), &icons.gone)
                    ? (c.replace ? Icons::kReplace : Icons::kAlongside) : Icons::kFailed;
    return icons;
}

std::wstring install_app(bool desktop) {
    std::wstring elsewhere, wrong = check_home(true, OpenFolder(home_known() ? cinder_home() : L""), &elsewhere);
    if (!wrong.empty()) return L"!" + wrong + L" Nothing was changed.";
    bool big, healed = false;   // healed: app.old got its name back below
    auto untouched = [&] { return std::wstring(healed ? L"!The Cinder from before is back in its place, but it was not repaired" : L"!Nothing was changed"); };
    auto unsaved = [&] {
        return untouched() + L": Cinder's settings could not be saved. " +
               (big ? launcher_json(S.channel) + L" is too big (over 1 MB). Move it away, then try again." : L"Close programs that use " + launcher_json(S.channel) + L", then try again.");
    };
    if (!remember_phoenix(&big, true)) return unsaved();   // (known already: nothing is unpacked or stopped for it)
    bool known;
    Launcher now = read_launcher(S.channel);
    std::string cfg = settings_of(S.channel, now, &known);
    // (only when it is known which folder is meant)
    auto discord = find_phoenix(S.channel, cfg);
    std::wstring at = final_path(discord.dir) + L"\\", builds = final_path(builds_dir());
    if (!discord.version.empty() && !builds.empty() && _wcsnicmp(at.c_str(), (builds + L"\\").c_str(), builds.size() + 1) == 0)   // (an earlier install.ps1 -Dir)
        return L"!Nothing was changed: Discord's app is in " + discord.dir + L", and Cinder makes its own copies in " + builds_dir() +
               L", so it can't use it there. Move that folder somewhere else, then run install.ps1 with -Phoenix and its new place.";
    if (now.known && known && discord.version.empty()) return L"!Nothing was changed: Discord's new desktop app is not there any more. Open Discord once, then try again.";
    // Not app.new: an update that goes in meanwhile puts its own files there.
    std::wstring app = app_dir(), fresh = app + L".setup", old = app + L".old", prev = app + L".prev";
    post_status(L"Unpacking Cinder...");
    if (!make_dirs(cinder_home())) return L"!Setup could not create the folder " + cinder_home();
    OpenFolder home(cinder_home());
    if (!home.open()) return L"!Setup could not open the folder " + cinder_home();
    wrong = check_home(true, home, &elsewhere);   // (the one that is held from here on: it can be a new one)
    if (!wrong.empty()) return L"!" + wrong + L" Nothing was changed.";
    auto clear = [&](const wchar_t* name) { return remove_tree(home, home.find(name)); };
    // Somebody can have put a copy of Discord's app in there with install.ps1 -Dir. It would go with the old app, so nothing does.
    auto discord_in_app = [&]() -> std::wstring {
        for (const wchar_t* d : {L"app", L"app.prev", L"app.old", L"app.failed", L"app.new", L"app.new-2", L"app.setup"}) {
            OpenFolder dir(home, home.find(d), false);
            if (!dir.gone() && (!dir.open() || has_phoenix(dir)))   // (can't be opened: nobody knows)
                return untouched() + L": a copy of Discord's app is, or may be, in " + home.path + L"\\" + d + L" or a folder in there. Move it somewhere else, then try again.";
        }
        return L"";
    };
    wrong = discord_in_app();
    if (!wrong.empty()) return wrong;
    clear(L"app.setup");
    Entry there = home.find(L"app.setup");
    if (!halted.empty() || there.link() || !make_dirs(fresh)) return L"!Setup could not create the folder " + fresh;
    std::wstring err;
    if (!unpack(fresh, &err)) { clear(L"app.setup"); return L"!Install failed: " + err; }
    std::wstring version = payload_version();
    const std::string v8 = narrow(version);
    write_file(fresh + L"\\version.txt", (const uint8_t*)v8.data(), v8.size());
    const char unfinished[] = "The install of this Cinder is not finished yet.\r\n";
    if (!write_file(fresh + L"\\" + kUnfinished, (const uint8_t*)unfinished, sizeof unfinished - 1) ||
        !CopyFileW(running.c_str(), (fresh + L"\\CinderInstaller.exe").c_str(), FALSE)) {   // (without it nothing could uninstall Cinder)
        clear(L"app.setup");
        return L"!Setup could not copy the installer. Check your free disk space, or download the installer again, and try again.";
    }
    post_status(L"Installing Cinder files...");
    bool watched = stop_cinder_watcher() || S.setup[S.channel];   // (a setup that has just ended by itself would have started one)
    auto watch_again = [&] { if (watched && exists(app + L"\\Cinder.exe")) start_watcher(app + L"\\Cinder.exe", app); };   // (nothing was replaced)
    if (final_path(cinder_home()) != home.real) return L"!Setup stopped: " + cinder_home() + L" was changed by something else at the same time.";
    // An app that was put in place, but not finished: app.old is the Cinder that worked, whatever is in app. It goes back first, or
    // it would be deleted below. Not before it is known that this install goes on, unless nothing in app can start.
    const Entry was = home.find(L"app"), before = home.find(L"app.old");
    const bool marked = !was.link() && !before.link() && exists(app + L"\\" + kUnfinished) && !exists(old + L"\\" + kUnfinished) && exists(old + L"\\Cinder.exe");
    auto stuck = [&]() -> std::wstring {
        if (!marked || healed) return L"";
        healed = swap_back(home);
        if (healed) return L"";
        clear(L"app.setup");
        watch_again();
        return L"!Setup stopped: the last install didn't finish. The Cinder from before is in " + old + L", and it could not be moved back to " + app + L". Close programs that use a file in there, then run setup again.";
    };
    if (!exists(app + L"\\Cinder.exe")) wrong = stuck();
    if (!wrong.empty()) return wrong;
    // Without Cinder.exe in app, but with one in app.old, an install was stopped halfway. Then app.old is the Cinder, or a part of it:
    // it gets its name back, or it stays until the new one is in (half: some of it is in app).
    const bool cut = !healed && !exists(app + L"\\Cinder.exe") && (before.link() || exists(old + L"\\Cinder.exe"));
    if (cut && (was.link() || before.link())) {
        clear(L"app.setup");
        return L"!Setup stopped: there is no Cinder in " + app + L", and " + (before.link() ? old : app) + L" is a link to another folder. Setup left both alone. Move the link somewhere else, then try again.";
    }
    if (cut && was.name.empty()) {
        if (!rename_in(home, L"app.old", L"app")) {
            clear(L"app.setup");
            return L"!Setup stopped: the Cinder from before is in " + old + L", and it could not be moved back to " + app + L". Close programs that use a file in it, then run setup again.";
        }
        healed = true;
    }
    const bool half = cut && !healed;
    const wchar_t* away = half ? L"app.failed" : L"app.old";   // where app goes, until the new one is in
    // Discord was closed for this, which is what a waiting update waits for: it may have gone in meanwhile.
    // Nobody can put one in from here on. (No app: it was stopped between its two renames, and prev is the Cinder.)
    std::wstring installed = exists(app) ? installed_version(S.channel) : app_version(prev);
    std::wstring why = newest::too_old(version, installed);
    if (why.empty() && !before.link() && exists(old + L"\\Cinder.exe")) why = newest::too_old(version, app_version(old));   // (the newer of the two counts)
    if (!why.empty()) {
        clear(L"app.setup");
        if (exists(app) || rename_in(home, L"app.prev", L"app")) start_watcher(app + L"\\Cinder.exe", app);   // it finishes or undoes an update that was stopped here
        return L"!" + why;
    }
    wrong = stuck();
    if (!wrong.empty()) return wrong;
    // Before anything is replaced: without it Cinder may not find Discord. And only now: the watcher could write there too.
    if (!remember_phoenix(&big)) {
        clear(L"app.setup");
        watch_again();
        return unsaved();
    }
    wrong = discord_in_app();   // (put there while this unpacked)
    if (!wrong.empty()) {
        std::wstring stays;
        remove_ours(home, home.find(L"app.setup"), &stays);   // (it can be in there)
        watch_again();
        return wrong;
    }
    if (!set_aside(home, away)) {
        clear(L"app.setup");
        watch_again();
        return (healed ? untouched() : L"!Cinder was not changed") + L": " + home.path + L"\\" + away + L" is left from an earlier install and can't be moved out of the way. " +
               (kept_why.empty() ? L"Close programs that use files in it, then try again." : kept_why);
    }
    // This program can be the one in app: out of there first, as a running program can be moved but not deleted.
    const std::wstring exe_in_app = app + L"\\CinderInstaller.exe", moved = cinder_home() + L"\\CinderInstaller.removing.exe";
    bool out = same_name(running, exe_in_app) && MoveFileExW(exe_in_app.c_str(), moved.c_str(), MOVEFILE_REPLACE_EXISTING);
    if (out) running = moved;
    auto back = [&](const std::wstring& name) {
        const std::wstring to = home.path + L"\\" + name + L"\\CinderInstaller.exe";
        if (out && MoveFileExW(moved.c_str(), to.c_str(), 0)) running = to;
    };
    const bool had = exists(app);
    if (had && !rename_in(home, L"app", away)) {
        back(L"app");
        clear(L"app.setup");
        watch_again();
        return L"!Setup could not replace Cinder's files. Close any open copies of Cinder, and programs that use a file in " + app + L", then try again.";
    }
    if (!rename_in(home, L"app.setup", L"app")) {
        if (had && !rename_in(home, away, L"app")) {
            back(away);
            return L"!Setup stopped halfway: the Cinder from before is in " + old + L" now, and it could not be moved back to " + app + L". Close programs that use a file in it, then run setup again.";
        }
        back(L"app");
        watch_again();
        return L"!Setup could not move Cinder's files into place. Close Cinder and try again.";
    }
    uninstalled = false;
    const Previous previous = kept_from(home.real, had && !half && exists(old + L"\\Cinder.exe") && !exists(old + L"\\" + kUnfinished), watched);
    if (!previous.there) old_copy_goes(home, L"app.old");
    // A fresh app: the self-update's way back (app.prev) and its state (an "applying" left by an
    // applier stopped above) belong to the old one; the next watcher must not roll this one back.
    clear(L"app.new");
    for (const wchar_t* d : {L"app.prev", L"app.failed", L"app.new-2"}) old_copy_goes(home, d);   // (what can't go now stays until the next install)
    Entry update = home.find(L"update.json");
    if (!update.folder()) erase(home, update);
    save_notes_off();
    restore_url_handler();
    bool awake = end_pause();   // (only now: the old files don't support that Discord)
    const uint8_t* script = nullptr;
    size_t script_size = 0;
    resource(5, &script, &script_size);
    bool asks = set_update_check(script, script_size);
    home.close();               // (held until its settings are written)

    // Cinder gets ready first. What opens it comes after that, and only when it worked: a failure leaves the entries as they were.
    std::wstring exe = app + L"\\Cinder.exe";
    post_status(setup::Wait(0).says(L"", 0));
    DeleteFileW((cinder_home() + L"\\progress.txt").c_str());
    DeleteFileW((cinder_home() + L"\\progress-detail.txt").c_str());
    STARTUPINFOW si{sizeof si};
    PROCESS_INFORMATION pi{};
    std::wstring cmd = L"\"" + exe + L"\" --build-only --allow-build --set-app-access " + (S.access ? L"on" : L"off");
    if (!CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, app.c_str(), &si, &pi)) {
        return way_back(previous, not_started(exe, GetLastError()));
    }
    CloseHandle(pi.hThread);
    // Show each step of the patch as the launcher reports it, so the window never looks stuck.
    int pct = 0, last_pct = -1;
    std::wstring step, last;
    DWORD code = 1;
    setup::Wait wait(GetTickCount64());
    setup::Now state;
    do {
        bool ended = WaitForSingleObject(pi.hProcess, 300) != WAIT_TIMEOUT;
        if (ended && !GetExitCodeProcess(pi.hProcess, &code)) code = 1;
        state = wait.look(GetTickCount64(), setup_news(), ended, code);
        if (read_progress(pct, step) && pct != last_pct) post_percent(last_pct = pct);
        if (std::wstring says = wait.says(step, pct, setup::scans(file_text(cinder_home() + L"\\progress-detail.txt"))); state == setup::Now::kWait && says != last) post_status(last = says);
    } while (state == setup::Now::kWait);
    post_percent(-1);
    if (state == setup::Now::kBackground) {
        if (exists(exe)) add_entries(exe, app, desktop, version);   // (now: nobody is there for it any more once this window is closed)
        // No watcher yet: it would find no build and ask about this Discord (install.ps1 -CheckUpdate) in the middle of the
        // setup, then wait for launcher.lock to build it. It starts when the setup has ended (worker).
        static int installs = 0;
        still_runs = {++installs, pi.hProcess, 1, S.channel, exe, app, L"", awake, asks, previous, wants};
        return !awake ? still_paused() : wants.script ? L"Cinder is installed. It is still setting itself up in the background, which takes a while on this PC. When that is done, this window sets up the shortcuts and says so. Leave it open until then."
                                       : L"Cinder is installed. It is still setting itself up in the background. Leave this window open until setup finishes.";
    }
    CloseHandle(pi.hProcess);
    DWORD refused = 0;
    // (Cinder starts it with Discord, so only for what this setup closed, or for a Discord that was opened meanwhile)
    bool watcher = is_ready(code) && (code == 8 || previous.watched) && start_watcher(exe, app, code == 8 ? 5000 : 0, &refused);
    if (refused || !exists(exe)) return way_back(previous, not_started(exe, refused));
    if (!is_ready(code)) return way_back(previous, setup_said(code, false, awake, asks));
    install_done(previous);
    add_entries(exe, app, desktop, version);
    if (wants.script) post_status(L"Setting up the shortcuts...");
    return setup_said(code, watcher, awake, asks, set_icons(wants, asks));
}

std::wstring do_install(bool desktop) {
    still_runs = {};
    halted.clear();
    kept_files.clear();
    kept_still.clear();
    std::wstring said = install_app(desktop);
    said += kept_text();
    still_runs.kept = kept_text();
    return halted.empty() ? said : said + L"\n" + halted_text();
}

// What an uninstall removes from Cinder's folder without "purge", besides app: the same names as
// install.ps1's $CinderDirs and $CinderFiles (launcher/tests/test_uninstall_lists.py compares them).
// Settings, plugins, themes and the logs of the launcher and the runtime stay. takeover goes only when it is
// empty: what is still in it was not given back.
constexpr const wchar_t* kOurDirs[] = {L"builds", L"updates", L"app.new", L"app.setup"};
// app and what an install or update keeps of an earlier one. In these only Cinder's own files go: the ones in
// their list, which comes with every release (install/make_manifest.py), and these, the list itself last.
constexpr const wchar_t* kOurApps[] = {L"app", L"app.prev", L"app.old", L"app.failed", L"app.new-2"};
constexpr const wchar_t* kAppFiles[] = {L"Cinder.exe", L"cindercore.dll", L"vpcore.dll", L"version.txt", L"VERSION", L"CinderInstaller.exe", L"install-unfinished", L"cinder-files.txt"};
constexpr const wchar_t* kOurFiles[] = {
    L"launcher.json", L"launcher-state.json", L"launcher-state.json.lock", L"launcher.lock", L"watch.lock", L"check.lock", L"open.lock", L"waiting.lock",
    L"update.json", L"update.json.lock", L"update-request.json", L"update.lock", L"update-stage.lock",
    L"progress.txt", L"progress-detail.txt", L"install.log", L"install.log.1", L"cinder.ico", L"discord-end.json", L"discord-request.json",
    // written beside a file and renamed over it: left behind when that was cut short
    L"launcher.json.tmp", L"launcher.json.<mkstemp>.tmp", L"launcher-state.<mkstemp>.tmp", L"shortcut.<mkstemp>.tmp", L"update.json.<mkstemp>.tmp",
    L"update-request.json.tmp", L"update-request.json.<mkstemp>.tmp", L"update-request.json.<seconds>.<guid>.taking",
    L"update-request.json.<seconds>.<guid>.taking.<mkstemp>.tmp",
    L"install.json.<mkstemp>.tmp", L"install.ps1.<mkstemp>.tmp", L"progress.txt.tmp", L"launcher.json.new", L"install.json.new", L"update-request.json.new",
    L"discord-end.json.<mkstemp>.tmp", L"discord-request.json.tmp", L".log-<guid>",
    // one that could not be read, kept beside the new one
    L"launcher.json.broken", L"launcher.json.broken-<n>", L"install.json.broken", L"install.json.broken-<n>"};
// What the runtime keeps there, removed with "purge": the same names as install.ps1's $CinderData. Anything
// else stays, and the result names it: Cinder's folder also has things that are not Cinder's, like the key
// a developer's PC signs patch maps with (map-signing, tools/mapkey.py).
constexpr const wchar_t* kOurData[] = {
    L".cinder-save-<guid>.tmp", L"settings.json", L"settings.json.tmp", L"settings.json.damaged-<ms>-0", L"settings.json.damaged-<ms>-<nn>",
    L"settings.json.last-good.json", L"settings.json.last-good.json.tmp", L"datastore.json", L"datastore.json.tmp", L"datastore.json.bad-<seconds>",
    L"msglog.jsonl", L"msglog.jsonl.old", L"notification-log.json", L"notification-log.json.tmp", L"health.json", L"health.json.tmp", L"login-picture.bin", L"login-picture.bin.tmp", L"errors.json",
    L"user-plugins.json", L"user-plugins.json.tmp", L"user-plugins-running.json", L"import-vencord.json", L"import-vencord.imported.json", L"import-vencord.read.json",
    L"cinder-settings-before-import-<seconds>.json", L"cinder-settings-before-import-<seconds>-<nn>.json",
    L"cinder-settings-before-import-<seconds>.json.tmp", L"cinder-settings-before-import-<seconds>-<nn>.json.tmp", L"cindercore.log", L"cindercore.log.1", L"vpcore.log", L"vpcore.log.1", L"launcher.log", L"launcher.log.1",
    L"core.lock", L"vp-symbols.json", L"dev-page", L"userplugins", L"themes",
    L"plugin-types", L"plugin-builds", L"plugin-data", L"userplugins-removed"};
// The folders among them. plugin-types: what Cinder writes for a plugin author's editor. plugin-builds: what it compiled.
// plugin-data: files that plugins keep. userplugins-removed: plugins the user removed.
constexpr const wchar_t* kDataFolders[] = {L"userplugins", L"themes", L"plugin-types", L"plugin-builds", L"plugin-data", L"userplugins-removed"};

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
        if (*name > 0x7f || towlower(*pattern) != towlower(*name)) return false;   // (no name of Cinder's has a letter outside ASCII)
    if (!*pattern) return !*name;
    for (const Part& p : kParts) {
        size_t len = wcslen(p.token), n = wcsspn(name, p.chars);
        if (wcsncmp(pattern, p.token, len) != 0) continue;
        return n >= p.min && n <= p.max && !(p.min != p.max && *name == L'0') && matches(pattern + len, name + n);
    }
    return false;
}

// One of kOurData, and of its kind (a folder called settings.json, or a file called themes, is somebody else's).
bool is_data(const Entry& e) {
    return e.folder() == std::any_of(std::begin(kDataFolders), std::end(kDataFolders), [&](const wchar_t* n) { return same_name(e.name, n); }) &&
           std::any_of(std::begin(kOurData), std::end(kOurData), [&](const wchar_t* p) { return matches(p, e.name.c_str()); });
}
// The folders that an uninstall can leave besides those, the other channels' and what a stopped install leaves: install.ps1's $CinderLeft.
constexpr const wchar_t* kLeftDirs[] = {L"phoenix", L"takeover", L"kept-files", L"ptb", L"canary", L"app.new", L"app.setup"};
// Whether a folder is what an uninstall leaves: the runtime's log is in it, or nothing but Cinder's names. An empty one is that too.
bool holds_settings(const OpenFolder& dir) {
    std::vector<Entry> in;
    bool all = dir.list(&in);
    if (std::any_of(in.begin(), in.end(), [](const Entry& e) { return !e.folder() && (same_name(e.name, L"cindercore.log") || same_name(e.name, L"vpcore.log")); })) return true;   // vpcore.log: its name before 1.0.0
    return all && std::all_of(in.begin(), in.end(), [](const Entry& e) {
        if (is_data(e)) return true;
        if (!e.folder()) return same_name(e.name, L"install.json") || same_name(e.name, L"install.ps1");
        return std::any_of(std::begin(kLeftDirs), std::end(kLeftDirs), [&](const wchar_t* d) { return same_name(d, e.name); });
    });
}

std::wstring path_leaf(const std::wstring& p) { return p.substr(p.find_last_of(L'\\') + 1); }

// Deletes the files (not folders) in a folder that match name, as matches() has it. Returns those it could not, one per line.
std::wstring delete_files(const OpenFolder& dir, const std::wstring& name) {
    std::wstring stuck;
    for (const Entry& e : dir.all())
        if (!e.folder() && matches(name.c_str(), e.name.c_str()) && !erase(dir, e)) stuck += L"\n" + dir.path + L"\\" + e.name;
    return stuck;
}

// A plain path inside a folder: no empty part, none that ends in a dot or space, no drive.
bool plain_path(const std::wstring& rel) {
    size_t from = 0;
    for (size_t i = 0; i <= rel.size(); i++) {
        if (i < rel.size() && rel[i] != L'\\') {
            if (rel[i] < 32 || wcschr(L"/:*?\"<>|", rel[i])) return false;
            continue;
        }
        if (i == from || rel[i - 1] == L'.' || rel[i - 1] == L' ') return false;
        from = i + 1;
    }
    return true;
}

// The files Cinder put into its app folder, the list itself last (a second try needs it). False when there is
// a list that can't be read.
bool app_names(const std::wstring& app, std::vector<std::wstring>* names) {
    std::wstring list = app + L"\\cinder-files.txt";
    std::string text;
    HANDLE h = CreateFileW(raw(list).c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
    if (h != INVALID_HANDLE_VALUE) {
        char buf[4096];
        DWORD n = 0;
        BOOL ok;
        while ((ok = ReadFile(h, buf, sizeof buf, &n, nullptr)) && n && text.size() < (1 << 20)) text.append(buf, n);
        CloseHandle(h);
        if (!ok) return false;
    } else if (exists(list)) return false;
    for (size_t at = 0; at < text.size();) {
        size_t end = std::min(text.find('\n', at), text.size());
        std::wstring rel = widen(text.substr(at, end - at));
        at = end + 1;
        if (!rel.empty() && rel.back() == L'\r') rel.pop_back();
        for (auto& c : rel) if (c == L'/') c = L'\\';
        if (plain_path(rel) && std::none_of(std::begin(kAppFiles), std::end(kAppFiles), [&](const wchar_t* f) { return _wcsicmp(f, rel.c_str()) == 0; })) names->push_back(rel);
    }
    names->insert(names->end(), std::begin(kAppFiles), std::end(kAppFiles));
    return true;
}

struct AnyCase { bool operator()(const std::wstring& a, const std::wstring& b) const { return _wcsicmp(a.c_str(), b.c_str()) < 0; } };
// Removes the files in dir (which is before, seen from the app folder) that are in names, and the folders on the way to them
// when nothing else is in there. Adds what could not go to *stuck, and what is not Cinder's to *left, as paths inside the app
// folder; a folder only when it is empty, linked or can't be read. A copy of Discord's app stays with everything in it: its
// folder is added to *discords, and an empty name to *left. keep is this program's file when it is still in there.
void remove_listed(const OpenFolder& dir, const std::wstring& before, const std::set<std::wstring, AnyCase>& names, const std::wstring& keep,
                   std::wstring* stuck, std::vector<std::wstring>* left, std::wstring* discords) {
    std::vector<Entry> in;
    if (!dir.list(&in)) *stuck += L"\n" + dir.path;
    for (const Entry& e : in) {
        std::wstring rel = before + e.name, path = dir.path + L"\\" + e.name;
        if (same_name(path, keep) || same_name(rel, L"cinder-files.txt")) continue;   // (the list goes last)
        if (!e.folder() && names.count(rel)) {
            if (!erase(dir, e)) *stuck += L"\n" + path;
        } else if (!e.folder() || e.link()) {
            left->push_back(rel);
        } else {
            auto next = names.lower_bound(rel + L"\\");
            bool ours = next != names.end() && _wcsnicmp(next->c_str(), (rel + L"\\").c_str(), rel.size() + 1) == 0;
            size_t had = left->size();
            OpenFolder sub(dir, e, ours);
            if (sub.open() && is_phoenix(sub)) {
                *discords += L"\n" + sub.path;
                left->push_back(L"");
                continue;
            }
            if (sub.open()) remove_listed(sub, rel + L"\\", names, keep, stuck, left, discords);
            else if (ours && !sub.gone()) *stuck += L"\n" + path;
            if (left->size() == had && !sub.gone() && !(ours && sub.remove())) left->push_back(rel);
        }
    }
}

// Removes Cinder's own files from its app folder (name, in Cinder's), then the folder if nothing else is in it. Never looks
// through a link. keep is this program's file when it is still in there: it can't go yet. Returns what could
// not be removed, one per line, and adds what is not Cinder's to stayed, and the copies of Discord's app to discords.
std::wstring remove_app(const OpenFolder& home, const std::wstring& name, const std::wstring& keep, std::wstring* stayed, std::wstring* discords) {
    Entry e = home.find(name), list;
    std::wstring app = home.path + L"\\" + e.name;
    if (!e.folder()) return L"";   // (a file of that name is not Cinder's)
    if (e.link()) return erase(home, e) ? L"" : L"\n" + app;
    OpenFolder dir(home, e);
    if (!dir.open()) return dir.gone() ? L"" : L"\n" + app;
    std::vector<std::wstring> names, left;
    if (!app_names(app, &names)) return L"\n" + app + L"\\cinder-files.txt";
    std::wstring stuck;
    remove_listed(dir, L"", {names.begin(), names.end()}, keep, &stuck, &left, discords);
    if (!stuck.empty()) return stuck;   // (with the list, for the second try)
    list = dir.find(L"cinder-files.txt");
    if (list.folder()) left.push_back(list.name);
    else if (!erase(dir, list)) return L"\n" + app + L"\\cinder-files.txt";
    const bool waits = _wcsnicmp(keep.c_str(), (app + L"\\").c_str(), app.size() + 1) == 0 && exists(keep);   // (only the folder it is in)
    if (left.empty()) return !waits && !dir.remove() ? L"\n" + app : L"";
    if (is_phoenix(dir)) {   // (install.ps1 -Dir with this very folder)
        *discords += L"\n" + app;
        return L"";
    }
    left.erase(std::remove(left.begin(), left.end(), L""), left.end());
    if (left.empty()) return L"";
    *stayed += (stayed->empty() ? L"" : L"; ") + app + L": ";
    for (size_t i = 0; i < left.size() && i < 10; i++) *stayed += (i ? L", " : L"") + left[i];
    if (left.size() > 10) *stayed += L" and " + std::to_wstring(left.size() - 10) + L" more";
    return L"";
}

// Makes the name of an old copy of app free, for an install (launcher/updater.py set_aside does the same for an update).
// Cinder's own files in it go. When anything else is in there, the folder with the rest is renamed into kept-files, which
// nothing of Cinder's ever deletes. All that isn't known counts as somebody's: without a list that is most of an old release,
// and with one that can't be read the whole folder. False when the name is not free afterwards; what isn't Cinder's is
// still in there then.
bool set_aside(const OpenFolder& home, const std::wstring& name) {
    const std::wstring from = home.path + L"\\" + name, in = home.path + L"\\kept-files";
    std::vector<std::wstring> names;
    std::wstring stayed, discords;
    kept_why.clear();
    const Entry e = home.find(name);
    if (e.folder() && !e.link()) {
        OpenFolder dir(home, e, false);
        if (!dir.open() || has_phoenix(dir)) return dir.gone();
    }
    if ((e.link() || app_names(from, &names)) && (!remove_app(home, name, L"", &stayed, &discords).empty() || !discords.empty())) return false;
    if (!halted.empty()) return false;
    if (home.find(name).name.empty()) return true;
    const Entry there = home.find(L"kept-files");
    if (!there.name.empty() && (there.link() || !there.folder())) {
        kept_why = L"It has files that aren't Cinder's, and they can't be moved: " + in + L" is a link or a file. Rename or remove that, then try again.";
        return false;
    }
    if (!make_dirs(in)) return false;
    OpenFolder kept(home, home.find(L"kept-files"), false);   // (not open when it is a link or a file)
    if (!kept.open()) return false;
    SYSTEMTIME t;
    GetLocalTime(&t);
    wchar_t day[32];
    swprintf_s(day, L"\\%04d-%02d-%02d", t.wYear, t.wMonth, t.wDay);
    std::wstring first = in + day, to = first;
    for (int n = 2; exists(to); n++) to = first + L"-" + std::to_wstring(n);
    if (!MoveFileExW(raw(from).c_str(), raw(to).c_str(), 0)) return false;   // (a rename: never a copy to another drive)
    kept_files += L"\n" + to;
    return true;
}
// Whether something in an old copy of app isn't Cinder's, or may not be.
bool others_in(const OpenFolder& dir, const std::wstring& before, const std::set<std::wstring, AnyCase>& names) {
    std::vector<Entry> in;
    if (!dir.list(&in)) return !dir.gone();
    return std::any_of(in.begin(), in.end(), [&](const Entry& e) {
        if (e.link()) return true;
        if (!e.folder()) return !names.count(before + e.name);
        OpenFolder sub(dir, e, false);
        return sub.open() ? others_in(sub, before + e.name + L"\\", names) : !sub.gone();
    });
}
// set_aside where nothing waits for the name. What stays is said at the end.
void old_copy_goes(const OpenFolder& home, const std::wstring& name) {
    if (set_aside(home, name)) return;
    const Entry e = home.find(name);
    std::vector<std::wstring> names;
    if (!e.folder() || e.link()) return;
    OpenFolder dir(home, e, false);
    if (dir.gone() || (dir.open() && app_names(dir.path, &names) && !others_in(dir, L"", {names.begin(), names.end()}))) return;
    kept_still += L"\n" + home.path + L"\\" + name;
}
std::wstring kept_text() {
    return (kept_files.empty() ? L"" : L"\nThe files in Cinder's app folder that aren't Cinder's are here now:" + kept_files) +
           (kept_still.empty() ? L"" : L"\nSome files of yours are still in:" + kept_still + L"\nThe next install tries to move them again.");
}

// Starts Windows PowerShell without a window, and without PSModulePath: when PowerShell 7 started this program, its modules are in
// there, which Windows PowerShell can't use. Without it, it looks in its own places.
// (CREATE_NO_WINDOW, not DETACHED_PROCESS: powershell.exe without a console exits at once.)
bool start_powershell(std::wstring cmd, const wchar_t* folder, PROCESS_INFORMATION* pi) {
    std::wstring modules(GetEnvironmentVariableW(L"PSModulePath", nullptr, 0), 0);
    if (!modules.empty()) modules.resize(GetEnvironmentVariableW(L"PSModulePath", modules.data(), (DWORD)modules.size()));
    SetEnvironmentVariableW(L"PSModulePath", nullptr);
    STARTUPINFOW si{sizeof si};
    const bool started = CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, folder, &si, pi);
    if (!modules.empty()) SetEnvironmentVariableW(L"PSModulePath", modules.c_str());
    return started;
}

// install.ps1 in that Cinder's folder, without a window. Returns its exit code. *gone: what it says about Discord's shortcuts
// that were missing and could not come back (Gone-Lines), one line each.
DWORD run_script(const std::wstring& home, const std::wstring& args, std::wstring* gone) {
    std::wstring cmd = L"\"" + env(L"SystemRoot") + L"\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" +
                       home + L"\\install.ps1\" " + args;
    PROCESS_INFORMATION pi{};
    wchar_t tmp[MAX_PATH + 1], news[MAX_PATH] = L"";
    DWORD n = GetTempPathW(MAX_PATH + 1, tmp);
    if (!n || n > MAX_PATH || !GetTempFileNameW(tmp, L"cin", 0, news)) news[0] = 0;   // (makes the file; without one it isn't said)
    SetEnvironmentVariableW(L"CINDER_GONE_NEWS", *news ? news : nullptr);
    const bool started = start_powershell(cmd, cinder_root().c_str(), &pi);
    SetEnvironmentVariableW(L"CINDER_GONE_NEWS", nullptr);
    if (!started) {
        if (*news) DeleteFileW(news);
        return 1;
    }
    DWORD code = 1;
    if (WaitForSingleObject(pi.hProcess, 5 * 60 * 1000) != WAIT_OBJECT_0) TerminateProcess(pi.hProcess, 1);
    else GetExitCodeProcess(pi.hProcess, &code);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    if (*news) {
        *gone = widen(read_text(news));
        std::erase(*gone, L'\r');
        while (!gone->empty() && gone->back() == L'\n') gone->pop_back();
        DeleteFileW(news);
    }
    return code;
}

// install.ps1 -Uninstall, for an install that script made: it gives Discord its shortcuts and
// discord:// back from the record in install.json, which goes away below. Returns its exit code: 0 when it
// finished; with anything else nothing more is deleted (3: something could not be put back). Deleting the local data is done here afterwards (the script
// could not delete this running program), and so is the copy of Discord's app that it downloaded, if the question named it.
DWORD undo_script_install(std::wstring* gone) {
    return run_script(cinder_home(), L"-Uninstall -Yes -KeepPhoenix" + (S.channel ? std::wstring(L" -Channel ") + kChannelId[S.channel] : L""), gone);
}

// Whether an install.ps1 knows .cinder-keep. An older one deletes builds, updates, app and takeover as a whole, with a copy
// of Discord's app that somebody put in there: it is never started, and what it would do is done here. *read: it could be read.
bool script_keeps(const std::wstring& path, bool* read, bool* checks_icons) {
    HANDLE f = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
    *read = f != INVALID_HANDLE_VALUE;
    if (!*read) return false;
    std::string s;
    char buf[4096];
    DWORD n = 0;
    BOOL ok;
    while ((ok = ReadFile(f, buf, sizeof buf, &n, nullptr)) && n) s.append(buf, n);
    CloseHandle(f);
    *read = ok != FALSE;
    *checks_icons = s.find("# cinder-check-own-icons") != std::string::npos;
    return s.find(".cinder-keep") != std::string::npos;
}

// Earlier uninstall scripts remove these paths by name. Keep the installation and its
// restoration record together until those conflicts are resolved or the script is updated.
std::wstring unsafe_old_icon(bool checks_icons) {
    if (!checks_icons) {
        for (const auto& path : {start_menu_lnk(), desktop_lnk(), lnk_in(FOLDERID_Programs, lnk_name() + L" (try again)"),
                                 lnk_in(FOLDERID_Programs, lnk_name() + L" (access gate only)")})
            if (!own_icon(path, true)) return path.empty() ? L"an unknown shortcut path" : path;
    }
    return {};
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

// Where Discord's own shortcuts can be: install.ps1's $DiscordLnks.
std::vector<std::wstring> discord_lnks() {
    std::vector<std::wstring> out;
    if (S.channel != 0) return out;   // a PTB/canary Cinder takes over nothing
    std::wstring programs = known_folder(FOLDERID_Programs);
    for (const std::wstring& dir : {programs, programs + L"\\Discord Inc", known_folder(FOLDERID_Desktop),
                                    known_folder(FOLDERID_RoamingAppData) + L"\\Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar"})
        if (absolute(dir)) out.push_back(dir + L"\\Discord.lnk");   // (else Windows didn't say where that is)
    return out;
}
// Discord's own shortcuts that open Cinder now, whatever install.json says (it can be broken or gone).
std::vector<std::wstring> taken_shortcuts() {
    std::vector<std::wstring> out;
    std::wstring exe = app_dir() + L"\\Cinder.exe", prev = app_dir() + L".prev\\Cinder.exe";   // (prev: install.ps1 Is-OurExe)
    for (const std::wstring& lnk : discord_lnks()) {
        IShellLinkW* sl = nullptr;
        IPersistFile* pf = nullptr;
        wchar_t to[MAX_PATH * 2] = L"";
        if (exists(lnk) && SUCCEEDED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&sl))) &&
            SUCCEEDED(sl->QueryInterface(IID_PPV_ARGS(&pf))) && SUCCEEDED(pf->Load(lnk.c_str(), STGM_READ)) &&
            sl->GetPath(to, MAX_PATH * 2, nullptr, SLGP_RAWPATH) == S_OK && (_wcsicmp(to, exe.c_str()) == 0 || _wcsicmp(to, prev.c_str()) == 0))
            out.push_back(lnk);
        if (pf) pf->Release();
        if (sl) sl->Release();
    }
    return out;
}

// Copies of an icon beside it, from a Cinder or an install that was ended before one took the icon's place: install.ps1's Remove-HalfIcons.
std::vector<std::wstring> half_icons() {
    std::vector<std::wstring> out, lnks = discord_lnks();
    for (REFKNOWNFOLDERID id : {FOLDERID_Programs, FOLDERID_Desktop})
        for (const wchar_t* more : {L"", L" (try again)"}) lnks.push_back(lnk_in(id, lnk_name() + more));
    for (const std::wstring& lnk : lnks) {
        if (lnk.empty()) continue;
        WIN32_FIND_DATAW fd;
        HANDLE h = FindFirstFileW((lnk + L".*.cinder-new").c_str(), &fd);
        if (h == INVALID_HANDLE_VALUE) continue;
        do {
            if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) && matches((path_leaf(lnk) + L".<guid>.cinder-new").c_str(), fd.cFileName))
                out.push_back(lnk.substr(0, lnk.find_last_of(L'\\') + 1) + fd.cFileName);
        } while (FindNextFileW(h, &fd));
        FindClose(h);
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

// Whether a sign-in command is this Cinder's as a whole (as install.ps1 Startup-InCinder): its Cinder.exe, or Discord in one of
// its builds, with Discord's own flags at most. Any other program in Cinder's folder is somebody else's.
bool starts_cinder(std::wstring run, const std::wstring& home) {
    auto cut = [&](const std::wstring& end) {
        bool has = run.size() > end.size() && same_name(run.substr(run.size() - end.size()), end);
        if (has) run.resize(run.size() - end.size());
        return has;
    };
    const bool hidden = cut(L" --start-minimized"), flag = cut(L" --start-inactive") || hidden, passed = flag && cut(L" --");   // (Cinder.exe passes on what is after --)
    if (run.size() > 2 && run.front() == L'"' && run.back() == L'"') run = run.substr(1, run.size() - 2);
    if (same_name(run, home + L"\\app\\Cinder.exe")) return passed || !flag;
    const std::wstring builds = home + L"\\builds\\";
    if (passed || run.size() <= builds.size() || !same_name(run.substr(0, builds.size()), builds)) return false;
    const std::wstring in = run.substr(builds.size());   // <one folder>\<Discord's program>
    const size_t at = in.find(L'\\');
    return at != std::wstring::npos && at > 0 && std::any_of(std::begin(kDiscordExe), std::end(kDiscordExe), [&](const wchar_t* exe) { return same_name(in.substr(at + 1), exe); });
}

// When Cinder goes, no sign-in entry of Discord's opens it, as install.ps1 Startup-ToDiscord: one of the regular Discord's name
// starts that again, and the choice of the switch in Discord's new app moves there. Without another Discord they stay until the
// very end (last).
void startup_to_discord(bool last) {
    const wchar_t *const kNew = L"Discord (GPUI)", *const kMarks = L"Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
    const std::wstring app = kDiscordExe[S.channel], name = app.substr(0, app.size() - 4);   // (the regular Discord's own entry; its switch knows no other one)
    auto ours = [](const std::wstring& entry, std::wstring& flags) {
        wchar_t now[2048];
        DWORD n = sizeof now;
        if (RegGetValueW(HKEY_CURRENT_USER, kRunKey, entry.c_str(), RRF_RT_REG_SZ, nullptr, now, &n) != ERROR_SUCCESS || !starts_cinder(now, cinder_home())) return false;
        const std::wstring all = now;
        for (const wchar_t* f : {L"--start-inactive", L"--start-minimized", L"--start-inactive --start-minimized"})
            if (all.size() > wcslen(f) && same_name(all.substr(all.size() - wcslen(f)), f)) flags = f;
        return true;
    };
    std::wstring exe;
    for (const std::wstring& n : {app, std::wstring(L"Update.exe")}) {
        const std::wstring at = local_app() + L"\\" + kDiscordDir[S.channel] + L"\\" + n;
        const DWORD a = GetFileAttributesW(at.c_str());
        if (exe.empty() && a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY)) exe = at;
    }
    auto put = [&](const std::wstring& flags) {   // (as Discord 1.0.9275 writes it)
        const std::wstring to = L"\"" + exe + L"\" --processStart " + app + (flags.empty() ? L"" : L" --process-start-args \"" + flags + L"\"");
        return RegSetKeyValueW(HKEY_CURRENT_USER, kRunKey, name.c_str(), REG_SZ, to.c_str(), (DWORD)((to.size() + 1) * sizeof(wchar_t))) == ERROR_SUCCESS;
    };
    std::wstring flags, flags_new;
    const bool there = RegGetValueW(HKEY_CURRENT_USER, kRunKey, name.c_str(), RRF_RT_ANY, nullptr, nullptr, nullptr) != ERROR_FILE_NOT_FOUND;
    if (ours(name, flags)) {
        if (!exe.empty()) put(flags);
        else if (last) RegDeleteKeyValueW(HKEY_CURRENT_USER, kRunKey, name.c_str());
    }
    if (!ours(kNew, flags_new)) return;
    if (const Own own = discord_own(); exe.empty() && !own.target.empty()) {   // (only folders with versions: Discord's new app, whose own entry this is)
        const std::wstring to = L"\"" + own.target + L"\"" + (flags_new.empty() ? L"" : L" " + flags_new);
        RegSetKeyValueW(HKEY_CURRENT_USER, kRunKey, kNew, REG_SZ, to.c_str(), (DWORD)((to.size() + 1) * sizeof(wchar_t)));
        return;
    }
    if (exe.empty() && !last) return;
    // (the first byte of Windows' own mark is odd for an entry that is switched off: then a new one would be on)
    BYTE mark[64] = {};
    DWORD n = sizeof mark;
    const bool off = RegGetValueW(HKEY_CURRENT_USER, kMarks, kNew, RRF_RT_REG_BINARY, nullptr, mark, &n) == ERROR_SUCCESS && (mark[0] & 1);
    if (!exe.empty() && !there && !off && !put(flags_new)) return;
    RegDeleteKeyValueW(HKEY_CURRENT_USER, kRunKey, kNew);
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

// This file or folder has no entry in a folder that is there. Not seeing it isn't enough: a drive can be away for now.
bool no_entry(const std::wstring& path) { return GetFileAttributesW(path.c_str()) == INVALID_FILE_ATTRIBUTES && GetLastError() == ERROR_FILE_NOT_FOUND; }

// A folder that is no link, and that Windows can look into; names: what in it is called like that.
bool plain_folder(const std::wstring& path, const wchar_t* like = L"*", std::vector<std::wstring>* names = nullptr) {
    DWORD a = GetFileAttributesW(path.c_str());
    if (a == INVALID_FILE_ATTRIBUTES || !(a & FILE_ATTRIBUTE_DIRECTORY) || (a & FILE_ATTRIBUTE_REPARSE_POINT)) return false;
    WIN32_FIND_DATAW d;
    HANDLE f = FindFirstFileW((path + L"\\" + like).c_str(), &d);
    if (f == INVALID_HANDLE_VALUE) return GetLastError() == ERROR_FILE_NOT_FOUND;
    do { if (names) names->push_back(d.cFileName); } while (FindNextFileW(f, &d));
    bool all = GetLastError() == ERROR_NO_MORE_FILES;
    FindClose(f);
    return all;
}

// Discord is gone from the computer for sure, as install.ps1 Discord-Gone.
bool discord_gone() {
    std::wstring dir = local_app() + L"\\" + kDiscordDir[S.channel];
    if (no_entry(dir)) return true;
    std::vector<std::wstring> builds;
    if (!plain_folder(dir, L"phoenix-*", &builds) || !no_entry(dir + L"\\" + kDiscordExe[S.channel]) || !no_entry(dir + L"\\Update.exe")) return false;
    std::vector<std::wstring> programs;     // (any: which one is Discord's can be unknown)
    return std::all_of(builds.begin(), builds.end(), [&](const std::wstring& b) { return plain_folder(dir + L"\\" + b, L"*.exe", &programs) && programs.empty(); });
}

// Gives Discord whatever still opens Cinder: its shortcuts start its own exe again, and so does
// discord:// (without Discord Cinder's part of it goes). Returns what could not be done, one line each.
std::wstring give_back() {
    std::wstring left;
    Own own = discord_own();
    const bool gone = discord_gone();
    for (const std::wstring& lnk : taken_shortcuts()) {
        if (own.target.empty() && !gone) { left += L"\n" + lnk + L": install Discord, or delete this shortcut."; continue; }
        // (install.ps1 makes the one in the Start menu read-only, and a copy of it is that too: Set-ReadOnly)
        DWORD is = GetFileAttributesW(lnk.c_str());
        bool open = is != INVALID_FILE_ATTRIBUTES && (is & FILE_ATTRIBUTE_READONLY) && !(is & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) &&
                    SetFileAttributesW(lnk.c_str(), is & ~FILE_ATTRIBUTE_READONLY);
        // (without Discord it goes: it would open nothing)
        bool done = gone ? DeleteFileW(lnk.c_str()) != 0 : make_shortcut(lnk, own.target, own.dir, L"Discord", own.args, own.icon);
        if (!done && open) SetFileAttributesW(lnk.c_str(), is);
    }
    if (gone || !own.target.empty()) for (const std::wstring& lnk : taken_shortcuts()) left += L"\n" + lnk + L": could not be changed. Is it write-protected?";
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
std::wstring remove_entry(const OpenFolder& home) {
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
bool is_marked(const std::wstring& dir) {
    for (const wchar_t* f : {L"\\.cinder-phoenix", L"\\install-state\\phoenix.toml", L"\\.cinder-keep"}) {
        DWORD a = GetFileAttributesW(raw(dir + f).c_str());
        if (a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY)) return true;
    }
    return false;
}
bool is_phoenix(const OpenFolder& dir) {
    if (is_marked(dir.path)) return true;
    std::vector<Entry> in;
    if (same_name(dir.path, builds_dir()) || same_name(dir.path, builds_dir() + L"\\gate") || !dir.list(&in)) return false;
    return std::any_of(in.begin(), in.end(), [](const Entry& e) { return e.folder() && is_build_name(e.name); });
}
bool has_phoenix(const OpenFolder& dir) {
    if (is_phoenix(dir)) return true;
    std::vector<Entry> in;
    if (!dir.list(&in)) return true;
    for (const Entry& e : in) {
        if (!e.folder() || e.link()) continue;
        OpenFolder sub(dir, e, false);
        if (sub.open() ? has_phoenix(sub) : !sub.gone()) return true;
    }
    return false;
}
// Deletes a file or folder of Cinder's, but not a copy of Discord's app in it, nor the folders on the way there: those are
// added to *kept. Of a link only the link goes. False when something of Cinder's is still there.
bool remove_ours(const OpenFolder& in, const Entry& e, std::wstring* kept) {
    if (!e.folder() || e.link()) return erase(in, e);
    OpenFolder dir(in, e);
    if (!dir.open()) return dir.gone();
    if (!has_phoenix(dir)) return remove_all(dir);
    if (is_phoenix(dir)) { *kept += L"\n" + dir.path; return true; }
    std::vector<Entry> all;
    bool done = dir.list(&all);
    for (const Entry& one : all) done = remove_ours(dir, one, kept) && done;
    return done;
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
    // And what the patcher keeps beside the builds: what a scan found (update.py), and the patch maps from the server.
    // In gate are the builds of Cinder.exe --gate-only, with the same beside them.
    if (in == L"builds" || in == L"gate") {
        static const std::wregex cache(LR"(symbols-cache\.json(\.[1-9][0-9]{0,9}\.tmp)?)");
        return folder ? is_build_name(name) || name == L"maps" || (name == L"gate" && in == L"builds") : std::regex_match(name, cache);
    }
    if (in == L"maps") {   // (mapapply.py map_name, _write_atomic)
        static const std::wregex map(LR"((stable|ptb|canary)-win-x64-[0-9]+\.[0-9]+\.[0-9]+\.json|tmp[a-z0-9_]{8})");
        return !folder && std::regex_match(name, map);
    }
    if (in == L"updates") {
        static const std::wregex re(LR"((\.new-|\.old-)?[0-9]+\.[0-9]+\.[0-9]+([+-][0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\.new|\.old)?)");
        return folder && std::regex_match(name, re);
    }
    static const std::vector<std::wstring> folders = {L"_internal", L"licenses"},
        files = {L"Cinder.exe", L"cindercore.dll", L"vpcore.dll", L"version.txt", L"VERSION", L"CinderInstaller.exe", L"install-unfinished", L"LICENSE", L"THIRD_PARTY_NOTICES.md", L"cinder-files.txt"};
    const auto& names = folder ? folders : files;
    return std::any_of(names.begin(), names.end(), [&](const std::wstring& n) { return _wcsicmp(n.c_str(), name.c_str()) == 0; });
}
// Deletes what is Cinder's in its folder name, and the folder when nothing else is in it. The rest is added to *theirs.
// False when something of Cinder's is still there.
bool remove_named(const OpenFolder& home, const std::wstring& name, std::wstring* kept, std::wstring* theirs) {
    Entry e = home.find(name);
    if (!e.folder()) return true;            // (a file of that name is not Cinder's)
    if (e.link()) return erase(home, e);     // the link only
    OpenFolder dir(home, e);
    if (!dir.open()) return dir.gone();
    if (is_phoenix(dir)) { *kept += L"\n" + dir.path; return true; }
    std::vector<Entry> all;
    bool done = dir.list(&all);
    for (const Entry& one : all) {
        if (!is_ours_in(name, one.name, one.folder())) {
            OpenFolder sub(dir, one, false);
            (sub.open() && has_phoenix(sub) ? *kept : *theirs) += L"\n" + dir.path + L"\\" + one.name;
        } else done = (one.name == L"maps" || one.name == L"gate" ? remove_named(dir, one.name, kept, theirs) : remove_ours(dir, one, kept)) && done;
    }
    dir.remove();   // only when empty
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
    for (const std::wstring& p : paths) {
        DWORD a = GetFileAttributesW(p.c_str());
        if (p.size() < 4 || !(p[1] == L':' || p[1] == L'\\') || a == INVALID_FILE_ATTRIBUTES || !(a & FILE_ATTRIBUTE_DIRECTORY)) continue;
        std::wstring full(32768, L'\0');   // (a record can be written with "/" or a "\\" at the end)
        full.resize(GetFullPathNameW(p.c_str(), (DWORD)full.size(), full.data(), nullptr));
        std::wstring at = final_path(full), top = final_path(home);   // the one way to write it, whatever its case, short names and links
        if (at.empty() || top.empty()) return p;
        if (_wcsnicmp(at.c_str(), (top + L"\\").c_str(), top.size() + 1) != 0 || is_marked(at)) continue;
        static const char why[] = "Discord's app was put into this folder with install.ps1 -Dir. Cinder's uninstall leaves a folder with this file alone.\r\n";
        if (!write_file(at + L"\\.cinder-keep", (const uint8_t*)why, sizeof why - 1)) return p;
    }
    return L"";
}

// Puts a file's data on the disk now: after a power cut a copy can have its name and size, and nothing in it.
bool flush_file(const std::wstring& path) {
    HANDLE h = CreateFileW(path.c_str(), GENERIC_WRITE, FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    bool ok = FlushFileBuffers(h) != 0;
    CloseHandle(h);
    return ok;
}

#include "kept.h"

// purge: also delete the local data. discord_goes: the question named the Discord that Cinder downloaded into its own
// folder, so that one goes with them. Every other copy, and that one without it, stays and is named.
std::wstring do_uninstall(bool purge, bool discord_goes) {
    post_status(L"Removing Cinder...");
    halted.clear();
    OpenFolder held(home_known() ? cinder_home() : L"");   // (not open either when there is no such folder: then only what is outside it goes)
    std::wstring elsewhere, wrong = check_home(false, held, &elsewhere);
    if (!wrong.empty()) return L"!" + wrong + L" Nothing was changed.";
    const bool own = elsewhere.empty();   // else Cinder's folder is a link to somebody else's: nothing in there is read, moved or deleted
    std::wstring app = app_dir(), home = cinder_home(), self = self_path();
    if (!own) held.close();
    if (own && !held.open() && exists(home)) return L"!" + lnk_name() + L" is not uninstalled: " + home + L" could not be opened. Nothing was changed. Close programs that use it, then uninstall again.";
    // Apps & Features starts the copy in Cinder\app. A running program can be moved but not deleted:
    // out of the way, so that app can go now. The helper at the end removes the moved file.
    bool in_app = own && _wcsnicmp(self.c_str(), (app + L"\\").c_str(), app.size() + 1) == 0;
    std::wstring blocked = own ? mark_recorded(home) : L"";
    if (!blocked.empty()) return L"!" + lnk_name() + L" is not uninstalled: " + blocked + L" could not be read or written. Nothing was changed. Close programs that use it, then uninstall again.";
    std::wstring last = self;   // what the helper removes: only ever this one file
    const std::wstring moved = home + L"\\CinderInstaller.removing.exe", spare = moved + L".new", entry_exe = app + L"\\CinderInstaller.exe";
    if (in_app) {
        SetCurrentDirectoryW(env(L"SystemRoot").c_str());
        // Out of the way, and a copy in its place: the entry in Windows' settings starts something at nearly any time, also when
        // this program is ended halfway. ReplaceFileW is two renames, not one step: ended between them, this program is under
        // its other name, the copy is there as well, and any installer finishes the uninstall. Without room for a copy it goes
        // on without one. (What has the copy's name already goes first, itself also when it is a link: nothing is written over it.)
        Entry before = held.find(path_leaf(spare));
        bool copied = erase(held, before) && CopyFileW(self.c_str(), spare.c_str(), TRUE) && flush_file(spare);
        bool out = copied && ReplaceFileW(self.c_str(), spare.c_str(), moved.c_str(), REPLACEFILE_IGNORE_MERGE_ERRORS, nullptr, nullptr);
        if (!out) out = MoveFileExW(self.c_str(), moved.c_str(), MOVEFILE_REPLACE_EXISTING) != 0;
        if (!exists(self) && copied) MoveFileExW(spare.c_str(), self.c_str(), 0);
        Entry after = held.find(path_leaf(spare));
        if (!after.folder()) erase(held, after);
        if (!out) {
            // After a repair in this window, moved can be this very program, and self the new copy, which nothing runs. Else
            // stop while everything is still there: what is in app could not all go, and the entry starts the next try.
            HANDLE h = CreateFileW(self.c_str(), GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
            bool runs = h == INVALID_HANDLE_VALUE && GetLastError() != ERROR_FILE_NOT_FOUND;
            if (h != INVALID_HANDLE_VALUE) CloseHandle(h);
            if (runs || !exists(moved))
                return L"!" + lnk_name() + L" is not uninstalled: this program could not be moved to " + moved + L". Nothing was changed. Close other Cinder installers, or restart Windows, then uninstall again.";
        }
        last = running = moved;
    }
    // First give Discord its shortcuts and links back: the script by its record, then whatever still
    // opens Cinder (a record can be broken or missing, or the script gone). When that fails nothing is
    // deleted: the app, the record, the backups and the script are what a second try needs.
    stop_cinder_watcher();   // (its files go)
    HRESULT com = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    DWORD script = 0;   // (0 also without one)
    std::wstring gone_links;
    bool checks_icons = false;
    bool has_script = own && exists(home + L"\\install.ps1"), readable = true, old_script = has_script && !script_keeps(home + L"\\install.ps1", &readable, &checks_icons) && readable;
    std::wstring conflict;
    if (halted.empty() && has_script && readable && !old_script && (made_by_script(home) || !taken_shortcuts().empty())) {
        conflict = unsafe_old_icon(checks_icons);
        if (conflict.empty()) script = undo_script_install(&gone_links);
    }
    std::wstring left = !conflict.empty() ? L" The older installer could remove " + conflict + L". Use Repair / Update with the new installer first."
                      : !readable ? L"\n" + home + L"\\install.ps1 could not be read." : script ? L"\nDetails: " + home + L"\\install.log" : give_back();
    if (SUCCEEDED(com)) CoUninitialize();
    // Back where the uninstall entry in Windows' settings names it, so that it can start a second try. Also when this
    // copy ran from elsewhere and the one in app is gone, or when the script took the entry with it.
    auto back_in_app = [&] {
        Entry there = held.find(L"app");
        if (!held.open() || final_path(home) != held.real || there.link() || (!there.name.empty() && !there.folder())) return;   // (nothing is put into somebody else's folder)
        const std::wstring& exe = in_app ? self : entry_exe;
        wchar_t starts[2048] = L"";
        DWORD n = sizeof starts;
        bool entry = RegGetValueW(HKEY_CURRENT_USER, uninstall_key().c_str(), L"UninstallString", RRF_RT_REG_SZ, nullptr, starts, &n) == ERROR_SUCCESS;
        bool ours = entry && contains(starts, exe);
        if (entry && !in_app && !ours && !old_script) return;   // (it starts install.ps1, which is still there)
        if (!exists(app)) make_dirs(app);
        // (this program takes the place of its copy)
        if (in_app && MoveFileExW(last.c_str(), exe.c_str(), MOVEFILE_REPLACE_EXISTING)) running = exe;
        else if (!exists(exe)) CopyFileW(running.c_str(), exe.c_str(), TRUE);
        if ((!entry || (old_script && !ours)) && exists(exe)) register_uninstall(exe, payload_version());   // (never an old script again)
    };
    if (!left.empty()) {
        back_in_app();
        return L"!" + lnk_name() + L" is not uninstalled yet: Discord's own shortcuts or links could not be given back." +
               (exists(app + L"\\Cinder.exe") ? L" Cinder is still installed." : L"") + left + L"\nThen uninstall again.";
    }
    auto stopped = [&] {
        back_in_app();
        return L"!" + lnk_name() + L" is not completely uninstalled. " + halted_text() + L" Look at that folder, then uninstall again.";
    };
    if (!halted.empty()) return stopped();
    std::wstring stuck;   // what could not be removed, mostly as something still uses it
    std::wstring discords;   // copies of Discord's app in a folder of Cinder's: they stay
    std::wstring theirs;     // and so does what has none of Cinder's names in there
    auto gone = [&](const OpenFolder& in, const Entry& e) {
        if (!remove_ours(in, e, &discords)) stuck += L"\n" + in.path + L"\\" + e.name;
    };
    auto gone_file = [&](const OpenFolder& in, const std::wstring& name) {
        Entry e = in.find(name);
        if (!e.folder()) gone(in, e);
    };
    auto gone_lnk = [&](const std::wstring& lnk) {
        if (own_icon(lnk) && !DeleteFileW(lnk.c_str()) && exists(lnk)) stuck += L"\n" + lnk;
    };
    LSTATUS run = has_sign_in_entry() ? RegDeleteKeyValueW(HKEY_CURRENT_USER, kRunKey, lnk_name().c_str()) : ERROR_SUCCESS;
    if (run != ERROR_SUCCESS && run != ERROR_FILE_NOT_FOUND) stuck += L"\nthe sign-in entry " + lnk_name() + L" (Task Manager, Startup apps)";
    startup_to_discord(false);
    // left by a self-update cut short between its two renames (launcher/updater.py way_back)
    RegDeleteKeyValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce",
                       (std::wstring(L"CinderUpdate") + (S.channel ? std::wstring(L"-") + kChannelId[S.channel] : L"")).c_str());
    HRESULT icon_com = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    gone_lnk(start_menu_lnk());
    gone_lnk(desktop_lnk());
    for (const wchar_t* n : {L" (try again)", L" (access gate only)"}) gone_lnk(lnk_in(FOLDERID_Programs, lnk_name() + n));
    if (SUCCEEDED(icon_com)) CoUninitialize();
    for (const std::wstring& lnk : half_icons()) DeleteFileW(lnk.c_str());
    if (!own) {   // Cinder's folder is a link to somebody else's: the link goes, and nothing else
        OpenFolder above(home.substr(0, home.find_last_of(L'\\')));
        Entry link = above.find(path_leaf(home));
        if (!above.open() || !link.link() || !erase(above, link)) stuck += L"\n" + home;
    }
    for (const wchar_t* d : kOurDirs)
        if (!remove_named(held, d, &discords, &theirs)) stuck += L"\n" + home + L"\\" + d;
    Entry takeover = held.find(L"takeover");
    if (takeover.folder()) erase(held, takeover);   // only when empty
    for (const wchar_t* f : kOurFiles) stuck += delete_files(held, f);
    if (!same_name(running, moved)) gone_file(held, path_leaf(moved));
    gone_file(held, path_leaf(spare));   // (both from one that was ended halfway)
    std::wstring in_apps;   // files in there that are not Cinder's
    for (const wchar_t* d : kOurApps) stuck += remove_app(held, d, entry_exe, &in_apps, &discords);   // (what the entry starts goes after it)
    std::wstring stayed = exists(home + L"\\takeover") ? L"takeover" : L"";
    if (exists(home + L"\\kept-files")) stayed += (stayed.empty() ? L"" : L", ") + std::wstring(L"kept-files");   // (set_aside)
    if (purge) stayed.clear();
    if (purge || discord_goes) {
        for (const Entry& e : held.all()) {
            if (is_data(e)) { if (purge) gone(held, e); }
            else if (same_name(e.name, L"phoenix") && e.folder() && !e.link()) {
                // the copy of Discord's app install.ps1 downloaded: what it and Discord's updater put there (folders,
                // and the marker is a file; anything else with such a name, or a link, is not from them)
                OpenFolder phoenix(held, e);
                if (!phoenix.open() && !phoenix.gone()) stuck += L"\n" + phoenix.path;
                if (!discord_goes) {
                    if (phoenix.open() && has_phoenix(phoenix)) discords += L"\n" + phoenix.path;
                    continue;
                }
                Entry marker = phoenix.find(L".cinder-phoenix");
                if (marker.name.empty() || marker.folder() || marker.link()) continue;
                size_t before = stuck.size();
                for (const Entry& part : phoenix.all())
                    if (part.folder() && !part.link() && (is_build_name(part.name) || same_name(part.name, L"install-state"))) gone(phoenix, part);
                if (stuck.size() == before) gone_file(phoenix, L".cinder-renewed");   // (launcher/cinder.py mark_renewed)
                // (the marker last, and only when nothing else is left: a second try, and every other look at the folder,
                // knows by it that this isn't a folder of Cinder's to delete as a whole)
                if (stuck.size() == before && phoenix.all().size() == 1) {
                    gone(phoenix, marker);
                    phoenix.remove();   // only when empty
                }
            }
        }
    }
    if (purge) {
        auto named = [&](const std::wstring& name) {   // (it, or what is in there, is in one of the other lines)
            const std::wstring all = discords + theirs + L"\n", at = L"\n" + held.path + L"\\" + name;
            return all.find(at + L"\n") != std::wstring::npos || all.find(at + L"\\") != std::wstring::npos;
        };
        for (const Entry& e : held.all())
            if (!named(e.name) && !same_name(path_leaf(running), e.name) && std::none_of(std::begin(kOurApps), std::end(kOurApps), [&](const wchar_t* d) { return same_name(d, e.name); }) &&
                !same_name(e.name, L"install.json") && !same_name(e.name, L"install.ps1") && !same_name(e.name, L"ptb") && !same_name(e.name, L"canary")) stayed += (stayed.empty() ? L"" : L", ") + e.name;
    }
    if (!stayed.empty()) stayed = L"\nLeft in " + home + L", as they are not Cinder's or were not given back: " + stayed;
    if (!in_apps.empty()) stayed += L"\nThese files stay, as Cinder did not put them there: " + in_apps;
    if (!theirs.empty()) stayed += L"\nThese stay, as they do not have a name that Cinder gives:" + theirs;
    if (!discords.empty()) stayed += L"\nDiscord's app stays in:" + discords;
    // Last of all what a second try needs: the record, the script and the entry in Windows' settings.
    if (halted.empty() && stuck.empty()) stuck = remove_entry(held);
    if (halted.empty() && stuck.empty()) {
        Entry e = held.find(L"app");
        OpenFolder in(held, e);
        gone_file(in, path_leaf(entry_exe));
        if (in.open()) in.remove();   // only when empty
    }
    if (!halted.empty()) return stopped();
    if (!stuck.empty()) {
        back_in_app();
        return L"!" + lnk_name() + L" is not completely uninstalled. These could not be removed, mostly because a program still uses them. Close it, then uninstall again." + stuck;
    }
    const bool whole = purge && held.open() && held.real == final_path(home.substr(0, home.find_last_of(L'\\'))) + L"\\" + path_leaf(held.real);   // (of a linked folder the link stays)
    held.close();
    uninstalled = true;
    startup_to_discord(true);
    if (own && (in_app || same_name(running, moved))) {
        // This installer's own file goes once this process has exited, and nothing else. The helper waits on its pid (a fixed delay lost the race whenever
        // the window stayed open), and tries for half a minute: a virus scanner can hold the file just then. With purge it also removes the then empty Cinder folder (not
        // recursive). Only .NET's own calls, no commands of a module: PowerShell looks for the module of the first command among all that are
        // installed, which took it up to 50 seconds. (GetProcessById fails when this process has already ended.)
        auto ps_quote = [](const std::wstring& s) {   // a PowerShell '...' literal: double every quote
            std::wstring r = L"'";
            for (wchar_t c : s) {
                r += c;
                if (c == L'\'' || c == 0x2018 || c == 0x2019 || c == 0x201A || c == 0x201B) r += c;
            }
            return r + L"'";
        };
        std::wstring helper = L"try { [Diagnostics.Process]::GetProcessById(" + std::to_wstring(GetCurrentProcessId()) +
                              L").WaitForExit() } catch {}; foreach ($i in 1..60) { try { [IO.File]::SetAttributes(" + ps_quote(running) +
                              L", 'Normal') } catch {}; try { [IO.File]::Delete(" + ps_quote(running) +
                              L") } catch {}; if (-not [IO.File]::Exists(" + ps_quote(running) + L")) { break }; [Threading.Thread]::Sleep(500) }";
        if (whole) helper += L"; try { [IO.Directory]::Delete(" + ps_quote(cinder_home()) + L") } catch {}";
        std::wstring cmd = L"\"" + env(L"SystemRoot") + L"\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \"" +
                           helper + L"\"";
        PROCESS_INFORMATION pi{};
        if (start_powershell(cmd, nullptr, &pi)) {
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
        }
    } else if (whole) {
        RemoveDirectoryW(raw(home).c_str());
    }
    if (!gone_links.empty()) stayed = L"\n" + gone_links + stayed;
    if (!own) stayed += L"\nCinder's folder was a link. Only the link was removed: the files are still in " + elsewhere;
    return L"+" + lnk_name() + L" is uninstalled. Discord itself was not changed." +
           (in_app ? L" Close this window to delete the last files." : L"") + stayed;
}

struct Job { bool install; bool flag; bool discord_goes; Choice wants; };

DWORD WINAPI worker(LPVOID p) {
    Job j = *(Job*)p;
    delete (Job*)p;
    setup_stopped = false;
    wants = j.wants;
    std::wstring r = !home_known() ? L"!Windows does not say where your app data is (LOCALAPPDATA). Nothing was changed."
                                   : j.install ? do_install(j.flag) : do_uninstall(j.flag, j.discord_goes);
    Setup left = j.install ? still_runs : Setup{};   // (a copy: the next install may start before this one's setup ends)
    PostMessageW(S.wnd, kMsgDone, (WPARAM)left.id, (LPARAM) new std::wstring(r));
    if (!left.id) return 0;
    // (closing the window ends this wait, but not the setup)
    WaitForSingleObject(left.process, INFINITE);
    if (!GetExitCodeProcess(left.process, &left.code)) left.code = 1;
    CloseHandle(left.process);
    PostMessageW(S.wnd, kMsgSetup, 0, (LPARAM) new Setup(left));
    return 0;
}

// The shortcuts of a setup that went on in the background, once it has ended well. Everything it says is known by then: the
// window can show another channel.
struct Finish { Choice wants; std::wstring good, failed; };
DWORD WINAPI finisher(LPVOID p) {
    Finish f = *(Finish*)p;
    delete (Finish*)p;
    const Icons icons = set_icons(f.wants, true);
    PostMessageW(S.wnd, kMsgDone, 0, (LPARAM) new std::wstring(icons.how == Icons::kFailed ? f.failed : f.good + (icons.gone.empty() ? L"" : L"\n" + icons.gone)));
    return 0;
}

// The last files of an uninstall that something stopped: this program under one of its two names, or install.ps1. Not this
// program's own file after an uninstall in this window, which goes when the window closes.
bool has_leftover(int ch) {
    for (const wchar_t* f : {L"\\app\\CinderInstaller.exe", L"\\CinderInstaller.removing.exe", L"\\install.ps1"}) {
        std::wstring p = cinder_home(ch) + f;
        if (exists(p) && !(uninstalled && same_name(p, running))) return true;
    }
    return false;
}

// Discord's own version when it is newer than the copy of Cinder's that is used (p), else empty. A copy that only stands in for
// Discord's own app says nothing: the launcher goes back to that one by itself.
std::wstring newer_discord(int ch, const Phoenix& p) {
    if (p.version.empty() || same_folder(p.dir, discord_dir(ch)) || !exists(p.dir + L"\\.cinder-phoenix")) return {};
    const std::wstring own = newest_phoenix(discord_dir(ch), L"");
    auto numbers = [](const std::wstring& v) {
        unsigned long long a = 0, b = 0, c = 0;
        swscanf_s(v.c_str(), L"%llu.%llu.%llu", &a, &b, &c);
        return std::make_tuple(a, b, c);
    };
    if (own.empty() || numbers(own) <= numbers(p.version) || kept::stands_in(cinder_home(ch), settings(ch), true)) return {};
    return own;
}

void refresh() {
    // Offer the channels whose Discord is installed, and any with a Cinder to repair or remove.
    for (int c = 0; c < kChannels; c++) S.offered[c] = !find_phoenix(c).version.empty() || !installed_version(c).empty() || has_leftover(c);
    if (!S.offered[S.channel]) {   // the default (stable) when nothing else is: the "not installed" message
        int first = 0;
        while (first < kChannels && !S.offered[first]) first++;
        S.channel = first < kChannels ? first : 0;
        S.offered[S.channel] = true;
    }
    Phoenix p = find_phoenix(S.channel);
    S.phoenix = p.version.empty() ? L"" : p.version + L" (" + p.whose + L")";
    S.phoenix_version = p.version;
    S.phoenix_dir = p.dir;
    S.can_access = can_change_access(S.phoenix_version);
    S.newer = newer_discord(S.channel, p);
    S.installed = installed_version(S.channel);
    S.unfinished = exists(app_dir() + L"\\" + kUnfinished);
    S.paused = !S.installed.empty() && !p.version.empty() && json_string(settings(S.channel), "paused") == p.version;   // (as launcher/cinder.py is_paused)
    // (only whether these are there: nothing in them is looked at)
    const std::wstring copy = std::wstring(L"\\") + kCopyData[S.channel], own = local_app() + L"\\" + kDiscordDir[S.channel];
    S.sign_in = p.version.empty() || !home_known() ? L"" : sign_in::note(!S.installed.empty(), exists(local_app() + copy) || exists(env(L"APPDATA") + copy),
                                                                        exists(own + L"\\Update.exe") || exists(own + L"\\" + kDiscordExe[S.channel]));
    S.registered = RegGetValueW(HKEY_CURRENT_USER, uninstall_key().c_str(), L"UninstallString", RRF_RT_REG_SZ, nullptr, nullptr, nullptr) == ERROR_SUCCESS;
    S.leftover = has_leftover(S.channel);
    S.version = payload_version();
    if (!S.picked) {   // what stable's install.ps1 or window made last (none: Replace)
        std::string rec = read_text(cinder_home(0) + L"\\install.json");
        if (rec.compare(0, 3, "\xEF\xBB\xBF") == 0) rec.erase(0, 3);
        S.replace = !json_whole(rec) || json_string(rec, "mode") != L"Alongside";
    }
    if (!S.picked_desktop) S.desktop = exists(desktop_lnk());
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
                       ? L"Discord's new desktop app was not found. If you have it, open it once and restart this installer. If not, cinder.inimi.dev/install shows how to get it together with Cinder."
                       : std::wstring(L"Discord") + kChannelSuffix[S.channel] + L"'s new desktop app was not found. If you have it, open it once and restart this installer. If not, cinder.inimi.dev/install shows how to get it together with Cinder.";
        S.status_error = true;
        InvalidateRect(S.wnd, nullptr, FALSE);
        return;
    }
    if (install && discord_is_arm(S.channel)) {
        S.status = L"Cinder doesn't support Windows on ARM yet. Nothing was changed.";
        S.status_error = true;
        S.status_ok = false;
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
    if (S.channel != 0 || !S.purge) ask += L"\n\nWhat you chose about updates, a pause and \"No Access\" is forgotten.";   // (launcher.json goes)
    std::wstring elsewhere;
    if (!install) check_home(false, OpenFolder(home_known() ? cinder_home() : L""), &elsewhere);
    if (!elsewhere.empty())   // (do_uninstall looks again)
        ask = L"Uninstall " + lnk_name() + L"?\n\n" + cinder_home() + L" is a link to " + elsewhere + L", and that is not a folder of Cinder's. Only the link goes: nothing in there is deleted.";
    bool discord_goes = false;
    // the Discord that Cinder downloaded is named, whether it goes too or stays
    if (!install && elsewhere.empty() && (S.purge || kept::stands_in(cinder_home(), settings(S.channel), !newest_phoenix(discord_dir(S.channel), L"").empty()))) {
        kept::Discord d = kept::downloaded(cinder_home());
        discord_goes = kept::goes(d, cinder_home());
        if (discord_goes) ask += L"\n\nThis also deletes the Discord app that Cinder downloaded:\n" + d.folder + L"\nYour Discord login and data stay.";
        else if (S.purge && !d.folder.empty()) ask += L"\n\nThe Discord app that Cinder downloaded stays:\n" + d.folder;
    }
    if (!install && MessageBoxW(S.wnd, ask.c_str(), L"Cinder", MB_OKCANCEL | MB_ICONQUESTION) != IDOK)
        return;
    // Both end every Cinder that runs, so also the setup that an install left in the background (or a window before this one).
    if ((S.setup[S.channel] || lock_held(L"launcher.lock")) &&
        MessageBoxW(S.wnd, install ? L"Cinder is still getting Discord ready in the background. It is best to let it finish.\n\nSelect OK to stop that and start over, or Cancel to let it finish."
                                   : L"Cinder is still getting Discord ready in the background.\n\nSelect OK to stop that and uninstall Cinder, or Cancel to let it finish.",
                    L"Cinder", MB_OKCANCEL | MB_ICONQUESTION | MB_DEFBUTTON2) != IDOK)
        return;
    // (closing the box is not possible, and without an answer they show)
    S.notes_off = install && notes_unasked() &&
                  MessageBoxW(S.wnd, (std::wstring(kNotesQuestion) + L"\n\n" + kNotesText).c_str(), L"Cinder", MB_YESNO | MB_ICONQUESTION) == IDNO;
    if (!close_cinder_discord()) return;
    S.busy = true;
    S.pct = -1;
    S.status_error = S.status_ok = false;
    SetTimer(S.wnd, kAnimTimer, kAnimEvery, nullptr);
    const bool stable = S.channel == 0, desktop = S.desktop && !(stable && S.replace);
    const Choice choice{install && stable, S.replace, desktop, !S.installed.empty() && S.installed != S.version};
    HANDLE t = CreateThread(nullptr, 0, worker, new Job{install, install ? desktop : S.purge, discord_goes, choice}, 0, nullptr);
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
    for (HWND h : S.choice) if (h) SendMessageW(h, WM_SETFONT, (WPARAM)S.body, TRUE);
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
    if (b == kUninstall || b == kPurge) return !S.installed.empty() || S.registered || S.leftover;
    if (b == kLaunch) return !S.installed.empty() && !S.unfinished && exists(app_dir() + L"\\Cinder.exe");
    return true;
}

std::wstring install_label() { return S.installed.empty() ? L"Install" : L"Repair / Update"; }

// The row about the Cinder that is there.
std::wstring cinder_row() {
    return (S.installed.empty() ? L"not installed" : display_version(S.installed)) + (S.unfinished ? L" (setup isn't finished)" : L"");
}

// What to know about this PC before anything else, empty when there is nothing.
std::wstring state_note() {
    std::wstring s;
    if (S.unfinished) s = L"Setup isn't finished. Select " + install_label() + L" to finish it. ";
    else if (S.paused) s = L"Cinder is paused for Discord " + S.phoenix_version + L", so Discord opens without it until an update supports that version. ";
    if (!S.newer.empty()) s += L"Discord has a newer version, " + S.newer + L". Cinder keeps using its own copy, " + S.phoenix_version + L". ";
    return s;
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

// ---- the choice of what opens Cinder: real radio buttons, for the keyboard and for screen readers, drawn as the rest -----
constexpr int kWidth = 600, kMargin = 32, kRing = 6, kLabel = 28;   // kRing: room for the outline of the one with the keyboard; kLabel: where its text begins

// The height of one: its text goes on in a second line where it is too long.
int choice_row(int i) {
    HDC dc = GetDC(S.wnd);
    HGDIOBJ old = SelectObject(dc, S.body);
    RECT r{0, 0, px(kWidth - 2 * kMargin - kLabel), 0};
    DrawTextW(dc, kChoice[i], -1, &r, DT_WORDBREAK | DT_CALCRECT | DT_NOPREFIX);
    SelectObject(dc, old);
    ReleaseDC(S.wnd, dc);
    return std::max(px(26), (int)r.bottom + px(6));
}
int choice_height() { return choice_row(0) + choice_row(1) + px(12); }
constexpr int kSignIn = 40;   // the height of what S.sign_in adds to the text at the bottom: two lines, sometimes a part of a third
int wanted_height() { return px(530 + (S.uninstall_mode || S.sign_in.empty() ? 0 : kSignIn)) + (S.offered[0] ? choice_height() : 0); }

// Puts them where they belong now, as they are chosen; hidden for PTB and Canary. Returns where the next thing goes.
int place_choice(int y) {
    for (int i = 0; i < 2; i++) {
        HWND h = S.choice[i];
        const bool shown = S.channel == 0, on = !S.busy, checked = S.replace == (i == 0);
        if (GetFocus() == h && !(shown && on)) SetFocus(S.wnd);
        if (((GetWindowLongW(h, GWL_STYLE) & WS_VISIBLE) != 0) != shown) ShowWindow(h, shown ? SW_SHOWNA : SW_HIDE);
        if (!shown) continue;
        if ((IsWindowEnabled(h) != 0) != on) EnableWindow(h, on);
        if ((SendMessageW(h, BM_GETCHECK, 0, 0) == BST_CHECKED) != checked) SendMessageW(h, BM_SETCHECK, checked ? BST_CHECKED : BST_UNCHECKED, 0);
        const LONG style = GetWindowLongW(h, GWL_STYLE), stop = checked ? style | WS_TABSTOP : style & ~WS_TABSTOP;
        if (style != stop) SetWindowLongW(h, GWL_STYLE, stop);   // (Tab goes to the chosen one only: one that gets the keyboard gets chosen)
        const RECT want{px(kMargin - kRing), y, px(kWidth - kMargin + kRing), y + choice_row(i)};
        RECT is;
        GetWindowRect(h, &is);
        MapWindowPoints(nullptr, S.wnd, (POINT*)&is, 2);
        if (!EqualRect(&is, &want)) SetWindowPos(h, nullptr, want.left, want.top, want.right - want.left, want.bottom - want.top, SWP_NOZORDER | SWP_NOACTIVATE);
        y = want.bottom;
    }
    return S.channel == 0 ? y + px(12) : y;
}

void draw_choice(HWND h, HDC wdc) {
    RECT rc;
    GetClientRect(h, &rc);
    HDC dc = CreateCompatibleDC(wdc);
    HBITMAP bmp = CreateCompatibleBitmap(wdc, rc.right, rc.bottom);
    HGDIOBJ oldb = SelectObject(dc, bmp), oldf = SelectObject(dc, S.body);
    HBRUSH bg = CreateSolidBrush(kBg);
    FillRect(dc, &rc, bg);
    DeleteObject(bg);
    {
        Gdiplus::Graphics g(dc);
        g.SetSmoothingMode(Gdiplus::SmoothingModeAntiAlias);
        const bool on = IsWindowEnabled(h), checked = SendMessageW(h, BM_GETCHECK, 0, 0) == BST_CHECKED;
        const int s = px(18), x = px(kRing), y = (rc.bottom - s) / 2, dot = px(8);
        const COLORREF c = !on ? kDisabled : checked ? kAccent : kBox;
        Gdiplus::SolidBrush ring(Gdiplus::Color(255, GetRValue(c), GetGValue(c), GetBValue(c))), white(on ? Gdiplus::Color(255, 255, 255, 255) : Gdiplus::Color(255, 148, 155, 164));
        g.FillEllipse(&ring, x, y, s, s);
        if (checked) g.FillEllipse(&white, x + (s - dot) / 2, y + (s - dot) / 2, dot, dot);
        wchar_t label[200];
        GetWindowTextW(h, label, 200);
        RECT t{x + px(kLabel), 0, rc.right - px(kRing), 0};
        DrawTextW(dc, label, -1, &t, DT_WORDBREAK | DT_CALCRECT | DT_NOPREFIX);
        const int tall = t.bottom;
        t = {x + px(kLabel), (rc.bottom - tall) / 2, rc.right - px(kRing), (rc.bottom - tall) / 2 + tall};
        text(dc, S.body, on ? kText : kMuted, label, t);
        if (GetFocus() == h) {
            Gdiplus::Pen pen(Gdiplus::Color(255, GetRValue(kHeader), GetGValue(kHeader), GetBValue(kHeader)), (float)px(1));
            g.DrawRectangle(&pen, px(1), px(1), rc.right - 2 * px(1) - 1, rc.bottom - 2 * px(1) - 1);
        }
    }
    BitBlt(wdc, 0, 0, rc.right, rc.bottom, dc, 0, 0, SRCCOPY);
    SelectObject(dc, oldf);
    SelectObject(dc, oldb);
    DeleteObject(bmp);
    DeleteDC(dc);
}

// The size of the window, not higher than the screen has room for (paint moves things closer together then), and all of it on there.
RECT fitted(HMONITOR screen, bool centre, RECT at) {
    RECT r{0, 0, px(kWidth), wanted_height()};
    AdjustWindowRectExForDpi(&r, (DWORD)GetWindowLongW(S.wnd, GWL_STYLE), FALSE, 0, S.dpi);
    MONITORINFO mi{sizeof mi};
    GetMonitorInfoW(screen, &mi);
    const RECT& room = mi.rcWork;
    const int ww = r.right - r.left, wh = std::min(r.bottom - r.top, room.bottom - room.top);
    if (centre) at = {room.left + (room.right - room.left - ww) / 2, room.top + (room.bottom - room.top - wh) / 2, 0, 0};
    else at.top = std::max(room.top, std::min(at.top, room.bottom - wh));
    return {at.left, at.top, at.left + ww, at.top + wh};
}

void paint(HWND w) {
    PAINTSTRUCT ps;
    HDC wdc = BeginPaint(w, &ps);
    RECT rc;
    GetClientRect(w, &rc);
    HDC dc = CreateCompatibleDC(wdc);
    HBITMAP bmp = CreateCompatibleBitmap(wdc, rc.right, rc.bottom);
    HGDIOBJ oldb = SelectObject(dc, bmp);
    IntersectClipRect(dc, ps.rcPaint.left, ps.rcPaint.top, ps.rcPaint.right, ps.rcPaint.bottom);   // only what is asked for: the rest isn't copied below either
    HBRUSH bg = CreateSolidBrush(kBg);
    FillRect(dc, &rc, bg);
    DeleteObject(bg);
    {
        Gdiplus::Graphics g(dc);
        g.SetSmoothingMode(Gdiplus::SmoothingModeAntiAlias);
        const bool tight = rc.bottom < wanted_height() - px(4);
        auto gap = [&](int v, int less) { return px(tight ? v - less : v); };
        int m = px(kMargin), y = gap(28, 12);
        draw_mark(g, m + px(20), y + px(26), px(24));
        text(dc, S.title, kHeader, L"Cinder", {m + px(56), y, rc.right - m, y + px(40)}, DT_SINGLELINE | DT_VCENTER);
        text(dc, S.note, kMuted, L"Plugins for Discord's new desktop app", {m + px(56), y + px(36), rc.right - m, y + px(56)}, DT_SINGLELINE);
        y += gap(80, 12);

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
        y += gap(44, 6);

        RECT card{m, y, rc.right - m, y + px(92)};
        round_rect(g, kCard, card, px(8));
        int cy = y + px(14), lx = m + px(16), vx = m + px(170);
        auto row = [&](const std::wstring& k, const std::wstring& v, COLORREF vc) {
            text(dc, S.body, kMuted, k, {lx, cy, vx, cy + px(20)}, DT_SINGLELINE);
            text(dc, S.body, vc, v, {vx, cy, card.right - px(16), cy + px(20)}, DT_SINGLELINE | DT_END_ELLIPSIS);
            cy += px(22);
        };
        row(L"Discord's new app", S.phoenix.empty() ? L"not found in Discord's folder" : S.phoenix, S.phoenix.empty() ? kDangerHot : kText);
        row(L"Cinder on this PC", cinder_row(), S.unfinished ? kDangerHot : kText);
        row(L"This installer", display_version(S.version), kText);
        S.btn[kThisOne] = {};
        if (newest::offered()) {
            S.btn[kThisOne] = {card.right - px(136), cy - px(25), card.right - px(12), cy + px(1)};
            draw_button(g, dc, kThisOne, L"Install this one", kButton, kButtonHot);
        }
        y = place_choice(card.bottom + gap(S.channel == 0 ? 14 : 20, 8));

        int bw = (rc.right - 2 * m - px(24)) / 3, bh = px(38);
        S.btn[kInstall] = {m, y, m + bw, y + bh};
        S.btn[kUninstall] = {m + bw + px(12), y, m + 2 * bw + px(12), y + bh};
        S.btn[kLaunch] = {m + 2 * bw + px(24), y, rc.right - m, y + bh};
        draw_button(g, dc, kInstall, newest::offered() ? L"Get Cinder " + newest::shown() : install_label(), kAccent, kAccentHot);
        draw_button(g, dc, kUninstall, L"Uninstall", kDanger, kDangerHot);
        draw_button(g, dc, kLaunch, L"Start Cinder", kButton, kButtonHot);
        y += bh + px(14);
        const bool own = S.channel != 0 || !S.replace;   // (with Replace, Cinder has no icon that could be on the desktop)
        S.btn[kDesktop] = {};
        if (own) {
            S.btn[kDesktop] = {m, y, m + px(260), y + px(26)};
            draw_check(g, dc, kDesktop, S.desktop, L"Add a desktop shortcut");
        }
        S.btn[kPurge] = {own ? m + px(270) : m, y, rc.right - m, y + px(26)};
        draw_check(g, dc, kPurge, S.purge, S.channel == 0 ? L"Uninstall: also delete all data" : L"Uninstall: also delete its own files");
        S.btn[kAccess] = {};
        if (S.can_access != State::kNo) {
            y += px(30);
            S.btn[kAccess] = {m, y, rc.right - m, y + px(26)};
            draw_check(g, dc, kAccess, S.access, S.can_access == State::kYes
                ? L"Let me in where Discord shows \"No Access\""
                : L"Let me in where Discord shows \"No Access\" (if this version allows it)");
        }
        y += gap(42, 8);

        COLORREF sc = S.status_error ? kDangerHot : S.status_ok ? kOk : kText;
        std::wstring st = S.busy ? S.status + L"" : S.status;
        if (st.empty())
            st = S.uninstall_mode ? L"Click Uninstall to remove Cinder. Discord itself is never changed."
                                  : (newest::offered() ? newest::note() + L" " : L"") + state_note() + kRiskNote + (S.sign_in.empty() ? L"" : S.sign_in + L" ") + kGateNote;
        if (S.busy && S.pct >= 0) {   // known progress: the track fills up
            RECT track{m, y, rc.right - m, y + px(6)};
            round_rect(g, kBox, track, px(3));
            int tw = track.right - track.left;
            RECT bar{track.left, track.top, track.left + std::max(px(6), tw * S.pct / 100), track.bottom};
            round_rect(g, kAccent, bar, px(3));
            y += px(18);
        } else if (S.busy) {   // indeterminate bar: an ember segment sliding along a dark track
            RECT track{m, y, rc.right - m, y + px(6)};
            S.bar = track;
            InflateRect(&S.bar, px(6), px(6));   // (its smooth edge too: GDI+ draws up to a few pixels past it)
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
    case kDesktop: S.desktop = !S.desktop; S.picked_desktop = true; break;
    case kPurge: S.purge = !S.purge; break;
    case kAccess: S.access = !S.access; break;
    case kChStable: case kChPtb: case kChCanary:
        if (S.channel != b - kChStable) {
            S.channel = b - kChStable;
            S.status.clear();
            S.status_error = S.status_ok = false;
            refresh();
            read_access();
            RECT at;   // (what is said at the bottom can need more room than for the other one)
            GetWindowRect(S.wnd, &at);
            const RECT r = fitted(MonitorFromWindow(S.wnd, MONITOR_DEFAULTTONEAREST), false, at);
            SetWindowPos(S.wnd, nullptr, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE);
        }
        break;
    }
    InvalidateRect(S.wnd, nullptr, FALSE);
}

std::vector<LPARAM> ended_meanwhile;   // kMsgSetup's, that came while an install or uninstall ran

LRESULT CALLBACK wnd_proc(HWND w, UINT m, WPARAM wp, LPARAM lp) {
    switch (m) {
    case WM_PAINT: paint(w); return 0;
    case WM_TIMER:
        if (wp == kAnimTimer && S.pct < 0) {   // (a known percentage doesn't move by itself)
            S.tick += 3;   // as fast as it was with a frame every 30 ms
            InvalidateRect(w, &S.bar, FALSE);
        }
        return 0;
    case WM_ERASEBKGND: return 1;
    case WM_NOTIFY: {
        const NMCUSTOMDRAW* d = (NMCUSTOMDRAW*)lp;
        if (d->hdr.code != (UINT)NM_CUSTOMDRAW || (d->hdr.hwndFrom != S.choice[0] && d->hdr.hwndFrom != S.choice[1])) break;
        if (d->dwDrawStage != CDDS_PREPAINT) return CDRF_DODEFAULT;
        draw_choice(d->hdr.hwndFrom, d->hdc);
        return CDRF_SKIPDEFAULT;
    }
    case WM_CTLCOLORSTATIC: case WM_CTLCOLORBTN: {   // (where Windows draws them itself: without its styles)
        static const HBRUSH bg = CreateSolidBrush(kBg);
        SetTextColor((HDC)wp, kText);
        SetBkColor((HDC)wp, kBg);
        return (LRESULT)bg;
    }
    case WM_COMMAND:
        if (HIWORD(wp) != BN_CLICKED || !lp || S.busy || (LOWORD(wp) != kChoiceId[0] && LOWORD(wp) != kChoiceId[1])) break;
        S.replace = LOWORD(wp) == kChoiceId[0];
        S.picked = true;
        InvalidateRect(w, nullptr, FALSE);
        return 0;
    case WM_ACTIVATE:   // (Windows gives the keyboard to the window itself when it comes back to the front)
        if (LOWORD(wp) == WA_INACTIVE) {
            HWND f = GetFocus();
            S.focus = f && IsChild(w, f) ? f : nullptr;
        } else if (S.focus && IsWindowVisible(S.focus) && IsWindowEnabled(S.focus)) {
            SetFocus(S.focus);
            return 0;
        }
        break;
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
            SetCursor(LoadCursorW(nullptr, (HWND)wp != w || (S.hot >= 0 && enabled(S.hot)) ? IDC_HAND : IDC_ARROW));   // (not w: one of S.choice)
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
        // One from before still counts when this stopped before it stopped that one: its watcher has to start.
        if (wp || setup_stopped) S.setup[S.channel] = (int)wp;
        for (LPARAM e : ended_meanwhile) PostMessageW(w, kMsgSetup, 1, e);
        ended_meanwhile.clear();
        KillTimer(w, kAnimTimer);
        refresh();
        InvalidateRect(w, nullptr, FALSE);
        return 0;
    }
    case kMsgSetup: {   // the setup that went on in the background has ended
        // (not for the download of a newer installer: that changes nothing here, and ends without kMsgDone)
        if (S.busy && !newest::O.fetching) {   // (whether it was stopped is known at the end, and only one of them may change files)
            ended_meanwhile.push_back(lp);
            return 0;
        }
        Setup e = *(Setup*)lp;
        delete (Setup*)lp;
        if (e.id != S.setup[e.channel]) return 0;   // (stopped by what the user did since)
        S.setup[e.channel] = 0;
        const int shown = std::exchange(S.channel, e.channel);   // (its folders: no install or uninstall runs now)
        kept_files.clear();
        kept_still.clear();
        DWORD refused = 0;
        if (is_ready(e.code) && (e.code == 8 || e.before.watched)) start_watcher(e.exe, e.app, 0, &refused);
        std::wstring said;
        if (refused || !exists(e.exe)) said = way_back(e.before, not_started(e.exe, refused));
        else if (!is_ready(e.code)) said = way_back(e.before, setup_said(e.code, false, e.awake, e.asks));
        else {
            install_done(e.before);
            const bool now = e.wants.script && e.asks && !S.busy;   // (busy: a newer installer is on its way, which makes them)
            Icons failed;
            if (e.wants.script) failed.how = Icons::kFailed;
            said = setup_said(e.code, true, e.awake, e.asks, failed);
            if (now) {
                Icons good;
                good.how = e.wants.replace ? Icons::kReplace : Icons::kAlongside;
                const std::wstring kept = e.kept + kept_text(), was = (S.status_error ? L"!" : S.status_ok ? L"+" : L"") + S.status;
                Finish* f = wp || shown != e.channel ? new Finish{e.wants, was, was + icons_said(failed)}   // (something else is shown by now)
                                                     : new Finish{e.wants, setup_said(e.code, true, e.awake, e.asks, good) + kept, said + kept};
                S.channel = shown;
                S.busy = true;
                S.pct = -1;
                S.status_error = S.status_ok = setup_stopped = false;
                S.status = L"Setting up the shortcuts...";
                SetTimer(w, kAnimTimer, kAnimEvery, nullptr);
                const std::wstring instead = f->failed;
                HANDLE t = CreateThread(nullptr, 0, finisher, f, 0, nullptr);
                if (t) CloseHandle(t);
                else {
                    delete f;
                    PostMessageW(w, kMsgDone, 0, (LPARAM) new std::wstring(instead));
                }
                InvalidateRect(w, nullptr, FALSE);
                return 0;
            }
        }
        said += e.kept + kept_text();
        S.channel = shown;
        if (wp || S.busy || S.channel != e.channel) return 0;   // (something else is shown by now)
        S.status_error = said[0] == L'!';
        S.status_ok = said[0] == L'+';
        S.status = said.substr(S.status_error || S.status_ok ? 1 : 0);
        refresh();
        InvalidateRect(w, nullptr, FALSE);
        return 0;
    }
    case WM_DPICHANGED: {
        S.dpi = HIWORD(wp);
        make_fonts();
        const RECT r = fitted(MonitorFromRect((RECT*)lp, MONITOR_DEFAULTTONEAREST), false, *(RECT*)lp);
        SetWindowPos(w, nullptr, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE);
        InvalidateRect(w, nullptr, FALSE);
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

    DWORD style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN;
    S.wnd = CreateWindowExW(0, wc.lpszClassName, L"Cinder Installer", style, CW_USEDEFAULT, CW_USEDEFAULT, 100, 100, nullptr, nullptr, inst, nullptr);
    if (!S.wnd) return 1;
    S.dpi = GetDpiForWindow(S.wnd);
    for (int i = 0; i < 2; i++) {   // (the first begins the group: the arrow keys go from one to the other, and Tab to the chosen one)
        S.choice[i] = CreateWindowExW(0, L"BUTTON", kChoice[i], WS_CHILD | BS_AUTORADIOBUTTON | BS_MULTILINE | (i ? 0 : WS_GROUP | WS_TABSTOP), 0, 0, 0, 0,
                                      S.wnd, (HMENU)(INT_PTR)kChoiceId[i], inst, nullptr);
        if (!S.choice[i]) return 1;
    }
    make_fonts();
    BOOL dark = TRUE;
    DwmSetWindowAttribute(S.wnd, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, &dark, sizeof dark);
    COLORREF caption = kTitlebar;
    DwmSetWindowAttribute(S.wnd, 35 /* DWMWA_CAPTION_COLOR */, &caption, sizeof caption);
    const RECT r = fitted(MonitorFromWindow(S.wnd, MONITOR_DEFAULTTOPRIMARY), true, {});
    SetWindowPos(S.wnd, nullptr, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER);
    ShowWindow(S.wnd, SW_SHOW);
    if (!S.uninstall_mode) newest::look();

    MSG msg;
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        if (IsDialogMessageW(S.wnd, &msg)) continue;   // (Tab, the arrow keys and Space for S.choice)
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    Gdiplus::GdiplusShutdown(gdiplus);
    newest::finish();
    return 0;
}
