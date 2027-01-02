// A theme's taskbar, badge and tray icons (ui/theme_icons.cpp), on Windows and without Discord: with windows of this
// test's own that nobody sees, and stand-ins for what goes to the taskbar and the tray. test/theme_icons_test.cmd
#include "ui/theme_icons.cpp"
#include <cstdarg>
#include <cstdio>

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)
void vp_log(const char*, ...) {}
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
extern "C" MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { return MH_OK; }
extern "C" const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
bool tray_state_hook() { return true; }
static std::shared_ptr<const Picture> g_home;
void theme_home_set(std::shared_ptr<const Picture> p) { g_home = std::move(p); }
static int g_asked = 0;
void taskbar_overlay_hook() { g_asked++; }
static void (*g_listener)(const theme_assets::Media&) = nullptr;
void themes_on_media(void (*fn)(const theme_assets::Media&)) { g_listener = fn; fn({}); }

// The colour in the middle of an icon, as 0xAARRGGBB, and its size.
static uint32_t middle(HICON icon, int* side = nullptr) {
    ICONINFO info{};
    if (!icon || !GetIconInfo(icon, &info)) return 0;
    BITMAP b{};
    uint32_t v = 0;
    if (info.hbmColor && GetObjectW(info.hbmColor, sizeof b, &b)) {
        BITMAPINFO want{};
        want.bmiHeader = {sizeof(BITMAPINFOHEADER), b.bmWidth, -b.bmHeight, 1, 32, BI_RGB};
        std::vector<uint32_t> px((size_t)b.bmWidth * b.bmHeight);
        HDC dc = GetDC(nullptr);
        if (GetDIBits(dc, info.hbmColor, 0, b.bmHeight, px.data(), &want, DIB_RGB_COLORS)) v = px[(size_t)b.bmHeight / 2 * b.bmWidth + b.bmWidth / 2];
        ReleaseDC(nullptr, dc);
        if (side) *side = b.bmWidth;
    }
    DeleteObject(info.hbmColor);
    DeleteObject(info.hbmMask);
    return v;
}
static Pic one(uint32_t argb) {
    auto p = std::make_shared<Picture>();
    p->w = p->h = 32;
    for (int i = 0; i < 32 * 32; i++) for (int s : {16, 8, 0, 24}) p->rgba.push_back((uint8_t)(argb >> s));
    return p;
}
constexpr uint32_t kOwn = 0xff00ff00, kClass = 0xffffff00, kTheme = 0xffff0000, kOther = 0xff0000ff;

static std::mutex g_seen_mu;
struct Seen { DWORD message; UINT id; uint32_t color; int side; };
static std::vector<Seen> g_tray_seen;
static std::vector<std::pair<HWND, uint32_t>> g_badge_seen;
static BOOL WINAPI fake_notify(DWORD m, PNOTIFYICONDATAW d) {
    Seen s{m, d->uID, 0, 0};
    if (d->uFlags & NIF_ICON) s.color = middle(d->hIcon, &s.side);
    std::lock_guard<std::mutex> lk(g_seen_mu);
    g_tray_seen.push_back(s);
    return TRUE;
}
static HRESULT STDMETHODCALLTYPE fake_overlay(ITaskbarList3*, HWND h, HICON i, LPCWSTR) {
    const uint32_t c = middle(i);
    std::lock_guard<std::mutex> lk(g_seen_mu);
    g_badge_seen.push_back({h, c});
    return S_OK;
}
static uint32_t tray_now() { std::lock_guard<std::mutex> lk(g_seen_mu); return g_tray_seen.empty() ? 0 : g_tray_seen.back().color; }
static uint32_t badge_now() { std::lock_guard<std::mutex> lk(g_seen_mu); return g_badge_seen.empty() ? 1 : g_badge_seen.back().second; }
static uint32_t window_icon(HWND h, int which) { return middle((HICON)SendMessageW(h, WM_GETICON, which, 0)); }

// Runs this thread's messages (its windows are asked from the icons' thread) until it is so, for 5 s at most.
template <class F> static bool soon(F&& f) {
    for (int i = 0; i < 500; i++) {
        MSG m;
        while (PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE)) DispatchMessageW(&m);
        if (f()) return true;
        Sleep(10);
    }
    return false;
}
// A window that takes its next icon, but answers only after Cinder has stopped waiting for that
static HWND g_slow = nullptr;
static LRESULT CALLBACK answers(HWND h, UINT m, WPARAM w, LPARAM l) {
    if (m == WM_SETICON && h == g_slow) { g_slow = nullptr; Sleep(1500); }
    return DefWindowProcW(h, m, w, l);
}
static HWND window(const wchar_t* cls, HICON icon = nullptr) {
    WNDCLASSW c{};
    c.hIcon = icon;
    c.lpfnWndProc = answers;
    c.hInstance = GetModuleHandleW(nullptr);
    c.lpszClassName = cls;
    RegisterClassW(&c);
    return CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, cls, L"", WS_POPUP, -32000, -32000, 8, 8, nullptr, nullptr, c.hInstance, nullptr);
}

