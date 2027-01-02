// A theme's taskbar, badge and tray icons: see theme_icons.h.
//
// Everything here is Windows' own, so it needs no function of Discord's from the map:
//   taskbar  WM_SETICON on Discord's windows (gpui's "Zed::Window"), the ones that are there and, by a window event of this
//            process, each new one. The icons a window had are given back when the theme goes off; for a window that had
//            none of its own, its class's: with none at all the taskbar keeps showing the theme's.
//   badge    ITaskbarList3::SetOverlayIcon, through NoSystemBadge's hook.
//   tray     Shell_NotifyIconW. Discord's NIM_ADD or NIM_MODIFY goes on with the theme's icon in it. Which state it stands
//            for (unread, muted, ...) says the loader of the tray's pictures, through NoSystemBadge's hook there; where a
//            Discord doesn't have that one, the tray stays Discord's.
// Copies of Discord's own badge and tray icon are kept, so turning a theme on or off shows at once.
//
// What is set from here is set by one thread of its own, made when a theme with such an icon is on for the first time. It
// waits for messages the rest of the time. No lock is held while Windows is called.
#include "ui/theme_icons.h"
#include "ui/theme_home.h"
#include "core/log.h"

#ifdef _WIN32
#include <shellapi.h>
#include <shobjidl.h>
#include <algorithm>
#include <atomic>
#include <cstring>
#include <map>
#include <set>
#include <mutex>
#include <string>
#include <vector>
#include "MinHook.h"
#include "core/hook_batch.h"
#include "core/symbols.h"
#include "ui/theme_assets.h"
#include "ui/themes.h"

bool tray_state_hook();                     // plugins/noSystemBadge/native.cpp
void taskbar_overlay_hook();

namespace {

using theme_assets::Picture;
using Pic = std::shared_ptr<const Picture>;
constexpr GUID kTaskbarList = {0x56fdf344, 0xfd6d, 0x11d0, {0x95, 0x8a, 0x00, 0x60, 0x97, 0xc9, 0xa0, 0x90}};
constexpr UINT kApply = WM_APP + 1;
constexpr int kTrayStates = 6;

// An icon that is destroyed with its holder.
struct Icon {
    HICON h = nullptr;
    Icon() = default;
    explicit Icon(HICON i) : h(i) {}
    Icon(Icon&& o) noexcept : h(o.h) { o.h = nullptr; }
    Icon& operator=(Icon&& o) noexcept { std::swap(h, o.h); return *this; }
    ~Icon() { if (h) DestroyIcon(h); }
};

Icon make_icon(const Picture& p, int side) {
    const std::vector<uint8_t> px = theme_assets::fitted(p, side, side, true);
    if (px.empty()) return {};
    BITMAPV5HEADER b{};
    b.bV5Size = sizeof b;
    b.bV5Width = side, b.bV5Height = -side;
    b.bV5Planes = 1, b.bV5BitCount = 32, b.bV5Compression = BI_BITFIELDS;
    b.bV5RedMask = 0xff0000, b.bV5GreenMask = 0xff00, b.bV5BlueMask = 0xff, b.bV5AlphaMask = 0xff000000;
    void* bits = nullptr;
    HDC dc = GetDC(nullptr);
    ICONINFO info{};
    info.fIcon = TRUE;
    info.hbmColor = CreateDIBSection(dc, (BITMAPINFO*)&b, DIB_RGB_COLORS, &bits, nullptr, 0);
    if (dc) ReleaseDC(nullptr, dc);
    const std::vector<uint8_t> none((size_t)((side + 15) / 16 * 2) * side);
    info.hbmMask = CreateBitmap(side, side, 1, 1, none.data());
    Icon icon;
    if (info.hbmColor && bits && info.hbmMask) {
        memcpy(bits, px.data(), px.size());
        icon.h = CreateIconIndirect(&info);
    }
    if (info.hbmColor) DeleteObject(info.hbmColor);
    if (info.hbmMask) DeleteObject(info.hbmMask);
    return icon;
}

// As large as the one of Discord's that it stands for.
int side_of(HICON icon, int fallback) {
    ICONINFO info{};
    if (!icon || !GetIconInfo(icon, &info)) return fallback;
    BITMAP b{};
    const bool ok = info.hbmColor && GetObjectW(info.hbmColor, sizeof b, &b) == sizeof b;
    if (info.hbmColor) DeleteObject(info.hbmColor);
    if (info.hbmMask) DeleteObject(info.hbmMask);
    return ok && b.bmWidth >= 8 && b.bmWidth <= 256 ? b.bmWidth : fallback;
}

std::mutex g_mu;                            // all of these
theme_assets::Media g_media;
std::atomic<uint32_t> g_gen{0};             // grows with every change of g_media
DWORD g_thread = 0;
struct Badge { Icon own; std::wstring text; bool hidden = false; };
std::map<HWND, Badge> g_badges;             // Discord's own, by window
struct Tray { HWND hwnd = nullptr; UINT id = 0; bool by_guid = false; GUID guid{}; Icon own; bool known = false, shown = false; };
Tray g_tray;
std::atomic<bool> g_tray_ok{false};         // both hooks for the tray could be made
int g_state = -1;
bool g_loaded = false;                      // a picture of the tray was loaded, and no icon was set since

Pic pick(theme_assets::Icon i) { return g_media.icons[i]; }
// Speaking is a call too, and deafened is also muted: without a picture of their own they show that one.
Pic tray_pick() {
    using namespace theme_assets;
    if (g_state < 0 || g_state >= kTrayStates) return nullptr;
    const auto i = (theme_assets::Icon)(TRAY + g_state);
    if (Pic p = pick(i)) return p;
    return i == TRAY_SPEAKING ? pick(TRAY_CALL) : i == TRAY_DEAFENED ? pick(TRAY_MUTED) : nullptr;
}

void wake() {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_thread) PostThreadMessageW(g_thread, kApply, 0, 0);
}

