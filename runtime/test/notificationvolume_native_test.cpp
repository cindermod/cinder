// NotificationVolume's native side (plugins/notificationVolume/native.cpp) with core/plugins.cpp,
// without Phoenix: when Cinder starts it (the startup gate), the hooks it makes and undoes, the
// volume it passes on, and that every other argument reaches Phoenix's player unchanged. For the
// ring, that only the one float changes in its command. That no sound is scaled twice or by halves.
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

void vp_log(const char* fmt, ...) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    g_logs.push_back(buf);
}
const char* cinder_build() { return g_build.c_str(); }
static int64_t g_ring_tag = 0;   // the map's sound_ring_tag, 0: not in it
int64_t cinder_field_opt(const char* name, int64_t absent) { return g_ring_tag && !strcmp(name, "sound_ring_tag") ? g_ring_tag : absent; }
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

static int g_sends = 0;
static void* g_sent = nullptr;
static uint64_t send_orig(void* cmd) { g_sends++; g_sent = cmd; return 0x5e9d5e9d5e9d5e9dull; }

// MinHook: records hooks, fails the call numbered g_fail_at (1-based, all calls counted).
struct Hook { void* detour; bool enabled; };
static std::map<void*, Hook> g_hooks;
static int g_calls = 0, g_fail_at = 0;
static bool fails() { return ++g_calls == g_fail_at; }
// (g_shot_fn, g_loop_fn: the audio thread's own play and loop, in the map but never to be hooked)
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
    const bool plain = target == g_send_fn && g_stubs.empty();   // (Linux: called as a function)
    *orig = target == g_play_fn ? (void*)&play_orig : plain ? (void*)&send_orig : trampoline(target);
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
static bool hooked() { return g_hooks.size() == 2 && on(g_play_fn) && on(g_send_fn); }
// Runs the pre-hook of sound_send as its stub would, on a copy of the command `cmd`; true when only
// the float at byte `at` changed (at < 0: nothing).
static bool sent(const std::vector<uint64_t>& cmd, int at, float* got) {
    if (g_stubs.size() != 1 || g_hooks[g_send_fn].detour != g_stub_code[0]) return false;
    std::vector<uint64_t> m = cmd, other(16, 0x5a5a5a5a5a5a5a5aull), other0 = other;
    uintptr_t o = (uintptr_t)other.data();
    g_stubs[0].cb(g_stubs[0].ctx, (uintptr_t)m.data(), o, o, o, o);
    if (at >= 0) {
        memcpy(got, (uint8_t*)m.data() + at, 4);
        memcpy((uint8_t*)m.data() + at, (const uint8_t*)cmd.data() + at, 4);
    }
    return m == cmd && other == other0;
}
static void settings(nlohmann::json s) { g_settings = std::move(s); g_gen++; }
static void enable(bool on) { g_enabled = on; g_gen++; }
// Phoenix multiplies the samples by the volume once: `got` is `share` of the amplitude of `vol`.
static bool leaves(float got, float vol, float share) { return got >= 0 && std::fabs(got - vol * share) < 1e-6f; }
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
    CHECK(logged("NotificationVolume: ring hook MH_OK"));
    // The stub jumps through the slot MinHook put sound_send's trampoline in.
    CHECK(g_stubs.size() == 1 && g_hooks[g_send_fn].detour == g_stub_code[0] && *g_stubs[0].tramp == trampoline(g_send_fn));
    const std::map<void*, Hook> installed = g_hooks;
    const std::vector<Stub> stubs = g_stubs;

    // Builds the player was not compared on: no hook, whichever way Cinder starts it.
    for (const char* other : {"phoenix-2.0.101321", "phoenix-2.0.102033", "linux", ""}) {
        reset(other);
        cinder_install_native_patches(true);
        CHECK(g_hooks.empty());
        reset(other);
        cinder_install_native_patches(false);
        CHECK(g_hooks.empty());
        CHECK(logged("NotificationVolume: off, the sound player was not compared on"));
    }
    reset("phoenix-2.0.102170");   // compared as well
    cinder_install_native_patches(true);
    CHECK(hooked() && logged("NotificationVolume: ring hook MH_OK"));

    // 2.0.101989 without the symbol: nothing hooked.
    reset("phoenix-2.0.101989", false);
    cinder_install_native_patches(true);
    CHECK(g_hooks.empty());
    CHECK(logged("sound player not found"));

    // Without sound_send, or no pre-hook stub, or its MinHook calls failing: the player alone, which
    // still leaves the whole share (below); the ring keeps Phoenix's volume.
    auto player_alone = [](const char* why) {
        cinder_install_native_patches(true);
        CHECK(only_play() && logged("NotificationVolume: hook MH_OK") && logged(why));
        settings({{"notificationVolume", 50}});
        float v = -1;
        CHECK(forwards((play)g_hooks[g_play_fn].detour, 0.8f, &v) && v == 0.4f);
    };
    reset("phoenix-2.0.101989");
    g_symbols.erase("sound_send");
    player_alone("sound_send not found on this build, the ring keeps its volume");
    reset("phoenix-2.0.101989");
    g_no_stub = 1;
    player_alone("no pre-hook stub, the ring keeps its volume");
    for (int at = 3; at <= 4; at++) {
        reset("phoenix-2.0.101989", true, at);
        player_alone("ring hook failed");
    }
    // The audio thread's own functions are not needed: a map without them changes nothing.
    reset("phoenix-2.0.101989");
    g_symbols.erase("voice_sound_play");
    g_symbols.erase("voice_sound_loop");
    cinder_install_native_patches(true);
    CHECK(hooked());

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
    settings({{"notificationVolume", 50}});
    CHECK(forwards(p, 1.0f, &got) && got == 0.5f);
    CHECK(forwards(p, 0.8f, &got) && leaves(got, 0.8f, 0.5f));
    CHECK(forwards(p, 0.0f, &got) && got == 0.0f);
    settings({{"notificationVolume", 25}});
    CHECK(forwards(p, 1.0f, &got) && got == 0.25f);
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
    CHECK(forwards(p, 0.8f, &got) && leaves(got, 0.8f, 0.5f));
    g_settings = {{"notificationVolume", 25}};
    g_reads = 0;
    CHECK(forwards(p, 0.8f, &got) && leaves(got, 0.8f, 0.5f) && g_reads == 0);
    g_gen++;
    CHECK(forwards(p, 0.8f, &got) && got == 0.2f && g_reads == 2);
    enable(false);
    CHECK(forwards(p, 0.8f, &got) && bits(got) == bits(0.8f));
    g_reads = 0;
    CHECK(forwards(p, 0.8f, &got) && bits(got) == bits(0.8f) && g_reads == 0);   // off is cached too
    enable(true);
    CHECK(forwards(p, 0.8f, &got) && got == 0.2f);

    // The setting changes while one sound reads it, and another sound plays with the new one: the
    // first one's late, old answer is not kept.
    g_play_hook = p;
    settings({{"notificationVolume", 50}});
    g_during_read = [] {
        settings({{"notificationVolume", 25}});
        float other = -1;
        CHECK(forwards(g_play_hook, 0.8f, &other) && other == 0.2f);
    };
    CHECK(forwards(p, 0.8f, &got) && leaves(got, 0.8f, 0.5f) && !g_during_read);
    CHECK(forwards(p, 0.8f, &got) && got == 0.2f);

    // The ring's command, with every other byte set to something.
    g_hooks = installed;
    g_stubs = stubs;
    auto with = [](std::vector<uint64_t> m, size_t at, float v) { memcpy((uint8_t*)m.data() + at, &v, 4); return m; };
    std::vector<uint64_t> ring;
    for (uint64_t i = 0; i < 16; i++) ring.push_back(0xc1c2c3c4c5c6c700ull + i);
    ring[0] = 0x8000000000000000ull;
    const float nan = std::numeric_limits<float>::quiet_NaN();
    settings({{"notificationVolume", 50}});
    CHECK(sent(with(ring, 0x18, 0.8f), 0x18, &got) && got == 0.4f);
    CHECK(sent(with(ring, 0x18, 1.0f), 0x18, &got) && got == 0.5f);
    CHECK(sent(with(ring, 0x18, 0.0f), 0x18, &got) && got == 0.0f);
    CHECK(sent(with(ring, 0x18, 3.0f), 0x18, &got) && got == 1.5f);     // half of Phoenix's, not capped
    CHECK(sent(with(ring, 0x18, -0.5f), 0x18, &got) && got == 0.0f);
    CHECK(sent(with(ring, 0x18, nan), 0x18, &got) && got == 0.0f);
    settings({{"notificationVolume", 100}});
    CHECK(sent(with(ring, 0x18, 1.7f), -1, nullptr));                   // as it came
    settings({{"notificationVolume", 50}});
    enable(false);
    CHECK(sent(with(ring, 0x18, 0.8f), -1, nullptr));
    enable(true);

    // Each way a sound takes, from where it starts to the audio thread: scaled once. A sound of the
    // player's goes through both hooks, as its command (tag 1, volume at +0x48) is sent by sound_send.
    // What the audio thread calls then has no hook (hooked() above).
    for (int pct : {100, 50, 25, 0}) {
        settings({{"notificationVolume", pct}});
        const float share = pct / 100.0f;
        CHECK(forwards(p, 0.8f, &got) && got == 0.8f * share);
        std::vector<uint64_t> cmd = with(ring, 0x48, got);
        cmd[0] = 0x8000000000000001ull;
        CHECK(sent(cmd, -1, nullptr));
        CHECK(sent(with(ring, 0x18, 0.8f), pct == 100 ? -1 : 0x18, &got) && (pct == 100 || got == 0.8f * share));
        // Every other command goes as it came: previews (3), soundboard sounds (4 to 7), the stage's
        // waiting music (12), and the rest.
        for (uint64_t tag = 2; tag <= 17; tag++) {
            std::vector<uint64_t> c = ring;
            for (size_t at = 8; at < 0x80; at += 4) c = with(c, at, 0.8f);
            c[0] = 0x8000000000000000ull | tag;
            CHECK(sent(c, -1, nullptr));
        }
        for (uint64_t tag : {0ull, 7ull}) {
            std::vector<uint64_t> c = with(ring, 0x18, 0.8f);
            c[0] = tag;
            CHECK(sent(c, -1, nullptr));
        }
    }
    settings({{"notificationVolume", 50}});

    // Off: Phoenix's call as it came, once.
    enable(false);
    g_play_calls = 0;
    CHECK(forwards(p, 0.8f, &got) && bits(got) == bits(0.8f) && g_play_calls == 1);

    // A map that says the ring's tag is 2 (2.0.102180's): that one and no other, Play's 3 and the old tag included.
    enable(true);
    g_ring_tag = 2;
    reset("phoenix-2.0.101989");
    cinder_install_native_patches(true);
    for (uint64_t tag : {2ull, 0ull, 1ull, 3ull, 17ull, 0x8000000000000000ull, 0x8000000000000002ull}) {
        std::vector<uint64_t> c = with(ring, 0x18, 0.8f);
        c[0] = tag;
        CHECK(sent(c, tag == 2 ? 0x18 : -1, &got) && (tag != 2 || got == 0.4f));
    }

    // Linux: no stub is asked for, sound_send has a hook of its own that hands the command on once,
    // the same one, and gives the answer back.
    g_ring_tag = 0;
    for (const char* build : {"linux-e2779f8468c8", "linux-000000000000"}) {
        reset(build);
        g_no_stub = 1;
        cinder_install_native_patches(true);
        CHECK(hooked() && g_stubs.empty() && logged("NotificationVolume: ring hook MH_OK"));
        if (!hooked()) continue;
        CHECK(forwards((play)g_hooks[g_play_fn].detour, 0.8f, &got) && got == 0.4f);
        auto send = (uint64_t (*)(void*))g_hooks[g_send_fn].detour;
        for (uint64_t tag = 0; tag <= 17; tag++) {
            std::vector<uint64_t> c = with(with(ring, 0x18, 0.8f), 0x48, 0.8f), was = c;
            c[0] = was[0] = 0x8000000000000000ull | tag;
            if (tag == 0) was = with(was, 0x18, 0.4f);
            g_sends = 0;
            CHECK(send(c.data()) == 0x5e9d5e9d5e9d5e9dull && g_sends == 1 && g_sent == c.data() && c == was);
        }
    }

    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
