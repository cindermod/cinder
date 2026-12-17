// SpotifyCrack, noSpotifyAutoPause: Discord pauses your Spotify after you have been talking in
// voice for a while. Vencord makes that function return early.
//
// Phoenix (2.0.101321) sends the pause as an async task: its poll function (0xf8c0c20, an
// `async` state machine named "spotify: auto pause" in its error context; state byte at +0x330,
// 0 = not started) issues PUT /me/player/pause. Phoenix itself sends no other pause (Cinder's
// SpotifyControls uses its own requests). While the setting is on, the first poll answers
// Poll::Ready(()) (al = 0) without running the body or changing the state, so the executor drops
// the task as unstarted and its captured values are freed as usual.
#include <windows.h>
#include <cstdint>
#include <cstring>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_exe_base();

namespace {

using poll_t = uint8_t(__fastcall*)(uint8_t* fut, void* cx);
poll_t g_orig = nullptr;

constexpr size_t kState = 0x330;

uint8_t __fastcall poll_hook(uint8_t* fut, void* cx) {
    if (fut && fut[kState] == 0 && cinder_plugin_enabled("SpotifyCrack", false) &&
        cinder_setting_bool("SpotifyCrack", "noSpotifyAutoPause", true)) {
        static volatile LONG n = 0;
        if (InterlockedIncrement(&n) <= 5) vp_log("SpotifyCrack: Spotify auto-pause skipped");
        return 0;   // Poll::Ready(())
    }
    return g_orig(fut, cx);
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* p = cinder_symbol_opt("spotify_auto_pause_poll");
    if (!p) { vp_log("SpotifyCrack: Spotify auto-pause not found on this build"); return; }
    MH_STATUS st = MH_CreateHook(p, (void*)&poll_hook, (void**)&g_orig);
    if (st == MH_OK) st = MH_EnableHook(p);
    vp_log("SpotifyCrack: auto-pause hook @ +%#llx: %s", (unsigned long long)(p - exe), MH_StatusToString(st));
}

}  // namespace

// Portable: compared on 2.0.101652, the poll still dispatches on the state byte at +0x330
// (movzx eax, byte [rcx + 0x330]; jump table), so kState holds on both builds.
static NativePatch reg{"SpotifyCrack", start, true};
