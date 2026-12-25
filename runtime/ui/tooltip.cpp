// Hover tooltips for what Cinder paints into Phoenix's UI: an icon inside text (core/inline_icons.cpp)
// whose plugin put it in a Tooltip (PlatformIndicators' "Desktop" in the member list). For now the
// member list and DM rows' decorators only (js/cinder.js iconOf). Hit-testing is by position only;
// while one of Phoenix's user, channel, group DM or server context menus is open (its builder ran
// since the last click or key: tooltip_note_menu) none is shown. Popouts and modals are not known.
//
// Phoenix's own tooltips (leyline) are hosted by the element they belong to: one is attached to a
// Div with an element id while it is built (the message time's "game-message-tip"), and nothing in
// them takes a place on screen. An icon in text has no element of its own, so these tooltips are
// Cinder's, drawn as the JS Tooltip draws its bubble (js/@webpack/common.js: same colours and size).
//
//   cinder_tooltip_region(bounds, tip): from paint, each icon with a tooltip as it is drawn, in
//     window pixels, with when it was drawn.
//   The host: the server list's Home button (ui/ui_inject.cpp's rail_item site), always on screen
//     in the main window. It stays where it is, in the flow (native_page_wrap_marker: a plain column
//     around it, as its serverlist-above slot has), with a marker over its top left: absolute,
//     kHostSize square, taking no place. The marker gets a mouse-move listener (ui/click_actions.cpp),
//     which gpui calls for every move in the window with the marker's hitbox: where the mouse is
//     and where the host is. It listens in the capture phase: in the bubble phase an element drawn
//     after the host (the DM list, the member list) can stop the move before it gets there. (Until 2.0.101989 the host was the account panel; there it became an
//     absolutely placed frame region that a wrap moves.)
//   On a move, the region under the mouse (the last one drawn there) is the target. Showing it costs
//     one full redraw (app_refresh_windows: Phoenix's cached views render again, the host puts the
//     bubble in its overlay, a zero-size box at the icon's top centre holding a deferred layer), and
//     hiding it one more. A leave followed by an enter within kLeaveMs is one redraw, and so is
//     moving from one icon straight onto another. The first show waits for the mouse to rest
//     kDwellMs (a sweep across the list costs nothing); once one was shown, the next shows at once
//     for kWarmMs.
//   A region drawn before the last click, key, wheel or button release may be stale (Phoenix's
//     cached views don't paint again until something changes, so a region stays where its icon
//     was; a drag paints positions it then leaves): its first redraw is a check, and only if that
//     redraw draws it again is it shown (one redraw more). One drawn after the last input is where
//     it was drawn: shown at once. Every full redraw also expires what it did not draw: kSettleMs
//     after it, the regions older than it go. A redraw that drew no icon at all expires nothing:
//     its views stayed cached (2.0.101989's DM rows don't paint again for app_refresh_windows), so
//     their icons are still where they were drawn.
//   Hidden: when the mouse leaves the icon, on a wheel (the regions go too), a click or key, when
//     Phoenix's window is no longer in front or the mouse left it (checked every kWatchMs while one
//     is shown, without redrawing), and when its row is drawn again with other icons but not its own.
//
// Linux: the same, with what stands in for Win32's part.
//   Timers run from the frame hook (ui/modal.cpp), which wakes Phoenix for them; on Wayland it can't, so
//     there they run with its next frame or mouse move.
//   No input hook: a press comes from a second listener on the marker. A wheel, a key and a drag are not
//     seen, so every region counts as stale and each show is checked first, and a shown bubble also goes
//     when its list was drawn again without its icon (a scroll).
//     Regions don't expire after a redraw (live, icons still on screen had lost theirs that way); one
//     whose check fails goes.
//   No question where the mouse is: it left the window when no move came for kRestMs, or the window
//     lost the focus. An unfocused window's icons show their text too, as Phoenix's own do.
//
// What can't be checked before it runs: the hitbox's bounds at +8 ({x, y, w, h} after the HitboxId)
// and the mouse-move event's position at +0 (as the mouse-down event's, ui/click_actions.cpp). Each
// move checks them against what is known: the marker is exactly the size it was made, and while
// gpui says its hitbox is hovered the mouse is inside it (bounds and content mask swapped would fail
// the height check: the mask is the server list's or the window's). After kMaxMismatch misses in the
// session tooltips turn off (logged once).
#include "ui/tooltip.h"

