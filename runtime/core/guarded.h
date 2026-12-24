#pragma once
// Copies out of Discord's memory, where the pointer or the length may be wrong on a build whose
// layout moved: false instead of a fault.
//
// Not std::string::assign inside a SEH_TRY: MSVC's string takes on the new size before it copies, so
// a copy that faults leaves a string that claims a buffer it does not have. Its destructor, outside
// the guard, then faults again (from 4 KiB on). And a length that is far too big makes it throw, which
// the guard does not stop on Linux. Here the memory is made first, then plain bytes are copied.
#include <windows.h>
#include <cstdint>
#include <cstring>
#include <string>
#include "core/seh.h"

inline bool guarded_copy(void* to, const void* from, size_t n) {
    SEH_TRY {
        if (n) memcpy(to, from, n);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// n bytes at p as a string: false (out is empty) when n is over max or the bytes can't be read.
inline bool guarded_string(const void* p, size_t n, size_t max, std::string* out) {
    out->clear();
    if (n > max || (n && !p)) return false;
    // The last byte first: a wrong length mostly ends in memory that isn't there, and then no big
    // buffer is made for nothing.
    char last;
    if (n && !guarded_copy(&last, (const char*)p + (n - 1), 1)) return false;
    out->resize(n);
    if (guarded_copy(out->data(), p, n)) return true;
    out->clear();
    return false;
}
