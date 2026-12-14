// DontRoundMyTimestamps: relative timestamps round down, so 7.6 years shows "7 years", as Vencord's
// moment.relativeTimeRounding(Math.floor).
//
// Phoenix (2.0.101321) ports moment's relativeTime to Rust (intl relative.rs). Its bucket function
// (0xc067227)(out, f64 secs, bool alt) picks the unit and count and is the only place that rounds
// (docs/research-timestamps-crown-roles.md, section 1). This replaces it with the same logic using
// floor while the plugin is on. Out: { u64 unit (0 s, 1 min, 2 h, 3 d, 4 month, 5 year),
// u64 has_count (0 = "a minute" style), f64 count }.
#include <windows.h>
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

struct Bucket { uint64_t unit, has_count; double count; };
using bucket_t = Bucket*(__fastcall*)(Bucket* out, double secs, uint64_t alt);
bucket_t g_orig = nullptr;

constexpr uintptr_t kBucketRva = 0xc067227;
const uint8_t kBucketHead[32] = {0x56,0x48,0x81,0xec,0xa0,0x00,0x00,0x00,0x44,0x0f,0x29,0xac,0x24,0x90,0x00,0x00,
                                 0x00,0x44,0x0f,0x29,0xa4,0x24,0x80,0x00,0x00,0x00,0x44,0x0f,0x29,0x5c,0x24,0x70};

bool enabled() { return cinder_plugin_enabled("DontRoundMyTimestamps", false); }

Bucket* set(Bucket* out, uint64_t unit, double count, bool has) {
    out->unit = unit;
    out->has_count = has;
    out->count = has ? count : 0;
    return out;
}

// moment's relativeTime thresholds (ss 44, s 45, m 45, h 22, d 26, M 11), with floor for round.
Bucket* __fastcall bucket_hook(Bucket* out, double secs, uint64_t alt) {
    if (!enabled() || !(secs >= 0)) return g_orig(out, secs, alt);
    double days = secs / 86400, months = days * 4800 / 146097;
    double s = floor(secs), m = floor(secs / 60), h = floor(secs / 3600), d = floor(days);
    double mo = floor(months), y = floor(months / 12);
    bool a = (alt & 0xff) != 0;
    double ss = a ? -1 : 44, sT = a ? 60 : 45;
    if (s <= ss) return set(out, 0, 0, false);
    if (s < sT) return set(out, 0, s, true);
    if (m <= 1) return set(out, 1, 0, false);
    if (m < 45) return set(out, 1, m, true);
    if (h <= 1) return set(out, 2, 0, false);
    if (h < 22) return set(out, 2, h, true);
    if (d <= 1) return set(out, 3, 0, false);
    if (d < 26) return set(out, 3, d, true);
    if (mo <= 1) return set(out, 4, 0, false);
    if (mo < 11) return set(out, 4, mo, true);
    if (y <= 1) return set(out, 5, 0, false);
    return set(out, 5, y, true);
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* p = cinder_symbol_opt("relative_time_bucket");
    if (!p && memcmp(exe + kBucketRva, kBucketHead, 32) == 0) p = exe + kBucketRva;
    if (!p) { vp_log("DontRoundMyTimestamps: relative time not found on this build"); return; }
    MH_STATUS st = MH_CreateHook(p, (void*)&bucket_hook, (void**)&g_orig);
    if (st == MH_OK) st = MH_EnableHook(p);
    vp_log("DontRoundMyTimestamps: hook @ +%#llx: %s", (unsigned long long)(p - exe), MH_StatusToString(st));
}

}  // namespace

const PluginDef& plugin_dontRoundMyTimestamps() {
    static const PluginDef def = {
        .name = "DontRoundMyTimestamps",
        .description = "Always rounds relative timestamps down, so 7.6y becomes 7y instead of 8y",
        .authors = {"Lexi"},
        .options = {},
        .enabledByDefault = false,
        .start = start,
    };
    return def;
}
