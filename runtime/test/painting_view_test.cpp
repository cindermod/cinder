// ui/painting_view.cpp: the last view on the window's stack, and 0 for whatever doesn't look like one.
//   sh test/painting_view_test.sh   (from runtime/)
#include "ui/painting_view.h"
#include <windows.h>
#undef NDEBUG
#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

static int64_t g_field = 0;
int64_t cinder_field_opt(const char* name, int64_t absent) {
    assert(!strcmp(name, "window_view_stack"));
    return g_field ? g_field : absent;
}

int main(int argc, char** argv) {
    assert(argc == 2);
    cinder_fault_handler_install();
    g_field = strtoll(argv[1], nullptr, 0);   // one run for each: the field is read once
    const bool good = g_field == 0x2e38 || g_field == 0x41d0;
    const size_t at = good ? (size_t)g_field : 0x2e38;
    std::vector<uint64_t> window(0x8000 / 8);
    uint64_t views[3] = {5ull | 1ull << 32, 9ull | 3ull << 32, 0x1234ull | 7ull << 32};
    auto stack = [&](uint64_t cap, const void* p, uint64_t len) {
        window[at / 8 - 1] = cap; window[at / 8] = (uint64_t)(uintptr_t)p; window[at / 8 + 1] = len;
        return painting_view(window.data());
    };
    assert(stack(4, views, 3) == (good ? views[2] : 0));
    assert(!painting_view(nullptr));
    if (good) {
        assert(stack(4, views, 1) == views[0]);
        assert(!stack(4, views, 0));                       // nothing is being drawn
        assert(!stack(0, (void*)4, 0));                    // an empty Vec's pointer
        assert(!stack(2, views, 3));                       // more than it has room for
        assert(!stack(1ull << 40, views, 3));              // not a Vec of views
        assert(!stack(4, (void*)8, 3));
        assert(!stack(4, (char*)views + 1, 3));
        assert(!stack(4, (void*)0x7ffffffff000, 3));       // a fault, caught
        assert(!painting_view((void*)0x7fffffff0000));     // no Window at all
        assert(stack(4, views, 2) == views[1]);            // and it goes on after that
    }
    printf("painting view test, field %s: ok\n", argv[1]);
}
