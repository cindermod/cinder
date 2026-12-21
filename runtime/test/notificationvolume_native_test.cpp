// NotificationVolume's native side (plugins/notificationVolume/native.cpp) with core/plugins.cpp,
// without Phoenix: when Cinder starts it (the startup gate), the hook it makes and undoes, the
// volume it passes on, and that every other argument reaches Phoenix's player unchanged.
// Settings, symbols and MinHook are stubbed below; Phoenix's player is a fake that records its
// arguments.
//   sh test/notificationvolume_native_test.sh   (from runtime/; Linux)
#include <MinHook.h>
#include <cmath>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <limits>
#include <map>
#include <string>
#include <vector>
#include "core/plugins.h"
#include "json.hpp"

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

// ---- stubs: what native.cpp and plugins.cpp link against
static std::string g_build;
static std::map<std::string, uint8_t*> g_symbols;
static bool g_enabled = true;
static unsigned g_gen = 1;
static nlohmann::json g_settings = nlohmann::json::object();
static std::vector<std::string> g_logs;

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
bool cinder_plugin_enabled(const char* plugin, bool) { return strcmp(plugin, "NotificationVolume") == 0 && g_enabled; }
unsigned cinder_settings_generation() { return g_gen; }
nlohmann::json cinder_setting(const char* plugin, const char* key) {
    if (strcmp(plugin, "NotificationVolume") != 0 || !g_settings.contains(key)) return nullptr;
    return g_settings[key];
}

// Phoenix's player: records every argument, returns a marker.
struct Args { uint64_t a[8]; float vol; };
static Args g_seen;
static int g_play_calls = 0;
static uint64_t __fastcall play_orig(uint64_t a1, uint64_t a2, uint64_t a3, float vol, uint64_t a5, uint64_t a6, uint64_t a7, uint64_t a8) {
    g_play_calls++;
    g_seen = {{a1, a2, a3, 0, a5, a6, a7, a8}, vol};
    return 0x0123456789abcdefull;
}

