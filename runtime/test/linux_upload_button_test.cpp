// BetterUploadButton's native part on Linux (plugins/betterUploadButton/native.cpp) without Phoenix:
// the composer's render hook passes every argument on, a click on the "+" uploads, a right click
// inside its bounds (and only there) is taken as a left one that opens the menu, and nothing changes
// with the plugin off. Symbols, MinHook and platform/linux/input.cpp are stubbed below.
//   sh test/linux_upload_button_test.sh   (from runtime/; Linux)
#include <MinHook.h>
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include "core/plugins.h"
#include "core/symbols.h"
#include "platform/linux/input.h"
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static void (*g_start)() = nullptr;
NativePatch::NativePatch(const char* p, void (*i)(), bool portable, const char* feature) : plugin(p), install(i), portable(portable), feature(feature) { g_start = i; }
static bool g_enabled = true;
bool cinder_plugin_enabled(const char* name, bool) { return g_enabled && std::string(name) == "BetterUploadButton"; }
void vp_log(const char*, ...) {}

static uint8_t g_plus_fn[16], g_render_fn[16], g_exe[16];
static int64_t g_bounds = 0x478;
uint8_t* cinder_exe_base() { return g_exe; }
uint8_t* cinder_symbol_opt(const char* name) {
    const std::string n = name;
    return n == "composer_plus_clicked" ? g_plus_fn : n == "composer_render" ? g_render_fn : nullptr;
}
int64_t cinder_field(const char* name, int64_t) { return std::string(name) == "composer_plus_bounds" ? g_bounds : kNoField; }

extern "C" { std::atomic<uint32_t> cinder_places_opened{0}; }   // platform/linux/open_channel.cpp

static bool (*g_inside)(float, float) = nullptr;
static bool g_rewrites = false;   // whether right clicks can be rewritten on this build
bool linux_right_click_as_left(bool (*inside)(float, float)) { if (g_rewrites) g_inside = inside; return g_rewrites; }

// ---- Phoenix's own functions
static uint64_t g_count = 0;
static uint64_t plus(void* view, uint64_t count, void* window, void* cx) {
    CHECK(view == (void*)1 && window == (void*)3 && cx == (void*)4);
    g_count = count;
    return 99;
}
struct Args { uint64_t r[6]; double x[8]; uint64_t s[6]; };
static Args g_got;
static void* render(uint64_t a, uint64_t b, uint64_t c, uint64_t d, uint64_t e, uint64_t f, double x0, double x1, double x2, double x3, double x4,
                    double x5, double x6, double x7, uint64_t s0, uint64_t s1, uint64_t s2, uint64_t s3, uint64_t s4, uint64_t s5) {
    g_got = {{a, b, c, d, e, f}, {x0, x1, x2, x3, x4, x5, x6, x7}, {s0, s1, s2, s3, s4, s5}};
    return (void*)0x55;
}
static std::map<void*, void*> g_hooks;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) {
    g_hooks[target] = detour;
    *orig = target == g_plus_fn ? (void*)&plus : (void*)&render;
    return MH_OK;
}
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }

// The count Phoenix's handler gets for a click with this one.
static uint64_t clicked(uint64_t count) {
    g_count = 0;
    CHECK(((decltype(&plus))g_hooks.at(g_plus_fn))((void*)1, count, (void*)3, (void*)4) == 99);
    return g_count;
}

int main() {
    g_bounds = kNoField;
    g_start();
    CHECK(g_hooks.empty() && !g_inside);   // without the bounds nothing is hooked
    g_bounds = 0x478;
    g_start();
    CHECK(g_hooks.empty() && !g_inside);   // nor where the menu would have no way left to open
    g_rewrites = true;
    g_start();
    CHECK(g_hooks.size() == 2 && g_inside);
    if (g_fail) return 1;

    // The "+" at 100,700, 40 by 32.
    alignas(8) static uint8_t view[0x1200];
    struct { uint64_t strong, weak; float at[4]; } cell = {1, 1, {100, 700, 40, 32}};
    void* p = &cell;
    memcpy(view + 0x478, &p, 8);
    CHECK(!g_inside(110, 710));   // no composer seen yet

    const uint64_t v = (uint64_t)view;
    CHECK(((decltype(&render))g_hooks.at(g_render_fn))(1, v, 3, 4, 5, 6, .1, .2, .3, .4, .5, .6, .7, .8, 11, 12, 13, 14, 15, 16) == (void*)0x55);
    const Args want = {{1, v, 3, 4, 5, 6}, {.1, .2, .3, .4, .5, .6, .7, .8}, {11, 12, 13, 14, 15, 16}};
    CHECK(memcmp(&g_got, &want, sizeof want) == 0);

    CHECK(clicked(1) == 2 && clicked(2) == 2 && clicked(3) == 3);
    CHECK(!g_inside(99, 710) && !g_inside(140, 710) && !g_inside(110, 699) && !g_inside(110, 732));
    CHECK(clicked(1) == 2);
    CHECK(g_inside(100, 700) && clicked(1) == 1 && clicked(1) == 2);
    CHECK(g_inside(139.5f, 731.5f) && clicked(1) == 1);
    cell.at[2] = 0;   // not laid out
    CHECK(!g_inside(110, 710));
    cell.at[2] = 4000;   // not a button
    CHECK(!g_inside(110, 710));
    cell.at[2] = 40;
    for (const uint64_t gone : {0ull, 0x7f0000001000ull}) {   // the chat was closed, and its memory given back
        cell.strong = gone;
        CHECK(!g_inside(110, 710));
    }
    cell.strong = 1;
    cell.weak = 0;
    CHECK(!g_inside(110, 710));
    cell.weak = 1;
    CHECK(g_inside(110, 710) && clicked(1) == 1);
    cinder_places_opened++;   // Friends, or another chat that isn't drawn yet
    CHECK(!g_inside(110, 710) && clicked(1) == 2);
    CHECK(((decltype(&render))g_hooks.at(g_render_fn))(1, v, 3, 4, 5, 6, .1, .2, .3, .4, .5, .6, .7, .8, 11, 12, 13, 14, 15, 16) == (void*)0x55);
    CHECK(memcmp(&g_got, &want, sizeof want) == 0 && g_inside(110, 710) && clicked(1) == 1);

    g_rewrites = false;   // its hook didn't go in after all: a click is Phoenix's
    CHECK(clicked(1) == 1 && clicked(2) == 2);
    g_rewrites = true;
    CHECK(clicked(1) == 2);

    g_enabled = false;
    Sleep(1100);   // looked up once a second
    CHECK(!g_inside(110, 710) && clicked(1) == 1 && clicked(2) == 2);

    printf("%d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
