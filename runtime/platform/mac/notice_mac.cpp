// Vencord's notices in Phoenix's notice bar on macOS: the counterpart of core/notice.cpp (read that
// first; same design, same ShownNotice and MessageNotice layouts). The arm64 side, see
// docs/mac-ui-abi.md "Notices":
//   shown_notice_get(x0 = a, x1 = b, x2 = App*) -> Option<ShownNotice> 0x30 through x8; None has
//     -1 as its first word. Hooked with a C function returning a 0x30-byte struct, so the compiler
//     passes x8 through; the trampoline is jumped to with br, so LR is the caller's return address.
//   shown_notice_set(a, b, &ShownNotice moved, App*) and shown_notice_clear(&{1, a, b}, flag, App*)
//     are plain calls.
//   message_notice_new(id, id_len, colour, &String, &SmolStr label) -> MessageNotice 0x98 via x8.
//   shown_notice_dismiss(a, b, App*): what the Dismiss click closures branch to (Windows hooks the
//     closure, which on the mac is 16 bytes ending in a `b`).
// Strings are allocated with Phoenix's own __rust_alloc (rust_alloc in the map), so Phoenix can
// free them; String is {cap, ptr, len} here too.
#include "core/js.h"
#include "core/notice.h"
#include "core/smolstr.h"
#include "core/symbols.h"
#include "core/utf8_text.h"
#include "platform/mac/guard_mac.h"
#include "ui/native_page.h"
#include <atomic>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <mutex>
#include <string>

#include "core/log.h"

namespace {

struct RString { uint64_t cap; uint8_t* ptr; uint64_t len; };
struct ShownNotice { RString text; RString key; };
struct OptNotice { uint64_t w[6]; };          // Option<ShownNotice>, 0x30
struct MessageNotice { uint8_t b[0x98]; };

using Get = OptNotice (*)(uint64_t a, uint64_t b, void* app);
using Set = void (*)(uint64_t a, uint64_t b, ShownNotice* v, void* app);
using Clear = void (*)(const uint64_t* sel, uint64_t flag, void* app);
using New = MessageNotice (*)(const char* id, size_t id_len, uint64_t colour, void* text, void* label);
using Dismiss = void (*)(uint64_t a, uint64_t b, void* app);
using Alloc = uint8_t* (*)(size_t size, size_t align);

Get g_get_orig = nullptr;
Set g_set = nullptr;
Clear g_clear = nullptr;
New g_new_orig = nullptr;
Dismiss g_dismiss_orig = nullptr;
Alloc g_alloc = nullptr;
const uint8_t* g_render_ret = nullptr;
std::atomic<bool> g_ok{false};

struct Op { bool show; uint64_t id; std::string text, button; int colour; };
std::mutex g_mu;
std::deque<Op> g_ops;
std::atomic<bool> g_pending{false};

// UI thread only:
uint64_t g_cur = 0;
uint64_t g_cur_a = 0, g_cur_b = 0;
std::string g_cur_button;
int g_cur_colour = 4;
thread_local bool t_busy = false;
thread_local uint64_t t_rendering = 0;
NoticeListener g_listener;

bool is_some(uint64_t cap) { return cap <= 0x7fffffffffffffffull; }

uint64_t ours(const OptNotice& o) {
    const ShownNotice* n = (const ShownNotice*)&o;
    if (!is_some(n->text.cap) || !is_some(n->key.cap) || !n->key.ptr || n->key.len < 8 || n->key.len > 40) return 0;
    char buf[41] = {};
    if (!mac_safe_read(buf, n->key.ptr, n->key.len) || memcmp(buf, "cinder:", 7) != 0) return 0;
    return strtoull(buf + 7, nullptr, 10);
}

bool phoenix_string(const std::string& s, RString* out) {
    if (s.empty()) {
        *out = {0, (uint8_t*)1, 0};   // Vec's dangling pointer for an empty String
        return true;
    }
    uint8_t* p = g_alloc(s.size(), 1);
    if (!p) return false;
    memcpy(p, s.data(), s.size());
    *out = {s.size(), p, s.size()};
    return true;
}

void run_ops(uint64_t a, uint64_t b, void* app) {
    std::deque<Op> ops;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        ops.swap(g_ops);
        g_pending = false;
    }
    static thread_local bool armed = mac_guard_thread();
    (void)armed;
    for (Op& op : ops) {
        bool ok = true;
        if (op.show) {
            ShownNotice v{};
            if (!phoenix_string(op.text, &v.text) || !phoenix_string("cinder:" + std::to_string(op.id), &v.key)) continue;
            ok = mac_guarded([&] { g_set(a, b, &v, app); });
            if (ok) {
                g_cur = op.id;
                g_cur_a = a;
                g_cur_b = b;
                g_cur_button = op.button;
                g_cur_colour = op.colour;
                vp_log("notice: shown #%llu", (unsigned long long)op.id);
            }
        } else if (g_cur && (op.id == 0 || op.id == g_cur)) {
            uint64_t sel[3] = {1, a, b};
            ok = mac_guarded([&] { g_clear(sel, 0, app); });
            vp_log("notice: cleared #%llu", (unsigned long long)g_cur);
            g_cur = 0;
        }
        if (!ok) {
            vp_log("notice: a call into Phoenix's notice bar faulted, notices off");
            g_ok = false;
            g_cur = 0;
            break;
        }
    }
}

