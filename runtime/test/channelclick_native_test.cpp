// The channel row's click hook (ui/channel_click.cpp) without Phoenix, as on Linux: that it needs the scan's
// three fields and both functions, what it reads from the row and from the event with them, that a prevented click is not run
// and any other one is, with the same arguments and nothing changed. Symbols, MinHook and JS are stubbed below.
//   sh test/channelclick_native_test.sh   (from runtime/; Linux)
#include <MinHook.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)

bool channel_click_install();

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

static bool g_symbol = true, g_dispatch_found = true, g_prevent = false;
static uint8_t g_fn[16], g_dispatch_fn[16];
static int g_js_calls = 0, g_js_clicks = -1;
static uint64_t g_js_channel = 0;

void vp_log(const char*, ...) {}
const char* cinder_build() { return "phoenix-2.0.102204"; }   // (any build: the fields decide)
static std::map<std::string, int64_t> g_fields;
int64_t cinder_field(const char* name, int64_t) { return g_fields.count(name) ? g_fields[name] : INT64_MIN; }
uint8_t* cinder_symbol_opt(const char* name) {
    if (std::string(name) == "channel_list_click") return g_symbol ? g_fn : nullptr;
    return std::string(name) == "click_dispatch" && g_dispatch_found ? g_dispatch_fn : nullptr;
}
bool cinder_js_channel_click(uint64_t channel, int clicks) { g_js_calls++; g_js_channel = channel; g_js_clicks = clicks; return g_prevent; }

static int g_orig_calls = 0;
static const void* g_seen[4];
static void __fastcall click_orig(void* window, void* app, const uint8_t* row, const uint8_t* event) {
    g_orig_calls++;
    g_seen[0] = window; g_seen[1] = app; g_seen[2] = row; g_seen[3] = event;
}

static std::map<void*, std::pair<void*, bool>> g_hooks;
static void* g_enable_fails = nullptr;   // the function whose hook can't go in
static bool g_create_fails = false;

using click_t = void(__fastcall*)(void*, void*, const uint8_t*, const uint8_t*);
using dispatch_t = void (*)(const void*, const uint8_t*, uint64_t, void*, void*);

// Phoenix's dispatch: it runs the action of what was clicked, for a channel's row the click with the action's own data.
// `inner` is a click handled inside of this one.
struct Props { const uint8_t* row; const uint8_t* action; const Props* inner; const uint8_t* inner_event; };
static int g_dispatched = 0;
static void dispatch_orig(const void* p, const uint8_t* event, uint64_t pressed, void* window, void* app) {
    const Props& props = *(const Props*)p;
    g_dispatched++;
    CHECK(event && pressed == 1);
    if (props.inner) ((dispatch_t)g_hooks.at(g_dispatch_fn).first)(props.inner, props.inner_event, 1, window, app);
    if (props.row) ((click_t)g_hooks.at(g_fn).first)(window, app, props.row, props.action);
}
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) {
    if (g_create_fails) return MH_ERROR_MEMORY_ALLOC;
    g_hooks[target] = {detour, false};
    *orig = target == g_fn ? (void*)&click_orig : (void*)&dispatch_orig;
    return MH_OK;
}
MH_STATUS WINAPI MH_EnableHook(LPVOID target) {
    if (g_enable_fails == target) return MH_ERROR_MEMORY_PROTECT;
    g_hooks.at(target).second = true;
    return MH_OK;
}
MH_STATUS WINAPI MH_RemoveHook(LPVOID target) { g_hooks.erase(target); return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS st) { return st == MH_OK ? "MH_OK" : "failed"; }

constexpr uint64_t kChannel = 0xfedcba9876543210ull;
static size_t g_id_at = 0x20, g_kind_at = 0x2e, g_count_at = 0x08;

// One click with this event; true when Phoenix's own click ran, with what it was given.
static bool click(uint8_t kind, uint64_t count, bool prevent, uint64_t channel = kChannel) {
    alignas(8) uint8_t row[0x40], event[0x60], action[0x60], row0[0x40], event0[0x60];
    memset(row, 0x5a, sizeof row);
    memset(event, 0xa5, sizeof event);
    memset(action, 0x5c, sizeof action);   // (read as an event, a hundred clicks)
    memcpy(row + g_id_at, &channel, 8);
    memcpy(event + g_count_at, &count, 8);
    event[g_kind_at] = kind;
    memcpy(row0, row, sizeof row);
    memcpy(event0, event, sizeof event);
    int window = 0, app = 0;
    g_prevent = prevent;
    g_js_calls = g_orig_calls = g_dispatched = 0;
    const Props props = {row, action, nullptr, nullptr};
    ((dispatch_t)g_hooks.at(g_dispatch_fn).first)(&props, event, 1, &window, &app);
    CHECK(g_dispatched == 1);
    CHECK(memcmp(row, row0, sizeof row) == 0 && memcmp(event, event0, sizeof event) == 0);
    if (g_orig_calls) CHECK(g_orig_calls == 1 && g_seen[0] == &window && g_seen[1] == &app && g_seen[2] == row && g_seen[3] == action);
    return g_orig_calls == 1;
}

