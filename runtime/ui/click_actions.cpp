// Clicks on messages, for MessageClickActions (Vencord: double-click to edit or reply, Backspace +
// click to delete) and RevealAllSpoilers (Ctrl + click). See docs/click-actions-research.md for where every address comes from.
//
// How it works (Discord Phoenix 2.0.101321):
//   - Phoenix's message row render is hooked. While a plugin wants message clicks, the row it
//     returns is wrapped in a div carrying a mouse-down listener (gpui's on_mouse_down list), whose
//     closure data is the message id itself (a zero-sized closure, so gpui never frees it).
//   - The listener runs inside Phoenix's own event dispatch, where `app` and `window` are lent to it
//     exactly as to Phoenix's listeners. On a double-click, or a click with Backspace held (or Ctrl,
//     while RevealAllSpoilers is on), it asks
//     the JS plugins (onMessageClick) synchronously; commands they queue (edit, reply) run right
//     there through Phoenix's own Edit/Reply handlers, which need the chat pane's handle.
//   - The pane handle (WeakEntity<ChatPaneView>, 0x20 bytes) comes from the message menu (it gets
//     one on every build) or from a bounded scan of the row render's frame; both are checked
//     against ChatPaneView's type id before use. On Linux it comes from the message menu and from
//     each chat bar as it is built (the pane's own Context), with the channel the pane shows, so a
//     click goes to the pane of its message's channel (a thread open beside its channel has one too).
// Every read of Phoenix memory is guarded; a fault turns message clicks off for the session.
#include <windows.h>
#include "core/seh.h"
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <cstdlib>
#include <mutex>
#include <set>
#include <unordered_map>
#include <string>
#include <thread>
#include "MinHook.h"
#include "core/json_get.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "json.hpp"
#include "ui/grey_images.h"
#include "ui/key_settle.h"
#include "ui/native_page.h"
#include "ui/pane_list.h"
#include "ui/ui_inject.h"

#include "core/log.h"
#include "core/log_clean.h"
#include "core/hook_batch.h"
std::string cinder_js_message_click(uint64_t message_id, int clicks, const std::string& keys);   // core/js.cpp

