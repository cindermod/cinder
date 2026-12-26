// core/js_budget.h: a JS time budget lasts as long as it says. Work of 1 ms, at 4,000 different moments, must never use up a
// budget of 10 ms. With GetTickCount64, which core/js.cpp used, every 16th of them did.
// On Linux a long budget is not used up by the work of other programs either.
// Linux: sh test/js_budget_test.sh. Windows: cl /std:c++20 /EHsc /O1 /I. test\\js_budget_test.cpp
#include "core/js_budget.h"
#include <cstdio>
#include <thread>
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

    const auto check = [&bad](bool ok, const char* what) {
        printf("%s  %s\n", ok ? "ok  " : "FAIL", what);
        bad += !ok;
    };
    const auto wait = [](int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); };   // (time in which this thread doesn't run)
    check(!JsDeadline{}.over(), "no limit is never over");
    JsDeadline brief = JsDeadline::in(20);
    wait(30);
    check(brief.over(), "a short budget is over after its time, also when the thread didn't run");
    brief = JsDeadline::in(20);
    brief.wait(20000, 0);
    wait(30);
    check(!brief.over(), "one that was made longer isn't over");
    brief = JsDeadline::in(20);
    wait(30);
    brief.later(20000);
    check(!brief.over(), "time the thread waited on purpose doesn't count");

    // a call on one of Discord's tasks (JsWork::task): short, and counted as a long one
    JsDeadline task = JsDeadline::in(20, 0);
    task.longest += 60000;
    wait(40);
#ifdef __linux__
    check(!task.over(), "a short budget of a background task isn't used up by a thread that hardly ran");
    for (const auto t0 = Clock::now(); !task.over() && Clock::now() - t0 < std::chrono::seconds(30);) {}
    check(task.over() && js_thread_ms() > task.ran, "it is, once the thread ran that long");
    // a handler that waits for something (__native.waitIO): what it has left afterwards is counted the same way
    task = JsDeadline::in(20, 0);
    task.wait(10, 1000);
    check(task.longest - task.end == 1000 * (kJsLongest - 1), "after a wait it has up to three times what it gets for itself");
    task = JsDeadline::in(20, 0);
    for (const uint64_t from = js_thread_ms(); js_thread_ms() < from + 50;) {}   // (more than it had, before it waits)
    task.wait(0, 20);
    task.longest += 60000;
    wait(60);
    check(!task.over(), "a thread that hardly ran since hasn't used it up");
    for (const auto t0 = Clock::now(); !task.over() && Clock::now() - t0 < std::chrono::seconds(30);) {}
    check(task.over() && js_thread_ms() > task.ran, "and has, once it ran that long");
#else
    check(task.over(), "a short budget of a background task is over after its time");
#endif

    constexpr uint32_t kLong = 500;
    JsDeadline busy = JsDeadline::in(kLong, kLong);
    busy.longest += 60000;   // (the computer that runs this can be a busy one)
    wait(kLong + 100);
#ifdef __linux__
    check(!busy.over(), "a long budget isn't used up by a thread that hardly ran");
    const auto t0 = Clock::now();
    while (!busy.over() && Clock::now() - t0 < std::chrono::seconds(30)) {}
    check(busy.over() && js_thread_ms() > busy.ran && busy.ran, "it is, once the thread ran that long");
    busy = JsDeadline::in(kLong, kLong);
    wait(kLong * kJsLongest + 100);
    check(busy.over(), "and after three times as long in any case");
#else
    check(busy.over(), "a long budget is over after its time");
#endif
    return bad;
}
