// Hover tooltips for what Cinder paints into Phoenix's UI: an icon inside text (core/inline_icons.cpp)
// whose plugin put it in a Tooltip (PlatformIndicators' "Desktop" in the member list). For now the
// member list and DM rows' decorators only (js/cinder.js iconOf). Hit-testing is by position only:
// a popup over the icon does not hide its bubble.
//
// Phoenix's own tooltips (leyline) are hosted by the element they belong to: one is attached to a
// Div with an element id while it is built (the message time's "game-message-tip"), and nothing in
// them takes a place on screen. An icon in text has no element of its own, so these tooltips are
// Cinder's, drawn as the JS Tooltip draws its bubble (js/@webpack/common.js: same colours and size).
//
//   cinder_tooltip_region(bounds, tip): from paint, each icon with a tooltip as it is drawn, in
//     window pixels. Kept until a wheel scrolls (and at most kRegions).
//   The host: the account panel (ui/ui_inject.cpp), always on screen in the main window, wrapped the
//     way its context menu is (native_page_wrap_bottom: an overlay over it, absolute, inset 0). The
//     overlay gets a mouse-move listener (ui/click_actions.cpp), which gpui calls for every move in
//     the window with the overlay's hitbox: where the mouse is and where the host is.
//   On a move, the region under the mouse (the last one drawn there) is the target. When it changes
//     (enter, leave, another icon) Phoenix redraws everything (app_refresh_windows, at most once per
//     kMinGapMs). The bubble is shown only once the target has been drawn again since it was chosen
//     (that redraw draws it), so a region left over from an earlier frame never shows one: at most
//     it costs a redraw. Then the host's next render puts the bubble in the overlay: a zero-size box
//     at the icon's top centre (relative to the host) holding a deferred layer, so it is painted
//     over everything and centred on the icon.
//   Hidden: on a wheel (the regions go too), when the mouse leaves the icon, when Phoenix's window is
//     no longer in front or the mouse left it (checked every kWatchMs while one is shown), and when
//     its icon is gone: while one is shown everything is redrawn every kVerifyMs, and an icon that
//     redraw did not draw again (its row moved, its plugin stopped) loses its bubble and its region.
//
// What can't be checked before it runs: the hitbox's bounds at +8 ({x, y, w, h} after the HitboxId)
// and the mouse-move event's position at +0 (as the mouse-down event's, ui/click_actions.cpp). Each
// move checks them against what is known: the host is exactly as tall as it was made, and while
// gpui says its hitbox is hovered the mouse is inside it. After kMaxMismatch misses tooltips turn off
// for the session (logged once).
#include "ui/tooltip.h"

#ifdef _WIN32
#include <windows.h>
#include "core/seh.h"
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>
#include "json.hpp"
#include "core/log.h"
#include "core/symbols.h"
#include "ui/native_page.h"

bool click_actions_add_move(uint8_t* div, void (*handler)(const uint8_t* ev, const uint8_t* hitbox, int hovered, void* window, void* app));

