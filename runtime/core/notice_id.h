#pragma once
// The id of one of Cinder's notices as JavaScript gives it to noticeShow and noticeClear (core/js.cpp): a whole number from 1
// to 2^53-1, as js/cinder.js noticeId() hands them out. Anything else names no notice: a text, a fraction, NaN, infinity, 0
// (notice_clear's "the one that is up") or one past the numbers a double holds exactly. No Phoenix and no JS in here:
// test/notice_id_test.cpp runs it.
#include <cmath>
#include <cstdint>

// is_number: the value was a JavaScript number (not a text that looks like one).
inline bool notice_id(bool is_number, double v, uint64_t* out) {
    if (!is_number || !(v >= 1 && v <= 9007199254740991.0) || std::floor(v) != v) return false;
    *out = (uint64_t)v;
    return true;
}