#if defined(_WIN32) || defined(__linux__)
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
#include "ui/ui_inject.h"

bool click_actions_add_move(uint8_t* div, void (*handler)(const uint8_t* ev, const uint8_t* hitbox, int hovered, void* window, void* app));

#ifdef __linux__
#include "platform/linux/os.h"
bool click_actions_add_any_press(uint8_t* div, void (*handler)());
void modal_wake_in(unsigned ms);   // ui/modal.cpp
bool modal_frames();
#endif

namespace {

#ifdef __linux__
constexpr UINT USER_TIMER_MINIMUM = 10;
constexpr ULONGLONG kRestMs = 10000;
// SetTimer and KillTimer for this file (they hide platform/linux's, which do nothing): repeating, on the UI thread.
using TimerFn = void (*)(HWND, UINT, UINT_PTR id, DWORD);
struct Timer { UINT_PTR id; UINT ms; ULONGLONG at; TimerFn fn; };
std::mutex g_timer_mu;
std::vector<Timer> g_timers;
std::atomic<int> g_timer_count{0};
UINT_PTR SetTimer(std::nullptr_t, int, UINT ms, TimerFn fn) {
    static UINT_PTR last = 0;
    std::lock_guard<std::mutex> lk(g_timer_mu);
    g_timers.push_back({++last, ms, GetTickCount64() + ms, fn});
    g_timer_count = (int)g_timers.size();
    modal_wake_in(ms);
    return last;
}
void KillTimer(std::nullptr_t, UINT_PTR id) {
    std::lock_guard<std::mutex> lk(g_timer_mu);
    g_timers.erase(std::remove_if(g_timers.begin(), g_timers.end(), [id](const Timer& t) { return t.id == id; }), g_timers.end());
    g_timer_count = (int)g_timers.size();
}
void run_timers() {
    if (!g_timer_count.load(std::memory_order_relaxed)) return;
    std::vector<Timer> due;
    {
        std::lock_guard<std::mutex> lk(g_timer_mu);
        const ULONGLONG now = GetTickCount64();
        for (Timer& t : g_timers)
            if (now >= t.at) { due.push_back(t); t.at = now + t.ms; }
    }
    for (const Timer& t : due) t.fn(nullptr, 0, t.id, 0);
    std::lock_guard<std::mutex> lk(g_timer_mu);   // the others, and a repeating one, need a frame of their own
    const ULONGLONG now = GetTickCount64();
    ULONGLONG next = 0;
    for (const Timer& t : g_timers)
        if (!next || t.at < next) next = t.at;
    if (next) modal_wake_in(next > now ? (unsigned)(next - now) : 1);
}
#endif

struct Region {
    float b[4];
    std::string tip;
    const void* window;   // the gpui Window it was drawn in
    ULONGLONG seen;       // when it was last drawn
};
constexpr size_t kRegions = 1024;
// kSettleMs: how long a full redraw is given before what it did not draw counts as gone.
constexpr ULONGLONG kMinGapMs = 50, kWatchMs = 200, kSettleMs = 400, kDwellMs = 250, kWarmMs = 600, kLeaveMs = 100;
constexpr int kMaxMismatch = 3;
constexpr size_t kEvPosition = 0x00, kHitboxBounds = 0x08;
// The bubble, as the JS Tooltip's: #111214 on #dbdee1, 14px, weight 500, radius 4, 7/12 padding,
// 32 tall, 8 above the icon. Centred in a row kTipRow wide (so its text keeps to one line).
constexpr float kTipH = 32, kTipGap = 8, kTipRow = 600;
// The host's marker: small and fixed, so nothing it is over changes.
constexpr float kHostSize = 4;

using RefreshFn = void (*)(void* app);
RefreshFn g_refresh = nullptr;

// The target's state. WAIT: the mouse rests on it (kDwellMs). CHECK: a full redraw was asked to see
// whether it is still drawn. SHOWN: the host puts its bubble in. IDLE: nothing to do (a menu is
// open, or the check found it gone).
enum class State { NONE, WAIT, CHECK, SHOWN, IDLE };

// Everything runs on Phoenix's UI thread (paint, listeners, the hook and the thread timers); g_mu
// only keeps that true if a caller from elsewhere is ever added.
std::mutex g_mu;
std::vector<Region> g_regions;   // newest last
bool g_target_set = false;
Region g_target;                 // its `seen`: when it was last drawn
State g_state = State::NONE;
ULONGLONG g_asked_at = 0;        // CHECK / SHOWN: when its redraw was asked for
ULONGLONG g_dirty_at = 0;        // the last click, key or resize: what was drawn before may have moved
ULONGLONG g_warm_until = 0;      // after a bubble the mouse rested for: the next shows without waiting
bool g_rested = false;           // the shown bubble is one the mouse rested for (not shown warm)
ULONGLONG g_expire_at = 0;       // a full redraw whose undrawn regions are still to go (0: none)
ULONGLONG g_last_region_at = 0;  // when any region was last drawn: a redraw that drew none kept its views cached
bool g_row_other = false;        // SHOWN: its row was drawn again since, with other icons but not this one
std::atomic<bool> g_menu_open{false};
float g_host[2] = {}, g_host_h = 0;
bool g_host_known = false;
std::atomic<bool> g_any{false};   // a region was ever drawn: the host is wrapped from then on
std::atomic<bool> g_off{false};
std::atomic<bool> g_no_listener{false};
int g_mismatch = 0;
bool g_inited = false;
// For the log (a few lines, once): the first regions, host renders and moves, and a host that
// stopped being built (Home scrolled out of a server list that only builds what is visible).
int g_log_regions = 0, g_log_hosts = 0, g_log_moves = 0;
// What a hover went through (the target, its show or check, the bubble's renders, why it went):
// the first kLogSteps steps of the session, so a hover that shows nothing says where it stopped.
int g_log_steps = 0, g_log_bubbles = 0;
bool g_log_other_window = false;
constexpr int kLogSteps = 16, kLogBubbles = 3;
#define TIP_STEP(...) do { if (g_log_steps < kLogSteps) { g_log_steps++; vp_log("tooltips: " __VA_ARGS__); } } while (0)
std::atomic<uint64_t> g_skipped{0};   // server list items built that are not Home
ULONGLONG g_host_at = 0, g_no_host_logged_at = 0;
constexpr int kLogFirst = 2;
constexpr ULONGLONG kNoHostLogMs = 60000;
void* g_app = nullptr;
ULONGLONG g_last_refresh = 0;
UINT_PTR g_refresh_timer = 0, g_watch_timer = 0, g_dwell_timer = 0;
#ifdef _WIN32
HHOOK g_hook = nullptr;
#else
ULONGLONG g_moved_at = 0;        // the last move
ULONGLONG g_list_at = 0;         // when another icon of the shown one's list was last drawn
bool g_focused = false;          // SHOWN: the window had the focus
#endif

bool same(const Region& a, const Region& b) {
    for (int i = 0; i < 4; i++) if (std::fabs(a.b[i] - b.b[i]) > 0.5f) return false;
    return a.window == b.window && a.tip == b.tip;
}
bool inside(const float* b, const float* p, float slack) {
    return p[0] >= b[0] - slack && p[0] < b[0] + b[2] + slack && p[1] >= b[1] - slack && p[1] < b[1] + b[3] + slack;
}

void CALLBACK watch_timer(HWND, UINT, UINT_PTR id, DWORD);
void ensure_watch() {
    if (!g_watch_timer) g_watch_timer = SetTimer(nullptr, 0, (UINT)kWatchMs, &watch_timer);
}

// A full redraw (Phoenix's cached views render again): only pushes the request, which the next
// update applies. Its undrawn regions expire kSettleMs later (watch_timer).
void issue(void* app) {
    ULONGLONG t = GetTickCount64();
    g_last_refresh = t;
    g_expire_at = t;
    g_refresh(app);
    ensure_watch();
}

void CALLBACK refresh_timer(HWND, UINT, UINT_PTR id, DWORD);
// Redraws everything, at most once per kMinGapMs. delay 0 with `app` (from a gpui event or paint,
// whose update applies it): now. Else from a timer (with a frame request so gpui runs an update), at
// least `delay` later; a redraw already waiting covers this one.
void refresh(void* app, ULONGLONG delay) {
    if (!g_refresh) return;
    if (app) g_app = app;
    ULONGLONG t = GetTickCount64(), since = t - g_last_refresh;
    if (!delay && app && !g_refresh_timer && since >= kMinGapMs) {
        issue(app);
        return;
    }
    if (!g_refresh_timer) {
        ULONGLONG wait = std::max<ULONGLONG>(delay, since >= kMinGapMs ? 0 : kMinGapMs - since);
        g_refresh_timer = SetTimer(nullptr, 0, (UINT)std::max<ULONGLONG>(wait, USER_TIMER_MINIMUM), &refresh_timer);
    }
}
void CALLBACK refresh_timer(HWND, UINT, UINT_PTR id, DWORD) {
    KillTimer(nullptr, id);
    if (id == g_refresh_timer) g_refresh_timer = 0;
    if (!g_app || !g_refresh) return;
    issue(g_app);
    native_page_request_redraw();
}

#ifdef __linux__
bool window_ok() { return GetTickCount64() - g_moved_at < kRestMs && (!g_focused || os_app_focused()); }
#else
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
#endif

void stop_dwell() {
    if (g_dwell_timer) KillTimer(nullptr, g_dwell_timer);
    g_dwell_timer = 0;
}

// Under g_mu: forgets the target. True when its bubble was showing (a redraw takes it away).
bool drop_target() {
    bool shown = g_state == State::SHOWN;
    // Warm only after a bubble the mouse rested for: a sweep from it does not redraw per icon.
    if (shown && g_rested) g_warm_until = GetTickCount64() + kWarmMs;
    stop_dwell();
    g_target_set = false;
    g_state = State::NONE;
    return shown;
}

// Under g_mu: the target is to be shown. A region drawn after the last click, key, wheel or
// release is where it was drawn, so it is shown with this redraw (and hidden by watch_timer if its
// row is drawn again without it). Any other is checked first: shown by the redraw after
// the one that draws it. True when a redraw is wanted.
bool start_show(bool rested) {
    stop_dwell();
    g_rested = rested;
    if (g_menu_open.load(std::memory_order_relaxed)) {
        TIP_STEP("not shown: a context menu is open");
        g_state = State::IDLE;
        return false;
    }
#ifdef __linux__
    g_dirty_at = GetTickCount64();   // a wheel or a drag since may have moved it
    g_focused = os_app_focused();
#endif
    g_state = g_target.seen > g_dirty_at ? State::SHOWN : State::CHECK;
    g_asked_at = GetTickCount64();
    g_row_other = false;
    TIP_STEP("%s (drawn %llu ms ago, the last click, key or release %llu ms ago)",
             g_state == State::SHOWN ? "show: the next redraw puts the bubble in" : "check: a redraw first, to see the icon is still drawn",
             (unsigned long long)(g_asked_at - g_target.seen), (unsigned long long)(g_asked_at - g_dirty_at));
    ensure_watch();
    return true;
}

void CALLBACK dwell_timer(HWND, UINT, UINT_PTR id, DWORD) {
    KillTimer(nullptr, id);
    bool want = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (id != g_dwell_timer) return;
        g_dwell_timer = 0;
        if (g_target_set && g_state == State::WAIT) want = start_show(true);
    }
    if (want) refresh(nullptr, 0);
}

