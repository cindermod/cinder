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
// Discord's new design of the bar (2.0.102180 always draws it; 2.0.101989 has both, and an experiment of Discord's
// chooses): the renderer builds a GlobalBanner with global_banner_new instead, (out 0x150, String* id, u8 kind, bool,
// String* text), and puts the close button in after it, whose click is the same function as before.
//   +0x18: the first button {SmolStr label, Rc<dyn Fn> click: block and vtable, u16 icon (0xffff: none, 0xfffe: there is no
//   button), u8}; +0x48 the second; +0x149 the kind. Discord copies the Rc and drops its copies, so its block is one of
//   Cinder's that is never freed.
// Which design is drawn shows at the first notice. Where a build has both, only the old one is Cinder's on Windows: in the
// new one Cinder's notices become notifications (give_up). A design is used as a whole or not at all, never without its button.
// The window shows one notice at a time, the first in Discord's own order that has something to say, and the shown notice is
// the first of them all (0x11a99b8b on 2.0.101989 for Linux). So Discord's other notices wait behind one of Cinder's until
// it is closed, as in Vencord; only the shown notices of Discord's own go before Cinder's.
// Linux (2.0.101686 to 2.0.102204): the same functions with the same arguments, but no String::clone to borrow: the strings
// come from malloc (rust_alloc), which Phoenix frees them with. Dismiss is shown_notice_dismiss (a, b, App*), which the
// closures of both designs jump to, and both designs are Cinder's: the finder checks the GlobalBanner's layout on each build.
//   The banner's id is a SmolStr there, "shown-notice-<text>", and other bars of Discord are made with the same function.
//   Whether a bar is sliding out is kept under it, so a second notice with the same text, put up as the first is closed,
//   would stay out of sight: each notice Cinder puts up has a bar with an id of its own.
// Discord empties the slot when it likes (opening a server is enough), and its own notices go over Cinder's. So Cinder
// keeps its notices itself (g_notes) and looks at a slot when Discord looks it up: an empty one gets the notice that belongs
// there (back), one with a notice of Discord's is left alone. A notice ends when the user closes it, when it is taken
// back (notice_clear), or when Discord goes on emptying a slot right after Cinder filled it (lost()).
// Each account has its slot, as far as Cinder knows: which notice may be in which one says NoticeStay. A scope's numbers are no
// account ids (2.0.101989), so whose it is, is learnt while one account is connected (learn()). Until then, and also when all
// accounts turn out to share one scope, a notice about one account waits once there was a second one.
#include "core/features.h"
#include "core/health.h"
#include "core/js.h"
#include "core/notice.h"
#include "core/notify.h"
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
#include <map>
#include <mutex>
#include <string>
#include <vector>

#include "core/log.h"
#include "core/hook_batch.h"

