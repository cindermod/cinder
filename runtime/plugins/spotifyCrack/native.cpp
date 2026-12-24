// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// SpotifyCrack, noSpotifyAutoPause: Discord pauses your Spotify after you have been talking in
// voice for a while. Vencord makes that function return early.
//
// Phoenix (2.0.101321) sends the pause as an async task: its poll function (0xf8c0c20, an
// `async` state machine named "spotify: auto pause" in its error context; state byte at +0x330,
// 0 = not started) issues PUT /me/player/pause. Phoenix itself sends no other pause (Cinder's
// SpotifyControls uses its own requests). While the setting is on, the first poll answers
// Poll::Ready(()) (al = 0) without running the body or changing the state, so the executor drops
// the task as unstarted and its captured values are freed as usual.
//
// 2.0.101989 grew the future: its state byte is at +0x3f0 (the poll 0x11d3e4e0). The offset is the
// field spotify_poll_state (the `movzx eax, byte ptr [rcx + S]` the poll starts its dispatch
// with); a symbol map without it is read from that instruction here.
#include <windows.h>
#include <cstdint>
#include <cstring>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

#include "core/log.h"
#include "core/hook_batch.h"

namespace {

using poll_t = uint8_t(__fastcall*)(uint8_t* fut, void* cx);
poll_t g_orig = nullptr;

size_t g_state = 0x330;   // field spotify_poll_state

#ifdef __linux__
constexpr uint8_t kModRm = 0x87;   // eax, [rdi + disp32]
#else
constexpr uint8_t kModRm = 0x81;   // eax, [rcx + disp32]
#endif

constexpr int64_t kStateMax = 0x4000;   // the futures seen are 0x340 and 0x400 bytes

// The state byte's offset from the poll's own dispatch: `movzx eax, byte ptr [rcx + disp32]`
// (0f b6 81; Linux: rdi, 0f b6 87) within its first instructions, then the jump table's `jmp rax` (ff e0), as the
// patcher requires. 0 when the poll does not start that way.
int64_t state_from_code(const uint8_t* p) {
    for (int i = 0; i < 0x40; i++)
        if (p[i] == 0x0f && p[i + 1] == 0xb6 && p[i + 2] == kModRm) {
            uint32_t d;
            memcpy(&d, p + i + 3, 4);
            for (int k = i + 7; k < i + 7 + 0x18; k++)
                if (p[k] == 0xff && p[k + 1] == 0xe0) return d > 0 && d < kStateMax ? (int64_t)d : 0;
            return 0;
        }
    return 0;
}

uint8_t __fastcall poll_hook(uint8_t* fut, void* cx) {
    if (fut && fut[g_state] == 0 && cinder_plugin_enabled("SpotifyCrack", false) &&
        cinder_setting_bool("SpotifyCrack", "noSpotifyAutoPause", true)) {
        static volatile LONG n = 0;
        if (InterlockedIncrement(&n) <= 5) vp_log("SpotifyCrack: Spotify auto-pause skipped");
        return 0;   // Poll::Ready(())
    }
    return g_orig(fut, cx);
}

bool start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    uint8_t* p = cinder_symbol_opt("spotify_auto_pause_poll");
    if (!p) { vp_log("SpotifyCrack: Spotify auto-pause not found on this build"); return false; }
    // The field and the poll's own dispatch must agree where both exist; either alone will do
    // (a map from an older patcher has no field).
    const int64_t field = cinder_field_opt("spotify_poll_state", 0), code = state_from_code(p);
    if (field && (field < 0 || field >= kStateMax || (code && code != field))) {
        vp_log("SpotifyCrack: the auto-pause task's state byte is unclear (field %#llx, code %#llx), plugin off",
               (long long)field, (long long)code);
        return false;
    }
    const int64_t st_off = field ? field : code;
    if (st_off <= 0) { vp_log("SpotifyCrack: the auto-pause task's state byte not found on this build"); return false; }
    g_state = (size_t)st_off;
    MH_STATUS st = MH_CreateHook(p, (void*)&poll_hook, (void**)&g_orig);
    if (st == MH_OK) st = cinder_enable_hook(p);
    vp_log("SpotifyCrack: auto-pause hook @ +%#llx (state +%#zx): %s", (unsigned long long)(p - exe), g_state,
           MH_StatusToString(st));
    return st == MH_OK;
}

}  // namespace

// Portable: compared on 2.0.101652, the poll still dispatches on the state byte at +0x330
// (movzx eax, byte [rcx + 0x330]; jump table); 2.0.101989 moved it (+0x3f0), hence the field.
static NativePatch reg{"SpotifyCrack", start, true};