int main() {
    g_notify_orig = &fake_notify;
    CHECK(*theme_icons_note(true, true, false) && !*theme_icons_note(true, false, true));
    // Discord's window has no icon of its own, only its class has one
    const Icon own = make_icon(*one(kOwn), 32), own_small = make_icon(*one(kOwn), 20), of_class = make_icon(*one(kClass), 32);
    HWND first = window(L"Zed::Window", of_class.h), other = window(L"Something else");
    CHECK(middle(own.h) == kOwn);
    SendMessageW(first, WM_SETICON, ICON_BIG, (LPARAM)own.h);
    SendMessageW(other, WM_SETICON, ICON_BIG, (LPARAM)own.h);
    theme_icons_install();
    CHECK(g_listener && !g_thread);             // no theme with an icon: no thread

    auto discord_tray = [&](DWORD message, UINT id, int state) {
        if (state >= 0) theme_icons_tray_state(state);
        NOTIFYICONDATAW d{};
        d.cbSize = sizeof d, d.hWnd = first, d.uID = id, d.uFlags = NIF_ICON, d.hIcon = own_small.h;
        notify_hook(message, &d);
    };
    discord_tray(NIM_ADD, 7, 0);
    CHECK(tray_now() == kOwn);
    theme_icons_overlay(nullptr, first, own_small.h, L"3", false, &fake_overlay);
    CHECK(badge_now() == kOwn);

    theme_assets::Media m;
    m.icons[theme_assets::TASKBAR] = m.icons[theme_assets::TRAY] = m.icons[theme_assets::BADGE] = one(kTheme);
    m.icons[theme_assets::TRAY_MUTED] = one(kOther);
    g_listener(m);
    CHECK(soon([&] { return window_icon(first, ICON_BIG) == kTheme && window_icon(first, ICON_SMALL) == kTheme && tray_now() == kTheme; }));
    CHECK(soon([&] { return badge_now() == kTheme; }) && g_asked == 1);
    { std::lock_guard<std::mutex> lk(g_seen_mu); CHECK(g_tray_seen.back().message == NIM_MODIFY && g_tray_seen.back().id == 7 && g_tray_seen.back().side == 20); }
    CHECK(window_icon(other, ICON_BIG) == kOwn);            // only Discord's windows

    HWND second = window(L"Zed::Window");                   // one that comes later
    ShowWindow(second, SW_SHOWNOACTIVATE);
    CHECK(soon([&] { return window_icon(second, ICON_BIG) == kTheme; }));
    DestroyWindow(second);

    discord_tray(NIM_MODIFY, 7, 1);
    CHECK(tray_now() == kOwn);                              // unread: this theme has nothing for it
    discord_tray(NIM_MODIFY, 7, 4);
    CHECK(tray_now() == kOther);
    discord_tray(NIM_MODIFY, 7, 5);
    CHECK(tray_now() == kOther);                            // deafened is muted, too
    discord_tray(NIM_MODIFY, 7, 3);
    CHECK(tray_now() == kOwn);                              // speaking, and no picture for a call
    discord_tray(NIM_ADD, 99, -1);
    CHECK(tray_now() == kOwn);                              // another icon of this process, after no tray picture was loaded
    HWND cinder = window(L"CinderNotify");
    NOTIFYICONDATAW d{};
    d.cbSize = sizeof d, d.hWnd = cinder, d.uFlags = NIF_ICON, d.hIcon = own_small.h;
    theme_icons_tray_state(4);
    notify_hook(NIM_ADD, &d);
    CHECK(tray_now() == kOwn);                              // Cinder's own notification
    discord_tray(NIM_MODIFY, 7, 0);
    CHECK(tray_now() == kTheme);
    discord_tray(NIM_DELETE, 7, -1);                        // Explorer was restarted: the same icon again, no picture loaded
    discord_tray(NIM_ADD, 7, -1);
    CHECK(tray_now() == kTheme);
    discord_tray(NIM_ADD, 99, -1);
    CHECK(tray_now() == kOwn);                              // still not another icon of this process
    discord_tray(NIM_MODIFY, 7, -1);
    CHECK(tray_now() == kTheme);

    // NoSystemBadge hides the badge: the theme's doesn't come either, and a change of theme doesn't bring one.
    theme_icons_overlay(nullptr, first, own_small.h, L"4", true, &fake_overlay);
    CHECK(badge_now() == 0);
    g_listener(m);
    soon([] { return false; } );
    CHECK(badge_now() == 0);
    theme_icons_overlay(nullptr, first, own_small.h, L"4", false, &fake_overlay);
    CHECK(badge_now() == kTheme);

    // Off: Discord's own are back, without Discord doing anything.
    CHECK(!g_home);
    { theme_assets::Media home; home.icons[theme_assets::HOME] = one(kTheme); const DWORD before = g_thread; g_listener(home); CHECK(g_home == home.icons[theme_assets::HOME] && g_thread == before); }
    g_listener({});
    CHECK(soon([&] { return window_icon(first, ICON_BIG) == kOwn && window_icon(first, ICON_SMALL) == kClass && tray_now() == kOwn && badge_now() == kOwn; }));
    CHECK(window_icon(other, ICON_BIG) == kOwn);
    // A window without an icon: never none at all, which the taskbar wouldn't show. Off and on again, and with two windows.
    HWND bare = window(L"Zed::Window");
    ShowWindow(bare, SW_SHOWNOACTIVATE);
    for (int i = 0; i < 3; i++) {
        g_listener(m);
        CHECK(soon([&] { return window_icon(bare, ICON_BIG) == kTheme && window_icon(bare, ICON_SMALL) == kTheme && window_icon(first, ICON_BIG) == kTheme; }));
        g_listener({});
        CHECK(soon([&] { return window_icon(bare, ICON_BIG) == kClass && window_icon(bare, ICON_SMALL) == kClass && window_icon(first, ICON_BIG) == kOwn; }));
    }
    DestroyWindow(bare);
    // A new window that doesn't answer for a while, as Discord's when it starts: the icon comes as soon as it does.
    g_listener(m);
    HWND busy = window(L"Zed::Window");
    ShowWindow(busy, SW_SHOWNOACTIVATE);
    Sleep(2500);
    CHECK(soon([&] { return window_icon(busy, ICON_BIG) == kTheme && window_icon(busy, ICON_SMALL) == kTheme; }));
    g_listener({});
    Sleep(2500);
    CHECK(soon([&] { return window_icon(busy, ICON_BIG) == kClass && window_icon(busy, ICON_SMALL) == kClass; }));
    DestroyWindow(busy);
    // One that answers too late has taken the theme's icon: that is never kept as Discord's own.
    HWND late = window(L"Zed::Window");
    SendMessageW(late, WM_SETICON, ICON_SMALL, (LPARAM)own.h);
    g_slow = late;                             // (the small one is sent first)
    ShowWindow(late, SW_SHOWNOACTIVATE);
    g_listener(m);
    CHECK(soon([&] { return !g_slow && window_icon(late, ICON_BIG) == kTheme && window_icon(late, ICON_SMALL) == kTheme && g_late.empty(); }));
    g_listener({});
    CHECK(soon([&] { return window_icon(late, ICON_BIG) == kClass && window_icon(late, ICON_SMALL) == kOwn; }));
    DestroyWindow(late);
    // An icon that Discord sets while a theme is on is the one that comes back.
    g_listener(m);
    CHECK(soon([&] { return window_icon(first, ICON_BIG) == kTheme; }));
    const Icon newer = make_icon(*one(kOther), 32);
    SendMessageW(first, WM_SETICON, ICON_BIG, (LPARAM)newer.h);
    g_listener(m);
    CHECK(soon([&] { return window_icon(first, ICON_BIG) == kTheme; }));
    g_listener({});
    CHECK(soon([&] { return window_icon(first, ICON_BIG) == kOther; }));
    // The badge goes when Discord takes it away, and no theme brings it back.
    theme_icons_overlay(nullptr, first, nullptr, nullptr, false, &fake_overlay);
    size_t before;
    { std::lock_guard<std::mutex> lk(g_seen_mu); before = g_badge_seen.size(); }
    g_listener(m);
    CHECK(soon([&] { return window_icon(first, ICON_BIG) == kTheme; }));
    { std::lock_guard<std::mutex> lk(g_seen_mu); CHECK(g_badge_seen.size() == before); }

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
