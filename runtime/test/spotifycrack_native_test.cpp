// SpotifyCrack's native side on Linux (plugins/spotifyCrack/native.cpp), without Phoenix: a pause
// is left out while the plugin and its setting are on, and goes to Discord otherwise, without a restart.
//   sh test/spotifycrack_native_test.sh   (from runtime/; Linux)
#include <windows.h>
#include <MinHook.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <vector>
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
bool cinder_plugin_enabled(const char* plugin, bool) { return strcmp(plugin, "SpotifyCrack") == 0 && g_enabled; }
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

static bool g_setting = true;
int64_t cinder_field_opt(const char*, int64_t absent) { return absent; }
bool cinder_setting_bool(const char* plugin, const char* key, bool absent) { return strcmp(plugin, "SpotifyCrack") || strcmp(key, "noSpotifyAutoPause") ? absent : g_setting; }

// Discord's own function: what it was given, each time.
static std::vector<void*> g_paused;
static void discord_pauses(void* spotify) { g_paused.push_back(spotify); }

int main() {
    start({});
    CHECK(g_hooks.empty() && logged("not found on this build"));

    start({{"spotify_auto_pause", (void*)&discord_pauses}});
    CHECK(g_hooks.size() == 1 && logged(": MH_OK"));
    auto* pause = hooked(&discord_pauses);
    int spotify = 0;

    g_logs.clear();
    pause(&spotify);
    CHECK(g_paused.empty() && logged("auto-pause skipped"));

    g_enabled = false;   // the plugin off, without a restart
    pause(&spotify);
    CHECK(g_paused == std::vector<void*>{&spotify});

    g_enabled = true;    // the plugin on, its setting off
    g_setting = false;
    pause(&spotify);
    CHECK(g_paused.size() == 2);

    g_setting = true;    // both on again; the log stays short
    g_logs.clear();
    for (int i = 0; i < 20; i++) pause(&spotify);
    CHECK(g_paused.size() == 2 && g_logs.size() == 4);

    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