namespace {

#ifndef __linux__
constexpr uint32_t kRenderRet = 0x641b6ab;   // return address of the renderer's get call (2.0.101321)
#endif
const uint8_t* g_render_ret = nullptr;      // per build: symbol shown_notice_render_ret

struct RString { uint64_t cap; const uint8_t* ptr; uint64_t len; };
struct ShownNotice { RString text; RString key; };

using Get = uint64_t (*)(void* out, uint64_t a, uint64_t b, void* app);
using Set = void (*)(uint64_t a, uint64_t b, ShownNotice* v, void* app);
using Clear = void (*)(const uint64_t* sel, uint8_t flag, void* app);
// It takes 6 arguments; a7 and a8 are passed on in case a new Discord adds some.
using New = void* (*)(void* out, const char* id, size_t id_len, uint8_t colour, void* text, void* label, uint64_t a7, uint64_t a8);
using Banner = void* (*)(void* out, void* id, uint8_t kind, uint8_t flag, void* text);
#ifdef __linux__
using Alloc = void* (*)(size_t size, size_t align);
using Dismiss = void (*)(uint64_t a, uint64_t b, void* app);
#else
using Clone = void (*)(RString* out, const RString* src);
using Dismiss = void (*)(void* self, void* event, void* window, void* app);
#endif

Get g_get_orig = nullptr;
Set g_set = nullptr;
Clear g_clear = nullptr;
#ifdef __linux__
Alloc g_alloc = nullptr;
#else
Clone g_clone = nullptr;
#endif
New g_new_orig = nullptr;
Banner g_banner_orig = nullptr;
Dismiss g_dismiss_orig = nullptr;
uint8_t* g_exe = nullptr;
std::atomic<bool> g_ok{false};
std::atomic<bool> g_said_instead{false};        // (notice_was_notified)
bool g_both = false;                        // this build has both designs, and only the old one is Cinder's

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
    bool put = false, drawn = false, built = false, said_other = false, said_account = false;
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
    uint64_t bar_of = 0, bar = 0;   // the notice that was put here last, and the number of its bar (g_bars)
};
std::deque<Slot> g_slots;        // one per account scope Cinder had something to do with
uint64_t g_bars = 0;             // how many bars Cinder's notices had
AccountsUp g_up{};               // the accounts at this lookup
thread_local bool t_busy = false;
thread_local uint64_t t_rendering = 0;   // id of the notice being drawn
thread_local uint64_t t_rendering_bar = 0;   // and its Slot::bar
int g_unseen = 0;                // how often in a row neither design's function was called for a notice that was drawn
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
// A String of Phoenix's own.
RString phoenix_string(const std::string& s) {
#ifdef __linux__
    uint8_t* p = s.empty() ? nullptr : (uint8_t*)g_alloc(s.size(), 1);
    if (!p) return {0, (const uint8_t*)1, 0};   // an empty one has no memory
    memcpy(p, s.data(), s.size());
    return {s.size(), p, s.size()};
#else
    RString fake{s.size(), (const uint8_t*)s.data(), s.size()}, out{};
    g_clone(&out, &fake);
    return out;
#endif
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

// JavaScript has stopped when there is an each_account notice, so nobody else can say it.
void notify_instead(const std::string& text) {
    if (!g_said_instead.exchange(true)) cinder_notify("Cinder", text, nullptr);
}

// The bar isn't one that Cinder can use: its notices leave it and become notifications, now and from here on.
void give_up(const char* why) {
    std::vector<Note> notes;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_ok.exchange(false)) return;
        notes.swap(g_notes);
        for (const Note& n : notes) g_ended.push_back(n.id);
        g_pending = true;
    }
    vp_log("notice: off, %s, notices fall back to notifications", why);
    cinder_feature_try("notice", [] { return false; });
    cinder_health("hook", "notice bar", false, why);   // for `cinder --status`: at the start it was in
    for (const Note& n : notes) {
        if (n.stay == NoticeStay::each_account) notify_instead(n.text);
        else if (g_listener) g_listener(n.id, "off");
    }
    native_page_request_redraw();
}

void say_drawn(uint64_t id) {
    std::lock_guard<std::mutex> lk(g_mu);
    Note* n = find_note(id);
    if (!n || n->drawn) return;
    n->drawn = true;
    vp_log("notice: #%llu is drawn", (unsigned long long)id);
}

