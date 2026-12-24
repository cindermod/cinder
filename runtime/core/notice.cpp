// Vencord's notices (@api/Notices showNotice): Discord's bar across the top of the window, with a
// text, a button and a close button, shown in Phoenix's own notice bar.
//
// Phoenix 2.0.101321 keeps one free-text notice, the "shown notice" (shown_notice.rs; Phoenix only
// uses it for "Failed to launch game", in red with a Dismiss button), in an App-global slot per
// account scope (a, b):
//   shown_notice_get (0x72e0f72): (Option<ShownNotice>* out, a, b, App*), a clone of the slot. The
//     window's notice list calls it every frame, so a detour learns (a, b) and whether ours is up.
//   shown_notice_set (0x72e0ee1): (a, b, ShownNotice* moved, App*), stores it and refreshes windows.
//   shown_notice_clear (0x72e10c0): ({u32 1, pad, a, b}*, u8, App*), empties that scope's slot.
//   ShownNotice (0x30): String text {cap, ptr, len}; Option<String> key (unused by Phoenix: Cinder
//     puts "cinder:<id>" there to recognise its notice). Strings are made with Phoenix's own
//     String::clone (0x9cafef0, (out, &String)) so Phoenix's allocator can free them.
//   Its renderer (0x641b65a, the get call returns to 0x641b6ab) builds a MessageNotice with
//   message_notice_new (0x64b5ede): (out 0x98, id, id_len, u8 colour, String* text, SmolStr* label).
//   MessageNotice +0x58: optional second button label (SmolStr, tag 0xff = None), +0x70/+0x78 its
//   click handler (Box<dyn Fn(&ClickEvent, &mut Window, &mut App)>: data, vtable).
//   The Dismiss button's click closure is 0x65d4660 (self {a, b}, event, window, App*).
// For Cinder's notice the colour argument is replaced (Vencord's NoticeColors map to the same enum)
// and the second button is added; Dismiss is the close button. Dismissing Cinder's notice clears
// it without Phoenix's own dismiss (which reports a game-launch failure event).
// Each account has its slot, so what Cinder put there is kept per slot too: a notice left in one account
// neither hides the one that stays (keep) in another, nor is lost when a notice is closed there.
// Phoenix empties the slot when you go to another channel (its own notice is about what you just did);
// Cinder's stays until it is closed, as with Vencord, so it is put back at the next lookup. That is the one
// that decides which bar there is: the renderer isn't called for an empty slot.
#include "core/notice.h"
#include "core/smolstr.h"
#include "core/symbols.h"
#include "core/utf8_text.h"
#include "ui/native_page.h"
#include "MinHook.h"
#include <windows.h>
#include "core/seh.h"
#include <intrin.h>
#include <atomic>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <mutex>
#include <string>

#include "core/log.h"

