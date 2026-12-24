// Vencord's notices (@api/Notices showNotice): Discord's bar across the top of the window, with a
// text, a button and a close button, shown in Phoenix's own notice bar.
//
// Phoenix 2.0.101321 keeps one free-text notice, the "shown notice" (shown_notice.rs; Phoenix only
// uses it for "Failed to launch game", in red with a Dismiss button), in an App-global slot per
// account scope (a, b):
//   shown_notice_get (0x72e0f72): (Option<ShownNotice>* out, a, b, App*), a clone of the slot. Its callers (2.0.101989):
//     the window's list of notices (is there one? then it's an entry of the list), the renderer below (only for that
//     entry, so never for an empty slot), the Dismiss click, and an update that only asks whether there is one. All have
//     the App (the UI thread), work with the clone and hold nothing of the slot. So a detour learns (a, b) from any of them.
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
// Discord empties the slot when it likes (opening a server is enough), and its own notices go over Cinder's. So Cinder
// keeps its notices itself (g_notes) and looks at a slot when Discord looks it up: an empty one gets the notice that belongs
// there (back), one with a notice of Discord's is left alone. A notice ends when the user closes it, when it is taken
// back (notice_clear), or when Discord goes on emptying a slot right after Cinder filled it (lost()).
// Each account has its slot, as far as Cinder knows: which notice may be in which one says NoticeStay. A scope's numbers are no
// account ids (2.0.101989), so whose it is, is learnt while one account is connected (learn()). Until then, and also when all
// accounts turn out to share one scope, a notice about one account waits once there was a second one.
#include "core/js.h"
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
#include <cstring>
#include <algorithm>
#include <deque>
#include <mutex>
#include <string>
#include <vector>

#include "core/log.h"
#include "core/hook_batch.h"

