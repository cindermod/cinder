// RequestOpts, the options of one of Discord's web requests, by their size (symbol map field rest_opts_size). A wrong
// layout would send broken requests from the user's account: a size that isn't here means none of Cinder's own and no
// changed URLs. Tested in test/request_opts_test.cpp.
#pragma once
#include <cstdint>
#include <cstring>

namespace request_opts {
constexpr size_t kOld = 0x2a0;      // 2.0.101321, 2.0.101652
// 2.0.101989 to PTB 2.0.102154: one more None at +0x210, everything from the old +0x210 on 0x18 bytes later
constexpr size_t kNew = 0x2b8;
// Canary 2.0.102155, on Linux 2.0.102220: the same up to +0x280. New are the optional pointers (0: none) at +0x280 and
// +0x2a8 and the flag at +0x2d5; the old +0x280, +0x288 and +0x298 are now at +0x290, +0x298 and +0x2b8, and the flags at
// +0x2c8. All of these start as 0. Read in DiscordCanary.exe: of the 12 places that make a request, 8 write these defaults
// inline (e.g. 0xc83f1c0 to 0xc83f2d1) and 4 pass on a finished struct. +0x2d6 is a choice of 0, 1 or 2 that 5 of the 8 set
// to 1, as they do with +0x2b5 on PTB 2.0.102154; Cinder sends 0 for both. Other code reads the same fields: the clone
// (0xe128fd0) all of them, the drop (0xc6a8480) those that own memory, the body's reader (0xe10be14) +0x178 to +0x1c8, and
// the executor (0xe07218e) tests the three dwords for -1.
constexpr size_t kCanary = 0x2e0;

inline bool known(int64_t size) { return size == (int64_t)kOld || size == (int64_t)kNew || size == (int64_t)kCanary; }

// The defaults, as Phoenix's own routes write them inline (docs/rest-client-research.md 1a). `o` has `size` bytes,
// a known size.
inline void defaults(uint8_t* o, size_t size) {
    memset(o, 0, size);
    auto q = [o](size_t off, int64_t v) { memcpy(o + off, &v, 8); };
    auto d = [o](size_t off, int32_t v) { memcpy(o + off, &v, 4); };
    const size_t late = size == kOld ? 0 : 0x18;   // shift of the fields from +0x210 on
    q(0x000, 2);
    q(0x0b0, -1);
    q(0x0d0, 0); q(0x0d8, 8); q(0x0e0, 0);   // empty Vec {cap, dangling ptr, len}
    q(0x0e8, 0); q(0x0f0, 8); q(0x0f8, 0);
    q(0x100, -1);
    q(0x148, -1);
    q(0x160, -1);
    q(0x178, -1);   // no raw body
    q(0x1b0, -1);   // no multipart
    q(0x1e0, -1);
    q(0x1f8, -1);
    if (late) q(0x210, -1);
    d(0x218 + late, -1); d(0x228 + late, -1); d(0x238 + late, -1);
}
}  // namespace request_opts
