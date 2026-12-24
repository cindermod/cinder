// OverrideForumDefaults' native side (plugins/overrideForumDefaults/native.cpp) with core/plugins.cpp,
// without Phoenix: when Cinder starts it (the startup gate), the hooks it makes and undoes, and what
// the hooked getters answer. Settings, symbols and MinHook are stubbed below.
//   sh test/overrideforumdefaults_native_test.sh   (from runtime/; Linux)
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
static std::string g_build;
static std::map<std::string, uint8_t*> g_symbols;
static bool g_enabled = true;
static unsigned g_gen = 1;
static nlohmann::json g_settings = nlohmann::json::object();
static std::vector<std::string> g_logs;

void cinder_feature(const char*, bool) {}
void vp_log(const char* fmt, ...) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    g_logs.push_back(buf);
}
const char* cinder_build() { return g_build.c_str(); }
uint8_t* cinder_symbol_opt(const char* name) { auto it = g_symbols.find(name); return it == g_symbols.end() ? nullptr : it->second; }
bool cinder_plugin_enabled(const char* plugin, bool) { return strcmp(plugin, "OverrideForumDefaults") == 0 && g_enabled; }
unsigned cinder_settings_generation() { return g_gen; }
nlohmann::json cinder_setting(const char* plugin, const char* key) {
    if (strcmp(plugin, "OverrideForumDefaults") != 0 || !g_settings.contains(key)) return nullptr;
    return g_settings[key];
}

// MinHook: records hooks, fails the call numbered g_fail_at (1-based, all calls counted).
struct Hook { void* detour; bool enabled; };
static std::map<void*, Hook> g_hooks;
static int g_calls = 0, g_fail_at = 0;
static bool fails() { return ++g_calls == g_fail_at; }
// The getters' originals: what Phoenix answers (marked, to tell them from the settings).
static uint64_t g_orig_called = 0;
static uint64_t __fastcall layout_orig(uint64_t, uint64_t ch, uint64_t, uint64_t) { g_orig_called = ch; return 0x77; }
static uint64_t __fastcall sort_orig(uint64_t, uint64_t ch, uint64_t, uint64_t) { g_orig_called = ch; return 0x66; }
static uint8_t g_layout_fn[16], g_sort_fn[16];
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) {
    if (fails()) return MH_ERROR_MEMORY_ALLOC;
    g_hooks[target] = {detour, false};
    *orig = target == g_layout_fn ? (void*)&layout_orig : (void*)&sort_orig;
    return MH_OK;
}
MH_STATUS WINAPI MH_EnableHook(LPVOID target) {
    if (fails()) return MH_ERROR_MEMORY_PROTECT;
    g_hooks.at(target).enabled = true;
    return MH_OK;
}
MH_STATUS WINAPI MH_RemoveHook(LPVOID target) { g_hooks.erase(target); return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS st) { return st == MH_OK ? "MH_OK" : "failed"; }

// ---- helpers
using getter = uint64_t(__fastcall*)(uint64_t, uint64_t, uint64_t, uint64_t);
static void reset(const char* build, bool layout = true, bool sort = true, int fail_at = 0) {
    g_build = build;
    g_symbols.clear();
    if (layout) g_symbols["forum_default_layout"] = g_layout_fn;
    if (sort) g_symbols["forum_default_sort"] = g_sort_fn;
    g_hooks.clear();
    g_logs.clear();
    g_calls = 0;
    g_fail_at = fail_at;
}
static bool logged(const char* what) {
    for (const std::string& l : g_logs) if (l.find(what) != std::string::npos) return true;
    return false;
}
static bool both_enabled() {
    return g_hooks.size() == 2 && g_hooks.count(g_layout_fn) && g_hooks.count(g_sort_fn) &&
           g_hooks[g_layout_fn].enabled && g_hooks[g_sort_fn].enabled;
}

int main() {
    // Startup: vpcore.cpp runs cinder_install_native_patches(true) off the baseline build (101321),
    // so on 2.0.101989 only portable native patches install. This one must, and hook both getters.
    reset("phoenix-2.0.101989");
    cinder_install_native_patches(true);
    CHECK(both_enabled());
    CHECK(!logged("waiting for a checked build"));
    CHECK(logged("OverrideForumDefaults: hooks MH_OK"));
    if (!both_enabled()) {
        fprintf(stderr, "not hooked on 2.0.101989 at startup: the rest needs the hooks\n");
        return 1;
    }
    getter layout = (getter)g_hooks[g_layout_fn].detour, sort = (getter)g_hooks[g_sort_fn].detour;

#ifdef WINDOWS_GATE
    // Builds the getters were not compared on: no hooks, whichever way Cinder starts it.
    for (const char* other : {"phoenix-2.0.101321", "phoenix-2.0.102033", ""}) {
        reset(other);
        cinder_install_native_patches(true);
        CHECK(g_hooks.empty());
        reset(other);
        cinder_install_native_patches(false);
        CHECK(g_hooks.empty());
        CHECK(logged("OverrideForumDefaults: off, the forum getters were not compared on"));
    }
#else
    // Linux: the scanner checks the getters' code, so the build's number doesn't matter.
    reset("linux-26c80f1dadd5");
    cinder_install_native_patches(true);
    CHECK(both_enabled());
#endif
    reset("phoenix-2.0.102170");   // compared as well
    cinder_install_native_patches(true);
    CHECK(both_enabled());

    // 2.0.101989 without one of the symbols, or with both the same function: nothing hooked.
    for (int which = 0; which < 3; which++) {
        reset("phoenix-2.0.101989", which != 0, which != 1);
        if (which == 2) g_symbols["forum_default_sort"] = g_layout_fn;
        cinder_install_native_patches(true);
        CHECK(g_hooks.empty());
        CHECK(logged("forum default getters not found"));
    }

    // Any MinHook call failing: both or none (a failed second enable left the
    // layout hook on alone).
    for (int at = 1; at <= 4; at++) {
        reset("phoenix-2.0.101989", true, true, at);
        cinder_install_native_patches(true);
        CHECK(g_hooks.empty());
        CHECK(logged("OverrideForumDefaults: hooks failed"));
    }

    // The getters (detours from the first install): on, the settings; off, Phoenix's.
    g_enabled = true;
    g_settings = nlohmann::json::object();
    g_gen++;
    CHECK(layout(0, 1, 0, 0) == 1 && sort(0, 1, 0, 0) == 0);    // unset: Vencord's defaults, list, recently active
    g_settings = {{"defaultLayout", 2}, {"defaultSortOrder", 1}};
    CHECK(layout(0, 1, 0, 0) == 1 && sort(0, 1, 0, 0) == 0);    // read again only when the settings change
    g_gen++;
    CHECK(layout(0, 1, 0, 0) == 2 && sort(0, 1, 0, 0) == 1);    // gallery, date posted
    g_settings = {{"defaultLayout", 7}, {"defaultSortOrder", "1"}};
    g_gen++;
    CHECK(layout(0, 1, 0, 0) == 1 && sort(0, 1, 0, 0) == 0);    // anything else: the defaults
    g_settings = {{"defaultLayout", 2}, {"defaultSortOrder", 1}};
    g_gen++;
    g_orig_called = 0;
    CHECK(layout(0, 42, 0, 0) == 2 && g_orig_called == 0);      // on: Phoenix's getter is not asked
    g_enabled = false;
    CHECK(layout(0, 42, 0, 0) == 0x77 && g_orig_called == 42);  // off: Phoenix's answer, for that channel
    CHECK(sort(0, 43, 0, 0) == 0x66 && g_orig_called == 43);

    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