// MinHook: records hooks, fails the call numbered g_fail_at (1-based, all calls counted).
struct Hook { void* detour; bool enabled; };
static std::map<void*, Hook> g_hooks;
static int g_calls = 0, g_fail_at = 0;
static bool fails() { return ++g_calls == g_fail_at; }
static uint8_t g_play_fn[16];
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) {
    if (fails()) return MH_ERROR_MEMORY_ALLOC;
    g_hooks[target] = {detour, false};
    *orig = (void*)&play_orig;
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
using play = uint64_t(__fastcall*)(uint64_t, uint64_t, uint64_t, float, uint64_t, uint64_t, uint64_t, uint64_t);
static void reset(const char* build, bool sym = true, int fail_at = 0) {
    g_build = build;
    g_symbols.clear();
    if (sym) g_symbols["sound_play"] = g_play_fn;
    g_hooks.clear();
    g_logs.clear();
    g_calls = 0;
    g_fail_at = fail_at;
}
static bool logged(const char* what) {
    for (const std::string& l : g_logs) if (l.find(what) != std::string::npos) return true;
    return false;
}
static bool hooked() { return g_hooks.size() == 1 && g_hooks.count(g_play_fn) && g_hooks[g_play_fn].enabled; }
static void settings(nlohmann::json s) { g_settings = std::move(s); g_gen++; }
static uint32_t bits(float f) { uint32_t u; memcpy(&u, &f, 4); return u; }

// Calls the hook with distinct patterns in every argument; true when Phoenix's player got each
// of them unchanged (the volume aside), and the hook returned the player's answer.
static const uint64_t A[8] = {0x1111111111111111ull, 0xfedcba9876543210ull, 0x8000000000000001ull, 0,
                              0xffffffffffffff01ull, 0x00000000deadbeefull, 0xa5a5a5a5a5a5a5a5ull, 0x7f00000000000000ull};
static bool forwards(play p, float vol, float* got) {
    g_seen = {};
    uint64_t r = p(A[0], A[1], A[2], vol, A[4], A[5], A[6], A[7]);
    if (got) *got = g_seen.vol;
    for (int i = 0; i < 8; i++)
        if (i != 3 && g_seen.a[i] != A[i]) return false;
    return r == 0x0123456789abcdefull;
}

int main() {
    // Startup: off the baseline build, vpcore.cpp runs cinder_install_native_patches(true), so on
    // 2.0.101989 only portable native patches install. This one must.
    reset("phoenix-2.0.101989");
    cinder_install_native_patches(true);
    CHECK(hooked());
    CHECK(logged("NotificationVolume: hook MH_OK"));
    if (!hooked()) {
        fprintf(stderr, "not hooked on 2.0.101989 at startup: the rest needs the hook\n");
        return 1;
    }
    play p = (play)g_hooks[g_play_fn].detour;

    // Builds the player was not compared on: no hook, whichever way Cinder starts it.
    for (const char* other : {"phoenix-2.0.101321", "phoenix-2.0.102033", ""}) {
        reset(other);
        cinder_install_native_patches(true);
        CHECK(g_hooks.empty());
        reset(other);
        cinder_install_native_patches(false);
        CHECK(g_hooks.empty());
        CHECK(logged("NotificationVolume: off, the sound player was not compared on"));
    }

    // 2.0.101989 without the symbol: nothing hooked.
    reset("phoenix-2.0.101989", false);
    cinder_install_native_patches(true);
    CHECK(g_hooks.empty());
    CHECK(logged("sound player not found"));

    // A MinHook call failing: nothing left behind.
    for (int at = 1; at <= 2; at++) {
        reset("phoenix-2.0.101989", true, at);
        cinder_install_native_patches(true);
        CHECK(g_hooks.empty());
        CHECK(logged("NotificationVolume: hook failed"));
    }

    // The volume (detour from the first install), and every other argument as it came.
    float got = -1;
    g_enabled = true;
    settings(nlohmann::json::object());
    CHECK(forwards(p, 0.8f, &got) && bits(got) == bits(0.8f));          // unset: 100, unchanged
    settings({{"notificationVolume", 100}});
    const float odd = 0.3333333432674408f;
    CHECK(forwards(p, odd, &got) && bits(got) == bits(odd));            // 100: bit for bit Phoenix's
    CHECK(forwards(p, 1.7f, &got) && bits(got) == bits(1.7f));          // (not clamped either)
    settings({{"notificationVolume", 50}});
    CHECK(forwards(p, 0.8f, &got) && got == 0.4f);
    CHECK(forwards(p, 0.0f, &got) && got == 0.0f);
    settings({{"notificationVolume", 25.5}});
    CHECK(forwards(p, 1.0f, &got) && std::fabs(got - 0.255f) < 1e-6f); // the slider is not whole
    settings({{"notificationVolume", 0}});
    CHECK(forwards(p, 0.8f, &got) && got == 0.0f);
    settings({{"notificationVolume", 90}});
    CHECK(forwards(p, 3.0f, &got) && got == 1.0f);                      // kept within [0, 1]
    CHECK(forwards(p, -0.5f, &got) && got == 0.0f);
    CHECK(forwards(p, std::numeric_limits<float>::quiet_NaN(), &got) && got == 0.0f);
    settings({{"notificationVolume", 250}});
    CHECK(forwards(p, 0.8f, &got) && bits(got) == bits(0.8f));          // over 100: 100
    settings({{"notificationVolume", -20}});
    CHECK(forwards(p, 0.8f, &got) && got == 0.0f);                      // under 0: 0
    settings({{"notificationVolume", "50"}});
    CHECK(forwards(p, 0.8f, &got) && bits(got) == bits(0.8f));          // not a number: 100
    settings({{"notificationVolume", std::numeric_limits<double>::infinity()}});
    CHECK(forwards(p, 0.8f, &got) && bits(got) == bits(0.8f));          // not finite: 100
    settings({{"notificationVolume", std::numeric_limits<double>::quiet_NaN()}});
    CHECK(forwards(p, 0.8f, &got) && bits(got) == bits(0.8f));          // NaN: 100, not silence

    // Read again only when the settings change.
    settings({{"notificationVolume", 50}});
    CHECK(forwards(p, 0.8f, &got) && got == 0.4f);
    g_settings = {{"notificationVolume", 25}};
    CHECK(forwards(p, 0.8f, &got) && got == 0.4f);
    g_gen++;
    CHECK(forwards(p, 0.8f, &got) && got == 0.2f);

    // Off: Phoenix's call as it came, once.
    g_enabled = false;
    g_play_calls = 0;
    CHECK(forwards(p, 0.8f, &got) && bits(got) == bits(0.8f) && g_play_calls == 1);

    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
