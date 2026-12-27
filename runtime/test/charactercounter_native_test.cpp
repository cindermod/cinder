// CharacterCounter's native side on Linux (plugins/characterCounter/native.cpp), without Phoenix:
// stand-ins for the counter's props, its render and the number's text, which the render asks for
// first. The text must become "count/max" in the String Phoenix made, and nothing else may change.
//   sh test/charactercounter_native_test.sh   (from runtime/; Linux)
#include <windows.h>
#include <MinHook.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <vector>
#include "core/smolstr.h"
#include "core/symbols.h"
#include "core/plugins.h"
#include "json.hpp"
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

// ---- stubs: what native.cpp and plugins.cpp link against
using u64 = uint64_t;
static std::map<std::string, uint8_t*> g_symbols;
static bool g_enabled = true;
static std::vector<std::string> g_logs;

void vp_log(const char* fmt, ...) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    g_logs.push_back(buf);
}
uint8_t* cinder_exe_base() { static uint8_t base; return &base; }
uint8_t* cinder_symbol_opt(const char* name) { auto it = g_symbols.find(name); return it == g_symbols.end() ? nullptr : it->second; }
bool cinder_plugin_enabled(const char* plugin, bool) { return strcmp(plugin, "CharacterCounter") == 0 && g_enabled; }
const char* WINAPI MH_StatusToString(MH_STATUS st) { return st == MH_OK ? "MH_OK" : "failed"; }
MH_STATUS WINAPI MH_RemoveHook(LPVOID) { return MH_OK; }

