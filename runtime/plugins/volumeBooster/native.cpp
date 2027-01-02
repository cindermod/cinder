// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// VolumeBooster: the user and stream volume sliders go past 200%, as Vencord raises their maxValue
// to 200 * multiplier on desktop.
//
// Phoenix: the user context menu's volume item ("User Volume" / "Stream Volume"; 0x52e9e00 on
// 2.0.101321, 0x58d6820 on 2.0.101652) builds its slider in a callee that calls the generic slider
// constructor slider_new(out, f32 min, f32 max, f32 value) with min 0 and max 200 (the call's
// return address is volume_slider_call_ret). The slider works in "position" units: the volume
// (percent of amplitude) maps to a position on a perceptual curve (volume_to_slider_position:
// below 100%, 100 * (v/100)^(1/2.8); above, 100 * (1 + 20*log10(v/100)/6), so 200 is +6 dB; the
// same constants on both builds) and back. This raises the max only for that one call (checked
// by return address), and lifts the curve's cap of 200 to the same max, so a stored volume above
// 200% shows at its true position. The new volume goes to the same setter (0x530112e on
// 2.0.101321), which does not clamp.
// Phoenix syncs a volume above 200 as 200 and takes that back at the next start. So the volumes
// these sliders were drawn with are remembered here, and index.ts keeps the one that was set.
#include <windows.h>
#include <intrin.h>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <deque>
#include <mutex>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

#include "core/log.h"
#include "core/hook_batch.h"

namespace {

using slider_t = void*(__fastcall*)(void* out, float min, float max, float value);
using curve_t = float(__fastcall*)(float volume);
slider_t g_slider = nullptr;
curve_t g_curve = nullptr;
uint8_t* g_volume_slider_ret = nullptr;   // return address of the volume slider's constructor call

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

// The volumes the menu's sliders were drawn with last, newest first, each once.
using Clock = std::chrono::steady_clock;
struct Drawn { float volume; Clock::time_point at; };
constexpr size_t kDrawn = 8;
std::mutex g_mu;
std::deque<Drawn> g_drawn;
thread_local float t_volume = 0, t_position = -1;   // the curve's last question and answer
thread_local void* t_asker = nullptr;   // who asked (return address)
// Phoenix makes a slider once and keeps it, also while its menu is closed. But each time the menu is
// drawn it asks the curve where the current volume is, always from this one place.
std::atomic<void*> g_menu{nullptr};

void remember(float volume) {
    std::lock_guard<std::mutex> lk(g_mu);
    std::erase_if(g_drawn, [&](const Drawn& d) { return d.volume == volume; });
    g_drawn.push_front({volume, Clock::now()});
    if (g_drawn.size() > kDrawn) g_drawn.pop_back();
}

// The menu's slider is made, at the position the curve just gave: whoever asked is the menu.
void slider_made(float position) {
    if (position != t_position || !t_asker || g_menu.exchange(t_asker) == t_asker) return;
    remember(t_volume);
}

float curve(float volume, void* asker) {
    double m = multiplier();
    if (m <= 1) return g_curve(volume);
    t_volume = volume;
    t_asker = asker;
    if (asker && asker == g_menu) remember(volume);
    if (!(volume > 200)) return t_position = g_curve(volume);
    double pos = (1 + 20 * log10(volume / 100.0) / 6) * 100;   // the curve's upper branch, uncapped
    return t_position = (float)fmin(pos, 200 * m);
}

nlohmann::json drawn(const nlohmann::json&) {
    nlohmann::json out = nlohmann::json::array();
    const auto now = Clock::now();
    std::lock_guard<std::mutex> lk(g_mu);
    for (const Drawn& d : g_drawn) out.push_back({d.volume, std::chrono::duration<double, std::milli>(now - d.at).count()});
    return out;
}

void* __fastcall slider_hook(void* out, float min, float max, float value) {
    if ((uint8_t*)_ReturnAddress() == g_volume_slider_ret) {
        double m = multiplier();
        if (m > 1) { max = (float)(max * m); slider_made(value); }
    }
    return g_slider(out, min, max, value);
}

float __fastcall curve_hook(float volume) { return curve(volume, _ReturnAddress()); }

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* slider = cinder_symbol_opt("slider_new");
    uint8_t* curve = cinder_symbol_opt("volume_to_slider_position");
    uint8_t* ret = cinder_symbol_opt("volume_slider_call_ret");
    if (!slider || !curve || !ret) {
        vp_log("VolumeBooster: volume slider not found on this build (%d%d%d)", !!slider, !!curve, !!ret);
        return;
    }
    g_volume_slider_ret = ret;
    MH_STATUS a = MH_CreateHook(slider, (void*)&slider_hook, (void**)&g_slider);
    if (a == MH_OK) a = cinder_enable_hook(slider);
    MH_STATUS b = MH_CreateHook(curve, (void*)&curve_hook, (void**)&g_curve);
    if (b == MH_OK) b = cinder_enable_hook(curve);
    vp_log("VolumeBooster: slider hook %s, curve hook %s", MH_StatusToString(a), MH_StatusToString(b));
}

}  // namespace

// The plugin itself (definition, settings) is index.ts; this is its native side.
static NativeHelper drawn_helper{"VolumeBooster", "drawn", drawn, true};
static NativePatch reg{"VolumeBooster", start, true};
