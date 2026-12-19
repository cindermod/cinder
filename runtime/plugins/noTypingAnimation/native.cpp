// NoTypingAnimation: the typing indicator's dots stay still, as Vencord's stops Discord's typing
// dots animating (it forces their `focused` to false).
//
// Phoenix: the dots are leyline's TypingDots (typing_dots_native.rs). Its render asks gpui's
// animation driver (typing_dots_anim: 0x94b5840 on 2.0.101321, 0xa02ef70 on 2.0.101652, 0xb1ba820
// on 2.0.101989) for the pulse's state, anim(id, &spec, ..) -> (running in eax, progress in xmm0),
// and the dots only pulse while it answers running. The driver's own no-animation exit (taken
// when the spec's Duration is zero and its Option<Duration> is None) drops the id, answers 0 and
// schedules no frame; the dots are then drawn still, as Phoenix draws them when not animating.
// The patcher (phxpatch._typing_dots) finds the driver, checks that exit and that spec layout,
// and gives the return address of the render's call (typing_dots_anim_ret). While the plugin is
// on, that one call gets a spec that takes the exit. The driver has ~24 other callers, all left
// alone.
//
// The driver returns two registers (eax and xmm0), so this is a pre-hook (core/prehook.h): a stub
// that runs on_anim with every register saved, then jumps into the original. on_anim swaps the
// spec by rewriting the stub's saved rdx: the stub pushes rcx, rdx, r8, r9 in that order below the
// return address, so the saved rdx is at entry_rsp - 0x10 (core/prehook.cpp).
#include <windows.h>
#include <cstdint>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/prehook.h"
#include "core/settings.h"
#include "core/symbols.h"

#include "core/log.h"

namespace {

// The spec the driver's no-animation exit wants: Duration { secs 0, nanos 0 } at +0, None at
// +0x10 (an Option<Duration> whose nanos at +0x18 holds the niche 1_000_000_000). The dots' own
// spec (2.0.101989) is { 1.2 s, Some(2.4 s), easing fn at +0x20 }; the exit reads none of the
// rest, which is zeroed to the same size.
struct alignas(16) Spec {
    uint64_t secs = 0;
    uint32_t nanos = 0, pad = 0;
    uint64_t opt_secs = 0;
    uint32_t opt_nanos = 1000000000, opt_pad = 0;
    uint64_t rest[2] = {};
};
Spec g_no_animation;
uint8_t* g_ret = nullptr;
void* g_tramp = nullptr;

void __cdecl on_anim(uintptr_t, uintptr_t, uintptr_t, uintptr_t, uintptr_t, uintptr_t entry_rsp) {
    if (*(uint8_t**)entry_rsp != g_ret || !cinder_plugin_enabled("NoTypingAnimation", false)) return;
    *(uintptr_t*)(entry_rsp - 0x10) = (uintptr_t)&g_no_animation;   // the stub's saved rdx
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* fn = cinder_symbol_opt("typing_dots_anim");
    uint8_t* ret = cinder_symbol_opt("typing_dots_anim_ret");
    if (!fn || !ret) { vp_log("NoTypingAnimation: typing dots not found on this build (%d%d)", !!fn, !!ret); return; }
    g_ret = ret;
    void* stub = make_prehook_stub((void*)&on_anim, 0, &g_tramp);
    if (!stub) { vp_log("NoTypingAnimation: no pre-hook stub on this platform, off"); return; }
    MH_STATUS st = MH_CreateHook(fn, stub, &g_tramp);
    if (st == MH_OK) st = MH_EnableHook(fn);
    vp_log("NoTypingAnimation: pre-hook @ +%#llx (dots' call returns to +%#llx): %s", (unsigned long long)(fn - exe),
           (unsigned long long)(ret - exe), MH_StatusToString(st));
}

}  // namespace

// The plugin itself (definition) is index.ts; this is its native side.
// Portable: the driver's spec layout and its exit are checked by the patcher on each build; the
// hook only swaps a pointer argument for the one call site from the map. Compared on 2.0.101321,
// 2.0.101652 and 2.0.101989.
static NativePatch reg{"NoTypingAnimation", start, true};
