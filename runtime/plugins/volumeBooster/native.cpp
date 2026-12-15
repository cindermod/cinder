// VolumeBooster: the user and stream volume sliders go past 200%, as Vencord raises their maxValue
// to 200 * multiplier on desktop.
//
// Phoenix (2.0.101321): the user context menu's volume item (0x52e9e00, "User Volume" / "Stream
// Volume") builds its slider in 0x50ed972, which calls the generic slider constructor
// (0x8aa4840)(out, f32 min, f32 max, f32 value) with min 0 and max 200. The slider works in
// "position" units: the volume (percent of amplitude) maps to a position on a perceptual curve
// (0x8380e5f: below 100%, 100 * (v/100)^(1/2.8); above, 100 * (1 + 20*log10(v/100)/6), so 200 is
// +6 dB) and back (0x8380ecd). This raises the max only for that one call (checked by return
// address), and lifts the curve's cap of 200 to the same max, so a stored volume above 200% shows
// at its true position. The new volume goes to the same setter (0x530112e), which does not clamp.
// Not yet handled: after a restart a boosted volume comes back as 200%. The MediaEngineStore
// localVolumes loader (0x7ff3710) clamps to [0, 200], but lifting that clamp did not change it, so
// the saved value is capped on another path (save, or another loader) still to be found.
#include <windows.h>
#include <intrin.h>
#include <cmath>
#include <cstdint>
#include <cstring>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_exe_base();

namespace {

using slider_t = void*(__fastcall*)(void* out, float min, float max, float value);
using curve_t = float(__fastcall*)(float volume);
slider_t g_slider = nullptr;
curve_t g_curve = nullptr;
uint8_t* g_volume_slider_ret = nullptr;   // return address of the volume slider's constructor call

constexpr uintptr_t kSliderRva = 0x8aa4840, kCurveRva = 0x8380e5f, kVolumeSliderRetRva = 0x50eda50;
const uint8_t kSliderHead[20] = {0x48,0x83,0xec,0x48,0x0f,0x28,0xc1,0xf3,0x0f,0xc2,0xc1,0x03,0x0f,0x28,0xe0,0x0f,0x54,0xe2,0xf3,0x0f};
const uint8_t kCurveHead[20] = {0x48,0x83,0xec,0x28,0x0f,0x28,0xc8,0x0f,0x57,0xc0,0x0f,0x2e,0xc1,0x73,0x5a,0xf3,0x0f,0x5a,0xc1,0xf2};
// The call site: movss xmm2, [rip+...] (the 200); xorps xmm1, xmm1; call rel32.
const uint8_t kCallSite[16] = {0xf3,0x0f,0x10,0x15,0x88,0xc5,0x50,0x0c,0x0f,0x57,0xc9,0xe8,0xf0,0x6d,0x9b,0x03};

// 1 when the plugin is off; else the multiplier setting (1 to 5, default 2).
double multiplier() {
    static unsigned gen = ~0u;
    static double cached = 1;
    unsigned g = cinder_settings_generation();
    if (g != gen) {
        gen = g;
        double m = 1;
        if (cinder_plugin_enabled("VolumeBooster", false)) {
            nlohmann::json v = cinder_setting("VolumeBooster", "multiplier");
            m = v.is_number() ? v.get<double>() : 2.0;
            if (!(m >= 1)) m = 1;
            if (m > 5) m = 5;
        }
        cached = m;
    }
    return cached;
}

void* __fastcall slider_hook(void* out, float min, float max, float value) {
    if ((uint8_t*)_ReturnAddress() == g_volume_slider_ret) {
        double m = multiplier();
        if (m > 1) max = (float)(max * m);
    }
    return g_slider(out, min, max, value);
}

float __fastcall curve_hook(float volume) {
    double m = multiplier();
    if (m <= 1 || !(volume > 200)) return g_curve(volume);
    double pos = (1 + 20 * log10(volume / 100.0) / 6) * 100;   // the curve's upper branch, uncapped
    return (float)fmin(pos, 200 * m);
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* slider = cinder_symbol_opt("slider_new");
    if (!slider && memcmp(exe + kSliderRva, kSliderHead, sizeof kSliderHead) == 0) slider = exe + kSliderRva;
    uint8_t* curve = cinder_symbol_opt("volume_to_slider_position");
    if (!curve && memcmp(exe + kCurveRva, kCurveHead, sizeof kCurveHead) == 0) curve = exe + kCurveRva;
    uint8_t* ret = cinder_symbol_opt("volume_slider_call_ret");
    if (!ret && memcmp(exe + kVolumeSliderRetRva - sizeof kCallSite, kCallSite, sizeof kCallSite) == 0)
        ret = exe + kVolumeSliderRetRva;
    if (!slider || !curve || !ret) {
        vp_log("VolumeBooster: volume slider not found on this build (%d%d%d)", !!slider, !!curve, !!ret);
        return;
    }
    g_volume_slider_ret = ret;
    MH_STATUS a = MH_CreateHook(slider, (void*)&slider_hook, (void**)&g_slider);
    if (a == MH_OK) a = MH_EnableHook(slider);
    MH_STATUS b = MH_CreateHook(curve, (void*)&curve_hook, (void**)&g_curve);
    if (b == MH_OK) b = MH_EnableHook(curve);
    vp_log("VolumeBooster: slider hook %s, curve hook %s", MH_StatusToString(a), MH_StatusToString(b));
}

}  // namespace

// The plugin itself (definition, settings) is index.ts; this is its native side.
static NativePatch reg{"VolumeBooster", start};
