// Phoenix's notice bar (core/notice.cpp) without Phoenix, with two accounts: each has a slot of its own,
// and the bar shows the slot of the account that is up. A notice left in one account must not hide the
// warning that stays in another, and closing one must leave the other's alone. Discord empties a slot when it likes, and
// its own notice goes first. Symbols, MinHook, Phoenix's functions and the clock are stubbed below.
// Its argument says what Discord's build is like: none: the old design; drawn: the same in the new one; new: only the new
// one, byte for byte; both: it has both and draws the new one; unknown: it draws one that Cinder doesn't know; parts:
// something is missing or a hook doesn't go in.
// Built twice: as on Linux and, with NOTICE_AS_ON_WINDOWS, what Windows compiles (its strings, its Dismiss closure).
//   sh test/notice_native_test.sh   (from runtime/; Linux)
#include "core/connections.h"   // (before windows.h, which defines max)
#include "core/features.h"
#include <windows.h>
#include <MinHook.h>
#include <intrin.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <algorithm>
#include <atomic>
#include <deque>
#include <map>
#include <mutex>
#include <set>
#include <string>
#include <utility>
#include <vector>
#include "core/hook_batch.h"
#include "core/js.h"
#include "core/log.h"
#include "core/notice.h"
#include "core/notify.h"
#include "core/seh.h"
#include "core/smolstr.h"
#include "core/symbols.h"
#include "core/utf8_text.h"
#include "ui/native_page.h"
static uint64_t g_now = 1000000;
static uint64_t test_clock() { return g_now; }
#define GetTickCount64 test_clock
#ifdef NOTICE_AS_ON_WINDOWS
#undef __linux__   // (every header is in already)
#endif
#include "core/notice.cpp"

#ifdef _MSC_VER
#define NOINLINE __declspec(noinline)
#else
#define NOINLINE __attribute__((noinline))
#endif

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

constexpr uint64_t kNone = 0x8000000000000000ull;

// Phoenix's slots, per account scope.
struct Shown { std::string text, key; };
static std::map<std::pair<uint64_t, uint64_t>, Shown> g_slot;
static int g_own_dismissals = 0;

static uint8_t f_get[16], f_new[16], f_dismiss[16], f_banner[16];
static bool g_has_old = true, g_has_new = false, g_smolstr = true;   // what the build has
static uint8_t* g_bar_call = nullptr;