// Every kWatchMs while there is something to watch: the regions a full redraw did not draw go once
// it has settled; a check that did not see its icon drops it; a shown bubble goes when Phoenix is
// no longer in front, the mouse left its window, a menu opened, or the redraw that showed it did not
// draw its icon. Never redraws to check.
void CALLBACK watch_timer(HWND, UINT, UINT_PTR id, DWORD) {
    bool hide = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        ULONGLONG t = GetTickCount64();
        // A redraw that drew no icon at all kept its views cached: what they drew stays.
        if (g_expire_at && t - g_expire_at >= kSettleMs && g_last_region_at < g_expire_at) g_expire_at = 0;
        if (g_expire_at && t - g_expire_at >= kSettleMs) {
#ifdef _WIN32
            ULONGLONG at = g_expire_at;
            g_regions.erase(std::remove_if(g_regions.begin(), g_regions.end(), [at](const Region& r) { return r.seen < at; }), g_regions.end());
#endif
            g_expire_at = 0;
        }
        if (g_target_set && g_state == State::CHECK && t - g_asked_at >= kSettleMs) {   // not drawn: gone
            TIP_STEP("not shown: the redraw did not draw the icon again (%zu region(s) left)", g_regions.size());
            g_state = State::IDLE;
#ifdef __linux__
            g_regions.erase(std::remove_if(g_regions.begin(), g_regions.end(), [](const Region& r) { return same(r, g_target); }), g_regions.end());
#endif
        }
        if (g_target_set && g_state == State::SHOWN) {
            bool win = window_ok(), menu = g_menu_open.load(std::memory_order_relaxed);
            // Its icon gone: its row was drawn again since, without it. A redraw that left the row
            // cached (2.0.101989's DM rows) or drew only other views' icons says nothing about it.
            bool gone = t - g_asked_at >= kSettleMs && g_target.seen < g_asked_at && g_row_other;
#ifdef __linux__
            gone = gone || g_list_at > g_target.seen + kMinGapMs;   // its list was drawn without it: scrolled
#endif
            bool moved = g_dirty_at > g_asked_at;   // a click or key since: what it points at may have moved
            if (!win || menu || gone || moved) {
                TIP_STEP("hidden: %s", !win ? "Phoenix's window is not in front or the mouse left it"
                                       : menu ? "a context menu opened" : moved ? "a click or key"
                                       : "its row was drawn again without its icon");
                hide = drop_target();
            }
        }
        bool busy = g_expire_at || (g_target_set && (g_state == State::CHECK || g_state == State::SHOWN));
        if (!busy) {
            KillTimer(nullptr, id);
            if (id == g_watch_timer) g_watch_timer = 0;
        }
    }
    if (hide) refresh(nullptr, 0);
}

