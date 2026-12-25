#pragma once
// The clock of the JS time budgets (core/js.cpp JsScope). Not plat::now_ms: on Windows that is GetTickCount64, which
// moves in steps of about 16 ms. A budget of 10 ms that began just before a step was over after microseconds, and
// whatever call ran then was cut off ("interrupted at userColor", #401).
#include <chrono>
#include <cstdint>
#ifdef __linux__
#include <time.h>
#endif

inline uint64_t js_clock_ms() {
    return (uint64_t)std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

// How long this thread has really run, or 0 where that isn't asked (everywhere but on Linux).
inline uint64_t js_thread_ms() {
#ifdef __linux__
    timespec t;
    if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t) == 0) return (uint64_t)t.tv_sec * 1000 + (uint64_t)t.tv_nsec / 1000000 + 1;
#endif
    return 0;
}

// When a JS call is cut off. A long budget (a plugin's start, a job) is there to stop code that loops, and on a busy
// computer the thread may hardly have run when it is over: such a call goes on until it has used the budget itself, at
// most kJsLongest times as long. A short one is there for whoever waits for the call (Discord's window), so it is over
// when it is over, and it doesn't pay for asking how long the thread ran. Discord's requests and gateway frames are short
// too, but no window waits for their answer, and a call cut off loses the plugins' change: is_long is 0 for those
// (JsWork::task). Until such a call ends it holds the JS lock, so what waits for that lock waits longer as well.
constexpr uint32_t kJsLongBudgetMs = 3000;
constexpr uint32_t kJsLongest = 3;
// The longest that a call of JsWork::task with this budget goes on.
constexpr uint32_t js_task_longest_ms(uint32_t ms) {
#ifdef __linux__
    return ms * kJsLongest;
#else
    return ms;
#endif
}
struct JsDeadline {
    uint64_t end = 0;      // of js_clock_ms (0: no limit)
    uint64_t ran = 0;      // of js_thread_ms (0: only end counts)
    uint64_t longest = 0;  // of js_clock_ms: the end however little the thread ran

    static JsDeadline in(uint32_t ms, uint32_t is_long = kJsLongBudgetMs) {
        const uint64_t now = js_clock_ms(), used = ms >= is_long ? js_thread_ms() : 0;
        return {now + ms, used ? used + ms : 0, now + (uint64_t)ms * kJsLongest};
    }
    bool over() const {   // on the thread that made it
        if (!end) return false;
        const uint64_t now = js_clock_ms();
        return now > end && (!ran || now > longest || js_thread_ms() > ran);
    }
    // The thread waited on purpose: that time is not the call's.
    void later(uint64_t ms) {
        if (end) end += ms, longest += ms;
    }
    // The thread is about to wait up to ms on purpose, and has at least grace for itself after that (as far as the thread's
    // own time counts: that much of it, up to kJsLongest times as long).
    void wait(uint32_t ms, uint32_t grace) {
        const uint64_t until = js_clock_ms() + ms, most = until + (uint64_t)grace * kJsLongest;
        if (end < until + grace) end = until + grace;
        if (longest < most) longest = most;
        if (!ran) return;
        const uint64_t used = js_thread_ms() + grace;
        if (ran < used) ran = used;
    }
};
