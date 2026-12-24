// Links Phoenix opens (ShellExecuteW / ShellExecuteExW with an http(s) URL) go past the JS
// plugins first: plugin `onOpenLink(url)` can return another URL to open instead (OpenInApp),
// or false to not open it at all (NoF1).
#include "core/platform.h"
#include <windows.h>
#include <shellapi.h>
#include <string>
#include <cstring>
#include "MinHook.h"
#include "core/js.h"
#include "core/link_schemes.h"
#include "core/log.h"
#include "core/hook_batch.h"

namespace {
using ShellExecuteW_t = HINSTANCE(WINAPI*)(HWND, LPCWSTR, LPCWSTR, LPCWSTR, LPCWSTR, INT);
using ShellExecuteExW_t = BOOL(WINAPI*)(SHELLEXECUTEINFOW*);
ShellExecuteW_t g_se = nullptr;
ShellExecuteExW_t g_seex = nullptr;
thread_local bool t_inside = false;   // our own opens skip the plugins

std::string narrow(const wchar_t* w) {
    int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
    std::string s(n > 0 ? n - 1 : 0, '\0');
    if (n > 1) WideCharToMultiByte(CP_UTF8, 0, w, -1, s.data(), n, nullptr, nullptr);
    return s;
}
std::wstring widen(const std::string& s) {
    int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
    std::wstring w(n, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), w.data(), n);
    return w;
}

bool is_link(LPCWSTR verb, LPCWSTR file) {
    if (!file || (verb && _wcsicmp(verb, L"open") != 0)) return false;
    return _wcsnicmp(file, L"https://", 8) == 0 || _wcsnicmp(file, L"http://", 7) == 0;
}

// A plugin's replacement goes to ShellExecute: only the schemes in core/link_schemes.h; anything
// else is refused and the original link opens instead.
bool allowed_replacement(const std::string& u) { return cinder_allowed_link(u); }

// "" keeps the link, "CANCEL" drops it, anything else replaces it.
std::string ask(LPCWSTR file) {
    if (t_inside) return {};
    t_inside = true;
    std::string url = narrow(file);
    vp_log("links: opening one (%zu bytes)", url.size());
    std::string r = cinder_js_open_link(url);
    t_inside = false;
    if (r == "CANCEL") vp_log("links: a plugin stopped it");
    if (!r.empty() && r != "CANCEL" && !allowed_replacement(r)) {
        vp_log("links: refused a plugin's replacement link (%s)", r.find(':') == std::string::npos ? "it has no scheme" : "its scheme is not allowed");
        return {};
    }
    if (!r.empty() && r != "CANCEL") {
        vp_log("links: a plugin replaced it");
    }
    return r;
}

HINSTANCE WINAPI hook_se(HWND h, LPCWSTR verb, LPCWSTR file, LPCWSTR params, LPCWSTR dir, INT show) {
    if (is_link(verb, file)) {
        std::string r = ask(file);
        if (r == "CANCEL") return (HINSTANCE)(INT_PTR)33;   // > 32 means success to the caller
        if (!r.empty()) {
            std::wstring w = widen(r);
            return g_se(h, verb, w.c_str(), params, dir, show);
        }
    }
    return g_se(h, verb, file, params, dir, show);
}

BOOL WINAPI hook_seex(SHELLEXECUTEINFOW* info) {
    if (info && is_link(info->lpVerb, info->lpFile)) {
        std::string r = ask(info->lpFile);
        if (r == "CANCEL") { info->hInstApp = (HINSTANCE)(INT_PTR)33; return TRUE; }
        if (!r.empty()) {
            std::wstring w = widen(r);
            LPCWSTR old = info->lpFile;
            info->lpFile = w.c_str();
            BOOL ok = g_seex(info);
            info->lpFile = old;
            return ok;
        }
    }
    return g_seex(info);
}

bool hook(const char* name, void* detour, void** orig) {
    HMODULE m = LoadLibraryW(L"shell32.dll");
    void* target = m ? (void*)GetProcAddress(m, name) : nullptr;
    MH_STATUS st = target ? MH_CreateHook(target, detour, orig) : MH_ERROR_FUNCTION_NOT_FOUND;
    if (st == MH_OK) st = cinder_enable_hook(target, name);
    vp_log("hook %s: %s", name, MH_StatusToString(st));
    return st == MH_OK;
}
}  // namespace