namespace {

struct Region {
    float b[4];
    std::string tip;
    const void* window;   // the gpui Window it was drawn in
    ULONGLONG seen;       // when it was last drawn
};
constexpr size_t kRegions = 1024;
// kSettleMs: how long a full redraw is given before what it did not draw counts as gone.
constexpr ULONGLONG kMinGapMs = 50, kWatchMs = 200, kSettleMs = 400, kVerifyMs = 1000;
constexpr int kMaxMismatch = 3;
constexpr size_t kEvPosition = 0x00, kHitboxBounds = 0x08;
// The bubble, as the JS Tooltip's: #111214 on #dbdee1, 14px, weight 500, radius 4, 7/12 padding,
// 32 tall, 8 above the icon. Centred in a row kTipRow wide (so its text keeps to one line).
constexpr float kTipH = 32, kTipGap = 8, kTipRow = 600;

using RefreshFn = void (*)(void* app);
RefreshFn g_refresh = nullptr;

std::mutex g_mu;                 // the UI thread is the only user; held where state is read or changed
std::vector<Region> g_regions;   // drawn since the last wheel, newest last
bool g_target_set = false, g_confirmed = false;
Region g_target;                 // its `seen`: when it was last drawn
ULONGLONG g_verify_at = 0;       // while one is shown: when everything was last redrawn to check it
float g_host[2] = {}, g_host_h = 0;
bool g_host_known = false;
std::atomic<bool> g_any{false};   // a region was ever drawn: the host is wrapped from then on
std::atomic<bool> g_off{false};
int g_mismatch = 0;
bool g_inited = false;
void* g_app = nullptr;
ULONGLONG g_last_refresh = 0;
UINT_PTR g_refresh_timer = 0, g_watch_timer = 0;
HHOOK g_hook = nullptr;

bool same(const Region& a, const Region& b) {
    for (int i = 0; i < 4; i++) if (std::fabs(a.b[i] - b.b[i]) > 0.5f) return false;
    return a.window == b.window && a.tip == b.tip;
}
bool inside(const float* b, const float* p, float slack) {
    return p[0] >= b[0] - slack && p[0] < b[0] + b[2] + slack && p[1] >= b[1] - slack && p[1] < b[1] + b[3] + slack;
}

void CALLBACK refresh_timer(HWND, UINT, UINT_PTR id, DWORD);
// Redraws everything (bypassing Phoenix's cached views), at most once per kMinGapMs. `now`: from a
// gpui event (its update flushes the request); else later, from a timer, with a frame request so
// gpui runs an update that does.
void refresh(void* app, bool now) {
    if (!g_refresh) return;
    if (app) g_app = app;
    ULONGLONG t = GetTickCount64();
    if (now && app && !g_refresh_timer && t - g_last_refresh >= kMinGapMs) {
        g_last_refresh = t;
        g_refresh(app);
        return;
    }
    if (!g_refresh_timer) {
        ULONGLONG wait = t - g_last_refresh >= kMinGapMs ? USER_TIMER_MINIMUM : kMinGapMs - (t - g_last_refresh);
        g_refresh_timer = SetTimer(nullptr, 0, (UINT)std::max<ULONGLONG>(wait, USER_TIMER_MINIMUM), &refresh_timer);
    }
}
void CALLBACK refresh_timer(HWND, UINT, UINT_PTR id, DWORD) {
    KillTimer(nullptr, id);
    if (id == g_refresh_timer) g_refresh_timer = 0;
    g_last_refresh = GetTickCount64();
    if (g_app && g_refresh) g_refresh(g_app);
    native_page_request_redraw();
}

// A window of Phoenix's is in front, with the mouse inside it. Sends no messages (safe while gpui
// draws or handles an event).
bool window_ok() {
    HWND h = GetForegroundWindow();
    DWORD pid = 0;
    wchar_t cls[32];
    POINT p;
    RECT r;
    if (!h || !GetWindowThreadProcessId(h, &pid) || pid != GetCurrentProcessId()) return false;
    if (!GetClassNameW(h, cls, 32) || wcscmp(cls, L"Zed::Window") != 0) return false;
    return GetCursorPos(&p) && GetWindowRect(h, &r) && PtInRect(&r, p);
}

void hide_locked(bool regions) {
    if (regions) g_regions.clear();
    if (!g_target_set) return;
    g_target_set = g_confirmed = false;
    refresh(nullptr, false);
}

// While one is shown: hidden when Phoenix is no longer in front or the mouse left its window, and
// when its icon was not drawn again by the last full redraw (the row moved, the plugin stopped...).
// Then everything is redrawn again to check it (every kVerifyMs). Regions that redraw missed go.
void CALLBACK watch_timer(HWND, UINT, UINT_PTR id, DWORD) {
    std::lock_guard<std::mutex> lk(g_mu);
    ULONGLONG t = GetTickCount64();
    bool checked = g_target_set && g_confirmed && g_verify_at && t - g_verify_at >= kSettleMs;   // that redraw is done
    bool stale = checked && g_target.seen < g_verify_at;
    if (checked) {
        ULONGLONG at = g_verify_at;
        g_regions.erase(std::remove_if(g_regions.begin(), g_regions.end(), [at](const Region& r) { return r.seen < at; }), g_regions.end());
    }
    if (g_target_set && g_confirmed && !stale && window_ok()) {
        if (!g_verify_at || t - g_verify_at >= kVerifyMs) {
            g_verify_at = t;
            refresh(nullptr, false);
        }
        return;
    }
    KillTimer(nullptr, id);
    if (id == g_watch_timer) g_watch_timer = 0;
    g_verify_at = 0;
    hide_locked(false);
}

// Wheels on Phoenix's UI thread: what was drawn moves, so the bubble and the regions go.
LRESULT CALLBACK msg_hook(int code, WPARAM wp, LPARAM lp) {
    if (code == HC_ACTION && wp == PM_REMOVE) {
        UINT m = ((const MSG*)lp)->message;
        if (m == WM_MOUSEWHEEL || m == WM_MOUSEHWHEEL || m == 0x024E /* WM_POINTERWHEEL */ || m == 0x024F /* WM_POINTERHWHEEL */) {
            std::lock_guard<std::mutex> lk(g_mu);
            hide_locked(true);
        }
    }
    return CallNextHookEx(g_hook, code, wp, lp);
}

void turn_off(const char* why) {
    if (g_off.exchange(true)) return;
    vp_log("tooltips: %s; hover tooltips are off", why);
    g_target_set = g_confirmed = false;
    g_regions.clear();
    refresh(nullptr, false);
}

bool read_move(const uint8_t* ev, const uint8_t* hitbox, float* pos, float* hb) {
    SEH_TRY {
        memcpy(pos, ev + kEvPosition, 8);
        memcpy(hb, hitbox + kHitboxBounds, 16);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

bool target_changed(const float* pos, const float* hb, int hovered, const void* window);
void on_move(const uint8_t* ev, const uint8_t* hitbox, int hovered, void* window, void* app) {
    if (g_off.load(std::memory_order_relaxed)) return;
    float pos[2], hb[4];
    if (!read_move(ev, hitbox, pos, hb)) return;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!target_changed(pos, hb, hovered, window)) return;
    }
    refresh(app, true);   // outside the lock: gpui may draw from it
}

// Under g_mu: checks the move, keeps where the host is and picks the target. True when it changed.
bool target_changed(const float* pos, const float* hb, int hovered, const void* window) {
    bool sane = std::isfinite(pos[0]) && std::isfinite(pos[1]) && std::isfinite(hb[0]) && std::isfinite(hb[1]) &&
                std::fabs(hb[3] - g_host_h) <= 0.5f && hb[2] > 0 && hb[2] < 100000 && (hovered != 1 || inside(hb, pos, 1));
    if (!sane) {
        if (++g_mismatch <= kMaxMismatch)
            vp_log("tooltips: unexpected move (mouse %.1f,%.1f, host %.1f,%.1f %.1fx%.1f, want height %.1f, hovered %d)",
                   pos[0], pos[1], hb[0], hb[1], hb[2], hb[3], g_host_h, hovered);
        if (g_mismatch >= kMaxMismatch) turn_off("the hitbox or the mouse position is not where expected");
        return false;
    }
    g_host[0] = hb[0];
    g_host[1] = hb[1];
    g_host_known = true;
    const Region* hit = nullptr;
    for (size_t i = g_regions.size(); i-- > 0;) if (g_regions[i].window == window && inside(g_regions[i].b, pos, 0)) { hit = &g_regions[i]; break; }
    bool changed = hit ? !g_target_set || !same(*hit, g_target) : g_target_set;
    if (!changed) return false;
    if (hit) {
        g_target = *hit;
        g_target_set = true;
    } else {
        g_target_set = false;
    }
    g_confirmed = false;   // shown once it is drawn again
    g_verify_at = 0;
    return true;
}

void host_decorate(uint8_t* div, void*) {
    if (!click_actions_add_move(div, &on_move)) {
        std::lock_guard<std::mutex> lk(g_mu);
        turn_off("no mouse-move listeners on this build");
        return;
    }
    nlohmann::json node;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_target_set || !g_confirmed || !g_host_known || g_off) return;
        if (!window_ok()) { hide_locked(false); return; }
        if (!g_watch_timer) {
            g_verify_at = 0;   // the first tick redraws everything to check it
            g_watch_timer = SetTimer(nullptr, 0, (UINT)kWatchMs, &watch_timer);
        }
        float left = g_target.b[0] + g_target.b[2] / 2 - g_host[0] - kTipRow / 2, top = g_target.b[1] - g_host[1];
        nlohmann::json bubble = {
            {"st", {{"bg", 0x111214ffu}, {"color", 0xdbdee1ffu}, {"size", 14}, {"weight", 500}, {"radius", 4},
                    {"p", {7, 12, 7, 12}}, {"h", kTipH}, {"m", {-(kTipH + kTipGap), 0, 0, 0}}}},
            {"c", nlohmann::json::array({{{"t", "text"}, {"s", g_target.tip}}})},
        };
        nlohmann::json layer = {{"dir", "row"}, {"st", {{"justify", 4}, {"w", kTipRow}, {"h", 0}, {"layer", 1000}}},
                                {"c", nlohmann::json::array({bubble})}};
        node = {{"st", {{"pos", 1}, {"inset", {top, nullptr, nullptr, left}}, {"w", kTipRow}, {"h", 0}}},
                {"c", nlohmann::json::array({layer})}};
    }
    alignas(16) uint8_t any[0x40] = {};
    if (native_tree_build(node, any, nullptr)) native_div_append(div, any);
}