// MinHook: the original is the function itself, the detours are called through g_hooks.
static std::map<void*, void*> g_hooks;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) { g_hooks[target] = detour; *orig = target; return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
template <class F> static F* hooked(F* f) { auto it = g_hooks.find((void*)f); return it == g_hooks.end() ? f : (F*)it->second; }
static bool logged(const char* what) {
    for (const std::string& l : g_logs) if (l.find(what) != std::string::npos) return true;
    return false;
}
static void start(std::map<std::string, void*> symbols) {
    g_symbols.clear();
    for (auto& [n, p] : symbols) g_symbols[n] = (uint8_t*)p;
    g_hooks.clear();
    g_logs.clear();
    cinder_install_native_patches(true);
}

static int64_t g_shift = 0;        // the map's offsets are the usual ones and this many bytes
static const char* g_no_field = "";
int64_t cinder_field(const char* name, int64_t absent) { return strcmp(name, g_no_field) == 0 ? kNoField : absent + g_shift; }
static int g_filters = 0;
bool cinder_smolstr_filter(SmolStrFilter) { g_filters++; return true; }

struct Text { u64 cap; char* ptr; u64 len; };
static u64 g_room = 19;
static char g_buf[32];             // the room, and bytes after it that nobody may write
// Phoenix's: only kind 2 is written, for a draft far from the limit; near it the whole props are, and from 2001
// characters on too, with the flair and, up to the last tenth, without the number (kind 0).
static uint8_t g_props[0x80];
static int64_t* at(size_t offset) { return (int64_t*)(g_props + g_shift + offset); }
[[gnu::noinline]] static u64 props(uint8_t* out, const char* text, u64 len, u64 max) {
    (void)text;
    *(u64*)out = 2;
    const bool near = len + max / 10 >= max, flair = len >= 2001;
    if (!near && !flair) return 0;
    *(u64*)out = near;
    *at(8) = (int64_t)(max - len);
    out[g_shift + 0x28] = 1;
    *at(0x30) = (int64_t)max;
    *at(0x38) = (int64_t)len;
    out[g_shift + 0x40] = flair;
    return 0;
}
[[gnu::noinline]] static u64 number(Text* out, const int64_t* left) {
    memset(g_buf, '#', sizeof g_buf);
    const int n = snprintf(nullptr, 0, "%lld", (long long)*left);
    char text[32];
    snprintf(text, sizeof text, "%lld", (long long)*left);
    memcpy(g_buf, text, (size_t)n);
    *out = {g_room, g_buf, (u64)n};
    return (u64)out;
}
static std::string g_shown, g_other;
static bool g_first_other = false;   // the render asks for another number before its own (it does not today)
[[gnu::noinline]] static u64 render(uint8_t* p, u64, u64 cx) {
    Text t{};
    int64_t left = *(int64_t*)(p + g_shift + 8), seven = 7;
    if (g_first_other) hooked(number)(&t, &seven), g_other.assign(t.ptr, t.len);
    if (hooked(number)(&t, &left) != (u64)&t) return 0;
    g_shown.assign(t.ptr, t.len);
    hooked(number)(&t, &seven);      // any later one is another text
    g_other.assign(t.ptr, t.len);
    return cx;
}
// A draft of `text` with a limit: what the counter shows ("" for none).
static std::string counter(const std::string& text, u64 max) {
    memset(g_props, 0, sizeof g_props);
    g_shown.clear();
    hooked(props)(g_props, text.data(), text.size(), max);
    if (*(u64*)g_props == 2) return "";
    if (*(u64*)g_props == 0) return "only the flair";
    if (hooked(render)(g_props, 0, 0xabcdef) != 0xabcdef) return "the render's answer is lost";
    return g_shown;
}
static const std::map<std::string, void*> ALL = {
    {"char_counter_props", (void*)&props}, {"char_counter_render", (void*)&render}, {"char_counter_number", (void*)&number}};

int main() {
    start(ALL);
    CHECK(g_hooks.size() == 3 && logged("CharacterCounter: hooks on") && !logged("no count/max") && g_filters == 0);
    CHECK(counter("", 2000) == "");                                  // an empty draft has none
    CHECK(counter("abc", 2000) == "3/2000" && g_other == "7");
    CHECK(g_props[0x28] == 0xff && *at(8) == 1997 && *at(0x30) == 2000 && *at(0x38) == 3);
    CHECK(counter("\xc3\xa9\xf0\x9f\x8e\x84", 2000) == "3/2000");       // UTF-16 units, as Discord counts
    CHECK(counter(std::string(1990, 'a'), 2000) == "1990/2000");     // Phoenix's own counter, near the limit
    CHECK(g_props[0x28] == 1);                                       // (its offer stays)
    CHECK(counter(std::string(2005, 'a'), 2000) == "2005/2000");     // and past it
    // Nitro: a limit of 4000. The number stays when the flair comes, and the flair stays.
    CHECK(counter(std::string(2000, 'a'), 4000) == "2000/4000" && g_props[0x40] == 0);
    CHECK(counter(std::string(2001, 'a'), 4000) == "2001/4000" && g_props[0x40] == 1 && g_props[0x28] == 1);
    CHECK(*at(8) == 1999 && *at(0x30) == 4000 && *at(0x38) == 2001);
    CHECK(counter(std::string(3700, 'a'), 4000) == "3700/4000" && counter(std::string(4005, 'a'), 4000) == "4005/4000");
    // Only as long as it fits: Phoenix's number stays, and no byte after the String is touched.
    for (u64 room : {9ull, 8ull}) {
        g_room = room;
        CHECK(counter(std::string(1990, 'a'), 2000) == (room == 9 ? "1990/2000" : "10"));
        CHECK(g_buf[room] == '#');
    }
    g_room = 19;
    // A number that is not what is left is not the counter's.
    g_first_other = true;
    CHECK(counter("abc", 2000) == "1997" && g_other == "7");
    g_first_other = false;
    // Off: Phoenix's own.
    g_enabled = false;
    CHECK(counter("abc", 2000) == "" && counter(std::string(1990, 'a'), 2000) == "10");
    CHECK(counter(std::string(2500, 'a'), 4000) == "only the flair");
    g_enabled = true;

    // Other offsets, from the map.
    g_shift = 0x10;
    start(ALL);
    CHECK(counter("abc", 2000) == "3/2000");
    g_shift = 0;
    for (const char* f : {"char_counter_remaining", "char_counter_max", "char_counter_count", "char_counter_flair", "char_counter_upsell"}) {
        g_no_field = f;
        start(ALL);
        CHECK(g_hooks.empty() && logged("fields not found"));
    }
    g_no_field = "";
    // A map without the number's function (Windows): through SmolStr::new, as before.
    auto some = ALL;
    some.erase("char_counter_number");
    start(some);
    CHECK(g_hooks.size() == 2 && g_filters == 1);
    for (const char* gone : {"char_counter_props", "char_counter_render"}) {
        some = ALL;
        some.erase(gone);
        start(some);
        CHECK(g_hooks.empty() && logged("not found on this build"));
    }

    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
