// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// NoTypingAnimation: the typing indicator's dots stay still, as Vencord's stops Discord's typing
// dots animating (it forces their `focused` to false).
//
// Phoenix: the dots are leyline's TypingDots (typing_dots_native.rs). Its render asks gpui's
// animation driver (typing_dots_anim: 0x94b5840 on 2.0.101321, 0xa02ef70 on 2.0.101652, 0xb1ba820
// on 2.0.101989) for the pulse's state, anim(id, &spec, ..) -> (running in eax, progress in xmm0),
// and the dots only pulse while it answers running. The driver's own no-animation exit (taken
// when the spec's Duration is zero, or its three-state value at +0x10 is in its first state) drops
// the id, answers 0 and schedules no frame; the dots are then drawn still, as Phoenix draws them
// when not animating. The patcher (phxpatch._typing_dots) finds the driver, checks that exit and
// that spec layout, and gives the return address of the render's call (typing_dots_anim_ret).
// While the plugin is on, that one call gets a copy of its own spec with those two fields set so
// the exit is taken. The driver has ~24 other callers, all left alone.
//
// The driver returns two registers (eax and xmm0), so this is a pre-hook (core/prehook.h): a stub
// that runs on_anim with every register saved, then jumps into the original. on_anim swaps the
// spec by rewriting the stub's saved rdx: the stub pushes rcx, rdx, r8, r9 in that order below the
// return address, so the saved rdx is at entry_rsp - 0x10 (core/prehook.cpp). Since canary 2.0.102307 the driver has two
// more arguments before the spec, which is in r9 (typing_dots_anim_r9), saved at entry_rsp - 0x20.
// Linux (2.0.101989 to 2.0.102204; scanner/src/finders/typing_dots.rs): the same driver, spec and exit.
// A hook there can return eax and xmm0 itself, so it is an ordinary one. Phoenix has a second set of
// typing dots, the element "typing-dots-leaf", which gives the driver the very same spec; its call
// (typing_dots_leaf_ret) is answered the same way, and it then draws its dots still as well.
#include <windows.h>
#include <intrin.h>
#include <cstdint>
#include <cstring>
#include "MinHook.h"
#include "core/features.h"
#include "core/plugins.h"
#include "core/prehook.h"
#include "core/settings.h"
#include "core/symbols.h"

#include "core/log.h"
#include "core/hook_batch.h"

namespace {

// Phoenix's animation spec, 0x50 bytes: the dots' render copies its own ({ 1.2 s, 2.4 s at +0x10,
// easing fn at +0x20, .. }) from .rdata in five 16-byte stores right before `lea rdx, [spec]; call
// anim` (2.0.101321, 2.0.101652, 2.0.101989; the patcher checks it, phxpatch._typing_dots_check_spec).
// Two fields decide the driver's no-animation exit:
//   +0x00  Duration { secs u64, nanos u32 at +8 }: zero exits
//   +0x10  a three-state value: a Duration, or one of two states without data kept in the
//          Duration's nanos at +0x18 as 1_000_000_000 and 1_000_000_001 (the driver computes
//          `nanos >= 1e9 ? nanos - 1e9 : 2`); the first (1_000_000_000) exits
// The dots' call gets a copy of its own spec with both set, so everything else the driver might
// read stays Phoenix's. One copy per thread (the driver reads it during the call only).
constexpr size_t kSpec = 0x50;
alignas(16) thread_local uint8_t t_spec[kSpec];
uint8_t* g_ret = nullptr;
uintptr_t g_saved = 0x10;   // the stub saved the spec's register this far below the return address
void* g_tramp = nullptr;

// Phoenix's spec with the two fields set, for this call.
void* still(const void* spec) {
    memcpy(t_spec, spec, kSpec);
    const uint64_t secs = 0;
    const uint32_t nanos = 0, first_state = 1000000000;
    memcpy(t_spec + 0x00, &secs, 8);
    memcpy(t_spec + 0x08, &nanos, 4);
    memcpy(t_spec + 0x18, &first_state, 4);
    return t_spec;
}

#ifdef __linux__
struct Pulse { uint64_t running; double progress; };   // in eax and xmm0
using anim_t = Pulse (*)(void* id, const void* spec, uint64_t a3, uint64_t a4, uint64_t a5, uint64_t a6);
anim_t g_orig = nullptr;
uint8_t* g_leaf_ret = nullptr;   // the other dots' call, or none

Pulse anim_hook(void* id, const void* spec, uint64_t a3, uint64_t a4, uint64_t a5, uint64_t a6) {
    uint8_t* from = (uint8_t*)_ReturnAddress();
    if ((from == g_ret || (g_leaf_ret && from == g_leaf_ret)) && spec && cinder_plugin_enabled("NoTypingAnimation", false))
        spec = still(spec);
    return g_orig(id, spec, a3, a4, a5, a6);
}
#endif

void __cdecl on_anim(uintptr_t, uintptr_t, uintptr_t, uintptr_t, uintptr_t, uintptr_t entry_rsp) {
    if (*(uint8_t**)entry_rsp != g_ret || !cinder_plugin_enabled("NoTypingAnimation", false)) return;
    uintptr_t* spec = (uintptr_t*)(entry_rsp - g_saved);   // the dots' spec
    if (!*spec) return;
    *spec = (uintptr_t)still((const void*)*spec);
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* in_r9 = cinder_symbol_opt("typing_dots_anim_r9");
    uint8_t* fn = in_r9 ? in_r9 : cinder_symbol_opt("typing_dots_anim");
    uint8_t* ret = cinder_symbol_opt("typing_dots_anim_ret");
    if (!fn || !ret) { vp_log("NoTypingAnimation: typing dots not found on this build (%d%d)", !!fn, !!ret); return; }
    g_ret = ret;
#ifdef __linux__
    g_leaf_ret = cinder_symbol_opt("typing_dots_leaf_ret");
    if (!g_leaf_ret) vp_log("NoTypingAnimation: the second set of typing dots not found on this build, it keeps its animation");
    MH_STATUS lst = MH_CreateHook(fn, (void*)&anim_hook, (void**)&g_orig);
    if (lst == MH_OK) lst = cinder_enable_hook(fn);
    vp_log("NoTypingAnimation: hook @ +%#llx (dots' calls return to +%#llx, +%#llx): %s", (unsigned long long)(fn - exe),
           (unsigned long long)(ret - exe), (unsigned long long)(g_leaf_ret ? g_leaf_ret - exe : 0), MH_StatusToString(lst));
    return;
#endif
    if (in_r9) g_saved = 0x20;
    void* stub = make_prehook_stub((void*)&on_anim, 0, &g_tramp);
    if (!stub) { vp_log("NoTypingAnimation: no pre-hook stub on this platform, off"); return; }
    MH_STATUS st = MH_CreateHook(fn, stub, &g_tramp);
    if (st == MH_OK) st = cinder_enable_hook(fn);
    vp_log("NoTypingAnimation: pre-hook @ +%#llx (dots' call returns to +%#llx): %s", (unsigned long long)(fn - exe),
           (unsigned long long)(ret - exe), MH_StatusToString(st));
}

}  // namespace

// The plugin itself (definition) is index.ts; this is its native side.
// Portable: the driver's spec layout and its exit are checked by the patcher on each build; the
// hook only swaps a pointer argument for the one call site from the map. Compared on 2.0.101321,
// 2.0.101652 and 2.0.101989.
static NativePatch reg{"NoTypingAnimation", start, true};