namespace {

using json = nlohmann::json;

// ---- Phoenix functions and offsets (2.0.101321), each checked against its first bytes
enum { S_ROW, S_PUSH, S_HOVERED, S_EDIT, S_REPLY, S_MODS, S_COUNT };
// Symbol names (vp-symbols.json): "click_<name>".
const char* const kSpecs[S_COUNT] = {"row_render", "listeners_push", "hitbox_is_hovered", "msg_edit_handler",
                                     "msg_reply_handler", "msg_command_mods"};
constexpr uint32_t kPaneTypeIdRva = 0x142dc4b0;   // ChatPaneView's TypeId; its type name follows at +0x10
const char kPaneName[] = "discord_desktop_chat::chat::pane::ChatPaneView";
constexpr size_t kRowIdBaseline = 0x7d0;           // message id in the row (2.0.101652: 0x7e0, from fields)
constexpr size_t kShiftBaseline = 0x4140;          // Window: the Shift modifier byte, when the wrapper is inlined
constexpr size_t kMouseDownList = 0x198;           // Interactivity: mouse-down listeners (Vec)
constexpr size_t kMouseMoveList = 0x1e0;           // Interactivity: mouse-move listeners (Vec)
constexpr size_t kEvClicks = 0x08, kEvButton = 0x10, kEvPosition = 0x00;   // position: Point<Pixels> (2 x f32)
constexpr uint8_t kButtonLeft = 2, kButtonRight = 3, kPhaseBubble = 0, kPhaseCapture = 1;
constexpr size_t kAppPropagate = 0x5f0;            // App: propagate_event (0 = stop)
// The listener Vecs and the propagate byte as used: the symbol map's fields (Windows: with the
// constants above on 2.0.101321). The mouse-move Vec is 0 where it is not known: onMouseEnter/Leave
// and keybind commands stay off there.
size_t g_mouse_down_list = kMouseDownList, g_app_propagate = kAppPropagate, g_mouse_move_list = 0;

#ifdef __linux__
// (sret, row, four more words, one f32 in xmm0, four words on the stack): cinder-scan checks that
// (scanner/src/finders/clicks.rs).
using row_render_t = void*(*)(void* sret, uint8_t* row, void* a2, void* a3, void* a4, void* a5, float f0,
                              uint64_t s0, uint64_t s1, uint64_t s2, uint64_t s3);
#else
using row_render_t = void*(__fastcall*)(void* sret, uint8_t* row, uint8_t* a2, void* a3,
                                        uint64_t s0, uint64_t s1, uint64_t s2, uint64_t s3,
                                        uint64_t s4, uint64_t s5, uint64_t s6, uint64_t s7);
#endif
using push_t = void(__fastcall*)(void* vec, void* data, const void* vtable);
using hovered_t = bool(__fastcall*)(const void* hitbox, void* window);
using cmd_t = uintptr_t(__fastcall*)(const uint8_t* pane, void** app_slot, const uint64_t* id, void* window);

uint8_t* g_fn[S_COUNT];
row_render_t g_row_orig = nullptr;
uint8_t g_pane_type[16];
bool g_have_type = false;
size_t g_shift_off = 0;                    // Window: the Shift modifier byte
size_t g_row_id = kRowIdBaseline;

// gpui's listener lists are Vec<Box<dyn Fn>> ({cap, ptr, len}, 16-byte items). Phoenix's own push is
// used when found; 2.0.101652 inlines it everywhere, so then Cinder pushes itself with Phoenix's
// allocator (alloc_or_oom(align, size), rust_dealloc(ptr, size, align)), growing as RawVec does.
using alloc_t = void*(__fastcall*)(size_t align, size_t size);
using dealloc_t = void(__fastcall*)(void* ptr, size_t size, size_t align);
alloc_t g_alloc = nullptr;
dealloc_t g_dealloc = nullptr;
void __fastcall own_push(void* vec, void* data, const void* vtable) {
    uint64_t* v = (uint64_t*)vec;   // cap, ptr, len
    if (v[2] == v[0]) {
        uint64_t cap = v[0] ? v[0] * 2 : 4;
        void* p = g_alloc(8, cap * 16);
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
push_t g_push = nullptr;
#ifdef _WIN32
// alloc_or_oom(align, size) where that wrapper is gone: __rust_alloc(size, align).
using rust_alloc_t = void*(__fastcall*)(size_t size, size_t align);
rust_alloc_t g_rust_alloc = nullptr;
void* __fastcall alloc_from_rust(size_t align, size_t size) { return g_rust_alloc(size, align); }
#endif
std::atomic<bool> g_on{false};             // hooks installed and every check passed
std::atomic<bool> g_failed{false};         // a fault happened: off for the session
std::atomic<int> g_logs{0};
std::atomic<bool> g_two_chats{false};      // a thread is open beside its channel (click_actions_two_chats)

std::mutex g_pane_mu;
uint8_t g_pane[0x20];
bool g_have_pane = false;
PaneList g_panes;   // the panes whose channel is known (Linux), under g_pane_mu
RowPanes g_row_panes;   // the pane of each message drawn (Windows), under g_pane_mu

// ---- guarded memory access (no C++ objects in SEH_TRY functions)
uint64_t read_u64(const uint8_t* p) {
    SEH_TRY { return *(const uint64_t*)p; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return 0; }
}
bool read_bytes(const uint8_t* p, void* out, size_t n) {
    SEH_TRY { memcpy(out, p, n); return true; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
#ifndef __linux__
long scan_type(const uint8_t* base, size_t len) {
    SEH_TRY {
        for (size_t o = 0x10; o + 16 <= len; o += 8)
            if (memcmp(base + o, g_pane_type, 16) == 0) return (long)o;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {}
    return -1;
}
#endif

// A pane handle is usable when its type id matches and its weak pointer is set.
bool valid_handle(const uint8_t h[0x20]) {
    uint64_t weak = *(const uint64_t*)(h + 8);
    return memcmp(h + 0x10, g_pane_type, 16) == 0 && weak != 0 && weak != ~0ull;
}
void note_pane(const uint8_t h[0x20], const char* from) {
    std::lock_guard<std::mutex> lk(g_pane_mu);
    bool changed = !g_have_pane || memcmp(g_pane, h, 0x20) != 0;
    memcpy(g_pane, h, 0x20);
    g_have_pane = true;
    if (changed && g_logs.fetch_add(1) < 40)
        vp_log("clicks: pane handle from %s (slot %u gen %u)", from, *(const uint32_t*)h, *(const uint32_t*)(h + 4));
}

// ---- running a command (Phoenix's own Edit / Reply), inside the listener
uintptr_t run_cmd_guarded(cmd_t f, const uint8_t* pane, void** app, const uint64_t* id, void* window) {
    SEH_TRY {
        return f(pane, app, id, window);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        g_failed = true;
        return (uintptr_t)-2;
    }
}
// Sets the window's Shift byte and returns what it was; -1, with nothing written, when it can't be
// read or isn't a yes/no byte (then it is something else on this build).
int swap_shift(uint8_t* shift, uint8_t to) {
    SEH_TRY {
        uint8_t was = *shift;
        if (was > 1) return -1;
        *shift = to;
        return was;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return -1; }
}

// `any_row`: the commands came from a plugin keybind (click_actions_run_later), not a click on row
// `id`, so they may name any message of the open channel.
void run_commands(const std::string& res, uint64_t id, void* window, void* app, bool any_row = false) {
    json r = json::parse(res, nullptr, false);
    if (!r.is_object()) return;
    uint8_t pane[0x20];
    bool have;
    {
        std::lock_guard<std::mutex> lk(g_pane_mu);
        have = g_have_pane;
        memcpy(pane, g_pane, 0x20);
        if (g_panes.find(strtoull(json_str(r, "channel").c_str(), nullptr, 10), pane)) have = true;
    }
    const auto cmds = r.find("cmds");
    if (cmds == r.end() || !cmds->is_array()) return;
    for (const json& c : *cmds) {
        if (!c.is_object()) continue;
        std::string cmd = json_str(c, "cmd");
        std::string cid = json_str(c, "id");   // as the plugin gave it: it may not be a string
        uint64_t mid = strtoull(cid.c_str(), nullptr, 10);
        if (!mid) { vp_log("clicks: %s without a message id ignored", cmd.c_str()); continue; }
        if (!any_row && mid != id) { vp_log("clicks: %s for another message ignored", cmd.c_str()); continue; }
        uint8_t own[0x20];   // the message's own chat: with a thread beside its channel, the row drawn last can be the other one's
        bool known;
        {
            std::lock_guard<std::mutex> lk(g_pane_mu);
            known = g_row_panes.find(mid, own);
        }
        const auto run = [&](uint8_t* f) {
            return run_in_pane(known && valid_handle(own) ? own : nullptr, have && valid_handle(pane) ? pane : nullptr,
                               [&](const uint8_t* p) { return run_cmd_guarded((cmd_t)f, p, &app, &mid, window); },
                               [&] { std::lock_guard<std::mutex> lk(g_pane_mu); g_row_panes.forget(mid); });
        };
        uintptr_t rc;
        if (cmd == "edit") {
            rc = run(g_fn[S_EDIT]);
        } else if (cmd == "reply") {
            // Phoenix reads Shift to decide the mention: Shift held = no mention.
            bool mention = json_bool(c, "mention", true);
            uint8_t* shift = g_shift_off ? (uint8_t*)window + g_shift_off : nullptr;
            int was = shift ? swap_shift(shift, mention ? 0 : 1) : -1;
            if (shift && was < 0) vp_log("clicks: the window's Shift byte is not where it is expected, the reply uses your own Shift key");
            rc = run(g_fn[S_REPLY]);
            // Also after a fault, or Phoenix goes on thinking that Shift is held (or isn't).
            if (was >= 0) swap_shift(shift, (uint8_t)was);
        } else {
            continue;
        }
        if (rc == kNoPane) { vp_log("clicks: %s skipped, no chat pane handle yet (right-click a message once)", cmd.c_str()); continue; }
        vp_log("clicks: %s message %llu -> %s", cmd.c_str(), (unsigned long long)mid,
               rc == 0 ? "ok" : rc == (uintptr_t)-2 ? "FAULT, message clicks off" : "pane gone");
    }
}

bool stop_guarded(void* app) {
    SEH_TRY { *((uint8_t*)app + g_app_propagate) = 0; return true; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

#ifdef __linux__
// The window's gpui Modifiers {control, alt, shift, platform, function}, one byte each (the field
// window_modifiers; g_shift_off is its third).
struct Mods { bool ctrl, alt, shift, meta; };
Mods read_mods(const uint8_t* window) {
    uint8_t m[4] = {};
    if (g_shift_off) read_bytes(window + g_shift_off - 2, m, sizeof m);
    return {m[0] == 1, m[1] == 1, m[2] == 1, m[3] == 1};
}
#endif

bool g_ctrl_clicks = false;   // a single click with Ctrl held is reported too (wanted())

struct Press { uint64_t clicks; uint8_t button; bool hovered; bool ok; };
Press read_press(const uint8_t* ev, const void* hitbox, void* window) {
    Press p{};
    SEH_TRY {
        p.clicks = *(const uint64_t*)(ev + kEvClicks);
        p.button = ev[kEvButton];
        p.hovered = ((hovered_t)g_fn[S_HOVERED])(hitbox, window);
        p.ok = true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {}
    return p;
}

constexpr size_t kHitboxBounds = 0x08;   // Hitbox: {x, y, w, h} as f32 (ui/tooltip.cpp)
ChatAreas g_areas;                       // UI thread only
bool read_place(const uint8_t* ev, const void* hitbox, float at[2], float box[4]) {
    return read_bytes(ev + kEvPosition, at, 2 * sizeof *at) && read_bytes((const uint8_t*)hitbox + kHitboxBounds, box, 4 * sizeof *box);
}
void __fastcall row_press(void* data, uint8_t* ev, uint8_t phase, void* hitbox, void* window, void* app) {
    if (!g_on || g_failed) return;
    Press p = read_press(ev, hitbox, window);
    if (!p.ok) { g_failed = true; vp_log("clicks: reading a mouse event faulted, message clicks off"); return; }
    if (float at[2], box[4]; phase == kPhaseCapture && g_two_chats && read_place(ev, hitbox, at, box)) g_areas.row(box, p.hovered, at[0], at[1], GetTickCount64());
    if (!p.hovered || p.button != kButtonLeft) return;
#ifdef __linux__
    // The modifiers are the window's own, as Phoenix saw them; Backspace is asked of the platform.
    const Mods held = read_mods((const uint8_t*)window);
    const bool back = (GetKeyState(VK_BACK) & 0x8000) != 0;
#else
    // The key state of this input message, or the key's physical state (Backspace may have been
    // pressed while another window had focus, or its keydown not reached this thread yet).
    bool back = (GetKeyState(VK_BACK) & 0x8000) || (GetAsyncKeyState(VK_BACK) & 0x8000);
#endif
    if (g_logs.load() < 40 && (p.clicks >= 2 || back)) {
        g_logs++;
        vp_log("clicks: press id %llu clicks %llu phase %u back %d", (unsigned long long)(uintptr_t)data,
               (unsigned long long)p.clicks, phase, back);
    }
#ifdef __linux__
    const bool ctrl = held.ctrl;
#else
    const bool ctrl = (GetKeyState(VK_CONTROL) & 0x8000) != 0;
#endif
    if (phase != kPhaseBubble || (p.clicks < 2 && !back && !(ctrl && g_ctrl_clicks))) return;
#ifdef __linux__
    json keys = {{"backspace", back}, {"shift", held.shift}, {"ctrl", ctrl}, {"alt", held.alt},
                 {"meta", held.meta}};   // the Super key
#else
    json keys = {{"backspace", back}, {"shift", (GetKeyState(VK_SHIFT) & 0x8000) != 0},
                 {"ctrl", ctrl}, {"alt", (GetKeyState(VK_MENU) & 0x8000) != 0},
                 {"meta", ((GetKeyState(VK_LWIN) | GetKeyState(VK_RWIN)) & 0x8000) != 0}};   // JS's metaKey
#endif
    uint64_t id = (uint64_t)(uintptr_t)data;
    std::string res = cinder_js_message_click(id, (int)p.clicks, keys.dump());
    if (res.empty()) return;
    run_commands(res, id, window, app);
    json r = json::parse(res, nullptr, false);
    if (json_bool(r, "prevented")) stop_guarded(app);
}

// Box<dyn Fn> vtable for a zero-sized closure: {drop, size, align, call_once, call_mut, call}.
void __fastcall noop_drop(void*) {}
const void* const kPressVtable[6] = {(void*)&noop_drop, (void*)0, (void*)1, (void*)&row_press, (void*)&row_press, (void*)&row_press};

// Plugin elements with onMouseEnter / onMouseLeave: a mouse-move listener (it sees every move in the
// window) that reports when the element's hitbox starts or stops being hovered.
void (*g_ui_hover)(uint64_t id, bool on) = nullptr;
std::unordered_map<uint64_t, bool> g_hovered;   // id -> hovered as last reported (UI thread only)
std::atomic<bool> g_hover_ended{false};         // the pointer left the window: g_hovered is out of date
std::atomic<int> g_move_logs{0};
int hovered_guarded(const void* hitbox, void* window) {
    SEH_TRY { return ((hovered_t)g_fn[S_HOVERED])(hitbox, window) ? 1 : 0; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return -1; }
}
void __fastcall ui_move(void* data, uint8_t* ev, uint8_t phase, void* hitbox, void* window, void* app) {
    uint64_t id = (uint64_t)(uintptr_t)data;
    if (!g_ui_hover || phase != kPhaseBubble) return;
    int h = hovered_guarded(hitbox, window);
    if (g_move_logs.load() < 2) { g_move_logs++; vp_log("ui hover: first move event (id %llu, hovered %d)", (unsigned long long)id, h); }
    if (h < 0) return;
    if (g_hover_ended.load(std::memory_order_relaxed) && g_hover_ended.exchange(false)) g_hovered.clear();
    // The first state seen for an id is always reported; the JS side ignores one it already knows.
    auto it = g_hovered.find(id);
    if (it != g_hovered.end() && it->second == (h == 1)) return;
    if (g_hovered.size() > 4096) g_hovered.clear();
    g_hovered[id] = h == 1;
    g_ui_hover(id, h == 1);
}
const void* const kUiMoveVtable[6] = {(void*)&noop_drop, (void*)0, (void*)1, (void*)&ui_move, (void*)&ui_move, (void*)&ui_move};

// Commands from a plugin keybind (QuickReply's Ctrl+Up): onKeyDown runs in JS after the key, outside
// any of Phoenix's listeners, but Reply and Edit need the window and App a listener gets. So they wait
// here, a mouse move is posted to the window, and the first message row's mouse-move listener to see it
// runs them (key_move). They are dropped if no listener runs within 2 s (no message rows on screen).
std::mutex g_key_mu;
std::string g_key_cmds;
ULONGLONG g_key_cmds_at = 0;
KeySettle g_key_settle;   // under g_key_mu
std::atomic<bool> g_key_rows{false};   // a plugin with keybind commands is on: rows get key_move
void __fastcall key_move(void* data, uint8_t* ev, uint8_t phase, void* hitbox, void* window, void* app) {
    if (phase != kPhaseBubble || g_failed) return;
    std::string res;
    {
        std::lock_guard<std::mutex> lk(g_key_mu);
        if (g_key_cmds.empty()) return;
        // g_key_cmds_at is when they may run (later than queued when a jump has to settle first):
        // a move before then (the user's own) leaves them for the posted one.
        ULONGLONG now = GetTickCount64();
        if (now < g_key_cmds_at) return;
        res.swap(g_key_cmds);
        if (now - g_key_cmds_at > 2000) { vp_log("clicks: keybind commands dropped (stale)"); return; }
    }
    run_commands(res, 0, window, app, true);
}
const void* const kKeyMoveVtable[6] = {(void*)&noop_drop, (void*)0, (void*)1, (void*)&key_move, (void*)&key_move, (void*)&key_move};

// Plugin elements with onClick (ui/ui_inject.cpp): the closure data is the click id.
void (*g_ui_press)(uint64_t id, int button, uint64_t clicks) = nullptr;
// Where the last press on a plugin element was (window coordinates): openContextMenu opens there.
std::atomic<uint64_t> g_last_press{0};
void __fastcall ui_press(void* data, uint8_t* ev, uint8_t phase, void* hitbox, void* window, void* app) {
    if (!g_ui_press || phase != kPhaseBubble) return;
    Press p = read_press(ev, hitbox, window);
    if (!p.ok || !p.hovered) return;
    SEH_TRY { g_last_press = *(const uint64_t*)(ev + kEvPosition); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {}
    g_ui_press((uint64_t)(uintptr_t)data, p.button == kButtonLeft ? 0 : 2, p.clicks);
    stop_guarded(app);
}
const void* const kUiPressVtable[6] = {(void*)&noop_drop, (void*)0, (void*)1, (void*)&ui_press, (void*)&ui_press, (void*)&ui_press};

// Two chats side by side: a press anywhere in one says that it is the one in use. The listeners below are on the buttons of
// each chat's message box and on those of the channel's header. They hear every press in the window, and the press goes on
// as if they weren't there. Theirs is the "bubble" turn, after whatever is drawn over the chats: a window that takes the
// press keeps it. A menu doesn't (ChatAreas says how it is noticed). Which box has the keyboard's focus can't be read, so after Tab the last press or typing counts.
void (*g_chat_press)(uint64_t id, bool sure) = nullptr;
void __fastcall chat_press(void* data, uint8_t* ev, uint8_t phase, void* hitbox, void*, void*) {
    float at[2], box[4];
    if (phase == kPhaseCapture) { g_areas.start(GetTickCount64()); return; }
    if (!g_chat_press || phase != kPhaseBubble || !read_place(ev, hitbox, at, box)) return;
    if (const auto hit = g_areas.press(box, at[0], at[1])) g_chat_press((uint64_t)(uintptr_t)data, hit == ChatAreas::kIn);
}
void __fastcall header_press(void*, uint8_t* ev, uint8_t phase, void* hitbox, void*, void*) {
    float at[2], box[4];
    if (phase == kPhaseCapture && read_place(ev, hitbox, at, box)) g_areas.header(box, GetTickCount64());
}
void __fastcall layer_press(void*, uint8_t* ev, uint8_t phase, void* hitbox, void* window, void*) {
    if (phase != kPhaseCapture) return;
    if (const Press p = read_press(ev, hitbox, window); p.ok) g_areas.layer(p.hovered, GetTickCount64());
}
const void* const kLayerPressVtable[6] = {(void*)&noop_drop, (void*)0, (void*)1, (void*)&layer_press, (void*)&layer_press, (void*)&layer_press};
constexpr float kLayerReach = 8000;   // to each side of the box's buttons: further than any window
const void* const kChatPressVtable[6] = {(void*)&noop_drop, (void*)0, (void*)1, (void*)&chat_press, (void*)&chat_press, (void*)&chat_press};
const void* const kHeaderPressVtable[6] = {(void*)&noop_drop, (void*)0, (void*)1, (void*)&header_press, (void*)&header_press, (void*)&header_press};
struct AreaCtx { uint64_t id; const void* vtable; };
void add_area_listener(uint8_t* div, void* ctx) {
    const AreaCtx& a = *(const AreaCtx*)ctx;
    uint8_t* inter = *(uint8_t**)(div + 8);
    g_push(inter + g_mouse_down_list, (void*)(uintptr_t)a.id, a.vtable);
}

// A right-click listener on one of Phoenix's own elements (ui_inject's element context menus): a
// right press is reported like a plugin element's (button 2) and stops there; others go on to Phoenix.
void __fastcall ui_ctx_press(void* data, uint8_t* ev, uint8_t phase, void* hitbox, void* window, void* app) {
    if (!g_ui_press || phase != kPhaseBubble) return;
    Press p = read_press(ev, hitbox, window);
    if (!p.ok || !p.hovered || p.button != kButtonRight) return;
    SEH_TRY { g_last_press = *(const uint64_t*)(ev + kEvPosition); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {}
    g_ui_press((uint64_t)(uintptr_t)data, 2, p.clicks);
    stop_guarded(app);
}
const void* const kUiCtxPressVtable[6] = {(void*)&noop_drop, (void*)0, (void*)1, (void*)&ui_ctx_press, (void*)&ui_ctx_press, (void*)&ui_ctx_press};
void add_ctx_listener(uint8_t* div, void* ctx) {
    uint8_t* inter = *(uint8_t**)(div + 8);
    g_push(inter + g_mouse_down_list, (void*)(uintptr_t)*(const uint64_t*)ctx, kUiCtxPressVtable);
}

// A plugin's colour behind a message row (click_actions_set_row_tint).
uint32_t (*g_row_tint)(uint64_t message) = nullptr;
#ifdef __linux__
// How a plugin wants a message's pictures (click_actions_set_row_images).
GreyImages (*g_row_images)(uint64_t message, std::vector<GreyAttachment>* attachments) = nullptr;
// On a row with grey pictures: the one under the mouse has its colours back.
void grey_move(void* data, uint8_t* ev, uint8_t phase, void* hitbox, void* window, void*) {
    if (phase != kPhaseBubble) return;
    float at[2];   // MouseMoveEvent's position, as MouseDownEvent's (kEvPosition)
    if (!read_bytes(ev + kEvPosition, at, sizeof at)) return;
    if (grey_images_mouse((uint64_t)(uintptr_t)data, at[0], at[1], hovered_guarded(hitbox, window) == 1))
        native_page_request_redraw();
}
const void* const kGreyMoveVtable[6] = {(void*)&noop_drop, (void*)0, (void*)1, (void*)&grey_move, (void*)&grey_move, (void*)&grey_move};
#endif

struct WrapCtx { uint64_t id; bool listen; uint32_t tint; bool grey; };
void add_listener(uint8_t* div, void* ctx) {
    const WrapCtx& w = *(const WrapCtx*)ctx;
    if (w.tint) native_div_background(div, w.tint);
    uint8_t* inter = *(uint8_t**)(div + 8);
#ifdef __linux__
    if (w.grey && g_fn[S_HOVERED] && g_mouse_move_list)
        g_push(inter + g_mouse_move_list, (void*)(uintptr_t)w.id, kGreyMoveVtable);
#endif
    if (!w.listen) return;
    g_push(inter + g_mouse_down_list, (void*)(uintptr_t)w.id, kPressVtable);
    if (g_key_rows && g_mouse_move_list) g_push(inter + g_mouse_move_list, (void*)(uintptr_t)w.id, kKeyMoveVtable);
}
bool wrap_guarded(void* sret, uint64_t id, bool listen, uint32_t tint, bool grey = false) {
    SEH_TRY {
        WrapCtx c{id, listen, tint, grey};
        return native_page_wrap(sret, &add_listener, &c);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

bool wanted() {
    static ULONGLONG last = 0;
    static bool on = false;
    ULONGLONG now = GetTickCount64();
    if (now - last > 1000) {
        last = now;
        // QuickReply's Reply / Edit run from a message row's listener too (key_move).
#ifndef __linux__   // no plugin keybinds there yet (click_actions_run_later)
        g_key_rows = cinder_plugin_enabled("QuickReply", false);
#endif
        g_ctrl_clicks = cinder_plugin_enabled("RevealAllSpoilers", false);
        on = g_key_rows || g_ctrl_clicks || cinder_plugin_enabled("MessageClickActions", false);
    }
    if (g_two_chats) return true;   // the rows say where each chat is
    return on;
}

#ifdef __linux__
void* row_render_hook(void* sret, uint8_t* row, void* a2, void* a3, void* a4, void* a5, float f0, uint64_t s0,
                      uint64_t s1, uint64_t s2, uint64_t s3) {
    void* r = g_row_orig(sret, row, a2, a3, a4, a5, f0, s0, s1, s2, s3);
    if (!g_on || g_failed || !native_page_ready()) return r;
    uint64_t id = read_u64(row + g_row_id);
    if (!id) return r;
    if (!plausible_snowflake(id)) {
        g_failed = true;
        vp_log("clicks: row+%#zx holds %#llx, no message id: the row's layout moved, message clicks off", g_row_id, (unsigned long long)id);
        return r;
    }
    ui_inject_message(sret, id);   // message accessories, under the row's content
    const uint32_t tint = g_row_tint ? g_row_tint(id) : 0;
    std::vector<GreyAttachment> files;
    const GreyImages images = g_row_images && grey_images_ready() ? g_row_images(id, &files) : GreyImages::none;
    const bool listen = wanted(), grey = images != GreyImages::none;
    if (!listen && !tint && !grey) return r;
    static bool logged = false;   // UI thread only
    if (!logged) { logged = true; vp_log("clicks: first message row wrapped (%llu)", (unsigned long long)id); }
    if (!wrap_guarded(sret, id, listen, tint, grey)) {
        g_failed = true;
        vp_log("clicks: wrapping a message row faulted, message clicks off");
    } else if (grey) {
        grey_images_wrap(sret, id, images, std::move(files));
    }
    return r;
}
#else
void* __fastcall row_render_hook(void* sret, uint8_t* row, uint8_t* a2, void* a3, uint64_t s0, uint64_t s1, uint64_t s2,
                                 uint64_t s3, uint64_t s4, uint64_t s5, uint64_t s6, uint64_t s7) {
    void* r = g_row_orig(sret, row, a2, a3, s0, s1, s2, s3, s4, s5, s6, s7);
    if (!g_on || g_failed || !native_page_ready()) return r;
    uint64_t id = read_u64(row + g_row_id);
    if (!id) return r;
    ui_inject_message(sret, id);   // message accessories, under the row's content
    const uint32_t tint = g_row_tint ? g_row_tint(id) : 0;
    const bool listen = wanted();
    if (!listen && !tint) return r;
    long off = scan_type(a2, 0x1000);
    uint8_t h[0x20];
    if (off >= 0x10 && read_bytes(a2 + off - 0x10, h, 0x20) && valid_handle(h)) {
        note_pane(h, "row frame");
        std::lock_guard<std::mutex> lk(g_pane_mu);
        g_row_panes.note(id, h);
    }
    static std::atomic<int> rows{0};
    if (rows.fetch_add(1) < 5) vp_log("clicks: row %llu rendered, pane type id at a2%+ld", (unsigned long long)id, off);
    if (!wrap_guarded(sret, id, listen, tint)) {
        g_failed = true;
        vp_log("clicks: wrapping a message row faulted, message clicks off");
    }
    return r;
}
#endif

}  // namespace

// What a plugin draws behind a message's row: 0xRRGGBBAA, 0 for nothing. Asked on the UI thread for
// every row drawn, so it must be cheap. Changing the answer needs a redraw.
void click_actions_set_row_tint(uint32_t (*tint)(uint64_t message)) { g_row_tint = tint; }
#ifdef __linux__
// The same for the message's pictures (ui/grey_images.h).
void click_actions_set_row_images(GreyImages (*images)(uint64_t message, std::vector<GreyAttachment>* attachments)) { g_row_images = images; }
#endif
// Whether rows can be tinted on this build: the row hook is in and every check passed.
bool click_actions_rows() { return g_on && !g_failed && native_page_ready(); }
#ifdef __linux__
bool click_actions_row_images() { return click_actions_rows() && grey_images_ready(); }
#endif

// Called by the message menu builder with its context: *ctx is the pane handle (0x20 bytes).
void click_actions_note_menu(uint8_t* ctx) {
    if (!g_have_type) return;
    uint8_t* p = (uint8_t*)read_u64(ctx);
    uint8_t h[0x20];
    if (p && read_bytes(p, h, 0x20) && valid_handle(h)) note_pane(h, "message menu");
}

#ifdef __linux__
// Called as a chat bar is built, with its Context<ChatPaneView> {&mut App, WeakEntity<ChatPaneView>}
// and the channel the pane shows (0: not known).
void click_actions_note_chat_bar(const uint8_t* cx, uint64_t channel) {
    uint8_t h[0x20];
    if (!g_on || !read_bytes(cx + 8, h, sizeof h) || !valid_handle(h)) return;
    note_pane(h, "chat bar");
    std::lock_guard<std::mutex> lk(g_pane_mu);
    g_panes.note(channel, h);
}

// Clicks on plugin elements (ui_inject) on Linux, apart from message clicks: Phoenix's
// Hitbox::is_hovered and the listener offsets from the symbol map (phxpatch _lx_listener_fields),
// and Cinder's own push (Phoenix's Linux build allocates with malloc/free).
static void* lx_alloc8(size_t align, size_t size) {
    void* p = nullptr;
    return posix_memalign(&p, align < sizeof(void*) ? sizeof(void*) : align, size) == 0 ? p : nullptr;
}
static void lx_free(void* p, size_t, size_t) { free(p); }
static void plugin_clicks_linux() {
    uint8_t* hovered = cinder_symbol_opt("click_hitbox_is_hovered");
    int64_t down = cinder_field("listeners_mouse_down", kNoField), prop = cinder_field("app_propagate", kNoField);
    if (!hovered || down <= 0 || down >= 0x1000 || prop <= 0 || prop >= 0x4000) {
        vp_log("clicks: Hitbox::is_hovered or the listener offsets not found, plugin elements take no clicks");
        return;
    }
    g_fn[S_HOVERED] = hovered;
    g_mouse_down_list = (size_t)down;
    g_app_propagate = (size_t)prop;
    g_alloc = &lx_alloc8;
    g_dealloc = &lx_free;
    g_push = &own_push;
    // As on Windows: gpui keeps mouse-move 0x48 after mouse-down, anything else is not that Vec.
    int64_t move = cinder_field_opt("listeners_mouse_move", kNoField);
    g_mouse_move_list = move < 0x1000 && move == down + 0x48 ? (size_t)move : 0;
    vp_log("clicks: plugin element clicks on (mouse-down listeners at +%#llx, propagate at App+%#llx), hovers %s",
           (unsigned long long)down, (unsigned long long)prop, g_mouse_move_list ? "on" : "off (mouse-move listeners not found)");
}
#endif

bool click_actions_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) { vp_log("clicks: Phoenix's image not known, clicks off"); return false; }
#ifdef __linux__
    plugin_clicks_linux();
#endif
#ifdef _WIN32
    // The listener Vecs and App's propagate byte from the map (fields listeners_mouse_down,
    // listeners_mouse_move and app_propagate: 0x198, 0x1e0 and 0x5f0 on 2.0.101321 and 2.0.101652,
    // 0x198, 0x1e0 and 0x5f8 on 2.0.101989), and the Shift byte from the field window_modifiers.
    bool old_layout = false;
    {
        int64_t down = cinder_field("listeners_mouse_down", kMouseDownList), prop = cinder_field("app_propagate", kAppPropagate);
        if (down <= 0 || down >= 0x1000 || prop <= 0 || prop >= 0x4000) {
            vp_log("clicks: the listener offsets are unknown on this build, plugin element and message clicks off");
            return false;
        }
        g_mouse_down_list = (size_t)down;
        g_app_propagate = (size_t)prop;
        old_layout = down == (int64_t)kMouseDownList && prop == (int64_t)kAppPropagate;
        // gpui keeps mouse-move 0x48 after mouse-down (down, up, pressure, move); anything else is
        // not the Vec Cinder's move closures belong in.
        int64_t move = cinder_field("listeners_mouse_move", kMouseMoveList);
        g_mouse_move_list = move > 0 && move < 0x1000 && move == down + 0x48 ? (size_t)move : 0;
        if (!g_mouse_move_list)
            vp_log("clicks: the mouse-move listeners are unknown on this build, onMouseEnter/Leave and keybind commands off");
        // Plugin element clicks need only Hitbox::is_hovered and a way to push a listener.
        g_fn[S_HOVERED] = cinder_symbol_opt("click_hitbox_is_hovered");
        if ((g_fn[S_PUSH] = cinder_symbol_opt("click_listeners_push"))) {
            g_push = (push_t)g_fn[S_PUSH];
        } else {
            g_alloc = (alloc_t)cinder_symbol_opt("ui_alloc_or_oom");
            if (!g_alloc && (g_rust_alloc = (rust_alloc_t)cinder_symbol_opt("rust_alloc"))) g_alloc = &alloc_from_rust;   // 2.0.101989
            g_dealloc = (dealloc_t)cinder_symbol_opt("rust_dealloc");
            if (g_alloc && g_dealloc) g_push = &own_push;
        }
        if (!g_fn[S_HOVERED] || !g_push) {
            g_push = nullptr;
            vp_log("clicks: Hitbox::is_hovered or a listener push not found, plugin elements take no clicks and message clicks off");
            return false;
        }
        vp_log("clicks: plugin element clicks on (mouse-down listeners at +%#zx, mouse-move +%#zx, propagate at App+%#zx%s)",
               g_mouse_down_list, g_mouse_move_list, g_app_propagate, g_fn[S_PUSH] ? "" : ", Cinder pushes itself");
    }
#endif
#ifdef __linux__
    // Rust's Linux build keeps the TypeId apart from the type's name: the finder takes it from the
    // closures that compare it, right where they name the type.
    if (uint8_t* id = cinder_symbol_opt("chat_pane_type_id")) g_have_type = read_bytes(id, g_pane_type, 16);
#else
    char name[sizeof kPaneName - 1];
    for (uint8_t* id : {cinder_symbol_opt("chat_pane_type_id"), exe + kPaneTypeIdRva}) {
        if (id && read_bytes(id + 0x10, name, sizeof name) && memcmp(name, kPaneName, sizeof name) == 0) {
            g_have_type = read_bytes(id, g_pane_type, 16);
            break;
        }
    }
#endif
    if (!g_have_type) { vp_log("clicks: ChatPaneView type id not found on this build, message clicks off"); return false; }
    for (int i = 0; i < S_COUNT; i++) {
        if (g_fn[i]) continue;   // Windows: Hitbox::is_hovered and the push, above
        char sym[64];
        snprintf(sym, sizeof sym, "click_%s", kSpecs[i]);
        uint8_t* p = cinder_symbol_opt(sym);
        if (!p && (i == S_PUSH || i == S_MODS)) continue;   // inlined since 2.0.101652: handled below
        if (!p) { vp_log("clicks: %s not found on this build, message clicks off", kSpecs[i]); return false; }
        g_fn[i] = p;
    }
    if (g_push) {
        // Windows: chosen above; Linux: Cinder's push with malloc/free (plugin_clicks_linux)
        if (g_fn[S_PUSH]) g_push = (push_t)g_fn[S_PUSH];
    } else if (g_fn[S_PUSH]) {
        g_push = (push_t)g_fn[S_PUSH];
    } else {
        g_alloc = (alloc_t)cinder_symbol_opt("ui_alloc_or_oom");
        g_dealloc = (dealloc_t)cinder_symbol_opt("rust_dealloc");
        if (!g_alloc || !g_dealloc) { vp_log("clicks: listeners_push and the allocator not found, message clicks off"); return false; }
        g_push = &own_push;
        vp_log("clicks: listener push inlined on this build, Cinder pushes itself");
    }
    // msg_command_mods starts with `mov eax, [r9 + disp32]` (the modifier block); Shift is 2 bytes in.
    // 2.0.101652 inlines it (the block is still at window+0x413e there).
#ifdef _WIN32
    {
        int64_t mods = cinder_field_opt("window_modifiers", 0);   // 0x413e, 0x43c8 on 2.0.101989
        if (old_layout && mods > 0 && (size_t)mods + 2 != kShiftBaseline) {
            vp_log("clicks: window_modifiers %#llx disagrees with the known layout's, using %#zx", (long long)mods,
                   kShiftBaseline - 2);
            mods = (int64_t)(kShiftBaseline - 2);
        }
        g_shift_off = g_fn[S_MODS] ? *(const uint32_t*)(g_fn[S_MODS] + 12) + 2
                    : mods > 0 && mods < 0x10000 ? (size_t)mods + 2 : old_layout ? kShiftBaseline : 0;
        if (!g_shift_off) vp_log("clicks: the window's Shift byte is unknown on this build, Reply always mentions");
    }
#else
    {
        int64_t mods = cinder_field("window_modifiers", kNoField);
        g_shift_off = mods > 0 && mods < 0x10000 ? (size_t)mods + 2 : 0;
        if (!g_shift_off) vp_log("clicks: the window's modifiers are unknown on this build, Reply always mentions");
    }
#endif
#ifdef __linux__
    int64_t row_id = cinder_field("row_message_id", kNoField);
    if (!g_push) { vp_log("clicks: no way to add listeners on this build, message clicks off"); return false; }
#else
    int64_t row_id = cinder_field("row_message_id", kRowIdBaseline);
#endif
    if (row_id < 0) { vp_log("clicks: the row's message id offset is unknown on this build, message clicks off"); return false; }
    g_row_id = (size_t)row_id;
    MH_STATUS st = MH_CreateHook(g_fn[S_ROW], (void*)&row_render_hook, (void**)&g_row_orig);
    if (st == MH_OK) st = cinder_enable_hook(g_fn[S_ROW]);
    vp_log("clicks: row render hook @ +%#llx: %s (shift at window+%#zx, message id at row+%#zx)",
           (unsigned long long)(g_fn[S_ROW] - exe), MH_StatusToString(st), g_shift_off, g_row_id);
    g_on = st == MH_OK;
#ifdef __linux__
    if (g_on) grey_images_install();
#endif
    return g_on;
}

// Whether replies and edits from a keybind can run (QuickReply takes its keys only then).
bool click_actions_on() {
#ifdef __linux__
    return false;   // click_actions_run_later
#endif
    return g_on && !g_failed && g_mouse_move_list;
}

// Reply / Edit commands a plugin's onKeyDown queued ({"cmds": [...]}, as from a message click): run
// from the next mouse move Phoenix's window sees (key_move), which this posts at the cursor. With
// "settle": N (a jump to the message was opened in the same keypress), they wait N ms, and so do the
// commands of later presses until then (ui/key_settle.h), so the reply or edit starts in the view
// the jump opened rather than racing it.
void click_actions_run_later(const std::string& res) {
    if (!g_on || g_failed || !g_mouse_move_list) {
        static std::atomic<bool> told{false};
        if (!told.exchange(true))
            vp_log("clicks: keybind commands dropped: %s", g_failed ? "message clicks hit a fault this session"
                   : !g_on ? "message clicks are off on this build" : "the mouse-move listeners are unknown");
        return;
    }
    if (ui_inject_chat_unsure()) {   // no reply at all is better than one in the other chat
        vp_log("clicks: keybind commands dropped: which of the two chats is meant isn't certain");
        return;
    }
    unsigned settle = 0;
    {
        auto j = nlohmann::json::parse(res, nullptr, false);
        if (j.is_object() && j.contains("settle") && j["settle"].is_number_unsigned())
            settle = (unsigned)std::min<uint64_t>(2000, j["settle"].get<uint64_t>());
    }
    uint64_t post_in = 0, at = 0;
    {
        std::lock_guard<std::mutex> lk(g_key_mu);
        g_key_cmds = res;
        at = g_key_cmds_at = g_key_settle.queue(GetTickCount64(), settle, &post_in);
    }
#ifdef _WIN32
    auto post = [] {
        HWND w = GetForegroundWindow();
        DWORD pid = 0;
        GetWindowThreadProcessId(w, &pid);
        if (!w || pid != GetCurrentProcessId()) { vp_log("clicks: keybind commands but Phoenix isn't in front"); return; }
        POINT pt{};
        GetCursorPos(&pt);
        ScreenToClient(w, &pt);
        // Phoenix skips a move to where the mouse already is, so one pixel over and back.
        PostMessageW(w, WM_MOUSEMOVE, 0, MAKELPARAM((short)(pt.x + 1), (short)pt.y));
        PostMessageW(w, WM_MOUSEMOVE, 0, MAKELPARAM((short)pt.x, (short)pt.y));
    };
    if (post_in == KeySettle::kNone) return;   // the move already on its way finds them
    if (!post_in) return post();
    try {
        // Until key_move's clock reads `at`: Sleep alone can return a tick early, and the move would
        // be skipped with nothing to post another (the 1-in-4 stuck settle).
        std::thread([post, at] {
            if (!key_settle_wait(at, [] { return (uint64_t)GetTickCount64(); }, [](uint64_t n) { Sleep((DWORD)n); }))
                vp_log("clicks: the tick clock didn't reach the settle deadline, posting the move anyway");
            post();
        }).detach();
    } catch (const std::exception& e) {
        // They still run on the next mouse move after the settle (the user's own); 2 s later they're dropped.
        static std::atomic<bool> told{false};
        if (!told.exchange(true)) vp_log("clicks: couldn't start the settle timer (%s), keybind commands wait for a mouse move", cinder_error_kind(e).c_str());
    }
#else
    (void)post_in; (void)at;
    vp_log("clicks: keybind commands are not run on this platform yet");
#endif
}

// Drops keybind commands that haven't run yet (the channel changed or their plugin stopped while a
// jump settled). Whether any were waiting.
bool click_actions_drop_key_commands() {
    std::lock_guard<std::mutex> lk(g_key_mu);
    bool had = !g_key_cmds.empty();
    g_key_cmds.clear();
    return had;
}

// Whether click_actions_add_press works on this build.
bool click_actions_takes_presses() { return g_push && g_fn[S_HOVERED]; }

// A mouse-down listener on a Div (its boxed Interactivity at div+8), for plugin elements.
bool click_actions_add_press(uint8_t* div, uint64_t id, void (*handler)(uint64_t id, int button, uint64_t clicks)) {
    if (!g_push || !g_fn[S_HOVERED]) return false;
    g_ui_press = handler;
    SEH_TRY {
        uint8_t* inter = *(uint8_t**)(div + 8);
        g_push(inter + g_mouse_down_list, (void*)(uintptr_t)id, kUiPressVtable);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

// With two chats open (`two`): reports presses into the chat whose box has this button (`any`, an AnyElement; with `handler`),
// or learns from the header's buttons where the headers are (without). False: it faulted.
void click_actions_two_chats(bool two) { g_two_chats = two; }
bool click_actions_add_chat_press(void* any, uint64_t id, void (*handler)(uint64_t id, bool sure)) {
    if (!g_two_chats || !g_on || g_failed || !g_push) return true;
    if (handler) g_chat_press = handler;
    AreaCtx a{id, handler ? kChatPressVtable : kHeaderPressVtable};
    AreaCtx layer{0, kLayerPressVtable};
    SEH_TRY {
        if (handler) native_page_wrap_marker(any, 2 * kLayerReach, &add_area_listener, &layer, -kLayerReach);
        return native_page_wrap(any, &add_area_listener, &a);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// Whether the element with this click id is under the mouse (UI thread, building it).
bool click_actions_hovered(uint64_t id) {
    if (g_hover_ended.load(std::memory_order_relaxed)) return false;
    auto it = g_hovered.find(id);
    return it != g_hovered.end() && it->second;
}
// Any thread: nothing is hovered any more, until the next mouse move.
void click_actions_hover_end() { g_hover_ended = true; }

// A mouse-move listener on a Div for onMouseEnter / onMouseLeave (see ui_move).
bool click_actions_add_hover(uint8_t* div, uint64_t id, void (*handler)(uint64_t id, bool on)) {
    if (!g_push || !g_fn[S_HOVERED] || !g_mouse_move_list) return false;
    g_ui_hover = handler;
    SEH_TRY {
        uint8_t* inter = *(uint8_t**)(div + 8);
        g_push(inter + g_mouse_move_list, (void*)(uintptr_t)id, kUiMoveVtable);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

// A mouse-move listener for hover tooltips (ui/tooltip.cpp): it sees every move in the window and
// passes on the event, its Div's hitbox and whether that hitbox is hovered. It takes the capture
// phase: gpui calls every listener then, before any element can stop the move (an element that
// blocks the mouse stops it in the bubble phase, and the host is drawn before the lists it serves). The closure holds no
// Cinder state (its data is a constant, its code is in this DLL, never unloaded); the handler is a
// function of tooltip.cpp's, which checks what it reads.
namespace {
void (*g_tip_move)(const uint8_t* ev, const uint8_t* hitbox, int hovered, void* window, void* app) = nullptr;
void __fastcall tip_move(void*, uint8_t* ev, uint8_t phase, void* hitbox, void* window, void* app) {
    if (!g_tip_move || phase != kPhaseCapture || !ev || !hitbox) return;
    int h = hovered_guarded(hitbox, window);
    if (h < 0) return;
    g_tip_move(ev, (const uint8_t*)hitbox, h, window, app);
}
const void* const kTipMoveVtable[6] = {(void*)&noop_drop, (void*)0, (void*)1, (void*)&tip_move, (void*)&tip_move, (void*)&tip_move};
}  // namespace

bool click_actions_add_move(uint8_t* div, void (*handler)(const uint8_t* ev, const uint8_t* hitbox, int hovered, void* window, void* app)) {
    if (!g_push || !g_fn[S_HOVERED] || !g_mouse_move_list || !div) return false;
    g_tip_move = handler;
    SEH_TRY {
        uint8_t* inter = *(uint8_t**)(div + 8);
        if (!inter) return false;
        g_push(inter + g_mouse_move_list, (void*)(uintptr_t)1, kTipMoveVtable);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

// The window position of the last press on a plugin element (false before the first).
bool click_actions_last_press(float* x, float* y) {
    uint64_t v = g_last_press.load();
    if (!v) return false;
    memcpy(x, &v, 4);
    memcpy(y, (const uint8_t*)&v + 4, 4);
    return true;
}

// A right-click on the bottom `height` px of a Div of Phoenix's is reported as click id `id`, button 2.
// Nothing in the Div moves, and every other press goes on to what is there.
bool click_actions_overlay_context(void* div, float height, uint64_t id, void (*handler)(uint64_t id, int button, uint64_t clicks)) {
    if (!g_push || !g_fn[S_HOVERED]) return false;
    g_ui_press = handler;
    SEH_TRY {
        return native_div_overlay_bottom(div, height, &add_ctx_listener, &id);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

// Wraps Phoenix's absolutely positioned element in sret (`height` tall, at the bottom of its parent)
// in a Div whose right-click is reported as click id `id`, button 2.
bool click_actions_wrap_context(void* sret, float height, uint64_t id, void (*handler)(uint64_t id, int button, uint64_t clicks)) {
    if (!g_push || !g_fn[S_HOVERED]) return false;
    g_ui_press = handler;
    SEH_TRY {
        return native_page_wrap_bottom(sret, height, &add_ctx_listener, &id);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}
