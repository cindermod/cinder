// core/request_opts.h: what Cinder's own requests start with, for each size of RequestOpts, against what Phoenix's routes
// write, and nothing past the end. Run from runtime/: test\request_opts_test.cmd or sh test/request_opts_test.sh
#include "core/request_opts.h"
#include <cstdio>
#include <vector>

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

struct Run { size_t from, to; uint8_t value; };   // the bytes that aren't 0
static const std::vector<Run> kCommon = {{0x000, 0x001, 2}, {0x0b0, 0x0b8, 255}, {0x0d8, 0x0d9, 8}, {0x0f0, 0x0f1, 8}, {0x100, 0x108, 255}, {0x148, 0x150, 255},
                                         {0x160, 0x168, 255}, {0x178, 0x180, 255}, {0x1b0, 0x1b8, 255}, {0x1e0, 0x1e8, 255}, {0x1f8, 0x200, 255}};

static void layout(size_t size, std::vector<Run> late) {
    std::vector<uint8_t> want(size, 0), got(size + 64, 0xa5);
    for (const std::vector<Run>* runs : {&kCommon, (const std::vector<Run>*)&late})
        for (const Run& r : *runs) memset(want.data() + r.from, r.value, r.to - r.from);
    request_opts::defaults(got.data() + 32, size);
    CHECK(memcmp(got.data() + 32, want.data(), size) == 0);
    for (size_t i = 0; i < 32; i++) CHECK(got[i] == 0xa5 && got[32 + size + i] == 0xa5);
}

int main() {
    layout(0x2a0, {{0x218, 0x21c, 255}, {0x228, 0x22c, 255}, {0x238, 0x23c, 255}});
    const std::vector<Run> late = {{0x210, 0x218, 255}, {0x230, 0x234, 255}, {0x240, 0x244, 255}, {0x250, 0x254, 255}};
    layout(0x2b8, late);
    layout(0x2e0, late);
    int known = 0;
    for (int64_t size = -0x1000; size <= 0x10000; size++) known += request_opts::known(size);
    CHECK(known == 3 && request_opts::known(0x2a0) && request_opts::known(0x2b8) && request_opts::known(0x2e0));
    CHECK(!request_opts::known(0x2c8) && !request_opts::known(INT64_MIN));   // (Canary 2.0.102033's: never read)
    std::printf(g_fail ? "request_opts_test: %d of %d checks failed\n" : "request_opts_test: ok (%d checks)\n", g_fail ? g_fail : g_checks, g_checks);
    return g_fail ? 1 : 0;
}
