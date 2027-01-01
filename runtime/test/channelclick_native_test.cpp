// The channel row's click hook (ui/channel_click.cpp) without Phoenix: the builds it is made on, what it
// reads from the row and the event, that a prevented click is not run and any other one is, with the
// same arguments and nothing changed. Symbols, MinHook and JS are stubbed below.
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

static std::string g_build;
static bool g_symbol = true, g_prevent = false;
static uint8_t g_fn[16];
static int g_js_calls = 0, g_js_clicks = -1;
static uint64_t g_js_channel = 0;

void vp_log(const char*, ...) {}
const char* cinder_build() { return g_build.c_str(); }
uint8_t* cinder_symbol_opt(const char* name) { return g_symbol && std::string(name) == "channel_list_click" ? g_fn : nullptr; }
bool cinder_js_channel_click(uint64_t channel, int clicks) { g_js_calls++; g_js_channel = channel; g_js_clicks = clicks; return g_prevent; }

static int g_orig_calls = 0;
static const void* g_seen[4];
static void __fastcall click_orig(void* window, void* app, const uint8_t* row, const uint8_t* event) {
    g_orig_calls++;
    g_seen[0] = window; g_seen[1] = app; g_seen[2] = row; g_seen[3] = event;
}

static std::map<void*, std::pair<void*, bool>> g_hooks;
static bool g_create_fails = false, g_enable_fails = false;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) {
    if (g_create_fails) return MH_ERROR_MEMORY_ALLOC;
    g_hooks[target] = {detour, false};
    *orig = (void*)&click_orig;
    return MH_OK;
}
MH_STATUS WINAPI MH_EnableHook(LPVOID target) {
    if (g_enable_fails) return MH_ERROR_MEMORY_PROTECT;
    g_hooks.at(target).second = true;
    return MH_OK;
}
MH_STATUS WINAPI MH_RemoveHook(LPVOID target) { g_hooks.erase(target); return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS st) { return st == MH_OK ? "MH_OK" : "failed"; }

using click_t = void(__fastcall*)(void*, void*, const uint8_t*, const uint8_t*);
constexpr uint64_t kChannel = 0xfedcba9876543210ull;

// One click with this event; true when Phoenix's own click ran, with what it was given.
static bool click(uint8_t kind, uint64_t count, bool prevent, uint64_t channel = kChannel) {
    alignas(8) uint8_t row[0x30], event[0x60], row0[0x30], event0[0x60];
    memset(row, 0x5a, sizeof row);
    memset(event, 0xa5, sizeof event);
    memcpy(row + 0x20, &channel, 8);
    memcpy(event + 0x08, &count, 8);
    event[0x2e] = kind;
    memcpy(row0, row, sizeof row);
    memcpy(event0, event, sizeof event);
    int window = 0, app = 0;
    g_prevent = prevent;
    g_js_calls = g_orig_calls = 0;
    ((click_t)g_hooks.at(g_fn).first)(&window, &app, row, event);
    CHECK(memcmp(row, row0, sizeof row) == 0 && memcmp(event, event0, sizeof event) == 0);
    if (g_orig_calls) CHECK(g_orig_calls == 1 && g_seen[0] == &window && g_seen[1] == &app && g_seen[2] == row && g_seen[3] == event);
    return g_orig_calls == 1;
}

int main() {
    for (const char* other : {"phoenix-2.0.101321", "phoenix-2.0.102033", "linux-000000000000", ""}) {
        g_build = other;
        CHECK(!channel_click_install() && g_hooks.empty());
    }
    g_build = "phoenix-2.0.101989";
    g_symbol = false;
    CHECK(!channel_click_install() && g_hooks.empty());
    g_symbol = true;
    g_create_fails = true;
    CHECK(!channel_click_install() && g_hooks.empty());
    g_create_fails = false;
    g_enable_fails = true;
    CHECK(!channel_click_install() && g_hooks.empty());   // (made, then taken away again)
    g_enable_fails = false;
    for (const char* b : {"phoenix-2.0.102170", "phoenix-2.0.102335", "phoenix-2.0.102344", "linux-7d70c30ec215"}) {   // compared as well
        g_build = b;
        CHECK(channel_click_install());
        CHECK(g_hooks.size() == 1 && g_hooks.at(g_fn).second);
        g_hooks.clear();
    }
    g_build = "phoenix-2.0.101989";
    CHECK(channel_click_install());
    CHECK(g_hooks.size() == 1 && g_hooks.at(g_fn).second);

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

    // Without a row or an event: Phoenix's own click, nobody is asked.
    alignas(8) uint8_t some[0x60] = {1};
    g_prevent = true;
    for (int i = 0; i < 2; i++) {
        g_js_calls = g_orig_calls = 0;
        ((click_t)g_hooks.at(g_fn).first)(nullptr, nullptr, i ? some : nullptr, i ? nullptr : some);
        CHECK(g_orig_calls == 1 && g_js_calls == 0);
    }

    printf("channelclick_native_test: %d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