#ifdef __linux__
// A press, of any button and anywhere in the window: as msg_hook's.
void on_press() {
    std::lock_guard<std::mutex> lk(g_mu);
    g_dirty_at = GetTickCount64();
    g_menu_open.store(false, std::memory_order_relaxed);
}
#else
// Phoenix's UI thread's input: a wheel moves what was drawn (the bubble and the regions go); a
// click, key or resize may (what was drawn before is checked before it is shown), and closes a menu
// (Escape, a click elsewhere; a right-click opens the next one, which its builder reports).
LRESULT CALLBACK msg_hook(int code, WPARAM wp, LPARAM lp) {
    if (code == HC_ACTION && wp == PM_REMOVE) {
        UINT m = ((const MSG*)lp)->message;
        bool wheel = m == WM_MOUSEWHEEL || m == WM_MOUSEHWHEEL || m == 0x024E /* WM_POINTERWHEEL */ || m == 0x024F /* WM_POINTERHWHEEL */;
        bool input = m == WM_LBUTTONDOWN || m == WM_RBUTTONDOWN || m == WM_MBUTTONDOWN || m == WM_XBUTTONDOWN ||
                     m == WM_NCLBUTTONDOWN || m == 0x0246 /* WM_POINTERDOWN */ || m == WM_KEYDOWN || m == WM_SYSKEYDOWN;
        // A release ends a drag (a scrollbar, a resize): what it moved was painted until then.
        bool release = m == WM_LBUTTONUP || m == WM_RBUTTONUP || m == WM_MBUTTONUP || m == WM_NCLBUTTONUP || m == 0x0247 /* WM_POINTERUP */;
        if (wheel || input || release) {
            bool hide = false;
            {
                std::lock_guard<std::mutex> lk(g_mu);
                g_dirty_at = GetTickCount64();
                if (input) g_menu_open.store(false, std::memory_order_relaxed);
                if (wheel) {
                    g_regions.clear();
                    if (g_target_set) hide = drop_target();
                }
            }
            if (hide) refresh(nullptr, 0);
        }
    }
    return CallNextHookEx(g_hook, code, wp, lp);
}
#endif