static uint64_t phoenix_get(void* out, uint64_t a, uint64_t b, void*) {
    auto it = g_slot.find({a, b});
    ShownNotice n{{kNone, nullptr, 0}, {kNone, nullptr, 0}};
    if (it != g_slot.end()) {
        const Shown& s = it->second;
        n.text = {s.text.size(), (const uint8_t*)s.text.data(), s.text.size()};
        if (!s.key.empty()) n.key = {s.key.size(), (const uint8_t*)s.key.data(), s.key.size()};
    }
    memcpy(out, &n, sizeof n);
    return 0;
}
static int g_sets = 0;
static void phoenix_set(uint64_t a, uint64_t b, ShownNotice* v, void*) {
    g_sets++;
    g_slot[{a, b}] = {std::string((const char*)v->text.ptr, v->text.len), std::string((const char*)v->key.ptr, v->key.len)};
#ifdef __linux__
    for (RString* x : {&v->text, &v->key}) if (x->cap) free((void*)x->ptr);   // (moved here; an empty one has no memory)
#endif
}
static void phoenix_clear(const uint64_t* sel, uint8_t, void*) { g_slot.erase({sel[1], sel[2]}); }
static std::vector<std::string*> g_strings;   // (freed at the end: the slots copy them)
#ifdef __linux__
static void* phoenix_alloc(size_t size, size_t) { return malloc(size); }
#else
static void phoenix_clone(RString* out, const RString* src) {
    g_strings.push_back(new std::string((const char*)src->ptr, src->len));
    *out = {src->len, (const uint8_t*)g_strings.back()->data(), src->len};
}
#endif
// A SmolStr: up to 23 bytes inline, else an Arc<str>.
static int g_arcs = 0;
bool cinder_smolstr_make(void* out, const char* p, size_t n) {
    if (!g_smolstr) return false;
    uint8_t* o = (uint8_t*)out;
    memset(o, 0, 24);
    if (n <= 23) {
        o[0] = (uint8_t)n;
        memcpy(o + 1, p, n);
        return true;
    }
    auto* arc = (uint64_t*)malloc(16 + n);
    arc[0] = arc[1] = 1;
    memcpy(arc + 2, p, n);
    o[0] = 25;
    memcpy(o + 8, &arc, 8);
    memcpy(o + 16, &n, 8);
    g_arcs++;
    return true;
}
bool cinder_smolstr_can_make() { return cinder_symbol_opt("smol_str_new") != nullptr; }
void cinder_smolstr_drop(void* s) {
    if (*(uint8_t*)s != 25) return;
    void* arc;
    memcpy(&arc, (uint8_t*)s + 8, 8);
    free(arc);
    g_arcs--;
}
static std::string smol(const void* s) {
    const uint8_t* b = (const uint8_t*)s;
    if (b[0] <= 23) return std::string((const char*)b + 1, b[0]);
    const uint8_t* arc;
    size_t n;
    memcpy(&arc, b + 8, 8);
    memcpy(&n, b + 16, 8);
    return std::string((const char*)arc + 16, n);
}
static uint64_t g_extra[2];
static void* phoenix_new(void* out, const char*, size_t, uint8_t colour, void*, void*, uint64_t a7, uint64_t a8) {
    g_extra[0] = a7;
    g_extra[1] = a8;
    memset(out, 0, 0x98);
    ((uint8_t*)out)[0] = colour;
    ((uint8_t*)out)[0x58] = 0xff;
    return out;
}
// GlobalBanner's constructor, 0x150 bytes: no buttons, and what was asked for.
static uint16_t g_no_button = 0xfffe;
static std::string g_banner_id;   // what the last one was made with
static void* phoenix_banner(void* out, void* id, uint8_t kind, uint8_t flag, void*) {
    if (id) g_banner_id = smol(id);
    uint8_t* b = (uint8_t*)out;
    memset(b, 0xaa, 0x150);
    memcpy(b + 0x40, &g_no_button, 2);
    memcpy(b + 0x70, &g_no_button, 2);
    b[0x148] = 0;
    b[0x149] = kind;
    b[0x14a] = flag;
    return out;
}
static std::vector<std::string> g_notified;
void cinder_notify(const std::string&, const std::string& body, std::function<void()>) { g_notified.push_back(body); }
#ifdef __linux__
static void phoenix_dismiss(uint64_t a, uint64_t b, void*);
#else
static void phoenix_dismiss(void* self, void*, void*, void*);
#endif
static std::string g_log;
void vp_log(const char* f, ...) {
    char line[300];
    va_list v;
    va_start(v, f);
    vsnprintf(line, sizeof line, f, v);
    va_end(v);
    g_log += std::string(line) + "\n";
}
// How often the log has that text.
static int logged(const std::string& text) {
    int n = 0;
    for (size_t at = g_log.find(text); at != std::string::npos; at = g_log.find(text, at + 1)) n++;
    return n;
}
static int g_redraws = 0;
void native_page_request_redraw() { g_redraws++; }
static std::string g_missing;   // a symbol this build doesn't have
uint8_t* cinder_symbol_opt(const char* name) {
    const std::string n = name;
    if (n == g_missing) return nullptr;
#ifdef __linux__
    if (n == "rust_alloc") return (uint8_t*)&phoenix_alloc;
    if (n == "smol_str_new") return (uint8_t*)&cinder_smolstr_make;
    if (n == "shown_notice_dismiss") return f_dismiss;
#else
    if (n == "string_clone") return (uint8_t*)&phoenix_clone;
    if (n == "shown_notice_dismiss_click") return f_dismiss;
#endif
    return n == "shown_notice_get" ? f_get : n == "shown_notice_set" ? (uint8_t*)&phoenix_set
         : n == "shown_notice_clear" ? (uint8_t*)&phoenix_clear
         : n == "message_notice_new" ? (g_has_old ? f_new : nullptr)
         : n == "global_banner_new" ? (g_has_new ? f_banner : nullptr)
         : n == "shown_notice_render_ret" ? g_bar_call : nullptr;
}
static std::map<void*, void*> g_hooks;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) {
    g_hooks[target] = detour;
    *orig = target == f_get ? (void*)&phoenix_get : target == f_new ? (void*)&phoenix_new
          : target == f_banner ? (void*)&phoenix_banner : (void*)&phoenix_dismiss;
    return MH_OK;
}
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }
static void* g_refused = nullptr;   // the hook that can't go in
MH_STATUS cinder_enable_hook(void* target, const char*) { return target == g_refused ? MH_ERROR_MEMORY_PROTECT : MH_OK; }
static int g_units_failed = 0;
static void (*g_when_out)() = nullptr;
void cinder_hooks_unit_begin() {}
void cinder_hooks_unit_end() {}
void cinder_hooks_unit_fail() { g_units_failed++; }
void cinder_hooks_when_out(void*, void (*fn)()) { g_when_out = fn; }
void cinder_js_notice_scope(uint64_t, uint64_t) {}
static std::string g_status;   // the line of `cinder --status`
void cinder_health(const char* kind, const char* name, bool ok, const std::string& why) { g_status = std::string(kind) + " " + name + (ok ? " on" : ": " + why); }
static std::string feature() { return cinder_features::states()["notice"].state; }
static AccountsUp g_accounts{};
static Connections* g_net = nullptr;   // the real thing instead, when set
static uint64_t g_net_now = 1000;
AccountsUp cinder_js_accounts_up() {
    if (!g_net) return g_accounts;
    const Connections::Shown s = g_net->shown(g_net_now);
    return {s.only, s.several, s.unsure, s.any};
}
// These are connected now; signs_in: and somebody is about to be.
static void connected(const std::vector<uint64_t>& ids, bool signs_in = false) {
    static bool several = false;
    several = !ids.empty() && (several || ids.size() > 1);
    g_accounts = {ids.size() == 1 && !signs_in ? ids[0] : 0, several, signs_in || ids.size() > 1, !ids.empty()};
}

using get_t = uint64_t (*)(void*, uint64_t, uint64_t, void*);
using new_t = void* (*)(void*, const char*, size_t, uint8_t, void*, void*, uint64_t, uint64_t);
using click_t = void (*)(void*, void*, void*, void*);

// The renderer's one call of get: notice.cpp knows it by its return address, which probe tells first.
static volatile uint64_t g_after = 0;
static NOINLINE void renderer_get(get_t get, void* out, uint64_t a, uint64_t b) {
    static int app;
    uint64_t r = get(out, a, b, &app);
    g_after = g_after + r + 1;   // (keeps it a call, not a jump)
}
static NOINLINE uint64_t probe(void*, uint64_t, uint64_t, void*) { g_bar_call = (uint8_t*)_ReturnAddress(); return 0; }