// Once, on Phoenix's UI thread: what redraws everything, and the wheel hook.
bool init() {
    if (g_inited) return g_refresh != nullptr;
    g_inited = true;
    g_refresh = (RefreshFn)cinder_symbol_opt("app_refresh_windows");
    if (!g_refresh) {
        std::lock_guard<std::mutex> lk(g_mu);
        turn_off("app_refresh_windows not found on this build");
        return false;
    }
    g_hook = SetWindowsHookExW(WH_GETMESSAGE, &msg_hook, nullptr, GetCurrentThreadId());
    vp_log("tooltips: on (hosted by the account panel)%s", g_hook ? "" : ", no wheel hook");
    return true;
}

}  // namespace

void cinder_tooltip_region(const float bounds[4], const std::string& tip, const void* window, void* app) {
    if (tip.empty() || g_off.load(std::memory_order_relaxed)) return;
    if (!g_any.exchange(true, std::memory_order_relaxed)) {
        // The first: the host (wrapped from now on) renders again to get its listener.
        if (!init()) return;
        refresh(app, true);
    }
    Region r;
    memcpy(r.b, bounds, sizeof r.b);
    r.tip = tip;
    r.window = window;
    r.seen = GetTickCount64();
    bool confirmed = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        for (size_t i = 0; i < g_regions.size(); i++)
            if (same(g_regions[i], r)) { g_regions.erase(g_regions.begin() + i); break; }
        if (g_regions.size() >= kRegions) g_regions.erase(g_regions.begin(), g_regions.begin() + kRegions / 2);
        g_regions.push_back(r);
        if (g_target_set && same(r, g_target)) {
            g_target.seen = r.seen;
            if (!g_confirmed) confirmed = g_confirmed = true;   // drawn again since it was chosen: shown
        }
    }
    if (confirmed) refresh(app, true);   // from paint: applied when this update ends, the host shows it
}

bool tooltip_host(void* sret, float height) {
    if (!sret || g_off.load(std::memory_order_relaxed) || !g_any.load(std::memory_order_relaxed) || !native_page_ready())
        return false;
    if (!init()) return false;
    g_host_h = height;
    return native_page_wrap_bottom(sret, height, &host_decorate, nullptr);
}

#else
void cinder_tooltip_region(const float*, const std::string&, const void*, void*) {}
bool tooltip_host(void*, float) { return false; }
#endif
