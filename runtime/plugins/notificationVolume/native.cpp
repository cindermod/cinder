// NotificationVolume: Discord's in-app sounds play at the plugin's volume, as Vencord's patch of
// web's Sound.ensureAudio (the sound's volume times notificationVolume / 100).
//
// Phoenix (2.0.101989), found by phxpatch._sound_play:
//   sound_play (0x9b7c214)(rcx, rdx, r8, volume: f32 in xmm3, play: u8, u64, u64, u8) posts a
//   Play command with that volume to Phoenix's audio thread. The notification sound, the voice
//   sounds (mute, unmute, push to talk), the play-by-name helper and an async player call it, for
//   bundled sounds only. Its four stack arguments are slots 5 to 8; the hook forwards all eight.
// Not covered: the incoming call ring (0x9b7cd40 picks it and sends its own command, tag 0 with
// the volume at +0x18, straight to the sound thread through 0x9b7cc9d, not through sound_play),
// and the sounds in a call (join, leave), which go to the voice engine instead. Soundboard sounds
// go there too, and Vencord leaves them alone as well.
// While the plugin is on, the volume is Phoenix's times the setting / 100, kept within [0, 1];
// at 100 (or unset) Phoenix's call goes through unchanged.
#include <windows.h>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

#include "core/log.h"

namespace {

using u64 = uint64_t;
using play_t = u64(__fastcall*)(u64, u64, u64, float, u64, u64, u64, u64);
play_t g_play_orig = nullptr;

constexpr const char* kPlugin = "NotificationVolume";

// The setting as a factor, re-read only when the settings change. 100, unset or not a number:
// no change (Vencord's default).
std::atomic<unsigned> g_gen{~0u};
std::atomic<float> g_factor{1.0f};

void refresh() {
    unsigned gen = cinder_settings_generation();
    if (g_gen.load(std::memory_order_acquire) == gen) return;
    nlohmann::json v = cinder_setting(kPlugin, "notificationVolume");
    double pct = v.is_number() ? v.get<double>() : 100.0;
    if (!std::isfinite(pct)) pct = 100.0;
    pct = pct < 0 ? 0 : pct > 100 ? 100 : pct;
    g_factor.store((float)(pct / 100.0), std::memory_order_relaxed);
    g_gen.store(gen, std::memory_order_release);
}

bool enabled() { return cinder_plugin_enabled(kPlugin, false); }

u64 __fastcall play_hook(u64 a1, u64 a2, u64 a3, float volume, u64 a5, u64 a6, u64 a7, u64 a8) {
    if (!enabled()) return g_play_orig(a1, a2, a3, volume, a5, a6, a7, a8);
    refresh();
    float f = g_factor.load(std::memory_order_relaxed);
    if (f == 1.0f) return g_play_orig(a1, a2, a3, volume, a5, a6, a7, a8);
    float v = volume * f;
    if (!(v >= 0.0f)) v = 0.0f;   // NaN too
    if (v > 1.0f) v = 1.0f;
    return g_play_orig(a1, a2, a3, v, a5, a6, a7, a8);
}

// The builds sound_play was compared on (phxpatch._sound_play, test_build_scans.py). The hook
// forwards eight arguments: a build not compared here could take others.
constexpr const char* kCheckedBuilds[] = {"phoenix-2.0.101989"};

bool checked_build(const char* build) {
    for (const char* b : kCheckedBuilds)
        if (strcmp(build, b) == 0) return true;
    return false;
}

void start() {
    const char* build = cinder_build();
    if (!checked_build(build)) { vp_log("NotificationVolume: off, the sound player was not compared on %s", *build ? build : "this build"); return; }
    uint8_t* play = cinder_symbol_opt("sound_play");
    if (!play) { vp_log("NotificationVolume: sound player not found on this build"); return; }
    MH_STATUS st = MH_CreateHook(play, (void*)&play_hook, (void**)&g_play_orig);
    bool made = st == MH_OK;
    if (st == MH_OK) st = MH_EnableHook(play);
    if (st != MH_OK && made) MH_RemoveHook(play);
    vp_log("NotificationVolume: hook %s", MH_StatusToString(st));
}

}  // namespace

// The plugin itself (definition, settings) is index.ts; this is its native side.
// Registered as portable so it starts off the baseline build, but start() only hooks on the
// builds in kCheckedBuilds (it reads no struct offsets).
static NativePatch reg{"NotificationVolume", start, true};
