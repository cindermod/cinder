// The Windows plugin runtime must use the offset at the given date. The time zones
// come from the system's list. The system clock and selected zone are never changed.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include "core/js_timezone.h"
#include <cstdio>
#include <cstring>
#include <cwchar>
extern "C" {
#include "quickjs.h"
}

using Zone = DYNAMIC_TIME_ZONE_INFORMATION;
static int checks = 0, failures = 0;
#define CHECK(c) do { ++checks; if (!(c)) { ++failures; std::printf("line %d failed: %s\n", __LINE__, #c); } } while (0)

static bool named_zone(const wchar_t* name, Zone& zone) {
    for (DWORD i = 0; EnumDynamicTimeZoneInformation(i, &zone) == ERROR_SUCCESS; ++i) {
        if (std::wcscmp(zone.TimeZoneKeyName, name) == 0) {
            zone.DynamicDaylightTimeDisabled = FALSE;
            return true;
        }
    }
    return false;
}

static int fixed_offset(void* opaque, int64_t ms) {
    int minutes;
    if (js_timezone::offset_at(*static_cast<Zone*>(opaque), ms, minutes)) return minutes;
    return 0;
}

static bool check_dates(Zone& zone, const char* sample) {
    JSRuntimeOptions options{};
    options.version = JS_RUNTIME_OPTIONS_VERSION;
    options.timezone_offset = fixed_offset;
    options.clock_opaque = &zone;
    auto* rt = JS_NewRuntime3(&options);
    if (!rt) return false;
    auto* ctx = JS_NewContext(rt);
    bool ok = false;
    if (ctx) {
        JSValue result = JS_Eval(ctx, sample, std::strlen(sample), "time.js", JS_EVAL_TYPE_GLOBAL);
        if (JS_IsException(result)) JS_FreeValue(ctx, JS_GetException(ctx));
        else ok = JS_IsBool(result) && JS_ToBool(ctx, result) == 1;
        JS_FreeValue(ctx, result);
        JS_FreeContext(ctx);
    }
    JS_FreeRuntime(rt);
    return ok;
}

int main() {
    // Minutes west of UTC. The sign follows Date.prototype.getTimezoneOffset.
    struct Example { const wchar_t* name; int january, july; };
    const Example examples[] = {
        {L"W. Europe Standard Time", -60, -120}, {L"Eastern Standard Time", 300, 240},
        {L"Tokyo Standard Time", -540, -540}, {L"Nepal Standard Time", -345, -345},
        {L"India Standard Time", -330, -330}, {L"AUS Eastern Standard Time", -660, -600},
        {L"Lord Howe Standard Time", -660, -630}, {L"UTC", 0, 0}
    };
    for (auto& sample : examples) {
        Zone zone{};
        bool found = named_zone(sample.name, zone);
        CHECK(found);
        if (!found) continue;
        int offset = 0;
        CHECK(js_timezone::offset_at(zone, 1735689600000LL, offset) && offset == sample.january);
        CHECK(js_timezone::offset_at(zone, 1751328000000LL, offset) && offset == sample.july);
    }

    Zone stockholm{}, ny{}, utc{};
    if (named_zone(L"W. Europe Standard Time", stockholm)) {
        CHECK(check_dates(stockholm, R"(
            new Date("2025-01-15T12:34:56Z").getHours() === 13 &&
            new Date("2025-07-15T12:34:56Z").getHours() === 14 &&
            new Date(2025, 6, 15, 8, 15).getTime() === Date.UTC(2025, 6, 15, 6, 15) &&
            new Date("2025-03-30T00:59:59.999Z").getTimezoneOffset() === -60 &&
            new Date("2025-03-30T01:00Z").getTimezoneOffset() === -120 &&
            new Date("2025-10-26T00:59:59.999Z").getTimezoneOffset() === -120 &&
            new Date("2025-10-26T01:00Z").getTimezoneOffset() === -60
        )"));
        // QuickJS set_date_fields asks with wall time as if it were UTC. Close to
        // a transition its local constructor can differ from V8. The repeated
        // 02:15 picks the second occurrence here. UTC instants above are unambiguous.
        CHECK(check_dates(stockholm, R"(
            new Date(2025, 2, 30, 1, 15).getTime() === Date.UTC(2025, 2, 29, 23, 15) &&
            new Date(2025, 9, 26, 2, 15).getTime() === Date.UTC(2025, 9, 26, 1, 15)
        )"));
    }
    if (named_zone(L"Eastern Standard Time", ny)) {
        // The US changed its daylight time rules in 2007.
        CHECK(check_dates(ny, R"(
            new Date("2006-03-20T12:00Z").getTimezoneOffset() === 300 &&
            new Date("2007-03-20T12:00Z").getTimezoneOffset() === 240 &&
            new Date(-1).getTimezoneOffset() === 300
        )"));
    }
    if (named_zone(L"UTC", utc)) {
        int result = 1;
        CHECK(js_timezone::offset_at(utc, -11644473600000LL, result) && result == 0);
        CHECK(!js_timezone::offset_at(utc, -11644473600001LL, result));
        CHECK(!js_timezone::offset_at(utc, INT64_MIN, result));
        CHECK(!js_timezone::offset_at(utc, INT64_MAX, result));
        CHECK(!js_timezone::offset_at(utc, INT64_MAX / 10000 - 11644473600000LL + 1, result));
    }
    CHECK(js_timezone::offset(nullptr, INT64_MAX) == js_timezone::current_offset());
    std::printf("JavaScript time zones: %d checked, %d failed\n", checks, failures);
    return failures ? 1 : 0;
}
