// AlwaysExpandRoles' native side on Linux (plugins/alwaysExpandRoles/native.cpp), without Phoenix: two
// stand-ins take what Phoenix's functions take (a float in xmm0 between the registers and the stack
// words), and a card calls them one after the other. The expanded byte must arrive turned round in
// both, everything else as it came.
//   sh test/alwaysexpandroles_native_test.sh   (from runtime/; Linux)
#include <windows.h>
#include <MinHook.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <vector>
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
bool cinder_plugin_enabled(const char* plugin, bool) { return strcmp(plugin, "AlwaysExpandRoles") == 0 && g_enabled; }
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

struct Seen { u64 a[14]; float f; int calls; };
static Seen g_count, g_section;
[[gnu::noinline]] static u64 count(u64 out, u64 roles, u64 total, u64 visible, float gap, u64 expanded) {
    g_count = {{out, roles, total, visible, expanded}, gap, g_count.calls + 1};
    return 0x1122334455667788ull;
}
[[gnu::noinline]] static u64 section(u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, float gap, u64 s1, u64 s2, u64 s3, u64 toggle, u64 s5, u64 s6, u64 s7) {
    g_section = {{a1, a2, a3, a4, a5, a6, s1, s2, s3, toggle, s5, s6, s7}, gap, g_section.calls + 1};
    return 0x99aabbccddeeff00ull;
}

// The card's two calls with an expanded byte, junk above it as a byte's register and stack word have.
constexpr u64 kJunk = 0xc1c2c3c4c5c6c700ull;
static bool as_given(u64 count_byte, u64 section_byte) {
    if (g_count.calls != 1 || g_section.calls != 1 || g_count.f != 3.25f || g_section.f != 6.5f) return false;
    for (u64 i = 0; i < 4; i++) if (g_count.a[i] != 0x100 + i) return false;
    for (u64 i = 0; i < 13; i++) if (i != 9 && g_section.a[i] != 0x200 + i) return false;
    return g_count.a[4] == (kJunk | count_byte) && g_section.a[9] == (kJunk | section_byte);
}
static bool section_call(u64 toggle) {
    return hooked(section)(0x200, 0x201, 0x202, 0x203, 0x204, 0x205, 6.5f, 0x206, 0x207, 0x208, kJunk | toggle, 0x20a, 0x20b, 0x20c) == 0x99aabbccddeeff00ull;
}
static bool card(u64 expanded, u64 toggle) {
    g_count = g_section = {};
    return hooked(count)(0x100, 0x101, 0x102, 0x103, 3.25f, kJunk | expanded) == 0x1122334455667788ull && section_call(toggle);
}

int main() {
    start({{"profile_roles_count", (void*)&count}, {"profile_roles_section", (void*)&section}});
    CHECK(g_hooks.size() == 2 && logged("AlwaysExpandRoles: hooks MH_OK"));
    CHECK(card(0, 0) && as_given(1, 1));   // a new card: all roles, and "Collapse Roles"
    CHECK(card(1, 1) && as_given(0, 0));   // after a click: folded, and "View All Roles"
    CHECK(card(0, 2) && as_given(1, 2));   // few roles: no button, none made up
    // A section nobody counted for (another host) is left as it is.
    g_count = g_section = {};
    CHECK(section_call(0) && g_section.a[9] == kJunk);
    g_enabled = false;
    CHECK(card(0, 0) && as_given(0, 0));
    g_enabled = true;

    // One of the two is not known: neither is hooked, or the button would say the opposite.
    start({{"profile_roles_count", (void*)&count}});
    CHECK(g_hooks.empty() && logged("not found on this build"));
    start({{"profile_roles_section", (void*)&section}});
    CHECK(g_hooks.empty() && logged("not found on this build"));

    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
