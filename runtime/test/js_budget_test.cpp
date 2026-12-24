// core/js_budget.h: a JS time budget lasts as long as it says. Work of 1 ms, at 4,000 different moments, must never use up a
// budget of 10 ms. With GetTickCount64, which core/js.cpp used, every 16th of them did.
// Linux: sh test/js_budget_test.sh. Windows: cl /std:c++20 /EHsc /O1 /I. test\\js_budget_test.cpp
#include "core/js_budget.h"
#include <cstdio>
#ifdef _WIN32
#include <windows.h>
#endif

using Clock = std::chrono::steady_clock;
static void work(std::chrono::microseconds t) {
    for (const auto end = Clock::now() + t; Clock::now() < end;) {}
}
// How many of n calls of 1 ms are over a budget of 10 ms. One that really took longer (this thread had to wait) doesn't count.
template <class Now>
static int cut_off(Now now, int n) {
    int cut = 0;
    for (int i = 0; i < n; i++) {
        work(std::chrono::microseconds(i % 17 * 10));
        const auto t0 = Clock::now();
        const uint64_t deadline = now() + 10;
        work(std::chrono::microseconds(1000));
        const bool over = now() > deadline;
        if (over && Clock::now() - t0 < std::chrono::milliseconds(9)) cut++;
    }
    return cut;
}

int main() {
    int bad = 0;
    const int cut = cut_off(js_clock_ms, 4000);
    printf("%s  %d of 4,000 calls of 1 ms cut off by a budget of 10 ms\n", cut ? "FAIL" : "ok  ", cut);
    bad += cut != 0;
#ifdef _WIN32
    printf("      (with GetTickCount64: %d)\n", cut_off([] { return (uint64_t)GetTickCount64(); }, 4000));
#endif
    const uint64_t deadline = js_clock_ms() + 10;
    work(std::chrono::milliseconds(12));
    const bool ends = js_clock_ms() > deadline;
    printf("%s  a call of 12 ms is over it\n", ends ? "ok  " : "FAIL");
    bad += !ends;
    return bad;
}