namespace {

constexpr uint32_t kRenderRet = 0x641b6ab;   // return address of the renderer's get call (2.0.101321)
const uint8_t* g_render_ret = nullptr;      // per build: symbol shown_notice_render_ret

struct RString { uint64_t cap; const uint8_t* ptr; uint64_t len; };
struct ShownNotice { RString text; RString key; };

using Get = uint64_t (*)(void* out, uint64_t a, uint64_t b, void* app);
using Set = void (*)(uint64_t a, uint64_t b, ShownNotice* v, void* app);
using Clear = void (*)(const uint64_t* sel, uint8_t flag, void* app);
using Clone = void (*)(RString* out, const RString* src);
// It takes 6 arguments; a7 and a8 are passed on in case a new Discord adds some.
using New = void* (*)(void* out, const char* id, size_t id_len, uint8_t colour, void* text, void* label, uint64_t a7, uint64_t a8);
using Click = void (*)(void* self, void* event, void* window, void* app);

Get g_get_orig = nullptr;
Set g_set = nullptr;
Clear g_clear = nullptr;
Clone g_clone = nullptr;
New g_new_orig = nullptr;
Click g_dismiss_orig = nullptr;
uint8_t* g_exe = nullptr;
bool g_ok = false;

struct Note {
    uint64_t id;
    std::string text, button;
    int colour;
    NoticeStay stay;
    uint64_t account;            // this_account: the user's id, 0 when it isn't known
    bool fresh = true;           // not in any bar yet: goes over an older one of Cinder's
    bool again = false;          // said once more, before it ended: stays closed where it was closed, but for the bar that is up
    bool bound = false;          // this_account: in the bar of scope (a, b)
    uint64_t a = 0, b = 0;
    uint64_t near_at = 0;        // when a bar it belongs in was last looked up
    bool hidden = false;         // ... long ago, while others are: the listener was told
    // Each is in the log once, so that it says why a notice wasn't seen:
    bool put = false, drawn = false, said_other = false, said_account = false;
};
std::mutex g_mu;
std::vector<Note> g_notes;       // (g_mu) those that didn't end yet, the oldest first
std::vector<uint64_t> g_ended;   // (g_mu) to be taken out of every slot
std::atomic<bool> g_pending{false};

// UI thread only:
struct Slot {
    uint64_t a = 0, b = 0;       // the account scope
    uint64_t account = 0;        // whose it is, 0: not known
    bool met = false;            // looked up while somebody was connected
    bool said_open = false;      // the log has why it isn't known
    uint64_t id = 0;             // Cinder's notice in it (0: none / not ours)
    uint64_t closed = 0;         // each_account: the notice that was closed here
    uint64_t put_at = 0;         // when a notice was last put here
    uint64_t next_at = 0;        // not again before
    int quick = 0;               // how often in a row Discord emptied it soon after
    int said = 0;                // lines in the log about that
};
std::deque<Slot> g_slots;        // one per account scope Cinder had something to do with
AccountsUp g_up{};               // the accounts at this lookup
thread_local bool t_busy = false;
thread_local uint64_t t_rendering = 0;   // id of the notice being drawn
NoticeListener g_listener;

bool is_some(uint64_t cap) { return cap <= 0x7fffffffffffffffull; }

// The id in a slot value, 0 if empty or not Cinder's.
uint64_t ours(const uint8_t* opt) {
    const ShownNotice* n = (const ShownNotice*)opt;
    if (!is_some(n->text.cap) || !is_some(n->key.cap) || !n->key.ptr || n->key.len < 8 || n->key.len > 40) return 0;
    if (memcmp(n->key.ptr, "cinder:", 7) != 0) return 0;
    return strtoull(std::string((const char*)n->key.ptr + 7, n->key.len - 7).c_str(), nullptr, 10);
}

// What a slot value read by the renderer holds: nothing, one of Cinder's (its id in *id), or else.
enum class Holds { nothing, ours, other };
Holds holds(const void* opt, uint64_t* id) {
    *id = 0;
    SEH_TRY {
        if (!is_some(((const ShownNotice*)opt)->text.cap)) return Holds::nothing;
        *id = ours((const uint8_t*)opt);
        return *id ? Holds::ours : Holds::other;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return Holds::other; }
    return Holds::other;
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
RString phoenix_string(const std::string& s) {
    RString fake{s.size(), (const uint8_t*)s.data(), s.size()}, out{};
    g_clone(&out, &fake);
    return out;
}

// Takes what ended out of every slot it is in.
void take_out(void* app) {
    std::vector<uint64_t> ended;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        ended.swap(g_ended);
        g_pending = false;
    }
    for (Slot& s : g_slots) {
        if (!s.id || std::find(ended.begin(), ended.end(), s.id) == ended.end()) continue;
        uint64_t sel[3] = {1, s.a, s.b};
        g_clear(sel, 0, app);
        vp_log("notice: cleared #%llu", (unsigned long long)s.id);
        s.id = 0;
    }
}

// The only account that is connected has this scope, unless that is in doubt: it has another one already (this one is then
// the bar of an account that is about to sign in), or a second scope waits for its account too. What is learnt stays.
void learn(Slot& s) {
    if (!g_up.any) return;
    s.met = true;
    if (!g_up.only || s.account) return;
    for (const Slot& x : g_slots) {
        if (&x == &s || (x.account ? x.account != g_up.only : !x.met)) continue;
        if (!s.said_open) vp_log("notice: whose bar this is stays open, %s", x.account ? "the account that is connected has one already" : "another one's isn't known either");
        s.said_open = true;
        return;
    }
    s.account = g_up.only;
    vp_log("notice: it is known now whose bar this is");
}
// Whether two accounts were seen with a scope each: they don't share one.
bool scopes_differ() {
    uint64_t one = 0;
    for (const Slot& s : g_slots) {
        if (s.account && one && s.account != one) return true;
        if (s.account) one = s.account;
    }
    return false;
}

// (g_mu held) Whether a notice may be in this account's bar.
bool belongs(const Note& n, const Slot& s) {
    if (n.stay == NoticeStay::each_account) return n.fresh || s.closed != n.id;
    if (n.stay == NoticeStay::any_account) return true;
    if (n.account && g_up.only && n.account != g_up.only) return false;   // its account isn't there
    if (g_up.several) return n.account && n.account == s.account && (n.account == g_up.only || scopes_differ());
    // One account so far. While that isn't sure, a notice stays where it is, and one that is in no bar yet waits.
    return (!n.bound && !g_up.unsure) || (n.bound && n.a == s.a && n.b == s.b);
}
Note* find_note(uint64_t id) {   // (g_mu held)
    for (Note& n : g_notes) if (n.id == id) return &n;
    return nullptr;
}
// (g_mu held) The notice for this bar: the newest that was in none yet, else the one that is in it, else the newest.
Note* pick(const Slot& s) {
    Note *fresh = nullptr, *here = nullptr, *any = nullptr;
    for (Note& n : g_notes) {
        if (!belongs(n, s)) continue;
        any = &n;
        if (n.fresh) fresh = &n;
        if (n.id == s.id) here = &n;
    }
    return fresh ? fresh : here ? here : any;
}

// A notice goes when Discord empties its slot this often in a row within kQuickMs, each time after a longer wait.
// (A user who clicks through channels is slower than that.)
constexpr uint64_t kQuickMs = 1000, kLongestWaitMs = 30000;
constexpr int kGiveUp = 12;

// Discord emptied the slot. false: over and over, so that notice isn't put here any more.
bool lost(Slot& s, uint64_t now) {
    const uint64_t id = s.id;
    s.id = 0;
    s.quick = now - s.put_at < kQuickMs ? s.quick + 1 : 0;
    s.next_at = s.quick <= 2 ? now : now + std::min<uint64_t>(kLongestWaitMs, 1000ull << (s.quick - 3));
    if (s.quick < kGiveUp) {
        if (s.said < 5 && ++s.said) vp_log("notice: Discord took #%llu out of the bar, it comes back", (unsigned long long)id);
        return true;
    }
    vp_log("notice: Discord keeps taking #%llu out of the bar, not shown there any more", (unsigned long long)id);
    s.quick = 0;
    std::lock_guard<std::mutex> lk(g_mu);
    if (Note* n = find_note(id); n && n->stay == NoticeStay::each_account) s.closed = id;
    else if (n) {
        g_notes.erase(g_notes.begin() + (n - g_notes.data()));
        g_ended.push_back(id);
        g_pending = true;
    }
    return false;
}

// Slots are looked up, but for kHiddenMs none that the notice belongs in: another account is up. It stays, and the next
// ones needn't wait for it.
constexpr uint64_t kHiddenMs = 3000;
void tell_hidden(const Slot& s, uint64_t now) {
    std::vector<uint64_t> tell;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        for (Note& n : g_notes) {
            if (!n.near_at || belongs(n, s)) n.near_at = now;
            else if (!n.hidden && now - n.near_at > kHiddenMs) {
                n.hidden = true;
                tell.push_back(n.id);
            }
        }
    }
    for (uint64_t id : tell) {
        vp_log("notice: #%llu is for an account that isn't up, the next ones don't wait for it", (unsigned long long)id);
        if (g_listener) g_listener(id, "hidden");
    }
}

