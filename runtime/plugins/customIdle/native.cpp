// CustomIdle: the time before Discord goes idle comes from the plugin's idleTimeout (minutes, 0 =
// never), as Vencord swaps Discord's 10 minutes (`Date.now() - lastActive > 6e5`) for its setting.
//
// Phoenix: libdiscord's presence update (client ops/presence.rs: 0xb5f06d0 on 2.0.101321,
// 0xc6ed410 on 2.0.101652, 0xc7b3290 on 2.0.101989) goes idle once the time since the last input
// is over threshold() (idle_threshold: 0xb5ef990 / 0xc6ec6d0 / 0xc7b4c50), which returns the AFK
// timeout setting in milliseconds capped at 10 minutes. The update re-runs on a timer, so any
// threshold takes effect. The patcher (phxpatch._idle_threshold) finds threshold() and the return
// address of the presence update's one call to it (idle_threshold_ret). While the plugin is on,
// that call answers the plugin's timeout; threshold()'s other callers (the AFK side, which decides
// when push notifications go to mobile) keep Phoenix's value, as Vencord decouples idle from AFK.
// Timeout 0 answers the largest value, so the update never finds the time over it; index.ts also
// sends an automatic idle that still comes (from another cause) as your chosen status.
#include <windows.h>
#include <intrin.h>
#include <cstdint>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

#include "core/log.h"

namespace {

using threshold_t = uint64_t(__fastcall*)(void*, void*, void*, void*);
threshold_t g_threshold = nullptr;
uint8_t* g_ret = nullptr;   // return address of the presence update's call to threshold()

// The plugin's idle timeout in milliseconds (0: never idle), or -1 when the plugin is off.
int64_t timeout_ms() {
    static unsigned gen = ~0u;
    static int64_t cached = -1;
    unsigned g = cinder_settings_generation();
    if (g != gen) {
        gen = g;
        int64_t ms = -1;
        if (cinder_plugin_enabled("CustomIdle", false)) {
            nlohmann::json v = cinder_setting("CustomIdle", "idleTimeout");
            double min = v.is_number() ? v.get<double>() : 10.0;   // Vencord's default
            if (!(min >= 0)) min = 10.0;
            if (min > 1e6) min = 1e6;
            ms = (int64_t)(min * 60000.0);
        }
        cached = ms;
    }
    return cached;
}

uint64_t __fastcall threshold_hook(void* a, void* b, void* c, void* d) {
    if ((uint8_t*)_ReturnAddress() == g_ret) {
        int64_t ms = timeout_ms();
        if (ms == 0) return UINT64_MAX;
        if (ms > 0) return (uint64_t)ms;
    }
    return g_threshold(a, b, c, d);
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* fn = cinder_symbol_opt("idle_threshold");
    uint8_t* ret = cinder_symbol_opt("idle_threshold_ret");
    if (!fn || !ret) { vp_log("CustomIdle: idle threshold not found on this build (%d%d)", !!fn, !!ret); return; }
    g_ret = ret;
    MH_STATUS st = MH_CreateHook(fn, (void*)&threshold_hook, (void**)&g_threshold);
    if (st == MH_OK) st = MH_EnableHook(fn);
    vp_log("CustomIdle: threshold hook @ +%#llx (presence update's call returns to +%#llx): %s",
           (unsigned long long)(fn - exe), (unsigned long long)(ret - exe), MH_StatusToString(st));
}

}  // namespace

// The plugin itself (definition, settings, the gateway rewrite for timeout 0) is index.ts; this is
// its native side. Portable: the patcher checks threshold()'s shape and pins the one call site on
// each build (2.0.101321, 2.0.101652 and 2.0.101989), and finds nothing elsewhere.
static NativePatch reg{"CustomIdle", start, true};
