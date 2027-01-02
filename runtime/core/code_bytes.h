// A number inside machine code: it starts behind the instruction's first bytes, so its address is rarely aligned.
#pragma once
#include <cstdint>
#include <cstring>

inline int32_t code_i32(const uint8_t* at) {
    int32_t v;
    memcpy(&v, at, sizeof v);
    return v;
}
