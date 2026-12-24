// Phoenix's notice bar (core/notice.cpp) without Phoenix, with two accounts: each has a slot of its own,
// and the bar shows the slot of the account that is up. A notice left in one account must not hide the
// warning that stays (keep) in another, and closing one must leave the other's alone. Symbols, MinHook
// and Phoenix's functions are stubbed below.
//   sh test/notice_native_test.sh   (from runtime/; Linux)
#include <windows.h>
#include <MinHook.h>
#include <intrin.h>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <utility>
#include <vector>
#include "core/notice.h"

#ifdef _MSC_VER
#define NOINLINE __declspec(noinline)
#else
#define NOINLINE __attribute__((noinline))
#endif

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

struct RString { uint64_t cap; const uint8_t* ptr; uint64_t len; };
struct ShownNotice { RString text, key; };
constexpr uint64_t kNone = 0x8000000000000000ull;

// Phoenix's slots, per account scope.
struct Shown { std::string text, key; };
static std::map<std::pair<uint64_t, uint64_t>, Shown> g_slot;
static int g_own_dismissals = 0;

static uint8_t f_get[16], f_new[16], f_dismiss[16];
static uint8_t* g_render_ret = nullptr;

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
static void phoenix_set(uint64_t a, uint64_t b, ShownNotice* v, void*) {
    g_slot[{a, b}] = {std::string((const char*)v->text.ptr, v->text.len), std::string((const char*)v->key.ptr, v->key.len)};
}
static void phoenix_clear(const uint64_t* sel, uint8_t, void*) { g_slot.erase({sel[1], sel[2]}); }
static std::vector<std::string*> g_strings;   // (freed at the end: the slots copy them)
static void phoenix_clone(RString* out, const RString* src) {
    g_strings.push_back(new std::string((const char*)src->ptr, src->len));
    *out = {src->len, (const uint8_t*)g_strings.back()->data(), src->len};
}
static void* phoenix_new(void* out, const char*, size_t, uint8_t colour, void*, void*) {
    memset(out, 0, 0x98);
    ((uint8_t*)out)[0] = colour;
    ((uint8_t*)out)[0x58] = 0xff;
    return out;
}
static void phoenix_dismiss(void*, void*, void*, void*) { g_own_dismissals++; }

void vp_log(const char*, ...) {}
void native_page_request_redraw() {}
bool cinder_smolstr_make(void* out, const char* p, size_t n) {
    memset(out, 0, 24);
    memcpy(out, p, n < 23 ? n : 23);
    return true;
}
uint8_t* cinder_symbol_opt(const char* name) {
    const std::string n = name;
    return n == "shown_notice_get" ? f_get : n == "shown_notice_set" ? (uint8_t*)&phoenix_set
         : n == "shown_notice_clear" ? (uint8_t*)&phoenix_clear : n == "string_clone" ? (uint8_t*)&phoenix_clone
         : n == "message_notice_new" ? f_new : n == "shown_notice_dismiss_click" ? f_dismiss
         : n == "shown_notice_render_ret" ? g_render_ret : nullptr;
}
static std::map<void*, void*> g_hooks;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) {
    g_hooks[target] = detour;
    *orig = target == f_get ? (void*)&phoenix_get : target == f_new ? (void*)&phoenix_new : (void*)&phoenix_dismiss;
    return MH_OK;
}
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }

using get_t = uint64_t (*)(void*, uint64_t, uint64_t, void*);
using new_t = void* (*)(void*, const char*, size_t, uint8_t, void*, void*);
using click_t = void (*)(void*, void*, void*, void*);

// The renderer's one call of get: notice.cpp knows it by its return address, which probe tells first.
static volatile uint64_t g_after = 0;
static NOINLINE void renderer_get(get_t get, void* out, uint64_t a, uint64_t b) {
    static int app;
    uint64_t r = get(out, a, b, &app);
    g_after = g_after + r + 1;   // (keeps it a call, not a jump)
}
static NOINLINE uint64_t probe(void*, uint64_t, uint64_t, void*) { g_render_ret = (uint8_t*)_ReturnAddress(); return 0; }

struct Account { uint64_t a, b; };
static const Account A{1, 10}, B{1, 20};
struct Bar { std::string text, button; int colour = -1; void* data = nullptr; void* const* vtable = nullptr; };

// Draws the bar of an account a few frames long; what it shows then.
static Bar look(Account who) {
    Bar bar;
    for (int frame = 0; frame < 4; frame++) {
        bar = {};
        ShownNotice n;
        static int app;
        ((get_t)g_hooks.at(f_get))(&n, who.a, who.b, &app);   // which bar is there; an empty one isn't drawn
        if (n.text.cap == kNone) continue;
        renderer_get((get_t)g_hooks.at(f_get), &n, who.a, who.b);
        if (n.text.cap == kNone) continue;
        alignas(8) uint8_t m[0x98];
        ((new_t)g_hooks.at(f_new))(m, "id", 2, 4, nullptr, nullptr);
        bar.text.assign((const char*)n.text.ptr, n.text.len);
        bar.colour = m[0];
        if (m[0x58] != 0xff) {
            bar.button = (const char*)m + 0x58;
            memcpy(&bar.data, m + 0x70, 8);
            memcpy(&bar.vtable, m + 0x78, 8);
        }
    }
    return bar;
}
static void dismiss(Account who) {
    uint64_t self[2] = {who.a, who.b};
    ((click_t)g_hooks.at(f_dismiss))(self, nullptr, nullptr, nullptr);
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
static void warn() { notice_show(kWarning, "stopped", "", 3, true); }
// Nothing shown, nothing kept.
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

int main() {
    renderer_get(&probe, nullptr, 0, 0);
    CHECK(notice_install(f_get));
    notice_set_listener([](uint64_t id, const char* what) { g_events.push_back(std::to_string(id) + " " + what); });

    // One account, as before: text, colour, button, close
    notice_show(1, "one", "Open", 5);
    Bar bar = look(A);
    CHECK(bar.text == "one" && bar.colour == 5 && bar.button == "Open");
    press(bar);
    CHECK(events() == "1 button");
    dismiss(A);
    CHECK(events() == "1 close");
    CHECK(look(A).text.empty() && g_own_dismissals == 0);

    // Phoenix empties the slot when the channel changes: the notice is still there, with its button
    reset();
    notice_show(3, "three", "Open", 5);
    CHECK(look(A).text == "three");
    g_slot.clear();
    ShownNotice other;
    static int app;
    ((get_t)g_hooks.at(f_get))(&other, A.a, A.b, &app);   // which bar is there? (the renderer comes only for one)
    CHECK(other.text.cap != kNone && g_slot.size() == 1);
    bar = look(A);
    CHECK(bar.text == "three" && bar.colour == 5 && bar.button == "Open");
    CHECK(events().empty());
    dismiss(A);
    CHECK(events() == "3 close" && look(A).text.empty());
    notice_show(4, "four", "", 5);
    CHECK(look(A).text == "four");
    notice_clear(4);
    CHECK(look(A).text.empty() && g_slot.empty());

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
    CHECK(g_slot.count({B.a, B.b}) == 1);   // (Phoenix's own click, stubbed here, would clear it)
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
    CHECK(events() == std::to_string(kWarning) + " gone");
    g_slot.erase({A.a, A.b});
    CHECK(look(A).text == "stopped");
    notice_clear(kWarning);
    CHECK(look(A).text.empty() && look(B).text.empty());

    for (std::string* s : g_strings) delete s;
    printf("notice_native: %d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
