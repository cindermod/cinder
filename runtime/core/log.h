// Cinder's log (core/vpcore.cpp; platform/mac/main_mac.cpp on macOS): printf-style, one line per
// call, timestamped. Include this instead of declaring vp_log: the format attribute makes GCC and
// Clang check every call's arguments against its format string (-Wformat, in -Wall).
#pragma once

#if defined(__GNUC__) || defined(__clang__)
#define CINDER_PRINTF(fmt_index, first_arg) __attribute__((format(printf, fmt_index, first_arg)))
#else
#define CINDER_PRINTF(fmt_index, first_arg)   // MSVC: no format checking
#endif

void vp_log(const char* fmt, ...) CINDER_PRINTF(1, 2);