// Why a notice that was in no slot yet doesn't come into this one.
void say_waiting(const Slot& s, bool discords) {
    std::lock_guard<std::mutex> lk(g_mu);
    for (Note& n : g_notes) {
        if (n.put) continue;
        if (discords && !n.said_other) {
            n.said_other = true;
            vp_log("notice: #%llu waits, a notice of Discord's is up", (unsigned long long)n.id);
        } else if (!discords && !n.said_account && !belongs(n, s)) {
            n.said_account = true;
            vp_log("notice: #%llu waits, it isn't for the account of this bar, or whose bar this is isn't known", (unsigned long long)n.id);
        }
    }
}

void say_drawn(uint64_t id) {
    std::lock_guard<std::mutex> lk(g_mu);
    Note* n = find_note(id);
    if (!n || n->drawn) return;
    n->drawn = true;
    vp_log("notice: #%llu is drawn", (unsigned long long)id);
}

// Discord looked this account's slot up, and it held that notice. Puts the one there that belongs there, for the next frame.
void looked_up(uint64_t a, uint64_t b, Holds what, uint64_t id, void* app) {
    Slot& s = slot_of(a, b);
    const uint64_t now = GetTickCount64();
    g_up = cinder_js_accounts_up();
    learn(s);
    tell_hidden(s, now);
    if (what == Holds::other) {   // Discord's own: Cinder's waits until the bar is free
        s.id = 0;
        s.next_at = 0;
        say_waiting(s, true);
        return;
    }
    if (what == Holds::nothing && s.id) {
        const uint64_t gone = s.id;
        if (!lost(s, now)) {
            if (g_listener) g_listener(gone, "gone");
            return;
        }
    }
    if (what == Holds::ours) s.id = id;
    say_waiting(s, false);
    Note n{};
    {
        std::lock_guard<std::mutex> lk(g_mu);
        Note* p = pick(s);
        if (!p) {
            if (s.id) {   // one that ended already
                g_ended.push_back(s.id);
                g_pending = true;
            }
            return;
        }
        if (p->id == s.id && !p->fresh) return;
        if (!p->fresh && now < s.next_at) return;
        if (p->fresh) {
            s.quick = 0;
            for (Note& f : g_notes) {   // (older ones that were never up wait behind it now)
                if (!f.fresh || !belongs(f, s)) continue;
                for (Slot& x : g_slots) if (x.closed == f.id && (!f.again || &x == &s)) x.closed = 0;
                f.fresh = false;
            }
        }
        p->bound = p->put = true;
        p->a = a;
        p->b = b;
        n = *p;
    }
    ShownNotice v{phoenix_string(n.text), phoenix_string("cinder:" + std::to_string(n.id))};
    g_set(a, b, &v, app);
    s.id = n.id;
    s.put_at = now;
    vp_log("notice: shown #%llu", (unsigned long long)n.id);
    native_page_request_redraw();
}

