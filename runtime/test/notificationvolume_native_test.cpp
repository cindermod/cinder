// NotificationVolume's native side (plugins/notificationVolume/native.cpp) with core/plugins.cpp,
// without Phoenix: when Cinder starts it (the startup gate), the hooks it makes and undoes, the
// volume it passes on, and that every other argument reaches Phoenix's player unchanged. For the
// ring and the call sounds, that only the one float changes in the command or the caller's stack.
// Settings, symbols, MinHook and the pre-hook stub are stubbed below; Phoenix's player is a fake
// that records its arguments.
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
#include "core/prehook.h"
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
static int g_reads = 0;                    // of the settings, the generation aside
static void (*g_during_read)() = nullptr;  // what "another thread" does while the volume is read
bool cinder_plugin_enabled(const char* plugin, bool) { g_reads++; return strcmp(plugin, "NotificationVolume") == 0 && g_enabled; }
unsigned cinder_settings_generation() { return g_gen; }
nlohmann::json cinder_setting(const char* plugin, const char* key) {
    g_reads++;
    if (strcmp(plugin, "NotificationVolume") != 0 || !g_settings.contains(key)) return nullptr;
    nlohmann::json v = g_settings[key];
    if (auto other = g_during_read) { g_during_read = nullptr; other(); }
    return v;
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
static uint8_t g_play_fn[16], g_send_fn[16], g_shot_fn[16], g_loop_fn[16];
// The trampoline MinHook makes for a pre-hooked function: one of its own for each.
static void* trampoline(void* target) { return (uint8_t*)target + 8; }

// The pre-hook stubs: records what each was made with. g_no_stub: the number of the one refused.
struct Stub { prehook_cb cb; uintptr_t ctx; void** tramp; };
static std::vector<Stub> g_stubs;
static uint8_t g_stub_code[8][16];
static int g_no_stub = 0;
void* make_prehook_stub(void* cb, uintptr_t ctx, void** tramp) {
    if ((int)g_stubs.size() + 1 == g_no_stub) return nullptr;
    g_stubs.push_back({(prehook_cb)cb, ctx, tramp});
    return g_stub_code[g_stubs.size() - 1];
}
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) {
    if (fails()) return MH_ERROR_MEMORY_ALLOC;
    g_hooks[target] = {detour, false};
    *orig = target == g_play_fn ? (void*)&play_orig : trampoline(target);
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
    if (sym) g_symbols = {{"sound_play", g_play_fn}, {"sound_send", g_send_fn}, {"voice_sound_play", g_shot_fn}, {"voice_sound_loop", g_loop_fn}};
    g_stubs.clear();
    g_no_stub = 0;
    g_hooks.clear();
    g_logs.clear();
    g_calls = 0;
    g_fail_at = fail_at;
}
static bool logged(const char* what) {
    for (const std::string& l : g_logs) if (l.find(what) != std::string::npos) return true;
    return false;
}
static bool on(void* fn) { return g_hooks.count(fn) && g_hooks[fn].enabled; }
static bool only_play() { return g_hooks.size() == 1 && on(g_play_fn); }
static bool hooked() { return g_hooks.size() == 4 && on(g_play_fn) && on(g_send_fn) && on(g_shot_fn) && on(g_loop_fn); }
#if defined(__linux__) && !defined(CINDER_WIN64_SLOTS)   // `mem` is what the stub saved, from xmm0 on
constexpr size_t kSaved = kPrehookXmm0;
constexpr int kShotAt = 0, kLoopAt = 0;
#else
constexpr size_t kSaved = 0;
constexpr int kShotAt = 0x48, kLoopAt = 0x28;
#endif
// Runs fn's pre-hook as its stub would, on a copy of `mem` (64-bit words: a command, or the stack
// from the return address up); true when only the float at byte `at` changed (at < 0: nothing).
static bool prehook(void* fn, bool stack, const std::vector<uint64_t>& mem, int at, float* got) {
    size_t i = 0;
    while (i < g_stubs.size() && g_hooks[fn].detour != g_stub_code[i]) i++;
    if (i == g_stubs.size()) return false;
    std::vector<uint64_t> m = mem, other(16, 0x5a5a5a5a5a5a5a5aull), other0 = other;
    uintptr_t p = (uintptr_t)m.data(), o = (uintptr_t)other.data();
    g_stubs[i].cb(g_stubs[i].ctx, stack ? o : p, o, o, o, stack ? p + kSaved : o);
    if (at >= 0) {
        memcpy(got, (uint8_t*)m.data() + at, 4);
        memcpy((uint8_t*)m.data() + at, (const uint8_t*)mem.data() + at, 4);
    }
    return m == mem && other == other0;
}
static void settings(nlohmann::json s) { g_settings = std::move(s); g_gen++; }
static void enable(bool on) { g_enabled = on; g_gen++; }
// A scaled volume carries native.cpp's mark in its last 12 bits: within 0.05 % of the exact one.
static bool about(float got, float want) { return std::fabs(got - want) <= want * 5e-4f; }
// Phoenix squares the volume it is given: `got` leaves `share` of the amplitude that `vol` would.
static bool leaves(float got, float vol, float share) { return got >= 0 && about(got, vol * std::sqrt(share)); }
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