// Under g_mu.
void turn_off(const char* why) {
    if (g_off.exchange(true)) return;
    vp_log("tooltips: %s; hover tooltips are off", why);
    bool shown = g_target_set && drop_target();
    g_regions.clear();
    if (shown) refresh(nullptr, 0);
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

// What a move asks for: nothing, a redraw now, or one kLeaveMs later (a bubble left: an enter
// before then shares it).
enum class Redraw { NONE, NOW, LATER };
Redraw target_changed(const float* pos, const float* hb, int hovered, const void* window);
void on_move(const uint8_t* ev, const uint8_t* hitbox, int hovered, void* window, void* app) {
    if (g_off.load(std::memory_order_relaxed)) return;
    float pos[2], hb[4];
    if (!read_move(ev, hitbox, pos, hb)) return;
#ifdef __linux__
    run_timers();
    g_moved_at = GetTickCount64();
#endif
    Redraw r;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (g_log_moves < kLogFirst)
            vp_log("tooltips: move %d: mouse %.1f,%.1f, host %.1f,%.1f %.1fx%.1f, hovered %d, %zu region(s)", ++g_log_moves,
                   pos[0], pos[1], hb[0], hb[1], hb[2], hb[3], hovered, g_regions.size());
        r = target_changed(pos, hb, hovered, window);
    }
    if (r != Redraw::NONE) refresh(app, r == Redraw::NOW ? 0 : kLeaveMs);   // outside the lock
}

