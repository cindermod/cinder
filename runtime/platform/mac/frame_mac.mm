// Frames on request, macOS: the counterpart of the Windows runtime's 0x405 post (ui/native_page.cpp
// redraw_one), which makes GPUI's window draw now even when nothing in it is dirty.
//
// GPUI's Window::new gives the platform window a request-frame closure (`on_request_frame`); the
// display link's step and the view's displayLayer: call it once per frame with RequestFrameOptions.
// It draws when the window is dirty or the options' force_render byte is set (Discord's fork also
// remembers that byte while the App is borrowed and draws on the next call). The closure's call_mut
// is hooked (symbol window_request_frame; byte offset field request_frame_force, both from
// patcher/mac_ui_symbols.py): while a redraw is wanted, the next few calls get force_render set.
// The draw then runs Cinder's own drains (toasts in theme_current, notices in shown_notice_get,
// plugin slots in their site hooks) inside a normal App update.
//
// If frames do not come on their own after a request (the display link is not running: the window
// is hidden or, in tests, the session is not on screen), the GPUI view's layer is marked as needing
// display, which makes AppKit call displayLayer: (the same path as a resize), until the forced
// frames are used.
#include "core/symbols.h"
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#include <dispatch/dispatch.h>
#include <atomic>
#include <cstdint>
#include <functional>

void vp_log(const char* fmt, ...);

namespace {
using Frame = void (*)(void* env, uint8_t* options);
Frame g_orig = nullptr;
int64_t g_force_off = -1;
std::atomic<int> g_force{0};            // frames still to force
std::atomic<long> g_ticks{0}, g_forced{0}, g_kicks{0};
std::atomic<bool> g_kick_queued{false};

// Forced frames per request: the first one runs the drains (a toast or notice made inside a draw
// does not mark the window dirty again), the next ones show what they created.
constexpr int kForceFrames = 3;

void hook_frame(void* env, uint8_t* options) {
    g_ticks.fetch_add(1, std::memory_order_relaxed);
    int n = g_force.load(std::memory_order_relaxed);
    while (n > 0 && !g_force.compare_exchange_weak(n, n - 1, std::memory_order_relaxed)) {}
    if (n > 0 && options) {
        // The options are the caller's argument, moved into this call: set the byte in place.
        options[g_force_off] = 1;
        long k = g_forced.fetch_add(1, std::memory_order_relaxed) + 1;
        if (k <= 3) vp_log("frame: forced a draw (#%ld)", k);
    }
    g_orig(env, options);
}

NSView* gpui_view(NSView* v) {
    if ([v respondsToSelector:@selector(displayLayer:)]) return v;
    for (NSView* c in v.subviews)
        if (NSView* r = gpui_view(c)) return r;
    return nil;
}

// Main queue, every 50 ms while forced frames are left (at most kMaxChecks times per request).
// Frames coming on their own (the display link runs): nothing to do. Otherwise ask AppKit to
// display GPUI's layer in every visible window, which calls displayLayer: for one frame.
constexpr int kMaxChecks = 8;
long g_check_ticks = 0;
int g_checks = 0;

void check(void*) {
    long t = g_ticks.load();
    bool flowing = t - g_check_ticks >= 2;
    g_check_ticks = t;
    if (g_force.load() <= 0 || ++g_checks > kMaxChecks) {
        g_kick_queued = false;
        return;
    }
    if (!flowing) {
        int n = 0;
        for (NSWindow* w in NSApp.windows) {
            if (!w.visible) continue;
            NSView* v = gpui_view(w.contentView);
            if (!v || !v.layer) continue;
            [v.layer setNeedsDisplay];
            n++;
        }
        long k = g_kicks.fetch_add(1) + 1;
        if (k <= 3) vp_log("frame: no frames coming, asked %d window(s) to display (#%ld)", n, k);
    }
    dispatch_after_f(dispatch_time(DISPATCH_TIME_NOW, 50 * NSEC_PER_MSEC), dispatch_get_main_queue(), nullptr, &check);
}

void start_checks(void*) {
    g_checks = 0;
    g_check_ticks = g_ticks.load();
    dispatch_after_f(dispatch_time(DISPATCH_TIME_NOW, 50 * NSEC_PER_MSEC), dispatch_get_main_queue(), nullptr, &check);
}
}  // namespace

bool frame_mac_install() {
    g_force_off = cinder_field("request_frame_force", kNoField);
    if (!cinder_symbol_opt("window_request_frame") || g_force_off < 0 || g_force_off >= 0x18) {
        vp_log("frame: window_request_frame/request_frame_force not found on this build, redraws wait for Phoenix's next frame");
        return false;
    }
    if (!cinder_hook("window_request_frame", (void*)&hook_frame, (void**)&g_orig)) {
        g_orig = nullptr;
        return false;
    }
    vp_log("frame: ready (force byte +%#llx)", (unsigned long long)g_force_off);
    return true;
}

bool frame_mac_ready() { return g_orig != nullptr; }

// From any thread: the next frames of every window draw in full.
void frame_mac_request() {
    if (!g_orig) return;
    g_force = kForceFrames;
    if (g_kick_queued.exchange(true)) return;
    dispatch_async_f(dispatch_get_main_queue(), nullptr, &start_checks);
}

void frame_mac_stats(long* ticks, long* forced, long* kicks) {
    *ticks = g_ticks;
    *forced = g_forced;
    *kicks = g_kicks;
}
