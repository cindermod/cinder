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
#include "ui/native_page.h"
#include <windows.h>
#include "core/seh.h"
#include "MinHook.h"
#include <atomic>
#include <cstring>
#include <deque>
#include <mutex>
#include <string>

extern void vp_log(const char* fmt, ...);

namespace {

struct Fn { const char* name; uint32_t rva; uint8_t head[16]; };
const Fn kShow = {"toast_show", 0x82c6dc7, {0x41,0x56,0x56,0x57,0x53,0x48,0x81,0xec,0xb8,0x00,0x00,0x00,0x44,0x89,0xcb,0x48}};
const Fn kCurrent = {"theme_current", 0x9570d30, {0x56,0x57,0x53,0x48,0x81,0xec,0x80,0x00,0x00,0x00,0x48,0x89,0xce,0xe8,0x0e,0x52}};

using Show = void (*)(const uint64_t* target, void* app, void* text, uint8_t kind);
using Current = uint8_t* (*)(void* app);
Show g_show = nullptr;
Current g_current_orig = nullptr;

struct Item { std::string text; uint8_t kind; };
std::mutex g_mu;
std::deque<Item> g_queue;
std::atomic<bool> g_pending{false};
std::atomic<bool> g_draining{false};

uint8_t* resolve(const Fn& f, uint8_t* exe) {
    uint8_t* p = cinder_symbol_opt(f.name);
    if (!p && memcmp(exe + f.rva, f.head, sizeof f.head) == 0) p = exe + f.rva;
    return p;
}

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
    std::deque<Item> items;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        items.swap(g_queue);
        g_pending = false;
    }
    for (Item& it : items)
        if (!show_one(app, it)) vp_log("toast: could not show \"%.40s\"", it.text.c_str());
    g_draining = false;
}

uint8_t* hook_current(void* app) {
    if (g_pending.load(std::memory_order_relaxed) && app) drain(app);
    return g_current_orig(app);
}

}  // namespace

bool toast_install(uint8_t* exe) {
    g_show = (Show)resolve(kShow, exe);
    uint8_t* current = resolve(kCurrent, exe);
    if (!g_show || !current) { vp_log("toast: toast_show/theme_current not found on this build, toasts are logged only"); return false; }
    MH_STATUS st = MH_CreateHook(current, (void*)&hook_current, (void**)&g_current_orig);
    if (st == MH_OK) st = MH_EnableHook(current);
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
        g_queue.push_back({text.substr(0, 1000), (uint8_t)(kind < 0 || kind > 2 ? 0 : kind)});
        g_pending = true;
    }
    native_page_request_redraw();   // the UI thread renders (and so drains) on the next frame
}