// ------------------------------------------------------------------ the tray

using NotifyFn = BOOL(WINAPI*)(DWORD, PNOTIFYICONDATAW);
NotifyFn g_notify_orig = nullptr;

bool ours(HWND h) {                         // Cinder's own notifications (core/notify.cpp)
    wchar_t cls[32] = {};
    return h && GetClassNameW(h, cls, 32) && wcscmp(cls, L"CinderNotify") == 0;
}
bool same_tray(const NOTIFYICONDATAW* d) {
    return g_tray.known && d->hWnd == g_tray.hwnd && d->uID == g_tray.id;
}

BOOL WINAPI notify_hook(DWORD message, PNOTIFYICONDATAW d) {
    constexpr DWORD kLeast = offsetof(NOTIFYICONDATAW, hIcon) + sizeof(HICON);
    if (!d || d->cbSize < kLeast || d->cbSize > sizeof(NOTIFYICONDATAW) || ours(d->hWnd)) return g_notify_orig(message, d);
    if (message == NIM_DELETE) {
        std::lock_guard<std::mutex> lk(g_mu);
        if (same_tray(d)) g_tray.shown = false;   // still known: after a restart of Explorer it comes back with no picture loaded
    }
    if ((message != NIM_ADD && message != NIM_MODIFY) || !(d->uFlags & NIF_ICON) || !d->hIcon) return g_notify_orig(message, d);
    Pic pic;
    const uint32_t gen = g_gen;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (g_loaded || same_tray(d)) {     // (not somebody else's icon in this process)
            g_loaded = false;
            g_tray.hwnd = d->hWnd, g_tray.id = d->uID, g_tray.known = g_tray.shown = true;
            g_tray.by_guid = (d->uFlags & NIF_GUID) && d->cbSize >= offsetof(NOTIFYICONDATAW, guidItem) + sizeof(GUID);
            if (g_tray.by_guid) g_tray.guid = d->guidItem;
            g_tray.own = Icon(CopyIcon(d->hIcon));
            pic = tray_pick();
        }
    }
    if (!pic) return g_notify_orig(message, d);
    const Icon icon = make_icon(*pic, side_of(d->hIcon, GetSystemMetrics(SM_CXSMICON)));
    if (!icon.h) return g_notify_orig(message, d);
    NOTIFYICONDATAW mine{};
    memcpy(&mine, d, d->cbSize);
    mine.hIcon = icon.h;
    const BOOL ok = g_notify_orig(message, &mine);
    if (gen != g_gen) wake();               // the theme was changed meanwhile: its thread has the last word
    return ok;
}