// Discord's other look-ups (as in 2.0.101989): its list of notices asks whether there is one, and so does an update.
static NOINLINE bool list_has(uint64_t a, uint64_t b) {
    static int app;
    ShownNotice n;
    uint64_t r = ((get_t)g_hooks.at(f_get))(&n, a, b, &app);
    g_after = g_after + r + 2;
    return n.text.cap != kNone;
}
// The Dismiss click of a notice of Discord's own: looks it up, then empties the slot.
static void own_dismissal(uint64_t a, uint64_t b) {
    g_own_dismissals++;
    list_has(a, b);
    g_slot.erase({a, b});
}
#ifdef __linux__
static void phoenix_dismiss(uint64_t a, uint64_t b, void*) { own_dismissal(a, b); }
#else
static void phoenix_dismiss(void* self, void*, void*, void*) { own_dismissal(((uint64_t*)self)[0], ((uint64_t*)self)[1]); }
#endif

struct Account { uint64_t a, b; };
static const Account A{1, 10}, B{1, 20};
struct Bar { std::string text, button; int colour = -1; void* data = nullptr; void* const* vtable = nullptr; };

// The new design's bar for that text, as the renderer makes it: red, under an id made from the text.
static void* make_banner(uint8_t* banner, const std::string& text, uint8_t flag = 1) {
    const std::string stock = "shown-notice-" + text;
    alignas(8) uint8_t id[24];
    const bool had = g_smolstr;
    g_smolstr = true;   // (Discord's own is always there)
    cinder_smolstr_make(id, stock.data(), stock.size());
    g_smolstr = had;
    void* r = ((void* (*)(void*, void*, uint8_t, uint8_t, void*))g_hooks.at(f_banner))(banner, id, 3, flag, nullptr);
    cinder_smolstr_drop(id);   // (what it was moved to)
    return r;
}
static bool g_new_bar = false;                   // look() draws the new design
static std::set<std::string> g_slid_out;         // ids whose bar was closed: they stay out of sight
static std::map<std::pair<uint64_t, uint64_t>, std::string> g_drawn;   // the id of the bar that is up

// Draws the bar of an account a few frames long; what it shows then. The renderer is only called for a slot with a notice.
static Bar look(Account who) {
    Bar bar;
    for (int frame = 0; frame < 4; frame++) {
        bar = {};
        if (!list_has(who.a, who.b)) continue;
        ShownNotice n;
        renderer_get((get_t)g_hooks.at(f_get), &n, who.a, who.b);
        if (n.text.cap == kNone) continue;
        const std::string text((const char*)n.text.ptr, n.text.len);
        if (g_new_bar) {
            alignas(8) uint8_t b[0x150];
            make_banner(b, text);
            g_drawn[{who.a, who.b}] = g_banner_id;
            if (g_slid_out.count(g_banner_id)) continue;
            bar.text = text;
            bar.colour = b[0x149] == 3 ? 4 : b[0x149] == 4 ? 3 : b[0x149];   // as the old design's
            uint16_t icon;
            memcpy(&icon, b + 0x40, 2);
            if (icon == 0xfffe) continue;
            bar.button = smol(b + 0x18);
            cinder_smolstr_drop(b + 0x18);
            uint8_t* rc;
            memcpy(&rc, b + 0x30, 8);
            bar.data = rc + 0x10;
            memcpy(&bar.vtable, b + 0x38, 8);
            continue;
        }
        alignas(8) uint8_t m[0x98];
        ((new_t)g_hooks.at(f_new))(m, "id", 2, 4, nullptr, nullptr, 7, 8);   // (two more than Phoenix has now)
        CHECK(g_extra[0] == 7 && g_extra[1] == 8);
        bar.text = text;
        bar.colour = m[0];
        if (m[0x58] != 0xff) {
            bar.button = smol(m + 0x58);
            cinder_smolstr_drop(m + 0x58);
            memcpy(&bar.data, m + 0x70, 8);
            memcpy(&bar.vtable, m + 0x78, 8);
        }
    }
    return bar;
}
static void dismiss(Account who) {
    auto it = g_slot.find({who.a, who.b});
    if (g_new_bar && it != g_slot.end() && !it->second.key.empty()) g_slid_out.insert(g_drawn[{who.a, who.b}]);
#ifdef __linux__
    static int app;
    ((Dismiss)g_hooks.at(f_dismiss))(who.a, who.b, &app);
#else
    uint64_t self[2] = {who.a, who.b};
    ((click_t)g_hooks.at(f_dismiss))(self, nullptr, nullptr, nullptr);
#endif
}
static void press(const Bar& bar) { if (bar.vtable) ((click_t)bar.vtable[5])(bar.data, nullptr, nullptr, nullptr); }

static std::vector<std::string> g_events;
static std::string events() {
    std::string all;
    for (const std::string& e : g_events) all += (all.empty() ? "" : " ") + e;
    g_events.clear();
    return all;
}

constexpr uint64_t kWarning = UINT64_MAX;
static void warn() { notice_show(kWarning, "stopped", "", 3, NoticeStay::each_account); }
// Nothing shown, nothing kept; without drawing.
static void reset_slots() {
    notice_clear(kWarning);
    notice_clear(0);
    list_has(A.a, A.b);
    list_has(B.a, B.b);
    g_slot.clear();
    list_has(A.a, A.b);
    list_has(B.a, B.b);
    events();
}
// The same in the old design, drawn.
static void reset() {
    notice_clear(kWarning);
    notice_clear(0);
    look(A);
    look(B);
    g_slot.clear();
    look(A);
    look(B);
    events();
    g_own_dismissals = 0;
}
// ... and nobody connected since the start, no scope known.
static void new_start() {
    reset();
    connected({});
    g_slots.clear();
}

