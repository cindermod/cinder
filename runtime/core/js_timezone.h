#pragma once
// QuickJS's default Windows clock applies today's offset to every date.
// JavaScript wants UTC minus local time, in minutes. This can change within a year.
#include <cstdint>
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

namespace js_timezone {
inline int current_offset() {
    TIME_ZONE_INFORMATION zone{};
    const DWORD state = GetTimeZoneInformation(&zone);
    if (state == TIME_ZONE_ID_INVALID) return 0;
    return zone.Bias + (state == TIME_ZONE_ID_DAYLIGHT ? zone.DaylightBias : 0);
}

inline bool offset_at(const DYNAMIC_TIME_ZONE_INFORMATION& zone, int64_t ms, int& minutes) {
    constexpr int64_t epoch = 11644473600000LL;   // milliseconds from 1601 to 1970
    if (ms < -epoch || ms > INT64_MAX / 10000 - epoch) return false;
    const int64_t ticks = (ms + epoch) * 10000;
    FILETIME utc_time{DWORD(ticks), DWORD(ticks >> 32)}, local_time{};
    SYSTEMTIME utc{}, local{};
    if (!FileTimeToSystemTime(&utc_time, &utc) || !SystemTimeToTzSpecificLocalTimeEx(&zone, &utc, &local)
        || !SystemTimeToFileTime(&local, &local_time) || local_time.dwHighDateTime >= 0x80000000u) return false;
    const int64_t wall = (int64_t(local_time.dwHighDateTime) << 32) | local_time.dwLowDateTime;
    minutes = int((ticks - wall) / 600000000);
    return true;
}

inline int offset(void*, int64_t ms) {
    DYNAMIC_TIME_ZONE_INFORMATION zone{};
    int minutes;
    if (GetDynamicTimeZoneInformation(&zone) != TIME_ZONE_ID_INVALID && offset_at(zone, ms, minutes)) return minutes;
    return current_offset();
}
}
