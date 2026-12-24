// Phoenix's own toasts on macOS: the counterpart of core/toast.cpp (read that first). Same design:
// toasts are queued from any thread and shown on the UI thread from a detour on
// theme_current(App*), which Phoenix calls thousands of times per frame with the App.
//
// The arm64 side (docs/mac-ui-abi.md, "Toasts"): toast_show(x0 = target, x1 = App*, x2 = &SmolStr
// (moved), w3 = kind) and theme_current(x0 = App*) -> x0 are plain C-ABI calls; only SmolStr::new
// returns through x8 (platform/mac/smolstr_mac.cpp). Target {0, _, _} is every window, as Phoenix's
// own callers on this build pass it.
#include "core/smolstr.h"
#include "core/symbols.h"
#include "core/toast.h"
#include "core/utf8_text.h"
#include "platform/mac/guard_mac.h"
#include "ui/native_page.h"
#include <atomic>
#include <cstdint>
#include <deque>
#include <mutex>
#include <string>

#include "core/log.h"

namespace {
using Show = void (*)(const uint64_t* target, void* app, void* text, uint64_t kind);
using Current = uint8_t* (*)(void* app);
Show g_show = nullptr;
Current g_current_orig = nullptr;
std::atomic<bool> g_off{false};

struct Item { std::string text; uint8_t kind; };
std::mutex g_mu;
std::deque<Item> g_queue;
std::atomic<bool> g_pending{false};
std::atomic<bool> g_draining{false};

bool show_one(void* app, Item& it) {
    uint8_t text[24];
    if (!cinder_smolstr_make(text, it.text.data(), it.text.size())) return false;
    uint64_t target[3] = {0, 0, 0};
    return mac_guarded([&] { g_show(target, app, text, it.kind); });
}

void drain(void* app) {
    if (g_draining.exchange(true)) return;   // toast_show may call theme_current itself
    static thread_local bool armed = mac_guard_thread();
    (void)armed;
    std::deque<Item> items;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        items.swap(g_queue);
        g_pending = false;
    }
    for (Item& it : items) {
        if (show_one(app, it)) {
            static std::atomic<int> logged{0};
            if (logged.fetch_add(1) < 3) vp_log("toast: shown (%zu bytes)", it.text.size());
            continue;
        }
        vp_log("toast: could not show one (%zu bytes), toasts off", it.text.size());
        g_off = true;   // a fault leaves Phoenix's state unknown: stop calling into it
        break;
    }
    g_draining = false;
}

uint8_t* hook_current(void* app) {
    if (g_pending.load(std::memory_order_relaxed) && app && !g_off) drain(app);
    return g_current_orig(app);
}
}  // namespace

bool toast_install(uint8_t*) {
    g_show = (Show)cinder_symbol_opt("toast_show");
    if (!g_show || !cinder_symbol_opt("theme_current") || !cinder_symbol_opt("smolstr_new")) {
        g_show = nullptr;
        vp_log("toast: toast_show/theme_current/smolstr_new not found on this build, toasts off");
        return false;
    }
    if (!cinder_hook("theme_current", (void*)&hook_current, (void**)&g_current_orig)) {
        g_show = nullptr;
        return false;
    }
    vp_log("toast: ready");
    return true;
}

bool toast_available() { return g_show != nullptr && !g_off; }

// theme_current's original once hooked here (its own first bytes are then MinHook's jump, so
// cinder_symbol_opt no longer verifies it), nullptr otherwise. For ui_inject_mac.cpp.
void* toast_theme_current_orig() { return (void*)g_current_orig; }

void toast_show(const std::string& text, int kind) {
    if (!toast_available() || text.empty()) return;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (g_queue.size() >= 16) g_queue.pop_front();
        g_queue.push_back({utf8_cut(text, 1000), (uint8_t)(kind < 0 || kind > 2 ? 0 : kind)});
        g_pending = true;
    }
    // The UI thread drains on its next frame, which this forces (platform/mac/frame_mac.mm). On a
    // build without window_request_frame the toast waits for Phoenix's next frame (any input or
    // update).
    native_page_request_redraw();
}