void apply_tray() {
    NOTIFYICONDATAW d{};
    d.cbSize = sizeof d;
    Icon own;
    Pic pic;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_tray.shown || !g_notify_orig) return;
        d.hWnd = g_tray.hwnd, d.uID = g_tray.id, d.uFlags = NIF_ICON;
        if (g_tray.by_guid) d.uFlags |= NIF_GUID, d.guidItem = g_tray.guid;
        own = Icon(CopyIcon(g_tray.own.h));
        pic = tray_pick();
    }
    const Icon icon = pic ? make_icon(*pic, side_of(own.h, GetSystemMetrics(SM_CXSMICON))) : Icon();
    d.hIcon = icon.h ? icon.h : own.h;
    if (d.hIcon) g_notify_orig(NIM_MODIFY, &d);
}

// ------------------------------------------------------------------ the badge

ThemeOverlayFn g_overlay_orig = nullptr;    // g_mu

void apply_badges(ITaskbarList3* tb) {
    struct Job { HWND h; Icon own; std::wstring text; };
    std::vector<Job> jobs;
    ThemeOverlayFn orig;
    Pic pic;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        std::erase_if(g_badges, [](const auto& b) { return !IsWindow(b.first); });
        for (const auto& [h, b] : g_badges) if (b.own.h && !b.hidden) jobs.push_back({h, Icon(CopyIcon(b.own.h)), b.text});
        orig = g_overlay_orig;
        pic = pick(theme_assets::BADGE);
    }
    if (!orig) return;
    for (const Job& j : jobs) {
        const Icon icon = pic ? make_icon(*pic, side_of(j.own.h, GetSystemMetrics(SM_CXSMICON))) : Icon();
        orig(tb, j.h, icon.h ? icon.h : j.own.h, j.text.c_str());
    }
}

// ------------------------------------------------------------------ the windows (all on the icons' thread)

struct Window {                             // ICON_SMALL, ICON_BIG
    HICON before[2] = {};
    Icon set[2];
    std::vector<Icon> late[2];              // sent, not answered in time: the window can have taken it, or take it still
    bool ours(HICON h, int i) const { return h && (h == set[i].h || std::ranges::any_of(late[i], [h](const Icon& l) { return l.h == h; })); }
};
std::map<HWND, Window> g_windows;
std::set<HWND> g_late;                      // didn't answer in time, as a new window while Discord starts: asked again
UINT_PTR g_late_timer = 0;

bool discord_window(HWND h) {
    DWORD pid = 0;
    wchar_t cls[32] = {};
    return GetWindowThreadProcessId(h, &pid) && pid == GetCurrentProcessId() && GetAncestor(h, GA_ROOT) == h && GetClassNameW(h, cls, 32) &&
           wcscmp(cls, L"Zed::Window") == 0;
}
bool send(HWND h, UINT m, WPARAM w, LPARAM l, HICON* answer) {
    DWORD_PTR r = 0;
    if (!SendMessageTimeoutW(h, m, w, l, SMTO_ABORTIFHUNG | SMTO_BLOCK, 1000, &r)) return false;
    *answer = (HICON)r;
    return true;
}

// The icon that stands for a window's own where it has none
HICON class_icon(HWND h, int big) {
    const HICON own = (HICON)GetClassLongPtrW(h, big ? GCLP_HICON : GCLP_HICONSM);
    return own ? own : (HICON)GetClassLongPtrW(h, big ? GCLP_HICONSM : GCLP_HICON);
}