static play g_play_hook;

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
    CHECK(logged("ring and call sound hooks MH_OK"));
    // Each stub jumps through the slot MinHook put that function's trampoline in.
    CHECK(g_stubs.size() == 3);
    for (void* fn : {g_send_fn, g_shot_fn, g_loop_fn})
        for (size_t i = 0; i < g_stubs.size(); i++)
            if (g_hooks[fn].detour == g_stub_code[i]) CHECK(*g_stubs[i].tramp == trampoline(fn));
    const std::map<void*, Hook> installed = g_hooks;
    const std::vector<Stub> stubs = g_stubs;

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

    // Linux: the scanner checked them in the build it is, whichever.
    reset("linux-0123456789ab");
    cinder_install_native_patches(true);
    CHECK(hooked());

    // 2.0.101989 without the symbol: nothing hooked.
    reset("phoenix-2.0.101989", false);
    cinder_install_native_patches(true);
    CHECK(g_hooks.empty());
    CHECK(logged("sound player not found"));

    // A map from before the ring and call sounds were found, or no pre-hook stubs: the player alone.
    for (const char* missing : {"sound_send", "voice_sound_play", "voice_sound_loop"}) {
        reset("phoenix-2.0.101989");
        g_symbols.erase(missing);
        cinder_install_native_patches(true);
        CHECK(only_play());
        CHECK(logged((std::string(missing) + " not found on this build, the ring and call sounds keep").c_str()));
    }
    for (int n = 1; n <= 3; n++) {
        reset("phoenix-2.0.101989");
        g_no_stub = n;
        cinder_install_native_patches(true);
        CHECK(only_play() && logged("no pre-hook stub"));
    }
    // One of their six MinHook calls failing: none of the three, and the player's hook stays.
    for (int at = 3; at <= 8; at++) {
        reset("phoenix-2.0.101989", true, at);
        cinder_install_native_patches(true);
        CHECK(only_play());
        CHECK(logged("NotificationVolume: hook MH_OK") && logged("ring and call sound hooks failed"));
    }

    // The player's MinHook calls failing: nothing left behind, and the others not tried.
    for (int at = 1; at <= 2; at++) {
        reset("phoenix-2.0.101989", true, at);
        cinder_install_native_patches(true);
        CHECK(g_hooks.empty());
        CHECK(logged("NotificationVolume: hook failed"));
    }

    // The volume (detour from the first install), and every other argument as it came.
    float got = -1;
    enable(true);
    settings(nlohmann::json::object());
    CHECK(forwards(p, 0.8f, &got) && bits(got) == bits(0.8f));          // unset: 100, unchanged
    settings({{"notificationVolume", 100}});
    const float odd = 0.3333333432674408f;
    CHECK(forwards(p, odd, &got) && bits(got) == bits(odd));            // 100: bit for bit Phoenix's
    CHECK(forwards(p, 1.7f, &got) && bits(got) == bits(1.7f));          // (not clamped either)
    // Phoenix squares the volume, so half the amplitude is the square root of a half.
    settings({{"notificationVolume", 50}});
    CHECK(forwards(p, 1.0f, &got) && about(got, 0.70710678f));
    CHECK(forwards(p, 0.8f, &got) && leaves(got, 0.8f, 0.5f));
    CHECK(forwards(p, 0.0f, &got) && got == 0.0f);
    settings({{"notificationVolume", 25}});
    CHECK(forwards(p, 1.0f, &got) && about(got, 0.5f));
    settings({{"notificationVolume", 25.5}});
    CHECK(forwards(p, 1.0f, &got) && leaves(got, 1.0f, 0.255f));       // the slider is not whole
    // Whatever Phoenix's own volume is (up to 1), the share is the setting's: the limit of 1 is not
    // in the way, and it is never louder than Phoenix's.
    for (int pct = 1; pct < 100; pct++) {
        settings({{"notificationVolume", pct}});
        for (float vol : {0.05f, 0.3f, 0.8f, 1.0f})
            CHECK(forwards(p, vol, &got) && leaves(got, vol, pct / 100.0f) && got < vol);
    }
    settings({{"notificationVolume", 0}});
    CHECK(forwards(p, 0.8f, &got) && got == 0.0f);
    settings({{"notificationVolume", 90}});
    CHECK(forwards(p, 3.0f, &got) && got <= 1.0f && about(got, 1.0f));                  // kept within [0, 1]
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
    CHECK(forwards(p, 0.8f, &got) && leaves(got, 0.8f, 0.5f));
    g_settings = {{"notificationVolume", 25}};
    g_reads = 0;
    CHECK(forwards(p, 0.8f, &got) && leaves(got, 0.8f, 0.5f) && g_reads == 0);
    g_gen++;
    CHECK(forwards(p, 0.8f, &got) && about(got, 0.4f) && g_reads == 2);
    enable(false);
    CHECK(forwards(p, 0.8f, &got) && bits(got) == bits(0.8f));
    g_reads = 0;
    CHECK(forwards(p, 0.8f, &got) && bits(got) == bits(0.8f) && g_reads == 0);   // off is cached too
    enable(true);
    CHECK(forwards(p, 0.8f, &got) && about(got, 0.4f));

    // The setting changes while one sound reads it, and another sound plays with the new one: the
    // first one's late, old answer is not kept.
    g_play_hook = p;
    settings({{"notificationVolume", 50}});
    g_during_read = [] {
        settings({{"notificationVolume", 25}});
        float other = -1;
        CHECK(forwards(g_play_hook, 0.8f, &other) && about(other, 0.4f));
    };
    CHECK(forwards(p, 0.8f, &got) && leaves(got, 0.8f, 0.5f) && !g_during_read);
    CHECK(forwards(p, 0.8f, &got) && about(got, 0.4f));

    // The ring's command and the call sounds' stacks, with every other byte set to something.
    g_hooks = installed;
    g_stubs = stubs;
    auto with = [](std::vector<uint64_t> m, size_t at, float v) { memcpy((uint8_t*)m.data() + at, &v, 4); return m; };
    std::vector<uint64_t> words;
    for (uint64_t i = 0; i < 16; i++) words.push_back(0xc1c2c3c4c5c6c700ull + i);
    std::vector<uint64_t> ring = words;
    ring[0] = 0x8000000000000000ull;
    // squared: as the player's, the square root of the setting. The ring's is taken as linear until it
    // is measured (native.cpp for_ring); on Linux the voice engine plays it, squared.