int main() {
    const std::map<std::string, int64_t> fields = {{"channel_click_id", 0x20}, {"click_event_kind", 0x2e}, {"click_event_count", 0x08}};
    for (auto& [name, at] : fields)      // one that the scan didn't find, or no offset the hook could read
        for (int64_t bad : {INT64_MIN, (int64_t)-8, (int64_t)0x1000, (int64_t)0x0b}) {
            if (bad == 0x0b && name == "click_event_kind") continue;   // (one byte: any place)
            g_fields = fields;
            if (bad == INT64_MIN) g_fields.erase(name); else g_fields[name] = bad;
            CHECK(!channel_click_install() && g_hooks.empty());
        }
    g_fields = fields;
    g_symbol = false;
    CHECK(!channel_click_install() && g_hooks.empty());
    g_symbol = true;
    g_dispatch_found = false;   // without the event, a click of the mouse and Enter are the same
    CHECK(!channel_click_install() && g_hooks.empty());
    g_dispatch_found = true;
    g_create_fails = true;
    CHECK(!channel_click_install() && g_hooks.empty());
    g_create_fails = false;
    g_enable_fails = g_dispatch_fn;
    CHECK(!channel_click_install() && g_hooks.empty());   // (made, then taken away again)
    g_enable_fails = g_fn;
    CHECK(!channel_click_install() && !g_hooks.count(g_fn));   // (the other one only remembers)
    g_enable_fails = nullptr;
    g_hooks.clear();
    // Fields at other places are followed.
    g_fields = {{"channel_click_id", 0x28}, {"click_event_kind", 0x36}, {"click_event_count", 0x10}};
    g_id_at = 0x28; g_kind_at = 0x36; g_count_at = 0x10;
    CHECK(channel_click_install());
    CHECK(g_hooks.size() == 2 && g_hooks.at(g_fn).second && g_hooks.at(g_dispatch_fn).second);
    CHECK(!click(1, 2, true) && g_js_channel == kChannel && g_js_clicks == 2);
    CHECK(click(2, 2, false) && g_js_channel == kChannel && g_js_clicks == 0);
    g_hooks.clear();
    g_fields = fields;
    g_id_at = 0x20; g_kind_at = 0x2e; g_count_at = 0x08;
    CHECK(channel_click_install());
    CHECK(g_hooks.size() == 2 && g_hooks.at(g_fn).second && g_hooks.at(g_dispatch_fn).second);

    for (uint8_t kind : {0, 1}) {   // the mouse
        CHECK(click(kind, 1, false) && g_js_calls == 1 && g_js_channel == kChannel && g_js_clicks == 1);
        CHECK(!click(kind, 1, true) && g_js_calls == 1);
        CHECK(click(kind, 2, false) && g_js_clicks == 2);
        CHECK(click(kind, 0, false) && g_js_clicks == 1);       // a mouse click is never 0
        CHECK(click(kind, ~0ull, false) && g_js_clicks == 100);
    }
    CHECK(click(2, 7, false) && g_js_calls == 1 && g_js_clicks == 0);   // not the mouse: its count isn't one
    CHECK(!click(2, 7, true));
    CHECK(click(0, 1, true, 0) && g_js_calls == 0);             // no channel: nobody is asked

    // Without a row, or outside of a click: Phoenix's own click, nobody is asked.
    alignas(8) uint8_t some[0x60] = {1};
    g_prevent = true;
    g_js_calls = g_orig_calls = 0;
    ((click_t)g_hooks.at(g_fn).first)(nullptr, nullptr, some, some);
    CHECK(g_orig_calls == 1 && g_js_calls == 0);
    const Props none = {nullptr, some, nullptr, nullptr};
    ((dispatch_t)g_hooks.at(g_dispatch_fn).first)(&none, some, 1, nullptr, nullptr);
    CHECK(g_orig_calls == 1 && g_js_calls == 0);
    ((click_t)g_hooks.at(g_fn).first)(nullptr, nullptr, some, some);   // (the event is forgotten again)
    CHECK(g_orig_calls == 2 && g_js_calls == 0);

    // A click handled inside of another one: each has its own event.
    alignas(8) uint8_t row[0x40] = {}, enter[0x60] = {}, twice[0x60] = {};
    memcpy(row + g_id_at, &kChannel, 8);
    enter[g_kind_at] = 2;
    twice[g_count_at] = 2;
    const Props in = {row, some, nullptr, nullptr}, out = {row, some, &in, enter};
    g_prevent = false;
    g_js_calls = 0;
    ((dispatch_t)g_hooks.at(g_dispatch_fn).first)(&out, twice, 1, nullptr, nullptr);
    CHECK(g_js_calls == 2 && g_js_clicks == 2);   // (the outer one is the last)

    printf("channelclick_native_test: %d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
