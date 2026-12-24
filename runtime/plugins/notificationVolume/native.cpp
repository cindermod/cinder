// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// NotificationVolume: Discord's in-app sounds play at the plugin's volume, as Vencord's patch of
// web's Sound.ensureAudio (the sound's volume times notificationVolume / 100).
//
// Phoenix (2.0.101989), found by phxpatch._sound_play:
//   sound_play (0x9b7c214)(rcx, rdx, r8, volume: f32 in xmm3, play: u8, u64, u64, u8) posts a
//   Play command with that volume to Phoenix's audio thread. The notification sound, the voice
//   sounds (mute, unmute, push to talk), the play-by-name helper and an async player call it, for
//   bundled sounds only. Its four stack arguments are slots 5 to 8; the hook forwards all eight.
// Three more, each a pre-hook (core/prehook.h) that changes one float where Phoenix has just put it
// and then lets the call go on as it was, so none of their other arguments are touched:
//   sound_send (0x9b7cc9d)(cmd*), found by _sound_send, sends every command to that thread. The
//   incoming call ring makes its own: tag 0x8000000000000000, volume f32 at +0x18. Only that tag is
//   changed (sound_play's Play goes through here too, already scaled).
//   voice_sound_play (0x9b7d674) and voice_sound_loop (0x9b7bafc), found by _voice_sounds, are the
//   voice engine's bundled sounds in a call (join, leave, ..), volume f32 in stack slot 9 and 5.
// Linux has the same four; a volume that is an argument is the only float one, so it is in xmm0.
// Soundboard and entrance sounds use another function and keep their volume, as with Vencord.
// While the plugin is on, a sound's amplitude is Phoenix's times the setting / 100, as in Vencord:
// at 50 it is half. Phoenix squares the volume it is given, so its volume is multiplied by the
// square root of the setting / 100 (for_square); not yet for the ring, whose curve is not measured
// (for_ring). Where Phoenix hands the player's sounds and the ring on to its voice engine (Linux, its
// "audio backend .. backend=Engine"), they reach voice_sound_play or voice_sound_loop with the volume
// they were sent with: marked() keeps them from being scaled a second time. The player's volume is also kept within [0, 1]. At 100 (or unset) Phoenix's call goes
// through unchanged.
#include <windows.h>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/prehook.h"
#include "core/settings.h"
#include "core/symbols.h"

#include "core/log.h"