#if defined(__linux__) && !defined(CINDER_WIN64_SLOTS)
    constexpr bool kRingSquared = true;
#else
    constexpr bool kRingSquared = false;
#endif
    struct { void* fn; bool stack; std::vector<uint64_t> mem; int at; bool squared; } sounds[] = {
        {g_send_fn, false, ring, 0x18, kRingSquared}, {g_shot_fn, true, words, kShotAt, true}, {g_loop_fn, true, words, kLoopAt, true}};
    const float nan = std::numeric_limits<float>::quiet_NaN();
    for (auto& s : sounds) {
        settings({{"notificationVolume", 50}});
        auto half = [&](float vol) { return s.squared ? leaves(got, vol, 0.5f) : about(got, vol * 0.5f); };
        CHECK(prehook(s.fn, s.stack, with(s.mem, s.at, 0.8f), s.at, &got) && half(0.8f));
        CHECK(prehook(s.fn, s.stack, with(s.mem, s.at, 1.0f), s.at, &got) && half(1.0f));
        CHECK(prehook(s.fn, s.stack, with(s.mem, s.at, 0.0f), s.at, &got) && got == 0.0f);   // the silent loop
        CHECK(prehook(s.fn, s.stack, with(s.mem, s.at, 3.0f), s.at, &got) && half(3.0f));     // half of Phoenix's, not capped
        CHECK(prehook(s.fn, s.stack, with(s.mem, s.at, -0.5f), s.at, &got) && got == 0.0f);
        CHECK(prehook(s.fn, s.stack, with(s.mem, s.at, nan), s.at, &got) && got == 0.0f);
        settings({{"notificationVolume", 25}});
        CHECK(prehook(s.fn, s.stack, with(s.mem, s.at, 0.8f), s.at, &got) && about(got, s.squared ? 0.4f : 0.2f));
        settings({{"notificationVolume", 0}});
        CHECK(prehook(s.fn, s.stack, with(s.mem, s.at, 0.8f), s.at, &got) && got == 0.0f);
        settings({{"notificationVolume", 100}});
        CHECK(prehook(s.fn, s.stack, with(s.mem, s.at, 1.7f), -1, nullptr));                 // as it came
        settings({{"notificationVolume", 50}});
        enable(false);
        CHECK(prehook(s.fn, s.stack, with(s.mem, s.at, 0.8f), -1, nullptr));
        enable(true);
    }
    // Phoenix may hand a sound on from the player, or the ring, to the voice engine's functions with the
    // volume it got (Linux): it is scaled once, and a sound of the engine's own at that volume still is.
    settings({{"notificationVolume", 50}});
    float sent[2] = {-1, -1};
    CHECK(forwards(p, 0.4f, &sent[0]) && leaves(sent[0], 0.4f, 0.5f));
    CHECK(prehook(g_send_fn, false, with(ring, 0x18, 1.0f), 0x18, &sent[1]) && sent[1] < 1.0f);
    for (float v : sent) {
        CHECK(prehook(g_shot_fn, true, with(words, kShotAt, v), -1, nullptr));
        CHECK(prehook(g_loop_fn, true, with(words, kLoopAt, v), -1, nullptr));
    }
    CHECK(prehook(g_shot_fn, true, with(words, kShotAt, 0.2828427f), kShotAt, &got) && leaves(got, 0.2828427f, 0.5f));
    // Every other command goes as it came, sound_play's Play (tag 1, scaled before) included.
    for (uint64_t tag : {0x8000000000000001ull, 0x8000000000000002ull, 0x800000000000000full, 0ull, 7ull}) {
        std::vector<uint64_t> cmd = with(ring, 0x18, 0.8f);
        cmd[0] = tag;
        CHECK(prehook(g_send_fn, false, cmd, -1, nullptr));
    }

    // Off: Phoenix's call as it came, once.
    enable(false);
    g_play_calls = 0;
    CHECK(forwards(p, 0.8f, &got) && bits(got) == bits(0.8f) && g_play_calls == 1);

    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