namespace {
// Last key-down time per virtual key, seen in Phoenix's own UI thread messages (WH_GETMESSAGE on
// that thread only, so nothing outside Phoenix is watched). For "was F1 just pressed" checks: by
// the time Phoenix acts on a key, it is usually released already.
ULONGLONG g_key_down_at[256] = {};
HHOOK g_msg_hook = nullptr;

// Plugin keybinds (__native.keyWant): combo (vk | mods << 8, mods 1 ctrl, 2 shift, 4 alt, 8 the Windows
// key: JS's metaKey, as in a browser) -> how many
// plugins want it. A wanted key-down is swallowed here, on Phoenix's UI thread, and handed to the
// listener (JS): JS runs on its own thread, too late to stop Phoenix seeing the key.
SRWLOCK g_keys_lock = SRWLOCK_INIT;
int g_key_wants[256 * 16] = {};
// Combos wanted with the Windows key. While there are none it is left out of the match, so a key
// state read as held when it isn't (after Win+L) can't stop every Ctrl combo matching.
int g_meta_wants = 0;
void (*g_key_cb)(int vk, int mods, bool repeat) = nullptr;

int key_mods() {
    return ((GetKeyState(VK_CONTROL) & 0x8000) ? 1 : 0) | ((GetKeyState(VK_SHIFT) & 0x8000) ? 2 : 0) |
           ((GetKeyState(VK_MENU) & 0x8000) ? 4 : 0) |
           (((GetKeyState(VK_LWIN) | GetKeyState(VK_RWIN)) & 0x8000) ? 8 : 0);
}

LRESULT CALLBACK on_msg(int code, WPARAM wp, LPARAM lp) {
    if (code == HC_ACTION) {
        MSG* m = (MSG*)lp;
        if ((m->message == WM_KEYDOWN || m->message == WM_SYSKEYDOWN) && m->wParam < 256) {
            g_key_down_at[m->wParam] = GetTickCount64();
            // Only when the message is taken off the queue (a PM_NOREMOVE peek sees it again later).
            if (wp == PM_REMOVE) {
                int vk = (int)m->wParam, mods = key_mods();
                AcquireSRWLockShared(&g_keys_lock);
                if (g_meta_wants == 0) mods &= 7;
                bool want = g_key_wants[vk | mods << 8] > 0;
                ReleaseSRWLockShared(&g_keys_lock);
                if (want && g_key_cb) {
                    g_key_cb(vk, mods, (m->lParam & (1 << 30)) != 0);
                    m->message = WM_NULL;   // Phoenix never sees it, as Vencord's preventDefault()
                }
            }
        }
    }
    return CallNextHookEx(g_msg_hook, code, wp, lp);
}

// Discord's own window (gpui's class): one of Cinder's, like oneko's, can be there first and on top of it.
BOOL CALLBACK find_window(HWND h, LPARAM out) {
    DWORD pid = 0;
    wchar_t cls[32] = {};
    DWORD tid = GetWindowThreadProcessId(h, &pid);
    if (pid != GetCurrentProcessId() || !IsWindowVisible(h) || GetWindow(h, GW_OWNER)) return TRUE;
    if (!GetClassNameW(h, cls, 32) || wcscmp(cls, L"Zed::Window") != 0) return TRUE;
    *(DWORD*)out = tid;
    return FALSE;
}

DWORD WINAPI watch_keys(LPVOID) {
    HMODULE self = nullptr;
    GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCWSTR)&on_msg, &self);
    for (int i = 0; i < 600 && !g_msg_hook; i++) {   // up to 5 minutes for Phoenix's window
        DWORD tid = 0;
        EnumWindows(find_window, (LPARAM)&tid);
        if (tid) g_msg_hook = SetWindowsHookExW(WH_GETMESSAGE, on_msg, self, tid);
        if (!g_msg_hook) Sleep(500);
    }
    vp_log("links: key watch %s", g_msg_hook ? "on" : "unavailable");
    // A hook goes away when the thread that set it exits, so this thread stays.
    MSG m;
    while (g_msg_hook && GetMessageW(&m, nullptr, 0, 0) > 0) {}
    return 0;
}
}  // namespace

void cinder_key_want(int vk, int mods, bool on) {
    if (vk < 0 || vk > 255 || mods < 0 || mods > 15) return;
    AcquireSRWLockExclusive(&g_keys_lock);
    int& n = g_key_wants[vk | mods << 8];
    if (mods & 8) g_meta_wants += on ? 1 : (n > 0 ? -1 : 0);
    n = on ? n + 1 : (n > 0 ? n - 1 : 0);
    ReleaseSRWLockExclusive(&g_keys_lock);
}

void cinder_set_key_listener(void (*fn)(int vk, int mods, bool repeat)) { g_key_cb = fn; }

bool cinder_key_pressed_within(int vk, unsigned ms) {
    if (vk < 0 || vk > 255) return false;
    if (GetAsyncKeyState(vk) & 0x8000) return true;
    ULONGLONG at = g_key_down_at[vk];
    return at && GetTickCount64() - at <= ms;
}

void links_install() {
    if (HANDLE t = CreateThread(nullptr, 0, watch_keys, nullptr, 0, nullptr)) CloseHandle(t);
    hook("ShellExecuteW", (void*)&hook_se, (void**)&g_se);
    hook("ShellExecuteExW", (void*)&hook_seex, (void**)&g_seex);
}

// For Cinder's own opens (__native.openUrl): straight to Windows, no plugins.
void cinder_open_url_direct(const std::string& url) {
    t_inside = true;
    plat::open_url(url);
    t_inside = false;
}