// Under g_mu: checks the move, keeps where the host is and picks the target.
Redraw target_changed(const float* pos, const float* hb, int hovered, const void* window) {
    bool sane = std::isfinite(pos[0]) && std::isfinite(pos[1]) && std::isfinite(hb[0]) && std::isfinite(hb[1]) &&
                std::fabs(hb[3] - g_host_h) <= 0.5f && std::fabs(hb[2] - kHostSize) <= 0.5f && (hovered != 1 || inside(hb, pos, 1));
    if (!sane) {
        if (++g_mismatch <= kMaxMismatch)
            vp_log("tooltips: unexpected move %d of %d before they turn off (mouse %.1f,%.1f, host %.1f,%.1f %.1fx%.1f, want height %.1f, hovered %d)",
                   g_mismatch, kMaxMismatch, pos[0], pos[1], hb[0], hb[1], hb[2], hb[3], g_host_h, hovered);
        if (g_mismatch >= kMaxMismatch) turn_off("the hitbox or the mouse position is not where expected");
        return Redraw::NONE;
    }
    g_host[0] = hb[0];
    g_host[1] = hb[1];
    g_host_known = true;
    const Region* hit = nullptr;
    for (size_t i = g_regions.size(); i-- > 0;) if (g_regions[i].window == window && inside(g_regions[i].b, pos, 0)) { hit = &g_regions[i]; break; }
    if (!hit && !g_log_other_window)
        for (const Region& g : g_regions)
            if (inside(g.b, pos, 0)) {
                g_log_other_window = true;
                vp_log("tooltips: the mouse is over a region drawn in another window (%p, this move's %p); not shown", g.window, window);
                break;
            }
    bool changed = hit ? !g_target_set || !same(*hit, g_target) : g_target_set;
    if (!changed) return Redraw::NONE;
    bool was_shown = g_target_set && drop_target();
    if (!hit) return was_shown ? Redraw::LATER : Redraw::NONE;
    g_target = *hit;
    g_target_set = true;
    TIP_STEP("target: the icon at %.1f,%.1f %.1fx%.1f (mouse %.1f,%.1f)%s", hit->b[0], hit->b[1], hit->b[2], hit->b[3], pos[0], pos[1],
             was_shown || GetTickCount64() < g_warm_until ? ", right after another bubble" : ", waiting for the mouse to rest");
    if (was_shown || GetTickCount64() < g_warm_until) {
        // Straight from one bubble to the next (or soon after one): shown with the redraw that
        // hides the other.
        if (start_show(false) || was_shown) return Redraw::NOW;
        return Redraw::NONE;
    }
    g_state = State::WAIT;
    g_dwell_timer = SetTimer(nullptr, 0, (UINT)kDwellMs, &dwell_timer);
    return Redraw::NONE;
}

// Inside the host's wrap (SEH-guarded, no lock held): the listener, and the bubble if one is shown.
void host_decorate(uint8_t* div, void* ctx) {
    if (!click_actions_add_move(div, &on_move)) {
        g_no_listener.store(true, std::memory_order_relaxed);
        return;
    }
#ifdef __linux__
    click_actions_add_any_press(div, &on_press);
#endif
    const nlohmann::json* node = (const nlohmann::json*)ctx;
    if (!node) return;
    alignas(16) uint8_t any[0x40] = {};
    if (native_tree_build(*node, any, nullptr)) native_div_append(div, any);
}