uint64_t hook_get(void* out, uint64_t a, uint64_t b, void* app) {
    if (g_pending.load(std::memory_order_relaxed) && !t_busy && app) {
        t_busy = true;
        take_out(app);
        t_busy = false;
    }
    uint64_t r = g_get_orig(out, a, b, app);
    uint64_t id;
    const Holds what = holds(out, &id);
    if ((uint8_t*)_ReturnAddress() == g_render_ret) {
        t_rendering = id;
        if (id) say_drawn(id);
        cinder_js_notice_scope(a, b);
    }
    if (!t_busy && app) {
        t_busy = true;
        looked_up(a, b, what, id, app);
        t_busy = false;
    }
    return r;
}

// The second button's click: a zero-size closure whose data pointer, never read through, is the notice's
// id; fires the notice's callback.
void __fastcall on_button(void* self, void*, void*, void*) {
    uint64_t id = (uint64_t)self;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!id || !find_note(id)) return;
    }
    if (g_listener) g_listener(id, "button");
}
const void* const kButtonVtable[6] = {nullptr, (void*)0, (void*)1, (void*)&on_button, (void*)&on_button, (void*)&on_button};

void* hook_new(void* out, const char* id, size_t id_len, uint8_t colour, void* text, void* label, uint64_t a7, uint64_t a8) {
    uint64_t mine = t_rendering;
    t_rendering = 0;
    int own_colour = -1;
    std::string button;
    if (mine) {
        std::lock_guard<std::mutex> lk(g_mu);
        if (const Note* n = find_note(mine)) {
            own_colour = n->colour;
            button = n->button;
        }
    }
    if (own_colour < 0) return g_new_orig(out, id, id_len, colour, text, label, a7, a8);
    void* r = g_new_orig(out, id, id_len, (uint8_t)own_colour, text, label, a7, a8);
    uint8_t* n = (uint8_t*)out;
    if (!button.empty() && n[0x58] == 0xff) {
        uint8_t label2[24];
        if (cinder_smolstr_make(label2, button.data(), button.size())) {
            memcpy(n + 0x58, label2, 24);
            *(void**)(n + 0x70) = (void*)mine;
            *(const void**)(n + 0x78) = kButtonVtable;
        }
    }
    return r;
}

