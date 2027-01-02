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
//
// Phoenix syncs a volume above 200% as 200 and takes that back at the next start, so the volume that
// was set is remembered here and index.ts keeps it. The slider's change goes through the curve's way
// back (right behind the curve) in the menu item's handler, which has the person and whether it is
// their stream. Somebody would suddenly be louder with a wrong one, so the handler is only read when
// its code is one of kHandlers, byte by byte; else nothing is remembered.
#include <windows.h>
#include <intrin.h>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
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

// The volumes set with the menu's sliders, newest first, one for each person's voice and stream.
using Clock = std::chrono::steady_clock;
struct Set { uint64_t id; bool stream; float volume; Clock::time_point at; };
constexpr size_t kSets = 32;
std::mutex g_mu;
std::deque<Set> g_sets;

// What stands before the call and after it in the handler (-1: any byte), and where the person's id is from rdi; whether it
// is the stream is at rdi + 0x40. The code reads both itself, right there.
struct Handler { short before[12]; short after[24]; int id; };
constexpr Handler kHandlers[] = {
    // 2.0.102170, PTB 2.0.102154: movdqa xmm0, xmm6; call; movdqa xmm6, xmm0; rcx, rdx = [rdi+20], [rdi+28];
    // cmp [rdi+40], 1; jne; mov r8, [rdi+38]
    {{-1, -1, -1, -1, -1, -1, -1, -1, 0x66, 0x0f, 0x6f, 0xc6},
     {0x90, 0x66, 0x0f, 0x6f, 0xf0, 0x48, 0x8b, 0x4f, 0x20, 0x48, 0x8b, 0x57, 0x28, 0x80, 0x7f, 0x40, 0x01, 0x75, -1, 0x4c, 0x8b, 0x47, 0x38, -1}, 0x38},
    // Canary 2.0.102348: r15 = [rdi+30]; r12b = [rdi+40]; movdqa xmm0, xmm6; call; mov al, [rdi+41]; ...
    {{0x4c, 0x8b, 0x7f, 0x30, 0x44, 0x8a, 0x67, 0x40, 0x66, 0x0f, 0x6f, 0xc6},
     {0x90, 0x8a, 0x47, 0x41, 0x48, 0x89, 0x74, 0x24, 0x38, 0x88, 0x44, 0x24, 0x30, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1}, 0x30},
};

template <size_t N> bool same(const uint8_t* at, const short (&want)[N]) {
    for (size_t i = 0; i < N; i++) if (want[i] >= 0 && at[i] != want[i]) return false;
    return true;
}
const Handler* handler_at(const uint8_t* ret) {
    if (ret[-5] != 0xe8) return nullptr;
    for (const Handler& h : kHandlers) if (same(ret - 17, h.before) && same(ret, h.after)) return &h;
    return nullptr;
}

double position_of(double volume) {   // the curve, without its cap
    return volume <= 100 ? 100 * pow(volume / 100, 1 / 2.8) : (1 + 20 * log10(volume / 100) / 6) * 100;
}

void volume_set(const Handler& h, const uint8_t* rdi, float position, float volume) {
    if (!(position > 0) || fabs(position_of(volume) - position) > 0.5) return;   // not the way back after all
    uint64_t id;
    memcpy(&id, rdi + h.id, 8);
    const uint8_t stream = rdi[0x40];
    if (id < (1ull << 22) || stream > 1) return;
    std::lock_guard<std::mutex> lk(g_mu);
    std::erase_if(g_sets, [&](const Set& s) { return s.id == id && s.stream == !!stream; });
    g_sets.push_front({id, !!stream, volume, Clock::now()});
    if (g_sets.size() > kSets) g_sets.pop_back();
}

// Each is answered once: the next reader can be another account's.
nlohmann::json sets(const nlohmann::json&) {
    nlohmann::json out = nlohmann::json::array();
    const auto now = Clock::now();
    std::lock_guard<std::mutex> lk(g_mu);
    for (const Set& s : g_sets) out.push_back({std::to_string(s.id), s.stream, s.volume, std::chrono::duration<double, std::milli>(now - s.at).count()});
    g_sets.clear();
    return out;
}