// 1 wrapped, 0 not (not ready), -1 the marker's style can't be set, -2 faulted.
int wrap_guarded(void* sret, const nlohmann::json* node) {
    SEH_TRY {
        return native_page_wrap_marker(sret, kHostSize, &host_decorate, (void*)node);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return -2;
    }
}

// Under g_mu: the bubble for the host's render, or null when none is shown.
bool bubble(nlohmann::json& node) {
    if (!g_target_set || g_state != State::SHOWN || !g_host_known || g_off) return false;
    if (!window_ok() || g_menu_open.load(std::memory_order_relaxed)) { drop_target(); return false; }   // this render hides it
    float left = g_target.b[0] + g_target.b[2] / 2 - g_host[0] - kTipRow / 2, top = g_target.b[1] - g_host[1];
    nlohmann::json b = {
        {"st", {{"bg", 0x111214ffu}, {"color", 0xdbdee1ffu}, {"size", 14}, {"weight", 500}, {"radius", 4},
                {"p", {7, 12, 7, 12}}, {"h", kTipH}, {"m", {-(kTipH + kTipGap), 0, 0, 0}}}},
        {"c", nlohmann::json::array({{{"t", "text"}, {"s", g_target.tip}}})},
    };
    nlohmann::json layer = {{"dir", "row"}, {"st", {{"justify", 4}, {"w", kTipRow}, {"h", 0}, {"layer", 1000}}},
                            {"c", nlohmann::json::array({b})}};
    node = {{"st", {{"pos", 1}, {"inset", {top, nullptr, nullptr, left}}, {"w", kTipRow}, {"h", 0}}},
            {"c", nlohmann::json::array({layer})}};
    return true;
}

// Once, on Phoenix's UI thread: what redraws everything, and the input hook.
bool init() {
    if (g_inited) return g_refresh != nullptr;
    g_inited = true;
    g_refresh = (RefreshFn)cinder_symbol_opt("app_refresh_windows");
    // No host on this build (the Home button's site not hooked): no region is kept either. Asked of
    // ui_inject, not the symbol map: a hooked function's first bytes no longer match its map entry.
    const char* missing = !g_refresh ? "app_refresh_windows not found on this build"
                          : !ui_inject_tip_host() ? "the server list's Home button (their host) not found on this build" : nullptr;
#ifdef __linux__
    if (!missing && !modal_frames()) missing = "no frame hook on this build, nothing would run their timers";
#endif
    if (missing) {
        g_refresh = nullptr;
        std::lock_guard<std::mutex> lk(g_mu);
        turn_off(missing);
        return false;
    }
#ifdef _WIN32
    g_hook = SetWindowsHookExW(WH_GETMESSAGE, &msg_hook, nullptr, GetCurrentThreadId());
    vp_log("tooltips: on (hosted by the server list's Home button)%s", g_hook ? "" : ", no input hook");
#else
    vp_log("tooltips: on (hosted by the server list's Home button)");
#endif
    return true;
}

}  // namespace