namespace {

constexpr uint32_t kRenderRet = 0x641b6ab;   // return address of the renderer's get call (2.0.101321)
const uint8_t* g_render_ret = nullptr;      // per build: symbol shown_notice_render_ret

struct RString { uint64_t cap; const uint8_t* ptr; uint64_t len; };
struct ShownNotice { RString text; RString key; };

using Get = uint64_t (*)(void* out, uint64_t a, uint64_t b, void* app);
using Set = void (*)(uint64_t a, uint64_t b, ShownNotice* v, void* app);
using Clear = void (*)(const uint64_t* sel, uint8_t flag, void* app);
using Clone = void (*)(RString* out, const RString* src);
#ifdef __linux__
// String::clone there: Phoenix's allocator is malloc (core/symbols.cpp), so a String of ours is one of its own.
void clone_malloc(RString* out, const RString* src) {
    void* p = src->len ? malloc(src->len) : nullptr;
    if (p) memcpy(p, src->ptr, src->len);
    *out = p ? RString{src->len, (const uint8_t*)p, src->len} : RString{0, (const uint8_t*)1, 0};
}
#endif
using New = void* (*)(void* out, const char* id, size_t id_len, uint8_t colour, void* text, void* label);
using Click = void (*)(void* self, void* event, void* window, void* app);

Get g_get_orig = nullptr;
Set g_set = nullptr;
Clear g_clear = nullptr;
Clone g_clone = nullptr;
New g_new_orig = nullptr;
Click g_dismiss_orig = nullptr;
uint8_t* g_exe = nullptr;
bool g_ok = false;

// back: the notice that stays, put back into the free slot of account scope (a, b).
struct Op { bool show; uint64_t id; std::string text, button; int colour; bool keep = false, back = false; uint64_t a = 0, b = 0; };
std::mutex g_mu;
std::deque<Op> g_ops;
std::atomic<bool> g_pending{false};

// UI thread only:
struct Slot {
    uint64_t a = 0, b = 0;     // the account scope
    uint64_t id = 0;           // Cinder's notice in it (0: none / not ours)
    std::string text, button;  // its text, and its second button's label ("" = none)
    int colour = 4;
    bool closed = false;       // the notice that stays was dismissed here
    uint64_t back_at = 0;      // when that one was last put back here
};
std::deque<Slot> g_slots;      // one per account scope Cinder had something to do with
Op g_keep{};                   // a notice that stays until it is dismissed, in each account (id 0: none)
thread_local bool t_busy = false;
thread_local uint64_t t_rendering = 0;               // id of the notice being drawn, and its scope
thread_local uint64_t t_rendering_a = 0, t_rendering_b = 0;
NoticeListener g_listener;

bool is_some(uint64_t cap) { return cap <= 0x7fffffffffffffffull; }

// The id in a slot value, 0 if empty or not Cinder's.
uint64_t ours(const uint8_t* opt) {
    const ShownNotice* n = (const ShownNotice*)opt;
    if (!is_some(n->text.cap) || !is_some(n->key.cap) || !n->key.ptr || n->key.len < 8 || n->key.len > 40) return 0;
    if (memcmp(n->key.ptr, "cinder:", 7) != 0) return 0;
    return strtoull(std::string((const char*)n->key.ptr + 7, n->key.len - 7).c_str(), nullptr, 10);
}

// Whether a slot value read by the renderer holds no notice.
bool empty(const void* opt) {
    SEH_TRY { return !is_some(((const ShownNotice*)opt)->text.cap); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
    return false;
}

Slot* find_slot(uint64_t a, uint64_t b) {
    for (Slot& s : g_slots) if (s.a == a && s.b == b) return &s;
    return nullptr;
}
Slot& slot_of(uint64_t a, uint64_t b) {
    if (Slot* s = find_slot(a, b)) return *s;
    g_slots.emplace_back();
    g_slots.back().a = a;
    g_slots.back().b = b;
    return g_slots.back();
}
// A notice that stays, new: no account has dismissed it yet, or was tried with it.
void set_keep(const Op& op) {
    if (op.id != g_keep.id)
        for (Slot& s : g_slots) {
            s.closed = false;
            s.back_at = 0;
        }
    g_keep = op;
}

RString phoenix_string(const std::string& s) {
    RString fake{s.size(), (const uint8_t*)s.data(), s.size()}, out{};
    g_clone(&out, &fake);
    return out;
}

void put(const Slot& s, uint64_t id, const std::string& text, void* app) {
    ShownNotice v{phoenix_string(text), phoenix_string("cinder:" + std::to_string(id))};
    g_set(s.a, s.b, &v, app);
}

void run_ops(uint64_t a, uint64_t b, void* app) {
    std::deque<Op> ops;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        ops.swap(g_ops);
        g_pending = false;
    }
    for (Op& op : ops) {
        if (op.show) {
            Slot& s = op.back ? slot_of(op.a, op.b) : slot_of(a, b);
            if (op.back && (op.id != g_keep.id || s.id || s.closed)) continue;   // (dismissed or replaced meanwhile)
            put(s, op.id, op.text, app);
            s.id = op.id;
            s.text = op.text;
            s.button = op.button;
            s.colour = op.colour;
            if (op.keep && !op.back) {
                set_keep(op);
                s.closed = false;
            }
            vp_log("notice: shown #%llu", (unsigned long long)op.id);
            continue;
        }
        // Taken back: out of every account it is in.
        bool kept = op.id && op.id == g_keep.id;
        for (Slot& s : g_slots) {
            if (!s.id || (op.id && s.id != op.id)) continue;
            kept |= s.id == g_keep.id;
            uint64_t sel[3] = {1, s.a, s.b};
            g_clear(sel, 0, app);
            vp_log("notice: cleared #%llu", (unsigned long long)s.id);
            s.id = 0;
        }
        if (kept) g_keep = {};
    }
}

void queue_op(Op op) {
    std::lock_guard<std::mutex> lk(g_mu);
    g_ops.push_back(std::move(op));
    g_pending = true;
    native_page_request_redraw();   // the next frame's notice lookup runs it
}

// This account's bar is looked up and is free: the notice that stays comes (back) there. Not more than
// once a second, in case it doesn't take. (Apart from hook_get: no __try beside an object to destroy.)
void bring_back(uint64_t a, uint64_t b) {
    Slot& s = slot_of(a, b);
    uint64_t now = GetTickCount64();
    if (s.closed || (s.back_at && now - s.back_at <= 1000)) return;
    s.back_at = now;
    Op op = g_keep;
    op.back = true;
    op.a = a;
    op.b = b;
    queue_op(std::move(op));
}

uint64_t hook_get(void* out, uint64_t a, uint64_t b, void* app) {
    if (g_pending.load(std::memory_order_relaxed) && !t_busy && app) {
        t_busy = true;
        run_ops(a, b, app);
        t_busy = false;
    }
    uint64_t r = g_get_orig(out, a, b, app);
    uint64_t id = 0;
    SEH_TRY { id = ours((const uint8_t*)out); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { id = 0; }
    Slot* s = t_busy ? nullptr : find_slot(a, b);
    if (s && s->id && id != s->id && app && empty(out)) {   // emptied by Phoenix (None: nothing in out to free)
        t_busy = true;
        put(*s, s->id, s->text, app);
        r = g_get_orig(out, a, b, app);
        t_busy = false;
        SEH_TRY { id = ours((const uint8_t*)out); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { id = 0; }
    }
    if (s && s->id && id != s->id) {
        // Our notice is gone (a game-launch failure took the slot...).
        uint64_t gone = s->id;
        s->id = 0;
        if (g_listener) g_listener(gone, "gone");
    }
    if ((uint8_t*)_ReturnAddress() == g_render_ret) {
        t_rendering = id;
        t_rendering_a = a;
        t_rendering_b = b;
    }
    if (g_keep.id && !t_busy && empty(out)) bring_back(a, b);
    return r;
}

// The second button's click: a zero-size closure whose data pointer, never read through, is the notice's
// id; fires the notice's callback.
void __fastcall on_button(void* self, void*, void*, void*) {
    uint64_t id = (uint64_t)self;
    for (const Slot& s : g_slots)
        if (id && s.id == id) {
            if (g_listener) g_listener(id, "button");
            return;
        }
}
const void* const kButtonVtable[6] = {nullptr, (void*)0, (void*)1, (void*)&on_button, (void*)&on_button, (void*)&on_button};

void* hook_new(void* out, const char* id, size_t id_len, uint8_t colour, void* text, void* label) {
    uint64_t mine = t_rendering;
    t_rendering = 0;
    const Slot* s = mine ? find_slot(t_rendering_a, t_rendering_b) : nullptr;
    if (!s || mine != s->id) return g_new_orig(out, id, id_len, colour, text, label);
    void* r = g_new_orig(out, id, id_len, (uint8_t)s->colour, text, label);
    uint8_t* n = (uint8_t*)out;
    if (!s->button.empty() && n[0x58] == 0xff) {
        uint8_t label2[24];
        if (cinder_smolstr_make(label2, s->button.data(), s->button.size())) {
            memcpy(n + 0x58, label2, 24);
            *(void**)(n + 0x70) = (void*)mine;
            *(const void**)(n + 0x78) = kButtonVtable;
        }
    }
    return r;
}

void hook_dismiss(void* self, void* event, void* window, void* app) {
    Slot* s = find_slot(((uint64_t*)self)[0], ((uint64_t*)self)[1]);
    if (!s || !s->id) return g_dismiss_orig(self, event, window, app);   // Phoenix's own notice
    uint64_t id = s->id;
    uint64_t sel[3] = {1, s->a, s->b};
    s->id = 0;
    if (id == g_keep.id) s->closed = true;   // in this account; in the others it is still up
    g_clear(sel, 0, app);
    vp_log("notice: #%llu closed", (unsigned long long)id);
    if (g_listener) g_listener(id, "close");
}

bool hook(uint8_t* target, void* detour, void** orig) {
    MH_STATUS st = MH_CreateHook(target, detour, orig);
    if (st == MH_OK) st = MH_EnableHook(target);
    return st == MH_OK;
}

}  // namespace

bool notice_install(uint8_t* exe) {
    g_exe = exe;
    g_render_ret = cinder_symbol_opt("shown_notice_render_ret");
    if (!g_render_ret) g_render_ret = exe + kRenderRet;
    uint8_t* get = cinder_symbol_opt("shown_notice_get");
    g_set = (Set)cinder_symbol_opt("shown_notice_set");
    g_clear = (Clear)cinder_symbol_opt("shown_notice_clear");
#ifdef __linux__
    g_clone = clone_malloc;
#else
    g_clone = (Clone)cinder_symbol_opt("string_clone");
#endif
    uint8_t* mnew = cinder_symbol_opt("message_notice_new");
    uint8_t* dismiss = cinder_symbol_opt("shown_notice_dismiss_click");
    if (!get || !g_set || !g_clear || !g_clone || !dismiss) {
        vp_log("notice: Phoenix's notice bar not found on this build, notices fall back to notifications");
        return false;
    }
    if (!hook(get, (void*)&hook_get, (void**)&g_get_orig) || !hook(dismiss, (void*)&hook_dismiss, (void**)&g_dismiss_orig)) {
        vp_log("notice: hooks failed, notices fall back to notifications");
        return false;
    }
    bool styled = mnew && hook(mnew, (void*)&hook_new, (void**)&g_new_orig);
    g_ok = true;
    vp_log("notice: ready%s", styled ? "" : " (red, no action button: message_notice_new not found)");
    return true;
}

bool notice_available() { return g_ok; }

void notice_set_listener(NoticeListener l) { g_listener = std::move(l); }

void notice_show(uint64_t id, const std::string& text, const std::string& button, int colour, bool keep) {
    if (!g_ok || !id) return;
    queue_op({true, id, utf8_cut(text, 2000), utf8_cut(button, 100), colour < 0 || colour > 12 ? 0 : colour, keep});
}

void notice_clear(uint64_t id) {
    if (!g_ok) return;
    queue_op({false, id, "", "", 0});
}