// One account, with the real Connections: what is in its bar stays there, whatever its connection does.
static void one_account() {
    static const std::string id = "100000000000000001";
    static char at[8], clients[2];
    int sessions = 0;
    std::string session;
    auto send = [&](int ws, int op, const std::string& d) {
        const std::string t = "{\"op\":" + std::to_string(op) + ",\"d\":" + d + "}";
        g_net->sent(at + ws, op, t.data(), t.size(), g_net_now);
    };
    auto sign_in = [&](int ws) { send(ws, 2, "{\"token\":\"x\",\"capabilities\":1}"); };
    auto resume = [&](int ws) { send(ws, 6, "{\"token\":\"x\",\"session_id\":\"" + session + "\",\"seq\":5}"); };
    auto ready = [&] {
        session = "session" + std::to_string(++sessions);
        g_net->ready("{\"t\":\"READY\",\"s\":1,\"op\":0,\"d\":{\"v\":9,\"user\":{\"username\":\"alice\",\"id\":\"" + id + "\"},\"session_id\":\"" + session + "\",\"guilds\":[]}}");
    };
    auto asks = [&](int client = 0) { g_net->client_seen(g_net->epoch(), clients + client, g_net_now); };
    auto beats = [&](int ws, int seconds) { for (int s = 0; s < seconds; s += 40) { g_net_now += 40000; send(ws, 1, "9"); } };
    auto quiet = [&](int seconds) { for (int s = 0; s < seconds; s += 20) { g_net_now += 20000; send(7, 4, "{}"); } };
    auto close = [&](int ws) { g_net->closed(at + ws, g_net_now); };
    auto start = [&](bool seen) {
        new_start();
        delete g_net;
        g_net = new Connections;
        if (seen) { sign_in(0); ready(); } else beats(0, 40);   // (else its login was before Cinder's hooks)
        asks();
        look(A);
        notice_show(1, "mine", "", 5, NoticeStay::this_account, 100000000000000001ull);
        CHECK(look(A).text == "mine");
    };
    auto stays = [&] { g_now += 100; return look(A).text == "mine"; };

    start(true);    // its connection is closed, and it goes on
    close(0); CHECK(stays());
    g_net_now += 3000; resume(1); CHECK(stays());
    start(true);    // the network is gone for longer
    close(0); quiet(200); CHECK(stays());
    resume(1); CHECK(stays());
    start(true);    // it signs in again
    close(0); sign_in(1); CHECK(stays());
    beats(1, 80); CHECK(stays());
    ready(); CHECK(stays());
    asks(1); CHECK(stays());
    start(false);   // the first login wasn't seen, and it signs in again before it has a name
    close(0); sign_in(1); CHECK(stays());
    ready(); CHECK(stays());
    asks(); CHECK(stays());
    beats(1, 40); asks(); CHECK(stays());
    close(1); CHECK(stays());
    resume(2); asks(1); CHECK(stays());
    beats(2, 200); asks(1); CHECK(stays());
    start(true);    // a READY that nobody waited for
    resume(1); ready(); CHECK(stays());
    beats(1, 200); asks(); CHECK(stays());
    g_net->name(100000000000000001ull, g_net->nameless()); CHECK(stays());
    notice_show(2, "next", "", 5, NoticeStay::this_account, 100000000000000001ull);
    CHECK(look(A).text == "next");
    CHECK(events().empty());

    new_start();
    delete g_net;
    g_net = nullptr;
}