void cinder_tooltip_region(const float bounds[4], const std::string& tip, const void* window, void* app) {
    if (tip.empty() || g_off.load(std::memory_order_relaxed)) return;
    if (!g_any.exchange(true, std::memory_order_relaxed)) {
        // The first: the host (wrapped from now on) renders again to get its listener.
        if (!init()) return;
        refresh(app, 0);
    }
    Region r;
    memcpy(r.b, bounds, sizeof r.b);
    r.tip = tip;
    r.window = window;
    r.seen = GetTickCount64();
    bool show = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_last_region_at = r.seen;
        if (g_target_set && g_state == State::SHOWN && r.window == g_target.window && !same(r, g_target) &&
            std::fabs((r.b[1] + r.b[3] / 2) - (g_target.b[1] + g_target.b[3] / 2)) < g_target.b[3] / 2)
            g_row_other = true;
#ifdef __linux__
        if (g_target_set && r.window == g_target.window && !same(r, g_target) && std::fabs(r.b[0] - g_target.b[0]) < 200) g_list_at = r.seen;
#endif
        if (g_log_regions < kLogFirst)
            vp_log("tooltips: region %d: %.1f,%.1f %.1fx%.1f, %zu byte(s) of text", ++g_log_regions, r.b[0], r.b[1], r.b[2], r.b[3], tip.size());
        // Icons are drawn, but the last full redraw (which renders every cached view again) did not
        // build the host: no move reaches the tooltips. Logged at most once a minute.
        if (g_last_refresh > g_host_at && r.seen - g_last_refresh >= kSettleMs && r.seen - g_no_host_logged_at >= kNoHostLogMs) {
            g_no_host_logged_at = r.seen;
            vp_log("tooltips: icons are drawn but the last full redraw didn't build the server list's Home button "
                   "(their host; %llu other server list item(s) were built), so no tooltip can show; scrolled out of view?",
                   (unsigned long long)g_skipped.load(std::memory_order_relaxed));
        }
        for (size_t i = 0; i < g_regions.size(); i++)
            if (same(g_regions[i], r)) { g_regions.erase(g_regions.begin() + i); break; }
        if (g_regions.size() >= kRegions) g_regions.erase(g_regions.begin(), g_regions.begin() + kRegions / 2);
        g_regions.push_back(r);
        if (g_target_set && same(r, g_target)) {
            g_target.seen = r.seen;
            if (g_state == State::CHECK) {   // the check drew it: shown by the next redraw
                if (g_menu_open.load(std::memory_order_relaxed)) {
                    g_state = State::IDLE;
                } else {
                    TIP_STEP("check: the redraw drew the icon again, the next one puts the bubble in");
                    g_state = State::SHOWN;
                    g_asked_at = r.seen;
                    show = true;
                }
            }
        }
    }
    if (show) refresh(app, 0);   // from paint: applied when this update ends, the host shows it
}

bool tooltip_host(void* sret) {
    if (!sret || g_off.load(std::memory_order_relaxed) || !g_any.load(std::memory_order_relaxed) || !native_page_ready())
        return false;
    if (!init()) return false;
    if (!native_page_layers()) {
        // The bubble hangs off the marker inside the server list: without a layer it is clipped there.
        std::lock_guard<std::mutex> lk(g_mu);
        turn_off("no layers (gpui's deferred) on this build, the bubble would be clipped to the server list");
        return false;
    }
    nlohmann::json node;
    bool has = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_host_h = kHostSize;
        has = bubble(node);
    }
    int w = wrap_guarded(sret, has ? &node : nullptr);
    std::lock_guard<std::mutex> lk(g_mu);
    if (w > 0) g_host_at = GetTickCount64();
    if (g_log_hosts < kLogFirst && w != 0)
        vp_log("tooltips: host %d: the Home button %s%s", ++g_log_hosts, w > 0 ? "wrapped" : "not wrapped", has ? ", with the bubble" : "");
    else if (has && g_log_bubbles < kLogBubbles)   // the first bubbles, whenever they come
        vp_log("tooltips: bubble %d: the Home button %s, with the bubble at %.1f,%.1f from the host (host at %.1f,%.1f)", ++g_log_bubbles,
               w > 0 ? "wrapped" : "not wrapped", g_target.b[0] + g_target.b[2] / 2 - g_host[0], g_target.b[1] - g_host[1], g_host[0], g_host[1]);
    if (w == -2) turn_off("wrapping the server list's Home button faulted");
    else if (w == -1) turn_off("the host's marker can't be styled on this build");
    else if (g_no_listener.load(std::memory_order_relaxed)) turn_off("no mouse-move listeners on this build");
    return w > 0;
}

void tooltip_host_skipped() {
    if (g_any.load(std::memory_order_relaxed)) g_skipped.fetch_add(1, std::memory_order_relaxed);
}

#ifdef __linux__
void tooltip_frame() { run_timers(); }
#endif

void tooltip_note_menu() {
    if (g_any.load(std::memory_order_relaxed)) g_menu_open.store(true, std::memory_order_relaxed);
}

#else
void cinder_tooltip_region(const float*, const std::string&, const void*, void*) {}
bool tooltip_host(void*) { return false; }
void tooltip_host_skipped() {}
void tooltip_note_menu() {}
#endif