void hook_dismiss(void* self, void* event, void* window, void* app) {
    Slot* s = find_slot(((uint64_t*)self)[0], ((uint64_t*)self)[1]);
    if (!s || !s->id) {   // Phoenix's own notice. It looks the slot up and then empties it: nothing goes in between
        t_busy = true;
        g_dismiss_orig(self, event, window, app);
        t_busy = false;
        return;
    }
    uint64_t id = s->id;
    uint64_t sel[3] = {1, s->a, s->b};
    s->id = 0;
    s->quick = 0;
    s->next_at = 0;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (Note* n = find_note(id); n && n->stay == NoticeStay::each_account) s->closed = id;   // in the others it is still up
        else if (n) {
            g_notes.erase(g_notes.begin() + (n - g_notes.data()));
            g_ended.push_back(id);
            g_pending = true;
        }
    }
    g_clear(sel, 0, app);
    vp_log("notice: #%llu closed", (unsigned long long)id);
    if (g_listener) g_listener(id, "close");
}

bool hook(const char* name, uint8_t* target, void* detour, void** orig) {
    MH_STATUS st = MH_CreateHook(target, detour, orig);
    if (st == MH_OK) st = cinder_enable_hook(target, name);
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
    g_clone = (Clone)cinder_symbol_opt("string_clone");
    uint8_t* mnew = cinder_symbol_opt("message_notice_new");
    uint8_t* dismiss = cinder_symbol_opt("shown_notice_dismiss_click");
    if (!get || !g_set || !g_clear || !g_clone || !dismiss) {
        vp_log("notice: Phoenix's notice bar not found on this build, notices fall back to notifications");
        return false;
    }
    if (!hook("shown_notice_get", get, (void*)&hook_get, (void**)&g_get_orig) || !hook("shown_notice_dismiss_click", dismiss, (void*)&hook_dismiss, (void**)&g_dismiss_orig)) {
        vp_log("notice: hooks failed, notices fall back to notifications");
        return false;
    }
    bool styled = mnew && hook("message_notice_new", mnew, (void*)&hook_new, (void**)&g_new_orig);
    g_ok = true;
    vp_log("notice: ready%s", styled ? "" : " (red, no action button: message_notice_new not found)");
    return true;
}

bool notice_available() { return g_ok; }

void notice_set_listener(NoticeListener l) { g_listener = std::move(l); }

void notice_show(uint64_t id, const std::string& text, const std::string& button, int colour, NoticeStay stay, uint64_t account) {
    if (!g_ok || !id) return;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        Note* old = find_note(id);
        const bool again = old != nullptr;
        if (old) g_notes.erase(g_notes.begin() + (old - g_notes.data()));
        g_ended.erase(std::remove(g_ended.begin(), g_ended.end(), id), g_ended.end());
        g_notes.push_back({id, utf8_cut(text, 2000), utf8_cut(button, 100), colour < 0 || colour > 12 ? 0 : colour, stay, account, true, again});
    }
    vp_log("notice: #%llu waits for the bar", (unsigned long long)id);
    native_page_request_redraw();   // it goes in when Discord looks the slot up
}

void notice_clear(uint64_t id) {
    if (!g_ok) return;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        for (size_t i = g_notes.size(); i--;)
            if (!id || g_notes[i].id == id) {
                if (!g_notes[i].put) vp_log("notice: #%llu taken back before it was in the bar", (unsigned long long)g_notes[i].id);
                g_ended.push_back(g_notes[i].id);
                g_notes.erase(g_notes.begin() + i);
            }
        g_pending = true;
    }
    native_page_request_redraw();
}