static int finish() {
    CHECK(g_arcs == 0);
    for (std::string* s : g_strings) delete s;
    printf("notice_native: %d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}

// The bar in the new design, as Discord builds it for the slot; banner: all of its bytes.
static bool banner_of(Account who, uint8_t* banner, std::string* text) {
    if (!list_has(who.a, who.b)) return false;
    ShownNotice n;
    renderer_get((get_t)g_hooks.at(f_get), &n, who.a, who.b);
    if (n.text.cap == kNone) return false;
    text->assign((const char*)n.text.ptr, n.text.len);
    void* r = make_banner(banner, *text);
    CHECK(r == banner && banner[0x14a] == 1);
    return true;
}
struct Rc { uint64_t strong, weak, id; };
static void press_banner(const uint8_t* b) {   // as Discord does: a copy of the counted closure, the call, the copy dropped
    Rc* rc;
    void* const* vtable;
    memcpy(&rc, b + 0x30, 8);
    memcpy(&vtable, b + 0x38, 8);
    rc->strong++;
    CHECK((uint64_t)vtable[2] == 8);       // its alignment: the value is right behind the two counts
    ((click_t)vtable[5])((uint8_t*)rc + 0x10, nullptr, nullptr, nullptr);
    CHECK(--rc->strong > 1000);
}

static int new_design() {
    g_has_old = false;
    g_has_new = true;
    CHECK(notice_install(f_get) && logged("notice: ready (new design)") == 1);
    notice_set_listener([](uint64_t id, const char* what) { g_events.push_back(std::to_string(id) + " " + what); });
    uint8_t b[0x150], plain[0x150];
    std::string text;
    // {Vencord's colour, the kind}
    for (auto [colour, kind] : {std::pair{4, 3}, {3, 4}, {8, 0}, {0, 5}, {5, 5}, {12, 5}}) {
        reset_slots();
        notice_show(1, "one", "Open", colour);
        list_has(A.a, A.b);
        CHECK(banner_of(A, b, &text) && text == "one" && b[0x149] == kind);
        uint16_t icon;
        memcpy(&icon, b + 0x40, 2);
        CHECK(smol(b + 0x18) == "Open" && icon == 0xffff && b[0x42] == 0);
        press_banner(b);
        CHECK(events() == "1 button");
        // nothing else was written
        phoenix_banner(plain, nullptr, (uint8_t)kind, 1, nullptr);
        CHECK(!memcmp(plain, b, 0x18) && !memcmp(plain + 0x48, b + 0x48, 0x150 - 0x48));
    }
    CHECK(logged("notice: #1 built in the new design, kind 3, with a button") == 1 && logged("notice: #1 button clicked") == 6);
    // The same notice again: the same block, and one line in the log
    void *first, *again;
    memcpy(&first, b + 0x30, 8);
    banner_of(A, b, &text);
    memcpy(&again, b + 0x30, 8);
    CHECK(first == again && logged("built in the new design, kind 5, with a button") == 3);
    dismiss(A);
    CHECK(events() == "1 close");
    press_banner(b);   // a click that comes after the end
    CHECK(events().empty());
    // Without a button, and Discord's own
    reset_slots();
    notice_show(2, "two", "", 4);
    list_has(A.a, A.b);
    CHECK(banner_of(A, b, &text) && text == "two");
    phoenix_banner(plain, nullptr, 3, 1, nullptr);
    CHECK(!memcmp(plain, b, 0x150) && logged("notice: #2 built in the new design, kind 3, without a button") == 1);
#ifdef __linux__
    CHECK(g_banner_id.rfind("cinder-notice-", 0) == 0);
#else
    CHECK(g_banner_id == "shown-notice-two");
#endif
    g_slot[{B.a, B.b}] = {"Failed to launch game", ""};
    CHECK(banner_of(B, b, &text) && text == "Failed to launch game" && !memcmp(plain, b, 0x150) && g_banner_id == "shown-notice-Failed to launch game");

    // The bar has another form: it stays as Discord made it, and Cinder's notices go where they can be seen
    reset_slots();
    notice_show(3, "three", "Open", 4);
    warn();
    list_has(A.a, A.b);
    g_no_button = 0xfffd;
    CHECK(banner_of(A, b, &text) && text == "stopped");
    phoenix_banner(plain, nullptr, 4, 1, nullptr);
    CHECK(!memcmp(plain, b, 0x150) && !notice_available());
    CHECK(events() == "3 off" && g_notified == std::vector<std::string>{"stopped"});
    CHECK(logged("notice: off, Discord's new bar has another form, notices fall back to notifications") == 1);
    list_has(A.a, A.b);
    CHECK(g_slot.empty());
    notice_show(4, "four", "", 5);
    list_has(A.a, A.b);
    CHECK(g_slot.empty() && events() == "4 off");   // whoever asked just before it went off isn't left without it
    warn();
    CHECK(g_slot.empty() && g_notified.size() == 1 && notice_was_notified() && events().empty());   // it was said already
    return finish();
}

// Both designs, and Discord's experiment draws the new one; or a design nobody knows.
static int other_design(bool known) {
    g_has_new = known;
    CHECK(notice_install(f_get) && logged("notice: ready") == 1);
    notice_set_listener([](uint64_t id, const char* what) { g_events.push_back(std::to_string(id) + " " + what); });
    notice_show(1, "one", "Open", 5);
    if (known) {   // while the old one is drawn all is as before
        Bar bar = look(A);
        CHECK(bar.button == "Open" && bar.colour == 5 && notice_available() && events().empty());
        uint8_t b[0x150], plain[0x150];
        std::string text;
        g_slot[{B.a, B.b}] = {"Failed to launch game", ""};
        CHECK(banner_of(B, b, &text) && notice_available());   // Discord's own tells nothing yet
#ifdef __linux__
        // Both are Cinder's there: the experiment may change what is drawn at any time
        CHECK(banner_of(A, b, &text) && b[0x149] == 5 && smol(b + 0x18) == "Open");
        press_banner(b);
        CHECK(events() == "1 button" && look(A).button == "Open" && notice_available() && logged("notice: off") == 0);
        CHECK(logged("notice: ready\n") == 1);
        dismiss(A);
        CHECK(events() == "1 close" && look(A).text.empty());
        (void)plain;
        return finish();
#endif
        CHECK(banner_of(A, b, &text));
        phoenix_banner(plain, nullptr, 3, 1, nullptr);
        CHECK(!memcmp(plain, b, 0x150));
        CHECK(logged("notice: off, Discord draws its new bar here, notices fall back to notifications") == 1);
    } else {
        ShownNotice n;
        list_has(A.a, A.b);
        renderer_get((get_t)g_hooks.at(f_get), &n, A.a, A.b);
        for (int i = 0; i < 2; i++) {   // each drawing asks for the next one, so that it isn't red without a button for long
            const int before = g_redraws;
            renderer_get((get_t)g_hooks.at(f_get), &n, A.a, A.b);
            CHECK(notice_available() && g_redraws == before + 1);
        }
        renderer_get((get_t)g_hooks.at(f_get), &n, A.a, A.b);
        CHECK(logged("notice: off, Discord draws its bar in a way") == 1);
    }
    CHECK(!notice_available() && events() == "1 off" && g_notified.empty());
    CHECK(feature() == "missing" && g_status.rfind("hook notice bar: Discord draws its ", 0) == 0);
    list_has(A.a, A.b);
    CHECK(!g_slot.count({A.a, A.b}));
    return finish();
}

// A part is missing or doesn't go in: nothing of the bar is Cinder's.
static int missing_parts() {
    g_has_old = false;
    CHECK(!notice_install(f_get) && !notice_available() && g_hooks.empty() && logged("notice: off, message_notice_new and global_banner_new are missing") == 1);
    g_has_old = g_has_new = true;
#ifdef __linux__
    const std::vector<std::string> needed = {"shown_notice_get", "shown_notice_set", "shown_notice_clear", "shown_notice_dismiss", "shown_notice_render_ret", "rust_alloc", "smol_str_new"};
#else
    const std::vector<std::string> needed = {"shown_notice_get", "shown_notice_set", "shown_notice_clear", "shown_notice_dismiss_click", "string_clone"};
#endif
    for (const std::string& name : needed) {
        g_missing = name;
        g_log.clear();
        CHECK(!notice_install(f_get) && !notice_available() && g_hooks.empty() && logged("not found on this build, notices fall back to notifications") == 1);
    }
    g_missing.clear();
    int failed = 0;
    for (void* target : {(void*)f_get, (void*)f_new, (void*)f_banner, (void*)f_dismiss}) {
        g_refused = target;
        CHECK(!notice_install(f_get) && !notice_available() && g_units_failed == ++failed);
    }
    g_refused = nullptr;
    CHECK(notice_install(f_get) && notice_available());
    g_when_out();   // found out when the whole batch goes in
    CHECK(!notice_available() && logged("notice: off, one of its hooks didn't go in") == 1);
    return finish();
}

#ifdef __linux__
// Only one design's function was found. The other one is drawn: nothing of Cinder's gets into another bar of Discord's that
// is made with the function that is there, and the notices become notifications.
static int one_design_found() {
    g_has_old = false;
    g_has_new = true;
    CHECK(notice_install(f_get) && logged("notice: ready (new design)\n") == 1);
    notice_set_listener([](uint64_t id, const char* what) { g_events.push_back(std::to_string(id) + " " + what); });
    notice_show(1, "one", "Open", 5);
    list_has(A.a, A.b);
    for (int frame = 0; frame < 4; frame++) {
        CHECK(notice_available());
        ShownNotice n;
        renderer_get((get_t)g_hooks.at(f_get), &n, A.a, A.b);
        for (const std::string other : {"voice", "shown-noticf-one of more than 23 bytes", "a voice call of more than 23 bytes"}) {
            alignas(8) uint8_t id[24], b[0x150], plain[0x150];
            cinder_smolstr_make(id, other.data(), other.size());
            ((void* (*)(void*, void*, uint8_t, uint8_t, void*))g_hooks.at(f_banner))(b, id, 1, 0, nullptr);
            phoenix_banner(plain, nullptr, 1, 0, nullptr);
            CHECK(!memcmp(plain, b, 0x150) && g_banner_id == other);
            cinder_smolstr_drop(id);
        }
    }
    CHECK(!notice_available() && events() == "1 off" && logged("notice: off, Discord draws its bar in a way") == 1);
    return finish();
}
#endif

int main(int argc, char** argv) {
    renderer_get(&probe, nullptr, 0, 0);
    if (argc > 1 && std::string(argv[1]) == "drawn") {
        g_new_bar = g_has_new = true;
        g_has_old = false;
    } else if (argc > 1) {
        const std::string mode = argv[1];
#ifdef __linux__
        if (mode == "one") return one_design_found();
#endif
        return mode == "new" ? new_design() : mode == "both" ? other_design(true) : mode == "unknown" ? other_design(false) : mode == "parts" ? missing_parts() : 2;
    }
    CHECK(notice_install(f_get));
    notice_set_listener([](uint64_t id, const char* what) { g_events.push_back(std::to_string(id) + " " + what); });

#ifdef __linux__
    if (g_new_bar) {   // the same bar in each frame, another one for the next notice with that text, and a long button
        const std::string longer(60, 'y');
        notice_show(1, "one", longer, 5);
        CHECK(look(A).button == longer);
        const std::string first = g_banner_id;
        CHECK(look(A).button == longer && g_banner_id == first && first != "shown-notice-one");
        g_slot.erase({A.a, A.b});   // another place is opened: no frame without the bar, and it is the same one
        CHECK(list_has(A.a, A.b) && look(A).button == longer && g_banner_id == first);
        notice_show(2, "one", "", 5);
        dismiss(A);
        CHECK(look(A).text == "one" && g_banner_id != first);
        notice_show(3, "a text that makes Discord's id too long to lie in the value", "", 5);
        const int arcs = g_arcs;
        CHECK(look(A).text.size() > 23 && g_arcs == arcs);   // Discord's id was dropped
        reset();
    }
#endif

    // A NUL in a plugin's text doesn't get to Phoenix (it would end Discord's connection to screen readers)
    notice_show(1, std::string("a\0b\0", 4), std::string("\0c\0d", 4), 5);
    {
        const Bar b = look(A);
        CHECK(b.text == "ab" && b.button == "cd");
    }
    reset();

    // One account, as before: text, colour, button, close
    notice_show(1, "one", "Open", 5);
    Bar bar = look(A);
    CHECK(bar.text == "one" && bar.colour == 5 && bar.button == "Open");
    press(bar);
    CHECK(events() == "1 button");
    dismiss(A);
    CHECK(events() == "1 close");
    CHECK(look(A).text.empty() && g_own_dismissals == 0);

    // The warning is up in A; B's bar is empty, so it shows there as well, and is still in A afterwards
    reset();
    warn();
    CHECK(look(A).text == "stopped");
    bar = look(B);
    CHECK(bar.text == "stopped" && bar.colour == 3);
    CHECK(look(A).text == "stopped");
    // Closed in B: gone there for good, not in A, and the other way round
    dismiss(B);
    CHECK(look(B).text.empty());
    bar = look(A);
    CHECK(bar.text == "stopped" && bar.colour == 3);
    CHECK(look(B).text.empty());
    dismiss(A);
    CHECK(look(A).text.empty() && look(B).text.empty());
    CHECK(g_own_dismissals == 0);
    // Said again in B (another message kept back)
    warn();
    CHECK(look(B).text == "stopped");
    CHECK(look(A).text.empty());

    // A plugin's notice is up in A, the warning comes while B is up
    reset();
    notice_show(1, "one", "Open", 5);
    CHECK(look(A).text == "one");
    CHECK(look(B).text.empty());
    warn();
    CHECK(look(B).text == "stopped");
    bar = look(A);   // still as it was, with its button
    CHECK(bar.text == "one" && bar.colour == 5 && bar.button == "Open");
    press(bar);
    CHECK(events() == "1 button");
    dismiss(A);
    CHECK(events() == "1 close");
    CHECK(look(A).text == "stopped");   // the bar is free
    CHECK(look(B).text == "stopped");

    // Phoenix's own notice in B: closing it is Phoenix's matter, and Cinder's in A stays Cinder's
    reset();
    warn();
    CHECK(look(A).text == "stopped");
    g_slot[{B.a, B.b}] = {"Failed to launch game", ""};
    bar = look(B);
    CHECK(bar.text == "Failed to launch game" && bar.colour == 4);
    dismiss(B);
    CHECK(g_own_dismissals == 1);
    CHECK(g_slot.count({B.a, B.b}) == 0);   // (nothing of Cinder's went in while Phoenix emptied it)
    CHECK(look(B).text == "stopped");
    bar = look(A);
    CHECK(bar.text == "stopped" && bar.colour == 3);
    CHECK(events().empty());

    // Taken back while another account is up: out of the slot it is in, not out of that account's
    reset();
    notice_show(2, "two", "", 5);
    CHECK(look(A).text == "two");
    g_slot[{B.a, B.b}] = {"Failed to launch game", ""};
    look(B);
    notice_clear(2);
    CHECK(look(B).text == "Failed to launch game");
    CHECK(look(A).text.empty());

    // Phoenix's own notice takes the slot: the warning is back once it is closed
    reset();
    warn();
    CHECK(look(A).text == "stopped");
    g_slot[{A.a, A.b}] = {"Failed to launch game", ""};
    CHECK(look(A).text == "Failed to launch game");
    CHECK(events().empty());
    g_slot.erase({A.a, A.b});
    CHECK(look(A).text == "stopped");
    notice_clear(kWarning);
    CHECK(look(A).text.empty() && look(B).text.empty());

    // Another server is opened: Discord empties the slot. The notice comes back, as often as that happens
    reset();
    notice_show(1, "one", "Open", 5);
    CHECK(look(A).text == "one");
    for (int i = 0; i < 40; i++) {
        g_now += 6000;
        g_slot.erase({A.a, A.b});
        bar = look(A);
        CHECK(bar.text == "one" && bar.colour == 5 && bar.button == "Open");
    }
    CHECK(events().empty());
    CHECK(look(B).text.empty());   // not in the other account, whatever Discord does to its bar
    dismiss(A);
    CHECK(events() == "1 close");
    g_slot.erase({A.a, A.b});
    g_now += 60000;
    CHECK(look(A).text.empty() && look(B).text.empty());

    // A click through channels every 3 s, and one every 1.1 s, for 10 minutes: always up
    for (uint64_t every : {3000, 1100}) {
        reset();
        notice_show(1, "one", "", 5);
        CHECK(look(A).text == "one");
        int missing = 0;
        for (uint64_t t = 0; t < 600000; t += every) {
            g_now += every;
            g_slot.erase({A.a, A.b});
            missing += look(A).text != "one";
        }
        CHECK(missing == 0 && events().empty());
    }

    // It is put there once, not in every frame
    reset();
    notice_show(1, "one", "", 5);
    g_sets = 0;
    look(A); look(A); look(A);
    CHECK(g_sets == 1);

    // Discord empties the slot in every frame: Cinder waits longer each time and gives up in the end
    reset();
    notice_show(1, "one", "", 5);
    g_sets = 0;
    for (int i = 0; i < 100000; i++) {   // 100 frames a second, 1000 s
        look(A);
        g_slot.erase({A.a, A.b});
        g_now += 10;
    }
    CHECK(g_sets >= 5 && g_sets <= 12);
    CHECK(events() == "1 gone");
    // The next one is tried again
    notice_show(2, "two", "", 5);
    CHECK(look(A).text == "two");

    // Discord's own notice is up: Cinder's never goes over it, and comes when it is closed
    reset();
    g_slot[{A.a, A.b}] = {"Failed to launch game", ""};
    notice_show(1, "one", "", 5);
    CHECK(look(A).text == "Failed to launch game");
    g_slot.erase({A.a, A.b});
    CHECK(look(A).text == "one");
    g_slot[{A.a, A.b}] = {"Failed to launch game", ""};
    CHECK(look(A).text == "Failed to launch game");
    notice_clear(1);
    g_slot.erase({A.a, A.b});
    CHECK(look(A).text.empty() && events().empty());

    // For any account: it goes along to the other one, and closed there it is closed
    reset();
    notice_show(1, "update", "Update now", 5, NoticeStay::any_account);
    CHECK(look(A).text == "update");
    CHECK(look(B).text == "update");
    dismiss(B);
    CHECK(events() == "1 close");
    CHECK(look(A).text.empty() && look(B).text.empty());

    // A newer one goes over it; the older one is back once that is closed
    reset();
    notice_show(1, "one", "", 5);
    CHECK(look(A).text == "one");
    notice_show(2, "two", "", 5);
    CHECK(look(A).text == "two");
    dismiss(A);
    CHECK(look(A).text == "one");
    CHECK(events() == "2 close");
    // Two before the bar is drawn: the newer one first, and it stays there
    reset();
    notice_show(1, "one", "", 5);
    notice_show(2, "two", "", 5);
    CHECK(look(A).text == "two");
    CHECK(look(A).text == "two");
    dismiss(A);
    CHECK(look(A).text == "one");

    // Two accounts. The numbers of a scope say nothing about whose it is: it is learnt while one of them is connected alone.
    const Account C{1, 30};
    new_start();
    connected({100});
    look(A);
    notice_show(1, "private", "", 5, NoticeStay::this_account, 100);
    CHECK(look(A).text == "private");
    connected({100}, true);   // somebody signs in, maybe the same one again: it stays where it is, and a new one waits
    CHECK(look(B).text.empty() && look(A).text == "private");
    notice_show(3, "new", "", 5, NoticeStay::this_account, 100);
    CHECK(look(B).text.empty() && look(A).text == "private");
    notice_clear(3);
    connected({100});
    CHECK(look(B).text.empty() && look(A).text == "private");
    connected({100, 200});
    CHECK(look(B).text.empty() && look(A).text.empty());
    notice_show(2, "for B", "", 5, NoticeStay::this_account, 200);
    CHECK(look(A).text.empty() && look(B).text.empty());
    connected({200});
    CHECK(look(B).text == "for B" && look(A).text.empty() && look(B).text == "for B");   // (the other one isn't there)
    connected({100, 200});   // both are known now
    CHECK(look(A).text == "private" && look(B).text == "for B" && look(C).text.empty());
    g_slot.erase({A.a, A.b});
    CHECK(look(B).text == "for B" && look(A).text == "private");
    // ... and it doesn't hold up the others: said once, and it is still there when its account is back
    notice_clear(2);
    events();
    g_now += 2000; look(A); g_now += 2000; look(B);
    CHECK(events().empty());
    g_now += 2000; look(B); g_now += 2000; look(B);
    CHECK(events() == "1 hidden");
    CHECK(look(A).text == "private");

    // B's bar is drawn before anything of its sign-in is seen: it isn't taken for A's
    new_start();
    g_log.clear();
    connected({100});
    look(A); look(B);
    connected({100, 200}); look(B);
    connected({200});
    notice_show(1, "for A", "", 5, NoticeStay::this_account, 100);
    notice_show(2, "for B", "", 5, NoticeStay::this_account, 200);
    look(B);
    connected({100, 200});
    CHECK(look(B).text == "for B" && look(A).text == "for A");
    CHECK(logged("notice: it is known now whose bar this is") == 2 && logged("has one already") == 1 && logged("isn't known either") == 0);

    // All accounts share one scope: nothing of one is there once there was another, unless its account is alone again
    new_start();
    connected({100});
    notice_show(1, "private", "", 5, NoticeStay::this_account, 100);
    CHECK(look(A).text == "private");
    connected({100, 200});
    CHECK(look(A).text.empty());
    connected({200});
    notice_show(2, "for B", "", 5, NoticeStay::this_account, 200);
    CHECK(look(A).text.empty());
    connected({100, 200});
    CHECK(look(A).text.empty());
    connected({100});
    CHECK(look(A).text == "private");

    // Not known whose the notice is, or two scopes whose account isn't known: it waits
    new_start();
    connected({100, 200});
    notice_show(1, "early", "", 5, NoticeStay::this_account, 0);
    notice_show(2, "for B", "", 5, NoticeStay::this_account, 200);
    look(A); look(B);
    connected({200});
    g_log.clear();
    CHECK(look(A).text.empty() && look(B).text.empty());
    CHECK(logged("notice: whose bar this is stays open, another one's isn't known either") == 2 && logged("known now") == 0);
    // Nobody is connected yet (the sign-in's own screen): that scope doesn't count
    new_start();
    look(C);
    connected({100}); look(A);
    connected({100, 200});
    connected({200});
    notice_show(1, "for B", "", 5, NoticeStay::this_account, 200);
    CHECK(look(B).text == "for B");

    // One account, tied to the screen before the sign-in: told, and shown when it is asked for again
    new_start();
    notice_show(1, "early", "", 5, NoticeStay::this_account, 0);
    CHECK(look(C).text == "early");
    g_now += 4000;
    CHECK(look(A).text.empty());
    CHECK(events() == "1 hidden");
    connected({100});
    notice_show(1, "early", "", 5, NoticeStay::this_account, 100);
    CHECK(look(A).text == "early");
    new_start();

    one_account();

    // Nobody looks the slot up, as before Discord draws anything: it waits, and is there once somebody does
    reset();
    g_log.clear();
    notice_show(1, "one", "", 5, NoticeStay::any_account);
    CHECK(logged("notice: #1 waits for the bar") == 1 && logged("notice: shown") == 0);
#ifdef __linux__
    CHECK(list_has(A.a, A.b));    // (the look-up that put it there gets it)
#else
    CHECK(!list_has(A.a, A.b));   // (the look-up that put it there was told what was there before)
#endif
    CHECK(logged("notice: shown #1") == 1 && logged("is drawn") == 0);
    CHECK(look(A).text == "one" && look(A).text == "one");
    CHECK(logged("notice: #1 is drawn") == 1);
    // The log says why one doesn't come: once each
    reset();
    g_log.clear();
    g_slot[{A.a, A.b}] = {"Failed to launch game", ""};
    notice_show(1, "one", "", 5, NoticeStay::any_account);
    look(A); look(A);
    CHECK(logged("notice: #1 waits, a notice of Discord's is up") == 1 && logged("shown") == 0);
    notice_clear(1);
    CHECK(logged("notice: #1 taken back before it was in the bar") == 1);
    reset();
    g_log.clear();
    connected({100}); look(A);
    connected({100, 200});
    notice_show(1, "for B", "", 5, NoticeStay::this_account, 200);
    CHECK(look(A).text.empty() && look(A).text.empty());
    CHECK(logged("notice: #1 waits, it isn't for the account of this bar") == 1 && logged("shown") == 0);
    connected({200});
    CHECK(look(B).text == "for B");
    CHECK(notice_available() && logged("notice: off") == 0);
    return finish();
}