// Discord looked this account's slot up, and it held that notice. Puts the one there that belongs there: true.
bool looked_up(uint64_t a, uint64_t b, Holds what, uint64_t id, void* app) {
    Slot& s = slot_of(a, b);
    const uint64_t now = GetTickCount64();
    g_up = cinder_js_accounts_up();
    learn(s);
    tell_hidden(s, now);
    if (what == Holds::other) {   // Discord's own: Cinder's waits until the bar is free
        s.id = 0;
        s.next_at = 0;
        say_waiting(s, true);
        return false;
    }
    if (what == Holds::nothing && s.id) {
        const uint64_t gone = s.id;
        if (!lost(s, now)) {
            if (g_listener) g_listener(gone, "gone");
            return false;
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
            return false;
        }
        if (p->id == s.id && !p->fresh) return false;
        if (!p->fresh && now < s.next_at) return false;
        if (p->fresh || s.bar_of != p->id) {   // (one that Discord took out keeps its bar)
            s.bar_of = p->id;
            s.bar = ++g_bars;
        }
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
    return true;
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
        g_unseen = t_rendering ? g_unseen + 1 : 0;
        t_rendering = id;
        if (id) {
            const Slot* s = find_slot(a, b);
            t_rendering_bar = s ? s->bar : 0;
            say_drawn(id);
        }
        if (g_unseen >= 3) give_up("Discord draws its bar in a way this Cinder doesn't know");
        else if (g_unseen) native_page_request_redraw();   // it is there without its button: don't wait for the next drawing to be sure
        cinder_js_notice_scope(a, b);
    }
    if (!t_busy && app) {
        t_busy = true;
        const bool put = looked_up(a, b, what, id, app);
#ifdef __linux__
        // Discord had emptied the slot, as each time another place is opened. It gets the notice at once: without it, the bar
        // would be gone for one frame and the page would jump. (The empty value owns nothing; the renderer is never told of one.)
        if (put && what == Holds::nothing && (uint8_t*)_ReturnAddress() != g_render_ret) r = g_get_orig(out, a, b, app);
#else
        (void)put;
#endif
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
    vp_log("notice: #%llu button clicked", (unsigned long long)id);
    if (g_listener) g_listener(id, "button");
}
const void* const kButtonVtable[6] = {nullptr, (void*)0, (void*)1, (void*)&on_button, (void*)&on_button, (void*)&on_button};

// The new design's button. Discord calls it with the value behind the block's two counts, which is the notice's id.
struct RcBlock { uint64_t strong, weak, id; };
void __fastcall on_banner_button(void* self, void* event, void* window, void* app) {
    on_button((void*)*(const uint64_t*)self, event, window, app);
}
const void* const kBannerVtable[6] = {nullptr, (void*)8, (void*)8, (void*)&on_banner_button, (void*)&on_banner_button, (void*)&on_banner_button};
struct BannerButton { uint8_t label[24]; RcBlock* click; const void* const* vtable; uint16_t icon; uint8_t flag, pad[5]; };
static_assert(sizeof(BannerButton) == 0x30);

// One block for each notice with a button, for good: a count that never reaches 0 keeps Discord's allocator away from it.
RcBlock* rc_block(uint64_t id) {
    static auto& blocks = *new std::map<uint64_t, RcBlock*>;   // (UI thread; not taken down at exit either)
    RcBlock*& b = blocks[id];
    if (!b) b = new RcBlock{1ull << 62, 1, id};
    return b;
}

// Vencord's colours in the kinds of the new design: 0 connected (green), 3 critical, 4 warning, 5 info.
uint8_t banner_kind(int colour) { return colour == 4 ? 3 : colour == 3 ? 4 : colour == 8 ? 0 : 5; }

#ifdef __linux__
// Whether that id (a SmolStr) is the shown notice's.
bool shown_notice_id(const uint8_t* s) {
    static constexpr char kId[] = "shown-notice-";
    const uint8_t* p = s[0] < 24 ? s + 1 : s[0] == 24 ? *(const uint8_t* const*)(s + 8) : s[0] == 25 ? *(const uint8_t* const*)(s + 8) + 16 : nullptr;
    const uint64_t n = s[0] < 24 ? s[0] : *(const uint64_t*)(s + 16);
    return p && n >= sizeof kId - 1 && memcmp(p, kId, sizeof kId - 1) == 0;
}
void own_id(void* id) {
    const std::string own = "cinder-notice-" + std::to_string(t_rendering_bar);
    alignas(8) uint8_t made[24];
    if (!cinder_smolstr_make(made, own.data(), own.size())) return;
    cinder_smolstr_drop(id);   // (it was moved here)
    memcpy(id, made, 24);
}
#endif

void* hook_banner(void* out, void* id, uint8_t kind, uint8_t flag, void* text) {
#ifdef __linux__
    if (t_rendering && !shown_notice_id((const uint8_t*)id)) return g_banner_orig(out, id, kind, flag, text);
#endif
    const uint64_t mine = t_rendering;
    t_rendering = 0;
    int colour = -1;
    bool first = false;
    std::string button;
    if (mine && !g_both) {
        std::lock_guard<std::mutex> lk(g_mu);
        if (Note* n = find_note(mine)) {
            colour = n->colour;
            button = n->button;
            first = !n->built;
            n->built = true;
        }
    }
    if (colour < 0) {
        void* r = g_banner_orig(out, id, kind, flag, text);
        if (mine && g_both) give_up("Discord draws its new bar here");
        return r;
    }
    kind = banner_kind(colour);
#ifdef __linux__
    own_id(id);
#endif
    void* r = g_banner_orig(out, id, kind, flag, text);
    uint8_t* b = (uint8_t*)out;
    uint16_t icon;
    memcpy(&icon, b + 0x40, 2);
    BannerButton own{{}, nullptr, kBannerVtable, 0xffff, 0, {}};
    if (b[0x149] != kind || icon != 0xfffe) {
        give_up("Discord's new bar has another form");
        return r;
    }
    if (!button.empty()) {
        if (!cinder_smolstr_make(own.label, button.data(), button.size())) {
            give_up("smolstr_new is missing");
            return r;
        }
        own.click = rc_block(mine);
        memcpy(b + 0x18, &own, sizeof own);
    }
    if (first) vp_log("notice: #%llu built in the new design, kind %d, %s", (unsigned long long)mine, kind, button.empty() ? "without a button" : "with a button");
    return r;
}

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

// Dismiss was pressed in the bar of that scope. false: it isn't Cinder's notice.
bool dismissed(uint64_t a, uint64_t b, void* app) {
    Slot* s = find_slot(a, b);
    if (!s || !s->id) return false;
    uint64_t id = s->id;
    uint64_t sel[3] = {1, s->a, s->b};
    s->id = 0;
    s->quick = 0;
    s->next_at = 0;
    s->bar_of = 0;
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
    return true;
}

// Phoenix's own notice: it looks the slot up and then empties it, and nothing goes in between.
#ifdef __linux__
void hook_dismiss(uint64_t a, uint64_t b, void* app) {
    if (dismissed(a, b, app)) return;
    t_busy = true;
    g_dismiss_orig(a, b, app);
    t_busy = false;
}
#else
void hook_dismiss(void* self, void* event, void* window, void* app) {
    if (dismissed(((uint64_t*)self)[0], ((uint64_t*)self)[1], app)) return;
    t_busy = true;
    g_dismiss_orig(self, event, window, app);
    t_busy = false;
}
#endif

bool hook(const char* name, uint8_t* target, void* detour, void** orig) {
    MH_STATUS st = MH_CreateHook(target, detour, orig);
    if (st == MH_OK) st = cinder_enable_hook(target, name);
    return st == MH_OK;
}

}  // namespace