// False if the window didn't answer: then it has to be asked again.
bool apply_window(HWND h, const Pic& pic) {
    auto it = g_windows.find(h);
    if (!pic && it == g_windows.end()) return true;
    HICON answer = nullptr;
    if (!send(h, WM_NULL, 0, 0, &answer)) return !IsWindow(h);
    bool done = true;
    Window& w = it == g_windows.end() ? g_windows[h] : it->second;
    for (int i = 0; i < 2; i++) {           // ICON_SMALL is 0, ICON_BIG is 1
        HICON now = nullptr;
        if (pic) {
            Icon icon = make_icon(*pic, GetSystemMetrics(i ? SM_CXICON : SM_CXSMICON));
            if (!icon.h) continue;
            // (asked first, because the answer to WM_SETICON can come too late)
            if (!w.set[i].h && w.late[i].empty()) { if (!send(h, WM_GETICON, i, 0, &now)) { done = false; continue; } w.before[i] = now; }
            if (!send(h, WM_SETICON, i, (LPARAM)icon.h, &now)) { w.late[i].push_back(std::move(icon)); done = false; continue; }
            if (!w.ours(now, i)) w.before[i] = now;       // Discord's own, also one that it set meanwhile
            w.set[i] = std::move(icon);     // (the one before goes with `icon`, when the window no longer has it)
            w.late[i].clear();              // (a window takes them in the order they were sent)
        } else if (w.set[i].h || !w.late[i].empty()) {
            if (!send(h, WM_GETICON, i, 0, &now)) done = false;
            else if (w.ours(now, i) && !send(h, WM_SETICON, i, (LPARAM)(w.before[i] ? w.before[i] : class_icon(h, i)), &now)) done = false;
        }
    }
    if (!pic && done) g_windows.erase(h);
    return done || !IsWindow(h);
}

Pic taskbar_pic() { std::lock_guard<std::mutex> lk(g_mu); return pick(theme_assets::TASKBAR); }

void CALLBACK late_windows(HWND, UINT, UINT_PTR, DWORD);
void apply_or_later(HWND h, const Pic& pic) {
    if (apply_window(h, pic)) g_late.erase(h);
    else g_late.insert(h);
    if (!g_late.empty() && !g_late_timer) g_late_timer = SetTimer(nullptr, 0, 500, &late_windows);
}
void CALLBACK late_windows(HWND, UINT, UINT_PTR, DWORD) {
    const Pic pic = taskbar_pic();
    for (HWND h : std::vector<HWND>(g_late.begin(), g_late.end())) apply_or_later(h, pic);
    if (g_late.empty() && g_late_timer) { KillTimer(nullptr, g_late_timer); g_late_timer = 0; }
}

void CALLBACK window_event(HWINEVENTHOOK, DWORD event, HWND h, LONG object, LONG child, DWORD, DWORD) {
    if (object != OBJID_WINDOW || child != CHILDID_SELF || !h) return;
    if (event == EVENT_OBJECT_DESTROY) { g_windows.erase(h); g_late.erase(h); return; }
    if (!g_windows.count(h) && discord_window(h)) if (const Pic pic = taskbar_pic()) apply_or_later(h, pic);
}

DWORD WINAPI icons_thread(void* ready) {
    MSG m;
    PeekMessageW(&m, nullptr, WM_USER, WM_USER, PM_NOREMOVE);       // makes the thread's message queue
    SetEvent((HANDLE)ready);
    const HRESULT init = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    ITaskbarList3* tb = nullptr;
    CoCreateInstance(kTaskbarList, nullptr, CLSCTX_INPROC_SERVER, __uuidof(ITaskbarList3), (void**)&tb);
    if (tb && FAILED(tb->HrInit())) { tb->Release(); tb = nullptr; }
    SetWinEventHook(EVENT_OBJECT_DESTROY, EVENT_OBJECT_SHOW, nullptr, &window_event, GetCurrentProcessId(), 0, WINEVENT_OUTOFCONTEXT);
    while (GetMessageW(&m, nullptr, 0, 0) > 0) {
        if (m.hwnd || m.message != kApply) { DispatchMessageW(&m); continue; }
        while (PeekMessageW(&m, (HWND)-1, kApply, kApply, PM_REMOVE)) {}       // several changes in a row: once
        const Pic pic = taskbar_pic();
        std::vector<HWND> all;
        EnumWindows([](HWND h, LPARAM to) -> BOOL { if (discord_window(h)) ((std::vector<HWND>*)to)->push_back(h); return TRUE; }, (LPARAM)&all);
        for (HWND h : all) apply_or_later(h, pic);
        apply_tray();
        if (tb) apply_badges(tb);
        vp_log("themes: icons: %s, %zu window%s", pic ? "taskbar from a theme" : "taskbar Discord's own", all.size(), all.size() == 1 ? "" : "s");
    }
    if (tb) tb->Release();
    if (SUCCEEDED(init)) CoUninitialize();
    return 0;
}

