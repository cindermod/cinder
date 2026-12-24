// Phoenix's own toasts (the small popup at the bottom: "Copied", "Settings changed", errors), for
// Vencord's Toasts.show / showToast.
//
// Phoenix 2.0.101321 shows every toast through toast_show (0x82c6dc7, 7 direct callers and a
// wrapper with 236):
//     void toast_show(const Target* target, App* app, SmolStr* text, u8 kind)
// target is {u64 tag, u64 a, u64 b}; tag 0 means every app window (what the keychain warning at
// 0x63e3107 uses). The text SmolStr is moved into the toast (Phoenix frees it). kind: 0 message,
// 1 success (CircleCheck icon), 2 failure (CircleError), the same three as Vencord's toast types.
// It changes App without locking (it queues an effect on App+0x120), so it may only run on the UI
// thread. Cinder queues toasts from any thread and shows them from a detour on theme_current(App*)
// (0x9570d30), which Phoenix calls thousands of times per frame on the UI thread with the App.
#include "core/toast.h"
#include "core/smolstr.h"
#include "core/symbols.h"
#include "core/utf8_text.h"
#include "ui/native_page.h"
#ifdef __linux__
void modal_redraw_any();   // ui/modal.cpp
#endif
#include <windows.h>
#include "core/seh.h"
#include "MinHook.h"
#include <atomic>
#include <cstring>
#include <deque>
#include <mutex>
#include <string>

#include "core/log.h"
#include "core/hook_batch.h"

namespace {

using Show = void (*)(const uint64_t* target, void* app, void* text, uint8_t kind);
using Current = uint8_t* (*)(void* app);
Show g_show = nullptr;
Current g_current_orig = nullptr;

struct Item { std::string text; uint8_t kind; };
std::mutex g_mu;
std::deque<Item> g_queue;
std::atomic<bool> g_pending{false};
std::atomic<bool> g_draining{false};

bool show_one(void* app, Item& it) {
    uint8_t text[24];
    if (!cinder_smolstr_make(text, it.text.data(), it.text.size())) return false;
    uint64_t target[3] = {0, 0, 0};
    SEH_TRY {
        g_show(target, app, text, it.kind);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

void drain(void* app) {
    if (g_draining.exchange(true)) return;   // toast_show may call theme_current itself
    struct Done { ~Done() { g_draining = false; } } done;   // however this is left: toasts must not stay off
    std::deque<Item> items;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        items.swap(g_queue);
        g_pending = false;
    }
    for (Item& it : items) {
        if (!show_one(app, it)) vp_log("toast: could not show one (kind %d, %zu bytes)", it.kind, it.text.size());
        else vp_log("toast: shown (kind %d, %zu bytes)", it.kind, it.text.size());
    }
}

uint8_t* hook_current(void* app) {
    if (g_pending.load(std::memory_order_relaxed) && app) drain(app);
    return g_current_orig(app);
}

}  // namespace

bool toast_install(uint8_t* /*exe*/) {
    g_show = (Show)cinder_symbol_opt("toast_show");
    uint8_t* current = cinder_symbol_opt("theme_current");
    if (!g_show || !current) { vp_log("toast: toast_show/theme_current not found on this build, toasts are logged only"); return false; }
    if (!cinder_smolstr_can_make()) {
        g_show = nullptr;
        vp_log("toast: SmolStr::new not found on this build, toasts are logged only");
        return false;
    }
    MH_STATUS st = MH_CreateHook(current, (void*)&hook_current, (void**)&g_current_orig);
    if (st == MH_OK) st = cinder_enable_hook(current);
    vp_log("toast: hook %s", MH_StatusToString(st));
    if (st != MH_OK) g_show = nullptr;
    return st == MH_OK;
}

bool toast_available() { return g_show != nullptr; }

void toast_show(const std::string& text, int kind) {
    if (!g_show || text.empty()) return;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (g_queue.size() >= 16) g_queue.pop_front();
        g_queue.push_back({utf8_cut(text, 1000), (uint8_t)(kind < 0 || kind > 2 ? 0 : kind)});
        g_pending = true;
    }
    vp_log("toast: queued (kind %d, %zu bytes)", kind, text.size());
#ifdef __linux__
    modal_redraw_any();   // the UI thread renders (and so drains) on the next frame
#else
    native_page_request_redraw();   // the UI thread renders (and so drains) on the next frame
#endif
}