namespace {

using u64 = uint64_t;
using play_t = u64(__fastcall*)(u64, u64, u64, float, u64, u64, u64, u64);
play_t g_play_orig = nullptr;

constexpr const char* kPlugin = "NotificationVolume";

// The settings' generation (high half) and the factor read at it (low half, a float's bits), in one
// value: two threads reading at once can't leave one's factor under the other's generation.
std::atomic<u64> g_cache{0xffffffffull << 32};

// The setting / 100: the share of Phoenix's amplitude to leave. Re-read only when the settings
// change, so a sound takes the settings lock once. 1 (no change) while the plugin is off; 100, unset
// or not a number too (Vencord's default).
float factor() {
    const u64 gen = cinder_settings_generation();   // before the values: a change after it is read next time
    u64 cached = g_cache.load(std::memory_order_acquire);
    float f;
    if (cached >> 32 == gen) {
        const uint32_t bits = (uint32_t)cached;
        memcpy(&f, &bits, 4);
        return f;
    }
    double pct = 100.0;
    if (cinder_plugin_enabled(kPlugin, false)) {
        nlohmann::json v = cinder_setting(kPlugin, "notificationVolume");
        if (v.is_number()) pct = v.get<double>();
        if (!std::isfinite(pct)) pct = 100.0;
        pct = pct < 0 ? 0 : pct > 100 ? 100 : pct;
    }
    f = (float)(pct / 100.0);
    uint32_t bits;
    memcpy(&bits, &f, 4);
    g_cache.store(gen << 32 | bits, std::memory_order_release);
    return f;
}

// What to multiply Phoenix's volume v by, so that f of the amplitude is left. Phoenix squares the
// volume: with v times f, the recorded peaks against 100 were 0.25 at 50 and 0.0626 at 25, the same
// for join, leave, mute and unmute (2.0.101989). With the square root it is (v * sqrt(f))^2 =
// v^2 * f, whatever v is. sound_play played mute and unmute, voice_sound_play join and leave;
// voice_sound_loop is not measured by itself, but is the same engine's volume.
float for_square(float f) { return std::sqrt(f); }

// The same for the ring's command (sound_send), not measured below 100 yet: taken as linear. If it
// turns out squared too, this returns for_square(f).
// On Linux the ring is played by the voice engine (seen on 2.0.102170: voice_sound_loop gets its volume),
// whose volume is squared.
#if defined(__linux__) && !defined(CINDER_WIN64_SLOTS)   // (the test has Windows' places on every system)
float for_ring(float f) { return for_square(f); }
#else
float for_ring(float f) { return f; }
#endif

// A volume times what one of the two above gave; negative or NaN: silent.
float scaled(float volume, float f) {
    float v = volume * f;
    return v >= 0.0f ? v : 0.0f;
}

// A volume scaled here has these last 12 bits: it moves by less than 0.05 %, which nobody hears, and
// Phoenix passes the float on as it is, so a later hook sees it was done.
constexpr uint32_t kMarkBits = 0xfff, kMark = 0x5a5;

bool marked(float v) {
    uint32_t bits;
    memcpy(&bits, &v, 4);
    return (bits & kMarkBits) == kMark;
}

float mark(float v) {
    if (v == 0.0f) return v;   // silent stays silent, also when scaled again
    uint32_t bits;
    memcpy(&bits, &v, 4);
    bits = (bits & ~kMarkBits) | kMark;
    memcpy(&v, &bits, 4);
    return v;
}

u64 __fastcall play_hook(u64 a1, u64 a2, u64 a3, float volume, u64 a5, u64 a6, u64 a7, u64 a8) {
    float f = factor();
    if (f == 1.0f) return g_play_orig(a1, a2, a3, volume, a5, a6, a7, a8);
    // (the limit is Phoenix's own top: a volume up to 1 never reaches it, as the root is under 1)
    float v = scaled(volume, for_square(f));
    constexpr float kTop = 0.99999994f;   // the last below 1: marking it stays below too
    return g_play_orig(a1, a2, a3, mark(v > kTop ? kTop : v), a5, a6, a7, a8);
}

// The pre-hooked functions, and where each has its volume.
enum Kind : uintptr_t { kSend, kVoicePlay, kVoiceLoop };
constexpr int kKinds = 3;
constexpr const char* kSymbols[kKinds] = {"sound_send", "voice_sound_play", "voice_sound_loop"};
constexpr u64 kRingTag = 0x8000000000000000ull;
constexpr size_t kRingVolume = 0x18;
#if defined(__linux__) && !defined(CINDER_WIN64_SLOTS)
constexpr ptrdiff_t kPlayVolume = -kPrehookXmm0, kLoopVolume = -kPrehookXmm0;   // the only float: in xmm0, as the stub saved it
#else
constexpr ptrdiff_t kPlayVolume = 9 * 8, kLoopVolume = 5 * 8;   // stack slot n is at entry rsp + 8n
#endif
void* g_tramps[kKinds] = {};

// Runs before Phoenix's function. The caller writes the volume anew for each call (the finders
// check it), so changing it in place reaches this call only. No upper limit: it is multiplied by at
// most 1, so it is never louder than Phoenix's, whatever scale the voice engine takes.
void __cdecl on_sound(uintptr_t kind, uintptr_t rcx, uintptr_t, uintptr_t, uintptr_t, uintptr_t entry_rsp) {
    float f = factor();
    if (f == 1.0f) return;
    uint8_t* at = nullptr;
    if (kind == kSend) {
        u64 tag = 0;
        if (rcx) memcpy(&tag, (const void*)rcx, 8);
        if (tag == kRingTag) at = (uint8_t*)rcx + kRingVolume;
    } else if (kind == kVoicePlay) {
        at = (uint8_t*)entry_rsp + kPlayVolume;
    } else if (kind == kVoiceLoop) {
        at = (uint8_t*)entry_rsp + kLoopVolume;
    }
    if (!at) return;
    float v;
    memcpy(&v, at, 4);
    if (marked(v)) return;   // came through the player or the ring's command
    v = mark(scaled(v, kind == kSend ? for_ring(f) : for_square(f)));
    memcpy(at, &v, 4);
}

// The builds the four functions were compared on (phxpatch._sound_play, _sound_send, _voice_sounds,
// test_build_scans.py). The player's hook forwards eight arguments and the others know where a
// volume is: a build not compared here could differ. (Linux: the scanner checks each call of them.)
constexpr const char* kCheckedBuilds[] = {"phoenix-2.0.101989"};

bool checked_build(const char* build) {
    if (cinder_build_is_scanned(build)) return true;
    for (const char* b : kCheckedBuilds)
        if (strcmp(build, b) == 0) return true;
    return false;
}

// The ring and the sounds in a call: all three pre-hooks or none. Without them (a map from before
// they were found) the player's hook still works.
void start_calls() {
    uint8_t* fns[kKinds];
    for (int i = 0; i < kKinds; i++) {
        fns[i] = cinder_symbol_opt(kSymbols[i]);
        if (!fns[i]) { vp_log("NotificationVolume: %s not found on this build, the ring and call sounds keep their volume", kSymbols[i]); return; }
    }
    void* stubs[kKinds];
    for (int i = 0; i < kKinds; i++) {
        stubs[i] = make_prehook_stub((void*)&on_sound, (uintptr_t)i, &g_tramps[i]);
        if (!stubs[i]) { vp_log("NotificationVolume: no pre-hook stub, the ring and call sounds keep their volume"); return; }
    }
    MH_STATUS st = MH_OK;
    int made = 0;
    for (; made < kKinds && st == MH_OK; made += st == MH_OK) st = MH_CreateHook(fns[made], stubs[made], &g_tramps[made]);
    for (int i = 0; i < kKinds && st == MH_OK; i++) st = MH_EnableHook(fns[i]);
    if (st != MH_OK)
        for (int i = 0; i < made; i++) MH_RemoveHook(fns[i]);   // (disables it first when enabled)
    vp_log("NotificationVolume: ring and call sound hooks %s", MH_StatusToString(st));
}

bool start() {
    const char* build = cinder_build();
    if (!checked_build(build)) { vp_log("NotificationVolume: off, the sound player was not compared on %s", *build ? build : "this build"); return false; }
    uint8_t* play = cinder_symbol_opt("sound_play");
    if (!play) { vp_log("NotificationVolume: sound player not found on this build"); return false; }
    MH_STATUS st = MH_CreateHook(play, (void*)&play_hook, (void**)&g_play_orig);
    bool made = st == MH_OK;
    if (st == MH_OK) st = MH_EnableHook(play);
    if (st != MH_OK && made) MH_RemoveHook(play);
    vp_log("NotificationVolume: hook %s", MH_StatusToString(st));
    if (st == MH_OK) start_calls();
    return st == MH_OK;
}

}  // namespace

// The plugin itself (definition, settings) is index.ts; this is its native side.
// Registered as portable so it starts off the baseline build, but start() only hooks on the
// builds checked_build() knows (it reads no struct offsets).
static NativePatch reg{"NotificationVolume", start, true};