// The themes that are on have these now (any thread).
void media_changed(const theme_assets::Media& m) {
    theme_home_set(m.icons[theme_assets::HOME]);
    bool any = false, start = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        for (int i = theme_assets::TASKBAR; i <= theme_assets::TRAY_DEAFENED; i++) any = any || m.icons[i];
        g_media = m;
        g_gen++;
        if (!any && !g_thread) return;
        start = !g_thread;
        if (start) {
            HANDLE ready = CreateEventW(nullptr, TRUE, FALSE, nullptr);
            HANDLE t = ready ? CreateThread(nullptr, 0, &icons_thread, ready, 0, &g_thread) : nullptr;
            if (t) { WaitForSingleObject(ready, INFINITE); CloseHandle(t); }
            else g_thread = 0;
            if (ready) CloseHandle(ready);
        }
    }
    if (m.icons[theme_assets::BADGE]) taskbar_overlay_hook();
    wake();
}

}  // namespace

HRESULT theme_icons_overlay(ITaskbarList3* self, HWND hwnd, HICON icon, LPCWSTR description, bool hidden, ThemeOverlayFn orig) {
    Pic pic;
    const uint32_t gen = g_gen;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_overlay_orig = orig;
        if (icon) {
            Badge& b = g_badges[hwnd];
            b.own = Icon(CopyIcon(icon));
            b.text = description ? description : L"";
            b.hidden = hidden;
        } else g_badges.erase(hwnd);
        if (!hidden) pic = pick(theme_assets::BADGE);
    }
    if (!icon || hidden) return orig(self, hwnd, nullptr, icon ? nullptr : description);
    const Icon mine = pic ? make_icon(*pic, side_of(icon, GetSystemMetrics(SM_CXSMICON))) : Icon();
    const HRESULT r = orig(self, hwnd, mine.h ? mine.h : icon, description);
    if (gen != g_gen) wake();
    return r;
}

void theme_icons_tray_state(int state) {
    std::lock_guard<std::mutex> lk(g_mu);
    g_state = state >= 0 && state < kTrayStates ? state : -1;
    g_loaded = true;
}

void theme_icons_early() {
    if (!tray_state_hook()) { vp_log("themes: icons: the tray's state isn't known on this Discord, its icon stays"); return; }
    HMODULE shell = LoadLibraryW(L"shell32.dll");
    void* fn = shell ? (void*)GetProcAddress(shell, "Shell_NotifyIconW") : nullptr;
    MH_STATUS st = fn ? MH_CreateHook(fn, (void*)&notify_hook, (void**)&g_notify_orig) : MH_ERROR_FUNCTION_NOT_FOUND;
    if (st == MH_OK) st = cinder_enable_hook(fn, "Shell_NotifyIconW");
    g_tray_ok = st == MH_OK;
    vp_log("themes: icons: the tray: %s", MH_StatusToString(st));
}

void theme_icons_install() { themes_on_media(&media_changed); }

const char* theme_icons_note(bool, bool tray, bool) { return tray && !g_tray_ok ? "the tray icon can't be changed on this version of Discord" : ""; }

#endif   // (Linux: platform/linux/theme_tray.cpp)
