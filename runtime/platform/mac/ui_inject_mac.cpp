// Plugin elements in Phoenix's UI on macOS: the part of ui/ui_inject.cpp that is ported so far.
// js/cinder/ui.js sends each slot's elements as a JSON description (ui_inject_set); a site is a
// Phoenix function returning an element through x8, hooked so its result is wrapped in a column
// with the slot's elements (native_tree_wrap, ui/native_page.cpp).
//
// Sites on the mac: the User Settings sidebar footer (nav/settings/user/footer.rs), whose
// "settings-footer" slot holds the Settings plugin's "Cinder <hash>". Its text is drawn like
// Phoenix's build line just above it: the font size and theme colour the footer gives that line
// (fields footer_text_size / footer_text_colour, read out of the footer's code by
// patcher/mac_ui_symbols.py) replace the slot's own. Message rows (click_row_render): the slot
// "message:<id>" (MessageAccessories) goes under the row's content. The chat bar's button builders
// (ui_site_chatbar_*): the slot "chatbar-buttons" (ChatBarButton API) left of the first button
// drawn, as on Windows. Clicks on plugin elements: a mouse-down listener pushed into the element's
// Div (ui_inject_add_press, below); onMouseEnter / onMouseLeave a mouse-move listener (ui_inject_add_hover).
#include "core/drawn_messages.h"
#include "core/symbols.h"
#include "json.hpp"
#include "platform/mac/guard_mac.h"
#include "platform/mac/native_page_mac.h"
#include "ui/native_page.h"
#include "ui/ui_inject.h"
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <unordered_map>
#include <memory>
#include <mutex>
#include <string>

#include "core/log.h"
void* toast_theme_current_orig();   // platform/mac/toast_mac.cpp

