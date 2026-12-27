// DontRoundMyTimestamps' native side on Linux (plugins/dontRoundMyTimestamps/native.cpp), without Phoenix: the
// stand-in below is Phoenix's bucket function as its code has it (2.0.101989, 0x1aa91100), with one thing left open,
// how a number is made whole. With the plugin every time must come out as Phoenix's own code gives it with floor.
//   sh test/dontroundmytimestamps_native_test.sh   (from runtime/; Linux)
#include <windows.h>
#include <MinHook.h>
#include <cmath>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>
#include "core/plugins.h"
#include "json.hpp"
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

// ---- stubs: what native.cpp and plugins.cpp link against
static uint8_t* g_symbol = nullptr;
static bool g_enabled = true;
static std::vector<std::string> g_logs;

void vp_log(const char* fmt, ...) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    g_logs.push_back(buf);
}
uint8_t* cinder_exe_base() { static uint8_t base; return &base; }
uint8_t* cinder_symbol_opt(const char* name) { return strcmp(name, "relative_time_bucket") == 0 ? g_symbol : nullptr; }
bool cinder_plugin_enabled(const char* plugin, bool) { return strcmp(plugin, "DontRoundMyTimestamps") == 0 && g_enabled; }
const char* WINAPI MH_StatusToString(MH_STATUS st) { return st == MH_OK ? "MH_OK" : "failed"; }
MH_STATUS WINAPI MH_RemoveHook(LPVOID) { return MH_OK; }
static void* g_detour = nullptr;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) { g_detour = detour; *orig = target; return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }

struct Bucket {
    uint64_t unit = 9, has = 9; double count = 0;
    bool operator==(const Bucket& o) const { return unit == o.unit && has == o.has && (!has || count == o.count); }
};
static Bucket* phoenix(Bucket* out, double secs, bool alt, double (*whole)(double)) {
    const double none = alt ? -1 : 44, up_to = alt ? 60 : 45, days = secs / 86400, months = days * 4800 / 146097;
    const double n[6] = {whole(secs), whole(secs / 60), whole(secs / 3600), whole(days), whole(months), whole(months / 12)};
    const double end[6] = {up_to, up_to, 22, 26, 11, INFINITY};
    for (uint64_t unit = 0; unit < 6; unit++) {
        const double alone = unit ? 1 : none;   // "a minute", or no number of seconds
        if (n[unit] <= alone) { *out = {unit, 0, 0}; return out; }
        if (n[unit] < end[unit]) { *out = {unit, 1, n[unit]}; return out; }
    }
    return out;
}
[[gnu::noinline]] static Bucket* bucket(Bucket* out, double secs, uint64_t alt) { return phoenix(out, secs, alt & 0xff, round); }
static Bucket shown(double secs, bool alt) {
    Bucket b;
    auto f = g_detour ? (Bucket* (*)(Bucket*, double, uint64_t))g_detour : bucket;
    CHECK(f(&b, secs, alt) == &b);
    return b;
}
static bool is(double secs, bool alt, uint64_t unit, double count) { return shown(secs, alt) == Bucket{unit, count != 0, count}; }

int main() {
    cinder_install_native_patches(true);
    CHECK(!g_detour);   // not known on this build: nothing is hooked, and the log says so
    CHECK(!g_logs.empty() && g_logs.back().find("not found on this build") != std::string::npos);
    g_symbol = (uint8_t*)&bucket;
    cinder_install_native_patches(true);
    CHECK(g_detour);

    constexpr double kMin = 60, kHour = 3600, kDay = 86400, kYear = 365.2425 * kDay;
    CHECK(is(7.6 * kYear, true, 5, 7));
    CHECK(is(50 * kMin, true, 1, 50));    // in a message: 50 minutes, not an hour
    CHECK(is(59.9 * kMin, true, 1, 59));
    CHECK(is(60 * kMin, true, 2, 0));
    CHECK(is(119 * kMin, true, 2, 0));
    CHECK(is(50 * kMin, false, 2, 0));    // where Phoenix says "an hour" from 45 minutes on
    CHECK(is(47.9 * kHour, true, 3, 0));

    int wrong = 0;
    for (bool alt : {false, true})
        for (double secs = 0; secs < 40 * kYear; secs += secs < 3 * kHour ? 0.7 : secs < 60 * kDay ? 101.3 : 40007.1) {
            Bucket want;
            phoenix(&want, secs, alt, floor);
            if (!(shown(secs, alt) == want) && wrong++ < 5) fprintf(stderr, "%.1f s, alt %d: not as Phoenix's own steps with floor\n", secs, alt);
        }
    CHECK(wrong == 0);

    // Off, or a time that is none: Phoenix's answer.
    Bucket none;
    CHECK(shown(-5, true) == *phoenix(&none, -5, true, round));
    g_enabled = false;
    CHECK(is(1.6 * kHour, true, 2, 2));
    CHECK(is(50.6 * kMin, true, 1, 51));

    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
