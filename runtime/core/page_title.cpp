// What is open, on Windows, from the title Phoenix gives its window (js/cinder/stores.js, C.pageTitle). The chat pane
// says which channel is open (ui/ui_inject.cpp), but Friends, a forum and the shop have none: there the channel before
// stayed the selected one. Linux reads Phoenix's own record instead (platform/linux/open_channel.cpp). SetWindowTextW is
// Windows' own, so this needs nothing from the symbol map. The title names channels and people: it is never logged.
#ifdef _WIN32
#include <windows.h>
#include <cwchar>
#include <mutex>
#include <string>
#include "MinHook.h"
#include "core/hook_batch.h"
#include "core/log.h"
#include "core/page_title.h"

void ui_inject_channel_again();   // ui/ui_inject.cpp

namespace {

using SetText = BOOL(WINAPI*)(HWND, LPCWSTR);
SetText g_set = nullptr;

std::mutex g_mu;   // all below
PageWindow g_window;
std::string g_title;
void (*g_listener)(const std::string&) = nullptr;

void note(HWND w, LPCWSTR text) {
    const std::wstring_view t(text, wcsnlen(text, 1024));
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_window.take(w, t, [](void* h) { return IsWindow((HWND)h) != FALSE; })) return;
    std::string s(WideCharToMultiByte(CP_UTF8, 0, t.data(), (int)t.size(), nullptr, 0, nullptr, nullptr), '\0');
    WideCharToMultiByte(CP_UTF8, 0, t.data(), (int)t.size(), s.data(), (int)s.size(), nullptr, nullptr);
    if (s == g_title) return;
    g_title = std::move(s);
    // Back from a page to the chat that was open before: its pane is the same one, and has to say so again.
    ui_inject_channel_again();
    if (g_listener) g_listener(g_title);
}

BOOL WINAPI hook_set_text(HWND w, LPCWSTR text) {
    const BOOL ok = g_set(w, text);
    const DWORD err = GetLastError();
    if (ok && text) note(w, text);
    SetLastError(err);
    return ok;
}

}  // namespace

void page_title_install() {
    HMODULE m = GetModuleHandleW(L"user32.dll");
    void* target = m ? (void*)GetProcAddress(m, "SetWindowTextW") : nullptr;
    MH_STATUS st = target ? MH_CreateHook(target, (void*)&hook_set_text, (void**)&g_set) : MH_ERROR_FUNCTION_NOT_FOUND;
    if (st == MH_OK) st = cinder_enable_hook(target, "SetWindowTextW");
    if (st != MH_OK) vp_log("page title: hook: %s, Friends doesn't count as leaving the channel", MH_StatusToString(st));
}

// fn(title, UTF-8) each time it changes, the one there is already at once. fn only queues work for the JS thread.
void page_title_listen(void (*fn)(const std::string&)) {
    std::lock_guard<std::mutex> lk(g_mu);
    g_listener = fn;
    if (fn && !g_title.empty()) fn(g_title);
}
#endif
