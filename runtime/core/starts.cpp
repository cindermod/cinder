// The start counter on Windows (rules: core/starts.h). It works without the launcher or its watcher,
// also when Discord was started by its own shortcut.
#include "core/starts_win.h"

#ifdef _WIN32
#include <windows.h>
#include <commctrl.h>
#include <atomic>
#include <cstring>
#include <filesystem>
#include <string>

#include "core/log.h"
#include "core/platform.h"
#include "core/starts.h"
#include "ui/native_page.h"

#pragma comment(lib, "advapi32.lib")     // whose sign-in this is

#ifndef CINDER_STARTS_GOOD_MS        // (test/starts_win_test.cmd has a short one)
#define CINDER_STARTS_GOOD_MS starts::kGoodMs
#endif

namespace {
std::atomic<bool> g_counting{false};
starts::State g_state;
std::filesystem::path g_file;
// For starts_ended(), which also runs while the process ends: no heap and no locks then.
wchar_t g_end_path[1024];
char g_end_text[4096];
DWORD g_end_size = 0;

// Size and time of a file: changes with every update of Discord or Cinder.
std::string stamp(const std::wstring& path) {
    WIN32_FILE_ATTRIBUTE_DATA d{};
    if (!GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &d)) return "-";
    return std::to_string(((uint64_t)d.nFileSizeHigh << 32) | d.nFileSizeLow) + "." +
           std::to_string(((uint64_t)d.ftLastWriteTime.dwHighDateTime << 32) | d.ftLastWriteTime.dwLowDateTime);
}

std::wstring module_file(HMODULE m) {
    wchar_t p[4096];
    DWORD n = GetModuleFileNameW(m, p, 4096);
    return n && n < 4096 ? std::wstring(p, n) : std::wstring();
}

// The Windows sign-in this process belongs to. The numbers start over when Windows does; should one
// ever come up twice, a start ended by a shutdown counts once too often.
std::string session() {
    std::string s = "?";
    HANDLE t = nullptr;
    if (OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &t)) {
        TOKEN_STATISTICS st{};
        DWORD n = 0;
        if (GetTokenInformation(t, TokenStatistics, &st, sizeof st, &n))
            s = std::to_string(((uint64_t)(uint32_t)st.AuthenticationId.HighPart << 32) | st.AuthenticationId.LowPart);
        CloseHandle(t);
    }
    return s;
}

#ifdef CINDER_STARTS_TEST            // no window in the test: the answer comes from the environment
bool ask() { return GetEnvironmentVariableW(L"STARTS_TEST_AGAIN", nullptr, 0) > 0; }
#else
HRESULT CALLBACK dialog_proc(HWND h, UINT msg, WPARAM, LPARAM, LONG_PTR) {
    if (msg == TDN_CREATED) SetForegroundWindow(h);
    return S_OK;
}

// True: "Try Cinder again".
bool ask() {
    const wchar_t* title = L"Cinder";
    const wchar_t* text = L"Discord closed twice right after starting, so Cinder stays off this time.";
    const wchar_t* more = L"\"Try Cinder again\" restarts Discord.";
    using Dialog = HRESULT(WINAPI*)(const TASKDIALOGCONFIG*, int*, int*, BOOL*);
    // Discord uses this one itself; looked up, so that Cinder loads where it is missing.
    HMODULE c = GetModuleHandleW(L"comctl32.dll");
    if (Dialog dialog = c ? (Dialog)(void*)GetProcAddress(c, "TaskDialogIndirect") : nullptr) {
        const TASKDIALOG_BUTTON buttons[] = {{100, L"Try Cinder again"}, {IDOK, L"OK"}};
        TASKDIALOGCONFIG cfg{};
        cfg.cbSize = sizeof cfg;
        cfg.dwFlags = TDF_ALLOW_DIALOG_CANCELLATION | TDF_SIZE_TO_CONTENT;
        cfg.pszWindowTitle = title;
        cfg.pszMainInstruction = text;
        cfg.pszContent = more;
        cfg.cButtons = 2;
        cfg.pButtons = buttons;
        cfg.nDefaultButton = IDOK;
        cfg.pfCallback = dialog_proc;
        int hit = 0;
        if (SUCCEEDED(dialog(&cfg, &hit, nullptr, nullptr))) return hit == 100;
    }
    std::wstring all = std::wstring(text) + L"\n\nTry Cinder again? Yes restarts Discord.";
    return MessageBoxW(nullptr, all.c_str(), title, MB_YESNO | MB_DEFBUTTON2 | MB_ICONINFORMATION | MB_SETFOREGROUND) == IDYES;
}
#endif

DWORD WINAPI wait_for_good(LPVOID) {
    Sleep(CINDER_STARTS_GOOD_MS);
    starts_ended();
    return 0;
}
}  // namespace

bool starts_begin(const std::wstring& dir, const wchar_t* channel, void* self) {
    if (dir.empty()) return true;
    g_file = std::filesystem::path(dir) / (std::wstring(L"starts") + channel + L".txt");
    const std::wstring exe = module_file(nullptr), dll = module_file((HMODULE)self);
    const std::wstring map = dll.substr(0, dll.find_last_of(L"\\/") + 1) + L"vp-symbols.json";
    const std::string key = stamp(exe) + "/" + stamp(dll) + "/" + stamp(map);
    std::string was;
    starts::State last;
    if (plat::read_file(g_file, was)) last = starts::parse(was);
    g_state = starts::begin(last, key, session());

    const std::string end = starts::text(starts::good(g_state));
    if (g_file.wstring().size() < 1024 && end.size() < sizeof g_end_text) {
        wcscpy_s(g_end_path, g_file.c_str());
        memcpy(g_end_text, end.data(), end.size());
        g_end_size = (DWORD)end.size();
    }
    // Where it can't be written nothing is counted, and Cinder runs as always.
    if (!plat::write_file_atomic(g_file, starts::text(g_state))) {
        vp_log("starts: the file of the last starts can't be written (%lu); not counting", GetLastError());
        return !g_state.off;
    }
    if (g_state.off) {
        vp_log("starts: Discord ended %d times right after starting; Cinder stays off", g_state.bad);
        // Once per Windows sign-in, not at every start
        if (!(last.key == key && last.off && last.session == g_state.session) && ask()) {
            vp_log("starts: the user tries Cinder again");
            DeleteFileW(g_file.c_str());
            cinder_relaunch();
        }
        return false;
    }
    if (g_state.bad) vp_log("starts: the last start ended early (%d in a row)", g_state.bad);
    if (g_end_size) {
        g_counting = true;
        if (HANDLE t = CreateThread(nullptr, 0, wait_for_good, nullptr, 0, nullptr)) CloseHandle(t);
    }
    return true;
}

void starts_ended() {
    if (!g_counting.exchange(false)) return;
    // Written in place: a cut in the middle leaves a file that counts as none.
    HANDLE h = CreateFileW(g_end_path, GENERIC_WRITE, 0, nullptr, TRUNCATE_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return;
    DWORD n = 0;
    WriteFile(h, g_end_text, g_end_size, &n, nullptr);
    CloseHandle(h);
}

void starts_process_ends() {
    // Windows has the exit code by now: ExitProcess sets it before it calls the libraries.
    DWORD code = 0;
    if (GetExitCodeProcess(GetCurrentProcess(), &code) && starts::crash_exit(code)) return;
    starts_ended();
}
#endif