OptNotice hook_get(uint64_t a, uint64_t b, void* app) {
    const uint8_t* ret = (const uint8_t*)__builtin_return_address(0);
    if (g_pending.load(std::memory_order_relaxed) && g_ok && !t_busy && app) {
        t_busy = true;
        run_ops(a, b, app);
        t_busy = false;
    }
    OptNotice r = g_get_orig(a, b, app);
    uint64_t id = ours(r);
    if (g_cur && a == g_cur_a && b == g_cur_b && id != g_cur && !t_busy) {
        uint64_t gone = g_cur;
        g_cur = 0;
        if (g_listener) g_listener(gone, "gone");
    }
    if (ret == g_render_ret) {
        t_rendering = id;
        cinder_js_notice_scope(a, b);
    }
    return r;
}

// The second button's click: Box<dyn Fn(&ClickEvent, &mut Window, &mut App)> with a zero-size
// closure (data pointer 1). Rust vtable: drop_in_place, size, align, call_once, call_mut, call.
void on_button(void*, void*, void*, void*) {
    if (g_cur && g_listener) g_listener(g_cur, "button");
}
void no_drop(void*) {}
const void* const kButtonVtable[6] = {(void*)&no_drop, (void*)0, (void*)1, (void*)&on_button, (void*)&on_button, (void*)&on_button};

MessageNotice hook_new(const char* id, size_t id_len, uint64_t colour, void* text, void* label) {
    uint64_t mine = t_rendering;
    t_rendering = 0;
    if (!mine || mine != g_cur) return g_new_orig(id, id_len, colour, text, label);
    MessageNotice r = g_new_orig(id, id_len, (uint64_t)(uint8_t)g_cur_colour, text, label);
    uint8_t* n = r.b;
    if (!g_cur_button.empty() && n[0x58] == 0xff) {
        uint8_t s[24];
        if (cinder_smolstr_make(s, g_cur_button.data(), g_cur_button.size())) {
            memcpy(n + 0x58, s, 24);
            *(void**)(n + 0x70) = (void*)1;
            *(const void**)(n + 0x78) = kButtonVtable;
        }
    }
    return r;
}

void hook_dismiss(uint64_t a, uint64_t b, void* app) {
    if (!g_cur || a != g_cur_a || b != g_cur_b) return g_dismiss_orig(a, b, app);
    uint64_t id = g_cur;
    uint64_t sel[3] = {1, a, b};
    g_cur = 0;
    g_clear(sel, 0, app);
    vp_log("notice: #%llu closed", (unsigned long long)id);
    if (g_listener) g_listener(id, "close");
}

}  // namespace

bool notice_install(uint8_t*) {
    g_set = (Set)cinder_symbol_opt("shown_notice_set");
    g_clear = (Clear)cinder_symbol_opt("shown_notice_clear");
    g_alloc = (Alloc)cinder_symbol_opt("rust_alloc");
    g_render_ret = cinder_symbol_opt("shown_notice_render_ret");
    if (!g_set || !g_clear || !g_alloc || !g_render_ret || !cinder_symbol_opt("shown_notice_get") ||
        !cinder_symbol_opt("shown_notice_dismiss")) {
        vp_log("notice: Phoenix's notice bar not found on this build, notices fall back to notifications");
        return false;
    }
    if (!cinder_hook("shown_notice_get", (void*)&hook_get, (void**)&g_get_orig) ||
        !cinder_hook("shown_notice_dismiss", (void*)&hook_dismiss, (void**)&g_dismiss_orig)) {
        vp_log("notice: hooks failed, notices fall back to notifications");
        return false;
    }
    bool styled = cinder_symbol_opt("message_notice_new") && cinder_symbol_opt("smolstr_new") &&
                  cinder_hook("message_notice_new", (void*)&hook_new, (void**)&g_new_orig);
    g_ok = true;
    vp_log("notice: ready%s", styled ? "" : " (red, no action button: message_notice_new not found)");
    return true;
}

bool notice_available() { return g_ok; }
bool notice_was_notified() { return false; }   // the bar doesn't go off here while it runs

void notice_set_listener(NoticeListener l) { g_listener = std::move(l); }

void notice_show(uint64_t id, const std::string& text, const std::string& button, int colour, NoticeStay /*not on macOS yet*/, uint64_t) {
    if (!g_ok || !id) return;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_ops.push_back({true, id, utf8_cut(text, 2000), utf8_cut(button, 100), colour < 0 || colour > 12 ? 0 : colour});
        g_pending = true;
    }
    native_page_request_redraw();
}

void notice_clear(uint64_t id) {
    if (!g_ok) return;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_ops.push_back({false, id, "", "", 0});
        g_pending = true;
    }
    native_page_request_redraw();
}