// Message rows: click_row_render(x8 = out, x0 = row, x1..x7, s0, one stack argument) is too wide
// for mac_sret_entry, so its entry calls the original with every register and the caller's first
// four stack slots copied, then cinder_row_post(out, row) with Phoenix's x0 kept for the return.
extern "C" {
__attribute__((used)) void* cinder_row_orig = nullptr;
__attribute__((used)) void* cinder_row_post_fn = nullptr;
void cinder_row_entry();
}
asm(R"(
.text
.p2align 2
.globl _cinder_row_entry
_cinder_row_entry:
    sub sp, sp, #0x50
    stp x29, x30, [sp, #0x40]
    add x29, sp, #0x40
    stp x8, x0, [sp, #0x20]
    ldp x16, x17, [x29, #0x10]
    stp x16, x17, [sp]
    ldp x16, x17, [x29, #0x20]
    stp x16, x17, [sp, #0x10]
    adrp x16, _cinder_row_orig@PAGE
    ldr x16, [x16, _cinder_row_orig@PAGEOFF]
    blr x16
    str x0, [sp, #0x30]
    ldp x0, x1, [sp, #0x20]
    adrp x16, _cinder_row_post_fn@PAGE
    ldr x16, [x16, _cinder_row_post_fn@PAGEOFF]
    blr x16
    ldr x0, [sp, #0x30]
    ldp x29, x30, [sp, #0x40]
    add sp, sp, #0x50
    ret
)");

namespace {
std::mutex g_mu;
std::map<std::string, std::shared_ptr<const nlohmann::json>> g_slots;
void (*g_click)(uint64_t, int) = nullptr;
std::atomic<bool> g_failed{false};

std::shared_ptr<const nlohmann::json> slot(const std::string& name) {
    std::lock_guard<std::mutex> lk(g_mu);
    auto it = g_slots.find(name);
    return it == g_slots.end() ? nullptr : it->second;
}

// The footer: footer(out = x8, x0, x1, x2) -> AnyElement. Entered through mac_sret_entry, so the
// out pointer comes first; the original is called through a call thunk (out first again).
using Site = void* (*)(void* out, void* a, void* b, void* c, void* d, void* e, void* f);
Site g_footer = nullptr;

// The build line's colour in the current theme: the u32 0xRRGGBBAA at palette + footer_text_colour,
// palette = theme_current(app)->[+0x18], moved by +0x10 when [+0x10] is 2 and by +0x70 unless it
// is 0 (as both the footer and the design system's Text render pick it). 0 if unreadable.
uint32_t footer_colour(void* app) {
    // toast_mac.cpp's trampoline when it hooked theme_current (the hooked entry no longer passes
    // the first-bytes check), else the checked symbol; neither: no colour, the override stays off.
    void* t = toast_theme_current_orig();
    auto current = (uint8_t* (*)(void*))(t ? t : (void*)cinder_symbol_opt("theme_current"));
    int64_t off = cinder_field("footer_text_colour", kNoField);
    if (!current || !app || off < 0 || off > 0x10000) return 0;
    uint8_t* theme = current(app);
    uint64_t tag = 0, base = 0;
    uint32_t rgba = 0;
    if (!theme || !mac_safe_read(&tag, theme + 0x10, 8) || !mac_safe_read(&base, theme + 0x18, 8) || !base) return 0;
    base += tag == 0 ? 0 : tag == 2 ? 0x10 : 0x70;
    return mac_safe_read(&rgba, (uint8_t*)base + off, 4) ? rgba : 0;
}

// The slot's tree with every text style set to the build line's size and colour.
void restyle(nlohmann::json& n, float size, uint32_t colour, bool root) {
    if (!n.is_object()) return;
    auto st = n.find("st");
    bool styled = st != n.end() && st->is_object() && (st->contains("size") || st->contains("color"));
    if (styled || root) {
        nlohmann::json& s = n["st"];
        if (!s.is_object()) s = nlohmann::json::object();
        s["size"] = size;
        s["color"] = colour;
    }
    for (auto& [k, v] : n.items())
        if (v.is_array()) for (auto& c : v) restyle(c, size, colour, false);
        else if (v.is_object() && k != "st") restyle(v, size, colour, false);
}

void* hook_footer(void* out, void* a, void* b, void* c, void* d, void* e, void* f) {
    void* r = g_footer(out, a, b, c, d, e, f);
    if (g_failed || !native_page_ready()) return r;
    auto node = slot("settings-footer");
    if (!node || !node->is_object()) return r;
    static thread_local bool armed = mac_guard_thread();
    (void)armed;
    // footer(x0, x1 = Window*, x2 = App*): the theme comes from the App, as in the footer.
    const nlohmann::json* tree = node.get();
    nlohmann::json styled;
    int64_t size = cinder_field("footer_text_size", kNoField);
    uint32_t colour = 0;
    if (size > 0 && size < 40 && !mac_guarded([&] { colour = footer_colour(c); })) colour = 0;
    if (colour) {
        styled = *node;
        restyle(styled, (float)size, colour, true);
        tree = &styled;
    }
    static std::atomic<bool> logged{false};
    if (!logged.exchange(true)) vp_log("ui: settings footer text %lld px, colour %08x", (long long)size, colour);
    bool ok = false;
    if (!mac_guarded([&] { ok = native_tree_wrap(out, *tree, true, nullptr); }) || !ok) {
        g_failed = true;
        vp_log("ui: building slot settings-footer failed, plugin elements off");
    }
    return r;
}
// After the row is built: wrap it with the message's slot, if there is one.
int64_t g_row_id = -1;
std::atomic<int> g_message_slots{0};
std::atomic<bool> g_message_top{false};   // the slot "message-top" (elements above messages wanted)

void row_post(void* out, const uint8_t* row) {
    if (g_failed || !native_page_ready()) return;
    uint64_t id = 0;
    if (!mac_safe_read(&id, row + g_row_id, 8) || (id >> 22) == 0) return;
    cinder_message_drawn(id);
    if (g_message_slots.load(std::memory_order_relaxed) <= 0) return;
    char name[40];
    snprintf(name, sizeof name, "message:%llu", (unsigned long long)id);
    auto node = slot(name);
    if (!node || !node->is_object()) return;
    static thread_local bool armed = mac_guard_thread();
    (void)armed;
    bool ok = false;
    if (!mac_guarded([&] { ok = native_tree_wrap(out, *node, true, nullptr); }) || !ok) {
        g_failed = true;
        vp_log("ui: building slot %s failed, plugin elements off", name);
        return;
    }
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 3) vp_log("ui: message %llu: accessories drawn", (unsigned long long)id);
}

// ---- Clicks on plugin elements (docs/mac-ui-abi.md, "Mouse listeners"). gpui keeps a Div's
// mouse-down listeners in its Interactivity (*(div+8)) as a Vec<Box<dyn Fn>> {cap, ptr, len} at
// listeners_mouse_down; Phoenix pushes them inline, so Cinder grows the Vec itself with Phoenix's
// allocator, as RawVec does. A listener is called (data, &MouseDownEvent, phase, &Hitbox, Window*,
// App*); Cinder's closure is zero-sized and its data pointer is the click id.
using RustAlloc = void* (*)(size_t size, size_t align);
using RustDealloc = void (*)(void* p, size_t size, size_t align);
using Hovered = bool (*)(const void* hitbox, void* window);
RustAlloc g_alloc = nullptr;
RustDealloc g_dealloc = nullptr;
Hovered g_hovered = nullptr;
int64_t g_mouse_down = -1, g_propagate = -1;
constexpr size_t kEvButton = 0x10;              // MouseDownEvent.button: Left 2, Right 3 (as on Windows)
constexpr uint8_t kButtonLeft = 2, kButtonRight = 3;

void on_press(void* data, const uint8_t* ev, uint32_t phase, const void* hitbox, void* window, uint8_t* app) {
    if (phase & 1) return;   // Bubble = 0, as Phoenix's own listeners (`tbnz w2, #0, skip`)
    uint8_t button = 0;
    if (!mac_safe_read(&button, ev + kEvButton, 1)) return;
    if (button != kButtonLeft && button != kButtonRight) return;
    static thread_local bool armed = mac_guard_thread();
    (void)armed;
    bool hovered = false;
    if (!mac_guarded([&] { hovered = g_hovered(hitbox, window); }) || !hovered) return;
    uint64_t id = (uint64_t)(uintptr_t)data;
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 5) vp_log("ui: press on plugin element %llu (button %u)", (unsigned long long)id, button);
    // The settings pages' own links (ui/native_page.cpp) first, then JS.
    if (!native_page_press(id, button == kButtonLeft ? 0 : 2)) {
        if (!g_click) return;
        native_tree_report_typing();
        g_click(id, button == kButtonLeft ? 0 : 2);
    }
    app[g_propagate] = 0;   // cx.stop_propagation()
}
void noop_drop(void*) {}
// Box<dyn Fn> vtable for a zero-sized closure: {drop, size, align, call_once, call_mut, call}.
const void* const kPressVtable[6] = {(void*)&noop_drop, (void*)0, (void*)1, (void*)&on_press, (void*)&on_press, (void*)&on_press};

// onMouseEnter / onMouseLeave: a mouse-move listener (listeners_mouse_move; it sees every move in
// the window) that reports when the element's hitbox starts or stops being hovered, to JS as
// buttons 3 (enter) and 4 (leave), as ui/click_actions.cpp's ui_move. Ids are new with each render
// of the tree, so the first state seen for an id is always reported; JS keeps the hovered state
// under a key that outlives renders. UI thread only.
int64_t g_mouse_move = -1;
std::unordered_map<uint64_t, bool> g_hover_state;
void on_move(void* data, const uint8_t*, uint32_t phase, const void* hitbox, void* window, uint8_t*) {
    if (phase & 1) return;
    static thread_local bool armed = mac_guard_thread();
    (void)armed;
    bool hovered = false;
    if (!mac_guarded([&] { hovered = g_hovered(hitbox, window); })) return;
    uint64_t id = (uint64_t)(uintptr_t)data;
    auto it = g_hover_state.find(id);
    if (it != g_hover_state.end() && it->second == hovered) return;
    if (g_hover_state.size() > 4096) g_hover_state.clear();
    g_hover_state[id] = hovered;
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 4) vp_log("ui: hover %s plugin element %llu", hovered ? "on" : "off", (unsigned long long)id);
    if (native_page_hover(id, hovered) || !g_click) return;
    g_click(id, hovered ? 3 : 4);
}
const void* const kMoveVtable[6] = {(void*)&noop_drop, (void*)0, (void*)1, (void*)&on_move, (void*)&on_move, (void*)&on_move};

void push_listener(uint8_t* vec, void* data, const void* vtable) {
    uint64_t* v = (uint64_t*)vec;   // cap, ptr, len; 16-byte items
    if (v[2] == v[0]) {
        uint64_t cap = v[0] ? v[0] * 2 : 4;
        void* p = g_alloc(cap * 16, 8);
        if (!p) return;
        if (v[2]) memcpy(p, (void*)v[1], v[2] * 16);
        if (v[0]) g_dealloc((void*)v[1], v[0] * 16, 8);
        v[0] = cap;
        v[1] = (uint64_t)p;
    }
    void** slot = (void**)(v[1] + v[2] * 16);
    slot[0] = data;
    slot[1] = (void*)vtable;
    v[2]++;
}
bool g_press_on = false;

// ---- The chat bar (ChatBarButton API). Six builders, one per button kind (0 gift, 1 GIF,
// 2 sticker, 3 emoji, 4 apps, 5 send), each builder(x8 = out Option<AnyElement>, x0 = &ChatPaneView,
// x1 = props, x2 = Window*, x3 = &Context); None is a first qword of 0. The composer calls them in
// kind order, so a kind not above the last one seen starts a new pass; the slot goes left of the
// first button drawn in a pass.
constexpr int kChatKinds = 6;
const char* const kChatNames[kChatKinds] = {"gift", "gif", "sticker", "emoji", "apps", "send"};
using ChatFn = void* (*)(void* out, void* a, void* b, void* c, void* d);
ChatFn g_chat_orig[kChatKinds] = {};
thread_local int t_chat_last = kChatKinds;
thread_local bool t_chat_placed = false;
void add_press(uint8_t* div, uint64_t id);

template <int K>
void* chat_hook(void* out, void* a, void* b, void* c, void* d) {
    if (K <= t_chat_last) t_chat_placed = false;
    t_chat_last = K;
    void* r = g_chat_orig[K](out, a, b, c, d);
    if (t_chat_placed || g_failed || !out || !*(void**)out || !native_page_ready()) return r;
    t_chat_placed = true;
    auto node = slot("chatbar-buttons");
    if (!node || !node->is_object()) return r;
    static thread_local bool armed = mac_guard_thread();
    (void)armed;
    bool ok = false;
    if (!mac_guarded([&] { ok = native_tree_wrap(out, *node, false, g_press_on ? &add_press : nullptr, true); }) || !ok) {
        g_failed = true;
        vp_log("ui: building slot chatbar-buttons failed, plugin elements off");
        return r;
    }
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 2) vp_log("ui: chat bar buttons drawn left of the %s button", kChatNames[K]);
    return r;
}
void* const kChatHooks[kChatKinds] = {(void*)&chat_hook<0>, (void*)&chat_hook<1>, (void*)&chat_hook<2>,
                                      (void*)&chat_hook<3>, (void*)&chat_hook<4>, (void*)&chat_hook<5>};

void add_press(uint8_t* div, uint64_t id) {
    if (!g_press_on) return;
    uint8_t* inter = nullptr;
    if (!mac_safe_read(&inter, div + 8, 8) || !inter) return;
    push_listener(inter + g_mouse_down, (void*)(uintptr_t)id, kPressVtable);
}
}  // namespace

extern "C" void cinder_row_post(void* out, const uint8_t* row) { row_post(out, row); }

void ui_inject_set(const std::string& name, const std::string& json) {
    std::shared_ptr<const nlohmann::json> node;
    if (!json.empty()) {
        nlohmann::json j = nlohmann::json::parse(json, nullptr, false);
        if (j.is_object()) node = std::make_shared<const nlohmann::json>(std::move(j));
    }
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (node) g_slots[name] = node; else g_slots.erase(name);
        int n = 0;
        for (auto& [k, v] : g_slots) n += k.compare(0, 8, "message:") == 0;
        g_message_slots = n;
        if (name == "message-top") g_message_top = node != nullptr;
    }
    native_page_request_redraw();
}

// Plugins have elements for above messages (platform/mac/message_top_mac.cpp).
bool ui_inject_message_top_wanted() { return g_message_top.load(std::memory_order_relaxed); }

void ui_inject_set_click_listener(void (*fn)(uint64_t, int)) { g_click = fn; }
int ui_inject_held_mods() { return 0; }
std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name) { return slot(name); }
void ui_inject_add_press(uint8_t* div, uint64_t id) { add_press(div, id); }
// On when the element trees get their full style here (native_tree_style_ok: the map has this
// build's StyleRefinement layout), or with CINDER_MAC_HOVER=1: the hover's main use, Tooltip, puts
// its bubble in a zero-size layer, and with the size and margin keys dropped the bubble would push
// the button out of place.
static bool hover_wanted() {
    static const bool env = [] { const char* e = getenv("CINDER_MAC_HOVER"); return e && *e == '1'; }();
    return env || native_tree_style_ok();
}

void ui_inject_add_hover(uint8_t* div, uint64_t id) {
    if (!g_press_on || g_mouse_move <= 0 || !hover_wanted()) return;
    uint8_t* inter = nullptr;
    if (!mac_safe_read(&inter, div + 8, 8) || !inter) return;
    push_listener(inter + g_mouse_move, (void*)(uintptr_t)id, kMoveVtable);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 2) vp_log("ui: hover listener on plugin element %llu", (unsigned long long)id);
}

// After native_page_init (the element trees need the native page functions).
void ui_inject_mac_install() {
    g_alloc = (RustAlloc)cinder_symbol_opt("rust_alloc");
    g_dealloc = (RustDealloc)cinder_symbol_opt("rust_dealloc");
    g_hovered = (Hovered)cinder_symbol_opt("click_hitbox_is_hovered");
    g_mouse_down = cinder_field("listeners_mouse_down", kNoField);
    g_propagate = cinder_field("app_propagate", kNoField);
    g_mouse_move = cinder_field("listeners_mouse_move", kNoField);
    g_press_on = g_alloc && g_dealloc && g_hovered && g_mouse_down > 0 && g_mouse_down < 0x1000 &&
                 g_propagate > 0 && g_propagate < 0x4000;
    if (g_mouse_move >= 0x1000) g_mouse_move = -1;
    vp_log(g_press_on ? "ui: clicks on plugin elements on (mouse-down listeners at +%#llx, propagate at App+%#llx)"
                      : "ui: clicks on plugin elements off (listener symbols missing) %lld %lld",
           (long long)g_mouse_down, (long long)g_propagate);
    if (g_press_on && g_mouse_move > 0 && hover_wanted())
        vp_log("ui: hovers on plugin elements on (mouse-move listeners at +%#llx)", (long long)g_mouse_move);
    else
        vp_log("ui: hovers on plugin elements off (mouse-move listeners at %lld%s)", (long long)g_mouse_move,
               g_mouse_move > 0 ? "; element styles are partial here, CINDER_MAC_HOVER=1 turns them on" : "");
    int chat = 0;
    for (int i = 0; i < kChatKinds; i++) {
        char sym[48];
        snprintf(sym, sizeof sym, "ui_site_chatbar_%s", kChatNames[i]);
        if (!cinder_symbol_opt(sym)) { vp_log("ui: chat bar %s button not found on this build", kChatNames[i]); continue; }
        void* entry = mac_sret_entry(kChatHooks[i]);
        void* tramp = nullptr;
        if (!entry) { vp_log("ui: out of hook entries for the chat bar"); break; }
        if (!cinder_hook(sym, entry, &tramp)) continue;
        g_chat_orig[i] = (ChatFn)mac_sret_thunk(tramp);
        if (!g_chat_orig[i]) { vp_log("ui: out of call thunks for the chat bar"); break; }
        chat++;
    }
    vp_log("ui: chat bar: %d of %d button builders hooked", chat, kChatKinds);
    g_row_id = cinder_field("row_message_id", kNoField);
    if (g_row_id <= 0 || g_row_id > 0x4000 || !cinder_symbol_opt("click_row_render")) {
        vp_log("ui: message rows not found on this build, no message accessories");
    } else {
        cinder_row_post_fn = (void*)&cinder_row_post;
        if (cinder_hook("click_row_render", (void*)&cinder_row_entry, &cinder_row_orig))
            vp_log("ui: message rows hooked (message id at row+%#llx)", (unsigned long long)g_row_id);
    }
    { extern bool message_top_mac_install(); message_top_mac_install(); }   // platform/mac/message_top_mac.cpp
    if (!cinder_symbol_opt("ui_site_settings_footer")) {
        vp_log("ui: settings footer not found on this build, no settings-footer slot");
        return;
    }
    void* entry = mac_sret_entry((void*)&hook_footer);
    void* tramp = nullptr;
    if (!entry || !cinder_hook("ui_site_settings_footer", entry, &tramp)) return;
    g_footer = (Site)mac_sret_thunk(tramp);
    if (!g_footer) vp_log("ui: out of call thunks for the settings footer");
}
