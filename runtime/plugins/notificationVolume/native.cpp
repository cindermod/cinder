// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// NotificationVolume: Discord's in-app sounds play at the plugin's volume, as Vencord's patch of
// web's Sound.ensureAudio (the sound's volume times notificationVolume / 100).
//
// Phoenix (2.0.101989 and 2.0.102170) plays them all on one audio thread, which is sent commands.
// Every sound is scaled once, where its command is made and its kind is known:
//   sound_play (0x9b7c214)(rcx, rdx, r8, volume: f32 in xmm3, play: u8, u64, u64, u8), found by
//   phxpatch._sound_play, makes the Play command (tag 0x8000000000000001, volume at +0x48). The
//   notification sound, the voice sounds (mute, unmute, push to talk, join, leave, camera and stream
//   sounds) and the play-by-name helper call it, for bundled sounds only. Its four stack arguments
//   are slots 5 to 8; the hook forwards all eight.
//   sound_send (0x9b7cc9d)(cmd*), found by _sound_send, sends every command to that thread. The call
//   ring, incoming and outgoing, makes its own: tag 0x8000000000000000, volume f32 at +0x18. A
//   pre-hook (core/prehook.h) changes that one float, for that tag only.
// On 2.0.102180 (sound_play 0xa46503e, sound_send 0xa465c26) the tags are small numbers, the ring's is 2. The map's
// field sound_ring_tag says so; without it the ring's is the one above. The volumes are at the same places.
// Linux (2.0.101989 to 2.0.102204): the same two functions and places in the command, the volume in
// xmm0; the ring's tag is 0x8000000000000000 there too.
// The audio thread plays both through functions of its own (voice_sound_play 0x9b7d674 and
// voice_sound_loop 0x9b7bafc). Those are not hooked: a sound would be scaled a second time there,
// and other commands (soundboard sounds, previews in Discord's settings, the waiting music of a
// stage) end in them too. All of those keep their volume; for soundboard sounds Vencord does the same.
// Phoenix multiplies the samples by the volume once, so the volume times the setting / 100 is that
// share of the amplitude: at 50 it is half. The player's volume is also kept within [0, 1]. At 100
// (or unset) Phoenix's call goes through unchanged.
#include <windows.h>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/prehook.h"
#include "core/settings.h"
#include "core/compared_builds.h"
#include "core/symbols.h"

#include "core/log.h"
#include "core/hook_batch.h"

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

// Phoenix's volume times the factor; negative or NaN: silent.
float scaled(float volume, float f) {
    float v = volume * f;
    return v >= 0.0f ? v : 0.0f;
}

u64 __fastcall play_hook(u64 a1, u64 a2, u64 a3, float volume, u64 a5, u64 a6, u64 a7, u64 a8) {
    float f = factor();
    if (f == 1.0f) return g_play_orig(a1, a2, a3, volume, a5, a6, a7, a8);
    float v = scaled(volume, f);
    return g_play_orig(a1, a2, a3, v > 1.0f ? 1.0f : v, a5, a6, a7, a8);
}

constexpr u64 kRingTag = 0x8000000000000000ull;
u64 g_ring_tag = kRingTag;   // set before the hook goes in
constexpr size_t kRingVolume = 0x18;
void* g_send_tramp = nullptr;

// Runs before sound_send. The ring's command is made anew for each call (the finder checks it), so
// changing it in place reaches this call only. No upper limit: it is multiplied by at most 1. Play's
// command comes through here too, already scaled: only the ring's tag is changed.
void __cdecl on_send(uintptr_t, uintptr_t cmd, uintptr_t, uintptr_t, uintptr_t, uintptr_t) {
    u64 tag = 0;
    if (!cmd) return;
    memcpy(&tag, (const void*)cmd, 8);
    if (tag != g_ring_tag) return;
    float f = factor();
    if (f == 1.0f) return;
    float v;
    memcpy(&v, (const void*)(cmd + kRingVolume), 4);
    v = scaled(v, f);
    memcpy((void*)(cmd + kRingVolume), &v, 4);
}

// Linux: sound_send(cmd*) as a plain hook, there is no pre-hook stub. It takes the command alone and
// no caller reads an answer (the finder checks the first, both were compared).
using send_t = u64 (*)(uintptr_t cmd);
u64 send_hook(uintptr_t cmd) {
    on_send(0, cmd, 0, 0, 0, 0);
    return ((send_t)g_send_tramp)(cmd);
}

// Without it (not in the map, or the hook fails) the ring keeps Phoenix's volume and the player's
// hook still works.
void start_ring() {
    uint8_t* send = cinder_symbol_opt("sound_send");
    if (!send) { vp_log("NotificationVolume: sound_send not found on this build, the ring keeps its volume"); return; }
    g_ring_tag = (u64)cinder_field_opt("sound_ring_tag", (int64_t)kRingTag);
    const bool linux_build = strncmp(cinder_build(), "linux-", 6) == 0;
    void* stub = linux_build ? (void*)&send_hook : make_prehook_stub((void*)&on_send, 0, &g_send_tramp);
    if (!stub) { vp_log("NotificationVolume: no pre-hook stub, the ring keeps its volume"); return; }
    MH_STATUS st = MH_CreateHook(send, stub, &g_send_tramp);
    bool made = st == MH_OK;
    if (st == MH_OK) st = cinder_enable_hook(send);
    if (st != MH_OK && made) MH_RemoveHook(send);
    vp_log("NotificationVolume: ring hook %s", MH_StatusToString(st));
}

void start() {
    const char* build = cinder_build();
    if (!cinder_plugin_build_compared()) { vp_log("NotificationVolume: off, the sound player was not compared on %s", *build ? build : "this build"); return; }
    uint8_t* play = cinder_symbol_opt("sound_play");
    if (!play) { vp_log("NotificationVolume: sound player not found on this build"); return; }
    MH_STATUS st = MH_CreateHook(play, (void*)&play_hook, (void**)&g_play_orig);
    bool made = st == MH_OK;
    if (st == MH_OK) st = cinder_enable_hook(play);
    if (st != MH_OK && made) MH_RemoveHook(play);
    vp_log("NotificationVolume: hook %s", MH_StatusToString(st));
    if (st == MH_OK) start_ring();
}

}  // namespace

// The plugin itself (definition, settings) is index.ts; this is its native side.
// Registered as portable so it starts off the baseline build, but start() only hooks on the
// builds in core/compared_builds.h (it reads no struct offsets).
static NativePatch reg{"NotificationVolume", start, true};
