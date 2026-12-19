// NoTypingAnimation: the typing indicator's dots stay still, as Vencord's forces Discord's
// `focused` to false in the dots component (Discord only animates focused dots).
//
// Phoenix: the dots are leyline's TypingDots (typing_dots_native.rs). Its render pulses the three
// dots only when the animation runs, the props say animated, and a check called right there says
// yes (typing_dots_focused: 0x95e2b40 on 2.0.101321, 0xa1558e0 on 2.0.101652, 0xb3d87e0 on
// 2.0.101989; 3 callers on each). Otherwise both of the dots' opacity bounds stay 1.0: still dots.
// The patcher (phxpatch._typing_dots) finds the check and the return address of the render's call
// to it (typing_dots_focused_ret); this makes that one call answer false while the plugin is on.
// The check's other callers (two looping motions in mana_gpui) are left alone.
#include <windows.h>
#include <intrin.h>
#include <cstdint>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

#include "core/log.h"

namespace {

using u64 = uint64_t;
using focused_t = bool(__fastcall*)(u64, u64, u64, u64);
focused_t g_orig = nullptr;
uint8_t* g_ret = nullptr;

bool __fastcall focused_hook(u64 a, u64 b, u64 c, u64 d) {
    if ((uint8_t*)_ReturnAddress() == g_ret && cinder_plugin_enabled("NoTypingAnimation", false)) return false;
    return g_orig(a, b, c, d);
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* fn = cinder_symbol_opt("typing_dots_focused");
    uint8_t* ret = cinder_symbol_opt("typing_dots_focused_ret");
    if (!fn || !ret) { vp_log("NoTypingAnimation: typing dots not found on this build (%d%d)", !!fn, !!ret); return; }
    g_ret = ret;
    MH_STATUS st = MH_CreateHook(fn, (void*)&focused_hook, (void**)&g_orig);
    if (st == MH_OK) st = MH_EnableHook(fn);
    vp_log("NoTypingAnimation: hook @ +%#llx (dots' call returns to +%#llx): %s", (unsigned long long)(fn - exe),
           (unsigned long long)(ret - exe), MH_StatusToString(st));
}

}  // namespace

// The plugin itself (definition) is index.ts; this is its native side.
// Portable: only the check's return value and the call site's return address, both from the map.
// Compared on 2.0.101321, 2.0.101652 and 2.0.101989: the same gate in the dots' render.
static NativePatch reg{"NoTypingAnimation", start, true};