bool notice_install(uint8_t* exe) {
    g_exe = exe;
    g_render_ret = cinder_symbol_opt("shown_notice_render_ret");
    uint8_t* get = cinder_symbol_opt("shown_notice_get");
    g_set = (Set)cinder_symbol_opt("shown_notice_set");
    g_clear = (Clear)cinder_symbol_opt("shown_notice_clear");
    uint8_t* mnew = cinder_symbol_opt("message_notice_new");
    uint8_t* bnew = cinder_symbol_opt("global_banner_new");
#ifdef __linux__
    const char* dismiss_name = "shown_notice_dismiss";
    uint8_t* dismiss = cinder_symbol_opt("shown_notice_dismiss");
    g_alloc = (Alloc)cinder_symbol_opt("rust_alloc");
    const bool rest = g_alloc && g_render_ret && cinder_smolstr_can_make();   // (the last: a button's text)
#else
    const char* dismiss_name = "shown_notice_dismiss_click";
    uint8_t* dismiss = cinder_symbol_opt("shown_notice_dismiss_click");
    if (!g_render_ret) g_render_ret = exe + kRenderRet;
    g_clone = (Clone)cinder_symbol_opt("string_clone");
    const bool rest = g_clone != nullptr;
#endif
    if (!get || !g_set || !g_clear || !rest || !dismiss) {
        vp_log("notice: Phoenix's notice bar not found on this build, notices fall back to notifications");
        return false;
    }
    if (!mnew && !bnew) {
        vp_log("notice: off, message_notice_new and global_banner_new are missing, notices fall back to notifications");
        return false;
    }
#ifndef __linux__
    g_both = mnew && bnew;
#endif
    HookUnit unit;   // all of them or none
    if (!hook("shown_notice_get", get, (void*)&hook_get, (void**)&g_get_orig) ||
        !hook(dismiss_name, dismiss, (void*)&hook_dismiss, (void**)&g_dismiss_orig) ||
        (mnew && !hook("message_notice_new", mnew, (void*)&hook_new, (void**)&g_new_orig)) ||
        (bnew && !hook("global_banner_new", bnew, (void*)&hook_banner, (void**)&g_banner_orig))) {
        cinder_hooks_unit_fail();
        vp_log("notice: hooks failed, notices fall back to notifications");
        return false;
    }
    g_ok = true;
    // One that doesn't go in after all takes the others out again. Then Discord's bar is its own.
    for (uint8_t* target : {get, dismiss, mnew, bnew})
        if (target) cinder_hooks_when_out(target, [] { give_up("one of its hooks didn't go in"); });
    vp_log("notice: ready%s", !mnew ? " (new design)" : !bnew ? " (old design)" : "");
    return true;
}

// A plugin's text as the bar takes it: at most that long, and without NUL. Phoenix hands its texts to screen readers over
// D-Bus, which has no NUL and closes the connection: from then on they are told nothing until Discord is started again.
static std::string bar_text(std::string s, size_t max) {
    s.erase(std::remove(s.begin(), s.end(), '\0'), s.end());
    return utf8_cut(s, max);
}

bool notice_available() { return g_ok; }
bool notice_was_notified() { return g_said_instead; }

void notice_set_listener(NoticeListener l) { g_listener = std::move(l); }

void notice_show(uint64_t id, const std::string& text, const std::string& button, int colour, NoticeStay stay, uint64_t account) {
    if (!id) return;
    // The bar went off after the caller asked for it (give_up, on Discord's thread): the same way out as for those in it.
    const auto off = [&] {
        if (stay == NoticeStay::each_account) notify_instead(text);
        else if (g_listener) g_listener(id, "off");
    };
    if (!g_ok) return off();
    {
        std::unique_lock<std::mutex> lk(g_mu);
        if (!g_ok) {
            lk.unlock();
            return off();
        }
        Note* old = find_note(id);
        const bool again = old != nullptr;
        if (old) g_notes.erase(g_notes.begin() + (old - g_notes.data()));
        g_ended.erase(std::remove(g_ended.begin(), g_ended.end(), id), g_ended.end());
        g_notes.push_back({id, bar_text(text, 2000), bar_text(button, 100), colour < 0 || colour > 12 ? 0 : colour, stay, account, true, again});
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