// The curve's way back is the next function: the same first instructions, after the curve's ret.
uint8_t* way_back(uint8_t* curve) {
    static const uint8_t head[] = {0x48, 0x83, 0xec, 0x28, 0x0f, 0x28, 0xc8, 0x0f, 0x57, 0xc0, 0x0f, 0x2e, 0xc1, 0x73};
    for (uint8_t* p = curve + 0x20; p < curve + 0x100; p++)
        if ((p[-1] == 0xc3 || p[-1] == 0xcc) && !memcmp(p, head, sizeof head)) return p;
    return nullptr;
}

#if defined(_WIN32) && defined(_M_X64) && !defined(_M_ARM64EC)
curve_t g_back = nullptr;
// rdi as the caller has it, by unwinding to where the call returns; nullptr when that isn't reached.
const uint8_t* caller_rdi(void* ret) {
    CONTEXT c;
    RtlCaptureContext(&c);
    for (int i = 0; i < 4; i++) {
        DWORD64 base = 0, frame = 0;
        void* data = nullptr;
        PRUNTIME_FUNCTION f = RtlLookupFunctionEntry(c.Rip, &base, nullptr);
        if (!f) return nullptr;
        RtlVirtualUnwind(UNW_FLAG_NHANDLER, base, c.Rip, f, &c, &data, &frame, nullptr);
        if (c.Rip == (DWORD64)ret) return (const uint8_t*)c.Rdi;
    }
    return nullptr;
}

float __fastcall back_hook(float position) {
    void* ret = _ReturnAddress();
    const float volume = g_back(position);
    if (multiplier() > 1) {
        static std::atomic<bool> told{false};
        const Handler* h = handler_at((const uint8_t*)ret);
        const uint8_t* rdi = h ? caller_rdi(ret) : nullptr;
        if (rdi) volume_set(*h, rdi, position, volume);
        else if (position > 200 && !told.exchange(true))   // (only the menu's sliders go that far)
            vp_log("VolumeBooster: the slider's handler isn't known on this build (+0x%llx, %d): a volume over 200%% isn't kept over a restart",
                   (unsigned long long)((uint8_t*)ret - cinder_exe_base()), !!h);
    }
    return volume;
}

void start_remembering(uint8_t* curve) {
    uint8_t* back = way_back(curve);
    if (!back) { vp_log("VolumeBooster: a volume over 200%% isn't kept over a restart on this build"); return; }
    MH_STATUS s = MH_CreateHook(back, (void*)&back_hook, (void**)&g_back);
    if (s == MH_OK) s = cinder_enable_hook(back, "volume_from_slider_position");
    vp_log("VolumeBooster: way back hook %s", MH_StatusToString(s));
}
#else
void start_remembering(uint8_t*) {}
#endif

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
    uint8_t* curve = cinder_symbol_opt("volume_to_slider_position");
    uint8_t* ret = cinder_symbol_opt("volume_slider_call_ret");
    if (!slider || !curve || !ret) {
        vp_log("VolumeBooster: volume slider not found on this build (%d%d%d)", !!slider, !!curve, !!ret);
        return;
    }
    g_volume_slider_ret = ret;
    start_remembering(curve);   // (looks at the curve's code: before it is hooked)
    MH_STATUS a = MH_CreateHook(slider, (void*)&slider_hook, (void**)&g_slider);
    if (a == MH_OK) a = cinder_enable_hook(slider);
    MH_STATUS b = MH_CreateHook(curve, (void*)&curve_hook, (void**)&g_curve);
    if (b == MH_OK) b = cinder_enable_hook(curve);
    vp_log("VolumeBooster: slider hook %s, curve hook %s", MH_StatusToString(a), MH_StatusToString(b));
}

}  // namespace

// The plugin itself (definition, settings) is index.ts; this is its native side.
static NativeHelper sets_helper{"VolumeBooster", "sets", sets, true};
static NativePatch reg{"VolumeBooster", start, true};
